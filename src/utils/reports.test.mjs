import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkPercent, checkRow, decisionButtons, rowPlanText, describeObjectEntry, describeReportEntry, parseNumber, reportBody, reportMark, reportMode,
  reportDecision, reportPeople, rowsFrom, validateReport, workSections, markRefused, settleRefusedQueue, outboxFailure, retryDelay,
  keepRowsInput, keepsInputOnReply, photoRemovable, queuedAfterReply, reportFields, reportPrefetchIds, reportCard, reportCardRows,
  scaleDone, taskScaleLines, objectScaleLines, taskScaleText, workScaleText,
} from './reports.js';

const context = {
  plan: [{ work_type_id: 1, name: 'Опоры', unit: 'шт', quantity: 10 }],
  approved: { 1: 8 },
};

test('отметка в плане-графике: нет отчёта у прошедшего, статусы (FR9-026, П-ЗД-37)', () => {
  assert.equal(reportMark(null), null);
  assert.deepEqual(reportMark({ status: null, missing: false }), { title: 'Нет отчёта', tone: 'muted' });
  assert.deepEqual(reportMark({ status: null, missing: true }), { title: 'Нет отчёта', tone: 'danger' });
  assert.deepEqual(reportMark({ status: 'approved', missing: false }), { title: 'Согласован', tone: 'success' });
  assert.deepEqual(reportMark({ status: 'draft', missing: true }), { title: 'Черновик', tone: 'danger' });
});

test('числа и проценты из полей', () => {
  assert.equal(parseNumber('12,5'), 12.5);
  assert.equal(parseNumber(''), null);
  assert.ok(Number.isNaN(parseNumber('abc')));
  assert.deepEqual(checkPercent('85'), { value: 85 });
  assert.deepEqual(checkPercent(''), { value: null });
  assert.equal(checkPercent('101').error, 'Процент — число от 0 до 100');
});

test('режим: создать, свой, согласовать, правка согласованного, просмотр', () => {
  assert.equal(reportMode(null, { create: true }), 'create');
  assert.equal(reportMode(null, {}), 'view');
  assert.equal(reportMode({ status: 'draft' }, { edit: true, approve: true }), 'edit');
  assert.equal(reportMode({ status: 'submitted' }, { approve: true }), 'approve');
  assert.equal(reportMode({ status: 'approved' }, { correct: true }), 'correct');
  assert.equal(reportMode({ status: 'approved' }, {}), 'view');
});

test('строки: новый отчёт — из видов работ задания; согласующий видит заявленное в поле согласованного', () => {
  assert.deepEqual(rowsFrom(null, { works: [{ work_type_id: 1, name: 'Опоры', unit: 'шт', quantity: 4 }] }, 'create').map((r) => r.quantity), ['']);
  const report = { items: [{ work_type_id: 1, name: 'Опоры', unit: 'шт', declared: 6, approved: null }] };
  assert.equal(rowsFrom(report, null, 'edit')[0].quantity, '6');
  assert.equal(rowsFrom(report, null, 'approve')[0].quantity, '6');
  assert.equal(rowsFrom({ items: [{ ...report.items[0], approved: 5.5 }] }, null, 'correct')[0].quantity, '5,5');
});

test('превышение проекта и работы вне плана по правам 11–14; без плана не проверяется (П-ФК-04, П-ФК-21)', () => {
  const over = checkRow({ work_type_id: 1, quantity: '3' }, context, {}, false);
  assert.equal(over.overage, true);
  assert.equal(over.blocked, true);
  assert.equal(checkRow({ work_type_id: 1, quantity: '3' }, context, { declare_overage: true }).blocked, false);
  assert.equal(checkRow({ work_type_id: 1, quantity: '2' }, context, {}).overage, false);
  assert.equal(checkRow({ work_type_id: 1, quantity: '3' }, context, { declare_overage: true }, true).blocked, true);
  const off = checkRow({ work_type_id: 2, quantity: '1' }, context, { declare_off_plan: true });
  assert.deepEqual([off.offPlan, off.blocked], [true, false]);
  assert.deepEqual(checkRow({ work_type_id: 2, quantity: '500' }, { plan: null, approved: {} }, {}), {
    quantity: 500, invalid: false, planned: null, done: 0, offPlan: false, overage: false, blocked: false,
  });
});

test('кнопки: создатель с правом 8 — «Согласовать» вместо «Отправить», без права 12 — «Отправить» (П-ФК-13)', () => {
  const rows = [{ work_type_id: 1, quantity: '1' }];
  assert.deepEqual(decisionButtons({ report: null, mode: 'create', abilities: { approver: true }, rows, context }),
    { save: true, approve: true, submit: false, submitBlocked: false, reject: false });
  const overRows = [{ work_type_id: 1, quantity: '5' }];
  const both = decisionButtons({ report: null, mode: 'create', abilities: { approver: true, declare_overage: true }, rows: overRows, context });
  assert.deepEqual([both.approve, both.submit, both.submitBlocked], [false, true, false]);
  // Отправленный свой: только «Сохранить»; согласующий: «Отклонить» и «Согласовать»
  assert.deepEqual(decisionButtons({ report: { status: 'submitted' }, mode: 'edit', abilities: {}, rows, context }).submit, false);
  assert.deepEqual(decisionButtons({ report: { status: 'submitted' }, mode: 'approve', abilities: { reject: true }, rows, context }),
    { save: false, approve: true, approveBlocked: false, submit: false, reject: true });
});

test('тело запроса и проверка заполнения', () => {
  const rows = [{ work_type_id: 1, name: 'Опоры', quantity: '2,5' }, { work_type_id: 3, name: 'Кабель', quantity: '' }];
  assert.deepEqual(reportBody(rows, { text: ' ', taskPercent: '30', objectPercent: '' }), {
    text: null, task_percent: 30, object_percent: null, items: [{ work_type_id: 1, quantity: 2.5 }, { work_type_id: 3, quantity: null }],
  });
  assert.equal(validateReport(rows, {}, false), null);
  assert.equal(validateReport(rows, {}, true), 'Укажите количество в каждой позиции');
  assert.equal(validateReport([{ name: 'Опоры', quantity: '-1' }], {}, false), 'Опоры: количество — число не меньше нуля');
});

test('виды работ: план объекта, справочник — без плана или по праву (П-ОБ-33)', () => {
  const catalog = [{ id: 1, name: 'Опоры', unit: 'шт' }, { id: 2, name: 'Демонтаж', unit: 'шт' }];
  assert.deepEqual(workSections(context, catalog, [], false).map((s) => s.key), ['plan']);
  assert.deepEqual(workSections(context, catalog, [], true).map((s) => [s.key, s.data.map((d) => d.work.work_type_id)]), [['plan', [1]], ['catalog', [2]]]);
  assert.deepEqual(workSections({ plan: null }, catalog, [{ work_type_id: 2 }], false).map((s) => s.data.map((d) => d.title)), [['Опоры']]);
});

test('шапка: кто создал, заявил, согласовал, изменил (П-ФК-19)', () => {
  const lines = reportPeople({
    status: 'approved',
    author: { name: 'Петров Пётр' },
    submitted_by: { name: 'Петров Пётр' },
    submitted_at: null,
    decided_by: { name: 'Сидоров Сидор Сидорович' },
    edited_by: null,
  });
  assert.deepEqual(lines, ['Создал: Петров П.', 'Заявил: Петров П.', 'Согласовал: Сидоров С. С.']);
  assert.deepEqual(reportPeople(null), []);
});

test('шапка отчёта: кто согласовал и кто изменил (любая правка); без решения и при отклонении — пусто', () => {
  const decided = { decided_by: { name: 'Сидоров Сидор' }, decided_at: '2026-11-18T10:05:00' };
  assert.deepEqual(reportDecision({ status: 'approved', ...decided }), ['Согласовал: Сидоров С., 18.11 10:05']);
  assert.deepEqual(reportDecision({ status: 'approved', ...decided, edited_by: { name: 'Петров Пётр' }, edited_at: null }),
    ['Согласовал: Сидоров С., 18.11 10:05', 'Изменено: Петров П.']);
  assert.deepEqual(reportDecision({ status: 'rejected', ...decided }), []);
  assert.deepEqual(reportDecision(null), []);
});

test('история: согласование с изменённым количеством, отклонение с причиной', () => {
  const item = (declared, approved) => ({ work_type_id: 1, name: 'Опоры', unit: 'шт', declared, approved });
  assert.deepEqual(describeReportEntry({ action: 'approved', actor: { name: 'Сидоров Сидор' }, before: { items: [item(6, null)] }, after: { items: [item(6, 5)] } }),
    { title: 'Согласование', actor: 'Сидоров С.', details: ['Опоры: 6 шт → 5 шт'] });
  assert.deepEqual(describeReportEntry({ action: 'rejected', before: { items: [] }, after: { items: [], reject_comment: 'Нет фото' } }).details, ['Нет фото']);
  assert.equal(describeObjectEntry({ type: 'readiness', before: 40, after: 55, source_title: 'Прямое изменение', reason: 'Сверка', by: { id: 1, name: 'Иванов Иван' } }).title,
    'Готовность: 40 % → 55 %');
});

test('подпись позиции: план и согласовано по объекту, у согласованного — вместе с ним', () => {
  const row = { work_type_id: 1, unit: 'шт', quantity: '2' };
  const check = checkRow(row, context, {}, true);
  assert.equal(rowPlanText(row, check), 'План: 10 шт · Согласовано: 8 шт');
  assert.equal(rowPlanText(row, check, 2), 'План: 10 шт · Согласовано: 10 шт');
});

test('непринятое сервером остаётся на устройстве и уходит снова после сохранения отчёта (П-ФК-44, п. 9.1)', () => {
  const queue = [
    { uuid: 's', kind: 'save', staffId: 7, taskId: 1, body: { text: 'Установили опоры', submit: true } },
    { uuid: 'p', kind: 'photo', staffId: 7, taskId: 1, file: { uri: 'file:///p.jpg' } },
    { uuid: 'l', kind: 'photo', staffId: 7, taskId: 1, file: { uri: 'file:///l.jpg' } },
    { uuid: 'o', kind: 'save', staffId: 7, taskId: 2, body: { text: 'Другое задание' } },
  ];
  // Право отозвали без связи — отчёт не принят, фото без отчёта и сверх предела тоже, но не пропали
  const refused = markRefused(
    markRefused(markRefused(queue, 's', 'Нет права «Заявлять отчёт»', 'no_right'), 'p', 'Отчёт не найден', 'not_found'),
    'l', 'В отчёте не больше 30 фото', 'photo_limit',
  );
  assert.equal(refused.length, 4);
  assert.equal(refused[0].failed, 'Нет права «Заявлять отчёт»');
  assert.equal(refused[0].body.text, 'Установили опоры');
  assert.equal(refused[3].failed, undefined);

  // Отчёт этого задания сохранён — прежний текст убран, фото без отчёта снова в отправке, сверх предела — с причиной,
  // чужое задание не тронуто
  const settled = settleRefusedQueue(refused, 7, 1);
  assert.deepEqual(settled.map((item) => item.uuid), ['p', 'l', 'o']);
  assert.equal('failed' in settled[0], false);
  assert.equal(settled[1].failed, 'В отчёте не больше 30 фото');
  // Нечего менять — та же очередь
  assert.equal(settleRefusedQueue(queue, 7, 1), queue);
  assert.equal(settleRefusedQueue(refused, 8, 1), refused);
});

test('очередь: сбой сервера откладывает только задание, отказ — не принято, пауза растёт (20.11.2026)', () => {
  assert.equal(outboxFailure(undefined, true), 'stop');
  assert.equal(outboxFailure(undefined, false), 'stop');
  assert.equal(outboxFailure(429, false), 'stop');
  assert.equal(outboxFailure(500, false), 'skip');
  assert.equal(outboxFailure(502, false), 'skip');
  assert.equal(outboxFailure(403, false), 'refuse');
  assert.equal(outboxFailure(404, false), 'refuse');
  assert.equal(outboxFailure(422, false), 'refuse');

  assert.equal(retryDelay(0, 20000), 20000);
  assert.equal(retryDelay(1, 20000), 40000);
  assert.equal(retryDelay(3, 20000), 160000);
  assert.equal(retryDelay(20, 20000), 600000);
});

test('заранее сохраняются сначала свои задания дня, потом «Нет отчёта» (п. 9.1, правило 1)', () => {
  const me = { staff: { id: 7 }, brigades: [{ id: 3 }] };
  const due = Array.from({ length: 12 }, (_, index) => ({ id: 100 + index }));
  const tasks = [
    { id: 1, executor: { type: 'brigade', brigade_id: 3 }, report: null },
    { id: 2, executor: { type: 'staff', staff_id: 9 }, creator: { id: 7 }, report: { status: 'draft' } },
    { id: 3, executor: { type: 'brigade', brigade_id: 4 }, report: null },
    { id: 4, executor: { type: 'staff', staff_id: 7 }, report: { status: 'approved' } },
  ];
  const ids = reportPrefetchIds(tasks, me, [...due, { id: 1 }]);
  // За раз — не больше 10: задания дня в них попадают и при 12 просроченных
  assert.deepEqual(ids.slice(0, 3), [1, 2, 100]);
  assert.equal(ids.length, 14);
});

test('ответ на своё фото не сбрасывает введённое — у автора, согласующего и в правке согласованного (ИС-ФК-01, П-ФК-13)', () => {
  const report = (revision, status = 'submitted', photos = []) => ({ status, revision, items: [], photos });
  const author = { edit: true };
  const approver = { approve: true };
  const corrector = { correct: true };
  // Фото — следующая редакция того же отчёта
  assert.equal(keepsInputOnReply({ report: report(3), abilities: author }, { report: report(4), abilities: author }), true);
  assert.equal(keepsInputOnReply({ report: report(3), abilities: approver }, { report: report(4), abilities: approver }), true);
  assert.equal(keepsInputOnReply({ report: report(5, 'approved'), abilities: corrector }, { report: report(6, 'approved'), abilities: corrector }), true);
  // Ответ на новое фото — его photo_id, одна редакция
  assert.equal(keepsInputOnReply({ report: report(3), abilities: approver }, { report: report(4, 'submitted', [{ id: 9 }]), abilities: approver, photo_id: 9 }), true);
  // Повтор выгрузки с той же меткой: сервер вернул принятое раньше, экран его уже показывает — редакция та же
  const shown = { report: report(4, 'submitted', [{ id: 9 }]), abilities: approver };
  assert.equal(keepsInputOnReply(shown, { ...shown, photo_id: 9 }), true);
  // Черновик создан из очереди: автор продолжает то же
  assert.equal(keepsInputOnReply({ report: null, abilities: { create: true } }, { report: report(1, 'draft'), abilities: author }), true);
  // Без связи открыта сохранённая на телефоне редакция, ответ — новее на несколько: у автора введённое остаётся
  assert.equal(keepsInputOnReply({ report: report(3, 'draft'), abilities: author }, { report: report(6, 'draft'), abilities: author }), true);
  // Отклонили, пока автор правил: статус другой, правит он то же
  assert.equal(keepsInputOnReply({ report: report(3), abilities: author }, { report: report(5, 'rejected'), abilities: author }), true);
  // Заявитель поправил отчёт, пока согласующий его смотрел, — поля заново: согласующий не согласует невиденное
  assert.equal(keepsInputOnReply({ report: report(3), abilities: approver }, { report: report(5), abilities: approver }), false);
  // Ответ первой выгрузки потерян, экран перечитан (фото 9 уже видно), заявитель поправил отчёт; повтор фото приходит
  // на редакцию дальше — это не своё действие, поля заново
  assert.equal(keepsInputOnReply(shown, { report: report(5, 'submitted', [{ id: 9 }]), abilities: approver, photo_id: 9 }), false);
  // Удаление своего фото — одна редакция; без ответа на фото шаг 0 не бывает своим
  assert.equal(keepsInputOnReply({ report: report(4), abilities: approver }, { report: report(5), abilities: approver }), true);
  assert.equal(keepsInputOnReply({ report: report(4), abilities: approver }, { report: report(4), abilities: approver }), false);
  // Отчёт согласовали — режим другой
  assert.equal(keepsInputOnReply({ report: report(3), abilities: author }, { report: report(4, 'approved'), abilities: {} }), false);
  // Чужой отчёт вместо своего нового
  assert.equal(keepsInputOnReply({ report: null, abilities: { create: true, approver: true } }, { report: report(1), abilities: approver }), false);
  assert.equal(keepsInputOnReply(null, { report: report(1), abilities: author }), false);
});

test('введённое поверх строк из ответа: свои количества и строки, заявленное — из отчёта', () => {
  const rows = [
    { work_type_id: 1, name: 'Опоры', unit: 'шт', declared: 3, approved: null, quantity: '5' },
    { work_type_id: 2, name: 'Кабель', unit: 'м', declared: null, approved: null, quantity: '12,5' },
  ];
  const base = [
    { work_type_id: 1, name: 'Опоры', unit: 'шт', declared: 4, approved: null, quantity: '4' },
    { work_type_id: 3, name: 'Демонтаж', unit: 'шт', declared: 1, approved: null, quantity: '1' },
  ];
  assert.deepEqual(keepRowsInput(rows, base), [
    { work_type_id: 1, name: 'Опоры', unit: 'шт', declared: 4, approved: null, quantity: '5' },
    { work_type_id: 2, name: 'Кабель', unit: 'м', declared: null, approved: null, quantity: '12,5' },
  ]);
});

test('фото в очереди удаляется на телефоне в любом режиме и без связи, принятое — по праву и при связи (П-ФК-44)', () => {
  assert.equal(photoRemovable({ uuid: 'p', pending: true, failed: true }, false, true), true);
  assert.equal(photoRemovable({ uuid: 'p', pending: true }, true, true), true);
  // Выгружается сейчас — сервер может его уже принять
  assert.equal(photoRemovable({ uuid: 'p', pending: true, sending: true }, true, false), false);
  assert.equal(photoRemovable({ id: 5 }, true, false), true);
  assert.equal(photoRemovable({ id: 5 }, true, true), false);
  assert.equal(photoRemovable({ id: 5 }, false, false), false);
  assert.equal(photoRemovable(undefined, true, false), false);
});

test('ответ очереди, пока поля не правили: поверх — неотправленное своё, кроме сохранения, на которое пришёл ответ (Журнал, этап 5, п. 7)', () => {
  const task = { works: [{ work_type_id: 1, name: 'Опоры', unit: 'шт' }] };
  const shown = {
    report: { status: 'draft', revision: 3, text: 'Было', items: [{ work_type_id: 1, name: 'Опоры', unit: 'шт', declared: 3, approved: null }], photos: [] },
    abilities: { edit: true },
    context: {},
  };
  const save = { uuid: 's', kind: 'save', body: { text: 'Стало', task_percent: 50, object_percent: null, items: [{ work_type_id: 1, quantity: 5 }] } };
  const photo = { uuid: 'p', kind: 'photo' };
  // Очередь [фото, сохранение]: пришёл ответ на фото — сохранения в нём ещё нет, в полях остаётся ждущее
  const reply = { ...shown, report: { ...shown.report, revision: 4, photos: [{ id: 9 }] }, photo_id: 9 };
  assert.equal(keepsInputOnReply(shown, reply), true);
  const fields = reportFields(reply, task, queuedAfterReply(save, photo));
  assert.deepEqual(fields.rows.map((row) => [row.work_type_id, row.name, row.quantity]), [[1, 'Опоры', '5']]);
  assert.deepEqual(fields.form, { text: 'Стало', taskPercent: '50', objectPercent: '' });
  // Сохранение не принято сервером (автор по-прежнему правит), фото принято — непринятое остаётся в полях
  assert.equal(reportFields(reply, task, queuedAfterReply({ ...save, failed: 'Неверные данные' }, photo)).form.text, 'Стало');
  // Ответ на само сохранение — поля из отчёта
  assert.equal(queuedAfterReply(save, save), null);
  assert.equal(reportFields(reply, task, queuedAfterReply(save, save)).form.text, 'Было');
  // Удаление фото (ответ не из очереди) — ждущее сохранение тоже поверх
  assert.equal(queuedAfterReply(save, null), save);
  // Согласующему ждущее чужое не подставляется
  const approving = { ...reply, abilities: { approve: true }, report: { ...reply.report, status: 'submitted' } };
  assert.deepEqual(reportFields(approving, task, save).rows.map((row) => row.quantity), ['3']);
  assert.equal(reportFields(approving, task, save).form.text, 'Было');
});

// Блок «Отчёт» в карточке задания (правки 14.12, задача 18): задание — СИП 255 м, опоры без количества, кабель 10 м
const taskWorks = [
  { work_type_id: 1, name: 'Монтаж СИП', unit: 'м', quantity: 255, in_plan: true },
  { work_type_id: 2, name: 'Опоры', unit: 'шт', quantity: null, in_plan: true },
  { work_type_id: 3, name: 'Опиловка', unit: 'м', quantity: 10, in_plan: false },
];
const line = (id, name, unit, declared, approved, inPlan = true) => ({ work_type_id: id, name, unit, declared, approved, in_plan: inPlan });
const view = (rows) => rows.map((row) => [row.title, row.mark, row.offPlan]);

test('строки отчёта в карточке: не согласован — заявленное по порядку отчёта, без значков', () => {
  const report = { status: 'submitted', items: [line(4, 'Шурфы', 'шт', 4, null, false), line(1, 'Монтаж СИП', 'м', 250, null)] };
  assert.deepEqual(view(reportCardRows(report, taskWorks)), [['Шурфы 4 шт', null, true], ['Монтаж СИП 250 м', null, false]]);
  assert.deepEqual(view(reportCardRows({ status: 'draft', items: [line(1, 'Монтаж СИП', 'м', null, null)] }, taskWorks)), [['Монтаж СИП', null, false]]);
});

test('строки отчёта в карточке: согласован — галочка, крестик, плюс; работы задания по порядку задания', () => {
  const report = {
    status: 'approved',
    items: [
      line(4, 'Шурфы', 'шт', 4, 4, false),
      line(2, 'Опоры', 'шт', 3, 3),
      line(1, 'Монтаж СИП', 'м', 255, 250),
      line(5, 'Демонтаж', 'шт', 1, 0),
    ],
  };
  assert.deepEqual(view(reportCardRows(report, taskWorks)), [
    // Меньше задания — крестик
    ['Монтаж СИП 250 м', 'short', false],
    // Работа без количества — галочка, если согласовано больше нуля
    ['Опоры 3 шт', 'done', false],
    // Работы задания нет в отчёте — крестик, только название, цвет — по заданию
    ['Опиловка', 'short', true],
    // Сверх задания — плюс; согласовано 0 — строки нет
    ['Шурфы 4 шт', 'extra', true],
  ]);
  // Всё количество и больше задания — галочка; без количества с согласованным 0 — крестик
  const full = { status: 'approved', items: [line(1, 'Монтаж СИП', 'м', 255, 255), line(2, 'Опоры', 'шт', 1, 0), line(3, 'Опиловка', 'м', 10, 12.5, false)] };
  assert.deepEqual(view(reportCardRows(full, taskWorks)), [['Монтаж СИП 255 м', 'done', false], ['Опоры 0 шт', 'short', false], ['Опиловка 12,5 м', 'done', true]]);
  // Дроби не дают ложного крестика
  assert.equal(reportCardRows({ status: 'approved', items: [line(1, 'Монтаж СИП', 'м', 0.3, 0.1 + 0.2)] }, [{ ...taskWorks[0], quantity: 0.3 }])[0].mark, 'done');
  // Вида работ уже нет в справочнике ERP (name, unit — null): название и единица из задания
  assert.equal(reportCardRows({ status: 'approved', items: [line(1, null, null, 5, 5)] }, taskWorks)[0].title, 'Монтаж СИП 5 м');
});

test('блок «Отчёт» в карточке: под статусом «Создал» у черновика и «Отклонил» у отклонённого, шильдики «Заявил» и «Согласовал»', () => {
  const people = {
    author: { name: 'Петров Пётр' },
    submitted_by: { name: 'Петров Пётр' },
    submitted_at: '2026-12-15T17:00:00',
    decided_by: { name: 'Руденко Роман' },
    decided_at: '2026-12-15T18:05:00',
    edited_by: null,
    edited_at: null,
  };
  const items = [line(1, 'Монтаж СИП', 'м', 255, 255)];
  const approved = reportCard({ status: 'approved', text: 'Рядом газ', items, ...people, edited_by: { name: 'Админов Админ' }, edited_at: '2026-12-16T09:10:00' }, taskWorks);
  assert.deepEqual(approved.people, []);
  assert.deepEqual({ ...approved.panel, rows: approved.panel.rows.length }, {
    rows: 3, text: 'Рядом газ', submitted: 'Заявил Петров П.', approved: 'Согласовал Руденко Р.', edited: 'Изменено: Админов А., 16.12 09:10',
  });
  const draft = reportCard({ status: 'draft', text: null, items, ...people, submitted_by: null, decided_by: null }, taskWorks);
  assert.deepEqual([draft.people, draft.panel.submitted, draft.panel.approved], [['Создал: Петров П.'], null, null]);
  const rejected = reportCard({ status: 'rejected', text: 'Текст', items: [], ...people }, taskWorks);
  assert.deepEqual([rejected.people, rejected.panel.submitted, rejected.panel.approved, rejected.panel.rows], [['Отклонил: Руденко Р., 15.12 18:05'], 'Заявил Петров П.', null, []]);
});

test('блок «Отчёт» в карточке: старый сервер — только строка статуса, как раньше; без строк и текста — без панели', () => {
  const old = { status: 'approved', author: { name: 'Петров Пётр' }, submitted_by: { name: 'Петров Пётр' }, decided_by: { name: 'Руденко Роман' }, decided_at: null };
  assert.deepEqual(reportCard(old, taskWorks), { people: ['Заявил: Петров П.', 'Согласовал: Руденко Р.'], panel: null });
  assert.deepEqual(reportCard({ ...old, items: [], text: null }, taskWorks), { people: [], panel: null });
  assert.deepEqual(reportCard({ ...old, status: 'draft', items: [], text: null }, taskWorks), { people: ['Создал: Петров П.'], panel: null });
  assert.deepEqual(reportCard(null, taskWorks), { people: [], panel: null });
});

test('шкалы: зелёная на 100 % и больше, у задания — только согласованные (правки 14.12, задача 19)', () => {
  assert.equal(scaleDone(100, true), true);
  assert.equal(scaleDone('100.00', true), true);
  assert.equal(scaleDone(120, true), true);
  // Предварительные 100 % — голубая
  assert.equal(scaleDone(100, false), false);
  assert.equal(scaleDone(99.9, true), false);
  assert.equal(scaleDone(null, true), false);
});

test('шкала задания: «предварительно» — только у отправленного; черновик и отклонённый — как без отчёта (находки 41, 42)', () => {
  assert.equal(taskScaleText({ status: 'submitted' }, { task_percent: 80, task_percent_approved: false }), '80 % · предварительно');
  assert.equal(taskScaleText({ status: 'draft' }, { task_percent: 0, task_percent_approved: false }), '0 %');
  assert.equal(taskScaleText({ status: 'rejected' }, { task_percent: 0, task_percent_approved: false }), '0 %');
  assert.equal(taskScaleText(null, { task_percent: 0, task_percent_approved: false }), '0 %');
  assert.equal(taskScaleText({ status: 'approved' }, { task_percent: 100, task_percent_approved: true }), '100 %');
  // Согласован без процента задания: старый сервер присылает task_percent_approved = false — всё равно без пометки
  assert.equal(taskScaleText({ status: 'approved' }, { task_percent: 0, task_percent_approved: false }), '0 %');
});

test('позиция задания: «предварительно» — только у заявленного количества несогласованного отчёта (находка 41)', () => {
  assert.equal(workScaleText({ quantity: 5, done: null, approved: false }, 'шт'), '0 из 5 шт');
  assert.equal(workScaleText({ quantity: 5, done: 3, approved: false }, 'шт'), '3 из 5 шт · предварительно');
  assert.equal(workScaleText({ quantity: 5, done: 0, approved: false }, 'шт'), '0 из 5 шт · предварительно');
  assert.equal(workScaleText({ quantity: 5, done: 5, approved: true }, 'шт'), '5 из 5 шт');
});

test('поля процентов: правка согласованного — только согласованные, согласующий — по умолчанию заявленные (находка 42)', () => {
  const report = (status, approved) => ({
    status, text: '', items: [], task_percent: { declared: 80, approved }, object_percent: { declared: 60, approved: approved === null ? null : 50 },
  });
  const form = (next) => reportFields(next, { works: [] }).form;
  assert.deepEqual(form({ report: report('approved', null), abilities: { correct: true } }), { text: '', taskPercent: '', objectPercent: '' });
  assert.deepEqual(form({ report: report('approved', 70), abilities: { correct: true } }), { text: '', taskPercent: '70', objectPercent: '50' });
  assert.deepEqual(form({ report: report('submitted', null), abilities: { approve: true } }), { text: '', taskPercent: '80', objectPercent: '60' });
});

test('под шкалой задания: «Согласовал»; «Изменено» — только правка процента задания (задача 19)', () => {
  const decided = { decided_by: { name: 'Руденко Роман' }, decided_at: '2026-12-15T18:05:00' };
  const percentEdited = { task_percent_edited_by: { id: 7, name: 'Петров Пётр Петрович' }, task_percent_edited_at: '2026-12-13T17:15:00' };
  assert.deepEqual(taskScaleLines({ status: 'approved', ...decided }, { task_percent_edited_by: null, task_percent_edited_at: null }),
    ['Согласовал: Руденко Р., 15.12 18:05']);
  // Правка фото, текста или строк согласованного отчёта — только в блоке «Отчёт»
  const edited = { status: 'approved', ...decided, edited_by: { name: 'Админов Админ' }, edited_at: '2026-12-16T09:10:00' };
  assert.deepEqual(taskScaleLines(edited, { task_percent_edited_by: null, task_percent_edited_at: null }), ['Согласовал: Руденко Р., 15.12 18:05']);
  assert.deepEqual(taskScaleLines(edited, percentEdited), ['Согласовал: Руденко Р., 15.12 18:05', 'Изменено: Петров П. П., 13.12 17:15']);
  // Автор правки удалён — только время
  assert.deepEqual(taskScaleLines(edited, { task_percent_edited_by: null, task_percent_edited_at: '2026-12-13T17:15:00' }),
    ['Согласовал: Руденко Р., 15.12 18:05', 'Изменено: 13.12 17:15']);
  // Старый сервер: полей нет — без «Изменено»
  assert.deepEqual(taskScaleLines(edited, { task_percent: 100, task_percent_approved: true }), ['Согласовал: Руденко Р., 15.12 18:05']);
  assert.deepEqual(taskScaleLines({ status: 'submitted', ...decided }, {}), []);
  assert.deepEqual(taskScaleLines(null, null), []);
});

test('под шкалой объекта: предварительно, «Согласовал», «Изменено» — сотрудник, ERP, удалённый автор (задача 19)', () => {
  const none = { readiness_approved_by: null, readiness_approved_at: null, readiness_changed_by: null, readiness_changed_at: null };
  const approved = { ...none, readiness_approved_by: { id: 3, name: 'Руденко Роман' }, readiness_approved_at: '2026-12-15T18:05:00' };
  // Старый сервер — только предварительная готовность, как раньше
  assert.deepEqual(objectScaleLines({ readiness: 40, readiness_declared: 55 }), ['55 % · предварительно']);
  assert.deepEqual(objectScaleLines({ readiness: 40, readiness_declared: null }), []);
  assert.deepEqual(objectScaleLines({ readiness: null, readiness_declared: null, ...none }), []);
  assert.deepEqual(objectScaleLines({ readiness: 60, readiness_declared: 70, ...approved }), ['70 % · предварительно', 'Согласовал: Руденко Р., 15.12 18:05']);
  assert.deepEqual(objectScaleLines({ readiness: 65, readiness_declared: null, ...approved, readiness_changed_by: { id: 5, name: 'Петров Пётр' }, readiness_changed_at: '2026-12-16T09:10:00' }),
    ['Согласовал: Руденко Р., 15.12 18:05', 'Изменено: Петров П., 16.12 09:10']);
  // Из ERP без сотрудника
  assert.deepEqual(objectScaleLines({ readiness: 65, readiness_declared: null, ...none, readiness_changed_by: { id: null, name: 'ERP' }, readiness_changed_at: '2026-12-16T09:10:00' }),
    ['Изменено: ERP, 16.12 09:10']);
  // Автор удалён — только время
  assert.deepEqual(objectScaleLines({ readiness: 65, readiness_declared: null, ...none, readiness_changed_at: '2026-12-16T09:10:00' }), ['Изменено: 16.12 09:10']);
  assert.deepEqual(objectScaleLines({ readiness: 60, readiness_declared: null, ...none, readiness_approved_at: '2026-12-15T18:05:00' }), ['Согласовал: 15.12 18:05']);
});
