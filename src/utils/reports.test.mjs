import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkPercent, checkRow, decisionButtons, rowPlanText, describeObjectEntry, describeReportEntry, parseNumber, reportBody, reportMark, reportMode,
  reportDecision, reportPeople, rowsFrom, validateReport, workSections, markRefused, settleRefusedQueue, outboxFailure, retryDelay,
  keepRowsInput, keepsInputOnReply, photoRemovable, queuedAfterReply, reportFields, reportPrefetchIds,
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

test('под шкалой задания: кто согласовал и кто изменил; без решения и при отклонении — пусто', () => {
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
