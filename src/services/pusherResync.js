// Событие слушателям мессенджера: подписка на личный канал (снова) действует — перечитать данные
export const RESYNC_EVENT = 'pusher.reconnected';

/**
 * Pusher не повторяет события, пришедшие, пока канал не был подписан: экраны должны перечитать данные. Повод —
 * подписка канала после обрыва соединения (onSubscriptionSucceeded): в момент CONNECTED приватный канал ещё не
 * подписан (подпись запрашивается у сервера, при сбоях — с паузами до 30 с), события до подписки тоже теряются.
 * Первая подписка за сеанс — тоже повод: экраны загрузились раньше неё.
 */
export const createResync = (onResync) => {
  let missed = true;
  return {
    // onConnectionStateChange: в любом состоянии, кроме CONNECTED, события не доходят
    onConnectionState: (current) => {
      if (current !== 'CONNECTED') missed = true;
    },
    onSubscribed: () => {
      if (!missed) return;
      missed = false;
      onResync();
    },
    // Отписка, выход из аккаунта: следующая подписка — снова повод
    reset: () => {
      missed = true;
    },
  };
};
