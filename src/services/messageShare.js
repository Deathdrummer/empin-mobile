import RNShare from 'react-native-share';
import { Directory, File, Paths } from 'expo-file-system';
import Toast from 'react-native-toast-message';
import { normalizeMedia } from '../components/chat/MessageBubble';
import { shortName } from '../utils/chatFormat';
import { plainText } from '../utils/richText';
import { getUserFacingError } from '../utils/userFacingError';
import { restoreStatusBar } from '../utils/statusBar';
import { cachedFileUri } from '../components/ui/CachedImage';
import { shareFileName } from '../utils/shareFile';

/**
 * «Поделиться» в другие приложения (WhatsApp, Telegram, почта, «Файлы»): текст, фото, видео, документы.
 * Файлы сначала скачиваются во временную папку — системное меню передаёт другим приложениям локальные файлы.
 */
const SHARE_DIR = 'share';

// Второе нажатие, пока готовятся файлы, удалило бы папку у первого
let preparing = false;

/** Скачать вложения во временную папку; уже локальные (только что отправленные) берутся как есть */
const downloadMedia = async (media) => {
  const dir = new Directory(Paths.cache, SHARE_DIR);
  if (dir.exists) dir.delete();
  dir.create();

  return Promise.all(media.map(async (item, index) => {
    if (item.uri.startsWith('file://')) return { ...item, localUri: item.uri };
    // Своя папка у каждого файла: получатель видит исходное имя, а одинаковые имена не конфликтуют
    const fileDir = new Directory(dir, String(index));
    fileDir.create();
    const target = new File(fileDir, shareFileName(item, index));
    // Фото, уже показанное в чате, копируется из кэша телефона (с нормальным именем) — без загрузки
    const cached = item.type === 'image' ? await cachedFileUri(item.uri) : item.uri;
    if (cached.startsWith('file:')) {
      try {
        await new File(cached).copy(target);
        return { ...item, localUri: target.uri };
      } catch {
        // Не скопировалось — скачаем
      }
    }
    const downloaded = await File.downloadFileAsync(item.uri, target);
    return { ...item, localUri: downloaded.uri };
  }));
};

/**
 * Текст сообщений для пересылки наружу. Одно сообщение — как есть; несколько — с авторами,
 * как при копировании в Telegram.
 */
export const messagesText = (messages, { withAuthors = messages.length > 1 } = {}) => messages
  .map((message) => {
    const text = message.type === 'poll' && message.poll
      ? [`Опрос: ${message.poll.question}`, ...(message.poll.options || []).map((option) => `— ${option.text ?? option}`)].join('\n')
      : plainText(message.message || '').trim();
    if (!text) return null;
    return withAuthors && message.from ? `${shortName(message.from)}:\n${text}` : text;
  })
  .filter(Boolean)
  .join('\n\n');

/** Поделиться сообщениями: текст и все вложения одним системным меню */
export const shareMessages = async (messages) => {
  const media = messages.flatMap((message) => normalizeMedia(message.media));
  const message = messagesText(messages);
  if ((!media.length && !message) || preparing) return;

  try {
    if (!media.length) {
      await RNShare.open({ message, failOnCancel: false });
      return;
    }

    preparing = true;
    Toast.show({ type: 'info', text1: 'Готовим файлы…', position: 'top', visibilityTime: 1500 });
    const files = await downloadMedia(media).finally(() => {
      preparing = false;
    });
    const types = [...new Set(files.map((file) => file.mime_type || file.mimeType).filter(Boolean))];

    // Без filenames: на Android библиотека считает путь папкой, дописывает к нему имя и передаёт
    // несуществующий файл. Один файл — через url: его принимают и приложения без отправки нескольких
    await RNShare.open({
      ...(files.length === 1 ? { url: files[0].localUri } : { urls: files.map((file) => file.localUri) }),
      type: types.length === 1 ? types[0] : undefined,
      message: message || undefined,
      failOnCancel: false,
    });
  } catch (error) {
    Toast.show({ type: 'error', text1: 'Не удалось поделиться', text2: getUserFacingError(error, 'Попробуйте ещё раз.'), position: 'top' });
  } finally {
    // Системное меню на Android показывает строку состояния — приложение работает без неё
    restoreStatusBar();
  }
};

/** Поделиться одним файлом (из просмотра фото или видео) */
export const shareMediaItem = (item) => shareMessages([{ media: [item] }]);
