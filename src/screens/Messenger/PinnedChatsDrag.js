import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import * as Haptics from 'expo-haptics';
import Toast from 'react-native-toast-message';
import { messengerAPI } from '../../services/api';
import { useTheme } from '../../theme';
import { createPinOrderSync, dropIndex, dropOffset, movedIds, pinnedCount, reorderPinned, rowShift } from '../../utils/pinnedOrder';

/**
 * Перестановка закреплённых чатов долгим нажатием и перетаскиванием — как мышью в вебе (usePinDrag.ts).
 * Тянуть можно только внутри блока закреплённых; соседи расступаются, отпущенная строка доезжает до места.
 */

// Долгое нажатие — как на сообщении (delayLongPress 280)
const LONG_PRESS_MS = 280;
const SETTLE_MS = 150;
const SHIFT_MS = 200;
// Отпускание после перетаскивания — не нажатие на чат
const PRESS_BLOCK_MS = 400;
// Сдвиг пальца меньше — «подержали», а не тащат
const HOLD_SLOP = 8;

/**
 * Сохранение порядка (createPinOrderSync): ошибка — вернуть подтверждённый порядок и сообщить, как при ошибке
 * смахивания. После ухода с экрана (выход из аккаунта) — без сообщений и перезагрузок
 */
export function usePinOrderSync({ setChats, reload }) {
  const mounted = useRef(false);
  const latest = useRef(null);
  latest.current = { setChats, reload };
  const sync = useRef(null);
  if (!sync.current) {
    sync.current = createPinOrderSync({
      save: (chatIds) => messengerAPI.pinOrder(chatIds),
      onFailed: (confirmed) => {
        if (!mounted.current) return;
        latest.current.setChats((current) => reorderPinned(current, confirmed));
        Toast.show({ type: 'error', text1: 'Не получилось', text2: 'Попробуйте ещё раз', position: 'top' });
      },
      reload: () => {
        if (mounted.current) latest.current.reload();
      },
    });
  }
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  return sync.current;
}

/** Жест и общие для строк значения: chats — список на экране, enabled — можно ли сейчас переставлять */
/** onHold(chatId) — долгое нажатие без перетаскивания: меню чата (как у незакреплённых) */
export function usePinnedDrag({ chats, enabled, sync, setChats, onDragStart, onHold }) {
  const [draggingId, setDraggingId] = useState(null);
  // Закреплённые сверху (id) и высоты их строк — как на экране
  const order = useSharedValue([]);
  const heights = useSharedValue([]);
  // Какую строку тащат: id и место, откуда; dy — на сколько сдвинута
  const active = useSharedValue(null);
  const from = useSharedValue(-1);
  const dy = useSharedValue(0);
  // Строку сдвинули пальцем (не просто подержали)
  const moved = useSharedValue(false);
  const ids = useRef([]);
  const sizes = useRef({});
  const startOrder = useRef([]);
  const resetPending = useRef(false);
  const dragging = useRef(false);
  const pressBlockedUntil = useRef(0);
  const latest = useRef(null);
  latest.current = { setChats, onDragStart, onHold };

  const count = pinnedCount(chats);
  const idsKey = chats.slice(0, count).map((chat) => chat.chat_id).join(',');

  const measuredHeights = useCallback(() => {
    const known = ids.current.map((id) => sizes.current[id]);
    const fallback = known.find(Boolean) || 0;
    return known.map((height) => height || fallback);
  }, []);

  useLayoutEffect(() => {
    ids.current = idsKey ? idsKey.split(',').map(Number) : [];
    order.value = ids.current;
    heights.value = measuredHeights();
  }, [idsKey, order, heights, measuredHeights]);

  // Новый порядок уже в списке — строки встают на свои места без сдвигов (раньше — мигнули бы на старых)
  useLayoutEffect(() => {
    if (!resetPending.current) return;
    resetPending.current = false;
    from.value = -1;
    dy.value = 0;
    active.value = null;
  }, [chats, from, dy, active]);

  const onRowLayout = useCallback((chatId, height) => {
    if (sizes.current[chatId] === height) return;
    sizes.current[chatId] = height;
    if (ids.current.includes(chatId)) heights.value = measuredHeights();
  }, [heights, measuredHeights]);

  const onStart = useCallback((chatId) => {
    dragging.current = true;
    startOrder.current = ids.current;
    sync.startDrag();
    setDraggingId(chatId);
    latest.current.onDragStart?.();
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
  }, [sync]);

  const onEnd = useCallback((fromIndex, toIndex, heldId = null) => {
    if (!dragging.current) return;
    dragging.current = false;
    if (heldId != null) latest.current.onHold?.(heldId);
    pressBlockedUntil.current = Date.now() + PRESS_BLOCK_MS;
    const next = movedIds(startOrder.current, fromIndex, toIndex);
    setDraggingId(null);
    if (next) {
      resetPending.current = true;
      latest.current.setChats((current) => reorderPinned(current, next));
    } else {
      from.value = -1;
      dy.value = 0;
      active.value = null;
    }
    sync.endDrag(next);
  }, [sync, from, dy, active]);

  // Переставлять стало нельзя посреди жеста — отмена, порядок прежний
  useEffect(() => {
    if (!enabled) onEnd(-1, -1);
  }, [enabled, onEnd]);

  const drag = useMemo(
    () => ({ order, heights, active, from, dy, moved, onStart, onEnd, onRowLayout }),
    [order, heights, active, from, dy, moved, onStart, onEnd, onRowLayout],
  );

  return {
    drag,
    enabled,
    draggingId,
    /** Нажатие сразу после перетаскивания чат не открывает */
    pressBlocked: () => dragging.current || Date.now() < pressBlockedUntil.current,
  };
}

/** Строка закреплённого чата: жест держится всегда, включается через enabled (иначе пересоздастся смахивание) */
export function PinDragRow({ chatId, pinDrag, lifted, children }) {
  const theme = useTheme();
  const { drag, enabled } = pinDrag;
  const { order, heights, active, from, dy, moved, onStart, onEnd, onRowLayout } = drag;

  const gesture = useMemo(() => Gesture.Pan()
    .activateAfterLongPress(LONG_PRESS_MS)
    .enabled(enabled)
    .onStart(() => {
      'worklet';
      const index = order.value.indexOf(chatId);
      if (active.value !== null || index < 0) return;
      active.value = chatId;
      from.value = index;
      dy.value = 0;
      moved.value = false;
      scheduleOnRN(onStart, chatId);
    })
    .onUpdate((event) => {
      'worklet';
      if (active.value !== chatId) return;
      const start = from.value;
      const list = heights.value;
      // Только внутри блока закреплённых
      const min = dropOffset(start, 0, list);
      const max = dropOffset(start, list.length - 1, list);
      dy.value = Math.min(max, Math.max(min, event.translationY));
      if (Math.abs(event.translationY) > HOLD_SLOP) moved.value = true;
    })
    .onEnd((_event, success) => {
      'worklet';
      if (active.value !== chatId) return;
      const start = from.value;
      // Отмена (звонок, переход по уведомлению) — строка возвращается на место, порядок не меняется
      const to = success ? dropIndex(start, dy.value, heights.value) : start;
      // Подержали и отпустили, не сдвигая, — меню чата
      const held = success && !moved.value ? chatId : null;
      dy.value = withTiming(dropOffset(start, to, heights.value), { duration: SETTLE_MS }, () => {
        scheduleOnRN(onEnd, start, to, held);
      });
    }), [enabled, chatId, order, heights, active, from, dy, moved, onStart, onEnd]);

  const animatedStyle = useAnimatedStyle(() => {
    const start = from.value;
    if (start < 0) return { transform: [{ translateY: 0 }] };
    if (active.value === chatId) return { transform: [{ translateY: dy.value }] };
    const index = order.value.indexOf(chatId);
    if (index < 0) return { transform: [{ translateY: 0 }] };
    const shift = rowShift(index, start, dropIndex(start, dy.value, heights.value), heights.value);
    return { transform: [{ translateY: withTiming(shift, { duration: SHIFT_MS }) }] };
  });

  // Поднятая строка — с тенью, как всплывающие окна приложения (у Android тень только у непрозрачного)
  const liftedStyle = lifted ? [styles.lifted, { backgroundColor: theme.sheet, shadowOpacity: theme.dark ? 0.5 : 0.18 }] : null;
  return (
    <GestureDetector gesture={gesture}>
      <Animated.View
        style={[animatedStyle, liftedStyle]}
        onLayout={(event) => onRowLayout(chatId, event.nativeEvent.layout.height)}
      >
        {children}
      </Animated.View>
    </GestureDetector>
  );
}

const DraggingContext = createContext(null);

/** Над списком: какой чат сейчас тащат (для ячейки FlatList) */
export const PinDragProvider = DraggingContext.Provider;

/**
 * Ячейка списка: перетаскиваемая строка — над соседними (соседние ячейки рисуются поверх более ранних).
 * Как ChatCell в ChatScreen: Android — elevation, а не zIndex (zIndex с removeClippedSubviews приводил к падениям)
 */
export const PinDragCell = ({ item, style, onLayout, onFocusCapture, children }) => {
  const draggingId = useContext(DraggingContext);
  const lifted = draggingId != null && item?.chat_id === draggingId;
  return (
    <View style={lifted ? [style, styles.cellAbove] : style} onLayout={onLayout} onFocusCapture={onFocusCapture}>
      {children}
    </View>
  );
};

const styles = StyleSheet.create({
  cellAbove: Platform.select({ android: { elevation: 1 }, default: { zIndex: 1 } }),
  lifted: {
    elevation: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowRadius: 16,
  },
});
