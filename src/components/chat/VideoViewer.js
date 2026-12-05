import React, { useEffect } from 'react';
import { Modal, StyleSheet, View } from 'react-native';
import { useVideoPlayer, VideoView } from 'expo-video';
import * as Haptics from 'expo-haptics';
import { getMediaSpeed, setMediaSpeed, useMediaSpeed } from '../../services/mediaSpeeds';
import { pauseVoice } from '../../services/voicePlayer';
import { nextSpeed, speedLabel } from '../../utils/voicePlayback';
import { ViewerHeader } from './ViewerHeader';

const Player = ({ uri }) => {
  // Скорость видео — своя, отдельно от голосовых, запоминается и общая с вебом и другими телефонами
  const speed = useMediaSpeed('video');
  const player = useVideoPlayer(uri, (instance) => {
    instance.preservesPitch = true;
    instance.playbackRate = getMediaSpeed('video');
    instance.play();
  });
  // Видео и голосовое одновременно не звучат
  useEffect(() => {
    pauseVoice();
  }, []);
  useEffect(() => {
    player.playbackRate = speed;
  }, [player, speed]);
  return <VideoView player={player} style={styles.video} nativeControls contentFit="contain" />;
};

const changeSpeed = () => {
  Haptics.selectionAsync().catch(() => {});
  setMediaSpeed('video', nextSpeed(getMediaSpeed('video')));
};

/** Полноэкранный просмотр видео из сообщения; onShare — «Поделиться» в другие приложения */
export const VideoViewer = ({ uri, onClose, onShare }) => {
  const speed = useMediaSpeed('video');
  const actions = [
    { key: 'speed', text: speedLabel(speed), label: `Скорость видео ${speedLabel(speed)}`, onPress: changeSpeed },
    ...(onShare ? [{ key: 'share', icon: 'share-outline', label: 'Поделиться', onPress: onShare }] : []),
  ];
  return (
    <Modal visible={Boolean(uri)} animationType="fade" onRequestClose={onClose} supportedOrientations={['portrait', 'landscape']}>
      <View style={styles.container}>
        {uri ? <Player uri={uri} /> : null}
        <View style={styles.header} pointerEvents="box-none">
          <ViewerHeader onClose={onClose} actions={actions} />
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000000', justifyContent: 'center' },
  video: { width: '100%', height: '100%' },
  header: { position: 'absolute', top: 0, left: 0, right: 0 },
});
