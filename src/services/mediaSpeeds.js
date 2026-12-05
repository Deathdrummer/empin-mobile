import { useEffect, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { messengerAPI } from './api';
import { subscribeMessengerEvents } from './messengerStore';
import { mergeServerSpeeds, parseSpeed, settlePending, speedsPayload } from '../utils/voicePlayback';

/**
 * Скорости голосовых и видео — раздельные, общие для всех устройств сотрудника, как в вебе:
 * хранятся в настройках мессенджера на сервере (voice_speed / video_speed). На телефоне — копия
 * (@audio_playback_rate / @video_playback_rate) для первого кадра и для работы без связи.
 * Старый сервер без этих полей — скорость только на этом телефоне, как раньше.
 * Правка без связи помечается и уходит на сервер при следующей связи (до чтения настроек с сервера).
 */
const STORAGE_KEYS = { voice: '@audio_playback_rate', video: '@video_playback_rate' };
const PENDING_KEY = '@media_speeds_pending';
// Несколько нажатий подряд — один запрос
const PUSH_DELAY_MS = 700;

let speeds = { voice: 1, video: 1 };
let pending = {};
let loaded = false;
// Сменился сотрудник — ответы на запросы прежнего не применяются
let session = 0;
let pushTimer = null;
let pushing = false;
let pushAgain = false;
const listeners = new Set();

const emit = () => listeners.forEach((listener) => listener());

const subscribe = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const savePending = () => {
  const value = Object.keys(pending).length ? JSON.stringify(pending) : null;
  (value ? AsyncStorage.setItem(PENDING_KEY, value) : AsyncStorage.removeItem(PENDING_KEY)).catch(() => {});
};

const apply = (next) => {
  const changed = Object.keys(STORAGE_KEYS).filter((kind) => next[kind] !== speeds[kind]);
  if (!changed.length) return;
  speeds = { ...speeds, ...next };
  changed.forEach((kind) => AsyncStorage.setItem(STORAGE_KEYS[kind], String(speeds[kind])).catch(() => {}));
  emit();
};

const restored = (async () => {
  try {
    const [voice, video, savedPending] = await Promise.all([
      AsyncStorage.getItem(STORAGE_KEYS.voice),
      AsyncStorage.getItem(STORAGE_KEYS.video),
      AsyncStorage.getItem(PENDING_KEY),
    ]);
    // Правка, сделанная, пока читали хранилище, важнее сохранённой
    const fresh = { ...pending };
    speeds = {
      voice: fresh.voice ?? parseSpeed(voice) ?? speeds.voice,
      video: fresh.video ?? parseSpeed(video) ?? speeds.video,
    };
    const parsed = savedPending ? JSON.parse(savedPending) : {};
    pending = { ...(parsed && typeof parsed === 'object' ? parsed : {}), ...fresh };
  } catch (error) {
    console.warn('[MediaSpeeds] Не удалось прочитать скорости:', error?.message ?? error);
  } finally {
    loaded = true;
    emit();
  }
})();

export const getMediaSpeed = (kind) => speeds[kind];

/** Скорость голосовых ('voice') или видео ('video'); перерисовка при смене на любом устройстве */
export const useMediaSpeed = (kind) => useSyncExternalStore(subscribe, () => speeds[kind]);

export const useMediaSpeedsLoaded = () => useSyncExternalStore(subscribe, () => loaded);

export const subscribeMediaSpeeds = subscribe;

/**
 * Настройки мессенджера с сервера (GET/POST settings): скорости берутся, если сервер их знает.
 * Для общего источника настроек мессенджера: он может звать это со своим ответом вместо своего запроса.
 */
export const applyServerSpeeds = (settings) => {
  apply(mergeServerSpeeds(speeds, settings, pending));
};

const push = async () => {
  if (pushing) {
    pushAgain = true;
    return;
  }
  const sent = { ...pending };
  const body = speedsPayload(sent);
  if (!Object.keys(body).length) return;
  const started = session;
  pushing = true;
  try {
    const settings = await messengerAPI.updateSettings(body);
    if (started !== session) return;
    pending = settlePending(pending, sent);
    savePending();
    applyServerSpeeds(settings);
  } catch (error) {
    // Сервер отказал (не связь) — повторять бесполезно; без связи правка уйдёт при следующей связи
    const status = error?.response?.status;
    if (started === session && status && status < 500) {
      pending = settlePending(pending, sent);
      savePending();
    }
  } finally {
    pushing = false;
    if (pushAgain) {
      pushAgain = false;
      if (Object.keys(pending).length) push();
    }
  }
};

const schedulePush = () => {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(push, PUSH_DELAY_MS);
};

/** Выбор на этом телефоне: сразу на экране и в копии, на сервер — через PUSH_DELAY_MS */
export const setMediaSpeed = (kind, rate) => {
  const value = parseSpeed(rate);
  if (!STORAGE_KEYS[kind] || value === null) return;
  pending = { ...pending, [kind]: value };
  savePending();
  apply({ [kind]: value });
  schedulePush();
};

/** Перечитать с сервера; своя неотправленная правка уходит первой */
export const refreshMediaSpeeds = async () => {
  await restored;
  if (Object.keys(pending).length) {
    push();
    return;
  }
  const started = session;
  try {
    const settings = await messengerAPI.getSettings();
    if (started === session) applyServerSpeeds(settings);
  } catch {
    // Без связи — остаётся копия на телефоне
  }
};

/** Выход из аккаунта: неотправленная правка прежнего сотрудника не уходит от имени следующего */
export const resetMediaSpeedsSync = () => {
  session += 1;
  clearTimeout(pushTimer);
  pending = {};
  pushAgain = false;
  savePending();
};

/**
 * Скорости с сервера: при входе, при возврате в приложение и по chat.updated {settings:true}
 * (изменили на другом устройстве или в вебе).
 */
export const useMediaSpeedsSync = (isLoggedIn) => {
  useEffect(() => {
    if (!isLoggedIn) return undefined;
    let timer = null;
    const refreshSoon = () => {
      clearTimeout(timer);
      timer = setTimeout(refreshMediaSpeeds, 300);
    };
    refreshMediaSpeeds();
    const unsubscribe = subscribeMessengerEvents((name, data) => {
      if (name === 'chat.updated' && data?.settings) refreshSoon();
    });
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') refreshSoon();
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
      appState.remove();
    };
  }, [isLoggedIn]);
};
