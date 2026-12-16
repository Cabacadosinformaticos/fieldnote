// Compact sticky recorder bar shown while a conversation is recording, paused, or stopping.

import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import { Animated, Pressable, StyleSheet, Text, View } from 'react-native';

import { formatMarkOffset } from '@/diary/conversation';
import { tt } from '@/i18n/tt';
import { colors, fonts, spacing } from '@/theme';

export type RecorderBarPhase = 'recording' | 'paused' | 'stopping';

type RecorderBarProps = {
  phase: RecorderBarPhase;
  elapsedMs: number;
  onPause: () => void;
  onResume: () => void;
  onFinish: () => void;
};

/** Sticky 72 px bar with the recording state, big monospace timer, and 52 px round controls. */
export function RecorderBar({
  phase,
  elapsedMs,
  onPause,
  onResume,
  onFinish,
}: RecorderBarProps) {
  const [pulse] = useState(() => new Animated.Value(1));
  const isRecording = phase === 'recording';
  const isPaused = phase === 'paused';

  // Thin pulse on the red dot while recording; stops and resets when paused or unmounted.
  useEffect(() => {
    if (!isRecording) {
      pulse.stopAnimation();
      pulse.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 0.25,
          duration: 650,
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 1,
          duration: 650,
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => {
      loop.stop();
      pulse.setValue(1);
    };
  }, [isRecording, pulse]);

  const statusLabel = isRecording
    ? tt('conversation.recording')
    : isPaused
      ? tt('conversation.paused')
      : tt('conversation.finishing');
  const elapsedText = formatMarkOffset(elapsedMs);

  return (
    <View style={styles.bar}>
      <View style={styles.left}>
        <View style={styles.statusRow}>
          <Animated.View
            style={[
              styles.dot,
              isRecording
                ? styles.dotRecording
                : isPaused
                  ? styles.dotPaused
                  : styles.dotFinishing,
              isRecording ? { opacity: pulse } : null,
            ]}
          />
          <Text style={styles.statusLabel}>{statusLabel}</Text>
        </View>
        <Text accessibilityLabel={elapsedText} style={styles.timer}>
          {elapsedText}
        </Text>
      </View>

      <View style={styles.controls}>
        <Pressable
          accessibilityLabel={
            isPaused ? tt('conversation.resume') : tt('conversation.pause')
          }
          accessibilityRole="button"
          disabled={phase === 'stopping'}
          onPress={isPaused ? onResume : onPause}
          style={({ pressed }) => [
            styles.circleButton,
            styles.secondaryButton,
            phase === 'stopping' && styles.disabled,
            pressed && styles.pressed,
          ]}
        >
          <Ionicons
            name={isPaused ? 'play' : 'pause'}
            size={22}
            color={colors.text}
          />
        </Pressable>
        <Pressable
          accessibilityLabel={tt('conversation.finish')}
          accessibilityRole="button"
          disabled={phase === 'stopping'}
          onPress={onFinish}
          style={({ pressed }) => [
            styles.circleButton,
            styles.finishButton,
            phase === 'stopping' && styles.disabled,
            pressed && styles.pressed,
          ]}
        >
          <Ionicons name="square" size={17} color={colors.white} />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    height: 72,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.xl,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.divider,
  },
  left: {
    flex: 1,
    justifyContent: 'center',
    gap: 2,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  dotRecording: {
    backgroundColor: '#D92D20',
  },
  dotPaused: {
    backgroundColor: colors.accent,
  },
  dotFinishing: {
    backgroundColor: colors.primary,
  },
  statusLabel: {
    fontFamily: fonts.bold,
    fontSize: 12,
    lineHeight: 16,
    color: colors.textMuted,
  },
  timer: {
    fontFamily: fonts.mono,
    fontSize: 36,
    lineHeight: 38,
    color: colors.text,
  },
  controls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  circleButton: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryButton: {
    backgroundColor: colors.surface,
    borderWidth: 1.5,
    borderColor: colors.border,
  },
  finishButton: {
    backgroundColor: '#9B1C1C',
  },
  disabled: {
    opacity: 0.5,
  },
  pressed: {
    opacity: 0.78,
  },
});
