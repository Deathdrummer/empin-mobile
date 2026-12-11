// Аудиосессия iPhone и запись голосовых. Запуск: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { anyRecording, canReleaseAudioSession } from './voicePlayback.js';

const idle = { os: 'ios', inCall: false, voicePlaying: false, externalPlaying: false, recording: false };

test('сессия iPhone отпускается, только когда ничего не звучит, не идёт звонок и запись', () => {
  assert.equal(canReleaseAudioSession(idle), true);
  assert.equal(canReleaseAudioSession({ ...idle, inCall: true }), false);
  assert.equal(canReleaseAudioSession({ ...idle, voicePlaying: true }), false);
  assert.equal(canReleaseAudioSession({ ...idle, externalPlaying: true }), false);
  // Новое голосовое в ленте или конец прослушивания во время записи: выключение сессии оборвало бы запись
  assert.equal(canReleaseAudioSession({ ...idle, recording: true }), false);
  // Android сессию так не держит
  assert.equal(canReleaseAudioSession({ ...idle, os: 'android' }), false);
});

test('запись идёт, если пишет хотя бы один рекордер; освобождённый рекордер — не пишет', () => {
  const released = {
    get isRecording() {
      throw new Error('shared object already released');
    },
  };
  assert.equal(anyRecording(new Set()), false);
  assert.equal(anyRecording(undefined), false);
  assert.equal(anyRecording(new Set([{ isRecording: false }, released])), false);
  assert.equal(anyRecording(new Set([released, { isRecording: true }])), true);
});
