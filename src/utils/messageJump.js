/**
 * Переход к сообщению (полоска и вид закреплённых, цитата, поиск, «@», сведения о чате, медиа): прокрутка к строке
 * и подсветка строки во всю ширину с плавным затуханием — тайминги как в вебе (MessageBubble.tsx, ChatFeed.tsx).
 */

// Подсветка держится полностью, затем гаснет; снимается целиком через HIGHLIGHT_MS
export const HIGHLIGHT_DELAY_MS = 400;
export const HIGHLIGHT_FADE_MS = 3600;
export const HIGHLIGHT_MS = 4200;
// Анимация подсветки целиком и доля, которую она держится полностью (ключевой кадр, %)
export const HIGHLIGHT_ANIMATION_MS = HIGHLIGHT_DELAY_MS + HIGHLIGHT_FADE_MS;
export const HIGHLIGHT_HOLD_PERCENT = Math.round((HIGHLIGHT_DELAY_MS / HIGHLIGHT_ANIMATION_MS) * 100);
// Прозрачность акцента темы под строкой — как у веба (20 %, в тёмной теме 15 %)
export const highlightAlpha = (dark) => (dark ? 0.15 : 0.2);

// Сколько раз повторить прокрутку к строке, которую лента ещё не замерила, и через сколько
const SCROLL_RETRIES = 3;
export const SCROLL_RETRY_MS = 100;

/**
 * Слой подсветки по высоте: отступ между сообщениями делится пополам — пузырь по центру подсветки,
 * соседние строки не перекрываются. Отступ сверху у строки — 8 у первого в группе, иначе 2 (MessageBubble);
 * снизу — отступ следующей строки (8 после последнего в группе).
 */
export const highlightFrame = (isFirstInGroup, isLastInGroup) => ({
  top: isFirstInGroup ? 4 : 1,
  bottom: isLastInGroup ? -4 : -1,
});

/** Подсветка нового перехода: at отличает повторный переход к тому же сообщению (подсветка начинается заново) */
export const highlightOf = (id, now = Date.now()) => ({ id, at: now });

/**
 * Окно истории вокруг сообщения загружено: к чему прокрутить. Открытие на непрочитанном — к разделителю;
 * переход к сообщению — только если оно есть в ответе (удалённого нет — сервер отдал соседей). Иначе null:
 * ожидание перехода не должно остаться висеть (пока оно есть, видимое не отмечается прочитанным).
 */
export const jumpTarget = (messages, messageId, unreadJump = false) => {
  if (unreadJump) return { id: messageId, mode: 'unread' };
  return (messages || []).some((message) => message.id === messageId) ? { id: messageId, mode: 'highlight' } : null;
};

/**
 * Прокрутка к строке не удалась (без getItemLayout лента знает только замеренные строки): после примерной
 * прокрутки повторить ту же — не больше SCROLL_RETRIES раз для одной и той же просьбы.
 * request — последняя просьба { params, attempts }; возвращает, повторять ли, и обновлённую просьбу.
 */
export const scrollRetry = (request, failedIndex) => {
  if (!request || request.params?.index !== failedIndex || request.attempts >= SCROLL_RETRIES) {
    return { retry: false, request };
  }
  return { retry: true, request: { ...request, attempts: request.attempts + 1 } };
};

/**
 * Какие ответы загрузок ленты ещё применять — как ключ ленты по якорю в вебе (useChatFeed(chatId, anchor)), где
 * запоздавший ответ прежнего якоря новую ленту не трогает.
 * - jump() — новое намерение перейти (к сообщению, к последним): незавершённое окно прежнего перехода не применяется;
 * - epoch()/replaced() — поколение ленты: растёт, когда лента заменена (применено окно, свежая страница вместо
 *   окна). Подгрузка, начатая до замены (старее, новее, обновление), не вливается в новую ленту. Неудавшийся
 *   переход ленту не меняет и чужих загрузок не отменяет
 */
export const createFeedGuard = () => {
  let jumpSeq = 0;
  let epoch = 0;
  return {
    jump: () => {
      jumpSeq += 1;
      return jumpSeq;
    },
    isLatestJump: (seq) => seq === jumpSeq,
    epoch: () => epoch,
    replaced: () => {
      epoch += 1;
    },
    isCurrent: (value) => value === epoch,
  };
};
