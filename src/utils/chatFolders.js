/**
 * Папки чатов, как в вебе (chatFormat.ts, folders/foldersApi.ts): встроенные — по типу чата, свои — личные,
 * состав вручную (сервер: /api/messenger/folders*). Архивных чатов нет ни в одной папке; счётчик папки —
 * чаты с непрочитанным без «без звука».
 */
import { plural } from './chatFormat.js';

/** Встроенные папки — порядок и подписи вкладок как в вебе (FolderRail: «Все чаты», «Кроме объектов») */
export const BUILTIN_FOLDERS = [
  { key: 'all', label: 'Все чаты' },
  { key: 'unread', label: 'Новые' },
  { key: 'direct', label: 'Личные' },
  { key: 'group', label: 'Группы' },
  { key: 'object', label: 'Объекты' },
  { key: 'no-objects', label: 'Кроме объектов' },
];

/** Значки своих папок: ключ хранится на сервере; MaterialCommunityIcons — как значки веба */
export const FOLDER_ICONS = {
  folder: 'folder',
  star: 'star',
  briefcase: 'briefcase',
  building: 'office-building',
  hammer: 'hammer',
  wrench: 'wrench',
  truck: 'truck',
  wallet: 'wallet',
  users: 'account-multiple',
  user: 'account',
  heart: 'heart',
  zap: 'lightning-bolt',
};

/** Неизвестный ключ — как folder */
export const folderIconName = (key) => FOLDER_ICONS[key] ?? FOLDER_ICONS.folder;

export const FOLDER_NAME_MAX = 40;

/** Ответ GET folders → список своих папок (чужое и кривое отбрасывается) */
export const normalizeFolders = (data) => (Array.isArray(data?.folders) ? data.folders : [])
  .filter((folder) => folder && Number.isFinite(Number(folder.id)))
  .map((folder) => ({
    id: Number(folder.id),
    name: String(folder.name ?? ''),
    icon: typeof folder.icon === 'string' ? folder.icon : 'folder',
    chat_ids: Array.isArray(folder.chat_ids) ? folder.chat_ids.map(Number).filter(Number.isFinite) : [],
  }));

/** Чаты встроенной папки; «Избранное» — среди личных */
export const builtinFolderChats = (chats, key) => chats.filter((chat) => {
  if (chat.archived) return false;
  if (key === 'all') return true;
  if (key === 'unread') return chat.unread_count > 0 || chat.mentioned;
  if (key === 'no-objects') return chat.type !== 'object';
  if (key === 'direct') return chat.type === 'direct' || chat.type === 'saved';
  return chat.type === key;
});

/** Чаты своей папки в порядке списка: архивных нет */
export const customFolderChats = (chats, folder) => {
  if (!folder) return [];
  const ids = new Set(folder.chat_ids);
  return chats.filter((chat) => !chat.archived && ids.has(chat.chat_id));
};

const unreadOf = (list) => list.filter((chat) => chat.unread_count > 0 && !chat.muted).length;

/** Счётчик на вкладке папки (у «Новых» нет — как в вебе) */
export const folderUnread = (chats, folder) => {
  if (typeof folder === 'object' && folder) return unreadOf(customFolderChats(chats, folder));
  return folder === 'unread' ? 0 : unreadOf(builtinFolderChats(chats, folder));
};

/** Вкладки над списком: встроенные, затем свои; key своей — её id */
export const folderTabs = (chats, custom) => [
  ...BUILTIN_FOLDERS.map((item) => ({ key: item.key, label: item.label, unread: folderUnread(chats, item.key) })),
  ...custom.map((folder) => ({ key: folder.id, label: folder.name, unread: folderUnread(chats, folder) })),
];

/** Выбранная своя папка удалена (здесь или на другом устройстве) — «Все» */
export const currentFolderKey = (key, custom) => (typeof key === 'number' && !custom.some((folder) => folder.id === key) ? 'all' : key);

/** «N чатов» */
export const chatsCount = (count) => `${count} ${plural(count, 'чат', 'чата', 'чатов')}`;

/** Состав папки с чатом / без него (для «Добавить в папку» и «Убрать из папки») */
export const toggledChatIds = (folder, chatId) => (folder.chat_ids.includes(chatId)
  ? folder.chat_ids.filter((id) => id !== chatId)
  : [...folder.chat_ids, chatId]);

/** Черновик правки изменился (кнопка «Сохранить» / «Создать») */
export const folderDraftDirty = (initial, draft) => draft.name !== initial.name
  || draft.icon !== initial.icon
  || draft.chat_ids.length !== initial.chat_ids.length
  || draft.chat_ids.some((id) => !initial.chat_ids.includes(id));

/** Порядок папок после перестановки: ids — новый порядок; чего нет в ids — в конце, как было */
export const orderedFolders = (folders, ids) => {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const head = ids.map((id) => byId.get(id)).filter(Boolean);
  return [...head, ...folders.filter((folder) => !ids.includes(folder.id))];
};
