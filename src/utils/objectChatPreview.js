/**
 * Раздел «Чат объекта» в шторке задания (правки 14.12, задача 24): последние сообщения чата объекта — как в его ленте.
 * page — ответ chat/messages: messages по возрастанию id, members_read и members_joined — для галочек своих сообщений
 */
import { buildPinnedRows, messageStatus } from './pinnedMessages.js';

/** Сколько последних сообщений в шторке */
export const PREVIEW_LIMIT = 3;

/** Строки сверху вниз: плашки дат и последние PREVIEW_LIMIT сообщений; «моё» — по self из ответа сервера */
export const previewRows = (page) => {
  const messages = Array.isArray(page?.messages) ? page.messages.slice(-PREVIEW_LIMIT) : [];
  const statusOf = (message) => messageStatus(message, {
    chatType: 'object',
    membersRead: page.members_read,
    membersJoined: page.members_joined,
  });
  return buildPinnedRows(messages, { isMine: (message) => Boolean(message.self), statusOf }).reverse();
};
