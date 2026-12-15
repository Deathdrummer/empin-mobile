import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BADGE_FROM, blockDrivers, changedText, checkedDrivers, confirmAllowed, confirmBeforeApprove, confirmBody, confirmButton, confirmedText,
  confirmOpen, crewText, crewWindowOpen, dayState, driverNote, driverStatus, markChoices, markedBrigade, markTitle, markWindowOpen, memberNote,
  orgMinutes, outboxDay, outboxRejectedTitle, pendingConfirm, personMarks, reportConfirmButton, reportVehicles, shiftChangedText, shiftMembers,
  untilOrgTime, vehicleRows,
} from './attendance.js';

// Сервер в Москве (+03:00); телефон может быть в любом поясе — считаем по смещению из серверного «сейчас»
const SERVER_NOW = '2026-11-19T07:00:00+03:00';
const at = (hhmm) => Date.parse(`2026-11-19T${hhmm}:00+03:00`);

test('время организации — по смещению сервера, а не по поясу телефона', () => {
  assert.equal(orgMinutes(SERVER_NOW, at('05:00')), 300);
  assert.equal(orgMinutes(SERVER_NOW, at('23:59')), 1439);
  assert.equal(orgMinutes('2026-11-19T07:00:00-05:00', Date.parse('2026-11-19T12:00:00Z')), 7 * 60);
});

test('окно отметки 05:00–10:00: 10:00 уже нельзя (ИС-СМ-01)', () => {
  const state = { now: SERVER_NOW, window: { from: '05:00', to: '10:00' } };
  assert.equal(markWindowOpen(state, at('04:59')), false);
  assert.equal(markWindowOpen(state, at('05:00')), true);
  assert.equal(markWindowOpen(state, at('09:59')), true);
  assert.equal(markWindowOpen(state, at('10:00')), false);
  assert.equal(markWindowOpen(null, at('07:00')), false);
});

test('подтверждение сегодняшнего выхода — с 10:00', () => {
  assert.equal(confirmOpen('10:00', SERVER_NOW, at('09:59')), false);
  assert.equal(confirmOpen('10:00', SERVER_NOW, at('10:00')), true);
  assert.equal(confirmOpen(null, SERVER_NOW, at('08:00')), true);
});

test('выбор при отметке: одна бригада — без выбора; несколько; водитель в бригаде (П-СМ-04, П-СМ-20а)', () => {
  assert.deepEqual(markChoices({ brigades: [{ id: 1, name: 'Альфа' }] }).map((c) => c.body), [{ brigade_id: 1 }]);
  assert.deepEqual(markChoices({ brigades: [{ id: 1, name: 'Альфа' }, { id: 2, name: 'Бета' }] }).map((c) => c.title), ['Альфа', 'Бета']);
  const driver = markChoices({ driver: true, brigades: [{ id: 1, name: 'Альфа' }] });
  assert.deepEqual(driver.map((c) => [c.title, c.body]), [['Альфа', { brigade_id: 1, as_driver: false }], ['Водителем', { as_driver: true }]]);
  assert.deepEqual(markChoices({ driver: true, brigades: [] }).map((c) => c.body), [{ as_driver: true }]);
});

test('плашка после отметки: бригада, подпись, состав', () => {
  const state = { mark: { brigade_id: 2, brigade_name: 'Бета' }, brigades: [{ id: 1 }, { id: 2, crew: [{ name: 'Иванов Иван Иванович' }, { name: 'Петров Пётр' }] }] };
  assert.equal(markedBrigade(state).id, 2);
  assert.equal(markTitle(state.mark), 'Бета');
  assert.equal(markTitle({ as_driver: true }), 'Водителем');
  assert.equal(crewText(markedBrigade(state).crew), 'Иванов И. И., Петров П.');
  assert.equal(markedBrigade({ mark: { as_driver: true }, brigades: [{ id: 1 }] }), null);
});

test('статусы водителя; «Подтвердил» — только у подтверждённого (П-ЗД-39, П-СМ-21а, задача 13)', () => {
  assert.equal(confirmedText({ status: 'unconfirmed', confirmed_by: null }), null);
  assert.equal(confirmedText({ status: 'confirmed', confirmed_by: { name: 'Сидоров Сидор Сидорович' } }), 'Подтвердил Сидоров С. С.');
  assert.equal(confirmedText(null), null);
  assert.equal(driverStatus({ status: 'in_brigade' }), 'Отметился в бригаде');
  assert.equal(driverStatus({ status: 'not_marked' }), 'Не отметился');
  assert.equal(driverStatus({ status: 'unconfirmed' }), 'Не подтверждён');
  assert.equal(driverStatus({ status: 'changed', changed_by: { name: 'Админов Админ' } }), 'Изменено: Админов А.');
});

test('пометки для подтверждающего (П-СМ-11)', () => {
  assert.deepEqual(personMarks({ in_crew: false, offline: true }), ['нет в заявке', 'без связи']);
  assert.deepEqual(personMarks({ time_unverified: true }), ['время не проверено']);
  assert.deepEqual(personMarks({ name: 'Без пометок' }), []);
});

test('тело подтверждения: снять можно, добавить нельзя; экранный список для работы без связи (П-СМ-13а)', () => {
  const block = {
    brigade: { can_confirm: true, crew: [{ id: 1 }, { id: 2 }, { id: 3, in_crew: false }] },
    driver: { id: 9, can_confirm: true },
    drivers: [{ id: 9, can_confirm: true }],
  };
  assert.deepEqual(confirmBody(block, [1, 3], [9]), { staff_ids: [1], shown_staff_ids: [1, 2], driver_staff_ids: [9], driver: true });
  assert.deepEqual(confirmBody(block, [], []), { staff_ids: [], shown_staff_ids: [1, 2], driver_staff_ids: [], driver: false });
  // Бригада уже подтверждена — подтверждается только водитель
  assert.deepEqual(confirmBody({ brigade: { can_confirm: false, crew: [{ id: 1 }] }, drivers: [{ id: 9, can_confirm: true }] }, [1], [9]),
    { staff_ids: null, shown_staff_ids: null, driver_staff_ids: [9], driver: true });
  // Старый сервер: водитель один в прежнем поле — driver_staff_ids он отбросит, driver поймёт
  assert.deepEqual(confirmBody({ brigade: null, driver: { id: 9, can_confirm: true } }, [], [9]),
    { staff_ids: null, shown_staff_ids: null, driver_staff_ids: [9], driver: true });
});

test('несколько водителей: подтверждаются отмеченные из тех, кого можно; снятый — нет, появившийся позже — отмечен (задача 15)', () => {
  const block = {
    brigade: null,
    driver: { id: 9, can_confirm: true },
    drivers: [{ id: 9, can_confirm: true }, { id: 11, can_confirm: true }, { id: 12, can_confirm: false }],
  };
  assert.deepEqual(checkedDrivers(block, []), [9, 11, 12]);
  assert.deepEqual(checkedDrivers(block, [11]), [9, 12]);
  // Снят второй; третьего подтверждать нельзя (уже подтверждён или нет права) — его нет в теле
  assert.deepEqual(confirmBody(block, [], checkedDrivers(block, [11]), { brigade: false, drivers: [9, 11] }),
    { staff_ids: null, shown_staff_ids: null, driver_staff_ids: [9], driver: true });
  // Сняты все — водитель не подтверждается и старым сервером
  assert.deepEqual(confirmBody(block, [], checkedDrivers(block, [9, 11, 12])),
    { staff_ids: null, shown_staff_ids: null, driver_staff_ids: [], driver: false });
  // Перечитанный блок с новым водителем: снятые остаются снятыми, новый отмечен
  assert.deepEqual(checkedDrivers({ drivers: [...block.drivers, { id: 13 }] }, [11]), [9, 12, 13]);
});

test('водители блока: новое поле, без него — прежнее driver (старый сервер, старая копия на телефоне)', () => {
  assert.deepEqual(blockDrivers({ driver: { id: 9 }, drivers: [{ id: 9 }, { id: 11 }] }).map((d) => d.id), [9, 11]);
  assert.deepEqual(blockDrivers({ driver: null, drivers: [] }), []);
  assert.deepEqual(blockDrivers({ driver: { id: 9 } }).map((d) => d.id), [9]);
  assert.deepEqual(blockDrivers({ brigade: {} }), []);
  assert.deepEqual(blockDrivers(null), []);
});

test('плашка за прошлый день: вчерашняя отметка и состав не показываются, сегодняшняя очередь — да (П-СМ-03а, 20.11.2026)', () => {
  const yesterday = {
    date: '2026-11-19',
    eligible: true,
    mark: { brigade_id: 5, brigade_name: 'Альфа' },
    brigades: [{
      id: 5, name: 'Альфа', crew: [{ id: 1, name: 'Петров Пётр' }], declared: { staff_ids: [1] }, confirmed: { by: { name: 'Иванов Иван' } },
      members: [{ id: 1, name: 'Петров Пётр', marked: true }],
    }],
  };
  assert.equal(dayState(yesterday, '2026-11-19'), yesterday);
  assert.equal(dayState(null, '2026-11-20'), null);
  const today = dayState(yesterday, '2026-11-20');
  assert.equal(today.date, '2026-11-20');
  assert.equal(today.mark, null);
  assert.equal(today.eligible, true);
  assert.deepEqual(today.brigades, [{ id: 5, name: 'Альфа', crew: [], declared: null, confirmed: null, members: [{ id: 1, name: 'Петров Пётр', marked: false }] }]);
  assert.equal(markedBrigade(today), null);

  // Отметка без связи вчера ещё в очереди — сегодня она не «Вы отметились»
  assert.equal(outboxDay({ date: '2026-11-19', pressedAt: '2026-11-20T04:00:00.000Z' }), '2026-11-19');
  const local = new Date(2026, 10, 19, 7, 30);
  assert.equal(outboxDay({ pressedAt: local.toISOString() }), '2026-11-19');
  assert.equal(outboxDay({}), null);
});

test('заявить состав — с 05:00 до конца дня, как окно отметки начинается (П-СМ-07)', () => {
  const state = { now: SERVER_NOW, window: { from: '05:00', to: '10:00' } };
  assert.equal(crewWindowOpen(state, at('02:00')), false);
  assert.equal(crewWindowOpen(state, at('04:59')), false);
  assert.equal(crewWindowOpen(state, at('05:00')), true);
  assert.equal(crewWindowOpen(state, at('10:00')), true);
  assert.equal(crewWindowOpen(state, at('23:59')), true);
  assert.equal(crewWindowOpen(null, at('07:00')), false);
});

// Задание на 19.11; блок с правом подтверждать (may_confirm), но без разрешения на момент загрузки (can_confirm)
const part = (extra = {}) => ({ may_confirm: true, can_confirm: false, crew: [{ id: 1 }], ...extra });

test('без связи: карточка, загруженная в день задания до 10:00, подтверждается с 10:00 по серверным часам (П-СМ-10, П-СМ-13а)', () => {
  const block = { date: '2026-11-19', confirm_from: '10:00', brigade: part(), driver: part() };
  assert.equal(confirmAllowed(block.brigade, block, SERVER_NOW, at('09:59')), false);
  assert.equal(confirmAllowed(block.brigade, block, SERVER_NOW, at('10:00')), true);
  assert.equal(confirmAllowed(block.driver, block, SERVER_NOW, at('10:00')), true);
  // Будущее задание — нет; прошлое (загружено в его день до 10:00) — сразу; права нет — нет
  assert.equal(confirmAllowed(block.brigade, { ...block, date: '2026-11-20' }, SERVER_NOW, at('12:00')), false);
  assert.equal(confirmAllowed(block.brigade, { ...block, date: '2026-11-18' }, SERVER_NOW, at('08:00')), true);
  assert.equal(confirmAllowed(part({ may_confirm: false }), block, SERVER_NOW, at('12:00')), false);
  // Пояс организации неизвестен — только по разрешению сервера
  assert.equal(confirmAllowed(block.brigade, block, null, at('12:00')), false);
  assert.equal(confirmAllowed(part({ can_confirm: true }), block, null, at('12:00')), true);
});

test('без связи карточка, загруженная раньше дня задания, не подтверждает: отметок того дня в ней нет', () => {
  // Блок сервера для задания на завтра: состав пуст, водитель не отметился, confirm_from нет (attendance-block.service)
  const loadedBefore = {
    date: '2026-11-19',
    confirm_from: null,
    brigade: { id: 5, crew: [], status: 'unconfirmed', can_confirm: false, may_confirm: true },
    driver: { id: 9, status: 'not_marked', can_confirm: false, may_confirm: false },
  };
  // Иначе ушло бы пустое подтверждение: сервер записал бы «никто не работал», настоящие отметки — «после подтверждения»
  assert.equal(confirmAllowed(loadedBefore.brigade, loadedBefore, SERVER_NOW, at('10:30')), false);
  assert.equal(confirmAllowed(loadedBefore.driver, loadedBefore, SERVER_NOW, at('10:30')), false);
  assert.equal(confirmButton(loadedBefore, false, false, SERVER_NOW, at('09:00')), null);
  assert.equal(confirmButton(loadedBefore, false, false, SERVER_NOW, at('10:30')), null);
  // Прошлое задание, загруженное раньше своего дня, — тоже
  const past = { ...loadedBefore, date: '2026-11-18' };
  assert.equal(confirmAllowed(past.brigade, past, SERVER_NOW, at('08:00')), false);
});

test('без связи пустой видимый состав тоже подтверждается — «никто не работал» (П-СМ-12)', () => {
  const empty = { date: '2026-11-19', confirm_from: '10:00', brigade: part({ crew: [] }) };
  assert.equal(confirmAllowed(empty.brigade, empty, SERVER_NOW, at('10:30')), true);
  const notDeclared = { ...empty, brigade: part({ crew: [{ id: 3, in_crew: false }] }) };
  assert.equal(confirmAllowed(notDeclared.brigade, notDeclared, SERVER_NOW, at('10:30')), true);
  assert.deepEqual(confirmBody(notDeclared, [], [], { brigade: true, drivers: [] }), { staff_ids: [], shown_staff_ids: [], driver_staff_ids: [], driver: false });
});

test('кнопка «Подтвердить»: с 10:00 — подпись до 10:00; после 10:00 неактивной «с 10:00» не бывает; в очереди — нет кнопки', () => {
  const block = { date: '2026-11-19', confirm_from: '10:00', brigade: part(), driver: null };
  assert.deepEqual(confirmButton(block, false, false, SERVER_NOW, at('09:00')), { title: 'Подтвердить с 10:00', disabled: true });
  assert.deepEqual(confirmButton(block, true, false, SERVER_NOW, at('10:00')), { title: 'Подтвердить', disabled: false });
  // Подтверждение ждёт связи — кнопки нет (раньше — «Подтвердить с 10:00» и после 10:00)
  assert.equal(confirmButton(block, false, true, SERVER_NOW, at('11:00')), null);
  // Подтверждать нечего, а 10:00 уже наступило — кнопки нет
  assert.equal(confirmButton(block, false, false, SERVER_NOW, at('11:00')), null);
  // Загружена раньше дня задания (confirm_from нет) — кнопки нет
  assert.equal(confirmButton({ ...block, confirm_from: null }, false, false, SERVER_NOW, at('09:00')), null);
  // Прошлое задание: «с 10:00» не показывается и до 10:00 следующего дня
  assert.equal(confirmButton({ ...block, date: '2026-11-18' }, false, false, SERVER_NOW, at('08:00')), null);
  // Пояс организации неизвестен — подпись, как раньше
  assert.deepEqual(confirmButton(block, false, false, null, at('11:00')), { title: 'Подтвердить с 10:00', disabled: true });
  assert.equal(confirmButton(null, true, false, SERVER_NOW, at('11:00')), null);
});

test('подтверждение в очереди: «Подтверждено» — у того, что подтверждали (П-ЗД-42, П-СМ-21а)', () => {
  const block = { drivers: [{ id: 40 }, { id: 50 }] };
  const outbox = [
    { kind: 'mark', taskId: null, body: {} },
    { kind: 'confirm', taskId: 7, body: { staff_ids: null, shown_staff_ids: null, driver_staff_ids: [50], driver: true } },
    { kind: 'confirm', taskId: '8', body: { staff_ids: [], shown_staff_ids: [], driver_staff_ids: [], driver: false } },
  ];
  assert.deepEqual(pendingConfirm(outbox, 7, block), { brigade: false, drivers: [50] });
  assert.deepEqual(pendingConfirm(outbox, 8, block), { brigade: true, drivers: [] });
  assert.equal(pendingConfirm(outbox, 9, block), null);
  assert.equal(pendingConfirm(null, 7, block), null);
});

test('запись очереди до списка водителей ({driver: true}) — водитель показанной машины, первый в блоке (задача 15)', () => {
  const old = [{ kind: 'confirm', taskId: 7, body: { staff_ids: null, shown_staff_ids: null, driver: true } }];
  assert.deepEqual(pendingConfirm(old, 7, { drivers: [{ id: 40 }, { id: 50 }] }), { brigade: false, drivers: [40] });
  assert.deepEqual(pendingConfirm(old, 7, { driver: { id: 40 } }), { brigade: false, drivers: [40] });
  // Водителей уже нет (технику убрали) — «Подтверждено» не у кого; сервер ответит «В задании нет водителя»
  assert.deepEqual(pendingConfirm(old, 7, { drivers: [] }), { brigade: false, drivers: [] });
  assert.deepEqual(pendingConfirm(old, 7, null), { brigade: false, drivers: [] });
  const brigadeOnly = [{ kind: 'confirm', taskId: 7, body: { staff_ids: [1], shown_staff_ids: [1], driver: false } }];
  assert.deepEqual(pendingConfirm(brigadeOnly, 7, { drivers: [{ id: 40 }] }), { brigade: true, drivers: [] });
});

test('сервер не принял действие без связи — заголовок по виду действия (п. 9.3)', () => {
  assert.equal(outboxRejectedTitle({ kind: 'mark' }), 'Отметка не принята');
  assert.equal(outboxRejectedTitle({ kind: 'crew' }), 'Заявка состава не принята');
  assert.equal(outboxRejectedTitle({ kind: 'confirm' }), 'Не подтверждено');
});

test('значок с 17:00: открытый экран обновляется в 17:00 по времени организации, после — завтра в 17:00 (П-ЗД-44)', () => {
  assert.equal(BADGE_FROM, '17:00');
  assert.equal(untilOrgTime(BADGE_FROM, SERVER_NOW, at('16:00')), 60 * 60000);
  assert.equal(untilOrgTime(BADGE_FROM, SERVER_NOW, at('16:59')), 60000);
  assert.equal(untilOrgTime(BADGE_FROM, SERVER_NOW, at('17:00')), 24 * 60 * 60000);
  assert.equal(untilOrgTime(BADGE_FROM, SERVER_NOW, at('18:00')), 23 * 60 * 60000);
  // Телефон в другом поясе: считается по смещению организации
  assert.equal(untilOrgTime(BADGE_FROM, '2026-11-19T07:00:00+05:00', Date.parse('2026-11-19T11:00:00Z')), 60 * 60000);
  assert.equal(untilOrgTime(BADGE_FROM, null, at('16:00')), null);
});

// Смена и техника (правки 14.12, задачи 12, 13, 16): время изменения — без пояса, по часам телефона, как в formatStamp
const person = (id, name) => ({ id, name });

test('люди смены: весь состав с состояниями, зелёные — отметившиеся и засчитанные, шильдики заявившего и задачи 16', () => {
  const block = {
    brigade: {
      status: 'unconfirmed',
      declared_by: person(1, 'Забавин Андрей Викторович'),
      crew: [{ id: 1, name: 'Забавин Андрей Викторович', in_crew: true, offline: true }, { id: 2, name: 'Дашков Сергей Иванович', in_crew: false, time_unverified: true }],
      members: [
        { id: 1, name: 'Забавин Андрей Викторович', state: 'marked', not_confirmed_by: null },
        { id: 2, name: 'Дашков Сергей Иванович', state: 'not_confirmed', not_confirmed_by: person(1, 'Забавин Андрей Викторович') },
        { id: 3, name: 'Петров Пётр', state: 'none', not_confirmed_by: null },
      ],
    },
  };
  assert.deepEqual(shiftMembers(block), [
    { id: 1, name: 'Забавин Андрей Викторович', marked: true, pills: ['Заявил смену'], marks: ['без связи'], checkable: true },
    // «Нет в заявке» — это шильдик «Выход не подтверждён: <заявивший>»; флажка нет — его нет в теле подтверждения
    { id: 2, name: 'Дашков Сергей Иванович', marked: false, pills: ['Выход не подтверждён: Забавин А. В.'], marks: ['время не проверено'], checkable: false },
    { id: 3, name: 'Петров Пётр', marked: false, pills: [], marks: [], checkable: false },
  ]);
  // Флажки — ровно те, кто уходит в подтверждение
  assert.deepEqual(confirmBody(block, [1, 2], [], { brigade: true, drivers: [] }).shown_staff_ids,
    shiftMembers(block).filter((m) => m.checkable).map((m) => m.id));
  // Подтверждённая смена: засчитанные зелёные, без пометок у того, кто не подтверждает
  const confirmed = { brigade: { status: 'confirmed', crew: [person(5, 'Иванов Иван')], members: [{ ...person(5, 'Иванов Иван'), state: 'confirmed', not_confirmed_by: null }] } };
  assert.deepEqual(shiftMembers(confirmed).map((m) => [m.marked, m.marks, m.checkable]), [[true, [], true]]);
  // Будущий день — все серые, флажков нет; пустой состав
  assert.deepEqual(shiftMembers({ brigade: { crew: [], members: [{ ...person(7, 'Сидоров Сидор'), state: 'none', not_confirmed_by: null }] } })
    .map((m) => [m.marked, m.checkable]), [[false, false]]);
  assert.deepEqual(shiftMembers({ brigade: { crew: [], members: [] } }), []);
  assert.deepEqual(shiftMembers({ brigade: null, driver: {} }), []);
  assert.deepEqual(shiftMembers(null), []);
});

test('старый сервер без members: видимый состав, все зелёные, пометки подтверждающему как раньше', () => {
  const block = {
    brigade: {
      status: 'unconfirmed',
      declared_by: person(1, 'Забавин Андрей'),
      crew: [{ id: 1, name: 'Забавин Андрей', in_crew: true }, { id: 2, name: 'Дашков Сергей', in_crew: false, offline: true }],
    },
  };
  assert.deepEqual(shiftMembers(block), [
    { id: 1, name: 'Забавин Андрей', marked: true, pills: ['Заявил смену'], marks: [], checkable: true },
    { id: 2, name: 'Дашков Сергей', marked: true, pills: [], marks: ['нет в заявке', 'без связи'], checkable: false },
  ]);
});

test('«Выход не подтверждён»: кто не включил или не подтвердил; снят в ТУРВ — без ФИО (задача 16)', () => {
  assert.equal(memberNote({ state: 'not_confirmed', not_confirmed_by: person(9, 'Миляев Алексей Викторович') }), 'Выход не подтверждён: Миляев А. В.');
  assert.equal(memberNote({ state: 'not_confirmed', not_confirmed_by: null }), 'Выход не подтверждён');
  assert.equal(memberNote({ state: 'marked', not_confirmed_by: null }), null);
  assert.equal(memberNote({ state: 'none' }), null);
  assert.equal(memberNote(undefined), null);
});

test('«Изменено» у смены: исправлено после подтверждения или до него без подтверждения; старый сервер — без времени (задача 13)', () => {
  const changed = { changed_by: person(4, 'Админов Админ'), changed_at: '2026-12-15T11:20:00' };
  assert.equal(changedText(changed.changed_by, changed.changed_at), 'Изменено: Админов А., 15.12 11:20');
  assert.equal(changedText(changed.changed_by, null), 'Изменено: Админов А.');
  // Не подтверждена — видно
  assert.equal(shiftChangedText({ status: 'unconfirmed', confirmed_at: null, ...changed }), 'Изменено: Админов А., 15.12 11:20');
  // Подтверждена позже исправления — исправление перекрыто подтверждением
  assert.equal(shiftChangedText({ status: 'confirmed', confirmed_at: '2026-12-15T12:00:00', ...changed }), null);
  // Исправлено после подтверждения — видны и подтвердивший, и изменивший
  assert.equal(shiftChangedText({ status: 'confirmed', confirmed_at: '2026-12-15T10:30:00', ...changed }), 'Изменено: Админов А., 15.12 11:20');
  // Старый сервер: времени нет — как раньше
  assert.equal(shiftChangedText({ status: 'confirmed', confirmed_at: '2026-12-15T12:00:00', changed_by: changed.changed_by }), 'Изменено: Админов А.');
  assert.equal(shiftChangedText({ status: 'confirmed', changed_by: null }), null);
  assert.equal(shiftChangedText(null), null);
});

test('строка водителя: «Подтвердил» шильдиком, «Изменено» с временем, остальное статусом (задача 13)', () => {
  assert.deepEqual(driverNote({ status: 'confirmed', confirmed_by: person(3, 'Руденко Роман') }), { pill: 'Подтвердил Руденко Р.', text: null });
  assert.deepEqual(driverNote({ status: 'changed', changed_by: person(4, 'Админов Админ'), changed_at: '2026-12-15T11:20:00' }),
    { pill: null, text: 'Изменено: Админов А., 15.12 11:20' });
  assert.deepEqual(driverNote({ status: 'changed', changed_by: person(4, 'Админов Админ') }), { pill: null, text: 'Изменено: Админов А.' });
  assert.deepEqual(driverNote({ status: 'not_marked' }), { pill: null, text: 'Не отметился' });
  assert.deepEqual(driverNote({ status: 'in_brigade' }), { pill: null, text: 'Отметился в бригаде' });
  assert.deepEqual(driverNote({ status: 'unconfirmed' }), { pill: null, text: 'Не подтверждён' });
  assert.deepEqual(driverNote(null), { pill: null, text: null });
});

test('«Согласовать» сначала подтверждает выбранное, если можно и не ждёт связи (задачи 13, 15)', () => {
  const block = {
    brigade: { crew: [{ id: 1 }, { id: 2 }, { id: 3, in_crew: false }] },
    driver: { id: 9, status: 'unconfirmed' },
    drivers: [{ id: 9, status: 'unconfirmed' }, { id: 11, status: 'unconfirmed' }],
  };
  const both = { brigade: true, drivers: [9, 11] };
  const driversOnly = { brigade: false, drivers: [9, 11] };
  const shift = (can, checked, checkedDrivers, pending = false) => ({ can, checked, checkedDrivers, pending });
  assert.deepEqual(confirmBeforeApprove(block, shift(both, [1], []), true),
    { staff_ids: [1], shown_staff_ids: [1, 2], driver_staff_ids: [], driver: false });
  assert.deepEqual(confirmBeforeApprove(block, shift(both, [], [11]), true),
    { staff_ids: [], shown_staff_ids: [1, 2], driver_staff_ids: [11], driver: true });
  assert.deepEqual(confirmBeforeApprove(block, shift(driversOnly, [], [9, 11]), true),
    { staff_ids: null, shown_staff_ids: null, driver_staff_ids: [9, 11], driver: true });
  // Смену подтверждать нельзя, водителей сняли — подтверждать нечего (сервер ответил бы «Нечего подтверждать»)
  assert.equal(confirmBeforeApprove(block, shift(driversOnly, [], []), true), null);
  // Подтверждать нельзя (нет права, уже подтверждено, до 10:00) или прежнее ждёт связи — только согласование
  assert.equal(confirmBeforeApprove(block, shift({ brigade: false, drivers: [] }, [1], [9]), true), null);
  assert.equal(confirmBeforeApprove(block, shift(both, [1], [9], true), true), null);
  assert.equal(confirmBeforeApprove(null, shift(both, [], [9]), true), null);
  // Блок из сохранённой карточки: состав мог измениться — согласование без подтверждения
  assert.equal(confirmBeforeApprove(block, shift(both, [1], [9]), false), null);
});

test('своя кнопка «Подтвердить» в окне отчёта — когда «Согласовать» нет, неактивна или блок не с сервера (задача 13)', () => {
  const now = { title: 'Подтвердить', disabled: false };
  const later = { title: 'Подтвердить с 10:00', disabled: true };
  assert.equal(reportConfirmButton(now, true, true), null);
  assert.equal(reportConfirmButton(now, false, true), now);
  assert.equal(reportConfirmButton(now, true, false), now);
  assert.equal(reportConfirmButton(later, true, true), later);
  assert.equal(reportConfirmButton(null, false, false), null);
});

// Машины задания (задача 15): у водителя машины id — запись ERP «Водители», staff_id — сотрудник; в блоке выхода id — сотрудник
const crane = { id: 2, name: 'Кран', plate: 'А1', driver: { id: 4, staff_id: 40, name: 'Исиков Кирилл Владимирович', assigned: true } };
const kamaz = { id: 3, name: 'Камаз 819', plate: 'М819', driver: { id: 5, staff_id: 50, name: 'Гайдов Антон', assigned: false } };
const drill = { id: 6, name: 'БКМ', plate: null, driver: null };
const entry = (id, extra = {}) => ({ id, name: `Сотрудник ${id}`, status: 'unconfirmed', ...extra });

test('техника: на каждую машину «Техника» без номера и «Водитель» со своей записью блока (задача 15)', () => {
  const rows = vehicleRows([crane, kamaz, drill], [entry(40), entry(50, { status: 'confirmed' })]);
  assert.deepEqual(rows.map((row) => [row.key, row.title, row.value, row.warning, row.driver?.id ?? null]), [
    ['v2', 'Кран', 'Исиков К. В.', null, 40],
    ['v3', 'Камаз 819', 'Гайдов А.', 'Водитель не закреплён за этой машиной', 50],
    ['v6', 'БКМ', 'Без водителя', null, null],
  ]);
  assert.equal(rows[1].driver.status, 'confirmed');
  // Блока выхода нет (нет ни бригады, ни водителей) или он ещё не загружен — строки без статусов и флажков
  assert.deepEqual(vehicleRows([crane], blockDrivers(null)).map((row) => [row.value, row.driver]), [['Исиков К. В.', null]]);
  assert.deepEqual(vehicleRows([], []), []);
});

test('техника: один водитель на двух машинах — статус и флажок у первой; водитель блока без машины — своей строкой (задача 15)', () => {
  const twice = vehicleRows([crane, { ...kamaz, driver: { ...crane.driver, assigned: false } }], [entry(40)]);
  assert.deepEqual(twice.map((row) => [row.title, row.value, row.driver?.id ?? null]), [['Кран', 'Исиков К. В.', 40], ['Камаз 819', 'Исиков К. В.', null]]);
  // Список машин устарел, а блок свежий: водитель всё равно виден — флажок не стоит у того, кого нет на экране
  const stale = vehicleRows([crane], [entry(40), entry(50, { name: 'Гайдов Антон Викторович' })]);
  assert.deepEqual(stale.map((row) => [row.key, row.title, row.value, row.driver?.id ?? null]), [['v2', 'Кран', 'Исиков К. В.', 40], ['d50', null, 'Гайдов А. В.', 50]]);
  // Старый сервер: одна машина из прежних полей, водитель блока — из прежнего driver
  const old = { vehicle: { id: 2, name: 'Кран', plate: 'А1' }, driver: crane.driver };
  assert.deepEqual(vehicleRows(reportVehicles(null, old), blockDrivers({ driver: entry(40) })).map((row) => row.driver?.id), [40]);
});

test('окно согласования: машины из карточки, с которой пришёл блок выхода; карточки нет — из перехода (задача 15)', () => {
  const opened = { id: 1, vehicles: [crane] };
  const card = { task: { id: 1, vehicles: [crane, kamaz] }, attendance: { drivers: [entry(40), entry(50)] } };
  assert.deepEqual(reportVehicles(card, opened), [crane, kamaz]);
  // Строка у каждого водителя блока, у каждого — своя машина
  assert.deepEqual(vehicleRows(reportVehicles(card, opened), blockDrivers(card.attendance)).map((row) => [row.title, row.driver.id]), [['Кран', 40], ['Камаз 819', 50]]);
  assert.deepEqual(reportVehicles(null, opened), [crane]);
  assert.deepEqual(reportVehicles(null, undefined), []);
});
