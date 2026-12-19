import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import Toast from 'react-native-toast-message';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme';
import { Dialog, DialogButton } from '../../components/ui/Dialog';
import {
  cachedTask, emitTasksChanged, forgetTask, productionAPI, saveTask, setCopiedTask, subscribeAccessChanged, useCopiedTask,
  useProductionMe, useToday,
} from '../../services/production';
import { serverNow, subscribeAttendanceResult } from '../../services/attendance';
import { confirmRefreshDelay } from '../../utils/attendance';
import { getUserFacingError } from '../../utils/userFacingError';
import {
  describeHistoryEntry, executorTitle, formatDay, formatDayShort, formatReadiness, formatStamp, hasRight, isOfflineError, nearDayLabel,
  objectTitle, RIGHT, shortName, taskVehicles, workTitle,
} from '../../utils/tasks';
import { useAfterModalClose } from '../../hooks/useAfterModalClose';
import { useAttendanceConfirm } from '../../hooks/useAttendanceConfirm';
import { PickerSheet } from './PickerSheet';
import { InfoRow } from './InfoRow';
import { ConfirmRow, ShiftRow, VehicleRows } from './AttendanceBlock';
import { TaskReportSection } from '../Reports/TaskReportSection';
import { ObjectChatPreview } from './ObjectChatPreview';
import { ObjectMap } from './ObjectMap';
import { objectLocation } from '../../utils/objectMap';

/**
 * Карточка задания (п. 6.4; правки заказчика 14.12.2026) — шторка, закрывается свайпом вниз: объект и его карта, день, начальник
 * участка, смена бригады с людьми или ответственный, машины с водителями и подтверждением выхода, содержание с видами
 * работ, отчёт и шкалы, последние сообщения чата объекта, участники (право 7), история
 */
export default function TaskScreen({ navigation, route }) {
  const { taskId, task: preview } = route.params || {};
  const theme = useTheme();
  const s = styles(theme);
  const insets = useSafeAreaInsets();
  const copied = useCopiedTask();
  const { closeThen, onDismiss } = useAfterModalClose();
  const [task, setTask] = useState(preview || null);
  const [invites, setInvites] = useState(null);
  const [history, setHistory] = useState([]);
  const [attendance, setAttendance] = useState(null);
  const [report, setReport] = useState(null);
  const [progress, setProgress] = useState(null);
  const [deleteChoice, setDeleteChoice] = useState(null);
  const [readinessChoice, setReadinessChoice] = useState('keep');
  const [state, setState] = useState(preview ? 'preview' : 'loading');
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [staff, setStaff] = useState(null);
  const [scrolled, setScrolled] = useState(false);
  // Отрисовать заново в 10:00: без связи перечитанная карточка та же, а кнопка считается по часам
  const [, setTick] = useState(0);
  const today = useToday();
  const me = useProductionMe();

  const apply = useCallback((data) => {
    setTask(data.task);
    setInvites(data.invites ?? null);
    setHistory(data.history || []);
    setAttendance(data.attendance ?? null);
    setReport(data.report ?? null);
    setProgress(data.progress ?? null);
    setDeleteChoice(data.delete_choice ?? null);
  }, []);

  /** Перечитать карточку; ответ сервера — тому, кому нужны свежие данные (окно готовности) */
  const load = useCallback(async () => {
    try {
      const data = await productionAPI.task(taskId);
      apply(data);
      setState('ready');
      saveTask(taskId, data);
      return data;
    } catch (error) {
      if (error?.response?.status === 404) {
        forgetTask(taskId);
        setState('gone');
        return null;
      }
      const saved = await cachedTask(taskId);
      if (saved) apply(saved);
      setState(saved || preview ? 'offline' : 'failed');
      return null;
    }
  }, [taskId, apply, preview]);

  // Возврат из формы — задание могло измениться; из фона — тоже
  useFocusEffect(useCallback(() => {
    load();
    const subscription = AppState.addEventListener('change', (next) => { if (next === 'active') load(); });
    return () => subscription.remove();
  }, [load]));
  // Права или состав бригад изменились в ERP — карточка по новым правам сразу (П-ПР-24)
  useEffect(() => subscribeAccessChanged(() => { load(); }), [load]);
  // «Подтвердить с 10:00»: в 10:00 по серверному времени карточка перечитывается и кнопка становится активной, без
  // связи — тоже
  useEffect(() => {
    const delay = confirmRefreshDelay(attendance?.confirm_from, me?.time?.now, serverNow().getTime());
    if (delay === null) return undefined;
    const timer = setTimeout(() => {
      setTick((tick) => tick + 1);
      load();
    }, delay);
    return () => clearTimeout(timer);
  }, [attendance, me?.time?.now, load]);
  // Подтверждение без связи дошло до сервера (принято или нет) — блок «Выход» по ответу, затем карточка заново: у бригады
  // на дату блок один во всех её заданиях (П-ЗД-41, П-СМ-13а)
  useEffect(() => subscribeAttendanceResult((item, result) => {
    if (item.kind !== 'confirm') return;
    if (Number(item.taskId) === Number(taskId) && result?.attendance) setAttendance(result.attendance);
    load();
  }), [taskId, load]);
  // Подтверждение выхода смены и водителей — в строках «Смена» и «Водитель» (правки 14.12, задачи 12, 13, 15)
  const shift = useAttendanceConfirm({
    block: attendance,
    taskId,
    staffId: me?.staff?.id,
    serverNowIso: me?.time?.now,
    onChanged: (block) => { setAttendance(block); emitTasksChanged([block.date]); },
    // Не принято, в том числе частично, — карточка заново: видно, что применилось и кто изменил; значки календаря — тоже
    onRefused: () => { load(); if (attendance?.date) emitTasksChanged([attendance.date]); },
  });

  const offline = state === 'offline';
  const abilities = task?.abilities || {};
  const canAct = state === 'ready';

  const showError = (title, error, offlineText) => Toast.show({
    type: 'error',
    text1: title,
    text2: isOfflineError(error) ? offlineText : getUserFacingError(error, 'Попробуйте ещё раз.'),
    position: 'top',
  });

  const remove = async () => {
    setBusy(true);
    try {
      // Готовность установлена отчётом этого задания — выбор «оставить / вернуть прежнюю» (П-ФК-40)
      await productionAPI.deleteTask(task.id, deleteChoice ? readinessChoice : null);
      forgetTask(task.id);
      emitTasksChanged([task.date]);
      closeThen(() => setDeleting(false), () => navigation.goBack());
    } catch (error) {
      showError('Не удалось удалить', error, 'Нет связи');
    } finally {
      setBusy(false);
    }
  };

  const openInvite = async () => {
    setInviting(true);
    if (staff) return;
    try {
      setStaff((await productionAPI.executors()).staff || []);
    } catch (error) {
      setInviting(false);
      showError('Не удалось загрузить сотрудников', error, 'Нет связи');
    }
  };

  const invite = async (person) => {
    setInviting(false);
    setBusy(true);
    try {
      const data = await productionAPI.invite(task.id, person.id);
      setInvites(data.invites || []);
      load();
    } catch (error) {
      showError('Не удалось пригласить', error, 'Нет связи');
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (person) => {
    setBusy(true);
    try {
      const data = await productionAPI.revokeInvite(task.id, person.id);
      setInvites(data.invites || []);
      load();
    } catch (error) {
      showError('Не удалось отозвать', error, 'Нет связи');
    } finally {
      setBusy(false);
    }
  };

  const invitedIds = useMemo(() => new Set((invites || []).map((item) => Number(item.staff?.id))), [invites]);
  const staffSections = useMemo(() => [{
    key: 'staff',
    title: null,
    data: (staff || [])
      .filter((person) => !invitedIds.has(Number(person.id)))
      .map((person) => ({ key: person.id, id: person.id, title: person.name, subtitle: person.position, search: person.name })),
  }], [staff, invitedIds]);

  // Шторка (formSheet) ждёт ровно два элемента: шапку (collapsable={false}) и ScrollView — тогда react-native-screens
  // ставит ScrollView под шапкой, а не на всю высоту
  const grabber = <View collapsable={false} style={[s.top, scrolled && s.topScrolled]}><View style={s.grabber} /></View>;

  if (!task) {
    return (
      <View style={s.container}>
        {grabber}
        {state === 'loading' ? <ActivityIndicator style={s.loader} size="large" color={theme.accent} /> : (
          <View style={s.stub}>
            <Ionicons name={state === 'gone' ? 'lock-closed-outline' : 'cloud-offline-outline'} size={44} color={theme.textMuted} />
            <Text style={s.stubText}>
              {state === 'gone' ? 'Задание удалено или у вас больше нет к нему доступа' : 'Нет связи, а это задание ещё не загружалось'}
            </Text>
            {state !== 'gone' ? (
              <TouchableOpacity onPress={() => { setState('loading'); load(); }} style={s.heroAction}>
                <Text style={s.heroActionText}>Повторить</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        )}
      </View>
    );
  }

  const { object, executor, creator } = task;
  const works = task.works || [];
  const dayLabel = nearDayLabel(task.date, today);
  const location = objectLocation(object);

  return (
    <>
      {grabber}
      <ScrollView
        contentContainerStyle={[s.content, { paddingBottom: insets.bottom + 24 }]}
        nestedScrollEnabled
        scrollEventThrottle={32}
        onScroll={(event) => setScrolled(event.nativeEvent.contentOffset.y > 4)}
      >
        {state === 'gone' ? (
          <View style={s.notice}>
            <Ionicons name="lock-closed-outline" size={18} color={theme.textSecondary} />
            <Text style={s.noticeText}>Задание удалено или у вас больше нет к нему доступа</Text>
          </View>
        ) : null}
        {offline ? (
          <View style={s.notice}>
            <Ionicons name="cloud-offline-outline" size={18} color={theme.textSecondary} />
            <Text style={s.noticeText}>Нет связи — показана сохранённая версия</Text>
          </View>
        ) : null}

        <View style={s.hero}>
          <View style={s.heroHead}>
            <Text style={s.heroTitle}>{object?.title || 'Объект'}</Text>
            {object?.number ? <Text style={s.heroNumber}>{object.number}</Text> : null}
          </View>
          {object?.titul ? <Text style={s.heroSub}>{object.titul}</Text> : null}
        </View>

        {/* Координаты объекта в ERP есть — карта и «Построить маршрут» (задача 21) */}
        {location ? <ObjectMap key={`${location.lat},${location.lon}`} theme={theme} me={me} objectId={object.id} location={location} /> : null}

        <View style={s.day}>
          <Text style={s.date}>{`${formatDayShort(task.date, today)}, ${formatDay(task.date, today).weekDay}`}</Text>
          {dayLabel ? (
            <View style={[s.dayPill, task.date === today && s.todayPill]}>
              <Text style={[s.dayPillText, task.date === today && s.todayPillText]}>{dayLabel}</Text>
            </View>
          ) : null}
        </View>

        <View>
          <InfoRow s={s} theme={theme} icon="location" color="#5B6B8C" label="Расположение" value={object?.locality || 'Не указано'} />
          <InfoRow s={s} theme={theme} icon="person" color="#2F8A6C" label="Начальник участка" value={object?.responsible?.name ? shortName(object.responsible.name) : 'Не назначен'} />
          {/* Бригада — «Смена» с людьми; сотрудник — «Ответственный», а отметился в бригаде — и её смена */}
          {executor?.type === 'brigade' ? (
            <ShiftRow
              s={s}
              theme={theme}
              label="Смена"
              value={executorTitle(executor)}
              lines={[executor.foreman?.name ? `Бригадир: ${shortName(executor.foreman.name)}` : null]}
              block={attendance}
              shift={shift}
            />
          ) : (
            <>
              <InfoRow s={s} theme={theme} icon="person" color="#1F7FA8" label="Ответственный" value={shortName(executor?.name) || executorTitle(executor)} />
              {attendance?.brigade ? <ShiftRow s={s} theme={theme} label="Смена" value={attendance.brigade.name} block={attendance} shift={shift} /> : null}
            </>
          )}
          {/* На каждую машину «Техника» и «Водитель», кнопка одна — после всех (задача 15) */}
          <VehicleRows s={s} theme={theme} vehicles={taskVehicles(task)} block={attendance} shift={shift} />
          <ConfirmRow s={s} shift={shift} />
        </View>

        <Text style={s.sectionTitle}>Задание</Text>
        <View style={[s.card, s.cardNoGap, s.assignment]}>
          {works.map((work) => (
            <View key={work.work_type_id} style={[s.work, work.in_plan === false && s.workOffPlan]}>
              <Text style={s.workText}>{workTitle(work)}</Text>
            </View>
          ))}
          {task.text || !works.length ? <Text style={[s.taskText, !task.text && s.muted]}>{task.text || 'Текст не задан'}</Text> : null}
          {creator?.name ? <Text style={s.rowSub}>{`Создал: ${shortName(creator.name)}`}</Text> : null}
        </View>

        <TaskReportSection
          s={s}
          theme={theme}
          task={task}
          report={report}
          progress={progress}
          online={canAct}
          canCreate={hasRight(me, RIGHT.REPORT_SUBMIT)}
          onOpenReport={() => navigation.navigate('Report', { task })}
          onOpenHistory={() => navigation.navigate('ObjectHistory', { task })}
          onReadinessChanged={(value) => { setProgress((p) => ({ ...p, readiness: value })); emitTasksChanged([task.date]); load(); }}
          onReload={load}
        />

        {/* Задание удалено или доступа нет — без чата объекта (задача 24) */}
        {state !== 'gone' && object?.id ? (
          <ObjectChatPreview key={object.id} s={s} theme={theme} object={object} myStaffId={me?.staff?.id} />
        ) : null}

        {invites !== null ? (
          <>
            <View style={s.sectionHead}>
              <Text style={s.sectionTitle}>Приглашённые в задание</Text>
              {busy && !deleting ? <ActivityIndicator size="small" color={theme.accent} /> : null}
            </View>
            <View style={[s.card, s.cardNoGap]}>
              {invites.map((item, index) => (
                <View key={item.staff?.id} style={[s.row, index > 0 && s.rowBorder]}>
                  <View style={s.rowBody}>
                    <Text style={s.rowTitle}>{shortName(item.staff?.name) || 'Сотрудник'}</Text>
                    <Text style={s.rowSub}>{`Пригласил ${shortName(item.invited_by?.name)}, ${formatStamp(item.invited_at)}`}</Text>
                  </View>
                  {canAct ? (
                    <TouchableOpacity onPress={() => revoke(item.staff)} hitSlop={8} accessibilityLabel={`Отозвать приглашение: ${item.staff?.name}`}>
                      <Ionicons name="remove-circle" size={24} color={theme.danger} />
                    </TouchableOpacity>
                  ) : null}
                </View>
              ))}
              {canAct ? (
                <Pressable
                  style={({ pressed }) => [s.row, invites.length > 0 && s.rowBorder, pressed && { backgroundColor: theme.surfacePressed }]}
                  onPress={openInvite}
                >
                  <View style={[s.rowIcon, { backgroundColor: theme.accentSoft }]}>
                    <Ionicons name="person-add" size={16} color={theme.accentText} />
                  </View>
                  <Text style={[s.rowTitle, { color: theme.accentText }]}>Пригласить</Text>
                </Pressable>
              ) : null}
            </View>
          </>
        ) : null}

        {history.length ? (
          <>
            <Text style={s.sectionTitle}>История</Text>
            <View style={[s.card, s.cardNoGap]}>
              {history.map((entry, index) => {
                const item = describeHistoryEntry(entry, today);
                return (
                  <View key={entry.id} style={[s.historyRow, index > 0 && s.rowBorder]}>
                    <Text style={s.rowTitle}>{item.title}</Text>
                    {item.details.map((line) => <Text key={line} style={s.historyDetail}>{line}</Text>)}
                    <Text style={s.rowSub}>{`${item.actor}, ${formatStamp(entry.at)}`}</Text>
                  </View>
                );
              })}
            </View>
          </>
        ) : null}

        {canAct && (abilities.copy || abilities.edit) ? (
          <View style={[s.card, s.actionsCard]}>
            {abilities.copy ? (
              <ActionRow
                s={s}
                theme={theme}
                icon={copied?.id === task.id ? 'checkmark' : 'copy-outline'}
                title={copied?.id === task.id ? 'Скопировано' : 'Копировать'}
                subtitle="Объект и исполнитель — на другой день"
                onPress={() => setCopiedTask(task)}
              />
            ) : null}
            {abilities.edit ? (
              <ActionRow
                s={s}
                theme={theme}
                border={abilities.copy}
                icon="create-outline"
                title="Изменить"
                onPress={() => navigation.navigate('TaskForm', { task })}
              />
            ) : null}
          </View>
        ) : null}

        {canAct && abilities.delete ? (
          <View style={[s.card, s.actionsCard]}>
            <ActionRow s={s} theme={theme} icon="trash-outline" title="Удалить задание" danger onPress={() => setDeleting(true)} />
          </View>
        ) : null}
        <PickerSheet
          visible={inviting}
          title="Пригласить в задание"
          sections={staffSections}
          loading={inviting && !staff}
          searchPlaceholder="Фамилия или имя"
          emptyText="Некого пригласить"
          onSelect={invite}
          onClose={() => setInviting(false)}
        />

        <Dialog
          visible={deleting}
          onClose={() => setDeleting(false)}
          onDismiss={onDismiss}
          title="Удалить задание?"
          message={report ? `${objectTitle(object)}\nОтчёт будет удалён` : objectTitle(object)}
          buttons={(
            <>
              <DialogButton title="Отмена" onPress={() => setDeleting(false)} />
              <DialogButton title="Удалить" variant="danger" onPress={remove} loading={busy} />
            </>
          )}
        >
          {deleteChoice ? (
            <View style={s.choice}>
              {[
                ['keep', `Оставить готовность ${formatReadiness(deleteChoice.current) || ''}`],
                ['restore', `Вернуть прежнюю: ${formatReadiness(deleteChoice.previous) || 'не задана'}`],
              ].map(([key, title]) => (
                <Pressable key={key} style={s.choiceRow} onPress={() => setReadinessChoice(key)} accessibilityRole="radio" accessibilityState={{ checked: readinessChoice === key }}>
                  <Ionicons name={readinessChoice === key ? 'radio-button-on' : 'radio-button-off'} size={22} color={readinessChoice === key ? theme.accent : theme.textMuted} />
                  <Text style={[s.rowTitle, s.flex]}>{title}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
        </Dialog>
      </ScrollView>
    </>
  );
}

const ActionRow = ({ s, theme, icon, title, subtitle, onPress, border, danger }) => (
  <Pressable style={({ pressed }) => [s.row, border && s.rowBorder, pressed && { backgroundColor: theme.surfacePressed }]} onPress={onPress}>
    <Ionicons name={icon} size={22} color={danger ? theme.danger : theme.accent} style={s.actionIcon} />
    <View style={s.rowBody}>
      <Text style={[s.rowTitle, { color: danger ? theme.danger : theme.accentText }]}>{title}</Text>
      {subtitle ? <Text style={s.rowSub}>{subtitle}</Text> : null}
    </View>
  </Pressable>
);

const styles = (theme) => StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.sheet },
  top: { alignItems: 'center', paddingTop: 8, paddingBottom: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: 'transparent' },
  topScrolled: { borderBottomColor: theme.separator },
  grabber: { width: 38, height: 5, borderRadius: 3, backgroundColor: theme.separator },
  loader: { marginTop: 80 },
  stub: { alignItems: 'center', gap: 12, paddingHorizontal: 32, marginTop: 80 },
  stubText: { fontSize: 15, color: theme.textSecondary, textAlign: 'center', lineHeight: 21 },
  heroAction: { marginTop: 4, paddingHorizontal: 14, paddingVertical: 6, borderRadius: 14, backgroundColor: theme.accentSoft },
  heroActionText: { fontSize: 14, fontWeight: '600', color: theme.accentText },
  content: { paddingHorizontal: 16 },
  notice: { flexDirection: 'row', gap: 8, alignItems: 'flex-start', padding: 12, borderRadius: 14, backgroundColor: theme.fill, marginTop: 8 },
  noticeText: { flex: 1, fontSize: 14, lineHeight: 19, color: theme.textSecondary },
  hero: { paddingTop: 8, gap: 8 },
  heroHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  heroNumber: { fontSize: 20, lineHeight: 26, fontWeight: '700', color: theme.text },
  heroTitle: { flex: 1, fontSize: 20, lineHeight: 26, fontWeight: '600', color: theme.text },
  heroSub: { fontSize: 14, lineHeight: 19, color: theme.textSecondary },
  day: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginTop: 18, marginBottom: 6 },
  date: { flex: 1, fontSize: 18, fontWeight: '600', color: theme.text },
  dayPill: { borderRadius: 12, paddingHorizontal: 10, paddingVertical: 3, backgroundColor: theme.surfaceAlt },
  todayPill: { backgroundColor: theme.accent },
  dayPillText: { fontSize: 13, fontWeight: '700', color: theme.text },
  todayPillText: { color: theme.onAccent },
  infoRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8 },
  // Люди смены — под строкой «Смена»: флажок в колонке значков, ФИО под названием бригады
  memberRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 4 },
  confirmRow: { flexDirection: 'row', paddingVertical: 8 },
  sectionHead: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', paddingRight: 4 },
  sectionTitle: { fontSize: 13, fontWeight: '600', color: theme.textSecondary, marginTop: 22, marginBottom: 8, marginLeft: 4 },
  card: { backgroundColor: theme.surfaceAlt, borderRadius: 14, overflow: 'hidden', marginTop: 12 },
  cardNoGap: { marginTop: 0 },
  actionsCard: { marginTop: 22 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 10, minHeight: 52 },
  rowBorder: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.separator },
  rowIcon: { width: 30, height: 30, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  rowBody: { flex: 1 },
  rowLabel: { fontSize: 12, color: theme.textMuted, marginBottom: 1 },
  rowTitle: { fontSize: 16, color: theme.text },
  rowSub: { fontSize: 13, color: theme.textSecondary, marginTop: 1 },
  flex: { flex: 1 },
  muted: { color: theme.textMuted },
  quantity: { fontSize: 15, fontWeight: '600', color: theme.text },
  assignment: { padding: 14, gap: 8, alignItems: 'flex-start' },
  work: { maxWidth: '100%', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12, backgroundColor: theme.accentSoft },
  workOffPlan: { backgroundColor: theme.neutralSoft },
  workText: { fontSize: 14, color: theme.text },
  taskText: { fontSize: 16, lineHeight: 22, color: theme.text },
  historyRow: { paddingHorizontal: 14, paddingVertical: 10, gap: 2 },
  historyDetail: { fontSize: 14, color: theme.text },
  actionIcon: { width: 30, textAlign: 'center' },
  choice: { marginTop: 14, gap: 4 },
  choiceRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8 },
});
