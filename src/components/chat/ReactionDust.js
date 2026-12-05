import React, { useEffect, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { DUST_CRUMBLE_MS, dustCells, dustTotalMs } from '../../utils/reactionDust';

// Клетка — окно в копию плашки: копия сдвинута так, что в окне видна своя часть
const DustCell = ({ cell, width, height, time, children }) => {
  const style = useAnimatedStyle(() => {
    const t = time.value;
    // «Зерно»: до отрыва клетки чуть расходятся
    const grain = Math.min(1, t / DUST_CRUMBLE_MS) * 0.8;
    const age = t - cell.delay;
    const k = age > 0 ? Math.min(1, age / cell.life) : 0;
    return {
      opacity: (1 - k) * (1 - k),
      transform: [
        { translateX: cell.jx * grain + cell.dx * k + (age > 0 ? Math.sin(cell.phase + age / 120) * cell.wobble * k : 0) },
        // Вверх с разгоном, как подхваченная пыль
        { translateY: cell.jy * grain + cell.dy * k * (0.5 + k / 2) },
        { rotate: `${cell.spin * k}deg` },
        { scale: 1 - 0.4 * k },
      ],
    };
  });

  return (
    <Animated.View style={[styles.cell, { left: cell.x, top: cell.y, width: cell.width, height: cell.height }, style]}>
      <View style={{ position: 'absolute', left: -cell.x, top: -cell.y, width, height }}>{children}</View>
    </Animated.View>
  );
};

/**
 * Плашка рассыпается (веб lib/dust): режется на клетки, волна слева направо отрывает их, они улетают вверх
 * и гаснут. children — вид плашки, width×height — её размер; место плашки занято, пока летит пыль.
 */
export const ReactionDust = ({ width, height, onDone, children }) => {
  const cells = useMemo(() => dustCells(width, height), [width, height]);
  const time = useSharedValue(0);

  useEffect(() => {
    const total = dustTotalMs(cells);
    time.value = withTiming(total, { duration: total, easing: Easing.linear });
    const timer = setTimeout(onDone, total);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <View pointerEvents="none" style={{ width, height }}>
      {cells.map((cell) => (
        <DustCell key={`${cell.x}:${cell.y}`} cell={cell} width={width} height={height} time={time}>
          {children}
        </DustCell>
      ))}
    </View>
  );
};

const styles = StyleSheet.create({
  cell: { position: 'absolute', overflow: 'hidden' },
});
