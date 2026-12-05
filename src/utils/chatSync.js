/**
 * Синхронизация «Чатов» между устройствами — чистые помощники без React Native. Сервер шлёт события о новых,
 * изменённых и удалённых сообщениях и на устройства самого автора, своё прочтение — событием chat.read_mine,
 * закрепление — с message_id и pinned. Старый сервер этого не делает: всё здесь работает и без новых полей.
 */

const isLocal = (message) => typeof message?.id !== 'number';
const textOf = (message) => String(message?.message ?? '').trim();
const mediaCount = (message) => (Array.isArray(message?.media) ? message.media.length : 0);
const replyIdOf = (message) => Number(message?.reply_to_id ?? message?.reply_to?.id ?? 0);

/** Ключ попытки отправки: повтор с тем же ключом сервер не отправит второй раз (не длиннее 64 символов) */
export const newClientKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * Вызовы loadLatest(chatId, { replace }), накопленные за одну загрузку ленты, — в одну следующую: «заменить
 * ленту» (открытие чата, возврат к свежим) не теряется за плановым обновлением.
 */
export const mergeLatestArgs = ([queuedChatId, queued], [chatId, latest]) => [
  chatId ?? queuedChatId,
  { replace: Boolean(queued?.replace || latest?.replace) },
];

/** Намерение для сервера по тому, что видно на экране: поставить или снять (а не переключить) */
export const reactionAction = (hasReacted) => (hasReacted ? 'remove' : 'add');

/**
 * Своё новое сообщение пришло событием (message.created), а на этом экране оно, может быть, ещё отправляется:
 * событие приходит и раньше ответа на отправку.
 * - { replace: localId } — это наше отправляемое (тот же client_key): заменить локальную копию сообщением сервера;
 * - { skip: true } — ключа в событии нет, но такое же своё (текст, число вложений, ответ на то же) ещё
 *   отправляется: ответ сервера сам заменит копию, вставить сейчас — два пузыря;
 * - null — вставить: чужое, своё с другого устройства или ответ из уведомления.
 */
export const matchOwnMessage = (messages, incoming, mine) => {
  if (!mine || !incoming) return null;
  const key = incoming.client_key;
  if (key) {
    const local = messages.find((message) => isLocal(message) && message._clientKey === key);
    return local ? { replace: local.id } : null;
  }
  const sending = messages.find((message) => isLocal(message)
    && message._status === 'sending'
    && textOf(message) === textOf(incoming)
    && mediaCount(message) === mediaCount(incoming)
    && replyIdOf(message) === replyIdOf(incoming));
  return sending ? { skip: true } : null;
};

/**
 * Флаг «закреплено» у сообщений ленты по событию chat.pinned. Новый сервер называет само сообщение (message_id,
 * pinned) — меняется только оно: в списке события лишь последние 10 закреплённых, и сверка по нему сняла бы флаг
 * со старых. Старый сервер — прежняя сверка по списку. Без изменений — тот же массив.
 */
export const applyPinnedFlags = (messages, data) => {
  const shouldPin = data?.message_id != null && typeof data.pinned === 'boolean'
    ? (message) => (Number(message.id) === Number(data.message_id) ? data.pinned : Boolean(message.pinned))
    : (() => {
      const pinnedIds = new Set((data?.pinned_messages || []).map((item) => Number(item.id)));
      return (message) => pinnedIds.has(Number(message.id));
    })();
  if (!messages.some((message) => Boolean(message.pinned) !== shouldPin(message))) return messages;
  return messages.map((message) => (Boolean(message.pinned) !== shouldPin(message)
    ? { ...message, pinned: shouldPin(message) }
    : message));
};

/** Сведения о чате без удалённых или скрытых сообщений среди закреплённых; без изменений — те же сведения */
export const withoutPinned = (info, messageIds) => {
  const gone = new Set((messageIds || []).map(Number));
  if (!info?.pinned_messages?.some((item) => gone.has(Number(item.id)))) return info;
  return { ...info, pinned_messages: info.pinned_messages.filter((item) => !gone.has(Number(item.id))) };
};

/** Сообщение среди закреплённых в сведениях о чате */
export const isPinnedIn = (info, messageId) => messageId != null
  && Boolean(info?.pinned_messages?.some((item) => Number(item.id) === Number(messageId)));

/** chat.read о собственном прочтении: свои сообщения от этого не становятся «прочитанными собеседником» */
export const isOwnRead = (data, myStaffId) => myStaffId != null && Number(data?.reader_id) === Number(myStaffId);

/**
 * Уведомления в шторке, которые убрать после прочтения чата на другом устройстве (chat.read_mine): этого чата и
 * не новее прочитанного; без номера сообщения (добавили в группу) — тоже.
 */
export const readNotificationIds = (notifications, chatId, lastReadId) => (notifications || [])
  .filter((item) => {
    const data = item?.request?.content?.data;
    if (!data || Number(data.chat_id) !== Number(chatId)) return false;
    return !data.message_id || !lastReadId || Number(data.message_id) <= Number(lastReadId);
  })
  .map((item) => item.request.identifier);
