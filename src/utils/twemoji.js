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

/**
 * Эмодзи внутри строки, как в вебе: картинка 1.2 размера шрифта, опущена на 0.25 под линию букв.
 * RN ставит вложенный в <Text> view низом на линию букв, поэтому в строке занимается место box (ниже
 * верха букв — высота строки не меняется), а картинка выходит за него вверх и вниз (image относительно box).
 * Высота box ≈ ascent − descent шрифта: на Android строка из одних эмодзи стоит на той же линии, что и с буквами.
 * fontScale — крупный шрифт в настройках телефона: Android сам увеличивает место под view в строке (как sp),
 * iOS — нет (scaledBox: размер box умножается здесь).
 */
export const inlineEmojiBox = (fontSize, fontScale = 1, scaledBox = false) => {
  const k = fontScale > 0 ? fontScale : 1;
  const size = Math.round(fontSize * 1.2);
  const drop = Math.round(fontSize * 0.25);
  const above = Math.round(fontSize * 0.68);
  const boxScale = scaledBox ? k : 1;
  return {
    box: { width: size * boxScale, height: above * boxScale },
    image: { position: 'absolute', left: 0, top: k * (above - size + drop), width: size * k, height: size * k },
  };
};
