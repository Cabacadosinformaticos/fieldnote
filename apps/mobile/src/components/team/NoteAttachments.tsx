// Editable diary attachments list with thumbnails, audio/video playback, pending markers, and removal.

import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import * as Sharing from 'expo-sharing';
import * as WebBrowser from 'expo-web-browser';
import { useState, type ComponentProps } from 'react';
import {
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { Card } from '@/components/Card';
import { ConfirmSheet } from '@/components/account/ConfirmSheet';
import {
  formatDiaryBytes,
  type DiaryAttachmentKind,
  type DiaryMediaItem,
  type LocalDiaryMedia,
} from '@/diary';
import { tt } from '@/i18n/tt';
import { colors, fonts, radii, spacing } from '@/theme';

import { DiaryAudioPlayer } from './DiaryAudioPlayer';

type IoniconName = ComponentProps<typeof Ionicons>['name'];

type PendingDeleteTarget =
  | { kind: 'server'; id: string }
  | { kind: 'local'; id: string };

type NoteAttachmentsProps = {
  media: readonly DiaryMediaItem[];
  localMedia?: readonly LocalDiaryMedia[];
  editable?: boolean;
  attaching?: boolean;
  error?: string | null;
  onAttachPhoto?: () => void;
  onAttachVideo?: () => void;
  onAttachAudio?: () => void;
  onAttachDrawing?: () => void;
  onRemoveServerMedia?: (mediaId: string) => void;
  onRemoveLocalMedia?: (localMediaId: string) => void;
};

type DisplayAttachment =
  | {
      key: string;
      source: 'server';
      id: string;
      mimeType: string;
      kind: DiaryAttachmentKind | null;
      sizeBytes: number;
      uri: string | null;
      thumbnailUri: string | null;
      pendingUpload: boolean;
    }
  | {
      key: string;
      source: 'local';
      id: string;
      mimeType: string;
      kind: DiaryAttachmentKind | null;
      sizeBytes: number;
      uri: string;
      thumbnailUri: string | null;
      pendingUpload: boolean;
    };

function attachmentLabel(
  mimeType: string,
  kind: DiaryAttachmentKind | null,
): { icon: IoniconName; label: string } {
  if (kind === 'drawing' || (!kind && mimeType === 'image/png')) {
    return { icon: 'brush-outline', label: tt('note.attachmentDrawing') };
  }
  if (kind === 'photo' || mimeType.startsWith('image/')) {
    return { icon: 'image-outline', label: tt('note.attachmentImage') };
  }
  if (kind === 'audio' || mimeType.startsWith('audio/')) {
    return { icon: 'mic-outline', label: tt('note.attachmentAudio') };
  }
  if (kind === 'video' || mimeType.startsWith('video/')) {
    return { icon: 'videocam-outline', label: tt('note.attachmentVideo') };
  }
  return { icon: 'document-outline', label: tt('note.attachmentFile') };
}

/** Lists diary attachments with previews, playback, "Anexar" row, and confirmed deletion. */
export function NoteAttachments({
  media,
  localMedia = [],
  editable = false,
  attaching = false,
  error = null,
  onAttachPhoto,
  onAttachVideo,
  onAttachAudio,
  onAttachDrawing,
  onRemoveServerMedia,
  onRemoveLocalMedia,
}: NoteAttachmentsProps) {
  const [previewUri, setPreviewUri] = useState<string | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<PendingDeleteTarget | null>(null);
  const [playbackError, setPlaybackError] = useState<string | null>(null);

  const orderedServer = [...media].sort((a, b) => a.position - b.position);
  const localByServerId = new Map<string, LocalDiaryMedia>();
  for (const item of localMedia) {
    if (item.mediaObjectId) {
      localByServerId.set(item.mediaObjectId, item);
    }
  }
  const stagedLocal = localMedia.filter((item) => item.state === 'local');

  const items: DisplayAttachment[] = [
    ...orderedServer.map((item) => {
      const localMatch = localByServerId.get(item.id);
      const isImageItem = item.mime_type.startsWith('image/');
      return {
        key: `server-${item.id}`,
        source: 'server' as const,
        id: item.id,
        mimeType: item.mime_type,
        kind: localMatch?.kind ?? null,
        sizeBytes: item.size_bytes,
        uri: localMatch?.localUri ?? item.url ?? null,
        thumbnailUri: isImageItem
          ? (localMatch?.localUri ?? item.thumbnail_url ?? item.url ?? null)
          : (item.thumbnail_url ?? null),
        pendingUpload: false,
      };
    }),
    ...stagedLocal.map((item) => ({
      key: `local-${item.id}`,
      source: 'local' as const,
      id: item.id,
      mimeType: item.mimeType,
      kind: item.kind ?? null,
      sizeBytes: item.sizeBytes,
      uri: item.localUri,
      thumbnailUri: item.mimeType.startsWith('image/') ? item.localUri : null,
      pendingUpload: true,
    })),
  ];

  if (items.length === 0 && !editable) {
    return null;
  }

  const openVideo = async (item: DisplayAttachment) => {
    setPlaybackError(null);
    if (!item.uri) {
      setPlaybackError(tt('note.media.videoPending'));
      return;
    }
    try {
      if (item.uri.startsWith('http://') || item.uri.startsWith('https://')) {
        await WebBrowser.openBrowserAsync(item.uri);
        return;
      }
      const available = await Sharing.isAvailableAsync();
      if (!available) {
        setPlaybackError(tt('note.media.videoOpenError'));
        return;
      }
      await Sharing.shareAsync(item.uri, { mimeType: item.mimeType });
    } catch {
      setPlaybackError(tt('note.media.videoOpenError'));
    }
  };

  const attachButtons: {
    key: string;
    icon: IoniconName;
    label: string;
    onPress?: () => void;
  }[] = [
    {
      key: 'photo',
      icon: 'camera-outline',
      label: tt('note.attachPhoto'),
      onPress: onAttachPhoto,
    },
    {
      key: 'video',
      icon: 'videocam-outline',
      label: tt('note.attachVideo'),
      onPress: onAttachVideo,
    },
    {
      key: 'audio',
      icon: 'mic-outline',
      label: tt('note.attachAudio'),
      onPress: onAttachAudio,
    },
    {
      key: 'drawing',
      icon: 'brush-outline',
      label: tt('note.attachDrawing'),
      onPress: onAttachDrawing,
    },
  ];

  const handleConfirmRemove = () => {
    if (!confirmTarget) {
      return;
    }
    if (confirmTarget.kind === 'server') {
      onRemoveServerMedia?.(confirmTarget.id);
    } else {
      onRemoveLocalMedia?.(confirmTarget.id);
    }
    setConfirmTarget(null);
  };

  return (
    <Card style={styles.card}>
      <Text style={styles.heading}>{tt('note.attachmentsTitle')}</Text>

      {editable ? (
        <View style={styles.attachBlock}>
          <Text style={styles.attachLabel}>{tt('note.attachHeading')}</Text>
          <View style={styles.attachRow}>
            {attachButtons.map((btn) => (
              <Pressable
                key={btn.key}
                accessibilityLabel={btn.label}
                accessibilityRole="button"
                disabled={attaching || !btn.onPress}
                onPress={btn.onPress}
                style={({ pressed }) => [
                  styles.attachChip,
                  (attaching || !btn.onPress) && styles.disabled,
                  pressed && styles.pressed,
                ]}
              >
                <Ionicons name={btn.icon} size={18} color={colors.primaryDark} />
                <Text numberOfLines={1} style={styles.attachChipLabel}>
                  {btn.label}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>
      ) : null}

      {error ? <Text style={styles.errorText}>{error}</Text> : null}
      {playbackError ? <Text style={styles.errorText}>{playbackError}</Text> : null}

      {items.length === 0 ? (
        <Text style={styles.empty}>{tt('note.attachmentsEmpty')}</Text>
      ) : (
        <View style={styles.list}>
          {items.map((item) => {
            const info = attachmentLabel(item.mimeType, item.kind);
            const isImage = item.mimeType.startsWith('image/');
            const isAudio = item.mimeType.startsWith('audio/');
            const isVideo = item.mimeType.startsWith('video/');

            return (
              <View key={item.key} style={styles.itemCard}>
                <View style={styles.itemHeader}>
                  {isImage && item.thumbnailUri ? (
                    <Pressable
                      accessibilityLabel={tt('note.media.previewImage')}
                      accessibilityRole="button"
                      onPress={() => setPreviewUri(item.uri ?? item.thumbnailUri)}
                      style={({ pressed }) => [styles.thumbWrap, pressed && styles.pressed]}
                    >
                      <Image
                        contentFit="cover"
                        source={{ uri: item.thumbnailUri }}
                        style={styles.thumbImage}
                      />
                    </Pressable>
                  ) : isVideo && item.thumbnailUri ? (
                    <Pressable
                      accessibilityLabel={tt('note.media.playVideo')}
                      accessibilityRole="button"
                      onPress={() => {
                        void openVideo(item);
                      }}
                      style={({ pressed }) => [
                        styles.thumbWrap,
                        styles.videoThumbWrap,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Image
                        contentFit="cover"
                        source={{ uri: item.thumbnailUri }}
                        style={styles.thumbImage}
                      />
                      <View style={styles.videoPlayBadge}>
                        <Ionicons name="play" size={16} color={colors.white} />
                      </View>
                    </Pressable>
                  ) : (
                    <View style={styles.iconBox}>
                      <Ionicons name={info.icon} size={20} color={colors.primaryDark} />
                    </View>
                  )}

                  <View style={styles.rowText}>
                    <View style={styles.titleLine}>
                      <Text style={styles.rowTitle}>{info.label}</Text>
                      {item.pendingUpload ? (
                        <View style={styles.pendingBadge}>
                          <Text style={styles.pendingText}>
                            {tt('note.attachmentPending')}
                          </Text>
                        </View>
                      ) : null}
                    </View>
                    <Text style={styles.rowMeta}>
                      {formatDiaryBytes(item.sizeBytes)}
                    </Text>
                  </View>

                  {isVideo ? (
                    <Pressable
                      accessibilityLabel={tt('note.media.playVideo')}
                      accessibilityRole="button"
                      disabled={!item.uri}
                      onPress={() => {
                        void openVideo(item);
                      }}
                      style={({ pressed }) => [
                        styles.actionButton,
                        !item.uri && styles.disabled,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Ionicons name="play" size={18} color={colors.primaryDark} />
                    </Pressable>
                  ) : null}

                  {editable ? (
                    <Pressable
                      accessibilityLabel={tt('note.media.remove')}
                      accessibilityRole="button"
                      onPress={() =>
                        setConfirmTarget({ kind: item.source, id: item.id })
                      }
                      style={({ pressed }) => [styles.removeButton, pressed && styles.pressed]}
                    >
                      <Ionicons name="trash-outline" size={18} color="#9B1C1C" />
                    </Pressable>
                  ) : null}
                </View>

                {isAudio ? (
                  <DiaryAudioPlayer compact sourceUri={item.uri} />
                ) : null}
              </View>
            );
          })}
        </View>
      )}

      <ConfirmSheet
        body={tt('note.media.removeConfirmBody')}
        cancelLabel={tt('note.cancel')}
        confirmLabel={tt('note.media.removeConfirm')}
        onCancel={() => setConfirmTarget(null)}
        onConfirm={handleConfirmRemove}
        title={tt('note.media.removeConfirmTitle')}
        tone="danger"
        visible={confirmTarget !== null}
      />

      <Modal
        animationType="fade"
        onRequestClose={() => setPreviewUri(null)}
        statusBarTranslucent
        transparent
        visible={previewUri !== null}
      >
        <View style={styles.previewOverlay}>
          <Pressable
            accessibilityLabel={tt('note.close')}
            accessibilityRole="button"
            onPress={() => setPreviewUri(null)}
            style={styles.previewClose}
          >
            <Ionicons name="close" size={24} color={colors.white} />
          </Pressable>
          {previewUri ? (
            <Image
              accessibilityLabel={tt('note.attachmentImage')}
              contentFit="contain"
              source={{ uri: previewUri }}
              style={styles.previewFullImage}
            />
          ) : null}
        </View>
      </Modal>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: spacing.md,
    padding: spacing.lg,
  },
  heading: {
    fontFamily: fonts.bold,
    fontSize: 14,
    lineHeight: 19,
    color: colors.text,
  },
  attachBlock: {
    gap: spacing.xs,
  },
  attachLabel: {
    fontFamily: fonts.semibold,
    fontSize: 12,
    lineHeight: 16,
    color: colors.textMuted,
  },
  attachRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  attachChip: {
    minHeight: 42,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.primarySoft,
  },
  attachChipLabel: {
    fontFamily: fonts.bold,
    fontSize: 13,
    lineHeight: 18,
    color: colors.primaryDark,
  },
  empty: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: colors.textMuted,
  },
  errorText: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    lineHeight: 18,
    color: '#9B1C1C',
  },
  list: {
    gap: spacing.sm,
  },
  itemCard: {
    gap: spacing.xs,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.divider,
    padding: spacing.sm,
    backgroundColor: colors.background,
  },
  itemHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  thumbWrap: {
    width: 52,
    height: 52,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.divider,
    overflow: 'hidden',
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  videoThumbWrap: {
    borderWidth: 0,
    backgroundColor: colors.scanBackground,
  },
  thumbImage: {
    width: 52,
    height: 52,
  },
  videoPlayBadge: {
    position: 'absolute',
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: 'rgba(19, 26, 42, 0.72)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBox: {
    width: 44,
    height: 44,
    borderRadius: radii.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primarySoft,
  },
  rowText: {
    flex: 1,
    gap: 2,
  },
  titleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  rowTitle: {
    fontFamily: fonts.semibold,
    fontSize: 14,
    lineHeight: 19,
    color: colors.text,
  },
  pendingBadge: {
    borderRadius: radii.pill,
    paddingHorizontal: 8,
    paddingVertical: 2,
    backgroundColor: '#FFF3DC',
  },
  pendingText: {
    fontFamily: fonts.bold,
    fontSize: 11,
    lineHeight: 14,
    color: '#8A5300',
  },
  rowMeta: {
    fontFamily: fonts.regular,
    fontSize: 12,
    lineHeight: 16,
    color: colors.textMuted,
  },
  actionButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primarySoft,
  },
  removeButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FDECEC',
  },
  disabled: {
    opacity: 0.5,
  },
  pressed: {
    opacity: 0.78,
  },
  previewOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.92)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.lg,
  },
  previewClose: {
    position: 'absolute',
    top: 52,
    right: spacing.xl,
    zIndex: 10,
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(255, 255, 255, 0.18)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewFullImage: {
    width: '100%',
    height: '80%',
  },
});
