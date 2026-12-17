// Freehand drawing capture screen (/record/drawing), with optional camera or gallery background.
// Rasterises SVG strokes to a PNG via view-shot and queues both drawing and background offline.

import { Ionicons } from '@expo/vector-icons';
import {
  CameraView,
  useCameraPermissions,
  type CameraCapturedPicture,
} from 'expo-camera';
import * as ImagePicker from 'expo-image-picker';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { File } from 'expo-file-system';
import { StatusBar } from 'expo-status-bar';
import { captureRef } from 'react-native-view-shot';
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
  type HostInstance,
  type ScrollViewInstance,
  useWindowDimensions,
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
import { useKeyboardHeight } from '@/components/team/useKeyboardHeight';
import { ta } from '@/i18n/ta';
import { td } from '@/i18n/td';
import { useCachedActivity } from '@/queue/hooks';
import { discardMedia, mimeTypeForUri, saveEntry } from '@/queue/save';
import type { MediaSource } from '@/queue/save';
import type { PromptActivity } from '@/queue/types';
import { colors, fonts, radii, spacing } from '@/theme';
import { DrawingCanvas } from '@/drawing/DrawingCanvas';
import {
  MAX_POINTS,
  canAddPoint,
  clear,
  push,
  simplify,
  undo,
  type Stroke,
} from '@/drawing/strokes';
import { DRAWING_COLORS, DRAWING_WIDTHS, DrawingToolbar } from '@/drawing/DrawingToolbar';

type BackgroundPhoto = {
  uri: string;
  mimeType: string;
  width: number;
  height: number;
  fromGallery: boolean;
};

type RecordStage = 'background' | 'camera' | 'drawing';

const IMAGE_MIME_TYPES = new Set([
  'image/gif',
  'image/heic',
  'image/heif',
  'image/jpeg',
  'image/webp',
]);

// Total sampled points across all strokes so we can enforce MAX_POINTS.
function pointCount(strokes: readonly Stroke[]): number {
  return strokes.reduce((total, stroke) => total + stroke.points.length, 0);
}

// Delegate temp-file extension detection to the shared queue helper.
function cameraMimeType(uri: string): string {
  return mimeTypeForUri(uri, 'photo');
}

/** Normalises the picked gallery asset's MIME type, falling back to the URI extension when Expo omits it. */
function selectedImageMimeType(asset: ImagePicker.ImagePickerAsset): string {
  if (asset.mimeType) {
    return asset.mimeType.toLowerCase();
  }
  const lower = asset.uri.split('?')[0]?.toLowerCase() ?? '';
  if (lower.endsWith('.heic')) {
    return 'image/heic';
  }
  if (lower.endsWith('.heif')) {
    return 'image/heif';
  }
  if (lower.endsWith('.webp')) {
    return 'image/webp';
  }
  if (lower.endsWith('.gif')) {
    return 'image/gif';
  }
  if (lower.endsWith('.png')) {
    return 'image/png';
  }
  return 'image/jpeg';
}

/** Scales the exported PNG so its longest edge is 1000 px while keeping the canvas aspect ratio. */
function captureDimensions(aspectRatio: number): { width: number; height: number } {
  return aspectRatio >= 1
    ? { width: 1000, height: Math.max(1, Math.round(1000 / aspectRatio)) }
    : { width: Math.max(1, Math.round(1000 * aspectRatio)), height: 1000 };
}

// Order matters: the stroke PNG goes first, optional background photo second.
function saveImageSources(
  drawingUri: string,
  photo: BackgroundPhoto | null,
): MediaSource[] {
  return [
    { uri: drawingUri, mimeType: 'image/png' },
    ...(photo
      ? [
          {
            uri: photo.uri,
            mimeType: photo.mimeType,
            copyOnly: photo.fromGallery,
          },
        ]
      : []),
  ];
}

// Thin wrapper to keep the save flow readable.
async function saveDrawing(
  activity: PromptActivity,
  body: string,
  mediaUris: MediaSource[],
): Promise<string> {
  return saveEntry({ activity, type: 'drawing', body, mediaUris });
}

/** Three-stage capture flow: choose background (blank/camera/gallery), shoot if needed, then draw and queue. */
export default function DrawingRecordScreen() {
  const { activityId, promptId } = useLocalSearchParams<{
    activityId: string;
    promptId?: string;
  }>();
  const insets = useSafeAreaInsets();
  const dimensions = useWindowDimensions();
  const keyboardHeight = useKeyboardHeight();
  const { activity, loading } = useCachedActivity(activityId, promptId);
  const [permission, requestPermission, getPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView>(null);
  const scrollRef = useRef<ScrollViewInstance>(null);
  const captureViewRef = useRef<HostInstance | null>(null);
  const photoUri = useRef<string | null>(null);
  const captureTask = useRef<Promise<void> | null>(null);
  const saveLock = useRef(false);
  const strokesRef = useRef<Stroke[]>([]);
  const [stage, setStage] = useState<RecordStage>('background');
  const [photo, setPhoto] = useState<BackgroundPhoto | null>(null);
  const [aspectRatio, setAspectRatio] = useState(3 / 4);
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [color, setColor] = useState<string>(DRAWING_COLORS[0].value);
  const [strokeWidth, setStrokeWidth] = useState<number>(DRAWING_WIDTHS[1].value);
  const [note, setNote] = useState('');
  const [noteFocused, setNoteFocused] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [capturingPhoto, setCapturingPhoto] = useState(false);
  const [pickingPhoto, setPickingPhoto] = useState(false);
  const [drawingActive, setDrawingActive] = useState(false);
  const [capturingDrawing, setCapturingDrawing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hasStrokes = strokes.length > 0;
  // Wait for any in-flight PNG snapshot before unlinking the temp background photo on abandon.
  const leaveGuard = useRecordLeaveGuard(hasStrokes, async () => {
    await captureTask.current;
    if (photoUri.current) {
      discardMedia(photoUri.current);
      photoUri.current = null;
    }
  });

  // Clean up any leftover temp background photo if the screen unmounts without saving.
  useEffect(() => {
    return () => {
      if (photoUri.current) {
        discardMedia(photoUri.current);
      }
    };
  }, []);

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

  // Re-check camera permission when entering the camera stage or returning from OS Settings.
  useFocusEffect(
    useCallback(() => {
      if (stage !== 'camera') {
        return;
      }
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
    }, [getPermission, stage]),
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

  if (!activity.captureTypes.includes('drawing')) {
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

  // Delete any previous background file and reset canvas to default 3:4 portrait.
  const discardPhoto = () => {
    if (photoUri.current) {
      discardMedia(photoUri.current);
      photoUri.current = null;
    }
    setPhoto(null);
    setAspectRatio(3 / 4);
  };

  // Mirror state into strokesRef so PanResponder gesture handlers never read stale strokes.
  const updateStrokes = (next: Stroke[]) => {
    strokesRef.current = next;
    setStrokes(next);
  };

  /** Opens the gallery picker for a background photo; rejects PNGs to avoid alpha-channel issues on export. */
  const selectGalleryPhoto = async () => {
    if (pickingPhoto) {
      return;
    }
    setPickingPhoto(true);
    setError(null);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: 0.9,
      });
      if (result.canceled) {
        return;
      }
      const asset = result.assets[0];
      if (!asset?.uri) {
        throw new Error('gallery_image_missing');
      }
      const mimeType = selectedImageMimeType(asset);
      if (mimeType === 'image/png') {
        setError(td('record.drawing.pngBackgroundUnsupported'));
        return;
      }
      if (!IMAGE_MIME_TYPES.has(mimeType)) {
        setError(td('record.drawing.imageUnsupported'));
        return;
      }
      // Only delete camera temp captures on abandon; gallery picks belong to the user.
      discardPhoto();
      if (asset.width > 0 && asset.height > 0) {
        setAspectRatio(asset.width / asset.height);
      }
      setPhoto({
        uri: asset.uri,
        mimeType,
        width: asset.width,
        height: asset.height,
        fromGallery: true,
      });
      setStage('drawing');
    } catch {
      setError(td('record.drawing.galleryError'));
    } finally {
      setPickingPhoto(false);
    }
  };

  /** Takes a background photo at 0.8 quality and locks canvas aspect ratio to the captured frame. */
  const takeBackgroundPhoto = async () => {
    if (!cameraRef.current || !cameraReady || capturingPhoto) {
      return;
    }
    setCapturingPhoto(true);
    setError(null);
    try {
      const result: CameraCapturedPicture | undefined =
        await cameraRef.current.takePictureAsync({ quality: 0.8 });
      if (!result?.uri || result.width <= 0 || result.height <= 0) {
        throw new Error('camera_image_missing');
      }
      discardPhoto();
      photoUri.current = result.uri;
      setPhoto({
        uri: result.uri,
        mimeType: cameraMimeType(result.uri),
        width: result.width,
        height: result.height,
        fromGallery: false,
      });
      setAspectRatio(result.width / result.height);
      setCameraReady(false);
      setStage('drawing');
    } catch {
      setError(td('record.photo.captureError'));
    } finally {
      setCapturingPhoto(false);
    }
  };

  /**
   * Rasterises the drawing layer to a temp PNG, verifies it isn't empty, and queues it offline.
   * Uses saveLock alongside state because rapid double-taps can fire before React re-renders.
   */
  const save = async () => {
    if (!hasStrokes || saveLock.current || !captureViewRef.current) {
      return;
    }
    saveLock.current = true;
    setSaving(true);
    setCapturingDrawing(true);
    setError(null);

    const task = (async () => {
      let drawingUri: string | null = null;
      try {
        // The exported PNG keeps the same ratio as the photo-backed canvas.
        const output = captureDimensions(aspectRatio);
        drawingUri = await captureRef(captureViewRef, {
          format: 'png',
          result: 'tmpfile',
          width: output.width,
          height: output.height,
        });
        const drawingFile = new File(drawingUri);
        if (!drawingFile.exists || (drawingFile.info().size ?? drawingFile.size) <= 0) {
          throw new Error('drawing_image_empty');
        }
      } catch {
        if (drawingUri) {
          discardMedia(drawingUri);
        }
        setError(td('record.drawing.captureError'));
        setCapturingDrawing(false);
        setSaving(false);
        saveLock.current = false;
        return;
      }

      if (!drawingUri) {
        setError(td('record.drawing.captureError'));
        setCapturingDrawing(false);
        setSaving(false);
        saveLock.current = false;
        return;
      }

      setCapturingDrawing(false);
      try {
        const entryId = await saveDrawing(
          activity,
          note,
          saveImageSources(drawingUri, photo),
        );
        // saveEntry now owns the media files; clear ref so unmount cleanup won't unlink them.
        photoUri.current = null;
        leaveGuard.allowLeave();
        router.replace({ pathname: '/record/saved', params: { id: entryId } });
      } catch {
        if (drawingUri) {
          discardMedia(drawingUri);
        }
        setError(td('record.saveError'));
        setSaving(false);
        saveLock.current = false;
      }
    })();
    captureTask.current = task;
    await task;
    captureTask.current = null;
  };

  const cameraPermissionNeeded = permission !== null && !permission.granted;
  const availableWidth = Math.max(160, dimensions.width - spacing.xl * 2);
  // Keep enough vertical room for the header, toolbar, and caption field without scrolling on Pixel 8.
  const maxCanvasHeight = Math.max(
    180,
    Math.min(240, dimensions.height - insets.top - insets.bottom - 590),
  );
  const canvasHeight = Math.min(availableWidth / aspectRatio, maxCanvasHeight);
  const canvasWidth = canvasHeight * aspectRatio;

  return (
    <Screen scroll={false} contentStyle={styles.staticContent} edges={['top']}>
      <StatusBar style="dark" />
      {leaveGuard.dialog}
      <RecordHeader eyebrow={activity.studyTitle} title={activity.title} />

      <ScrollView
        ref={scrollRef}
        contentContainerStyle={[
          styles.body,
          {
            paddingBottom:
              Math.max(spacing.xxl, insets.bottom + spacing.lg) + keyboardHeight,
          },
        ]}
        keyboardShouldPersistTaps="handled"
        style={styles.scroll}
        scrollEnabled={!drawingActive}
        showsVerticalScrollIndicator={false}
      >
        <InstructionCard
          instruction={activity.instructions || td('record.noInstructions')}
          warnings={activity.warnings}
        />
        <RouteTrackingNotice activity={activity} />
        <CaptureTypeTabs
          active="drawing"
          activityId={activity.id}
          promptId={activity.promptId}
          types={activity.captureTypes}
          onBeforeSwitch={leaveGuard.allowSwitch}
        />

        {stage === 'background' ? (
          <View style={styles.choiceGroup}>
            <Text style={styles.choiceTitle}>{td('record.drawing.backgroundTitle')}</Text>
            <Text style={styles.help}>{td('record.drawing.help')}</Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                discardPhoto();
                setAspectRatio(3 / 4);
                setStage('drawing');
              }}
              style={({ pressed }) => [styles.choiceButton, pressed && styles.pressed]}
            >
              <Ionicons name="document-outline" size={20} color={colors.primaryDark} />
              <Text style={styles.choiceLabel}>{td('record.drawing.blank')}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setError(null);
                setCameraReady(false);
                setStage('camera');
              }}
              style={({ pressed }) => [styles.choiceButton, pressed && styles.pressed]}
            >
              <Ionicons name="camera-outline" size={20} color={colors.primaryDark} />
              <Text style={styles.choiceLabel}>{td('record.drawing.takePhoto')}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={pickingPhoto}
              onPress={() => void selectGalleryPhoto()}
              style={({ pressed }) => [
                styles.choiceButton,
                pickingPhoto && styles.disabled,
                pressed && styles.pressed,
              ]}
            >
              {pickingPhoto ? (
                <ActivityIndicator color={colors.primaryDark} />
              ) : (
                <Ionicons name="images-outline" size={20} color={colors.primaryDark} />
              )}
              <Text style={styles.choiceLabel}>{td('record.drawing.choosePhoto')}</Text>
            </Pressable>
          </View>
        ) : null}

        {stage === 'camera' ? (
          <View style={styles.cameraStage}>
            {permission === null ? (
              <ActivityIndicator color={colors.primaryDark} />
            ) : cameraPermissionNeeded ? (
              <View style={styles.permissionCard}>
                <Ionicons name="camera-outline" size={28} color={colors.primaryDark} />
                <Text style={styles.choiceTitle}>{td('record.camera.permissionTitle')}</Text>
                <Text style={styles.help}>{td('record.camera.permissionBody')}</Text>
                <Button
                  label={
                    permission.canAskAgain
                      ? td('record.camera.openCamera')
                      : td('record.camera.openSettings')
                  }
                  onPress={() => {
                    // Fall back to OS settings once camera permission was permanently denied.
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
              </View>
            ) : (
              <View style={styles.camera}>
                <CameraView
                  facing="back"
                  onCameraReady={() => setCameraReady(true)}
                  onMountError={() => setError(td('record.camera.error'))}
                  ref={cameraRef}
                  style={StyleSheet.absoluteFill}
                />
              </View>
            )}
            <View style={styles.cameraActions}>
              <Pressable
                accessibilityRole="button"
                onPress={() => setStage('background')}
                style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
              >
                <Text style={styles.secondaryLabel}>{ta('common.cancel')}</Text>
              </Pressable>
              {!cameraPermissionNeeded && permission?.granted ? (
                <Pressable
                  accessibilityLabel={td('record.photo.shutter')}
                  accessibilityRole="button"
                  disabled={!cameraReady || capturingPhoto}
                  onPress={() => void takeBackgroundPhoto()}
                  style={({ pressed }) => [
                    styles.shutter,
                    (!cameraReady || capturingPhoto) && styles.disabled,
                    pressed && styles.pressed,
                  ]}
                >
                  {capturingPhoto ? (
                    <ActivityIndicator color={colors.text} />
                  ) : (
                    <Ionicons name="camera" size={24} color={colors.text} />
                  )}
                  <Text style={styles.shutterLabel}>{td('record.drawing.takePhoto')}</Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        ) : null}

        {stage === 'drawing' ? (
          <View style={styles.drawingStage}>
            <DrawingCanvas
              aspectRatio={aspectRatio}
              backgroundUri={photo?.uri ?? null}
              color={color}
              height={canvasHeight}
              onAddPoint={(currentPoints) => {
                const allowed =
                  pointCount(strokesRef.current) + currentPoints < MAX_POINTS;
                if (!allowed) {
                  setError(td('record.drawing.full'));
                }
                return allowed;
              }}
              onDrawingActive={setDrawingActive}
              onFinishStroke={(stroke) => {
                // 0.0015 normalised RDP tolerance trims redundant points without flattening curves.
                const completed = {
                  ...stroke,
                  points: simplify(stroke.points, 0.0015),
                };
                updateStrokes(push(strokesRef.current, completed));
              }}
              onImageLoad={(imageWidth, imageHeight) => {
                setAspectRatio(imageWidth / imageHeight);
              }}
              onStartStroke={() => {
                if (!canAddPoint(strokesRef.current)) {
                  setError(td('record.drawing.full'));
                  return false;
                }
                setError(null);
                return true;
              }}
              captureViewRef={captureViewRef}
              strokeWidth={strokeWidth}
              strokes={strokes}
              width={canvasWidth}
            />
            <DrawingToolbar
              canUndo={hasStrokes}
              color={color}
              onClear={() => updateStrokes(clear(strokesRef.current))}
              onColorChange={setColor}
              onUndo={() => updateStrokes(undo(strokesRef.current))}
              onWidthChange={setStrokeWidth}
              width={strokeWidth}
            />
            <View style={styles.field}>
              <Text style={styles.label}>{td('record.drawing.noteLabel')}</Text>
              <Text style={styles.help}>{td('record.drawing.noteHelp')}</Text>
              <TextInput
                accessibilityLabel={td('record.drawing.noteLabel')}
                maxLength={100000}
                multiline
                onBlur={() => setNoteFocused(false)}
                onChangeText={setNote}
                onFocus={() => setNoteFocused(true)}
                placeholder={td('record.drawing.notePlaceholder')}
                placeholderTextColor={colors.textMuted}
                style={styles.input}
                textAlignVertical="top"
                value={note}
              />
            </View>
            {/* Place Save below the caption in the scroll flow so Anular/Limpar tudo never sit under a fixed footer. */}
            <View style={styles.inlineSave}>
              {error ? <Text style={styles.error}>{error}</Text> : null}
              <Button
                disabled={!hasStrokes || saving || drawingActive}
                labelSize={17}
                label={
                  capturingDrawing
                    ? td('record.drawing.preparing')
                    : saving
                      ? td('record.saving')
                      : td('record.save')
                }
                onPress={() => void save()}
              />
              <Text style={styles.offline}>{td('record.offlineNote')}</Text>
            </View>
          </View>
        ) : null}
      </ScrollView>

      {stage !== 'drawing' ? (
        <View style={[styles.footer, { paddingBottom: Math.max(spacing.md, insets.bottom) }]}>
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <Text style={styles.offline}>{td('record.offlineNote')}</Text>
        </View>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  staticContent: {
    flex: 1,
  },
  content: {
    paddingBottom: spacing.xxl,
    gap: spacing.md,
  },
  body: {
    paddingHorizontal: spacing.xl,
    gap: spacing.md,
    flexGrow: 1,
  },
  scroll: {
    flex: 1,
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
  choiceGroup: {
    gap: spacing.sm,
  },
  choiceTitle: {
    fontFamily: fonts.extrabold,
    fontSize: 17,
    lineHeight: 23,
    color: colors.text,
  },
  help: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: colors.textMuted,
  },
  choiceButton: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    borderWidth: 1,
    borderColor: colors.divider,
    borderRadius: radii.lg,
    backgroundColor: colors.surface,
  },
  choiceLabel: {
    fontFamily: fonts.bold,
    fontSize: 15,
    lineHeight: 21,
    color: colors.text,
  },
  cameraStage: {
    gap: spacing.md,
  },
  camera: {
    height: 280,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.card,
    backgroundColor: colors.scanBackground,
  },
  cameraActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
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
  secondaryButton: {
    minHeight: 48,
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.divider,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
  },
  secondaryLabel: {
    fontFamily: fonts.bold,
    fontSize: 14,
    lineHeight: 19,
    color: colors.text,
  },
  shutter: {
    minHeight: 48,
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    borderRadius: radii.md,
    backgroundColor: colors.primarySoft,
  },
  shutterLabel: {
    fontFamily: fonts.bold,
    fontSize: 14,
    lineHeight: 19,
    color: colors.text,
  },
  drawingStage: {
    gap: spacing.md,
  },
  field: {
    gap: spacing.xs,
  },
  label: {
    fontFamily: fonts.bold,
    fontSize: 14,
    lineHeight: 19,
    color: colors.text,
  },
  input: {
    minHeight: 76,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 22,
    color: colors.text,
  },
  footer: {
    paddingTop: spacing.sm,
    paddingHorizontal: spacing.xl,
    gap: spacing.sm,
  },
  inlineSave: {
    paddingTop: spacing.xs,
    gap: spacing.sm,
  },
  error: {
    fontFamily: fonts.semibold,
    fontSize: 14,
    lineHeight: 20,
    color: '#9B1C1C',
  },
  offline: {
    fontFamily: fonts.regular,
    fontSize: 13,
    lineHeight: 18,
    textAlign: 'center',
    color: colors.textMuted,
  },
  disabled: {
    opacity: 0.55,
  },
  pressed: {
    opacity: 0.75,
  },
});
