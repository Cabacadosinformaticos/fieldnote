// Palette, stroke width selector, undo, and confirmed clear controls for the drawing screen.
import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { ConfirmSheet } from '@/components/account/ConfirmSheet';
import { ta } from '@/i18n/ta';
import { td } from '@/i18n/td';
import { colors, fonts, radii, spacing } from '@/theme';

export const DRAWING_COLORS = [
  { value: '#111111', name: 'black' },
  { value: '#D62828', name: 'red' },
  { value: '#246BCE', name: 'blue' },
  { value: '#1B8E5A', name: 'green' },
  { value: '#EF7D00', name: 'orange' },
  { value: '#FFFFFF', name: 'white' },
] as const;

// Widths are fractions of the canvas width so lines look the same across screen sizes.
export const DRAWING_WIDTHS = [
  { value: 0.006, name: 'thin' },
  { value: 0.012, name: 'medium' },
  { value: 0.024, name: 'thick' },
] as const;

type DrawingToolbarProps = {
  color: string;
  width: number;
  canUndo: boolean;
  onColorChange: (color: string) => void;
  onWidthChange: (width: number) => void;
  onUndo: () => void;
  onClear: () => void;
};

/** Toolbar below the drawing canvas; clearing asks for confirmation via ConfirmSheet. */
export function DrawingToolbar({
  color,
  width,
  canUndo,
  onColorChange,
  onWidthChange,
  onUndo,
  onClear,
}: DrawingToolbarProps) {
  const [confirmClear, setConfirmClear] = useState(false);

  return (
    <View style={styles.toolbar}>
      <View style={styles.section}>
        <Text style={styles.label}>{td('record.drawing.colors')}</Text>
        <View style={styles.row}>
          {DRAWING_COLORS.map((item) => {
            const selected = color === item.value;
            return (
              <Pressable
                key={item.name}
                accessibilityLabel={td(`record.drawing.color.${item.name}`)}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                onPress={() => onColorChange(item.value)}
                style={({ pressed }) => [
                  styles.swatch,
                  { backgroundColor: item.value },
                  selected && styles.swatchSelected,
                  item.name === 'white' && styles.whiteSwatch, // White swatch needs an outline against the light surface.
                  pressed && styles.pressed,
                ]}
              >
                {selected ? (
                  <Text style={item.name === 'white' ? styles.darkCheck : styles.check}>
                    ✓
                  </Text>
                ) : null}
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={styles.section}>
        <Text style={styles.label}>{td('record.drawing.width')}</Text>
        <View style={styles.row}>
          {DRAWING_WIDTHS.map((item) => {
            const selected = width === item.value;
            return (
              <Pressable
                key={item.name}
                accessibilityLabel={td(`record.drawing.width.${item.name}`)}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                onPress={() => onWidthChange(item.value)}
                style={({ pressed }) => [
                  styles.widthButton,
                  selected && styles.actionSelected,
                  pressed && styles.pressed,
                ]}
              >
                <View
                  style={[
                    styles.widthMark,
                    // 500 turns normalized fractions (0.006..0.024) into visible bar heights in dp.
                    { height: 2 + item.value * 500 }
                  ]}
                />
                <Text style={[styles.widthLabel, selected && styles.selectedText]}>
                  {td(`record.drawing.width.${item.name}`)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: !canUndo }}
          disabled={!canUndo}
          onPress={onUndo}
          style={({ pressed }) => [
            styles.action,
            !canUndo && styles.disabled,
            pressed && styles.pressed,
          ]}
        >
          <Ionicons name="arrow-undo-outline" size={18} color={colors.text} />
          <Text style={styles.actionLabel}>{td('record.drawing.undo')}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => setConfirmClear(true)}
          style={({ pressed }) => [styles.action, pressed && styles.pressed]}
        >
          <Ionicons name="trash-outline" size={18} color={colors.text} />
          <Text style={styles.actionLabel}>{td('record.drawing.clear')}</Text>
        </Pressable>
      </View>

      <ConfirmSheet
        body={td('record.drawing.clearConfirmBody')}
        cancelLabel={ta('common.cancel')}
        confirmLabel={td('record.drawing.clearConfirm')}
        onCancel={() => setConfirmClear(false)}
        onConfirm={() => {
          onClear();
          setConfirmClear(false);
        }}
        title={td('record.drawing.clearConfirmTitle')}
        tone="danger"
        visible={confirmClear}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  toolbar: {
    gap: spacing.sm,
  },
  section: {
    gap: spacing.xs,
  },
  label: {
    fontFamily: fonts.bold,
    fontSize: 13,
    lineHeight: 18,
    color: colors.textMuted,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.sm,
  },
  swatch: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 22,
  },
  swatchSelected: {
    borderWidth: 3,
    borderColor: colors.primaryDark,
  },
  whiteSwatch: {
    borderWidth: 1,
    borderColor: colors.textMuted,
  },
  check: {
    fontFamily: fonts.extrabold,
    fontSize: 19,
    lineHeight: 24,
    color: colors.white,
  },
  darkCheck: {
    fontFamily: fonts.extrabold,
    fontSize: 19,
    lineHeight: 24,
    color: colors.text,
  },
  widthButton: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    borderWidth: 1,
    borderColor: colors.divider,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
  },
  actionSelected: {
    borderColor: colors.primaryDark,
    backgroundColor: colors.primarySoft,
  },
  widthMark: {
    width: 18,
    borderRadius: 4,
    backgroundColor: colors.text,
  },
  widthLabel: {
    fontFamily: fonts.bold,
    fontSize: 13,
    lineHeight: 18,
    color: colors.textBody,
  },
  selectedText: {
    color: colors.primaryDark,
  },
  actions: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  action: {
    minHeight: 48,
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    borderWidth: 1,
    borderColor: colors.divider,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
  },
  actionLabel: {
    fontFamily: fonts.bold,
    fontSize: 14,
    lineHeight: 19,
    color: colors.text,
  },
  disabled: {
    opacity: 0.45,
  },
  pressed: {
    opacity: 0.75,
  },
});
