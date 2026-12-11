/**
 * Голосовые и видео в чатах — как в вебе (apps/web: lib/mediaPrefs.ts, chats/thread/voice/playerStore.ts,
 * VoicePlayer.tsx): шаги скорости, «волна» из 64 полосок, порядок голосовых для ⏮/⏭ и автоследующего,
 * подпись «когда». Без React Native — проверяется тестами (npm test).
 */
import { formatMessageTime } from './chatFormat.js';
import { WAVEFORM_BARS, pseudoWaveform, resampleWaveform } from './waveform.js';

/** Скорости как в Telegram и вебе */
export const SPEEDS = [1, 1.25, 1.5, 2];

/** «1,25×» */
export const speedLabel = (rate) => `${String(rate).replace('.', ',')}×`;

/** Следующая скорость по кругу (от сохранённой, а не показанной — быстрые нажатия не теряют шаг) */
export const nextSpeed = (rate) => SPEEDS.find((speed) => speed > Number(rate)) ?? SPEEDS[0];

/** Ближайший шаг: 0,75 из меню видеоплеера браузера → 1×, 1,75 → 1,5×, больше 2 → 2× */
export const nearestSpeed = (value) => {
  const number = Number(value);
  if (!Number.isFinite(number)) return SPEEDS[0];
  return SPEEDS.reduce((best, speed) => (Math.abs(speed - number) < Math.abs(best - number) ? speed : best), SPEEDS[0]);
};

/** Значение из хранилища телефона или с сервера (число или строка «1.50») → шаг скорости; нет или мусор — null */
export const parseSpeed = (value) => {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? nearestSpeed(number) : null;
};

/** Поля настроек мессенджера на сервере (messenger_settings) */
export const SPEED_FIELDS = { voice: 'voice_speed', video: 'video_speed' };

/**
 * Скорости из настроек сервера поверх своих. Поля нет (старый сервер) — своё остаётся;
 * своя правка ещё не дошла до сервера (pending) — тоже своё: ответ мог уйти раньше правки.
 */
export const mergeServerSpeeds = (local, settings, pending = {}) => {
  const next = { ...local };
  Object.entries(SPEED_FIELDS).forEach(([kind, field]) => {
    if (pending[kind] !== undefined) return;
    const value = parseSpeed(settings?.[field]);
    if (value !== null) next[kind] = value;
  });
  return next;
};

/** Тело POST настроек: только изменённые скорости (сервер меняет только переданное) */
export const speedsPayload = (pending) => {
  const body = {};
  Object.entries(pending || {}).forEach(([kind, value]) => {
    if (SPEED_FIELDS[kind] && parseSpeed(value) !== null) body[SPEED_FIELDS[kind]] = parseSpeed(value);
  });
  return body;
};

/** Отправка дошла: отметка снимается только с тех скоростей, что не меняли, пока шёл запрос */
export const settlePending = (pending, sent) => {
  const rest = { ...pending };
  Object.entries(sent || {}).forEach(([kind, value]) => {
    if (rest[kind] === value) delete rest[kind];
  });
  return rest;
};

/** Полосок в волне голосового: тонкие и частые, как в вебе */
export const VOICE_BARS = 64;
const BAR_WIDTH = 2;
const MIN_BAR_GAP = 1;

/** Сколько полосок помещается в волну шириной width: 64, на узкой плашке меньше — иначе слились бы */
export const barCountFor = (width) => {
  const value = Number(width);
  if (!(value > 0)) return VOICE_BARS;
  return Math.max(16, Math.min(VOICE_BARS, Math.floor((value + MIN_BAR_GAP) / (BAR_WIDTH + MIN_BAR_GAP))));
};

/**
 * Полоски 0…1 — всегда count на всю ширину, как в вебе (bubbleBars): полная запись (63 точки) сжимается до
 * count; короткая хранит по точке на отсчёт громкости — её не растягиваем, а ставим по центру как есть, края —
 * тишиной (как в Telegram). Без волны — условный рисунок старого голосового. Прогресс и перемотка — по всей волне.
 */
export const voiceBars = (waveform, messageId, count = VOICE_BARS) => {
  if (!waveform?.length) return pseudoWaveform(messageId, count);
  if (waveform.length >= WAVEFORM_BARS || waveform.length >= count) return resampleWaveform(waveform, count);
  const sound = resampleWaveform(waveform, waveform.length);
  const left = Math.floor((count - sound.length) / 2);
  return [...Array(left).fill(0), ...sound, ...Array(count - left - sound.length).fill(0)];
};

/** Доля волны под пальцем 0…1 */
export const seekShare = (x, width) => {
  const value = Number(width);
  if (!(value > 0)) return 0;
  return Math.min(1, Math.max(0, Number(x) / value));
};

/** Ключ голосового: сообщение и файл (в разделе «Голосовые» номера вложения нет, а файл есть) */
export const trackKey = (messageId, uri) => `${messageId}:${uri}`;

/**
 * Голосовые ленты по порядку (старые → новые) — для ⏮/⏭ и автоследующего, как в вебе: все авторы,
 * свои и отправляемые тоже. mediaOf — вложения с адресом (uri), authorOf — подпись автора.
 */
export const tracksOf = (messages, { mediaOf, authorOf, chat = {} }) => {
  const list = [];
  const seen = new Set();
  (messages || []).forEach((message) => {
    (mediaOf(message.media) || []).forEach((item) => {
      if (item?.type !== 'audio' || !item.uri) return;
      const key = trackKey(message.id, item.uri);
      // Один файл дважды в сообщении: второй ключ совпал бы — автоследующее ходило бы по кругу
      if (seen.has(key)) return;
      seen.add(key);
      list.push({
        key,
        chatId: chat.chatId ?? message.chat_id,
        chatType: chat.chatType,
        chatTitle: chat.title,
        messageId: message.id,
        uri: item.uri,
        author: authorOf(message),
        createdAt: message.created_at,
        duration: Number(item.duration) || 0,
      });
    });
  });
  return list;
};

/** Соседнее голосовое (dir −1 — раньше, +1 — позже) или null; трека нет в списке — null */
export const neighbour = (list, key, dir) => {
  const index = (list || []).findIndex((track) => track.key === key);
  return index < 0 ? null : (list[index + dir] ?? null);
};

/** ⏮/⏭: соседнее голосовое; ⏮ на первом — в начало; ⏭ на последнем — ничего */
export const stepAction = (list, key, dir) => {
  const next = neighbour(list, key, dir);
  if (next) return { play: next };
  return dir === -1 && key ? { seek: 0 } : null;
};

/** «сегодня в 14:39» / «вчера в 09:05» / «03.12 в 18:20» — подпись полоски плеера, как в вебе */
export const whenLabel = (value, now = new Date()) => {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return '';
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(date)) / 86400000);
  const pad = (number) => String(number).padStart(2, '0');
  const label = diff === 0 ? 'сегодня' : diff === 1 ? 'вчера' : `${pad(date.getDate())}.${pad(date.getMonth() + 1)}`;
  return `${label} в ${formatMessageTime(date)}`;
};

/**
 * Какие сообщения какого чата пропали по событию (удалено у всех или «у меня» на другом устройстве). Номера
 * сообщений чата объекта и остальных чатов — из разных таблиц и пересекаются: без чата сравнивать нельзя
 */
export const removedMessageIds = (name, data) => {
  const chatId = data?.chat_id != null ? Number(data.chat_id) : null;
  if (name === 'message.deleted' && data?.message_id != null) return { chatId, ids: [Number(data.message_id)] };
  if (name === 'messages.hidden') return { chatId, ids: (data?.message_ids || []).map(Number) };
  return { chatId, ids: [] };
};

/** Трек из пропавших сообщений: тот же номер и тот же чат (чат неизвестен — только номер) */
export const isRemovedTrack = (track, chatId, ids) => ids.has(Number(track?.messageId))
  && (chatId == null || track?.chatId == null || Number(track.chatId) === Number(chatId));

/**
 * Перемотать сейчас или отложить до готовности файла: iPhone (AVPlayerItem) не перематывает неготовый файл —
 * исключение и падение приложения; Android перематывает и до готовности (его isLoaded ложен и при буферизации)
 */
export const seekNow = (os, playerLoaded) => os !== 'ios' || Boolean(playerLoaded);

/**
 * Отложенную перемотку — применить по статусу: на iPhone — когда готов сам плеер (статус мог прийти ещё от
 * прежнего файла), на Android — когда загружен файл из статуса
 */
export const pendingSeekReady = (os, statusLoaded, playerLoaded) => (os === 'ios' ? Boolean(playerLoaded) : Boolean(statusLoaded));

/**
 * iPhone: аудиосессию после паузы, конца или «✕» отпускаем сами (музыка других приложений продолжается) — если
 * ничего не звучит, не идёт запись голосового и звонок. Плееры для этого созданы с keepAudioSessionActive: иначе
 * их pause() через 0,1 с выключал бы сессию и уже начавшейся записи, и разговора. Выключение сессии во время
 * записи остановило бы и её. Android сессию так не держит
 */
export const canReleaseAudioSession = ({ os, inCall, voicePlaying, externalPlaying, recording }) => os === 'ios'
  && !inCall && !voicePlaying && !externalPlaying && !recording;

/** Идёт ли запись у какого-нибудь из рекордеров голосовых (освобождённый рекордер бросает исключение — не идёт) */
export const anyRecording = (recorders) => [...(recorders || [])].some((recorder) => {
  try {
    return Boolean(recorder?.isRecording);
  } catch {
    return false;
  }
});
