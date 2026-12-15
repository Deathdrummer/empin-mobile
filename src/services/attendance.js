import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Toast from 'react-native-toast-message';
import api from './api';
import { cachedTask, emitTasksChanged, noteServerToday, saveTask } from './production';
import { getUserFacingError } from '../utils/userFacingError';
import { isOfflineError } from '../utils/tasks';
import { outboxRejectedTitle } from '../utils/attendance';

/**
 * Выход на смену (ТЗ, раздел 7): плашка, самоотметка, заявка состава, подтверждение в задании. Без связи действие лежит
 * в очереди с временем нажатия и уходит при появлении связи; засчитывается по времени нажатия (П-СМ-03а, п. 9.1)
 */

const WRITE = { timeout: 30000 };

export const attendanceAPI = {
  today: async () => (await api.get('/production/attendance/today', { timeout: 15000 })).data,
  mark: async (body) => (await api.post('/production/attendance/mark', body, WRITE)).data,
  crew: async (body) => (await api.post('/production/attendance/crew', body, WRITE)).data,
  confirm: async (taskId, body) => (await api.post(`/production/tasks/${taskId}/attendance`, body, WRITE)).data,
};

// ---- Плашка на сегодня: с сервера; без связи — последняя полученная ----

const TODAY_KEY = '@attendanceToday';
let todayValue = null;
let clockOffset = 0; // серверное время − время телефона, мс
const todayListeners = new Set();

const setToday = (value) => {
  todayValue = value;
  todayListeners.forEach((listener) => listener(todayValue));
};

export const loadAttendanceToday = async (staffId) => {
  try {
    const data = await attendanceAPI.today();
    const now = Date.parse(data?.now);
    if (!Number.isNaN(now)) clockOffset = now - Date.now();
    noteServerToday(data?.date);
    setToday({ ...data, staffId });
    AsyncStorage.setItem(TODAY_KEY, JSON.stringify({ ...data, staffId })).catch(() => {});
  } catch {
    if (!todayValue) {
      try {
        const saved = JSON.parse((await AsyncStorage.getItem(TODAY_KEY)) || 'null');
        if (saved && Number(saved.staffId) === Number(staffId)) setToday({ ...saved, offline: true });
      } catch {
        // сохранённого нет — плашка появится при связи
      }
    }
  }
  return todayValue;
};

export const useAttendanceToday = () => {
  const [value, setValue] = useState(todayValue);
  useEffect(() => {
    todayListeners.add(setValue);
    setValue(todayValue);
    return () => todayListeners.delete(setValue);
  }, []);
  return value;
};

/** «Сейчас» по серверу: окна 05:00–10:00 и с 10:00 считаются по серверному времени (п. 9.2) */
export const serverNow = () => new Date(Date.now() + clockOffset);

// ---- Очередь отправки ----

const OUTBOX_KEY = '@attendanceOutbox';
const RETRY_MS = 20000;
let queue = null;
let flushing = false;
let retryTimer = null;
// Выход из учётки: ответы на действия прежнего сотрудника, пришедшие после него, не применяются, его очередь не
// продолжается
let account = 0;
const queueListeners = new Set();
const resultListeners = new Set();

const notify = () => queueListeners.forEach((listener) => listener(queue || []));

const load = async () => {
  if (queue) return queue;
  try {
    queue = JSON.parse((await AsyncStorage.getItem(OUTBOX_KEY)) || '[]');
  } catch {
    queue = [];
  }
  return queue;
};

const persist = () => AsyncStorage.setItem(OUTBOX_KEY, JSON.stringify(queue || [])).catch(() => {});

const newUuid = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

const send = (item, offline) => {
  const body = {
    ...item.body,
    client_uuid: item.uuid,
    ...(offline ? { offline: true, pressed_at: item.pressedAt, device_now: new Date().toISOString() } : {}),
  };
  if (item.kind === 'mark') return attendanceAPI.mark(body);
  if (item.kind === 'crew') return attendanceAPI.crew(body);
  return attendanceAPI.confirm(item.taskId, body);
};

const scheduleRetry = () => {
  clearTimeout(retryTimer);
  if ((queue || []).length) retryTimer = setTimeout(() => flushAttendance(), RETRY_MS);
};

/** Подтверждение принято: сохранённая карточка задания — с блоком «Выход» из ответа (откроется и без связи) */
const saveConfirmed = async (item, result) => {
  const own = account;
  const saved = result?.attendance ? await cachedTask(item.taskId) : null;
  if (saved && own === account) saveTask(item.taskId, { ...saved, attendance: result.attendance });
};

const finish = (item, result, error = null) => {
  queue = queue.filter((entry) => entry.uuid !== item.uuid);
  persist();
  notify();
  // Не принято — причина на любом экране, а не только при открытой плашке сегодняшнего дня (п. 9.3, П-СМ-13а)
  if (error) Toast.show({ type: 'error', text1: outboxRejectedTitle(item), text2: error, position: 'top' });
  resultListeners.forEach((listener) => listener(item, result, error));
  if (item.kind === 'confirm') {
    saveConfirmed(item, result).catch(() => {});
    // Значки неподтверждённых и счётчик в календаре — заново (П-ЗД-44)
    emitTasksChanged([item.date]);
  }
};

/** Отправить ожидающее по порядку: отметка раньше заявки и подтверждения */
export const flushAttendance = async () => {
  if (flushing) return;
  flushing = true;
  const own = account;
  try {
    await load();
    for (const item of [...queue]) {
      try {
        const result = await send(item, true);
        if (own !== account) return;
        finish(item, result);
      } catch (error) {
        if (own !== account) return;
        const status = error?.response?.status;
        if (isOfflineError(error) || !status || status >= 500 || status === 429) break;
        finish(item, null, getUserFacingError(error, 'Не принято'));
      }
    }
  } finally {
    flushing = false;
    scheduleRetry();
  }
};

/**
 * Отправить сразу; нет связи — в очередь с временем нажатия.
 *
 * @returns {Promise<{data?: object, queued?: boolean}>} ответ сервера или признак «уйдёт при появлении связи»
 */
export const submitAttendance = async ({ kind, taskId = null, body, staffId, date = null }) => {
  const own = account;
  await load();
  const item = { uuid: newUuid(), kind, taskId, body, staffId, date, pressedAt: new Date().toISOString() };
  try {
    const data = await send(item, false);
    // Подтверждение — и в сохранённой карточке задания: она и окно отчёта без связи откроются уже подтверждёнными.
    // Учётку сменили, пока шёл запрос, — в кэш следующего сотрудника не пишем
    if (kind === 'confirm' && own === account) saveConfirmed(item, data).catch(() => {});
    return { data };
  } catch (error) {
    // Учётку сменили, пока шёл запрос, — в очередь следующего сотрудника не кладём
    if (!isOfflineError(error) || own !== account) throw error;
    queue = [...queue, item];
    persist();
    notify();
    scheduleRetry();
    return { queued: true };
  }
};

/** Неотправленное текущего сотрудника */
export const useAttendanceOutbox = (staffId) => {
  const [items, setItems] = useState(queue || []);
  useEffect(() => {
    queueListeners.add(setItems);
    load().then(() => setItems(queue));
    return () => queueListeners.delete(setItems);
  }, []);
  return items.filter((item) => Number(item.staffId) === Number(staffId));
};

/** Действие из очереди принято или отклонено сервером */
export const subscribeAttendanceResult = (listener) => {
  resultListeners.add(listener);
  return () => resultListeners.delete(listener);
};

/** Выход из учётки: очередь и плашка прежнего сотрудника не должны остаться */
export const clearAttendanceState = async () => {
  account += 1;
  clearTimeout(retryTimer);
  queue = [];
  notify();
  setToday(null);
  await AsyncStorage.multiRemove([OUTBOX_KEY, TODAY_KEY]).catch(() => {});
};

AppState.addEventListener('change', (state) => {
  if (state === 'active') flushAttendance();
});
