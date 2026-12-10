import React, { useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useKeyboardState } from 'react-native-keyboard-controller';
import { CommonActions, StackActions } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { getMediaSpeed, setMediaSpeed, useMediaSpeed } from '../../services/mediaSpeeds';
import { navigationRef } from '../../services/navigationRef';
import {
  canStepVoice,
  getVoiceState,
  seekVoice,
  stepVoice,
  stopVoice,
  subscribeVoice,
  toggleVoice,
  useVoicePlayer,
} from '../../services/voicePlayer';
import { useTheme, useThemedStyles } from '../../theme';
import { formatDuration } from '../../utils/chatFormat';
import { nextSpeed, seekShare, speedLabel, whenLabel } from '../../utils/voicePlayback';
import { getMeasuredTabBarHeight } from '../TabBar';
import { GlassView } from '../ui/GlassView';
import { useSmoothProgress } from './VoiceMessage';

/**
 * Переход к голосовому в его чате: чат уже открыт где-то в стеке — возврат к нему с переходом к сообщению
 * (как «Показать в чате»), иначе — чат открывается на этом сообщении.
 */
const openVoiceMessage = (track) => {
  if (!navigationRef.isReady()) return;
  const routes = navigationRef.getRootState()?.routes ?? [];
  const index = routes.findLastIndex((route) => route.name === 'Chat' && Number(route.params?.chatId) === Number(track.chatId));
  const focus = { focusMessageId: track.messageId, focusAt: Date.now() };
  if (index === -1) {
    navigationRef.dispatch(StackActions.push('Chat', {
      chatId: track.chatId,
      chatType: track.chatType || 'direct',
      title: track.chatTitle,
      ...focus,
    }));
    return;
  }
  const above = routes.length - 1 - index;
  if (above > 0) navigationRef.dispatch(StackActions.pop(above));
  navigationRef.dispatch({ ...CommonActions.setParams(focus), source: routes[index].key });
};

const IconButton = ({ icon, size = 20, color, onPress, label, disabled = false }) => (
  <Pressable
    onPress={onPress}
    disabled={disabled}
    hitSlop={4}
    style={[styles.iconButton, disabled && styles.disabled]}
    accessibilityRole="button"
    accessibilityLabel={label}
    accessibilityState={{ disabled }}
  >
    <Ionicons name={icon} size={size} color={color} />
  </Pressable>
);

/** Тонкая линия прогресса по низу полоски: касание и протяжка — перемотка */
const ProgressLine = ({ share, playing, duration, trackColor, fillColor }) => {
  const [width, setWidth] = useState(0);
  const [scrub, setScrub] = useState(null);
  const latest = useRef({});
  latest.current = { width, duration };
  const fillStyle = useSmoothProgress(scrub ?? share, playing && scrub === null);

  const gesture = useMemo(() => {
    const shareAt = (x) => seekShare(x, latest.current.width);
    const seekAt = (x) => {
      if (latest.current.duration) seekVoice(shareAt(x) * latest.current.duration);
    };
    const tap = Gesture.Tap().runOnJS(true).maxDistance(10).onEnd((event, success) => {
      if (success) seekAt(event.x);
    });
    const pan = Gesture.Pan()
      .runOnJS(true)
      .activeOffsetX([-6, 6])
      .failOffsetY([-10, 10])
      .onStart((event) => setScrub(shareAt(event.x)))
      .onUpdate((event) => setScrub(shareAt(event.x)))
      .onEnd((event) => seekAt(event.x))
      .onFinalize(() => setScrub(null));
    return Gesture.Exclusive(pan, tap);
  }, []);

  return (
    <GestureDetector gesture={gesture}>
      <View
        style={styles.progressArea}
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Перемотка"
      >
        <View style={[styles.progressTrack, { backgroundColor: trackColor }]}>
          <Animated.View style={[styles.progressFill, { backgroundColor: fillColor }, fillStyle]} />
        </View>
      </View>
    </GestureDetector>
  );
};

/**
 * Полоска плеера голосовых, как в вебе (PlayerBar): ⏮ ⏯ ⏭, «Автор когда» (касание — к сообщению), время,
 * скорость, «✕» (стоп, полоска уходит), тонкая линия прогресса с перемоткой. Видна, пока в общем плеере есть
 * голосовое, в том числе на паузе.
 * variant: 'glass' — под шапкой чата (как закреплённое), 'plain' — под шапкой списка чатов,
 * 'floating' — поверх остальных экранов (VoicePlayerOverlay).
 * onOpen(track) — свой переход к сообщению (вернуть true), например в уже открытом чате.
 */
export const VoicePlayerBar = ({ variant = 'glass', onOpen }) => {
  const theme = useTheme();
  const s = useThemedStyles(makeStyles);
  const player = useVoicePlayer();
  const speed = useMediaSpeed('voice');
  const { track, playing } = player;
  if (!track) return null;

  const duration = player.loaded || track.duration || 0;
  const open = () => {
    if (onOpen?.(track)) return;
    openVoiceMessage(track);
  };

  const content = (
    <>
      <View style={s.row}>
        {/* Без соседнего голосового ⏮/⏭ неактивны (как в вебе) */}
        <IconButton
          icon="play-skip-back"
          size={18}
          color={theme.textSecondary}
          onPress={() => stepVoice(-1)}
          disabled={!canStepVoice(-1)}
          label="Предыдущее голосовое"
        />
        <IconButton
          icon={playing ? 'pause' : 'play'}
          size={22}
          color={theme.accent}
          onPress={() => toggleVoice(getVoiceState().track)}
          label={playing ? 'Пауза' : 'Воспроизвести'}
        />
        <IconButton
          icon="play-skip-forward"
          size={18}
          color={theme.textSecondary}
          onPress={() => stepVoice(1)}
          disabled={!canStepVoice(1)}
          label="Следующее голосовое"
        />
        <Pressable onPress={open} style={s.caption} accessibilityRole="button" accessibilityLabel={`${track.author} ${whenLabel(track.createdAt)}`}>
          <Text style={s.captionText} numberOfLines={1}>
            <Text style={s.author}>{track.author}</Text>
            {` ${whenLabel(track.createdAt)}`}
          </Text>
        </Pressable>
        <Text style={s.time}>{formatDuration(player.position)}</Text>
        <Pressable
          onPress={() => {
            Haptics.selectionAsync().catch(() => {});
            setMediaSpeed('voice', nextSpeed(getMediaSpeed('voice')));
          }}
          hitSlop={6}
          style={s.speed}
          accessibilityRole="button"
          accessibilityLabel={`Скорость ${speedLabel(speed)}`}
        >
          <Text style={s.speedText}>{speedLabel(speed)}</Text>
        </Pressable>
        <IconButton icon="close" size={20} color={theme.textSecondary} onPress={stopVoice} label="Закрыть плеер" />
      </View>
      {duration > 0 ? (
        <ProgressLine
          key={track.key}
          share={Math.min(1, player.position / duration)}
          playing={playing}
          duration={duration}
          trackColor={theme.separator}
          fillColor={theme.accent}
        />
      ) : <View style={styles.progressArea} />}
    </>
  );

  if (variant === 'plain') {
    return (
      <Animated.View entering={FadeIn.duration(180)} exiting={FadeOut.duration(150)} style={s.plain}>
        {content}
      </Animated.View>
    );
  }
  return (
    <Animated.View
      entering={FadeIn.duration(180)}
      exiting={FadeOut.duration(150)}
      style={variant === 'floating' ? s.floating : s.glassWrap}
    >
      <GlassView lite style={s.glass}>{content}</GlassView>
    </Animated.View>
  );
};

// Экраны со своей полоской (переписка и список чатов): поверх них компактная не нужна
const INLINE_ROUTES = new Set(['Chat', 'Chats']);
const TAB_ROUTES = new Set(['Timesheet', 'Chats', 'Calls', 'Profile']);
// Панель вкладок ещё не замерена: высота системной панели
const FALLBACK_TAB_BAR = Platform.OS === 'ios' ? 49 : 80;

const subscribeRoute = (listener) => {
  const offState = navigationRef.addListener('state', listener);
  const offReady = navigationRef.addListener('ready', listener);
  return () => {
    offState?.();
    offReady?.();
  };
};
const currentRouteName = () => (navigationRef.isReady() ? navigationRef.getCurrentRoute()?.name ?? null : null);

// Здесь — только появление и уход трека (время обновляет сама полоска)
const hasTrack = () => Boolean(getVoiceState().track);

/**
 * Полоска плеера поверх остальных экранов приложения (как мини-плеер веба вне «Чатов»): над панелью
 * вкладок или над нижним краем экрана. Пока открыта клавиатура — не мешает полю ввода.
 */
export const VoicePlayerOverlay = () => {
  const insets = useSafeAreaInsets();
  const route = useSyncExternalStore(subscribeRoute, currentRouteName);
  const visibleTrack = useSyncExternalStore(subscribeVoice, hasTrack);
  const keyboardVisible = useKeyboardState((state) => state.isVisible);
  if (!visibleTrack || keyboardVisible || !route || INLINE_ROUTES.has(route)) return null;

  // Android: панель вкладок — над системной панелью навигации (её отступ — снаружи замера);
  // iOS: замер панели уже включает нижнюю безопасную зону
  const tabBar = getMeasuredTabBarHeight();
  const tabBarTop = Platform.OS === 'android'
    ? (tabBar || FALLBACK_TAB_BAR) + insets.bottom
    : tabBar || FALLBACK_TAB_BAR + insets.bottom;
  const bottom = (TAB_ROUTES.has(route) ? tabBarTop : Math.max(insets.bottom, 12)) + 8;
  return (
    <View pointerEvents="box-none" style={[styles.overlay, { bottom }]}>
      <VoicePlayerBar variant="floating" />
    </View>
  );
};

const styles = StyleSheet.create({
  iconButton: { width: 34, height: 40, alignItems: 'center', justifyContent: 'center' },
  // Как неактивная кнопка диалога (Dialog)
  disabled: { opacity: 0.4 },
  progressArea: { height: 8, justifyContent: 'center', paddingHorizontal: 14 },
  progressTrack: { height: 2, borderRadius: 1, overflow: 'hidden' },
  progressFill: { height: 2 },
  overlay: { position: 'absolute', left: 0, right: 0 },
});

const makeStyles = (theme) => StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', paddingLeft: 6, paddingRight: 4, paddingTop: 2 },
  caption: { flex: 1, marginLeft: 6, height: 40, justifyContent: 'center' },
  captionText: { fontSize: 13, color: theme.textSecondary },
  author: { fontWeight: '600', color: theme.text },
  time: { fontSize: 12, color: theme.textSecondary, fontVariant: ['tabular-nums'], marginHorizontal: 6 },
  // Постоянная ширина под «1,25×»
  speed: {
    width: 42,
    height: 20,
    borderRadius: 6,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: theme.textSecondary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  speedText: { fontSize: 11, fontWeight: '700', color: theme.textSecondary },
  // Как карточка закреплённого сообщения под шапкой чата
  glassWrap: { marginHorizontal: 10, marginTop: 8 },
  glass: { borderRadius: 18 },
  // Как строка поиска списка чатов
  plain: { marginHorizontal: 16, marginBottom: 8, borderRadius: 12, backgroundColor: theme.surfaceAlt },
  // Поверх экрана: тень как у кнопки «вниз» в переписке
  floating: {
    marginHorizontal: 10,
    borderRadius: 18,
    shadowColor: '#000000',
    shadowOpacity: 0.15,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 3,
    // Android рисует тень по фону
    ...Platform.select({ android: { backgroundColor: theme.glass } }),
  },
});
