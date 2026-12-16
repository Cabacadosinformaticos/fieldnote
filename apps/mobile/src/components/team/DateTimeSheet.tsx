// JS-only bottom sheet for a diary note's date and time: quick day chips, a month calendar
// grid (weeks start on Monday), and hour/minute steppers with press-and-hold repeat.

import { Ionicons } from '@expo/vector-icons';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { tt } from '@/i18n/tt';
import { colors, fonts, radii, spacing } from '@/theme';

const MONTHS_LONG = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
];

// Week starts on Monday to match European calendars.
const WEEKDAYS = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];

type DateTimeParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
};

type DateTimeSheetProps = {
  visible: boolean;
  valueIso: string;
  onClose: () => void;
  onConfirm: (iso: string) => void;
};

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function partsFromDate(date: Date): DateTimeParts {
  return {
    year: date.getFullYear(),
    month: date.getMonth(),
    day: date.getDate(),
    hour: date.getHours(),
    minute: date.getMinutes(),
  };
}

function partsFromIso(iso: string): DateTimeParts {
  const date = new Date(iso);
  return partsFromDate(Number.isNaN(date.getTime()) ? new Date() : date);
}

function toLocalDate(parts: DateTimeParts): Date {
  return new Date(
    parts.year,
    parts.month,
    parts.day,
    parts.hour,
    parts.minute,
    0,
    0,
  );
}

// Compares local calendar days in UTC so daylight-saving shifts cannot skew the chip match.
function localDayDiff(target: DateTimeParts, now: Date): number {
  const targetUtc = Date.UTC(target.year, target.month, target.day);
  const nowUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((targetUtc - nowUtc) / 86_400_000);
}

type StepperProps = {
  label: string;
  value: number;
  decrementLabel: string;
  incrementLabel: string;
  onStep: (delta: number) => void;
};

/** One numeric time wheel step with single taps and press-and-hold auto-repeat. */
function TimeStepper({
  label,
  value,
  decrementLabel,
  incrementLabel,
  onStep,
}: StepperProps) {
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const didRepeatRef = useRef(false);

  const stopRepeat = () => {
    if (timeoutRef.current !== null) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    if (intervalRef.current !== null) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
  };

  // Release any pending hold-repeat timers when the sheet unmounts.
  useEffect(
    () => () => {
      if (timeoutRef.current !== null) {
        clearTimeout(timeoutRef.current);
      }
      if (intervalRef.current !== null) {
        clearInterval(intervalRef.current);
      }
    },
    [],
  );

  const startRepeat = (delta: number) => {
    stopRepeat();
    didRepeatRef.current = false;
    timeoutRef.current = setTimeout(() => {
      didRepeatRef.current = true;
      onStep(delta);
      intervalRef.current = setInterval(() => {
        onStep(delta);
      }, 80);
    }, 420);
  };

  // A press-and-hold already stepped during the repeat; skip the release tap so it does not add one more.
  const handleTap = (delta: number) => {
    stopRepeat();
    if (didRepeatRef.current) {
      didRepeatRef.current = false;
      return;
    }
    onStep(delta);
  };

  return (
    <View style={styles.stepper}>
      <Text style={styles.stepperLabel}>{label}</Text>
      <View style={styles.stepperRow}>
        <Pressable
          accessibilityLabel={decrementLabel}
          accessibilityRole="button"
          onPress={() => handleTap(-1)}
          onPressIn={() => startRepeat(-1)}
          onPressOut={stopRepeat}
          style={({ pressed }) => [styles.stepButton, pressed && styles.pressed]}
        >
          <Ionicons name="remove" size={20} color={colors.primaryDark} />
        </Pressable>
        <Text style={styles.stepperValue}>{pad2(value)}</Text>
        <Pressable
          accessibilityLabel={incrementLabel}
          accessibilityRole="button"
          onPress={() => handleTap(1)}
          onPressIn={() => startRepeat(1)}
          onPressOut={stopRepeat}
          style={({ pressed }) => [styles.stepButton, pressed && styles.pressed]}
        >
          <Ionicons name="add" size={20} color={colors.primaryDark} />
        </Pressable>
      </View>
    </View>
  );
}

function wrapTimePart(value: number, max: number): number {
  return ((value % (max + 1)) + (max + 1)) % (max + 1);
}

/** Bottom sheet that edits a note's date/time without any native picker dependency. */
export function DateTimeSheet({ visible, valueIso, onClose, onConfirm }: DateTimeSheetProps) {
  return (
    <Modal
      animationType="slide"
      onRequestClose={onClose}
      statusBarTranslucent
      transparent
      visible={visible}
    >
      {/* Mounting the body only while open re-seeds the draft, so Cancelar discards pending edits. */}
      {visible ? (
        <DateTimeSheetBody onClose={onClose} onConfirm={onConfirm} valueIso={valueIso} />
      ) : null}
    </Modal>
  );
}

type DateTimeSheetBodyProps = {
  valueIso: string;
  onClose: () => void;
  onConfirm: (iso: string) => void;
};

function DateTimeSheetBody({ valueIso, onClose, onConfirm }: DateTimeSheetBodyProps) {
  const insets = useSafeAreaInsets();
  const [now, setNow] = useState(() => new Date());
  const [parts, setParts] = useState<DateTimeParts>(() => partsFromIso(valueIso));
  const [viewMonth, setViewMonth] = useState(() => {
    const initial = partsFromIso(valueIso);
    return { year: initial.year, month: initial.month };
  });

  const selectedDate = toLocalDate(parts);
  const isFuture = selectedDate.getTime() > now.getTime();
  const dayDiff = localDayDiff(parts, now);

  const monthCells = useMemo(() => {
    const firstWeekday = (new Date(viewMonth.year, viewMonth.month, 1).getDay() + 6) % 7;
    const daysInMonth = new Date(viewMonth.year, viewMonth.month + 1, 0).getDate();
    const cells: (number | null)[] = [];
    for (let index = 0; index < firstWeekday; index += 1) {
      cells.push(null);
    }
    for (let day = 1; day <= daysInMonth; day += 1) {
      cells.push(day);
    }
    while (cells.length % 7 !== 0) {
      cells.push(null);
    }
    return cells;
  }, [viewMonth.month, viewMonth.year]);

  const setDatePart = (date: Date) => {
    const next = partsFromDate(date);
    setParts((prev) => ({
      ...prev,
      year: next.year,
      month: next.month,
      day: next.day,
    }));
    setViewMonth({ year: next.year, month: next.month });
  };

  const shiftDays = (offsetDays: number) => {
    const today = new Date();
    setNow(today);
    setDatePart(new Date(today.getFullYear(), today.getMonth(), today.getDate() + offsetDays));
  };

  const applyNow = () => {
    const current = new Date();
    setNow(current);
    setParts(partsFromDate(current));
    setViewMonth({ year: current.getFullYear(), month: current.getMonth() });
  };

  const shiftMonth = (delta: number) => {
    setViewMonth((prev) => {
      const shifted = new Date(prev.year, prev.month + delta, 1);
      return { year: shifted.getFullYear(), month: shifted.getMonth() };
    });
  };

  const quickChips: { key: string; label: string; active: boolean; onPress: () => void }[] = [
    {
      key: 'now',
      label: tt('note.dateTimeQuickNow'),
      active: false,
      onPress: applyNow,
    },
    {
      key: 'today',
      label: tt('note.dateTimeQuickToday'),
      active: dayDiff === 0,
      onPress: () => shiftDays(0),
    },
    {
      key: 'yesterday',
      label: tt('note.dateTimeQuickYesterday'),
      active: dayDiff === -1,
      onPress: () => shiftDays(-1),
    },
    {
      key: 'dayBefore',
      label: tt('note.dateTimeQuickDayBefore'),
      active: dayDiff === -2,
      onPress: () => shiftDays(-2),
    },
  ];

  return (
    <View style={styles.overlay}>
      <Pressable
        accessibilityLabel={tt('note.cancel')}
        accessibilityRole="button"
        onPress={onClose}
        style={StyleSheet.absoluteFill}
      />
      <View
        accessibilityViewIsModal
        style={[styles.sheet, { paddingBottom: Math.max(insets.bottom, spacing.lg) }]}
      >
        <View style={styles.handle} />
        <Text style={styles.title}>{tt('note.dateTimeSheetTitle')}</Text>

        <ScrollView
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.chipRow}>
            {quickChips.map((chip) => (
              <Pressable
                key={chip.key}
                accessibilityRole="button"
                accessibilityState={{ selected: chip.active }}
                onPress={chip.onPress}
                style={({ pressed }) => [
                  styles.quickChip,
                  chip.active && styles.quickChipActive,
                  pressed && styles.pressed,
                ]}
              >
                <Text
                  style={[
                    styles.quickChipLabel,
                    chip.active && styles.quickChipLabelActive,
                  ]}
                >
                  {chip.label}
                </Text>
              </Pressable>
            ))}
          </View>

          <View style={styles.calendar}>
            <View style={styles.monthHeader}>
              <Pressable
                accessibilityLabel={tt('note.dateTimePrevMonth')}
                accessibilityRole="button"
                hitSlop={6}
                onPress={() => shiftMonth(-1)}
                style={({ pressed }) => [styles.monthNav, pressed && styles.pressed]}
              >
                <Ionicons name="chevron-back" size={20} color={colors.text} />
              </Pressable>
              <Text style={styles.monthLabel}>
                {`${MONTHS_LONG[viewMonth.month]} de ${viewMonth.year}`}
              </Text>
              <Pressable
                accessibilityLabel={tt('note.dateTimeNextMonth')}
                accessibilityRole="button"
                hitSlop={6}
                onPress={() => shiftMonth(1)}
                style={({ pressed }) => [styles.monthNav, pressed && styles.pressed]}
              >
                <Ionicons name="chevron-forward" size={20} color={colors.text} />
              </Pressable>
            </View>

            <View style={styles.weekdayRow}>
              {WEEKDAYS.map((weekday) => (
                <Text key={weekday} style={styles.weekdayLabel}>
                  {weekday}
                </Text>
              ))}
            </View>

            <View style={styles.dayGrid}>
              {monthCells.map((day, index) => {
                if (day === null) {
                  return <View key={`blank-${index}`} style={styles.dayCell} />;
                }
                const isSelected =
                  parts.year === viewMonth.year &&
                  parts.month === viewMonth.month &&
                  parts.day === day;
                const isToday =
                  now.getFullYear() === viewMonth.year &&
                  now.getMonth() === viewMonth.month &&
                  now.getDate() === day;
                return (
                  <View key={`day-${day}`} style={styles.dayCell}>
                    <Pressable
                      accessibilityLabel={String(day)}
                      accessibilityRole="button"
                      accessibilityState={{ selected: isSelected }}
                      onPress={() =>
                        setParts((prev) => ({
                          ...prev,
                          year: viewMonth.year,
                          month: viewMonth.month,
                          day,
                        }))
                      }
                      style={({ pressed }) => [
                        styles.dayButton,
                        isToday && !isSelected && styles.dayButtonToday,
                        isSelected && styles.dayButtonSelected,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text
                        style={[
                          styles.dayLabel,
                          isToday && !isSelected && styles.dayLabelToday,
                          isSelected && styles.dayLabelSelected,
                        ]}
                      >
                        {day}
                      </Text>
                    </Pressable>
                  </View>
                );
              })}
            </View>
          </View>

          <View style={styles.timeRow}>
            <TimeStepper
              decrementLabel={tt('note.dateTimeHourDown')}
              incrementLabel={tt('note.dateTimeHourUp')}
              label={tt('note.dateTimeHour')}
              onStep={(delta) =>
                setParts((prev) => ({
                  ...prev,
                  hour: wrapTimePart(prev.hour + delta, 23),
                }))
              }
              value={parts.hour}
            />
            <View style={styles.timeSeparator}>
              <Text style={styles.timeSeparatorText}>:</Text>
            </View>
            <TimeStepper
              decrementLabel={tt('note.dateTimeMinuteDown')}
              incrementLabel={tt('note.dateTimeMinuteUp')}
              label={tt('note.dateTimeMinute')}
              onStep={(delta) =>
                setParts((prev) => ({
                  ...prev,
                  minute: wrapTimePart(prev.minute + delta, 59),
                }))
              }
              value={parts.minute}
            />
          </View>

          {isFuture ? (
            <View style={styles.futureWarning}>
              <Ionicons name="warning-outline" size={16} color="#8A5300" />
              <Text style={styles.futureWarningText}>
                {tt('note.dateTimeFutureWarning')}
              </Text>
            </View>
          ) : null}
        </ScrollView>

        <View style={styles.footer}>
          <Pressable
            accessibilityRole="button"
            onPress={onClose}
            style={({ pressed }) => [styles.cancelButton, pressed && styles.pressed]}
          >
            <Text style={styles.cancelLabel}>{tt('note.cancel')}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              onConfirm(selectedDate.toISOString());
            }}
            style={({ pressed }) => [styles.confirmButton, pressed && styles.pressed]}
          >
            <Text style={styles.confirmLabel}>{tt('note.dateTimeConfirm')}</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: colors.overlay,
  },
  sheet: {
    maxHeight: '92%',
    borderTopLeftRadius: radii.hero,
    borderTopRightRadius: radii.hero,
    paddingTop: spacing.sm,
    paddingHorizontal: spacing.xl,
    backgroundColor: colors.surface,
    shadowColor: colors.text,
    shadowOffset: { width: 0, height: -8 },
    shadowOpacity: 0.16,
    shadowRadius: 24,
    elevation: 12,
  },
  handle: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
    marginBottom: spacing.md,
    backgroundColor: colors.border,
  },
  title: {
    fontFamily: fonts.extrabold,
    fontSize: 19,
    lineHeight: 25,
    color: colors.text,
  },
  body: {
    paddingTop: spacing.md,
    paddingBottom: spacing.md,
    gap: spacing.lg,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  quickChip: {
    minHeight: 36,
    justifyContent: 'center',
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: spacing.md,
    backgroundColor: colors.surface,
  },
  quickChipActive: {
    borderColor: colors.primary,
    backgroundColor: colors.primarySoft,
  },
  quickChipLabel: {
    fontFamily: fonts.bold,
    fontSize: 13,
    lineHeight: 18,
    color: colors.text,
  },
  quickChipLabelActive: {
    color: colors.primaryDark,
  },
  calendar: {
    gap: spacing.xs,
  },
  monthHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.xs,
  },
  monthNav: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.background,
  },
  monthLabel: {
    fontFamily: fonts.bold,
    fontSize: 15,
    lineHeight: 20,
    color: colors.text,
  },
  weekdayRow: {
    flexDirection: 'row',
  },
  weekdayLabel: {
    flex: 1,
    textAlign: 'center',
    fontFamily: fonts.semibold,
    fontSize: 11,
    lineHeight: 16,
    color: colors.textMuted,
  },
  dayGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  dayCell: {
    width: '14.2857%',
    height: 42,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayButtonToday: {
    borderWidth: 1.5,
    borderColor: colors.primary,
  },
  dayButtonSelected: {
    backgroundColor: colors.primary,
  },
  dayLabel: {
    fontFamily: fonts.semibold,
    fontSize: 14,
    lineHeight: 19,
    color: colors.text,
  },
  dayLabelToday: {
    color: colors.primaryDark,
    fontFamily: fonts.bold,
  },
  dayLabelSelected: {
    color: colors.white,
    fontFamily: fonts.extrabold,
  },
  timeRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'center',
    gap: spacing.sm,
    borderRadius: radii.xl,
    borderWidth: 1,
    borderColor: colors.divider,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md,
    backgroundColor: colors.background,
  },
  timeSeparator: {
    paddingBottom: 8,
  },
  timeSeparatorText: {
    fontFamily: fonts.mono,
    fontSize: 22,
    lineHeight: 28,
    color: colors.textMuted,
  },
  stepper: {
    alignItems: 'center',
    gap: spacing.xs,
    flex: 1,
  },
  stepperLabel: {
    fontFamily: fonts.semibold,
    fontSize: 12,
    lineHeight: 16,
    color: colors.textMuted,
  },
  stepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
  },
  stepButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  stepperValue: {
    minWidth: 38,
    textAlign: 'center',
    fontFamily: fonts.mono,
    fontSize: 22,
    lineHeight: 28,
    color: colors.text,
  },
  futureWarning: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.xs,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: '#FFF3DC',
  },
  futureWarningText: {
    flex: 1,
    fontFamily: fonts.semibold,
    fontSize: 12,
    lineHeight: 17,
    color: '#8A5300',
  },
  footer: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingTop: spacing.sm,
  },
  cancelButton: {
    flex: 1,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.xl,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  cancelLabel: {
    fontFamily: fonts.bold,
    fontSize: 15,
    lineHeight: 20,
    color: colors.text,
  },
  confirmButton: {
    flex: 1,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.xl,
    backgroundColor: colors.primary,
  },
  confirmLabel: {
    fontFamily: fonts.extrabold,
    fontSize: 15,
    lineHeight: 20,
    color: colors.white,
  },
  pressed: {
    opacity: 0.78,
  },
});
