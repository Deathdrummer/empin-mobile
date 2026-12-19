/**
 * Карта объекта в карточке задания (правки 14.12, задача 21): точка из ERP, карта и ключи — с сервера, маршрут в
 * Яндекс Навигаторе или Яндекс Картах
 */

/** Масштаб в карточке и на весь экран, наклон объёмной карты */
export const MAP_VIEW = { preview: 15, full: 16.5, pitch: 55 };

/** Стиль, если сервер его не прислал (старый сервер): OpenFreeMap, без ключа */
export const DEFAULT_MAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';

/** Точка объекта; координат в ERP нет — блока карты нет */
export const objectLocation = (object) => {
  if (!object?.location) return null;
  const lat = Number(object.location.lat);
  const lon = Number(object.location.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon };
};

/**
 * Стиль карты из /production/me. dark — у сервера отдельный тёмный стиль: только тогда добавленные слои рисуются в
 * тёмной палитре (без него тёмная тема показывает светлую карту)
 */
export const mapSource = (me, dark) => {
  const light = me?.map?.style || DEFAULT_MAP_STYLE;
  const night = dark && me?.map?.style_dark && me.map.style_dark !== light ? me.map.style_dark : null;
  return { url: night || light, dark: Boolean(night) };
};

/** Ключ Яндекс MapKit с сервера: задан — карта Яндекса вместо карты по стилю */
export const yandexMapKey = (me) => me?.map?.yandex_key || null;

/** Карта MapTiler: на ней обязателен его логотип (условия MapTiler, п. 6) */
export const isMapTiler = (url) => /^https:\/\/api\.maptiler\.com\//.test(url || '');

/** Подпись источника данных на карте — обязательна по условиям MapTiler и OpenStreetMap */
export const attributionText = (url) => {
  if (isMapTiler(url)) return '© MapTiler © OpenStreetMap contributors';
  if (/^https:\/\/tiles\.openfreemap\.org\//.test(url || '')) return '© OpenMapTiles © OpenStreetMap';
  return null;
};

/** Ссылки «Построить маршрут» без подписи, если сервер их не дал: Навигатор от текущего места, затем Яндекс Карты */
export const routeUrls = ({ lat, lon }) => [
  `yandexnavi://build_route_on_map?lat_to=${lat}&lon_to=${lon}`,
  `yandexmaps://maps.yandex.ru/?rtext=~${lat},${lon}&rtt=auto`,
];

const cos = (degrees) => Math.cos((degrees * Math.PI) / 180);
/**
 * Масштаб для камеры MapLibre на iOS при смене наклона from → to: она переводит масштаб в высоту при прежнем наклоне,
 * потом меняет наклон (CameraUpdateItem.m), и карта уходит дальше или ближе. С поправкой выходит ровно zoom
 */
export const zoomForPitch = (zoom, from, to) => zoom + Math.log2(cos(from) / cos(to));

const MIN_SPAN = 0.004;
const span = (x, y) => {
  const mid = (x + y) / 2;
  const half = Math.max(Math.abs(x - y), MIN_SPAN) / 2;
  return [mid - half, mid + half];
};

/**
 * Границы для двух точек [запад, юг, восток, север] — объект и сотрудник на одном экране; рядом друг с другом — не
 * меньше ~400 м, чтобы карта не приближалась до предела
 */
export const boundsOf = (a, b) => {
  const [west, east] = span(a.lon, b.lon);
  const [south, north] = span(a.lat, b.lat);
  return [west, south, east, north];
};

const RUSSIAN_NAME = ['coalesce', ['get', 'name:ru'], ['get', 'name']];
const usesName = (field) => field !== undefined && /name/.test(JSON.stringify(field));
// С какого масштаба видны все места (магазины, остановки, школы…) и номера домов: стили прячут мелкие места до 16–17
const SHOW_FROM = { poi: 14, housenumber: 15.5 };
const showEarlier = (layer) => {
  const from = SHOW_FROM[layer['source-layer']];
  return from !== undefined && layer.type === 'symbol' && (layer.minzoom ?? 0) > from ? { ...layer, minzoom: from } : layer;
};
const russian = (layer) => (layer.type === 'symbol' && usesName(layer.layout?.['text-field'])
  ? { ...layer, layout: { ...layer.layout, 'text-field': RUSSIAN_NAME } }
  : layer);
const regularFont = (layers) => {
  const fonts = layers.map((l) => l.layout?.['text-font']).filter(Array.isArray);
  return fonts.find((f) => f.some((name) => /Regular/.test(name))) || fonts[0];
};

/**
 * Стиль для приложения: подписи — по-русски (в стилях OpenMapTiles они латиницей с местным названием), все места и
 * номера домов — раньше, номера домов и объёмные здания — если стиль их не рисует. dark — стиль тёмный (mapSource)
 */
export const prepareStyle = (style, dark = false) => {
  const layers = style.layers.map((layer) => showEarlier(russian(layer)));
  const building = layers.find((l) => l['source-layer'] === 'building');
  if (!building) return { ...style, layers };
  const source = building.source;
  if (!layers.some((l) => l.type === 'fill-extrusion')) {
    // Объём — после последнего слоя зданий, под подписями
    const at = layers.map((l) => l['source-layer']).lastIndexOf('building') + 1;
    layers.splice(at, 0, {
      id: 'building-3d',
      type: 'fill-extrusion',
      source,
      'source-layer': 'building',
      minzoom: 14,
      paint: {
        'fill-extrusion-color': dark ? '#2C2F36' : '#E3DED7',
        'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 0],
        'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
        'fill-extrusion-opacity': 0.85,
      },
    });
  }
  if (!layers.some((l) => l['source-layer'] === 'housenumber')) {
    const font = regularFont(layers);
    // Сразу над зданиями, под остальными подписями: улицы и места важнее номеров домов
    layers.splice(layers.map((l) => l['source-layer']).lastIndexOf('building') + 1, 0, {
      id: 'housenumber',
      type: 'symbol',
      source,
      'source-layer': 'housenumber',
      minzoom: SHOW_FROM.housenumber,
      layout: { 'text-field': ['get', 'housenumber'], 'text-size': 11, ...(font ? { 'text-font': font } : {}) },
      paint: {
        'text-color': dark ? '#A2A6AE' : '#7A746C',
        'text-halo-color': dark ? '#1C1D21' : '#FFFFFF',
        'text-halo-width': 1,
      },
    });
  }
  return { ...style, layers };
};
