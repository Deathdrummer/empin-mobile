import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { cachedTask, emitTasksChanged, productionAPI, saveTask, subscribeAccessChanged } from '../services/production';
import { serverNow, subscribeAttendanceResult } from '../services/attendance';
import { confirmRefreshDelay } from '../utils/attendance';
import { useAttendanceConfirm } from './useAttendanceConfirm';

/**
 * Смена и техника в окне согласования отчёта (правки 14.12, задача 13): блок выхода из карточки задания — только
 * согласующему (enabled): при открытии, возврате на экран, смене прав, ответе на подтверждение из очереди и в 10:00, как
 * в карточке. Без связи — из сохранённой карточки (fresh: false). card — карточка, с которой пришёл блок: машины окна
 * берутся из неё (задача 15); ready — первая загрузка закончилась (до неё «Согласовать» не знает, что подтверждать);
 * shift — useAttendanceConfirm
 */
export const useReportShift = ({ taskId, staffId, serverNowIso, enabled }) => {
  const [loaded, setLoaded] = useState({ card: null, fresh: false, ready: false });
  const block = loaded.card?.attendance ?? null;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  // Отрисовать заново в 10:00: без связи перечитанный блок тот же, а кнопка считается по часам
  const [, setTick] = useState(0);
  // Номер последнего изменения блока: ответ запроса, отправленного раньше подтверждения, не возвращает старый блок
  const version = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++version.current;
    try {
      const card = await productionAPI.task(taskId);
      if (mine !== version.current) return;
      setLoaded({ card, fresh: true, ready: true });
      saveTask(taskId, card);
    } catch (error) {
      if (mine !== version.current) return;
      if (error?.response?.status === 404) {
        setLoaded({ card: null, fresh: false, ready: true });
        return;
      }
      const saved = await cachedTask(taskId);
      if (mine !== version.current) return;
      setLoaded((prev) => ({ card: saved ?? prev.card, fresh: false, ready: true }));
    }
  }, [taskId]);

  const shift = useAttendanceConfirm({
    block,
    taskId,
    staffId,
    serverNowIso,
    onChanged: (next) => {
      version.current += 1;
      setLoaded((prev) => ({ card: { ...prev.card, attendance: next }, fresh: true, ready: true }));
      emitTasksChanged([next.date]);
    },
    // Частично применённое (смена засчитана, водитель нет) — значки календаря тоже
    onRefused: () => { reload(); if (block?.date) emitTasksChanged([block.date]); },
  });

  useFocusEffect(useCallback(() => { if (enabledRef.current) reload(); }, [reload]));
  // Отчёт загрузился (или права изменились) и экран стал окном согласующего
  useEffect(() => { if (enabled) reload(); }, [enabled, reload]);
  // Права или состав бригад изменились в ERP (П-ПР-24); подтверждение без связи дошло до сервера (принято или нет)
  useEffect(() => subscribeAccessChanged(() => { if (enabledRef.current) reload(); }), [reload]);
  useEffect(() => subscribeAttendanceResult((item) => { if (item.kind === 'confirm' && enabledRef.current) reload(); }), [reload]);
  // «Подтвердить с 10:00»: в 10:00 по серверному времени блок перечитывается и кнопка становится активной (П-СМ-10)
  useEffect(() => {
    const delay = enabled ? confirmRefreshDelay(block?.confirm_from, serverNowIso, serverNow().getTime()) : null;
    if (delay === null) return undefined;
    const timer = setTimeout(() => {
      setTick((tick) => tick + 1);
      reload();
    }, delay);
    return () => clearTimeout(timer);
  }, [enabled, block, serverNowIso, reload]);

  return { block, card: loaded.card, fresh: loaded.fresh, ready: loaded.ready, shift };
};
