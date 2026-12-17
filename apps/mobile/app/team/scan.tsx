// Camera QR scanner for pairing a researcher phone with a team field diary study.

import { Ionicons } from '@expo/vector-icons';
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useRef, useState } from 'react';
import { ActivityIndicator, Linking, StyleSheet, Text, View } from 'react-native';

import { BackButton } from '@/components/BackButton';
import { Button } from '@/components/Button';
import { Pill } from '@/components/Pill';
import { Screen } from '@/components/Screen';
import { tj } from '@/i18n/tj';
import { tt } from '@/i18n/tt';
import { teamHref } from '@/team/navigation';
import { pairTeamDevice, parseTeamQrPayload } from '@/team/pairing';
import { colors, fonts, spacing, typography } from '@/theme';

/** Scans a `fieldnote-team:<code>` QR payload and pairs the device with the study. */
export default function TeamScanScreen() {
  const handleBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace(teamHref('/team'));
    }
  };
  const [permission, requestPermission] = useCameraPermissions();
  const [error, setError] = useState<string | null>(null);
  const [pairing, setPairing] = useState(false);
  const [canRetry, setCanRetry] = useState(false);
  const handled = useRef(false);

  const handleBarcode = async (result: BarcodeScanningResult) => {
    if (handled.current || pairing) {
      return;
    }

    const code = parseTeamQrPayload(result.data);
    if (!code) {
      setError(tt('team.scan.invalid'));
      return;
    }

    handled.current = true;
    setCanRetry(false);
    setError(null);
    setPairing(true);

    const outcome = await pairTeamDevice(code);
    if (outcome.ok) {
      router.replace(teamHref(`/team/${outcome.studyId}`));
      return;
    }

    setPairing(false);
    setCanRetry(true);
    setError(outcome.message);
  };

  const resetScanner = () => {
    handled.current = false;
    setCanRetry(false);
    setError(null);
  };

  const showCamera = permission?.granted === true;

  return (
    <Screen
      backgroundColor={colors.scanBackgroundDeep}
      contentStyle={styles.content}
      scroll={false}
    >
      <StatusBar style="light" />

      <View style={styles.header}>
        <BackButton onDark onPress={handleBack} />
        <Text style={styles.headerTitle}>{tt('team.scan.title')}</Text>
        <View style={styles.headerSpacer} />
      </View>

      <Text style={styles.instruction}>{tt('team.scan.instruction')}</Text>

      <View style={styles.captureArea}>
        <View style={styles.frame}>
          <View style={[styles.corner, styles.cornerTopLeft]} />
          <View style={[styles.corner, styles.cornerTopRight]} />
          <View style={[styles.corner, styles.cornerBottomLeft]} />
          <View style={[styles.corner, styles.cornerBottomRight]} />

          {showCamera ? (
            <View style={styles.cameraClip}>
              <CameraView
                barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                facing="back"
                onBarcodeScanned={(scanResult) => {
                  void handleBarcode(scanResult);
                }}
                style={StyleSheet.absoluteFill}
              />
            </View>
          ) : (
            <View style={styles.cameraPlaceholder}>
              {permission === null ? (
                <>
                  <ActivityIndicator color={colors.primary} size="small" />
                  <Text style={styles.cameraLabel}>{tt('team.scan.reading')}</Text>
                </>
              ) : (
                <>
                  <Ionicons name="camera-outline" size={40} color={colors.textMuted} />
                  <Text style={styles.cameraLabel}>
                    {permission.canAskAgain
                      ? tj('scan.permissionBody')
                      : tj('scan.permissionDenied')}
                  </Text>
                </>
              )}
            </View>
          )}
        </View>

        {showCamera ? (
          <Pill tone="onDark" icon={<ActivityIndicator color={colors.white} size="small" />}>
            {pairing ? tt('team.scan.pairing') : tt('team.scan.reading')}
          </Pill>
        ) : null}

        {permission !== null && !permission.granted ? (
          <Button
            label={
              permission.canAskAgain ? tj('scan.enableCamera') : tj('scan.openSettings')
            }
            onDark
            onPress={() => {
              if (permission.canAskAgain) {
                void requestPermission();
              } else {
                void Linking.openSettings();
              }
            }}
          />
        ) : null}
      </View>

      <View style={styles.spacer} />

      {error ? (
        <View style={styles.errorBox}>
          <Text style={styles.error}>{error}</Text>
          {canRetry && !pairing ? (
            <Button
              label={tt('team.scan.retry')}
              onDark
              onPress={resetScanner}
              variant="secondary"
            />
          ) : null}
        </View>
      ) : null}

      <View style={styles.footer}>
        <Text style={styles.note}>{tt('team.scan.note')}</Text>
        <Button
          label={tt('team.writeCode')}
          variant="secondary"
          onDark
          icon={<Ionicons name="keypad-outline" size={22} color={colors.white} />}
          onPress={() => router.replace(teamHref('/team/code'))}
        />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xxl,
    gap: 20,
  },
  header: {
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerTitle: {
    fontFamily: fonts.bold,
    fontSize: 16,
    lineHeight: 22,
    color: colors.white,
  },
  headerSpacer: {
    width: 48,
    height: 48,
  },
  instruction: {
    ...typography.bodyLarge,
    fontFamily: fonts.bold,
    lineHeight: 24,
    textAlign: 'center',
    color: colors.white,
    marginTop: spacing.lg,
  },
  captureArea: {
    alignItems: 'center',
    gap: spacing.xl,
    marginTop: spacing.sm,
  },
  frame: {
    width: 272,
    height: 272,
    justifyContent: 'center',
    alignItems: 'center',
  },
  corner: {
    position: 'absolute',
    zIndex: 1,
    width: 48,
    height: 48,
    borderColor: colors.white,
  },
  cornerTopLeft: {
    top: 0,
    left: 0,
    borderTopWidth: 5,
    borderLeftWidth: 5,
    borderTopLeftRadius: 20,
  },
  cornerTopRight: {
    top: 0,
    right: 0,
    borderTopWidth: 5,
    borderRightWidth: 5,
    borderTopRightRadius: 20,
  },
  cornerBottomLeft: {
    bottom: 0,
    left: 0,
    borderBottomWidth: 5,
    borderLeftWidth: 5,
    borderBottomLeftRadius: 20,
  },
  cornerBottomRight: {
    bottom: 0,
    right: 0,
    borderBottomWidth: 5,
    borderRightWidth: 5,
    borderBottomRightRadius: 20,
  },
  cameraClip: {
    width: 200,
    height: 200,
    overflow: 'hidden',
    borderRadius: 6,
    backgroundColor: colors.scanBackground,
  },
  cameraPlaceholder: {
    width: 200,
    height: 200,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    backgroundColor: colors.surface,
  },
  cameraLabel: {
    fontFamily: fonts.medium,
    fontSize: 14,
    lineHeight: 19,
    textAlign: 'center',
    color: colors.textMuted,
    paddingHorizontal: spacing.lg,
  },
  spacer: {
    flexGrow: 1,
  },
  errorBox: {
    gap: spacing.md,
  },
  error: {
    fontFamily: fonts.semibold,
    fontSize: 14,
    lineHeight: 20,
    textAlign: 'center',
    color: colors.white,
  },
  footer: {
    gap: spacing.md,
  },
  note: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 21,
    textAlign: 'center',
    color: colors.scanTextMuted,
  },
});
