/**
 * Порядок закреплённых чатов — как в вебе (usePinDrag.ts, reorderPinned, withSaved): перетаскивание долгим
 * нажатием, сохранение на сервер, заглушка «Избранного». Функции с 'worklet' считаются и в жесте (поток UI).
 */

/** «Избранное» ещё не создано (пустое незакреплённое сервер не отдаёт) — строка-заглушка, как в вебе */
export const SAVED_STUB_ID = -1;

/** Сколько закреплённых идут подряд с начала списка (сервер отдаёт их первыми) */
export const pinnedCount = (chats) => {
  let count = 0;
  while (count < chats.length && chats[count].pinned) count += 1;
  return count;
};

/** Переставлять можно только там, где видны все закреплённые: «Все», не архив, не поиск; и их хотя бы два */
export const canReorderPinned = ({ folder, archive, query, chats }) => folder === 'all'
  && !archive
  && !String(query || '').trim()
  && pinnedCount(chats) > 1;

/**
 * Куда встанет строка from, сдвинутая на dy: край строки прошёл середину соседней. Высоты строк разные
 * (крупный системный шрифт, превью в одну или две строки), поэтому по каждой; место — в пределах закреплённых
 */
export function dropIndex(from, dy, heights) {
  'worklet';
  let to = from;
  let rest = dy;
  if (rest > 0) {
    while (to + 1 < heights.length && rest >= heights[to + 1] / 2) {
      rest -= heights[to + 1];
      to += 1;
    }
  } else {
    while (to > 0 && -rest > heights[to - 1] / 2) {
      rest += heights[to - 1];
      to -= 1;
    }
  }
  return to;
}

/** Сдвиг строки i, пока строку from тащат к месту to: соседи расступаются на её высоту */
export function rowShift(i, from, to, heights) {
  'worklet';
  if (from < i && i <= to) return -heights[from];
  if (to <= i && i < from) return heights[from];
  return 0;
}

/** Сдвиг строки from до места to: туда она доезжает при отпускании; места 0 и последнее — пределы перетаскивания */
export function dropOffset(from, to, heights) {
  'worklet';
  let offset = 0;
  for (let i = from + 1; i <= to; i += 1) offset += heights[i];
  for (let i = to; i < from; i += 1) offset -= heights[i];
  return offset;
}

/** Новый порядок id после переноса from → to (chat_ids для сервера); на своё место — null, запрос не нужен */
export const movedIds = (ids, from, to) => {
  if (from === to || from < 0 || from >= ids.length || to < 0 || to >= ids.length) return null;
  const next = [...ids];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
};

/** Закреплённые — в порядке ids, остальные на своих местах ниже; незакреплённые и неизвестные id пропускаются */
export const reorderPinned = (chats, ids) => {
  const byId = new Map(chats.map((chat) => [chat.chat_id, chat]));
  const pinned = [];
  ids.forEach((id) => {
    const chat = byId.get(id);
    if (chat?.pinned && !pinned.includes(chat)) pinned.push(chat);
  });
  return [...pinned, ...chats.filter((chat) => !pinned.includes(chat))];
};

/** Порядок закреплённых в списке (неархивных — их видно в «Все») */
export const pinnedIds = (chats) => chats.filter((chat) => chat.pinned && !chat.archived).map((chat) => chat.chat_id);

/** Заглушка «Избранного» под закреплёнными, пока сервер его не отдаёт (как withSaved веба) */
export const withSavedStub = (chats) => {
  if (chats.some((chat) => chat.type === 'saved')) return chats;
  const stub = {
    chat_id: SAVED_STUB_ID,
    type: 'saved',
    title: 'Избранное',
    participant: null,
    members_count: null,
    object: null,
    last_message: null,
    unread_count: 0,
    mentioned: false,
    pinned: false,
    muted: false,
    archived: false,
    activity_at: null,
  };
  // Перед первым видимым незакреплённым: архивный (в том числе только что убранный в архив) её не поднимает
  const at = chats.findIndex((chat) => !chat.pinned && !chat.archived);
  const index = at < 0 ? chats.length : at;
  return [...chats.slice(0, index), stub, ...chats.slice(index)];
};

/**
 * Закрепить или открепить на экране, как applyAction веба: закреплённый — наверх, откреплённый — сразу под
 * закреплёнными. Значение — явное, тем же уходит на сервер
 */
export const setPinned = (chats, chatId, value) => {
  const target = chats.find((chat) => chat.chat_id === chatId);
  if (!target) return chats;
  const next = { ...target, pinned: value };
  const rest = chats.filter((chat) => chat !== target);
  return value ? [next, ...rest] : [...rest.filter((chat) => chat.pinned), next, ...rest.filter((chat) => !chat.pinned)];
};

/**
 * Сохранение порядка закреплённых: на экране — сразу, на сервер — по одному запросу, следом уходит только
 * последний порядок. Ошибка последнего — onFailed(подтверждённый порядок id). Пока тянут строку или порядок
 * сохраняется, список не перечитывается: просьбы копятся и выполняются одной загрузкой после (reload).
 * Ответ загрузки, начатой до перестановки, не применяется — в нём мог прийти прежний порядок.
 * Ошибка, пока тянут следующую строку, не перестраивает список под пальцем: откат — после отпускания на месте,
 * а новая перестановка его заменяет (уходит порядок, который был на экране).
 */
export const createPinOrderSync = ({ save, onFailed, reload }) => {
  let dragging = false;
  let saving = false;
  let next = null;
  let version = 0;
  let confirmed = [];
  let reloadWanted = false;
  let rollback = false; // ошибка сохранения, пока тянули строку: откат после отпускания

  const idle = () => !dragging && !saving;
  const flush = () => {
    if (!idle() || !reloadWanted) return;
    reloadWanted = false;
    reload();
  };

  const run = async () => {
    saving = true;
    let failed = false;
    while (next) {
      const ids = next;
      next = null;
      try {
        await save(ids);
        confirmed = ids;
        failed = false;
      } catch {
        failed = true;
      }
    }
    saving = false;
    if (failed) {
      if (dragging) rollback = true;
      else onFailed(confirmed);
    }
    // Свежий список после сохранения; сольётся с событием chat.updated {pin_order} в одну загрузку
    reloadWanted = true;
    flush();
  };

  return {
    /** Строку подхватили */
    startDrag() {
      dragging = true;
    },
    /** Отпустили: ids — новый порядок, null — на своём месте или жест отменён */
    endDrag(ids) {
      dragging = false;
      if (ids) {
        // Новый порядок — тот, что был на экране; он заменяет несохранённый
        rollback = false;
        version += 1;
        next = ids;
        if (!saving) run();
      } else if (rollback) {
        rollback = false;
        onFailed(confirmed);
      }
      flush();
    },
    /** Перечитать сейчас нельзя — перечитается после; true — отложено */
    deferReload() {
      if (idle()) return false;
      reloadWanted = true;
      return true;
    },
    /** Номер перестановки на начало загрузки */
    ticket: () => version,
    /** Ответ загрузки можно показать: перестановок с её начала не было и сейчас не тянут и не сохраняют */
    accept(ticket, chats) {
      if (ticket === version && idle()) {
        confirmed = pinnedIds(chats);
        return true;
      }
      reloadWanted = true;
      flush();
      return false;
    },
    get busy() {
      return !idle();
    },
  };
};
