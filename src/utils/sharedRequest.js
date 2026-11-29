/**
 * Один ответ на несколько потребителей на короткое время: шторки выбора исполнителя и затем объекта берут один запрос, а
 * ответ старше maxAgeMs запрашивается заново — в ERP данные могли измениться (бригаду расформировали или создали).
 * Ошибка не запоминается; reset — забыть ответ сразу. Часы, переведённые назад, тоже дают новый запрос
 *
 * @param {() => Promise<any>} fetch
 * @param {number} maxAgeMs
 * @param {() => number} [now]
 */
export const createSharedRequest = (fetch, maxAgeMs, now = Date.now) => {
  let entry = null;
  const fresh = () => {
    const age = now() - entry.at;
    return age >= 0 && age < maxAgeMs;
  };
  return {
    get: () => {
      if (!entry || !fresh()) {
        const promise = fetch().catch((error) => {
          // Сброшенный или уже заменённый ответ не трогаем
          if (entry?.promise === promise) entry = null;
          throw error;
        });
        entry = { promise, at: now() };
      }
      return entry.promise;
    },
    reset: () => { entry = null; },
  };
};
