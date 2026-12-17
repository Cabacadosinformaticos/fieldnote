// Summary row card for one queued, sent, or failed entry in the Entries tab.

import { Ionicons } from '@expo/vector-icons';
import { File } from 'expo-file-system';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { EntryStatusPill } from '@/components/daily/EntryStatusPill';
import { captureTypeIcons } from '@/components/daily/captureType';
import {
  entryAnswer,
  entryOrigin,
  failureReason,
  formatRecorded,
  scaleAnswerOf,
} from '@/components/daily/entryFormat';
import { td } from '@/i18n/td';
import type { OutboxEntry } from '@/queue/types';
import { colors, fonts, radii, spacing } from '@/theme';
import { ScaleFace } from './ScaleFace';

type EntryRowProps = {
  entry: OutboxEntry;
};

// Checks that a copied media file is still present on this phone.
function localFileExists(uri: string | null): boolean {
  if (!uri) {
    return false;
  }
  try {
    return new File(uri).exists;
  } catch {
    return false;
  }
}

/** Renders entry icon (or face glyph for face scales), answer preview, timestamp, status pill, and failure banner. */
export function EntryRow({ entry }: EntryRowProps) {
  const isPhoto = entry.entryType === 'photo';
  const isDrawing = entry.entryType === 'drawing';
  const failed = entry.state === 'failed';
  const rawPhotoUri = isPhoto ? entry.media[0]?.localPath ?? null : null;
  const drawingUri = isDrawing
    ? entry.media.find((item) => item.mimeType === 'image/png')?.localPath ?? null
    : null;
  const drawingBackgroundUri = isDrawing
    ? entry.media.find((item) => item.mimeType !== 'image/png')?.localPath ?? null
    : null;
  const thumbnailUri = isPhoto ? rawPhotoUri : drawingUri;
  const backgroundUri = localFileExists(drawingBackgroundUri)
    ? drawingBackgroundUri
    : null;
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const showThumbnail = Boolean(
    thumbnailUri &&
      localFileExists(thumbnailUri) &&
      failedUri !== thumbnailUri,
  );

  // Face-scale entries show the actual chosen expression in the leading tile instead of a generic icon.
  const scale = entry.entryType === 'scale' ? scaleAnswerOf(entry) : null;
  const answer = scale
    ? [scale.value, scale.label].filter(Boolean).join(' · ')
    : entryAnswer(entry);

  return (
    <View style={[styles.card, failed && styles.cardFailed]}>
      <Pressable
        accessibilityRole="button"
        onPress={() =>
          router.push({ pathname: '/entry/[id]', params: { id: entry.id } })
        }
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      >
        <View
          style={[
            styles.tile,
            isPhoto
              ? styles.tilePhoto
              : isDrawing && showThumbnail
                ? styles.tileDrawing
                : styles.tileLight,
          ]}
        >
          {showThumbnail && thumbnailUri ? (
            isDrawing ? (
              <View style={styles.drawingThumb}>
                {backgroundUri ? (
                  <Image
                    contentFit="contain"
                    source={{ uri: backgroundUri }}
                    style={StyleSheet.absoluteFill}
                  />
                ) : null}
                <Image
                  contentFit="contain"
                  onError={() => setFailedUri(thumbnailUri)}
                  source={{ uri: thumbnailUri }}
                  style={StyleSheet.absoluteFill}
                />
              </View>
            ) : (
              <Image
                contentFit="cover"
                onError={() => setFailedUri(thumbnailUri)}
                source={{ uri: thumbnailUri }}
                style={styles.thumbnail}
              />
            )
          ) : scale?.faceLevel !== null && scale?.faceLevel !== undefined ? (
            <ScaleFace
              color={colors.primaryDark}
              level={scale.faceLevel}
            />
          ) : (
            <Ionicons
              name={captureTypeIcons[entry.entryType]}
              size={22}
              color={isPhoto ? colors.white : colors.primaryDark}
            />
          )}
        </View>

        <View style={styles.text}>
          <Text numberOfLines={1} style={styles.title}>
            {entry.activityTitle}
          </Text>
          {answer ? (
            <Text numberOfLines={1} style={styles.answer}>
              {answer}
            </Text>
          ) : null}
          <Text numberOfLines={1} style={styles.when}>
            {entryOrigin(entry)}
          </Text>
          <View style={styles.metaRow}>
            <Text numberOfLines={1} style={styles.when}>
              {formatRecorded(entry.recordedAt)}
            </Text>
            <EntryStatusPill state={entry.state} />
          </View>
        </View>

        <Ionicons name="chevron-forward" size={20} color={colors.textMuted} />
      </Pressable>

      {failed ? (
        <View style={styles.failure}>
          <Ionicons name="warning-outline" size={18} color="#9B1C1C" />
          <Text style={styles.failureText}>{td(failureReason(entry.lastError))}</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    overflow: 'hidden',
    borderRadius: radii.xl,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.surface,
  },
  cardFailed: {
    borderColor: '#EDB4B4',
  },
  row: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.md,
  },
  pressed: {
    opacity: 0.7,
  },
  tile: {
    width: 52,
    height: 52,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.md,
  },
  thumbnail: {
    width: '100%',
    height: '100%',
  },
  drawingThumb: {
    width: '100%',
    height: '100%',
  },
  tilePhoto: {
    backgroundColor: '#2E6B4F',
  },
  tileDrawing: {
    backgroundColor: colors.white,
  },
  tileLight: {
    backgroundColor: colors.primarySoft,
  },
  text: {
    flex: 1,
    minWidth: 0,
    gap: spacing.xs,
  },
  title: {
    fontFamily: fonts.bold,
    fontSize: 15,
    lineHeight: 21,
    color: colors.text,
  },
  answer: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 19,
    color: colors.textBody,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  when: {
    flexShrink: 1,
    fontFamily: fonts.regular,
    fontSize: 13,
    lineHeight: 18,
    color: colors.textMuted,
  },
  failure: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    paddingVertical: spacing.md,
    paddingHorizontal: 14,
    backgroundColor: '#FDECEC',
  },
  failureText: {
    flex: 1,
    fontFamily: fonts.semibold,
    fontSize: 14,
    lineHeight: 19,
    color: '#9B1C1C',
  },
});
