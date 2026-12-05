/**
 * Загрузка с сервера по очереди и без потерь. Вызов во время идущей загрузки не отбрасывается: её ответ мог
 * не застать изменение, о котором только что сообщило событие, — после неё загрузка выполняется ещё раз
 * (как invalidateQueries в вебе). Вызовы, пришедшие за время одной загрузки, сливаются в одну следующую:
 * merge(накопленные, новые) — её параметры. Возвращает обещание результата той загрузки, которая выполнит вызов.
 */
export const createLoadQueue = (load, merge = (queued, latest) => latest) => {
  let busy = false;
  let next = null;

  const start = (args) => {
    busy = true;
    return (async () => {
      try {
        return await load(...args);
      } finally {
        busy = false;
        if (next) {
          const queued = next;
          next = null;
          queued.resolve(start(queued.args));
        }
      }
    })();
  };

  return (...args) => {
    if (!busy) return start(args);
    if (next) {
      next.args = merge(next.args, args);
      return next.promise;
    }
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    next = { args, promise, resolve };
    return promise;
  };
};
