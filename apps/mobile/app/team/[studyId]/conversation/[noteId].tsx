// Live conversation recording screen (/team/[studyId]/conversation/[noteId]) with timestamped marks.

import { Ionicons } from '@expo/vector-icons';
import NetInfo from '@react-native-community/netinfo';
import * as Crypto from 'expo-crypto';
import * as Location from 'expo-location';
import {
  RecordingPresets,
  getRecordingPermissionsAsync,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
} from 'expo-audio';
import { router, useFocusEffect, useLocalSearchParams, usePreventRemove } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { BackButton } from '@/components/BackButton';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Screen } from '@/components/Screen';
import { ConfirmSheet } from '@/components/account/ConfirmSheet';
import { Note } from '@/components/account/Note';
import {
  addMark,
  defaultConversationTitle,
  discardDiaryMediaFile,
  ensureDefaultLocalTab,
  formatMarkOffset,
  listStudyTabs,
  mimeTypeForDiaryUri,
  removeMark,
  saveLocalNote,
  stageDiaryMedia,
  syncStudy,
  updateMarkText,
  type DiaryMark,
} from '@/diary';
import { td } from '@/i18n/td';
import { tt } from '@/i18n/tt';
import { teamHref } from '@/team/navigation';
import { getTeamSession, type TeamSession } from '@/team/session';
import { colors, fonts, radii, spacing } from '@/theme';
import { fetchCurrentWeather } from '@/weather/openMeteo';

type Phase = 'idle' | 'recording' | 'paused' | 'stopping' | 'finishing';

const QUICK_LOCATION_TIMEOUT_MS = 3_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

/** Records a conversation while allowing timestamped text marks, then saves and opens the note. */
export default function ConversationRecordScreen() {
  const { studyId, noteId, tabId: initialTabParam } = useLocalSearchParams<{
    studyId: string;
    noteId: string;
    tabId?: string;
  }>();

  const recorder = useAudioRecorder({
    ...RecordingPresets.HIGH_QUALITY,
    isMeteringEnabled: false,
  });
  const recorderState = useAudioRecorderState(recorder, 200);

  const [session, setSession] = useState<TeamSession | null>(null);
  const [loadedStudyId, setLoadedStudyId] = useState<string | null>(null);
  const loading = Boolean(studyId) && loadedStudyId !== studyId;
  const [permission, setPermission] = useState<
    Awaited<ReturnType<typeof getRecordingPermissionsAsync>> | null
  >(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [markDraft, setMarkDraft] = useState('');
  const [marks, setMarks] = useState<DiaryMark[]>([]);
  const [recordedUri, setRecordedUri] = useState<string | null>(null);
  const [finishedDurationMs, setFinishedDurationMs] = useState<number | null>(null);
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [titleInput, setTitleInput] = useState(() => defaultConversationTitle());
  const [saving, setSaving] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [editingMarkIndex, setEditingMarkIndex] = useState<number | null>(null);
  const [editingMarkText, setEditingMarkText] = useState('');
  const [error, setError] = useState<string | null>(null);

  const phaseRef = useRef<Phase>('idle');
  const lastDurationMsRef = useRef(0);
  const tempUriRef = useRef<string | null>(null);
  const allowLeaveRef = useRef(false);
  const startedAtIsoRef = useRef(new Date().toISOString());
  const pendingLeaveAction = useRef<(() => void) | null>(null);

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  useEffect(() => {
    if (
      (phase === 'recording' || phase === 'paused') &&
      Number.isFinite(recorderState.durationMillis) &&
      recorderState.durationMillis > lastDurationMsRef.current
    ) {
      lastDurationMsRef.current = Math.round(recorderState.durationMillis);
    }
  }, [phase, recorderState.durationMillis]);

  useEffect(() => {
    let active = true;
    if (!studyId) {
      return;
    }
    void getTeamSession(studyId)
      .then((found) => {
        if (!active) {
          return;
        }
        if (!found) {
          router.replace(teamHref('/team'));
          return;
        }
        setSession(found);
        setLoadedStudyId(studyId);
      })
      .catch(() => {
        if (active) {
          setLoadedStudyId(studyId);
        }
      });
    return () => {
      active = false;
    };
  }, [studyId]);

  const refreshPermission = useCallback(() => {
    void getRecordingPermissionsAsync()
      .then(setPermission)
      .catch(() => setError(td('record.microphone.error')));
  }, []);

  useFocusEffect(
    useCallback(() => {
      refreshPermission();
      const sub = AppState.addEventListener('change', (state) => {
        if (state === 'active') {
          refreshPermission();
        }
      });
      return () => sub.remove();
    }, [refreshPermission]),
  );

  useEffect(
    () => () => {
      if (phaseRef.current === 'recording' || phaseRef.current === 'paused') {
        void recorder.stop().catch(() => undefined);
      }
      void setAudioModeAsync({ allowsRecording: false }).catch(() => undefined);
      if (!allowLeaveRef.current && tempUriRef.current) {
        discardDiaryMediaFile(tempUriRef.current);
      }
    },
    [recorder],
  );

  const hasUnsavedSession =
    phase !== 'idle' || marks.length > 0 || recordedUri !== null;

  usePreventRemove(
    hasUnsavedSession,
    useCallback(({ repeat }) => {
      if (allowLeaveRef.current) {
        repeat();
        return;
      }
      pendingLeaveAction.current = repeat;
      setDiscardOpen(true);
    }, []),
  );

  const confirmDiscardAndLeave = async () => {
    setDiscardOpen(false);
    allowLeaveRef.current = true;
    if (phaseRef.current === 'recording' || phaseRef.current === 'paused') {
      await recorder.stop().catch(() => undefined);
      await setAudioModeAsync({ allowsRecording: false }).catch(() => undefined);
    }
    if (tempUriRef.current) {
      discardDiaryMediaFile(tempUriRef.current);
      tempUriRef.current = null;
    }
    const repeat = pendingLeaveAction.current;
    pendingLeaveAction.current = null;
    if (repeat) {
      repeat();
    } else {
      router.back();
    }
  };

  const handleStartOrResume = async () => {
    if (!permission?.granted) {
      return;
    }
    setError(null);

    if (phase === 'paused') {
      try {
        recorder.record();
        setPhase('recording');
      } catch {
        setError(td('record.audio.captureError'));
      }
      return;
    }

    if (phase !== 'idle') {
      return;
    }

    try {
      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
      });
      await recorder.prepareToRecordAsync();
      startedAtIsoRef.current = new Date().toISOString();
      lastDurationMsRef.current = 0;
      setFinishedDurationMs(null);
      recorder.record();
      setPhase('recording');
    } catch {
      setError(td('record.audio.captureError'));
      setPhase('idle');
      await setAudioModeAsync({ allowsRecording: false }).catch(() => undefined);
    }
  };

  const handlePause = () => {
    if (phase !== 'recording') {
      return;
    }
    try {
      recorder.pause();
      setPhase('paused');
    } catch {
      setError(td('record.audio.captureError'));
    }
  };

  const handleFinish = async () => {
    if (phase !== 'recording' && phase !== 'paused') {
      return;
    }
    const capturedDuration = Math.max(
      lastDurationMsRef.current,
      Number.isFinite(recorderState.durationMillis)
        ? Math.round(recorderState.durationMillis)
        : 0,
    );
    lastDurationMsRef.current = capturedDuration;
    setFinishedDurationMs(capturedDuration);
    setPhase('stopping');
    setError(null);
    try {
      await recorder.stop();
      const uri = recorder.uri;
      if (!uri) {
        throw new Error('audio_missing');
      }
      tempUriRef.current = uri;
      setRecordedUri(uri);
      setTitleInput(defaultConversationTitle());
      setPhase('finishing');
      setSaveModalOpen(true);
    } catch {
      setFinishedDurationMs(null);
      setError(td('record.audio.captureError'));
      setPhase('idle');
    } finally {
      await setAudioModeAsync({ allowsRecording: false }).catch(() => undefined);
    }
  };

  const handleAddMark = () => {
    if (phase !== 'recording' && phase !== 'paused') {
      return;
    }
    const offsetMs = Math.max(0, Math.round(recorderState.durationMillis));
    const next = addMark(marks, offsetMs, markDraft);
    if (next.length !== marks.length) {
      setMarks(next);
      setMarkDraft('');
    }
  };

  const handleSaveConversation = async () => {
    if (!studyId || !noteId || !session || !recordedUri || saving) {
      return;
    }
    setSaving(true);
    setError(null);

    try {
      const allTabs = await listStudyTabs(studyId);
      const ownTabs = allTabs.filter(
        (tab) => tab.ownerUserId === session.user.id || tab.ownerUserId === null,
      );
      let resolvedTabId =
        ownTabs.find((tab) => tab.id === initialTabParam)?.id ?? ownTabs[0]?.id ?? '';
      if (!resolvedTabId) {
        const created = await ensureDefaultLocalTab(
          studyId,
          session.user.id,
          session.user.name,
          Crypto.randomUUID(),
          tt('diary.defaultTab'),
        );
        resolvedTabId = created.id;
      }

      // Collect location + weather opportunistically only if permission is already granted.
      let latitude: number | null = null;
      let longitude: number | null = null;
      let accuracyM: number | null = null;
      let weather: Record<string, unknown> | null = null;

      try {
        const locPerm = await Location.getForegroundPermissionsAsync();
        if (locPerm.granted) {
          const pos =
            (await withTimeout(
              Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
              QUICK_LOCATION_TIMEOUT_MS,
            )) ??
            (await withTimeout(
              Location.getLastKnownPositionAsync(),
              QUICK_LOCATION_TIMEOUT_MS,
            ));
          if (
            pos &&
            Number.isFinite(pos.coords.latitude) &&
            Number.isFinite(pos.coords.longitude)
          ) {
            latitude = pos.coords.latitude;
            longitude = pos.coords.longitude;
            if (
              typeof pos.coords.accuracy === 'number' &&
              Number.isFinite(pos.coords.accuracy) &&
              pos.coords.accuracy >= 0 &&
              pos.coords.accuracy <= 100_000
            ) {
              accuracyM = Math.round(pos.coords.accuracy);
            }
            const net = await NetInfo.fetch().catch(() => null);
            if (net === null || net.isConnected !== false) {
              weather = await fetchCurrentWeather(latitude, longitude);
            }
          }
        }
      } catch {
        // Optional context never blocks saving the conversation.
      }

      const finalTitle = titleInput.trim() || defaultConversationTitle();
      await saveLocalNote({
        id: noteId,
        studyId,
        tabId: resolvedTabId,
        authorUserId: session.user.id,
        authorName: session.user.name,
        updatedByName: session.user.name,
        kind: 'conversation',
        title: finalTitle,
        body: '',
        takenAt: startedAtIsoRef.current,
        latitude,
        longitude,
        accuracyM,
        weather,
        marks,
      });

      await stageDiaryMedia({
        studyId,
        noteId,
        sourceUri: recordedUri,
        mimeType: mimeTypeForDiaryUri(recordedUri, 'audio'),
        kind: 'audio',
        updatedByName: session.user.name,
      });

      discardDiaryMediaFile(recordedUri);
      tempUriRef.current = null;
      allowLeaveRef.current = true;
      setSaveModalOpen(false);
      void syncStudy(studyId);

      router.replace(
        teamHref(
          `/team/${encodeURIComponent(studyId)}/note/${encodeURIComponent(noteId)}`,
        ),
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tt('note.media.invalid'));
      setSaving(false);
    }
  };

  if (loading || !session) {
    return (
      <Screen contentStyle={styles.loadingScreen}>
        <StatusBar style="dark" />
        <ActivityIndicator color={colors.primary} size="large" />
      </Screen>
    );
  }

  const granted = permission?.granted === true;
  const isRecordingOrPaused = phase === 'recording' || phase === 'paused';
  const displayDurationMs =
    phase === 'idle'
      ? 0
      : phase === 'stopping' || phase === 'finishing'
        ? (finishedDurationMs ?? 0)
        : recorderState.durationMillis;
  const elapsedText = formatMarkOffset(displayDurationMs);

  return (
    <Screen contentStyle={styles.content} scroll={false}>
      <StatusBar style="dark" />

      <View style={styles.header}>
        <BackButton onPress={() => router.back()} />
        <Text style={styles.headerTitle}>{tt('conversation.title')}</Text>
        <View style={styles.headerSpacer} />
      </View>

      <Note
        body={tt('conversation.keepScreenOn')}
        icon="sunny-outline"
        tone="warning"
      />

      {permission === null ? (
        <View style={styles.centerBox}>
          <ActivityIndicator color={colors.primary} />
        </View>
      ) : !granted ? (
        <Card style={styles.permissionCard}>
          <Ionicons name="mic-outline" size={32} color={colors.primaryDark} />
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
        </Card>
      ) : (
        <>
          <Card style={styles.timerCard}>
            <View style={styles.statusRow}>
              <View
                style={[
                  styles.statusDot,
                  phase === 'recording'
                    ? styles.dotRecording
                    : phase === 'paused'
                      ? styles.dotPaused
                      : phase === 'finishing' || phase === 'stopping'
                        ? styles.dotFinished
                        : styles.dotIdle,
                ]}
              />
              <Text style={styles.statusLabel}>
                {phase === 'recording'
                  ? tt('conversation.recording')
                  : phase === 'paused'
                    ? tt('conversation.paused')
                    : phase === 'stopping'
                      ? tt('conversation.finishing')
                      : phase === 'finishing'
                        ? tt('conversation.finished')
                        : tt('conversation.ready')}
              </Text>
            </View>

            <Text style={styles.timer}>{elapsedText}</Text>

            <View style={styles.controlsRow}>
              {phase === 'idle' ? (
                <Button
                  icon={<Ionicons name="mic" size={18} color={colors.white} />}
                  label={tt('conversation.record')}
                  onPress={() => {
                    void handleStartOrResume();
                  }}
                  style={styles.controlButton}
                />
              ) : phase === 'finishing' ? (
                <Button
                  icon={<Ionicons name="checkmark-circle" size={18} color={colors.white} />}
                  label={tt('conversation.saveTitle')}
                  onPress={() => setSaveModalOpen(true)}
                  style={styles.controlButton}
                />
              ) : (
                <>
                  {phase === 'recording' ? (
                    <Button
                      icon={<Ionicons name="pause" size={18} color={colors.text} />}
                      label={tt('conversation.pause')}
                      onPress={handlePause}
                      style={styles.controlButton}
                      variant="secondary"
                    />
                  ) : (
                    <Button
                      icon={<Ionicons name="mic" size={18} color={colors.white} />}
                      label={tt('conversation.record')}
                      onPress={() => {
                        void handleStartOrResume();
                      }}
                      style={styles.controlButton}
                    />
                  )}
                  <Button
                    disabled={phase === 'stopping'}
                    icon={<Ionicons name="square" size={16} color={colors.white} />}
                    label={tt('conversation.finish')}
                    onPress={() => {
                      void handleFinish();
                    }}
                    style={[styles.controlButton, styles.finishButton]}
                  />
                </>
              )}
            </View>
          </Card>

          <View style={styles.markComposer}>
            <TextInput
              accessibilityLabel={tt('conversation.markPlaceholder')}
              editable={isRecordingOrPaused}
              maxLength={2000}
              onChangeText={setMarkDraft}
              onSubmitEditing={handleAddMark}
              placeholder={tt('conversation.markPlaceholder')}
              placeholderTextColor={colors.textMuted}
              returnKeyType="done"
              style={[
                styles.markInput,
                !isRecordingOrPaused && styles.markInputDisabled,
              ]}
              submitBehavior="submit"
              value={markDraft}
            />
            <Pressable
              accessibilityLabel={tt('conversation.markAction')}
              accessibilityRole="button"
              disabled={!isRecordingOrPaused || markDraft.trim().length === 0}
              onPress={handleAddMark}
              style={({ pressed }) => [
                styles.markButton,
                (!isRecordingOrPaused || markDraft.trim().length === 0) &&
                  styles.markButtonDisabled,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.markButtonLabel}>{tt('conversation.markAction')}</Text>
            </Pressable>
          </View>

          {error ? <Text style={styles.error}>{error}</Text> : null}

          <View style={styles.marksHeader}>
            <Text style={styles.marksHeading}>{tt('conversation.marksTitle')}</Text>
            <Text style={styles.marksCount}>{marks.length}</Text>
          </View>

          <ScrollView
            contentContainerStyle={styles.marksList}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {marks.length === 0 ? (
              <Text style={styles.marksEmpty}>{tt('conversation.marksEmpty')}</Text>
            ) : (
              marks.map((mark, index) => (
                <View key={`${mark.offset_ms}-${index}`} style={styles.markRow}>
                  <View style={styles.markTimeBadge}>
                    <Text style={styles.markTimeText}>
                      {formatMarkOffset(mark.offset_ms)}
                    </Text>
                  </View>
                  <Text style={styles.markText}>{mark.text}</Text>
                  <Pressable
                    accessibilityLabel={tt('conversation.editMarkLabel')}
                    accessibilityRole="button"
                    onPress={() => {
                      setEditingMarkIndex(index);
                      setEditingMarkText(mark.text);
                    }}
                    style={({ pressed }) => [styles.markIconBtn, pressed && styles.pressed]}
                  >
                    <Ionicons name="pencil-outline" size={16} color={colors.textMuted} />
                  </Pressable>
                  <Pressable
                    accessibilityLabel={tt('conversation.deleteMarkLabel')}
                    accessibilityRole="button"
                    onPress={() => setMarks((prev) => removeMark(prev, index))}
                    style={({ pressed }) => [styles.markIconBtn, pressed && styles.pressed]}
                  >
                    <Ionicons name="trash-outline" size={16} color="#9B1C1C" />
                  </Pressable>
                </View>
              ))
            )}
          </ScrollView>
        </>
      )}

      <Modal
        animationType="fade"
        onRequestClose={() => {
          if (!saving) {
            setSaveModalOpen(false);
          }
        }}
        statusBarTranslucent
        transparent
        visible={saveModalOpen}
      >
        <View style={styles.modalOverlay}>
          <View accessibilityViewIsModal style={styles.modalCard}>
            <Text style={styles.modalTitle}>{tt('conversation.saveTitle')}</Text>
            <Text style={styles.modalLabel}>{tt('conversation.titlePrompt')}</Text>
            <TextInput
              accessibilityLabel={tt('conversation.titlePrompt')}
              editable={!saving}
              maxLength={200}
              onChangeText={setTitleInput}
              style={styles.modalInput}
              value={titleInput}
            />
            {error ? <Text style={styles.error}>{error}</Text> : null}
            <View style={styles.modalActions}>
              <Button
                disabled={saving}
                label={saving ? tt('conversation.saving') : tt('conversation.saveTitle')}
                onPress={() => {
                  void handleSaveConversation();
                }}
              />
            </View>
          </View>
        </View>
      </Modal>

      <Modal
        animationType="fade"
        onRequestClose={() => setEditingMarkIndex(null)}
        statusBarTranslucent
        transparent
        visible={editingMarkIndex !== null}
      >
        <View style={styles.modalOverlay}>
          <Pressable
            accessibilityLabel={tt('note.cancel')}
            accessibilityRole="button"
            onPress={() => setEditingMarkIndex(null)}
            style={StyleSheet.absoluteFill}
          />
          <View accessibilityViewIsModal style={styles.modalCard}>
            <Text style={styles.modalTitle}>{tt('conversation.editMarkTitle')}</Text>
            <TextInput
              accessibilityLabel={tt('conversation.editMarkLabel')}
              maxLength={2000}
              multiline
              onChangeText={setEditingMarkText}
              style={styles.editMarkInput}
              value={editingMarkText}
            />
            <View style={styles.editActions}>
              <Pressable
                accessibilityRole="button"
                onPress={() => setEditingMarkIndex(null)}
                style={styles.modalCancel}
              >
                <Text style={styles.modalCancelLabel}>{tt('note.cancel')}</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  if (editingMarkIndex !== null) {
                    setMarks((prev) =>
                      updateMarkText(prev, editingMarkIndex, editingMarkText),
                    );
                  }
                  setEditingMarkIndex(null);
                }}
                style={styles.modalApply}
              >
                <Text style={styles.modalApplyLabel}>{tt('note.confirm')}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <ConfirmSheet
        body={tt('conversation.discardBody')}
        cancelLabel={tt('note.cancel')}
        confirmLabel={tt('conversation.discardConfirm')}
        onCancel={() => {
          pendingLeaveAction.current = null;
          setDiscardOpen(false);
        }}
        onConfirm={() => {
          void confirmDiscardAndLeave();
        }}
        title={tt('conversation.discardTitle')}
        tone="danger"
        visible={discardOpen}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  loadingScreen: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    flex: 1,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.sm,
    paddingBottom: spacing.lg,
    gap: spacing.md,
  },
  header: {
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerTitle: {
    fontFamily: fonts.extrabold,
    fontSize: 18,
    lineHeight: 24,
    color: colors.text,
  },
  headerSpacer: {
    width: 48,
  },
  centerBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  permissionCard: {
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.xl,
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
  timerCard: {
    alignItems: 'center',
    gap: spacing.md,
    padding: spacing.lg,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  statusDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  dotRecording: {
    backgroundColor: '#D92D20',
  },
  dotPaused: {
    backgroundColor: colors.accent,
  },
  dotFinished: {
    backgroundColor: colors.primary,
  },
  dotIdle: {
    backgroundColor: colors.textMuted,
  },
  statusLabel: {
    fontFamily: fonts.bold,
    fontSize: 13,
    lineHeight: 18,
    color: colors.textMuted,
  },
  timer: {
    fontFamily: fonts.mono,
    fontSize: 48,
    lineHeight: 54,
    color: colors.text,
  },
  controlsRow: {
    width: '100%',
    flexDirection: 'row',
    gap: spacing.sm,
  },
  controlButton: {
    flex: 1,
  },
  finishButton: {
    backgroundColor: '#9B1C1C',
  },
  markComposer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  markInput: {
    flex: 1,
    minHeight: 48,
    borderRadius: radii.lg,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.md,
    fontFamily: fonts.regular,
    fontSize: 15,
    color: colors.text,
  },
  markInputDisabled: {
    backgroundColor: colors.disabledBackground,
    color: colors.textMuted,
  },
  markButton: {
    minHeight: 48,
    justifyContent: 'center',
    borderRadius: radii.lg,
    paddingHorizontal: spacing.lg,
    backgroundColor: colors.primary,
  },
  markButtonDisabled: {
    backgroundColor: colors.disabledBackground,
  },
  markButtonLabel: {
    fontFamily: fonts.extrabold,
    fontSize: 14,
    lineHeight: 20,
    color: colors.white,
  },
  marksHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  marksHeading: {
    fontFamily: fonts.bold,
    fontSize: 14,
    lineHeight: 19,
    color: colors.text,
  },
  marksCount: {
    fontFamily: fonts.mono,
    fontSize: 13,
    lineHeight: 18,
    color: colors.textMuted,
  },
  marksList: {
    gap: spacing.xs,
    paddingBottom: spacing.xl,
  },
  marksEmpty: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: colors.textMuted,
  },
  markRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.surface,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.sm,
  },
  markTimeBadge: {
    borderRadius: radii.sm,
    paddingHorizontal: 6,
    paddingVertical: 2,
    backgroundColor: colors.primarySoft,
  },
  markTimeText: {
    fontFamily: fonts.mono,
    fontSize: 12,
    lineHeight: 16,
    color: colors.primaryDark,
  },
  markText: {
    flex: 1,
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: colors.text,
  },
  markIconBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  error: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    lineHeight: 18,
    color: '#9B1C1C',
  },
  pressed: {
    opacity: 0.78,
  },
  modalOverlay: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: spacing.xl,
    backgroundColor: colors.overlay,
  },
  modalCard: {
    gap: spacing.md,
    borderRadius: radii.card,
    padding: spacing.xl,
    backgroundColor: colors.surface,
  },
  modalTitle: {
    fontFamily: fonts.extrabold,
    fontSize: 18,
    lineHeight: 24,
    color: colors.text,
  },
  modalLabel: {
    fontFamily: fonts.bold,
    fontSize: 13,
    lineHeight: 18,
    color: colors.textMuted,
  },
  modalInput: {
    height: 48,
    borderRadius: radii.md,
    borderWidth: 1.5,
    borderColor: colors.border,
    paddingHorizontal: spacing.md,
    fontFamily: fonts.regular,
    fontSize: 16,
    color: colors.text,
    backgroundColor: colors.background,
  },
  modalActions: {
    marginTop: spacing.xs,
  },
  editMarkInput: {
    minHeight: 90,
    borderRadius: radii.md,
    borderWidth: 1.5,
    borderColor: colors.border,
    padding: spacing.md,
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 22,
    color: colors.text,
    backgroundColor: colors.background,
    textAlignVertical: 'top',
  },
  editActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.sm,
  },
  modalCancel: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
  },
  modalCancelLabel: {
    fontFamily: fonts.bold,
    fontSize: 15,
    lineHeight: 20,
    color: colors.textMuted,
  },
  modalApply: {
    minHeight: 44,
    justifyContent: 'center',
    borderRadius: radii.pill,
    paddingHorizontal: spacing.lg,
    backgroundColor: colors.primary,
  },
  modalApplyLabel: {
    fontFamily: fonts.extrabold,
    fontSize: 15,
    lineHeight: 20,
    color: colors.white,
  },
});
