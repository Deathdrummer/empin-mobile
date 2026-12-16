import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// services/production.js загружается под node как есть: React Native, хранилище и сервер подменены
const STUBS = {
  react: 'export const useState = (value) => [value, () => {}]; export const useEffect = () => {};',
  'react-native': "export const Platform = { OS: 'android' };",
  'expo-notifications': 'export const setBadgeCountAsync = async () => {};',
  '@react-native-async-storage/async-storage': `const s = () => globalThis.__productionStubs.storage;
  export default {
    getItem: async (key) => (s().has(key) ? s().get(key) : null),
    setItem: async (key, value) => { s().set(key, value); },
    removeItem: async (key) => { s().delete(key); },
    multiRemove: async (keys) => { keys.forEach((key) => s().delete(key)); },
  };`,
  './api': `const call = (method) => (url, ...args) => globalThis.__productionStubs.request(method, url, ...args);
  export default { get: call('get'), post: call('post'), patch: call('patch'), delete: call('delete') };`,
  '../services/api': 'export const authAPI = {};',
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

const stubs = {};
globalThis.__productionStubs = stubs;

const { loadVehicles, PRODUCTION_CACHE_KEY, resetProductionState } = await import('./production.js');
const { isOfflineError } = await import('../utils/tasks.js');

const FLEET = {
  vehicles: [{ id: 1, name: 'Автокран', plate: 'А123ВС161', driver_ids: [5] }],
  drivers: [{ id: 5, name: 'Водитель Тест' }],
};

const offline = () => Object.assign(new Error('Network Error'), { request: {} });
const timeout = () => Object.assign(new Error('timeout of 15000ms exceeded'), { code: 'ECONNABORTED', request: {} });
const status = (code) => Object.assign(new Error(`Request failed with status code ${code}`), {
  request: {},
  response: { status: code, data: { error: code === 403 ? 'Нет права ставить или изменять задания' : 'Ошибка' } },
});
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const until = async (check) => {
  for (let i = 0; i < 200 && !check(); i += 1) await new Promise((resolve) => { setImmediate(resolve); });
  assert.ok(check());
};

/** Сервер: ответ на каждый запрос — по очереди из replies (ошибка — отказ); requests — что ушло */
const serve = (...replies) => {
  stubs.requests = [];
  stubs.request = async (method, url) => {
    stubs.requests.push(`${method} ${url}`);
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    return { data: await reply };
  };
};

const login = (staffId) => stubs.storage.set('user', JSON.stringify({ id: 100 + staffId, staff_id: staffId }));
const logout = () => {
  stubs.storage.delete(PRODUCTION_CACHE_KEY);
  stubs.storage.delete('user');
  resetProductionState();
};
/** Копия справочника в кэше сотрудника, как её оставляет удачный запрос */
const savedCopy = (staffId) => stubs.storage.set(PRODUCTION_CACHE_KEY, JSON.stringify({ staffId, me: null, days: {}, tasks: {}, fleet: FLEET }));

beforeEach(() => {
  stubs.storage = new Map();
  login(7);
  resetProductionState();
});

test('loadVehicles: нет связи и копии нет — ошибка «нет связи»', async () => {
  serve(offline());
  await assert.rejects(loadVehicles(), (error) => isOfflineError(error));
});

test('loadVehicles: ошибка сервера и копии нет — ошибка', async () => {
  serve(status(500));
  await assert.rejects(loadVehicles(), (error) => error.response.status === 500);
});

test('loadVehicles: полученный справочник сохраняется; без связи, при 5xx и таймауте — копия', async () => {
  serve(FLEET);
  assert.deepEqual(await loadVehicles(), FLEET);
  assert.deepEqual(stubs.requests, ['get /production/vehicles']);
  await wait(600);
  assert.deepEqual(JSON.parse(stubs.storage.get(PRODUCTION_CACHE_KEY)).fleet, FLEET);

  // Как перезапуск приложения: кэш в памяти пуст, копия — с диска
  resetProductionState();
  serve(offline(), status(502), timeout());
  assert.deepEqual(await loadVehicles(), { ...FLEET, copy: true });
  assert.deepEqual(await loadVehicles(), { ...FLEET, copy: true });
  assert.deepEqual(await loadVehicles(), { ...FLEET, copy: true });
});

test('loadVehicles: сервер отказал (403) — копия не отдаётся', async () => {
  savedCopy(7);
  serve(status(403));
  await assert.rejects(loadVehicles(), (error) => error.response.status === 403);
});

test('loadVehicles: копия другого сотрудника не отдаётся', async () => {
  savedCopy(7);
  login(8);
  resetProductionState();
  serve(offline());
  await assert.rejects(loadVehicles(), (error) => isOfflineError(error));
});

test('loadVehicles: после выхода из учётки копии нет', async () => {
  savedCopy(7);
  logout();
  login(7);
  serve(offline());
  await assert.rejects(loadVehicles(), (error) => isOfflineError(error));
});

test('loadVehicles: ответ после выхода из учётки не попадает в кэш следующего сотрудника', async () => {
  let answer;
  serve(new Promise((resolve) => { answer = resolve; }));
  const pending = loadVehicles();
  await until(() => stubs.requests.length === 1);
  logout();
  answer(FLEET);
  await pending;
  await wait(600);
  assert.equal(stubs.storage.has(PRODUCTION_CACHE_KEY), false);

  login(8);
  serve(offline());
  await assert.rejects(loadVehicles(), (error) => isOfflineError(error));
});
