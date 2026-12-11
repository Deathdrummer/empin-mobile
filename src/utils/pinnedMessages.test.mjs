// Вид закреплённых: события, пришедшие во время загрузки, и свои реакции. Запуск: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  knownAfterEvent, knownWithReactions, loadPinnedIds, pinnedIdsAfterResync, pinnedIdsToLoad,
} from './pinnedMessages.js';
import { createReactionRequests, keepPendingReactions } from './reactionChips.js';

const message = (id, text = 'текст') => ({ id, message: text, reactions: [] });

test('правка загруженного закреплённого применяется сразу, чужие сообщения не трогаются', () => {
  const known = { 5: message(5, 'было') };
  const result = knownAfterEvent(known, 'message.updated', { chat_id: 1, message: { id: 5, message: 'стало' } });
  assert.equal(result.known[5].message, 'стало');
  assert.equal(result.refresh, null);
  const other = knownAfterEvent(known, 'message.updated', { chat_id: 1, message: { id: 7, message: 'x' } });
  assert.equal(other.known, known);
  assert.equal(other.refresh, null);
});

test('правка сообщения, которое ещё загружается, не теряется: загрузить его ещё раз', () => {
  const busy = new Set([5]);
  const full = knownAfterEvent({}, 'message.updated', { chat_id: 1, message: { id: 5, message: 'стало' } }, { busy });
  assert.equal(full.refresh, 5);
  // Урезанное событие (без текста) — тоже
  const truncated = knownAfterEvent({}, 'message.updated', { chat_id: 1, message_id: 5, truncated: true }, { busy });
  assert.equal(truncated.refresh, 5);
  // Перезагружается уже показанное: событие применяется, но ответ мог быть собран раньше — ещё раз
  const reloading = knownAfterEvent({ 5: message(5, 'было') }, 'message.updated', { message: { id: 5, message: 'стало' } }, { busy });
  assert.equal(reloading.known[5].message, 'стало');
  assert.equal(reloading.refresh, 5);
  // Удаление и правка закреплённого во время загрузки — тоже
  assert.equal(knownAfterEvent({}, 'message.deleted', { message_id: 5 }, { busy }).refresh, 5);
  assert.equal(knownAfterEvent({}, 'chat.pinned', { message_id: 5, pinned: true }, { busy }).refresh, 5);
});

// Страховочный: выбор id для загрузки не менялся (повтор по окончании загрузки — в loadPinnedIds ниже)
test('загружаемый id второй раз не берётся, загруженный помеченный — берётся', () => {
  const stale = new Set([5]);
  assert.deepEqual(pinnedIdsToLoad([5], {}, stale, new Set([5])), []);
  assert.deepEqual(pinnedIdsToLoad([5], { 5: message(5) }, stale, new Set()), [5]);
});

// Загрузка, ответ которой отдаёт тест
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
};
const loader = (load) => {
  const calls = { loaded: [], errors: [], again: 0 };
  const sets = { loading: new Set(), stale: new Set() };
  const run = (targets) => loadPinnedIds(targets, {
    ...sets,
    load,
    onLoaded: (id, page) => calls.loaded.push([id, page]),
    onError: (error) => calls.errors.push(error),
    again: () => {
      calls.again += 1;
    },
  });
  return { calls, sets, run };
};

test('пока грузилось, пришла правка: по окончании загрузки — ещё раз', async () => {
  const answer = deferred();
  const { calls, sets, run } = loader(() => answer.promise);
  sets.stale.add(5);
  const done = run([5]);
  // Пометка снята в начале загрузки, id занят
  assert.equal(sets.stale.has(5), false);
  assert.equal(sets.loading.has(5), true);
  // Событие во время загрузки помечает id снова
  sets.stale.add(5);
  answer.resolve({ messages: [message(5)] });
  await done;
  assert.equal(sets.loading.has(5), false);
  assert.deepEqual(calls.loaded.map(([id]) => id), [5]);
  assert.equal(calls.again, 1);
});

test('без правки во время загрузки повтора нет; ошибка сети с правкой — повтор один', async () => {
  const quiet = loader(async () => ({ messages: [] }));
  await quiet.run([5, 6]);
  assert.equal(quiet.calls.again, 0);
  assert.equal(quiet.calls.loaded.length, 2);

  const answer = deferred();
  const failing = loader(() => answer.promise);
  const done = failing.run([5]);
  failing.sets.stale.add(5);
  answer.reject(new Error('Нет связи'));
  await done;
  assert.equal(failing.calls.errors.length, 1);
  assert.equal(failing.calls.again, 1);
  // Повторная загрузка снимает пометку в начале — при новой ошибке повтора нет
  await failing.run([5]).catch(() => {});
  assert.equal(failing.calls.again, 1);
});

test('связь восстановилась: заново и загруженные, и загружаемые', () => {
  assert.deepEqual(pinnedIdsAfterResync({ 3: message(3), 4: null }, new Set([5, 3])).sort(), [3, 4, 5]);
  assert.deepEqual(pinnedIdsAfterResync({}), []);
});

test('пока летит мой запрос реакции, событие о закреплённом мою реакцию не откатывает, чужую берёт', () => {
  const me = 9;
  const requests = createReactionRequests();
  const keep = (item) => keepPendingReactions(item, [], requests, me);
  requests.start(5, [], { emoji: '👍', action: 'add' });
  const known = { 5: { ...message(5), reactions: [{ user_id: me, emoji: '👍' }] } };
  const other = { user_id: 7, emoji: '❤️' };
  const event = { chat_id: 1, message: { id: 5, message: 'текст', reactions: [other] } };
  assert.deepEqual(knownAfterEvent(known, 'message.updated', event, { keep }).known[5].reactions, [other, { user_id: me, emoji: '👍' }]);
  // Запрос долетел — событие как есть
  requests.finish(5, { ok: true, reactions: [other, { user_id: me, emoji: '👍' }] });
  assert.deepEqual(knownAfterEvent(known, 'message.updated', event, { keep }).known[5].reactions, [other]);
});

test('своя реакция на закреплённом не из ленты видна сразу', () => {
  const known = { 5: message(5) };
  const reactions = [{ emoji: '👍', user_id: 9 }];
  const next = knownWithReactions(known, 5, reactions);
  assert.deepEqual(next[5].reactions, reactions);
  assert.equal(next[5].message, 'текст');
  assert.deepEqual(known[5].reactions, []);
  // Ещё не загружено или на сервере нет — без изменений
  assert.equal(knownWithReactions(known, 7, reactions), known);
  assert.equal(knownWithReactions({ 7: null }, 7, reactions)[7], null);
});
