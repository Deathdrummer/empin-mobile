import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import Toast from 'react-native-toast-message';
import { messengerAPI } from '../../services/api';
import { reloadChatFolders, setChatFolders } from '../../services/chatFolders';
import { useTheme } from '../../theme';
import { Sheet } from '../../components/ui/Sheet';
import { PinIcon } from '../../components/chat/PinIcon';
import { folderIconName, toggledChatIds } from '../../utils/chatFolders';
import { swipeActions } from '../../utils/chatRowActions';
import { SAVED_STUB_ID } from '../../utils/pinnedOrder';

/**
 * Меню чата по долгому нажатию — как меню правого клика веба (ChatRowMenu.tsx): действия смахивания, «Добавить
 * в папку» (свои папки галочками и «Новая папка…»), в открытой своей папке — «Убрать из папки».
 * folders — свои папки (null — у сервера папок нет), current — открытая своя папка.
 */
export default function ChatMenuSheet({ chat, folders, current, onClose, onAction, onNewFolder }) {
  const theme = useTheme();
  const s = styles(theme);
  const [level, setLevel] = useState('main');
  const [busy, setBusy] = useState(false);
  // Закрывается — до конца анимации виден тот же чат
  const [shown, setShown] = useState(chat);

  useEffect(() => {
    if (!chat) return;
    setShown(chat);
    setLevel('main');
  }, [chat]);
  const actions = shown ? swipeActions(shown) : [];
  const canFolder = Boolean(shown) && Array.isArray(folders) && shown.chat_id !== SAVED_STUB_ID;
  const inCurrent = Boolean(current && shown && current.chat_ids.includes(shown.chat_id));

  // Чат в папку и из неё — сразу на экране, затем на сервер; ошибка — список с сервера
  const toggle = async (folder, close) => {
    if (busy || !shown) return;
    setBusy(true);
    const chatIds = toggledChatIds(folder, shown.chat_id);
    setChatFolders({ folders: folders.map((item) => (item.id === folder.id ? { ...item, chat_ids: chatIds } : item)) });
    try {
      await messengerAPI.updateFolder(folder.id, { name: folder.name, icon: folder.icon, chatIds });
    } catch (error) {
      Toast.show({ type: 'error', text1: 'Не удалось изменить папку', text2: 'Попробуйте ещё раз', position: 'top' });
    } finally {
      setBusy(false);
      reloadChatFolders();
      if (close) onClose();
    }
  };

  const item = (key, icon, label, onPress, trailing = null) => (
    <Pressable
      key={key}
      style={({ pressed }) => [s.item, pressed && { backgroundColor: theme.surfacePressed }]}
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <View style={s.icon}>{icon}</View>
      <Text style={s.label} numberOfLines={1}>{label}</Text>
      {trailing}
    </Pressable>
  );

  const ion = (name) => <Ionicons name={name} size={22} color={theme.textSecondary} />;
  const run = (action) => () => {
    onClose();
    onAction(shown, action);
  };

  const main = shown ? [
    actions.includes('read') ? item('read', ion('checkmark-done'), 'Прочитано', run('read')) : null,
    actions.includes('pin') ? item('pin', <PinIcon variant={shown.pinned ? 'off' : 'pin'} size={22} color={theme.textSecondary} />, shown.pinned ? 'Открепить' : 'Закрепить', run('pin')) : null,
    actions.includes('mute') ? item('mute', ion(shown.muted ? 'volume-high' : 'volume-mute'), shown.muted ? 'Со звуком' : 'Без звука', run('mute')) : null,
    actions.includes('archive') ? item('archive', ion(shown.archived ? 'arrow-undo' : 'archive'), shown.archived ? 'Вернуть из архива' : 'В архив', run('archive')) : null,
    canFolder ? item(
      'add',
      <MaterialCommunityIcons name="folder-plus-outline" size={22} color={theme.textSecondary} />,
      'Добавить в папку',
      () => setLevel('folders'),
      <Ionicons name="chevron-forward" size={18} color={theme.textMuted} />,
    ) : null,
    canFolder && inCurrent ? item(
      'remove',
      <MaterialCommunityIcons name="folder-minus-outline" size={22} color={theme.textSecondary} />,
      'Убрать из папки',
      () => toggle(current, true),
    ) : null,
  ].filter(Boolean) : [];

  const folderItems = canFolder ? [
    ...folders.map((folder) => item(
      `f${folder.id}`,
      <MaterialCommunityIcons name={folderIconName(folder.icon)} size={22} color={theme.textSecondary} />,
      folder.name,
      () => toggle(folder, false),
      folder.chat_ids.includes(shown.chat_id) ? <Ionicons name="checkmark" size={22} color={theme.accent} /> : null,
    )),
    item('new', ion('add'), 'Новая папка…', () => {
      onClose();
      onNewFolder(shown);
    }),
  ] : [];

  return (
    <Sheet
      visible={Boolean(chat)}
      onClose={onClose}
      title={level === 'folders' ? 'Добавить в папку' : (shown?.title ?? '')}
    >
      <View style={s.list}>{level === 'folders' ? folderItems : main}</View>
    </Sheet>
  );
}

const styles = (theme) => StyleSheet.create({
  list: { paddingTop: 4, paddingBottom: 4 },
  item: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingLeft: 20, paddingRight: 16, height: 52 },
  icon: { width: 26, alignItems: 'center' },
  label: { flex: 1, fontSize: 16, color: theme.text },
});
