import React, { useRef, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { initialWindowMetrics, SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import Toast from 'react-native-toast-message';
import { SvgUri } from 'react-native-svg';
import { attributionText, isMapTiler, mapSource, yandexMapKey } from '../../utils/objectMap';
import { AppToast } from '../../components/ui/AppToast';
import { askLocation, firstFix, openRoute, useMapStyle, useYandex } from './objectMapData';
import { LibreObjectMap, YandexObjectMap } from './ObjectMapEngines';

const MAPTILER_LOGO = 'https://api.maptiler.com/resources/logo.svg';
const quiet = () => {};

const Pin = ({ theme }) => (
  <View style={pin.wrap} pointerEvents="none">
    <View style={[pin.head, { backgroundColor: theme.accent }]}>
      <Ionicons name="construct" size={17} color={theme.onAccent} />
    </View>
    <View style={[pin.tail, { borderTopColor: theme.accent }]} />
  </View>
);

const RoundButton = ({ s, icon, label, onPress, accessibilityLabel }) => (
  <Pressable onPress={onPress} hitSlop={4} style={({ pressed }) => [s.round, pressed && s.pressed]} accessibilityLabel={accessibilityLabel}>
    {icon ? <Ionicons name={icon} size={20} color={s.iconColor} /> : <Text style={s.roundText}>{label}</Text>}
  </Pressable>
);

const ZoomButtons = ({ s, engine }) => (
  <View style={s.zoom}>
    <Pressable onPress={() => engine.current?.zoom(1)} hitSlop={2} style={({ pressed }) => [s.zoomButton, pressed && s.pressed]} accessibilityLabel="Приблизить">
      <Ionicons name="add" size={22} color={s.iconColor} />
    </Pressable>
    <View style={s.zoomDivider} />
    <Pressable onPress={() => engine.current?.zoom(-1)} hitSlop={2} style={({ pressed }) => [s.zoomButton, pressed && s.pressed]} accessibilityLabel="Отдалить">
      <Ionicons name="remove" size={22} color={s.iconColor} />
    </Pressable>
  </View>
);

const RouteButton = ({ s, objectId, location }) => (
  <Pressable onPress={() => openRoute(objectId, location)} style={({ pressed }) => [s.route, pressed && s.routePressed]}>
    <Ionicons name="navigate" size={18} color={s.onAccent} />
    <Text style={s.routeText}>Построить маршрут</Text>
  </Pressable>
);

/** Логотип MapTiler и подпись источника данных — по условиям MapTiler и OpenStreetMap; у Яндекса свой логотип */
const Credits = ({ s, url, logo, bottom }) => {
  const text = attributionText(url);
  return (
    <>
      {isMapTiler(url) ? <View style={[s.logo, logo]} pointerEvents="none"><SvgUri uri={MAPTILER_LOGO} width={56} height={17} onError={quiet} /></View> : null}
      {text ? <Text style={[s.credits, bottom]} numberOfLines={1} pointerEvents="none">{text}</Text> : null}
    </>
  );
};

/** На весь экран: жесты, наклон с объёмными зданиями, компас, «Где я», возврат к объекту, маршрут */
const FullMap = ({ s, theme, renderMap, url, objectId, location, onClose }) => {
  const insets = useSafeAreaInsets();
  const engine = useRef(null);
  const [tilted, setTilted] = useState(true);
  const [me, setMe] = useState(false);

  const tilt = async () => {
    const next = await engine.current?.tilt();
    if (typeof next === 'boolean') setTilted(next);
  };
  const showMe = async () => {
    if (!(await askLocation())) {
      Toast.show({ type: 'info', text1: 'Нет доступа к геопозиции', position: 'top' });
      return;
    }
    setMe(true);
    const self = await firstFix();
    if (!self) return;
    engine.current?.fit(self, { top: insets.top + 150, bottom: insets.bottom + 140, left: 56, right: 104 });
    setTilted(false);
  };

  return (
    <View style={s.full}>
      {renderMap({ ref: engine, full: true, insets, me })}
      <View style={[s.fullTop, { top: insets.top + 8 }]}>
        <RoundButton s={s} icon="close" onPress={onClose} accessibilityLabel="Закрыть" />
      </View>
      <View style={[s.fullSide, { top: insets.top + 120 }]}>
        <ZoomButtons s={s} engine={engine} />
        <RoundButton s={s} label={tilted ? '2D' : '3D'} onPress={tilt} accessibilityLabel={tilted ? 'Карта сверху' : 'Объёмная карта'} />
        <RoundButton s={s} icon="business" onPress={() => engine.current?.toObject()} accessibilityLabel="К объекту" />
        <RoundButton s={s} icon="locate" onPress={showMe} accessibilityLabel="Где я" />
      </View>
      <Credits s={s} url={url} logo={{ left: 16, bottom: insets.bottom + 90 }} bottom={{ right: 48, bottom: insets.bottom + 88 }} />
      <View style={[s.fullBottom, { paddingBottom: insets.bottom + 12 }]}>
        <RouteButton s={s} objectId={objectId} location={location} />
      </View>
      {/* Окно карты закрывает общий Toast приложения — свой экземпляр поверх карты */}
      <AppToast topOffset={insets.top + 8} />
    </View>
  );
};

/**
 * Блок «Карта объекта» в карточке задания (правки 14.12, задача 21; макет В1 8:25–9:26): точка объекта, плюс-минус,
 * «развернуть» на весь экран и «Построить маршрут». location — координаты из ERP; me — /production/me: стиль карты или
 * ключ Яндекса (меняются на сервере без новой сборки)
 */
export const ObjectMap = ({ theme, me, objectId, location }) => {
  const s = styles(theme);
  const engine = useRef(null);
  const [full, setFull] = useState(false);
  const yandex = useYandex(yandexMapKey(me));
  const source = mapSource(me, theme.dark);
  const loaded = useMapStyle(source.url, source.dark, yandex === false);
  const ready = Boolean(yandex || (yandex === false && loaded));
  const url = yandex ? null : loaded?.url;
  const open = () => setFull(true);
  const pinView = <Pin theme={theme} />;
  const renderMap = (props) => (yandex
    ? <YandexObjectMap module={yandex} location={location} pin={pinView} dark={theme.dark} onPress={open} {...props} />
    : <LibreObjectMap style={loaded.style} location={location} pin={pinView} onPress={open} {...props} />);

  return (
    <View>
      <View style={s.preview}>
        {ready ? (
          <>
            {renderMap({ ref: engine, full: false })}
            <View style={s.expand}>
              <RoundButton s={s} icon="expand" onPress={open} accessibilityLabel="Развернуть карту" />
            </View>
            <View style={s.previewZoom}><ZoomButtons s={s} engine={engine} /></View>
            <Credits s={s} url={url} logo={{ left: 8, bottom: 6 }} bottom={{ right: 36, bottom: 7 }} />
          </>
        ) : null}
      </View>
      <RouteButton s={s} objectId={objectId} location={location} />
      <Modal visible={full && ready} animationType="slide" onRequestClose={() => setFull(false)}>
        {/* Отступы окна поверх шторки — свои: корневой SafeAreaProvider их здесь не даёт (как экраны над шторкой в App.js) */}
        <SafeAreaProvider initialMetrics={initialWindowMetrics}>
          <FullMap s={s} theme={theme} renderMap={renderMap} url={url} objectId={objectId} location={location} onClose={() => setFull(false)} />
        </SafeAreaProvider>
      </Modal>
    </View>
  );
};

const pin = StyleSheet.create({
  wrap: { alignItems: 'center' },
  head: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 2.5,
    borderColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.3,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
    elevation: 5,
  },
  tail: {
    width: 0,
    height: 0,
    marginTop: -1,
    borderLeftWidth: 7,
    borderRightWidth: 7,
    borderTopWidth: 10,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
  },
});

const styles = (theme) => {
  const control = {
    backgroundColor: theme.sheet,
    shadowColor: '#000',
    shadowOpacity: theme.dark ? 0.5 : 0.18,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  };
  return {
    ...StyleSheet.create({
      preview: { height: 210, marginTop: 16, borderRadius: 14, overflow: 'hidden', backgroundColor: theme.surfaceAlt },
      expand: { position: 'absolute', top: 10, left: 10 },
      previewZoom: { position: 'absolute', right: 10, top: 40 },
      round: { ...control, width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
      roundText: { fontSize: 14, fontWeight: '700', color: theme.text },
      pressed: { opacity: 0.7 },
      zoom: { ...control, width: 40, borderRadius: 12 },
      zoomButton: { height: 42, alignItems: 'center', justifyContent: 'center' },
      zoomDivider: { height: StyleSheet.hairlineWidth, marginHorizontal: 8, backgroundColor: theme.separator },
      route: {
        flexDirection: 'row',
        gap: 8,
        minHeight: 48,
        marginTop: 10,
        borderRadius: 14,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: theme.accent,
      },
      routePressed: { backgroundColor: theme.accentPressed },
      routeText: { color: theme.onAccent, fontSize: 16, fontWeight: '600' },
      full: { flex: 1, backgroundColor: theme.background },
      fullTop: { position: 'absolute', left: 16 },
      fullSide: { position: 'absolute', right: 12, gap: 12, alignItems: 'center' },
      fullBottom: { position: 'absolute', left: 16, right: 16, bottom: 0 },
      logo: { position: 'absolute' },
      credits: {
        position: 'absolute',
        maxWidth: '70%',
        paddingHorizontal: 4,
        borderRadius: 4,
        fontSize: 9,
        color: '#3A3A3A',
        backgroundColor: 'rgba(255,255,255,0.7)',
        overflow: 'hidden',
      },
    }),
    iconColor: theme.text,
    onAccent: theme.onAccent,
  };
};
