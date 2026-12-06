import { useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { normalizeFolders } from '../utils/chatFolders';

/**
 * Свои папки чатов (личные, общие для веба и всех телефонов сотрудника). Один источник для экранов: список чатов,
 * окно «Папки с чатами», меню чата. С сервера кладёт useMessengerSync — после входа, при возврате из фона,
 * после переподключения Pusher и по chat.updated {folders:true} (изменили на другом устройстве), — и экран после
 * своего изменения. До ответа — прошлый список с телефона, чтобы вкладки были с первого кадра (как кэш веба).
 * null — ещё не загружены; supported = false — у сервера папок нет (старый сервер: 404).
 */
const STORAGE_KEY = '@chatFolders';

let state = { folders: null, supported: true };
const listeners = new Set();
let reload = null;

const notify = () => listeners.forEach((listener) => {
  try {
    listener(state);
  } catch (error) {
    console.warn('[Messenger] Folders listener failed:', error?.message ?? error);
  }
});

export const getChatFolders = () => state;

/** Ответ GET folders (или список после своего изменения) */
export const setChatFolders = (data) => {
  const folders = normalizeFolders(data);
  state = { folders, supported: true };
  notify();
  AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(folders)).catch(() => {});
};

/** Сервер без папок */
export const setChatFoldersUnsupported = () => {
  state = { folders: [], supported: false };
  notify();
};

/** Прошлый список с телефона — пока нет ответа сервера */
export const restoreChatFolders = async () => {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (raw && state.folders === null) {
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

/** Выход из аккаунта: папки прежнего сотрудника не показываем и не храним */
export const clearChatFolders = () => {
  AsyncStorage.removeItem(STORAGE_KEY).catch(() => {});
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
