// Rating scale capture screen (/record/scale).
// Supports numeric choices, face mood scales, and sliders, queued offline like every other record.

import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/Button';
import { Screen } from '@/components/Screen';
import { CaptureTypeTabs } from '@/components/daily/CaptureTypeTabs';
import { InstructionCard } from '@/components/daily/InstructionCard';
import { RouteTrackingNotice } from '@/components/daily/RouteTrackingNotice';
import {
  RecordHeader,
  useRecordLeaveGuard,
} from '@/components/daily/RecordHeader';
import { ScaleFace } from '@/components/daily/ScaleFace';
import { ScaleSlider } from '@/components/daily/ScaleSlider';
import { td } from '@/i18n/td';
import { useCachedActivity } from '@/queue/hooks';
import {
  faceLabels,
  faceLevel,
  scaleOptions,
  scaleShownFor,
} from '@/queue/scale';
import { saveEntry } from '@/queue/save';
import { shouldConfirmLeave } from '@/state/recordDraft';
import { colors, fonts, radii, spacing } from '@/theme';

/** Default labels for face scales (3, 5, or arbitrary N) when the study leaves them blank. */
function faceFallbacks(count: number): string[] {
  if (count === 3) {
    return [td('scale.low'), td('scale.face.neutral'), td('scale.high')];
  }
  if (count === 5) {
    return [
      td('scale.low'),
      td('scale.face.bad'),
      td('scale.face.neutral'),
      td('scale.face.good'),
      td('scale.high'),
    ];
  }
  return Array.from({ length: count }, (_, index) => {
    if (index === 0) {
      return td('scale.low');
    }
    if (index === count - 1) {
      return td('scale.high');
    }
    if (count % 2 === 1 && index === (count - 1) / 2) {
      return td('scale.face.neutral');
    }
    return '';
  });
}

/** Renders the configured scale variant and saves both the numeric value and the shown labels. */
export default function ScaleRecordScreen() {
  const { activityId, promptId } = useLocalSearchParams<{
    activityId: string;
    promptId?: string;
  }>();
  const insets = useSafeAreaInsets();
  const footerBottom = Math.max(spacing.lg, insets.bottom + spacing.md);
  const { activity, loading } = useCachedActivity(activityId, promptId);
  const [selected, setSelected] = useState<number | null>(null);
  const [sliderValue, setSliderValue] = useState(50); // visual midpoint only, not an answer yet
  const [sliderTouched, setSliderTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Confirm exit once a radio option is picked or the slider has actually been dragged.
  const leaveGuard = useRecordLeaveGuard(
    shouldConfirmLeave({ taken: selected !== null || sliderTouched }),
  );

  // Early exits for cache load, missing activity, or non-scale activity.
  if (loading) {
    return (
      <Screen contentStyle={styles.content} edges={['top']}>
        <StatusBar style="dark" />
        <RecordHeader eyebrow={td('tabs.today')} title={td('record.loading')} />
        <View style={styles.loading}>
          <ActivityIndicator color={colors.primaryDark} />
        </View>
      </Screen>
    );
  }

  if (!activity) {
    return (
      <Screen contentStyle={styles.content} edges={['top']}>
        <StatusBar style="dark" />
        <RecordHeader eyebrow={td('tabs.today')} title={td('record.notFound')} />
        <View style={styles.body}>
          <Text style={styles.message}>{td('record.notFoundBody')}</Text>
        </View>
      </Screen>
    );
  }

  const scale = activity.scale;
  if (!scale || !activity.captureTypes.includes('scale')) {
    return (
      <Screen contentStyle={styles.content} edges={['top']}>
        <StatusBar style="dark" />
        <RecordHeader eyebrow={activity.studyTitle} title={activity.title} />
        <View style={styles.body}>
          <Text style={styles.message}>{td('record.typeUnavailable')}</Text>
        </View>
      </Screen>
    );
  }

  const options = scaleOptions(scale);
  const count = options.length;
  const activityFaceLabels = faceLabels(scale);
  const fallbacks = faceFallbacks(count);
  const displayFaceLabels = activityFaceLabels.map(
    (label, index) => label || fallbacks[index] || '',
  );
  const labels = scale.type === 'faces' ? displayFaceLabels : [];
  const startLabel = options[0]?.label ?? '';
  const endLabel = options[count - 1]?.label ?? '';
  const middleLabel =
    count % 2 === 1 ? (options[(count - 1) / 2]?.label ?? '') : '';
  const hasAnchorLabels = Boolean(startLabel || middleLabel || endLabel);
  const compactNumbers = count > 7;
  // The slider thumb starts in the middle, but that is only a position: until the participant
  // moves it the answer is still empty and Save stays disabled.
  const value =
    scale.type === 'slider' ? (sliderTouched ? sliderValue : null) : selected;

  // Queue the answer offline along with scaleShown so researchers know which labels were visible.
  const save = async () => {
    if (saving || value === null) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const entryId = await saveEntry({
        activity,
        type: 'scale',
        value,
        scaleShown: scaleShownFor(scale, labels),
      });
      leaveGuard.allowLeave();
      router.replace({ pathname: '/record/saved', params: { id: entryId } });
    } catch {
      setError(td('record.saveError'));
      setSaving(false);
    }
  };

  return (
    <Screen
      contentStyle={styles.staticContent}
      edges={['top']}
      scroll={false}
    >
      <StatusBar style="dark" />

      <RecordHeader eyebrow={activity.studyTitle} title={activity.title} />

      <ScrollView
        contentContainerStyle={styles.scrollBody}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.body}>
          {leaveGuard.dialog}
          <InstructionCard
            instruction={activity.instructions || td('record.noInstructions')}
            warnings={activity.warnings}
          />
          <RouteTrackingNotice activity={activity} />
          <CaptureTypeTabs
            active="scale"
            activityId={activity.id}
            promptId={activity.promptId}
            types={activity.captureTypes}
            onBeforeSwitch={leaveGuard.allowSwitch}
          />

          {scale.type === 'slider' ? (
            <ScaleSlider
              endLabel={scale.endLabel}
              onChange={(next) => {
                setSliderValue(next);
                setSliderTouched(true); // first drag unlocks the Save button
              }}
              startLabel={scale.startLabel}
              value={sliderValue}
            />
          ) : (
            <View
              accessibilityLabel={td('scale.group', { count })}
              accessibilityRole="radiogroup"
              style={[
                styles.options,
                scale.type !== 'faces' && styles.optionsRow,
                scale.type !== 'faces' &&
                  compactNumbers &&
                  styles.optionsRowCompact,
              ]}
            >
              {options.map((option, index) => {
                const isSelected = value === option.value;
                const label =
                  scale.type === 'faces'
                    ? displayFaceLabels[index] || ''
                    : option.label;

                // Faces keep their vertical rows; numeric scales become a row of buttons with anchor labels below.
                if (scale.type === 'faces') {
                  return (
                    <Pressable
                      accessibilityLabel={
                        label
                          ? td('scale.optionLabel', {
                              value: option.value,
                              label,
                            })
                          : String(option.value)
                      }
                      accessibilityRole="radio"
                      accessibilityState={{ checked: isSelected }}
                      key={option.value}
                      onPress={() => setSelected(option.value)}
                      style={({ pressed }) => [
                        styles.faceOption,
                        isSelected && styles.optionSelected,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text
                        style={[
                          styles.faceNumber,
                          isSelected && styles.selectedText,
                        ]}
                      >
                        {option.value}
                      </Text>
                      <ScaleFace
                        color={isSelected ? colors.white : colors.text}
                        level={faceLevel(index, count)}
                        selected={isSelected}
                      />
                      <Text
                        style={[styles.faceText, isSelected && styles.selectedText]}
                      >
                        {label}
                      </Text>
                      <View
                        style={[
                          styles.faceCheck,
                          isSelected ? styles.faceCheckSelected : styles.faceCheckIdle,
                        ]}
                      >
                        {isSelected ? (
                          <Ionicons
                            name="checkmark"
                            size={18}
                            color={colors.primaryDark}
                          />
                        ) : null}
                      </View>
                    </Pressable>
                  );
                }

                return (
                  <Pressable
                    accessibilityLabel={
                      label
                        ? td('scale.optionLabel', {
                            value: option.value,
                            label,
                          })
                        : String(option.value)
                    }
                    accessibilityRole="radio"
                    accessibilityState={{ checked: isSelected, selected: isSelected }}
                    key={option.value}
                    onPress={() => setSelected(option.value)}
                    style={({ pressed }) => [
                      styles.numberOption,
                      isSelected && styles.optionSelected,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text
                      style={[
                        styles.number,
                        compactNumbers && styles.numberCompact,
                        isSelected && styles.selectedText,
                      ]}
                    >
                      {option.value}
                    </Text>
                    {isSelected ? (
                      <View
                        pointerEvents="none"
                        style={[
                          styles.numberCheck,
                          compactNumbers && styles.numberCheckCompact,
                        ]}
                      >
                        <Ionicons
                          name="checkmark"
                          size={compactNumbers ? 12 : 16}
                          color={colors.white}
                        />
                      </View>
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          )}
          {scale.type !== 'slider' &&
          scale.type !== 'faces' &&
          hasAnchorLabels ? (
            <View
              style={[
                styles.anchors,
                compactNumbers && styles.anchorsCompact,
              ]}
            >
              {options.map((option, index) => {
                const anchor =
                  index === 0
                    ? startLabel
                    : index === count - 1
                      ? endLabel
                      : count % 2 === 1 && index === (count - 1) / 2
                        ? middleLabel
                        : '';
                return (
                  <View key={option.value} style={styles.anchorCell}>
                    {anchor ? (
                      <Text
                        numberOfLines={2}
                        style={[
                          styles.anchorLabel,
                          compactNumbers && styles.anchorLabelCompact,
                        ]}
                      >
                        {anchor}
                      </Text>
                    ) : null}
                  </View>
                );
              })}
            </View>
          ) : null}
        </View>
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: footerBottom }]}>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <Button
          disabled={value === null || saving}
          labelSize={17}
          label={saving ? td('record.saving') : td('record.save')}
          onPress={() => {
            void save();
          }}
        />
        <Text style={styles.offline}>{td('record.offlineNote')}</Text>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingBottom: spacing.xxl,
    gap: spacing.xxl,
  },
  staticContent: {
    flex: 1,
  },
  scrollBody: {
    paddingBottom: spacing.xl,
  },
  body: {
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.xs,
    gap: spacing.xxl,
  },
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  message: {
    fontFamily: fonts.regular,
    fontSize: 16,
    lineHeight: 24,
    color: colors.textBody,
  },
  question: {
    fontFamily: fonts.extrabold,
    fontSize: 22,
    lineHeight: 30,
    color: colors.text,
  },
  options: {
    gap: 10,
  },
  optionsRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  optionsRowCompact: {
    gap: spacing.xs,
  },
  numberOption: {
    height: 72,
    minWidth: 0,
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
    borderRadius: radii.xl,
    borderWidth: 2,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  faceOption: {
    height: 72,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.xl,
    borderWidth: 2,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  optionSelected: {
    borderColor: colors.primaryDark,
    backgroundColor: colors.primary,
  },
  number: {
    fontFamily: fonts.extrabold,
    fontSize: 26,
    lineHeight: 32,
    color: colors.text,
  },
  numberCompact: {
    fontSize: 17,
    lineHeight: 22,
  },
  numberCheck: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 2,
    alignItems: 'center',
  },
  numberCheckCompact: {
    bottom: 4,
  },
  faceNumber: {
    width: 22,
    textAlign: 'center',
    fontFamily: fonts.extrabold,
    fontSize: 18,
    lineHeight: 24,
    color: colors.textMuted,
  },
  faceText: {
    minWidth: 0,
    flex: 1,
    fontFamily: fonts.bold,
    fontSize: 18,
    lineHeight: 24,
    color: colors.text,
  },
  anchors: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: -spacing.md,
  },
  anchorsCompact: {
    gap: spacing.xs,
  },
  anchorCell: {
    minWidth: 0,
    flex: 1,
    alignItems: 'center',
  },
  anchorLabel: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    lineHeight: 18,
    textAlign: 'center',
    color: colors.textBody,
  },
  anchorLabelCompact: {
    fontSize: 10,
    lineHeight: 13,
  },
  faceCheck: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  faceCheckIdle: {
    borderWidth: 2,
    borderColor: colors.border,
  },
  faceCheckSelected: {
    backgroundColor: colors.white,
  },
  selectedText: {
    color: colors.white,
  },
  footer: {
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    gap: spacing.sm,
  },
  error: {
    fontFamily: fonts.semibold,
    fontSize: 14,
    lineHeight: 20,
    color: '#9B1C1C',
  },
  offline: {
    fontFamily: fonts.regular,
    fontSize: 13,
    lineHeight: 18,
    textAlign: 'center',
    color: colors.textMuted,
  },
  pressed: {
    opacity: 0.75,
  },
});
