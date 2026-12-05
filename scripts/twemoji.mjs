// Эмодзи картинками Twemoji, как в вебе: копирует SVG из пакета @twemoji/svg той же версии, что у веба,
// в assets/twemoji (файлы сборки, без сети) и пишет карту «код → require» в src/components/chat/twemojiAssets.js.
// Запуск: node scripts/twemoji.mjs <папка пакета @twemoji/svg>
// (например, apps/web/node_modules/@twemoji/svg из репозитория empin-new)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = '15.0.0';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const from = process.argv[2];
if (!from) throw new Error('Укажите папку пакета @twemoji/svg');

const pkg = JSON.parse(fs.readFileSync(path.join(from, 'package.json'), 'utf8'));
if (pkg.name !== '@twemoji/svg' || pkg.version !== VERSION) {
  throw new Error(`Нужен @twemoji/svg ${VERSION} (как в вебе), в папке ${pkg.name} ${pkg.version}`);
}

const names = fs.readdirSync(from)
  .filter((file) => /^[0-9a-f]+(?:-[0-9a-f]+)*\.svg$/.test(file))
  .map((file) => file.slice(0, -4))
  .sort();

// На Android файл сборки — ресурс res/raw с именем без «-» (assets_twemoji_1f44d1f3fd): имена не должны совпасть
const resources = new Map();
for (const name of names) {
  const id = name.replace(/-/g, '');
  if (resources.has(id)) throw new Error(`Одинаковое имя ресурса Android: ${name} и ${resources.get(id)}`);
  resources.set(id, name);
}

const dest = path.join(root, 'assets', 'twemoji');
fs.mkdirSync(dest, { recursive: true });
for (const file of fs.readdirSync(dest)) {
  if (file.endsWith('.svg')) fs.unlinkSync(path.join(dest, file));
}
for (const name of names) fs.copyFileSync(path.join(from, `${name}.svg`), path.join(dest, `${name}.svg`));

const packageLicense = fs.readFileSync(path.join(from, 'license'), 'utf8').trim();
fs.writeFileSync(path.join(dest, 'LICENSE'), `Twemoji graphics
Copyright 2019 Twitter, Inc and other contributors
Copyright jdecked and other contributors (https://github.com/jdecked/twemoji)

The SVG files in this folder are Twemoji graphics licensed under CC-BY 4.0:
https://creativecommons.org/licenses/by/4.0/
They are copied without changes from the npm package @twemoji/svg ${VERSION}
(https://github.com/boywithkeyboard/twemoji_svg), whose license follows.

${packageLicense}
`);

// Обычные require, без функции на каждый: бандл Hermes так меньше на ~0,2 МБ.
// Сам модуль карты Emoji.js подключает при первом эмодзи, а не при запуске приложения
const map = names.map((name) => `  '${name}': require('../../../assets/twemoji/${name}.svg'),`).join('\n');
fs.writeFileSync(path.join(root, 'src', 'components', 'chat', 'twemojiAssets.js'), `// Сгенерировано scripts/twemoji.mjs из @twemoji/svg ${VERSION} — не править руками.
// Код эмодзи (имя файла Twemoji) → картинка из assets/twemoji.
export const TWEMOJI = {
${map}
};
`);

console.log(`Twemoji ${VERSION}: ${names.length} файлов в assets/twemoji, карта — src/components/chat/twemojiAssets.js`);
