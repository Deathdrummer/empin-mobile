import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, FlatList, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import Animated, { Easing, SlideInRight, SlideOutRight } from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import Toast from 'react-native-toast-message';
import { messengerAPI } from '../../services/api';
import { subscribeMessengerEvents } from '../../services/messengerStore';
import { RESYNC_EVENT } from '../../services/pusherResync';
import { useTheme, useThemedStyles, withAlpha } from '../../theme';
import { getUserFacingError } from '../../utils/userFacingError';
import {
  PINNED_LIMIT,
  buildPinnedRows,
  knownAfterEvent,
  knownWithReactions,
  loadPinnedIds,
  pickMessage,
  pinnedIdsAfterResync,
  pinnedIdsToLoad,
  pinnedInOrder,
  pinnedListTitle,
  unpinAllLabel,
  unpinConfirmTitle,
} from '../../utils/pinnedMessages';
import { HIGHLIGHT_MS, SCROLL_RETRY_MS, highlightOf, scrollRetry } from '../../utils/messageJump';
import { ChatBackground } from '../../components/chat/ChatBackground';
import { MessageBubble } from '../../components/chat/MessageBubble';
import { GlassView } from '../../components/ui/GlassView';
import { Dialog, DialogButton } from '../../components/ui/Dialog';

// Вид выезжает справа поверх чата (как в вебе); активное подсвечивается, когда он доехал
const SLIDE_MS = 280;
const SLIDE_IN = SlideInRight.duration(SLIDE_MS).easing(Easing.out(Easing.cubic));
const SLIDE_OUT = SlideOutRight.duration(220);
const LIST_GAP = 18;
// Как у ChatScreen: на Android без панели навигации низ экрана — зона жеста «домой»
const ANDROID_GESTURE_GAP = 16;

// Сообщение, у которого рассыпается снятая мной реакция: его ячейка поверх соседних (как ChatCell в ChatScreen)
const DustMessageContext = createContext(null);
const PinnedCell = ({ item, style, onLayout, onFocusCapture, children }) => {
  const dustMessageId = useContext(DustMessageContext);
  const lifted = dustMessageId != null && item?.type === 'message' && item.message.id === dustMessageId;
  return (
    <View style={lifted ? [style, cellAbove] : style} onLayout={onLayout} onFocusCapture={onFocusCapture}>
      {children}
    </View>
  );
};
const cellAbove = Platform.select({ android: { elevation: 1 }, default: { zIndex: 1 } });

/**
 * Вид «N закреплённых сообщений» поверх чата вместе с шапкой (как в вебе, PinnedList.tsx): те же пузыри по времени
 * сообщения, касание — к сообщению в чате, активное (с полоски) подсвечено; внизу — «Открепить все».
 *
 * Закреплённые — pinned (сведения о чате, обновляются по chat.pinned); сами сообщения по одному запросу «вокруг id»
 * (отдельного «по id» в API нет, как в вебе). Сообщение из ленты чата берётся из неё — с её реакциями и голосами.
 * Меню, реакции, медиа и открепление — у экрана чата (onLongPress и др.).
 */
export default function PinnedMessagesView({
  chatId,
  chatType,
  pinned,
  activeId,
  feedMessages,
  me,
  isMine,
  statusOf,
  menuMessageId,
  // Снятая мной последняя такая реакция (рассыпается, как в ленте)
  dust,
  // Мои реакции на закреплённом не из ленты: { id, reactions } — сразу и по ответу сервера
  ownReactions,
  // Сообщение с сервера (событие, загрузка): пока летит мой запрос реакции, мои намерения поверх — как в ленте
  keepReactions,
  // Сюда — загруженные сообщения: реакции на закреплённом не из ленты экран чата считает от них
  loadedRef,
  onOpen,
  onLongPress,
  onReactionPress,
  onOpenMedia,
  onOpenDocument,
  onVote,
  onUnpinAll,
  onClose,
}) {
  const theme = useTheme();
  const s = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const ids = useMemo(() => pinned.map((item) => Number(item.id)), [pinned]);
  const idsKey = ids.join(',');
  const count = ids.length;

  // Загруженные сообщения: { [id]: сообщение | null (на сервере его нет) }
  const [known, setKnown] = useState({});
  const knownRef = useRef(known);
  knownRef.current = known;
  if (loadedRef) loadedRef.current = known;
  const keepRef = useRef(keepReactions);
  keepRef.current = keepReactions;
  const keep = useCallback((message) => (message && keepRef.current ? keepRef.current(message) : message), []);
  const staleRef = useRef(new Set());
  const loadingRef = useRef(new Set());
  const [reload, setReload] = useState(0);
  const [error, setError] = useState(null);
  const [ready, setReady] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    if (loadedRef) loadedRef.current = knownRef.current;
    return () => {
      mountedRef.current = false;
      if (loadedRef) loadedRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Новые закреплённые и изменённые — по одному запросу на сообщение; уже загруженные заново не запрашиваются
  useEffect(() => {
    const targets = pinnedIdsToLoad(ids, knownRef.current, staleRef.current, loadingRef.current);
    if (!targets.length) return;
    setError(null);
    const batch = { failed: false };
    loadPinnedIds(targets, {
      loading: loadingRef.current,
      stale: staleRef.current,
      load: (id) => messengerAPI.getMessagesPage(chatId, { limit: 2, aroundId: id }),
      onLoaded: (id, page) => {
        if (mountedRef.current) setKnown((current) => ({ ...current, [id]: keep(pickMessage(page, id)) }));
      },
      onError: (loadError) => {
        if (mountedRef.current && !batch.failed) {
          batch.failed = true;
          setError(loadError);
        }
      },
      // Пока грузилось, пришла правка или связь восстановилась — загрузить ещё раз (ответ мог её не застать)
      again: () => {
        if (mountedRef.current) setReload((value) => value + 1);
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId, idsKey, reload]);

  // Лента показывается, когда загрузились все (как в вебе); дальше новые добавляются по мере загрузки
  const allKnown = ids.every((id) => known[id] !== undefined);
  useEffect(() => {
    if (allKnown) setReady(true);
  }, [allKnown]);
  // Список уже на экране, а новое закреплённое не загрузилось — короткое уведомление; до показа — текст и «Повторить»
  useEffect(() => {
    if (error && ready) {
      Toast.show({ type: 'error', text1: 'Не удалось загрузить закреплённые', text2: getUserFacingError(error, 'Попробуйте ещё раз.'), position: 'top' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error]);

  // Правка, реакции, удаление закреплённого с других устройств и у других участников;
  // после восстановления связи — загруженные заново (события за обрыв потеряны)
  useEffect(() => subscribeMessengerEvents((name, data) => {
    if (name === RESYNC_EVENT) {
      const stale = pinnedIdsAfterResync(knownRef.current, loadingRef.current);
      if (!stale.length) return;
      stale.forEach((id) => staleRef.current.add(id));
      setReload((value) => value + 1);
      return;
    }
    if (Number(data?.chat_id) !== Number(chatId)) return;
    // Загружаемое сейчас — заново, когда загрузится: событие могло прийти раньше ответа
    const { refresh } = knownAfterEvent(knownRef.current, name, data, { busy: loadingRef.current });
    setKnown((current) => knownAfterEvent(current, name, data, { keep }).known);
    if (refresh != null) {
      staleRef.current.add(refresh);
      setReload((value) => value + 1);
    }
  }), [chatId, keep]);

  // Своя реакция на сообщении не из ленты — сразу, как в ленте (событие сервера придёт позже)
  useEffect(() => {
    if (ownReactions) setKnown((current) => knownWithReactions(current, Number(ownReactions.id), ownReactions.reactions));
  }, [ownReactions]);

  const feedById = useMemo(
    () => new Map((feedMessages || []).filter((message) => typeof message.id === 'number').map((message) => [message.id, message])),
    [feedMessages],
  );
  const rows = useMemo(() => {
    const messages = ids
      .map((id) => feedById.get(id) ?? known[id])
      .filter(Boolean)
      .map((message) => (message.pinned ? message : { ...message, pinned: true }));
    return buildPinnedRows(pinnedInOrder(messages, ids), { isMine, statusOf });
  }, [ids, feedById, known, isMine, statusOf]);

  // --- Прокрутка и подсветка активного ---

  const listRef = useRef(null);
  const scrollRequestRef = useRef(null);
  const scrollToRow = useCallback((params) => {
    scrollRequestRef.current = { params, attempts: 0 };
    listRef.current?.scrollToIndex(params);
  }, []);

  const [highlight, setHighlight] = useState(null);
  useEffect(() => {
    if (!highlight) return undefined;
    const timer = setTimeout(() => setHighlight(null), HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  }, [highlight]);

  // Подсветка активного — после выезда вида, не во время, и когда лента уже есть (как в вебе)
  const [arrived, setArrived] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setArrived(true), SLIDE_MS);
    return () => clearTimeout(timer);
  }, []);
  const focusedRef = useRef(false);
  useEffect(() => {
    if (!arrived || !ready || focusedRef.current) return;
    focusedRef.current = true;
    const id = Number(activeId);
    const index = rows.findIndex((row) => row.type === 'message' && row.message.id === id);
    if (index === -1) return;
    setHighlight(highlightOf(id));
    requestAnimationFrame(() => scrollToRow({ index, viewPosition: 0.5, animated: false }));
  }, [arrived, ready, rows, activeId, scrollToRow]);

  // «Назад» на Android закрывает вид, а не чат — только пока чат на экране (поверх мог открыться другой)
  const navigation = useNavigation();
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!navigation.isFocused()) return false;
      onClose();
      return true;
    });
    return () => subscription.remove();
  }, [onClose, navigation]);

  // --- «Открепить все» ---

  // Сколько было при нажатии: заголовок окна не меняется, пока открепляются по одному
  const [confirmCount, setConfirmCount] = useState(null);
  const lastConfirmCount = useRef(count);
  if (confirmCount != null) lastConfirmCount.current = confirmCount;
  const [busy, setBusy] = useState(false);
  const unpinAll = async () => {
    setBusy(true);
    await onUnpinAll(ids);
    if (!mountedRef.current) return;
    setBusy(false);
    setConfirmCount(null);
  };

  const openRow = useCallback((message) => onOpen(message.id), [onOpen]);

  const renderItem = useCallback(({ item: row }) => {
    if (row.type === 'date') {
      return (
        <View style={s.dateRow}>
          <Text style={s.dateChip}>{row.label}</Text>
        </View>
      );
    }
    return (
      <MessageBubble
        message={row.message}
        isMine={row.mine}
        status={row.status}
        isFirstInGroup={row.isFirstInGroup}
        isLastInGroup={row.isLastInGroup}
        myStaffId={me.staffId}
        chatType={chatType}
        highlighted={highlight?.id === row.message.id ? highlight.at : 0}
        dust={dust?.messageId === row.message.id ? dust : null}
        theme={theme}
        onLongPress={(message, measure) => onLongPress(row, measure)}
        onReactionPress={onReactionPress}
        onOpenMedia={onOpenMedia}
        onOpenDocument={onOpenDocument}
        onQuotePress={onOpen}
        onVote={onVote}
        onOpen={openRow}
        hidden={menuMessageId === row.message.id}
      />
    );
  }, [s, me.staffId, chatType, highlight, dust, theme, onLongPress, onReactionPress, onOpenMedia, onOpenDocument, onOpen, onVote, openRow, menuMessageId]);

  const [headerHeight, setHeaderHeight] = useState(insets.top + 64);
  const [bottomHeight, setBottomHeight] = useState(70);
  const bottomGap = Platform.OS === 'android' ? Math.max(insets.bottom, ANDROID_GESTURE_GAP) : insets.bottom;
  const fadeColor = withAlpha(theme.chatBackground, 0.85);
  const fadeClear = withAlpha(theme.chatBackground, 0);
  const failed = !ready && error;

  return (
    <Animated.View entering={SLIDE_IN} exiting={SLIDE_OUT} style={s.container}>
      <ChatBackground />

      {ready ? (
        <DustMessageContext.Provider value={dust?.messageId ?? null}>
        <FlatList
          ref={listRef}
          data={rows}
          inverted
          keyExtractor={(row) => row.key}
          renderItem={renderItem}
          CellRendererComponent={PinnedCell}
          // Закреплённых не больше 10, с плашками дат — все строки сразу: прокрутка к активному без промаха
          initialNumToRender={PINNED_LIMIT * 2 + 2}
          contentContainerStyle={{ paddingTop: bottomHeight + LIST_GAP, paddingBottom: headerHeight + 8 }}
          onScrollToIndexFailed={(failure) => {
            listRef.current?.scrollToOffset({ offset: failure.averageItemLength * failure.index, animated: false });
            const { retry, request } = scrollRetry(scrollRequestRef.current, failure.index);
            scrollRequestRef.current = request;
            if (retry) setTimeout(() => listRef.current?.scrollToIndex(request.params), SCROLL_RETRY_MS);
          }}
        />
        </DustMessageContext.Provider>
      ) : null}

      {!ready && !error ? <ActivityIndicator style={[s.loader, { marginTop: headerHeight + 40 }]} size="large" color={theme.accent} /> : null}

      {/* Поверх ленты, а не внутри: перевёрнутая лента перевернула бы и текст */}
      {failed || (ready && !rows.length) ? (
        <View pointerEvents="box-none" style={[s.empty, { paddingTop: headerHeight, paddingBottom: bottomHeight }]}>
          <Text style={s.emptyText}>{failed ? getUserFacingError(error, 'Попробуйте ещё раз.') : 'Нет закреплённых сообщений'}</Text>
          {failed ? (
            <Pressable onPress={() => setReload((value) => value + 1)} style={s.retry}>
              <Text style={s.retryText}>Повторить</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      <View
        style={[s.bottomBar, { paddingBottom: bottomGap + 6 }]}
        pointerEvents="box-none"
        onLayout={(event) => setBottomHeight(event.nativeEvent.layout.height)}
      >
        <LinearGradient pointerEvents="none" colors={[fadeClear, fadeColor]} style={s.bottomFade} />
        <GlassView lite style={s.glassCard}>
          <Pressable
            onPress={() => setConfirmCount(count)}
            style={({ pressed }) => [s.unpinButton, pressed && { backgroundColor: theme.fill }]}
            accessibilityRole="button"
          >
            <Text style={s.unpinText} numberOfLines={1}>{unpinAllLabel(count)}</Text>
          </Pressable>
        </GlassView>
      </View>

      {/* Шапка — как у чата: стеклянные кнопка «назад» и капсула заголовка */}
      <View
        pointerEvents="box-none"
        style={[s.headerBar, { paddingTop: insets.top + 6 }]}
        onLayout={(event) => setHeaderHeight(event.nativeEvent.layout.height)}
      >
        <LinearGradient pointerEvents="none" colors={[fadeColor, fadeClear]} style={StyleSheet.absoluteFill} />
        <View style={s.header} pointerEvents="box-none">
          <GlassView lite style={s.glassCircle}>
            <Pressable onPress={onClose} hitSlop={8} style={s.glassButton} accessibilityLabel="Назад к чату">
              <Ionicons name="chevron-back" size={29} color={theme.text} style={s.backIcon} />
            </Pressable>
          </GlassView>
          <GlassView lite style={[s.glassCapsule, s.titleCapsule]}>
            <Text style={s.title} numberOfLines={1}>{pinnedListTitle(count)}</Text>
          </GlassView>
        </View>
      </View>

      <Dialog
        visible={confirmCount != null}
        onClose={() => !busy && setConfirmCount(null)}
        title={unpinConfirmTitle(lastConfirmCount.current)}
        buttons={(
          <>
            <DialogButton title="Отмена" onPress={() => setConfirmCount(null)} disabled={busy} />
            <DialogButton title="Открепить" variant="primary" onPress={unpinAll} loading={busy} />
          </>
        )}
      />
    </Animated.View>
  );
}

const makeStyles = (theme) => StyleSheet.create({
  container: { ...StyleSheet.absoluteFillObject, backgroundColor: theme.chatBackground },
  loader: { alignSelf: 'center' },
  // Плашки дат и пустой вид — как в ленте чата
  dateRow: { alignItems: 'center', marginVertical: 8, paddingHorizontal: 24 },
  dateChip: {
    fontSize: 13,
    fontWeight: '500',
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: theme.dateChip,
    color: theme.dateChipText,
  },
  empty: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32, gap: 12 },
  emptyText: {
    fontSize: 14,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 14,
    overflow: 'hidden',
    textAlign: 'center',
    backgroundColor: theme.dateChip,
    color: theme.dateChipText,
  },
  // «Повторить» — как в медиа чата
  retry: { paddingHorizontal: 18, paddingVertical: 8, borderRadius: 16, backgroundColor: theme.accentSoft },
  retryText: { fontSize: 15, fontWeight: '600', color: theme.accentText },
  // Шапка и низ — как у ChatScreen (headerBar, glassCircle, glassCapsule, glassCard, composerFade)
  headerBar: { position: 'absolute', top: 0, left: 0, right: 0, paddingBottom: 10 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10 },
  glassCircle: { width: 50, height: 50, borderRadius: 25 },
  glassButton: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  backIcon: { marginLeft: -2 },
  glassCapsule: { height: 50, borderRadius: 25, flexDirection: 'row', alignItems: 'center' },
  titleCapsule: { flex: 1, paddingHorizontal: 16 },
  title: { flex: 1, fontSize: 16, fontWeight: '600', color: theme.text },
  bottomBar: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  bottomFade: { position: 'absolute', left: 0, right: 0, top: -28, bottom: 0 },
  glassCard: { marginHorizontal: 10, marginTop: 8, borderRadius: 18 },
  unpinButton: { paddingHorizontal: 20, paddingVertical: 14, alignItems: 'center' },
  unpinText: { fontSize: 15, fontWeight: '600', color: theme.accent },
});
