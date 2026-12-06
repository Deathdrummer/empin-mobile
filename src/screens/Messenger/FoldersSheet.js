import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView, ScrollView } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import Toast from 'react-native-toast-message';
import { messengerAPI } from '../../services/api';
import { changeChatFolders, useChatFolders } from '../../services/chatFolders';
import { useTheme } from '../../theme';
import { Sheet } from '../../components/ui/Sheet';
import { Dialog, DialogButton } from '../../components/ui/Dialog';
import { chatsCount, customFolderChats, folderIconName, orderedFolders } from '../../utils/chatFolders';
import { movedIds } from '../../utils/pinnedOrder';
import FolderEditSheet from './FolderEditSheet';

const ROW_HEIGHT = 56;
const LONG_PRESS_MS = 280;
const SETTLE_MS = 150;
const SHIFT_MS = 200;

/**
 * «Папки с чатами» (как FoldersModal веба): свои папки — значок, название, «N чатов», корзина; порядок — долгим
 * нажатием и перетаскиванием; внизу «Создать новую папку». Касание папки — правка. chats — свои чаты без архивных
 * и заглушки «Избранного». onDeleted(id) — удалили папку (открытая в списке переключается на «Все»).
 */
export default function FoldersSheet({ visible, chats, onClose, onDeleted }) {
  const theme = useTheme();
  const s = styles(theme);
  const { folders } = useChatFolders();
  const list = useMemo(() => folders ?? [], [folders]);
  const [edit, setEdit] = useState(null);
  const [remove, setRemove] = useState(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);

  // Перетаскивание: место, откуда тащат, и сдвиг
  const order = useSharedValue([]);
  const active = useSharedValue(null);
  const from = useSharedValue(-1);
  const dy = useSharedValue(0);
  const resetPending = useRef(false);
  const idsKey = list.map((folder) => folder.id).join(',');

  useLayoutEffect(() => {
    order.value = idsKey ? idsKey.split(',').map(Number) : [];
    if (!resetPending.current) return;
    resetPending.current = false;
    from.value = -1;
    dy.value = 0;
    active.value = null;
  }, [idsKey, order, from, dy, active]);

  useEffect(() => {
    if (!visible) {
      setEdit(null);
      setRemove(null);
    }
  }, [visible]);

  const onDragStart = useCallback(() => {
    setDragging(true);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
  }, []);

  // Отпустили: новый порядок сразу на экране, затем на сервер; ошибка — прежний порядок
  const onDrop = useCallback(async (fromIndex, toIndex) => {
    setDragging(false);
    const ids = list.map((folder) => folder.id);
    const next = movedIds(ids, fromIndex, toIndex);
    if (!next) {
      from.value = -1;
      dy.value = 0;
      active.value = null;
      return;
    }
    resetPending.current = true;
    const finish = changeChatFolders(orderedFolders(list, next));
    let ok = false;
    try {
      await messengerAPI.orderFolders(next);
      ok = true;
    } catch (error) {
      Toast.show({ type: 'error', text1: 'Не удалось сохранить порядок', text2: 'Попробуйте ещё раз', position: 'top' });
    }
    finish(ok);
  }, [list, from, dy, active]);

  const confirmRemove = async () => {
    if (!remove || busy) return;
    setBusy(true);
    try {
      await messengerAPI.deleteFolder(remove.id);
      changeChatFolders(list.filter((folder) => folder.id !== remove.id))(true);
      onDeleted?.(remove.id);
      setRemove(null);
    } catch (error) {
      Toast.show({ type: 'error', text1: 'Не удалось удалить папку', text2: 'Попробуйте ещё раз', position: 'top' });
    } finally {
      setBusy(false);
    }
  };

  const drag = { order, active, from, dy, onDragStart, onDrop, count: list.length };

  return (
    <Sheet visible={visible} onClose={onClose} title="Папки с чатами">
      {/* Свой стиль: по умолчанию корень растягивается (flex: 1) и в шторке по содержимому схлопывается */}
      <GestureHandlerRootView style={s.body}>
        {folders === null ? <ActivityIndicator style={s.loader} size="large" color={theme.accent} /> : (
        <ScrollView bounces={false} scrollEnabled={!dragging}>
          <View style={[s.list, { height: list.length * ROW_HEIGHT }]}>
            {list.map((folder) => (
              <FolderRow
                key={folder.id}
                folder={folder}
                count={customFolderChats(chats, folder).length}
                drag={drag}
                theme={theme}
                s={s}
                onEdit={() => setEdit(folder)}
                onRemove={() => setRemove(folder)}
              />
            ))}
          </View>
          <Pressable
            style={({ pressed }) => [s.create, pressed && { backgroundColor: theme.surfacePressed }]}
            onPress={() => setEdit('new')}
            accessibilityRole="button"
          >
            <View style={s.iconBox}>
              <Ionicons name="add-circle-outline" size={24} color={theme.accent} />
            </View>
            <Text style={[s.createText, { color: theme.accent }]}>Создать новую папку</Text>
          </Pressable>
        </ScrollView>
        )}
      </GestureHandlerRootView>

      <FolderEditSheet
        visible={Boolean(edit)}
        folder={edit === 'new' ? null : edit}
        chats={chats}
        onClose={() => setEdit(null)}
      />

      <Dialog
        visible={Boolean(remove)}
        onClose={() => setRemove(null)}
        title={remove ? `Удалить папку «${remove.name}»?` : ''}
        buttons={(
          <>
            <DialogButton title="Отмена" onPress={() => setRemove(null)} />
            <DialogButton title="Удалить" variant="danger" loading={busy} onPress={confirmRemove} />
          </>
        )}
      />
    </Sheet>
  );
}

/** Строка папки: касание — правка, долгое нажатие — перетаскивание (место — по высоте строки) */
const FolderRow = ({ folder, count, drag, theme, s, onEdit, onRemove }) => {
  const { order, active, from, dy, onDragStart, onDrop, count: total } = drag;
  const id = folder.id;

  const gesture = useMemo(() => Gesture.Pan()
    .activateAfterLongPress(LONG_PRESS_MS)
    .onStart(() => {
      'worklet';
      const index = order.value.indexOf(id);
      if (active.value !== null || index < 0) return;
      active.value = id;
      from.value = index;
      dy.value = 0;
      scheduleOnRN(onDragStart);
    })
    .onUpdate((event) => {
      'worklet';
      if (active.value !== id) return;
      const start = from.value;
      dy.value = Math.min((total - 1 - start) * ROW_HEIGHT, Math.max(-start * ROW_HEIGHT, event.translationY));
    })
    .onEnd((_event, success) => {
      'worklet';
      if (active.value !== id) return;
      const start = from.value;
      const to = success ? Math.min(total - 1, Math.max(0, start + Math.round(dy.value / ROW_HEIGHT))) : start;
      dy.value = withTiming((to - start) * ROW_HEIGHT, { duration: SETTLE_MS }, () => {
        scheduleOnRN(onDrop, start, to);
      });
    }), [id, order, active, from, dy, onDragStart, onDrop, total]);

  const animatedStyle = useAnimatedStyle(() => {
    const start = from.value;
    const index = order.value.indexOf(id);
    if (start < 0 || index < 0) return { top: index < 0 ? 0 : index * ROW_HEIGHT, transform: [{ translateY: 0 }], zIndex: 0 };
    if (active.value === id) return { top: index * ROW_HEIGHT, transform: [{ translateY: dy.value }], zIndex: 1 };
    const to = Math.min(order.value.length - 1, Math.max(0, start + Math.round(dy.value / ROW_HEIGHT)));
    let shift = 0;
    if (start < to && index > start && index <= to) shift = -ROW_HEIGHT;
    if (start > to && index < start && index >= to) shift = ROW_HEIGHT;
    return { top: index * ROW_HEIGHT, transform: [{ translateY: withTiming(shift, { duration: SHIFT_MS }) }], zIndex: 0 };
  });

  return (
    <GestureDetector gesture={gesture}>
      <Animated.View style={[s.row, { backgroundColor: theme.sheet }, animatedStyle]}>
        <Pressable
          style={s.rowMain}
          onPress={onEdit}
          accessibilityRole="button"
          accessibilityLabel={folder.name}
        >
          <View style={s.iconBox}>
            <MaterialCommunityIcons name={folderIconName(folder.icon)} size={24} color={theme.textMuted} />
          </View>
          <View style={s.rowText}>
            <Text style={s.name} numberOfLines={1}>{folder.name}</Text>
            <Text style={s.sub}>{chatsCount(count)}</Text>
          </View>
        </Pressable>
        <Pressable onPress={onRemove} hitSlop={8} style={s.remove} accessibilityLabel={`Удалить папку «${folder.name}»`}>
          <Ionicons name="trash-outline" size={20} color={theme.textMuted} />
        </Pressable>
      </Animated.View>
    </GestureDetector>
  );
};

const styles = (theme) => StyleSheet.create({
  body: { flexShrink: 1 },
  loader: { marginVertical: 32 },
  list: { position: 'relative' },
  row: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 20,
    paddingRight: 12,
  },
  rowMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 14, alignSelf: 'stretch' },
  iconBox: { width: 26, alignItems: 'center' },
  rowText: { flex: 1 },
  name: { fontSize: 16, fontWeight: '600', color: theme.text },
  sub: { fontSize: 13, color: theme.textSecondary, marginTop: 1 },
  remove: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  create: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingLeft: 20, paddingRight: 12, height: 52 },
  createText: { fontSize: 16, fontWeight: '500' },
});
