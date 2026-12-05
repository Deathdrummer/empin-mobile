/**
 * «Рассыпание» снятой плашки реакции — близко к пыли веба (lib/dust/particles.ts) без снимка экрана:
 * плашка режется на клетки, сначала чуть расходится (зерно), потом волна слева направо с рваным краем
 * отрывает клетки — они уходят вверх с разбросом, покачиваются, крутятся и гаснут.
 */

/** Клеток не больше примерно стольких: в каждой — копия плашки */
export const DUST_TARGET_CELLS = 36;
const MIN_CELL = 4;
/** Фаза «зерна»: все клетки чуть расходятся до отрыва */
export const DUST_CRUMBLE_MS = 160;
const SWEEP_MAX_MS = 420;
const DELAY_NOISE_MS = 140;
const LIFE_MIN_MS = 560;
const LIFE_SPREAD_MS = 420;
/** Дольше этого пыль не длится: столько экран держит ячейку сообщения поверх соседних */
export const DUST_MAX_MS = SWEEP_MAX_MS + DELAY_NOISE_MS + LIFE_MIN_MS + LIFE_SPREAD_MS;

/** Сторона клетки: плашка любой ширины — около DUST_TARGET_CELLS клеток */
export const dustCellSize = (width, height) => Math.max(MIN_CELL, Math.ceil(Math.sqrt((width * height) / DUST_TARGET_CELLS)));

/** Волна: широкая плашка — чуть дольше, но не тянется */
const sweepMs = (width) => Math.min(SWEEP_MAX_MS, 260 + width * 1.5);

/** Клетки плашки width×height и их полёт. rand подменяется в тестах */
export const dustCells = (width, height, rand = Math.random) => {
  const size = dustCellSize(width, height);
  const sweep = sweepMs(width);
  const cells = [];
  for (let y = 0; y < height; y += size) {
    for (let x = 0; x < width; x += size) {
      cells.push({
        x,
        y,
        width: Math.min(size, width - x),
        height: Math.min(size, height - y),
        // Рваный фронт: отрыв по x плюс шум
        delay: (x / width) * sweep + rand() * DELAY_NOISE_MS,
        life: LIFE_MIN_MS + rand() * LIFE_SPREAD_MS,
        // Сдвиг за полёт, px: вверх и вбок (больше вправо, как в вебе)
        dx: (rand() * 2 - 0.7) * 16,
        dy: -(22 + rand() * 34),
        wobble: 1.5 + rand() * 4,
        phase: rand() * Math.PI * 2,
        spin: (rand() * 2 - 1) * 120,
        // Дрожь «зерна», −1…1
        jx: rand() * 2 - 1,
        jy: rand() * 2 - 1,
      });
    }
  }
  return cells;
};

/** Сколько длится вся пыль, мс */
export const dustTotalMs = (cells) => cells.reduce((max, cell) => Math.max(max, cell.delay + cell.life), 0);
