// Tracks the on-screen keyboard height so edge-to-edge Android screens can lift docked
// inputs above the IME, where KeyboardAvoidingView's padding behaviour is a no-op.

import { useEffect, useState } from 'react';
import { Keyboard, Platform, type KeyboardEvent } from 'react-native';

/** Returns the current keyboard height in dp, or 0 while it is hidden. */
export function useKeyboardHeight(): number {
  const [height, setHeight] = useState(0);

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const applyEvent = (event: KeyboardEvent) => {
      const next = event.endCoordinates?.height ?? 0;
      setHeight(Number.isFinite(next) && next > 0 ? Math.round(next) : 0);
    };

    const showSub = Keyboard.addListener(showEvent, applyEvent);
    const hideSub = Keyboard.addListener(hideEvent, () => setHeight(0));
    // Android emits frame changes when switching keyboards without a fresh show event.
    const frameSub =
      Platform.OS === 'android'
        ? Keyboard.addListener('keyboardDidChangeFrame', applyEvent)
        : null;

    return () => {
      showSub.remove();
      hideSub.remove();
      frameSub?.remove();
    };
  }, []);

  return height;
}
