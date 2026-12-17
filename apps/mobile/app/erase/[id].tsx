// Study erasure confirmation screen ("/erase/[id]"): explains the 7-day grace window,
// requires typing APAGAR, requests server erasure, and wipes local queued data.
import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ScrollViewInstance,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { deviceClient } from '@/api/client';
import { apiErrorMessage, networkErrorMessage } from '@/api/errors';
import { Screen } from '@/components/Screen';
import { BackLink } from '@/components/more/BackLink';
import { Bullets } from '@/components/more/Bullets';
import { formatDate } from '@/components/join/format';
import { useKeyboardHeight } from '@/components/team/useKeyboardHeight';
import { tm } from '@/i18n/tm';
import { clearStudyQueue, setErasureDue } from '@/state/actions';
import {
  getDeviceToken,
  getParticipation,
  saveParticipation,
} from '@/state/participations';
import { colors, fonts, radii, spacing } from '@/theme';

// Estimates the grace-period deadline shown in the UI (7 days from now) before the server returns the exact timestamp.
function dueDate(): Date {
  return new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
}

// Formats local HH:MM for the preview deadline string.
function dueTime(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(
    date.getMinutes(),
  ).padStart(2, '0')}`;
}

// Confirmation screen for scheduling GDPR-style study erasure.
export default function EraseStudyScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const keyboardHeight = useKeyboardHeight();
  const footerBottom = Math.max(spacing.lg, insets.bottom + spacing.md);
  const scrollRef = useRef<ScrollViewInstance>(null);
  const [title, setTitle] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState('');
  const [inputFocused, setInputFocused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // tem de escrever mesmo APAGAR para evitar toques sem querer
  const ready = confirmation.trim().toUpperCase() === 'APAGAR';

  // Keep the confirmation field above the keyboard once it opens.
  useEffect(() => {
    if (!inputFocused || keyboardHeight <= 0) {
      return;
    }
    const timer = setTimeout(() => {
      scrollRef.current?.scrollToEnd({ animated: true });
    }, 80);
    return () => clearTimeout(timer);
  }, [inputFocused, keyboardHeight]);

  // Loads study title from cache first so the header renders immediately, then refreshes from the API if online.
  useEffect(() => {
    let active = true;

    const load = async () => {
      if (!id) {
        return;
      }

      const cached = await getParticipation(id).catch(() => null);
      if (active && cached) {
        setTitle(cached.title);
      }

      const token = await getDeviceToken(id).catch(() => null);
      if (!token) {
        return;
      }

      try {
        const { data } = await deviceClient(token).GET(
          '/api/v1/participation/me',
        );
        if (active && data) {
          setTitle(data.study.title);
        }
      } catch {
        // The cached title is enough when the phone is offline.
      }
    };

    void load();

    return () => {
      active = false;
    };
  }, [id]);

  // Submits the erasure request, persists the updated status + due date, and clears the study's local queue.
  const confirm = async () => {
    if (!id || !ready || busy) {
      return;
    }

    const token = await getDeviceToken(id).catch(() => null);
    if (!token) {
      setError(tm('erase.error'));
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const { data, error: apiError } = await deviceClient(token).POST(
        '/api/v1/participation/me/erasure',
        { body: { confirmation: 'APAGAR' } },
      );
      if (!data) {
        setError(apiErrorMessage(apiError));
        return;
      }

      await saveParticipation({
        studyId: data.study.id,
        title: data.study.title,
        status: data.status,
        alias: data.alias,
        startsOn: data.study.starts_on,
        endsOn: data.study.ends_on,
        timezone: data.study.timezone,
      }).catch(() => undefined);
      // Store the due date first: if the queue wipe fails now, the scheduled purge retries it.
      await setErasureDue(data.study.id, data.erasure_due_at).catch(
        () => undefined,
      );

      try {
        await clearStudyQueue(data.study.id);
      } catch {
        setError(tm('erase.error'));
        return;
      }

      router.replace({
        pathname: '/erase/scheduled',
        params: {
          scope: 'study',
          studyId: data.study.id,
          study: data.study.title,
          due: data.erasure_due_at ?? '',
          requested: data.erasure_requested_at ?? '',
        },
      });
    } catch {
      setError(networkErrorMessage());
    } finally {
      setBusy(false);
    }
  };

  const due = dueDate();

  return (
    <Screen contentStyle={styles.staticContent} edges={['top']} scroll={false}>
      <StatusBar style="dark" />

      <ScrollView
        ref={scrollRef}
        contentContainerStyle={[
          styles.content,
          { paddingBottom: spacing.xl + keyboardHeight },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        style={styles.scroll}
      >
        <View style={styles.header}>
          <BackLink label={tm('common.back')} onPress={() => router.back()} />
          <Text style={styles.title}>{tm('erase.title')}</Text>
          <Text style={styles.study}>
            {tm('erase.study', { study: title ?? '' })}
          </Text>
        </View>

        <View style={styles.card}>
          <View style={styles.block}>
            <Text style={styles.blockTitle}>{tm('erase.nowTitle')}</Text>
            <Bullets
              items={[
                tm('erase.nowB1'),
                tm('erase.nowB2'),
                tm('erase.nowB3'),
                tm('erase.nowB4'),
                tm('erase.nowB5'),
              ]}
            />
          </View>
          <View style={styles.block}>
            <Text style={styles.blockTitle}>
              {tm('erase.whenTitleAt', {
                date: formatDate(due.toISOString()),
                time: dueTime(due),
              })}
            </Text>
            <Bullets
              items={[tm('erase.whenB1'), tm('erase.whenB2')]}
            />
          </View>
        </View>

        {error ? <Text style={styles.error}>{error}</Text> : null}

        <View style={[styles.footer, { paddingBottom: footerBottom }]}>
          <View style={styles.confirmBlock}>
            <Text style={styles.confirmLabel}>{tm('erase.confirmLabel')}</Text>
            <TextInput
              accessibilityLabel={tm('erase.confirmLabel')}
              autoCapitalize="characters"
              autoCorrect={false}
              onChangeText={setConfirmation}
              onBlur={() => setInputFocused(false)}
              onFocus={() => setInputFocused(true)}
              placeholder={tm('erase.confirmPlaceholder')}
              placeholderTextColor={colors.textMuted}
              spellCheck={false}
              style={styles.input}
              value={confirmation}
            />
          </View>

          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: !ready || busy }}
              disabled={!ready || busy}
              onPress={() => {
                void confirm();
              }}
              style={({ pressed }) => [
                styles.eraseButton,
                ready ? styles.eraseButtonOn : styles.eraseButtonOff,
                pressed && ready && !busy && styles.pressed,
              ]}
            >
              <Ionicons
                name="trash-outline"
                size={18}
                color={ready ? colors.white : '#9B1C1C'}
              />
              <Text style={[styles.eraseLabel, ready && styles.eraseLabelOn]}>
                {busy ? tm('erase.busy') : tm('erase.cta')}
              </Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              onPress={() => router.back()}
              style={({ pressed }) => [
                styles.cancelButton,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.cancelLabel}>{tm('erase.cancel')}</Text>
            </Pressable>
          </View>
        </View>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  staticContent: {
    flex: 1,
  },
  scroll: {
    flex: 1,
  },
  content: {
    flexGrow: 1,
    gap: spacing.md,
    paddingTop: spacing.xs,
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.xl,
  },
  footer: {
    gap: spacing.sm,
    marginTop: 'auto',
    paddingTop: spacing.sm,
    backgroundColor: colors.background,
  },
  header: {
    gap: 2,
    paddingBottom: 0,
  },
  title: {
    fontFamily: fonts.extrabold,
    fontSize: 24,
    lineHeight: 30,
    letterSpacing: -0.24,
    color: colors.text,
  },
  study: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 19,
    color: colors.textMuted,
  },
  card: {
    gap: 10,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.divider,
    paddingVertical: 14,
    paddingHorizontal: spacing.lg,
    backgroundColor: colors.surface,
  },
  block: {
    gap: spacing.xs,
  },
  blockTitle: {
    fontFamily: fonts.extrabold,
    fontSize: 16,
    lineHeight: 22,
    color: colors.text,
  },
  confirmBlock: {
    gap: 6,
  },
  confirmLabel: {
    fontFamily: fonts.bold,
    fontSize: 14,
    lineHeight: 19,
    color: colors.text,
  },
  input: {
    height: 52,
    borderRadius: radii.md,
    borderWidth: 2,
    borderColor: '#858EA1',
    paddingHorizontal: 14,
    fontFamily: fonts.mono,
    fontSize: 17,
    letterSpacing: 1.36,
    color: colors.text,
    backgroundColor: colors.surface,
  },
  error: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: '#9B1C1C',
  },
  actions: {
    gap: spacing.sm,
  },
  eraseButton: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: radii.lg,
  },
  eraseButtonOn: {
    backgroundColor: '#9B1C1C',
  },
  eraseButtonOff: {
    backgroundColor: '#FDECEC',
    opacity: 0.6,
  },
  eraseLabel: {
    fontFamily: fonts.extrabold,
    fontSize: 16,
    lineHeight: 22,
    color: '#9B1C1C',
  },
  eraseLabelOn: {
    color: colors.white,
  },
  cancelButton: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  cancelLabel: {
    fontFamily: fonts.extrabold,
    fontSize: 16,
    lineHeight: 22,
    color: colors.text,
  },
  pressed: {
    opacity: 0.82,
  },
});
