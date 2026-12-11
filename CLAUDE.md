# Правила работы с проектом
- API бэкенд: сервер новой ERP `empin-new` (NestJS, `apps/api`), мобильные маршруты — `/api/auth/*`, `/api/messenger/*`, `/api/production/*`, `/api/timesheet/*`
- бэкенд локальный и он не участвует в запросах. Приложение работает с боевым API в который я заливаю обновления, которые ты вносишь в локальном бэкенде
- адрес боевого API бэкенда: https://empin-pro.com/api/api — `DEFAULT_API_BASE_URL` в `src/services/apiConfig.js` и `EXPO_PUBLIC_API_BASE_URL` профилей `testflight` и `play-internal` в `eas.json`. Первый `/api` отрезает прокси сайта, второй — начало мобильных маршрутов, он обязателен. Авторизация Pusher (`/broadcasting/auth`) и файлы (`/storage/…`) — без второго `/api`: https://empin-pro.com/api/broadcasting/auth, https://empin-pro.com/api/storage/… (`serverUrl` в `src/services/apiConfig.js`). Другой адрес — через `EXPO_PUBLIC_API_BASE_URL` (`.env.example`)
- https://empin-pro.ru/api — прежний сервер (Laravel), к нему ходят старые сборки приложения. Текущая сборка обращается туда только при переходе: если на телефоне сохранён вход старого сервера, снимает там push- и VoIP-токены телефона (`DELETE /messenger/calls/push-token`, `DELETE /messenger/calls/voip-token`) и выходит (`POST /auth/logout`) — `src/services/legacySession.js`, вызов в `App.js`. Пока старый сервер не ответит на выход, повторяет при каждом запуске
- приложение я проверяю на эмуляторе BlueStacks (общий UI/UX)
- звонки и всё связанное с WebRTC/аудио тестируется на двух реальных Android-телефонах с dev APK сборками, подключённых к Expo через USB


## Архитектурные особенности

### Таблицы users и staff — разные ID
В AsyncStorage хранится объект `user` со следующими полями:
- `user.id` — ID из таблицы `users` (аутентификация)
- `user.staff_id` — ID из таблицы `staff` (профиль сотрудника)

API эндпоинты (getAllStaff и др.) возвращают ID из таблицы `staff`.

**Правило:** при сравнении текущего пользователя с данными из staff-запросов — всегда использовать `user.staff_id`, а не `user.id`.

## Правила работы с кодом
- Не выдумывай и не усложняй код!
- всегда ищи best practice решения
- используй поиск через Context7/WebSearch если нужны данные для библиотек/багов