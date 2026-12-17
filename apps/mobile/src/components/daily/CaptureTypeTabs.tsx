// Capture mode switcher shown on recording screens when an activity accepts multiple entry types.

import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { ConfirmSheet } from '@/components/account/ConfirmSheet';
import { captureTypeIcons, captureTypeLabelKeys } from '@/components/daily/captureType';
import { td } from '@/i18n/td';
import type { CaptureType } from '@/queue/types';
import { clearRecordDraft, getRecordDraft } from '@/state/recordDraft';
import { colors, fonts, radii, spacing } from '@/theme';

type CaptureTypeTabsProps = {
  active: CaptureType;
  types: CaptureType[];
  activityId: string;
  promptId?: string | null;
  /** Called right before replacing the route so the active screen's leave guard is bypassed. */
  onBeforeSwitch?: () => void;
};

/** Picks between a 3+ tab strip, a 2-type toggle button, or nothing for single-type activities. */
export function typeSwitcherMode(
  types: readonly CaptureType[],
): 'tabs' | 'switch' | 'none' {
  // Examples: ['text'] => 'none'; ['text', 'photo'] => 'switch'; three types => 'tabs'.
  return types.length >= 3 ? 'tabs' : types.length === 2 ? 'switch' : 'none';
}

/** Replaces the current recording route when the participant switches capture type. */
export function CaptureTypeTabs({
  active,
  types,
  activityId,
  promptId,
  onBeforeSwitch,
}: CaptureTypeTabsProps) {
  const [pendingTarget, setPendingTarget] = useState<CaptureType | null>(null);
  const mode = typeSwitcherMode(types);
  if (mode === 'none') {
    return null;
  }

  const switchTo = (target: CaptureType) => {
    onBeforeSwitch?.();
    if (active === 'text') {
      clearRecordDraft(activityId, promptId);
    }
    router.replace(
      `/record/${target}?activityId=${encodeURIComponent(activityId)}${
        promptId ? `&promptId=${encodeURIComponent(promptId)}` : ''
      }`,
    );
  };

  // Typed text is discarded when changing capture mode, so ask first with a dedicated message.
  const requestSwitch = (target: CaptureType) => {
    if (target === active) {
      return;
    }
    if (active === 'text' && getRecordDraft(activityId, promptId).trim().length > 0) {
      setPendingTarget(target);
      return;
    }
    switchTo(target);
  };

  const confirmSheet = (
    <ConfirmSheet
      body={td('record.switchTo.body')}
      cancelLabel={td('record.switchTo.cancel')}
      confirmLabel={
        pendingTarget === 'audio'
          ? td('record.switchToAudio.confirm')
          : td('record.switchTo.confirm')
      }
      onCancel={() => setPendingTarget(null)}
      onConfirm={() => {
        const target = pendingTarget;
        setPendingTarget(null);
        if (target) {
          switchTo(target);
        }
      }}
      title={
        pendingTarget === 'audio'
          ? td('record.switchToAudio.title')
          : pendingTarget
            ? td('record.switchTo.title', {
                type: td(captureTypeLabelKeys[pendingTarget]).toLowerCase(),
              })
            : td('record.switchToAudio.title')
      }
      visible={pendingTarget !== null}
    />
  );

  const switchTarget = types.find((type) => type !== active) ?? types[0];
  if (mode === 'switch' && switchTarget) {
    // router.replace swaps the capture screen in place so Back still goes to Today instead of cycling modes.
    return (
      <>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            requestSwitch(switchTarget);
          }}
          style={({ pressed }) => [styles.switchButton, pressed && styles.pressed]}
        >
          <Ionicons
            name={captureTypeIcons[switchTarget]}
            size={18}
            color={colors.text}
          />
          <Text style={styles.switchLabel}>
            {
              // audio<->text gets dedicated copy ("Escrever"/"Gravar") instead of just the bare type name.
              switchTarget === 'text' && active === 'audio'
                ? td('record.audio.toText')
                : switchTarget === 'audio' && active === 'text'
                  ? td('record.text.toAudio')
                  : td(captureTypeLabelKeys[switchTarget])
            }
          </Text>
        </Pressable>
        {confirmSheet}
      </>
    );
  }

  return (
    <>
      <View accessibilityLabel={td('record.chooseType')} style={styles.tabs}>
        {types.map((type) => {
          const selected = type === active;

          return (
            <Pressable
              accessibilityRole="tab"
              accessibilityState={{ selected }}
              key={type}
              onPress={() => {
                requestSwitch(type);
              }}
              style={({ pressed }) => [
                styles.tab,
                selected && styles.tabActive,
                pressed && styles.pressed,
              ]}
            >
              <Ionicons
                name={captureTypeIcons[type]}
                size={18}
                color={selected ? colors.primaryDark : colors.textMuted}
              />
              <Text style={[styles.label, selected && styles.labelActive]}>
                {td(captureTypeLabelKeys[type])}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {confirmSheet}
    </>
  );
}

const styles = StyleSheet.create({
  tabs: {
    flexDirection: 'row',
    gap: spacing.xs,
    padding: spacing.xs,
    borderRadius: radii.xl,
    backgroundColor: colors.divider,
  },
  tab: {
    flex: 1,
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    borderRadius: radii.md,
  },
  switchButton: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.surface,
  },
  switchLabel: {
    fontFamily: fonts.extrabold,
    fontSize: 15,
    lineHeight: 21,
    color: colors.text,
  },
  tabActive: {
    backgroundColor: colors.surface,
  },
  label: {
    fontFamily: fonts.extrabold,
    fontSize: 15,
    lineHeight: 21,
    color: colors.textMuted,
  },
  labelActive: {
    color: colors.primaryDark,
  },
  pressed: {
    opacity: 0.75,
  },
});
