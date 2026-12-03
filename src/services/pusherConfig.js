export const PUSHER_APP_KEY = process.env.EXPO_PUBLIC_PUSHER_APP_KEY ?? '88f644943a85b36b115e';
export const PUSHER_CLUSTER = process.env.EXPO_PUBLIC_PUSHER_CLUSTER ?? 'eu';

// Проект Pusher общий со старым сервером (empin-pro.ru), а номера сотрудников у серверов разные: каналы нового
// сервера — с префиксом pro-, чтобы события одного человека не приходили другому с тем же номером. Сервер — тот же
// PUSHER_CHANNEL_PREFIX; при расхождении подпись канала отвечает 403
const channelPrefix = process.env.EXPO_PUBLIC_PUSHER_CHANNEL_PREFIX ?? 'pro-';

export const userChannel = (staffId) => `private-${channelPrefix}user.${staffId}`;

// Подпись канала не получена из-за сбоя сервера или связи — повтор с растущей паузой, дальше раз в 30 с
const AUTH_RETRY_DELAYS_MS = [2000, 5000, 10000, 20000, 30000];

export const authRetryDelay = (attempt) => AUTH_RETRY_DELAYS_MS[Math.min(attempt, AUTH_RETRY_DELAYS_MS.length - 1)];

// Повторять при временных ответах (сервер перезапускается, перегружен); отказ в доступе не повторять
export const isRetryableAuthStatus = (status) => status === 408 || status === 429 || status >= 500;

// Соединение разорвано, а клиент Pusher сам больше не подключается (Android сдаётся после 6 попыток): снова — только на экране
export const needsReconnect = (connectionState, appState) => connectionState === 'DISCONNECTED' && appState === 'active';

// Повторное подключение Pusher: при разрыве на экране — с растущей паузой, по одному повтору, при возврате на экран — сразу
export const createReconnect = ({ connect, appState, setTimer = setTimeout, clearTimer = clearTimeout }) => {
  let stopped = true;
  let state = null;
  let attempt = 0;
  let timer = null;
  const cancel = () => {
    clearTimer(timer);
    timer = null;
  };
  // Условие проверяется и в срок повтора: приложение могло уйти в фон
  const run = () => {
    cancel();
    if (!stopped && needsReconnect(state, appState())) connect();
  };
  return {
    start: () => {
      cancel();
      stopped = false;
      state = null;
      attempt = 0;
    },
    // Выход из аккаунта: разрыв соединения при выходе — не повод подключаться снова
    stop: () => {
      cancel();
      stopped = true;
    },
    // onConnectionStateChange из pusher.init
    onConnectionState: (current) => {
      state = current;
      if (current === 'CONNECTED') attempt = 0;
      if (stopped || timer || !needsReconnect(current, appState())) return;
      timer = setTimer(run, authRetryDelay(attempt));
      attempt += 1;
    },
    onAppState: (next) => {
      if (next === 'active') run();
    },
  };
};

// События звонков в личном канале → обработчики subscribeToCalls
export const CALL_EVENTS = new Map([
  ['call.accepted', 'onCallAccepted'],
  ['call.rejected', 'onCallRejected'],
  ['call.cancelled', 'onCallCancelled'],
  ['call.ended', 'onCallEnded'],
  // Собеседник удержал звонок или вернулся к нему
  ['call.held', 'onCallHeld'],
  // Входящий принят на одном из устройств сотрудника: { call_id, installation_id }
  ['call.answered_elsewhere', 'onCallAnsweredElsewhere'],
]);
