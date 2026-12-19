import React, { forwardRef, useImperativeHandle, useRef } from 'react';
import { PixelRatio, Platform, Pressable, StyleSheet, View } from 'react-native';
import { Camera, Map as MapView, Marker, NativeUserLocation } from '@maplibre/maplibre-react-native';
import { boundsOf, MAP_VIEW, zoomForPitch } from '../../utils/objectMap';

/**
 * Две карты объекта с одними кнопками (задача 21): по стилю (MapLibre: MapTiler, OpenFreeMap) и Яндекса (MapKit, если
 * сервер прислал ключ). Кнопки управляют ими через ref: zoom(шаг); tilt() — сверху ⇄ объём по наклону камеры (его
 * меняют и пальцами), возвращает «в объёме»; toObject() — к объекту, наклон прежний; fit(я, отступы) — объект и я
 */
const TILTED = 10;

const IOS = Platform.OS === 'ios';
const pitchedZoom = (zoom, from, to) => (IOS ? zoomForPitch(zoom, from, to) : zoom);

/** Карта по стилю с сервера */
export const LibreObjectMap = forwardRef(({ style, location, pin, full, insets, me, onPress }, ref) => {
  const map = useRef(null);
  const camera = useRef(null);
  const center = [location.lon, location.lat];
  const viewState = () => map.current?.getViewState();
  useImperativeHandle(ref, () => ({
    zoom: async (step) => {
      const current = await map.current?.getZoom();
      if (current !== undefined) camera.current?.zoomTo(current + step, { duration: 250 });
    },
    tilt: async () => {
      const now = await viewState();
      if (!now) return null;
      const pitch = now.pitch > TILTED ? 0 : MAP_VIEW.pitch;
      camera.current?.easeTo({ pitch, zoom: pitchedZoom(now.zoom, now.pitch, pitch), duration: 400 });
      return pitch > 0;
    },
    toObject: async () => {
      const now = await viewState();
      const pitch = now && now.pitch <= TILTED ? 0 : MAP_VIEW.pitch;
      const zoom = pitchedZoom(MAP_VIEW.full, now?.pitch ?? pitch, pitch);
      camera.current?.easeTo({ center, zoom, pitch, bearing: 0, duration: 400 });
    },
    fit: async (self, padding) => {
      // iOS подбирает масштаб по прежнему наклону: сначала карта сверху
      const now = IOS ? await viewState() : null;
      if (now?.pitch) camera.current?.easeTo({ pitch: 0, zoom: pitchedZoom(now.zoom, now.pitch, 0), duration: 0 });
      camera.current?.fitBounds(boundsOf(location, self), { padding, pitch: 0, duration: 600 });
    },
  }));
  // Компас, шкала и (i) на iOS MapLibre сам ставит внутри безопасной зоны экрана, на Android — от края
  const edge = Platform.OS === 'ios' ? { top: 0, bottom: 0 } : insets;
  const view = full
    ? {
      compass: true,
      compassPosition: { top: edge.top + 64, left: 16 },
      compassHiddenFacingNorth: true,
      scaleBar: true,
      scaleBarPosition: { top: edge.top + 12, left: 72 },
      attributionPosition: { bottom: edge.bottom + 84, right: 12 },
    }
    : {
      // В шторке задания — texture: карта обрезается скруглением и прокручивается со шторкой
      androidView: 'texture',
      dragPan: false,
      touchZoom: false,
      touchRotate: false,
      touchPitch: false,
      doubleTapZoom: false,
      doubleTapHoldZoom: false,
      compass: false,
      attributionPosition: { bottom: 6, right: 6 },
      onPress,
    };
  return (
    <MapView ref={map} style={StyleSheet.absoluteFill} mapStyle={style} logo={false} attribution {...view}>
      <Camera
        ref={camera}
        initialViewState={{
          center,
          zoom: full ? pitchedZoom(MAP_VIEW.full, 0, MAP_VIEW.pitch) : MAP_VIEW.preview,
          pitch: full ? MAP_VIEW.pitch : 0,
        }}
      />
      <Marker lngLat={center} anchor="bottom" onPress={onPress}>{pin}</Marker>
      {me ? <NativeUserLocation /> : null}
    </MapView>
  );
});

// Отступ логотипа MapKit: на Android — в пикселях, на iOS — в точках
const logoUnits = (dp) => (Platform.OS === 'android' ? PixelRatio.getPixelSizeForLayoutSize(dp) : dp);

/** Карта Яндекса; module — react-native-yamap-plus после YamapInstance.init. Логотип Яндекса не двигается (условия, п. 4.1.3.1) */
export const YandexObjectMap = forwardRef(({ module, location, pin, full, insets, dark, me, onPress }, ref) => {
  const { Yamap, Marker: YandexMarker } = module;
  const map = useRef(null);
  const point = { lat: location.lat, lon: location.lon };
  const cameraNow = () => new Promise((resolve) => (map.current ? map.current.getCameraPosition(resolve) : resolve(null)));
  useImperativeHandle(ref, () => ({
    zoom: async (step) => {
      const now = await cameraNow();
      if (now) map.current?.setZoom(now.zoom + step, 0.25);
    },
    tilt: async () => {
      const now = await cameraNow();
      if (!now) return null;
      const tilt = now.tilt > TILTED ? 0 : MAP_VIEW.pitch;
      map.current?.setCenter(now.point, now.zoom, now.azimuth, tilt, 0.4);
      return tilt > 0;
    },
    toObject: async () => {
      const now = await cameraNow();
      map.current?.setCenter(point, MAP_VIEW.full, 0, now && now.tilt <= TILTED ? 0 : MAP_VIEW.pitch, 0.4);
    },
    // Те же границы, что у карты по стилю: рядом с объектом — не ближе ~400 м
    fit: (self) => {
      const [west, south, east, north] = boundsOf(location, self);
      map.current?.fitMarkers([{ lat: south, lon: west }, { lat: north, lon: east }], 0.6);
    },
  }));
  const gestures = full
    // Логотип — над кнопкой «Построить маршрут»
    ? {
      logoPosition: { horizontal: 'right', vertical: 'bottom' },
      logoPadding: { horizontal: logoUnits(16), vertical: logoUnits(insets.bottom + 68) },
    }
    : { scrollGesturesDisabled: true, zoomGesturesDisabled: true, tiltGesturesDisabled: true, rotateGesturesDisabled: true };
  const yamap = (
    <Yamap
      ref={map}
      style={StyleSheet.absoluteFill}
      nightMode={dark}
      showUserPosition={me}
      initialRegion={{ ...point, zoom: full ? MAP_VIEW.full : MAP_VIEW.preview, tilt: full ? MAP_VIEW.pitch : 0 }}
      {...gestures}
    >
      <YandexMarker point={point} anchor={{ x: 0.5, y: 1 }}>{pin}</YandexMarker>
    </Yamap>
  );
  if (full) return yamap;
  // В шторке карта касаний не получает: на Android MapKit забирает себе любое касание, и шторка не прокручивалась бы
  return (
    <>
      <View style={StyleSheet.absoluteFill} pointerEvents="none" collapsable={false}>{yamap}</View>
      <Pressable style={StyleSheet.absoluteFill} onPress={onPress} />
    </>
  );
});
