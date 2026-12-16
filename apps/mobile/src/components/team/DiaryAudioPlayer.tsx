// Inline expo-audio playback control supporting seek requests for diary audio and conversations.

import { Ionicons } from '@expo/vector-icons';
import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { useEffect, useRef, useState } from 'react';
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
};

/** Renders an accessible play/pause bar with progress and external seek-to-mark support. */
export function DiaryAudioPlayer({
  sourceUri,
  label,
  seekRequest = null,
  compact = false,
  onProgress,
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
  const lastSeekNonce = useRef<number>(0);
  const pendingSeekRef = useRef<SeekRequest | null>(null);
  const onProgressRef = useRef(onProgress);

  useEffect(() => {
    onProgressRef.current = onProgress;
  }, [onProgress]);

  useEffect(() => {
    if (!seekRequest || !sourceUri || seekRequest.nonce === lastSeekNonce.current) {
      return;
    }
    if (!playableUri) {
      pendingSeekRef.current = seekRequest;
      return;
    }
    pendingSeekRef.current = null;
    lastSeekNonce.current = seekRequest.nonce;
    const targetSeconds = Math.max(0, seekRequest.offsetMs / 1000);
    void setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true })
      .catch(() => undefined)
      .then(() => player.seekTo(targetSeconds))
      .then(() => {
        player.play();
      })
      .catch(() => undefined);
  }, [playableUri, player, seekRequest, sourceUri]);

  useEffect(() => {
    const pending = pendingSeekRef.current;
    if (!pending || !playableUri || pending.nonce === lastSeekNonce.current) {
      return;
    }
    pendingSeekRef.current = null;
    lastSeekNonce.current = pending.nonce;
    const targetSeconds = Math.max(0, pending.offsetMs / 1000);
    void setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true })
      .catch(() => undefined)
      .then(() => player.seekTo(targetSeconds))
      .then(() => {
        player.play();
      })
      .catch(() => undefined);
  }, [playableUri, player]);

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

  const currentMs = Math.max(0, Math.round(status.currentTime * 1000));
  const isActive = status.playing || (currentMs > 0 && !status.didJustFinish);

  useEffect(() => {
    onProgressRef.current?.(currentMs, isActive);
  }, [currentMs, isActive]);

  const progressPct = computePlaybackProgress(currentMs, durationMs);
  const loadingSource = Boolean(sourceUri) && !playableUri;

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
          !playableUri && styles.disabled,
          pressed && styles.pressed,
        ]}
      >
        {loadingSource ? (
          <ActivityIndicator color={colors.white} size="small" />
        ) : (
          <Ionicons
            name={status.playing ? 'pause' : 'play'}
            size={18}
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
        </View>
        <View style={styles.timesRow}>
          <Text style={styles.time}>{formatMarkOffset(currentMs)}</Text>
          <Text style={styles.time}>
            {durationMs > 0 ? formatMarkOffset(durationMs) : '--:--'}
          </Text>
        </View>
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
    padding: spacing.sm,
    borderWidth: 0,
    backgroundColor: 'transparent',
  },
  playButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primary,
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
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.divider,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    backgroundColor: colors.primary,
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
});
