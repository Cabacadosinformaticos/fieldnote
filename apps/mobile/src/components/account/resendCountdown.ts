// E-mail verification resend cooldown timer and M:SS formatter.

import { useCallback, useEffect, useState } from 'react';

export const RESEND_COOLDOWN_SECONDS = 60;

/**
 * Formats remaining e-mail resend cooldown seconds as `M:SS` (AP-043).
 *
 * // Examples:
 * // formatCountdown(60) -> '1:00'
 * // formatCountdown(42) -> '0:42'
 * // formatCountdown(5) -> '0:05'
 * // formatCountdown(0) -> '0:00'
 */
export function formatCountdown(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(clamped / 60);
  const rest = clamped % 60;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}

/** Counts down once per second while `active` is true, exposing a restart helper. */
export function useResendCountdown(active: boolean) {
  const [secondsLeft, setSecondsLeft] = useState(0);

  const restart = useCallback((seconds = RESEND_COOLDOWN_SECONDS) => {
    setSecondsLeft(seconds);
  }, []);

  const stop = useCallback(() => {
    setSecondsLeft(0);
  }, []);

  // 1 Hz interval re-arms via secondsLeft dep — cheap enough for a 60s countdown.
  useEffect(() => {
    if (!active || secondsLeft <= 0) {
      return;
    }

    const timer = setInterval(() => {
      setSecondsLeft((current) => (current <= 1 ? 0 : current - 1));
    }, 1000);

    return () => {
      clearInterval(timer);
    };
  }, [active, secondsLeft]);

  return { secondsLeft, restart, stop };
}
