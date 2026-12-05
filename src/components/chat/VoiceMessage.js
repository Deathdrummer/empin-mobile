import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { getMediaSpeed, setMediaSpeed, useMediaSpeed } from '../../services/mediaSpeeds';
import { playVoice, seekVoice, toggleVoice, useVoiceTrackState } from '../../services/voicePlayer';
import { formatDuration } from '../../utils/chatFormat';
import { barCountFor, nextSpeed, seekShare, speedLabel, trackKey, voiceBars } from '../../utils/voicePlayback';

// Обновления позиции общего плеера — 10 раз в секунду; между ними прогресс по волне доезжает плавно
const PROGRESS_STEP_MS = 120;

/** Ширина плашки: волна из 64 тонких полосок на всю ширину, как в вебе, но в пределах пузыря телефона */
const usePlateWidth = () => {
  const { width } = useWindowDimensions();
  return Math.min(300, Math.max(210, Math.round(width - 116)));
};

/**
 * Прогресс 0…1 как ширина в процентах: пока играет, доезжает до новой позиции за время между
 * обновлениями плеера (плавно, как в вебе); на паузе и при перемотке — сразу.
 */
export const useSmoothProgress = (value, smooth) => {
  const share = useSharedValue(value);
  useEffect(() => {
    share.value = smooth ? withTiming(value, { duration: PROGRESS_STEP_MS, easing: Easing.linear }) : value;
  }, [value, smooth, share]);
  return useAnimatedStyle(() => ({ width: `${share.value * 100}%` }));
};

const Bars = ({ bars, color }) => (
  <View style={styles.bars}>
    {bars.map((height, index) => (
      // eslint-disable-next-line react/no-array-index-key
      <View key={index} style={[styles.bar, { height: 3 + height * 19, backgroundColor: color }]} />
    ))}
  </View>
);

const SpeedChip = ({ rate, color, onPress, disabled }) => (
  <Pressable
    onPress={onPress}
    disabled={disabled || !onPress}
    hitSlop={8}
    style={[styles.speed, { borderColor: color }]}
    accessibilityRole="button"
    accessibilityLabel={`Скорость ${speedLabel(rate)}`}
  >
    <Text style={[styles.speedText, { color }]}>{speedLabel(rate)}</Text>
  </Pressable>
);

const changeSpeed = () => {
  Haptics.selectionAsync().catch(() => {});
  // От сохранённой скорости, а не показанной: быстрые нажатия не теряют шаг
  setMediaSpeed('voice', nextSpeed(getMediaSpeed('voice')));
};

/**
 * Голосовое в пузыре, как в вебе (VoicePlayer.tsx): play/pause, волна из 64 тонких полосок (сыгранное —
 * акцентом, плавно), касание или протяжка по волне — перемотка, время, скорость 1×/1,25×/1,5×/2× (видна всегда).
 * Звук — в общем плеере (services/voicePlayer): пузырь лишь показывает его состояние, если играет он.
 */
export const VoiceMessage = ({
  uri, messageId, chatId, chatType, author, createdAt, waveform, durationSeconds,
  tint, trackColor, metaColor, onLongPress, disabled = false,
}) => {
  const key = trackKey(messageId, uri);
  const player = useVoiceTrackState(key);
  const speed = useMediaSpeed('voice');
  const plateWidth = usePlateWidth();
  const [waveWidth, setWaveWidth] = useState(0);
  // Протяжка по волне: доля под пальцем, пока палец не отпущен
  const [scrub, setScrub] = useState(null);
  const count = barCountFor(waveWidth);
  const bars = useMemo(() => voiceBars(waveform, messageId, count), [waveform, messageId, count]);

  const track = useMemo(() => ({
    key, chatId, chatType, messageId, uri, author, createdAt, duration: Number(durationSeconds) || 0,
  }), [key, chatId, chatType, messageId, uri, author, createdAt, durationSeconds]);

  const active = Boolean(player.track);
  const playing = active && player.playing;
  // Длительность известна до загрузки файла (сохранена при записи); по файлу — точнее
  const duration = (active && player.loaded) || Number(durationSeconds) || 0;
  const position = active ? player.position : 0;
  const progress = duration ? Math.min(1, position / duration) : 0;
  const shown = scrub ?? progress;

  // Свежие значения для жестов (обработчики жестов создаются один раз)
  const latest = useRef({});
  latest.current = { track, active, duration, waveWidth, onLongPress };

  const playedStyle = useSmoothProgress(shown, playing && scrub === null);

  const gesture = useMemo(() => {
    const shareAt = (x) => seekShare(x, latest.current.waveWidth);
    const seekAt = (x) => {
      const { track: current, active: isActive, duration: total } = latest.current;
      if (!total) return;
      const seconds = shareAt(x) * total;
      if (isActive) seekVoice(seconds);
      else playVoice(current, seconds);
    };
    const tap = Gesture.Tap()
      .runOnJS(true)
      .enabled(!disabled)
      .maxDuration(260)
      .maxDistance(10)
      .onEnd((event, success) => {
        if (success) seekAt(event.x);
      });
    const pan = Gesture.Pan()
      .runOnJS(true)
      .enabled(!disabled)
      .activeOffsetX([-6, 6])
      .failOffsetY([-10, 10])
      .onStart((event) => setScrub(shareAt(event.x)))
      .onUpdate((event) => setScrub(shareAt(event.x)))
      .onEnd((event) => seekAt(event.x))
      .onFinalize(() => setScrub(null));
    // Долгое нажатие по волне — меню сообщения, как по остальному пузырю
    const hold = Gesture.LongPress()
      .runOnJS(true)
      .enabled(!disabled)
      .minDuration(280)
      .onStart(() => latest.current.onLongPress?.());
    return Gesture.Exclusive(pan, hold, tap);
  }, [disabled]);

  const accessibilityActions = active && duration ? [{ name: 'increment' }, { name: 'decrement' }] : undefined;

  return (
    <View style={[styles.container, { minWidth: plateWidth }]}>
      <Pressable
        onPress={() => toggleVoice(track)}
        onLongPress={onLongPress}
        delayLongPress={280}
        disabled={disabled}
        style={[styles.button, { backgroundColor: tint }]}
        accessibilityRole="button"
        accessibilityLabel={playing ? 'Пауза' : 'Воспроизвести голосовое сообщение'}
      >
        <Ionicons name={playing ? 'pause' : 'play'} size={20} color="#FFFFFF" style={!playing && styles.playIcon} />
      </Pressable>
      <View style={styles.body}>
        <GestureDetector gesture={gesture}>
          {/* Касания волны — перемотка: пузырь их не получает (иначе двойное касание ставило бы реакцию) */}
          <View
            style={styles.wave}
            onLayout={(event) => setWaveWidth(event.nativeEvent.layout.width)}
            onStartShouldSetResponder={() => !disabled}
            accessible
            accessibilityRole="adjustable"
            accessibilityLabel="Перемотка"
            accessibilityValue={duration ? { min: 0, max: Math.round(duration), now: Math.round(position) } : undefined}
            accessibilityActions={accessibilityActions}
            onAccessibilityAction={(event) => seekVoice(position + (event.nativeEvent.actionName === 'increment' ? 5 : -5))}
          >
            <Bars bars={bars} color={trackColor} />
            {active || scrub !== null ? (
              <Animated.View pointerEvents="none" style={[styles.played, playedStyle]}>
                <View style={{ width: waveWidth, height: '100%' }}>
                  <Bars bars={bars} color={tint} />
                </View>
              </Animated.View>
            ) : null}
          </View>
        </GestureDetector>
        <View style={styles.footer}>
          <Text style={[styles.time, { color: metaColor }]}>
            {duration ? formatDuration(active || scrub !== null ? shown * duration : duration) : 'Голосовое'}
          </Text>
          <SpeedChip rate={speed} color={metaColor} onPress={changeSpeed} disabled={disabled} />
        </View>
      </View>
    </View>
  );
};

/** Голосовое в меню сообщения: тот же вид, без плеера и жестов */
export const VoiceMessagePreview = ({ messageId, waveform, durationSeconds, tint, trackColor, metaColor }) => {
  const plateWidth = usePlateWidth();
  const speed = useMediaSpeed('voice');
  const [waveWidth, setWaveWidth] = useState(0);
  const count = barCountFor(waveWidth);
  const bars = useMemo(() => voiceBars(waveform, messageId, count), [waveform, messageId, count]);
  return (
    <View style={[styles.container, { minWidth: plateWidth }]}>
      <View style={[styles.button, { backgroundColor: tint }]}>
        <Ionicons name="play" size={20} color="#FFFFFF" style={styles.playIcon} />
      </View>
      <View style={styles.body}>
        <View style={styles.wave} onLayout={(event) => setWaveWidth(event.nativeEvent.layout.width)}>
          <Bars bars={bars} color={trackColor} />
        </View>
        <View style={styles.footer}>
          <Text style={[styles.time, { color: metaColor }]}>{durationSeconds ? formatDuration(durationSeconds) : 'Голосовое'}</Text>
          <SpeedChip rate={speed} color={metaColor} />
        </View>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 2 },
  button: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  playIcon: { marginLeft: 3 },
  body: { flex: 1 },
  wave: { height: 24 },
  bars: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  bar: { width: 2, borderRadius: 1 },
  played: { position: 'absolute', left: 0, top: 0, bottom: 0, overflow: 'hidden' },
  footer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 2 },
  time: { fontSize: 11, fontVariant: ['tabular-nums'] },
  // Постоянная ширина под «1,25×»: подпись не прыгает при смене скорости
  speed: { width: 38, alignItems: 'center', borderWidth: 1, borderRadius: 7, paddingVertical: 0 },
  speedText: { fontSize: 10, fontWeight: '700' },
});
