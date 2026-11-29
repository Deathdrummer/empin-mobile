/**
 * Push «Производства» (выходы, задания, отчёты; п. 9.3): сервер шлёт data { type: 'production_notice', notice_id,
 * kind, task_id } с заголовком и текстом. Чистые помощники без React Native: что показать и куда вести по нажатию
 */

const PRODUCTION_NOTICE = 'production_notice';
// Прежний исполнитель теряет доступ к заданию (П-ЗД-32): его уведомление в задание не ведёт, как плашка на плане-графике
const TASK_EXECUTOR_CHANGED = 'task_executor_changed';

export const isProductionNotice = (data) => data?.type === PRODUCTION_NOTICE;

/**
 * Локальное уведомление Android: заголовок и текст — из FCM notification (push с заголовком), из данных Expo
 * (title, message) или push_title / push_body (push только данными). null — не наш push или показывать нечего
 */
export const productionNotification = (remoteMessage, data) => {
  if (!isProductionNotice(data)) return null;
  const raw = remoteMessage?.data ?? {};
  const title = remoteMessage?.notification?.title || raw.title || data.push_title || '';
  const body = remoteMessage?.notification?.body || raw.message || data.push_body || '';
  if (!title && !body) return null;
  return {
    // Повторная доставка того же push не создаёт второе уведомление
    identifier: data.notice_id ? `production-notice-${data.notice_id}` : undefined,
    content: { title, body, data, sound: 'default' },
  };
};

/** Фон Android: push с заголовком (FCM notification) уже показала система, свой — только у push только данными */
export const presentInBackground = (remoteMessage, data) => isProductionNotice(data) && !remoteMessage?.notification;

/**
 * Куда вести по нажатию — как плашка на плане-графике: в задание по task_id, кроме смены исполнителя; без задания —
 * на план-график. null — не наш push
 */
/**
 * Как открыть задание по нажатию: открыта карточка этого же задания — заменить её свежей, иначе поверх текущего экрана.
 * Повторное нажатие не плодит одинаковые карточки, и «Назад» не показывает то же задание ещё раз
 */
export const taskOpenAction = (currentRoute, taskId) => (
  currentRoute?.name === 'Task' && Number(currentRoute.params?.taskId) === Number(taskId) ? 'replace' : 'push'
);

export const productionNoticeTarget = (data) => {
  if (!isProductionNotice(data)) return null;
  const taskId = Number(data.task_id);
  if (!(taskId > 0) || data.kind === TASK_EXECUTOR_CHANGED) return { screen: 'Timesheet' };
  return { screen: 'Task', params: { taskId } };
};
