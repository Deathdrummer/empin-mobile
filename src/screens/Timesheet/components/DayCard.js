import React from 'react';
import { View, Text, ScrollView, StyleSheet, TouchableOpacity, Dimensions, ActivityIndicator, RefreshControl } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { ContractCard } from './ContractCard';
import { SwipeBlocker } from '../../../components/SwipeBlocker';
import { NoticeCard } from '../../Tasks/NoticeCard';
import { nearDayLabel } from '../../../utils/tasks';
import { useTheme, useThemedStyles } from '../../../theme';

const { width: SCREEN_WIDTH } = Dimensions.get('window');

// Нижние отступы карточки дня (как в styles.contentInner и styles.buttons)
const CONTENT_BOTTOM_GAP = 16;
const BUTTON_BOTTOM_GAP = 10;

/** День плана-графика: шильдик дня, плашки уведомлений на текущем дне, карточки заданий */
export const DayCard = ({
  date,
  today,
  entry,
  canCreate,
  copied,
  refreshing,
  pasting,
  deletingTask,
  notices = null,
  // Плашка «Выход на смену» — только на сегодняшнем дне
  shiftCard = null,
  closingNotice,
  onRefresh,
  onAddTask,
  onPaste,
  onOpenTask,
  onOpenChat,
  onEditTask,
  onCopyTask,
  onDeleteTask,
  onCloseNotice,
  onOpenNotice,
  // Высота «стеклянной» панели вкладок поверх карточки (iPhone); 0 — панель ниже экрана (Android)
  bottomInset = 0,
}) => {
  const theme = useTheme();
  const styles = useThemedStyles(makeStyles);
  const dayLabel = nearDayLabel(date, today);
  const tasks = entry?.items || [];
  const loading = !entry?.items && !entry?.offline;
  // Счётчик заданий с неподтверждёнными выходами (П-ЗД-44)
  const unconfirmed = tasks.filter((item) => item.attendance_unconfirmed).length;

  return (
    <View style={styles.dayContainer}>
      <View style={styles.card}>
        <View style={styles.header}>
          {dayLabel || unconfirmed > 0 ? (
            <View style={styles.pills}>
              {dayLabel ? (
                <View style={[styles.dayPill, date === today && styles.todayPill]}>
                  <Text style={[styles.pillText, date === today && styles.pillTextOnColor]}>{dayLabel}</Text>
                </View>
              ) : null}
              {unconfirmed > 0 ? (
                <View style={styles.unconfirmedPill} accessibilityLabel={`Неподтверждённых выходов: ${unconfirmed}`}>
                  <Ionicons name="people-circle" size={16} color={theme.onAccent} />
                  <Text style={[styles.pillText, styles.pillTextOnColor]}>{unconfirmed}</Text>
                </View>
              ) : null}
            </View>
          ) : null}
          {entry?.offline ? (
            <View style={styles.offline}>
              <Ionicons name="cloud-offline-outline" size={15} color={theme.textSecondary} />
              <Text style={styles.offlineText}>
                {entry.items ? 'Нет связи — показаны сохранённые задания' : 'Нет связи, а этот день ещё не загружался'}
              </Text>
            </View>
          ) : null}
        </View>

        <ScrollView
          style={styles.content}
          contentContainerStyle={[styles.contentInner, !canCreate && bottomInset > 0 && { paddingBottom: CONTENT_BOTTOM_GAP + bottomInset }]}
          nestedScrollEnabled={true}
          directionalLockEnabled={true}
          refreshControl={<RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} tintColor={theme.accent} colors={[theme.accent]} />}
        >
          {shiftCard}
          {(notices || []).map((notice) => (
            <NoticeCard
              key={`notice-${notice.id}`}
              notice={notice}
              closing={closingNotice === notice.id}
              onClose={() => onCloseNotice(notice)}
              onPress={onOpenNotice(notice)}
            />
          ))}
          {loading ? (
            <ActivityIndicator style={styles.loader} color={theme.accent} />
          ) : tasks.length > 0 ? (
            <View style={(notices || []).length || shiftCard ? styles.afterNotices : null}>
              {tasks.map((task) => (
                <ContractCard
                  key={task.id}
                  task={task}
                  deleting={deletingTask === task.id}
                  onOpenTask={onOpenTask}
                  onOpenChat={onOpenChat}
                  onEditTask={onEditTask}
                  onCopyTask={onCopyTask}
                  onDeleteTask={onDeleteTask}
                />
              ))}
            </View>
          ) : entry?.items ? (
            <View style={styles.emptyContainer}>
              <Ionicons name="clipboard-outline" size={44} color={theme.textMuted} />
              <Text style={styles.emptyText}>{entry.filtered ? 'По фильтру на этот день заданий нет' : 'На этот день заданий нет'}</Text>
            </View>
          ) : null}
        </ScrollView>

        {canCreate ? (
          <SwipeBlocker>
            <View style={[styles.buttons, bottomInset > 0 && { marginBottom: BUTTON_BOTTOM_GAP + bottomInset }]}>
              <TouchableOpacity style={styles.addTaskButton} onPress={() => onAddTask(date)} activeOpacity={0.8}>
                <Ionicons name="add" size={20} color={theme.onAccent} />
                <Text style={styles.addTaskButtonText}>Добавить задание</Text>
              </TouchableOpacity>
              {copied ? (
                <TouchableOpacity
                  style={styles.pasteButton}
                  onPress={() => onPaste(date)}
                  disabled={pasting}
                  activeOpacity={0.8}
                  accessibilityLabel={`Вставить скопированное задание: ${copied.object?.number || ''}`}
                >
                  {pasting ? <ActivityIndicator color={theme.accentText} /> : (
                    <>
                      <Ionicons name="clipboard-outline" size={18} color={theme.accentText} />
                      <Text style={styles.pasteText}>Вставить</Text>
                    </>
                  )}
                </TouchableOpacity>
              ) : null}
            </View>
          </SwipeBlocker>
        ) : null}
      </View>
    </View>
  );
};

const makeStyles = (theme) => StyleSheet.create({
  dayContainer: {
    width: SCREEN_WIDTH,
  },
  card: {
    flex: 1,
  },
  header: {
    paddingHorizontal: 16,
  },
  pills: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingTop: 2,
    paddingBottom: 4,
  },
  dayPill: {
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 3,
    backgroundColor: theme.dark ? theme.surfaceAlt : theme.surface,
  },
  todayPill: {
    backgroundColor: theme.accent,
  },
  unconfirmedPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: theme.danger,
    borderRadius: 12,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  pillText: {
    fontSize: 13,
    color: theme.text,
    fontWeight: '700',
  },
  pillTextOnColor: {
    color: theme.onAccent,
  },
  offline: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 4,
  },
  offlineText: {
    flex: 1,
    fontSize: 13,
    color: theme.textSecondary,
  },
  content: {
    flex: 1,
  },
  contentInner: {
    paddingHorizontal: 12,
    paddingBottom: CONTENT_BOTTOM_GAP,
    flexGrow: 1,
  },
  loader: {
    marginTop: 48,
  },
  afterNotices: {
    marginTop: 14,
  },
  emptyContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 48,
  },
  emptyText: {
    fontSize: 15,
    color: theme.textSecondary,
    textAlign: 'center',
  },
  buttons: {
    flexDirection: 'row',
    gap: 8,
    marginHorizontal: 12,
    marginBottom: BUTTON_BOTTOM_GAP,
    marginTop: 6,
  },
  addTaskButton: {
    flex: 1,
    flexDirection: 'row',
    gap: 6,
    backgroundColor: theme.accent,
    borderRadius: 14,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addTaskButtonText: {
    color: theme.onAccent,
    fontSize: 16,
    fontWeight: '600',
  },
  pasteButton: {
    flexDirection: 'row',
    gap: 6,
    minHeight: 48,
    minWidth: 120,
    paddingHorizontal: 16,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.accentSoft,
  },
  pasteText: {
    color: theme.accentText,
    fontSize: 16,
    fontWeight: '600',
  },
});
