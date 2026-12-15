// Modal sheet showing paired researcher/study info and confirmed "Desligar este telemóvel" action.

import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/Button';
import { ConfirmSheet } from '@/components/account/ConfirmSheet';
import { formatRecorded } from '@/components/daily/entryFormat';
import { tt } from '@/i18n/tt';
import { unpairTeamStudy } from '@/team/pairing';
import type { TeamSession } from '@/team/session';
import { colors, fonts, radii, spacing } from '@/theme';

type DeviceInfoSheetProps = {
  visible: boolean;
  session: TeamSession | null;
  lastSyncedAt?: string | null;
  dirtyCount?: number;
  onClose: () => void;
  onUnpaired: () => void;
};

/** Displays paired phone metadata (person, study, last sync) and unpairs with confirmation. */
export function DeviceInfoSheet({
  visible,
  session,
  lastSyncedAt = null,
  dirtyCount = 0,
  onClose,
  onUnpaired,
}: DeviceInfoSheetProps) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [unpairing, setUnpairing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!session) {
    return null;
  }

  const handleConfirmUnpair = async () => {
    setUnpairing(true);
    setError(null);
    const result = await unpairTeamStudy(session.study.id);
    setUnpairing(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setConfirmOpen(false);
    onClose();
    onUnpaired();
  };

  const confirmBody = [
    tt('team.device.unpairConfirmBody', {
      person: session.user.name,
      study: session.study.title,
    }),
    dirtyCount > 0 ? tt('team.device.unpairUnsentWarning') : null,
  ]
    .filter(Boolean)
    .join('\n\n');

  return (
    <>
      <Modal
        animationType="fade"
        onRequestClose={onClose}
        statusBarTranslucent
        transparent
        visible={visible && !confirmOpen}
      >
        <View style={styles.overlay}>
          <Pressable
            accessibilityLabel={tt('note.close')}
            accessibilityRole="button"
            onPress={onClose}
            style={StyleSheet.absoluteFill}
          />
          <View accessibilityViewIsModal style={styles.card}>
            <View style={styles.header}>
              <Text style={styles.title}>{tt('team.device.title')}</Text>
              <Pressable
                accessibilityLabel={tt('note.close')}
                accessibilityRole="button"
                onPress={onClose}
                style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
              >
                <Ionicons name="close" size={20} color={colors.textMuted} />
              </Pressable>
            </View>

            <View style={styles.infoList}>
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel}>{tt('team.device.study')}</Text>
                <Text style={styles.infoValue}>{session.study.title}</Text>
              </View>
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel}>{tt('team.device.person')}</Text>
                <Text style={styles.infoValue}>{session.user.name}</Text>
              </View>
              <View style={styles.infoRow}>
                <Text style={styles.infoLabel}>{tt('team.device.lastSync')}</Text>
                <Text style={styles.infoValue}>
                  {lastSyncedAt
                    ? formatRecorded(lastSyncedAt)
                    : tt('team.neverSynced')}
                </Text>
              </View>
            </View>

            <Button
              icon={<Ionicons name="unlink-outline" size={18} color={colors.white} />}
              label={tt('team.device.unpair')}
              onPress={() => {
                setError(null);
                setConfirmOpen(true);
              }}
              style={styles.unpairBtn}
            />
          </View>
        </View>
      </Modal>

      <ConfirmSheet
        body={confirmBody}
        cancelLabel={tt('note.cancel')}
        confirmLabel={
          unpairing ? tt('team.device.unpairLoading') : tt('team.device.unpair')
        }
        disabled={unpairing}
        error={error}
        onCancel={() => {
          if (!unpairing) {
            setError(null);
            setConfirmOpen(false);
          }
        }}
        onConfirm={() => {
          void handleConfirmUnpair();
        }}
        title={tt('team.device.unpairConfirmTitle')}
        tone="danger"
        visible={confirmOpen}
      />
    </>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: spacing.xl,
    backgroundColor: colors.overlay,
  },
  card: {
    gap: spacing.lg,
    borderRadius: radii.card,
    padding: spacing.xl,
    backgroundColor: colors.surface,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: {
    fontFamily: fonts.extrabold,
    fontSize: 19,
    lineHeight: 25,
    color: colors.text,
  },
  closeBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.background,
  },
  infoList: {
    gap: spacing.sm,
  },
  infoRow: {
    gap: 2,
    borderBottomWidth: 1,
    borderBottomColor: colors.divider,
    paddingBottom: spacing.sm,
  },
  infoLabel: {
    fontFamily: fonts.semibold,
    fontSize: 12,
    lineHeight: 16,
    color: colors.textMuted,
  },
  infoValue: {
    fontFamily: fonts.bold,
    fontSize: 15,
    lineHeight: 21,
    color: colors.text,
  },
  unpairBtn: {
    backgroundColor: '#9B1C1C',
  },
  pressed: {
    opacity: 0.78,
  },
});
