import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { usePreventRemove } from '@react-navigation/native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import Toast from 'react-native-toast-message';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme';
import { Dialog, DialogButton } from '../../components/ui/Dialog';
import { CalendarModal } from '../Timesheet/components/modals/CalendarModal';
import { emitTasksChanged, productionAPI, useToday } from '../../services/production';
import { getUserFacingError } from '../../utils/userFacingError';
import {
  addDays, buildTaskPayload, catalogWorkSections, dayRange, driverForVehicle, executorSubtitle, executorTitle, formatDay, formatDayShort, formatQuantity,
  formFromTask, isDriverAssigned, isOfflineError, parseDateKey, relativeDayLabel, shortName, toDateKey,
  unseenWarnings, validateForm, vehicleTitle,
} from '../../utils/tasks';
import { PickerSheet } from './PickerSheet';
import { ExecutorPickerSheet, ForeignObjectDialog, ObjectPickerSheet, objectSubtitle } from './pickers';
import { useAfterModalClose } from '../../hooks/useAfterModalClose';
import { checkPercent, percentText, readinessChanged, withFreshReadiness } from '../../utils/reports';
import { loadWorkTypes } from '../../services/reports';

/** Создание и изменение задания (п. 6.4) */
export default function TaskFormScreen({ navigation, route }) {
  const { task: original = null, date: initialDate } = route.params || {};
  const theme = useTheme();
  const s = styles(theme);
  const today = useToday();
  const [initialForm] = useState(() => formFromTask(original, initialDate || today));
  const [form, setForm] = useState(initialForm);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [leaveAction, setLeaveAction] = useState(null);
  const [picker, setPicker] = useState(null);
  const [calendarVisible, setCalendarVisible] = useState(false);
  const [foreignObject, setForeignObject] = useState(null);
  const [acknowledged, setAcknowledged] = useState([]);
  const [error, setError] = useState(null);
  // Подтверждение изменения задания с отчётом и готовность объектов при смене объекта (П-ЗД-27, П-ЗД-29, П-ФК-42)
  const [confirm, setConfirm] = useState(null);
  // Готовность прежнего объекта в этом окне; после отказа «Готовность уже изменена» — перечитанная
  const [oldReadiness, setOldReadiness] = useState(original?.object?.readiness ?? null);

  const [fleet, setFleet] = useState(null);
  const [plan, setPlan] = useState(null);
  // Общий справочник видов работ ERP (правки 14.12, задача 10); без связи — последний полученный
  const [catalog, setCatalog] = useState(null);
  // Следующее окно — после закрытия шторки: на iOS иначе оно не появится
  const { closeThen, onDismiss } = useAfterModalClose();

  const set = (patch) => setForm((current) => ({ ...current, ...patch }));

  // Выход «назад» с несохранёнными изменениями — спросить, а не терять введённое молча
  const dirty = !saved && JSON.stringify(form) !== JSON.stringify(initialForm);
  usePreventRemove(dirty, ({ data }) => setLeaveAction(data.action));
  useEffect(() => {
    if (saved) navigation.goBack();
  }, [saved, navigation]);
  // Предупреждение сервера — после закрытия формы, на экране под ней
  const warningRef = useRef(null);
  useEffect(() => () => {
    if (warningRef.current) Toast.show({ type: 'info', text1: warningRef.current, position: 'top' });
  }, []);
  const failLoad = (e) => setError(isOfflineError(e) ? 'Нет связи' : getUserFacingError(e, 'Не удалось загрузить данные'));

  // ---- Справочники ERP: объекты, исполнители, техника, план объекта ----

  const ensureFleet = async () => {
    if (fleet) return fleet;
    try {
      const data = await productionAPI.vehicles();
      setFleet(data);
      return data;
    } catch (e) {
      failLoad(e);
      return null;
    }
  };

  const objectId = form.object?.id;
  useEffect(() => {
    setPlan(null);
    if (!objectId) return;
    productionAPI.plan(objectId).then(setPlan).catch(() => setPlan({ items: [], failed: true }));
  }, [objectId]);

  // Чужой объект или без ответственного — предупреждение с возможностью продолжить (П-ЗД-08, ИС-ЗД-03)
  const pickObject = (object) => {
    closeThen(() => setPicker(null), () => (object.own ? chooseObject(object) : setForeignObject(object)));
  };

  const chooseObject = (object) => {
    setForeignObject(null);
    if (!object.own) setAcknowledged((list) => [...new Set([...list, 'foreign_object'])]);
    // Виды работ от объекта не зависят (правки 14.12, задача 10): при смене объекта остаются
    set({ object });
  };

  const pickExecutor = (executor) => {
    setPicker(null);
    set({ executor });
  };

  const openVehicles = async () => {
    setPicker('vehicle');
    await ensureFleet();
  };

  // Один закреплённый водитель подставляется сам, при нескольких — выбор (ИС-ЗД-06)
  const pickVehicle = (item) => {
    const { driver, choose } = driverForVehicle(item.vehicle, fleet?.drivers);
    set({ vehicle: item.vehicle, driver: driver ? { ...driver, assigned: true } : null });
    closeThen(() => setPicker(null), () => choose && setPicker('driver'));
  };

  const openDrivers = async () => {
    setPicker('driver');
    await ensureFleet();
  };

  const pickDriver = (item) => {
    setPicker(null);
    if (!item.driver) {
      set({ driver: null });
      return;
    }
    const assigned = isDriverAssigned(currentVehicle, item.driver);
    if (!assigned) setAcknowledged((list) => [...new Set([...list, 'driver_not_assigned'])]);
    set({ driver: { ...item.driver, assigned } });
  };

  // Пустой список (не было связи и копии на телефоне) — при следующем открытии запрашивается снова
  const openCatalog = () => {
    setPicker('catalog');
    if (catalog?.length) return;
    setCatalog(null);
    loadWorkTypes().then(setCatalog);
  };

  const pickWork = (item) => {
    setPicker(null);
    set({ works: [...form.works, { work_type_id: item.work.work_type_id, name: item.work.name, unit: item.work.unit, quantity: '' }] });
  };

  const setWorkQuantity = (workTypeId, quantity) => set({
    works: form.works.map((work) => (work.work_type_id === workTypeId ? { ...work, quantity } : work)),
  });

  const removeWork = (workTypeId) => set({ works: form.works.filter((work) => work.work_type_id !== workTypeId) });

  // Машина из справочника — с закреплёнными водителями; у сохранённой в задании их может не быть
  const currentVehicle = useMemo(() => {
    if (!form.vehicle) return null;
    return (fleet?.vehicles || []).find((vehicle) => Number(vehicle.id) === Number(form.vehicle.id)) || form.vehicle;
  }, [form.vehicle, fleet]);

  // ---- Сохранение ----

  const save = async (confirmed = null) => {
    const problem = validateForm(form);
    if (problem) {
      Toast.show({ type: 'error', text1: problem, position: 'top' });
      return;
    }
    const body = buildTaskPayload(form, original);
    if (original && !Object.keys(body).length) {
      // Сохранять нечего (например, «100» и «100,0» — одно и то же): просто закрываем без вопроса
      setSaved(true);
      return;
    }
    if (original && !confirmed) {
      const objectChanged = Number(original.object?.id) !== Number(form.object?.id);
      const status = original.report?.status;
      const notes = [
        ...(status === 'submitted' || status === 'approved' ? ['Отчёт уже есть'] : []),
        ...(status && form.date !== original.date ? ['Отчёт перейдёт на новую дату'] : []),
        ...(status && objectChanged ? ['Отчёт перейдёт на новый объект'] : []),
      ];
      if (notes.length || objectChanged) {
        setConfirm({
          notes,
          readiness: objectChanged ? {
            old: { object: original.object, shown: oldReadiness, percent: percentText(oldReadiness) },
            new: { object: form.object, shown: form.object?.readiness ?? null, percent: percentText(form.object?.readiness ?? null) },
          } : null,
        });
        return;
      }
    }
    if (confirmed?.readiness) {
      const check = ['old', 'new'].map((key) => checkPercent(confirmed.readiness[key].percent));
      const bad = check.find((c) => c.error);
      if (bad) {
        Toast.show({ type: 'error', text1: bad.error, position: 'top' });
        return;
      }
      body.readiness = ['old', 'new'].reduce((result, key, index) => ({
        ...result,
        [key]: { percent: check[index].value, shown: confirmed.readiness[key].shown },
      }), {});
    }
    setConfirm(null);
    setSaving(true);
    try {
      const data = original ? await productionAPI.updateTask(original.id, body) : await productionAPI.createTask(body);
      emitTasksChanged([data.task?.date, original?.date, form.date]);
      const warnings = unseenWarnings(data.warnings, acknowledged);
      if (warnings.length) warningRef.current = warnings.join('. ');
      // Закрываем форму после того, как снят запрет выхода с несохранёнными изменениями
      setSaved(true);
    } catch (e) {
      Toast.show({
        type: 'error',
        text1: original ? 'Не удалось изменить' : 'Не удалось создать',
        text2: isOfflineError(e) ? 'Нет связи' : getUserFacingError(e, 'Попробуйте ещё раз.'),
        position: 'top',
      });
      // Готовность объекта успели изменить: в следующем окне — текущая готовность обоих объектов (П-ЗД-29)
      if (original && readinessChanged(e)) {
        const [card, objects] = await Promise.all([
          productionAPI.task(original.id).catch(() => null),
          productionAPI.objects({ q: form.object?.number }).catch(() => null),
        ]);
        if (card?.task?.object) setOldReadiness(card.task.object.readiness ?? null);
        if (objects) setForm((current) => ({ ...current, object: withFreshReadiness(current.object, objects.items) }));
      }
    } finally {
      setSaving(false);
    }
  };

  // ---- Списки для шторок ----

  const vehicleSections = useMemo(() => {
    const drivers = fleet?.drivers || [];
    return [{
      key: 'vehicles',
      title: null,
      data: (fleet?.vehicles || []).map((vehicle) => {
        const assigned = drivers.filter((driver) => (vehicle.driver_ids || []).includes(driver.id));
        return {
          key: vehicle.id,
          vehicle,
          title: vehicle.name,
          subtitle: [vehicle.plate, assigned.length ? `водитель: ${assigned.map((d) => shortName(d.name)).join(', ')}` : 'водитель не закреплён'].filter(Boolean).join(' · '),
          search: `${vehicle.name} ${vehicle.plate || ''}`,
          selected: Number(form.vehicle?.id) === Number(vehicle.id),
        };
      }),
    }];
  }, [fleet, form.vehicle]);

  const driverSections = useMemo(() => {
    const assignedIds = (currentVehicle?.driver_ids || []).map(Number);
    const row = (driver) => ({
      key: driver.id,
      driver,
      title: driver.name,
      search: driver.name,
      selected: Number(form.driver?.id) === Number(driver.id),
    });
    const drivers = fleet?.drivers || [];
    return [
      { key: 'assigned', title: 'Закреплены за машиной', data: drivers.filter((d) => assignedIds.includes(Number(d.id))).map(row) },
      { key: 'others', title: 'Другие водители', data: drivers.filter((d) => !assignedIds.includes(Number(d.id))).map((d) => ({ ...row(d), subtitle: 'Не закреплён за этой машиной' })) },
      { key: 'none', title: null, data: [{ key: 'none', driver: null, title: 'Без водителя', selected: !form.driver }] },
    ];
  }, [fleet, currentVehicle, form.driver]);

  const workSections = useMemo(() => {
    const chosen = new Set(form.works.map((work) => Number(work.work_type_id)));
    return [{
      key: 'plan',
      title: null,
      data: (plan?.items || []).filter((work) => !chosen.has(Number(work.work_type_id))).map((work) => ({
        key: work.work_type_id,
        work,
        title: work.name || 'Вид работ',
        subtitle: `по плану: ${formatQuantity(work.quantity, work.unit)}`,
        search: work.name,
      })),
    }];
  }, [plan, form.works]);

  const catalogSections = useMemo(() => catalogWorkSections(catalog, plan, form.works), [catalog, plan, form.works]);

  // Новое задание — только на сегодня и будущее (П-ЗД-05); глубину переноса проверит сервер
  const allowedDates = useMemo(() => (original ? null : new Set(dayRange(today, addDays(today, 400)))), [original, today]);

  const header = (
    <View style={s.topBar}>
      <Pressable onPress={() => navigation.goBack()} hitSlop={10} style={s.back} accessibilityLabel="Отмена">
        <Ionicons name="chevron-back" size={28} color={theme.accent} />
      </Pressable>
      <Text style={s.topTitle}>{original ? 'Изменение задания' : 'Новое задание'}</Text>
      <TouchableOpacity onPress={() => save()} disabled={saving} style={s.save} hitSlop={8} accessibilityLabel="Сохранить">
        {saving ? <ActivityIndicator color={theme.accent} /> : <Text style={s.saveText}>Готово</Text>}
      </TouchableOpacity>
    </View>
  );

  const vehicleWarning = form.vehicle && form.driver && form.driver.assigned === false;

  return (
    <SafeAreaView style={s.container} edges={['top']}>
      {header}
      <KeyboardAwareScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled" bottomOffset={24}>
        {error ? (
          <View style={s.notice}>
            <Ionicons name="cloud-offline-outline" size={18} color={theme.textSecondary} />
            <Text style={s.noticeText}>{error}</Text>
          </View>
        ) : null}

        <View style={s.card}>
          <FieldRow
            s={s}
            theme={theme}
            icon="business"
            color="#5B6B8C"
            label="Объект"
            value={form.object ? `${form.object.number ? `${form.object.number} · ` : ''}${form.object.title || ''}` : null}
            hint={form.object ? objectSubtitle(form.object) : null}
            placeholder="Выберите объект"
            onPress={() => { setError(null); setPicker('object'); }}
          />
          <FieldRow
            s={s}
            theme={theme}
            border
            icon="calendar"
            color={theme.accent}
            label="Дата"
            value={formatDayShort(form.date, today)}
            hint={relativeDayLabel(form.date, today) !== formatDayShort(form.date, today) ? relativeDayLabel(form.date, today) : formatDay(form.date, today).weekDay}
            onPress={() => setCalendarVisible(true)}
          />
          <FieldRow
            s={s}
            theme={theme}
            border
            icon={form.executor?.type === 'staff' ? 'person' : 'people'}
            color="#1F7FA8"
            label="Исполнитель"
            value={form.executor ? executorTitle(form.executor) : null}
            hint={form.executor ? executorSubtitle(form.executor) : null}
            placeholder="Бригада или сотрудник"
            onPress={() => { setError(null); setPicker('executor'); }}
          />
        </View>

        <Text style={s.sectionTitle}>Что сделать</Text>
        <View style={[s.card, s.cardNoGap]}>
          <TextInput
            style={s.textInput}
            value={form.text}
            onChangeText={(text) => set({ text })}
            placeholder="Текст задания"
            placeholderTextColor={theme.textMuted}
            multiline
            maxLength={5000}
            textAlignVertical="top"
          />
        </View>

        <Text style={s.sectionTitle}>Виды работ</Text>
        <View style={[s.card, s.cardNoGap]}>
          {form.works.map((work, index) => (
            <View key={work.work_type_id} style={[s.row, index > 0 && s.rowBorder]}>
              <View style={s.rowBody}>
                <Text style={s.rowTitle}>{work.name || 'Вид работ'}</Text>
              </View>
              <TextInput
                style={s.quantityInput}
                value={work.quantity}
                onChangeText={(quantity) => setWorkQuantity(work.work_type_id, quantity)}
                placeholder="кол-во"
                placeholderTextColor={theme.textMuted}
                keyboardType="decimal-pad"
              />
              <Text style={s.unit}>{work.unit || ''}</Text>
              <TouchableOpacity onPress={() => removeWork(work.work_type_id)} hitSlop={8} accessibilityLabel={`Убрать: ${work.name}`}>
                <Ionicons name="remove-circle" size={22} color={theme.danger} />
              </TouchableOpacity>
            </View>
          ))}
          {!form.object ? (
            <Text style={s.cardHint}>Сначала выберите объект</Text>
          ) : !plan ? (
            <ActivityIndicator style={s.inlineLoader} color={theme.accent} />
          ) : (
            <>
              {plan.items?.length ? (
                <Pressable
                  style={({ pressed }) => [s.row, form.works.length > 0 && s.rowBorder, pressed && { backgroundColor: theme.surfacePressed }]}
                  onPress={() => setPicker('work')}
                  disabled={!workSections[0].data.length}
                >
                  <View style={[s.rowIcon, { backgroundColor: theme.accentSoft }]}>
                    <Ionicons name="add" size={18} color={theme.accentText} />
                  </View>
                  <Text style={[s.rowTitle, { color: workSections[0].data.length ? theme.accentText : theme.textMuted }]}>
                    {workSections[0].data.length ? 'Добавить из плана' : 'Все виды работ плана добавлены'}
                  </Text>
                </Pressable>
              ) : (
                <Text style={[s.cardHint, form.works.length > 0 && s.rowBorder]}>
                  {plan.failed ? 'Не удалось загрузить план объекта' : 'У объекта нет плана работ'}
                </Text>
              )}
              {/* Правки 14.12, задача 10: «Есть добавить из ПЛАНА, нужно добавить из СПИСКА» */}
              <Pressable
                style={({ pressed }) => [s.row, s.rowBorder, pressed && { backgroundColor: theme.surfacePressed }]}
                onPress={openCatalog}
              >
                <View style={[s.rowIcon, { backgroundColor: theme.accentSoft }]}>
                  <Ionicons name="add" size={18} color={theme.accentText} />
                </View>
                <Text style={[s.rowTitle, { color: theme.accentText }]}>Добавить из списка</Text>
              </Pressable>
            </>
          )}
        </View>

        <Text style={s.sectionTitle}>Техника</Text>
        <View style={[s.card, s.cardNoGap]}>
          <FieldRow
            s={s}
            theme={theme}
            icon="car"
            color="#4E7A2B"
            label="Машина"
            value={form.vehicle ? vehicleTitle(form.vehicle) : null}
            placeholder="Без техники"
            onPress={() => { setError(null); openVehicles(); }}
          />
          {form.vehicle ? (
            <>
              <FieldRow
                s={s}
                theme={theme}
                border
                icon="person"
                color="#4E7A2B"
                label="Водитель"
                value={form.driver?.name ? shortName(form.driver.name) : null}
                hint={vehicleWarning ? 'Не закреплён за этой машиной' : null}
                warning={vehicleWarning}
                placeholder="Без водителя"
                onPress={openDrivers}
              />
              <Pressable
                style={({ pressed }) => [s.row, s.rowBorder, pressed && { backgroundColor: theme.surfacePressed }]}
                onPress={() => set({ vehicle: null, driver: null })}
              >
                <Ionicons name="close-circle-outline" size={22} color={theme.danger} style={s.actionIcon} />
                <Text style={[s.rowTitle, { color: theme.danger }]}>Убрать технику</Text>
              </Pressable>
            </>
          ) : null}
        </View>
      </KeyboardAwareScrollView>

      <ObjectPickerSheet
        visible={picker === 'object'}
        selectedId={form.object?.id}
        initialBrigade={!form.object && form.executor?.type === 'brigade' ? { id: form.executor.brigade_id, name: form.executor.name } : null}
        onPick={pickObject}
        onClose={() => setPicker(null)}
        onDismiss={onDismiss}
      />

      <ExecutorPickerSheet
        visible={picker === 'executor'}
        selected={form.executor}
        onPick={pickExecutor}
        onClose={() => setPicker(null)}
        onDismiss={onDismiss}
      />

      <PickerSheet
        visible={picker === 'vehicle'}
        title="Техника"
        sections={vehicleSections}
        loading={!fleet}
        searchPlaceholder="Название или номер"
        emptyText="Нет доступной техники"
        onSelect={pickVehicle}
        onClose={() => setPicker(null)}
        onDismiss={onDismiss}
      />

      <PickerSheet
        visible={picker === 'driver'}
        title="Водитель"
        sections={driverSections}
        loading={!fleet}
        searchPlaceholder="Фамилия или имя"
        onSelect={pickDriver}
        onClose={() => setPicker(null)}
        onDismiss={onDismiss}
      />

      <PickerSheet
        visible={picker === 'work'}
        title="Виды работ"
        sections={workSections}
        searchPlaceholder="Вид работ"
        emptyText="Все виды работ плана уже добавлены"
        onSelect={pickWork}
        onClose={() => setPicker(null)}
        onDismiss={onDismiss}
      />

      <PickerSheet
        visible={picker === 'catalog'}
        title="Виды работ"
        sections={catalogSections}
        loading={!catalog}
        searchPlaceholder="Вид работ"
        emptyText="Нет видов работ"
        onSelect={pickWork}
        onClose={() => setPicker(null)}
        onDismiss={onDismiss}
      />

      <CalendarModal
        visible={calendarVisible}
        selectedDate={parseDateKey(form.date)}
        availableDates={allowedDates}
        hasActiveFilters={!!allowedDates}
        onClose={() => setCalendarVisible(false)}
        onDateSelect={(date) => { setCalendarVisible(false); set({ date: toDateKey(date) }); }}
      />

      <Dialog
        visible={!!leaveAction}
        onClose={() => setLeaveAction(null)}
        title="Выйти без сохранения?"
        buttons={(
          <>
            <DialogButton title="Остаться" onPress={() => setLeaveAction(null)} />
            <DialogButton
              title="Выйти"
              variant="danger"
              onPress={() => { const action = leaveAction; setLeaveAction(null); navigation.dispatch(action); }}
            />
          </>
        )}
      />

      <Dialog
        visible={!!confirm}
        keyboard
        onClose={() => setConfirm(null)}
        title="Сохранить изменения?"
        message={confirm?.notes.join('\n') || null}
        buttons={(
          <>
            <DialogButton title="Отмена" onPress={() => setConfirm(null)} />
            <DialogButton title="Сохранить" variant="primary" onPress={() => save(confirm)} loading={saving} />
          </>
        )}
      >
        {confirm?.readiness ? ['old', 'new'].map((key) => (
          <View key={key} style={s.readinessRow}>
            <View style={s.rowBody}>
              <Text style={s.rowLabel}>{key === 'old' ? 'Готовность прежнего объекта' : 'Готовность нового объекта'}</Text>
              <Text style={s.rowTitle} numberOfLines={1}>{confirm.readiness[key].object?.number || confirm.readiness[key].object?.title || ''}</Text>
            </View>
            <TextInput
              style={s.quantityInput}
              value={confirm.readiness[key].percent}
              onChangeText={(percent) => setConfirm((c) => ({ ...c, readiness: { ...c.readiness, [key]: { ...c.readiness[key], percent } } }))}
              keyboardType="decimal-pad"
              accessibilityLabel={key === 'old' ? 'Готовность прежнего объекта, %' : 'Готовность нового объекта, %'}
            />
            <Text style={s.unit}>%</Text>
          </View>
        )) : null}
      </Dialog>

      <ForeignObjectDialog object={foreignObject} onCancel={() => setForeignObject(null)} onContinue={chooseObject} />
    </SafeAreaView>
  );
}

const FieldRow = ({ s, theme, icon, color, label, value, hint, placeholder, onPress, border, warning }) => (
  <Pressable style={({ pressed }) => [s.row, border && s.rowBorder, pressed && { backgroundColor: theme.surfacePressed }]} onPress={onPress}>
    <View style={[s.rowIcon, { backgroundColor: color }]}>
      <Ionicons name={icon} size={16} color="#FFFFFF" />
    </View>
    <View style={s.rowBody}>
      <Text style={s.rowLabel}>{label}</Text>
      <Text style={[s.rowTitle, !value && s.placeholder]} numberOfLines={2}>{value || placeholder}</Text>
      {hint ? <Text style={[s.rowSub, warning && { color: theme.accentText }]} numberOfLines={2}>{hint}</Text> : null}
    </View>
    {warning ? <Ionicons name="warning" size={18} color={theme.accentText} /> : null}
    <Ionicons name="chevron-forward" size={18} color={theme.textMuted} />
  </Pressable>
);

const styles = (theme) => StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.dark ? theme.background : theme.surfaceAlt },
  topBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 6, height: 50 },
  back: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  topTitle: { fontSize: 17, fontWeight: '600', color: theme.text },
  save: { minWidth: 64, height: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 },
  saveText: { fontSize: 17, fontWeight: '600', color: theme.accent },
  content: { paddingHorizontal: 16, paddingBottom: 40 },
  notice: { flexDirection: 'row', gap: 8, alignItems: 'flex-start', padding: 12, borderRadius: 14, backgroundColor: theme.fill, marginTop: 8 },
  noticeText: { flex: 1, fontSize: 14, lineHeight: 19, color: theme.textSecondary },
  sectionTitle: { fontSize: 13, fontWeight: '600', color: theme.textSecondary, marginTop: 22, marginBottom: 8, marginLeft: 4 },
  sectionHint: { fontSize: 13, color: theme.textMuted, marginTop: 8, marginHorizontal: 4, lineHeight: 18 },
  card: { backgroundColor: theme.surface, borderRadius: 14, overflow: 'hidden', marginTop: 12 },
  cardNoGap: { marginTop: 0 },
  cardHint: { fontSize: 14, color: theme.textMuted, padding: 14 },
  inlineLoader: { padding: 14 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 10, minHeight: 52 },
  rowBorder: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.separator },
  rowIcon: { width: 30, height: 30, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  rowBody: { flex: 1 },
  rowLabel: { fontSize: 12, color: theme.textMuted, marginBottom: 1 },
  rowTitle: { fontSize: 16, color: theme.text },
  rowSub: { fontSize: 13, color: theme.textSecondary, marginTop: 1 },
  placeholder: { color: theme.textMuted },
  actionIcon: { width: 30, textAlign: 'center' },
  textInput: { minHeight: 96, fontSize: 16, lineHeight: 22, color: theme.text, padding: 14 },
  quantityInput: {
    width: 76,
    fontSize: 16,
    color: theme.text,
    textAlign: 'right',
    backgroundColor: theme.inputBackground,
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  unit: { minWidth: 24, fontSize: 14, color: theme.textSecondary },
  readinessRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 14 },
});
