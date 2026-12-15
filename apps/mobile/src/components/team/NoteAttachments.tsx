// Read-only diary attachments list component with an extension point for editing.

import { Ionicons } from '@expo/vector-icons';
import type { ComponentProps } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { Card } from '@/components/Card';
import type { DiaryMediaItem, LocalDiaryMedia } from '@/diary';
import { tt } from '@/i18n/tt';
import { colors, fonts, radii, spacing } from '@/theme';

type IoniconName = ComponentProps<typeof Ionicons>['name'];

type NoteAttachmentsProps = {
  media: readonly DiaryMediaItem[];
  localMedia?: readonly LocalDiaryMedia[];
  editable?: boolean;
};

function attachmentPresentation(mimeType: string): { icon: IoniconName; label: string } {
  if (mimeType.startsWith('image/')) {
    return { icon: 'image-outline', label: tt('note.attachmentImage') };
  }
  if (mimeType.startsWith('audio/')) {
    return { icon: 'mic-outline', label: tt('note.attachmentAudio') };
  }
  if (mimeType.startsWith('video/')) {
    return { icon: 'videocam-outline', label: tt('note.attachmentVideo') };
  }
  return { icon: 'document-outline', label: tt('note.attachmentFile') };
}

function formatBytes(sizeBytes: number): string {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return '0 KB';
  }
  if (sizeBytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(sizeBytes / 1024))} KB`;
  }
  return `${(sizeBytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
}

/** Lists synced and staged attachments for a diary note (read-only for now, with a hook for editing). */
export function NoteAttachments({
  media,
  localMedia = [],
  editable = false,
}: NoteAttachmentsProps) {
  const orderedServer = [...media].sort((a, b) => a.position - b.position);
  const pendingLocal = localMedia.filter((item) => item.state === 'local');
  const totalCount = orderedServer.length + pendingLocal.length;

  if (totalCount === 0 && !editable) {
    return null;
  }

  return (
    <Card style={styles.card}>
      <Text style={styles.heading}>{tt('note.attachmentsTitle')}</Text>

      {totalCount === 0 ? (
        <Text style={styles.empty}>{tt('note.attachmentsEmpty')}</Text>
      ) : (
        <View style={styles.list}>
          {orderedServer.map((item) => {
            const info = attachmentPresentation(item.mime_type);
            return (
              <View key={item.id} style={styles.row}>
                <View style={styles.iconBox}>
                  <Ionicons name={info.icon} size={18} color={colors.primaryDark} />
                </View>
                <View style={styles.rowText}>
                  <Text style={styles.rowTitle}>{info.label}</Text>
                  <Text style={styles.rowMeta}>
                    {formatBytes(item.size_bytes)} · {item.mime_type}
                  </Text>
                </View>
              </View>
            );
          })}

          {pendingLocal.map((item) => {
            const info = attachmentPresentation(item.mimeType);
            return (
              <View key={item.id} style={styles.row}>
                <View style={styles.iconBox}>
                  <Ionicons name={info.icon} size={18} color={colors.primaryDark} />
                </View>
                <View style={styles.rowText}>
                  <Text style={styles.rowTitle}>{info.label}</Text>
                  <Text style={styles.rowMeta}>
                    {formatBytes(item.sizeBytes)} · {tt('note.attachmentPending')}
                  </Text>
                </View>
              </View>
            );
          })}
        </View>
      )}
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
  empty: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: colors.textMuted,
  },
  list: {
    gap: spacing.sm,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.divider,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    backgroundColor: colors.background,
  },
  iconBox: {
    width: 34,
    height: 34,
    borderRadius: radii.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primarySoft,
  },
  rowText: {
    flex: 1,
    gap: 1,
  },
  rowTitle: {
    fontFamily: fonts.semibold,
    fontSize: 14,
    lineHeight: 19,
    color: colors.text,
  },
  rowMeta: {
    fontFamily: fonts.regular,
    fontSize: 12,
    lineHeight: 16,
    color: colors.textMuted,
  },
});
