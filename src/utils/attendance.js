import { formatStamp, shortName, toDateKey } from './tasks.js';

/** Логика выхода на смену без React (ТЗ, раздел 7): окно отметки, выбор бригады, подписи статусов */

/**
 * Плашка на сегодня: сохранённое состояние за прошлый день (телефон пролежал ночь в фоне, без связи) не показывает
 * вчерашнюю отметку, заявку и состав — сегодня можно отметиться, в том числе без связи (П-СМ-03а)
 */
export const dayState = (state, today) => {
  if (!state?.date || !today || state.date === today) return state;
  return {
    ...state,
    date: today,
    mark: null,
    brigades: (state.brigades || []).map((brigade) => ({
      ...brigade,
      crew: [],
      declared: null,
      confirmed: null,
      members: (brigade.members || []).map((member) => ({ ...member, marked: false })),
    })),
  };
};

/** День действия в очереди: запомнен при нажатии; у записей без него — дата нажатия по часам телефона */
export const outboxDay = (item) => item?.date || (item?.pressedAt ? toDateKey(new Date(item.pressedAt)) : null);

/** Смещение пояса организации в минутах из серверного «сейчас» («…+03:00»); нет — null */
const offsetMinutes = (serverNowIso) => {
  const match = /([+-])(\d{2}):?(\d{2})$/.exec(serverNowIso || '');
  return match ? (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3])) : null;
};

/** Минуты от начала суток по времени организации; смещение пояса берётся из серверного «сейчас» («…+03:00») */
export const orgMinutes = (serverNowIso, nowMs) => {
  const local = new Date(nowMs + (offsetMinutes(serverNowIso) ?? 0) * 60000);
  return local.getUTCHours() * 60 + local.getUTCMinutes();
};

const minutesOf = (hhmm) => {
  const [h, m] = String(hhmm || '00:00').split(':').map(Number);
  return h * 60 + m;
};

const DAY_MS = 24 * 60 * 60000;
const CONFIRM_RECHECK_MS = 30000;
/** Значок неподтверждённых выходов на сегодняшних заданиях — с 17:00 (П-ЗД-44), как BADGE_FROM сервера */
export const BADGE_FROM = '17:00';

/**
 * Через сколько мс перечитать блок «Выход», чтобы «Подтвердить с 10:00» стала активной сама (П-СМ-10): в confirmFrom
 * по времени организации; по часам уже наступило, а сервер ещё не открыл — через 30 с. null — ждать нечего
 * или пояс организации неизвестен
 */
export const confirmRefreshDelay = (confirmFrom, serverNowIso, nowMs) => {
  const offset = offsetMinutes(serverNowIso);
  if (!confirmFrom || offset === null) return null;
  const passed = (((nowMs + offset * 60000) % DAY_MS) + DAY_MS) % DAY_MS;
  const left = minutesOf(confirmFrom) * 60000 - passed;
  return left > 0 ? left : CONFIRM_RECHECK_MS;
};

/**
 * Через сколько мс по времени организации наступит hhmm — сегодня, а если уже прошло, то завтра (значок с 17:00
 * появляется и на открытом экране, П-ЗД-44). null — пояс организации неизвестен
 */
export const untilOrgTime = (hhmm, serverNowIso, nowMs) => {
  const offset = offsetMinutes(serverNowIso);
  if (offset === null) return null;
  const passed = (((nowMs + offset * 60000) % DAY_MS) + DAY_MS) % DAY_MS;
  const left = minutesOf(hhmm) * 60000 - passed;
  return left > 0 ? left : left + DAY_MS;
};

/** Окно отметки 05:00–10:00 сейчас открыто (10:00 — уже нет) */
export const markWindowOpen = (state, nowMs) => {
  if (!state?.window) return false;
  const now = orgMinutes(state.now, nowMs);
  return now >= minutesOf(state.window.from) && now < minutesOf(state.window.to);
};

/** Заявить состав можно в день смены с 05:00 до конца дня (П-СМ-07): начало — как у окна отметки */
export const crewWindowOpen = (state, nowMs) => !!state?.window && orgMinutes(state.now, nowMs) >= minutesOf(state.window.from);

/** Дата организации «сейчас» (ГГГГ-ММ-ДД) по смещению из серверного «сейчас»; пояс неизвестен — null */
const orgDateKey = (serverNowIso, nowMs) => {
  const offset = offsetMinutes(serverNowIso);
  return offset === null ? null : new Date(nowMs + offset * 60000).toISOString().slice(0, 10);
};

/**
 * Можно ли нажать «Подтвердить» (П-СМ-13а): сервер разрешил при загрузке карточки (can_confirm) или право есть
 * (may_confirm), а по серверным часам уже наступило confirm_from дня задания — так кнопка включается и без связи.
 * confirm_from есть у карточки, загруженной в день задания до 10:00. В загруженной раньше дня задания отметок того
 * дня ещё нет: её пустой состав без связи не подтверждается. Пустой состав, загруженный в день задания, — да (П-СМ-12)
 */
export const confirmAllowed = (part, block, serverNowIso, nowMs) => {
  if (!part) return false;
  if (part.can_confirm) return true;
  const day = orgDateKey(serverNowIso, nowMs);
  if (!part.may_confirm || !block?.date || !block.confirm_from || !day) return false;
  if (block.date < day) return true;
  return block.date === day && orgMinutes(serverNowIso, nowMs) >= minutesOf(block.confirm_from);
};

/** Подтверждение сегодняшнего выхода доступно с 10:00 */
export const confirmOpen = (confirmFrom, serverNowIso, nowMs) => !confirmFrom || orgMinutes(serverNowIso, nowMs) >= minutesOf(confirmFrom);

/**
 * Кнопка блока «Выход»: «Подтвердить», пока можно; «Подтвердить с 10:00» (неактивна) — сегодня до 10:00; подтверждение
 * ждёт связи или подтверждать нечего — кнопки нет (null)
 */
export const confirmButton = (block, canConfirm, pending, serverNowIso, nowMs) => {
  if (!block || pending) return null;
  if (canConfirm) return { title: 'Подтвердить', disabled: false };
  if (!block.confirm_from) return null;
  const day = orgDateKey(serverNowIso, nowMs);
  const reached = !!day && (block.date < day || orgMinutes(serverNowIso, nowMs) >= minutesOf(block.confirm_from));
  return reached ? null : { title: `Подтвердить с ${block.confirm_from}`, disabled: true };
};

/**
 * Подтверждение этого задания, ждущее связи: что в нём — состав бригады (staff_ids) и/или водитель (П-ЗД-42,
 * П-СМ-21а). null — в очереди нет
 */
export const pendingConfirm = (outbox, taskId) => {
  const item = (outbox || []).find((entry) => entry.kind === 'confirm' && Number(entry.taskId) === Number(taskId));
  return item ? { brigade: item.body?.staff_ids != null, driver: !!item.body?.driver } : null;
};

/** Заголовок сообщения, когда сервер не принял действие, сделанное без связи (п. 9.3); причина — второй строкой */
export const outboxRejectedTitle = (item) => {
  if (item?.kind === 'mark') return 'Отметка не принята';
  if (item?.kind === 'crew') return 'Заявка состава не принята';
  return 'Не подтверждено';
};

/**
 * Что выбрать при отметке: одна бригада — сразу; несколько — выбор бригады; водитель в бригаде — «в бригаде»
 * или «водителем» (П-СМ-04, П-СМ-20а)
 *
 * @returns {{key: string, title: string, body: object}[]}
 */
export const markChoices = (state) => {
  const brigades = state?.brigades || [];
  const choices = brigades.map((brigade) => ({
    key: `b${brigade.id}`,
    title: brigades.length > 1 || state?.driver ? brigade.name : 'В бригаде',
    body: { brigade_id: brigade.id, ...(state?.driver ? { as_driver: false } : {}) },
  }));
  if (state?.driver) choices.push({ key: 'driver', title: 'Водителем', body: { as_driver: true } });
  return choices;
};

/** Бригада, где сотрудник отметился, — её состав показывает плашка */
export const markedBrigade = (state) => (state?.mark?.brigade_id
  ? (state.brigades || []).find((brigade) => brigade.id === state.mark.brigade_id) || null
  : null);

export const markTitle = (mark) => (mark?.as_driver ? 'Водителем' : mark?.brigade_name || '');

export const crewText = (crew) => (crew || []).map((person) => shortName(person.name)).filter(Boolean).join(', ');

export const driverStatus = (driver) => {
  switch (driver?.status) {
    case 'confirmed': return `Подтверждено: ${shortName(driver.confirmed_by?.name)}`;
    case 'changed': return `Изменено: ${shortName(driver.changed_by?.name)}`;
    case 'in_brigade': return 'Отметился в бригаде';
    case 'not_marked': return 'Не отметился';
    default: return 'Не подтверждён';
  }
};

/** Служебные пометки для подтверждающего (П-СМ-11) */
export const personMarks = (person) => [
  person?.in_crew === false ? 'нет в заявке' : null,
  person?.offline ? 'без связи' : null,
  person?.time_unverified ? 'время не проверено' : null,
].filter(Boolean);

/**
 * Отмеченные к подтверждению: видимый состав без снятых подтверждающим. Перечитанный блок (из фона, в 10:00, при
 * смене прав) снятых не возвращает; отметившийся позже — отмечен
 */
export const checkedCrew = (block, unchecked) => (block?.brigade?.crew || [])
  .filter((person) => person.in_crew !== false && !unchecked.includes(person.id))
  .map((person) => person.id);

/**
 * Тело подтверждения: отмеченные в составе (снять можно, добавить нельзя) и список, который был на экране, —
 * без связи сервер подтверждает именно его (П-СМ-13а)
 */
export const confirmBody = (block, checkedIds, driverChecked, can = { brigade: block?.brigade?.can_confirm, driver: block?.driver?.can_confirm }) => {
  // Отметить можно только видимый состав; тех, кого бригадир не заявил, подтверждающий видит, но не добавляет
  const crew = can.brigade
    ? (block.brigade.crew || []).filter((person) => person.in_crew !== false).map((person) => person.id)
    : null;
  return {
    staff_ids: crew ? crew.filter((id) => checkedIds.includes(id)) : null,
    shown_staff_ids: crew,
    driver: !!(can.driver && driverChecked),
  };
};

/**
 * Подтверждение тем же нажатием «Согласовать» в окне отчёта (правки 14.12, задача 13): тело с выбранными флажками, если
 * блок выхода только что с сервера (fresh; из сохранённой карточки — нет: сервер сверит с текущим составом, и
 * отметившиеся позже окажутся снятыми), подтверждать можно, прежнее подтверждение не ждёт связи и есть что подтверждать
 * (снят только водитель, а смену подтверждать нельзя, — нечего). shift — состояние useAttendanceConfirm; null —
 * согласовать без подтверждения
 */
export const confirmBeforeApprove = (block, shift, fresh) => {
  if (!block || !fresh || shift?.pending || !(shift?.can?.brigade || shift?.can?.driver)) return null;
  const body = confirmBody(block, shift.checked, shift.driverChecked, shift.can);
  return body.staff_ids === null && !body.driver ? null : body;
};

/**
 * Своя кнопка «Подтвердить» в окне отчёта: при активной «Согласовать» и блоке выхода с сервера подтверждение уходит
 * вместе с согласованием; неактивная «Подтвердить с 10:00» — всегда
 */
export const reportConfirmButton = (button, approveActive, fresh) => (button && (button.disabled || !approveActive || !fresh) ? button : null);

// ---- Смена и техника в карточке задания и окне отчёта (правки заказчика 14.12, задачи 12, 13, 16) ----

/** Зелёный шильдик «Подтвердил <ФИО>» у подтверждённой смены или водителя; иначе null */
export const confirmedText = (part) => (part?.status === 'confirmed'
  ? ['Подтвердил', shortName(part.confirmed_by?.name)].filter(Boolean).join(' ')
  : null);

/** «Изменено: <ФИО>, дд.мм чч:мм»; без времени (старый сервер) — «Изменено: <ФИО>» */
export const changedText = (person, iso) => [`Изменено: ${shortName(person?.name)}`, formatStamp(iso)].filter(Boolean).join(', ');

/**
 * «Изменено» под строкой «Смена»: исправлено в ТУРВ, а смена не подтверждена или подтверждена раньше исправления.
 * Без времени исправления (старый сервер) — при любом changed_by, как раньше
 */
export const shiftChangedText = (brigade) => {
  if (!brigade?.changed_by) return null;
  const changed = Date.parse(brigade.changed_at || '');
  const confirmed = Date.parse(brigade.confirmed_at || '');
  const earlier = brigade.status === 'confirmed' && !Number.isNaN(changed) && !Number.isNaN(confirmed) && changed <= confirmed;
  return earlier ? null : changedText(brigade.changed_by, brigade.changed_at);
};

/** Шильдик задачи 16: «Выход не подтверждён: <кто не включил в заявку или не подтвердил>»; кто — неизвестно — без ФИО */
export const memberNote = (member) => {
  if (member?.state !== 'not_confirmed') return null;
  return member.not_confirmed_by?.name ? `Выход не подтверждён: ${shortName(member.not_confirmed_by.name)}` : 'Выход не подтверждён';
};

/**
 * Люди под строкой «Смена»: весь состав с состоянием (members); старый сервер — видимый состав (crew), все зелёные.
 * marked — зелёным (отметился или засчитан), иначе серым; pills — «Заявил смену» у заявившего и шильдик задачи 16;
 * marks — служебные пометки подтверждающему, checkable — флажок подтверждения: ровно те, кто уходит в confirmBody
 */
export const shiftMembers = (block) => {
  const brigade = block?.brigade;
  if (!brigade) return [];
  const crew = new Map((brigade.crew || []).map((person) => [Number(person.id), person]));
  const fromServer = Array.isArray(brigade.members);
  const list = fromServer
    ? brigade.members
    : (brigade.crew || []).map((person) => ({ id: person.id, name: person.name, state: 'marked', not_confirmed_by: null }));
  const declarer = brigade.declared_by?.id;
  return list.map((member) => {
    const person = crew.get(Number(member.id));
    return {
      id: member.id,
      name: member.name,
      marked: member.state === 'confirmed' || member.state === 'marked',
      pills: [declarer != null && Number(declarer) === Number(member.id) ? 'Заявил смену' : null, memberNote(member)].filter(Boolean),
      // «Нет в заявке» с сервера, знающего состав, — это шильдик «Выход не подтверждён: <заявивший>»
      marks: person ? personMarks(fromServer ? { offline: person.offline, time_unverified: person.time_unverified } : person) : [],
      checkable: !!person && person.in_crew !== false,
    };
  });
};

/**
 * Строка «Водитель»: подтверждён — шильдик «Подтвердил <ФИО>»; исправлен в ТУРВ — «Изменено: <ФИО>, дд.мм чч:мм»;
 * иначе статус текстом
 */
export const driverNote = (driver) => {
  if (!driver) return { pill: null, text: null };
  if (driver.status === 'confirmed') return { pill: confirmedText(driver), text: null };
  if (driver.status === 'changed') return { pill: null, text: changedText(driver.changed_by, driver.changed_at) };
  return { pill: null, text: driverStatus(driver) };
};
