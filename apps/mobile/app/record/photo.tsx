// Photo capture screen (/record/photo).
// Captures from the back camera or picks an existing image from the gallery, then queues offline.

import { Ionicons } from '@expo/vector-icons';
import {
  CameraView,
  useCameraPermissions,
  type CameraCapturedPicture,
} from 'expo-camera';
import { Image } from 'expo-image';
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
  TextInput,
  View,
  type ScrollViewInstance,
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
import { clockOf } from '@/components/daily/entryFormat';
import { useKeyboardHeight } from '@/components/team/useKeyboardHeight';
import { GalleryPickError, pickFromGallery } from '@/gallery/pickMedia';
import { tg } from '@/i18n/dg';
import { td } from '@/i18n/td';
import { useCachedActivity } from '@/queue/hooks';
import { discardMedia, mimeTypeForUri, saveEntry } from '@/queue/save';
import { colors, fonts, radii, spacing } from '@/theme';

type Captured = {
  uri: string;
  mimeType: string;
  capturedAt: string | null;
  displayCapturedAt: string | null;
  fromGallery: boolean;
};

/** Handles camera permission states, live viewfinder/preview, gallery pick, optional note, and outbox save. */
export default function PhotoRecordScreen() {
  const { activityId, promptId } = useLocalSearchParams<{
    activityId: string;
    promptId?: string;
  }>();
  const insets = useSafeAreaInsets();
  const bottomPadding = Math.max(spacing.xl, insets.bottom + spacing.lg);
  const keyboardHeight = useKeyboardHeight();
  const { activity, loading } = useCachedActivity(activityId, promptId);
  const [permission, requestPermission, getPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView>(null);
  const scrollRef = useRef<ScrollViewInstance>(null);
  const [photo, setPhoto] = useState<Captured | null>(null);
  const [cameraReady, setCameraReady] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [selectingGallery, setSelectingGallery] = useState(false);
  const [note, setNote] = useState('');
  const [noteFocused, setNoteFocused] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const photoUri = useRef<string | null>(null);
  const captureTask = useRef<Promise<void> | null>(null);
  // Wait for any active capture to finish, then unlink temp camera files (never delete user gallery assets).
  const leaveGuard = useRecordLeaveGuard(
    Boolean(photo || capturing),
    async () => {
      await captureTask.current;
      if (photoUri.current && !photo?.fromGallery) {
        discardMedia(photoUri.current);
      }
      photoUri.current = null;
    },
  );

  // Keep the caption field above the keyboard once it opens.
  useEffect(() => {
    if (!noteFocused || keyboardHeight <= 0) {
      return;
    }
    const timer = setTimeout(() => {
      scrollRef.current?.scrollToEnd({ animated: true });
    }, 80);
    return () => clearTimeout(timer);
  }, [noteFocused, keyboardHeight]);

  // Re-check camera permission on screen focus and AppState 'active' in case the user toggled it in OS Settings.
  useFocusEffect(
    useCallback(() => {
      const refresh = () => {
        void getPermission().catch(() => setError(td('record.camera.error')));
      };
      refresh();
      const subscription = AppState.addEventListener('change', (state) => {
        if (state === 'active') {
          refresh();
        }
      });
      return () => subscription.remove();
    }, [getPermission]),
  );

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

  if (!activity.captureTypes.includes('photo')) {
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

  /** Captures a still photo at 0.7 quality and keeps track of the task so leaveGuard can await it. */
  const takePhoto = async () => {
    if (!cameraRef.current || !cameraReady || capturing) {
      return;
    }
    setCapturing(true);
    setError(null);
    const task = (async () => {
      try {
        const result: CameraCapturedPicture | undefined =
          await cameraRef.current?.takePictureAsync({ quality: 0.7 });
        if (!result?.uri) {
          throw new Error('photo_missing');
        }
        photoUri.current = result.uri;
        const now = new Date().toISOString();
        setPhoto({
          uri: result.uri,
          mimeType: mimeTypeForUri(result.uri, 'photo'),
          capturedAt: null, // fresh camera shots use save time on the server; gallery picks carry EXIF
          displayCapturedAt: now,
          fromGallery: false,
        });
        setCameraReady(false);
      } catch {
        setError(td('record.photo.captureError'));
      } finally {
        setCapturing(false);
      }
    })();
    captureTask.current = task;
    await task;
    captureTask.current = null;
  };

  /** Picks a photo from the device gallery, discarding any previous unsaved camera shot. */
  const chooseFromGallery = async () => {
    if (selectingGallery || capturing) {
      return;
    }
    setSelectingGallery(true);
    setError(null);
    try {
      const selected = await pickFromGallery('photo');
      if (!selected) {
        return;
      }
      if (photoUri.current && !photo?.fromGallery) {
        discardMedia(photoUri.current);
      }
      photoUri.current = selected.uri;
      setPhoto({
        uri: selected.uri,
        mimeType: selected.mimeType,
        capturedAt: selected.capturedAt,
        displayCapturedAt: selected.capturedAt,
        fromGallery: true,
      });
      setNote(''); // wipe note when swapping in a different photo
      setCameraReady(false);
    } catch (cause) {
      setError(
        cause instanceof GalleryPickError
          ? cause.message
          : td('record.photo.captureError'),
      );
    } finally {
      setSelectingGallery(false);
    }
  };

  // Gallery selections use copyOnly so the outbox copies instead of moving the user's original file.
  const save = async () => {
    if (!photo || saving) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const entryId = await saveEntry({
        activity,
        type: 'photo',
        body: note,
        fromGallery: photo.fromGallery,
        capturedAt: photo.capturedAt,
        mediaUris: [
          {
            uri: photo.uri,
            mimeType: photo.mimeType,
            copyOnly: photo.fromGallery,
          },
        ],
      });
      leaveGuard.allowLeave();
      router.replace({ pathname: '/record/saved', params: { id: entryId } });
    } catch {
      setError(td('record.saveError'));
      setSaving(false);
    }
  };

  // Wait until permission !== null so the denied card doesn't flash while the hook initialises.
  const showPermissionPrompt = permission !== null && !permission.granted;

  return (
    <Screen contentStyle={styles.staticContent} edges={['top']} scroll={false}>
      <StatusBar style="dark" />

      <ScrollView
        ref={scrollRef}
        contentContainerStyle={[
          styles.content,
          { paddingBottom: bottomPadding + keyboardHeight },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        style={styles.scroll}
      >
      <RecordHeader eyebrow={activity.studyTitle} title={activity.title} />

      <View style={styles.body}>
        {leaveGuard.dialog}
        <InstructionCard
          instruction={activity.instructions || td('record.noInstructions')}
          warnings={activity.warnings}
        />
        <RouteTrackingNotice activity={activity} />

        <CaptureTypeTabs
          active="photo"
          activityId={activity.id}
          promptId={activity.promptId}
          types={activity.captureTypes}
          onBeforeSwitch={leaveGuard.allowSwitch}
        />

        {photo ? (
          <View style={styles.preview}>
            <Image
              accessibilityLabel={td('entry.photoLabel')}
              contentFit="cover"
              source={{ uri: photo.uri }}
              style={styles.photo}
            />
            {photo.displayCapturedAt ? (
              <View style={styles.capturedBadge}>
                <Ionicons name="time-outline" size={14} color={colors.white} />
                <Text style={styles.capturedBadgeText}>
                  {td('record.photo.capturedAt', {
                    time: clockOf(photo.displayCapturedAt),
                  })}
                </Text>
              </View>
            ) : null}
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                if (!photo.fromGallery) {
                  discardMedia(photo.uri);
                }
                photoUri.current = null;
                setPhoto(null);
                setError(null);
              }}
              style={({ pressed }) => [styles.retake, pressed && styles.pressed]}
            >
              <Ionicons name="refresh" size={16} color={colors.text} />
              <Text style={styles.retakeLabel}>{td('record.photo.retake')}</Text>
            </Pressable>
          </View>
        ) : showPermissionPrompt ? (
          <View style={styles.permissionCard}>
            <View style={styles.permissionIcon}>
              <Ionicons
                name="camera-outline"
                size={28}
                color={colors.primaryDark}
              />
            </View>
            <Text style={styles.permissionTitle}>
              {td('record.camera.permissionTitle')}
            </Text>
            <Text style={styles.permissionBody}>
              {td('record.camera.permissionBody')}
            </Text>
            <Button
              label={
                permission.canAskAgain
                  ? td('record.camera.openCamera')
                  : td('record.camera.openSettings')
              }
              onPress={() => {
                // Once OS blocks re-prompting ("Don't ask again"), route to app settings instead.
                if (permission.canAskAgain) {
                  void requestPermission().catch(() =>
                    setError(td('record.camera.error')),
                  );
                } else {
                  void Linking.openSettings().catch(() =>
                    setError(td('record.camera.error')),
                  );
                }
              }}
            />
            <Pressable
              accessibilityRole="button"
              disabled={selectingGallery}
              onPress={() => void chooseFromGallery()}
              style={({ pressed }) => [
                styles.galleryButton,
                styles.galleryButtonInline,
                pressed && styles.pressed,
              ]}
            >
              <Ionicons name="images-outline" size={18} color={colors.primaryDark} />
              <Text style={styles.galleryLabel}>{tg('gallery.choose')}</Text>
            </Pressable>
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
                  (!cameraReady || capturing) && styles.shutterDisabled,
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
            <Pressable
              accessibilityRole="button"
              disabled={selectingGallery || capturing}
              onPress={() => void chooseFromGallery()}
              style={({ pressed }) => [
                styles.galleryButton,
                styles.galleryButtonInline,
                (selectingGallery || capturing) && styles.shutterDisabled,
                pressed && styles.pressed,
              ]}
            >
              {selectingGallery ? (
                <ActivityIndicator color={colors.primaryDark} />
              ) : (
                <>
                  <Ionicons name="images-outline" size={18} color={colors.primaryDark} />
                  <Text style={styles.galleryLabel}>{tg('gallery.choose')}</Text>
                </>
              )}
            </Pressable>
          </View>
        )}

        {photo ? (
          <View style={styles.field}>
            <Text style={styles.label}>
              {td('record.photo.noteLabel')}{' '}
              <Text style={styles.optional}>
                {td('record.photo.noteOptional')}
              </Text>
            </Text>
            <TextInput
              accessibilityLabel={td('record.photo.noteLabel')}
              maxLength={100000}
              multiline
              onBlur={() => setNoteFocused(false)}
              onChangeText={setNote}
              onFocus={() => setNoteFocused(true)}
              placeholder={td('record.photo.notePlaceholder')}
              placeholderTextColor={colors.textMuted}
              style={styles.input}
              textAlignVertical="top"
              value={note}
            />
          </View>
        ) : null}

        {error ? <Text style={styles.error}>{error}</Text> : null}
      </View>

      <View style={styles.spacer} />

      <View style={styles.footer}>
        <Button
          disabled={!photo || saving}
          labelSize={17}
          label={saving ? td('record.saving') : td('record.save')}
          onPress={() => {
            void save();
          }}
        />
        <Text style={styles.offline}>{td('record.offlineNote')}</Text>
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
    paddingBottom: spacing.xxl,
    gap: spacing.md,
  },
  body: {
    paddingHorizontal: spacing.xl,
    gap: spacing.md,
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
  preview: {
    position: 'relative',
  },
  photo: {
    width: '100%',
    height: 280,
    borderRadius: radii.card,
    backgroundColor: colors.scanBackground,
  },
  capturedBadge: {
    position: 'absolute',
    top: spacing.md,
    left: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 6,
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill,
    backgroundColor: 'rgba(27, 36, 54, 0.78)',
  },
  capturedBadgeText: {
    fontFamily: fonts.bold,
    fontSize: 13,
    lineHeight: 18,
    color: colors.white,
  },
  retake: {
    position: 'absolute',
    right: spacing.md,
    bottom: spacing.md,
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
  },
  retakeLabel: {
    fontFamily: fonts.extrabold,
    fontSize: 14,
    lineHeight: 19,
    color: colors.text,
  },
  cameraStage: {
    gap: spacing.sm,
  },
  camera: {
    height: 280,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    borderRadius: radii.card,
    backgroundColor: colors.scanBackground,
  },
  shutter: {
    position: 'absolute',
    bottom: spacing.lg,
    width: 64,
    height: 64,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 32,
    borderWidth: 4,
    borderColor: 'rgba(255, 255, 255, 0.35)',
    backgroundColor: colors.surface,
  },
  shutterDisabled: {
    opacity: 0.6,
  },
  galleryButton: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    borderWidth: 1,
    borderColor: colors.divider,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
  },
  galleryLabel: {
    fontFamily: fonts.bold,
    fontSize: 13,
    lineHeight: 18,
    color: colors.primaryDark,
  },
  galleryButtonInline: {
    alignSelf: 'stretch',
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
  field: {
    gap: 6,
  },
  label: {
    fontFamily: fonts.bold,
    fontSize: 14,
    lineHeight: 19,
    color: colors.text,
  },
  optional: {
    fontFamily: fonts.medium,
    color: colors.textMuted,
  },
  input: {
    minHeight: 80,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: '#858EA1',
    backgroundColor: colors.surface,
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 22,
    color: colors.text,
  },
  error: {
    fontFamily: fonts.semibold,
    fontSize: 14,
    lineHeight: 20,
    color: '#9B1C1C',
  },
  spacer: {
    flexGrow: 1,
  },
  footer: {
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    gap: spacing.sm,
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
