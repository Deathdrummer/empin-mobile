import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays, buildTaskPayload, canCreateOn, catalogWorkSections, chatCount, currentToday, dayRange, daysBetween, describeHistoryEntry, driverForVehicle, filtersKey,
  filtersToParams, filterTags, formatDay, formatQuantity, formFromTask, isDriverAssigned, isOfflineError, nearDayLabel,
  relativeDayLabel, shortName, taskOfChatEvent, taskVehicles, unseenWarnings, validateForm, vehicleName, vehicleSections, vehicleWithDriver, workTitle,
} from './tasks.js';

const me = (...rights) => ({ rights: rights.map((right) => ({ right })) });

test('даты: сдвиг через границу месяца и года, разница в днях, окно дней', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(daysBetween('2026-11-17', '2026-11-20'), 3);
  assert.equal(daysBetween('2026-11-17', '2026-11-16'), -1);
  // Переход на летнее время не сдвигает счёт дней
  assert.equal(daysBetween('2026-03-28', '2026-03-30'), 2);
  assert.deepEqual(dayRange('2026-11-30', '2026-12-02'), ['2026-11-30', '2026-12-01', '2026-12-02']);
});

test('сегодня по серверу: дата сервера, после полуночи по телефону — сдвиг; часы назад не уводят в прошлое', () => {
  assert.equal(currentToday(null, '2026-11-17'), '2026-11-17');
  // Телефон думает, что ещё 17-е, а в Москве уже 18-е
  assert.equal(currentToday({ today: '2026-11-18', phoneDay: '2026-11-17' }, '2026-11-17'), '2026-11-18');
  // Приложение пережило полночь без связи
  assert.equal(currentToday({ today: '2026-11-18', phoneDay: '2026-11-18' }, '2026-11-19'), '2026-11-19');
  // Часы телефона перевели назад — остаёмся на дате сервера
  assert.equal(currentToday({ today: '2026-11-18', phoneDay: '2026-11-18' }, '2026-11-10'), '2026-11-18');
});

test('подписи дня: год только у не текущего, шильдики от «Позавчера» до «Послезавтра»', () => {
  assert.deepEqual(formatDay('2026-11-17', '2026-11-17'), { dateText: '17 ноября', weekDay: 'вторник', year: '' });
  assert.equal(formatDay('2027-01-02', '2026-11-17').year, '2027');
  assert.equal(relativeDayLabel('2026-11-18', '2026-11-17'), 'Завтра');
  assert.equal(relativeDayLabel('2026-11-16', '2026-11-17'), 'Вчера');
  assert.equal(relativeDayLabel('2026-11-20', '2026-11-17'), '20 ноября');
  const pills = dayRange('2026-12-29', '2027-01-04').map((day) => nearDayLabel(day, '2027-01-01'));
  assert.deepEqual(pills, ['', 'Позавчера', 'Вчера', 'Сегодня', 'Завтра', 'Послезавтра', '']);
});

test('кнопка «Добавить задание»: право 1 и не прошедшая дата (П-ЗД-05)', () => {
  assert.equal(canCreateOn(me(1), '2026-11-17', '2026-11-17'), true);
  assert.equal(canCreateOn(me(1), '2026-11-16', '2026-11-17'), false);
  assert.equal(canCreateOn(me(2, 4), '2026-11-18', '2026-11-17'), false);
  assert.equal(canCreateOn(null, '2026-11-18', '2026-11-17'), false);
});

test('ФИО коротко', () => {
  assert.equal(shortName('Иванов Сергей Петрович'), 'Иванов С. П.');
  assert.equal(shortName('  Петров  '), 'Петров');
  assert.equal(shortName(null), '');
});

test('количество: запятая, единица, пусто', () => {
  assert.equal(formatQuantity(12.5, 'м'), '12,5 м');
  assert.equal(formatQuantity(null, 'шт'), '— шт');
  assert.equal(formatQuantity(3, null), '3');
});

test('карточка задания: вид работ с количеством и без, машина без госномера', () => {
  assert.equal(workTitle({ name: 'Монтаж СИП', unit: 'м', quantity: 255 }), 'Монтаж СИП 255 м');
  assert.equal(workTitle({ name: 'Врезка', unit: 'шт', quantity: null }), 'Врезка');
  assert.equal(workTitle({ name: null, unit: 'шт', quantity: 0 }), 'Вид работ 0 шт');
  assert.equal(vehicleName({ name: 'Камаз', plate: 'М819ТЕ797' }), 'Камаз');
  assert.equal(vehicleName({ name: null, plate: 'М819ТЕ797' }), 'Техника');
});

test('форма задания: «Добавить из списка» — справочник без работ плана и уже добавленных (правки 14.12, задача 10)', () => {
  const catalog = [
    { id: 1, name: 'Монтаж СИП', unit: 'м' },
    { id: 2, name: 'Опиловка', unit: 'шт' },
    { id: 3, name: 'Врезка', unit: 'шт' },
    { id: 4, name: null, unit: null },
  ];
  const plan = { items: [{ work_type_id: 1, name: 'Монтаж СИП', unit: 'м', quantity: 255 }] };
  const [section] = catalogWorkSections(catalog, plan, [{ work_type_id: '3', quantity: '' }]);
  assert.deepEqual(section.data.map((item) => item.key), [2, 4]);
  assert.deepEqual(section.data[0], {
    key: 2,
    work: { work_type_id: 2, name: 'Опиловка', unit: 'шт' },
    title: 'Опиловка',
    subtitle: 'шт',
    search: 'Опиловка',
  });
  assert.equal(section.data[1].title, 'Вид работ');
  // Плана нет или справочник ещё не получен
  assert.equal(catalogWorkSections(catalog, { items: [] }, []).at(0).data.length, 4);
  assert.deepEqual(catalogWorkSections(null, plan, []).at(0).data, []);
});

test('история: изменения с «было → стало», приглашения, копирование', () => {
  const entry = {
    action: 'updated',
    actor: { name: 'Иванов Сергей Петрович' },
    fields: ['date', 'executor', 'text'],
    before: { date: '2026-11-18', executor: { type: 'brigade', name: 'Бригада 1' }, text: 'a' },
    after: { date: '2026-11-19', executor: { type: 'staff', name: 'Сидоров Иван' }, text: 'b' },
  };
  assert.deepEqual(describeHistoryEntry(entry, '2026-11-17'), {
    title: 'Изменение: дата, исполнитель, текст',
    actor: 'Иванов С. П.',
    details: ['Дата: 18 ноября → 19 ноября', 'Исполнитель: Бригада 1 → Сидоров Иван'],
  });
  assert.equal(describeHistoryEntry({ action: 'created', context: { copied_from: 5 } }).title, 'Создание копированием');
  assert.equal(describeHistoryEntry({ action: 'invited', after: { staff: { name: 'Кузнецов Олег Иванович' } } }).title, 'Приглашение: Кузнецов О. И.');
  assert.equal(describeHistoryEntry({ action: 'invite_revoked', before: { staff: { name: 'Кузнецов Олег' } } }).title, 'Отзыв приглашения: Кузнецов О.');
  // Записи до списка машин
  assert.equal(describeHistoryEntry({ action: 'updated', fields: ['vehicle'], before: { vehicle: null }, after: { vehicle: { name: 'Кран', plate: 'А1' } } }).details[0], 'Техника: нет → Кран · А1');
  assert.deepEqual(describeHistoryEntry({
    action: 'updated', fields: ['vehicle', 'driver'], before: { vehicle: null, driver: null }, after: { vehicle: { name: 'Кран' }, driver: { name: 'Петров Пётр' } },
  }).details, ['Техника: нет → Кран', 'Водитель: нет → Петров Пётр']);
});

test('история: машины задания списком — с номером и водителем, пусто — «нет» (задача 15)', () => {
  const crane = { id: 2, name: 'Кран', plate: 'А1', driver: { id: 4, staff_id: 40, name: 'Петров Пётр Петрович', assigned: true } };
  const kamaz = { id: 3, name: 'Камаз', plate: null, driver: null };
  const entry = { action: 'updated', fields: ['vehicles'], before: { vehicles: [] }, after: { vehicles: [crane, kamaz] } };
  assert.deepEqual(describeHistoryEntry(entry), {
    title: 'Изменение: техника',
    actor: 'Система',
    details: ['Техника: нет → Кран · А1 · Петров П. П., Камаз'],
  });
  assert.equal(describeHistoryEntry({ ...entry, before: { vehicles: [kamaz] }, after: { vehicles: null } }).details[0], 'Техника: Камаз → нет');
  assert.equal(vehicleWithDriver(crane), 'Кран · А1 · Петров П. П.');
  assert.equal(vehicleWithDriver({ name: null, plate: null, driver: null }), 'Техника');
});

test('фильтры: параметры запроса, метки и ключ кэша не зависят от порядка', () => {
  const filters = { vehicle: { id: 7, label: 'Кран' }, object: { id: 3, label: '1201 · Подстанция' }, brigade: null };
  assert.deepEqual(filtersToParams(filters), { object_id: 3, vehicle_id: 7 });
  assert.deepEqual(filterTags(filters).map((tag) => tag.label), ['1201 · Подстанция', 'Кран']);
  assert.equal(filtersKey(filters), filtersKey({ object: { id: 3 }, vehicle: { id: 7 } }));
  assert.equal(filtersKey({}), '');
});

const task = {
  id: 1,
  date: '2026-11-18',
  object: { id: 10, number: '1201', title: 'Подстанция' },
  executor: { type: 'brigade', brigade_id: 3, name: 'Бригада 1' },
  text: 'Монтаж',
  works: [{ work_type_id: 5, name: 'Кабель', unit: 'м', quantity: 100 }],
  vehicle: { id: 2, name: 'Кран', plate: 'А1' },
  driver: { id: 4, staff_id: 40, name: 'Водитель' },
};

// Машины задания (задача 15): водитель — запись ERP «Водители» (id) и сотрудник (staff_id)
const crane = { id: 2, name: 'Кран', plate: 'А1', driver: { id: 4, staff_id: 40, name: 'Водитель', assigned: true } };
const kamaz = { id: 3, name: 'Камаз', plate: 'М819', driver: null };
const withVehicles = { ...task, vehicle: crane, driver: crane.driver, vehicles: [crane, kamaz] };

test('машины задания: новое поле, без него — прежние vehicle и driver (старый сервер, старая копия на телефоне)', () => {
  assert.deepEqual(taskVehicles(withVehicles), [crane, kamaz]);
  assert.deepEqual(taskVehicles(task), [{ id: 2, name: 'Кран', plate: 'А1', driver: { id: 4, staff_id: 40, name: 'Водитель' } }]);
  assert.deepEqual(taskVehicles({ ...task, driver: undefined }), [{ id: 2, name: 'Кран', plate: 'А1', driver: null }]);
  assert.deepEqual(taskVehicles({ ...task, vehicle: null, driver: null }), []);
  assert.deepEqual(taskVehicles({ ...withVehicles, vehicles: [] }), []);
  assert.deepEqual(taskVehicles(null), []);
  assert.deepEqual(formFromTask(withVehicles).vehicles, [crane, kamaz]);
  assert.deepEqual(formFromTask(null, '2026-11-18').vehicles, []);
});

test('счётчик чата объекта на карточке плана: новое поле, без него — прежний comments_count (старый сервер), нет обоих — 0', () => {
  assert.equal(chatCount({ object_comments_count: 12, comments_count: 3 }), 12);
  assert.equal(chatCount({ object_comments_count: 0, comments_count: 3 }), 0);
  assert.equal(chatCount({ comments_count: 3 }), 3);
  assert.equal(chatCount({}), 0);
  assert.equal(chatCount(null), 0);
});

test('форма: обязательные объект, дата и исполнитель; количества числом', () => {
  const form = formFromTask(null, '2026-11-18');
  assert.equal(validateForm(form), 'Выберите объект');
  assert.equal(validateForm({ ...form, object: task.object }), 'Выберите исполнителя');
  assert.equal(validateForm({ ...formFromTask(task), works: [{ work_type_id: 5, quantity: 'abc' }] }), 'Неверное количество в видах работ');
  assert.equal(validateForm(formFromTask(task)), null);
});

test('новое задание: только заполненное; личный исполнитель — executor_staff_id', () => {
  const form = { ...formFromTask(null, '2026-11-18'), object: task.object, executor: { type: 'staff', staff_id: 9 }, text: '  ' };
  assert.deepEqual(buildTaskPayload(form), { object_id: 10, date: '2026-11-18', executor_staff_id: 9 });
  const full = { ...formFromTask(task), date: '2026-11-18' };
  assert.deepEqual(buildTaskPayload(full), {
    object_id: 10, date: '2026-11-18', brigade_id: 3, text: 'Монтаж',
    works: [{ work_type_id: 5, quantity: 100 }], vehicles: [{ vehicle_id: 2, driver_id: 4 }],
  });
  // Несколько машин — по порядку, без водителя — driver_id: null
  assert.deepEqual(buildTaskPayload({ ...form, vehicles: [kamaz, crane] }).vehicles, [{ vehicle_id: 3, driver_id: null }, { vehicle_id: 2, driver_id: 4 }]);
});

test('правка: только изменённые поля; смена объекта отправляет виды работ', () => {
  const form = formFromTask(task);
  assert.deepEqual(buildTaskPayload(form, task), {});
  assert.deepEqual(buildTaskPayload({ ...form, works: [{ work_type_id: 5, quantity: '100,0' }] }, task), {});
  assert.deepEqual(buildTaskPayload({ ...form, date: '2026-11-19', text: 'Монтаж КТП' }, task), { date: '2026-11-19', text: 'Монтаж КТП' });
  assert.deepEqual(buildTaskPayload({ ...form, object: { id: 11 }, works: [] }, task), { object_id: 11, works: [] });
  assert.deepEqual(buildTaskPayload({ ...form, executor: { type: 'staff', staff_id: 9 } }, task), { executor_staff_id: 9 });
});

test('правка техники: список целиком и по порядку, если изменился; убрали все — пустой список (задача 15)', () => {
  const form = formFromTask(withVehicles);
  assert.deepEqual(buildTaskPayload(form, withVehicles), {});
  // Та же машина и тот же водитель, выбранные заново из справочника, — без изменений
  const picked = { id: 3, name: 'Камаз', plate: 'М819', driver_ids: [], driver: null };
  assert.deepEqual(buildTaskPayload({ ...form, vehicles: [crane, picked] }, withVehicles), {});
  assert.deepEqual(buildTaskPayload({ ...form, vehicles: [kamaz, crane] }, withVehicles), {
    vehicles: [{ vehicle_id: 3, driver_id: null }, { vehicle_id: 2, driver_id: 4 }],
  });
  assert.deepEqual(buildTaskPayload({ ...form, vehicles: [{ ...crane, driver: null }, kamaz] }, withVehicles), {
    vehicles: [{ vehicle_id: 2, driver_id: null }, { vehicle_id: 3, driver_id: null }],
  });
  assert.deepEqual(buildTaskPayload({ ...form, vehicles: [crane] }, withVehicles), { vehicles: [{ vehicle_id: 2, driver_id: 4 }] });
  assert.deepEqual(buildTaskPayload({ ...form, vehicles: [] }, withVehicles), { vehicles: [] });
  // Задание с прежнего сервера: одна машина из vehicle и driver
  assert.deepEqual(buildTaskPayload(formFromTask(task), task), {});
  assert.deepEqual(buildTaskPayload({ ...formFromTask(task), vehicles: [] }, task), { vehicles: [] });
});

test('выбор машины: без машин других строк задания, отмечена машина этой строки (задача 15)', () => {
  const fleet = {
    vehicles: [{ id: 2, name: 'Кран', plate: 'А1', driver_ids: [4] }, { id: 3, name: 'Камаз', plate: null, driver_ids: [] }, { id: 5, name: 'Бурилка', driver_ids: [4, 6] }],
    drivers: [{ id: 4, staff_id: 40, name: 'Петров Пётр' }, { id: 6, staff_id: 60, name: 'Сидоров Сидор' }],
  };
  const [added] = vehicleSections(fleet, [crane, kamaz], null);
  assert.deepEqual(added.data.map((item) => [item.key, item.selected]), [[5, false]]);
  assert.equal(added.data[0].subtitle, 'водитель: Петров П., Сидоров С.');
  const [first] = vehicleSections(fleet, [crane, kamaz], 0);
  assert.deepEqual(first.data.map((item) => [item.key, item.selected]), [[2, true], [5, false]]);
  assert.deepEqual(first.data[0].subtitle, 'А1 · водитель: Петров П.');
  const [second] = vehicleSections(fleet, [crane, kamaz], 1);
  assert.deepEqual(second.data.map((item) => [item.key, item.selected, item.subtitle]), [[3, true, 'водитель не закреплён'], [5, false, 'водитель: Петров П., Сидоров С.']]);
  assert.deepEqual(vehicleSections(null, [], null)[0].data, []);
});

test('водитель для машины: один закреплённый — сам, несколько — выбор, нет — без водителя (ИС-ЗД-06)', () => {
  const drivers = [{ id: 1, name: 'А' }, { id: 2, name: 'Б' }, { id: 3, name: 'В' }];
  assert.equal(driverForVehicle({ driver_ids: [2] }, drivers).driver.id, 2);
  assert.deepEqual(driverForVehicle({ driver_ids: [1, 3] }, drivers).candidates.map((d) => d.id), [1, 3]);
  assert.equal(driverForVehicle({ driver_ids: [1, 3] }, drivers).choose, true);
  assert.deepEqual(driverForVehicle({ driver_ids: [] }, drivers), { driver: null, choose: false, candidates: [] });
  assert.equal(isDriverAssigned({ driver_ids: [2] }, { id: 2 }), true);
  assert.equal(isDriverAssigned({ driver_ids: [2] }, { id: 3 }), false);
});

test('предупреждения сервера: уже подтверждённые в форме не повторяются', () => {
  const warnings = [{ code: 'foreign_object', message: 'Чужой' }, { code: 'driver_not_assigned', message: 'Не закреплён' }];
  assert.deepEqual(unseenWarnings(warnings, ['foreign_object']), ['Не закреплён']);
  assert.deepEqual(unseenWarnings(undefined, []), []);
});

test('нет связи — ошибка без ответа сервера', () => {
  assert.equal(isOfflineError({ request: {}, message: 'Network Error' }), true);
  assert.equal(isOfflineError({ response: { status: 500 } }), false);
});

test('дата с «вчера»/«сегодня» без повтора для дальних дней', async () => {
  const { dayLabelWithDate } = await import('./tasks.js');
  assert.equal(dayLabelWithDate('2026-11-18', '2026-11-19'), 'Вчера, 18 ноября');
  assert.equal(dayLabelWithDate('2026-11-16', '2026-11-19'), '16 ноября');
});

test('событие «Чатов» о сообщении задания: открытая переписка узнаёт своё задание', () => {
  assert.equal(taskOfChatEvent('message.created', { chat_id: 5, message: { id: 9, context: { day: '2026-11-25', task_id: 31 } } }), 31);
  assert.equal(taskOfChatEvent('message.updated', { chat_id: 5, message: { id: 9, context: { task_id: 31 } } }), 31);
  assert.equal(taskOfChatEvent('message.deleted', { chat_id: 5, message_id: 9, task_id: 31 }), 31);
  // Длинное сообщение задания — событие без текста, номер задания рядом
  assert.equal(taskOfChatEvent('message.created', { chat_id: 5, message_id: 9, truncated: true, task_id: 31 }), 31);
  assert.equal(taskOfChatEvent('message.updated', { chat_id: 5, message_id: 9, truncated: true, task_id: 31 }), 31);
  // Личные и групповые чаты (в том числе длинное сообщение), прочие события — не про задания
  assert.equal(taskOfChatEvent('message.created', { chat_id: 5, message: { id: 9 } }), null);
  assert.equal(taskOfChatEvent('message.created', { chat_id: 5, message_id: 9, truncated: true }), null);
  assert.equal(taskOfChatEvent('message.deleted', { chat_id: 5, message_id: 9 }), null);
  assert.equal(taskOfChatEvent('chat.read', { chat_id: 5, task_id: 31 }), null);
});
