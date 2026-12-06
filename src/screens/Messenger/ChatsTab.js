import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  SectionList,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import ReanimatedSwipeable from 'react-native-gesture-handler/ReanimatedSwipeable';
import Toast from 'react-native-toast-message';
import { messengerAPI } from '../../services/api';
import { getActiveChatId, setTotalUnread, subscribeMessengerEvents } from '../../services/messengerStore';
import { useDrafts } from '../../services/drafts';
import { useCallContext } from '../../contexts/CallContext';
import { useAfterModalClose } from '../../hooks/useAfterModalClose';
import { useTheme } from '../../theme';
import { useTabBarHeight } from '../../components/TabBar';
import { ChatAvatar } from '../../components/chat/ChatAvatar';
import { TypingDots } from '../../components/chat/TypingDots';
import { PinIcon } from '../../components/chat/PinIcon';
import { VoicePlayerBar } from '../../components/chat/VoicePlayerBar';
import { withEmoji } from '../../components/chat/Emoji';
import { formatListTime, fullName, plural } from '../../utils/chatFormat';
import NewChatModal from './NewChatModal';
import { plainText } from '../../utils/richText';
import { createLoadQueue } from '../../utils/loadQueue';
import { SAVED_STUB_ID, canReorderPinned, setPinned, withSavedStub } from '../../utils/pinnedOrder';
import { swipeActions } from '../../utils/chatRowActions';
import { PinDragCell, PinDragProvider, PinDragRow, usePinOrderSync, usePinnedDrag } from './PinnedChatsDrag';
import { reloadChatFolders, useChatFolders } from '../../services/chatFolders';
import { builtinFolderChats, currentFolderKey, customFolderChats, folderTabs } from '../../utils/chatFolders';
import ChatMenuSheet from './ChatMenuSheet';
import FolderEditSheet from './FolderEditSheet';
import FoldersSheet from './FoldersSheet';

// Запасное обновление, если Pusher недоступен: события реального времени обновляют список сразу
const FALLBACK_REFRESH_MS = 30000;
const TYPING_VISIBLE_MS = 5000;
const SEARCH_DELAY_MS = 350;

const MESSAGE_TYPE_ICONS = {
  image: 'image-outline',
  video: 'videocam-outline',
  audio: 'mic-outline',
  document: 'document-text-outline',
  archive: 'archive-outline',
  file: 'attach-outline',
  poll: 'stats-chart-outline',
};

/** Параметры экрана переписки для элемента списка или результата поиска */
export const chatRouteParams = (chat) => (chat.type === 'direct'
  ? { chatType: 'direct', chatId: chat.chat_id, staffId: chat.participant?.id, staffName: fullName(chat.participant) }
  : { chatType: chat.type, chatId: chat.chat_id, title: chat.title });

/**
 * Список чатов. archive — экран «Архив» (как в Telegram): только архивные чаты, без поиска и вкладок,
 * смахивание — «Вернуть».
 */
export default function ChatsTab({ archive: archiveMode = false }) {
  const theme = useTheme();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const tabBarHeight = useTabBarHeight();
  // В архиве нижних вкладок нет — отступ только под полоску «домой»
  const bottomPadding = archiveMode ? insets.bottom : tabBarHeight;
  const { initiateCall } = useCallContext();
  const drafts = useDrafts();
  const [chats, setChats] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [query, setQuery] = useState('');
  const [pickedFolder, setFolder] = useState('all');
  // Свои папки (общие для веба и телефонов); null — у сервера папок нет
  const { folders: customFolders, supported: foldersSupported } = useChatFolders();
  const custom = useMemo(() => customFolders ?? [], [customFolders]);
  // Открытую свою папку удалили (здесь или на другом устройстве) — «Все»
  const folder = currentFolderKey(pickedFolder, custom);
  const customFolder = typeof folder === 'number' ? custom.find((item) => item.id === folder) : undefined;
  const [foldersOpen, setFoldersOpen] = useState(false);
  // Меню чата по долгому нажатию и «Новая папка…» из него (чат уже отмечен)
  const [menuChat, setMenuChat] = useState(null);
  const [newFolderChatIds, setNewFolderChatIds] = useState(null);
  const { closeThen: closeMenuThen, onDismiss: onMenuDismiss } = useAfterModalClose();
  const [newChatVisible, setNewChatVisible] = useState(false);
  const { closeThen: closeNewChatThen, onDismiss: onNewChatDismiss } = useAfterModalClose();
  const [typing, setTyping] = useState({});
  const [search, setSearch] = useState({ loading: false, chats: [], messages: [] });
  // Список на экране — для отката действия смахивания при ошибке (как onError веба)
  const chatsRef = useRef(chats);
  chatsRef.current = chats;
  const reloadTimerRef = useRef(null);
  const openRowRef = useRef(null);
  // Порядок закреплённых: на сервер по одному запросу; пока тянут строку или он сохраняется — список не перечитывается
  const pinSync = usePinOrderSync({ setChats, reload: () => reloadSoon() });

  // Вызов во время загрузки не теряется: её ответ мог не застать изменение (закрепление в вебе, своё смахивание) —
  // после неё список загружается ещё раз
  const loadChats = useMemo(() => createLoadQueue(async () => {
    if (pinSync.deferReload()) return;
    const ticket = pinSync.ticket();
    try {
      const data = await messengerAPI.getChats();
      // Загрузка, начатая до перестановки закреплённых, могла вернуть прежний порядок — тогда перечитается
      if (pinSync.accept(ticket, data.chats || [])) setChats(data.chats || []);
      setTotalUnread(data.total_unread);
    } catch (error) {
      console.warn('[Messenger] Не удалось загрузить чаты:', error?.message ?? error);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }), [pinSync]);

  // Несколько просьб подряд — одна загрузка
  const reloadSoon = useCallback(() => {
    clearTimeout(reloadTimerRef.current);
    reloadTimerRef.current = setTimeout(loadChats, 300);
  }, [loadChats]);

  // Возврат на экран (в том числе из переписки) — свежие непрочитанные и превью
  useFocusEffect(useCallback(() => {
    loadChats();
    if (!archiveMode) reloadChatFolders();
    const timer = setInterval(loadChats, FALLBACK_REFRESH_MS);
    return () => clearInterval(timer);
  }, [loadChats, archiveMode]));

  // Новое сообщение, правка, прочтение, своё прочтение на другом устройстве, восстановление связи с Pusher —
  // обновляем список (несколько событий подряд — одна загрузка)
  useEffect(() => {
    const unsubscribe = subscribeMessengerEvents((name, data) => {
      if (name === 'chat.typing') {
        const chatId = Number(data?.chat_id);
        setTyping((current) => ({ ...current, [chatId]: { name: data?.name, until: Date.now() + TYPING_VISIBLE_MS } }));
        return;
      }
      if (name === 'chat.pinned') return;
      // Изменили свои папки — чаты те же
      if (name === 'chat.updated' && data?.folders && data?.chat_id == null) return;
      // Своё прочтение открытого чата: список перечитается при возврате на него
      if (name === 'chat.read_mine' && Number(data?.chat_id) === getActiveChatId()) return;
      // Своё сообщение (с другого устройства) — собеседник печатать не перестал
      if (name === 'message.created' && !data?.message?.self) {
        const chatId = Number(data?.chat_id);
        setTyping((current) => {
          if (!current[chatId]) return current;
          const next = { ...current };
          delete next[chatId];
          return next;
        });
      }
      clearTimeout(reloadTimerRef.current);
      reloadTimerRef.current = setTimeout(loadChats, 300);
    });
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') loadChats();
    });
    return () => {
      unsubscribe();
      appState.remove();
      clearTimeout(reloadTimerRef.current);
    };
  }, [loadChats]);

  // «печатает…» гаснет само
  useEffect(() => {
    const active = Object.values(typing);
    if (!active.length) return undefined;
    const nextExpiry = Math.min(...active.map((item) => item.until));
    const timer = setTimeout(() => {
      const now = Date.now();
      setTyping((current) => Object.fromEntries(Object.entries(current).filter(([, item]) => item.until > now)));
    }, Math.max(0, nextExpiry - Date.now()) + 50);
    return () => clearTimeout(timer);
  }, [typing]);

  // Поиск по сообщениям, группам и объектам — на сервере, с задержкой на ввод
  const trimmedQuery = query.trim();
  useEffect(() => {
    if (trimmedQuery.length < 2) {
      setSearch({ loading: false, chats: [], messages: [] });
      return undefined;
    }
    setSearch((current) => ({ ...current, loading: true }));
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const data = await messengerAPI.search(trimmedQuery);
        if (!cancelled) setSearch({ loading: false, chats: data.chats || [], messages: data.messages || [] });
      } catch (error) {
        if (!cancelled) setSearch({ loading: false, chats: [], messages: [] });
      }
    }, SEARCH_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [trimmedQuery]);

  const archivedChats = useMemo(() => chats.filter((chat) => chat.archived), [chats]);

  // «Избранное» в списке всегда, как в вебе: пока сервер его не отдаёт — заглушка под закреплёнными
  const listChats = useMemo(() => withSavedStub(chats), [chats]);

  const visibleChats = useMemo(() => {
    if (archiveMode) return listChats.filter((chat) => chat.archived);
    return typeof folder === 'number' ? customFolderChats(listChats, customFolder) : builtinFolderChats(listChats, folder);
  }, [listChats, folder, customFolder, archiveMode]);

  // Вкладки папок: встроенные, затем свои, у каждой — непрочитанные без «без звука»
  const tabs = useMemo(() => folderTabs(chats, custom), [chats, custom]);
  // Чаты для выбора в папку и счёта: без архивных и заглушки «Избранного» (как в вебе)
  const folderChoice = useMemo(() => listChats.filter((chat) => !chat.archived && chat.chat_id !== SAVED_STUB_ID), [listChats]);

  // Закреплённые переставляются долгим нажатием и перетаскиванием — только там, где видны все (как в вебе)
  const canReorder = canReorderPinned({ folder, archive: archiveMode, query: trimmedQuery, chats: visibleChats });
  const pinDrag = usePinnedDrag({
    chats: visibleChats,
    enabled: canReorder,
    sync: pinSync,
    setChats,
    onDragStart: () => openRowRef.current?.close(),
    onHold: (chatId) => setMenuChat(chatsRef.current.find((chat) => chat.chat_id === chatId) ?? null),
  });

  const localMatches = useMemo(() => {
    if (trimmedQuery.length < 1) return [];
    const needle = trimmedQuery.toLowerCase();
    return listChats.filter((chat) => {
      const extra = chat.participant ? [chat.participant.mname] : [];
      return [chat.title, ...extra].filter(Boolean).join(' ').toLowerCase().includes(needle);
    });
  }, [listChats, trimmedQuery]);

  const openChat = (params) => {
    setNewChatVisible(false);
    navigation.navigate('Chat', params);
  };

  const openSaved = async () => {
    try {
      const data = await messengerAPI.getSavedChat();
      openChat({ chatType: 'saved', chatId: data.chat_id, title: data.title });
    } catch (error) {
      Toast.show({ type: 'error', text1: 'Не удалось открыть «Избранное»', text2: 'Попробуйте ещё раз', position: 'top' });
    }
  };

  const openSearchChat = async (item) => {
    if (item.type === 'group') {
      openChat({ chatType: 'group', chatId: item.chat_id, title: item.title });
      return;
    }
    try {
      const data = await messengerAPI.openObjectChat(item.contract_id);
      openChat({ chatType: 'object', chatId: data.chat_id, title: item.title });
    } catch (error) {
      Toast.show({ type: 'error', text1: 'Не удалось открыть объект', position: 'top' });
    }
  };

  const openSearchMessage = (hit) => {
    const known = chats.find((chat) => chat.chat_id === hit.chat_id);
    const base = known ? chatRouteParams(known) : (hit.chat_type === 'direct'
      ? { chatType: 'direct', chatId: hit.chat_id, staffId: hit.peer_id, staffName: hit.chat_title }
      : { chatType: hit.chat_type, chatId: hit.chat_id, title: hit.chat_title });
    openChat({ ...base, focusMessageId: hit.message_id });
  };

  // --- Действия свайпа: прочитано, без звука, закрепить ---

  const updateChat = (chatId, patch) => setChats((current) => current.map((chat) => (chat.chat_id === chatId ? { ...chat, ...patch } : chat)));

  const runAction = async (chat, action) => {
    openRowRef.current?.close();
    Haptics.selectionAsync().catch(() => {});
    const before = chatsRef.current;
    try {
      // «Избранного» ещё нет — сервер создаёт его, действие — уже по настоящему id (как в вебе)
      if (chat.chat_id === SAVED_STUB_ID) chat = { ...chat, chat_id: (await messengerAPI.getSavedChat()).chat_id };
      if (action === 'read') {
        updateChat(chat.chat_id, { unread_count: 0, mentioned: false });
        const data = await messengerAPI.markRead(chat.chat_id, chat.last_message?.id ?? 0);
        setTotalUnread(data.total_unread);
      } else if (action === 'mute') {
        updateChat(chat.chat_id, { muted: !chat.muted });
        const data = await messengerAPI.muteChat(chat.chat_id, !chat.muted);
        setTotalUnread(data.total_unread);
      } else if (action === 'pin') {
        const value = !chat.pinned;
        setChats((current) => setPinned(current, chat.chat_id, value));
        await messengerAPI.pinChat(chat.chat_id, value);
      } else if (action === 'archive') {
        const archived = !chat.archived;
        // В архиве закрепление снимается (как на сервере)
        updateChat(chat.chat_id, archived ? { archived, pinned: false } : { archived });
        const data = await messengerAPI.archiveChat(chat.chat_id, archived);
        setTotalUnread(data.total_unread);
        if (archived) {
          Toast.show({
            type: 'info',
            text1: 'Чат в архиве',
            position: 'top',
            visibilityTime: 3500,
            onPress: () => {
              Toast.hide();
              runAction({ ...chat, archived: true }, 'archive');
            },
          });
        }
      }
    } catch (error) {
      // Пока тянут закреплённый или сохраняют порядок, список не меняется — после перечитается
      if (!pinSync.busy) setChats(before);
      Toast.show({ type: 'error', text1: 'Не получилось', text2: 'Попробуйте ещё раз', position: 'top' });
    }
    loadChats();
  };

  const s = styles(theme);

  // У «Избранного» — без «Без звука» и «В архив» (как в вебе)
  const renderActions = (chat) => {
    const actions = swipeActions(chat);
    return (
      <View style={s.actions}>
        {actions.includes('read') ? (
          <Pressable style={[s.action, { backgroundColor: '#5B6B8C' }]} onPress={() => runAction(chat, 'read')}>
            <Ionicons name="checkmark-done" size={22} color="#FFFFFF" />
            <Text style={s.actionText}>Прочитано</Text>
          </Pressable>
        ) : null}
        {actions.includes('mute') ? (
          <Pressable style={[s.action, { backgroundColor: '#8A8D94' }]} onPress={() => runAction(chat, 'mute')}>
            <Ionicons name={chat.muted ? 'volume-high' : 'volume-mute'} size={22} color="#FFFFFF" />
            <Text style={s.actionText}>{chat.muted ? 'Со звуком' : 'Без звука'}</Text>
          </Pressable>
        ) : null}
        {actions.includes('pin') ? (
          <Pressable style={[s.action, { backgroundColor: theme.accent }]} onPress={() => runAction(chat, 'pin')}>
            <PinIcon variant={chat.pinned ? 'off' : 'pin'} size={24} color="#FFFFFF" />
            <Text style={s.actionText}>{chat.pinned ? 'Открепить' : 'Закрепить'}</Text>
          </Pressable>
        ) : null}
        {actions.includes('archive') ? (
          <Pressable style={[s.action, { backgroundColor: '#6E7681' }]} onPress={() => runAction(chat, 'archive')}>
            <Ionicons name={chat.archived ? 'arrow-undo' : 'archive'} size={22} color="#FFFFFF" />
            <Text style={s.actionText}>{chat.archived ? 'Вернуть' : 'В архив'}</Text>
          </Pressable>
        ) : null}
      </View>
    );
  };

  // Строка «Архив» над списком, как в Telegram: кто там и сколько непрочитанных чатов
  const renderArchiveRow = () => {
    if (archiveMode || folder !== 'all' || !archivedChats.length) return null;
    const unreadArchived = archivedChats.filter((chat) => chat.unread_count > 0).length;
    return (
      <Pressable
        style={({ pressed }) => [s.row, pressed && { backgroundColor: theme.surfacePressed }]}
        onPress={() => navigation.navigate('ChatArchive')}
        accessibilityRole="button"
        accessibilityLabel={`Архив, чатов: ${archivedChats.length}`}
      >
        <View style={[s.archiveIcon, { backgroundColor: theme.textMuted }]}>
          <Ionicons name="archive" size={28} color="#FFFFFF" />
        </View>
        <View style={s.rowBody}>
          <View style={s.rowTop}>
            <Text style={s.name} numberOfLines={1}>Архив</Text>
          </View>
          <View style={s.rowBottom}>
            <View style={s.previewBox}>
              <Text style={s.previewText} numberOfLines={1}>{archivedChats.map((chat) => chat.title).join(', ')}</Text>
            </View>
            {unreadArchived ? (
              <View style={[s.badge, { backgroundColor: theme.textMuted }]}>
                <Text style={s.badgeText}>{unreadArchived}</Text>
              </View>
            ) : null}
          </View>
        </View>
      </Pressable>
    );
  };

  const renderPreview = (chat) => {
    const typingNow = typing[chat.chat_id];
    if (typingNow && typingNow.until > Date.now()) {
      return (
        <View style={s.preview}>
          <TypingDots color={theme.accent} />
          <Text style={[s.previewText, { color: theme.accent }]} numberOfLines={1}>
            {chat.type === 'direct' ? 'печатает…' : `${typingNow.name || 'Кто-то'} печатает…`}
          </Text>
        </View>
      );
    }

    const draft = drafts[chat.chat_id];
    if (draft) {
      return (
        <Text style={s.previewText} numberOfLines={2}>
          <Text style={{ color: theme.accent }}>Черновик: </Text>
          {plainText(draft).replace(/\s+/g, ' ')}
        </Text>
      );
    }

    const last = chat.last_message;
    if (!last) {
      return <Text style={s.previewText} numberOfLines={1}>{chat.type === 'group' ? 'Группа создана' : chat.type === 'saved' ? 'Пока пусто' : ''}</Text>;
    }

    const typeIcon = last.type !== 'text' && last.type !== 'system' ? MESSAGE_TYPE_ICONS[last.type] : null;
    const author = (chat.type === 'group' || chat.type === 'object') && last.type !== 'system'
      ? (last.self ? 'Вы' : last.from_name)
      : null;

    return (
      <View style={s.preview}>
        {/* В «Избранном» читать некому — без галочек */}
        {last.self && chat.type !== 'saved' && last.type !== 'system' ? (
          <Ionicons
            name={last.read ? 'checkmark-done' : 'checkmark'}
            size={16}
            color={last.read ? theme.accent : theme.textMuted}
            style={s.previewIcon}
          />
        ) : null}
        <Text style={s.previewText} numberOfLines={2}>
          {author ? <Text style={{ color: theme.text }}>{`${author}: `}</Text> : null}
          {typeIcon ? <Ionicons name={typeIcon} size={14} color={theme.textSecondary} /> : null}
          {typeIcon ? ' ' : ''}
          {/* Эмодзи картинками Twemoji, как в вебе (черновик и поиск — системным шрифтом); 15 — размер previewText */}
          {withEmoji(last.text, 15)}
        </Text>
      </View>
    );
  };

  const renderChat = ({ item }) => {
    const unread = item.unread_count > 0;
    const lifted = pinDrag.draggingId === item.chat_id;
    let rowRef = null;

    const row = (
      <ReanimatedSwipeable
        ref={(ref) => { rowRef = ref; }}
        friction={2}
        rightThreshold={40}
        overshootRight={false}
        renderRightActions={() => renderActions(item)}
        onSwipeableWillOpen={() => {
          if (openRowRef.current && openRowRef.current !== rowRef) openRowRef.current.close();
          openRowRef.current = rowRef;
        }}
      >
        <Pressable
          style={({ pressed }) => [s.row, pressed && { backgroundColor: theme.surfacePressed }, lifted && { backgroundColor: theme.sheet }]}
          onPress={() => {
            if (pinDrag.pressBlocked()) return;
            if (item.chat_id === SAVED_STUB_ID) openSaved();
            else openChat(chatRouteParams(item));
          }}
          // Меню чата (закреплённый, пока их можно переставлять, — удержанием без сдвига, см. onHold)
          onLongPress={item.pinned && canReorder ? undefined : () => {
            openRowRef.current?.close();
            Haptics.selectionAsync().catch(() => {});
            setMenuChat(item);
          }}
          delayLongPress={400}
          accessibilityRole="button"
          accessibilityLabel={`${item.title}${unread ? `, непрочитанных ${item.unread_count}` : ''}`}
        >
          <ChatAvatar chat={item} size={60} />
          <View style={[s.rowBody, s.chatRowBody]}>
            <View style={s.rowTop}>
              <Text style={s.name} numberOfLines={1}>{item.title}</Text>
              {item.muted ? <Ionicons name="volume-mute" size={14} color={theme.textMuted} /> : null}
              <Text style={[s.time, unread && !item.muted && { color: theme.accent }]}>
                {formatListTime(item.last_message?.created_at ?? item.activity_at)}
              </Text>
            </View>
            <View style={[s.rowBottom, s.chatRowBottom]}>
              <View style={s.previewBox}>{renderPreview(item)}</View>
              {item.mentioned ? (
                <View style={[s.badge, s.mention, s.chatMetaBadge]}>
                  <Text style={s.badgeText}>@</Text>
                </View>
              ) : null}
              {unread ? (
                <View style={[s.badge, s.chatMetaBadge, { backgroundColor: item.muted ? theme.textMuted : theme.accent }]}>
                  <Text style={s.badgeText}>{item.unread_count > 99 ? '99+' : item.unread_count}</Text>
                </View>
              ) : item.pinned ? (
                <PinIcon size={16} color={theme.textMuted} style={[s.pin, s.chatMetaBadge]} />
              ) : null}
            </View>
          </View>
        </Pressable>
      </ReanimatedSwipeable>
    );
    // Закреплённый — с перетаскиванием (включено, когда canReorder)
    return item.pinned ? <PinDragRow chatId={item.chat_id} pinDrag={pinDrag} lifted={lifted}>{row}</PinDragRow> : row;
  };

  const renderSearch = () => {
    const sections = [];
    if (localMatches.length) sections.push({ key: 'local', title: 'Чаты', data: localMatches.map((chat) => ({ kind: 'chat', chat })) });
    const serverChats = search.chats.filter((item) => item.type === 'object' || !localMatches.some((chat) => chat.chat_id === item.chat_id));
    if (serverChats.length) sections.push({ key: 'server', title: 'Группы и объекты', data: serverChats.map((item) => ({ kind: 'found', item })) });
    if (search.messages.length) sections.push({ key: 'messages', title: 'Сообщения', data: search.messages.map((hit) => ({ kind: 'message', hit })) });

    return (
      <SectionList
        sections={sections}
        keyExtractor={(row, index) => `${row.kind}-${row.chat?.chat_id ?? row.item?.chat_id ?? row.item?.contract_id ?? row.hit?.message_id}-${index}`}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: bottomPadding + 12 }}
        renderSectionHeader={({ section }) => <Text style={s.sectionTitle}>{section.title}</Text>}
        stickySectionHeadersEnabled={false}
        renderItem={({ item: row }) => {
          if (row.kind === 'chat') return renderChat({ item: row.chat });
          if (row.kind === 'found') {
            const chat = { type: row.item.type, chat_id: row.item.chat_id ?? row.item.contract_id, title: row.item.title };
            return (
              <Pressable style={({ pressed }) => [s.row, pressed && { backgroundColor: theme.surfacePressed }]} onPress={() => openSearchChat(row.item)}>
                <ChatAvatar chat={chat} size={44} />
                <View style={s.rowBody}>
                  <Text style={s.name} numberOfLines={1}>{row.item.title}</Text>
                  <Text style={s.previewText}>{row.item.type === 'object' ? 'Чат объекта' : 'Группа'}</Text>
                </View>
              </Pressable>
            );
          }
          const { hit } = row;
          return (
            <Pressable style={({ pressed }) => [s.row, pressed && { backgroundColor: theme.surfacePressed }]} onPress={() => openSearchMessage(hit)}>
              <ChatAvatar chat={{ type: hit.chat_type, chat_id: hit.chat_id, title: hit.chat_title, participant: hit.peer_id ? { id: hit.peer_id, sname: hit.chat_title.split(' ')[0], fname: hit.chat_title.split(' ')[1] } : null }} size={44} showOnline={false} />
              <View style={s.rowBody}>
                <View style={s.rowTop}>
                  <Text style={s.name} numberOfLines={1}>{hit.chat_title}</Text>
                  <Text style={s.time}>{formatListTime(hit.created_at)}</Text>
                </View>
                <Text style={s.previewText} numberOfLines={2}>
                  <Text style={{ color: theme.text }}>{`${hit.from_name}: `}</Text>
                  {hit.text}
                </Text>
              </View>
            </Pressable>
          );
        }}
        ListEmptyComponent={(
          <View style={s.empty}>
            {search.loading ? <ActivityIndicator color={theme.accent} /> : (
              <>
                <Ionicons name="search" size={48} color={theme.textMuted} />
                <Text style={s.emptyTitle}>{trimmedQuery.length < 2 ? 'Введите хотя бы 2 буквы' : 'Ничего не нашли'}</Text>
              </>
            )}
          </View>
        )}
        ListFooterComponent={search.loading && sections.length ? <ActivityIndicator style={s.searchLoader} color={theme.accent} /> : null}
      />
    );
  };

  const emptyTitle = typeof folder === 'number' ? 'В папке нет чатов' : {
    all: 'Начните первый чат',
    unread: 'Всё прочитано',
    direct: 'Личных чатов нет',
    group: 'Групп пока нет',
    object: 'Чатов объектов нет',
    'no-objects': 'Начните первый чат',
  }[folder];

  // Меню чата и окна папок — и в списке, и в архиве
  const folderSheets = (
    <>
      <ChatMenuSheet
        chat={menuChat}
        folders={foldersSupported ? custom : null}
        current={archiveMode || trimmedQuery ? undefined : customFolder}
        onClose={() => setMenuChat(null)}
        onDismiss={onMenuDismiss}
        onAction={runAction}
        onNewFolder={(chat) => closeMenuThen(() => setMenuChat(null), () => setNewFolderChatIds([chat.chat_id]))}
      />
      <FolderEditSheet
        visible={Boolean(newFolderChatIds)}
        folder={null}
        initialChatIds={newFolderChatIds}
        chats={folderChoice}
        onClose={() => setNewFolderChatIds(null)}
      />
      <FoldersSheet
        visible={foldersOpen}
        chats={folderChoice}
        onClose={() => setFoldersOpen(false)}
        onDeleted={(id) => {
          if (pickedFolder === id) setFolder('all');
        }}
      />
    </>
  );

  if (archiveMode) {
    return (
      <View style={s.container}>
        <View style={s.archiveHeader}>
          <Pressable onPress={() => navigation.goBack()} hitSlop={10} style={s.headerButton} accessibilityLabel="Назад">
            <Ionicons name="chevron-back" size={28} color={theme.accent} />
          </Pressable>
          <Text style={s.archiveTitle}>Архив</Text>
          <View style={s.headerButton} />
        </View>
        {loading ? (
          <ActivityIndicator style={s.loader} size="large" color={theme.accent} />
        ) : (
          <FlatList
            data={visibleChats}
            keyExtractor={(item) => String(item.chat_id)}
            renderItem={renderChat}
            contentContainerStyle={[visibleChats.length ? null : s.emptyContainer, { paddingBottom: bottomPadding + 12 }]}
            onScrollBeginDrag={() => openRowRef.current?.close()}
            ListEmptyComponent={(
              <View style={s.empty}>
                <Ionicons name="archive-outline" size={56} color={theme.textMuted} />
                <Text style={s.emptyTitle}>В архиве пусто</Text>
                <Text style={s.emptyText}>
                  Смахните чат влево в списке и нажмите «В архив». Чат со звуком вернётся, когда в нём напишут.
                </Text>
              </View>
            )}
            ListFooterComponent={visibleChats.length ? (
              <Text style={s.footer}>
                {`${visibleChats.length} ${plural(visibleChats.length, 'чат', 'чата', 'чатов')} в архиве`}
              </Text>
            ) : null}
          />
        )}
        {folderSheets}
      </View>
    );
  }

  return (
    <View style={s.container}>
      <View style={s.header}>
        <Text style={s.title}>Чаты</Text>
        <TouchableOpacity
          onPress={() => setNewChatVisible(true)}
          hitSlop={10}
          style={s.headerButton}
          accessibilityLabel="Новый чат или группа"
        >
          <Ionicons name="create-outline" size={25} color={theme.text} />
        </TouchableOpacity>
      </View>

      {/* Плеер голосовых, пока играет или на паузе — как в вебе в разделе «Чаты» */}
      <VoicePlayerBar variant="plain" />

      <View style={s.search}>
        <Ionicons name="search" size={18} color={theme.textMuted} />
        <TextInput
          style={s.searchInput}
          placeholder="Поиск по чатам и сообщениям"
          placeholderTextColor={theme.textMuted}
          value={query}
          onChangeText={setQuery}
          autoCorrect={false}
          returnKeyType="search"
        />
        {query ? (
          <Pressable onPress={() => setQuery('')} hitSlop={8} accessibilityLabel="Очистить поиск">
            <Ionicons name="close-circle" size={18} color={theme.textMuted} />
          </Pressable>
        ) : null}
      </View>

      {trimmedQuery ? renderSearch() : (
        <>
          <View style={s.foldersBar}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.foldersScroll} contentContainerStyle={s.folders}>
              {tabs.map((item) => {
                const active = folder === item.key;
                return (
                  <TouchableOpacity
                    key={item.key}
                    onPress={() => setFolder(item.key)}
                    style={[s.chip, active && { backgroundColor: theme.text }]}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: active }}
                  >
                    <Text style={[s.chipText, active && { color: theme.background, fontWeight: '600' }]} numberOfLines={1}>{item.label}</Text>
                    {item.unread ? (
                      <View style={[s.chipBadge, { backgroundColor: active ? theme.background : theme.textMuted }]}>
                        <Text style={[s.chipBadgeText, { color: active ? theme.text : theme.background }]}>
                          {item.unread > 99 ? '99+' : item.unread}
                        </Text>
                      </View>
                    ) : null}
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
            {foldersSupported ? (
              <TouchableOpacity
                onPress={() => setFoldersOpen(true)}
                hitSlop={8}
                style={s.foldersEdit}
                accessibilityLabel="Папки с чатами"
              >
                <Ionicons name="options-outline" size={20} color={theme.textSecondary} />
              </TouchableOpacity>
            ) : null}
          </View>

          {loading ? (
            <ActivityIndicator style={s.loader} size="large" color={theme.accent} />
          ) : (
            <PinDragProvider value={pinDrag.draggingId}>
              <FlatList
                data={visibleChats}
                keyExtractor={(item) => String(item.chat_id)}
                renderItem={renderChat}
                CellRendererComponent={PinDragCell}
                scrollEnabled={!pinDrag.draggingId}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={[visibleChats.length ? null : s.emptyContainer, { paddingBottom: bottomPadding + 12 }]}
                ListHeaderComponent={renderArchiveRow()}
                onScrollBeginDrag={() => openRowRef.current?.close()}
                refreshControl={(
                  <RefreshControl
                    refreshing={refreshing}
                    onRefresh={() => {
                      setRefreshing(true);
                      loadChats();
                    }}
                    tintColor={theme.accent}
                    colors={[theme.accent]}
                  />
                )}
                ListEmptyComponent={(
                  <View style={s.empty}>
                    <Ionicons
                      name={typeof folder === 'number' ? 'folder-open-outline' : folder === 'object' ? 'flash-outline' : folder === 'group' ? 'people-outline' : 'chatbubbles-outline'}
                      size={56}
                      color={theme.textMuted}
                    />
                    <Text style={s.emptyTitle}>{emptyTitle}</Text>
                    {folder === 'object' ? (
                      <Text style={s.emptyText}>
                        Объект появится здесь, когда его поставят вашей бригаде в табеле. Найти любой объект можно поиском по номеру.
                      </Text>
                    ) : null}
                    {folder === 'all' || folder === 'no-objects' || folder === 'direct' || folder === 'group' ? (
                      <TouchableOpacity style={s.emptyButton} onPress={() => setNewChatVisible(true)}>
                        <Text style={s.emptyButtonText}>{folder === 'group' ? 'Новая группа' : 'Новый чат'}</Text>
                      </TouchableOpacity>
                    ) : null}
                  </View>
                )}
                ListFooterComponent={visibleChats.length ? (
                  <Text style={s.footer}>
                    {`${visibleChats.length} ${plural(visibleChats.length, 'чат', 'чата', 'чатов')}`}
                  </Text>
                ) : null}
              />
            </PinDragProvider>
          )}
        </>
      )}

      <NewChatModal
        visible={newChatVisible}
        onClose={() => setNewChatVisible(false)}
        onOpenChat={(person) => openChat({ chatType: 'direct', staffId: person.id, staffName: fullName(person) })}
        onOpenSaved={openSaved}
        onGroupCreated={(group) => openChat({ chatType: 'group', chatId: group.chatId, title: group.title })}
        // Экран звонка — после закрытия окна (на iOS иначе он не появится, см. useAfterModalClose)
        onCall={(person) => closeNewChatThen(
          () => setNewChatVisible(false),
          () => initiateCall(person.id, fullName(person), person.avatar),
        )}
        onDismiss={onNewChatDismiss}
      />
      {folderSheets}
    </View>
  );
}

const styles = (theme) => StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 8,
  },
  title: { fontSize: 30, fontWeight: '700', color: theme.text, letterSpacing: 0.2 },
  archiveHeader: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingVertical: 6 },
  archiveTitle: { flex: 1, textAlign: 'center', fontSize: 18, fontWeight: '700', color: theme.text },
  archiveIcon: { width: 60, height: 60, borderRadius: 30, alignItems: 'center', justifyContent: 'center' },
  headerButton: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 16,
    paddingHorizontal: 12,
    height: 38,
    borderRadius: 12,
    backgroundColor: theme.surfaceAlt,
  },
  searchInput: { flex: 1, fontSize: 16, color: theme.text, paddingVertical: 0 },
  foldersBar: { flexDirection: 'row', alignItems: 'center' },
  // flexShrink: 0 — иначе на маленьком экране длинный список чатов сжимает строку вкладок (ScrollView по умолчанию сжимается)
  foldersScroll: { flex: 1, flexGrow: 1, flexShrink: 0 },
  folders: { gap: 8, paddingHorizontal: 16, paddingVertical: 10 },
  foldersEdit: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', marginRight: 6 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14, paddingVertical: 6, borderRadius: 16, backgroundColor: theme.surfaceAlt },
  chipText: { fontSize: 14, color: theme.textSecondary, fontWeight: '500', maxWidth: 160 },
  chipBadge: { minWidth: 18, height: 18, paddingHorizontal: 5, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  chipBadgeText: { fontSize: 11, fontWeight: '700' },
  loader: { marginTop: 48 },
  row: { flexDirection: 'row', alignItems: 'center', paddingLeft: 16, gap: 14, backgroundColor: theme.background },
  rowBody: {
    flex: 1,
    paddingVertical: 10,
    paddingRight: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.separator,
  },
  chatRowBody: { paddingVertical: 11 },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  name: { flex: 1, fontSize: 17, lineHeight: 22, fontWeight: '600', color: theme.text },
  time: { fontSize: 13, color: theme.textMuted },
  rowBottom: { flexDirection: 'row', alignItems: 'center', marginTop: 3, gap: 6, minHeight: 22 },
  chatRowBottom: { alignItems: 'flex-start', minHeight: 38 },
  previewBox: { flex: 1 },
  preview: { flexDirection: 'row', alignItems: 'flex-start' },
  previewIcon: { marginRight: 4, marginTop: 2 },
  previewText: { flexShrink: 1, fontSize: 15, lineHeight: 19, color: theme.textSecondary },
  badge: {
    minWidth: 22,
    height: 22,
    paddingHorizontal: 6,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chatMetaBadge: { marginTop: 1 },
  mention: { backgroundColor: theme.accent },
  badgeText: { color: theme.onAccent, fontSize: 12, fontWeight: '700' },
  pin: { marginLeft: 2 },
  actions: { flexDirection: 'row' },
  action: { width: 78, alignItems: 'center', justifyContent: 'center', gap: 4 },
  actionText: { color: '#FFFFFF', fontSize: 11, fontWeight: '600' },
  sectionTitle: { fontSize: 13, fontWeight: '600', color: theme.textSecondary, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 6 },
  searchLoader: { marginVertical: 16 },
  emptyContainer: { flexGrow: 1 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingTop: 70, paddingHorizontal: 32, gap: 12 },
  emptyTitle: { fontSize: 17, fontWeight: '600', color: theme.text, textAlign: 'center' },
  emptyText: { fontSize: 15, color: theme.textSecondary, textAlign: 'center' },
  emptyButton: { marginTop: 4, paddingHorizontal: 20, paddingVertical: 10, borderRadius: 20, backgroundColor: theme.accent },
  emptyButtonText: { color: theme.onAccent, fontSize: 15, fontWeight: '600' },
  footer: { textAlign: 'center', fontSize: 12, color: theme.textMuted, paddingVertical: 14, paddingHorizontal: 24 },
});
