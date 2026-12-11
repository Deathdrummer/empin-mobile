import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Dimensions, FlatList, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useIsFocused, useNavigation } from '@react-navigation/native';
import { Accelerometer } from 'expo-sensors';
import Toast from 'react-native-toast-message';
import { Ionicons } from '@expo/vector-icons';
import { useTabBarHeight } from '../../components/TabBar';
import { useTheme, useThemedStyles } from '../../theme';
import {
  cachedDays, closeNotification, emitTasksChanged, forgetTask, getToday, loadNotifications, noteRightsVersion, noteServerToday,
  productionAPI, refreshMe, saveDays, setCopiedTask, subscribeAccessChanged, subscribeTasksChanged, useCopiedTask, useNotifications,
  useProductionMe, useToday,
} from '../../services/production';
import { flushTaskChat } from '../../services/taskChat';
import { getUserFacingError } from '../../utils/userFacingError';
import {
  addDays, canCreateOn, dayRange, daysBetween, filtersKey, formatDayShort, filtersToParams, filterTags, hasFilters, isOfflineError,
  hasRight, objectTitle, parseDateKey, RIGHT, showsApprovals, showsTurv, toDateKey,
} from '../../utils/tasks';
import { daysAround, failedDays, reloadAfterChange, savedOnFailure } from '../../utils/planCalendar';
import { useAfterModalClose } from '../../hooks/useAfterModalClose';
import { Dialog, DialogButton } from '../../components/ui/Dialog';
import { DayCard } from './components/DayCard';
import { ShiftCard } from '../Tasks/ShiftCard';
import { flushAttendance, serverNow } from '../../services/attendance';
import { BADGE_FROM, untilOrgTime } from '../../utils/attendance';
import { flushReports, loadDueReports, prefetchReportScreens, useDueReports } from '../../services/reports';
import { reportPrefetchIds } from '../../utils/reports';
import { NoticeCard } from '../Tasks/NoticeCard';
import { ActiveFilterTags } from './components/ActiveFilterTags';
import { CalendarModal } from './components/modals/CalendarModal';
import { EditCommentModal } from './components/modals/EditCommentModal';
import { DeleteConfirmModal } from './components/modals/DeleteConfirmModal';
import { useTaskChat } from './hooks/useTaskChat';
import { FilterSheet } from '../Tasks/FilterSheet';
import { NotificationsSheet } from '../Tasks/NotificationsSheet';
import { ExecutorPickerSheet, ForeignObjectDialog, ObjectPickerSheet } from '../Tasks/pickers';
import { SwipeControlProvider, useSwipeControl } from '../../contexts/SwipeControlContext';

const { width: SCREEN_WIDTH } = Dimensions.get('window');
// Окно листания: год назад и год вперёд от выбранной даты
const WINDOW_DAYS = 365;
// Сколько дней по сторонам от открытого подгружать заранее (и держать для работы без связи)
const PRELOAD_DAYS = 3;
// Запас после 17:00, чтобы сервер с часами чуть позади телефона уже ставил значок
const BADGE_RECHECK_MS = 5000;

/**
 * План-график (ТЗ п. 3.2, 6.4; инт., блок 7) — прежний «Табель», доведённый до правил ТЗ: один день — один экран, под
 * исполнителем (бригада или сотрудник) — карточки объектов-заданий с мини-чатом
 */
function PlanScreenContent() {
  const theme = useTheme();
  const s = useThemedStyles(makeStyles);
  const navigation = useNavigation();
  const isFocused = useIsFocused();
  const tabBarHeight = useTabBarHeight();
  const me = useProductionMe();
  const copied = useCopiedTask();
  const chat = useTaskChat(me?.staff?.id);
  const { flatListRef, scrollEnabled } = useSwipeControl();
  const { closeThen, onDismiss } = useAfterModalClose();

  // «Сегодня» — по серверу в часовом поясе организации (п. 9.2), до первого ответа — по телефону
  const today = useToday();
  const notices = useNotifications();
  // Задания без отчёта — плашка вверху текущего дня, пока отчёт не предоставлен (П-ЗД-37)
  const dueReports = useDueReports();
  const [center, setCenter] = useState(getToday);
  const [current, setCurrent] = useState(getToday);
  const [filters, setFilters] = useState({});
  const [entries, setEntries] = useState({});
  const [refreshing, setRefreshing] = useState(false);
  // Обновление дня обновляет и плашку «Выход на смену»
  const [shiftRefresh, setShiftRefresh] = useState(0);
  const [calendarVisible, setCalendarVisible] = useState(false);
  const [calendarDates, setCalendarDates] = useState(null);
  // Неподтверждённые выходы по датам за весь срок подтверждения (П-ЗД-44): значок на «Выбрать дату», даты в календаре
  const [unconfirmed, setUnconfirmed] = useState(null);
  const [filterVisible, setFilterVisible] = useState(false);
  const [notificationsVisible, setNotificationsVisible] = useState(false);
  const [notificationsLoading, setNotificationsLoading] = useState(false);
  const [closingNotice, setClosingNotice] = useState(null);
  const [pasting, setPasting] = useState(false);
  const [deleting, setDeleting] = useState(null);
  const [deletingTask, setDeletingTask] = useState(null);
  // Новое задание из плана-графика: исполнитель → объект → (чужой объект — предупреждение) → создание
  const [adding, setAdding] = useState(null);
  const [picker, setPicker] = useState(null);
  const [foreignObject, setForeignObject] = useState(null);

  const filtersRef = useRef(filters);
  const loadingRef = useRef(new Set());
  // Пользователь сам листал или выбирал дату — не перескакиваем на «сегодня» по ответу сервера
  const movedRef = useRef(false);
  filtersRef.current = filters;

  const days = useMemo(() => dayRange(addDays(center, -WINDOW_DAYS), addDays(center, WINDOW_DAYS)), [center]);
  const indexOf = useCallback((date) => daysBetween(days[0], date), [days]);

  // ---- Загрузка дней ----

  const load = useCallback(async (dates, { force = false } = {}) => {
    const currentFilters = filtersRef.current;
    const key = filtersKey(currentFilters);
    const wanted = dates.filter((date) => force || !loadingRef.current.has(`${key}|${date}`));
    if (!wanted.length) return;
    wanted.forEach((date) => loadingRef.current.add(`${key}|${date}`));
    const from = wanted.reduce((a, b) => (a < b ? a : b));
    const to = wanted.reduce((a, b) => (a > b ? a : b));
    const filtered = hasFilters(currentFilters);

    try {
      const data = await productionAPI.tasks({ from, to, ...filtersToParams(currentFilters) });
      if (filtersKey(filtersRef.current) !== key) return;
      noteServerToday(data.today);
      noteRightsVersion(data.rights_version);
      const byDate = Object.fromEntries(dayRange(from, to).map((date) => [date, []]));
      (data.items || []).forEach((task) => { (byDate[task.date] ||= []).push(task); });
      setEntries((prev) => {
        const next = { ...prev };
        Object.entries(byDate).forEach(([date, items]) => { next[date] = { items, filtered }; });
        return next;
      });
      saveDays(Object.fromEntries(Object.entries(byDate).map(([date, items]) => [`${key}|${date}`, items])));
    } catch (error) {
      if (filtersKey(filtersRef.current) !== key) return;
      // Не загрузилось — при следующем открытии дня пробуем снова
      wanted.forEach((date) => loadingRef.current.delete(`${key}|${date}`));
      // «Нет связи» и сохранённые — без связи и при сбое сервера; отказ по запросу (4xx) оставляет прежнее
      const offline = savedOnFailure(error);
      const cached = offline ? await cachedDays(wanted.map((date) => `${key}|${date}`)) : {};
      setEntries((prev) => failedDays(prev, wanted, { offline, filtered, savedOf: (date) => cached[`${key}|${date}`] }));
      if (!isOfflineError(error)) {
        Toast.show({ type: 'error', text1: 'Не удалось загрузить задания', text2: getUserFacingError(error, 'Попробуйте ещё раз.'), position: 'top' });
      }
    }
  }, []);

  const around = useCallback((date) => daysAround(date, PRELOAD_DAYS), []);

  useEffect(() => {
    load(around(current));
  }, [current, filters, load, around]);

  // Хук переписки — новый объект на каждый рендер; обновлению и встряхиванию нужна последняя версия, а не подписка заново
  const chatRef = useRef(chat);
  chatRef.current = chat;

  const reloadUnconfirmed = useCallback(async () => {
    try {
      const data = await productionAPI.unconfirmedAttendance();
      setUnconfirmed(Object.fromEntries((data.dates || []).map((item) => [item.date, item.count])));
    } catch {
      // Без связи — прежние; сервер без этого запроса — без значка
    }
  }, []);
  const unconfirmedTotal = Object.values(unconfirmed || {}).reduce((sum, count) => sum + count, 0);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    flushTaskChat();
    flushAttendance();
    setShiftRefresh((value) => value + 1);
    const { expandedTask, reload } = chatRef.current;
    await Promise.all([
      load(around(current), { force: true }),
      refreshMe(),
      reloadUnconfirmed(),
      expandedTask ? reload(expandedTask) : null,
    ]);
    setRefreshing(false);
  }, [current, load, around, reloadUnconfirmed]);

  const staffId = me?.staff?.id;
  const reloadNotifications = useCallback(async () => {
    setNotificationsLoading(true);
    await loadNotifications();
    if (staffId) loadDueReports(staffId);
    setNotificationsLoading(false);
  }, [staffId]);

  useEffect(() => {
    reloadNotifications();
    flushTaskChat();
    flushReports();
  }, [reloadNotifications]);

  useEffect(() => {
    reloadUnconfirmed();
  }, [reloadUnconfirmed]);

  // Экран отчёта своих заданий дня — заранее, пока есть связь: вечером без связи отчёт создаётся (п. 9.1, правило 1)
  const todayEntry = entries[today];
  useEffect(() => {
    if (!staffId || !hasRight(me, RIGHT.REPORT_SUBMIT) || !todayEntry?.items || todayEntry.offline || todayEntry.filtered) return;
    const ids = reportPrefetchIds(todayEntry.items, me, dueReports);
    if (ids.length) prefetchReportScreens(staffId, ids);
  }, [todayEntry, dueReports, me, staffId]);

  // Телефон думал, что сегодня другой день (часы, часовой пояс): сервер поправил — открываем его «сегодня»
  useEffect(() => {
    if (movedRef.current || current === today) return;
    setCenter(today);
    setCurrent(today);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [today]);

  // Вкладку открыли снова, вернулись из карточки или из фона (утром — уже новый день): тихо обновляем открытые дни,
  // права, уведомления, плашку «Выход на смену», переписку
  const quietRefresh = useRef(null);
  quietRefresh.current = () => {
    load(around(current), { force: true });
    refreshMe();
    reloadNotifications();
    reloadUnconfirmed();
    flushTaskChat();
    setShiftRefresh((value) => value + 1);
    if (chatRef.current.expandedTask) chatRef.current.reload(chatRef.current.expandedTask);
  };
  const wasFocused = useRef(isFocused);
  useEffect(() => {
    if (isFocused && !wasFocused.current) quietRefresh.current();
    wasFocused.current = isFocused;
  }, [isFocused]);
  useEffect(() => {
    let previous = AppState.currentState;
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active' && previous === 'background' && wasFocused.current) quietRefresh.current();
      previous = next;
    });
    return () => subscription.remove();
  }, []);
  // Значок и счётчик сегодняшних неподтверждённых — с 17:00 (П-ЗД-44): открытый экран обновляется в это время сам;
  // «кто я» при этом перечитывается — следующий раз назначается на завтра
  useEffect(() => {
    const delay = untilOrgTime(BADGE_FROM, me?.time?.now, serverNow().getTime());
    if (delay === null) return undefined;
    const timer = setTimeout(() => { if (wasFocused.current) quietRefresh.current(); }, delay + BADGE_RECHECK_MS);
    return () => clearTimeout(timer);
  }, [me?.time?.now]);

  // Задание создано, изменено, удалено или вставлено — окно вокруг открытого дня перечитываем сразу, остальные дни (и
  // далёкие даты задания) — когда их откроют
  useEffect(() => subscribeTasksChanged((dates) => {
    loadingRef.current.clear();
    load(reloadAfterChange(dates, current, PRELOAD_DAYS), { force: true });
    reloadUnconfirmed();
  }), [current, load, reloadUnconfirmed]);

  // Доступ изменился в ERP (права, состав бригад) — заново и плашка «Выход на смену», и уведомления с «Нет отчёта»
  useEffect(() => subscribeAccessChanged(() => {
    setShiftRefresh((value) => value + 1);
    reloadNotifications();
    reloadUnconfirmed();
  }), [reloadNotifications, reloadUnconfirmed]);

  // Встряхивание — обновить день, как в прежнем «Табеле»
  useEffect(() => {
    if (!isFocused) return undefined;
    const SHAKE_FORCE_G = 2.3;
    const PEAK_WINDOW_MS = 600;
    const SHAKE_COOLDOWN_MS = 2000;
    let lastPeak = 0;
    let lastShake = 0;
    Accelerometer.setUpdateInterval(100);
    const subscription = Accelerometer.addListener(({ x, y, z }) => {
      if (Math.sqrt(x * x + y * y + z * z) < SHAKE_FORCE_G) return;
      const now = Date.now();
      if (now - lastShake < SHAKE_COOLDOWN_MS) return;
      if (now - lastPeak > 80 && now - lastPeak < PEAK_WINDOW_MS) {
        lastShake = now;
        lastPeak = 0;
        refresh();
      } else {
        lastPeak = now;
      }
    });
    return () => subscription.remove();
  }, [isFocused, refresh]);

  // ---- Листание и переход к дате ----

  const goTo = useCallback((date) => {
    movedRef.current = true;
    if (Math.abs(daysBetween(center, date)) > WINDOW_DAYS - 7) {
      setCenter(date);
      setCurrent(date);
      return;
    }
    setCurrent(date);
    flatListRef.current?.scrollToIndex({ index: indexOf(date), animated: false });
  }, [center, indexOf, flatListRef]);

  const onMomentumScrollEnd = (event) => {
    const index = Math.round(event.nativeEvent.contentOffset.x / SCREEN_WIDTH);
    if (days[index] && days[index] !== current) {
      movedRef.current = true;
      setCurrent(days[index]);
    }
  };

  const openCalendar = async () => {
    setCalendarDates(null);
    setCalendarVisible(true);
    if (!hasFilters(filters)) return;
    // С фильтром в календаре доступны только дни с заданиями
    try {
      const date = parseDateKey(current);
      // Те же ±3 месяца, что календарь отмечает недоступными
      const from = toDateKey(new Date(date.getFullYear(), date.getMonth() - 3, 1));
      const to = toDateKey(new Date(date.getFullYear(), date.getMonth() + 4, 0));
      const data = await productionAPI.taskDates({ from, to, ...filtersToParams(filters) });
      setCalendarDates(new Set(data.dates || []));
    } catch {
      setCalendarDates(null);
    }
  };

  const applyFilters = (next) => {
    setFilterVisible(false);
    loadingRef.current.clear();
    setEntries({});
    setFilters(next);
  };

  const removeFilter = (type) => applyFilters(Object.fromEntries(Object.entries(filters).filter(([key]) => key !== type)));

  // ---- Новое задание: «Добавить бригаду» (исполнитель, затем объект) и «+ Объект» у исполнителя ----

  const startAddTeam = (date) => {
    setAdding({ date, executor: null });
    setPicker('executor');
  };

  const startAddObject = (executor, date) => {
    setAdding({ date, executor });
    setPicker('object');
  };

  const pickExecutor = (executor) => {
    setAdding((current) => ({ ...current, executor }));
    closeThen(() => setPicker(null), () => setPicker('object'));
  };

  // Исполнитель и объект выбраны — форма «Новое задание»: текст, виды работ, техника (п. 6.4, ИС-ЗД-01)
  const createTask = (object) => {
    const { date, executor } = adding || {};
    setForeignObject(null);
    setAdding(null);
    if (!date || !executor || !object) return;
    // О чужом объекте уже предупредили при выборе
    navigation.navigate('TaskForm', { date, executor, object, acknowledged: object.own ? [] : ['foreign_object'] });
  };

  // Чужой объект или без ответственного — предупреждение с возможностью продолжить (П-ЗД-08, ИС-ЗД-03)
  const pickObject = (object) => {
    closeThen(() => setPicker(null), () => (object.own ? createTask(object) : setForeignObject(object)));
  };

  // ---- Действия с заданием ----

  const openTask = useCallback((task) => navigation.navigate('Task', { taskId: task.id, task }), [navigation]);
  const editTask = useCallback((task) => navigation.navigate('TaskForm', { task }), [navigation]);

  const copy = (task) => {
    setCopiedTask(task);
    Toast.show({
      type: 'success',
      text1: 'Задание скопировано',
      position: 'top',
    });
  };

  // Вставка переносит только объект и исполнителя (П-ЗД-04) — сразу открываем новое задание, чтобы дописать остальное
  const paste = async (date) => {
    if (!copied) return;
    setPasting(true);
    try {
      const data = await productionAPI.copyTask(copied.id, date);
      emitTasksChanged([date]);
      Toast.show({ type: 'success', text1: 'Задание вставлено', position: 'top' });
      if (data?.task?.abilities?.edit) navigation.navigate('TaskForm', { task: data.task });
    } catch (error) {
      Toast.show({
        type: 'error',
        text1: 'Не удалось вставить',
        text2: isOfflineError(error) ? 'Нет связи' : getUserFacingError(error, 'Попробуйте ещё раз.'),
        position: 'top',
      });
    } finally {
      setPasting(false);
    }
  };

  const confirmDelete = async () => {
    const task = deleting;
    setDeleting(null);
    setDeletingTask(task.id);
    try {
      await productionAPI.deleteTask(task.id);
      forgetTask(task.id);
      emitTasksChanged([task.date]);
    } catch (error) {
      // Готовность объекта установлена отчётом этого задания — выбор «оставить / вернуть» в карточке (П-ФК-40)
      if (error?.response?.data?.reason === 'readiness_choice') {
        navigation.navigate('Task', { taskId: task.id, task });
        return;
      }
      Toast.show({
        type: 'error',
        text1: 'Не удалось удалить',
        text2: isOfflineError(error) ? 'Нет связи' : getUserFacingError(error, 'Попробуйте ещё раз.'),
        position: 'top',
      });
    } finally {
      setDeletingTask(null);
    }
  };

  // ---- Уведомления ----

  const closeNotice = async (item) => {
    setClosingNotice(item.id);
    try {
      await closeNotification(item.id);
    } catch (error) {
      Toast.show({
        type: 'error',
        text1: 'Не удалось закрыть уведомление',
        text2: isOfflineError(error) ? 'Нет связи' : getUserFacingError(error, 'Попробуйте ещё раз.'),
        position: 'top',
      });
    } finally {
      setClosingNotice(null);
    }
  };

  // Прежний исполнитель доступ к заданию теряет (П-ЗД-32): его уведомление — только для прочтения
  const openNotice = (item) => (item.task_id && item.kind !== 'task_executor_changed'
    ? () => { setNotificationsVisible(false); navigation.navigate('Task', { taskId: item.task_id }); }
    : undefined);

  const tags = filterTags(filters);
  const filtered = tags.length > 0;
  const notificationsCount = notices.length;

  const renderDay = ({ item: date }) => (
    <DayCard
      date={date}
      today={today}
      entry={entries[date]}
      canCreate={canCreateOn(me, date, today)}
      copied={copied}
      refreshing={refreshing && date === current}
      pasting={pasting}
      deletingTask={deletingTask}
      chat={chat}
      notices={date === today ? notices : null}
      shiftCard={date === today && me?.staff?.id ? (
        <>
          <ShiftCard staffId={me.staff.id} refreshKey={shiftRefresh} />
          {dueReports.map((task) => (
            <NoticeCard
              key={`due-${task.id}`}
              notice={{ kind: 'report_due', title: 'Нет отчёта', body: `${objectTitle(task.object)}, ${formatDayShort(task.date, today)}` }}
              onPress={() => navigation.navigate('Task', { taskId: task.id, task })}
            />
          ))}
        </>
      ) : null}
      closingNotice={closingNotice}
      onRefresh={refresh}
      onAddTeam={startAddTeam}
      onAddObject={startAddObject}
      onPaste={paste}
      onOpenTask={openTask}
      onEditTask={editTask}
      onCopyTask={copy}
      onDeleteTask={setDeleting}
      onCloseNotice={closeNotice}
      onOpenNotice={openNotice}
      bottomInset={tabBarHeight}
    />
  );

  return (
    <>
      {/* Низ без отступа: на iPhone день прокручивается под «стеклянной» панелью вкладок (iOS 26),
          отступ на её высоту — внутри карточки дня (см. DayCard, bottomInset) */}
      <SafeAreaView style={s.container} edges={['top']}>
        <View style={s.topBar}>
          {/* Кнопок в шапке стало пять: на узком экране заголовок уменьшается, а не выталкивает кнопки за край */}
          <Text style={s.title} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>План-график</Text>
          <View style={s.actions}>
            <TouchableOpacity
              style={s.actionButton}
              onPress={() => { setNotificationsVisible(true); reloadNotifications(); }}
              hitSlop={6}
              accessibilityLabel={notificationsCount ? `Уведомления: ${notificationsCount}` : 'Уведомления'}
            >
              <Ionicons name={notificationsCount ? 'notifications' : 'notifications-outline'} size={21} color={theme.text} />
              {notificationsCount ? (
                <View style={s.badge}>
                  <Text style={s.badgeText}>{notificationsCount > 99 ? '99+' : notificationsCount}</Text>
                </View>
              ) : null}
            </TouchableOpacity>
            {/* На согласование: создателям заданий и владельцам права «Согласовывать чужие отчёты» (п. 8.4) */}
            {showsApprovals(me) ? (
              <TouchableOpacity style={s.actionButton} onPress={() => navigation.navigate('Approvals')} hitSlop={6} accessibilityLabel="На согласование">
                <Ionicons name="checkmark-done-outline" size={21} color={theme.text} />
              </TouchableOpacity>
            ) : null}
            {/* ТУРВ: членам бригад, водителям и владельцам права «Просматривать ТУРВ» (п. 7.2) */}
            {showsTurv(me) ? (
              <TouchableOpacity style={s.actionButton} onPress={() => navigation.navigate('Turv')} hitSlop={6} accessibilityLabel="Табель">
                <Ionicons name="grid-outline" size={20} color={theme.text} />
              </TouchableOpacity>
            ) : null}
            <TouchableOpacity
              style={s.actionButton}
              onPress={openCalendar}
              hitSlop={6}
              accessibilityLabel={unconfirmedTotal ? `Выбрать дату, неподтверждённых выходов: ${unconfirmedTotal}` : 'Выбрать дату'}
            >
              <Ionicons name="calendar-outline" size={22} color={theme.text} />
              {unconfirmedTotal ? (
                <View style={[s.badge, s.badgeDanger]}>
                  <Text style={s.badgeText}>{unconfirmedTotal > 99 ? '99+' : unconfirmedTotal}</Text>
                </View>
              ) : null}
            </TouchableOpacity>
            <TouchableOpacity
              style={[s.actionButton, filtered && { backgroundColor: theme.accentSoft }]}
              onPress={() => setFilterVisible(true)}
              hitSlop={6}
              accessibilityLabel={filtered ? 'Фильтр, включён' : 'Фильтр'}
            >
              <Ionicons name={filtered ? 'funnel' : 'funnel-outline'} size={20} color={filtered ? theme.accent : theme.text} />
            </TouchableOpacity>
          </View>
        </View>

        <ActiveFilterTags tags={tags} onRemoveTag={removeFilter} onClearAll={() => applyFilters({})} />

        <FlatList
          key={center}
          ref={flatListRef}
          style={s.list}
          data={days}
          renderItem={renderDay}
          keyExtractor={(date) => date}
          extraData={[entries, today, me, copied, refreshing, pasting, current, notices, closingNotice, chat, deletingTask]}
          initialScrollIndex={indexOf(current)}
          getItemLayout={(_, index) => ({ length: SCREEN_WIDTH, offset: SCREEN_WIDTH * index, index })}
          horizontal
          scrollEnabled={scrollEnabled}
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          directionalLockEnabled
          decelerationRate="fast"
          keyboardShouldPersistTaps="handled"
          initialNumToRender={1}
          windowSize={3}
          maxToRenderPerBatch={2}
          onMomentumScrollEnd={onMomentumScrollEnd}
          onScrollToIndexFailed={({ index }) => setTimeout(() => flatListRef.current?.scrollToIndex({ index, animated: false }), 100)}
        />

        <CalendarModal
          visible={calendarVisible}
          selectedDate={parseDateKey(current)}
          availableDates={calendarDates}
          unconfirmedDates={unconfirmed}
          hasActiveFilters={filtered && !!calendarDates}
          onClose={() => setCalendarVisible(false)}
          onDateSelect={(date) => { setCalendarVisible(false); goTo(toDateKey(date)); }}
        />

        <FilterSheet visible={filterVisible} filters={filters} onApply={applyFilters} onClose={() => setFilterVisible(false)} />

        <NotificationsSheet
          visible={notificationsVisible}
          items={notices}
          loading={notificationsLoading}
          closingId={closingNotice}
          onClose={() => setNotificationsVisible(false)}
          onCloseNotice={closeNotice}
          onOpenNotice={openNotice}
        />

        <ExecutorPickerSheet
          visible={picker === 'executor'}
          selected={adding?.executor}
          onPick={pickExecutor}
          onClose={() => { setPicker(null); setAdding(null); }}
          onDismiss={onDismiss}
        />

        <ObjectPickerSheet
          visible={picker === 'object'}
          initialBrigade={adding?.executor?.type === 'brigade' ? { id: adding.executor.brigade_id, name: adding.executor.name } : null}
          onPick={pickObject}
          onClose={() => { setPicker(null); setAdding(null); }}
          onDismiss={onDismiss}
        />

        <ForeignObjectDialog object={foreignObject} onCancel={() => { setForeignObject(null); setAdding(null); }} onContinue={createTask} />

        <EditCommentModal
          visible={!!chat.editingComment}
          comment={chat.editingComment}
          onClose={chat.handleCancelEdit}
          onSave={chat.handleUpdateComment}
          loading={chat.updatingComment}
        />

        <DeleteConfirmModal
          visible={!!chat.deleteTarget}
          title="Удалить сообщение?"
          message=""
          onCancel={chat.cancelDelete}
          onConfirm={chat.confirmDeleteComment}
        />

        <Dialog
          visible={!!deleting}
          onClose={() => setDeleting(null)}
          title="Удалить задание?"
          message={deleting ? [objectTitle(deleting.object), deleting.report?.status ? 'Отчёт будет удалён' : null].filter(Boolean).join('\n') : ''}
          buttons={(
            <>
              <DialogButton title="Отмена" onPress={() => setDeleting(null)} />
              <DialogButton title="Удалить" variant="danger" onPress={confirmDelete} />
            </>
          )}
        />
      </SafeAreaView>
    </>
  );
}

export default function TimesheetScreen() {
  return (
    <SwipeControlProvider>
      <PlanScreenContent />
    </SwipeControlProvider>
  );
}

const makeStyles = (theme) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: theme.dark ? theme.background : theme.surfaceAlt,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: 16,
    paddingRight: 10,
    paddingTop: 8,
    paddingBottom: 6,
  },
  title: {
    flexShrink: 1,
    fontSize: 30,
    fontWeight: '700',
    color: theme.text,
    letterSpacing: 0.2,
  },
  actions: {
    flexDirection: 'row',
    gap: 8,
    marginLeft: 8,
  },
  actionButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.dark ? theme.surfaceAlt : theme.surface,
  },
  badge: {
    position: 'absolute',
    top: -2,
    right: -2,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 4,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.accent,
  },
  badgeDanger: { backgroundColor: theme.danger },
  badgeText: { color: theme.onAccent, fontSize: 11, fontWeight: '700' },
  list: {
    flex: 1,
  },
});
