// Modal for capturing a camera photo or picking one from the gallery for a diary note.

import { Ionicons } from '@expo/vector-icons';
import {
  CameraView,
  useCameraPermissions,
  type CameraCapturedPicture,
} from 'expo-camera';
import { Image } from 'expo-image';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Linking,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BackButton } from '@/components/BackButton';
import { Button } from '@/components/Button';
import { discardDiaryMediaFile, mimeTypeForDiaryUri } from '@/diary';
import { GalleryPickError, pickFromGallery } from '@/gallery/pickMedia';
import { td } from '@/i18n/td';
import { tt } from '@/i18n/tt';
import { colors, fonts, radii, spacing } from '@/theme';

type DiaryPhotoModalProps = {
  visible: boolean;
  onClose: () => void;
  onAttach: (uri: string, mimeType: string, isTempFile: boolean) => Promise<void>;
};

type Captured = {
  uri: string;
  mimeType: string;
  fromGallery: boolean;
};

/** Camera + gallery capture sheet returning a photo ready to stage into the diary note. */
export function DiaryPhotoModal({ visible, onClose, onAttach }: DiaryPhotoModalProps) {
  const insets = useSafeAreaInsets();
  const [permission, requestPermission, getPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView>(null);
  const tempUriRef = useRef<string | null>(null);
  const [photo, setPhoto] = useState<Captured | null>(null);
  const [cameraReady, setCameraReady] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [selectingGallery, setSelectingGallery] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) {
      return;
    }
    void getPermission().catch(() => undefined);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void getPermission().catch(() => undefined);
      }
    });
    return () => sub.remove();
  }, [getPermission, visible]);

  const cleanupTemp = () => {
    if (tempUriRef.current) {
      discardDiaryMediaFile(tempUriRef.current);
      tempUriRef.current = null;
    }
  };

  const handleClose = () => {
    if (attaching) {
      return;
    }
    cleanupTemp();
    setPhoto(null);
    setCameraReady(false);
    setError(null);
    onClose();
  };

  const takePhoto = async () => {
    if (!cameraRef.current || !cameraReady || capturing) {
      return;
    }
    setCapturing(true);
    setError(null);
    try {
      const result: CameraCapturedPicture | undefined =
        await cameraRef.current.takePictureAsync({ quality: 0.7 });
      if (!result?.uri) {
        throw new Error('photo_missing');
      }
      cleanupTemp();
      tempUriRef.current = result.uri;
      setPhoto({
        uri: result.uri,
        mimeType: mimeTypeForDiaryUri(result.uri, 'photo'),
        fromGallery: false,
      });
      setCameraReady(false);
    } catch {
      setError(td('record.photo.captureError'));
    } finally {
      setCapturing(false);
    }
  };

  const chooseFromGallery = async () => {
    if (selectingGallery || capturing) {
      return;
    }
    setSelectingGallery(true);
    setError(null);
    try {
      const picked = await pickFromGallery('photo');
      if (!picked) {
        return;
      }
      cleanupTemp();
      setPhoto({
        uri: picked.uri,
        mimeType: picked.mimeType,
        fromGallery: true,
      });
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
        setError(td('record.photo.captureError'));
      }
    } finally {
      setSelectingGallery(false);
    }
  };

  const confirmAttach = async () => {
    if (!photo || attaching) {
      return;
    }
    setAttaching(true);
    setError(null);
    try {
      await onAttach(photo.uri, photo.mimeType, !photo.fromGallery);
      tempUriRef.current = null;
      setPhoto(null);
      setCameraReady(false);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tt('note.media.invalid'));
    } finally {
      setAttaching(false);
    }
  };

  const showPermissionPrompt = permission !== null && !permission.granted;

  return (
    <Modal
      animationType="slide"
      onRequestClose={handleClose}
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
          <BackButton onPress={handleClose} />
          <Text style={styles.title}>{tt('note.attachPhoto')}</Text>
          <View style={styles.headerSpacer} />
        </View>

        <View style={styles.body}>
          {photo ? (
            <View style={styles.previewWrap}>
              <Image
                accessibilityLabel={tt('note.attachPhoto')}
                contentFit="cover"
                source={{ uri: photo.uri }}
                style={styles.previewImage}
              />
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  cleanupTemp();
                  setPhoto(null);
                  setError(null);
                }}
                style={({ pressed }) => [styles.retakeButton, pressed && styles.pressed]}
              >
                <Ionicons name="refresh" size={16} color={colors.text} />
                <Text style={styles.retakeLabel}>{td('record.photo.retake')}</Text>
              </Pressable>
            </View>
          ) : showPermissionPrompt ? (
            <View style={styles.permissionCard}>
              <Ionicons name="camera-outline" size={30} color={colors.primaryDark} />
              <Text style={styles.permissionTitle}>{td('record.camera.permissionTitle')}</Text>
              <Text style={styles.permissionBody}>{td('record.camera.permissionBody')}</Text>
              <Button
                label={
                  permission.canAskAgain
                    ? td('record.camera.openCamera')
                    : td('record.camera.openSettings')
                }
                onPress={() => {
                  if (permission.canAskAgain) {
                    void requestPermission().catch(() => setError(td('record.camera.error')));
                  } else {
                    void Linking.openSettings().catch(() => setError(td('record.camera.error')));
                  }
                }}
              />
              <Button
                label={tt('note.media.photoGallery')}
                onPress={() => {
                  void chooseFromGallery();
                }}
                variant="secondary"
              />
            </View>
          ) : (
            <View style={styles.cameraStage}>
              <View style={styles.camera}>
                {permission === null ? (
                  <ActivityIndicator color={colors.primaryDark} />
                ) : (
                  <CameraView
                    facing="back"
                    onCameraReady={() => setCameraReady(true)}
                    onMountError={() => setError(td('record.camera.error'))}
                    ref={cameraRef}
                    style={StyleSheet.absoluteFill}
                  />
                )}
                <Pressable
                  accessibilityLabel={td('record.photo.shutter')}
                  accessibilityRole="button"
                  disabled={!cameraReady || capturing}
                  onPress={() => {
                    void takePhoto();
                  }}
                  style={({ pressed }) => [
                    styles.shutter,
                    (!cameraReady || capturing) && styles.disabled,
                    pressed && styles.pressed,
                  ]}
                >
                  {capturing ? (
                    <ActivityIndicator color={colors.text} />
                  ) : (
                    <Ionicons name="camera" size={28} color={colors.text} />
                  )}
                </Pressable>
              </View>

              {/* Sits below the viewfinder so the gallery action never covers the shutter. */}
              <Pressable
                accessibilityRole="button"
                disabled={selectingGallery || capturing}
                onPress={() => {
                  void chooseFromGallery();
                }}
                style={({ pressed }) => [
                  styles.galleryPill,
                  (selectingGallery || capturing) && styles.disabled,
                  pressed && styles.pressed,
                ]}
              >
                {selectingGallery ? (
                  <ActivityIndicator color={colors.primaryDark} />
                ) : (
                  <>
                    <Ionicons name="images-outline" size={18} color={colors.primaryDark} />
                    <Text style={styles.galleryLabel}>{tt('note.media.photoGallery')}</Text>
                  </>
                )}
              </Pressable>
            </View>
          )}

          {error ? <Text style={styles.error}>{error}</Text> : null}
        </View>

        <View style={styles.footer}>
          {photo ? (
            <Button
              disabled={attaching}
              label={attaching ? tt('note.media.attaching') : tt('note.media.attachAction')}
              onPress={() => {
                void confirmAttach();
              }}
            />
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
    height: 360,
    borderRadius: radii.card,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.scanBackground,
  },
  shutter: {
    position: 'absolute',
    bottom: spacing.lg,
    width: 64,
    height: 64,
    borderRadius: 32,
    borderWidth: 4,
    borderColor: 'rgba(255, 255, 255, 0.35)',
    backgroundColor: colors.surface,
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
  previewWrap: {
    position: 'relative',
  },
  previewImage: {
    width: '100%',
    height: 360,
    borderRadius: radii.card,
    backgroundColor: colors.scanBackground,
  },
  retakeButton: {
    position: 'absolute',
    right: spacing.md,
    bottom: spacing.md,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
  },
  retakeLabel: {
    fontFamily: fonts.bold,
    fontSize: 13,
    lineHeight: 18,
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
  disabled: {
    opacity: 0.5,
  },
  pressed: {
    opacity: 0.78,
  },
});
