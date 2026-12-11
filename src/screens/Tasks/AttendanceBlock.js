import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import Toast from 'react-native-toast-message';
import { Ionicons } from '@expo/vector-icons';
import { DialogButton } from '../../components/ui/Dialog';
import { serverNow, submitAttendance, useAttendanceOutbox } from '../../services/attendance';
import {
  brigadeStatus, checkedCrew, confirmAllowed, confirmBody, confirmButton, driverStatus, pendingConfirm, personMarks,
} from '../../utils/attendance';
import { shortName } from '../../utils/tasks';
import { getUserFacingError } from '../../utils/userFacingError';

/**
 * Блок «Выход» в карточке задания (П-ЗД-39…43): видимый состав бригады на дату, водитель задания, статусы.
 * Подтверждающий снимает лишних и нажимает «Подтвердить» (с 10:00, и без связи — по серверным часам); добавить
 * человека нельзя. serverNowIso — серверное «сейчас» с поясом организации
 */
export const AttendanceBlock = ({ s, theme, block, taskId, staffId, serverNowIso, onChanged }) => {
  const outbox = useAttendanceOutbox(staffId);
  // Подтверждение без связи ждёт отправки: «Подтверждено» — у того, что подтверждали (состав, водитель)
  const waiting = pendingConfirm(outbox, taskId);
  const pending = !!waiting;
  const brigade = block?.brigade;
  const driver = block?.driver;
  // Снятые подтверждающим: карточка перечитывается и при открытом блоке
  const [unchecked, setUnchecked] = useState([]);
  const [driverChecked, setDriverChecked] = useState(true);
  const [busy, setBusy] = useState(false);

  if (!block) return null;
  const checked = checkedCrew(block, unchecked);
  const nowMs = serverNow().getTime();
  const can = { brigade: confirmAllowed(brigade, block, serverNowIso, nowMs), driver: confirmAllowed(driver, block, serverNowIso, nowMs) };
  const canConfirm = !pending && (can.brigade || can.driver);
  const button = confirmButton(block, canConfirm, pending, serverNowIso, nowMs);
  const toggle = (id) => setUnchecked((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));

  const confirm = async () => {
    setBusy(true);
    try {
      const result = await submitAttendance({
        kind: 'confirm', taskId, body: confirmBody(block, checked, driverChecked, can), staffId, date: block.date,
      });
      if (result.data?.attendance) onChanged(result.data.attendance);
      Toast.show({ type: 'success', text1: 'Подтверждено', position: 'top' });
    } catch (error) {
      Toast.show({ type: 'error', text1: 'Не подтверждено', text2: getUserFacingError(error, 'Попробуйте ещё раз.'), position: 'top' });
    } finally {
      setBusy(false);
    }
  };

  const Check = ({ on }) => <Ionicons name={on ? 'checkbox' : 'square-outline'} size={22} color={on ? theme.accent : theme.textMuted} />;

  return (
    <>
      <Text style={s.sectionTitle}>Выход</Text>
      <View style={[s.card, s.cardNoGap]}>
        {brigade ? (
          <>
            <View style={s.row}>
              <View style={[s.rowIcon, { backgroundColor: '#1F7FA8' }]}>
                <Ionicons name="people" size={16} color="#FFFFFF" />
              </View>
              <View style={s.rowBody}>
                <Text style={s.rowTitle}>{brigade.name}</Text>
                <Text style={s.rowSub}>{waiting?.brigade ? 'Подтверждено' : brigadeStatus(brigade)}</Text>
                {brigade.declared_by ? <Text style={s.rowSub}>{`Заявил состав: ${shortName(brigade.declared_by.name)}`}</Text> : null}
                {brigade.changed_by ? <Text style={s.rowSub}>{`Изменено: ${shortName(brigade.changed_by.name)}`}</Text> : null}
              </View>
              {waiting?.brigade ? <Ionicons name="cloud-offline-outline" size={18} color={theme.textSecondary} /> : null}
            </View>
            {(brigade.crew || []).length ? brigade.crew.map((person) => {
              const selectable = can.brigade && !pending && person.in_crew !== false;
              const marks = personMarks(person);
              return (
                <Pressable
                  key={person.id}
                  style={[s.row, s.rowBorder]}
                  onPress={selectable ? () => toggle(person.id) : undefined}
                  disabled={!selectable}
                  accessibilityRole={selectable ? 'checkbox' : undefined}
                  accessibilityState={selectable ? { checked: checked.includes(person.id) } : undefined}
                >
                  {can.brigade && !pending ? <Check on={selectable && checked.includes(person.id)} /> : null}
                  <View style={s.rowBody}>
                    <Text style={[s.rowTitle, person.in_crew === false && s.muted]}>{shortName(person.name)}</Text>
                    {marks.length ? <Text style={s.rowSub}>{marks.join(', ')}</Text> : null}
                  </View>
                </Pressable>
              );
            }) : (
              <View style={[s.row, s.rowBorder]}>
                <Text style={[s.rowTitle, s.muted]}>Нет отметившихся</Text>
              </View>
            )}
          </>
        ) : null}

        {driver ? (
          <Pressable
            style={[s.row, brigade && s.rowBorder]}
            onPress={can.driver && !pending ? () => setDriverChecked((on) => !on) : undefined}
            disabled={!can.driver || pending}
          >
            {can.driver && !pending ? <Check on={driverChecked} /> : (
              <View style={[s.rowIcon, { backgroundColor: '#4E7A2B' }]}>
                <Ionicons name="car" size={16} color="#FFFFFF" />
              </View>
            )}
            <View style={s.rowBody}>
              <Text style={s.rowTitle}>{shortName(driver.name)}</Text>
              <Text style={s.rowSub}>{`Водитель · ${waiting?.driver ? 'Подтверждено' : driverStatus(driver)}`}</Text>
              {personMarks(driver).length ? <Text style={s.rowSub}>{personMarks(driver).join(', ')}</Text> : null}
            </View>
            {waiting?.driver ? <Ionicons name="cloud-offline-outline" size={18} color={theme.textSecondary} /> : null}
          </Pressable>
        ) : null}

        {button ? (
          <View style={[s.row, s.rowBorder]}>
            <DialogButton
              title={button.title}
              variant="primary"
              onPress={confirm}
              disabled={button.disabled}
              loading={busy}
            />
          </View>
        ) : null}
      </View>
    </>
  );
};
