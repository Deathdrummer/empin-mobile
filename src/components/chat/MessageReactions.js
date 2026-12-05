import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  LayoutAnimationConfig,
  LinearTransition,
  ZoomIn,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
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

  return (
    <LayoutAnimationConfig skipEntering>
      {items.length ? (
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
      ) : null}
    </LayoutAnimationConfig>
  );
};

const styles = StyleSheet.create({
  reactions: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: -6, maxWidth: '82%' },
  reactionsMine: { justifyContent: 'flex-end', paddingRight: 6 },
  reactionsTheirs: { justifyContent: 'flex-start', paddingLeft: 6 },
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
