/**
 * Закреплённые сообщения чата (как в вебе и Telegram): полоска под шапкой и вид «N закреплённых сообщений».
 *
 * pinned_messages с сервера (chat/info, ответ message/pin, событие chat.pinned) — [{ id, text, from_name, type }],
 * последнее закреплённое первым и не больше PINNED_LIMIT.
 */
import { formatDateSeparator, isSameDay, mediaLabel, plural } from './chatFormat.js';
import { isReadByOthers } from './readReceipts.js';
import { plainText } from './richText.js';

// Сервер отдаёт не больше стольких закреплённых (limit в chat-info.service.ts)
export const PINNED_LIMIT = 10;
// Чёрточек на полоске — как в вебе (первые 4)
export const PINNED_DASHES = 4;
const GROUP_WINDOW_MS = 5 * 60 * 1000;

/** Нажатие на полоску (как в вебе, 02aac22): сначала переключается на следующее по кругу, к нему и переход */
export const nextPinnedIndex = (index, length) => (length > 0 ? (index + 1) % length : 0);

/** Нажатие на полоску: { index } — что теперь на полоске, { id } — к какому сообщению переход (к нему же) */
export const pinnedBarPress = (index, pinned) => {
  const next = nextPinnedIndex(index, pinned.length);
  return { index: next, id: pinned[next]?.id ?? null };
};

/** Какое из закреплённых видно на полоске: индекс мог остаться больше длины, когда список сократился */
export const pinnedPosition = (index, length) => (length > 0 ? index % length : 0);

/** «Закреплённое сообщение» или «Закреплённое сообщение 2 из 3» */
export const pinnedBarTitle = (index, length) => (length > 1
  ? `Закреплённое сообщение ${pinnedPosition(index, length) + 1} из ${length}`
  : 'Закреплённое сообщение');

/** Вторая строка полоски: «Автор: текст»; без текста — что вложено */
export const pinnedPreview = (item) => {
  const text = plainText(item?.text || '') || mediaLabel(item?.type) || (item?.type === 'poll' ? 'Опрос' : '') || 'Сообщение';
  return item?.from_name ? `${item.from_name}: ${text}` : text;
};

/** «5 закреплённых сообщений» */
export const pinnedListTitle = (count) =>
  `${count} ${plural(count, 'закреплённое сообщение', 'закреплённых сообщения', 'закреплённых сообщений')}`;

/** Кнопка внизу вида закреплённых */
export const unpinAllLabel = (count) => (count === 1
  ? 'Открепить сообщение'
  : `Открепить все ${count} ${plural(count, 'сообщение', 'сообщения', 'сообщений')}`);

/** Заголовок окна подтверждения — как в вебе */
export const unpinConfirmTitle = (count) => (count === 1 ? 'Открепить сообщение?' : `Открепить все ${count}?`);

/** Само сообщение из страницы «вокруг id» (сервер отдаёт его и соседей; удалённого в ней нет) */
export const pickMessage = (page, id) => (page?.messages || []).find((message) => Number(message.id) === Number(id)) ?? null;

/** Закреплённые по времени сообщения, старое сверху (как в вебе); только те, что ещё в списке закреплённых */
export const pinnedInOrder = (messages, ids) => {
  const keep = new Set(ids.map(Number));
  return messages.filter((message) => keep.has(Number(message.id))).sort((a, b) => Number(a.id) - Number(b.id));
};

/**
 * Какие закреплённые загрузить: known — { [id]: сообщение | null (на сервере его нет) }, stale — загрузить заново
 * (правка), busy — уже загружаются
 */
export const pinnedIdsToLoad = (ids, known, stale = new Set(), busy = new Set()) =>
  ids.filter((id) => (known[id] === undefined || stale.has(id)) && !busy.has(id));

/** Список закреплённых без удалённых или скрытых сообщений; без изменений — тот же массив */
export const dropPinned = (list, ids) => {
  const gone = new Set((ids || []).map(Number));
  if (!list?.length || !gone.size || !list.some((item) => gone.has(Number(item.id)))) return list;
  return list.filter((item) => !gone.has(Number(item.id)));
};

/**
 * Список закреплённых после ответа на открепление или события chat.pinned.
 * Нет списка (сообщения уже нет — 404), но известно, какое откреплено (message_id, pinned: false), — убираем его.
 */
export const nextPinnedList = (current, data) => {
  if (Array.isArray(data?.pinned_messages)) return data.pinned_messages;
  if (data?.pinned === false && data.message_id != null) return dropPinned(current || [], [data.message_id]);
  return current;
};

/** Флаг «закреплено» у одного сообщения ленты; без изменений — тот же массив */
export const setPinnedFlag = (messages, id, pinned) => {
  if (!messages.some((message) => Number(message.id) === Number(id) && Boolean(message.pinned) !== pinned)) return messages;
  return messages.map((message) => (Number(message.id) === Number(id) ? { ...message, pinned } : message));
};

/**
 * «Открепить все» по одному (отдельного запроса в API нет, как в вебе). Сообщения уже нет (404) — считаем
 * откреплённым и идём дальше; другая ошибка останавливает. onStep({ id, pinned }) — после каждого:
 * pinned — список из ответа (null при 404).
 */
export const unpinInSequence = async (ids, unpin, onStep) => {
  for (const id of ids) {
    try {
      const data = await unpin(id);
      onStep?.({ id, pinned: Array.isArray(data?.pinned_messages) ? data.pinned_messages : null });
    } catch (error) {
      if (error?.response?.status !== 404) return { error };
      onStep?.({ id, pinned: null });
    }
  }
  return { error: null };
};

/**
 * Загруженные сообщения вида закреплённых после события чата: { known, refresh }.
 * known — новые сведения (без изменений — тот же объект), refresh — id, который загрузить заново
 * (событие без текста — урезано Pusher; chat.pinned после правки закреплённого).
 * busy — id, которые сейчас загружаются: ответ мог быть собран до события и затёр бы его — загрузить ещё раз.
 * keep — сообщение после правки: пока летит мой запрос реакции, мои намерения поверх реакций события (как в ленте).
 */
export const knownAfterEvent = (known, name, data, { busy = new Set(), keep = (message) => message } = {}) => {
  const unchanged = { known, refresh: null };
  const again = (id) => (busy.has(id) ? id : null);
  if (name === 'message.updated') {
    const id = Number(data?.message?.id ?? data?.message_id);
    if (!known[id]) return { known, refresh: again(id) };
    if (data.truncated || !data.message) return { known, refresh: id };
    return { known: { ...known, [id]: keep({ ...known[id], ...data.message }) }, refresh: again(id) };
  }
  if (name === 'message.deleted') {
    const id = Number(data?.message_id);
    return { known: known[id] ? { ...known, [id]: null } : known, refresh: again(id) };
  }
  if (name === 'chat.pinned' && data?.pinned === true && data.message_id != null) {
    const id = Number(data.message_id);
    return { known, refresh: known[id] ? id : again(id) };
  }
  return unchanged;
};

/**
 * Связь с Pusher восстановилась (события за обрыв потеряны): загруженные копии вида закреплённых могли устареть
 * (правка, реакции, удаление) — какие id загрузить заново; busy — загружаемые сейчас (ответ мог устареть так же)
 */
export const pinnedIdsAfterResync = (known, busy = new Set()) => [...new Set([
  ...Object.keys(known || {}).filter((id) => known[id] !== undefined).map(Number),
  ...[...busy].map(Number),
])];

/**
 * Загрузка закреплённых по одному запросу на id; loading и stale — общие множества вида. Пометка stale снимается
 * в начале загрузки; если за время загрузки id пометили снова (событие, восстановление связи), по её окончании —
 * again(): ответ мог быть собран раньше, загрузить ещё раз. При ошибке сети повтор не больше одного.
 */
export const loadPinnedIds = (targets, { loading, stale, load, onLoaded, onError, again }) => Promise.all(
  targets.map(async (id) => {
    loading.add(id);
    stale.delete(id);
    try {
      onLoaded(id, await load(id));
    } catch (error) {
      onError(error);
    } finally {
      loading.delete(id);
      if (stale.has(id)) again();
    }
  }),
);

/** Своя реакция на загруженном закреплённом (его нет в ленте чата) — сразу, не дожидаясь события; иначе тот же объект */
export const knownWithReactions = (known, id, reactions) => (known[id]
  ? { ...known, [id]: { ...known[id], reactions } }
  : known);

// В меню сообщения из вида закреплённых этого нет (как в вебе): ответить и «Прочитали»; выбор — для ленты чата
const NOT_IN_PINNED_MENU = new Set(['reply', 'readers', 'select']);

/** Пункты меню сообщения в виде закреплённых */
export const pinnedMenuActions = (actions) => actions.filter((action) => !NOT_IN_PINNED_MENU.has(action.key));

/** Галочки своего сообщения — как в ленте чата */
export const messageStatus = (message, { chatType, peerLastReadId, membersRead, membersJoined }) => {
  if (chatType === 'saved') return 'none';
  if (chatType === 'group' || chatType === 'object') return isReadByOthers(message, membersRead, membersJoined) ? 'read' : 'sent';
  return peerLastReadId != null && peerLastReadId >= message.id ? 'read' : 'sent';
};

/**
 * Строки вида закреплённых — как лента чата: плашки дат, группы одного автора (5 минут, один день), галочки.
 * messages — по возрастанию id; строки — для перевёрнутой ленты (снизу вверх).
 */
export const buildPinnedRows = (messages, { isMine, statusOf }) => {
  const sameAuthor = (a, b) => a && b && isMine(a) === isMine(b) && Number(a.from_id) === Number(b.from_id)
    && Math.abs(new Date(b.created_at) - new Date(a.created_at)) < GROUP_WINDOW_MS
    && isSameDay(a.created_at, b.created_at);
  const rows = [];
  messages.forEach((message, index) => {
    const previous = messages[index - 1];
    const next = messages[index + 1];
    const newDay = !previous || !isSameDay(previous.created_at, message.created_at);
    if (newDay) rows.push({ type: 'date', key: `date-${message.created_at}`, label: formatDateSeparator(message.created_at) });
    const mine = isMine(message);
    rows.push({
      type: 'message',
      key: String(message.id),
      message,
      mine,
      status: mine ? statusOf(message) : undefined,
      isFirstInGroup: !sameAuthor(previous, message) || newDay,
      isLastInGroup: !sameAuthor(message, next),
    });
  });
  return rows.reverse();
};

/** Не удалось удалить: вернуть в ленту только то, что в ней было (закреплённое из вида закреплённых не вставляем) */
export const failedInFeed = (failed, feedIds) => failed.filter((message) => feedIds.has(message.id));
