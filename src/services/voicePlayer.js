import { useEffect, useSyncExternalStore } from 'react';
import { createAudioPlayer } from 'expo-audio';
import Toast from 'react-native-toast-message';
import { isCallAudioActive, onCallAudioChange } from './callAudioState';
import { prepareMediaPlayback, setVoicePlayingCheck } from './chatSounds';
import { getMediaSpeed, subscribeMediaSpeeds } from './mediaSpeeds';
import { subscribeMessengerEvents } from './messengerStore';
import { removedMessageIds, stepAction, tracksOf } from '../utils/voicePlayback';

/**
 * Один плеер голосовых на всё приложение (как playerStore веба): звук живёт здесь, а не в сообщении, —
 * не рвётся, когда сообщение уходит из ленты при прокрутке, при переходе к сообщению и при уходе из чата.
 * Пузырь голосового и полоска плеера только показывают состояние отсюда.
 * Трек: { key, chatId, chatType, chatTitle, messageId, uri, author, createdAt, duration }.
 * Плеер табеля (свой, с ползунком) и видео сюда не входят, но звучат по очереди с ним.
 */
// Позиция обновляется 10 раз в секунду — прогресс по волне идёт плавно
const UPDATE_MS = 100;

const IDLE = { track: null, playing: false, position: 0, loaded: 0 };
let state = IDLE;
let player = null;
let statusSubscription = null;
// Трек, загруженный в плеер (после «✕» — никакой: следующее включение с начала)
let loadedKey = null;
// Конец трека обработан (Android присылает «закончилось» в каждом обновлении, пока стоит в конце)
let finishedKey = null;
// Трек уже звучал: «закончилось», пришедшее от прежнего файла после смены трека, не считается
let armedKey = null;
// Позиция, до которой перемотать, когда файл загрузится (iPhone не перематывает незагруженный)
let pendingSeek = null;
// Номер последнего включения: пока готовился звук, могли включить другое
let playToken = 0;
const listeners = new Set();
const playlists = new Map();
// Плеер вне общего (голосовые табеля): одновременно звучит что-то одно
let external = null;

const set = (patch) => {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
};

const subscribe = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const releasePlayer = () => {
  statusSubscription?.remove();
  statusSubscription = null;
  if (player) {
    try {
      player.pause();
    } catch {}
    try {
      player.remove();
    } catch {}
  }
  player = null;
  loadedKey = null;
  armedKey = null;
  pendingSeek = null;
};

const onStatus = (status) => {
  const { track } = state;
  if (!track) return;
  const patch = { playing: Boolean(status.playing) };
  if (status.playing) armedKey = track.key;
  if (Number.isFinite(status.currentTime)) patch.position = status.currentTime;
  if (Number.isFinite(status.duration) && status.duration > 0) patch.loaded = status.duration;
  if (pendingSeek !== null && status.isLoaded) {
    const target = pendingSeek;
    pendingSeek = null;
    if (Math.abs((status.currentTime || 0) - target) > 0.5) {
      player?.seekTo(target).catch(() => {});
      patch.position = target;
    }
  }
  if (status.didJustFinish && armedKey === track.key && finishedKey !== track.key) {
    finishedKey = track.key;
    set(patch);
    onEnded(track);
    return;
  }
  set(patch);
};

const ensurePlayer = (uri) => {
  if (player) {
    player.replace({ uri });
    return player;
  }
  player = createAudioPlayer({ uri }, { updateInterval: UPDATE_MS });
  player.shouldCorrectPitch = true;
  statusSubscription = player.addListener('playbackStatusUpdate', onStatus);
  return player;
};

const pauseExternal = () => {
  try {
    if (external?.player?.playing) external.player.pause();
  } catch {
    // Плеер табеля уже освобождён (экран закрыт)
  }
};

const pausePlayer = () => {
  if (!player) return;
  try {
    if (player.playing || state.playing) player.pause();
  } catch (error) {
    console.warn('[Voice] Не удалось поставить на паузу:', error?.message ?? error);
  }
  set({ playing: false });
};

/** Голосовые этого чата по порядку ленты — для ⏮/⏭ и автоследующего (обновляется с лентой) */
export const setVoicePlaylist = (chatId, list) => {
  if (chatId) playlists.set(Number(chatId), list);
};

const playlistOf = (track) => playlists.get(Number(track?.chatId)) ?? [];

/** Включить голосовое; from — с какой секунды (касание по волне не играющего голосового) */
export const playVoice = async (track, from) => {
  if (!track?.uri) return;
  // Во время звонка аудиосессией владеет разговор
  if (isCallAudioActive()) {
    Toast.show({ type: 'info', text1: 'Идёт звонок', position: 'top', visibilityTime: 2500 });
    return;
  }
  // Полные сведения о треке (чат, его название) — из ленты, если она их знает
  const full = playlistOf(track).find((item) => item.key === track.key) ?? track;
  const token = ++playToken;
  pauseExternal();
  const fresh = loadedKey !== full.key;
  try {
    if (fresh) {
      ensurePlayer(full.uri);
      loadedKey = full.key;
      armedKey = null;
      pendingSeek = from > 0 ? from : null;
      set({ track: full, playing: false, position: from > 0 ? from : 0, loaded: 0 });
    } else if (state.track?.key !== full.key) {
      set({ track: full });
    }
    finishedKey = null;
    // Голосовое слышно и при выключенном звуке iPhone (как в Telegram)
    await prepareMediaPlayback();
    if (token !== playToken || !player) return;
    player.setPlaybackRate(getMediaSpeed('voice'), 'high');
    if (from !== undefined && from !== null) player.seekTo(Math.max(0, from)).catch(() => {});
    player.play();
    set({ playing: true });
  } catch (error) {
    console.warn('[Voice] Не удалось воспроизвести:', error?.message ?? error);
    set({ playing: false });
  }
};

/** Пузырь и ⏯ полоски: играет это — пауза, иначе — играть */
export const toggleVoice = (track) => {
  if (state.track?.key === track?.key && state.playing) pausePlayer();
  else playVoice(track);
};

/** Пауза: открыли видео, начали запись, включили голосовое табеля */
export const pauseVoice = () => {
  // Во время звонка аудиосессию не трогаем (голосовое и так стоит: пауза — в начале звонка)
  if (isCallAudioActive()) return;
  pausePlayer();
  pauseExternal();
};

export const seekVoice = (seconds) => {
  if (!player || !state.track) return;
  const target = Math.max(0, Number(seconds) || 0);
  finishedKey = null;
  player.seekTo(target).catch(() => {});
  set({ position: target });
};

/** ⏮/⏭: соседнее голосовое ленты этого чата; ⏮ на первом — в начало, ⏭ на последнем — ничего */
export const stepVoice = (dir) => {
  const { track } = state;
  if (!track) return;
  const action = stepAction(playlistOf(track), track.key, dir);
  if (action?.play) playVoice(action.play);
  else if (action?.seek === 0) seekVoice(0);
};

function onEnded(track) {
  const action = stepAction(playlistOf(track), track.key, 1);
  if (action?.play) {
    playVoice(action.play);
    return;
  }
  // Последнее: пауза в начале, полоска остаётся до «✕» (как в вебе)
  try {
    player?.pause();
    player?.seekTo(0).catch(() => {});
  } catch {}
  set({ playing: false, position: 0 });
}

/** «✕» на полоске, удалили играющее сообщение, выход из аккаунта: стоп, полоска уходит */
export const stopVoice = () => {
  playToken += 1;
  releasePlayer();
  finishedKey = null;
  state = IDLE;
  listeners.forEach((listener) => listener());
};

/** Выход из аккаунта: звук и ленты прежнего сотрудника не остаются */
export const resetVoicePlayer = () => {
  stopVoice();
  playlists.clear();
};

export const getVoiceState = () => state;

export const subscribeVoice = subscribe;

export const isVoicePlaying = () => Boolean(state.playing);

/** Состояние общего плеера целиком (полоска) */
export const useVoicePlayer = () => useSyncExternalStore(subscribe, getVoiceState);

/** Состояние для одного голосового: перерисовывается только тот пузырь, что играет */
export const useVoiceTrackState = (key) => useSyncExternalStore(
  subscribe,
  () => (state.track && state.track.key === key ? state : IDLE),
);

/** Лента чата сообщает свои голосовые общему плееру */
export const useVoicePlaylist = (chatId, messages, { mediaOf, authorOf, chatType, title }) => {
  useEffect(() => {
    if (!chatId) return;
    setVoicePlaylist(chatId, tracksOf(messages, { mediaOf, authorOf, chat: { chatId, chatType, title } }));
  }, [chatId, messages, mediaOf, authorOf, chatType, title]);
};

/** Удалили на этом телефоне (у всех или у меня): играющее голосовое этих сообщений останавливается */
export const stopVoiceOf = (messageIds) => {
  const ids = new Set((messageIds || []).map(Number));
  if (!ids.size) return;
  playlists.forEach((list, chatId) => {
    if (list.some((track) => ids.has(Number(track.messageId)))) {
      playlists.set(chatId, list.filter((track) => !ids.has(Number(track.messageId))));
    }
  });
  if (state.track && ids.has(Number(state.track.messageId))) stopVoice();
};

/**
 * Плеер табеля включился — общий на паузу, и наоборот (как прежний AudioPlayerContext).
 * Повторная регистрация того же id ничего не останавливает.
 */
export const registerExternalPlayer = (externalPlayer, id) => {
  if (external && external.id !== id) {
    try {
      external.player.pause();
    } catch {}
  }
  external = { player: externalPlayer, id };
  pausePlayer();
};

export const unregisterExternalPlayer = (id) => {
  if (external?.id === id) external = null;
};

// Начался звонок — играющее голосовое на паузу сразу (до ответа): иначе оно звучало бы поверх разговора,
// а пауза уже во время разговора на iOS выключила бы общую аудиосессию вместе со звуком звонка
onCallAudioChange((active) => {
  if (!active) return;
  if (player && (player.playing || state.playing)) pausePlayer();
  pauseExternal();
});

// Новая скорость (здесь, на другом устройстве или в вебе) — сразу и для играющего голосового
subscribeMediaSpeeds(() => {
  if (!player || !state.playing) return;
  try {
    player.setPlaybackRate(getMediaSpeed('voice'), 'high');
  } catch {}
});

// Сообщение удалили у всех или «у меня» на другом устройстве
subscribeMessengerEvents((name, data) => {
  const ids = removedMessageIds(name, data);
  if (ids.length) stopVoiceOf(ids);
});

// Звук отправки не переключает аудиосессию iPhone в «тихий» режим, пока играет голосовое
setVoicePlayingCheck(isVoicePlaying);
