/**
 * Логика отчёта по заданию (ТЗ, раздел 8) без React: статусы, позиции, превышение проекта и работы вне плана по
 * правам 11–14, какие кнопки показать, тело запроса
 */
import { formatQuantity, formatReadiness, formatStamp, shortName, workTitle } from './tasks.js';

export const REPORT_STATUS = {
  draft: 'Черновик',
  submitted: 'Отправлен',
  approved: 'Согласован',
  rejected: 'Отклонён',
};

export const reportStatusTitle = (status) => REPORT_STATUS[status] || 'Нет отчёта';

/**
 * Отметка в плане-графике (FR9-026): статус отчёта; «нет отчёта» у прошедшего задания без предоставленного
 * (П-ЗД-37). tone — цвет темы: danger, accent, success, muted
 */
export const reportMark = (mark) => {
  if (!mark) return null;
  if (!mark.status) return { title: 'Нет отчёта', tone: mark.missing ? 'danger' : 'muted' };
  const tone = mark.missing ? 'danger' : ({ approved: 'success', submitted: 'accent', rejected: 'danger' }[mark.status] || 'muted');
  return { title: REPORT_STATUS[mark.status], tone };
};

/** Число из поля: «12,5» → 12.5; пусто → null; не число → NaN */
export const parseNumber = (text) => {
  const value = String(text ?? '').replace(/\s/g, '').replace(',', '.').replace('%', '');
  if (value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : NaN;
};

/** Процент 0–100 или null; ошибка — текстом */
export const checkPercent = (text) => {
  const value = parseNumber(text);
  if (value === null) return { value: null };
  if (Number.isNaN(value) || value < 0 || value > 100) return { error: 'Процент — число от 0 до 100' };
  return { value: Math.round(value * 100) / 100 };
};

export const percentText = (value) => (value === null || value === undefined ? '' : String(value).replace('.', ','));

/**
 * Что пользователь делает с отчётом: create — создаёт, edit — правит свой несогласованный, approve — согласует чужой
 * (или свой, если он и заявитель, и согласующий), correct — правит согласованный (право 10), view — только смотрит
 */
export const reportMode = (report, abilities = {}) => {
  if (!report) return abilities.create ? 'create' : 'view';
  if (abilities.edit) return 'edit';
  if (abilities.approve) return 'approve';
  if (abilities.correct) return 'correct';
  return 'view';
};

/** Строки редактора: из отчёта; нового — из видов работ задания (П-ФК-04: можно добавить из плана объекта) */
export const rowsFrom = (report, task, mode) => {
  if (!report) {
    return (task?.works || []).map((work) => ({ work_type_id: work.work_type_id, name: work.name, unit: work.unit, declared: null, approved: null, quantity: '' }));
  }
  return (report.items || []).map((item) => {
    // Согласующий и правка согласованного вводят согласованное (по умолчанию — заявленное), автор — заявленное
    const value = mode === 'approve' || mode === 'correct' ? (item.approved ?? item.declared) : item.declared;
    return { ...item, quantity: value === null || value === undefined ? '' : String(value).replace('.', ',') };
  });
};

/**
 * Поля экрана из отчёта; неотправленное своё из очереди (и не принятое сервером) — поверх, если пользователь снова
 * автор: открывается то, что заполнили (П-ФК-44; Журнал, этап 5, п. 7)
 */
export const reportFields = (next, task, queued) => {
  const mode = reportMode(next.report, next.abilities);
  const base = rowsFrom(next.report, task, mode);
  const body = queued?.body;
  if (body && (mode === 'create' || mode === 'edit')) {
    const names = new Map([...base, ...(next.context?.plan || [])].map((row) => [Number(row.work_type_id), row]));
    return {
      rows: body.items.map((item) => ({ ...(names.get(Number(item.work_type_id)) || {}), work_type_id: item.work_type_id, quantity: item.quantity === null ? '' : String(item.quantity).replace('.', ',') })),
      form: { text: body.text || '', taskPercent: percentText(body.task_percent), objectPercent: percentText(body.object_percent) },
    };
  }
  // Согласующий — по умолчанию заявленное; правка согласованного — только согласованное: пустое не заменяется
  // заявленным (находка 42)
  const pick = (percent) => (mode === 'approve' ? percent?.approved ?? percent?.declared : mode === 'correct' ? percent?.approved : percent?.declared);
  return {
    rows: base,
    form: {
      text: next.report?.text || '',
      taskPercent: percentText(next.report ? pick(next.report.task_percent) : null),
      objectPercent: percentText(next.report ? pick(next.report.object_percent) : next.context?.readiness),
    },
  };
};

/**
 * Проверка позиции по плану объекта и согласованному (П-ФК-20, П-ФК-21): превышение и работа вне плана; у объекта
 * без плана не проверяется (П-ФК-04). approving — права согласовать (12, 14), иначе заявить (11, 13).
 */
export const checkRow = (row, context, abilities = {}, approving = false) => {
  const quantity = parseNumber(row.quantity);
  const plan = context?.plan;
  const planItem = plan ? plan.find((item) => Number(item.work_type_id) === Number(row.work_type_id)) : null;
  const done = Number(context?.approved?.[row.work_type_id] ?? context?.approved?.[String(row.work_type_id)] ?? 0);
  const result = {
    quantity,
    invalid: Number.isNaN(quantity) || (quantity !== null && quantity < 0),
    planned: planItem ? Number(planItem.quantity) : null,
    done,
    offPlan: !!plan && !planItem,
    overage: false,
    blocked: false,
  };
  if (planItem && quantity > 0 && Math.round((done + quantity) * 1000) / 1000 > Number(planItem.quantity)) result.overage = true;
  const canOverage = approving ? abilities.approve_overage : abilities.declare_overage;
  const canOffPlan = approving ? abilities.approve_off_plan : abilities.declare_off_plan;
  result.blocked = (result.overage && !canOverage) || (result.offPlan && !canOffPlan);
  return result;
};

/** Предупреждение у позиции — текстом, как требует ТЗ (П-ФК-20) */
export const rowWarning = (check) => {
  if (check.offPlan) return 'Нет в плане объекта';
  if (check.overage) return 'Больше проекта';
  return null;
};

/**
 * Подпись под позицией: план объекта и согласовано по объекту (ИС-ФК-10). own — количество самого отчёта, если он
 * уже согласован (накопительный факт включает его)
 */
export const rowPlanText = (row, check, own = 0) => {
  const parts = [];
  if (check.planned !== null) parts.push(`План: ${formatQuantity(check.planned, row.unit)}`);
  parts.push(`Согласовано: ${formatQuantity(Math.round((check.done + (Number(own) || 0)) * 1000) / 1000, row.unit)}`);
  return parts.join(' · ');
};

/**
 * Какие решения доступны в текущем содержимом: «Согласовать» — если вправе согласовать и нет запрета по правам 12/14;
 * иначе заявитель «Отправить» (П-ФК-13, раздел 12, п. 26)
 */
export const decisionButtons = ({ report, mode, abilities = {}, rows, context }) => {
  const declareBlocked = rows.some((row) => checkRow(row, context, abilities, false).blocked);
  const approveBlocked = rows.some((row) => checkRow(row, context, abilities, true).blocked);
  const status = report?.status || null;
  if (mode === 'create' || mode === 'edit') {
    const canApprove = abilities.approver && (mode === 'create' || abilities.approve) && !approveBlocked;
    return {
      save: true,
      approve: canApprove,
      submit: !canApprove && status !== 'submitted',
      submitBlocked: declareBlocked,
      reject: false,
    };
  }
  if (mode === 'approve') {
    return { save: false, approve: true, approveBlocked, submit: false, reject: !!abilities.reject };
  }
  return { save: false, approve: false, submit: false, reject: false };
};

/**
 * Тихое обновление экрана отчёта (права или состав бригад изменились в ERP, П-ПР-24): режим и редакция те же —
 * введённое остаётся, обновляются права и сведения; иначе поля заново из отчёта (согласующий не согласует
 * редакцию, которой не видел)
 */
export const keepsReportInput = (prev, next) => !!prev
  && reportMode(prev.report, prev.abilities) === reportMode(next.report, next.abilities)
  && (prev.report?.revision ?? null) === (next.report?.revision ?? null);

/**
 * Тихий ответ старше показанного: запрос ушёл до сохранения или согласования, а пришёл после их ответа — не применять,
 * иначе на экран вернулась бы прежняя редакция
 */
export const staleReportReply = (prev, next) => !!prev?.report && !!next?.report
  && (next.report.revision ?? 0) < (prev.report.revision ?? 0);

/**
 * Ответ на своё фото или на изменение из очереди, пока в полях может быть несохранённое (ИС-ФК-01, П-ФК-13, ИС-ФК-05):
 * введённое и правка согласованного остаются, отчёт и фото — из ответа. Автор правит свой отчёт (и после создания
 * черновика из очереди): другие меняют его только решением, а оно меняет режим. Согласующий и правка согласованного —
 * если после показанной редакции в отчёте только это действие; иначе поля заново из отчёта (согласующий не согласует
 * редакцию, которой не видел). Новое фото и удаление фото — ровно одна редакция; повтор выгрузки, на который сервер
 * вернул принятое раньше (photo_id), редакцию не меняет — только если это фото уже показано
 */
export const keepsInputOnReply = (prev, next) => {
  if (!prev || !next?.report) return false;
  const was = reportMode(prev.report, prev.abilities);
  const now = reportMode(next.report, next.abilities);
  if (now === 'edit') return was === 'edit' || was === 'create';
  if (now !== was || (now !== 'approve' && now !== 'correct')) return false;
  const step = (next.report.revision ?? 0) - (prev.report?.revision ?? 0);
  const shown = next.photo_id !== undefined && next.photo_id !== null
    && (prev.report?.photos || []).some((photo) => Number(photo.id) === Number(next.photo_id));
  return step === (shown ? 0 : 1);
};

/** Неотправленное своё для полей после ответа очереди: сохранение, на которое пришёл ответ, уже в отчёте */
export const queuedAfterReply = (pendingSave, item) => (pendingSave && pendingSave.uuid !== item?.uuid ? pendingSave : null);

/** Введённое поверх строк из ответа: свои количества и состав строк, остальное (заявлено, кем изменено) — из отчёта */
export const keepRowsInput = (rows, base) => {
  const fresh = new Map(base.map((row) => [Number(row.work_type_id), row]));
  return rows.map((row) => ({ ...(fresh.get(Number(row.work_type_id)) || row), quantity: row.quantity }));
};

/** Тело запроса: позиции и проценты из полей */
export const reportBody = (rows, form) => ({
  text: form.text?.trim() ? form.text : null,
  task_percent: checkPercent(form.taskPercent).value ?? null,
  object_percent: checkPercent(form.objectPercent).value ?? null,
  items: rows.map((row) => ({ work_type_id: row.work_type_id, quantity: parseNumber(row.quantity) })),
});

/** Ошибка заполнения перед отправкой; null — можно отправлять */
export const validateReport = (rows, form, requireQuantity) => {
  for (const row of rows) {
    const value = parseNumber(row.quantity);
    if (Number.isNaN(value) || (value !== null && value < 0)) return `${row.name || 'Вид работ'}: количество — число не меньше нуля`;
    if (requireQuantity && value === null) return 'Укажите количество в каждой позиции';
  }
  return checkPercent(form.taskPercent).error || checkPercent(form.objectPercent).error || null;
};

/** Виды работ для добавления: из плана объекта, остальные из справочника — если плана нет или есть право (П-ФК-04) */
export const workSections = (context, catalog, rows, canOffPlan) => {
  const used = new Set(rows.map((row) => Number(row.work_type_id)));
  const plan = context?.plan;
  const planIds = new Set((plan || []).map((item) => Number(item.work_type_id)));
  const sections = [];
  if (plan) {
    sections.push({
      key: 'plan',
      title: 'План объекта',
      data: plan.filter((item) => !used.has(Number(item.work_type_id))).map((item) => ({
        key: `p${item.work_type_id}`,
        work: { work_type_id: item.work_type_id, name: item.name, unit: item.unit },
        title: item.name,
        subtitle: `План: ${formatQuantity(item.quantity, item.unit)}`,
        search: item.name,
      })),
    });
  }
  if (!plan || canOffPlan) {
    sections.push({
      key: 'catalog',
      title: plan ? 'Справочник' : null,
      data: (catalog || []).filter((type) => !used.has(Number(type.id)) && !planIds.has(Number(type.id))).map((type) => ({
        key: `c${type.id}`,
        work: { work_type_id: type.id, name: type.name, unit: type.unit },
        title: type.name,
        subtitle: type.unit,
        search: type.name,
      })),
    });
  }
  return sections.filter((section) => section.data.length);
};

/**
 * «Согласовал: Сидоров С., 18.11 10:05»: без времени — только ФИО, автор удалён — только время; нет ни того, ни
 * другого — null
 */
const signed = (title, person, iso) => {
  const parts = [shortName(person?.name), formatStamp(iso)].filter(Boolean);
  return parts.length ? `${title}: ${parts.join(', ')}` : null;
};

const approvedBy = (report) => report?.status === 'approved' && report.decided_by && signed('Согласовал', report.decided_by, report.decided_at);

/** Кто согласовал отчёт и кто потом изменил (любая правка согласованного) — в шапке отчёта */
export const reportDecision = (report) => [
  approvedBy(report),
  report?.edited_by && signed('Изменено', report.edited_by, report.edited_at),
].filter(Boolean);

/** «Кто что сделал» в шапке отчёта (П-ФК-19) */
export const reportPeople = (report) => [
  report?.author && signed('Создал', report.author),
  report?.submitted_by && signed('Заявил', report.submitted_by, report.submitted_at),
  report?.status === 'rejected' && report.decided_by && signed('Отклонил', report.decided_by, report.decided_at),
  ...reportDecision(report),
].filter(Boolean);

/** Количество для сравнения: согласованное с заданием без ошибок дробей; нет — 0 */
const thousandths = (value) => Math.round((Number(value) || 0) * 1000);

/**
 * Строки отчёта в карточке задания (правки 14.12, задача 18) плашками: не согласован — строки отчёта по порядку с
 * заявленным количеством, без значков; согласован — сначала работы задания по порядку задания: done (галочка) —
 * согласовано не меньше задания, у работы без количества — больше нуля, иначе short (крестик); потом строки не из
 * задания — extra (плюс), с согласованным 0 не показываются. На плашке — согласованное количество, у работы задания
 * без строки — только название. offPlan (серая) — in_plan строки отчёта, у работы задания без строки — работы задания
 *
 * @returns {{key: string, title: string, offPlan: boolean, mark: 'done'|'short'|'extra'|null}[]}
 */
export const reportCardRows = (report, works) => {
  const items = report?.items || [];
  if (report?.status !== 'approved') {
    return items.map((item) => ({ key: `r${item.work_type_id}`, title: workTitle({ ...item, quantity: item.declared }), offPlan: item.in_plan === false, mark: null }));
  }
  const byId = new Map(items.map((item) => [Number(item.work_type_id), item]));
  const taskWorks = works || [];
  const inTask = new Set(taskWorks.map((work) => Number(work.work_type_id)));
  const planned = taskWorks.map((work) => {
    const item = byId.get(Number(work.work_type_id));
    const approved = thousandths(item?.approved);
    const hasQuantity = work.quantity !== null && work.quantity !== undefined;
    return {
      key: `t${work.work_type_id}`,
      // Вида работ нет в справочнике ERP (name, unit — null) — название и единица из задания
      title: item ? workTitle({ name: item.name ?? work.name, unit: item.unit ?? work.unit, quantity: item.approved }) : work.name || 'Вид работ',
      offPlan: (item || work).in_plan === false,
      mark: !!item && (hasQuantity ? approved >= thousandths(work.quantity) : approved > 0) ? 'done' : 'short',
    };
  });
  const extra = items
    .filter((item) => !inTask.has(Number(item.work_type_id)) && thousandths(item.approved) > 0)
    .map((item) => ({ key: `r${item.work_type_id}`, title: workTitle({ ...item, quantity: item.approved }), offPlan: item.in_plan === false, mark: 'extra' }));
  return [...planned, ...extra];
};

/**
 * Блок «Отчёт» в карточке задания: под статусом — «Создал» у черновика и «Отклонил» у отклонённого; панель (строки,
 * текст, шильдики «Заявил» и «Согласовал», «Изменено») — если в отчёте есть строки или текст. Старый сервер (нет
 * items) — без панели, под статусом две последние строки «кто что сделал», как раньше
 */
export const reportCard = (report, works) => {
  if (!report) return { people: [], panel: null };
  if (!Array.isArray(report.items)) return { people: reportPeople(report).slice(-2), panel: null };
  return {
    people: [
      report.status === 'draft' && report.author && signed('Создал', report.author),
      report.status === 'rejected' && report.decided_by && signed('Отклонил', report.decided_by, report.decided_at),
    ].filter(Boolean),
    panel: report.items.length || report.text ? {
      rows: reportCardRows(report, works),
      text: report.text || null,
      submitted: report.submitted_by ? `Заявил ${shortName(report.submitted_by.name)}` : null,
      approved: report.status === 'approved' && report.decided_by ? `Согласовал ${shortName(report.decided_by.name)}` : null,
      edited: report.edited_by ? signed('Изменено', report.edited_by, report.edited_at) : null,
    } : null,
  };
};

/** Фото в отчёте — не больше 30, как на сервере (report-rules.ts, MAX_REPORT_PHOTOS) */
export const MAX_REPORT_PHOTOS = 30;

/**
 * Можно ли удалить фото: ждущее отправки (и не принятое сервером) убирается из очереди на телефоне — в любом режиме и
 * без связи (П-ФК-44), кроме выгружаемого сейчас (сервер может его уже принять); принятое сервером — по праву менять
 * фото и при связи
 */
export const photoRemovable = (photo, canPhotos, offline) => !!photo
  && (photo.pending ? !photo.sending : canPhotos && !offline);

/** Сколько фото ещё можно добавить: принятые сервером и ждущие в очереди считаются вместе */
export const photosLeft = (report, pending) => Math.max(
  0,
  MAX_REPORT_PHOTOS - (report?.photos?.length || 0) - (pending || []).filter((item) => item.kind === 'photo').length,
);

/** Отказ «Готовность уже изменена»: показанное значение устарело — перечитать и показать текущее */
export const readinessChanged = (error) => error?.response?.data?.reason === 'readiness_changed';

/** Объект с текущей готовностью из перечитанного списка объектов; нет в списке — как был */
export const withFreshReadiness = (object, items) => {
  const fresh = (items || []).find((item) => Number(item.id) === Number(object?.id));
  return fresh ? { ...object, readiness: fresh.readiness ?? null } : object;
};

/** Процент для шкалы: «30 %», предварительный — с пометкой (П-ФК-30) */
export const scaleText = (value, approved) => {
  const text = formatReadiness(value ?? 0) || '0 %';
  return approved ? text : `${text} · предварительно`;
};

/**
 * Процент задания под шкалой: «· предварительно» — только у отправленного отчёта (П-ФК-30); черновик и отклонённый на
 * шкалу не влияют; согласованный без процента — 0 % (находка 42)
 */
export const taskScaleText = (report, progress) => scaleText(progress?.task_percent, !!progress?.task_percent_approved || report?.status !== 'submitted');

/** Позиция задания: пометка — только у заявленного количества (в том числе 0) несогласованного отчёта */
export const workScaleText = (work, unit) => `${formatQuantity(work.done ?? 0, null)} из ${formatQuantity(work.quantity, unit)}${!work.approved && work.done !== null && work.done !== undefined ? ' · предварительно' : ''}`;

/** Шкала зелёная: 100 % и больше, у задания — только согласованные (правки 14.12, задача 19) */
export const scaleDone = (value, approved) => !!approved && Number(value) >= 100;

/**
 * Под шкалой задания: кто согласовал отчёт; «Изменено» — только правка процента задания в согласованном отчёте
 * (правка фото, текста, строк видна в блоке «Отчёт»). Старый сервер (полей нет) — без «Изменено»
 */
export const taskScaleLines = (report, progress) => [
  approvedBy(report),
  signed('Изменено', progress?.task_percent_edited_by, progress?.task_percent_edited_at),
].filter(Boolean);

/**
 * Под шкалой объекта: предварительная готовность (П-ФК-30); последнее согласование отчёта, изменившее готовность, и
 * изменение после него — ФИО, «ERP» или, если автор удалён, только время. Старый сервер — только предварительная
 */
export const objectScaleLines = (progress) => [
  progress?.readiness_declared !== null && progress?.readiness_declared !== undefined && `${formatReadiness(progress.readiness_declared)} · предварительно`,
  signed('Согласовал', progress?.readiness_approved_by, progress?.readiness_approved_at),
  signed('Изменено', progress?.readiness_changed_by, progress?.readiness_changed_at),
].filter(Boolean);

const ACTIONS = {
  created: 'Создание отчёта',
  saved: 'Изменение',
  submitted: 'Отправка на согласование',
  approved: 'Согласование',
  rejected: 'Отклонение',
  corrected: 'Правка согласованного',
  photo_added: 'Добавлено фото',
  photo_removed: 'Удалено фото',
  author_locked: 'Смена исполнителя',
  deleted: 'Удаление',
};

/** Запись истории отчёта: что, подробности «было → стало» по количествам */
export const describeReportEntry = (entry) => {
  const title = ACTIONS[entry?.action] || 'Изменение';
  const details = [];
  const before = new Map((entry?.before?.items || []).map((item) => [item.work_type_id, item]));
  const after = new Map((entry?.after?.items || []).map((item) => [item.work_type_id, item]));
  const key = entry?.action === 'approved' || entry?.action === 'corrected' ? 'approved' : 'declared';
  if (entry?.before && entry?.after) {
    after.forEach((item, id) => {
      const was = before.get(id);
      const old = was ? (key === 'approved' && entry.action === 'approved' ? was.declared : was[key]) : null;
      if (!was || old !== item[key]) details.push(`${item.name}: ${formatQuantity(old, item.unit)} → ${formatQuantity(item[key], item.unit)}`);
    });
    before.forEach((item, id) => {
      if (!after.has(id)) details.push(`${item.name}: снято`);
    });
  }
  if (entry?.action === 'rejected' && entry?.after?.reject_comment) details.push(entry.after.reject_comment);
  return { title, actor: entry?.actor?.name ? shortName(entry.actor.name) : 'Система', details };
};

/**
 * Для каких заданий заранее сохранить экран отчёта, пока есть связь (п. 9.1, правило 1; раздел 12, п. 19): свои задания
 * дня — исполнитель (своя бригада или лично) или создатель — без согласованного отчёта, и «Нет отчёта». Задания дня —
 * первыми: за раз сохраняется не больше 10, и накопившиеся «Нет отчёта» не должны их отодвигать
 */
export const reportPrefetchIds = (tasks, me, due = []) => {
  const staffId = Number(me?.staff?.id);
  const brigades = new Set((me?.brigades || []).map((brigade) => Number(brigade.id)));
  const own = (task) => Number(task.creator?.id) === staffId || (task.executor?.type === 'brigade'
    ? brigades.has(Number(task.executor.brigade_id))
    : Number(task.executor?.staff_id) === staffId);
  const today = (tasks || []).filter((task) => own(task) && task.report?.status !== 'approved');
  return [...new Set([...today, ...(due || [])].map((task) => Number(task.id)).filter(Boolean))];
};

/** Запись истории выполнения объекта (П-ФК-34) */
export const describeObjectEntry = (entry) => {
  if (entry.type === 'readiness') {
    const choice = entry.choice === 'restore' ? ' · возвращена прежняя' : entry.choice === 'keep' ? ' · оставлена' : '';
    return {
      title: `Готовность: ${formatReadiness(entry.before) || 'не задана'} → ${formatReadiness(entry.after) || 'не задана'}`,
      details: [`${entry.source_title}${choice}`, ...(entry.reason ? [entry.reason] : [])],
      actor: entry.by?.name ? (entry.by.id ? shortName(entry.by.name) : entry.by.name) : '',
    };
  }
  // Заявленное и согласованное — раздельно (П-ФК-26); правка согласованного отчёта — с автором и временем
  const declared = (item) => (item.declared === null || item.declared === undefined ? '' : ` · заявлено ${formatQuantity(item.declared, item.unit)}`);
  return {
    title: 'Согласованный отчёт',
    details: (entry.items || []).map((item) => `${item.name}: ${formatQuantity(item.approved, item.unit)}${declared(item)}${item.edited ? ' · изменено' : ''}`),
    actor: [entry.submitted_by && `Заявил: ${shortName(entry.submitted_by.name)}`, entry.decided_by && `Согласовал: ${shortName(entry.decided_by.name)}`]
      .filter(Boolean).join(' · '),
    edited: entry.edited_by ? [`Изменено: ${shortName(entry.edited_by.name)}`, formatStamp(entry.edited_at)].filter(Boolean).join(', ') : null,
  };
};

// ---- Очередь отправки: данные, не принятые сервером (П-ФК-44, п. 9.1, правила 3–4) ----

/**
 * Что делать очереди с ошибкой отправки: нет связи или сервер просит подождать — остановиться до следующей попытки;
 * сбой сервера — отложить только это задание (порядок внутри задания сохраняется), остальные отправлять; ответ с
 * причиной — не принято
 */
export const outboxFailure = (status, offline) => {
  if (offline || !status || status === 429) return 'stop';
  if (status >= 500) return 'skip';
  return 'refuse';
};

/** Пауза до следующей попытки: после сбоев сервера подряд — вдвое дольше каждый раз, не больше 10 минут */
export const retryDelay = (serverFailures, base) => Math.min(base * 2 ** serverFailures, 600000);

/**
 * С отметкой «внесено без связи» (отказ по ней — уведомление автору, П-ФК-44) уходит только то, что ждало связи:
 * изменение отчёта попадает в очередь лишь без связи, фото — по отметке в элементе очереди
 */
export const sentOffline = (item) => item.kind === 'save' || !!item.offline;

/** Нет связи: всё, что ждёт отправки, внесено без связи. Нечего менять — та же очередь */
export const markOffline = (queue) => (queue.some((entry) => !entry.failed && !entry.offline)
  ? queue.map((entry) => (entry.failed || entry.offline ? entry : { ...entry, offline: true }))
  : queue);

/** Элемент очереди не принят: остаётся с причиной (текст и код отказа сервера) и больше сам не отправляется */
export const markRefused = (queue, uuid, error, reason = null) => queue.map((entry) => (
  entry.uuid === uuid ? { ...entry, failed: error, failedReason: reason } : entry
));

/**
 * Отчёт задания сохранён на сервере: непринятый прежний текст убирается; фото, не принятые потому, что отчёта ещё
 * не было (not_found), снова в отправку. Отказ по пределу фото или по праву остаётся с причиной, пока фото не удалят.
 * Нечего менять — та же очередь (без лишней записи на устройство).
 */
export const settleRefusedQueue = (queue, staffId, taskId) => {
  const settled = (entry) => Number(entry.staffId) === Number(staffId) && Number(entry.taskId) === Number(taskId)
    && entry.failed && (entry.kind === 'save' || entry.failedReason === 'not_found' || entry.failedReason === 'report_locked');
  if (!queue.some(settled)) return queue;
  return queue
    .filter((entry) => !(settled(entry) && entry.kind === 'save'))
    .map((entry) => {
      if (!settled(entry)) return entry;
      const { failed, failedReason, ...rest } = entry;
      return rest;
    });
};
