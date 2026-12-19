import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  attributionText, boundsOf, DEFAULT_MAP_STYLE, isMapTiler, mapSource, objectLocation, prepareStyle, routeUrls,
  yandexMapKey, zoomForPitch,
} from './objectMap.js';

test('точка объекта: только числа в пределах широты и долготы', () => {
  assert.deepEqual(objectLocation({ location: { lat: 55.75, lon: 37.62 } }), { lat: 55.75, lon: 37.62 });
  assert.deepEqual(objectLocation({ location: { lat: '55.75', lon: '37.62' } }), { lat: 55.75, lon: 37.62 });
  assert.equal(objectLocation({ location: null }), null);
  assert.equal(objectLocation({}), null);
  assert.equal(objectLocation(null), null);
  assert.equal(objectLocation({ location: { lat: 95, lon: 37 } }), null);
  assert.equal(objectLocation({ location: { lat: 55, lon: 'x' } }), null);
});

test('стиль карты: с сервера; тёмная палитра — только при отдельном тёмном стиле; без настроек — OpenFreeMap', () => {
  const me = { map: { style: 'https://a/light.json', style_dark: 'https://a/dark.json' } };
  assert.deepEqual(mapSource(me, false), { url: 'https://a/light.json', dark: false });
  assert.deepEqual(mapSource(me, true), { url: 'https://a/dark.json', dark: true });
  assert.deepEqual(mapSource({ map: { style: 'https://a/l.json', style_dark: 'https://a/l.json' } }, true), { url: 'https://a/l.json', dark: false });
  assert.deepEqual(mapSource({ map: { style: 'https://a/light.json' } }, true), { url: 'https://a/light.json', dark: false });
  assert.deepEqual(mapSource(null, true), { url: DEFAULT_MAP_STYLE, dark: false });
  assert.equal(isMapTiler('https://api.maptiler.com/maps/streets-v2/style.json?key=k'), true);
  assert.equal(isMapTiler(DEFAULT_MAP_STYLE), false);
});

test('ключ Яндекса и подпись источника данных', () => {
  assert.equal(yandexMapKey({ map: { yandex_key: 'k' } }), 'k');
  assert.equal(yandexMapKey({ map: { yandex_key: null } }), null);
  assert.equal(yandexMapKey(null), null);
  assert.equal(attributionText('https://api.maptiler.com/maps/streets-v2/style.json?key=k'), '© MapTiler © OpenStreetMap contributors');
  assert.equal(attributionText(DEFAULT_MAP_STYLE), '© OpenMapTiles © OpenStreetMap');
  assert.equal(attributionText('https://example.com/style.json'), null);
});

test('маршрут: сначала Навигатор, затем Яндекс Карты', () => {
  assert.deepEqual(routeUrls({ lat: 55.751244, lon: 37.618423 }), [
    'yandexnavi://build_route_on_map?lat_to=55.751244&lon_to=37.618423',
    'yandexmaps://maps.yandex.ru/?rtext=~55.751244,37.618423&rtt=auto',
  ]);
  assert.deepEqual(boundsOf({ lat: 55.7, lon: 37.6 }, { lat: 55.8, lon: 37.5 }).map((x) => Number(x.toFixed(6))), [37.5, 55.7, 37.6, 55.8]);
  assert.deepEqual(boundsOf({ lat: 55.75, lon: 37.6 }, { lat: 55.75, lon: 37.6 }).map((x) => Number(x.toFixed(6))), [37.598, 55.748, 37.602, 55.752]);
});

const style = () => ({
  version: 8,
  sources: { openmaptiles: { type: 'vector' } },
  layers: [
    { id: 'background', type: 'background' },
    { id: 'building', type: 'fill', source: 'openmaptiles', 'source-layer': 'building' },
    { id: 'road-label', type: 'symbol', source: 'openmaptiles', 'source-layer': 'transportation_name', layout: { 'text-field': '{name:latin} {name:nonlatin}', 'text-font': ['Noto Sans Regular'] } },
    { id: 'shield', type: 'symbol', source: 'openmaptiles', 'source-layer': 'transportation_name', layout: { 'text-field': '{ref}' } },
  ],
});

test('стиль: подписи по-русски, номера дорог не трогаются', () => {
  const layers = prepareStyle(style()).layers;
  assert.deepEqual(layers.find((l) => l.id === 'road-label').layout['text-field'], ['coalesce', ['get', 'name:ru'], ['get', 'name']]);
  assert.equal(layers.find((l) => l.id === 'road-label').layout['text-font'][0], 'Noto Sans Regular');
  assert.equal(layers.find((l) => l.id === 'shield').layout['text-field'], '{ref}');
});

test('стиль: объёмные здания после зданий и номера домов шрифтом стиля, если их нет', () => {
  const layers = prepareStyle(style(), true).layers;
  const ids = layers.map((l) => l.id);
  assert.equal(ids.indexOf('building-3d'), ids.indexOf('building') + 1);
  assert.equal(layers.find((l) => l.id === 'building-3d').paint['fill-extrusion-color'], '#2C2F36');
  const numbers = layers.find((l) => l.id === 'housenumber');
  assert.deepEqual(numbers.layout['text-font'], ['Noto Sans Regular']);
  assert.equal(numbers.source, 'openmaptiles');
  assert.equal(ids.indexOf('housenumber'), ids.indexOf('building-3d') + 1);
});

test('стиль: свои объёмные здания и номера домов не дублируются', () => {
  const own = style();
  own.layers.push(
    { id: 'own-3d', type: 'fill-extrusion', source: 'openmaptiles', 'source-layer': 'building' },
    { id: 'own-numbers', type: 'symbol', source: 'openmaptiles', 'source-layer': 'housenumber', layout: { 'text-field': '{housenumber}' } },
  );
  const layers = prepareStyle(own).layers;
  assert.equal(layers.filter((l) => l.type === 'fill-extrusion').length, 1);
  assert.equal(layers.filter((l) => l['source-layer'] === 'housenumber').length, 1);
  assert.equal(layers.find((l) => l.id === 'own-numbers').layout['text-field'], '{housenumber}');
});

test('стиль без зданий — только подписи', () => {
  const layers = prepareStyle({ version: 8, sources: {}, layers: [{ id: 'place', type: 'symbol', layout: { 'text-field': ['get', 'name'] } }] }).layers;
  assert.equal(layers.length, 1);
  assert.deepEqual(layers[0].layout['text-field'], ['coalesce', ['get', 'name:ru'], ['get', 'name']]);
});

test('стиль: номера домов — обычным шрифтом, не курсивом первого слоя', () => {
  const italicFirst = style();
  italicFirst.layers.splice(1, 0, { id: 'water-label', type: 'symbol', source: 'openmaptiles', 'source-layer': 'water_name', layout: { 'text-field': '{name}', 'text-font': ['Noto Sans Italic'] } });
  const numbers = prepareStyle(italicFirst).layers.find((l) => l.id === 'housenumber');
  assert.deepEqual(numbers.layout['text-font'], ['Noto Sans Regular']);
  assert.equal(numbers.paint['text-color'], '#7A746C');
});

test('стиль: все места — с 14 масштаба, номера домов — с 15,5; раньше заданное не сдвигается', () => {
  const own = style();
  own.layers.push(
    { id: 'poi_r20', type: 'symbol', source: 'openmaptiles', 'source-layer': 'poi', minzoom: 17, layout: { 'text-field': '{name}' } },
    { id: 'poi_r1', type: 'symbol', source: 'openmaptiles', 'source-layer': 'poi', minzoom: 13, layout: { 'text-field': '{name}' } },
    { id: 'own-numbers', type: 'symbol', source: 'openmaptiles', 'source-layer': 'housenumber', minzoom: 17, layout: { 'text-field': '{housenumber}' } },
  );
  const layers = prepareStyle(own).layers;
  assert.equal(layers.find((l) => l.id === 'poi_r20').minzoom, 14);
  assert.equal(layers.find((l) => l.id === 'poi_r1').minzoom, 13);
  assert.equal(layers.find((l) => l.id === 'own-numbers').minzoom, 15.5);
  assert.equal(prepareStyle(style()).layers.find((l) => l.id === 'housenumber').minzoom, 15.5);
});

test('масштаб камеры iOS при смене наклона: без смены — тот же, в объём — ближе, обратно — дальше', () => {
  assert.equal(zoomForPitch(16.5, 0, 0), 16.5);
  assert.equal(Number(zoomForPitch(16.5, 0, 55).toFixed(2)), 17.3);
  assert.equal(Number(zoomForPitch(17.3, 55, 0).toFixed(2)), 16.5);
});
