/**
 * Действия смахивания строки чата — как меню строки веба (ChatRowMenu.tsx): закрепить можно только чат не из архива;
 * у «Избранного» нет «Без звука» и «В архив». Уже архивное «Избранное» (отправленное туда прежней сборкой) — «Вернуть».
 */
export const swipeActions = (chat) => [
  chat.unread_count > 0 ? 'read' : null,
  chat.type !== 'saved' ? 'mute' : null,
  chat.archived ? null : 'pin',
  chat.type !== 'saved' || chat.archived ? 'archive' : null,
].filter(Boolean);
