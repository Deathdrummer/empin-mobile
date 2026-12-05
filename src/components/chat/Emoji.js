import React from 'react';
import { Platform, Text, View, useWindowDimensions } from 'react-native';
import { Image } from 'expo-image';
import { MAX_INLINE_EMOJI, inlineEmojiBox, showEmojiImages, splitEmoji, twemojiCode } from '../../utils/twemoji';

// Карта на 3720 картинок подключается при первом эмодзи, а не при запуске приложения
let twemoji = null;
const assets = () => {
  if (!twemoji) twemoji = require('./twemojiAssets').TWEMOJI;
  return twemoji;
};

/** Есть ли картинка Twemoji для кода */
export const hasTwemoji = (code) => Object.prototype.hasOwnProperty.call(assets(), code);

const twemojiSource = (emoji) => {
  const code = twemojiCode(emoji);
  return hasTwemoji(code) ? assets()[code] : null;
};

/** Эмодзи картинкой Twemoji (как в вебе); картинки нет — символ системным шрифтом в textStyle */
export const Emoji = ({ emoji, size, textStyle }) => {
  const source = twemojiSource(emoji);
  if (!source) return <Text style={textStyle}>{emoji}</Text>;
  return (
    <Image
      source={source}
      style={{ width: size, height: size }}
      contentFit="contain"
      cachePolicy="memory"
      accessible
      accessibilityLabel={emoji}
    />
  );
};

// Android 14+ переводит крупный шрифт и место под картинку в строке нелинейно (FontScaleConverter)
const NONLINEAR_FONT_SCALE = Platform.OS === 'android' && Number(Platform.Version) >= 34;

/** Картинка внутри <Text> (у текста должен быть задан lineHeight) */
const InlineEmoji = ({ emoji, fontSize }) => {
  const { fontScale } = useWindowDimensions();
  const { box, image } = inlineEmojiBox(fontSize, fontScale, Platform.OS === 'ios', NONLINEAR_FONT_SCALE);
  return (
    <View style={box}>
      <Image source={twemojiSource(emoji)} style={image} contentFit="contain" cachePolicy="memory" />
    </View>
  );
};

/** Есть ли в тексте эмодзи для картинок (и не слишком много) */
export const hasEmojiImages = (text) => typeof text === 'string' && showEmojiImages(text, hasTwemoji);

/** Текст с эмодзи картинками Twemoji для вложения в <Text> размера fontSize, как withEmoji в вебе */
export const withEmoji = (text, fontSize) => {
  if (typeof text !== 'string') return text;
  const parts = splitEmoji(text, hasTwemoji);
  const count = parts.filter((part) => typeof part !== 'string').length;
  if (!count || count > MAX_INLINE_EMOJI) return text;
  return parts.map((part, index) => (
    typeof part === 'string'
      ? part
      // Куски одного текста — порядок постоянен
      : <InlineEmoji key={index} emoji={part.emoji} fontSize={fontSize} />
  ));
};
