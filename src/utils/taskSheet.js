/**
 * Карточка задания — шторка. Экран, открытый над ней, на iPhone тоже показывается отдельным окном: иначе он остался бы
 * под шторкой. Здесь — есть ли под экраном карточка задания
 */
export const overTaskSheet = (routes, key) => {
  const index = (routes || []).findIndex((route) => route.key === key);
  return index > 0 && routes.slice(0, index).some((route) => route.name === 'Task');
};
