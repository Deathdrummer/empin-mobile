import React, { createContext, useContext, useMemo } from 'react';
import {
  setMediaSpeed,
  useMediaSpeed,
  useMediaSpeedsLoaded,
  useMediaSpeedsSync,
} from '../services/mediaSpeeds';
import { registerExternalPlayer, unregisterExternalPlayer } from '../services/voicePlayer';

const AudioPlayerContext = createContext(null);

const setAudioPlaybackRate = (rate) => setMediaSpeed('voice', rate);
const setVideoPlaybackRate = (rate) => setMediaSpeed('video', rate);

/**
 * Один на приложение (App.js). Скорости голосовых и видео — общие для устройств сотрудника (mediaSpeeds),
 * голосовые чатов — в общем плеере (voicePlayer); плееры табеля регистрируются здесь и звучат по очереди
 * с ним. Пауза при звонке — в voicePlayer.
 */
export const AudioPlayerProvider = ({ isLoggedIn = false, children }) => {
  useMediaSpeedsSync(isLoggedIn);
  const audioPlaybackRate = useMediaSpeed('voice');
  const videoPlaybackRate = useMediaSpeed('video');
  const isLoaded = useMediaSpeedsLoaded();

  const value = useMemo(() => ({
    registerPlayer: registerExternalPlayer,
    unregisterPlayer: unregisterExternalPlayer,
    audioPlaybackRate,
    setAudioPlaybackRate,
    videoPlaybackRate,
    setVideoPlaybackRate,
    isLoaded,
  }), [audioPlaybackRate, videoPlaybackRate, isLoaded]);

  return (
    <AudioPlayerContext.Provider value={value}>
      {children}
    </AudioPlayerContext.Provider>
  );
};

export const useAudioPlayerContext = () => {
  const context = useContext(AudioPlayerContext);
  if (!context) {
    throw new Error('useAudioPlayerContext must be used within AudioPlayerProvider');
  }
  return context;
};
