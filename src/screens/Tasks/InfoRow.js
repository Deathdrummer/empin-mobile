import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Pill } from '../../components/ui/Pill';

/**
 * Строка сведений карточки задания и окна отчёта: значок (Icon — набор значков, по умолчанию Ionicons) или флажок
 * подтверждения (check), подпись, значение, зелёный шильдик справа (не помещается — под значением), строки под ним,
 * предупреждение. С onPress — нажимается вся строка
 */
export const InfoRow = ({
  s, theme, Icon = Ionicons, icon, color, check, label, value, pill, lines = [], warning, right, border, onPress, accessibilityRole,
  accessibilityState,
}) => {
  const Row = onPress ? Pressable : View;
  return (
    <Row style={[s.infoRow, border && s.rowBorder]} onPress={onPress} accessibilityRole={accessibilityRole} accessibilityState={accessibilityState}>
      {check || (
        <View style={[s.rowIcon, { backgroundColor: color }]}>
          <Icon name={icon} size={16} color="#FFFFFF" />
        </View>
      )}
      <View style={s.rowBody}>
        {label ? <Text style={s.rowLabel}>{label}</Text> : null}
        <View style={local.line}>
          <Text style={[s.rowTitle, local.value]}>{value}</Text>
          {pill ? <Pill title={pill} tone="success" /> : null}
        </View>
        {lines.filter(Boolean).map((line) => <Text key={line} style={s.rowSub}>{line}</Text>)}
        {warning ? <Text style={[s.rowSub, { color: theme.accentText }]}>{warning}</Text> : null}
      </View>
      {warning ? <Ionicons name="warning" size={18} color={theme.accentText} /> : null}
      {right}
    </Row>
  );
};

const local = StyleSheet.create({
  // Шильдик — справа от значения, не помещается — под ним
  line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 8, rowGap: 4 },
  value: { flexShrink: 1 },
});
