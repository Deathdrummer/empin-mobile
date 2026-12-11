import { useEffect, useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import { createAudioPlayer, setIsAudioActiveAsync } from 'expo-audio';
import Toast from 'react-native-toast-message';
import { isCallAudioActive, onCallAudioChange } from './callAudioState';
import { prepareMediaPlayback, setVoicePlayingCheck, setVoiceRecordingCheck } from './chatSounds';
import { getMediaSpeed, subscribeMediaSpeeds } from './mediaSpeeds';
import { subscribeMessengerEvents } from './messengerStore';
import {
  anyRecording, canReleaseAudioSession, isRemovedTrack, neighbour, pendingSeekReady, removedMessageIds, seekNow,
  stepAction, tracksOf,
} from '../utils/voicePlayback';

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
// iPhone: аудиосессия отпускается чуть позже паузы — сразу следом могут включить снова
const RELEASE_SESSION_MS = 100;
let releaseTimer = null;
// Рекордеры голосовых (поле ввода чатов и переписки задания): пока идёт запись, сессию не отпускаем
const recorders = new Set();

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
    // Во время звонка pause() не нужен: освобождение ниже глушит звук и аудиосессию разговора не трогает
    if (!isCallAudioActive()) {
      try {
        player.pause();
      } catch {}
    }
    try {
      player.remove();
    } catch {}
    // Освободить сразу: иначе плеер (на Android — ExoPlayer с декодером и опросом статуса) жил бы до сборки мусора
    try {
      player.release();
    } catch {}
  }
  player = null;
  loadedKey = null;
  armedKey = null;
  pendingSeek = null;
};

// Готов ли файл в плеере сейчас (свойство самого плеера, а не пришедшего статуса)
const playerLoaded = () => {
  try {
    return Boolean(player?.isLoaded);
  } catch {
    return false;
  }
};
const playerTime = () => {
  try {
    return Number(player?.currentTime) || 0;
  } catch {
    return 0;
  }
};
// iPhone не перематывает неготовый файл (исключение и падение) — перемотка ждёт готовности
const canSeekNow = () => seekNow(Platform.OS, playerLoaded());

const onStatus = (status) => {
  const { track } = state;
  if (!track) return;
  const patch = { playing: Boolean(status.playing) };
  if (status.playing) armedKey = track.key;
  if (Number.isFinite(status.currentTime)) patch.position = status.currentTime;
  if (Number.isFinite(status.duration) && status.duration > 0) patch.loaded = status.duration;
  if (pendingSeek !== null && player && pendingSeekReady(Platform.OS, status.isLoaded, playerLoaded())) {
    const target = pendingSeek;
    pendingSeek = null;
    const current = Platform.OS === 'ios' ? playerTime() : (status.currentTime || 0);
    if (Math.abs(current - target) > 0.5) {
      player.seekTo(target).catch(() => {});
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
  // keepAudioSessionActive: пауза не выключает аудиосессию iPhone сама (через 0,1 с она выключила бы и уже
  // начавшуюся запись или звонок) — отпускаем её сами, когда ничего не звучит (releaseAudioSession)
  player = createAudioPlayer({ uri }, { updateInterval: UPDATE_MS, keepAudioSessionActive: true });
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

const externalPlaying = () => {
  try {
    return Boolean(external?.player?.playing);
  } catch {
    return false;
  }
};

const cancelSessionRelease = () => {
  clearTimeout(releaseTimer);
  releaseTimer = null;
};

/** Поле ввода с записью голосовых сообщает свой рекордер (в useEffect); возвращает отписку */
export const registerVoiceRecorder = (recorder) => {
  recorders.add(recorder);
  return () => {
    recorders.delete(recorder);
  };
};

/**
 * Идёт запись голосового: выключение аудиосессии iPhone или смена её режима остановили бы запись, а звук
 * голосового попал бы в неё
 */
export const isVoiceRecording = () => anyRecording(recorders);

/**
 * iPhone: отпустить аудиосессию после паузы, конца или «✕» (музыка других приложений продолжается), если за
 * это время ничего не включили. Плеер табеля зовёт то же после своей паузы
 */
export const releaseAudioSession = () => {
  if (Platform.OS !== 'ios') return;
  cancelSessionRelease();
  releaseTimer = setTimeout(() => {
    releaseTimer = null;
    const free = canReleaseAudioSession({
      os: Platform.OS,
      inCall: isCallAudioActive(),
      voicePlaying: Boolean(state.playing || (player && playerPlaying())),
      externalPlaying: externalPlaying(),
      recording: isVoiceRecording(),
    });
    if (free) setIsAudioActiveAsync(false).catch(() => {});
  }, RELEASE_SESSION_MS);
};

function playerPlaying() {
  try {
    return Boolean(player?.playing);
  } catch {
    return false;
  }
}

const pausePlayer = () => {
  if (!player) return;
  try {
    if (player.playing || state.playing) player.pause();
  } catch (error) {
    console.warn('[Voice] Не удалось поставить на паузу:', error?.message ?? error);
  }
  set({ playing: false });
};

const playlistOf = (track) => playlists.get(Number(track?.chatId)) ?? [];

/** Есть ли куда шагнуть от играющего (как canStep веба): ⏮/⏭ без соседнего голосового неактивны */
export const canStepVoice = (dir) => {
  const { track } = state;
  return Boolean(track && neighbour(playlistOf(track), track.key, dir));
};

const stepFlags = () => `${canStepVoice(-1)}:${canStepVoice(1)}`;

/** Голосовые этого чата по порядку ленты — для ⏮/⏭ и автоследующего (обновляется с лентой) */
export const setVoicePlaylist = (chatId, list) => {
  if (!chatId) return;
  const before = stepFlags();
  playlists.set(Number(chatId), list);
  // Пришло или удалилось соседнее голосовое — полоска пересчитает, активны ли ⏮/⏭
  if (stepFlags() !== before) set({});
};

/** Включить голосовое; from — с какой секунды (касание по волне не играющего голосового) */
export const playVoice = async (track, from) => {
  if (!track?.uri) return;
  // Во время звонка аудиосессией владеет разговор
  if (isCallAudioActive()) {
    Toast.show({ type: 'info', text1: 'Идёт звонок', position: 'top', visibilityTime: 2500 });
    return;
  }
  // Зафиксированная запись: звук попал бы в неё, а смена режима аудиосессии на iPhone её остановила бы
  if (isVoiceRecording()) return;
  // Полные сведения о треке (чат, его название) — из ленты, если она их знает
  const full = playlistOf(track).find((item) => item.key === track.key) ?? track;
  const token = ++playToken;
  cancelSessionRelease();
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
    // Звонок начался, пока готовился звук: его пауза уже прошла — поверх разговора не включаем
    if (isCallAudioActive()) {
      set({ playing: false });
      return;
    }
    player.setPlaybackRate(getMediaSpeed('voice'), 'high');
    if (from !== undefined && from !== null) {
      const target = Math.max(0, from);
      if (canSeekNow()) player.seekTo(target).catch(() => {});
      else pendingSeek = target;
    }
    player.play();
    set({ playing: true });
  } catch (error) {
    console.warn('[Voice] Не удалось воспроизвести:', error?.message ?? error);
    set({ playing: false });
  }
};

/** Пузырь и ⏯ полоски: играет это — пауза, иначе — играть */
export const toggleVoice = (track) => {
  if (state.track?.key === track?.key && state.playing) {
    pausePlayer();
    releaseAudioSession();
  } else {
    playVoice(track);
  }
};

/** Пауза: открыли видео, начали запись, включили голосовое табеля */
export const pauseVoice = () => {
  // Во время звонка аудиосессию не трогаем (голосовое и так стоит: пауза — в начале звонка)
  if (isCallAudioActive()) return;
  // Сессия остаётся включённой: следом её берёт запись или видео
  cancelSessionRelease();
  pausePlayer();
  pauseExternal();
};

export const seekVoice = (seconds) => {
  if (!player || !state.track) return;
  const target = Math.max(0, Number(seconds) || 0);
  finishedKey = null;
  if (canSeekNow()) player.seekTo(target).catch(() => {});
  else pendingSeek = target;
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
  releaseAudioSession();
}

/** «✕» на полоске, удалили играющее сообщение, выход из аккаунта: стоп, полоска уходит */
export const stopVoice = () => {
  playToken += 1;
  // Стоявшее на паузе сессию уже отпустило (или её держит запись) — отпускаем, только если звучало
  const wasPlaying = Boolean(state.playing || playerPlaying());
  releasePlayer();
  finishedKey = null;
  state = IDLE;
  listeners.forEach((listener) => listener());
  if (wasPlaying) releaseAudioSession();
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

/**
 * Лента чата → его плейлист. messages = null — лента ещё не загружена (повторный вход в чат, нет связи):
 * прежний плейлист остаётся, иначе ⏭ и автоследующее играющего голосового не сработали бы (как в вебе)
 */
export const syncVoicePlaylist = (chatId, messages, { mediaOf, authorOf, chatType, title }) => {
  if (!chatId || !messages) return;
  setVoicePlaylist(chatId, tracksOf(messages, { mediaOf, authorOf, chat: { chatId, chatType, title } }));
};

/** Лента чата сообщает свои голосовые общему плееру */
export const useVoicePlaylist = (chatId, messages, { mediaOf, authorOf, chatType, title }) => {
  useEffect(() => {
    syncVoicePlaylist(chatId, messages, { mediaOf, authorOf, chatType, title });
  }, [chatId, messages, mediaOf, authorOf, chatType, title]);
};

/**
 * Удалили (у всех или у меня) сообщения чата chatId: играющее голосовое этих сообщений останавливается. Номера
 * сообщений разных чатов пересекаются (чат объекта — своя таблица), поэтому сравниваются вместе с чатом
 */
export const stopVoiceOf = (messageIds, chatId = null) => {
  const ids = new Set((messageIds || []).map(Number));
  if (!ids.size) return;
  const gone = (track) => isRemovedTrack(track, chatId, ids);
  const before = stepFlags();
  playlists.forEach((list, key) => {
    if ((chatId == null || Number(key) === Number(chatId)) && list.some(gone)) {
      playlists.set(key, list.filter((track) => !gone(track)));
    }
  });
  if (state.track && gone(state.track)) stopVoice();
  else if (stepFlags() !== before) set({});
};

/**
 * Плеер табеля включился — общий на паузу, и наоборот (как прежний AudioPlayerContext).
 * Повторная регистрация того же id ничего не останавливает.
 */
export const registerExternalPlayer = (externalPlayer, id) => {
  cancelSessionRelease();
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
  const { chatId, ids } = removedMessageIds(name, data);
  if (ids.length) stopVoiceOf(ids, chatId);
});

// Звук отправки не переключает аудиосессию iPhone в «тихий» режим, пока играет голосовое, и молчит во время записи
setVoicePlayingCheck(isVoicePlaying);
setVoiceRecordingCheck(isVoiceRecording);
