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

/**
 * Свои запросы реакций по сообщениям. Своё событие message.updated приходит и на это устройство и может
 * опоздать к следующему нажатию, а ответы двух быстрых нажатий — прийти по очереди. Пока по сообщению
 * летит мой запрос, реакции в ленте — мои; ответ (или откат) применяет только последний из летящих.
 */
export const createReactionRequests = () => {
  const pending = new Map();
  return {
    start: (id) => pending.set(id, (pending.get(id) || 0) + 1),
    // true — запрос был последним по сообщению
    finish: (id) => {
      const left = (pending.get(id) || 1) - 1;
      if (left > 0) pending.set(id, left);
      else pending.delete(id);
      return left === 0;
    },
    has: (id) => pending.has(id),
  };
};

/** Событие о сообщении, по которому летит мой запрос реакции: всё из события, кроме реакций — они мои */
export const keepPendingReactions = (incoming, current, requests) => {
  if (!requests.has(incoming.id)) return incoming;
  const local = current.find((message) => message.id === incoming.id);
  return local ? { ...incoming, reactions: local.reactions } : incoming;
};
