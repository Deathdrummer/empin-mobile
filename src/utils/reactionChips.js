/**
 * Плашки реакций «Чатов» — как в вебе (thread/messageActions.ts groupReactions и removesChip,
 * MessageReactions.tsx, reactionPeople.ts): кто поставил, аватары или число, кто есть кто, какая плашка ушла и как.
 * user_id реакции — employees.id (как user.staff_id); сравнение через Number(): в легаси id бывает строкой.
 */

/** До стольких поставивших — их аватары на плашке, больше — только число (веб MAX_AVATARS) */
export const MAX_REACTION_AVATARS = 3;

/** Плашки: эмодзи, сколько, кто (id по порядку постановки, без повторов) и есть ли моя — в порядке первого появления */
export const groupReactions = (reactions, myId) => {
  const me = myId == null ? null : Number(myId);
  const groups = new Map();
  (reactions || []).forEach((reaction) => {
    const group = groups.get(reaction.emoji) || { emoji: reaction.emoji, count: 0, mine: false, users: [] };
    const id = Number(reaction.user_id);
    group.count += 1;
    if (!group.users.includes(id)) group.users.push(id);
    if (id === me) group.mine = true;
    groups.set(reaction.emoji, group);
  });
  return [...groups.values()];
};

/** Аватары на плашке: поставивших 1–3 — их id по порядку, 4 и больше — null (на плашке число) */
export const chipAvatars = (group) => (group.count <= MAX_REACTION_AVATARS ? group.users : null);

/** Снятие моей реакции убирает плашку целиком — только тогда она рассыпается (иначе на ней −1) */
export const removesChip = (before, next, emoji) =>
  (before || []).some((reaction) => reaction.emoji === emoji) && !(next || []).some((reaction) => reaction.emoji === emoji);

/**
 * Уходящие плашки после смены реакций: прежние уходящие, кроме вернувшихся, и только что пропавшие —
 * с местом в прежнем ряду. dissolve — плашку убрало моё действие на этом устройстве (dust — его сигнал,
 * ещё не использованный), остальные (снял другой, я на другом устройстве) уходят пружиной.
 */
export const nextLeaving = (leaving, before, after, dust, nextId) => {
  const stay = new Set(after.map((group) => group.emoji));
  const kept = leaving.filter((item) => !stay.has(item.group.emoji));
  const gone = before
    .map((group, index) => ({ group, index }))
    .filter(({ group }) => !stay.has(group.emoji))
    .map(({ group, index }) => ({ id: nextId(), group, index, dissolve: Boolean(dust && dust.emoji === group.emoji) }));
  return [...kept, ...gone];
};

/** Ряд на экране: текущие плашки и уходящие — на прежних местах, пока доигрывают уход */
export const chipsWithLeaving = (groups, leaving) => {
  const list = groups.map((group) => ({ key: group.emoji, group, leaving: null }));
  [...leaving].sort((a, b) => a.index - b.index).forEach((item) => {
    list.splice(Math.min(item.index, list.length), 0, { key: `leaving-${item.id}`, group: item.group, leaving: item });
  });
  return list;
};

/** Свой профиль из сохранённого user (staff_id, full_name «Фамилия Имя Отчество», avatar после профиля) */
export const personFromUser = (user) => {
  if (user?.staff_id == null) return null;
  const [sname, fname, mname] = (user.full_name || '').trim().split(/\s+/);
  return { id: user.staff_id, sname, fname, mname, avatar: user.avatar ?? null };
};

/**
 * Своё фото — из настроек мессенджера (общие для веба и всех телефонов), если они уже пришли: в сохранённом user
 * фото есть только после смены на этом телефоне (ответ входа его не отдаёт)
 */
export const meWithSettingsAvatar = (me, settings) => (me && settings && 'avatar' in settings
  ? { ...me, avatar: settings.avatar ?? null }
  : me);

/**
 * Кто есть кто для аватаров: id → человек. Как в вебе — авторы загруженных сообщений, собеседник личного
 * чата, участники (кто позже — тот главнее); ниже всех свой профиль: в личном чате и «Избранном» chat/info
 * себя не отдаёт. Поля дополняют друг друга: у собеседника из параметров экрана нет фото — остаётся из сообщений.
 */
export const reactionPeople = ({ me, messages, participant, members }) => {
  const map = new Map();
  const put = (id, person) => {
    const key = Number(id);
    if (!person || id == null || id === '' || Number.isNaN(key)) return;
    map.set(key, { ...map.get(key), ...person, id: key });
  };
  put(me?.id, me);
  (messages || []).forEach((message) => put(message.from_id, message.from));
  put(participant?.id, participant);
  (members || []).forEach((member) => put(member?.id, member));
  return map;
};

/** Тот же состав людей (то, что видно на аватаре) — прежняя карта: плашки не перерисовываются от каждого сообщения */
export const samePeople = (a, b) => {
  if (a === b) return true;
  if (!a || !b || a.size !== b.size) return false;
  for (const [id, person] of b) {
    const old = a.get(id);
    if (!old || old.sname !== person.sname || old.fname !== person.fname || old.avatar !== person.avatar) return false;
  }
  return true;
};

const reactionKey = (reaction) => `${Number(reaction.user_id)}:${reaction.emoji}`;

/** Те же реакции в том же порядке */
export const sameReactions = (a, b) => {
  const left = a || [];
  const right = b || [];
  return left.length === right.length && left.every((reaction, index) => reactionKey(reaction) === reactionKey(right[index]));
};

/**
 * Мои намерения поверх реакций с сервера: поставить — добавить мою пару, если её нет; снять — убрать. Чужие
 * реакции остаются как пришли
 */
export const overlayIntents = (reactions, intents, myId) => intents.reduce((list, { emoji, action }) => {
  const has = list.some((reaction) => Number(reaction.user_id) === Number(myId) && reaction.emoji === emoji);
  if (action === 'remove') return has ? list.filter((reaction) => !(Number(reaction.user_id) === Number(myId) && reaction.emoji === emoji)) : list;
  return has ? list : [...list, { user_id: myId, emoji }];
}, reactions || []);

/**
 * Свои запросы реакций по сообщениям. Своё событие message.updated приходит и на это устройство и может
 * опоздать к следующему нажатию, а ответы двух быстрых нажатий — прийти по очереди. Запросы по сообщению,
 * летящие одновременно, — «пачка»: base — реакции до первого из них, known — последнее известное состояние
 * сервера (ответ или событие), intents — мои намерения. Пока пачка летит, на экране — реакции событий с моими
 * намерениями поверх. Когда долетел последний запрос пачки, finish отдаёт итог:
 * - последний успешен — его ответ; recheck — за время пачки сервер показывал другое (не ясно, что свежее);
 * - последний с ошибкой — последнее известное состояние сервера с recheck, а если его нет — base (все упали).
 * start возвращает запрос — его передают в finish (намерение упавшего запроса больше не накладывается).
 * stamp/touchedSince — для страниц ленты: страница, запрошенная до нажатия, мою реакцию не откатывает.
 */
export const createReactionRequests = () => {
  const batches = new Map();
  const touched = new Map();
  let seq = 0;
  return {
    start: (id, base = [], intent = null) => {
      let batch = batches.get(id);
      if (!batch) {
        batch = { count: 0, base, known: null, seen: [], intents: [] };
        batches.set(id, batch);
      }
      batch.count += 1;
      const request = { intent };
      if (intent) batch.intents.push(request);
      seq += 1;
      touched.set(id, seq);
      return request;
    },
    /** Событие о сообщении, пока по нему летит пачка: состояние сервера */
    note: (id, reactions) => {
      const batch = batches.get(id);
      if (!batch) return;
      batch.known = reactions || [];
      batch.seen.push(batch.known);
    },
    finish: (id, { ok = false, reactions = null, request = null } = {}) => {
      const batch = batches.get(id);
      if (!batch) return null;
      batch.count -= 1;
      if (!ok && request) batch.intents = batch.intents.filter((item) => item !== request);
      if (batch.count > 0) {
        if (ok && reactions) {
          batch.known = reactions;
          batch.seen.push(reactions);
        }
        return null;
      }
      batches.delete(id);
      if (ok) {
        // Ответ без реакций (старый сервер) — на экране остаётся как есть
        if (!reactions) return null;
        return { reactions, recheck: batch.seen.some((known) => !sameReactions(known, reactions)) };
      }
      return batch.known ? { reactions: batch.known, recheck: true } : { reactions: batch.base, recheck: false };
    },
    has: (id) => batches.has(id),
    /** Реакции с сервера, пока летит пачка: мои намерения поверх (чужие реакции не теряются) */
    overlay: (id, reactions, myId) => {
      const batch = batches.get(id);
      return batch ? overlayIntents(reactions, batch.intents.map((item) => item.intent), myId) : reactions;
    },
    /** Номер последнего нажатия — на начало загрузки страницы */
    stamp: () => seq,
    /** Реакции сообщения меняли после начала загрузки */
    touchedSince: (id, stamp) => (touched.get(id) ?? 0) > stamp,
  };
};

/**
 * Событие о сообщении, по которому летит мой запрос реакции: всё из события, а реакции — из события с моими
 * намерениями поверх (чужая реакция, поставленная в это время, не пропадает)
 */
export const keepPendingReactions = (incoming, current, requests, myId) => {
  if (!requests.has(incoming.id)) return incoming;
  if (myId == null || !Array.isArray(incoming.reactions)) {
    const local = current.find((message) => message.id === incoming.id);
    return local ? { ...incoming, reactions: local.reactions } : incoming;
  }
  return { ...incoming, reactions: requests.overlay(incoming.id, incoming.reactions || [], myId) };
};

/**
 * Страница ленты (опрос, перечитывание после обрыва) поверх ленты: у сообщений, чьи реакции я менял после
 * начала её загрузки, реакции страницы устарели — остаются текущие; пока по сообщению летит запрос — с моими
 * намерениями поверх
 */
export const pageWithMyReactions = (page, current, requests, stamp, myId) => page.map((message) => {
  if (requests.has(message.id)) return keepPendingReactions(message, current, requests, myId);
  if (!requests.touchedSince(message.id, stamp)) return message;
  const local = current.find((item) => item.id === message.id);
  return local ? { ...message, reactions: local.reactions } : message;
});
