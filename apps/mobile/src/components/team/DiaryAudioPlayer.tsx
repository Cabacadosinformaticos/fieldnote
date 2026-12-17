// Inline expo-audio playback control with duration/progress, mark ticks, ±10 s skip, and seek-to-mark support.

import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import {
  computePlaybackProgress,
  formatMarkOffset,
  resolveAudioDurationMs,
} from '@/diary/conversation';
import { tt } from '@/i18n/tt';
import { colors, fonts, radii, spacing } from '@/theme';

export type SeekRequest = {
  offsetMs: number;
  nonce: number;
};

type DiaryAudioPlayerProps = {
  sourceUri: string | null;
  label?: string;
  seekRequest?: SeekRequest | null;
  compact?: boolean;
  onProgress?: (positionMs: number, active: boolean) => void;
  /** Optional marks drawn as small ticks on the progress bar. */
  marks?: { offset_ms: number }[];
};

const SKIP_MS = 10_000;

/** Renders an accessible play/pause bar with mark ticks, ±10 s skip, and external seek-to-mark support. */
export function DiaryAudioPlayer({
  sourceUri,
  label,
  seekRequest = null,
  compact = false,
  onProgress,
  marks,
}: DiaryAudioPlayerProps) {
  const [knownDuration, setKnownDuration] = useState<{
    uri: string | null;
    ms: number;
  }>({ uri: sourceUri, ms: 0 });

  // Stream the source directly. A cache-download step was tried and left synced audio silent on
  // Android, so the duration now comes from the player's status updates instead.
  const playableUri = sourceUri;

  const player = useAudioPlayer(playableUri ? { uri: playableUri } : null, {
    updateInterval: 200,
  });
  const status = useAudioPlayerStatus(player);
  const onProgressRef = useRef(onProgress);
  const lastSourceRef = useRef<string | null>(sourceUri);
  const pendingSeekRef = useRef<{ uri: string; request: SeekRequest } | null>(null);
  const appliedSeekRef = useRef<{ uri: string | null; nonce: number }>({
    uri: sourceUri,
    nonce: 0,
  });
  const applyingKeyRef = useRef<string | null>(null);
  const seekAttemptRef = useRef(0);
  const applyPendingSeekRef = useRef<() => void>(() => {});

  useEffect(() => {
    onProgressRef.current = onProgress;
  }, [onProgress]);

  // A new source resets seek bookkeeping so old nonces cannot replay.
  useEffect(() => {
    if (lastSourceRef.current === sourceUri) {
      return;
    }
    lastSourceRef.current = sourceUri;
    pendingSeekRef.current = null;
    appliedSeekRef.current = { uri: sourceUri, nonce: 0 };
    applyingKeyRef.current = null;
    seekAttemptRef.current = 0;
  }, [sourceUri]);

  const isReady = Boolean(playableUri) && status.isLoaded;

  // Seek then play. The request stays queued until isLoaded so marks touched before the
  // player has loaded the source (remote audio, fresh recordings) still land correctly.
  const applyPendingSeek = useCallback(() => {
    const pending = pendingSeekRef.current;
    if (!pending || !playableUri || pending.uri !== sourceUri || !isReady) {
      return;
    }
    if (
      appliedSeekRef.current.uri === sourceUri &&
      appliedSeekRef.current.nonce === pending.request.nonce
    ) {
      pendingSeekRef.current = null;
      return;
    }
    const key = `${sourceUri}:${pending.request.nonce}`;
    if (applyingKeyRef.current === key) {
      return;
    }
    applyingKeyRef.current = key;
    const request = pending.request;
    const targetSeconds = Math.max(0, request.offsetMs / 1000);

    void (async () => {
      try {
        await setAudioModeAsync({
          allowsRecording: false,
          playsInSilentMode: true,
        }).catch(() => undefined);
        await player.seekTo(targetSeconds);
        player.play();
        appliedSeekRef.current = { uri: sourceUri, nonce: request.nonce };
        if (pendingSeekRef.current?.request.nonce === request.nonce) {
          pendingSeekRef.current = null;
        }
        seekAttemptRef.current = 0;
      } catch {
        // The player can report loaded just before seekTo accepts the position;
        // retry a few times while this is still the active request.
        if (
          seekAttemptRef.current < 5 &&
          pendingSeekRef.current?.request.nonce === request.nonce
        ) {
          seekAttemptRef.current += 1;
          setTimeout(() => {
            applyPendingSeekRef.current();
          }, 200);
        }
      } finally {
        if (applyingKeyRef.current === key) {
          applyingKeyRef.current = null;
        }
      }
    })();
  }, [isReady, playableUri, player, sourceUri]);

  useEffect(() => {
    applyPendingSeekRef.current = applyPendingSeek;
  }, [applyPendingSeek]);

  // Queue each new seek request and apply it immediately when the player is already loaded.
  useEffect(() => {
    if (!seekRequest || !sourceUri) {
      return;
    }
    if (
      appliedSeekRef.current.uri === sourceUri &&
      appliedSeekRef.current.nonce === seekRequest.nonce
    ) {
      return;
    }
    if (pendingSeekRef.current?.request.nonce !== seekRequest.nonce) {
      pendingSeekRef.current = { uri: sourceUri, request: seekRequest };
      seekAttemptRef.current = 0;
    }
    applyPendingSeek();
  }, [applyPendingSeek, seekRequest, sourceUri]);

  useEffect(() => {
    const subscription = player.addListener('playbackStatusUpdate', (next) => {
      const nextMs = resolveAudioDurationMs(next.duration, player.duration, 0);
      if (nextMs <= 0) {
        return;
      }
      setKnownDuration((prev) =>
        prev.uri === sourceUri && prev.ms >= nextMs
          ? prev
          : { uri: sourceUri, ms: nextMs },
      );
    });
    return () => {
      subscription.remove();
    };
  }, [player, sourceUri]);

  const cachedDurationMs = knownDuration.uri === sourceUri ? knownDuration.ms : 0;
  const durationMs = resolveAudioDurationMs(
    status.duration,
    player.duration,
    cachedDurationMs,
  );

  const togglePlay = async () => {
    if (!playableUri) {
      return;
    }
    if (status.playing) {
      player.pause();
      return;
    }
    await setAudioModeAsync({
      allowsRecording: false,
      playsInSilentMode: true,
    }).catch(() => undefined);

    const durationSec = durationMs / 1000;
    if (
      status.didJustFinish ||
      (durationSec > 0 && status.currentTime >= durationSec - 0.15)
    ) {
      await player.seekTo(0).catch(() => undefined);
    }
    player.play();
  };

  const skipBy = async (deltaMs: number) => {
    if (!playableUri) {
      return;
    }
    const currentSec = Number.isFinite(status.currentTime) ? status.currentTime : 0;
    const maxSec =
      durationMs > 0
        ? durationMs / 1000
        : Math.max(0, currentSec + Math.abs(deltaMs) / 1000);
    const targetSec = Math.min(maxSec, Math.max(0, currentSec + deltaMs / 1000));
    try {
      await player.seekTo(targetSec);
    } catch {
      // Seeking can reject briefly while the source is still loading.
    }
  };

  const currentMs = Math.max(0, Math.round(status.currentTime * 1000));
  const isActive = status.playing || (currentMs > 0 && !status.didJustFinish);

  useEffect(() => {
    onProgressRef.current?.(currentMs, isActive);
  }, [currentMs, isActive]);

  const progressPct = computePlaybackProgress(currentMs, durationMs);
  const markTicks =
    durationMs > 0 && marks
      ? marks
          .map((mark) => (mark.offset_ms / durationMs) * 100)
          .filter((pct) => Number.isFinite(pct))
          .map((pct) => Math.min(100, Math.max(0, pct)))
      : [];
  const loadingSource = Boolean(playableUri) && !status.isLoaded && !status.playing;

  return (
    <View style={[styles.container, compact && styles.containerCompact]}>
      <Pressable
        accessibilityLabel={
          status.playing ? tt('note.media.pauseAudio') : tt('note.media.playAudio')
        }
        accessibilityRole="button"
        disabled={!playableUri}
        onPress={() => {
          void togglePlay();
        }}
        style={({ pressed }) => [
          styles.playButton,
          compact && styles.playButtonCompact,
          !playableUri && styles.disabled,
          pressed && styles.pressed,
        ]}
      >
        {loadingSource ? (
          <ActivityIndicator color={colors.white} size="small" />
        ) : (
          <Ionicons
            name={status.playing ? 'pause' : 'play'}
            size={compact ? 16 : 18}
            color={colors.white}
          />
        )}
      </Pressable>

      <View style={styles.trackArea}>
        {label ? (
          <Text numberOfLines={1} style={styles.label}>
            {label}
          </Text>
        ) : null}
        <View style={styles.progressTrack}>
          <View style={[styles.progressFill, { width: `${progressPct}%` }]} />
          {markTicks.map((pct, index) => (
            <View
              key={`${index}-${Math.round(pct * 10)}`}
              style={[
                styles.markTick,
                pct <= progressPct ? styles.markTickPlayed : styles.markTickPending,
                { left: `${pct}%` },
              ]}
            />
          ))}
        </View>
        <View style={styles.timesRow}>
          <Text style={styles.time}>{formatMarkOffset(currentMs)}</Text>
          <Text style={styles.time}>
            {durationMs > 0 ? formatMarkOffset(durationMs) : '--:--'}
          </Text>
        </View>
      </View>

      <View style={[styles.skipControls, compact && styles.skipControlsCompact]}>
        <Pressable
          accessibilityLabel={tt('conversation.playerBack10')}
          accessibilityRole="button"
          disabled={!playableUri}
          hitSlop={4}
          onPress={() => {
            void skipBy(-SKIP_MS);
          }}
          style={({ pressed }) => [
            styles.skipButton,
            compact && styles.skipButtonCompact,
            !playableUri && styles.disabled,
            pressed && styles.pressed,
          ]}
        >
          <MaterialCommunityIcons
            name="rewind-10"
            size={compact ? 19 : 22}
            color={colors.text}
          />
        </Pressable>
        <Pressable
          accessibilityLabel={tt('conversation.playerForward10')}
          accessibilityRole="button"
          disabled={!playableUri}
          hitSlop={4}
          onPress={() => {
            void skipBy(SKIP_MS);
          }}
          style={({ pressed }) => [
            styles.skipButton,
            compact && styles.skipButtonCompact,
            !playableUri && styles.disabled,
            pressed && styles.pressed,
          ]}
        >
          <MaterialCommunityIcons
            name="fast-forward-10"
            size={compact ? 19 : 22}
            color={colors.text}
          />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.background,
    padding: spacing.md,
  },
  containerCompact: {
    flex: 1,
    gap: spacing.sm,
    padding: spacing.sm,
    borderWidth: 0,
    backgroundColor: 'transparent',
  },
  playButton: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primary,
  },
  playButtonCompact: {
    width: 38,
    height: 38,
    borderRadius: 19,
  },
  disabled: {
    opacity: 0.45,
  },
  pressed: {
    opacity: 0.8,
  },
  trackArea: {
    flex: 1,
    gap: 4,
  },
  label: {
    fontFamily: fonts.bold,
    fontSize: 13,
    lineHeight: 18,
    color: colors.text,
  },
  progressTrack: {
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.divider,
    overflow: 'hidden',
    position: 'relative',
  },
  progressFill: {
    height: '100%',
    borderRadius: 4,
    backgroundColor: colors.primary,
  },
  markTick: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 2,
    marginLeft: -1,
    borderRadius: 1,
  },
  markTickPlayed: {
    backgroundColor: colors.white,
    opacity: 0.92,
  },
  markTickPending: {
    backgroundColor: colors.primaryDark,
    opacity: 0.6,
  },
  timesRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  time: {
    fontFamily: fonts.mono,
    fontSize: 11,
    lineHeight: 15,
    color: colors.textMuted,
  },
  skipControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  skipControlsCompact: {
    gap: 0,
  },
  skipButton: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.surface,
  },
  skipButtonCompact: {
    width: 34,
    height: 34,
    borderRadius: 17,
  },
});
