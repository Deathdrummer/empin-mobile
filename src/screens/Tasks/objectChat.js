import Toast from 'react-native-toast-message';
import { messengerAPI } from '../../services/api';
import { getUserFacingError } from '../../utils/userFacingError';
import { isOfflineError, objectTitle } from '../../utils/tasks';

/**
 * Чат объекта поверх текущего экрана: с карточки плана (меню и счётчик) и из шторки задания (задача 24); без связи
 * или при ошибке — уведомление
 */
export const openObjectChat = async (navigation, object) => {
  try {
    const data = await messengerAPI.openObjectChat(object.id);
    navigation.navigate('Chat', { chatType: 'object', chatId: data.chat_id, title: objectTitle(object) });
  } catch (error) {
    Toast.show({
      type: 'error',
      text1: 'Не удалось открыть чат',
      text2: isOfflineError(error) ? 'Нет связи' : getUserFacingError(error, 'Попробуйте ещё раз.'),
      position: 'top',
    });
  }
};
