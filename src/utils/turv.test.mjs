import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canCorrectCell, cellText, createOrderSaver, monthOf, monthTitle, moveRow, moveSection, orderOf, shiftMonth, totalOf } from './turv.js';

test('месяцы: текущий по дате, листание через год, подпись', () => {
  assert.equal(monthOf('2026-11-19'), '2026-11');
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
  assert.equal(monthTitle('2026-11'), 'Ноябрь 2026');
});

test('обозначения: «Р», пусто, «—», «?» (П-СМ-28, П-СМ-15б)', () => {
  assert.deepEqual(['R', '', '-', '?'].map(cellText), ['Р', '', '—', '?']);
  assert.equal(totalOf({ cells: ['R', '', 'R', '-', '?'] }), 2);
});

test('исправить можно только в датах права 18 и не в закрытой ячейке', () => {
  const section = { correct_dates: ['2026-11-18', '2026-11-19'] };
  assert.equal(canCorrectCell(section, '2026-11-19', ''), true);
  assert.equal(canCorrectCell(section, '2026-11-19', '-'), false);
  assert.equal(canCorrectCell(section, '2026-11-17', 'R'), false);
  assert.equal(canCorrectCell({ correct_dates: [] }, '2026-11-19', ''), false);
});

const sections = [
  { key: 'b1', type: 'brigade', brigade_id: 1, rows: [{ staff_id: 10 }, { staff_id: 11 }] },
  { key: 'b2', type: 'brigade', brigade_id: 2, rows: [] },
  { key: 'drivers', type: 'drivers', rows: [{ staff_id: 20 }] },
  { key: 'personal', type: 'personal', rows: [{ staff_id: 30 }] },
];

test('бригады переставляются между собой и всегда выше «Водителей» и персонального (П-СМ-29, П-СМ-33)', () => {
  assert.deepEqual(moveSection(sections, 'b2', -1).map((s) => s.key), ['b2', 'b1', 'drivers', 'personal']);
  assert.deepEqual(moveSection(sections, 'b2', 1).map((s) => s.key), ['b1', 'b2', 'drivers', 'personal']);
});

test('строки переставляются внутри раздела; порядок для сервера — как на экране', () => {
  const moved = moveRow(sections, 'b1', 11, -1);
  assert.deepEqual(moved[0].rows.map((r) => r.staff_id), [11, 10]);
  assert.deepEqual(orderOf(moved), { brigade_ids: [1, 2], rows: { b1: [11, 10], b2: [], drivers: [20], personal: [30] } });
});

// Отложенный ответ сервера: тест сам решает, когда запрос завершится
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const flush = () => new Promise((resolve) => setImmediate(resolve));

test('порядок: быстрые нажатия уходят по одному, следом — только последний (инт. 8.53)', async () => {
  const calls = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const saved = [];
  const saver = createOrderSaver(async (order) => {
    const answer = deferred();
    calls.push({ order, answer });
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try { await answer.promise; } finally { inFlight -= 1; }
  }, { onSaved: (order) => saved.push(order), onFailed: () => saved.push('откат') });

  saver.push('A');
  saver.push('B');
  saver.push('C');
  assert.equal(saver.pending, true);
  assert.deepEqual(calls.map((c) => c.order), ['A']);
  calls[0].answer.resolve();
  await flush();
  // B вытеснен более новым C — на сервер уходит последний порядок
  assert.deepEqual(calls.map((c) => c.order), ['A', 'C']);
  calls[1].answer.resolve();
  await flush();
  assert.deepEqual(saved, ['A', 'C']);
  assert.equal(maxInFlight, 1);
  assert.equal(saver.pending, false);
});

test('порядок: ошибка последнего — молча откат; ошибка с новым в очереди — уходит новый (инт. 8.68)', async () => {
  const answers = [];
  const events = [];
  const saver = createOrderSaver(async (order) => {
    const answer = deferred();
    answers.push({ order, answer });
    await answer.promise;
  }, { onSaved: (order) => events.push(`сохранён ${order}`), onFailed: () => events.push('откат') });

  saver.push('A');
  saver.push('B');
  answers[0].answer.reject(new Error('нет связи'));
  await flush();
  assert.deepEqual(events, []);
  assert.deepEqual(answers.map((a) => a.order), ['A', 'B']);
  answers[1].answer.reject(new Error('нет связи'));
  await flush();
  assert.deepEqual(events, ['откат']);
  assert.equal(saver.pending, false);
});
