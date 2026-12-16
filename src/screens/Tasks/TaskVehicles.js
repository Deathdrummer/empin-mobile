import React, { useMemo, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { loadVehicles } from '../../services/production';
import { useAfterModalClose } from '../../hooks/useAfterModalClose';
import { driverForVehicle, isDriverAssigned, shortName, vehicleSections, vehicleTitle } from '../../utils/tasks';
import { FieldRow } from './FieldRow';
import { PickerSheet } from './PickerSheet';
import { loadError } from './pickers';

/**
 * Техника в форме задания (правки 14.12, задача 15): на каждую машину «Машина», «Водитель» и «Убрать технику», после
 * них — «Добавить технику». vehicles — машины формы с водителями, onChange — новый список; onAcknowledge — код
 * предупреждения сервера, которое пользователь уже видел в форме. Справочник техники и водителей ERP грузится при
 * первом выборе; без связи и при сбое сервера — последняя полученная копия (п. 5.6), она и пустой справочник при
 * следующем выборе запрашиваются снова; копии нет — причина в шторке, как у «Объект» и «Исполнитель». Стили s — формы
 */
export const TaskVehicles = ({ s, theme, vehicles, onChange, onAcknowledge }) => {
  const [fleet, setFleet] = useState(null);
  const [error, setError] = useState(null);
  const [picker, setPicker] = useState(null);
  // Номер машины, для которой открыт выбор; null — новая
  const [slot, setSlot] = useState(null);
  // Следующая шторка — после закрытия предыдущей: на iOS иначе она не появится
  const { closeThen, onDismiss } = useAfterModalClose();
  const chosen = slot === null ? null : vehicles[slot] ?? null;
  // Номер последнего запроса справочника: ответ прежнего, пришедший позже, не заменяет свежий
  const request = useRef(0);

  const open = (kind, index) => {
    setSlot(index);
    setPicker(kind);
    // Полученный в этой форме с сервера не перечитывается; копия с телефона, пустой и после ошибки — снова
    if (fleet?.vehicles?.length && !fleet.copy) return;
    // Копия остаётся на экране, пока идёт запрос; иначе — индикатор
    if (!fleet?.copy) setFleet(null);
    setError(null);
    const mine = ++request.current;
    loadVehicles()
      .then((next) => {
        if (mine === request.current) setFleet(next);
      })
      .catch((e) => {
        if (mine !== request.current) return;
        setFleet({ vehicles: [], drivers: [] });
        setError(loadError(e));
      });
  };

  const put = (index, vehicle) => {
    const next = [...vehicles];
    next[index] = vehicle;
    onChange(next);
  };

  // Один закреплённый водитель подставляется сам, при нескольких — выбор для этой же машины (ИС-ЗД-06)
  const pickVehicle = (item) => {
    const { driver, choose } = driverForVehicle(item.vehicle, fleet?.drivers);
    const index = slot ?? vehicles.length;
    put(index, { ...item.vehicle, driver: driver ? { ...driver, assigned: true } : null });
    setSlot(index);
    closeThen(() => setPicker(null), () => choose && setPicker('driver'));
  };

  // Машина из справочника — с закреплёнными водителями; у сохранённой в задании их может не быть
  const current = useMemo(() => {
    if (!chosen) return null;
    return (fleet?.vehicles || []).find((vehicle) => Number(vehicle.id) === Number(chosen.id)) || chosen;
  }, [chosen, fleet]);

  const pickDriver = (item) => {
    setPicker(null);
    const assigned = isDriverAssigned(current, item.driver);
    if (item.driver && !assigned) onAcknowledge('driver_not_assigned');
    put(slot, { ...chosen, driver: item.driver ? { ...item.driver, assigned } : null });
  };

  const vehicleItems = useMemo(() => vehicleSections(fleet, vehicles, slot), [fleet, vehicles, slot]);

  // Водители других машин задания не исключаются: один водитель может быть на двух машинах
  const driverItems = useMemo(() => {
    const assignedIds = (current?.driver_ids || []).map(Number);
    const row = (driver) => ({
      key: driver.id,
      driver,
      title: driver.name,
      search: driver.name,
      selected: Number(chosen?.driver?.id) === Number(driver.id),
    });
    const drivers = fleet?.drivers || [];
    return [
      { key: 'assigned', title: 'Закреплены за машиной', data: drivers.filter((d) => assignedIds.includes(Number(d.id))).map(row) },
      { key: 'others', title: 'Другие водители', data: drivers.filter((d) => !assignedIds.includes(Number(d.id))).map((d) => ({ ...row(d), subtitle: 'Не закреплён за этой машиной' })) },
      { key: 'none', title: null, data: [{ key: 'none', driver: null, title: 'Без водителя', selected: !chosen?.driver }] },
    ];
  }, [fleet, current, chosen]);

  return (
    <>
      <View style={[s.card, s.cardNoGap]}>
        {vehicles.map((vehicle, index) => {
          const warning = vehicle.driver?.assigned === false;
          return (
            <React.Fragment key={vehicle.id}>
              <FieldRow
                s={s}
                theme={theme}
                border={index > 0}
                icon="car"
                color="#4E7A2B"
                label="Машина"
                value={vehicleTitle(vehicle)}
                onPress={() => open('vehicle', index)}
              />
              <FieldRow
                s={s}
                theme={theme}
                border
                icon="person"
                color="#4E7A2B"
                label="Водитель"
                value={vehicle.driver?.name ? shortName(vehicle.driver.name) : null}
                hint={warning ? 'Не закреплён за этой машиной' : null}
                warning={warning}
                placeholder="Без водителя"
                onPress={() => open('driver', index)}
              />
              <Pressable
                style={({ pressed }) => [s.row, s.rowBorder, pressed && { backgroundColor: theme.surfacePressed }]}
                onPress={() => onChange(vehicles.filter((_, other) => other !== index))}
              >
                <Ionicons name="close-circle-outline" size={22} color={theme.danger} style={s.actionIcon} />
                <Text style={[s.rowTitle, { color: theme.danger }]}>Убрать технику</Text>
              </Pressable>
            </React.Fragment>
          );
        })}
        <Pressable
          style={({ pressed }) => [s.row, vehicles.length > 0 && s.rowBorder, pressed && { backgroundColor: theme.surfacePressed }]}
          onPress={() => open('vehicle', null)}
        >
          <View style={[s.rowIcon, { backgroundColor: theme.accentSoft }]}>
            <Ionicons name="add" size={18} color={theme.accentText} />
          </View>
          <Text style={[s.rowTitle, { color: theme.accentText }]}>Добавить технику</Text>
        </Pressable>
      </View>

      <PickerSheet
        visible={picker === 'vehicle'}
        title="Техника"
        sections={vehicleItems}
        loading={!fleet}
        searchPlaceholder="Название или номер"
        emptyText={error || 'Нет доступной техники'}
        onSelect={pickVehicle}
        onClose={() => setPicker(null)}
        onDismiss={onDismiss}
      />

      <PickerSheet
        visible={picker === 'driver'}
        title="Водитель"
        sections={driverItems}
        loading={!fleet}
        searchPlaceholder="Фамилия или имя"
        onSelect={pickDriver}
        onClose={() => setPicker(null)}
        onDismiss={onDismiss}
      />
    </>
  );
};
