import React, { useRef, useState } from 'react';
import { View, Text, StyleSheet, ActivityIndicator, Modal, Pressable, Dimensions } from 'react-native';
import { Shadow } from 'react-native-shadow-2';
import * as Haptics from 'expo-haptics';
import * as Clipboard from 'expo-clipboard';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { CommentsIcon } from './CommentsIcon';
import { ContractContextMenu } from './ContractContextMenu';
import { useTheme, useThemedStyles } from '../../../theme';
import { chatCount, shortName, taskVehicles, vehicleName, workTitle } from '../../../utils/tasks';
import { reportMark } from '../../../utils/reports';

const MENU_ITEM_HEIGHT = 50;

/**
 * Карточка задания в плане-графике: объект (номер, название, титул), кто работает, машины, отчёт и что поставлено на
 * день. Нажатие открывает задание, удержание — меню
 */
export const ContractCard = ({ task, onOpenTask, onOpenChat, onEditTask, onCopyTask, onDeleteTask, deleting }) => {
  const theme = useTheme();
  const styles = useThemedStyles(makeStyles);
  const object = task.object || {};
  const abilities = task.abilities || {};
  const executor = task.executor;
  const isBrigade = executor?.type === 'brigade';
  const works = task.works || [];
  const hasAssignment = works.length > 0 || !!task.text;
  // Отметка отчёта (FR9-026) и «нет отчёта» у прошедшего задания (П-ЗД-37)
  const mark = reportMark(task.report);
  const markColor = mark ? { danger: theme.danger, accent: theme.accentText, success: theme.success, muted: theme.textSecondary }[mark.tone] : null;
  // Сообщения чата объекта, которые человек увидит, открыв чат (задача 24)
  const chats = chatCount(task);

  const [menuVisible, setMenuVisible] = useState(false);
  const [menuTop, setMenuTop] = useState(0);
  const cardRef = useRef(null);

  const closeMenu = () => setMenuVisible(false);
  const run = (action) => () => {
    closeMenu();
    setTimeout(action, 100);
  };
  const copyObject = () => Clipboard.setStringAsync([object.number, object.title, object.titul || '[ПУСТО]'].join('\n'));

  const menuItems = [
    { key: 'open', label: 'Открыть задание', icon: 'clipboard-text-outline', onPress: run(() => onOpenTask(task)) },
    { key: 'chat', label: 'Перейти в чат объекта', icon: 'message-text-outline', onPress: run(() => onOpenChat(task)) },
    ...(abilities.edit ? [{ key: 'edit', label: 'Изменить', icon: 'pencil-outline', onPress: run(() => onEditTask(task)) }] : []),
    ...(abilities.copy ? [{ key: 'copy-task', label: 'Копировать задание', icon: 'content-duplicate', onPress: run(() => onCopyTask(task)) }] : []),
    { key: 'all', label: 'Скопировать данные договора', icon: 'content-copy', onPress: run(copyObject) },
    ...(abilities.delete ? [{ key: 'delete', label: 'Удалить', icon: 'delete-outline', danger: true, onPress: run(() => onDeleteTask(task)) }] : []),
  ];

  const handleLongPress = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
    cardRef.current?.measure((x, y, width, height, pageX, pageY) => {
      // Меню целиком на экране, даже у карточки внизу
      const menuHeight = menuItems.length * MENU_ITEM_HEIGHT + 8;
      const screenHeight = Dimensions.get('window').height;
      setMenuTop(Math.max(40, Math.min(pageY, screenHeight - menuHeight - 40)));
      setMenuVisible(true);
    });
  };

  return (
    <>
      <Shadow
        distance={6}
        startColor={theme.shadow}
        disabled={theme.dark}
        offset={[0, 1]}
        containerStyle={styles.shadowContainer}
        style={styles.shadowStyle}
      >
        <Pressable
          onPress={() => onOpenTask(task)}
          onLongPress={handleLongPress}
          ref={cardRef}
          style={({ pressed }) => [styles.contractWrapper, pressed && styles.contractPressed]}
        >
          {deleting && (
            <View style={styles.loadingOverlay}>
              <ActivityIndicator size="large" color={theme.accent} />
            </View>
          )}
          <View style={styles.contractRow}>
            <View style={styles.col1}>
              {/* Номер — одной строкой: длинный уменьшается, а не переносится */}
              <Text style={styles.contractNumber} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6}>{object.number || '—'}</Text>
              {chats > 0 ? (
                <Pressable onPress={() => onOpenChat(task)} hitSlop={10} accessibilityRole="button" accessibilityLabel={`Чат объекта, сообщений: ${chats}`}>
                  <CommentsIcon count={chats} />
                </Pressable>
              ) : null}
              {/* Есть неподтверждённый выход (П-ЗД-44) */}
              {task.attendance_unconfirmed ? (
                <Ionicons name="people-circle" size={20} color={theme.danger} accessibilityLabel="Выход не подтверждён" />
              ) : null}
            </View>
            <View style={styles.col2}>
              <Text style={styles.contractTitle}>{object.title || 'Объект'}</Text>
            </View>
            <View style={styles.col3}>
              <Text style={styles.contractTitul}>{object.titul || '[ПУСТО]'}</Text>
            </View>
          </View>

          <View style={styles.detailsRow}>
            <View style={[styles.details, !hasAssignment && styles.detailsWide]}>
              <View style={styles.detail}>
                <MaterialCommunityIcons name={isBrigade ? 'account-hard-hat' : 'account'} size={16} color={theme.textSecondary} />
                {/* Названия из ERP — целиком, переносом строк */}
                <Text style={styles.detailText}>
                  {isBrigade ? executor.name || 'Бригада' : shortName(executor?.name) || 'Сотрудник'}
                </Text>
              </View>
              {/* Каждая машина — названием из ERP, без номера (правки 14.12, задача 15) */}
              {taskVehicles(task).map((vehicle) => (
                <View key={vehicle.id} style={styles.detail}>
                  <Ionicons name="car" size={16} color={theme.textSecondary} />
                  <Text style={styles.detailText}>{vehicleName(vehicle)}</Text>
                </View>
              ))}
              {mark ? (
                <View style={styles.detail}>
                  <Ionicons name={task.report?.missing ? 'alert-circle' : 'document-text-outline'} size={16} color={markColor} />
                  <Text style={[styles.detailText, { color: markColor }]} numberOfLines={2}>{mark.title}</Text>
                </View>
              ) : null}
            </View>

            {hasAssignment ? (
              <View style={styles.assignment}>
                {works.length ? (
                  <View style={styles.works}>
                    {works.map((work) => (
                      <View key={work.work_type_id} style={[styles.work, work.in_plan === false && styles.workOffPlan]}>
                        <Text style={styles.workText}>{workTitle(work)}</Text>
                      </View>
                    ))}
                  </View>
                ) : null}
                {task.text ? <Text style={styles.taskText} numberOfLines={10}>{task.text}</Text> : null}
              </View>
            ) : null}
          </View>
        </Pressable>
      </Shadow>

      <Modal visible={menuVisible} transparent animationType="fade" onRequestClose={closeMenu}>
        <Pressable style={styles.modalOverlay} onPress={closeMenu}>
          <View style={styles.menuContainer}>
            {menuVisible ? <ContractContextMenu position={{ top: menuTop }} items={menuItems} /> : null}
          </View>
        </Pressable>
      </Modal>
    </>
  );
};

const NUMBER_WIDTH = 44;
const TITLE_WIDTH = 84;
const COLUMN_GAP = 8;

const makeStyles = (theme) => StyleSheet.create({
  shadowContainer: {
    marginTop: 10,
  },
  shadowStyle: {
    width: '100%',
    borderRadius: 14,
  },
  contractWrapper: {
    paddingHorizontal: 14,
    paddingVertical: 12,
    backgroundColor: theme.surface,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.dark ? theme.separator : theme.surface,
  },
  contractPressed: {
    backgroundColor: theme.surfacePressed,
  },
  contractRow: {
    flexDirection: 'row',
    gap: COLUMN_GAP,
  },
  col1: {
    width: NUMBER_WIDTH,
    alignItems: 'flex-start',
    gap: 4,
  },
  col2: {
    width: TITLE_WIDTH,
  },
  col3: {
    flex: 1,
    minWidth: 0,
  },
  contractNumber: {
    alignSelf: 'stretch',
    fontSize: 13,
    fontWeight: '700',
    color: theme.text,
  },
  contractTitle: {
    fontSize: 12,
    color: theme.text,
  },
  contractTitul: {
    fontSize: 12,
    color: theme.textSecondary,
  },
  // Под номером и названием — кто и на чём, под титулом — что поставлено на день
  detailsRow: {
    flexDirection: 'row',
    gap: COLUMN_GAP,
    marginTop: 10,
  },
  details: {
    width: NUMBER_WIDTH + COLUMN_GAP + TITLE_WIDTH,
    gap: 6,
  },
  detailsWide: {
    width: '100%',
  },
  detail: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  detailText: {
    flex: 1,
    fontSize: 13,
    color: theme.textSecondary,
  },
  assignment: {
    flex: 1,
    minWidth: 0,
    alignSelf: 'flex-start',
    gap: 6,
    padding: 8,
    borderRadius: 14,
    backgroundColor: theme.surfaceAlt,
  },
  works: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 4,
  },
  work: {
    maxWidth: '100%',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 10,
    backgroundColor: theme.accentSoft,
  },
  // Не из плана объекта, а из общего справочника (правки 14.12, задача 10)
  workOffPlan: {
    backgroundColor: theme.neutralSoft,
  },
  workText: {
    fontSize: 12,
    color: theme.text,
  },
  taskText: {
    fontSize: 13,
    lineHeight: 18,
    color: theme.text,
    paddingHorizontal: 4,
  },
  loadingOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: theme.veil,
    borderRadius: 14,
    zIndex: 10,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: theme.overlay,
  },
  menuContainer: {
    flex: 1,
    position: 'relative',
  },
});
