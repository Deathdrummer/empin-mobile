import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../theme';

/**
 * Шильдик (макет заказчика 14.12): серый — «Заявил смену», «Выход не подтверждён», «Заявил»; зелёный (tone="success") —
 * «Подтвердил», «Согласовал». Форма — как у шильдика дня в карточке задания
 */
export const Pill = ({ title, tone }) => {
  const theme = useTheme();
  return (
    <View style={[styles.pill, { backgroundColor: tone === 'success' ? theme.successSoft : theme.neutralSoft }]}>
      <Text style={[styles.text, { color: theme.text }]}>{title}</Text>
    </View>
  );
};

const styles = StyleSheet.create({
  pill: { maxWidth: '100%', borderRadius: 12, paddingHorizontal: 10, paddingVertical: 3 },
  text: { fontSize: 13, fontWeight: '700' },
});
