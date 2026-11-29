/**
 * Опоздавший ответ initiate: попытку отменили, пока шёл запрос, а звонок на сервере уже создан — его нужно
 * отменить, иначе у собеседника он продолжит звонить. Повторный вызов того же собеседника за 30 с сервер
 * отдаёт тем же звонком, поэтому при более новой попытке звонок отменяется только после её ответа и только
 * если ей достался другой. newer — звонок более новой попытки (Promise с call_id или null, не отклоняется);
 * её нет — отмена сразу.
 */
export const cancelLateCall = async (callId, newer, cancel) => {
  if (newer && String(await newer) === String(callId)) return;
  cancel(callId);
};

/**
 * Звонок более новой попытки, которой сервер мог отдать тот же звонок: только к тому же собеседнику (сервер
 * повторяет звонок паре звонящий–собеседник). latest и own — { calleeId, callId: Promise }; иначе null.
 */
export const newerAttemptCall = (latest, own) => (
  latest && latest !== own && String(latest.calleeId) === String(own.calleeId) ? latest.callId : null
);
