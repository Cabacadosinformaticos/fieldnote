// Audio capture screen for /record/audio: handles mic permissions, 60 s recording cap, and offline queue save.
// Reached via ActivityScreen redirect or capture type tabs.
import { Ionicons } from '@expo/vector-icons';
import {
  RecordingPresets,
  getRecordingPermissionsAsync,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioPlayer,
  useAudioPlayerStatus,
  useAudioRecorder,
  useAudioRecorderState,
} from 'expo-audio';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Linking,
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
import { td } from '@/i18n/td';
import { useCachedActivity } from '@/queue/hooks';
import { discardMedia, mimeTypeForUri, saveEntry } from '@/queue/save';
import { shouldConfirmLeave } from '@/state/recordDraft';
import { colors, fonts, radii, spacing } from '@/theme';

const LIMIT_MS = 60_000;
// 24 bars looks full without choking JS layout on slow phones
const METERS = Array.from({ length: 24 }, (_, index) => index);

type Phase = 'idle' | 'recording' | 'stopping' | 'recorded';

type RecordedAudio = {
  uri: string;
  durationMs: number;
};

// Formats elapsed milliseconds as m:ss for the recording counter.
function formatDuration(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

// o expo-audio devolve dB negativos, -80 é praticamente silêncio
function meterLevel(metering: number | undefined): number {
  if (metering === undefined || !Number.isFinite(metering)) {
    return 0.08;
  }
  const normalized = (metering + 80) / 80;
  return Math.min(1, Math.max(0.06, normalized));
}

/** Voice-note recording screen with live metering, permission recovery, and local save. */
export default function AudioRecordScreen() {
  const { activityId, promptId } = useLocalSearchParams<{
    activityId: string;
    promptId?: string;
  }>();
  const insets = useSafeAreaInsets();
  const footerBottom = Math.max(spacing.lg, insets.bottom + spacing.md);
  const { activity, loading } = useCachedActivity(activityId, promptId);
  const recorder = useAudioRecorder({
    ...RecordingPresets.HIGH_QUALITY,
    isMeteringEnabled: true,
  });
  const recorderState = useAudioRecorderState(recorder, 200);
  const startedAt = useRef(0);
  const stopTask = useRef<Promise<void> | null>(null);
  const audioUri = useRef<string | null>(null);
  const phaseRef = useRef<Phase>('idle');
  const [permission, setPermission] = useState<
    Awaited<ReturnType<typeof getRecordingPermissionsAsync>> | null
  >(null);
  const [permissionChecked, setPermissionChecked] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [recording, setRecording] = useState<RecordedAudio | null>(null);
  const player = useAudioPlayer(recording ? { uri: recording.uri } : null, {
    updateInterval: 200,
  });
  const playback = useAudioPlayerStatus(player);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Mirror phase in a ref so the unmount cleanup reads the latest state without re-binding.
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  // Checks OS microphone permission without prompting so denied states render recovery UI.
  const refreshPermission = useCallback(() => {
    void getRecordingPermissionsAsync()
      .then(setPermission)
      .catch(() => setError(td('record.microphone.error')))
      .finally(() => setPermissionChecked(true));
  }, []);

  // Refresh mic permission on screen focus and whenever returning from Android/iOS Settings.
  useFocusEffect(
    useCallback(() => {
      refreshPermission();
      const subscription = AppState.addEventListener('change', (state) => {
        if (state === 'active') {
          refreshPermission();
        }
      });
      return () => subscription.remove();
    }, [refreshPermission]),
  );

  // Stop any active recording and release the audio session if the user navigates away.
  useEffect(
    () => () => {
      if (phaseRef.current === 'recording') {
        void recorder.stop().catch(() => undefined);
      }
      void setAudioModeAsync({ allowsRecording: false }).catch(() => undefined);
    },
    [recorder],
  );

  // Stops recording once, resets audio mode, and captures the file URI and duration.
  const stopRecording = useCallback(async () => {
    if (phase !== 'recording') {
      await stopTask.current;
      return;
    }
    setPhase('stopping');
    const task = (async () => {
      try {
        await recorder.stop();
        const uri = recorder.uri;
        if (!uri) {
          throw new Error('audio_missing');
        }
        audioUri.current = uri;
        setRecording({
          uri,
          durationMs: Math.min(LIMIT_MS, Date.now() - startedAt.current),
        });
        setPhase('recorded');
      } catch {
        setError(td('record.audio.captureError'));
        setPhase('idle');
      } finally {
        await setAudioModeAsync({ allowsRecording: false }).catch(
          () => undefined,
        );
      }
    })();
    stopTask.current = task;
    await task;
    stopTask.current = null;
  }, [phase, recorder]);

  // Confirm before leaving if recording is in progress or an unsaved clip exists, then clean up temp media.
  const leaveGuard = useRecordLeaveGuard(
    shouldConfirmLeave({
      recording: phase === 'recording' || phase === 'stopping',
      taken: recording !== null,
    }),
    async () => {
      await stopRecording();
      await stopTask.current;
      if (audioUri.current) {
        discardMedia(audioUri.current);
        audioUri.current = null;
      }
    },
  );

  // Enforce the 60-second recording cap; setTimeout(0) lets the recorder state settle before stopping.
  useEffect(() => {
    if (phase !== 'recording' || recorderState.durationMillis < LIMIT_MS) {
      return;
    }
    const timer = setTimeout(() => {
      void stopRecording();
    }, 0);
    return () => clearTimeout(timer);
  }, [phase, recorderState.durationMillis, stopRecording]);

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

  if (!activity.captureTypes.includes('audio')) {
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

  const granted = permission?.granted === true;
  // Configures the OS audio session for recording and starts the recorder.
  const startRecording = async () => {
    if (!granted || phase !== 'idle') {
      return;
    }
    setError(null);
    try {
      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
      });
      await recorder.prepareToRecordAsync();
      startedAt.current = Date.now();
      recorder.record();
      setPhase('recording');
    } catch {
      setError(td('record.audio.captureError'));
      setPhase('idle');
      await setAudioModeAsync({ allowsRecording: false }).catch(
        () => undefined,
      );
    }
  };

  // Plays or pauses the recorded clip so the participant can listen before saving it.
  const togglePlayback = async () => {
    if (!recording) {
      return;
    }
    if (playback.playing) {
      player.pause();
      return;
    }
    await setAudioModeAsync({
      allowsRecording: false,
      playsInSilentMode: true,
    }).catch(() => undefined);
    const durationSec =
      Number.isFinite(playback.duration) && playback.duration > 0
        ? playback.duration
        : recording.durationMs / 1000;
    if (
      playback.didJustFinish ||
      (durationSec > 0 && playback.currentTime >= durationSec - 0.15)
    ) {
      await player.seekTo(0).catch(() => undefined);
    }
    player.play();
  };

  // Deletes the temporary audio file and resets the recorder back to idle.
  const discard = () => {
    if (playback.playing) {
      player.pause();
    }
    if (recording?.uri) {
      discardMedia(recording.uri);
    }
    audioUri.current = null;
    setRecording(null);
    setError(null);
    setPhase('idle');
  };

  // Writes the recording into the offline upload queue before leaving so network isn't required.
  const saveAudio = async () => {
    if (!recording || saving) {
      return;
    }
    if (playback.playing) {
      player.pause();
    }
    setSaving(true);
    setError(null);
    try {
      const entryId = await saveEntry({
        activity,
        type: 'audio',
        mediaUris: [
          {
            uri: recording.uri,
            mimeType: mimeTypeForUri(recording.uri, 'audio'),
          },
        ],
      });
      audioUri.current = null;
      leaveGuard.allowLeave();
      router.replace({ pathname: '/record/saved', params: { id: entryId } });
    } catch {
      setError(td('record.saveError'));
      setSaving(false);
    }
  };

  const level = meterLevel(recorderState.metering);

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
            active="audio"
            activityId={activity.id}
            promptId={activity.promptId}
            types={activity.captureTypes}
            onBeforeSwitch={leaveGuard.allowSwitch}
          />

        {!permissionChecked ? (
          <View style={styles.loadingCard}>
            <ActivityIndicator color={colors.primaryDark} />
          </View>
        ) : !granted ? (
          <View style={styles.permissionCard}>
            <View style={styles.permissionIcon}>
              <Ionicons name="mic-outline" size={28} color={colors.primaryDark} />
            </View>
            <Text style={styles.permissionTitle}>
              {td('record.microphone.permissionTitle')}
            </Text>
            <Text style={styles.permissionBody}>
              {td('record.microphone.permissionBody')}
            </Text>
            <Button
              label={
                permission?.canAskAgain
                  ? td('record.microphone.openMicrophone')
                  : td('record.camera.openSettings')
              }
              onPress={() => {
                // Request inline while allowed; otherwise send to OS settings to unblock mic access.
                if (permission?.canAskAgain) {
                  void requestRecordingPermissionsAsync()
                    .then(setPermission)
                    .catch(() => setError(td('record.microphone.error')));
                } else {
                  void Linking.openSettings().catch(() =>
                    setError(td('record.microphone.error')),
                  );
                }
              }}
            />
          </View>
        ) : recording ? (
          <View style={styles.recordedCard}>
            <View style={styles.recordedIcon}>
              <Ionicons name="mic" size={28} color={colors.primaryDark} />
            </View>
            <View style={styles.recordedText}>
              <Text style={styles.recordedTitle}>{td('record.audio.recorded')}</Text>
              <Text style={styles.recordedDuration}>
                {td('record.audio.duration', {
                  duration: formatDuration(recording.durationMs),
                })}
              </Text>
            </View>
            <Pressable
              accessibilityLabel={
                playback.playing
                  ? td('record.audio.pause')
                  : td('record.audio.play')
              }
              accessibilityRole="button"
              onPress={() => {
                void togglePlayback();
              }}
              style={({ pressed }) => [
                styles.playbackButton,
                pressed && styles.pressed,
              ]}
            >
              <Ionicons
                name={playback.playing ? 'pause' : 'play'}
                size={22}
                color={colors.primaryDark}
              />
            </Pressable>
          </View>
        ) : (
            <View style={styles.recorder}>
              {phase === 'recording' || phase === 'stopping' ? (
                <View style={styles.recordingRow}>
                  <View style={styles.recordingDot} />
                  <Text style={styles.recordingLabel}>
                    {td('record.audio.recording')}
                  </Text>
                </View>
              ) : (
                <View style={styles.idleIcon}>
                  <Ionicons name="mic-outline" size={30} color={colors.primaryDark} />
                </View>
              )}

              <View style={styles.timerRow}>
                <Text style={styles.timer}>
                  {formatDuration(
                    phase === 'recording'
                      ? recorderState.durationMillis
                      : 0,
                  )}
                </Text>
                <Text style={styles.timerTotal}>/ 1:00</Text>
              </View>

              <View
                accessibilityLabel={td('record.audio.level')}
                accessibilityRole="progressbar"
                accessibilityValue={{ min: 0, max: 100, now: Math.round(level * 100) }}
                style={styles.wave}
              >
                {METERS.map((meter) => (
                  <View
                    key={meter}
                    style={[
                      styles.bar,
                      {
                        height:
                          phase === 'recording' || phase === 'stopping'
                            ? 8 +
                              level *
                                64 *
                                (0.5 +
                                  0.5 * Math.sin((meter + 1) * 1.7 + level * 4))
                            : 8,
                      },
                      phase === 'recording' || phase === 'stopping'
                        ? styles.barRecorded
                        : styles.barIdle,
                    ]}
                  />
                ))}
              </View>

              <Text style={styles.limit}>{td('record.audio.limit')}</Text>
            </View>
        )}

          {error ? <Text style={styles.error}>{error}</Text> : null}
        </View>
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: footerBottom }]}>
        {phase === 'recording' || phase === 'stopping' ? (
          <Button
            disabled={phase === 'stopping'}
            icon={<Ionicons name="square" size={16} color={colors.white} />}
            labelSize={17}
            label={td('record.audio.stop')}
            onPress={() => {
              void stopRecording();
            }}
            style={styles.stopButton}
          />
        ) : recording ? (
          <>
            <Button
              disabled={saving}
              labelSize={17}
              label={saving ? td('record.saving') : td('record.save')}
              onPress={() => {
                void saveAudio();
              }}
            />
            <Pressable
              accessibilityRole="button"
              onPress={discard}
              style={({ pressed }) => [styles.discard, pressed && styles.pressed]}
            >
              <Text style={styles.discardLabel}>{td('record.video.discard')}</Text>
            </Pressable>
          </>
        ) : (
          <Button
            disabled={!granted}
            label={td('record.audio.start')}
            onPress={() => {
              void startRecording();
            }}
          />
        )}
        <Text style={styles.offline}>{td('record.offlineNote')}</Text>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingBottom: spacing.xxl,
    gap: spacing.md,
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
    gap: spacing.md,
  },
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadingCard: {
    minHeight: 140,
    alignItems: 'center',
    justifyContent: 'center',
  },
  message: {
    fontFamily: fonts.regular,
    fontSize: 16,
    lineHeight: 24,
    color: colors.textBody,
  },
  recorder: {
    alignItems: 'center',
    gap: 24,
    paddingVertical: spacing.xxxl,
    paddingHorizontal: spacing.xl,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.surface,
  },
  idleIcon: {
    width: 56,
    height: 56,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 28,
    backgroundColor: colors.primarySoft,
  },
  recordingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  recordingDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: '#D92D20',
  },
  recordingLabel: {
    fontFamily: fonts.extrabold,
    fontSize: 14,
    lineHeight: 19,
    color: '#9B1C1C',
  },
  timerRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: spacing.sm,
  },
  timer: {
    fontFamily: fonts.mono,
    fontSize: 44,
    lineHeight: 48,
    color: colors.text,
  },
  timerTotal: {
    fontFamily: fonts.mono,
    fontSize: 18,
    lineHeight: 24,
    color: colors.textMuted,
  },
  wave: {
    width: '100%',
    height: 96,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 3,
  },
  bar: {
    flex: 1,
    minWidth: 0,
    borderRadius: 3,
  },
  barRecorded: {
    backgroundColor: colors.primary,
  },
  barIdle: {
    backgroundColor: colors.divider,
  },
  limit: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 19,
    textAlign: 'center',
    color: colors.textMuted,
  },
  recordedCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
    padding: spacing.lg,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.surface,
  },
  recordedIcon: {
    width: 56,
    height: 56,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 28,
    backgroundColor: colors.primarySoft,
  },
  recordedText: {
    flex: 1,
    gap: 2,
  },
  recordedTitle: {
    fontFamily: fonts.extrabold,
    fontSize: 17,
    lineHeight: 23,
    color: colors.text,
  },
  recordedDuration: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 19,
    color: colors.textMuted,
  },
  playbackButton: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primarySoft,
  },
  permissionCard: {
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.xxl,
    paddingHorizontal: spacing.xl,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.surface,
  },
  permissionIcon: {
    width: 56,
    height: 56,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 28,
    backgroundColor: colors.primarySoft,
  },
  permissionTitle: {
    fontFamily: fonts.extrabold,
    fontSize: 19,
    lineHeight: 25,
    textAlign: 'center',
    color: colors.text,
  },
  permissionBody: {
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 22,
    textAlign: 'center',
    color: colors.textBody,
  },
  error: {
    fontFamily: fonts.semibold,
    fontSize: 14,
    lineHeight: 20,
    color: '#9B1C1C',
  },
  footer: {
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    gap: spacing.sm,
  },
  stopButton: {
    backgroundColor: '#9B1C1C',
  },
  discard: {
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  discardLabel: {
    fontFamily: fonts.extrabold,
    fontSize: 15,
    lineHeight: 21,
    color: colors.textMuted,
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
