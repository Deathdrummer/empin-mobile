import { createContext, useEffect, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { personFromUser, reactionPeople, samePeople } from '../../utils/reactionChips';

/**
 * Кто есть кто для аватаров на плашках реакций: id → человек. Контекстом, а не пропом, как в вебе
 * (thread/reactionPeople.ts): участники догружаются отдельно от ленты, перерисовываются только плашки.
 */
export const ReactionPeopleContext = createContext(new Map());

/** Участники (chat/info), собеседник личного чата, авторы загруженных сообщений и свой профиль */
export const useReactionPeople = ({ members, participant, messages }) => {
  const [me, setMe] = useState(null);
  const peopleRef = useRef(null);

  useEffect(() => {
    AsyncStorage.getItem('user')
      .then((raw) => setMe(personFromUser(raw ? JSON.parse(raw) : null)))
      .catch(() => {});
  }, []);

  return useMemo(() => {
    const people = reactionPeople({ me, messages, participant, members });
    if (!samePeople(peopleRef.current, people)) peopleRef.current = people;
    return peopleRef.current;
  }, [me, messages, participant, members]);
};
