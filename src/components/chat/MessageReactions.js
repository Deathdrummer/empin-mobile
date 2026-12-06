import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing,
  LayoutAnimationConfig,
  LinearTransition,
  ZoomIn,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { chipAvatars, chipsWithLeaving, groupReactions, nextLeaving } from '../../utils/reactionChips';
import { Avatar } from './Avatar';
import { Emoji } from './Emoji';
import { ReactionDust } from './ReactionDust';
import { ReactionPeopleContext } from './reactionPeople';

const REACTION_APPEAR = ZoomIn.springify().damping(12).stiffness(260);
// Соседние плашки съезжают на место ушедшей, а не прыгают
const REACTION_MOVE = LinearTransition.duration(180);
// Уход пружиной, как в вебе: уменьшение и прозрачность
const LEAVE_SPRING = { stiffness: 600, damping: 26, mass: 0.6 };
const LEAVE_MS = 260;
const AVATAR_SIZE = 18;
// Изменение высоты ряда — как в вебе: 0,25 с, ease [0.4, 0, 0.2, 1]
const ROW_RESIZE = { duration: 250, easing: Easing.bezier(0.4, 0, 0.2, 1) };
const ROW_OVERLAP = 6;

let leavingSeq = 0;
const nextLeavingId = () => {
  leavingSeq += 1;
  return leavingSeq;
};

/** Вид плашки: эмодзи и аватары поставивших (1–3) или число (4 и больше); моя — заливка темы */
const ChipFace = ({ group, people, theme }) => {
  const avatars = chipAvatars(group);
  return (
    <View
      style={[
        styles.reaction,
        avatars && styles.reactionWithAvatars,
        { backgroundColor: group.mine ? theme.reactionMine : theme.reactionBackground, borderColor: theme.reactionBorder },
      ]}
    >
      <Emoji emoji={group.emoji} size={16} textStyle={styles.reactionEmoji} />
      {avatars ? (
        <View style={styles.avatars}>
          {avatars.map((id, index) => (
            <View key={id} style={index > 0 && styles.avatarOverlap}>
              <Avatar person={people.get(id) ?? null} id={id} size={AVATAR_SIZE} />
            </View>
          ))}
        </View>
      ) : (
        <Text style={[styles.reactionCount, { color: theme.text }]}>{group.count}</Text>
      )}
    </View>
  );
};

const SpringLeave = ({ onDone, children }) => {
  const progress = useSharedValue(0);

  useEffect(() => {
    progress.value = withSpring(1, LEAVE_SPRING);
    const timer = setTimeout(onDone, LEAVE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const style = useAnimatedStyle(() => ({
    opacity: Math.max(0, 1 - progress.value),
    transform: [{ scale: 1 - 0.7 * progress.value }],
  }));

  return <Animated.View pointerEvents="none" style={style}>{children}</Animated.View>;
};

/**
 * Плашки реакций под сообщением, как в вебе (thread/MessageReactions.tsx). Новая появляется пружинкой
 * (кроме тех, что уже были при показе). Ушедшая доигрывает уход на своём месте: снятую мной последнюю
 * такую реакцию (dust — сигнал экрана чата о моём действии) рассыпает пыль, остальные уходят пружиной.
 * Ряд в дереве всегда: смонтированный вместе с первой плашкой LayoutAnimationConfig глушил её появление.
 */
export const MessageReactions = ({ reactions, myId, isMine, theme, dust, animate = true, onPress }) => {
  const people = useContext(ReactionPeopleContext);
  const reducedMotion = useReducedMotion();
  const groups = useMemo(() => groupReactions(reactions, myId), [reactions, myId]);
  // Размер каждой плашки — для пыли, когда она уже ушла из данных
  const sizesRef = useRef(new Map());
  const [shown, setShown] = useState({ groups, leaving: [], dustKey: null });

  let { leaving } = shown;
  if (shown.groups !== groups) {
    // Сигнал моего действия срабатывает один раз
    const fresh = dust && dust.key !== shown.dustKey ? dust : null;
    leaving = animate ? nextLeaving(shown.leaving, shown.groups, groups, fresh, nextLeavingId) : [];
    setShown({ groups, leaving, dustKey: fresh ? fresh.key : shown.dustKey });
  }

  const finish = useCallback((id) => {
    setShown((current) => ({ ...current, leaving: current.leaving.filter((item) => item.id !== id) }));
  }, []);

  const items = chipsWithLeaving(groups, leaving);

  // Высота ряда — одним плавным движением: с первой плашкой пузырь растёт, после ухода последней уменьшается,
  // а не прыгает на высоту ряда (как в вебе, dc952c7). Плашки меряются в слое вне потока: в потоке ряд
  // заданной высоты сжимает новую плашку под себя, и замер не меняется. Плашки при показе — первый замер
  // в потоке, без анимации; его высота — и в обычном стиле, чтобы ряд не схлопнулся на кадр до анимированного
  const hasItems = items.length > 0;
  // Последняя высота (null — ещё не мерили) — в JS: без чтения значения с потока интерфейса на каждом замере
  const heightRef = useRef(hasItems ? null : 0);
  const [firstHeight, setFirstHeight] = useState(heightRef.current);
  const rowHeight = useSharedValue(hasItems ? -1 : 0);
  const smooth = animate && !reducedMotion;
  const onRowLayout = useCallback((event) => {
    const { height } = event.nativeEvent.layout;
    const last = heightRef.current;
    if (height === last) return;
    heightRef.current = height;
    rowHeight.value = smooth && last !== null ? withTiming(height, ROW_RESIZE) : height;
    if (last === null) setFirstHeight(height);
  }, [rowHeight, smooth]);
  const measured = firstHeight !== null;
  const rowStyle = useAnimatedStyle(() => (rowHeight.value < 0 ? { marginTop: hasItems ? -ROW_OVERLAP : 0 } : {
    height: rowHeight.value,
    // Ряд заходит на пузырь на ROW_OVERLAP — без плашек и отступа нет
    marginTop: -Math.min(ROW_OVERLAP, rowHeight.value),
  }));

  return (
    <LayoutAnimationConfig skipEntering>
      {/* Ряд во всю ширину заходит на пузырь: касания мимо плашек — пузырю */}
      <Animated.View
        pointerEvents="box-none"
        style={[styles.rowBox, measured && { height: firstHeight, marginTop: -Math.min(ROW_OVERLAP, firstHeight) }, rowStyle]}
      >
        <View pointerEvents="box-none" onLayout={onRowLayout} style={measured && styles.measure}>
          <View style={[styles.reactions, isMine ? styles.reactionsMine : styles.reactionsTheirs]}>
            {items.map(({ key, group, leaving: item }) => {
              const face = <ChipFace group={group} people={people} theme={theme} />;
              if (item) {
                const size = sizesRef.current.get(group.emoji);
                return item.dissolve && size && !reducedMotion ? (
                  <ReactionDust key={key} width={size.width} height={size.height} onDone={() => finish(item.id)}>{face}</ReactionDust>
                ) : (
                  <SpringLeave key={key} onDone={() => finish(item.id)}>{face}</SpringLeave>
                );
              }
              return (
                <Animated.View
                  key={key}
                  entering={animate ? REACTION_APPEAR : undefined}
                  layout={animate ? REACTION_MOVE : undefined}
                  onLayout={(event) => sizesRef.current.set(group.emoji, event.nativeEvent.layout)}
                >
                  <Pressable onPress={() => onPress(group.emoji, group.mine)}>{face}</Pressable>
                </Animated.View>
              );
            })}
          </View>
        </View>
      </Animated.View>
    </LayoutAnimationConfig>
  );
};

const styles = StyleSheet.create({
  rowBox: { alignSelf: 'stretch' },
  measure: { position: 'absolute', top: 0, left: 0, right: 0 },
  reactions: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, maxWidth: '82%' },
  reactionsMine: { alignSelf: 'flex-end', justifyContent: 'flex-end', paddingRight: 6 },
  reactionsTheirs: { alignSelf: 'flex-start', justifyContent: 'flex-start', paddingLeft: 6 },
  reaction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 12,
    borderWidth: 1,
  },
  // С аватарами справа отступ меньше, как в вебе
  reactionWithAvatars: { paddingRight: 3 },
  reactionEmoji: { fontSize: 14 },
  reactionCount: { fontSize: 12, fontWeight: '600' },
  avatars: { flexDirection: 'row' },
  avatarOverlap: { marginLeft: -5 },
});
