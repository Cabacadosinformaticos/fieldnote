// Inline expo-audio playback control supporting seek requests for diary audio and conversations.

import { Ionicons } from '@expo/vector-icons';
import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { Directory, File, Paths } from 'expo-file-system';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import {
  audioCacheFileName,
  computePlaybackProgress,
  formatMarkOffset,
  isRemoteAudioUri,
  resolveAudioDurationMs,
} from '@/diary/conversation';
import { tt } from '@/i18n/tt';
import { colors, fonts, radii, spacing } from '@/theme';

const AUDIO_CACHE_DIRECTORY = 'fieldnote-diary-audio';

function getCachedAudioFile(remoteUri: string): File {
  const folder = new Directory(Paths.cache, AUDIO_CACHE_DIRECTORY);
  return new File(folder, audioCacheFileName(remoteUri));
}

function readCachedUriIfReady(uri: string | null): string | null {
  if (!uri) {
    return null;
  }
  if (!isRemoteAudioUri(uri)) {
    return uri;
  }
  try {
    const cached = getCachedAudioFile(uri);
    const size = cached.exists ? (cached.info().size ?? cached.size) : 0;
    return size > 0 ? cached.uri : null;
  } catch {
    return null;
  }
}

async function resolvePlayableAudioUri(uri: string): Promise<string> {
  if (!isRemoteAudioUri(uri)) {
    return uri;
  }
  const existing = readCachedUriIfReady(uri);
  if (existing) {
    return existing;
  }

  const folder = new Directory(Paths.cache, AUDIO_CACHE_DIRECTORY);
  if (!folder.exists) {
    folder.create({ intermediates: true, idempotent: true });
  }
  const target = getCachedAudioFile(uri);
  const temp = new File(folder, `${target.name}.part-${Date.now()}`);
  try {
    await File.downloadFileAsync(uri, temp, { idempotent: true });
    const size = temp.exists ? (temp.info().size ?? temp.size) : 0;
    if (size <= 0) {
      if (temp.exists) {
        temp.delete();
      }
      return uri;
    }
    if (target.exists) {
      target.delete();
    }
    await temp.move(target);
    return target.uri;
  } catch {
    try {
      if (temp.exists) {
        temp.delete();
      }
    } catch {
      // Ignore temp cleanup failure when falling back to remote streaming.
    }
    return uri;
  }
}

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
  const [downloaded, setDownloaded] = useState<{
    remote: string;
    local: string;
  } | null>(null);
  const [knownDuration, setKnownDuration] = useState<{
    uri: string | null;
    ms: number;
  }>({ uri: sourceUri, ms: 0 });

  const immediateUri = readCachedUriIfReady(sourceUri);
  const playableUri =
    immediateUri ?? (sourceUri && downloaded?.remote === sourceUri ? downloaded.local : null);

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

  // Download remote synced audio once into cache so native Media3 exposes exact duration and smooth seek.
  useEffect(() => {
    if (!sourceUri || readCachedUriIfReady(sourceUri)) {
      return;
    }

    let cancelled = false;
    void resolvePlayableAudioUri(sourceUri).then((resolved) => {
      if (!cancelled) {
        setDownloaded({ remote: sourceUri, local: resolved });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [sourceUri]);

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
