/**
 * Плашки реакций у сообщения переписки задания: { emoji, count, hasCurrentUserReacted }. Сервер (и новый, и легаси)
 * отдаёт реакции уже по эмодзи — [{ emoji, count, isOwn }]; сырой список [{ user_id, emoji }] группируется здесь,
 * своя — по сотруднику (staff_id), сравнение через Number().
 */
export const groupTaskReactions = (reactions, myStaffId) => {
  if (!Array.isArray(reactions)) return [];
  const groups = new Map();
  reactions.forEach((reaction) => {
    if (!reaction?.emoji) return;
    const group = groups.get(reaction.emoji) ?? { emoji: reaction.emoji, count: 0, hasCurrentUserReacted: false };
    if (reaction.count !== undefined) {
      group.count += Number(reaction.count) || 0;
      if (reaction.isOwn ?? reaction.is_own) group.hasCurrentUserReacted = true;
    } else {
      group.count += 1;
      if (myStaffId != null && Number(reaction.user_id) === Number(myStaffId)) group.hasCurrentUserReacted = true;
    }
    groups.set(reaction.emoji, group);
  });
  return [...groups.values()].filter((group) => group.count > 0);
};
