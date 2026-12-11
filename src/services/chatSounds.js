import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';
import { isCallAudioActive } from './callAudioState';

/**
 * Звуки в чате (как в Telegram): короткий звук, когда сообщение ушло на сервер.
 * На iPhone его глушит переключатель звука на корпусе, во время звонка он не играет.
 * На Android беззвучный режим из Expo не прочитать — звук выключается в профиле («Звуки в чате»).
 */
const STORAGE_KEY = '@chatSounds';
// Громкость звука отправки: тихий щелчок, как в WhatsApp (было 0.8 — слишком громко). 0.2 ≈ −12 дБ к прежнему
const MESSAGE_SENT_VOLUME = 0.2;

let enabled = true;
let sentPlayer = null;
// Играет ли сейчас голосовое (общий плеер сообщает сам — без взаимного импорта). Свойство объекта, а не
// переменная с функцией: в сборке Android чтение только в ветке iOS выпадает, и Metro удаляет такую переменную
// вместе с объявлением, оставляя присваивание (ReferenceError при запуске)
const voice = { isPlaying: () => false, isRecording: () => false };

export const setVoicePlayingCheck = (check) => {
  voice.isPlaying = check;
};

/** Идёт ли запись голосового (сообщает общий плеер) */
export const setVoiceRecordingCheck = (check) => {
  voice.isRecording = check;
};

const ensurePlayer = () => {
  if (!sentPlayer) sentPlayer = createAudioPlayer(require('../../assets/sounds/message-sent.wav'));
  return sentPlayer;
};

/** При запуске: настройка и заранее загруженный звук — первый раз он играет без задержки */
export const restoreChatSounds = async () => {
  try {
    enabled = (await AsyncStorage.getItem(STORAGE_KEY)) !== 'off';
    if (enabled) ensurePlayer();
  } catch {
    // Настройка по умолчанию — звук включён
  }
};

export const getChatSounds = () => enabled;

export const setChatSounds = (value) => {
  enabled = Boolean(value);
  AsyncStorage.setItem(STORAGE_KEY, enabled ? 'on' : 'off').catch(() => {});
};

/**
 * Голосовые и видео играют и при выключенном звуке iPhone, как в Telegram: человек сам нажал «играть».
 * Вызывать перед воспроизведением — звук отправки мог переключить сессию в «тихий» режим.
 */
export const prepareMediaPlayback = () =>
  setAudioModeAsync({ playsInSilentMode: true, allowsRecording: false }).catch(() => {});

export const playMessageSent = async () => {
  // Во время записи голосового не играет: звук попал бы в запись, а смена режима на iPhone остановила бы её
  if (!enabled || isCallAudioActive() || voice.isRecording()) return;
  try {
    // iOS: «тихий» режим (ambient) — переключатель звука на корпусе глушит звук отправки,
    // а музыка из других приложений не останавливается. Пока играет голосовое, режим не трогаем:
    // при выключенном звуке iPhone оно замолчало бы посреди воспроизведения
    if (Platform.OS === 'ios' && !voice.isPlaying()) {
      await setAudioModeAsync({ playsInSilentMode: false, allowsRecording: false, interruptionMode: 'mixWithOthers' });
    }
    const player = ensurePlayer();
    player.volume = MESSAGE_SENT_VOLUME;
    player.seekTo(0);
    player.play();
  } catch (error) {
    console.warn('[Sounds] Не удалось проиграть звук отправки:', error?.message ?? error);
  }
};
