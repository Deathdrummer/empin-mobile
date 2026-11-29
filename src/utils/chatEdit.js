/**
 * Пункты «Изменить» и «Удалить у всех» — у своего сообщения при праве. Сообщение задания в чате объекта
 * сервер помечает can_edit (не удалено, срок «Менять свои сообщения» не прошёл): при false пунктов нет.
 * Без поля (старый сервер, обычные сообщения) — как раньше, по праву.
 */
export const canChangeMessage = (message, mine, permitted) => Boolean(mine && permitted) && message?.can_edit !== false;

/**
 * Правка сохранена: снять режим правки и очистить поле — только если текст за время запроса не меняли. Изменили —
 * правка продолжается, и следующее «Отправить» сохранит новый текст, а не отправит его новым сообщением
 */
export const finishesEdit = (currentText, savedText) => currentText === savedText;

/**
 * Удаление частями (по одному сообщению или пачками): что удалить не удалось и ошибка сервера — для причины в тексте
 * отказа. remove получает часть и бросает при отказе
 */
export const removeInParts = async (parts, remove) => {
  const failed = [];
  let error = null;
  for (const part of parts) {
    try {
      await remove(part);
    } catch (reason) {
      failed.push(...part);
      error = reason;
    }
  }
  return { failed, error };
};
