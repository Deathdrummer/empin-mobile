import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Animated,
  Image,
  Linking,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import Toast from 'react-native-toast-message';
import { AudioModule, RecordingPresets, setAudioModeAsync, useAudioRecorder } from 'expo-audio';
import { isCallAudioActive, onCallAudioChange } from '../../services/callAudioState';
import { allowHapticsDuringRecording } from '../../services/iosVoip';
import { buildWaveform, levelFromDb } from '../../utils/waveform';
import { toggleFormat } from '../../utils/richText';
import { formatDuration, fullName, shortName } from '../../utils/chatFormat';
import { AttachmentSheet, takePhoto } from './AttachmentSheet';
import { Avatar } from './Avatar';
import { GlassView } from '../ui/GlassView';
import { pauseVoice, registerVoiceRecorder } from '../../services/voicePlayer';

// Подложка элемента в «плавающем» режиме — отдельное стекло (как в Telegram), иначе обычный View
const GlassSurface = (props) => <GlassView lite {...props} />;

const TYPING_THROTTLE_MS = 3000;
const CANCEL_DISTANCE = 90;
// Вверх на столько — запись фиксируется, палец можно отпустить
const LOCK_DISTANCE = 70;
// Короче — не отправляется и ничего не показывает (случайное касание микрофона)
const MIN_VOICE_SECONDS = 1.2;
const RECORDING_OPTIONS = { ...RecordingPresets.HIGH_QUALITY, isMeteringEnabled: true };
// Громкость для «волны» — каждые 50 мс, как в вебе: короткая запись (меньше ~3 с) — меньше 63 точек, её волна не
// растягивается (VoiceMessage)
const LEVEL_TICK_MS = 50;
// Касание микрофона засчитывается и чуть левее кнопки (к полю ввода), корзины записи — правее значка
const MIC_HIT_SLOP = { top: 10, bottom: 10, left: 12, right: 8 };
const TRASH_HIT_SLOP = { top: 10, bottom: 10, left: 10, right: 14 };
const MAX_SUGGESTIONS = 5;

// Набирается упоминание: «… @Сам» в конце текста
const MENTION_QUERY = /(^|\s)@([^\s@]*)$/;

const MONOSPACE = Platform.select({ ios: 'Menlo', default: 'monospace' });
// Панель над полем, пока в нём выделен текст (как «Форматирование» в Telegram)
const FORMATS = [
  { token: '**', title: 'Ж', label: 'Жирный', style: { fontWeight: '800' } },
  { token: '__', title: 'К', label: 'Курсив', style: { fontStyle: 'italic', fontWeight: '600' } },
  { token: '~~', title: 'З', label: 'Зачёркнутый', style: { textDecorationLine: 'line-through', fontWeight: '600' } },
  { token: '`', title: 'Моно', label: 'Моноширинный', style: { fontFamily: MONOSPACE, fontSize: 14 } },
  { token: '||', title: 'Скрыть', label: 'Скрытый текст', style: { fontSize: 14 } },
];

// nativeID поля ввода: по нему KeyboardGestureArea на iOS продлевает зону захвата клавиатуры до верха панели ввода
export const COMPOSER_INPUT_ID = 'chat-composer-input';

const isVideoAsset = (asset) => asset.type === 'video' || asset.mimeType?.startsWith('video/');
const isImageAsset = (asset) => asset.type === 'image' || asset.mimeType?.startsWith('image/');

/**
 * Панель ввода как в мессенджерах: скрепка, поле с камерой, микрофон/отправка.
 * Микрофон: удерживать — запись, отпустить — отправить, сдвинуть влево — отмена,
 * вверх — запись фиксируется (как в Telegram): дальше «Удалить» или «Отправить».
 * В группе «@» показывает участников для упоминания; onCreatePoll добавляет «Опрос» во вложения.
 * floating — без своей панели: скрепка, поле, запись, ответ и подсказки — отдельные «стеклянные» элементы над лентой.
 */
export const Composer = ({
  theme,
  value,
  onChangeText,
  onSend,
  onSendVoice,
  context,
  onCancelContext,
  onTyping,
  allowAttachments = true,
  mentionCandidates = null,
  onCreatePoll = null,
  floating = false,
  incomingFiles = null,
  onIncomingFilesTaken = null,
}) => {
  const Surface = floating ? GlassSurface : View;
  const [attachments, setAttachments] = useState([]);
  const mentionIdsRef = useRef(new Map());
  const [sheetVisible, setSheetVisible] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [cancelling, setCancelling] = useState(false);
  const [locked, setLocked] = useState(false);
  const [interrupted, setInterrupted] = useState(false);
  // Замер громкости — для «волны» голосового и ореола вокруг микрофона
  const recorder = useAudioRecorder(RECORDING_OPTIONS);
  // Пока идёт запись, плееры не отпускают аудиосессию iPhone и звук отправки молчит — иначе запись оборвалась бы
  useEffect(() => registerVoiceRecorder(recorder), [recorder]);
  const levelsRef = useRef([]);
  const level = useRef(new Animated.Value(0)).current;
  const lastTypingRef = useRef(0);
  const startedAtRef = useRef(0);
  const timerRef = useRef(null);
  const startingRef = useRef(null);
  const releaseRequestedRef = useRef(false);
  const cancelledRef = useRef(false);
  const lockedRef = useRef(false);
  const interruptedRef = useRef(false);
  const stoppedSecondsRef = useRef(0);
  const pulse = useRef(new Animated.Value(1)).current;
  const inputRef = useRef(null);
  const selectionRef = useRef({ start: 0, end: 0 });
  const [hasSelection, setHasSelection] = useState(false);

  const canSend = value.trim().length > 0 || attachments.length > 0 || context?.type === 'edit';

  // Файлы из «Поделиться» другого приложения: родитель забывает их сразу, иначе при следующем
  // появлении поля ввода (например, после режима выбора) они добавились бы снова
  useEffect(() => {
    if (!incomingFiles?.length) return;
    setAttachments((prev) => [...prev, ...incomingFiles].slice(0, 10));
    onIncomingFilesTaken?.();
  }, [incomingFiles]);

  useEffect(() => () => clearInterval(timerRef.current), []);

  useEffect(() => {
    if (!recording || interrupted) return undefined;
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 0.25, duration: 600, useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 1, duration: 600, useNativeDriver: true }),
    ]));
    loop.start();
    return () => {
      loop.stop();
      pulse.setValue(1);
    };
  }, [recording, interrupted, pulse]);

  // Начался звонок (входящий или исходящий) — запись останавливается сразу, пока звонок не занял микрофон
  useEffect(() => onCallAudioChange((active) => {
    if (active) latest.current.interruptForCall();
  }), []);

  const handleChangeText = (text) => {
    onChangeText(text);
    const now = Date.now();
    if (text.trim() && now - lastTypingRef.current > TYPING_THROTTLE_MS) {
      lastTypingRef.current = now;
      onTyping?.();
    }
  };

  const handleSend = async () => {
    if (!canSend) return;
    const text = value;
    const files = attachments;
    // Упомянутые, чьи «@Фамилия И.» остались в тексте
    const mentionIds = [...mentionIdsRef.current.entries()]
      .filter(([label]) => text.includes(label))
      .map(([, id]) => id);
    mentionIdsRef.current = new Map();
    setAttachments([]);
    lastTypingRef.current = 0;
    await onSend(text, files, { mentionIds });
  };

  // --- Форматирование выделенного ---

  const handleSelectionChange = ({ nativeEvent }) => {
    selectionRef.current = nativeEvent.selection;
    setHasSelection(nativeEvent.selection.end !== nativeEvent.selection.start);
  };

  const applyFormat = (token) => {
    const { start, end } = selectionRef.current;
    const next = toggleFormat(value, start, end, token);
    if (next.text === value) return;
    onChangeText(next.text);
    selectionRef.current = { start: next.start, end: next.end };
    Haptics.selectionAsync().catch(() => {});
    // Новый текст попадает в поле на следующем кадре — выделение ставим после него, чтобы оформить ещё
    requestAnimationFrame(() => inputRef.current?.setSelection?.(next.start, next.end));
  };

  // --- Упоминания ---

  const mentionMatch = mentionCandidates?.length ? value.match(MENTION_QUERY) : null;
  const mentionQuery = mentionMatch ? mentionMatch[2].toLowerCase() : null;
  const suggestions = mentionQuery === null ? [] : mentionCandidates
    .filter((person) => !mentionQuery
      || (person.sname || '').toLowerCase().startsWith(mentionQuery)
      || (person.fname || '').toLowerCase().startsWith(mentionQuery))
    .slice(0, MAX_SUGGESTIONS);

  const insertMention = (person) => {
    const label = `@${shortName(person)}`;
    mentionIdsRef.current.set(label, person.id);
    onChangeText(value.replace(MENTION_QUERY, (match, space) => `${space}${label} `));
    Haptics.selectionAsync().catch(() => {});
  };

  const openCamera = async () => {
    const assets = await takePhoto();
    if (assets?.length) setAttachments((prev) => [...prev, ...assets].slice(0, 10));
  };

  // --- Голосовые ---

  // Во время звонка аудиорежим не трогаем: на iOS смена режима сбрасывает режим разговора (.voiceChat)
  const restorePlaybackMode = () => (isCallAudioActive()
    ? Promise.resolve()
    : setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).catch(() => {}));

  // Подготовленная, но не начатая запись: stop() освобождает её (на Android — с исключением, оно ожидаемо)
  const discardPrepared = async () => {
    try {
      await recorder.stop();
    } catch {
      // Запись не начиналась — исключение ожидаемо
    }
  };

  const startRecording = async () => {
    if (isCallAudioActive()) {
      Toast.show({ type: 'info', text1: 'Идёт звонок', position: 'top' });
      return false;
    }

    const permission = await AudioModule.requestRecordingPermissionsAsync();
    if (!permission.granted) {
      Alert.alert('Доступ к микрофону', 'Нет доступа к микрофону', [
        { text: 'Отмена', style: 'cancel' },
        { text: 'Настройки', onPress: () => Linking.openSettings() },
      ]);
      return false;
    }

    // Палец уже отпущен (быстрое касание) — не записываем вовсе: без отклика, мигания и сообщений
    if (releaseRequestedRef.current) return false;

    // Играющее голосовое — на паузу, иначе оно попало бы в запись
    pauseVoice();
    // На iOS без этого режима expo-audio отказывается записывать (RecordingDisabledException)
    await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
    await recorder.prepareToRecordAsync();
    // iOS глушит виброотклики во время записи — иначе отклик фиксации не почувствовать
    await allowHapticsDuringRecording();
    // Пока готовили запись, палец отпустили или начался звонок — подготовленную запись освобождаем:
    // иначе следующая подготовка на Android падает («already been prepared») и голосовые не пишутся
    if (releaseRequestedRef.current || isCallAudioActive()) {
      await discardPrepared();
      await restorePlaybackMode();
      return false;
    }
    recorder.record();
    startedAtRef.current = Date.now();
    levelsRef.current = [];
    setRecordSeconds(0);
    setRecording(true);
    timerRef.current = setInterval(() => {
      // На экране — целые секунды: перерисовка раз в секунду, а не на каждый отсчёт
      setRecordSeconds(Math.floor((Date.now() - startedAtRef.current) / 1000));
      // Громкость: столбики «волны» и ореол, который дышит в такт голосу
      let current = 0;
      try {
        current = levelFromDb(recorder.getStatus()?.metering);
      } catch {
        // Статус недоступен — тишина
      }
      levelsRef.current.push(current);
      Animated.timing(level, { toValue: current, duration: LEVEL_TICK_MS, useNativeDriver: true }).start();
    }, LEVEL_TICK_MS);
    // Первый отклик — сильный: запись пошла. Быстрое касание (палец уже отпущен) — без отклика
    if (!releaseRequestedRef.current) Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
    return true;
  };

  /**
   * Звонок во время записи: останавливаем сразу, до того как он займёт микрофон и аудиосессию.
   * Записанное не теряется — остаётся с кнопками «Удалить» / «Отправить», как зафиксированная запись.
   */
  const interruptForCall = async () => {
    if (!startedAtRef.current || interruptedRef.current) return;
    clearInterval(timerRef.current);
    timerRef.current = null;
    // Длительность — у самого рекордера: на Android запись встаёт на паузу раньше, когда звонок забирает аудиофокус
    let recordedMillis = 0;
    try {
      recordedMillis = recorder.getStatus()?.durationMillis ?? 0;
    } catch {
      // Статус недоступен — считаем по часам
    }
    stoppedSecondsRef.current = recordedMillis > 0 ? recordedMillis / 1000 : (Date.now() - startedAtRef.current) / 1000;
    setRecordSeconds(stoppedSecondsRef.current);
    interruptedRef.current = true;
    lockedRef.current = true;
    setInterrupted(true);
    setLocked(true);
    setCancelling(false);
    try {
      await recorder.stop();
    } catch {
      // Система уже остановила запись (прерывание аудиосессии звонком)
    }
  };

  const finishRecording = async (send) => {
    clearInterval(timerRef.current);
    timerRef.current = null;
    const wasInterrupted = interruptedRef.current;
    // Длительность — у самого рекордера (до остановки: после неё статус сброшен): запись на телефоне
    // начинается чуть позже нажатия, и по часам голосовое вышло бы длиннее файла
    let recordedMillis = 0;
    if (!wasInterrupted) {
      try {
        recordedMillis = recorder.getStatus()?.durationMillis ?? 0;
      } catch {
        // Статус недоступен — считаем по часам
      }
    }
    const seconds = wasInterrupted
      ? stoppedSecondsRef.current
      : recordedMillis > 0
        ? recordedMillis / 1000
        : startedAtRef.current ? (Date.now() - startedAtRef.current) / 1000 : 0;
    startedAtRef.current = 0;
    interruptedRef.current = false;
    setRecording(false);
    setInterrupted(false);
    setCancelling(false);
    setLocked(false);
    lockedRef.current = false;

    if (!wasInterrupted) {
      try {
        await recorder.stop();
      } catch (error) {
        // Известная ошибка expo-audio на Android: запись уже остановлена
        if (!String(error?.message).includes('IllegalStateException')) {
          console.warn('[Voice] Не удалось остановить запись:', error?.message ?? error);
        }
      }
    }
    await restorePlaybackMode();

    if (!send) return;
    if (seconds < MIN_VOICE_SECONDS) return;
    if (!recorder.uri) {
      Toast.show({ type: 'error', text1: 'Не удалось записать', text2: 'Попробуйте ещё раз', position: 'top' });
      return;
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    onSendVoice({
      uri: recorder.uri,
      name: 'Голосовое сообщение.m4a',
      mimeType: 'audio/mp4',
      durationSeconds: seconds,
      waveform: buildWaveform(levelsRef.current),
    });
  };

  const release = async (send) => {
    releaseRequestedRef.current = true;
    const started = startingRef.current ? await startingRef.current : false;
    startingRef.current = null;
    if (started) await finishRecording(send);
  };

  // Жест создаётся один раз: актуальные функции (с текущими onSendVoice, чатом, цитатой) берём из ссылки
  const latest = useRef({});
  latest.current = { startRecording, release, restorePlaybackMode, interruptForCall, discardPrepared };

  const panResponder = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    // Жест не отдаём ленте: движение пальца вверх (фиксация записи) иначе забирала прокрутка
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => {
      cancelledRef.current = false;
      lockedRef.current = false;
      releaseRequestedRef.current = false;
      startingRef.current = latest.current.startRecording().catch((error) => {
        console.warn('[Voice] Не удалось начать запись:', error?.message ?? error);
        // Рекордер мог остаться подготовленным — освобождаем, чтобы следующее нажатие сработало
        latest.current.discardPrepared();
        latest.current.restorePlaybackMode();
        Toast.show({ type: 'error', text1: 'Не удалось начать запись', text2: 'Попробуйте ещё раз', position: 'top' });
        return false;
      });
    },
    onPanResponderMove: (_event, gesture) => {
      if (lockedRef.current || cancelledRef.current) return;
      // Вверх — фиксация: запись идёт без пальца
      if (gesture.dy < -LOCK_DISTANCE && gesture.dy < gesture.dx) {
        lockedRef.current = true;
        setLocked(true);
        setCancelling(false);
        // Второй отклик — слабее первого: запись зафиксирована
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
        return;
      }
      const willCancel = gesture.dx < -CANCEL_DISTANCE;
      setCancelling(willCancel);
      if (willCancel && !cancelledRef.current) {
        cancelledRef.current = true;
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
        latest.current.release(false);
      }
    },
    onPanResponderRelease: () => {
      if (!cancelledRef.current && !lockedRef.current) latest.current.release(true);
    },
    onPanResponderTerminate: () => {
      if (cancelledRef.current || lockedRef.current) return;
      // Жест отобрал экран звонка — записанное сохраняем, а не выбрасываем
      if (isCallAudioActive()) latest.current.interruptForCall();
      else latest.current.release(false);
    },
  })).current;

  const removeAttachment = (index) => setAttachments((prev) => prev.filter((_, i) => i !== index));

  const s = styles(theme);

  return (
    <View style={[s.container, floating && s.containerFloating]} pointerEvents="box-none">
      {suggestions.length ? (
        <Surface style={[s.suggestions, !floating && s.suggestionsPanel]}>
          {suggestions.map((person, index) => (
            <Pressable
              key={person.id}
              onPress={() => insertMention(person)}
              style={({ pressed }) => [
                s.suggestion,
                index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.separator },
                pressed && { backgroundColor: theme.surfacePressed },
              ]}
            >
              <Avatar person={person} id={person.id} size={30} />
              <Text style={s.suggestionName} numberOfLines={1}>{fullName(person)}</Text>
              <Text style={s.suggestionTag}>{`@${shortName(person)}`}</Text>
            </Pressable>
          ))}
        </Surface>
      ) : null}

      {context ? (
        <Surface style={[s.context, floating && s.floatingCard]}>
          <Ionicons name={context.type === 'edit' ? 'create-outline' : 'arrow-undo'} size={20} color={theme.accent} />
          <View style={[s.contextBody, { borderLeftColor: theme.accent }]}>
            <Text style={s.contextTitle} numberOfLines={1}>{context.title}</Text>
            <Text style={s.contextText} numberOfLines={1}>
              {context.voice ? <Ionicons name="mic-outline" size={14} color={theme.textSecondary} /> : null}
              {context.voice ? ' ' : ''}
              {context.text}
            </Text>
          </View>
          <Pressable onPress={onCancelContext} hitSlop={10} accessibilityLabel="Отменить">
            <Ionicons name="close" size={22} color={theme.textSecondary} />
          </Pressable>
        </Surface>
      ) : null}

      {attachments.length ? (
        <Surface style={floating && s.floatingAttachments}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[s.attachments, floating && s.attachmentsFloating]}>
          {attachments.map((asset, index) => (
            <View key={`${asset.uri}-${index}`} style={s.attachment}>
              {isImageAsset(asset) ? (
                <Image source={{ uri: asset.uri }} style={s.attachmentImage} />
              ) : (
                <View style={[s.attachmentImage, s.attachmentFile]}>
                  <Ionicons name={isVideoAsset(asset) ? 'videocam' : 'document'} size={24} color={theme.textSecondary} />
                  {!isVideoAsset(asset) ? (
                    <Text style={s.attachmentName} numberOfLines={2}>{asset.name || asset.fileName || 'Файл'}</Text>
                  ) : null}
                </View>
              )}
              <Pressable style={s.attachmentRemove} onPress={() => removeAttachment(index)} hitSlop={6}>
                <Ionicons name="close" size={14} color="#FFFFFF" />
              </Pressable>
            </View>
          ))}
        </ScrollView>
        </Surface>
      ) : null}

      <View style={s.row} pointerEvents="box-none">
        {recording ? (
          <Surface style={[s.recording, floating && s.recordingFloating]}>
            {locked ? (
              <Pressable onPress={() => release(false)} hitSlop={TRASH_HIT_SLOP} style={s.recordDelete} accessibilityLabel="Удалить запись">
                <Ionicons name="trash-outline" size={25} color={theme.danger} />
              </Pressable>
            ) : null}
            <Animated.View style={[s.recordDot, { opacity: pulse }]} />
            <Text style={s.recordTime}>{formatDuration(recordSeconds)}</Text>
            <Text
              style={[s.recordHint, cancelling && { color: theme.danger }]}
              numberOfLines={1}
              // На узком экране надпись уменьшается, а не обрезается («Прервано звонком»)
              adjustsFontSizeToFit
              minimumFontScale={0.75}
            >
              {interrupted ? 'Прервано звонком' : locked ? 'Запись идёт' : cancelling ? 'Отпустите — отмена' : '‹ Влево — отмена'}
            </Text>
          </Surface>
        ) : (
          <>
            {allowAttachments && context?.type !== 'edit' ? (
              <Surface style={floating && s.attachCircle}>
                <Pressable onPress={() => setSheetVisible(true)} hitSlop={8} style={s.iconButton} accessibilityLabel="Прикрепить">
                  <Ionicons name="attach" size={27} color={theme.textSecondary} style={s.attachIcon} />
                </Pressable>
              </Surface>
            ) : null}
            <Surface style={[s.inputWrap, !floating && s.inputBackground]}>
              <TextInput
                ref={inputRef}
                nativeID={COMPOSER_INPUT_ID}
                style={s.input}
                value={value}
                onChangeText={handleChangeText}
                onSelectionChange={handleSelectionChange}
                onBlur={() => setHasSelection(false)}
                placeholder="Сообщение"
                placeholderTextColor={theme.textMuted}
                multiline
                maxLength={4000}
                textAlignVertical="center"
              />
              {allowAttachments && context?.type !== 'edit' && !value ? (
                <Pressable onPress={openCamera} hitSlop={8} style={s.cameraButton} accessibilityLabel="Сфотографировать">
                  <Ionicons name="camera-outline" size={23} color={theme.textSecondary} />
                </Pressable>
              ) : null}
            </Surface>
          </>
        )}

        {recording && locked ? (
          <Pressable
            onPress={() => release(true)}
            style={({ pressed }) => [s.action, { backgroundColor: pressed ? theme.neutralControlPressed : theme.neutralControl }]}
            accessibilityLabel="Отправить голосовое"
          >
            <Ionicons name="arrow-up" size={22} color={theme.onNeutralControl} />
          </Pressable>
        ) : canSend && !recording ? (
          <Pressable
            onPress={handleSend}
            style={({ pressed }) => [s.action, { backgroundColor: pressed ? theme.accentPressed : theme.accent }]}
            accessibilityLabel={context?.type === 'edit' ? 'Сохранить' : 'Отправить'}
          >
            <Ionicons name={context?.type === 'edit' ? 'checkmark' : 'arrow-up'} size={22} color={theme.onAccent} />
          </Pressable>
        ) : (
          <View
            {...panResponder.panHandlers}
            hitSlop={MIC_HIT_SLOP}
            style={[s.action, recording && s.actionRecording]}
            accessibilityRole="button"
            accessibilityLabel="Записать голосовое"
          >
            {recording ? (
              <Animated.View
                pointerEvents="none"
                style={[s.micHalo, { backgroundColor: theme.neutralControl, transform: [{ scale: level.interpolate({ inputRange: [0, 1], outputRange: [1, 1.75] }) }] }]}
              />
            ) : null}
            <View pointerEvents="none" style={[s.micCircle, { backgroundColor: theme.neutralControl }]} />
            <Ionicons name="mic" size={recording ? 28 : 22} color={theme.onNeutralControl} />
            {recording ? (
              <View style={[s.lockHint, { backgroundColor: theme.sheet, borderColor: theme.separator }]} pointerEvents="none">
                <Ionicons name="lock-open-outline" size={18} color={theme.textSecondary} />
                <Ionicons name="chevron-up" size={16} color={theme.textMuted} />
              </View>
            ) : null}
          </View>
        )}
      </View>

      {/* Под полем, над клавиатурой: над выделенным текстом встаёт системное меню «Копировать / Вставить» */}
      {hasSelection && !recording && value.trim() ? (
        <Surface style={[s.formatBar, !floating && s.suggestionsPanel]}>
          {FORMATS.map((format) => (
            <Pressable
              key={format.token}
              onPress={() => applyFormat(format.token)}
              hitSlop={4}
              style={({ pressed }) => [s.formatButton, pressed && { backgroundColor: theme.surfacePressed }]}
              accessibilityRole="button"
              accessibilityLabel={format.label}
            >
              <Text style={[s.formatText, format.style]}>{format.title}</Text>
            </Pressable>
          ))}
        </Surface>
      ) : null}

      <AttachmentSheet
        visible={sheetVisible}
        theme={theme}
        onClose={() => setSheetVisible(false)}
        onPicked={(assets) => setAttachments((prev) => [...prev, ...assets].slice(0, 10))}
        extraOptions={onCreatePoll ? [{ key: 'poll', label: 'Опрос', icon: 'stats-chart', color: '#E0A100', onPress: onCreatePoll }] : []}
      />
    </View>
  );
};

const styles = (theme) => StyleSheet.create({
  container: {
    backgroundColor: theme.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.separator,
    paddingBottom: 6,
  },
  // Плавающий режим: своей панели нет — фон и граница у каждого элемента свои (стекло)
  containerFloating: { backgroundColor: 'transparent', borderTopWidth: 0 },
  floatingCard: { marginHorizontal: 8, marginTop: 8, paddingVertical: 8, borderRadius: 18 },
  floatingAttachments: { marginHorizontal: 8, marginTop: 8, borderRadius: 18 },
  attachmentsFloating: { paddingHorizontal: 8, paddingVertical: 8 },
  recordingFloating: { borderRadius: 20 },
  attachCircle: { width: 40, height: 40, borderRadius: 20 },

  suggestions: { marginHorizontal: 8, marginTop: 8, borderRadius: 14, overflow: 'hidden' },
  // Фон — только у обычной панели; в плавающем режиме фон даёт стекло (свой фон перекрыл бы его)
  suggestionsPanel: { backgroundColor: theme.sheet, borderWidth: StyleSheet.hairlineWidth, borderColor: theme.separator },
  suggestion: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 8 },
  suggestionName: { flex: 1, fontSize: 15, color: theme.text },
  suggestionTag: { fontSize: 13, color: theme.textMuted },
  formatBar: {
    flexDirection: 'row',
    alignSelf: 'flex-start',
    marginHorizontal: 8,
    // Ручки выделения текста свисают под поле — панель ниже них
    marginTop: 16,
    padding: 4,
    gap: 2,
    borderRadius: 14,
    overflow: 'hidden',
  },
  formatButton: { minWidth: 44, height: 36, paddingHorizontal: 10, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  formatText: { fontSize: 16, color: theme.text },
  cameraButton: { position: 'absolute', right: 8, bottom: 8 },
  context: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingTop: 8 },
  contextBody: { flex: 1, borderLeftWidth: 3, paddingLeft: 8 },
  contextTitle: { fontSize: 14, fontWeight: '600', color: theme.accentText },
  contextText: { fontSize: 14, color: theme.textSecondary },
  attachments: { gap: 8, paddingHorizontal: 12, paddingTop: 10 },
  attachment: { width: 72, height: 72 },
  attachmentImage: { width: 72, height: 72, borderRadius: 12 },
  attachmentFile: { backgroundColor: theme.surfaceAlt, alignItems: 'center', justifyContent: 'center', padding: 4 },
  attachmentName: { fontSize: 10, color: theme.textSecondary, textAlign: 'center', marginTop: 2 },
  attachmentRemove: {
    position: 'absolute',
    top: -6,
    right: -6,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: 'rgba(0,0,0,0.65)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  row: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, paddingHorizontal: 8, paddingTop: 8 },
  iconButton: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  attachIcon: { transform: [{ rotate: '45deg' }] },
  inputWrap: {
    flex: 1,
    minHeight: 40,
    maxHeight: 130,
    justifyContent: 'center',
    borderRadius: 20,
    paddingHorizontal: 14,
  },
  inputBackground: { backgroundColor: theme.inputBackground },
  input: { fontSize: 16, color: theme.text, paddingTop: 9, paddingBottom: 9, maxHeight: 128 },
  // marginRight — круглые кнопки справа чуть дальше от края (скругление экрана iPhone)
  action: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', marginRight: 4 },
  actionRecording: { width: 56, height: 56, borderRadius: 28, marginTop: -16 },
  recording: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, height: 40, paddingHorizontal: 12 },
  recordDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: theme.danger },
  recordTime: { fontSize: 16, color: theme.text, fontVariant: ['tabular-nums'], minWidth: 44 },
  recordHint: { flex: 1, fontSize: 14, color: theme.textSecondary, textAlign: 'center' },
  recordDelete: { width: 40, height: 40, alignItems: 'flex-start', justifyContent: 'center' },
  // «Замок» над микрофоном при удержании: подсказка, что вверх — зафиксировать запись
  // Ореол позади кнопки записи (как в Telegram) и сама кнопка — круги во всю кнопку
  micHalo: { ...StyleSheet.absoluteFillObject, borderRadius: 999, opacity: 0.22 },
  micCircle: { ...StyleSheet.absoluteFillObject, borderRadius: 999 },
  lockHint: {
    position: 'absolute',
    bottom: 72,
    alignSelf: 'center',
    width: 38,
    paddingVertical: 8,
    borderRadius: 19,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    gap: 2,
  },
});
