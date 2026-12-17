// Top header bar and unsaved-content navigation guard shared by all capture screens.

import { router, usePreventRemove } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { BackButton } from '@/components/BackButton';
import { ConfirmSheet } from '@/components/account/ConfirmSheet';
import { td } from '@/i18n/td';
import { colors, fonts, spacing } from '@/theme';

type RecordHeaderProps = {
  eyebrow: string;
  title: string;
};

/** Displays the back button, study/activity eyebrow, and activity title. */
export function RecordHeader({ eyebrow, title }: RecordHeaderProps) {
  return (
    <View style={styles.header}>
      <BackButton onPress={() => router.back()} />
      <View style={styles.text}>
        <Text numberOfLines={1} style={styles.eyebrow}>
          {eyebrow}
        </Text>
        <Text numberOfLines={2} style={styles.title}>
          {title}
        </Text>
      </View>
    </View>
  );
}

/** Intercepts back navigation when the participant has unsaved input and asks for confirmation via ConfirmSheet. */
export function useRecordLeaveGuard(
  hasUnsavedContent: boolean,
  onLeave?: () => void | Promise<void>,
): { dialog: ReactNode; allowLeave: () => void; allowSwitch: () => void } {
  const [visible, setVisible] = useState(false);
  const repeatRemoval = useRef<(() => void) | null>(null);
  const skipConfirmation = useRef(false);
  const switchWithoutPrompt = useRef(false);
  const onLeaveRef = useRef(onLeave);

  useEffect(() => {
    onLeaveRef.current = onLeave;
  }, [onLeave]);

  // When allowLeave() was called right before submitting, let the blocked navigation proceed immediately.
  // Switching capture mode inside the same activity skips the dialog but still runs the cleanup first.
  usePreventRemove(
    hasUnsavedContent,
    useCallback(({ repeat }) => {
      if (skipConfirmation.current) {
        skipConfirmation.current = false;
        repeat();
        return;
      }
      if (switchWithoutPrompt.current) {
        switchWithoutPrompt.current = false;
        Promise.resolve(onLeaveRef.current?.()).finally(() => repeat());
        return;
      }
      repeatRemoval.current = repeat;
      setVisible(true);
    }, []),
  );

  // Run cleanup (e.g. discard temp media or stop route tracking) before replaying the blocked navigation.
  const leave = async () => {
    await onLeave?.();
    setVisible(false);
    const repeat = repeatRemoval.current;
    repeatRemoval.current = null;
    repeat?.();
  };

  return {
    allowLeave: () => {
      skipConfirmation.current = true;
    },
    allowSwitch: () => {
      switchWithoutPrompt.current = true;
    },
    dialog: (
      <ConfirmSheet
        body={td('record.leave.body')}
        cancelLabel={td('record.leave.cancel')}
        confirmLabel={td('record.leave.confirm')}
        onCancel={() => {
          repeatRemoval.current = null;
          setVisible(false);
        }}
        onConfirm={() => {
          void leave();
        }}
        title={td('record.leave.title')}
        visible={visible}
      />
    ),
  };
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.sm,
    // Opaque bar so scrolled content never shows through under the two-line title.
    paddingBottom: spacing.lg,
    backgroundColor: colors.background,
    zIndex: 1,
  },
  text: {
    flex: 1,
    minWidth: 0,
  },
  eyebrow: {
    fontFamily: fonts.bold,
    fontSize: 13,
    lineHeight: 18,
    color: colors.textMuted,
  },
  title: {
    fontFamily: fonts.extrabold,
    fontSize: 18,
    lineHeight: 24,
    color: colors.text,
  },
});
