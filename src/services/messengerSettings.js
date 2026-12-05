import { useEffect, useState } from 'react';

/**
 * Настройки мессенджера с сервера (messenger_settings — общие для веба и всех телефонов сотрудника): mute_objects,
 * open_chats_on_start, avatar, voice_speed и video_speed (1 | 1.25 | 1.5 | 2; старый сервер их не отдаёт).
 * Один источник для экранов. Сюда кладёт ответ сервера useMessengerSync — после входа, при возврате из фона,
 * после переподключения Pusher и по chat.updated {settings:true} (изменили на другом устройстве), — и экран,
 * сохранивший настройку, — ответ своего POST. null — ещё не загружены.
 * Скорости голосовых и видео отсюда берёт services/mediaSpeeds (и сам кладёт сюда свою правку и ответ своего POST).
 */
let settings = null;
const listeners = new Set();
// Перечитать с сервера по очереди (useMessengerSync): ответ более раннего запроса не затрёт свежий
let reload = null;

const notify = () => listeners.forEach((listener) => {
  try {
    listener(settings);
  } catch (error) {
    console.warn('[Messenger] Settings listener failed:', error?.message ?? error);
  }
});

export const getMessengerSettings = () => settings;

/** Ответ сервера целиком или часть полей (своё изменение до ответа) */
export const setMessengerSettings = (values) => {
  if (!values || typeof values !== 'object') return;
  // POST отвечает ещё и числом непрочитанных — это не настройка
  const { total_unread: _totalUnread, ...rest } = values;
  settings = { ...(settings || {}), ...rest };
  notify();
};

export const subscribeMessengerSettings = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** useMessengerSync отдаёт свою очередь загрузки; возвращает отказ от неё (выход из аккаунта) */
export const setMessengerSettingsLoader = (loader) => {
  reload = loader;
  return () => {
    if (reload === loader) reload = null;
  };
};

/**
 * Перечитать настройки с сервера (экран профиля при открытии) — той же очередью, что и по событиям: отдельный
 * запрос мог бы ответить позже свежего и вернуть прежние значения. Не вошли — ничего
 */
export const reloadMessengerSettings = () => (reload ? reload() : Promise.resolve());

/** Выход из аккаунта: настройки прежнего сотрудника не показываем */
export const clearMessengerSettings = () => {
  if (settings === null) return;
  settings = null;
  notify();
};

/** Текущие настройки в компоненте; null — ещё не загружены */
export const useMessengerSettings = () => {
  const [value, setValue] = useState(settings);
  useEffect(() => {
    setValue(settings);
    return subscribeMessengerSettings(setValue);
  }, []);
  return value;
};
