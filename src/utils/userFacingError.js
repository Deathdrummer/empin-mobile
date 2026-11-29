const isReadableRussianMessage = (value) => (
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 180 &&
  /[А-Яа-яЁё]/.test(value) &&
  !/[{}<>]/.test(value)
);

// Причина отказа — в error, у ошибок полей — в errors. message у отказов — подпись по коду ответа
// («Ошибка валидации!», «Не найдено!»), поэтому он последний
const getServerMessage = (error) => {
  const data = error?.response?.data;
  const candidates = [data?.error];

  if (data?.errors && typeof data.errors === 'object') {
    Object.values(data.errors).forEach((messages) => {
      if (Array.isArray(messages)) candidates.push(messages[0]);
      else candidates.push(messages);
    });
  }

  candidates.push(data?.message);
  return candidates.find(isReadableRussianMessage);
};

export const getUserFacingError = (error, fallback = 'Не удалось выполнить операцию') => {
  const status = error?.response?.status;
  const serverMessage = getServerMessage(error);

  if (serverMessage) return serverMessage;

  if (
    error?.code === 'ECONNABORTED' ||
    error?.code === 'ETIMEDOUT' ||
    error?.message?.toLowerCase?.().includes('timeout')
  ) {
    return 'Сервер не ответил вовремя. Попробуйте ещё раз.';
  }

  if (!error?.response && (error?.request || error?.message === 'Network Error')) {
    return 'Нет связи с сервером';
  }

  switch (status) {
    case 401:
      return 'Сессия истекла';
    case 403:
      return 'Недостаточно прав';
    case 404:
      return 'Данные не найдены';
    case 422:
      return 'Неверные данные';
    case 429:
      return 'Слишком много запросов. Попробуйте немного позже.';
    default:
      return status >= 500 ? 'Сервер временно недоступен. Попробуйте позже.' : fallback;
  }
};

// Неверная пара e-mail и пароль: прежний сервер отвечает 401, новый (как легаси) — 422 с этой ошибкой поля
// email, в том числе уволенному и до «Выслать доступ». Неправильный адрес — другая ошибка поля
const WRONG_CREDENTIALS = 'The provided credentials are incorrect.';

export const getLoginError = (error) => {
  const status = error?.response?.status;
  const wrongPair = status === 401
    || (status === 422 && error.response.data?.errors?.email?.[0] === WRONG_CREDENTIALS);
  return wrongPair ? 'Неверный логин или пароль' : getUserFacingError(error, 'Не удалось войти. Попробуйте ещё раз.');
};
