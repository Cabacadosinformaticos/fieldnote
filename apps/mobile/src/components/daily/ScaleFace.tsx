// Five-step facial expression glyph drawn with React Native borders for scale inputs and entry rows.

import { StyleSheet, View } from 'react-native';

import type { ScaleFaceLevel } from '@/queue/scale';

type ScaleFaceProps = {
  /**
   * Face expression level from 0 to 4:
   * 0 = strong frown, 1 = soft frown, 2 = flat line, 3 = soft smile, 4 = strong smile.
   */
  level: ScaleFaceLevel;
  color: string;
  selected?: boolean;
};

/**
 * Five-level face icon built with distinct mouth geometry so each point stays readable
 * in greyscale (FR-107 / NFR-84). Selected faces add an outer ring around the circle.
 */
export function ScaleFace({ level, color, selected = false }: ScaleFaceProps) {
  const isFrown = level <= 1;
  const isFlat = level === 2;
  const isStrong = level === 0 || level === 4;

  const mouthStyle = isFlat
    ? styles.mouthFlat
    : isFrown
      ? isStrong
        ? styles.mouthStrongFrown
        : styles.mouthSoftFrown
      : isStrong
        ? styles.mouthStrongSmile
        : styles.mouthSoftSmile;

  // Selected point gets a 2.5px outer ring so selection stays obvious without relying on colour alone.
  return (
    <View
      style={[
        styles.ring,
        selected ? { borderColor: color } : styles.ringIdle,
      ]}
    >
      <View style={[styles.face, { borderColor: color }]}>
        <View style={[styles.eye, styles.eyeLeft, { backgroundColor: color }]} />
        <View style={[styles.eye, styles.eyeRight, { backgroundColor: color }]} />
        <View
          style={[
            styles.mouth,
            mouthStyle,
            { borderColor: color },
            isFlat && { backgroundColor: color },
          ]}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  ring: {
    width: 52,
    height: 52,
    borderRadius: 26,
    borderWidth: 2.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ringIdle: {
    borderColor: 'transparent',
  },
  face: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1.7,
  },
  eye: {
    position: 'absolute',
    top: 13,
    width: 3.5,
    height: 3.5,
    borderRadius: 2,
  },
  eyeLeft: {
    left: 13,
  },
  eyeRight: {
    right: 13,
  },
  mouth: {
    position: 'absolute',
  },
  // Strong curves are wider and deeper than soft ones so levels 0/1 and 3/4 read apart.
  mouthStrongFrown: {
    left: 11,
    bottom: 7,
    width: 22,
    height: 11,
    borderTopWidth: 2.2,
    borderTopLeftRadius: 11,
    borderTopRightRadius: 11,
  },
  mouthSoftFrown: {
    left: 14,
    bottom: 10,
    width: 16,
    height: 5,
    borderTopWidth: 2,
    borderTopLeftRadius: 6,
    borderTopRightRadius: 6,
  },
  mouthFlat: {
    left: 14,
    bottom: 13,
    width: 16,
    height: 2,
    borderRadius: 1,
  },
  mouthSoftSmile: {
    left: 14,
    bottom: 10,
    width: 16,
    height: 5,
    borderBottomWidth: 2,
    borderBottomLeftRadius: 6,
    borderBottomRightRadius: 6,
  },
  mouthStrongSmile: {
    left: 11,
    bottom: 8,
    width: 22,
    height: 11,
    borderBottomWidth: 2.2,
    borderBottomLeftRadius: 11,
    borderBottomRightRadius: 11,
  },
});
