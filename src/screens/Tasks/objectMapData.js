import { useEffect, useState } from 'react';
import { Linking, PermissionsAndroid, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Toast from 'react-native-toast-message';
import { LocationManager } from '@maplibre/maplibre-react-native';
import { productionAPI } from '../../services/production';
import { DEFAULT_MAP_STYLE, prepareStyle, routeUrls } from '../../utils/objectMap';

/** Данные карты объекта (задача 21): стиль, карта Яндекса по ключу, геопозиция сотрудника, маршрут */

const STYLE_TIMEOUT = 15000;
const STYLE_STORE = '@objectMapStyle:';

const download = async (url) => {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), STYLE_TIMEOUT);
  try {
    const response = await fetch(url, { signal: abort.signal });
    if (!response.ok) throw Object.assign(new Error(String(response.status)), { status: response.status });
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
};

// Стиль по адресу и теме — один раз за запуск. Не загрузился: ключ отозван или квота кончилась (4xx) — OpenFreeMap;
// нет связи — подготовленный с прошлого раза; его нет — карты нет до следующего открытия
const loaded = new Map();
const loadStyle = (url, dark) => {
  const key = `${dark ? 'dark' : 'light'} ${url}`;
  if (!loaded.has(key)) {
    loaded.set(key, download(url)
      .then((json) => {
        const style = prepareStyle(json, dark);
        AsyncStorage.setItem(STYLE_STORE + key, JSON.stringify(style)).catch(() => {});
        return { style, url };
      })
      .catch(async (error) => {
        loaded.delete(key);
        if (error.status >= 400 && error.status < 500 && url !== DEFAULT_MAP_STYLE) return loadStyle(DEFAULT_MAP_STYLE, false);
        const saved = await AsyncStorage.getItem(STYLE_STORE + key).catch(() => null);
        return saved ? { style: JSON.parse(saved), url } : null;
      }));
  }
  return loaded.get(key);
};

/** { style, url } — url того стиля, что показан (по нему логотип и подпись); null — ещё нет или не загрузился */
export const useMapStyle = (url, dark, enabled) => {
  const [state, setState] = useState(null);
  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;
    loadStyle(url, dark).then((next) => { if (live && next) setState(next); });
    return () => { live = false; };
  }, [url, dark, enabled]);
  return state;
};

// MapKit — один раз за запуск: язык, затем ключ (react-native-yamap-plus). Модуль подключается только здесь: без
// ключа Яндекса он не загружается. Не вышло — карта по стилю
let yandex = null;
const loadYandex = (key) => {
  if (!yandex) {
    yandex = (async () => {
      const module = require('react-native-yamap-plus');
      await module.YamapInstance.setLocale('ru_RU');
      await module.YamapInstance.init(key);
      return module;
    })().catch(() => false);
  }
  return yandex;
};

/** Модуль карты Яндекса: undefined — подключается, false — нет (ключа нет или не вышло) */
export const useYandex = (key) => {
  const [module, setModule] = useState(key ? undefined : false);
  useEffect(() => {
    if (!key) {
      setModule(false);
      return undefined;
    }
    let live = true;
    loadYandex(key).then((next) => { if (live) setModule(next); });
    return () => { live = false; };
  }, [key]);
  return module;
};

/** Доступ к геопозиции; на Android хватает приблизительной */
export const askLocation = async () => {
  if (Platform.OS !== 'android') return LocationManager.requestPermissions();
  const { ACCESS_FINE_LOCATION: FINE, ACCESS_COARSE_LOCATION: COARSE } = PermissionsAndroid.PERMISSIONS;
  const result = await PermissionsAndroid.requestMultiple([FINE, COARSE]);
  return [FINE, COARSE].some((permission) => result[permission] === PermissionsAndroid.RESULTS.GRANTED);
};

/**
 * Где сотрудник: первое новое обновление геопозиции, не дольше 10 с. addListener сразу отдаёт прошлую точку — она
 * пропускается; на iOS до первой точки приходят события без координат (от компаса) — тоже
 */
export const firstFix = () => new Promise((resolve) => {
  let armed = false;
  let timer = null;
  let listener = null;
  const finish = (point) => {
    clearTimeout(timer);
    LocationManager.removeListener(listener);
    resolve(point);
  };
  listener = (position) => {
    if (armed && position?.coords) finish({ lat: position.coords.latitude, lon: position.coords.longitude });
  };
  timer = setTimeout(() => finish(null), 10000);
  LocationManager.addListener(listener);
  armed = true;
});

const ROUTE_TIMEOUT = 4000;

/**
 * «Построить маршрут» (правки 14.12, задача 21): ссылки с сервера — с подписью Яндекса, если она настроена; нет
 * связи — без подписи. Навигатор, если его нет — Яндекс Карты, нет ни того, ни другого — никуда
 */
export const openRoute = async (objectId, location) => {
  const signed = objectId
    ? await productionAPI.route(objectId, ROUTE_TIMEOUT).then((data) => data?.links).catch(() => null)
    : null;
  for (const url of signed?.length ? signed : routeUrls(location)) {
    try {
      await Linking.openURL(url);
      return;
    } catch {
      // Приложение не установлено — следующее
    }
  }
  Toast.show({ type: 'info', text1: 'Не установлены Яндекс Навигатор и Яндекс Карты', position: 'top' });
};
