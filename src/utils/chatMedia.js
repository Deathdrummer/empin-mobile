/**
 * Плитка фото или видео в ленте и в «Медиа» (как mediaThumbUrl веба): уменьшенная копия сервера, иначе кадр видео
 * или само фото. Оригинал — только на весь экран. У маленьких фото, GIF и старого сервера копии нет.
 */
export const mediaTileUri = (item) => {
  if (!item) return undefined;
  return item.previewUri ?? mediaTileFallbackUri(item);
};

/** Плитка без копии (или копия не загрузилась): кадр видео или само фото */
export const mediaTileFallbackUri = (item) => {
  if (!item) return undefined;
  return item.type === 'video' ? item.thumbnailUri : item.uri;
};
