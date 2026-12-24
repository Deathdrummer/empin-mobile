import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { View, ActivityIndicator, StyleSheet, StatusBar, Platform } from 'react-native';
import * as NavigationBar from 'expo-navigation-bar';
import * as SystemUI from 'expo-system-ui';
import * as SplashScreen from 'expo-splash-screen';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ActionSheetProvider } from '@expo/react-native-action-sheet';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { NavigationContainer, DarkTheme, DefaultTheme } from '@react-navigation/native';
import { SafeAreaProvider, initialWindowMetrics } from 'react-native-safe-area-context';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import LoginScreen from './src/screens/LoginScreen';
import { MainTabsNavigator } from './src/navigation/MainTabsNavigator';
import ChatScreen from './src/screens/Messenger/ChatScreen';
import ChatInfoScreen from './src/screens/Messenger/ChatInfoScreen';
import ChatMediaScreen from './src/screens/Messenger/ChatMediaScreen';
import ChatArchiveScreen from './src/screens/Messenger/ChatArchiveScreen';
import TaskScreen from './src/screens/Tasks/TaskScreen';
import TaskFormScreen from './src/screens/Tasks/TaskFormScreen';
import TurvScreen from './src/screens/Turv/TurvScreen';
import ReportScreen from './src/screens/Reports/ReportScreen';
import ApprovalsScreen from './src/screens/Reports/ApprovalsScreen';
import ObjectHistoryScreen from './src/screens/Reports/ObjectHistoryScreen';
import { PRODUCTION_CACHE_KEY, resetProductionState } from './src/services/production';
import { clearTaskChatOutbox } from './src/services/taskChat';
import { clearAttendanceState } from './src/services/attendance';
import { clearReportsState } from './src/services/reports';
import { clearDrafts, DRAFTS_STORAGE_KEY } from './src/services/drafts';
import { clearPendingReplies } from './src/services/messageActions';
import { API_BASE_URL, authAPI, setUnauthorizedCallback } from './src/services/api';
import { clearLegacySession, TOKEN_SERVER_STORAGE_KEY } from './src/services/legacySession';
import EmpinVoip from './modules/empin-voip';
import { disconnectPusher } from './src/services/pusher';
import { useAppStatePermissions } from './src/hooks/useAppStatePermissions';
import { requestCallPermissions } from './src/utils/requestCallPermissions';
import { CallProvider } from './src/contexts/CallContext';
import { VoicePlayerOverlay } from './src/components/chat/VoicePlayerBar';
import { resetVoicePlayer } from './src/services/voicePlayer';
import { resetMediaSpeedsSync, useMediaSpeedsSync } from './src/services/mediaSpeeds';
import { clearMessengerSettings } from './src/services/messengerSettings';
import { CHAT_FOLDERS_STORAGE_KEY } from './src/services/chatFolders';
import { useMessengerSync } from './src/hooks/useMessengerSync';
import { navigationRef } from './src/services/navigationRef';
import { GlobalCallModal } from './src/components/messenger/GlobalCallModal';
import { IncomingShare } from './src/components/messenger/IncomingShare';
import { AppToast } from './src/components/ui/AppToast';
import {
  startPushRegistration,
  unregisterPushNotifications,
} from './src/services/pushNotifications';
import { disableIosVoip, unregisterIosVoipToken } from './src/services/iosVoip';
import { restoreThemePreference, useTheme } from './src/theme';
import { STATUS_BAR_HIDDEN } from './src/utils/statusBar';
import { overTaskSheet } from './src/utils/taskSheet';
import { restoreChatSounds } from './src/services/chatSounds';
import { getOpenChatsOnStart, START_SCREEN_STORAGE_KEY } from './src/services/startScreen';

const Stack = createNativeStackNavigator();

const TOAST_TOP = (initialWindowMetrics?.insets.top ?? 0) + 8;

// Карточка задания — шторка снизу, закрывается свайпом вниз. На iPhone — системная: сверху виден край экрана под ней
const taskSheetOptions = (theme) => ({
  presentation: 'formSheet',
  sheetAllowedDetents: [Platform.OS === 'ios' ? 1 : 0.95],
  sheetCornerRadius: 22,
  contentStyle: { backgroundColor: theme.sheet },
});

// iPhone: строкой состояния над экранами навигации управляют сами экраны (react-native-screens), а не StatusBar.
// Без своего стиля они берут тему телефона, а не приложения — при тёмной теме приложения значки сливались с фоном
const screenOptions = (statusBarStyle) => ({ navigation, route }) => ({
  headerShown: false,
  ...(Platform.OS === 'ios' ? { statusBarStyle } : null),
  // Над шторкой — на весь экран, а не карточкой поверх карточки
  ...(overTaskSheet(navigation.getState().routes, route.key) ? { presentation: 'fullScreenModal' } : null),
});

// iPhone: шторка задания и экраны над ней открываются поверх приложения — уведомления у каждого свои (Toast).
// Экранам над шторкой корневой SafeAreaProvider отступов не даёт — у них свой
const screenLayout = ({ children, navigation, route }) => {
  if (Platform.OS !== 'ios') return children;
  if (route.name === 'Task') {
    return (
      <>
        {children}
        <AppToast topOffset={16} />
      </>
    );
  }
  if (!overTaskSheet(navigation.getState().routes, route.key)) return children;
  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      {children}
      <AppToast topOffset={TOAST_TOP} />
    </SafeAreaProvider>
  );
};

// Вход старого сервера (empin-pro.ru): там снимаются push и VoIP этого телефона. Вызов при загрузке модуля:
// index.js импортирует App раньше фоновых обработчиков (push звонка на Android, VoIP на iPhone), поэтому token
// прочитан до первого 401 нового сервера, который его стирает. Запуск этого не ждёт
clearLegacySession({ storage: AsyncStorage, apiBase: API_BASE_URL, getVoipToken: () => EmpinVoip?.getVoipTokenAsync(), fetch });

// Заставка остаётся, пока читаются вход, тема и настройки: иначе после неё мелькает экран загрузки
SplashScreen.preventAutoHideAsync().catch(() => {});

export default function App() {
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [loading, setLoading] = useState(true);
  // Первый экран после входа: табель или «Чаты» (настройка в профиле)
  const [startRoute, setStartRoute] = useState('Timesheet');
  const theme = useTheme();

  // Фон и цвета навигации из темы: без белых вспышек при переходах в тёмной теме
  const navigationTheme = useMemo(() => {
    const base = theme.dark ? DarkTheme : DefaultTheme;
    return {
      ...base,
      colors: {
        ...base.colors,
        primary: theme.accent,
        background: theme.background,
        card: theme.surface,
        text: theme.text,
        border: theme.separator,
        notification: theme.accent,
      },
    };
  }, [theme]);

  const stackScreenOptions = useMemo(
    () => screenOptions(theme.statusBar === 'light-content' ? 'light' : 'dark'),
    [theme.statusBar],
  );

  // Автоматическое обновление прав при возврате в приложение
  useAppStatePermissions();
  // Непрочитанные сообщения и открытие чата по уведомлению
  useMessengerSync(isLoggedIn);
  // Скорости голосовых и видео — общие для устройств сотрудника
  useMediaSpeedsSync(isLoggedIn);

  const clearSession = useCallback(async ({ notifyServer = false } = {}) => {
    // Голосовое прежнего сотрудника не звучит на экране входа; его неотправленная скорость не уходит от имени следующего,
    // его настройки мессенджера (общий источник) не видны следующему
    resetVoicePlayer();
    resetMediaSpeedsSync();
    clearMessengerSettings();
    try {
      if (notifyServer) {
        await Promise.allSettled([
          unregisterPushNotifications(),
          unregisterIosVoipToken(),
        ]);
        await authAPI.logout();
      }
    } finally {
      await Promise.allSettled([
        disconnectPusher(),
        disableIosVoip(),
        AsyncStorage.multiRemove(['token', 'user', 'permissions', TOKEN_SERVER_STORAGE_KEY, '@pendingCall', DRAFTS_STORAGE_KEY, START_SCREEN_STORAGE_KEY, CHAT_FOLDERS_STORAGE_KEY]),
        // Неотправленные ответы из уведомлений не должны уйти от имени следующего пользователя
        clearPendingReplies(),
        // Неотправленная переписка заданий не должна уйти от имени следующего сотрудника
        clearTaskChatOutbox(),
        // И отметки выхода, заявки и подтверждения
        clearAttendanceState(),
        clearReportsState(),
      ]);
      clearDrafts();
      // Задания и права прежнего сотрудника не должны остаться в памяти, а отложенное сохранение — записать их снова
      resetProductionState();
      await AsyncStorage.removeItem(PRODUCTION_CACHE_KEY).catch(() => {});
      // Следующий пользователь на этом телефоне начинает с табеля
      setStartRoute('Timesheet');
      setIsLoggedIn(false);
    }
  }, []);

  useEffect(() => {
    requestCallPermissions();
  }, []);

  // Системная панель Android видна всегда, как в Telegram: экраны отступают от неё сами (insets).
  // Цвет значков — по теме приложения: она может не совпадать с темой телефона
  useEffect(() => {
    if (Platform.OS === 'android') NavigationBar.setStyle(theme.dark ? 'dark' : 'light');
  }, [theme.dark]);

  // Фон окна под приложением — по теме приложения. Иначе при светлом телефоне и тёмной теме он остаётся
  // светлым и виден полосой, когда открывается клавиатура
  useEffect(() => {
    SystemUI.setBackgroundColorAsync(theme.background).catch(() => {});
  }, [theme.background]);

  useEffect(() => {
    checkAuth();

    // Устанавливаем callback для принудительного выхода при 401
    setUnauthorizedCallback(() => clearSession());

    return () => {
      setUnauthorizedCallback(null);
    };
  }, [clearSession]);

  const checkAuth = async () => {
    try {
      // Тему восстанавливаем, пока виден экран загрузки, чтобы интерфейс не мигнул другой темой
      const [token, openChats] = await Promise.all([
        AsyncStorage.getItem('token'),
        getOpenChatsOnStart(),
        restoreThemePreference(),
        restoreChatSounds(),
      ]);
      const loggedIn = !!token;
      setStartRoute(openChats ? 'Chats' : 'Timesheet');
      setIsLoggedIn(loggedIn);
    } catch (error) {
      setIsLoggedIn(false);
    } finally {
      setLoading(false);
    }
  };

  // Первый экран (вход или приложение) размечен — заставку можно убрать
  const hideSplash = useCallback(() => {
    SplashScreen.hide();
  }, []);

  const handleLoginSuccess = () => {
    setIsLoggedIn(true);
  };

  useEffect(() => {
    if (isLoggedIn) return startPushRegistration();
    return undefined;
  }, [isLoggedIn]);

  const handleLogout = async () => {
    await clearSession({ notifyServer: true });
  };

  if (loading) {
    return (
      <View style={[styles.loadingContainer, { backgroundColor: theme.background }]}>
        <ActivityIndicator size="large" color={theme.accent} />
      </View>
    );
  }

  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <GestureHandlerRootView style={styles.appContainer}>
        {/* Клавиатура кадр за кадром (чат как в Telegram). Android работает во весь экран (edge-to-edge) */}
        <KeyboardProvider statusBarTranslucent navigationBarTranslucent>
        <ActionSheetProvider>
          <CallProvider isLoggedIn={isLoggedIn}>
            {/* На iPhone строка состояния видна (иначе содержимое заходит под «чёлку»), на Android — во весь экран */}
            <StatusBar hidden={STATUS_BAR_HIDDEN} barStyle={theme.statusBar} />
            <View style={[styles.appContainer, { backgroundColor: theme.background }]} onLayout={hideSplash}>
              {isLoggedIn ? (
                <NavigationContainer ref={navigationRef} theme={navigationTheme}>
                  <Stack.Navigator screenOptions={stackScreenOptions} screenLayout={screenLayout}>
                    <Stack.Screen name="MainTabs">
                      {() => <MainTabsNavigator initialRouteName={startRoute} onLogout={handleLogout} />}
                    </Stack.Screen>
                    <Stack.Screen name="Chat">
                      {props => <ChatScreen {...props} onLogout={handleLogout} />}
                    </Stack.Screen>
                    <Stack.Screen name="ChatInfo" component={ChatInfoScreen} />
                    <Stack.Screen name="ChatMedia" component={ChatMediaScreen} />
                    <Stack.Screen name="ChatArchive" component={ChatArchiveScreen} />
                    <Stack.Screen name="Task" component={TaskScreen} options={taskSheetOptions(theme)} />
                    <Stack.Screen name="TaskForm" component={TaskFormScreen} />
                    <Stack.Screen name="Turv" component={TurvScreen} />
                    <Stack.Screen name="Report" component={ReportScreen} />
                    <Stack.Screen name="Approvals" component={ApprovalsScreen} />
                    <Stack.Screen name="ObjectHistory" component={ObjectHistoryScreen} />
                  </Stack.Navigator>
                </NavigationContainer>
              ) : (
                <LoginScreen onLoginSuccess={handleLoginSuccess} />
              )}
              {/* Полоска плеера голосовых поверх экранов без своей полоски */}
              {isLoggedIn && <VoicePlayerOverlay />}
              <AppToast topOffset={TOAST_TOP} />
              {isLoggedIn && <GlobalCallModal />}
              <IncomingShare isLoggedIn={isLoggedIn} />
            </View>
          </CallProvider>
        </ActionSheetProvider>
        </KeyboardProvider>
      </GestureHandlerRootView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  appContainer: {
    flex: 1,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
});
