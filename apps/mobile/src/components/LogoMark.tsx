// Fieldnote brand mark (notebook and location pin), the same artwork as the app icon.

import { Image, StyleSheet } from 'react-native';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const MARK = require('../../assets/images/logo-mark.png');

type LogoMarkProps = {
  /** 1 is the 34 by 34 mark of the welcome screen. */
  scale?: number;
};

/** Renders the brand mark at the given scale factor (1 = 34x34). */
export function LogoMark({ scale = 1 }: LogoMarkProps) {
  const size = 34 * scale;
  return (
    <Image
      source={MARK}
      style={[styles.mark, { width: size, height: size }]}
      accessibilityIgnoresInvertColors
      accessible={false}
    />
  );
}

const styles = StyleSheet.create({
  mark: {
    resizeMode: 'contain',
  },
});
