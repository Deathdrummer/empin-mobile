import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// services/reports.js загружается под node как есть: React Native, хранилище, файлы и сервер подменены
const STUBS = {
  react: `export const useState = (value) => {
    const box = globalThis.__reportsStubs.state = { value };
    return [value, (next) => { box.value = next; }];
  };
  export const useEffect = (effect) => { effect(); };`,
  'react-native': 'export const AppState = { addEventListener: () => ({ remove() {} }) };',
  '@react-native-async-storage/async-storage': `const s = () => globalThis.__reportsStubs.storage;
  export default {
    getItem: (key) => s().getItem(key), setItem: (key, value) => s().setItem(key, value),
    getAllKeys: () => s().getAllKeys(), multiRemove: (keys) => s().multiRemove(keys),
  };`,
  'expo-file-system': `const files = () => globalThis.__reportsStubs.files;
  const uriOf = (parts) => parts.map((part) => (typeof part === 'string' ? part : part.uri)).join('/');
  export class File {
    constructor(...parts) { this.uri = uriOf(parts); }
    get exists() { return files().has(this.uri); }
    delete() { files().delete(this.uri); }
    copy(target) { files().add(target.uri); }
  }
  export class Directory {
    constructor(...parts) { this.uri = uriOf(parts); }
    get exists() { return true; }
    create() {}
  }
  export const Paths = { document: { uri: 'file:///doc' } };`,
  './api': `const call = (method) => (url, ...args) => globalThis.__reportsStubs.request(method, url, ...args);
  export default { get: call('get'), put: call('put'), post: call('post'), delete: call('delete') };`,
  './production': 'export const emitTasksChanged = () => {};',
};

const hooks = `
const STUBS = ${JSON.stringify(STUBS)};
export async function resolve(specifier, context, next) {
  if (Object.hasOwn(STUBS, specifier)) return { url: 'stub:' + encodeURIComponent(specifier), shortCircuit: true };
  if (specifier.startsWith('.') && !/\\.[cm]?js(\\?|$)/.test(specifier)) return next(specifier + '.js', context);
  return next(specifier, context);
}
export async function load(url, context, next) {
  if (url.startsWith('stub:')) return { format: 'module', source: STUBS[decodeURIComponent(url.slice(5))], shortCircuit: true };
  return next(url, context);
}`;
register(`data:text/javascript,${encodeURIComponent(hooks)}`);

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
};

const until = async (check) => {
  for (let i = 0; i < 200 && !check(); i += 1) await new Promise((resolve) => { setImmediate(resolve); });
  assert.ok(check());
};

const offline = () => Object.assign(new Error('Network Error'), { request: {} });

const stubs = {};
globalThis.__reportsStubs = stubs;
let instance = 0;
let current = null;

/** Новый экземпляр модуля (своя очередь и кэш в памяти) и пустые хранилище, файлы и сервер */
const fresh = async (routes = {}) => {
  const data = new Map();
  stubs.storage = {
    data,
    // Чтение с диска: значение берётся сразу, ответ приходит, когда откроют gate (выход из учётки может быть между)
    gate: null,
    getItem: async (key) => {
      const value = data.has(key) ? data.get(key) : null;
      if (stubs.storage.gate) await stubs.storage.gate;
      return value;
    },
    setItem: async (key, value) => { data.set(key, value); },
    getAllKeys: async () => [...data.keys()],
    multiRemove: async (keys) => { keys.forEach((key) => data.delete(key)); },
  };
  stubs.files = new Set();
  stubs.calls = [];
  stubs.request = async (method, url) => {
    stubs.calls.push(`${method} ${url}`);
    const route = routes[`${method} ${url}`];
    if (!route) throw offline();
    return { data: await route() };
  };
  instance += 1;
  current = await import(`./reports.js?case=${instance}`);
  return current;
};

afterEach(async () => {
  stubs.storage.gate = null;
  await current?.clearReportsState();
});

const screen = (revision = 1) => ({ report: { status: 'draft', revision, items: [], photos: [] }, abilities: { edit: true }, context: {} });
const saveItem = (uuid, taskId) => ({
  uuid, kind: 'save', staffId: 7, taskId, date: '2026-12-10', body: { text: 'Опоры', items: [] }, clientUuid: `c${uuid}`,
});
const photoItem = (uuid, taskId) => ({
  uuid, kind: 'photo', staffId: 7, taskId, date: '2026-12-10', file: { uri: `file:///doc/report-photos/${uuid}.jpg`, name: `${uuid}.jpg` },
});

test('выход из учётки, пока очередь читается с диска при запуске: изменения прежнего сотрудника не уходят от имени следующего', async () => {
  const r = await fresh({ 'put /production/tasks/1/report': async () => screen() });
  stubs.storage.data.set('@reportOutbox', JSON.stringify([saveItem('a', 1)]));
  const gate = deferred();
  stubs.storage.gate = gate.promise;
  const flushing = r.flushReports();
  await r.clearReportsState();
  gate.resolve();
  await flushing;
  stubs.storage.gate = null;
  // Следующий вход: в очереди ничего прежнего
  await r.flushReports();
  assert.deepEqual(stubs.calls, []);
  assert.equal(stubs.storage.data.get('@reportOutbox') ?? '[]', '[]');
});

test('выход из учётки во время отправки: очередь прежнего сотрудника останавливается, ответ ничего не пишет', async () => {
  const sent = deferred();
  const r = await fresh({ 'put /production/tasks/1/report': () => sent.promise, 'put /production/tasks/2/report': async () => screen() });
  stubs.storage.data.set('@reportOutbox', JSON.stringify([saveItem('a', 1), saveItem('b', 2)]));
  const results = [];
  r.subscribeReportResult((item) => results.push(item.uuid));
  const flushing = r.flushReports();
  await until(() => stubs.calls.length === 1);
  await r.clearReportsState();
  sent.resolve(screen(2));
  await flushing;
  assert.deepEqual(stubs.calls, ['put /production/tasks/1/report']);
  assert.deepEqual(results, []);
  assert.equal(stubs.storage.data.has('@reportOutbox'), false);
  assert.equal(stubs.storage.data.has('@reportScreens'), false);
});

test('экраны отчёта, прочитанные с диска во время выхода, в память не возвращаются', async () => {
  const r = await fresh();
  stubs.storage.data.set('@reportScreens', JSON.stringify({ '7:1': { data: screen(), savedAt: Date.now() } }));
  const gate = deferred();
  stubs.storage.gate = gate.promise;
  const reading = r.cachedReport(7, 1);
  await r.clearReportsState();
  gate.resolve();
  assert.equal(await reading, null);
  assert.equal(await r.cachedReport(7, 1), null);
});

test('ответ экрана отчёта и предзагрузки, пришедший после выхода, не сохраняется', async () => {
  const shown = deferred();
  const r = await fresh({ 'get /production/work-types': async () => ({ items: [] }), 'get /production/tasks/1/report': () => shown.promise });
  // Экран отчёта открыт до выхода — его снимок учётки
  const owner = r.reportsAccount();
  const prefetching = r.prefetchReportScreens(7, [1]);
  await until(() => stubs.calls.includes('get /production/tasks/1/report'));
  await r.clearReportsState();
  shown.resolve(screen());
  await prefetching;
  await r.saveReportScreen(7, 2, screen(), owner);
  assert.equal(await r.cachedReport(7, 1), null);
  assert.equal(await r.cachedReport(7, 2), null);
  assert.equal(stubs.storage.data.has('@reportScreens'), false);
});

test('фото и отчёт с экрана, открытого до выхода, в очередь следующего сотрудника не попадают', async () => {
  const r = await fresh();
  const owner = r.reportsAccount();
  await r.clearReportsState();
  assert.equal(await r.queuePhoto({ staffId: 7, taskId: 1, date: '2026-12-10', asset: { uri: 'file:///picked.jpg' }, owner }), null);
  await assert.rejects(r.submitReport({ staffId: 7, taskId: 1, date: '2026-12-10', body: { items: [] }, clientUuid: 'c', owner }));
  assert.deepEqual(stubs.calls, []);
  assert.equal(stubs.storage.data.has('@reportOutbox'), false);
});

test('справочник видов работ после сбоя запрашивается при следующей предзагрузке, полученный — не чаще раза в 6 часов', async () => {
  let attempts = 0;
  const r = await fresh({
    'get /production/work-types': async () => {
      attempts += 1;
      if (attempts === 1) throw offline();
      return { items: [{ id: 1, name: 'Опоры' }] };
    },
  });
  await r.prefetchReportScreens(7, []);
  await r.prefetchReportScreens(7, []);
  await r.prefetchReportScreens(7, []);
  assert.equal(attempts, 2);
});

test('фото, которое выгружается, на телефоне не удаляется; удалённое за время прохода не отправляется (П-ФК-44)', async () => {
  const uploaded = deferred();
  const r = await fresh({ 'post /production/tasks/1/report/photos': () => uploaded.promise });
  stubs.storage.data.set('@reportOutbox', JSON.stringify([photoItem('p1', 1), photoItem('p2', 1)]));
  stubs.files.add('file:///doc/report-photos/p1.jpg');
  stubs.files.add('file:///doc/report-photos/p2.jpg');
  r.usePendingReports(7, 1);
  const results = [];
  r.subscribeReportResult((item, data) => results.push([item.uuid, data?.photo_id]));
  const flushing = r.flushReports();
  await until(() => stubs.calls.length === 1);
  // Экран видит, какое фото выгружается: у него нет «Удалить фото»
  assert.deepEqual(stubs.state.value.map((item) => [item.uuid, !!item.sending]), [['p1', true], ['p2', false]]);
  await r.cancelPhoto('p1');
  await r.cancelPhoto('p2');
  assert.deepEqual(stubs.state.value.map((item) => item.uuid), ['p1']);
  assert.equal(stubs.files.has('file:///doc/report-photos/p1.jpg'), true);
  assert.equal(stubs.files.has('file:///doc/report-photos/p2.jpg'), false);
  uploaded.resolve({ ...screen(2), photo_id: 9 });
  await flushing;
  assert.deepEqual(stubs.calls, ['post /production/tasks/1/report/photos']);
  assert.deepEqual(results, [['p1', 9]]);
  assert.deepEqual(stubs.state.value, []);
});
