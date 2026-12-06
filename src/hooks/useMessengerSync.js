import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import * as Notifications from 'expo-notifications';
import { StackActions } from '@react-navigation/native';
import { messengerAPI } from '../services/api';
import { flushReplies, handleMessageAction } from '../services/messageActions';
import { ensureMessageCategory } from '../services/messagePush';
import { getActiveChatId, setTotalUnread, subscribeMessengerEvents } from '../services/messengerStore';
import { isMessageAction } from '../utils/notificationActions';
import { navigationRef } from '../services/navigationRef';
import { isProductionNotice, productionNoticeTarget, taskOpenAction } from '../services/productionPush';
import { setOpenChatsOnStart } from '../services/startScreen';
import { clearMessengerSettings, setMessengerSettings, setMessengerSettingsLoader } from '../services/messengerSettings';
import {
  chatFoldersRequestStamp,
  clearChatFolders,
  restoreChatFolders,
  setChatFoldersLoader,
  setChatFoldersUnsupported,
  setServerChatFolders,
} from '../services/chatFolders';
import { RESYNC_EVENT } from '../services/pusherResync';
import { createLoadQueue } from '../utils/loadQueue';
import { readNotificationIds } from '../utils/chatSync';

const PRESENCE_INTERVAL_MS = 60000;

/** Нажатие на уведомление «Производства»: задание или план-график, как плашка на плане-графике */
const openProductionNotice = (data) => {
  const target = productionNoticeTarget(data);
  if (target?.screen === 'Task') {
    const action = taskOpenAction(navigationRef.getCurrentRoute(), target.params.taskId);
    navigationRef.dispatch(StackActions[action]('Task', target.params));
  }
  // План-график — вкладка главного экрана: экраны, открытые поверх него, закрываются
  else if (target) navigationRef.dispatch(StackActions.popTo('MainTabs', { screen: 'Timesheet' }));
};

/** Прочитано на другом устройстве: уведомления этого чата в шторке больше не нужны (как при открытии чата) */
const dismissReadNotifications = (chatId, lastReadId) => {
  Notifications.getPresentedNotificationsAsync()
    .then((list) => readNotificationIds(list, chatId, lastReadId)
      .forEach((id) => Notifications.dismissNotificationAsync(id).catch(() => {})))
    .catch(() => {});
};

/**
 * Мессенджер вне экранов чата:
 * - число непрочитанных (значок на вкладке и иконке) — после входа, при возврате в приложение, при новых сообщениях
 *   и прочтении на другом своём устройстве;
 * - настройки мессенджера (общие для веба и всех телефонов) — в общий источник services/messengerSettings, свои папки
 *   чатов — в services/chatFolders: после входа, при возврате в приложение, после восстановления связи и при изменении
 *   на другом устройстве;
 * - «в сети»: пока приложение открыто, раз в минуту отмечаемся на сервере;
 * - нажатие на уведомление о сообщении открывает нужный чат (в том числе при запуске приложения из уведомления),
 *   на уведомление «Производства» — задание или план-график.
 */
export const useMessengerSync = (isLoggedIn) => {
  const pendingOpenRef = useRef(null);
  const handledResponseRef = useRef(null);

  useEffect(() => {
    if (!isLoggedIn) {
      setTotalUnread(0);
      clearMessengerSettings();
      clearChatFolders();
      return undefined;
    }

    let timer = null;
    const refresh = () => {
      messengerAPI.getChats()
        .then((data) => setTotalUnread(data.total_unread))
        .catch(() => {});
    };
    const refreshSoon = () => {
      clearTimeout(timer);
      timer = setTimeout(refresh, 500);
    };

    const ping = () => {
      if (AppState.currentState === 'active') messengerAPI.presence().catch(() => {});
    };

    // Настройки могли поменять на другом устройстве; по очереди — ответ более раннего запроса не затрёт свежий
    let active = true;
    const loadSettings = createLoadQueue(async () => {
      try {
        const settings = await messengerAPI.getSettings();
        if (!active) return;
        setMessengerSettings(settings);
        // Копия настройки первого экрана — для следующего запуска
        setOpenChatsOnStart(Boolean(settings?.open_chats_on_start));
      } catch {
        // Без связи — прежние настройки
      }
    });
    // Профиль при открытии перечитывает настройки этой же очередью
    const releaseLoader = setMessengerSettingsLoader(loadSettings);

    // Свои папки чатов — так же по очереди; у старого сервера их нет (404)
    const loadFolders = createLoadQueue(async () => {
      try {
        const stamp = chatFoldersRequestStamp();
        const data = await messengerAPI.getFolders();
        if (active) setServerChatFolders(data, stamp);
      } catch (error) {
        if (active && error?.response?.status === 404) setChatFoldersUnsupported();
      }
    });
    const releaseFoldersLoader = setChatFoldersLoader(loadFolders);
    restoreChatFolders();

    refresh();
    ping();
    // Кнопки «Ответить» / «Прочитано» у уведомлений (iOS берёт их по категории из push) и ответы из
    // уведомлений, которые не ушли (не было связи, iOS усыпил приложение до отправки)
    ensureMessageCategory();
    flushReplies().catch(() => {});
    loadSettings();
    loadFolders();
    const presenceTimer = setInterval(ping, PRESENCE_INTERVAL_MS);
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        refresh();
        ping();
        flushReplies().catch(() => {});
        loadSettings();
        loadFolders();
      }
    });
    const unsubscribe = subscribeMessengerEvents((name, data) => {
      // Открытый чат сам отмечает прочитанное и обновляет счётчик
      if (name === 'message.created' && Number(data?.chat_id) !== getActiveChatId()) refreshSoon();
      // Изменили свои папки — список чатов тот же
      const foldersOnly = name === 'chat.updated' && data?.folders && data?.chat_id == null;
      if (name === 'message.deleted' || name === 'messages.hidden' || (name === 'chat.updated' && !foldersOnly)) refreshSoon();
      if (name === 'chat.updated' && data?.settings) loadSettings();
      if (name === 'chat.updated' && data?.folders) loadFolders();
      // Прочитано на другом своём устройстве (новый сервер); своё прочтение открытого чата здесь уже учтено
      if (name === 'chat.read_mine' && Number(data?.chat_id) !== getActiveChatId()) {
        refreshSoon();
        dismissReadNotifications(data?.chat_id, data?.last_read_id);
      }
      // Связь с Pusher восстановилась — события за обрыв потеряны
      if (name === RESYNC_EVENT) {
        refreshSoon();
        loadSettings();
        loadFolders();
      }
    });
    // Уведомление о сообщении, пришедшее при открытом приложении: значок на «Чатах» обновляется,
    // даже если соединение Pusher после возврата из фона ещё не восстановилось
    const received = Notifications.addNotificationReceivedListener((notification) => {
      if (notification?.request?.content?.data?.type === 'message') refreshSoon();
    });

    return () => {
      active = false;
      releaseLoader();
      releaseFoldersLoader();
      clearTimeout(timer);
      clearInterval(presenceTimer);
      appState.remove();
      unsubscribe();
      received.remove();
    };
  }, [isLoggedIn]);

  useEffect(() => {
    if (!isLoggedIn) return undefined;

    // Навигация ещё не готова (приложение запущено нажатием на уведомление) — откроем, когда будет
    const whenReady = (open) => {
      if (navigationRef.isReady()) open();
      else pendingOpenRef.current = open;
    };

    const openFromResponse = (response) => {
      // «Ответить» / «Прочитано» — без открытия чата (и при запуске приложения: последним ответом
      // может оказаться такое нажатие — повторно оно не выполнится)
      if (isMessageAction(response)) {
        handleMessageAction(response).catch(() => {});
        return;
      }
      const content = response?.notification?.request?.content;
      const data = content?.data;
      const production = isProductionNotice(data);
      if (!production && (data?.type !== 'message' || (!data.sender_id && !data.chat_id))) return;

      // Один и тот же ответ (например, из getLastNotificationResponseAsync) не открываем дважды
      const responseId = response.notification.request.identifier;
      if (handledResponseRef.current === responseId) return;
      handledResponseRef.current = responseId;
      // Иначе после выхода и повторного входа чат открылся бы снова
      Notifications.clearLastNotificationResponseAsync().catch(() => {});

      if (production) {
        whenReady(() => openProductionNotice(data));
        return;
      }

      const chatType = data.chat_type || 'direct';
      const params = chatType === 'direct'
        ? {
          chatType,
          staffId: Number(data.sender_id),
          staffName: data.chat_title || content.title || 'Собеседник',
          chatId: data.chat_id ? Number(data.chat_id) : null,
        }
        : {
          chatType,
          chatId: Number(data.chat_id),
          title: data.chat_title || content.title || 'Чат',
        };
      const open = () => {
        const current = navigationRef.getCurrentRoute();
        if (current?.name === 'Chat' && (
          (params.chatId && Number(current.params?.chatId) === params.chatId)
          || (chatType === 'direct' && Number(current.params?.staffId) === params.staffId)
        )) return;
        navigationRef.dispatch(StackActions.push('Chat', params));
      };

      whenReady(open);
    };

    const subscription = Notifications.addNotificationResponseReceivedListener(openFromResponse);
    Notifications.getLastNotificationResponseAsync().then(openFromResponse).catch(() => {});

    const readyTimer = setInterval(() => {
      if (pendingOpenRef.current && navigationRef.isReady()) {
        const open = pendingOpenRef.current;
        pendingOpenRef.current = null;
        open();
      }
    }, 300);

    return () => {
      subscription.remove();
      clearInterval(readyTimer);
    };
  }, [isLoggedIn]);
};
