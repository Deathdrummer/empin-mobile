import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

/**
 * Поле формы задания: значок, подпись, значение (пусто — placeholder), подсказка под ним, предупреждение; нажатие
 * открывает выбор. Стили s — формы
 */
export const FieldRow = ({ s, theme, icon, color, label, value, hint, placeholder, onPress, border, warning }) => (
  <Pressable style={({ pressed }) => [s.row, border && s.rowBorder, pressed && { backgroundColor: theme.surfacePressed }]} onPress={onPress}>
    <View style={[s.rowIcon, { backgroundColor: color }]}>
      <Ionicons name={icon} size={16} color="#FFFFFF" />
    </View>
    <View style={s.rowBody}>
      <Text style={s.rowLabel}>{label}</Text>
      <Text style={[s.rowTitle, !value && s.placeholder]} numberOfLines={2}>{value || placeholder}</Text>
      {hint ? <Text style={[s.rowSub, warning && { color: theme.accentText }]} numberOfLines={2}>{hint}</Text> : null}
    </View>
    {warning ? <Ionicons name="warning" size={18} color={theme.accentText} /> : null}
    <Ionicons name="chevron-forward" size={18} color={theme.textMuted} />
  </Pressable>
);
