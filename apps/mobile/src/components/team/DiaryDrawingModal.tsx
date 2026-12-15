// Modal for creating a freehand drawing (blank canvas or over a photo) and exporting a compact JPEG.

import { Ionicons } from '@expo/vector-icons';
import {
  CameraView,
  useCameraPermissions,
  type CameraCapturedPicture,
} from 'expo-camera';
import { File } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type HostInstance,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { captureRef } from 'react-native-view-shot';

import { BackButton } from '@/components/BackButton';
import { Button } from '@/components/Button';
import { discardDiaryMediaFile } from '@/diary';
import { DrawingCanvas } from '@/drawing/DrawingCanvas';
import { DRAWING_COLORS, DRAWING_WIDTHS, DrawingToolbar } from '@/drawing/DrawingToolbar';
import {
  MAX_POINTS,
  canAddPoint,
  clear,
  push,
  simplify,
  undo,
  type Stroke,
} from '@/drawing/strokes';
import { td } from '@/i18n/td';
import { tt } from '@/i18n/tt';
import { colors, fonts, radii, spacing } from '@/theme';

type Stage = 'background' | 'camera' | 'drawing';

function pointCount(strokes: readonly Stroke[]): number {
  return strokes.reduce((total, stroke) => total + stroke.points.length, 0);
}

function captureDimensions(aspectRatio: number): { width: number; height: number } {
  return aspectRatio >= 1
    ? { width: 1000, height: Math.max(1, Math.round(1000 / aspectRatio)) }
    : { width: Math.max(1, Math.round(1000 * aspectRatio)), height: 1000 };
}

type DiaryDrawingModalProps = {
  visible: boolean;
  onClose: () => void;
  onAttach: (uri: string, mimeType: string, isTempFile: boolean) => Promise<void>;
};

/** Drawing sheet reusing DrawingCanvas + DrawingToolbar and exporting a sharp JPEG attachment. */
export function DiaryDrawingModal({ visible, onClose, onAttach }: DiaryDrawingModalProps) {
  const insets = useSafeAreaInsets();
  const dimensions = useWindowDimensions();
  const [permission, requestPermission, getPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView>(null);
  const captureViewRef = useRef<HostInstance | null>(null);
  const compositeRef = useRef<HostInstance | null>(null);
  const strokesRef = useRef<Stroke[]>([]);
  const tempPhotoRef = useRef<string | null>(null);

  const [stage, setStage] = useState<Stage>('background');
  const [backgroundUri, setBackgroundUri] = useState<string | null>(null);
  const [aspectRatio, setAspectRatio] = useState(3 / 4);
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [color, setColor] = useState<string>(DRAWING_COLORS[0].value);
  const [strokeWidth, setStrokeWidth] = useState<number>(DRAWING_WIDTHS[1].value);
  const [cameraReady, setCameraReady] = useState(false);
  const [capturingPhoto, setCapturingPhoto] = useState(false);
  const [pickingPhoto, setPickingPhoto] = useState(false);
  const [drawingActive, setDrawingActive] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible || stage !== 'camera') {
      return;
    }
    void getPermission().catch(() => undefined);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void getPermission().catch(() => undefined);
      }
    });
    return () => sub.remove();
  }, [getPermission, stage, visible]);

  const cleanupTempPhoto = () => {
    if (tempPhotoRef.current) {
      discardDiaryMediaFile(tempPhotoRef.current);
      tempPhotoRef.current = null;
    }
  };

  const resetAll = () => {
    cleanupTempPhoto();
    strokesRef.current = [];
    setStrokes([]);
    setBackgroundUri(null);
    setAspectRatio(3 / 4);
    setStage('background');
    setError(null);
  };

  const handleClose = () => {
    if (attaching) {
      return;
    }
    resetAll();
    onClose();
  };

  const updateStrokes = (next: Stroke[]) => {
    strokesRef.current = next;
    setStrokes(next);
  };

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
      if (result.canceled || !result.assets[0]?.uri) {
        return;
      }
      const asset = result.assets[0];
      cleanupTempPhoto();
      setBackgroundUri(asset.uri);
      if (asset.width > 0 && asset.height > 0) {
        setAspectRatio(asset.width / asset.height);
      }
      setStage('drawing');
    } catch {
      setError(td('record.drawing.galleryError'));
    } finally {
      setPickingPhoto(false);
    }
  };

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
      cleanupTempPhoto();
      tempPhotoRef.current = result.uri;
      setBackgroundUri(result.uri);
      setAspectRatio(result.width / result.height);
      setCameraReady(false);
      setStage('drawing');
    } catch {
      setError(td('record.photo.captureError'));
    } finally {
      setCapturingPhoto(false);
    }
  };

  const exportAndAttach = async () => {
    if (strokes.length === 0 || attaching) {
      return;
    }
    const targetRef = backgroundUri ? compositeRef : captureViewRef;
    if (!targetRef.current) {
      return;
    }

    setAttaching(true);
    setError(null);
    let drawingUri: string | null = null;
    try {
      const output = captureDimensions(aspectRatio);
      drawingUri = await captureRef(targetRef, {
        format: 'jpg',
        quality: 0.85,
        result: 'tmpfile',
        width: output.width,
        height: output.height,
      });
      const drawingFile = new File(drawingUri);
      if (!drawingFile.exists || (drawingFile.info().size ?? drawingFile.size) <= 0) {
        throw new Error('drawing_image_empty');
      }
      await onAttach(drawingUri, 'image/jpeg', true);
      resetAll();
      onClose();
    } catch (cause) {
      if (drawingUri) {
        discardDiaryMediaFile(drawingUri);
      }
      setError(
        cause instanceof Error && cause.message
          ? cause.message
          : td('record.drawing.captureError'),
      );
    } finally {
      setAttaching(false);
    }
  };

  const availableWidth = Math.max(160, dimensions.width - spacing.xl * 2);
  const maxCanvasHeight = Math.max(
    220,
    dimensions.height - insets.top - insets.bottom - 380,
  );
  const canvasHeight = Math.min(availableWidth / aspectRatio, maxCanvasHeight);
  const canvasWidth = canvasHeight * aspectRatio;
  const cameraPermissionNeeded = permission !== null && !permission.granted;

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
          <Text style={styles.title}>{tt('note.media.drawingTitle')}</Text>
          <View style={styles.headerSpacer} />
        </View>

        <ScrollView
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
          scrollEnabled={!drawingActive}
          showsVerticalScrollIndicator={false}
        >
          {stage === 'background' ? (
            <View style={styles.choiceGroup}>
              <Text style={styles.choiceTitle}>{td('record.drawing.backgroundTitle')}</Text>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  cleanupTempPhoto();
                  setBackgroundUri(null);
                  setAspectRatio(3 / 4);
                  setStage('drawing');
                }}
                style={({ pressed }) => [styles.choiceButton, pressed && styles.pressed]}
              >
                <Ionicons name="document-outline" size={20} color={colors.primaryDark} />
                <Text style={styles.choiceLabel}>{tt('note.media.drawingBlank')}</Text>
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
                <Text style={styles.choiceLabel}>{tt('note.media.drawingCamera')}</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={pickingPhoto}
                onPress={() => {
                  void selectGalleryPhoto();
                }}
                style={({ pressed }) => [styles.choiceButton, pressed && styles.pressed]}
              >
                {pickingPhoto ? (
                  <ActivityIndicator color={colors.primaryDark} />
                ) : (
                  <Ionicons name="images-outline" size={20} color={colors.primaryDark} />
                )}
                <Text style={styles.choiceLabel}>{tt('note.media.drawingGallery')}</Text>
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
                <Button
                  label={tt('note.cancel')}
                  onPress={() => setStage('background')}
                  style={styles.flexOne}
                  variant="secondary"
                />
                {!cameraPermissionNeeded && permission?.granted ? (
                  <Button
                    disabled={!cameraReady || capturingPhoto}
                    label={tt('note.media.drawingCamera')}
                    onPress={() => {
                      void takeBackgroundPhoto();
                    }}
                    style={styles.flexOne}
                  />
                ) : null}
              </View>
            </View>
          ) : null}

          {stage === 'drawing' ? (
            <View style={styles.drawingStage}>
              <View collapsable={false} ref={compositeRef} style={styles.canvasSnapshotWrap}>
                <DrawingCanvas
                  aspectRatio={aspectRatio}
                  backgroundUri={backgroundUri}
                  captureViewRef={captureViewRef}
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
                  strokeWidth={strokeWidth}
                  strokes={strokes}
                  width={canvasWidth}
                />
              </View>

              <DrawingToolbar
                canUndo={strokes.length > 0}
                color={color}
                onClear={() => updateStrokes(clear(strokesRef.current))}
                onColorChange={setColor}
                onUndo={() => updateStrokes(undo(strokesRef.current))}
                onWidthChange={setStrokeWidth}
                width={strokeWidth}
              />
            </View>
          ) : null}

          {error ? <Text style={styles.error}>{error}</Text> : null}
        </ScrollView>

        {stage === 'drawing' ? (
          <View style={styles.footer}>
            <Button
              disabled={strokes.length === 0 || attaching || drawingActive}
              label={attaching ? tt('note.media.attaching') : tt('note.media.attachAction')}
              onPress={() => {
                void exportAndAttach();
              }}
            />
          </View>
        ) : null}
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
    flexGrow: 1,
    gap: spacing.md,
    paddingBottom: spacing.md,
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
    height: 300,
    borderRadius: radii.card,
    overflow: 'hidden',
    backgroundColor: colors.scanBackground,
  },
  cameraActions: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  flexOne: {
    flex: 1,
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
  drawingStage: {
    gap: spacing.md,
    alignItems: 'center',
  },
  canvasSnapshotWrap: {
    alignSelf: 'center',
    borderRadius: radii.md,
    overflow: 'hidden',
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
  pressed: {
    opacity: 0.78,
  },
});
