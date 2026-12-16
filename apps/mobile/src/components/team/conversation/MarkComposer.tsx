// Docked mark composer: typing-start chip, auto-growing multiline input, and round send button.

import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputContentSizeChangeEvent,
} from 'react-native';

import { formatMarkOffset } from '@/diary/conversation';
import { tt } from '@/i18n/tt';
import { colors, fonts, radii, spacing } from '@/theme';

const MIN_INPUT_HEIGHT = 46;
// Three lines of 21 px text plus vertical padding.
const MAX_INPUT_HEIGHT = 92;

type MarkComposerProps = {
  value: string;
  onChangeText: (next: string) => void;
  onSubmit: () => void;
  enabled: boolean;
  /** Recording offset when typing started, or null when the draft is empty. */
  markAtMs: number | null;
  bottomInset: number;
};

/** Docked composer used while recording/paused (enabled) and in idle (disabled hint). */
export function MarkComposer({
  value,
  onChangeText,
  onSubmit,
  enabled,
  markAtMs,
  bottomInset,
}: MarkComposerProps) {
  const [inputHeight, setInputHeight] = useState(MIN_INPUT_HEIGHT);
  const hasText = value.trim().length > 0;
  const canSubmit = enabled && hasText;
  const visibleInputHeight = value.length === 0 ? MIN_INPUT_HEIGHT : inputHeight;

  const handleChangeText = (next: string) => {
    if (next.length === 0) {
      setInputHeight(MIN_INPUT_HEIGHT);
    }
    onChangeText(next);
  };

  const handleContentSizeChange = (event: TextInputContentSizeChangeEvent) => {
    const contentHeight = Math.ceil(event.nativeEvent.contentSize.height) + 20;
    setInputHeight(
      Math.min(MAX_INPUT_HEIGHT, Math.max(MIN_INPUT_HEIGHT, contentHeight)),
    );
  };

  return (
    <View
      style={[
        styles.container,
        { paddingBottom: Math.max(bottomInset, spacing.md) },
      ]}
    >
      <View style={styles.metaRow}>
        {!enabled ? (
          <Text style={styles.disabledHint}>
            {tt('conversation.composerDisabled')}
          </Text>
        ) : hasText && markAtMs !== null ? (
          <View style={styles.chip}>
            <Ionicons
              name="time-outline"
              size={13}
              color={colors.primaryDark}
            />
            <Text style={styles.chipText}>
              {tt('conversation.markAt', {
                time: formatMarkOffset(markAtMs),
              })}
            </Text>
          </View>
        ) : null}
      </View>

      <View style={styles.inputRow}>
        <TextInput
          accessibilityLabel={tt('conversation.markPlaceholder')}
          editable={enabled}
          maxLength={2000}
          multiline
          onChangeText={handleChangeText}
          onContentSizeChange={handleContentSizeChange}
          onSubmitEditing={onSubmit}
          placeholder={tt('conversation.markPlaceholder')}
          placeholderTextColor={colors.textMuted}
          returnKeyType="send"
          style={[
            styles.input,
            { height: visibleInputHeight },
            !enabled && styles.inputDisabled,
          ]}
          submitBehavior="submit"
          value={value}
        />
        <Pressable
          accessibilityLabel={tt('conversation.addMarkLabel')}
          accessibilityRole="button"
          accessibilityState={{ disabled: !canSubmit }}
          disabled={!canSubmit}
          onPress={onSubmit}
          style={({ pressed }) => [
            styles.sendButton,
            !canSubmit && styles.sendButtonDisabled,
            pressed && canSubmit && styles.pressed,
          ]}
        >
          <Ionicons
            name="arrow-up"
            size={22}
            color={canSubmit ? colors.white : colors.disabledText}
          />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: 6,
    paddingTop: spacing.sm,
    paddingHorizontal: spacing.xl,
    backgroundColor: colors.background,
    borderTopWidth: 1,
    borderTopColor: colors.divider,
  },
  metaRow: {
    minHeight: 24,
    flexDirection: 'row',
    alignItems: 'center',
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderRadius: radii.pill,
    paddingHorizontal: 10,
    paddingVertical: 3,
    backgroundColor: colors.primarySoft,
  },
  chipText: {
    fontFamily: fonts.bold,
    fontSize: 12,
    lineHeight: 16,
    color: colors.primaryDark,
  },
  disabledHint: {
    fontFamily: fonts.medium,
    fontSize: 12,
    lineHeight: 16,
    color: colors.textMuted,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: spacing.sm,
  },
  input: {
    flex: 1,
    borderRadius: radii.xl,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.md + 2,
    paddingVertical: 10,
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 21,
    color: colors.text,
    textAlignVertical: 'top',
  },
  inputDisabled: {
    backgroundColor: colors.disabledBackground,
    color: colors.textMuted,
  },
  sendButton: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primary,
  },
  sendButtonDisabled: {
    backgroundColor: colors.disabledBackground,
  },
  pressed: {
    opacity: 0.78,
  },
});
