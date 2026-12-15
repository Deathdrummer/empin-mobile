import { useState } from 'react';
import Toast from 'react-native-toast-message';
import { serverNow, submitAttendance, useAttendanceOutbox } from '../services/attendance';
import {
  blockDrivers, checkedCrew, checkedDrivers, confirmAllowed, confirmBody, confirmButton, pendingConfirm,
} from '../utils/attendance';
import { getUserFacingError } from '../utils/userFacingError';

/**
 * Подтверждение выхода смены и водителей (П-ЗД-39…43, П-СМ-10…13а) — в карточке задания и в окне согласования отчёта
 * (правки 14.12, задачи 13, 15). Подтверждающий снимает лишних (добавить нельзя) и нажимает «Подтвердить» (с 10:00, и
 * без связи — по серверным часам). block — блок выхода карточки задания, serverNowIso — серверное «сейчас» с поясом
 * организации; onChanged — блок из ответа сервера, onRefused — подтверждение не принято
 */
export const useAttendanceConfirm = ({ block, taskId, staffId, serverNowIso, onChanged, onRefused }) => {
  const outbox = useAttendanceOutbox(staffId);
  // Подтверждение без связи ждёт отправки: «Подтверждено» — у того, что подтверждали (состав, водители)
  const waiting = pendingConfirm(outbox, taskId, block);
  const pending = !!waiting;
  // Снятые подтверждающим: карточка перечитывается и при открытом блоке
  const [unchecked, setUnchecked] = useState([]);
  const [uncheckedDrivers, setUncheckedDrivers] = useState([]);
  const [busy, setBusy] = useState(false);

  const checked = checkedCrew(block, unchecked);
  const driverIds = checkedDrivers(block, uncheckedDrivers);
  const nowMs = serverNow().getTime();
  const can = {
    brigade: confirmAllowed(block?.brigade, block, serverNowIso, nowMs),
    // id водителей, которых можно подтвердить
    drivers: blockDrivers(block).filter((driver) => confirmAllowed(driver, block, serverNowIso, nowMs)).map((driver) => driver.id),
  };
  const button = confirmButton(block, !pending && (can.brigade || can.drivers.length > 0), pending, serverNowIso, nowMs);

  /** Отправить подтверждение: ответ сервера ({data}), без связи — в очереди ({queued}); не принято — null и причина */
  const submit = async (body) => {
    setBusy(true);
    try {
      const result = await submitAttendance({ kind: 'confirm', taskId, body, staffId, date: block.date });
      if (result.data?.attendance) onChanged(result.data.attendance);
      return result;
    } catch (error) {
      Toast.show({ type: 'error', text1: 'Не подтверждено', text2: getUserFacingError(error, 'Попробуйте ещё раз.'), position: 'top' });
      onRefused?.();
      return null;
    } finally {
      setBusy(false);
    }
  };

  return {
    waiting,
    pending,
    can,
    checked,
    checkedDrivers: driverIds,
    button,
    busy,
    toggle: (id) => setUnchecked((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id])),
    toggleDriver: (id) => setUncheckedDrivers((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id])),
    submit,
    confirm: () => submit(confirmBody(block, checked, driverIds, can)),
  };
};
