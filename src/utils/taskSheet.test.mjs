import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overTaskSheet } from './taskSheet.js';

test('экран над карточкой задания: считаются только экраны под ним', () => {
  const routes = [{ key: 'main', name: 'MainTabs' }, { key: 'form', name: 'TaskForm' }, { key: 'task', name: 'Task' }, { key: 'report', name: 'Report' }];
  assert.equal(overTaskSheet(routes, 'report'), true);
  // Форма открыта до карточки (карточку открыли из уведомления поверх формы)
  assert.equal(overTaskSheet(routes, 'form'), false);
  assert.equal(overTaskSheet(routes, 'task'), false);
  assert.equal(overTaskSheet(routes, 'main'), false);
  assert.equal(overTaskSheet(routes, 'нет такого'), false);
  assert.equal(overTaskSheet(undefined, 'task'), false);
});
