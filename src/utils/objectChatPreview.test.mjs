// Раздел «Чат объекта» в шторке задания: последние сообщения, плашки дат, свои и чужие. Запуск: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PREVIEW_LIMIT, previewRows } from './objectChatPreview.js';

const message = (id, at, extra = {}) => ({ id, from_id: 7, created_at: at, message: `текст ${id}`, ...extra });
const shape = (rows) => rows.map((row) => (row.type === 'date' ? 'date' : row.message.id));

test('последние три сообщения сверху вниз, плашка даты перед первым сообщением дня', () => {
  const page = {
    messages: [
      message(1, '2025-03-09T12:00:00+03:00'),
      message(2, '2025-03-09T12:01:00+03:00'),
      message(3, '2025-03-09T12:02:00+03:00'),
      message(4, '2025-03-10T12:00:00+03:00'),
      message(5, '2025-03-10T12:01:00+03:00'),
    ],
  };
  assert.equal(PREVIEW_LIMIT, 3);
  assert.deepEqual(shape(previewRows(page)), ['date', 3, 'date', 4, 5]);
  // Чужие сообщения одного автора подряд — одна группа: автор у первого, аватар у последнего
  const [, , , fourth, fifth] = previewRows(page);
  assert.equal(fourth.mine, false);
  assert.equal(fourth.status, undefined);
  assert.equal(fourth.isFirstInGroup, true);
  assert.equal(fourth.isLastInGroup, false);
  assert.equal(fifth.isFirstInGroup, false);
  assert.equal(fifth.isLastInGroup, true);
});

test('своё — по self из ответа, галочки по прочитанному участниками чата объекта', () => {
  const page = {
    messages: [
      message(10, '2025-03-10T12:00:00+03:00', { self: true, from_id: 3 }),
      message(11, '2025-03-10T12:01:00+03:00', { self: true, from_id: 3 }),
    ],
    members_read: { 7: 10 },
    members_joined: { 7: null },
  };
  const rows = previewRows(page).filter((row) => row.type === 'message');
  assert.deepEqual(rows.map((row) => [row.message.id, row.mine, row.status]), [[10, true, 'read'], [11, true, 'sent']]);
});

test('пустой чат и ответ без списка сообщений — строк нет', () => {
  assert.deepEqual(previewRows({ messages: [] }), []);
  assert.deepEqual(previewRows({}), []);
  assert.deepEqual(previewRows(null), []);
});
