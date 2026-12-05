import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { Keyframe, LayoutAnimationConfig } from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';
import { useTheme, useThemedStyles } from '../../theme';
import { GlassView } from '../ui/GlassView';
import { PinIcon } from './PinIcon';
import { PINNED_DASHES, pinnedBarTitle, pinnedPosition, pinnedPreview } from '../../utils/pinnedMessages';

// Смена закреплённого на полоске — как в вебе: прежнее уходит вверх, новое приходит снизу
const TEXT_IN = new Keyframe({
  0: { opacity: 0, transform: [{ translateY: 8 }] },
  100: { opacity: 1, transform: [{ translateY: 0 }] },
}).duration(160);
const TEXT_OUT = new Keyframe({
  0: { opacity: 1, transform: [{ translateY: 0 }] },
  100: { opacity: 0, transform: [{ translateY: -8 }] },
}).duration(160);

/** Значок «все закреплённые» — булавка и строки, как в вебе (PinnedBar.tsx) */
const PinListIcon = ({ size = 22, color }) => (
  <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
    <Path d="M3 6h9M3 12h7M3 18h9" />
    <Path d="M17 3v4l-2 3h6l-2-3V3M18 10v6" />
  </Svg>
);

/**
 * Полоска закреплённых под шапкой чата: «Закреплённое сообщение N из M», «Автор: текст», слева чёрточки.
 * Нажатие — onPress(); при 2+ закреплённых справа вместо значка булавки — кнопка вида «N закреплённых».
 */
export const PinnedBar = ({ pinned, index, onPress, onList }) => {
  const theme = useTheme();
  const s = useThemedStyles(makeStyles);
  const position = pinnedPosition(index, pinned.length);
  const current = pinned[position];
  if (!current) return null;
  const list = Boolean(onList) && pinned.length > 1;

  return (
    <GlassView lite style={s.card}>
      <View style={s.row}>
        <Pressable style={s.main} onPress={onPress} accessibilityLabel="Перейти к закреплённому сообщению">
          <View style={s.dashes}>
            {pinned.slice(0, PINNED_DASHES).map((item, dash) => (
              <View key={item.id} style={[s.dash, { backgroundColor: dash === position ? theme.accent : theme.separator }]} />
            ))}
          </View>
          <View style={s.body}>
            <Text style={s.title} numberOfLines={1}>{pinnedBarTitle(index, pinned.length)}</Text>
            {/* Анимируется только смена закреплённого: не при открытии чата и не когда полоска скрывается */}
            <LayoutAnimationConfig skipEntering skipExiting>
              <Animated.Text key={current.id} entering={TEXT_IN} exiting={TEXT_OUT} style={s.text} numberOfLines={1}>
                {pinnedPreview(current)}
              </Animated.Text>
            </LayoutAnimationConfig>
          </View>
          {list ? null : <PinIcon size={18} color={theme.textMuted} style={s.icon} />}
        </Pressable>
        {list ? (
          <Pressable
            style={s.listButton}
            onPress={() => onList(current.id)}
            hitSlop={{ top: 6, bottom: 6, right: 6 }}
            accessibilityLabel="Все закреплённые сообщения"
          >
            <PinListIcon color={theme.textMuted} />
          </Pressable>
        ) : null}
      </View>
    </GlassView>
  );
};

const makeStyles = (theme) => StyleSheet.create({
  // Как стеклянные карточки шапки чата (glassCard в ChatScreen)
  card: { marginHorizontal: 10, marginTop: 8, borderRadius: 18 },
  row: { flexDirection: 'row', alignItems: 'stretch' },
  main: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  dashes: { gap: 2, alignSelf: 'stretch', justifyContent: 'center' },
  dash: { width: 3, flex: 1, maxHeight: 34, borderRadius: 2 },
  body: { flex: 1 },
  title: { fontSize: 13, fontWeight: '600', color: theme.accent },
  text: { fontSize: 14, color: theme.textSecondary, marginTop: 1 },
  icon: { marginLeft: 4 },
  listButton: { width: 48, alignItems: 'center', justifyContent: 'center', marginLeft: -8 },
});
