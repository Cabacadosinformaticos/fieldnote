// Modal for recording a video clip (up to 2 min) or picking one from the gallery.

import { Ionicons } from '@expo/vector-icons';
import {
  CameraView,
  useCameraPermissions,
  useMicrophonePermissions,
} from 'expo-camera';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Linking,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BackButton } from '@/components/BackButton';
import { Button } from '@/components/Button';
import { discardDiaryMediaFile, formatMarkOffset, mimeTypeForDiaryUri } from '@/diary';
import { GalleryPickError, pickFromGallery } from '@/gallery/pickMedia';
import { td } from '@/i18n/td';
import { tt } from '@/i18n/tt';
import { colors, fonts, radii, spacing } from '@/theme';

const LIMIT_MS = 120_000;
const VIDEO_BITRATE_BPS = 2_500_000;

type Phase = 'idle' | 'recording' | 'recorded';

type RecordedVideo = {
  uri: string;
  mimeType: string;
  durationMs: number | null;
  fromGallery: boolean;
};

type DiaryVideoModalProps = {
  visible: boolean;
  onClose: () => void;
  onAttach: (uri: string, mimeType: string, isTempFile: boolean) => Promise<void>;
};

/** Video recorder + gallery picker sheet returning a clip ready to stage into the diary note. */
export function DiaryVideoModal({ visible, onClose, onAttach }: DiaryVideoModalProps) {
  const insets = useSafeAreaInsets();
  const [cameraPermission, requestCameraPermission, getCameraPermission] =
    useCameraPermissions();
  const [micPermission, requestMicPermission, getMicPermission] =
    useMicrophonePermissions();
  const cameraRef = useRef<CameraView>(null);
  const startedAt = useRef(0);
  const stopRequested = useRef(false);
  const recordingTask = useRef<Promise<void> | null>(null);
  const tempUriRef = useRef<string | null>(null);

  const [cameraReady, setCameraReady] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [video, setVideo] = useState<RecordedVideo | null>(null);
  const [selectingGallery, setSelectingGallery] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refreshPermissions = useCallback(() => {
    void Promise.all([getCameraPermission(), getMicPermission()]).catch(() => undefined);
  }, [getCameraPermission, getMicPermission]);

  useEffect(() => {
    if (!visible) {
      return;
    }
    refreshPermissions();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        refreshPermissions();
      }
    });
    return () => sub.remove();
  }, [refreshPermissions, visible]);

  useEffect(() => {
    if (phase !== 'recording') {
      return;
    }
    const timer = setInterval(() => {
      setElapsed(Math.min(LIMIT_MS, Date.now() - startedAt.current));
    }, 250);
    return () => clearInterval(timer);
  }, [phase]);

  useEffect(() => {
    if (phase !== 'recording' || elapsed < LIMIT_MS || stopRequested.current) {
      return;
    }
    stopRequested.current = true;
    cameraRef.current?.stopRecording();
  }, [elapsed, phase]);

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
    if (phase === 'recording') {
      stopRequested.current = true;
      cameraRef.current?.stopRecording();
      await recordingTask.current;
    }
    cleanupTemp();
    setVideo(null);
    setElapsed(0);
    setPhase('idle');
    setCameraReady(false);
    setError(null);
    onClose();
  };

  const cameraGranted = cameraPermission?.granted === true;
  const micGranted = micPermission?.granted === true;
  const permissionsReady = cameraPermission !== null && micPermission !== null;
  const needsCamera = permissionsReady && !cameraGranted;
  const needsMic = permissionsReady && !micGranted;
  const canAskAgain =
    (!needsCamera || cameraPermission?.canAskAgain === true) &&
    (!needsMic || micPermission?.canAskAgain === true);

  const requestPermissions = async () => {
    try {
      if (!cameraGranted) {
        await requestCameraPermission();
      }
      if (!micGranted) {
        await requestMicPermission();
      }
    } catch {
      setError(td('record.camera.error'));
    }
  };

  const startRecording = async () => {
    if (
      !cameraRef.current ||
      !cameraReady ||
      phase !== 'idle' ||
      !cameraGranted ||
      !micGranted
    ) {
      return;
    }
    setError(null);
    setElapsed(0);
    stopRequested.current = false;
    startedAt.current = Date.now();
    setPhase('recording');

    try {
      const capture = cameraRef.current.recordAsync(
        Platform.OS === 'ios'
          ? { maxDuration: 120, codec: 'avc1' }
          : { maxDuration: 120 },
      );
      const task = (async () => {
        try {
          const result = await capture;
          if (!result?.uri) {
            throw new Error('video_missing');
          }
          cleanupTemp();
          tempUriRef.current = result.uri;
          setVideo({
            uri: result.uri,
            mimeType: mimeTypeForDiaryUri(result.uri, 'video'),
            durationMs: Math.min(LIMIT_MS, Date.now() - startedAt.current),
            fromGallery: false,
          });
          setPhase('recorded');
        } catch {
          setError(td('record.video.captureError'));
          setPhase('idle');
        }
      })();
      recordingTask.current = task;
      await task;
      recordingTask.current = null;
    } catch {
      setError(td('record.video.captureError'));
      setPhase('idle');
    }
  };

  const stopRecording = () => {
    if (phase !== 'recording' || stopRequested.current) {
      return;
    }
    stopRequested.current = true;
    cameraRef.current?.stopRecording();
  };

  const chooseFromGallery = async () => {
    if (selectingGallery || phase === 'recording') {
      return;
    }
    setSelectingGallery(true);
    setError(null);
    try {
      const picked = await pickFromGallery('video');
      if (!picked) {
        return;
      }
      cleanupTemp();
      setVideo({
        uri: picked.uri,
        mimeType: picked.mimeType,
        durationMs: picked.durationMs,
        fromGallery: true,
      });
      setPhase('recorded');
      setCameraReady(false);
    } catch (cause) {
      if (cause instanceof GalleryPickError) {
        if (cause.code === 'too_large') {
          setError(tt('note.media.tooLarge'));
        } else if (cause.code === 'unsupported_type') {
          setError(tt('note.media.unsupported'));
        } else {
          setError(tt('note.media.invalid'));
        }
      } else {
        setError(td('record.video.captureError'));
      }
    } finally {
      setSelectingGallery(false);
    }
  };

  const confirmAttach = async () => {
    if (!video || attaching) {
      return;
    }
    setAttaching(true);
    setError(null);
    try {
      await onAttach(video.uri, video.mimeType, !video.fromGallery);
      tempUriRef.current = null;
      setVideo(null);
      setElapsed(0);
      setPhase('idle');
      setCameraReady(false);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tt('note.media.invalid'));
    } finally {
      setAttaching(false);
    }
  };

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
          <Text style={styles.title}>{tt('note.attachVideo')}</Text>
          <View style={styles.headerSpacer} />
        </View>

        <View style={styles.body}>
          {video ? (
            <View style={styles.recordedCard}>
              <View style={styles.recordedIcon}>
                <Ionicons name="videocam" size={28} color={colors.primaryDark} />
              </View>
              <View style={styles.recordedText}>
                <Text style={styles.recordedTitle}>
                  {video.fromGallery
                    ? td('record.video.recorded')
                    : td('record.video.recorded')}
                </Text>
                {video.durationMs !== null ? (
                  <Text style={styles.recordedMeta}>
                    {formatMarkOffset(video.durationMs)}
                  </Text>
                ) : null}
              </View>
            </View>
          ) : needsCamera || needsMic ? (
            <View style={styles.permissionCard}>
              <Ionicons
                name={needsCamera ? 'camera-outline' : 'mic-outline'}
                size={30}
                color={colors.primaryDark}
              />
              <Text style={styles.permissionTitle}>
                {needsCamera
                  ? td('record.camera.permissionTitle')
                  : td('record.microphone.permissionTitle')}
              </Text>
              <Text style={styles.permissionBody}>
                {needsCamera
                  ? td('record.camera.permissionBody')
                  : td('record.microphone.permissionBody')}
              </Text>
              <Button
                label={
                  canAskAgain
                    ? needsCamera
                      ? td('record.camera.openCamera')
                      : td('record.microphone.openMicrophone')
                    : td('record.camera.openSettings')
                }
                onPress={() => {
                  if (canAskAgain) {
                    void requestPermissions();
                  } else {
                    void Linking.openSettings().catch(() => setError(td('record.camera.error')));
                  }
                }}
              />
              <Button
                label={tt('note.media.videoGallery')}
                onPress={() => {
                  void chooseFromGallery();
                }}
                variant="secondary"
              />
            </View>
          ) : (
            <View style={styles.cameraStage}>
              <View style={styles.camera}>
                {permissionsReady ? (
                  <CameraView
                    facing="back"
                    mode="video"
                    onCameraReady={() => setCameraReady(true)}
                    onMountError={() => setError(td('record.camera.error'))}
                    ref={cameraRef}
                    style={StyleSheet.absoluteFill}
                    videoBitrate={VIDEO_BITRATE_BPS}
                    videoQuality="720p"
                  />
                ) : (
                  <ActivityIndicator color={colors.white} />
                )}

                {phase === 'recording' ? (
                  <View style={styles.timerChip}>
                    <View style={styles.recDot} />
                    <Text style={styles.timerLabel}>
                      {formatMarkOffset(elapsed)} / 02:00
                    </Text>
                  </View>
                ) : (
                  <Pressable
                    accessibilityLabel={td('record.video.start')}
                    accessibilityRole="button"
                    disabled={!cameraReady}
                    onPress={() => {
                      void startRecording();
                    }}
                    style={({ pressed }) => [
                      styles.recordButton,
                      !cameraReady && styles.disabled,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Ionicons name="videocam" size={26} color={colors.white} />
                  </Pressable>
                )}
              </View>

              {/* Sits below the viewfinder so the gallery action never covers the record button. */}
              {phase !== 'recording' ? (
                <Pressable
                  accessibilityRole="button"
                  disabled={selectingGallery}
                  onPress={() => {
                    void chooseFromGallery();
                  }}
                  style={({ pressed }) => [
                    styles.galleryPill,
                    selectingGallery && styles.disabled,
                    pressed && styles.pressed,
                  ]}
                >
                  {selectingGallery ? (
                    <ActivityIndicator color={colors.primaryDark} />
                  ) : (
                    <>
                      <Ionicons name="images-outline" size={18} color={colors.primaryDark} />
                      <Text style={styles.galleryLabel}>{tt('note.media.videoGallery')}</Text>
                    </>
                  )}
                </Pressable>
              ) : null}
            </View>
          )}

          {error ? <Text style={styles.error}>{error}</Text> : null}
        </View>

        <View style={styles.footer}>
          {phase === 'recording' ? (
            <Button
              icon={<Ionicons name="square" size={16} color={colors.white} />}
              label={td('record.video.stop')}
              onPress={stopRecording}
              style={styles.stopButton}
            />
          ) : video ? (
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
                label={td('record.video.discard')}
                onPress={() => {
                  cleanupTemp();
                  setVideo(null);
                  setElapsed(0);
                  setPhase('idle');
                  setCameraReady(false);
                  setError(null);
                }}
                variant="secondary"
              />
            </View>
          ) : null}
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
  cameraStage: {
    gap: spacing.md,
  },
  camera: {
    height: 380,
    borderRadius: radii.card,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.text,
  },
  timerChip: {
    position: 'absolute',
    top: spacing.md,
    right: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: 6,
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill,
    backgroundColor: 'rgba(0, 0, 0, 0.65)',
  },
  recDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: '#FF5A4F',
  },
  timerLabel: {
    fontFamily: fonts.mono,
    fontSize: 14,
    lineHeight: 20,
    color: colors.white,
  },
  recordButton: {
    position: 'absolute',
    bottom: spacing.lg,
    width: 68,
    height: 68,
    borderRadius: 34,
    borderWidth: 4,
    borderColor: 'rgba(255, 255, 255, 0.4)',
    backgroundColor: '#C4362C',
    alignItems: 'center',
    justifyContent: 'center',
  },
  galleryPill: {
    minHeight: 44,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  galleryLabel: {
    fontFamily: fonts.bold,
    fontSize: 13,
    lineHeight: 18,
    color: colors.primaryDark,
  },
  recordedCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.lg,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.surface,
  },
  recordedIcon: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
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
  recordedMeta: {
    fontFamily: fonts.mono,
    fontSize: 13,
    lineHeight: 18,
    color: colors.textMuted,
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
  disabled: {
    opacity: 0.5,
  },
  pressed: {
    opacity: 0.78,
  },
});
