/**
 * План-график без React (п. 6.4, 9.1): окно дней вокруг открытого, дни после неудачной загрузки, версия прав из ответа
 * календаря
 */
import { addDays, dayRange, isOfflineError } from './tasks.js';

/** Окно вокруг дня: план-график подгружает его заранее и держит для работы без связи */
export const daysAround = (date, preloadDays) => dayRange(addDays(date, -preloadDays), addDays(date, preloadDays));

/**
 * Что перечитать сразу, когда задания изменились: окно вокруг открытого дня, одним запросом. Даты изменённых заданий в
 * запрос не добавляются: в окне они и так есть, а вне окна их метки загрузки сброшены, и день загрузится при открытии.
 * Вместе с окном далёкая дата растянула бы период дальше 31 дня, а такой сервер не отдаёт (422)
 */
export const reloadAfterChange = (changedDates, current, preloadDays) => daysAround(current, preloadDays);

/**
 * Подставить ли сохранённые задания с пометкой «Нет связи»: без связи и при сбое сервера (5xx — перезапуск, перегрузка).
 * Отказ по самому запросу (4xx, например период длиннее 31 дня) — прежние данные без пометки
 */
export const savedOnFailure = (error) => isOfflineError(error) || (error?.response?.status ?? 0) >= 500;

/**
 * Дни после неудачной загрузки. Нет связи — сохранённые задания с пометкой «Нет связи», а у ещё не загруженного дня без
 * сохранённых — «ещё не загружался»; загруженный без сохранённых остаётся как был. Сервер отказал — связь есть, прежние
 * данные остаются без пометки
 *
 * @param {Record<string, object>} prev дни на экране
 * @param {string[]} dates дни запроса
 * @param {{ offline: boolean, filtered: boolean, savedOf: (date: string) => ({ items: object[] } | undefined) }} options
 */
export const failedDays = (prev, dates, { offline, filtered, savedOf }) => {
  if (!offline) return prev;
  const next = { ...prev };
  dates.forEach((date) => {
    const saved = savedOf(date);
    if (saved) next[date] = { items: saved.items, filtered, offline: true };
    else if (!prev[date]?.items) next[date] = { items: undefined, filtered, offline: true };
  });
  return next;
};

/**
 * Права в «кто я» устарели: календарь ответил с другой версией прав — её меняет любая выдача, правка и отзыв права в ERP
 * (П-ПР-24). Без Pusher события о смене доступа нет, и это единственный признак. Пока «кто я» загружается, не
 * сравниваем: его ответ и так принесёт права. Ответ без версии — не признак
 */
export const rightsOutdated = (me, version, meLoading = false) => !meLoading && !!me && !!version && me.rights_version !== version;
