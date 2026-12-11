import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  BackHandler,
  FlatList,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  KeyboardAvoidingView,
  KeyboardGestureArea,
  useKeyboardState,
  useWindowDimensions,
} from 'react-native-keyboard-controller';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import * as Notifications from 'expo-notifications';
import { openDocument } from '../../services/openDocument';
import { needsPreparation, prepareMediaForUpload } from '../../services/mediaPrepare';
import ImageViewing from 'react-native-image-viewing';
import Toast from 'react-native-toast-message';
import { messengerAPI } from '../../services/api';
import { setActiveChatId, setTotalUnread, subscribeMessengerEvents } from '../../services/messengerStore';
import { getDraft, setDraft } from '../../services/drafts';
import { playMessageSent } from '../../services/chatSounds';
import { isCallAudioActive } from '../../services/callAudioState';
import { stopVoiceOf, useVoicePlaylist } from '../../services/voicePlayer';
import { useCallContext } from '../../contexts/CallContext';
import { usePermissions } from '../../hooks/usePermissions';
import { useAfterModalClose } from '../../hooks/useAfterModalClose';
import { plainText } from '../../utils/richText';
import { appendSearchPage, firstSearchPage, searchCursor } from '../../utils/chatSearch';
import { isReadByOthers, readersOf } from '../../utils/readReceipts';
import {
  createReactionRequests, keepPendingReactions, overlayIntents, pageWithMyReactions, removesChip,
} from '../../utils/reactionChips';
import { DUST_MAX_MS } from '../../utils/reactionDust';
import { ReactionPeopleContext, useReactionPeople } from '../../components/chat/reactionPeople';
import { canChangeMessage, finishesEdit, removeInParts } from '../../utils/chatEdit';
import { createLoadQueue } from '../../utils/loadQueue';
import {
  applyPinnedFlags, countsAsNew, createdInWindow, isOwnRead, keptAroundPage, matchOwnMessage, mergeLatestArgs, newClientKey,
  reactionAction, truncatedCreated, withoutPinned,
} from '../../utils/chatSync';
import { RESYNC_EVENT } from '../../services/pusherResync';
import { useTheme, withAlpha } from '../../theme';
import { getUserFacingError } from '../../utils/userFacingError';
import {
  badgeCount,
  formatDateSeparator,
  formatLastSeen,
  formatListTime,
  fullName,
  isSameDay,
  plural,
  quoteFields,
  quoteLabel,
  shortName,
} from '../../utils/chatFormat';
import { ChatAvatar } from '../../components/chat/ChatAvatar';
import { ChatBackground } from '../../components/chat/ChatBackground';
import { MessageBubble, normalizeMedia } from '../../components/chat/MessageBubble';
import { MessageContextMenu, QUICK_REACTIONS } from '../../components/chat/MessageContextMenu';
import { Dialog, DialogButton } from '../../components/ui/Dialog';
import { messagesText, shareMediaItem, shareMessages } from '../../services/messageShare';
import ForwardSheet from './ForwardSheet';
import ReadersSheet from './ReadersSheet';
import { TypingDots } from '../../components/chat/TypingDots';
import { COMPOSER_INPUT_ID, Composer } from '../../components/chat/Composer';
import { PollCreateModal } from '../../components/chat/PollCreateModal';
import { VideoViewer } from '../../components/chat/VideoViewer';
import { ViewerHeader } from '../../components/chat/ViewerHeader';
import { PinnedBar } from '../../components/chat/PinnedBar';
import PinnedMessagesView from './PinnedMessagesView';
import {
  failedInFeed, messageStatus, nextPinnedList, pinnedBarPress, pinnedMenuActions, setPinnedFlag, unpinInSequence,
} from '../../utils/pinnedMessages';
import {
  HIGHLIGHT_MS, SCROLL_RETRY_MS, createFeedGuard, highlightOf, jumpTarget, scrollRetry,
} from '../../utils/messageJump';
import { VoicePlayerBar } from '../../components/chat/VoicePlayerBar';
import { cachedFileUri } from '../../components/ui/CachedImage';
import { GlassView } from '../../components/ui/GlassView';
import { LinearGradient } from 'expo-linear-gradient';

const PAGE_SIZE = 40;
const SYNC_INTERVAL_MS = 20000;
const INFO_INTERVAL_MS = 30000;
const TYPING_VISIBLE_MS = 5000;
const GROUP_WINDOW_MS = 5 * 60 * 1000;
// «Удалить у меня» — не больше стольких сообщений за запрос
const HIDE_BATCH = 100;
// Пролистано вверх больше — показываем кнопку «вниз» и не отмечаем всё прочитанным
const SCROLLED_AWAY_OFFSET = 320;
// Лента перевёрнута: новые сообщения встают в начало данных (индекс 0, низ экрана). Пока пролистано вверх или
// открыто окно истории, первое видимое сообщение остаётся на месте — новые снизу не сдвигают читаемое.
// Только Android: на iOS (RN 0.81, Fabric) при включении свойства поправка считается от ячейки, запомненной при прошлом
// выключении, и лента прыгает на высоту пришедших за это время сообщений
const MVCP = Platform.OS === 'android' ? { minIndexForVisible: 0 } : undefined;
// Больше стольких непрочитанных — чат открывается на первом из них, а не внизу
const UNREAD_OPEN_AT_DIVIDER = 6;
// Отступ от последнего сообщения до панели ввода
const LIST_GAP = 18;
// Android без панели навигации: низ экрана — зона системного жеста «домой». Поле ввода выше неё,
// иначе свайп вверх с микрофона (фиксация записи) сворачивал приложение
const ANDROID_GESTURE_GAP = 16;
// Окно результатов поиска в чате: зазор до клавиатуры и наименьшая высота (два-три результата)
const SEARCH_RESULTS_BOTTOM_GAP = 12;
const SEARCH_RESULTS_MIN_HEIGHT = 160;
// Поиск в чате: совпадения листаются страницами (как в Telegram), total — сколько всего нашлось
const SEARCH_CLOSED = { active: false, query: '', loading: false, loadingMore: false, results: [], hasMore: false, total: null };
const SEARCH_NO_RESULTS = { loading: false, loadingMore: false, results: [], hasMore: false, total: null };

const isServerId = (id) => typeof id === 'number';

/**
 * Ячейка ленты. Лента перевёрнута: сообщение выше на экране (старее) идёт в дереве позже и рисуется поверх
 * нижнего — «всплеск» реакции, вылетающий вверх, уходил под предыдущее сообщение. На время всплеска его
 * ячейка поднимается над соседними. Android — elevation, а не zIndex: zIndex включает свой порядок отрисовки
 * детей, а он вместе с removeClippedSubviews (у FlatList на Android по умолчанию) уже приводил к падениям.
 * У прозрачной ячейки elevation не рисует тени.
 */
const BurstMessageContext = createContext(null);
const ChatCell = ({ item, style, onLayout, onFocusCapture, children }) => {
  // Всплеск и рассыпание могут идти одновременно у разных сообщений — поднимаются обе ячейки
  const liftedIds = useContext(BurstMessageContext);
  const lifted = liftedIds != null && item?.type === 'message' && liftedIds.includes(item.message.id);
  return (
    <View style={lifted ? [style, styles.cellAbove] : style} onLayout={onLayout} onFocusCapture={onFocusCapture}>
      {children}
    </View>
  );
};

const sortById = (list) => [...list].sort((a, b) => {
  // Отправляемые (локальные) — всегда ниже серверных
  if (isServerId(a.id) && !isServerId(b.id)) return -1;
  if (!isServerId(a.id) && isServerId(b.id)) return 1;
  if (isServerId(a.id)) return a.id - b.id;
  return a.localTime - b.localTime;
});

/** Новые и обновлённые сообщения сервера поверх текущего списка; отправляемые локальные сохраняются */
const mergeMessages = (current, incoming) => {
  const byId = new Map(current.map((message) => [message.id, message]));
  incoming.forEach((message) => byId.set(message.id, { ...byId.get(message.id), ...message }));
  return sortById([...byId.values()]);
};

const assetToMedia = (asset) => {
  const mime = asset.mimeType || '';
  let type = 'file';
  if (asset.type === 'image' || mime.startsWith('image/')) type = 'image';
  else if (asset.type === 'video' || mime.startsWith('video/')) type = 'video';
  else if (mime.startsWith('audio/')) type = 'audio';
  else if (/pdf|word|excel|sheet|presentation|text/.test(mime)) type = 'document';
  return {
    type,
    localUri: asset.uri,
    name: asset.name || asset.fileName || 'Файл',
    size: asset.size || asset.fileSize,
    // Голосовое: «волна» и длительность видны сразу, до ответа сервера; видео — кадр-превью
    waveform: asset.waveform,
    duration: asset.durationSeconds,
    localThumbnail: asset.thumbnailUri,
  };
};

/** Голос в опросе сразу на экране, до ответа сервера */
const applyVote = (message, staffId, options) => {
  const poll = message.poll;
  const id = Number(staffId);
  const nextOptions = poll.options.map((option, index) => {
    const voters = (option.voters || []).filter((voter) => Number(voter) !== id);
    return { ...option, voters: options.includes(index) ? [...voters, id] : voters };
  });
  const voters = new Set(nextOptions.flatMap((option) => option.voters.map(Number)));
  return { ...message, poll: { ...poll, options: nextOptions, total_voters: voters.size } };
};

export default function ChatScreen({ navigation, route }) {
  const params = route.params || {};
  const chatType = params.chatType || 'direct';
  const isDirect = chatType === 'direct';
  const isGroup = chatType === 'group';
  const isObject = chatType === 'object';
  // «Избранное» — чат с самим собой
  const isSaved = chatType === 'saved';
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { initiateCall } = useCallContext();
  const { can } = usePermissions();

  const [chatId, setChatId] = useState(params.chatId ?? null);
  const [me, setMe] = useState({ staffId: null, userId: null });
  const [info, setInfo] = useState(null);
  const [messages, setMessages] = useState([]);
  // Пришла хоть одна страница ленты (и для чата, открытого по сотруднику: он может быть уже с голосовыми)
  const [feedLoaded, setFeedLoaded] = useState(false);
  const [peerLastReadId, setPeerLastReadId] = useState(null);
  const [membersRead, setMembersRead] = useState({});
  const [membersJoined, setMembersJoined] = useState({});
  // «Прочитали» у своего сообщения (группа, объект)
  const [readersMessage, setReadersMessage] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [hasMoreNewer, setHasMoreNewer] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [loadingNewer, setLoadingNewer] = useState(false);
  // «Поделиться» из другого приложения: текст и файлы сразу в поле ввода
  const [text, setText] = useState(params.shared?.text || '');
  const [sharedFiles, setSharedFiles] = useState(params.shared?.files ?? null);
  const [replyTo, setReplyTo] = useState(null);
  const [editing, setEditing] = useState(null);
  // Меню по долгому нажатию: строка ленты и её положение на экране
  const [menu, setMenu] = useState(null);
  const [deleteAsk, setDeleteAsk] = useState(null);
  const actionMessage = useMemo(() => (menu ? { ...menu.item.message, isMine: menu.item.mine } : null), [menu]);
  // Пересылка, «Поделиться», подтверждение удаления — после закрытия меню (иначе на iOS зависание, см. хук).
  // Пока меню закрывается, оно остаётся в дереве с visible=false — так iOS сообщит о закрытии.
  const { closeThen, onDismiss: onMenuDismiss } = useAfterModalClose();
  const closeMenuThen = useCallback((action) => closeThen(
    () => setMenu((current) => (current ? { ...current, closing: true } : current)),
    () => {
      setMenu(null);
      action();
    },
  ), [closeThen]);
  const menuMessageId = menu?.item.message.id ?? null;
  // Выбранные сообщения (режим выбора, как в Telegram) и что пересылаем
  const [selectedIds, setSelectedIds] = useState([]);
  const [forwardIds, setForwardIds] = useState(null);
  const [peerTyping, setPeerTyping] = useState(null);
  const [imageViewer, setImageViewer] = useState(null);
  const [video, setVideo] = useState(null);
  const [showScrollDown, setShowScrollDown] = useState(false);
  const [newWhileAway, setNewWhileAway] = useState(0);
  const [headerHeight, setHeaderHeight] = useState(insets.top + 64);
  const [composerHeight, setComposerHeight] = useState(64);
  // Подсветка сообщения после перехода к нему: { id, at }
  const [highlight, setHighlight] = useState(null);
  // Только что поставленная реакция: сообщение и эмодзи для анимации «всплеска»
  const [burst, setBurst] = useState(null);
  // Снятая мной последняя такая реакция: её плашка рассыпается (сообщение, эмодзи, key)
  const [dust, setDust] = useState(null);
  // Мои реакции на закреплённом не из ленты (вид закреплённых): { id, reactions }
  const [pinnedReactions, setPinnedReactions] = useState(null);
  // Загруженные видом закреплённых сообщения (пока он открыт): { [id]: сообщение | null }
  const pinnedKnownRef = useRef(null);
  // Мои запросы реакций, которые ещё летят (по сообщениям)
  const reactionRequestsRef = useRef(createReactionRequests());
  const [pinnedIndex, setPinnedIndex] = useState(0);
  // Открыт вид «N закреплённых сообщений»: id закреплённого, которое было на полоске (подсветить в списке)
  const [pinnedListFor, setPinnedListFor] = useState(null);
  const [pollVisible, setPollVisible] = useState(false);
  const [search, setSearch] = useState(SEARCH_CLOSED);
  // Непрочитанное при открытии (как в Telegram): разделитель «Непрочитанные сообщения» перед первым из них
  // и кнопка «@» — к сообщениям, где меня упомянули
  const [unreadMark, setUnreadMark] = useState(null);
  const [mentionIds, setMentionIds] = useState([]);
  // Первая страница при открытии несёт сведения о непрочитанном; пока чат открывается, «прочитано» не ставится
  const openingUnreadRef = useRef(undefined);
  const holdReadRef = useRef(true);

  const listRef = useRef(null);
  const messagesRef = useRef([]);
  const focusedRef = useRef(false);
  const scrolledAwayRef = useRef(false);
  const markReadTimerRef = useRef(null);
  const lastMarkedRef = useRef(0);
  // Открыто окно истории вокруг найденного сообщения: свежие сообщения ниже ещё не загружены
  const detachedRef = useRef(false);
  // Вокруг какого сообщения окно (перечитывается после обрыва связи и возврата из фона, как ключ якоря в вебе)
  const anchorRef = useRef(null);
  // Запоздавший ответ прежнего перехода или прежней ленты новую ленту не трогает
  const feedGuardRef = useRef(null);
  if (!feedGuardRef.current) feedGuardRef.current = createFeedGuard();
  const feedGuard = feedGuardRef.current;
  const textRef = useRef('');
  // Текст поля как есть, в том числе при правке (в textRef при правке пусто): после ответа на правку — изменили ли его
  const composerTextRef = useRef('');
  composerTextRef.current = text;
  // Правка ушла на сервер: повторное нажатие «Отправить» не шлёт её второй раз
  const savingEditRef = useRef(false);
  const pendingJumpRef = useRef(null);
  // Удалённые на этом экране (у меня или у всех)
  const goneIdsRef = useRef(new Set());
  // Ключи своих отправок, о которых сервер уже сообщил событием (сообщение на сервере есть)
  const deliveredKeysRef = useRef(new Set());
  // Сколько пролистано от низа ленты (она перевёрнута: 0 — самое новое внизу)
  const scrollOffsetRef = useRef(0);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);
  // Для загрузок ленты (очередь создаётся один раз): чьи реакции мои
  const myStaffIdRef = useRef(null);
  myStaffIdRef.current = me.staffId;

  useEffect(() => {
    textRef.current = editing ? '' : text;
  }, [text, editing]);

  const title = info?.title || params.title || params.staffName || 'Чат';
  const headerChat = useMemo(() => ({
    type: chatType,
    chat_id: chatId,
    title,
    participant: info?.participant || (isDirect ? {
      id: params.staffId,
      sname: (params.staffName || '').split(' ')[0],
      fname: (params.staffName || '').split(' ')[1],
    } : null),
  }), [chatType, chatId, title, info, isDirect, params.staffId, params.staffName]);
  // Кто есть кто для аватаров на плашках реакций
  const reactionPeople = useReactionPeople({ members: info?.members, participant: headerChat.participant, messages });

  // --- Загрузка ---

  useEffect(() => {
    AsyncStorage.getItem('user').then((raw) => {
      const user = raw ? JSON.parse(raw) : null;
      setMe({ staffId: user?.staff_id ?? null, userId: user?.id ?? null });
    }).catch(() => {});
  }, []);

  const applyPage = useCallback((data) => {
    setFeedLoaded(true);
    setPeerLastReadId(data.peer_last_read_id ?? null);
    if (data.members_read) setMembersRead(data.members_read);
    if (data.members_joined) setMembersJoined(data.members_joined);
    // Сведения о непрочитанном берутся один раз — с первой страницы открытия (дальше чат их сам и прочитает)
    if (openingUnreadRef.current === undefined && data.unread !== undefined) {
      openingUnreadRef.current = data.unread;
      if (data.unread?.count) {
        setUnreadMark({ firstId: data.unread.first_id, count: data.unread.count });
        setMentionIds(data.unread.mention_ids || []);
      }
    }
  }, []);

  // Открыто окно истории: перечитать его вокруг якоря (как перечитывание ключа якоря в вебе). Подгруженное прокруткой
  // вне страницы остаётся; лента не прыгает — ни перехода, ни подсветки
  const refreshWindow = useCallback(async (targetChatId) => {
    const anchor = anchorRef.current;
    if (anchor == null) return undefined;
    const epoch = feedGuard.epoch();
    const stamp = reactionRequestsRef.current.stamp();
    try {
      const data = await messengerAPI.getMessagesPage(targetChatId, { limit: PAGE_SIZE, aroundId: anchor });
      // Пока шёл запрос, был другой переход или «к последним»
      if (!feedGuard.isCurrent(epoch) || !detachedRef.current) return undefined;
      const page = (data.messages || []).filter((message) => !goneIdsRef.current.has(Number(message.id)));
      applyPage(data);
      const serverIds = messagesRef.current.filter((message) => isServerId(message.id)).map((message) => message.id);
      // Края окна меняются, только если страница до них дошла (иначе их отдала бы прокрутка)
      if (page.length && page[0].id <= Math.min(...serverIds)) setHasMore(Boolean(data.has_more));
      if (page.length && page[page.length - 1].id >= Math.max(...serverIds)) {
        setHasMoreNewer(Boolean(data.has_more_newer));
        detachedRef.current = Boolean(data.has_more_newer);
      }
      setMessages((current) => mergeMessages(
        keptAroundPage(current, page),
        pageWithMyReactions(page, current, reactionRequestsRef.current, stamp, myStaffIdRef.current),
      ));
      return data;
    } catch (error) {
      console.warn('[Chat] Не удалось обновить сообщения:', error?.message ?? error);
      return undefined;
    } finally {
      setInitialLoading(false);
    }
  }, [applyPage, feedGuard]);

  // Вызов во время загрузки (длинное сообщение пришло без текста, пересылка сюда) не теряется: её страница могла
  // его не застать — после неё лента загружается ещё раз. replace (открытие чата, «к последним») несёт поколение
  // ленты на момент просьбы: если после неё открылось окно другого перехода, свежая страница его не заменяет
  const loadLatest = useMemo(() => createLoadQueue(async (targetChatId, { replace = false, epoch: asked } = {}) => {
    if (!targetChatId) return undefined;
    // Пока открыто окно найденного сообщения, свежая страница его не заменяет — окно перечитывается
    if (!replace && detachedRef.current) return refreshWindow(targetChatId);
    const epoch = replace && asked !== undefined ? asked : feedGuard.epoch();
    const stamp = reactionRequestsRef.current.stamp();
    try {
      const data = await messengerAPI.getMessagesPage(targetChatId, { limit: PAGE_SIZE });
      // Пока шёл запрос, ленту заменило окно перехода (или другая страница) — ответ не применяется
      if (!feedGuard.isCurrent(epoch) || (!replace && detachedRef.current)) return undefined;
      // Страница могла уйти до того, как сервер принял удаление, — удалённое не возвращаем
      const page = (data.messages || []).filter((message) => !goneIdsRef.current.has(Number(message.id)));
      // Телефон долго был без связи, и новых больше страницы: между известными и свежими сообщениями
      // была бы дыра. Показываем свежую страницу заново, а более старые догрузит прокрутка вверх
      const newestKnown = messagesRef.current.reduce(
        (max, message) => (isServerId(message.id) && message.id > max ? message.id : max),
        0
      );
      const reset = replace || (data.has_more && newestKnown > 0 && page.length > 0 && page[0].id > newestKnown);
      applyPage(data);
      if (reset) {
        feedGuard.replaced();
        anchorRef.current = null;
        // Переход, ждавший прежнего окна, больше не ждём (иначе прочтение при прокрутке стояло бы)
        pendingJumpRef.current = null;
        setHasMore(Boolean(data.has_more));
        setHasMoreNewer(false);
        detachedRef.current = false;
      }
      setMessages((current) => {
        // Реакции, которые я менял после запроса страницы, страница не откатывает
        const fresh = pageWithMyReactions(page, current, reactionRequestsRef.current, stamp, myStaffIdRef.current);
        if (reset) {
          return mergeMessages(current.filter((message) => !isServerId(message.id)), fresh);
        }
        // Удалённые собеседником: серверные сообщения внутри диапазона страницы, которых в ней больше нет
        const pageIds = new Set(page.map((message) => message.id));
        const minPageId = page.length ? page[0].id : Infinity;
        const kept = current.filter((message) => !isServerId(message.id) || message.id < minPageId || pageIds.has(message.id));
        return mergeMessages(kept, fresh);
      });
      return data;
    } catch (error) {
      console.warn('[Chat] Не удалось обновить сообщения:', error?.message ?? error);
      if (replace) {
        Toast.show({
          type: 'error',
          text1: 'Не удалось загрузить чат',
          text2: getUserFacingError(error, 'Попробуйте ещё раз.'),
          position: 'top',
        });
      }
      return undefined;
    } finally {
      setInitialLoading(false);
    }
  }, mergeLatestArgs), [applyPage, feedGuard, refreshWindow]);

  /**
   * Окно истории вокруг сообщения: переход из поиска, к закреплённому или к цитате.
   * unreadJump — открытие чата на первом непрочитанном: вверху экрана разделитель, без подсветки
   */
  const loadAround = useCallback(async (targetChatId, messageId, { unreadJump = false } = {}) => {
    // Новый переход: незавершённые окна прежних не применяются
    const seq = feedGuard.jump();
    const stamp = reactionRequestsRef.current.stamp();
    try {
      const data = await messengerAPI.getMessagesPage(targetChatId, { limit: PAGE_SIZE, aroundId: messageId });
      if (!feedGuard.isLatestJump(seq)) return;
      feedGuard.replaced();
      anchorRef.current = messageId;
      applyPage(data);
      setHasMore(Boolean(data.has_more));
      setHasMoreNewer(Boolean(data.has_more_newer));
      detachedRef.current = Boolean(data.has_more_newer);
      // Сообщения уже нет (удалили) — окно вокруг его места без подсветки, переход не ждём
      pendingJumpRef.current = jumpTarget(data.messages, messageId, unreadJump);
      setMessages((current) => mergeMessages(
        current.filter((message) => !isServerId(message.id)),
        pageWithMyReactions(data.messages || [], current, reactionRequestsRef.current, stamp, myStaffIdRef.current),
      ));
    } catch (error) {
      if (!feedGuard.isLatestJump(seq)) return;
      Toast.show({ type: 'error', text1: 'Не удалось открыть сообщение', text2: getUserFacingError(error, 'Попробуйте ещё раз.'), position: 'top' });
    } finally {
      setInitialLoading(false);
    }
  }, [applyPage, feedGuard]);

  const loadInfo = useCallback(async (targetChatId) => {
    if (!targetChatId) return;
    try {
      const data = await messengerAPI.getChatInfo(targetChatId);
      setInfo(data);
    } catch (error) {
      if (error?.response?.status === 404 && !isDirect) {
        Toast.show({ type: 'info', text1: 'Чат недоступен', text2: 'Вас исключили из группы или её удалили', position: 'top' });
        navigation.goBack();
      }
    }
  }, [isDirect, navigation]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        let id = chatId;
        if (!id) {
          const data = await messengerAPI.getOrCreateChat(params.staffId);
          id = data.chat_id;
          if (!cancelled) setChatId(id);
        }
        if (cancelled) return;
        loadInfo(id);
        const draft = await getDraft(id);
        if (!cancelled && draft && !textRef.current) setText(draft);
        if (params.focusMessageId) {
          await loadAround(id, params.focusMessageId);
        } else {
          const page = await loadLatest(id, { replace: true, epoch: feedGuard.epoch() });
          if (cancelled) return;
          // Как в Telegram: много непрочитанных — чат открывается на первом из них (разделитель вверху экрана)
          const unread = openingUnreadRef.current;
          if (unread?.first_id && unread.count > UNREAD_OPEN_AT_DIVIDER) {
            scrolledAwayRef.current = true;
            setShowScrollDown(true);
            if ((page?.messages || []).some((message) => message.id === unread.first_id)) {
              pendingJumpRef.current = { id: unread.first_id, mode: 'unread' };
              setMessages((current) => [...current]);
            } else {
              await loadAround(id, unread.first_id, { unreadJump: true });
            }
          } else {
            // Непрочитанное помещается на экране — упоминания уже перед глазами
            setMentionIds([]);
            holdReadRef.current = false;
            markRead(page?.messages || []);
          }
        }
        holdReadRef.current = false;
      } catch (error) {
        holdReadRef.current = false;
        if (cancelled) return;
        setInitialLoading(false);
        Toast.show({
          type: 'error',
          text1: 'Не удалось открыть чат',
          text2: getUserFacingError(error, 'Попробуйте ещё раз.'),
          position: 'top',
        });
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.staffId, params.chatId]);

  // Черновик сохраняется при выходе из чата
  useEffect(() => () => {
    if (chatId) setDraft(chatId, textRef.current);
  }, [chatId]);

  const loadOlder = useCallback(async () => {
    if (!chatId || !hasMore || loadingOlder) return;
    const oldest = messages.find((message) => isServerId(message.id));
    if (!oldest) return;
    setLoadingOlder(true);
    const epoch = feedGuard.epoch();
    try {
      const data = await messengerAPI.getMessagesPage(chatId, { limit: PAGE_SIZE, beforeId: oldest.id });
      // Пока грузилось, ленту заменили (переход, «к последним») — страница из прежнего места не вливается
      if (!feedGuard.isCurrent(epoch)) return;
      setHasMore(Boolean(data.has_more));
      setMessages((current) => mergeMessages(current, data.messages || []));
    } catch (error) {
      console.warn('[Chat] Не удалось загрузить историю:', error?.message ?? error);
    } finally {
      setLoadingOlder(false);
    }
  }, [chatId, hasMore, loadingOlder, messages, feedGuard]);

  const loadNewer = useCallback(async () => {
    if (!chatId || !hasMoreNewer || loadingNewer) return;
    const newest = [...messages].reverse().find((message) => isServerId(message.id));
    if (!newest) return;
    setLoadingNewer(true);
    const epoch = feedGuard.epoch();
    try {
      const data = await messengerAPI.getMessagesPage(chatId, { limit: PAGE_SIZE, afterId: newest.id });
      if (!feedGuard.isCurrent(epoch)) return;
      setHasMoreNewer(Boolean(data.has_more_newer));
      detachedRef.current = Boolean(data.has_more_newer);
      setMessages((current) => mergeMessages(current, data.messages || []));
    } catch (error) {
      console.warn('[Chat] Не удалось загрузить новые:', error?.message ?? error);
    } finally {
      setLoadingNewer(false);
    }
  }, [chatId, hasMoreNewer, loadingNewer, messages, feedGuard]);

  // --- Прочтение ---

  const isMine = useCallback(
    (message) => (me.staffId ? Number(message.from_id) === Number(me.staffId) : Boolean(message.self)),
    [me.staffId]
  );

  // Голосовые ленты — общему плееру: ⏮/⏭ и автоследующее (подпись автора — как в пузыре)
  const voiceAuthor = useCallback((message) => (isMine(message) ? 'Вы' : shortName(message.from)), [isMine]);
  useVoicePlaylist(chatId, feedLoaded ? messages : null, { mediaOf: normalizeMedia, authorOf: voiceAuthor, chatType, title });

  const markRead = useCallback((list) => {
    if (!chatId || !focusedRef.current || AppState.currentState !== 'active') return;
    const lastFromOthers = [...list].reverse().find((message) => isServerId(message.id)
      && (me.staffId ? Number(message.from_id) !== Number(me.staffId) : !message.self));
    if (!lastFromOthers || lastFromOthers.id <= lastMarkedRef.current) return;

    clearTimeout(markReadTimerRef.current);
    markReadTimerRef.current = setTimeout(async () => {
      try {
        const data = await messengerAPI.markRead(chatId, lastFromOthers.id);
        lastMarkedRef.current = lastFromOthers.id;
        setTotalUnread(data.total_unread);
      } catch (error) {
        console.warn('[Chat] Не удалось отметить прочитанным:', error?.message ?? error);
      }
    }, 400);
  }, [chatId, me.staffId]);

  useEffect(() => {
    if (!scrolledAwayRef.current && !holdReadRef.current) markRead(messages);
  }, [messages, markRead]);

  // Как в Telegram: показанное на экране — прочитано, увиденное упоминание гаснет на кнопке «@»
  // (не только когда долистал до конца). Пока чат открывается на непрочитанном — ждём прокрутки к нему.
  const handleViewable = useCallback((viewableItems) => {
    if (holdReadRef.current || pendingJumpRef.current) return;
    const seen = viewableItems
      .filter(({ item }) => item?.type === 'message' && isServerId(item.message.id))
      .map(({ item }) => item.message.id);
    if (!seen.length) return;
    const newestSeen = Math.max(...seen);
    markRead(messagesRef.current.filter((message) => isServerId(message.id) && message.id <= newestSeen));
    setMentionIds((current) => (current.some((id) => seen.includes(id)) ? current.filter((id) => !seen.includes(id)) : current));
  }, [markRead]);
  const handleViewableRef = useRef(handleViewable);
  useEffect(() => {
    handleViewableRef.current = handleViewable;
  }, [handleViewable]);
  // FlatList не принимает смену этих свойств на лету — постоянные объекты
  const viewabilityConfig = useRef({ itemVisiblePercentThreshold: 60, minimumViewTime: 300 }).current;
  const onViewableItemsChanged = useRef(({ viewableItems }) => handleViewableRef.current(viewableItems)).current;

  // --- Экран в фокусе: активный чат, уведомления этого чата, запасная синхронизация ---

  useFocusEffect(useCallback(() => {
    focusedRef.current = true;
    setActiveChatId(chatId);

    if (chatId) {
      // Уведомления этого чата в шторке больше не нужны
      Notifications.getPresentedNotificationsAsync()
        .then((list) => list
          .filter((item) => Number(item.request.content.data?.chat_id) === Number(chatId))
          .forEach((item) => Notifications.dismissNotificationAsync(item.request.identifier).catch(() => {})))
        .catch(() => {});
      loadInfo(chatId);
    }

    const timer = setInterval(() => loadLatest(chatId), SYNC_INTERVAL_MS);
    const infoTimer = setInterval(() => loadInfo(chatId), INFO_INTERVAL_MS);
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        setActiveChatId(chatId);
        loadLatest(chatId);
        loadInfo(chatId);
      } else {
        setActiveChatId(null);
        if (chatId) setDraft(chatId, textRef.current);
      }
    });

    return () => {
      focusedRef.current = false;
      setActiveChatId(null);
      clearInterval(timer);
      clearInterval(infoTimer);
      appState.remove();
    };
  }, [chatId, loadLatest, loadInfo]));

  // --- Реальное время ---

  // Убрать сообщения из ленты (удалены «у меня»); закреплённое пропадает и из плашки
  const dropMessages = useCallback((messageIds) => {
    const ids = new Set(messageIds.map(Number));
    if (!ids.size) return;
    ids.forEach((id) => goneIdsRef.current.add(id));
    // Играющее голосовое удалённого сообщения этого чата останавливается
    stopVoiceOf([...ids], chatId);
    setMessages((current) => current.filter((message) => !ids.has(Number(message.id))));
    setInfo((current) => withoutPinned(current, [...ids]));
    setSelectedIds((current) => (current.some((id) => ids.has(Number(id))) ? current.filter((id) => !ids.has(Number(id))) : current));
  }, [chatId]);

  useEffect(() => {
    if (!chatId) return undefined;
    return subscribeMessengerEvents((name, data) => {
      // Связь с Pusher восстановилась — события за обрыв потеряны
      if (name === RESYNC_EVENT) {
        loadLatest(chatId);
        loadInfo(chatId);
        return;
      }
      if (Number(data?.chat_id) !== Number(chatId)) return;

      if (name === 'message.created' || name === 'message.updated') {
        if (data.truncated || !data.message) {
          if (name === 'message.created') {
            const cut = truncatedCreated(messagesRef.current, data);
            // Своё длинное, отправленное отсюда: копию заменит ответ на отправку
            if (cut?.own) {
              deliveredKeysRef.current.add(data.client_key);
              return;
            }
            // В окне старой истории окно не меняется; чужое (новый сервер сообщает автора) — на счётчик
            if (detachedRef.current) {
              if (cut?.count) setNewWhileAway((count) => count + 1);
              return;
            }
          }
          loadLatest(chatId);
          return;
        }
        // Своё (новый сервер шлёт и на устройства автора): отправленное здесь же или с другого своего устройства
        const mine = isMine(data.message);
        if (name === 'message.created') {
          if (!mine) setPeerTyping(null);
          // Упомянули меня, пока я листаю историю, — сообщение на кнопке «@»
          const mentionsMe = (data.message.mentions || []).map(Number).includes(Number(me.staffId));
          if (mentionsMe && (scrolledAwayRef.current || detachedRef.current)) {
            setMentionIds((current) => (current.includes(data.message.id) ? current : [...current, data.message.id]));
          }
          // Своё отправленное: сервер его принял, даже если ответ на отправку не дойдёт
          if (mine && data.message.client_key) deliveredKeysRef.current.add(data.message.client_key);
          // В окне старой истории новое сообщение не вставляем — иначе была бы дыра; показываем счётчик (своё не
          // считаем). Своё отправляемое отсюда заменяет копию, как в вебе
          if (detachedRef.current) {
            const own = createdInWindow(messagesRef.current, data.message, mine);
            if (own?.count) setNewWhileAway((count) => count + 1);
            if (own?.replace) {
              setMessages((current) => {
                const match = matchOwnMessage(current, data.message, true);
                return match?.replace ? mergeMessages(current.filter((message) => message.id !== match.replace), [data.message]) : current;
              });
            }
            return;
          }
          if (scrolledAwayRef.current && countsAsNew(data.message, mine)) setNewWhileAway((count) => count + 1);
        }
        const incoming = name === 'message.created' ? { ...data.message, _appear: true } : data.message;
        // Состояние реакций на сервере, пока летит мой запрос по этому сообщению (итог, если ответ не дойдёт)
        if (name === 'message.updated' && Array.isArray(data.message.reactions)) {
          reactionRequestsRef.current.note(data.message.id, data.message.reactions);
        }
        setMessages((current) => {
          if (name === 'message.updated') {
            // Пока летит свой запрос реакции, мои реакции событием не откатываются, чужие из него берутся
            return current.some((item) => item.id === data.message.id)
              ? mergeMessages(current, [keepPendingReactions(incoming, current, reactionRequestsRef.current, me.staffId)])
              : current;
          }
          // Событие о своём отправляемом могло прийти раньше ответа на отправку — без второго пузыря
          const own = matchOwnMessage(current, data.message, mine);
          if (own?.skip) return current;
          if (own?.replace) return mergeMessages(current.filter((message) => message.id !== own.replace), [data.message]);
          return mergeMessages(current, [incoming]);
        });
      } else if (name === 'message.deleted') {
        // В чате объекта удалённое остаётся пометкой: в цитате ответов — «Сообщение удалено»
        setMessages((current) => current
          .filter((message) => message.id !== data.message_id)
          .map((message) => (isObject && message.reply_to?.id === data.message_id
            ? { ...message, reply_to: { ...message.reply_to, deleted: true } }
            : message)));
        // Удалённое закреплённое — и из плашки (старый сервер не шлёт после удаления chat.pinned)
        setInfo((current) => withoutPinned(current, [data.message_id]));
      } else if (name === 'messages.hidden') {
        // «Удалить у меня» на другом моём устройстве
        dropMessages(data.message_ids || []);
      } else if (name === 'chat.read') {
        // Своё прочтение (с другого устройства) — не «прочитано собеседником»
        if (isOwnRead(data, me.staffId)) return;
        if (isGroup || isObject) setMembersRead((current) => ({ ...current, [data.reader_id]: Math.max(current[data.reader_id] ?? 0, data.last_read_id ?? 0) }));
        else setPeerLastReadId((current) => Math.max(current ?? 0, data.last_read_id ?? 0));
      } else if (name === 'chat.typing') {
        setPeerTyping({ name: data.name, until: Date.now() + TYPING_VISIBLE_MS });
      } else if (name === 'chat.pinned') {
        // Без списка в событии (только message_id и pinned:false) — убрать откреплённое из прежнего
        setInfo((current) => (current ? { ...current, pinned_messages: nextPinnedList(current.pinned_messages, data) } : current));
        setMessages((current) => applyPinnedFlags(current, data));
      } else if (name === 'chat.updated') {
        loadInfo(chatId);
      }
    });
  }, [chatId, loadLatest, loadInfo, isGroup, isObject, isMine, me.staffId, dropMessages]);

  // «печатает…» гаснет само
  useEffect(() => {
    if (!peerTyping) return undefined;
    const timer = setTimeout(() => setPeerTyping(null), Math.max(0, peerTyping.until - Date.now()));
    return () => clearTimeout(timer);
  }, [peerTyping]);

  useEffect(() => () => clearTimeout(markReadTimerRef.current), []);

  useEffect(() => {
    if (!highlight) return undefined;
    const timer = setTimeout(() => setHighlight(null), HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  }, [highlight]);

  // --- Отправка ---

  const backToLatest = useCallback(async () => {
    // Незавершённый переход к сообщению после «к последним» не применяется
    feedGuard.jump();
    if (detachedRef.current && chatId) {
      await loadLatest(chatId, { replace: true, epoch: feedGuard.epoch() });
    }
    setNewWhileAway(0);
    listRef.current?.scrollToOffset({ offset: 0, animated: true });
  }, [chatId, loadLatest, feedGuard]);

  const sendPayload = useCallback(async (localId, initialPayload) => {
    let payload = initialPayload;
    // Прогресс на плитке отправляемого фото/видео: «Сжатие 45%», затем «Отправка 70%»
    const setProgress = (progress) => setMessages((current) => current.map((message) => (
      message.id === localId ? { ...message, _progress: progress } : message)));
    try {
      if (!payload.prepared && needsPreparation(payload.files)) {
        const files = await prepareMediaForUpload(payload.files, setProgress);
        payload = { ...payload, files, prepared: true };
        // Сжатое запоминается: повтор после ошибки не пережимает заново; плитка видео получает кадр
        setMessages((current) => current.map((message) => (message.id === localId
          ? { ...message, _payload: payload, media: files.map(assetToMedia) }
          : message)));
      }
      const hasUpload = payload.files?.length > 0;
      const saved = await messengerAPI.addMessage(chatId, payload.text, payload.replyToId, payload.files, {
        mentionIds: payload.mentionIds,
        // Тот же ключ и при повторе: сервер не отправит второй раз, событие о сообщении заменит эту копию
        clientKey: payload.clientKey,
        onUploadProgress: hasUpload
          ? (event) => event.total && setProgress({ stage: 'upload', value: event.loaded / event.total })
          : undefined,
      });
      setMessages((current) => mergeMessages(current.filter((message) => message.id !== localId), [saved]));
      // Звук — когда сообщение дошло до сервера, как в Telegram
      playMessageSent();
    } catch (error) {
      // Событие о сообщении уже пришло: на сервере оно есть, хотя ответ не дошёл. Урезанное событие копию не
      // заменило — убрать её и дочитать ленту
      if (deliveredKeysRef.current.has(payload.clientKey)) {
        setMessages((current) => current.filter((message) => message.id !== localId));
        loadLatest(chatId);
        return;
      }
      setMessages((current) => current.map((message) => (message.id === localId
        ? { ...message, _status: 'failed', _progress: undefined, _payload: payload }
        : message)));
      Toast.show({
        type: 'error',
        text1: 'Сообщение не отправлено',
        text2: error?.response?.status === 403 ? getUserFacingError(error, 'Нет прав') : '',
        position: 'top',
      });
    }
  }, [chatId, loadLatest]);

  const sendMessage = useCallback(async (messageText, files = [], { mentionIds = [] } = {}) => {
    if (!chatId) return;

    if (editing) {
      const trimmed = messageText.trim();
      if (!trimmed || savingEditRef.current) return;
      const target = editing;
      savingEditRef.current = true;
      try {
        const saved = await messengerAPI.updateMessage(target.id, trimmed, chatId);
        setMessages((current) => mergeMessages(current, [saved]));
        // Поле очищается после ответа: при отказе набранный текст остаётся. Пока шёл запрос, текст могли поправить —
        // тогда правка продолжается; правку могли отменить и начать другое — его не трогаем
        if (finishesEdit(composerTextRef.current, messageText)) {
          setEditing((current) => (current === target ? null : current));
          setText((current) => (current === messageText ? '' : current));
        }
      } catch (error) {
        Toast.show({ type: 'error', text1: 'Не удалось изменить', text2: getUserFacingError(error, 'Попробуйте ещё раз.'), position: 'top' });
      } finally {
        savingEditRef.current = false;
      }
      return;
    }

    if (!messageText.trim() && !files.length) return;
    if (detachedRef.current) await backToLatest();

    const localId = `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const payload = { text: messageText.trim(), replyToId: replyTo?.id ?? null, files, mentionIds, clientKey: newClientKey() };
    const optimistic = {
      id: localId,
      _clientKey: payload.clientKey,
      localTime: Date.now(),
      chat_id: chatId,
      from_id: me.staffId,
      self: true,
      type: 'text',
      message: payload.text,
      media: files.length ? files.map(assetToMedia) : null,
      reply_to: replyTo
        ? { id: replyTo.id, from: replyTo.from, message: replyTo.message, ...quoteFields(normalizeMedia(replyTo.media)) }
        : null,
      reactions: [],
      created_at: new Date().toISOString(),
      _status: 'sending',
      _payload: payload,
      _appear: true,
    };

    setText('');
    setReplyTo(null);
    setDraft(chatId, '');
    setMessages((current) => sortById([...current, optimistic]));
    listRef.current?.scrollToOffset({ offset: 0, animated: true });
    await sendPayload(localId, payload);
  }, [chatId, editing, replyTo, me.staffId, sendPayload, backToLatest]);

  const sendVoice = useCallback((file) => sendMessage('', [file]), [sendMessage]);

  const retry = useCallback((message) => {
    if (!message._payload) return;
    setMessages((current) => current.map((item) => (item.id === message.id ? { ...item, _status: 'sending' } : item)));
    sendPayload(message.id, message._payload);
  }, [sendPayload]);

  const notifyTyping = useCallback(() => {
    if (chatId) messengerAPI.typing(chatId).catch(() => {});
  }, [chatId]);

  const createPoll = useCallback(async (poll) => {
    try {
      const saved = await messengerAPI.addPoll(chatId, poll);
      if (detachedRef.current) await backToLatest();
      setMessages((current) => mergeMessages(current, [saved]));
      playMessageSent();
      return true;
    } catch (error) {
      Toast.show({ type: 'error', text1: 'Не удалось создать опрос', text2: getUserFacingError(error, 'Попробуйте ещё раз.'), position: 'top' });
      return false;
    }
  }, [chatId, backToLatest]);

  const vote = useCallback(async (message, options) => {
    if (!me.staffId) return;
    const before = message;
    setMessages((current) => current.map((item) => (item.id === message.id ? applyVote(item, me.staffId, options) : item)));
    try {
      const data = await messengerAPI.votePoll(message.id, options);
      if (data?.message) setMessages((current) => mergeMessages(current, [data.message]));
    } catch (error) {
      setMessages((current) => current.map((item) => (item.id === message.id ? before : item)));
      Toast.show({ type: 'error', text1: 'Голос не учтён', text2: getUserFacingError(error, 'Попробуйте ещё раз.'), position: 'top' });
    }
  }, [me.staffId]);

  // --- Действия с сообщением ---

  // Реакции сообщения с сервера; пока я снова менял их, ответ не применяется
  const recheckReactions = useCallback(async (messageId) => {
    const requests = reactionRequestsRef.current;
    const stamp = requests.stamp();
    try {
      const data = await messengerAPI.getMessagesPage(chatId, { limit: 2, aroundId: messageId });
      const found = (data.messages || []).find((item) => item.id === messageId);
      if (!found || requests.has(messageId) || requests.touchedSince(messageId, stamp)) return;
      setMessages((current) => current.map((item) => (item.id === messageId ? { ...item, reactions: found.reactions || [] } : item)));
      // И в виде закреплённых: там сообщения может не быть в ленте
      setPinnedReactions({ id: messageId, reactions: found.reactions || [] });
    } catch {
      // Без связи — останется до следующего события или опроса
    }
  }, [chatId]);

  const toggleReaction = useCallback(async (message, emoji, hasReacted) => {
    setMenu(null);
    // Реакции хранят employees.id — как staff_id
    if (!isServerId(message.id) || !me.staffId) return;
    if (!hasReacted) {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      setBurst({ messageId: message.id, emoji, key: Date.now() });
    }
    // Реакции — из ленты или вида закреплённых: снимок сообщения в меню мог устареть
    const inFeed = messagesRef.current.find((item) => item.id === message.id);
    const before = (inFeed ?? pinnedKnownRef.current?.[message.id] ?? message).reactions || [];
    const action = reactionAction(hasReacted);
    const optimistic = overlayIntents(before, [{ emoji, action }], me.staffId);
    // Снята последняя такая реакция — плашка рассыпается (только своё действие, как в вебе)
    if (hasReacted && removesChip(before, optimistic, emoji)) setDust({ messageId: message.id, emoji, key: Date.now() });
    setMessages((current) => current.map((item) => (item.id === message.id ? { ...item, reactions: optimistic } : item)));
    // Закреплённое не из ленты — в виде закреплённых тоже сразу
    if (!inFeed) setPinnedReactions({ id: message.id, reactions: optimistic });
    const requests = reactionRequestsRef.current;
    const request = requests.start(message.id, before, { emoji, action });
    let done;
    try {
      // Намерение, а не переключатель: устаревший вид на этом телефоне не снимет поставленную на другом устройстве
      const data = await messengerAPI.addReaction(message.id, emoji, chatId, action);
      done = requests.finish(message.id, { ok: true, reactions: data?.reactions, request });
    } catch (error) {
      done = requests.finish(message.id, { ok: false, request });
      Toast.show({ type: 'error', text1: 'Не удалось поставить реакцию', position: 'top' });
    }
    // Итог — когда долетел последний запрос по сообщению
    if (done?.reactions) {
      setMessages((current) => current.map((item) => (item.id === message.id ? { ...item, reactions: done.reactions } : item)));
      if (!inFeed) setPinnedReactions({ id: message.id, reactions: done.reactions });
    }
    // За время запросов сервер показывал разное — перечитать сообщение (как вид закреплённых)
    if (done?.recheck) recheckReactions(message.id);
  }, [me.staffId, chatId, recheckReactions]);

  // Вид закреплённых: событие или загруженная копия, пока летит мой запрос реакции, — с моими намерениями поверх
  const keepPinnedReactions = useCallback(
    (message) => keepPendingReactions(message, [], reactionRequestsRef.current, me.staffId),
    [me.staffId],
  );

  // Двойное касание по сообщению: первая реакция из быстрых, повторное — снять её
  const quickReact = useCallback((message) => {
    const emoji = QUICK_REACTIONS[0];
    const mine = (message.reactions || []).some((reaction) => Number(reaction.user_id) === Number(me.staffId) && reaction.emoji === emoji);
    toggleReaction(message, emoji, mine);
  }, [me.staffId, toggleReaction]);

  // «Всплеск» проигрывается один раз: при повторном показе строки он не нужен
  useEffect(() => {
    if (!burst) return undefined;
    const timer = setTimeout(() => setBurst(null), 1100);
    return () => clearTimeout(timer);
  }, [burst]);

  // Пыль тоже один раз; пока летит, ячейка сообщения поверх соседних
  useEffect(() => {
    if (!dust) return undefined;
    const timer = setTimeout(() => setDust(null), DUST_MAX_MS);
    return () => clearTimeout(timer);
  }, [dust]);

  // Удаление, как в Telegram: «у меня» — любое сообщение (у остальных останется),
  // «у всех» — только свои и при праве удалять. Возвращает сообщения, которые удалить не удалось, и ошибку сервера.
  const removeForEveryone = useCallback((targets) => removeInParts(
    targets.map((message) => [message]),
    ([message]) => messengerAPI.removeMessage(message.id, chatId),
  ), [chatId]);

  const hideForMe = useCallback((targets) => {
    const batches = [];
    for (let start = 0; start < targets.length; start += HIDE_BATCH) batches.push(targets.slice(start, start + HIDE_BATCH));
    return removeInParts(batches, (batch) => messengerAPI.hideMessages(chatId, batch.map((message) => message.id)));
  }, [chatId]);

  const confirmDelete = useCallback((targets, onConfirm) => {
    const count = targets.length;
    if (!count) return;
    const several = count > 1;
    const deleteAllowed = can('mobile-app-can-delete-comment:site');
    const forEveryone = targets.every((message) => canChangeMessage(message, isMine(message), deleteAllowed));

    const run = (remove) => async () => {
      onConfirm?.();
      // Удаляют и из вида закреплённых — там сообщения может не быть в ленте
      const feedIds = new Set(messagesRef.current.map((message) => message.id));
      dropMessages(targets.map((message) => message.id));
      const { failed, error } = await remove(targets);
      if (failed.length) {
        failed.forEach((message) => goneIdsRef.current.delete(Number(message.id)));
        setMessages((current) => mergeMessages(current, failedInFeed(failed, feedIds)));
        loadInfo(chatId);
        Toast.show({
          type: 'error',
          text1: several ? `Не удалось удалить: ${failed.length}` : 'Не удалось удалить',
          // Причина отказа сервера, например прошёл срок «Менять свои сообщения»
          text2: getUserFacingError(error, 'Попробуйте ещё раз.'),
          position: 'top',
        });
      }
    };

    setDeleteAsk({
      title: several ? `Удалить ${count} ${plural(count, 'сообщение', 'сообщения', 'сообщений')}?` : 'Удалить сообщение?',
      forMe: run(hideForMe),
      forEveryone: forEveryone ? run(removeForEveryone) : null,
    });
  }, [can, isMine, chatId, dropMessages, loadInfo, hideForMe, removeForEveryone]);

  // Окно удаления — диалог приложения; во время закрытия показывает прежний текст
  const lastDeleteAsk = useRef(null);
  if (deleteAsk) lastDeleteAsk.current = deleteAsk;
  const shownDeleteAsk = deleteAsk ?? lastDeleteAsk.current;
  const answerDelete = (action) => () => {
    setDeleteAsk(null);
    action?.();
  };

  const togglePin = useCallback(async (message) => {
    setMenu(null);
    const pinned = !message.pinned;
    setMessages((current) => current.map((item) => (item.id === message.id ? { ...item, pinned } : item)));
    try {
      const data = await messengerAPI.pinMessage(chatId, message.id, pinned);
      setInfo((current) => (current ? { ...current, pinned_messages: data.pinned_messages || [] } : current));
      setPinnedIndex(0);
    } catch (error) {
      setMessages((current) => current.map((item) => (item.id === message.id ? { ...item, pinned: !pinned } : item)));
      Toast.show({ type: 'error', text1: pinned ? 'Не удалось закрепить' : 'Не удалось открепить', position: 'top' });
    }
  }, [chatId]);

  // «Открепить все» из вида закреплённых — по одному, как в вебе; после каждого — список из ответа и флаг в ленте
  const unpinAll = useCallback(async (ids) => {
    const { error } = await unpinInSequence(ids, (id) => messengerAPI.pinMessage(chatId, id, false), ({ id, pinned }) => {
      const data = pinned ? { message_id: id, pinned: false, pinned_messages: pinned } : { message_id: id, pinned: false };
      setInfo((current) => (current ? { ...current, pinned_messages: nextPinnedList(current.pinned_messages, data) } : current));
      setMessages((current) => setPinnedFlag(current, id, false));
    });
    if (error) {
      Toast.show({ type: 'error', text1: 'Не удалось открепить', text2: getUserFacingError(error, 'Попробуйте ещё раз.'), position: 'top' });
    }
  }, [chatId]);

  const actions = useMemo(() => {
    if (!actionMessage) return [];
    const mine = isMine(actionMessage);
    const hasText = Boolean((actionMessage.message || '').trim());
    const serverMessage = isServerId(actionMessage.id);
    const list = [];
    if (serverMessage && info?.can_write !== false) {
      list.push({ key: 'reply', label: 'Ответить', icon: 'arrow-undo-outline', onPress: () => { setReplyTo(actionMessage); setEditing(null); setMenu(null); } });
    }
    if (hasText) {
      list.push({
        key: 'copy',
        label: 'Копировать',
        icon: 'copy-outline',
        onPress: async () => {
          setMenu(null);
          // Копируется текст без маркеров **…** — как видит его человек
          await Clipboard.setStringAsync(plainText(actionMessage.message));
          Toast.show({ type: 'success', text1: 'Скопировано', position: 'top', visibilityTime: 1500 });
        },
      });
    }
    if (serverMessage) {
      list.push({
        key: 'pin',
        label: actionMessage.pinned ? 'Открепить' : 'Закрепить',
        icon: actionMessage.pinned ? 'pin-off' : 'pin',
        onPress: () => togglePin(actionMessage),
      });
    }
    if (serverMessage) {
      list.push({
        key: 'forward',
        label: 'Переслать',
        icon: 'arrow-redo-outline',
        onPress: () => closeMenuThen(() => setForwardIds([actionMessage.id])),
      });
    }
    if (hasText || normalizeMedia(actionMessage.media).length || actionMessage.type === 'poll') {
      list.push({
        key: 'share',
        label: 'Поделиться',
        icon: 'share-outline',
        onPress: () => closeMenuThen(() => shareMessages([actionMessage])),
      });
    }
    if (hasText && serverMessage && actionMessage.type !== 'poll'
      && canChangeMessage(actionMessage, mine, can('mobile-app-can-edit-comment:site'))) {
      list.push({
        key: 'edit',
        label: 'Изменить',
        icon: 'create-outline',
        onPress: () => {
          setEditing(actionMessage);
          setReplyTo(null);
          setText(actionMessage.message || '');
          setMenu(null);
        },
      });
    }
    if (serverMessage) {
      list.push({
        key: 'select',
        label: 'Выбрать',
        icon: 'checkmark-circle-outline',
        onPress: () => {
          setMenu(null);
          setSelectedIds([actionMessage.id]);
        },
      });
    }
    if (mine && serverMessage && (isGroup || isObject)) {
      const { read, unread } = readersOf(actionMessage, info?.members, membersRead, membersJoined, me.staffId);
      const total = read.length + unread.length;
      // Как в Telegram — первой строкой меню
      list.unshift({
        key: 'readers',
        label: read.length ? `Прочитали: ${read.length} из ${total}` : 'Ещё никто не прочитал',
        icon: 'checkmark-done-outline',
        onPress: () => closeMenuThen(() => setReadersMessage(actionMessage)),
      });
    }
    if (serverMessage) {
      list.push({ key: 'delete', label: 'Удалить', icon: 'trash-outline', destructive: true, onPress: () => closeMenuThen(() => confirmDelete([actionMessage])) });
    }
    return list;
  }, [actionMessage, isMine, can, confirmDelete, togglePin, info, closeMenuThen, isGroup, isObject, membersRead, membersJoined, me.staffId]);

  const selecting = selectedIds.length > 0;
  const selectedMessages = useMemo(() => {
    const ids = new Set(selectedIds);
    return messages.filter((message) => ids.has(message.id));
  }, [messages, selectedIds]);

  const toggleSelect = useCallback((message) => {
    if (!isServerId(message.id) || message.type === 'system') return;
    Haptics.selectionAsync().catch(() => {});
    setSelectedIds((current) => (current.includes(message.id)
      ? current.filter((id) => id !== message.id)
      : [...current, message.id]));
  }, []);

  const clearSelection = useCallback(() => setSelectedIds([]), []);

  // «Назад» на Android в режиме выбора снимает выбор, а не закрывает чат
  useEffect(() => {
    if (!selecting) return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      // Поверх открыт другой чат (уведомление, полоска плеера) — «назад» его
      if (!navigation.isFocused()) return false;
      clearSelection();
      return true;
    });
    return () => subscription.remove();
  }, [selecting, clearSelection, navigation]);

  const copySelected = useCallback(async () => {
    const value = messagesText(selectedMessages);
    if (!value) {
      Toast.show({ type: 'info', text1: 'В выбранных сообщениях нет текста', position: 'top', visibilityTime: 1500 });
      return;
    }
    await Clipboard.setStringAsync(value);
    clearSelection();
    Toast.show({ type: 'success', text1: 'Скопировано', position: 'top', visibilityTime: 1500 });
  }, [selectedMessages, clearSelection]);

  const deleteSelected = useCallback(
    () => confirmDelete(selectedMessages, clearSelection),
    [confirmDelete, selectedMessages, clearSelection],
  );

  // Меню по долгому нажатию: клавиатуру убираем, затем замеряем строку — меню встаёт рядом с сообщением
  const openMenu = useCallback((item, measure) => {
    const show = () => measure((anchor) => setMenu({ item, anchor: anchor ?? { x: 0, y: 260, width: 0, height: 80 } }));
    if (Keyboard.isVisible()) {
      Keyboard.dismiss();
      setTimeout(show, 320);
    } else {
      show();
    }
  }, []);


  const openMedia = useCallback(async (items, index) => {
    const item = items[index];
    if (item.type === 'video') {
      if (isCallAudioActive()) {
        Toast.show({ type: 'info', text1: 'Идёт звонок', position: 'top' });
        return;
      }
      setVideo(item);
      return;
    }
    const images = items.filter((media) => media.type === 'image');
    // Оригиналы (в ленте — уменьшенные копии); уже открытые — из кэша телефона, без повторной загрузки
    const uris = await Promise.all(images.map((media) => cachedFileUri(media.uri)));
    setImageViewer({ images: uris.map((uri) => ({ uri })), items: images, index: Math.max(0, images.indexOf(item)) });
  }, []);

  // --- Лента: даты, системные сообщения, группы ---

  const items = useMemo(() => {
    const result = [];

    messages.forEach((message, index) => {
      const previous = messages[index - 1];
      const next = messages[index + 1];
      const newDay = !previous || !isSameDay(previous.created_at, message.created_at);
      if (newDay) result.push({ type: 'date', key: `date-${message.created_at}`, label: formatDateSeparator(message.created_at) });
      // «Непрочитанные сообщения» — перед первым непрочитанным, пока чат открыт (как в Telegram)
      const firstUnread = unreadMark?.firstId === message.id;
      if (firstUnread) result.push({ type: 'unread', key: 'unread-divider' });

      if (message.type === 'system') {
        result.push({ type: 'system', key: `system-${message.id}`, message });
        return;
      }

      const sameAuthor = (a, b) => a && b && a.type !== 'system' && b.type !== 'system'
        && isMine(a) === isMine(b) && Number(a.from_id) === Number(b.from_id)
        && Math.abs(new Date(b.created_at) - new Date(a.created_at)) < GROUP_WINDOW_MS
        && isSameDay(a.created_at, b.created_at);

      const mine = isMine(message);
      let status;
      if (mine) {
        if (message._status) status = message._status;
        else if (!isServerId(message.id)) status = 'sent';
        else if (isSaved) status = 'none';
        // Группа и объект: прочитал хоть кто-то, кто был в чате, когда сообщение отправили
        else if (isGroup || isObject) status = isReadByOthers(message, membersRead, membersJoined) ? 'read' : 'sent';
        else status = peerLastReadId != null && peerLastReadId >= message.id ? 'read' : 'sent';
      }

      result.push({
        type: 'message',
        key: String(message.id),
        message,
        mine,
        status,
        // Разделитель разрывает группу сообщений одного автора
        isFirstInGroup: !sameAuthor(previous, message) || newDay || firstUnread,
        isLastInGroup: !sameAuthor(message, next) || unreadMark?.firstId === next?.id,
      });
    });
    return result.reverse();
  }, [messages, isMine, peerLastReadId, membersRead, membersJoined, isGroup, isObject, isSaved, unreadMark]);

  // Прокрутка к строке ленты; строку, которую лента ещё не замерила, — повтор после примерной прокрутки
  // (onScrollToIndexFailed), иначе подсвеченное сообщение оставалось за экраном
  const scrollRequestRef = useRef(null);
  const scrollToRow = useCallback((params) => {
    scrollRequestRef.current = { params, attempts: 0 };
    listRef.current?.scrollToIndex(params);
  }, []);

  // Переход к сообщению: полоска и вид закреплённых, цитата, поиск, «@», сведения о чате, медиа
  const jumpToMessage = useCallback(async (messageId) => {
    const index = items.findIndex((item) => item.type === 'message' && item.message.id === messageId);
    if (index !== -1) {
      // Незавершённое окно прежнего перехода не заменит ленту после этого
      feedGuard.jump();
      scrollToRow({ index, viewPosition: 0.5, animated: true });
      setHighlight(highlightOf(messageId));
      return;
    }
    if (chatId) await loadAround(chatId, messageId);
  }, [items, chatId, loadAround, scrollToRow, feedGuard]);

  const jumpToNextMention = useCallback(() => {
    const [next, ...rest] = mentionIds;
    if (!next) return;
    Haptics.selectionAsync().catch(() => {});
    setMentionIds(rest);
    jumpToMessage(next);
  }, [mentionIds, jumpToMessage]);

  // Переход к сообщению из «Сведений о чате» (закреплённые): экран уже открыт, меняются только параметры
  const focusAtRef = useRef(params.focusAt);
  useEffect(() => {
    if (!params.focusAt || params.focusAt === focusAtRef.current) return;
    focusAtRef.current = params.focusAt;
    if (params.focusMessageId) jumpToMessage(params.focusMessageId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.focusAt]);

  // После загрузки окна истории — прокрутка к нужному сообщению и подсветка;
  // открытие на непрочитанном — разделитель у верхнего края, без подсветки
  useEffect(() => {
    const target = pendingJumpRef.current;
    if (!target) return;
    const unreadMode = target.mode === 'unread';
    const index = unreadMode
      ? items.findIndex((item) => item.type === 'unread')
      : items.findIndex((item) => item.type === 'message' && item.message.id === target.id);
    if (index === -1) return;
    pendingJumpRef.current = null;
    if (!unreadMode) setHighlight(highlightOf(target.id));
    // Лента перевёрнута: viewPosition 1 — верх экрана; отступ — под шапку
    requestAnimationFrame(() => scrollToRow(unreadMode
      ? { index, viewPosition: 1, viewOffset: headerHeight + 8, animated: false }
      : { index, viewPosition: 0.5, animated: false }));
    // Непрочитанное поместилось на экране — прокручивать некуда, событий прокрутки нет, и лента так и
    // считалась бы пролистанной вверх (кнопка «вниз» висела бы у самого низа). Смотрим, где она на самом деле
    if (unreadMode) {
      setTimeout(() => {
        if (detachedRef.current || scrollOffsetRef.current > SCROLLED_AWAY_OFFSET) return;
        scrolledAwayRef.current = false;
        setShowScrollDown(false);
      }, 400);
    }
  }, [items, headerHeight, scrollToRow]);

  // Пока открыт вид закреплённых, рассыпание — только в нём (лента под ним не видна)
  const feedDust = pinnedListFor == null ? dust : null;
  const burstMessageId = burst?.messageId ?? null;
  const feedDustMessageId = feedDust?.messageId ?? null;
  const liftedIds = useMemo(
    () => (burstMessageId == null && feedDustMessageId == null ? null : [burstMessageId, feedDustMessageId]),
    [burstMessageId, feedDustMessageId],
  );

  const renderItem = useCallback(({ item }) => {
    if (item.type === 'date') {
      return (
        <View style={styles.dateRow}>
          <Text style={[styles.dateChip, { backgroundColor: theme.dateChip, color: theme.dateChipText }]}>{item.label}</Text>
        </View>
      );
    }
    if (item.type === 'system') {
      return (
        <View style={styles.dateRow}>
          <Text style={[styles.systemChip, { backgroundColor: theme.dateChip, color: theme.dateChipText }]}>{item.message.message}</Text>
        </View>
      );
    }
    if (item.type === 'unread') {
      return (
        <View style={[styles.unreadDivider, { backgroundColor: theme.dateChip }]}>
          <Text style={[styles.unreadDividerText, { color: theme.dateChipText }]}>Непрочитанные сообщения</Text>
        </View>
      );
    }
    return (
      <MessageBubble
        message={item.message}
        isMine={item.mine}
        status={item.status}
        isFirstInGroup={item.isFirstInGroup}
        isLastInGroup={item.isLastInGroup}
        myStaffId={me.staffId}
        chatType={chatType}
        highlighted={highlight?.id === item.message.id ? highlight.at : 0}
        theme={theme}
        onLongPress={(message, measure) => openMenu(item, measure)}
        onReply={(message) => { if (isServerId(message.id) && info?.can_write !== false) { setReplyTo(message); setEditing(null); } }}
        onReactionPress={toggleReaction}
        onOpenMedia={openMedia}
        onOpenDocument={openDocument}
        onQuotePress={jumpToMessage}
        onRetry={retry}
        onVote={vote}
        onQuickReact={quickReact}
        burst={burst?.messageId === item.message.id ? burst : null}
        dust={feedDust?.messageId === item.message.id ? feedDust : null}
        selecting={selecting}
        selected={selecting && selectedIds.includes(item.message.id)}
        onToggleSelect={toggleSelect}
        hidden={menuMessageId === item.message.id}
      />
    );
  }, [theme, me.staffId, chatType, highlight, toggleReaction, quickReact, burst, feedDust, openMedia, openDocument, jumpToMessage, retry, vote, info, openMenu, selecting, selectedIds, toggleSelect, menuMessageId]);

  // Копия сообщения в меню — тот же вид, что в ленте, без жестов
  const renderMenuPreview = () => (menu ? (
    <ReactionPeopleContext.Provider value={reactionPeople}>
    <MessageBubble
      message={menu.item.message}
      isMine={menu.item.mine}
      status={menu.item.status}
      isFirstInGroup={menu.item.isFirstInGroup}
      isLastInGroup={menu.item.isLastInGroup}
      myStaffId={me.staffId}
      chatType={chatType}
      theme={theme}
      preview
    />
    </ReactionPeopleContext.Provider>
  ) : null);

  // --- Поиск в чате ---

  // Номер текущего поиска: ответ догрузки по прежнему запросу (текст уже изменили) не смешивается с новым
  const searchRequestRef = useRef(0);
  const searchListRef = useRef(null);
  // Догрузка уже идёт: второй вызов до обновления состояния запросил бы ту же страницу, а пустой по новизне
  // ответ остановил бы листание (см. appendSearchPage)
  const searchMoreInFlightRef = useRef(false);

  useEffect(() => {
    searchRequestRef.current += 1;
    const query = search.query.trim();
    if (!search.active || query.length < 2 || !chatId) {
      setSearch((current) => (current.results.length || current.loading || current.loadingMore
        ? { ...current, ...SEARCH_NO_RESULTS }
        : current));
      return undefined;
    }
    let cancelled = false;
    setSearch((current) => ({ ...current, loading: true, loadingMore: false }));
    const timer = setTimeout(async () => {
      try {
        const data = await messengerAPI.search(query, chatId);
        if (cancelled) return;
        setSearch((current) => ({ ...current, loading: false, ...firstSearchPage(data) }));
        // Новый запрос — список с начала
        searchListRef.current?.scrollToOffset({ offset: 0, animated: false });
      } catch (error) {
        if (!cancelled) setSearch((current) => ({ ...current, ...SEARCH_NO_RESULTS }));
      }
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [search.active, search.query, chatId]);

  // Долистал до конца найденного — следующая страница, старше самого старого из показанных
  const loadMoreSearch = useCallback(async () => {
    const beforeId = searchCursor(search.results);
    if (!chatId || !search.hasMore || search.loading || searchMoreInFlightRef.current || !beforeId) return;
    searchMoreInFlightRef.current = true;
    const request = searchRequestRef.current;
    setSearch((current) => ({ ...current, loadingMore: true }));
    try {
      const data = await messengerAPI.search(search.query.trim(), chatId, { beforeId });
      if (request !== searchRequestRef.current) return;
      setSearch((current) => ({ ...current, loadingMore: false, ...appendSearchPage(current.results, data) }));
    } catch (error) {
      // Без связи: повтор — прокруткой от конца списка и обратно
      if (request === searchRequestRef.current) setSearch((current) => ({ ...current, loadingMore: false }));
    } finally {
      searchMoreInFlightRef.current = false;
    }
  }, [chatId, search]);

  const closeSearch = () => setSearch(SEARCH_CLOSED);

  // --- Заголовок ---

  const subtitle = (() => {
    if (peerTyping) return { text: isDirect ? 'печатает…' : `${peerTyping.name || 'Кто-то'} печатает…`, accent: true };
    if (isDirect) {
      const participant = info?.participant;
      if (!participant) return null;
      return { text: formatLastSeen(participant.online, participant.last_seen_at), accent: participant.online };
    }
    if ((isGroup || isObject) && info) {
      const count = info.members_count || 0;
      const online = info.online_count || 0;
      const members = `${count} ${plural(count, 'участник', 'участника', 'участников')}${online ? `, ${online} в сети` : ''}`;
      return { text: isObject ? `Чат объекта · ${members}` : members };
    }
    if (isObject) return { text: 'Чат объекта' };
    return null;
  })();

  const pinned = info?.pinned_messages || [];
  const currentPinned = pinned.length ? pinned[pinnedIndex % pinned.length] : null;

  // Нажатие на полоску — как в вебе: она переключается на следующее закреплённое по кругу, к нему и переход
  const pressPinnedBar = () => {
    const { index, id } = pinnedBarPress(pinnedIndex, pinned);
    setPinnedIndex(index);
    if (id != null) jumpToMessage(id);
  };

  // Вид «N закреплённых сообщений» поверх чата вместе с шапкой (как в вебе)
  const pinnedListOpen = pinnedListFor != null;
  const openPinnedList = useCallback((activeId) => {
    Keyboard.dismiss();
    setPinnedListFor(activeId);
  }, []);
  const closePinnedList = useCallback(() => setPinnedListFor(null), []);
  const openFromPinnedList = useCallback((messageId) => {
    setPinnedListFor(null);
    jumpToMessage(messageId);
  }, [jumpToMessage]);
  const openPinnedMenu = useCallback((row, measure) => openMenu({ ...row, fromPinnedList: true }, measure), [openMenu]);
  const pinnedStatusOf = useCallback(
    (message) => messageStatus(message, { chatType, peerLastReadId, membersRead, membersJoined }),
    [chatType, peerLastReadId, membersRead, membersJoined],
  );
  // Закреплённых не осталось (открепили все, в том числе с другого устройства) — вид закрывается
  useEffect(() => {
    if (pinnedListOpen && !pinned.length) setPinnedListFor(null);
  }, [pinnedListOpen, pinned.length]);
  // iPhone: пока открыт вид закреплённых, жест «назад» не уводит из чата — вид закрывается своей кнопкой
  useEffect(() => {
    if (!pinnedListOpen) return undefined;
    navigation.setOptions({ gestureEnabled: false });
    return () => navigation.setOptions({ gestureEnabled: true });
  }, [navigation, pinnedListOpen]);
  // Меню сообщения из вида закреплённых — как в вебе, без «Ответить» и «Прочитали»;
  // «Изменить» — в чате у самого сообщения: поле ввода под видом закреплённых не видно
  const menuActions = useMemo(() => (menu?.item.fromPinnedList
    ? pinnedMenuActions(actions).map((action) => (action.key === 'edit'
      ? { ...action, onPress: () => { openFromPinnedList(menu.item.message.id); action.onPress(); } }
      : action))
    : actions), [menu, actions, openFromPinnedList]);

  // «Прочитали» обновляется на открытом листе, пока приходят прочтения
  const readers = useMemo(
    () => (readersMessage
      ? readersOf(readersMessage, info?.members, membersRead, membersJoined, me.staffId)
      : { read: [], unread: [] }),
    [readersMessage, info?.members, membersRead, membersJoined, me.staffId],
  );

  // Ответ на голосовое — микрофон и «Голосовое сообщение (0:12)», как в цитате пузыря
  const replyQuote = replyTo ? quoteLabel({ message: replyTo.message, ...quoteFields(normalizeMedia(replyTo.media)) }) : null;
  const composerContext = editing
    ? { type: 'edit', title: 'Редактирование', text: plainText(editing.message) }
    : replyTo
      ? {
        type: 'reply',
        title: `Ответ: ${isMine(replyTo) ? 'себе' : fullName(replyTo.from)}`,
        text: replyQuote.text || (replyTo.type === 'poll' ? 'Опрос' : ''),
        voice: replyQuote.voice,
      }
      : null;

  const mentionCandidates = useMemo(
    () => (isGroup ? (info?.members || []).filter((member) => Number(member.id) !== Number(me.staffId)) : null),
    [isGroup, info, me.staffId]
  );

  const canWrite = info?.can_write !== false;
  const hasShared = Boolean(params.shared);
  useEffect(() => {
    if (hasShared && info?.can_write === false) {
      Toast.show({ type: 'error', text1: 'В этот чат нельзя отправить', text2: 'Нет права писать в чат объекта', position: 'top' });
    }
  }, [hasShared, info?.can_write]);
  const bottomGap = Platform.OS === 'android' ? Math.max(insets.bottom, ANDROID_GESTURE_GAP) : insets.bottom;
  // Окно результатов поиска — от строки поиска до клавиатуры (без неё — до низа экрана), дальше прокрутка
  const keyboardHeight = useKeyboardState((state) => (state.isVisible ? state.height : 0));
  const { height: screenHeight } = useWindowDimensions();
  // Отступ шапки сверху + строка поиска (50) + отступ карточки (8): см. headerBar, glassCapsule, glassCard
  const searchResultsTop = insets.top + 6 + 50 + 8;
  const searchResultsMaxHeight = Math.max(
    SEARCH_RESULTS_MIN_HEIGHT,
    screenHeight - searchResultsTop - Math.max(keyboardHeight, insets.bottom) - SEARCH_RESULTS_BOTTOM_GAP,
  );
  const s = screenStyles(theme);
  // Затухание фона чата под «стеклянными» элементами шапки и низа
  const fadeColor = withAlpha(theme.chatBackground, 0.85);
  const fadeClear = withAlpha(theme.chatBackground, 0);

  return (
    <>
      <View style={s.container}>
        {/* Фон не двигается вместе с клавиатурой */}
        <ChatBackground />
        {/* Клавиатура как в Telegram и WhatsApp: лента и поле ввода едут вместе с ней кадр за кадром; прокрутка вниз
            опускает клавиатуру вслед за пальцем, как только палец доходит до верха панели ввода (offset).
            iOS — keyboardDismissMode="interactive" ленты; зона захвата продлевается невидимой надстройкой
            над клавиатурой высотой с панель ввода — только для поля с этим nativeID (без него offset на iOS не
            действовал: лента уезжала под панель, а клавиатура хваталась, лишь когда палец доходил до неё самой).
            Android — KeyboardGestureArea. Нижний отступ экрана (полоска «домой») — за пределами: при открытой
            клавиатуре зазора нет */}
        <KeyboardGestureArea
          style={[s.flex, { marginBottom: bottomGap }]}
          interpolator="ios"
          offset={composerHeight}
          textInputNativeID={COMPOSER_INPUT_ID}
        >
        <KeyboardAvoidingView style={s.flex} behavior="translate-with-padding">
          <View style={s.flex}>

            {initialLoading ? (
              <ActivityIndicator style={[s.loader, { marginTop: headerHeight + 40 }]} size="large" color={theme.accent} />
            ) : (
              <BurstMessageContext.Provider value={liftedIds}>
              <ReactionPeopleContext.Provider value={reactionPeople}>
              <FlatList
                ref={listRef}
                data={items}
                inverted
                keyExtractor={(item) => item.key}
                renderItem={renderItem}
                CellRendererComponent={ChatCell}
                contentContainerStyle={{ paddingTop: composerHeight + LIST_GAP, paddingBottom: headerHeight + 8 }}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="interactive"
                onEndReached={loadOlder}
                onEndReachedThreshold={0.4}
                // Внизу лента по-прежнему сама показывает новые сообщения
                maintainVisibleContentPosition={showScrollDown || hasMoreNewer ? MVCP : undefined}
                onScroll={(event) => {
                  const offset = event.nativeEvent.contentOffset.y;
                  scrollOffsetRef.current = offset;
                  if (offset < 120 && hasMoreNewer && !loadingNewer) loadNewer();
                  const away = offset > SCROLLED_AWAY_OFFSET || detachedRef.current;
                  if (away !== scrolledAwayRef.current) {
                    scrolledAwayRef.current = away;
                    setShowScrollDown(away);
                    if (!away) {
                      setNewWhileAway(0);
                      // Долистал до конца — упоминания увидены
                      setMentionIds([]);
                      markRead(messages);
                    }
                  }
                }}
                scrollEventThrottle={64}
                viewabilityConfig={viewabilityConfig}
                onViewableItemsChanged={onViewableItemsChanged}
                onScrollToIndexFailed={(failure) => {
                  listRef.current?.scrollToOffset({ offset: failure.averageItemLength * failure.index, animated: false });
                  const { retry, request } = scrollRetry(scrollRequestRef.current, failure.index);
                  scrollRequestRef.current = request;
                  if (retry) setTimeout(() => listRef.current?.scrollToIndex(request.params), SCROLL_RETRY_MS);
                }}
                ListHeaderComponent={loadingNewer ? <ActivityIndicator style={s.olderLoader} color={theme.accent} /> : null}
                ListFooterComponent={loadingOlder ? <ActivityIndicator style={s.olderLoader} color={theme.accent} /> : null}
              />
              </ReactionPeopleContext.Provider>
              </BurstMessageContext.Provider>
            )}

            {/* Пустой чат — поверх ленты, а не внутри: перевёрнутая лента переворачивает и заглушку
                (на Android — зеркально, текст читался справа налево) */}
            {!initialLoading && !items.length ? (
              <View pointerEvents="none" style={[s.empty, { paddingTop: headerHeight, paddingBottom: composerHeight + LIST_GAP }]}>
                <Text style={[s.emptyText, { backgroundColor: theme.dateChip, color: theme.dateChipText }]}>
                  {isObject ? 'Сообщений нет' : isSaved ? 'Сообщений нет' : 'Сообщений нет'}
                </Text>
              </View>
            ) : null}

            {mentionIds.length ? (
              // «@» над стрелкой вниз — к следующему сообщению, где меня упомянули (как в Telegram)
              <Pressable
                style={[s.scrollDown, { bottom: composerHeight + 12 + (showScrollDown || hasMoreNewer ? 52 : 0) }]}
                onPress={jumpToNextMention}
                accessibilityLabel={`Упоминания: ${mentionIds.length}`}
              >
                <Text style={s.mentionAt}>@</Text>
                <View style={s.scrollDownBadge}>
                  <Text style={s.scrollDownBadgeText}>{mentionIds.length}</Text>
                </View>
              </Pressable>
            ) : null}

            {showScrollDown || hasMoreNewer ? (
              <Pressable style={[s.scrollDown, { bottom: composerHeight + 12 }]} onPress={backToLatest} accessibilityLabel="К последним сообщениям">
                <Ionicons name="chevron-down" size={24} color={theme.textSecondary} />
                {newWhileAway > 0 ? (
                  <View style={s.scrollDownBadge}>
                    <Text style={s.scrollDownBadgeText}>{badgeCount(newWhileAway)}</Text>
                  </View>
                ) : null}
              </Pressable>
            ) : null}

            {/* Низ как в Telegram: без сплошной полосы — отдельные «стеклянные» элементы над лентой;
                мягкое затухание фона под ними, чтобы уходящие вниз сообщения не спорили с кнопками */}
            <View style={s.composerBar} pointerEvents="box-none" onLayout={(event) => setComposerHeight(event.nativeEvent.layout.height)}>
              <LinearGradient pointerEvents="none" colors={[fadeClear, fadeColor]} style={s.composerFade} />
              {selecting ? (
                <GlassView lite style={[s.glassCard, s.selectionBar]}>
                  <Pressable onPress={deleteSelected} hitSlop={6} style={s.selectionAction} accessibilityLabel="Удалить выбранные">
                    <Ionicons name="trash-outline" size={24} color={theme.danger} />
                    <Text style={[s.selectionActionText, { color: theme.danger }]}>Удалить</Text>
                  </Pressable>
                  <Pressable onPress={copySelected} hitSlop={6} style={s.selectionAction} accessibilityLabel="Копировать выбранные">
                    <Ionicons name="copy-outline" size={24} color={theme.accent} />
                    <Text style={s.selectionActionText}>Копировать</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => {
                      const targets = selectedMessages;
                      clearSelection();
                      shareMessages(targets);
                    }}
                    hitSlop={6}
                    style={s.selectionAction}
                    accessibilityLabel="Поделиться выбранными"
                  >
                    <Ionicons name="share-outline" size={24} color={theme.accent} />
                    <Text style={s.selectionActionText}>Поделиться</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => setForwardIds(selectedMessages.map((message) => message.id))}
                    hitSlop={6}
                    style={s.selectionAction}
                    accessibilityLabel="Переслать выбранные"
                  >
                    <Ionicons name="arrow-redo-outline" size={24} color={theme.accent} />
                    <Text style={s.selectionActionText}>Переслать</Text>
                  </Pressable>
                </GlassView>
              ) : canWrite ? (
                <Composer
                  theme={theme}
                  value={text}
                  onChangeText={setText}
                  onSend={sendMessage}
                  onSendVoice={sendVoice}
                  context={composerContext}
                  onCancelContext={() => {
                    if (editing) setText('');
                    setEditing(null);
                    setReplyTo(null);
                  }}
                  onTyping={isSaved ? undefined : notifyTyping}
                  mentionCandidates={mentionCandidates}
                  onCreatePoll={isGroup ? () => setPollVisible(true) : null}
                  floating
                  incomingFiles={sharedFiles}
                  onIncomingFilesTaken={() => setSharedFiles(null)}
                />
              ) : (
                <GlassView lite style={s.glassCard}>
                  <Text style={s.readOnly}>Нет права писать в чат объекта</Text>
                </GlassView>
              )}
            </View>
          </View>
        </KeyboardAvoidingView>
        </KeyboardGestureArea>
        {/* Под полем ввода — та же полупрозрачная панель до края экрана; клавиатура её закрывает */}
        {/* Под полем ввода до края экрана — продолжение затухания; клавиатура его закрывает */}
        {bottomGap > 0 ? <View pointerEvents="none" style={[s.bottomInset, { height: bottomGap, backgroundColor: fadeColor }]} /> : null}

        {/* Шапка как в Telegram: без сплошной полосы — отдельные «стеклянные» кнопки и капсулы над лентой.
            Промежутки между ними пропускают касания к ленте (box-none). */}
        <View
          pointerEvents="box-none"
          style={[s.headerBar, { paddingTop: insets.top + 6 }]}
          onLayout={(event) => setHeaderHeight(event.nativeEvent.layout.height)}
        >
          <LinearGradient pointerEvents="none" colors={[fadeColor, fadeClear]} style={StyleSheet.absoluteFill} />
          {selecting ? (
            <View style={s.header} pointerEvents="box-none">
              <GlassView lite style={s.glassCircle}>
                <Pressable onPress={clearSelection} hitSlop={8} style={s.glassButton} accessibilityLabel="Отменить выбор">
                  <Ionicons name="close" size={24} color={theme.accent} />
                </Pressable>
              </GlassView>
              <GlassView lite style={[s.glassCapsule, s.headerTitleCapsule]}>
                <Text style={s.selectionTitle} numberOfLines={1}>
                  {`Выбрано: ${selectedIds.length}`}
                </Text>
              </GlassView>
            </View>
          ) : search.active ? (
            <View style={s.header} pointerEvents="box-none">
              <GlassView lite style={[s.glassCapsule, s.searchBox]}>
                <Ionicons name="search" size={18} color={theme.textMuted} />
                <TextInput
                  style={s.searchInput}
                  placeholder="Поиск в чате"
                  placeholderTextColor={theme.textMuted}
                  value={search.query}
                  onChangeText={(query) => setSearch((current) => ({ ...current, query }))}
                  autoFocus
                  returnKeyType="search"
                />
              </GlassView>
              <GlassView lite style={s.glassCapsule}>
                <Pressable onPress={closeSearch} hitSlop={8} style={s.glassTextButton}>
                  <Text style={s.searchCancel}>Отмена</Text>
                </Pressable>
              </GlassView>
            </View>
          ) : (
            <View style={s.header} pointerEvents="box-none">
              <GlassView lite style={s.glassCircle}>
                <Pressable onPress={() => navigation.goBack()} hitSlop={8} style={s.glassButton} accessibilityLabel="Назад">
                  <Ionicons name="chevron-back" size={29} color={theme.text} style={s.backIcon} />
                </Pressable>
              </GlassView>
              <GlassView lite style={[s.glassCapsule, s.headerTitleCapsule]}>
                <Pressable
                  style={s.headerMain}
                  onPress={() => chatId && navigation.navigate('ChatInfo', { chatId, chatType, title })}
                  accessibilityLabel={`${title}, сведения о чате`}
                >
                  <ChatAvatar chat={headerChat} size={38} />
                  <View style={s.headerBody}>
                    <Text style={s.headerName} numberOfLines={1}>{title}</Text>
                    {subtitle ? (
                      <View style={s.headerStatusRow}>
                        {peerTyping ? <TypingDots color={theme.accent} /> : null}
                        <Text style={[s.headerStatus, { color: subtitle.accent ? theme.accent : theme.textSecondary }]} numberOfLines={1}>
                          {subtitle.text}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                </Pressable>
              </GlassView>
              <GlassView lite style={[s.glassCapsule, s.headerActions]}>
                <Pressable
                  onPress={() => {
                    Haptics.selectionAsync().catch(() => {});
                    setSearch({ ...SEARCH_CLOSED, active: true });
                  }}
                  hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
                  style={s.headerAction}
                  accessibilityLabel="Поиск в чате"
                >
                  <Ionicons name="search-outline" size={25} color={theme.text} />
                </Pressable>
                {isDirect ? (
                  <Pressable
                    onPress={() => initiateCall(params.staffId ?? info?.participant?.id, title, info?.participant?.avatar)}
                    hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
                    style={s.headerAction}
                    accessibilityLabel={`Позвонить: ${title}`}
                  >
                    <Ionicons name="call-outline" size={25} color={theme.text} />
                  </Pressable>
                ) : null}
              </GlassView>
            </View>
          )}

          {/* Плеер голосовых — над закреплённым, как в вебе */}
          {!search.active && !selecting ? (
            <VoicePlayerBar
              onOpen={(track) => {
                if (Number(track.chatId) !== Number(chatId)) return false;
                jumpToMessage(track.messageId);
                return true;
              }}
            />
          ) : null}

          {!search.active && !selecting && currentPinned ? (
            <PinnedBar pinned={pinned} index={pinnedIndex} onPress={pressPinnedBar} onList={openPinnedList} />
          ) : null}

          {search.active && search.query.trim().length >= 2 ? (
            <GlassView lite style={s.glassCard}>
              {/* Все совпадения чата, как в Telegram: сколько всего нашлось, дальше — догрузка страницами при
                  прокрутке. Окно не заходит под клавиатуру. Касание по результату срабатывает с первого раза
                  и при открытой клавиатуре (handled) */}
              <FlatList
                ref={searchListRef}
                style={{ maxHeight: searchResultsMaxHeight }}
                data={search.results}
                keyExtractor={(hit) => String(hit.message_id)}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="on-drag"
                onEndReached={loadMoreSearch}
                onEndReachedThreshold={0.5}
                ListHeaderComponent={search.loading ? (
                  <ActivityIndicator style={s.searchLoader} color={theme.accent} />
                ) : !search.results.length ? (
                  <Text style={s.searchEmpty}>Ничего не нашли</Text>
                ) : search.total ? (
                  <Text style={s.searchCount}>{`${search.total} ${plural(search.total, 'совпадение', 'совпадения', 'совпадений')}`}</Text>
                ) : null}
                ListFooterComponent={search.loadingMore ? <ActivityIndicator style={s.searchLoader} color={theme.accent} /> : null}
                renderItem={({ item: hit }) => (
                  <Pressable
                    style={({ pressed }) => [s.searchHit, pressed && { backgroundColor: theme.surfacePressed }]}
                    onPress={() => {
                      closeSearch();
                      Keyboard.dismiss();
                      jumpToMessage(hit.message_id);
                    }}
                  >
                    <View style={s.searchHitTop}>
                      <Text style={s.searchHitName} numberOfLines={1}>{hit.from_name}</Text>
                      <Text style={s.searchHitTime}>{formatListTime(hit.created_at)}</Text>
                    </View>
                    <Text style={s.searchHitText} numberOfLines={2}>{plainText(hit.text)}</Text>
                  </Pressable>
                )}
              />
            </GlassView>
          ) : null}
        </View>

        {pinnedListOpen && pinned.length ? (
          // Аватары поставивших реакции — те же люди, что в ленте
          <ReactionPeopleContext.Provider value={reactionPeople}>
          <PinnedMessagesView
            chatId={chatId}
            chatType={chatType}
            pinned={pinned}
            activeId={pinnedListFor}
            feedMessages={messages}
            me={me}
            isMine={isMine}
            statusOf={pinnedStatusOf}
            menuMessageId={menuMessageId}
            dust={dust}
            ownReactions={pinnedReactions}
            keepReactions={keepPinnedReactions}
            loadedRef={pinnedKnownRef}
            onOpen={openFromPinnedList}
            onLongPress={openPinnedMenu}
            onReactionPress={toggleReaction}
            onOpenMedia={openMedia}
            onOpenDocument={openDocument}
            onVote={vote}
            onUnpinAll={unpinAll}
            onClose={closePinnedList}
          />
          </ReactionPeopleContext.Provider>
        ) : null}

        <MessageContextMenu
          visible={Boolean(menu) && !menu.closing}
          onDismiss={onMenuDismiss}
          message={actionMessage}
          anchor={menu?.anchor}
          isMine={Boolean(menu?.item.mine)}
          sideOffset={!isDirect && menu && !menu.item.mine ? 30 : 0}
          theme={theme}
          myStaffId={me.staffId}
          actions={menuActions}
          renderPreview={renderMenuPreview}
          onReact={(emoji, hasReacted) => toggleReaction(actionMessage, emoji, hasReacted)}
          onClose={() => setMenu(null)}
        />

        <ForwardSheet
          visible={Boolean(forwardIds)}
          sourceChatId={chatId}
          messageIds={forwardIds || []}
          onClose={() => setForwardIds(null)}
          onForwarded={(data) => {
            setForwardIds(null);
            clearSelection();
            // Пересланное в этот же чат появится сразу (старый сервер себе событие не шлёт)
            if ((data?.chat_ids || []).map(Number).includes(Number(chatId))) loadLatest(chatId);
          }}
        />

        <Dialog
          visible={Boolean(deleteAsk)}
          onClose={answerDelete(null)}
          title={shownDeleteAsk?.title}
          vertical={Boolean(shownDeleteAsk?.forEveryone)}
          buttons={shownDeleteAsk?.forEveryone ? (
            <>
              <DialogButton title="Удалить у всех" variant="danger" onPress={answerDelete(shownDeleteAsk.forEveryone)} />
              <DialogButton title="Удалить у меня" onPress={answerDelete(shownDeleteAsk.forMe)} />
              <DialogButton title="Отмена" onPress={answerDelete(null)} />
            </>
          ) : (
            <>
              <DialogButton title="Отмена" onPress={answerDelete(null)} />
              <DialogButton title="Удалить у меня" variant="danger" onPress={answerDelete(shownDeleteAsk?.forMe)} />
            </>
          )}
        />

        <ReadersSheet
          visible={Boolean(readersMessage)}
          message={readersMessage}
          read={readers.read}
          unread={readers.unread}
          onClose={() => setReadersMessage(null)}
        />

        <PollCreateModal visible={pollVisible} onClose={() => setPollVisible(false)} onCreate={createPoll} />

        <ImageViewing
          images={imageViewer?.images ?? []}
          imageIndex={imageViewer?.index ?? 0}
          visible={Boolean(imageViewer)}
          onRequestClose={() => setImageViewer(null)}
          swipeToCloseEnabled
          doubleTapToZoomEnabled
          HeaderComponent={({ imageIndex }) => (
            <ViewerHeader
              title={(imageViewer?.images?.length ?? 0) > 1 ? `${imageIndex + 1} из ${imageViewer.images.length}` : ''}
              onClose={() => setImageViewer(null)}
              actions={[{
                key: 'share',
                icon: 'share-outline',
                label: 'Поделиться',
                onPress: () => imageViewer?.items?.[imageIndex] && shareMediaItem(imageViewer.items[imageIndex]),
              }]}
            />
          )}
        />
        <VideoViewer uri={video?.uri} onClose={() => setVideo(null)} onShare={() => video && shareMediaItem(video)} />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  dateRow: { alignItems: 'center', marginVertical: 8, paddingHorizontal: 24 },
  dateChip: { fontSize: 13, fontWeight: '500', paddingHorizontal: 12, paddingVertical: 4, borderRadius: 12, overflow: 'hidden' },
  systemChip: { fontSize: 13, textAlign: 'center', paddingHorizontal: 12, paddingVertical: 5, borderRadius: 12, overflow: 'hidden' },
  // Во всю ширину, как в Telegram
  unreadDivider: { marginVertical: 8, paddingVertical: 5, alignItems: 'center' },
  unreadDividerText: { fontSize: 13, fontWeight: '600' },
  cellAbove: Platform.select({ android: { elevation: 1 }, default: { zIndex: 1 } }),
});

const screenStyles = (theme) => StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.chatBackground },
  flex: { flex: 1 },
  headerBar: { position: 'absolute', top: 0, left: 0, right: 0, paddingBottom: 10 },
  // «Стеклянные» элементы шапки и низа (как в Telegram): круг 50 и капсулы той же высоты
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
  },
  glassCircle: { width: 50, height: 50, borderRadius: 25 },
  glassButton: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  // Шеврон визуально смещён вправо — центрируем по кругу
  backIcon: { marginLeft: -2 },
  glassCapsule: { height: 50, borderRadius: 25, flexDirection: 'row', alignItems: 'center' },
  glassTextButton: { height: 50, justifyContent: 'center', paddingHorizontal: 8 },
  glassCard: { marginHorizontal: 10, marginTop: 8, borderRadius: 18 },
  headerTitleCapsule: { flex: 1, paddingLeft: 6, paddingRight: 14 },
  headerMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 9, height: 50 },
  headerBody: { flex: 1, justifyContent: 'center' },
  headerName: { fontSize: 16, fontWeight: '600', color: theme.text },
  headerStatusRow: { flexDirection: 'row', alignItems: 'center' },
  headerStatus: { fontSize: 12.5, flexShrink: 1 },
  headerActions: { paddingHorizontal: 4, gap: 6, marginRight: 6 },
  headerAction: { width: 48, height: 50, alignItems: 'center', justifyContent: 'center' },
  searchBox: {
    flex: 1,
    gap: 8,
    paddingHorizontal: 14,
  },
  searchInput: { flex: 1, fontSize: 16, color: theme.text, paddingVertical: 0 },
  searchCancel: { fontSize: 16, color: theme.accent, paddingHorizontal: 6 },
  searchLoader: { marginVertical: 14 },
  searchEmpty: { textAlign: 'center', color: theme.textSecondary, fontSize: 15, paddingVertical: 16 },
  searchCount: { fontSize: 13, fontWeight: '600', color: theme.textSecondary, paddingHorizontal: 16, paddingTop: 10, paddingBottom: 2 },
  searchHit: { paddingHorizontal: 16, paddingVertical: 9 },
  searchHitTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  searchHitName: { flex: 1, fontSize: 14, fontWeight: '600', color: theme.text },
  searchHitTime: { fontSize: 12, color: theme.textMuted },
  searchHitText: { fontSize: 14, color: theme.textSecondary, marginTop: 1 },
  composerBar: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  // Затухание под нижними элементами: начинается чуть выше них
  composerFade: { position: 'absolute', left: 0, right: 0, top: -28, bottom: 0 },
  selectionBar: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    alignItems: 'center',
    paddingVertical: 6,
    paddingHorizontal: 8,
    marginTop: 0,
    marginBottom: 6,
    borderRadius: 24,
  },
  selectionAction: { alignItems: 'center', gap: 2, minWidth: 72, paddingVertical: 2 },
  selectionActionText: { fontSize: 12, color: theme.accentText, fontWeight: '500' },
  selectionTitle: { flex: 1, fontSize: 16, fontWeight: '600', color: theme.text, marginLeft: 14 },
  bottomInset: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  readOnly: { textAlign: 'center', color: theme.textSecondary, fontSize: 14, paddingHorizontal: 20, paddingVertical: 12 },
  loader: { alignSelf: 'center' },
  olderLoader: { marginVertical: 12 },
  empty: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32 },
  emptyText: { fontSize: 14, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 14, overflow: 'hidden', textAlign: 'center' },
  scrollDown: {
    position: 'absolute',
    right: 12,
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: theme.surface,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000000',
    shadowOpacity: 0.15,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 3,
  },
  scrollDownBadge: {
    position: 'absolute',
    top: -6,
    right: -4,
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 5,
    backgroundColor: theme.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollDownBadgeText: { color: theme.onAccent, fontSize: 11, fontWeight: '700' },
  mentionAt: { fontSize: 21, fontWeight: '600', color: theme.accent, marginTop: -2 },
});
