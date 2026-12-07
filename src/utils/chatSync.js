/**
 * Синхронизация «Чатов» между устройствами — чистые помощники без React Native. Сервер шлёт события о новых,
 * изменённых и удалённых сообщениях и на устройства самого автора, своё прочтение — событием chat.read_mine,
 * закрепление — с message_id и pinned. Старый сервер этого не делает: всё здесь работает и без новых полей.
 */

import { PINNED_LIMIT, dropPinned } from './pinnedMessages.js';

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
export const mergeLatestArgs = ([queuedChatId, queued], [chatId, latest]) => {
  const args = { replace: Boolean(queued?.replace || latest?.replace) };
  // Поколение ленты на момент последней просьбы «заменить»: переход после неё её отменяет (createFeedGuard)
  const epoch = latest?.replace ? latest.epoch : queued?.replace ? queued.epoch : undefined;
  if (epoch !== undefined) args.epoch = epoch;
  return [chatId ?? queuedChatId, args];
};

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

/** Новое сообщение идёт на счётчик кнопки «вниз»: чужое, не системное («создал группу»), как в вебе */
export const countsAsNew = (message, mine) => !mine && message?.type !== 'system';

/**
 * Новое сообщение (message.created), пока открыто окно старой истории: в окно оно не вставляется (была бы дыра),
 * чужое идёт на счётчик кнопки «вниз». Своё отправляемое с этого экрана (тот же client_key) заменяет копию — как
 * confirmOwn в вебе, иначе при потерянном ответе на отправку копия стала бы «не отправлено» рядом с доставленным.
 * - { count: true } — чужое: +1 к счётчику;
 * - { replace: localId } — своё отправляемое отсюда;
 * - null — своё с другого устройства или системное: не вставлять и не считать.
 */
export const createdInWindow = (messages, incoming, mine) => {
  if (!mine) return countsAsNew(incoming, mine) ? { count: true } : null;
  const own = matchOwnMessage(messages, incoming, true);
  return own?.replace ? own : null;
};

/**
 * Урезанное message.created (длинное сообщение: Pusher не пропускает тело). Новый сервер кладёт рядом self и
 * client_key (с точки зрения получателя).
 * - { own: true } — наше отправляемое с этого экрана: копию заменит ответ на отправку, перечитывать ленту не нужно
 *   (иначе на миг два пузыря);
 * - { count: true } — чужое: в окне истории +1 к счётчику;
 * - null — неизвестно (старый сервер) или своё с другого устройства.
 */
export const truncatedCreated = (messages, data) => {
  if (data?.self === true && data.client_key
    && messages.some((message) => isLocal(message) && message._clientKey === data.client_key)) return { own: true };
  if (data?.self === false) return { count: true };
  return null;
};

/**
 * Окно истории перечитано вокруг якоря (обрыв связи, возврат из фона, урезанная правка) — как перечитывание ключа
 * якоря в вебе. Что из ленты оставить, прежде чем слить страницу поверх: серверные сообщения внутри диапазона
 * страницы, которых в ней нет, удалены; вне диапазона (догружено прокруткой) и отправляемые — остаются.
 * page — по возрастанию id, как отдаёт сервер
 */
export const keptAroundPage = (messages, page) => {
  if (!page?.length) return messages;
  const ids = new Set(page.map((message) => message.id));
  const min = page[0].id;
  const max = page[page.length - 1].id;
  return messages.filter((message) => isLocal(message) || message.id < min || message.id > max || ids.has(message.id));
};

/**
 * Флаг «закреплено» у сообщений ленты по событию chat.pinned. Новый сервер называет само сообщение (message_id,
 * pinned) — меняется только оно: в списке события лишь последние 10 закреплённых, и сверка по нему сняла бы флаг
 * со старых. Старый сервер — сверка по списку; при полном списке флаг остаётся и у не попавших в него (как в
 * вебе). Без изменений — тот же массив.
 */
export const applyPinnedFlags = (messages, data) => {
  const shouldPin = data?.message_id != null && typeof data.pinned === 'boolean'
    ? (message) => (Number(message.id) === Number(data.message_id) ? data.pinned : Boolean(message.pinned))
    : (() => {
      const list = data?.pinned_messages || [];
      const pinnedIds = new Set(list.map((item) => Number(item.id)));
      // Полный список — только последние PINNED_LIMIT: более старым закреплённым флаг не снимается (как в вебе)
      const full = list.length >= PINNED_LIMIT;
      return (message) => pinnedIds.has(Number(message.id)) || (full && Boolean(message.pinned));
    })();
  if (!messages.some((message) => Boolean(message.pinned) !== shouldPin(message))) return messages;
  return messages.map((message) => (Boolean(message.pinned) !== shouldPin(message)
    ? { ...message, pinned: shouldPin(message) }
    : message));
};

/** Сведения о чате без удалённых или скрытых сообщений среди закреплённых; без изменений — те же сведения */
export const withoutPinned = (info, messageIds) => {
  const list = dropPinned(info?.pinned_messages, messageIds);
  return list === info?.pinned_messages ? info : { ...info, pinned_messages: list };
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
