import React, { useCallback, useMemo, useRef, useState } from 'react';
import { AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { messengerAPI } from '../../services/api';
import { subscribeMessengerEvents } from '../../services/messengerStore';
import { RESYNC_EVENT } from '../../services/pusherResync';
import { cachedObjectChat, saveObjectChat, subscribeAccessChanged } from '../../services/production';
import { PREVIEW_LIMIT, previewRows } from '../../utils/objectChatPreview';
import { ChatBackground } from '../../components/chat/ChatBackground';
import { MessageBubble } from '../../components/chat/MessageBubble';
import { openObjectChat } from './objectChat';

// События ленты: перечитать раз после серии (реакции, правки), а не на каждое
const RELOAD_DELAY_MS = 1000;
const FEED_EVENTS = new Set(['message.created', 'message.updated', 'message.deleted', 'messages.hidden']);

/**
 * «Чат объекта» в шторке задания (правки 14.12, задача 24): последние сообщения чата объекта пузырями мессенджера на
 * фоне чата, без ввода, меню и реакций; нажатие — чат объекта поверх шторки. Чат прочитанным не отмечается. Без связи —
 * сохранённая копия; ни разу не загружался — раздела нет. Перечитывается при возврате на шторку и в приложение, при
 * смене прав (П-ПР-24), по событиям этого чата — пока шторка на экране
 */
export const ObjectChatPreview = ({ s, theme, object, myStaffId }) => {
  const navigation = useNavigation();
  const objectId = object.id;
  // { chatId, page — ответ ленты }
  const [chat, setChat] = useState(null);
  const chatIdRef = useRef(null);
  chatIdRef.current = chat?.chatId ?? null;
  // Номер последнего запроса: ответ более раннего не затирает свежий
  const request = useRef(0);

  const load = useCallback(async () => {
    const mine = ++request.current;
    const saved = await cachedObjectChat(objectId);
    if (mine !== request.current) return;
    if (saved) setChat((current) => current ?? saved);
    try {
      const chatId = saved?.chatId ?? (await messengerAPI.openObjectChat(objectId)).chat_id;
      const page = await messengerAPI.getMessagesPage(chatId, { limit: PREVIEW_LIMIT });
      if (mine !== request.current) return;
      setChat({ chatId, page });
      saveObjectChat(objectId, { chatId, page });
    } catch {
      // Без связи — остаётся показанное
    }
  }, [objectId]);

  useFocusEffect(useCallback(() => {
    let timer = null;
    load();
    const appState = AppState.addEventListener('change', (next) => { if (next === 'active') load(); });
    const unsubscribeAccess = subscribeAccessChanged(() => { load(); });
    const unsubscribe = subscribeMessengerEvents((name, data) => {
      const ours = FEED_EVENTS.has(name) && Number(data?.chat_id) === Number(chatIdRef.current);
      if (!ours && name !== RESYNC_EVENT) return;
      clearTimeout(timer);
      timer = setTimeout(load, RELOAD_DELAY_MS);
    });
    return () => {
      clearTimeout(timer);
      appState.remove();
      unsubscribeAccess();
      unsubscribe();
    };
  }, [load]));

  const rows = useMemo(() => previewRows(chat?.page), [chat?.page]);

  if (!chat) return null;

  return (
    <>
      <Text style={s.sectionTitle}>Чат объекта</Text>
      <Pressable
        style={({ pressed }) => [s.card, s.cardNoGap, pressed && local.pressed]}
        onPress={() => openObjectChat(navigation, object)}
        accessibilityRole="button"
        accessibilityLabel="Чат объекта"
      >
        <ChatBackground />
        {/* Пузыри касаний не ловят: нажатие и прокрутка шторки — по всей карточке */}
        <View pointerEvents="none" style={rows.length ? local.feed : local.empty}>
          {rows.length ? rows.map((row) => (row.type === 'date' ? (
            <View key={row.key} style={local.dateRow}>
              <Text style={[local.dateChip, { backgroundColor: theme.dateChip, color: theme.dateChipText }]}>{row.label}</Text>
            </View>
          ) : (
            <MessageBubble
              key={row.key}
              message={row.message}
              isMine={row.mine}
              status={row.status}
              isFirstInGroup={row.isFirstInGroup}
              isLastInGroup={row.isLastInGroup}
              myStaffId={myStaffId}
              chatType="object"
              theme={theme}
              preview
            />
          ))) : (
            <Text style={[local.emptyText, { backgroundColor: theme.dateChip, color: theme.dateChipText }]}>Нет сообщений</Text>
          )}
        </View>
      </Pressable>
    </>
  );
};

const local = StyleSheet.create({
  pressed: { opacity: 0.7 },
  feed: { paddingBottom: 10 },
  empty: { alignItems: 'center', paddingVertical: 16 },
  // Плашки даты и пустой ленты — как в ленте чата (ChatScreen: dateRow, dateChip, emptyText)
  dateRow: { alignItems: 'center', marginVertical: 8, paddingHorizontal: 24 },
  dateChip: { fontSize: 13, fontWeight: '500', paddingHorizontal: 12, paddingVertical: 4, borderRadius: 12, overflow: 'hidden' },
  emptyText: { fontSize: 14, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 14, overflow: 'hidden', textAlign: 'center' },
});
