// Entry detail screen ("/entry/[id]"): displays a captured outbox entry, its media/answer,
// delivery metadata, and retry/discard controls when an upload fails.
import { Ionicons } from '@expo/vector-icons';
import { createAudioPlayer } from 'expo-audio';
import { File } from 'expo-file-system';
import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BackButton } from '@/components/BackButton';
import { Button } from '@/components/Button';
import { Screen } from '@/components/Screen';
import { ConfirmSheet } from '@/components/account/ConfirmSheet';
import { EntryStatusPill } from '@/components/daily/EntryStatusPill';
import { captureTypeLabelKeys } from '@/components/daily/captureType';
import {
  entryOrigin,
  failureReason,
  formatFullRecorded,
  formatReceived,
  scaleAnswerOf,
} from '@/components/daily/entryFormat';
import { ScaleFace } from '@/components/daily/ScaleFace';
import { formatDiaryCoordinates } from '@/diary/format';
import { td } from '@/i18n/td';
import { useOutboxEntry } from '@/queue/hooks';
import { deleteOutboxEntry, requeueEntry } from '@/queue/outbox';
import { scaleMaximum } from '@/queue/scale';
import { retryOutbox } from '@/queue/sender';
import type { CaptureType, OutboxEntry } from '@/queue/types';
import { colors, fonts, radii, spacing } from '@/theme';

// Copy used after a media file has already been uploaded and wiped from the local cache.
function sentMediaLabel(type: CaptureType): string | null {
  if (type === 'photo') {
    return td('entry.photoSent');
  }
  if (type === 'drawing') {
    return td('entry.drawingSent');
  }
  if (type === 'video') {
    return td('entry.videoSent');
  }
  if (type === 'audio') {
    return td('entry.audioSent');
  }
  return null;
}

// Renders local preview for queued/failed media, or a locked placeholder once uploaded and purged.
function localFileExists(uri: string | null | undefined): boolean {
  if (!uri) {
    return false;
  }
  try {
    return new File(uri).exists;
  } catch {
    return false;
  }
}

// Reads a stored duration in milliseconds from an entry payload or media object, when present.
function storedDurationMs(source: unknown): number | null {
  if (!source || typeof source !== 'object') {
    return null;
  }
  const record = source as Record<string, unknown>;
  for (const key of ['durationMs', 'duration_ms']) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      return Math.round(value);
    }
  }
  return null;
}

// Formats milliseconds as m:ss for the audio duration row.
function formatAudioDuration(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

// Resolves an audio entry's duration from its payload/media metadata or by probing the local file;
// after upload the file is gone, so the row is omitted when no duration is available.
function useAudioEntryDuration(entry: OutboxEntry | null): number | null {
  let stored: number | null = null;
  let localPath: string | null = null;
  if (entry?.entryType === 'audio') {
    stored = storedDurationMs(entry.payload);
    if (stored === null) {
      for (const media of entry.media) {
        const candidate = storedDurationMs(media);
        if (candidate !== null) {
          stored = candidate;
          break;
        }
      }
    }
    localPath =
      entry.media.find((media) => media.mimeType.startsWith('audio/'))?.localPath ??
      null;
  }
  const [probed, setProbed] = useState<{ uri: string; ms: number } | null>(null);

  useEffect(() => {
    if (stored !== null || !localPath || !localFileExists(localPath)) {
      return;
    }
    let active = true;
    let player: ReturnType<typeof createAudioPlayer> | null = null;
    let interval: ReturnType<typeof setInterval> | null = null;
    let timeout: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (interval !== null) {
        clearInterval(interval);
        interval = null;
      }
      if (timeout !== null) {
        clearTimeout(timeout);
        timeout = null;
      }
      if (player !== null) {
        try {
          player.remove();
        } catch {
          // Already released by the native layer.
        }
        player = null;
      }
    };

    try {
      player = createAudioPlayer({ uri: localPath });
      const readDuration = () => {
        const seconds = player?.duration ?? 0;
        if (Number.isFinite(seconds) && seconds > 0) {
          if (active) {
            setProbed({ uri: localPath, ms: Math.round(seconds * 1000) });
          }
          cleanup();
        }
      };
      interval = setInterval(readDuration, 150);
      timeout = setTimeout(cleanup, 4000);
      readDuration();
    } catch {
      cleanup();
    }

    return () => {
      active = false;
      cleanup();
    };
  }, [localPath, stored]);

  if (stored !== null) {
    return stored;
  }
  return probed && probed.uri === localPath ? probed.ms : null;
}

function MediaBlock({ entry }: { entry: OutboxEntry }) {
  const sent = entry.state === 'sent';
  // Keep the stored photo/drawing ratio instead of forcing every preview into a fixed box.
  const [aspectRatio, setAspectRatio] = useState(4 / 3);

  const adoptImageSize = (width: number, height: number) => {
    if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
      setAspectRatio(width / height);
    }
  };

  if (entry.entryType === 'drawing') {
    // Drawings can carry an optional background photo plus the transparent PNG strokes layer.
    const drawing = entry.media.find((item) => item.mimeType === 'image/png');
    const background = entry.media.find((item) => item.mimeType !== 'image/png');
    if (drawing?.localPath && localFileExists(drawing.localPath)) {
      const hasBackground = Boolean(
        background?.localPath && localFileExists(background.localPath),
      );
      return (
        <View style={[styles.drawing, { aspectRatio }]}>
          {hasBackground && background?.localPath ? (
            <Image
              accessibilityLabel={td('entry.drawingPhotoLabel')}
              contentFit="cover"
              onLoad={(event) =>
                adoptImageSize(event.source.width, event.source.height)
              }
              source={{ uri: background.localPath }}
              style={StyleSheet.absoluteFill}
            />
          ) : null}
          <Image
            accessibilityLabel={td('entry.drawingLabel')}
            contentFit="fill"
            onLoad={(event) =>
              adoptImageSize(event.source.width, event.source.height)
            }
            source={{ uri: drawing.localPath }}
            style={StyleSheet.absoluteFill}
          />
        </View>
      );
    }
    return (
      <View style={styles.mediaPlaceholder}>
        <Ionicons name="brush-outline" size={36} color={colors.primaryDark} />
        <Text style={styles.mediaPlaceholderText}>
          {sent ? td('entry.drawingSent') : td('entry.drawingLabel')}
        </Text>
      </View>
    );
  }

  const local = entry.media[0]?.localPath;
  if (entry.entryType === 'photo') {
    if (local && localFileExists(local)) {
      return (
        <Image
          accessibilityLabel={td('entry.photoLabel')}
          contentFit="cover"
          onLoad={(event) =>
            adoptImageSize(event.source.width, event.source.height)
          }
          source={{ uri: local }}
          style={[styles.photo, { aspectRatio }]}
        />
      );
    }
    return (
      <View style={styles.mediaPlaceholder}>
        <Ionicons name="camera-outline" size={36} color={colors.primaryDark} />
        <Text style={styles.mediaPlaceholderText}>
          {sent ? td('entry.photoSent') : td('entry.photoLabel')}
        </Text>
      </View>
    );
  }

  if (entry.entryType === 'video' || entry.entryType === 'audio') {
    const isVideo = entry.entryType === 'video';
    return (
      <View style={styles.mediaPlaceholder}>
        <View style={styles.mediaIcon}>
          <Ionicons
            name={isVideo ? 'videocam-outline' : 'mic-outline'}
            size={26}
            color={colors.primaryDark}
          />
        </View>
        <Text style={styles.mediaPlaceholderText}>
          {sent ? sentMediaLabel(entry.entryType) : td('entry.recording')}
        </Text>
      </View>
    );
  }

  return null;
}

// Shows a single entry from the local outbox; entries become read-only once state === 'sent'.
export default function EntryDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const bottomPadding = Math.max(spacing.xl, insets.bottom + spacing.lg);
  const { entry, loading } = useOutboxEntry(id);
  const audioDurationMs = useAudioEntryDuration(entry);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const busy = retrying || discarding;

  // Loading state while SQLite/outbox hook resolves the entry.
  if (loading) {
    return (
      <Screen contentStyle={styles.content} edges={['top']}>
        <StatusBar style="dark" />
        <View style={styles.header}>
          <BackButton onPress={() => router.back()} />
        </View>
        <View style={styles.loading}>
          <ActivityIndicator color={colors.primaryDark} />
        </View>
      </Screen>
    );
  }

  // Defensive fallback if the entry was purged or deleted while navigating here.
  if (!entry) {
    return (
      <Screen contentStyle={styles.content} edges={['top']}>
        <StatusBar style="dark" />
        <View style={styles.header}>
          <BackButton onPress={() => router.back()} />
        </View>
        <View style={styles.body}>
          <Text style={styles.notFound}>{td('entry.notFound')}</Text>
        </View>
      </Screen>
    );
  }

  const recorded = formatFullRecorded(entry.recordedAt);
  const received = entry.serverReceivedAt
    ? formatReceived(entry.serverReceivedAt)
    : td('entry.notReceived');

  const rows: { label: string; value: string }[] = [
    { label: td('entry.activity'), value: entry.activityTitle },
    { label: td('entry.origin'), value: entryOrigin(entry) },
    { label: td('entry.recorded'), value: recorded },
  ];

  if (entry.entryType === 'audio' && audioDurationMs !== null && audioDurationMs > 0) {
    rows.push({
      label: td('entry.duration'),
      value: formatAudioDuration(audioDurationMs),
    });
  }

  rows.push({ label: td('entry.received'), value: received });

  const { latitude, longitude } = entry.payload;
  // Four decimals is ~11 m precision — enough for the participant to recognise where they answered.
  if (typeof latitude === 'number' && typeof longitude === 'number') {
    rows.push({
      label: td('entry.location'),
      value: formatDiaryCoordinates(latitude, longitude),
    });
  }

  const scaleMax = scaleMaximum(entry.payload.scaleShown);
  const scaleAnswer = entry.entryType === 'scale' ? scaleAnswerOf(entry) : null;
  const body = entry.payload.body;
  const isMedia =
    entry.entryType === 'photo' ||
    entry.entryType === 'drawing' ||
    entry.entryType === 'video' ||
    entry.entryType === 'audio';

  // Puts a failed entry back in the queue and kicks the background sender immediately.
  const retry = async () => {
    if (busy) {
      return;
    }
    setRetrying(true);
    try {
      await requeueEntry(entry.id);
      // Best-effort kick; if the phone is offline the background sender retries on reconnect.
      void retryOutbox().catch(() => undefined);
    } finally {
      setRetrying(false);
    }
  };

  // Deletes a failed entry and its local media files after confirmation in the bottom sheet.
  const discard = async () => {
    if (busy) {
      return;
    }
    setDiscardOpen(false);
    setDiscarding(true);
    try {
      await deleteOutboxEntry(entry.id);
      router.back();
    } catch {
      setDiscarding(false);
    }
  };

  return (
    <Screen
      contentStyle={[styles.content, { paddingBottom: bottomPadding }]}
      edges={['top']}
    >
      <StatusBar style="dark" />

      <View style={styles.header}>
        <BackButton onPress={() => router.back()} />
        <View style={styles.headerText}>
          <Text numberOfLines={1} style={styles.eyebrow}>
            {td('entry.kind', {
              type: td(captureTypeLabelKeys[entry.entryType]),
            })}
          </Text>
          <Text style={styles.headerTitle}>
            {entry.activityTitle}
          </Text>
        </View>
        <EntryStatusPill state={entry.state} />
      </View>

      <View style={styles.body}>
        {isMedia ? <MediaBlock entry={entry} /> : null}

        {entry.entryType === 'scale' ? (
          <View style={styles.contentCard}>
            <Text style={styles.contentLabel}>{td('entry.answer')}</Text>
            <View style={styles.scaleAnswerRow}>
              {scaleAnswer?.faceLevel !== null &&
              scaleAnswer?.faceLevel !== undefined ? (
                <ScaleFace
                  color={colors.primaryDark}
                  level={scaleAnswer.faceLevel}
                />
              ) : null}
              <View style={styles.scaleAnswerText}>
                <Text style={styles.scaleValue}>
                  {td('entry.scaleValue', {
                    value: entry.payload.value ?? '',
                    max: scaleMax,
                  })}
                  {scaleAnswer?.label ? ` · ${scaleAnswer.label}` : ''}
                </Text>
              </View>
            </View>
            {entry.payload.scaleShown?.start_label ||
            entry.payload.scaleShown?.end_label ? (
              <Text style={styles.scaleEnds}>
                {[
                  entry.payload.scaleShown.start_label,
                  entry.payload.scaleShown.end_label,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
            ) : null}
          </View>
        ) : null}

        {entry.entryType === 'choice' && entry.payload.choice ? (
          <View style={styles.contentCard}>
            <Text style={styles.contentLabel}>{td('entry.choiceValue')}</Text>
            <Text style={styles.contentValue}>{entry.payload.choice}</Text>
          </View>
        ) : null}

        {body ? (
          <View style={styles.contentCard}>
            <Text style={styles.contentLabel}>
              {entry.entryType === 'photo' || entry.entryType === 'drawing'
                ? td('entry.phrase')
                : td('entry.answer')}
            </Text>
            <Text style={styles.contentValue}>{body}</Text>
          </View>
        ) : null}

        {entry.state === 'failed' ? (
          <View style={styles.failureCard}>
            <View style={styles.failureHeader}>
              <Ionicons name="warning-outline" size={20} color="#9B1C1C" />
              <Text style={styles.failureTitle}>{td('entry.failedTitle')}</Text>
            </View>
            <Text style={styles.failureBody}>
              {td(failureReason(entry.lastError))}
            </Text>
            <View style={styles.failureActions}>
              <Button
                disabled={busy}
                label={retrying ? td('entry.retrying') : td('entry.retry')}
                onPress={() => {
                  void retry();
                }}
              />
              <Button
                disabled={busy}
                label={td('entry.discard')}
                onPress={() => setDiscardOpen(true)}
                variant="secondary"
              />
            </View>
          </View>
        ) : null}

        <View style={styles.metaCard}>
          {rows.map((row, index) => (
            <View
              key={row.label}
              style={[styles.metaRow, index > 0 && styles.metaRowDivided]}
            >
              <Text style={styles.metaLabel}>{row.label}</Text>
              <Text style={styles.metaValue}>{row.value}</Text>
            </View>
          ))}
        </View>

        {entry.state === 'queued' || entry.state === 'sending' ? (
          <View style={styles.lockRow}>
            <Ionicons
              name="cloud-upload-outline"
              size={18}
              color={colors.textMuted}
            />
            <Text style={styles.lockText}>{td('entry.retryHint')}</Text>
          </View>
        ) : null}

        {entry.state === 'sent' ? (
          <View style={styles.lockRow}>
            <Ionicons
              name="lock-closed-outline"
              size={18}
              color={colors.textMuted}
            />
            <Text style={styles.lockText}>{td('entry.lock')}</Text>
          </View>
        ) : null}
      </View>

      <ConfirmSheet
        body={td('entry.discardConfirmBody')}
        cancelLabel={td('entry.discardCancel')}
        confirmLabel={td('entry.discardConfirm')}
        onCancel={() => setDiscardOpen(false)}
        onConfirm={() => {
          void discard();
        }}
        title={td('entry.discardConfirmTitle')}
        tone="danger"
        visible={discardOpen}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingBottom: spacing.xxl,
    gap: spacing.md,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.sm,
    paddingBottom: spacing.sm,
  },
  headerText: {
    flex: 1,
    minWidth: 0,
  },
  eyebrow: {
    fontFamily: fonts.bold,
    fontSize: 13,
    lineHeight: 18,
    color: colors.textMuted,
  },
  headerTitle: {
    fontFamily: fonts.extrabold,
    fontSize: 18,
    lineHeight: 24,
    color: colors.text,
  },
  body: {
    paddingHorizontal: spacing.xl,
    gap: spacing.md,
  },
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  notFound: {
    fontFamily: fonts.bold,
    fontSize: 16,
    lineHeight: 24,
    color: colors.textBody,
  },
  photo: {
    width: '100%',
    borderRadius: radii.card,
    backgroundColor: colors.scanBackground,
  },
  drawing: {
    width: '100%',
    overflow: 'hidden',
    borderRadius: radii.card,
    backgroundColor: colors.white,
  },
  mediaPlaceholder: {
    minHeight: 140,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    padding: spacing.xl,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.surface,
  },
  mediaIcon: {
    width: 52,
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 26,
    backgroundColor: colors.primarySoft,
  },
  mediaPlaceholderText: {
    fontFamily: fonts.semibold,
    fontSize: 15,
    lineHeight: 21,
    textAlign: 'center',
    color: colors.textBody,
  },
  contentCard: {
    gap: spacing.xs,
    paddingVertical: 14,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.xl,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.surface,
  },
  contentLabel: {
    fontFamily: fonts.extrabold,
    fontSize: 13,
    lineHeight: 18,
    letterSpacing: 0.78,
    textTransform: 'uppercase',
    color: colors.textMuted,
  },
  contentValue: {
    fontFamily: fonts.regular,
    fontSize: 16,
    lineHeight: 24,
    color: colors.text,
  },
  scaleValue: {
    fontFamily: fonts.extrabold,
    fontSize: 28,
    lineHeight: 34,
    color: colors.primaryDark,
  },
  scaleAnswerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  scaleAnswerText: {
    flex: 1,
    gap: spacing.xs,
  },
  scaleEnds: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: colors.textMuted,
  },
  failureCard: {
    gap: spacing.xs,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.xl,
    borderWidth: 1,
    borderColor: '#EDB4B4',
    backgroundColor: '#FDECEC',
  },
  failureHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  failureTitle: {
    fontFamily: fonts.extrabold,
    fontSize: 15,
    lineHeight: 21,
    color: '#9B1C1C',
  },
  failureBody: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: '#7A1A1A',
  },
  failureActions: {
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  metaCard: {
    overflow: 'hidden',
    borderRadius: radii.xl,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.surface,
  },
  metaRow: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.lg,
    paddingHorizontal: spacing.lg,
  },
  metaRowDivided: {
    borderTopWidth: 1,
    borderTopColor: colors.divider,
  },
  metaLabel: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 19,
    color: colors.textMuted,
  },
  metaValue: {
    flexShrink: 1,
    fontFamily: fonts.bold,
    fontSize: 15,
    lineHeight: 21,
    textAlign: 'right',
    color: colors.text,
  },
  lockRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    padding: spacing.xs,
  },
  lockText: {
    flex: 1,
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 19,
    color: colors.textMuted,
  },
});
