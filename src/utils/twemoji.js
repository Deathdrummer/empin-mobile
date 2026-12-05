/**
 * Эмодзи картинками Twemoji (@twemoji/svg 15.0.0, файлы в сборке — assets/twemoji), как в вебе
 * (apps/web/src/features/chats/thread/twemoji.ts): то же имя файла и то же разбиение текста.
 * Значения (текст, реакции) остаются Unicode — здесь только поиск картинки.
 */

/** Имя файла Twemoji: коды через «-»; FE0F убирается, если нет ZWJ (правило twemoji.parse) */
export const twemojiCode = (emoji) => {
  const s = emoji.includes('‍') ? emoji : emoji.replace(/️/g, '');
  return Array.from(s, (ch) => ch.codePointAt(0).toString(16)).join('-');
};

// Регулярка веба, где \p{Extended_Pictographic} и \p{Emoji_Modifier} записаны диапазонами (Unicode 16):
// Babel разворачивает \p{…} по своей таблице, и в приложении совпадало бы не то же, что в вебе.
const PICT = String.raw`©®‼⁉™ℹ↔-↙↩↪⌚⌛⌨⎈⏏⏩-⏳⏸-⏺Ⓜ▪▫▶◀◻-◾☀-★☇-☒☔-⚅⚐-✅✈-✒✔✖✝✡✨✳✴❄❇❌❎❓-❕❗❣-❧➕-➗➡➰➿⤴⤵⬅-⬇⬛⬜⭐⭕〰〽㊗㊙\u{1F000}-\u{1F0FF}\u{1F10D}-\u{1F10F}\u{1F12F}\u{1F16C}-\u{1F171}\u{1F17E}\u{1F17F}\u{1F18E}\u{1F191}-\u{1F19A}\u{1F1AD}-\u{1F1E5}\u{1F201}-\u{1F20F}\u{1F21A}\u{1F22F}\u{1F232}-\u{1F23A}\u{1F23C}-\u{1F23F}\u{1F249}-\u{1F3FA}\u{1F400}-\u{1F53D}\u{1F546}-\u{1F64F}\u{1F680}-\u{1F6FF}\u{1F774}-\u{1F77F}\u{1F7D5}-\u{1F7FF}\u{1F80C}-\u{1F80F}\u{1F848}-\u{1F84F}\u{1F85A}-\u{1F85F}\u{1F888}-\u{1F88F}\u{1F8AE}-\u{1F8FF}\u{1F90C}-\u{1F93A}\u{1F93C}-\u{1F945}\u{1F947}-\u{1FAFF}\u{1FC00}-\u{1FFFD}`;
const MODIFIER = String.raw`\u{1F3FB}-\u{1F3FF}`;
const REGIONAL = String.raw`\u{1F1E6}-\u{1F1FF}`;
const PART = String.raw`[${PICT}](?:️|[${MODIFIER}])*`;
// Флаг (пара букв), клавиша-цифра (1️⃣), эмодзи с FE0F, тоном кожи и ZWJ-цепочкой
const EMOJI_RE = new RegExp(String.raw`(?:[${REGIONAL}]{2}|[#*0-9]️?⃣|${PART}(?:‍${PART})*)`, 'gu');

/** Текст → куски: строки и { emoji } (только эмодзи, для которых есть картинка: has(код) — true) */
export const splitEmoji = (text, has) => {
  const out = [];
  if (!text) return out;
  let last = 0;
  EMOJI_RE.lastIndex = 0;
  let match;
  while ((match = EMOJI_RE.exec(text))) {
    const emoji = match[0];
    if (!has(twemojiCode(emoji))) continue;
    if (match.index > last) out.push(text.slice(last, match.index));
    out.push({ emoji });
    last = match.index + emoji.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
};

// Больше картинок в одном тексте — весь текст системным шрифтом: в ленте каждая картинка — отдельный view
export const MAX_INLINE_EMOJI = 100;

/** Сколько эмодзи текста будут картинками */
export const emojiImageCount = (text, has) => splitEmoji(text, has).filter((part) => typeof part !== 'string').length;

/** Показывать ли эмодзи текста картинками: есть хоть одна и их не больше max */
export const showEmojiImages = (text, has, max = MAX_INLINE_EMOJI) => {
  const count = emojiImageCount(text, has);
  return count > 0 && count <= max;
};

// Android 14+ переводит sp в dp нелинейно (крупный шрифт растёт медленнее): таблицы FontScaleConverterFactory
// AOSP (android-36, frameworks/base/core/java/android/content/res). Размер шрифта → значения toDp для FONT_SP
const FONT_SP = [8, 10, 12, 14, 18, 20, 24, 30, 100];
const FONT_SCALE_TABLES = [
  [1.05, [8.4, 10.5, 12.6, 14.8, 18.6, 20.6, 24.4, 30, 100]],
  [1.1, [8.8, 11, 13.2, 15.6, 19.2, 21.2, 24.8, 30, 100]],
  [1.15, [9.2, 11.5, 13.8, 16.4, 19.8, 21.8, 25.2, 30, 100]],
  [1.2, [9.6, 12, 14.4, 17.2, 20.4, 22.4, 25.6, 30, 100]],
  [1.3, [10.4, 13, 15.6, 18.8, 21.6, 23.6, 26.4, 30, 100]],
  [1.5, [12, 15, 18, 22, 24, 26, 28, 30, 100]],
  [1.8, [14.4, 18, 21.6, 24.4, 27.6, 30.8, 32.8, 34.8, 100]],
  [2, [16, 20, 24, 26, 30, 34, 36, 38, 100]],
];
// Нелинейно — начиная с первой таблицы минус 0.01 (sMinScaleBeforeCurvesApplied)
const NONLINEAR_FROM = FONT_SCALE_TABLES[0][0] - 0.01;

// sp → dp по одной таблице (FontScaleConverterImpl.convertSpToDp): между точками — по прямой, ниже первой — от 0,
// выше последней — по отношению последней пары
const lookupSp = (sp, toDp) => {
  const value = Math.abs(sp);
  const sign = Math.sign(sp);
  const last = FONT_SP.length - 1;
  if (value >= FONT_SP[last]) return sign * value * (toDp[last] / FONT_SP[last]);
  let upper = FONT_SP.findIndex((point) => point >= value);
  if (FONT_SP[upper] === value) return sign * toDp[upper];
  const startSp = upper === 0 ? 0 : FONT_SP[upper - 1];
  const startDp = upper === 0 ? 0 : toDp[upper - 1];
  return sign * (startDp + ((toDp[upper] - startDp) * (value - startSp)) / (FONT_SP[upper] - startSp));
};

/**
 * Сколько dp займёт sp на Android 14+ при масштабе шрифта fontScale (TypedValue.applyDimension с
 * fontScaleConverter): по таблице; между таблицами — их точки по прямой; меньше 1.04 и больше 2 — линейно
 */
export const spToDp = (sp, fontScale) => {
  const k = fontScale > 0 ? fontScale : 1;
  if (k < NONLINEAR_FROM) return sp * k;
  const exact = FONT_SCALE_TABLES.find(([scale]) => Math.abs(scale - k) < 1e-4);
  if (exact) return lookupSp(sp, exact[1]);
  const upper = FONT_SCALE_TABLES.findIndex(([scale]) => scale > k);
  if (upper <= 0) return sp * k;
  const [startScale, start] = FONT_SCALE_TABLES[upper - 1];
  const [endScale, end] = FONT_SCALE_TABLES[upper];
  const t = (k - startScale) / (endScale - startScale);
  return lookupSp(sp, start.map((dp, index) => dp + (end[index] - dp) * t));
};

/**
 * Эмодзи внутри строки, как в вебе: картинка 1.2 размера шрифта, опущена на 0.25 под линию букв.
 * RN ставит вложенный в <Text> view низом на линию букв, поэтому в строке занимается место box (ниже
 * верха букв — высота строки не меняется), а картинка выходит за него вверх и вниз (image относительно box).
 * Высота box ≈ ascent − descent шрифта: на Android строка из одних эмодзи стоит на той же линии, что и с буквами.
 * fontScale — крупный шрифт в настройках телефона: Android сам увеличивает место под view в строке (как sp),
 * iOS — нет (scaledBox: размер box умножается здесь). nonlinear — Android 14+: место (и текст) растут по таблицам
 * spToDp, картинка считается так же — ровно по месту, без нахлёста на соседние буквы.
 */
export const inlineEmojiBox = (fontSize, fontScale = 1, scaledBox = false, nonlinear = false) => {
  const k = fontScale > 0 ? fontScale : 1;
  const size = Math.round(fontSize * 1.2);
  const drop = Math.round(fontSize * 0.25);
  const above = Math.round(fontSize * 0.68);
  const boxScale = scaledBox ? k : 1;
  const dp = nonlinear && !scaledBox ? (value) => spToDp(value, k) : (value) => value * k;
  return {
    box: { width: size * boxScale, height: above * boxScale },
    image: { position: 'absolute', left: 0, top: dp(above) - dp(size) + dp(drop), width: dp(size), height: dp(size) },
  };
};
