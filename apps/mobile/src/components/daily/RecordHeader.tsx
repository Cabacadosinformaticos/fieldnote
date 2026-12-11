import { router, usePreventRemove } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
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

export function useRecordLeaveGuard(
  hasUnsavedContent: boolean,
  onLeave?: () => void | Promise<void>,
): { dialog: ReactNode; allowLeave: () => void } {
  const [visible, setVisible] = useState(false);
  const repeatRemoval = useRef<(() => void) | null>(null);
  const skipConfirmation = useRef(false);

  usePreventRemove(
    hasUnsavedContent,
    useCallback(({ repeat }) => {
      if (skipConfirmation.current) {
        skipConfirmation.current = false;
        repeat();
        return;
      }
      repeatRemoval.current = repeat;
      setVisible(true);
    }, []),
  );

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
    paddingBottom: spacing.sm,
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
