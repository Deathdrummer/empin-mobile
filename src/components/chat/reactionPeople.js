import { createContext, useEffect, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useMessengerSettings } from '../../services/messengerSettings';
import { meWithSettingsAvatar, personFromUser, reactionPeople, samePeople } from '../../utils/reactionChips';

/**
 * Кто есть кто для аватаров на плашках реакций: id → человек. Контекстом, а не пропом, как в вебе
 * (thread/reactionPeople.ts): участники догружаются отдельно от ленты, перерисовываются только плашки.
 */
export const ReactionPeopleContext = createContext(new Map());

/**
 * Участники (chat/info), собеседник личного чата, авторы загруженных сообщений и свой профиль. Своё фото — из
 * настроек мессенджера (общие для веба и телефонов: вход, возврат из фона, смена фото на другом устройстве),
 * пока их нет — из сохранённого user
 */
export const useReactionPeople = ({ members, participant, messages }) => {
  const [me, setMe] = useState(null);
  const settings = useMessengerSettings();
  const avatar = settings && 'avatar' in settings ? settings.avatar ?? null : undefined;
  const peopleRef = useRef(null);

  useEffect(() => {
    AsyncStorage.getItem('user')
      .then((raw) => setMe(personFromUser(raw ? JSON.parse(raw) : null)))
      .catch(() => {});
  }, []);

  return useMemo(() => {
    const mine = meWithSettingsAvatar(me, avatar === undefined ? null : { avatar });
    const people = reactionPeople({ me: mine, messages, participant, members });
    if (!samePeople(peopleRef.current, people)) peopleRef.current = people;
    return peopleRef.current;
  }, [me, avatar, messages, participant, members]);
};
