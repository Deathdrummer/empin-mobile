// Звонок закончился не здесь (собеседник отклонил исходящий, вызываемый принял на другом устройстве): чистая логика

const present = (id) => id != null && id !== '';
const sameId = (a, b) => present(a) && present(b) && String(a) === String(b);

/** iPhone: ссылка на системный звонок CallKit после окончания звонка callId — ссылку на другой звонок не трогаем */
export const releaseSystemCall = (systemCallId, callId) => (sameId(systemCallId, callId) ? null : systemCallId);

/** Экран «Отклонён» закрывается через 3 с, только если за это время не начался другой звонок (входящий или исходящий) */
export const canCloseRejectedCall = (rejectedCallId, { status, callId, incomingCallId } = {}) => {
  const other = [callId, incomingCallId].some((id) => id != null && !sameId(id, rejectedCallId));
  return !other && (status == null || status === 'idle');
};

/** Где принят звонок по установке из события Pusher: 'here' — этот телефон, 'other' — другой, null — неизвестно */
export const answeredOn = (installationId, ownInstallationId) => {
  if (!present(installationId) || !present(ownInstallationId)) return null;
  return sameId(installationId, ownInstallationId) ? 'here' : 'other';
};

/** iPhone: на уведомление о звонке нажали позже 90 с от его прихода — звонок не открываем (оба времени — часы телефона, у iOS в секундах) */
export const isStaleCallTap = (data, notificationDateSec, nowMs, maxAgeSec = 90) => {
  const sentAt = Number(notificationDateSec);
  return data?.type === 'incoming_call' && notificationDateSec != null && Number.isFinite(sentAt)
    && nowMs / 1000 - sentAt > maxAgeSec;
};

/** Android: окно звонка из push (index.js) записано в @pendingCall — закрывать, если оно звонка callId или не записано */
export const isPendingWindowOf = (stored, callId) => {
  let pendingId = null;
  try {
    pendingId = stored ? JSON.parse(stored)?.callId : null;
  } catch {}
  return !pendingId || String(pendingId) === String(callId);
};
