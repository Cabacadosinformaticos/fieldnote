// Modal for recording a voice memo with elapsed timer, stop, and replay before attaching.

import { Ionicons } from '@expo/vector-icons';
import {
  RecordingPresets,
  getRecordingPermissionsAsync,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
} from 'expo-audio';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Linking,
  Modal,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BackButton } from '@/components/BackButton';
import { Button } from '@/components/Button';
import { discardDiaryMediaFile, formatMarkOffset, mimeTypeForDiaryUri } from '@/diary';
import { td } from '@/i18n/td';
import { tt } from '@/i18n/tt';
import { colors, fonts, radii, spacing } from '@/theme';

import { DiaryAudioPlayer } from './DiaryAudioPlayer';

type Phase = 'idle' | 'recording' | 'stopping' | 'recorded';

const METERS = Array.from({ length: 24 }, (_, index) => index);

function meterLevel(metering: number | undefined): number {
  if (metering === undefined || !Number.isFinite(metering)) {
    return 0.08;
  }
  return Math.min(1, Math.max(0.06, (metering + 80) / 80));
}

type DiaryAudioModalProps = {
  visible: boolean;
  onClose: () => void;
  onAttach: (uri: string, mimeType: string, isTempFile: boolean) => Promise<void>;
};

/** Voice memo recorder sheet with live meter, elapsed timer, replay preview, and attach action. */
export function DiaryAudioModal({ visible, onClose, onAttach }: DiaryAudioModalProps) {
  const insets = useSafeAreaInsets();
  const recorder = useAudioRecorder({
    ...RecordingPresets.HIGH_QUALITY,
    isMeteringEnabled: true,
  });
  const recorderState = useAudioRecorderState(recorder, 200);
  const phaseRef = useRef<Phase>('idle');
  const tempUriRef = useRef<string | null>(null);

  const [permission, setPermission] = useState<
    Awaited<ReturnType<typeof getRecordingPermissionsAsync>> | null
  >(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [recordedUri, setRecordedUri] = useState<string | null>(null);
  const [attaching, setAttaching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  const refreshPermission = useCallback(() => {
    void getRecordingPermissionsAsync()
      .then(setPermission)
      .catch(() => setError(td('record.microphone.error')));
  }, []);

  useEffect(() => {
    if (!visible) {
      return;
    }
    refreshPermission();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        refreshPermission();
      }
    });
    return () => sub.remove();
  }, [refreshPermission, visible]);

  useEffect(
    () => () => {
      if (phaseRef.current === 'recording') {
        void recorder.stop().catch(() => undefined);
      }
      void setAudioModeAsync({ allowsRecording: false }).catch(() => undefined);
    },
    [recorder],
  );

  const cleanupTemp = () => {
    if (tempUriRef.current) {
      discardDiaryMediaFile(tempUriRef.current);
      tempUriRef.current = null;
    }
  };

  const handleClose = async () => {
    if (attaching) {
      return;
    }
    if (phaseRef.current === 'recording') {
      await recorder.stop().catch(() => undefined);
      await setAudioModeAsync({ allowsRecording: false }).catch(() => undefined);
    }
    cleanupTemp();
    setRecordedUri(null);
    setPhase('idle');
    setError(null);
    onClose();
  };

  const startRecording = async () => {
    if (!permission?.granted || phase !== 'idle') {
      return;
    }
    setError(null);
    try {
      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
      });
      await recorder.prepareToRecordAsync();
      recorder.record();
      setPhase('recording');
    } catch {
      setError(td('record.audio.captureError'));
      setPhase('idle');
      await setAudioModeAsync({ allowsRecording: false }).catch(() => undefined);
    }
  };

  const stopRecording = async () => {
    if (phase !== 'recording') {
      return;
    }
    setPhase('stopping');
    try {
      await recorder.stop();
      const uri = recorder.uri;
      if (!uri) {
        throw new Error('audio_missing');
      }
      cleanupTemp();
      tempUriRef.current = uri;
      setRecordedUri(uri);
      setPhase('recorded');
    } catch {
      setError(td('record.audio.captureError'));
      setPhase('idle');
    } finally {
      await setAudioModeAsync({
        allowsRecording: false,
        playsInSilentMode: true,
      }).catch(() => undefined);
    }
  };

  const confirmAttach = async () => {
    if (!recordedUri || attaching) {
      return;
    }
    setAttaching(true);
    setError(null);
    try {
      await onAttach(
        recordedUri,
        mimeTypeForDiaryUri(recordedUri, 'audio'),
        true,
      );
      tempUriRef.current = null;
      setRecordedUri(null);
      setPhase('idle');
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tt('note.media.invalid'));
    } finally {
      setAttaching(false);
    }
  };

  const level = meterLevel(recorderState.metering);
  const granted = permission?.granted === true;

  return (
    <Modal
      animationType="slide"
      onRequestClose={() => {
        void handleClose();
      }}
      statusBarTranslucent
      visible={visible}
    >
      <View
        style={[
          styles.container,
          { paddingTop: insets.top + spacing.sm, paddingBottom: Math.max(spacing.xl, insets.bottom) },
        ]}
      >
        <View style={styles.header}>
          <BackButton
            onPress={() => {
              void handleClose();
            }}
          />
          <Text style={styles.title}>{tt('note.attachAudio')}</Text>
          <View style={styles.headerSpacer} />
        </View>

        <View style={styles.body}>
          {permission === null ? (
            <ActivityIndicator color={colors.primaryDark} />
          ) : !granted ? (
            <View style={styles.permissionCard}>
              <Ionicons name="mic-outline" size={30} color={colors.primaryDark} />
              <Text style={styles.permissionTitle}>
                {td('record.microphone.permissionTitle')}
              </Text>
              <Text style={styles.permissionBody}>
                {td('record.microphone.permissionBody')}
              </Text>
              <Button
                label={
                  permission.canAskAgain
                    ? td('record.microphone.openMicrophone')
                    : td('record.camera.openSettings')
                }
                onPress={() => {
                  if (permission.canAskAgain) {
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
          ) : recordedUri ? (
            <View style={styles.replayCard}>
              <Text style={styles.replayTitle}>{td('record.audio.recorded')}</Text>
              <DiaryAudioPlayer
                label={tt('note.media.audioReplay')}
                sourceUri={recordedUri}
              />
            </View>
          ) : (
            <View style={styles.recorderCard}>
              <Text style={styles.timer}>
                {formatMarkOffset(
                  phase === 'recording' ? recorderState.durationMillis : 0,
                )}
              </Text>
              <View style={styles.wave}>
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
                                60 *
                                (0.5 + 0.5 * Math.sin((meter + 1) * 1.7 + level * 4))
                            : 8,
                      },
                      phase === 'recording' || phase === 'stopping'
                        ? styles.barActive
                        : styles.barIdle,
                    ]}
                  />
                ))}
              </View>
            </View>
          )}

          {error ? <Text style={styles.error}>{error}</Text> : null}
        </View>

        <View style={styles.footer}>
          {phase === 'recording' || phase === 'stopping' ? (
            <Button
              disabled={phase === 'stopping'}
              icon={<Ionicons name="square" size={16} color={colors.white} />}
              label={td('record.audio.stop')}
              onPress={() => {
                void stopRecording();
              }}
              style={styles.stopButton}
            />
          ) : recordedUri ? (
            <View style={styles.footerActions}>
              <Button
                disabled={attaching}
                label={attaching ? tt('note.media.attaching') : tt('note.media.attachAction')}
                onPress={() => {
                  void confirmAttach();
                }}
              />
              <Button
                disabled={attaching}
                label={tt('note.media.audioReRecord')}
                onPress={() => {
                  cleanupTemp();
                  setRecordedUri(null);
                  setPhase('idle');
                  setError(null);
                }}
                variant="secondary"
              />
            </View>
          ) : (
            <Button
              disabled={!granted}
              label={td('record.audio.start')}
              onPress={() => {
                void startRecording();
              }}
            />
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
    paddingHorizontal: spacing.xl,
    gap: spacing.md,
  },
  header: {
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: {
    fontFamily: fonts.extrabold,
    fontSize: 18,
    lineHeight: 24,
    color: colors.text,
  },
  headerSpacer: {
    width: 48,
  },
  body: {
    flex: 1,
    justifyContent: 'center',
    gap: spacing.md,
  },
  recorderCard: {
    alignItems: 'center',
    gap: spacing.xl,
    paddingVertical: spacing.xxxl,
    paddingHorizontal: spacing.xl,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.surface,
  },
  timer: {
    fontFamily: fonts.mono,
    fontSize: 44,
    lineHeight: 50,
    color: colors.text,
  },
  wave: {
    width: '100%',
    height: 88,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 3,
  },
  bar: {
    flex: 1,
    borderRadius: 3,
  },
  barActive: {
    backgroundColor: colors.primary,
  },
  barIdle: {
    backgroundColor: colors.divider,
  },
  replayCard: {
    gap: spacing.md,
    padding: spacing.lg,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.surface,
  },
  replayTitle: {
    fontFamily: fonts.extrabold,
    fontSize: 17,
    lineHeight: 23,
    color: colors.text,
  },
  permissionCard: {
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.xl,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.surface,
  },
  permissionTitle: {
    fontFamily: fonts.extrabold,
    fontSize: 18,
    lineHeight: 24,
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
    textAlign: 'center',
  },
  footer: {
    minHeight: 56,
  },
  footerActions: {
    gap: spacing.sm,
  },
  stopButton: {
    backgroundColor: '#9B1C1C',
  },
});
