import React from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import Toast from 'react-native-toast-message';
import { Ionicons } from '@expo/vector-icons';
import { useThemedStyles, useTheme } from '../../theme';

const ICONS = { success: 'checkmark-circle', error: 'alert-circle', info: 'information-circle' };

const ToastCard = ({ type, text1, text2 }) => {
  const theme = useTheme();
  const s = useThemedStyles(makeStyles);
  return (
    <View style={s.card} accessibilityRole="alert">
      <Ionicons name={ICONS[type]} size={24} color={{ success: theme.success, error: theme.danger, info: theme.accent }[type]} />
      <View style={s.body}>
        {text1 ? <Text style={s.title}>{text1}</Text> : null}
        {text2 ? <Text style={s.text}>{text2}</Text> : null}
      </View>
    </View>
  );
};

const config = {
  success: (props) => <ToastCard {...props} />,
  error: (props) => <ToastCard {...props} />,
  info: (props) => <ToastCard {...props} />,
};

/** Всплывающее сообщение в стиле приложения. Показывает его последний открытый экземпляр: главный или над шторкой */
export const AppToast = ({ topOffset }) => <Toast config={config} topOffset={topOffset} />;

const makeStyles = (theme) => StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    width: '92%',
    maxWidth: 480,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 14,
    backgroundColor: theme.sheet,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.separator,
    ...Platform.select({
      android: { elevation: 8 },
      default: { shadowColor: '#000', shadowOffset: { width: 0, height: 6 }, shadowOpacity: theme.dark ? 0.5 : 0.18, shadowRadius: 16 },
    }),
  },
  body: { flex: 1 },
  title: { fontSize: 15, fontWeight: '600', color: theme.text },
  text: { fontSize: 14, color: theme.textSecondary, marginTop: 1 },
});
