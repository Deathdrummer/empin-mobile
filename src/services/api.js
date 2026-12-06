import axios from 'axios';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Toast from 'react-native-toast-message';
import { Platform } from 'react-native';
import permissionsEmitter from '../utils/permissionsEmitter';
import { getInstallationId } from './deviceInstallation';
import Constants from 'expo-constants';
import { recordCallDiagnostic, getCallDiagnosticSession } from './callDiagnostics';
import { apiBaseUrl, serverUrl } from './apiConfig';
import { TOKEN_SERVER_STORAGE_KEY } from './legacySession';

export const API_BASE_URL = apiBaseUrl(process.env.EXPO_PUBLIC_API_BASE_URL);

// URL сервера без /api для доступа к файлам
export const SERVER_URL = serverUrl(API_BASE_URL);

const MESSAGE_REFRESH_TIMEOUT_MS = 15000;
const MESSAGE_SEND_TIMEOUT_MS = 30000;

/**
 * Сведения о вложениях тем же порядком, что media[]: «волна» и длительность голосового, размеры видео,
 * кадр-превью видео (media_thumb[i]). Старый сервер их просто не читает.
 */
const appendMediaExtras = (formData, mediaArray) => {
  mediaArray.forEach((media, index) => {
    const meta = {};
    if (media.waveform?.length) meta.waveform = media.waveform;
    // У голосового — секунды; у видео из галереи/камеры expo-image-picker даёт миллисекунды
    const duration = media.durationSeconds ?? (media.type === 'video' && media.duration ? media.duration / 1000 : undefined);
    if (duration) meta.duration = duration;
    if (media.width && media.height) {
      meta.width = media.width;
      meta.height = media.height;
    }
    formData.append('media_meta[]', JSON.stringify(meta));
    if (media.thumbnailUri) {
      formData.append(`media_thumb[${index}]`, { uri: media.thumbnailUri, name: 'thumb.jpg', type: 'image/jpeg' });
    }
  });
};

const MIME_TYPES = {
  // Изображения
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp',
  // Видео
  mp4: 'video/mp4', mov: 'video/quicktime', avi: 'video/x-msvideo', mkv: 'video/x-matroska',
  // Документы
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  // Архивы
  zip: 'application/zip', rar: 'application/x-rar-compressed', '7z': 'application/x-7z-compressed',
  // Текст
  txt: 'text/plain', csv: 'text/csv',
  // Аудио
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', aac: 'audio/aac', flac: 'audio/flac', m4a: 'audio/x-m4a',
};

/** Комментарий план-графика с вложениями: поля + media[] + сведения о вложениях (волна, длительность, кадр видео) */
export const commentFormData = (fields, mediaArray) => {
  const formData = new FormData();
  Object.entries(fields).forEach(([key, value]) => {
    if (value !== null && value !== undefined) formData.append(key, value);
  });
  mediaArray.forEach((media) => {
    const fileName = media.name || media.fileName || media.uri.split('/').pop();
    const mimeType = media.mimeType || MIME_TYPES[fileName.split('.').pop().toLowerCase()] || 'application/octet-stream';
    formData.append('media[]', { uri: media.uri, name: fileName, type: mimeType });
  });
  appendMediaExtras(formData, mediaArray);
  return formData;
};

// Создаем экземпляр axios
const api = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Rate limit guard — пауза после получения 429
let _rateLimitPausedUntil = 0;
export const isRateLimited = () => Date.now() < _rateLimitPausedUntil;
export const getRateLimitRemainingMs = () => Math.max(0, _rateLimitPausedUntil - Date.now());

// Добавляем токен к каждому запросу
api.interceptors.request.use(
  async (config) => {
    const token = await AsyncStorage.getItem('token');
    if (token && config.url !== '/auth/login') {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

// Callback для обработки выхода из системы
let onUnauthorizedCallback = null;

export const setUnauthorizedCallback = (callback) => {
  onUnauthorizedCallback = callback;
};

const callAction = async (action, callId, data, cause = 0) => {
  const timeouts = { initiate: 30000, accept: 15000, reject: 10000, end: 10000, hold: 10000 };
  const started = Date.now();
  const numericCause = Number.isInteger(cause) && cause >= 0 && cause <= 99 ? cause : 0;
  const build = String(Constants.nativeBuildVersion ?? '0');
  const headers = { 'X-Empin-Build': /^\d{1,8}$/.test(build) ? build : '0',
    'X-Empin-Platform': Platform.OS, 'X-Empin-Call-Cause': String(numericCause),
    'X-Empin-Call-Session': String(getCallDiagnosticSession()) };
  recordCallDiagnostic(`http-${action}-request`, { callId, cause: numericCause });
  try {
    const path = action === 'initiate' ? '/messenger/calls/initiate' : `/messenger/calls/${callId}/${action}`;
    const response = await api.post(path, data, { timeout: timeouts[action], headers });
    recordCallDiagnostic(`http-${action}-response`, { callId: callId ?? response.data?.call_id,
      status: response.status, cause: numericCause, elapsed: Date.now() - started });
    return response.data;
  } catch (error) {
    recordCallDiagnostic(`http-${action}-failed`, { callId, status: error?.response?.status ?? 0,
      cause: numericCause, elapsed: Date.now() - started });
    throw error;
  }
};

// Перехватчик ответов: 401 — выход на экран входа.
// Сетевые сбои приложение не блокирует: после возврата из фона iOS какое-то время поднимает сеть,
// и одиночная ошибка — не повод перекрывать экран. Ошибку показывает тот экран, где она важна
// (звонок, отправка сообщения), а списки обновятся при следующей загрузке.
api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const currentToken = await AsyncStorage.getItem('token');
    const authorization = error.config?.headers?.Authorization;
    // Запоздавший 401 старой сессии не должен выкинуть пользователя после нового входа.
    if (error.response?.status === 401 && error.config?.url !== '/auth/login'
      && currentToken && authorization === `Bearer ${currentToken}`) {
      await AsyncStorage.removeItem('token');
      await AsyncStorage.removeItem('user');
      await AsyncStorage.removeItem('permissions');
      await AsyncStorage.removeItem(TOKEN_SERVER_STORAGE_KEY);

      if (onUnauthorizedCallback) {
        onUnauthorizedCallback();
      }
    }
    return Promise.reject(error);
  }
);

// API методы
export const authAPI = {
  login: async (email, password) => {
    const installationId = await getInstallationId();
    const response = await api.post('/auth/login', { email, password, installation_id: installationId });
    if (response.data.token) {
      const permissions = response.data.user.permissions || [];
      // Сохраняем токен, пользователя и права. Отметка сервера — раньше токена:
      // token без неё считается входом старого сервера (legacySession)
      await AsyncStorage.setItem(TOKEN_SERVER_STORAGE_KEY, API_BASE_URL);
      await AsyncStorage.setItem('token', response.data.token);
      await AsyncStorage.setItem('user', JSON.stringify(response.data.user));
      await AsyncStorage.setItem('permissions', JSON.stringify(permissions));
      // Даем время AsyncStorage на синхронизацию
      await new Promise((resolve) => setTimeout(resolve, 100));
      // Эмитим событие об обновлении прав
      permissionsEmitter.emit(permissions);
    }
    return response.data;
  },

  logout: async () => {
    try {
      await api.post('/auth/logout');
    } catch (_error) {
      // Игнорируем ошибки logout на сервере
    }
    await AsyncStorage.removeItem('token');
    await AsyncStorage.removeItem('user');
    await AsyncStorage.removeItem('permissions');
    await AsyncStorage.removeItem(TOKEN_SERVER_STORAGE_KEY);
    // Эмитим событие об очистке прав
    permissionsEmitter.emit([]);
  },

  me: async () => {
    const response = await api.get('/auth/me');
    // Обновляем сохраненные права при запросе /me
    if (response.data.permissions) {
      const permissions = response.data.permissions;
      await AsyncStorage.setItem('permissions', JSON.stringify(permissions));
      // Эмитим событие об обновлении прав
      permissionsEmitter.emit(permissions);
    }
    return response.data;
  },
};

export const timesheetAPI = {
  getSlides: async (indexes, filters = null) => {
    const requestBody = { indexes };

    // Добавляем фильтры в запрос, если они есть
    if (filters && (filters.teams?.length > 0 || filters.contracts?.length > 0)) {
      requestBody.filters = filters;
    }

    const response = await api.post('/timesheet/slides', requestBody);
    return response.data;
  },

  getSlide: async (index) => {
    const response = await api.post('/timesheet/slide', { index });
    return response.data;
  },

  getStaff: async () => {
    const response = await api.get('/timesheet/staff');
    return response.data;
  },

  getAllStaff: async () => {
    const response = await api.get('/timesheet/all-staff');
    return response.data;
  },

  getFilterOptions: async () => {
    const response = await api.get('/timesheet/filter-options');
    return response.data;
  },

  searchFilterTeams: async (search) => {
    const response = await api.get('/timesheet/filter-options/teams/search', {
      params: { search: search || '' },
    });
    return response.data;
  },

  searchFilterContracts: async (search) => {
    const response = await api.get('/timesheet/filter-options/contracts/search', {
      params: { search: search || '' },
    });
    return response.data;
  },

  searchAllFilterContracts: async (search) => {
    const response = await api.get('/timesheet/filter-options/contracts/search-all', {
      params: { search: search || '' },
    });
    return response.data;
  },

  searchContracts: async (search) => {
    const response = await api.get('/timesheet/contracts/search', {
      params: { search },
    });
    return response.data;
  },

  addTeam: async (staffId, day) => {
    const response = await api.post('/timesheet/team', {
      staff_id: staffId,
      day,
    });
    return response.data;
  },

  removeTeam: async (id) => {
    const response = await api.delete(`/timesheet/team/${id}`);
    return response.data;
  },

  addContract: async (contractId, teamId) => {
    const response = await api.post('/timesheet/contract', {
      contract_id: contractId,
      team_id: teamId,
    });
    return response.data;
  },

  removeContract: async (id) => {
    const response = await api.delete(`/timesheet/contract/${id}`);
    return response.data;
  },

  addComment: async (timesheetContractId, message, replyToId = null, mediaArray = []) => {
    // Если есть медиа, используем FormData
    if (mediaArray && mediaArray.length > 0) {
      const formData = commentFormData({ timesheet_contract_id: timesheetContractId, message, reply_to_id: replyToId }, mediaArray);
      const response = await api.post('/timesheet/comment', formData, {
        headers: {
          'Content-Type': 'multipart/form-data',
        },
      });
      return response.data;
    }

    // Если медиа нет, используем обычный JSON
    const response = await api.post('/timesheet/comment', {
      timesheet_contract_id: timesheetContractId,
      message,
      reply_to_id: replyToId,
    }, { timeout: MESSAGE_SEND_TIMEOUT_MS });
    return response.data;
  },

  removeComment: async (id) => {
    const response = await api.delete(`/timesheet/comment/${id}`);
    return response.data;
  },

  updateComment: async (id, message) => {
    const response = await api.put(`/timesheet/comment/${id}`, { message });
    return response.data;
  },

  addReaction: async (commentId, emoji) => {
    const response = await api.post('/timesheet/comment/reaction', {
      comment_id: commentId,
      emoji,
    });
    return response.data;
  },

  // Сервер переключает реакцию: повтор той же снимает её (отдельного DELETE-маршрута нет)
  removeReaction: async (commentId, emoji) => {
    const response = await api.post('/timesheet/comment/reaction', {
      comment_id: commentId,
      emoji,
    });
    return response.data;
  },
};

export const messengerAPI = {
  getOrCreateChat: async (participantId) => {
    const response = await api.post('/messenger/chat', {
      participant_id: participantId,
    });
    return response.data;
  },

  getMessages: async (chatId) => {
    const response = await api.post('/messenger/chat/messages', {
      chat_id: chatId,
    }, { timeout: MESSAGE_REFRESH_TIMEOUT_MS });
    return response.data;
  },

  // Список чатов: собеседник, последнее сообщение, непрочитанные
  getChats: async () => {
    const response = await api.get('/messenger/chats', { timeout: MESSAGE_REFRESH_TIMEOUT_MS });
    return response.data;
  },

  // История порциями: последние limit сообщений до beforeId, новые после afterId или окно вокруг aroundId
  getMessagesPage: async (chatId, { limit = 40, beforeId = null, afterId = null, aroundId = null } = {}) => {
    const response = await api.post('/messenger/chat/messages', {
      chat_id: chatId,
      limit,
      before_id: beforeId,
      after_id: afterId,
      around_id: aroundId,
    }, { timeout: MESSAGE_REFRESH_TIMEOUT_MS });
    return response.data;
  },

  // Заголовок чата: «в сети», участники группы, закреплённые сообщения
  getChatInfo: async (chatId) => {
    const response = await api.get('/messenger/chat/info', { params: { chat_id: chatId }, timeout: MESSAGE_REFRESH_TIMEOUT_MS });
    return response.data;
  },

  // Чат объекта (договора) — из поиска или табеля
  openObjectChat: async (contractId) => {
    const response = await api.post('/messenger/object/open', { contract_id: contractId });
    return response.data;
  },

  // Комментарии объекта просмотрены в табеле
  markObjectRead: async (contractId) => {
    const response = await api.post('/messenger/object/read', { contract_id: contractId });
    return response.data;
  },

  pinChat: async (chatId, pinned) => {
    const response = await api.post('/messenger/chat/pin', { chat_id: chatId, pinned });
    return response.data;
  },

  // Порядок закреплённых: первый в chatIds — верхний. С таймаутом: зависший запрос не держит список
  pinOrder: async (chatIds) => {
    const response = await api.post('/messenger/chat/pin-order', { chat_ids: chatIds }, { timeout: MESSAGE_REFRESH_TIMEOUT_MS });
    return response.data;
  },

  muteChat: async (chatId, muted) => {
    const response = await api.post('/messenger/chat/mute', { chat_id: chatId, muted });
    return response.data;
  },

  // Свои папки чатов (личные): { folders: [{ id, name, icon, chat_ids }] }
  getFolders: async () => {
    const response = await api.get('/messenger/folders');
    return response.data;
  },

  createFolder: async ({ name, icon, chatIds }) => {
    const response = await api.post('/messenger/folders/create', { name, icon, chat_ids: chatIds });
    return response.data;
  },

  // chatIds заменяет состав папки целиком
  updateFolder: async (id, { name, icon, chatIds }) => {
    const response = await api.post('/messenger/folders/update', { id, name, icon, chat_ids: chatIds });
    return response.data;
  },

  deleteFolder: async (id) => {
    const response = await api.post('/messenger/folders/delete', { id });
    return response.data;
  },

  // Первая в ids — верхняя
  orderFolders: async (ids) => {
    const response = await api.post('/messenger/folders/order', { ids });
    return response.data;
  },

  pinMessage: async (chatId, messageId, pinned) => {
    const response = await api.post('/messenger/message/pin', { chat_id: chatId, message_id: messageId, pinned });
    return response.data;
  },

  // Опрос в группе: poll = { question, options: [..], multiple }
  addPoll: async (chatId, poll) => {
    const response = await api.post('/messenger/message', { chat_id: chatId, type: 'poll', poll }, { timeout: MESSAGE_SEND_TIMEOUT_MS });
    return response.data;
  },

  // Голос в опросе; пустой массив — отозвать голос
  votePoll: async (messageId, options) => {
    const response = await api.post('/messenger/poll/vote', { message_id: messageId, options });
    return response.data;
  },

  // Поиск по сообщениям во всех чатах (или в одном chatId), группам и объектам
  // «Медиа, файлы и ссылки» чата: kind — media | files | voice | links; страницы от новых к старым
  getChatMedia: async (chatId, kind, beforeId, limit = 60) => {
    const response = await api.get('/messenger/chat/media', {
      params: { chat_id: chatId, kind, before_id: beforeId || undefined, limit },
      timeout: MESSAGE_REFRESH_TIMEOUT_MS,
    });
    return response.data;
  },

  // В чате — постранично: beforeId — самое старое из уже показанных совпадений
  search: async (query, chatId = null, { beforeId } = {}) => {
    const response = await api.get('/messenger/search', {
      params: { q: query, chat_id: chatId || undefined, before_id: beforeId || undefined },
      timeout: MESSAGE_REFRESH_TIMEOUT_MS,
    });
    return response.data;
  },

  // Приложение открыто — «в сети»
  presence: async () => {
    await api.post('/messenger/presence');
  },

  createGroup: async (title, memberIds) => {
    const response = await api.post('/messenger/group', { title, member_ids: memberIds });
    return response.data;
  },

  renameGroup: async (chatId, title) => {
    const response = await api.post('/messenger/group/rename', { chat_id: chatId, title });
    return response.data;
  },

  addGroupMembers: async (chatId, memberIds) => {
    const response = await api.post('/messenger/group/members/add', { chat_id: chatId, member_ids: memberIds });
    return response.data;
  },

  removeGroupMember: async (chatId, staffId) => {
    const response = await api.post('/messenger/group/members/remove', { chat_id: chatId, staff_id: staffId });
    return response.data;
  },

  leaveGroup: async (chatId) => {
    const response = await api.post('/messenger/group/leave', { chat_id: chatId });
    return response.data;
  },

  // Состав чата объекта: участников подбирает табель, здесь их меняют вручную
  addObjectMembers: async (chatId, memberIds) => {
    const response = await api.post('/messenger/object/members/add', { chat_id: chatId, member_ids: memberIds });
    return response.data;
  },

  removeObjectMember: async (chatId, staffId) => {
    const response = await api.post('/messenger/object/members/remove', { chat_id: chatId, staff_id: staffId });
    return response.data;
  },

  leaveObject: async (chatId) => {
    const response = await api.post('/messenger/object/leave', { chat_id: chatId });
    return response.data;
  },

  // Переслать сообщения в чаты и сотрудникам (личный чат создаётся сам).
  // clientKey — ключ попытки: повтор после обрыва связи сервер не перешлёт второй раз
  forward: async (chatId, messageIds, { chatIds = [], staffIds = [], clientKey } = {}) => {
    const response = await api.post('/messenger/forward', {
      chat_id: chatId,
      message_ids: messageIds,
      target_chat_ids: chatIds,
      target_staff_ids: staffIds,
      client_key: clientKey,
    });
    return response.data;
  },

  // Аватарка: квадратный JPEG, уже уменьшенный на телефоне
  uploadAvatar: async (uri) => {
    const formData = new FormData();
    formData.append('avatar', { uri, name: 'avatar.jpg', type: 'image/jpeg' });
    const response = await api.post('/messenger/avatar', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: MESSAGE_SEND_TIMEOUT_MS,
    });
    return response.data;
  },

  deleteAvatar: async () => {
    const response = await api.delete('/messenger/avatar');
    return response.data;
  },

  // Настройки мессенджера — общие для всех устройств сотрудника
  getSettings: async () => {
    const response = await api.get('/messenger/settings');
    return response.data;
  },

  updateSettings: async (settings) => {
    const response = await api.post('/messenger/settings', settings);
    return response.data;
  },

  markRead: async (chatId, messageId) => {
    const response = await api.post('/messenger/chat/read', {
      chat_id: chatId,
      message_id: messageId,
    });
    return response.data;
  },

  typing: async (chatId) => {
    await api.post('/messenger/chat/typing', { chat_id: chatId });
  },

  // onUploadProgress({ loaded, total }) — прогресс загрузки вложений (плитка «Отправка 70%»);
  // clientKey — ключ попытки: повтор с тем же ключом сервер не отправит второй раз (ответ из уведомления)
  addMessage: async (chatId, message, replyToId = null, mediaArray = [], { mentionIds = [], onUploadProgress, clientKey } = {}) => {
    // Если есть медиа, используем FormData
    if (mediaArray && mediaArray.length > 0) {
      const formData = new FormData();
      formData.append('chat_id', chatId);
      formData.append('message', message);
      if (replyToId) {
        formData.append('reply_to_id', replyToId);
      }
      mentionIds.forEach((id) => formData.append('mention_ids[]', id));
      // По ключу экран узнаёт своё сообщение в событии message.created, повтор не задваивает отправку
      if (clientKey) formData.append('client_key', clientKey);

      // Добавляем все медиа файлы в FormData
      mediaArray.forEach((media, index) => {
        // Извлекаем имя файла и расширение из URI или name
        const fileName = media.name || media.fileName || media.uri.split('/').pop();

        // Используем mimeType из media, если есть, иначе определяем по расширению
        let mimeType = media.mimeType;

        if (!mimeType) {
          const extension = fileName.split('.').pop().toLowerCase();
          const mimeTypes = {
            // Изображения
            jpg: 'image/jpeg',
            jpeg: 'image/jpeg',
            png: 'image/png',
            gif: 'image/gif',
            bmp: 'image/bmp',
            webp: 'image/webp',
            // Видео
            mp4: 'video/mp4',
            mov: 'video/quicktime',
            avi: 'video/x-msvideo',
            mkv: 'video/x-matroska',
            // Документы
            pdf: 'application/pdf',
            doc: 'application/msword',
            docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            xls: 'application/vnd.ms-excel',
            xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            ppt: 'application/vnd.ms-powerpoint',
            pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            // Архивы
            zip: 'application/zip',
            rar: 'application/x-rar-compressed',
            '7z': 'application/x-7z-compressed',
            // Текст
            txt: 'text/plain',
            csv: 'text/csv',
            // Аудио
            mp3: 'audio/mpeg',
            wav: 'audio/wav',
            ogg: 'audio/ogg',
            aac: 'audio/aac',
            flac: 'audio/flac',
            m4a: 'audio/x-m4a',
          };
          mimeType = mimeTypes[extension] || 'application/octet-stream';
        }

        const mediaFile = {
          uri: media.uri,
          name: fileName,
          type: mimeType,
        };

        // Используем media[] для отправки массива
        formData.append('media[]', mediaFile);
      });
      appendMediaExtras(formData, mediaArray);

      const response = await api.post('/messenger/message', formData, {
        headers: {
          'Content-Type': 'multipart/form-data',
        },
        onUploadProgress,
      });
      return response.data;
    }

    // Если медиа нет, используем обычный JSON
    const response = await api.post('/messenger/message', {
      chat_id: chatId,
      message,
      reply_to_id: replyToId,
      mention_ids: mentionIds.length ? mentionIds : undefined,
      client_key: clientKey || undefined,
    }, { timeout: MESSAGE_SEND_TIMEOUT_MS });
    return response.data;
  },

  // chatId нужен для чата объекта: там сообщения — комментарии табеля
  updateMessage: async (id, message, chatId = null) => {
    const response = await api.put(`/messenger/message/${id}`, { message, chat_id: chatId || undefined });
    return response.data;
  },

  removeMessage: async (id, chatId = null) => {
    const response = await api.delete(`/messenger/message/${id}`, { params: { chat_id: chatId || undefined } });
    return response.data;
  },

  // Архив: чат убран из основного списка (со звуком — вернётся при новом сообщении)
  archiveChat: async (chatId, archived) => {
    const response = await api.post('/messenger/chat/archive', { chat_id: chatId, archived });
    return response.data;
  },

  // Превью ссылки (сайт, заголовок, описание, картинка); null — показать нечего
  getLinkPreview: async (url) => {
    const response = await api.get('/messenger/link-preview', { params: { url }, timeout: MESSAGE_REFRESH_TIMEOUT_MS });
    return response.data?.preview ?? null;
  },

  // «Избранное» — чат с самим собой; создаётся при первом открытии
  getSavedChat: async () => {
    const response = await api.post('/messenger/chat/saved');
    return response.data;
  },

  // «Удалить у меня»: сообщения пропадают только у этого сотрудника (не больше 100 за запрос)
  hideMessages: async (chatId, messageIds) => {
    const response = await api.post('/messenger/message/hide', { chat_id: chatId, message_ids: messageIds });
    return response.data;
  },

  // action — 'add' или 'remove': поставить или снять, а не переключить (на другом устройстве её могли уже
  // поставить); без него (и на старом сервере) — переключатель
  addReaction: async (messageId, emoji, chatId = null, action = undefined) => {
    const response = await api.post('/messenger/message/reaction', {
      message_id: messageId,
      emoji,
      chat_id: chatId || undefined,
      action,
    });
    return response.data;
  },

  removeReaction: async (messageId, emoji) => {
    const response = await api.post('/messenger/message/reaction', {
      message_id: messageId,
      emoji,
      action: 'remove',
    });
    return response.data;
  },

  // Calls API
  initiateCall: async (calleeId) => {
    return callAction('initiate', null, { callee_id: calleeId });
  },

  acceptCall: async (callId) => {
    const installationId = await getInstallationId();
    return callAction('accept', callId, { installation_id: installationId });
  },

  rejectCall: async (callId, cause = 0) => {
    return callAction('reject', callId, undefined, cause);
  },

  endCall: async (callId, cause = 0) => {
    return callAction('end', callId, undefined, cause);
  },

  // Удержать звонок или вернуться к нему: собеседник увидит «на удержании». При возврате сервер отдаёт
  // параметры входа в канал (channel_name, token, uid, agora_app_id) и hold: { me, peer }
  holdCall: async (callId, onHold, cause = 0) => {
    return callAction('hold', callId, { on_hold: Boolean(onHold) }, cause);
  },

  getCallHistory: async () => {
    // Сервер по умолчанию отдаёт 20 звонков; 100 — его максимум за запрос
    const response = await api.get('/messenger/calls/history', { params: { per_page: 100 } });
    return response.data;
  },

  // Регистрация Expo Push Token
  registerPushToken: async (token, platform = Platform.OS, signal) => {
    const installationId = await getInstallationId();
    const response = await api.post('/messenger/calls/push-token', {
      token,
      platform,
      token_type: 'expo',
      installation_id: installationId,
      // Android сам показывает уведомление о сообщении (с кнопками «Ответить» / «Прочитано»): push — только
      // данными, иначе Firebase покажет ещё и своё, второе (см. messagePush)
      data_only: platform === 'android',
    }, { signal });
    return response.data;
  },

  unregisterPushToken: async (token) => {
    const response = await api.delete('/messenger/calls/push-token', {
      data: { token },
    });
    return response.data;
  },

  // Отдельный APNs VoIP token для PushKit/CallKit на iOS
  registerVoipToken: async (token, signal) => {
    const installationId = await getInstallationId();
    const response = await api.post('/messenger/calls/voip-token', {
      token,
      platform: 'ios',
      token_type: 'voip',
      installation_id: installationId,
    }, { signal });
    return response.data;
  },

  unregisterVoipToken: async (token) => {
    const response = await api.delete('/messenger/calls/voip-token', {
      data: { token },
    });
    return response.data;
  },

  // Polling: проверка входящих звонков (оставлен как fallback)
  getPendingCall: async () => {
    const response = await api.get('/messenger/calls/pending', { timeout: 5000 });
    return response.data;
  },

  getCallDetails: async (callId) => {
    const response = await api.get(`/messenger/calls/${callId}`, { timeout: 5000 });
    return response.data;
  },
};

export default api;
