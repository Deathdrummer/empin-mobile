import { useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { normalizeFolders } from '../utils/chatFolders';

/**
 * Свои папки чатов (личные, общие для веба и всех телефонов сотрудника). Один источник для экранов: список чатов,
 * окно «Папки с чатами», меню чата. С сервера кладёт useMessengerSync — после входа, при возврате из фона,
 * после переподключения Pusher и по chat.updated {folders:true} (изменили на другом устройстве). До ответа —
 * прошлый список с телефона, чтобы вкладки были с первого кадра (как кэш веба).
 * null — ещё не загружены; supported = false — у сервера папок нет (старый сервер: 404 или ответ без списка).
 */
export const CHAT_FOLDERS_STORAGE_KEY = '@chatFolders';

let state = { folders: null, supported: true };
const listeners = new Set();
let reload = null;
// Свои изменения: номер последнего и сколько ещё ждут ответа сервера
let changeSeq = 0;
let pendingChanges = 0;
// Вход в аккаунт: прочитанное с телефона после выхода не показываем
let session = 0;

const notify = () => listeners.forEach((listener) => {
  try {
    listener(state);
  } catch (error) {
    console.warn('[Messenger] Folders listener failed:', error?.message ?? error);
  }
});

const show = (folders) => {
  state = { folders, supported: true };
  notify();
  AsyncStorage.setItem(CHAT_FOLDERS_STORAGE_KEY, JSON.stringify(folders)).catch(() => {});
};

export const getChatFolders = () => state;

/** Перед запросом списка: ответ на запрос, начатый до своего изменения, не применяется (setServerChatFolders) */
export const chatFoldersRequestStamp = () => changeSeq;

/**
 * Ответ GET folders. Не применяется, пока своё изменение ждёт сервера или если оно было после начала запроса:
 * иначе запоздавший ответ вернул бы прежнее. Без списка в ответе — у сервера папок нет.
 */
export const setServerChatFolders = (data, stamp) => {
  if (pendingChanges > 0 || stamp !== changeSeq) return;
  if (!Array.isArray(data?.folders)) {
    setChatFoldersUnsupported();
    return;
  }
  const folders = normalizeFolders(data);
  if (state.supported && JSON.stringify(state.folders) === JSON.stringify(folders)) return;
  show(folders);
};

/**
 * Своё изменение — сразу на экране, затем на сервер. Возвращает finish(ok): ошибка — прежний список
 * (если после не было других своих изменений); в обоих случаях — перечитать с сервера.
 */
export const changeChatFolders = (folders) => {
  const previous = state.folders;
  const mine = session;
  changeSeq += 1;
  const seq = changeSeq;
  pendingChanges += 1;
  show(folders);
  let finished = false;
  return (ok) => {
    // Ответ после выхода из аккаунта — не трогаем
    if (finished || mine !== session) return Promise.resolve();
    finished = true;
    pendingChanges -= 1;
    if (!ok && seq === changeSeq && previous) show(previous);
    return reloadChatFolders();
  };
};

/** Сервер без папок */
export const setChatFoldersUnsupported = () => {
  state = { folders: [], supported: false };
  notify();
};

/** Прошлый список с телефона — пока нет ответа сервера */
export const restoreChatFolders = async () => {
  const mine = session;
  try {
    const raw = await AsyncStorage.getItem(CHAT_FOLDERS_STORAGE_KEY);
    if (raw && mine === session && state.folders === null) {
      state = { folders: normalizeFolders({ folders: JSON.parse(raw) }), supported: true };
      notify();
    }
  } catch {
    // нет копии — ждём сервер
  }
};

export const subscribeChatFolders = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** useMessengerSync отдаёт свою очередь загрузки; возвращает отказ от неё (выход из аккаунта) */
export const setChatFoldersLoader = (loader) => {
  reload = loader;
  return () => {
    if (reload === loader) reload = null;
  };
};

/** Перечитать с сервера той же очередью (после своего изменения, возврат на список) */
export const reloadChatFolders = () => (reload ? reload() : Promise.resolve());

/**
 * Не в аккаунте (выход и холодный запуск до проверки входа): в памяти папок нет. Копию на телефоне стирает
 * выход из аккаунта (App.js, clearSession) — при запуске она нужна для первого кадра.
 */
export const clearChatFolders = () => {
  session += 1;
  pendingChanges = 0;
  if (state.folders === null && state.supported) return;
  state = { folders: null, supported: true };
  notify();
};

/** { folders, supported } в компоненте */
export const useChatFolders = () => {
  const [value, setValue] = useState(state);
  useEffect(() => {
    setValue(state);
    return subscribeChatFolders(setValue);
  }, []);
  return value;
};
