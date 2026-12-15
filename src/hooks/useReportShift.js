import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { cachedTask, emitTasksChanged, productionAPI, saveTask, subscribeAccessChanged } from '../services/production';
import { serverNow, subscribeAttendanceResult } from '../services/attendance';
import { confirmRefreshDelay } from '../utils/attendance';
import { useAttendanceConfirm } from './useAttendanceConfirm';

/**
 * Смена и техника в окне согласования отчёта (правки 14.12, задача 13): блок выхода из карточки задания — только
 * согласующему (enabled): при открытии, возврате на экран, смене прав, ответе на подтверждение из очереди и в 10:00, как
 * в карточке. Без связи — из сохранённой карточки (fresh: false). ready — первая загрузка закончилась (до неё
 * «Согласовать» не знает, что подтверждать); shift — useAttendanceConfirm
 */
export const useReportShift = ({ taskId, staffId, serverNowIso, enabled }) => {
  const [loaded, setLoaded] = useState({ block: null, fresh: false, ready: false });
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  // Отрисовать заново в 10:00: без связи перечитанный блок тот же, а кнопка считается по часам
  const [, setTick] = useState(0);

  const reload = useCallback(async () => {
    try {
      const card = await productionAPI.task(taskId);
      setLoaded({ block: card.attendance ?? null, fresh: true, ready: true });
      saveTask(taskId, card);
    } catch (error) {
      if (error?.response?.status === 404) {
        setLoaded({ block: null, fresh: false, ready: true });
        return;
      }
      const saved = await cachedTask(taskId);
      setLoaded((prev) => ({ block: saved ? saved.attendance ?? null : prev.block, fresh: false, ready: true }));
    }
  }, [taskId]);

  const shift = useAttendanceConfirm({
    block: loaded.block,
    taskId,
    staffId,
    serverNowIso,
    onChanged: (block) => { setLoaded({ block, fresh: true, ready: true }); emitTasksChanged([block.date]); },
    onRefused: reload,
  });

  useFocusEffect(useCallback(() => { if (enabledRef.current) reload(); }, [reload]));
  // Отчёт загрузился (или права изменились) и экран стал окном согласующего
  useEffect(() => { if (enabled) reload(); }, [enabled, reload]);
  // Права или состав бригад изменились в ERP (П-ПР-24); подтверждение без связи дошло до сервера (принято или нет)
  useEffect(() => subscribeAccessChanged(() => { if (enabledRef.current) reload(); }), [reload]);
  useEffect(() => subscribeAttendanceResult((item) => { if (item.kind === 'confirm' && enabledRef.current) reload(); }), [reload]);
  // «Подтвердить с 10:00»: в 10:00 по серверному времени блок перечитывается и кнопка становится активной (П-СМ-10)
  useEffect(() => {
    const delay = enabled ? confirmRefreshDelay(loaded.block?.confirm_from, serverNowIso, serverNow().getTime()) : null;
    if (delay === null) return undefined;
    const timer = setTimeout(() => {
      setTick((tick) => tick + 1);
      reload();
    }, delay);
    return () => clearTimeout(timer);
  }, [enabled, loaded.block, serverNowIso, reload]);

  return { block: loaded.block, fresh: loaded.fresh, ready: loaded.ready, shift };
};
