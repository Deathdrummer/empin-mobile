import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Directory, Paths } from 'expo-file-system';
import api, { commentFormData } from './api';
import { isOfflineError } from '../utils/tasks';

/**
 * Сообщения задания, поставленные в очередь прежним мини-чатом без связи (ИС-ЗД-16, п. 9.1): досылаются по одному,
 * когда появляется связь; при выходе из учётки очередь очищается
 */

const SEND_TIMEOUT_MS = 60000;

const send = async (taskId, item) => {
  const fields = { message: item.message, reply_to_id: item.replyToId, client_uuid: item.uuid };
  const body = item.files?.length ? commentFormData(fields, item.files) : fields;
  const config = item.files?.length
    ? { headers: { 'Content-Type': 'multipart/form-data' }, timeout: SEND_TIMEOUT_MS }
    : { timeout: SEND_TIMEOUT_MS };
  return (await api.post(`/production/tasks/${taskId}/comments`, body, config)).data;
};

// ---- Очередь отправки ----

const TASK_CHAT_OUTBOX_KEY = '@taskChatOutbox';
const OUTBOX_DIR = 'task-chat-outbox';
const RETRY_MS = 20000;

let queue = null;
let flushing = false;
let retryTimer = null;

const load = async () => {
  if (queue) return queue;
  try {
    queue = JSON.parse((await AsyncStorage.getItem(TASK_CHAT_OUTBOX_KEY)) || '[]');
  } catch {
    queue = [];
  }
  return queue;
};

const persist = () => AsyncStorage.setItem(TASK_CHAT_OUTBOX_KEY, JSON.stringify(queue || [])).catch(() => {});

const dropFiles = (uuid) => {
  try {
    const dir = new Directory(Paths.document, OUTBOX_DIR, uuid);
    if (dir.exists) dir.delete();
  } catch {
    // Файлы не удалились — займут место до очистки кэша, на отправку не влияют
  }
};

const scheduleRetry = () => {
  clearTimeout(retryTimer);
  if ((queue || []).some((item) => item.status === 'pending')) {
    retryTimer = setTimeout(() => flushTaskChat(), RETRY_MS);
  }
};

/** Отправить ожидающее по порядку */
export const flushTaskChat = async () => {
  if (flushing) return;
  flushing = true;
  try {
    await load();
    // Не принятые сервером прежде (их показывал мини-чат) — убрать
    const rejected = queue.filter((item) => item.status !== 'pending');
    if (rejected.length) {
      rejected.forEach((item) => dropFiles(item.uuid));
      queue = queue.filter((item) => item.status === 'pending');
      persist();
    }
    for (const item of [...queue]) {
      try {
        await send(item.taskId, item);
      } catch (error) {
        const status = error?.response?.status;
        if (isOfflineError(error) || !status || status >= 500 || status === 429) break;
        // Сервер не принял — показать и повторить уже негде
      }
      queue = queue.filter((entry) => entry.uuid !== item.uuid);
      persist();
      dropFiles(item.uuid);
    }
  } finally {
    flushing = false;
    scheduleRetry();
  }
};

/** Выход из учётки: очередь прежнего сотрудника не должна уйти от имени следующего */
export const clearTaskChatOutbox = async () => {
  clearTimeout(retryTimer);
  const items = await load();
  items.forEach((item) => dropFiles(item.uuid));
  queue = [];
  await AsyncStorage.removeItem(TASK_CHAT_OUTBOX_KEY).catch(() => {});
};

// Приложение вернулось из фона — связь могла появиться
AppState.addEventListener('change', (state) => {
  if (state === 'active') flushTaskChat();
});
