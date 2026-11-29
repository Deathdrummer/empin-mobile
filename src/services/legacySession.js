// Переход со старого сервера. Сборки до a78711d входили на empin-pro.ru и хранили token без отметки сервера.
// Новый сервер отвечает на такой token 401, а старый продолжает слать на телефон push сообщений и звонков,
// пока у него есть токены этого телефона. Один раз снимаем их там и закрываем сессию (empin-backend:
// routes/api/api.php, MessengerCallController unregisterPushToken / unregisterVoipToken, AuthController logout).

export const LEGACY_API_BASE_URL = 'https://empin-pro.ru/api';

/** База API, выдавшая token: сохраняется при входе, убирается вместе с сессией */
export const TOKEN_SERVER_STORAGE_KEY = '@tokenServer';

const CLEARED_STORAGE_KEY = '@legacySessionCleared';
// Expo-токен телефона сохраняет pushNotifications.ts
const EXPO_PUSH_TOKEN_STORAGE_KEY = '@expoPushToken';
const NEW_SERVER = /^https:\/\/empin-pro\.com\//;
const TIMEOUT_MS = 5000;

// Ошибка чтения — как нет токена
const readSafely = (read) => Promise.resolve().then(read).catch(() => null);

const send = async (fetchFn, token, method, path, body, timeoutMs) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    await fetchFn(`${LEGACY_API_BASE_URL}${path}`, {
      method,
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body && JSON.stringify(body),
      signal: controller.signal,
    });
    return true;
  } catch (_error) {
    // Нет связи, старый сервер выключен или не ответил вовремя
    return false;
  } finally {
    clearTimeout(timer);
  }
};

const run = async ({ storage, apiBase, getVoipToken, fetch: fetchFn, timeoutMs = TIMEOUT_MS }) => {
  try {
    if (!NEW_SERVER.test(apiBase)) return;
    const [token, server, cleared] = await Promise.all([
      storage.getItem('token'),
      storage.getItem(TOKEN_SERVER_STORAGE_KEY),
      storage.getItem(CLEARED_STORAGE_KEY),
    ]);
    if (!token || server || cleared) return;

    const [pushToken, voipToken] = await Promise.all([
      readSafely(() => storage.getItem(EXPO_PUSH_TOKEN_STORAGE_KEY)),
      readSafely(getVoipToken),
    ]);
    // Сначала токены телефона: после выхода сервер запрос не примет, а сам выход снимает их
    // только у входа с installation_id
    await Promise.all([
      pushToken && send(fetchFn, token, 'DELETE', '/messenger/calls/push-token', { token: pushToken }, timeoutMs),
      voipToken && send(fetchFn, token, 'DELETE', '/messenger/calls/voip-token', { token: voipToken }, timeoutMs),
    ]);
    const answered = await send(fetchFn, token, 'POST', '/auth/logout', undefined, timeoutMs);
    // Старый сервер не ответил (нет связи) — повтор при следующем запуске
    if (answered) await storage.setItem(CLEARED_STORAGE_KEY, '1');
  } catch (_error) {
    // Запуск и вход от этого не зависят
  }
};

let running = null;

/**
 * Запуск приложения на empin-pro.com с сохранённым входом старого сервера: один раз снять на empin-pro.ru
 * Expo- и VoIP-токен телефона, затем выйти. Ошибки не пробрасывает; одновременные вызовы — одна очистка.
 */
export const clearLegacySession = (options) => {
  if (!running) running = run(options).finally(() => { running = null; });
  return running;
};
