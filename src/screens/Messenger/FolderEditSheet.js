import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import Toast from 'react-native-toast-message';
import { messengerAPI } from '../../services/api';
import { reloadChatFolders } from '../../services/chatFolders';
import { useTheme } from '../../theme';
import { ChatAvatar } from '../../components/chat/ChatAvatar';
import { FOLDER_ICONS, FOLDER_NAME_MAX, chatsCount, folderDraftDirty } from '../../utils/chatFolders';

/**
 * Новая папка или правка своей (как FolderEditModal веба): название до 40 символов, значок из набора, чаты галочками
 * с поиском. chats — свои чаты без архивных и заглушки «Избранного». initialChatIds — «Новая папка…» из меню чата:
 * этот чат уже отмечен.
 */
export default function FolderEditSheet({ visible, folder, initialChatIds, chats, onClose, onSaved }) {
  const theme = useTheme();
  const s = styles(theme);
  const [initial, setInitial] = useState(null);
  const [draft, setDraft] = useState(null);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);

  // Снимок исходного — при каждом открытии
  useEffect(() => {
    if (!visible) return;
    const start = {
      name: folder?.name ?? '',
      icon: folder?.icon ?? 'folder',
      chat_ids: folder?.chat_ids ?? initialChatIds ?? [],
    };
    setInitial(start);
    setDraft(start);
    setQuery('');
    setBusy(false);
  }, [visible, folder, initialChatIds]);

  const picked = useMemo(() => new Set(draft?.chat_ids ?? []), [draft]);
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return chats;
    return chats.filter((chat) => [chat.title, chat.participant?.mname].filter(Boolean).join(' ').toLowerCase().includes(needle));
  }, [chats, query]);

  if (!draft) return null;
  const name = draft.name.trim();
  const dirty = folderDraftDirty(initial, draft);
  const canSave = Boolean(name) && dirty && !busy;

  const toggle = (chatId) => setDraft((current) => ({
    ...current,
    chat_ids: current.chat_ids.includes(chatId)
      ? current.chat_ids.filter((id) => id !== chatId)
      : [...current.chat_ids, chatId],
  }));

  const save = async () => {
    if (!canSave) return;
    setBusy(true);
    try {
      const body = { name, icon: draft.icon, chatIds: draft.chat_ids };
      const result = folder ? await messengerAPI.updateFolder(folder.id, body) : await messengerAPI.createFolder(body);
      reloadChatFolders();
      onSaved?.(folder ? folder.id : result?.id);
      onClose();
    } catch (error) {
      setBusy(false);
      Toast.show({ type: 'error', text1: 'Не удалось сохранить папку', text2: 'Попробуйте ещё раз', position: 'top' });
    }
  };

  const renderChat = ({ item }) => {
    const checked = picked.has(item.chat_id);
    return (
      <Pressable
        style={({ pressed }) => [s.row, pressed && { backgroundColor: theme.surfacePressed }]}
        onPress={() => toggle(item.chat_id)}
        accessibilityRole="checkbox"
        accessibilityState={{ checked }}
        accessibilityLabel={item.title}
      >
        <ChatAvatar chat={item} size={40} showOnline={false} />
        <View style={s.rowBody}>
          <Text style={s.name} numberOfLines={1}>{item.title}</Text>
          <View style={[s.check, checked && { backgroundColor: theme.accent, borderColor: theme.accent }]}>
            {checked ? <Ionicons name="checkmark" size={16} color={theme.onAccent} /> : null}
          </View>
        </View>
      </Pressable>
    );
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      {/* Без своего провайдера SafeAreaView внутри Modal на iOS получает нулевые отступы */}
      <SafeAreaProvider>
        <SafeAreaView style={s.container} edges={['top', 'bottom']}>
          <View style={s.header}>
            <TouchableOpacity onPress={onClose} hitSlop={12} accessibilityLabel="Отмена">
              <Text style={s.headerAction}>Отмена</Text>
            </TouchableOpacity>
            <Text style={s.title} numberOfLines={1}>{folder ? 'Папка' : 'Новая папка'}</Text>
            <TouchableOpacity onPress={save} disabled={!canSave} hitSlop={12} style={s.headerRight}>
              {busy ? <ActivityIndicator color={theme.accent} /> : (
                <Text style={[s.headerAction, s.headerSave, !canSave && { color: theme.textMuted }]}>
                  {folder ? 'Сохранить' : 'Создать'}
                </Text>
              )}
            </TouchableOpacity>
          </View>

          <KeyboardAvoidingView style={s.flex} behavior="padding">
            <View style={s.top}>
              <TextInput
                style={s.input}
                value={draft.name}
                maxLength={FOLDER_NAME_MAX}
                onChangeText={(text) => setDraft((current) => ({ ...current, name: text }))}
                placeholder="Название папки"
                placeholderTextColor={theme.textMuted}
                accessibilityLabel="Название папки"
              />
              <View style={s.icons}>
                {Object.entries(FOLDER_ICONS).map(([key, icon]) => {
                  const active = draft.icon === key;
                  return (
                    <Pressable
                      key={key}
                      onPress={() => setDraft((current) => ({ ...current, icon: key }))}
                      style={[s.iconButton, active && { backgroundColor: theme.accent }]}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: active }}
                      accessibilityLabel={`Значок ${key}`}
                      hitSlop={2}
                    >
                      <MaterialCommunityIcons name={icon} size={19} color={active ? theme.onAccent : theme.textSecondary} />
                    </Pressable>
                  );
                })}
              </View>
              <View style={s.countRow}>
                <Text style={s.countTitle}>Чаты в папке</Text>
                <Text style={s.countValue}>{chatsCount(picked.size)}</Text>
              </View>
              <View style={s.search}>
                <Ionicons name="search" size={18} color={theme.textMuted} />
                <TextInput
                  style={s.searchInput}
                  placeholder="Найти чат"
                  placeholderTextColor={theme.textMuted}
                  value={query}
                  onChangeText={setQuery}
                  autoCorrect={false}
                  clearButtonMode="while-editing"
                />
              </View>
            </View>

            <FlatList
              data={shown}
              keyExtractor={(item) => String(item.chat_id)}
              renderItem={renderChat}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="on-drag"
              ListEmptyComponent={<Text style={s.empty}>Чатов не найдено</Text>}
            />
          </KeyboardAvoidingView>
        </SafeAreaView>
      </SafeAreaProvider>
    </Modal>
  );
}

const styles = (theme) => StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.background },
  flex: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 12,
    gap: 12,
  },
  title: { flex: 1, fontSize: 18, fontWeight: '700', color: theme.text, textAlign: 'center' },
  headerAction: { fontSize: 16, color: theme.accent, fontWeight: '500', minWidth: 64 },
  headerRight: { minWidth: 64, alignItems: 'flex-end' },
  headerSave: { fontWeight: '700', textAlign: 'right' },
  top: { paddingHorizontal: 16, gap: 12, paddingBottom: 8 },
  input: {
    height: 42,
    borderRadius: 12,
    paddingHorizontal: 12,
    fontSize: 16,
    color: theme.text,
    backgroundColor: theme.surfaceAlt,
  },
  icons: { flexDirection: 'row', justifyContent: 'space-between' },
  iconButton: { width: 26, height: 26, borderRadius: 7, alignItems: 'center', justifyContent: 'center' },
  countRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  countTitle: { fontSize: 14, fontWeight: '600', color: theme.text },
  countValue: { fontSize: 14, color: theme.textSecondary },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    height: 38,
    borderRadius: 12,
    backgroundColor: theme.surfaceAlt,
  },
  searchInput: { flex: 1, fontSize: 16, color: theme.text, paddingVertical: 0 },
  empty: { textAlign: 'center', marginTop: 40, marginHorizontal: 32, color: theme.textSecondary, fontSize: 15 },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 6, gap: 12 },
  rowBody: {
    flex: 1,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.separator,
  },
  name: { flex: 1, fontSize: 16, fontWeight: '500', color: theme.text },
  check: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: theme.textMuted,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 4,
  },
});
