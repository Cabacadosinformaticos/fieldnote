// Live conversation recording screen (/team/[studyId]/conversation/[noteId]) with timestamped marks.
// States: idle -> recording <-> paused -> review (inline save panel). No title modal.

import { Ionicons } from '@expo/vector-icons';
import NetInfo from '@react-native-community/netinfo';
import * as Crypto from 'expo-crypto';
import { useKeepAwake } from 'expo-keep-awake';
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
  FlatList,
  Keyboard,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Screen } from '@/components/Screen';
import { ConfirmSheet } from '@/components/account/ConfirmSheet';
import { SelectSheet } from '@/components/account/SelectSheet';
import {
  DiaryAudioPlayer,
  type SeekRequest,
} from '@/components/team/DiaryAudioPlayer';
import { ExitRecordingSheet } from '@/components/team/conversation/ExitRecordingSheet';
import { MarkComposer } from '@/components/team/conversation/MarkComposer';
import { MarkRow } from '@/components/team/conversation/MarkRow';
import { NudgeOffsetSheet } from '@/components/team/conversation/NudgeOffsetSheet';
import { RecorderBar } from '@/components/team/conversation/RecorderBar';
import { useKeyboardHeight } from '@/components/team/useKeyboardHeight';
import {
  activeMarkIndex,
  addMark,
  defaultConversationTitle,
  discardDiaryMediaFile,
  ensureDefaultLocalTab,
  formatMarkOffset,
  listStudyTabs,
  markConversationSavedToast,
  mimeTypeForDiaryUri,
  removeMark,
  saveLocalNote,
  stageDiaryMedia,
  syncStudy,
  updateMarkText,
  type DiaryMark,
  type LocalDiaryTab,
} from '@/diary';
import {
  nextDraftStartMs,
  pauseRecordingClock,
  recordingClockElapsedMs,
  resolveMarkOffsetMs,
  resumeRecordingClock,
  startRecordingClock,
  updateMarkOffset,
  type RecordingClock,
} from '@/diary/conversation';
import { td } from '@/i18n/td';
import { tt } from '@/i18n/tt';
import { teamHref } from '@/team/navigation';
import { getTeamSession, type TeamSession } from '@/team/session';
import { colors, fonts, radii, spacing } from '@/theme';
import { fetchCurrentWeather } from '@/weather/openMeteo';

type Phase = 'idle' | 'recording' | 'paused' | 'stopping' | 'review';

const QUICK_LOCATION_TIMEOUT_MS = 3_000;

type ConversationContext = {
  latitude: number | null;
  longitude: number | null;
  accuracyM: number | null;
  weather: Record<string, unknown> | null;
};

const EMPTY_CONTEXT: ConversationContext = {
  latitude: null,
  longitude: null,
  accuracyM: null,
  weather: null,
};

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

/** Mounted only while recording/paused so the screen stays awake during the interview and not after. */
function RecordingKeepAwake() {
  useKeepAwake('conversation-recording', { suppressDeactivateWarnings: true });
  return null;
}

/** Records a conversation with marks stamped when typing started, then saves inline on review. */
export default function ConversationRecordScreen() {
  const { studyId, noteId, tabId: initialTabParam } = useLocalSearchParams<{
    studyId: string;
    noteId: string;
    tabId?: string;
  }>();
  const insets = useSafeAreaInsets();
  // Android edge-to-edge ignores KeyboardAvoidingView padding; lift the docked composer manually.
  const keyboardHeight = useKeyboardHeight();
  const composerBottomInset = keyboardHeight > 0 ? 0 : insets.bottom;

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
  const [draftStartDisplayMs, setDraftStartDisplayMs] = useState<number | null>(null);
  const [marks, setMarks] = useState<DiaryMark[]>([]);
  const [displayElapsedMs, setDisplayElapsedMs] = useState(0);
  const [recordedUri, setRecordedUri] = useState<string | null>(null);
  const [finishedDurationMs, setFinishedDurationMs] = useState<number | null>(null);
  const [titleInput, setTitleInput] = useState(() => defaultConversationTitle());
  const [ownTabs, setOwnTabs] = useState<LocalDiaryTab[]>([]);
  const [selectedTabId, setSelectedTabId] = useState(initialTabParam ?? '');
  const [tabSheetOpen, setTabSheetOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [exitSheetOpen, setExitSheetOpen] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [editingMarkIndex, setEditingMarkIndex] = useState<number | null>(null);
  const [editingMarkText, setEditingMarkText] = useState('');
  const [nudgeIndex, setNudgeIndex] = useState<number | null>(null);
  const [previewSeekRequest, setPreviewSeekRequest] = useState<SeekRequest | null>(null);
  const [previewPositionMs, setPreviewPositionMs] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const phaseRef = useRef<Phase>('idle');
  const marksRef = useRef<DiaryMark[]>([]);
  const draftRef = useRef('');
  const draftStartRef = useRef<number | null>(null);
  const clockRef = useRef<RecordingClock | null>(null);
  const tempUriRef = useRef<string | null>(null);
  const allowLeaveRef = useRef(false);
  const savingRef = useRef(false);
  const startedAtIsoRef = useRef(new Date().toISOString());
  const pendingLeaveAction = useRef<(() => void) | null>(null);
  const contextRef = useRef<ConversationContext>({ ...EMPTY_CONTEXT });
  const listRef = useRef<FlatList<DiaryMark>>(null);
  const shouldAutoScrollRef = useRef(false);
  const seekNonceRef = useRef(0);

  const updatePhase = useCallback((next: Phase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const applyMarks = useCallback((next: DiaryMark[]) => {
    marksRef.current = next;
    setMarks(next);
  }, []);

  // Monotonic recording clock excluding paused time (precise, unlike the 200 ms status poll).
  const readClockMs = useCallback(() => {
    const clock = clockRef.current;
    if (!clock) {
      return 0;
    }
    return recordingClockElapsedMs(clock, performance.now());
  }, []);

  useEffect(() => {
    if (phase !== 'recording' && phase !== 'paused') {
      return;
    }
    const update = () => setDisplayElapsedMs(readClockMs());
    update();
    const id = setInterval(update, 200);
    return () => clearInterval(id);
  }, [phase, readClockMs]);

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

  // Scroll the timeline to the newest mark whenever the keyboard opens while recording.
  useEffect(() => {
    if (phase !== 'recording' && phase !== 'paused') {
      return;
    }
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const subscription = Keyboard.addListener(showEvent, () => {
      shouldAutoScrollRef.current = true;
      setTimeout(() => {
        listRef.current?.scrollToEnd({ animated: true });
        shouldAutoScrollRef.current = false;
      }, 80);
    });
    return () => subscription.remove();
  }, [phase]);

  // Read location + weather in the background when recording starts; saving never waits for it.
  const captureLocationInBackground = () => {
    contextRef.current = { ...EMPTY_CONTEXT };
    void (async () => {
      try {
        const locPerm = await Location.getForegroundPermissionsAsync();
        if (!locPerm.granted) {
          return;
        }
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
          !pos ||
          !Number.isFinite(pos.coords.latitude) ||
          !Number.isFinite(pos.coords.longitude)
        ) {
          return;
        }
        const latitude = pos.coords.latitude;
        const longitude = pos.coords.longitude;
        const accuracyM =
          typeof pos.coords.accuracy === 'number' &&
          Number.isFinite(pos.coords.accuracy) &&
          pos.coords.accuracy >= 0 &&
          pos.coords.accuracy <= 100_000
            ? Math.round(pos.coords.accuracy)
            : null;
        contextRef.current = { ...contextRef.current, latitude, longitude, accuracyM };
        const net = await NetInfo.fetch().catch(() => null);
        if (net === null || net.isConnected !== false) {
          const weather = await fetchCurrentWeather(latitude, longitude);
          if (weather) {
            contextRef.current = { ...contextRef.current, weather };
          }
        }
      } catch {
        // Optional context never blocks recording or saving the conversation.
      }
    })();
  };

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
      setExitSheetOpen(true);
    }, []),
  );

  const handleStartOrResume = async () => {
    if (!permission?.granted) {
      return;
    }
    setError(null);

    if (phaseRef.current === 'paused') {
      try {
        const now = performance.now();
        recorder.record();
        if (clockRef.current) {
          clockRef.current = resumeRecordingClock(clockRef.current, now);
        }
        updatePhase('recording');
      } catch {
        setError(td('record.audio.captureError'));
      }
      return;
    }

    if (phaseRef.current !== 'idle') {
      return;
    }

    try {
      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
      });
      await recorder.prepareToRecordAsync();
      startedAtIsoRef.current = new Date().toISOString();
      recorder.record();
      clockRef.current = startRecordingClock(performance.now());
      draftStartRef.current = null;
      draftRef.current = '';
      setMarkDraft('');
      setDraftStartDisplayMs(null);
      applyMarks([]);
      tempUriRef.current = null;
      setRecordedUri(null);
      setFinishedDurationMs(null);
      setDisplayElapsedMs(0);
      setTitleInput(defaultConversationTitle());
      setSelectedTabId(initialTabParam ?? '');
      setOwnTabs([]);
      setPreviewSeekRequest(null);
      setPreviewPositionMs(0);
      captureLocationInBackground();
      updatePhase('recording');
    } catch {
      clockRef.current = null;
      setError(td('record.audio.captureError'));
      updatePhase('idle');
      await setAudioModeAsync({ allowsRecording: false }).catch(() => undefined);
    }
  };

  const handlePause = () => {
    if (phaseRef.current !== 'recording') {
      return;
    }
    try {
      const now = performance.now();
      recorder.pause();
      if (clockRef.current) {
        clockRef.current = pauseRecordingClock(clockRef.current, now);
      }
      updatePhase('paused');
    } catch {
      setError(td('record.audio.captureError'));
    }
  };

  const stopRecording = async (): Promise<{ uri: string; durationMs: number } | null> => {
    const currentPhase = phaseRef.current;
    if (currentPhase !== 'recording' && currentPhase !== 'paused') {
      return null;
    }
    const clockElapsedMs = readClockMs();
    let nativeBeforeMs = 0;
    try {
      const status = recorder.getStatus();
      if (Number.isFinite(status.durationMillis) && status.durationMillis > 0) {
        nativeBeforeMs = Math.round(status.durationMillis);
      }
    } catch {
      // Status read is only used to reconcile the final duration.
    }
    if (
      nativeBeforeMs <= 0 &&
      Number.isFinite(recorderState.durationMillis) &&
      recorderState.durationMillis > 0
    ) {
      nativeBeforeMs = Math.round(recorderState.durationMillis);
    }

    updatePhase('stopping');
    setError(null);
    try {
      await recorder.stop();
      const uri = recorder.uri;
      if (!uri) {
        throw new Error('audio_missing');
      }
      let nativeAfterMs = 0;
      try {
        const status = recorder.getStatus();
        if (Number.isFinite(status.durationMillis) && status.durationMillis > 0) {
          nativeAfterMs = Math.round(status.durationMillis);
        }
        if (Number.isFinite(recorder.currentTime) && recorder.currentTime > 0) {
          nativeAfterMs = Math.max(
            nativeAfterMs,
            Math.round(recorder.currentTime * 1000),
          );
        }
      } catch {
        // Fall back to the clock or the pre-stop status.
      }
      // Reconcile the monotonic clock with the recorder duration so the review timer
      // and audio player agree with the file, while never under-reporting mark times.
      const durationMs = Math.max(clockElapsedMs, nativeBeforeMs, nativeAfterMs);
      tempUriRef.current = uri;
      clockRef.current = null;
      setRecordedUri(uri);
      setFinishedDurationMs(durationMs);
      setDisplayElapsedMs(durationMs);
      setPreviewPositionMs(0);
      setPreviewSeekRequest(null);
      updatePhase('review');
      return { uri, durationMs };
    } catch {
      clockRef.current = null;
      tempUriRef.current = null;
      setRecordedUri(null);
      setFinishedDurationMs(null);
      setDisplayElapsedMs(0);
      setError(td('record.audio.captureError'));
      updatePhase('idle');
      return null;
    } finally {
      await setAudioModeAsync({ allowsRecording: false }).catch(() => undefined);
    }
  };

  const prepareReviewTabs = useCallback(async () => {
    if (!studyId || !session) {
      return;
    }
    try {
      const allTabs = await listStudyTabs(studyId);
      const own = allTabs.filter(
        (tab) => tab.ownerUserId === session.user.id || tab.ownerUserId === null,
      );
      setOwnTabs(own);
      setSelectedTabId(
        (prev) =>
          own.find((tab) => tab.id === prev)?.id ??
          own.find((tab) => tab.id === initialTabParam)?.id ??
          own[0]?.id ??
          prev,
      );
    } catch {
      // Saving still resolves or creates the tab if this list cannot be loaded.
    }
  }, [initialTabParam, session, studyId]);

  const handleFinish = async () => {
    if (phaseRef.current !== 'recording' && phaseRef.current !== 'paused') {
      return;
    }
    pendingLeaveAction.current = null;
    setExitSheetOpen(false);
    setTitleInput(defaultConversationTitle());
    const stopped = await stopRecording();
    if (stopped) {
      void prepareReviewTabs();
    }
  };

  const persistConversation = async (uri: string, durationMs: number | null) => {
    if (!studyId || !noteId || !session || !uri || savingRef.current) {
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setError(null);

    try {
      const allTabs = await listStudyTabs(studyId);
      const own = allTabs.filter(
        (tab) => tab.ownerUserId === session.user.id || tab.ownerUserId === null,
      );
      let resolvedTabId =
        own.find((tab) => tab.id === selectedTabId)?.id ??
        own.find((tab) => tab.id === initialTabParam)?.id ??
        own[0]?.id ??
        '';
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

      // Location and weather were collected in the background at recording start;
      // they are optional context and must never delay or block the save.
      const context = contextRef.current;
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
        latitude: context.latitude,
        longitude: context.longitude,
        accuracyM: context.accuracyM,
        weather: context.weather,
        marks: marksRef.current,
      });

      // The API contract has no duration column, so keep it on the local media row the
      // diary card reads; fall back to probing the file when it is absent.
      await stageDiaryMedia({
        studyId,
        noteId,
        sourceUri: uri,
        mimeType: mimeTypeForDiaryUri(uri, 'audio'),
        kind: 'audio',
        updatedByName: session.user.name,
        durationMs,
      });

      discardDiaryMediaFile(uri);
      tempUriRef.current = null;
      allowLeaveRef.current = true;
      pendingLeaveAction.current = null;
      savingRef.current = false;
      setSaving(false);
      markConversationSavedToast({ studyId, tabId: resolvedTabId, noteId });
      void syncStudy(studyId);

      // Return to the diary list instead of opening the editor; the list shows the
      // saved toast, selects the conversation's tab and scrolls to the new card.
      if (router.canGoBack()) {
        router.back();
      } else {
        router.replace(teamHref(`/team/${encodeURIComponent(studyId)}`));
      }
    } catch (cause) {
      savingRef.current = false;
      setSaving(false);
      setError(cause instanceof Error ? cause.message : tt('note.media.invalid'));
    }
  };

  const handleAddMark = () => {
    if (phaseRef.current !== 'recording' && phaseRef.current !== 'paused') {
      return;
    }
    const offsetMs = resolveMarkOffsetMs(draftStartRef.current, readClockMs());
    const current = marksRef.current;
    const next = addMark(current, offsetMs, draftRef.current);
    if (next.length !== current.length) {
      shouldAutoScrollRef.current = true;
      applyMarks(next);
      draftStartRef.current = null;
      draftRef.current = '';
      setMarkDraft('');
      setDraftStartDisplayMs(null);
    }
  };

  // Timing rule: stamp when the first non-blank character is typed, keep it while
  // the draft stays non-blank, and reset when the text is cleared.
  const handleDraftChange = (next: string) => {
    if (phaseRef.current !== 'recording' && phaseRef.current !== 'paused') {
      return;
    }
    const nextStart = nextDraftStartMs(
      draftRef.current,
      next,
      draftStartRef.current,
      readClockMs(),
    );
    draftStartRef.current = nextStart;
    draftRef.current = next;
    setDraftStartDisplayMs(nextStart);
    setMarkDraft(next);
  };

  const handleClosePress = () => {
    const currentPhase = phaseRef.current;
    if (currentPhase === 'stopping' || savingRef.current) {
      return;
    }
    if (currentPhase === 'review') {
      pendingLeaveAction.current = null;
      setExitSheetOpen(true);
      return;
    }
    if (
      currentPhase === 'recording' ||
      currentPhase === 'paused' ||
      marksRef.current.length > 0 ||
      tempUriRef.current !== null
    ) {
      pendingLeaveAction.current = null;
      setExitSheetOpen(true);
      return;
    }
    router.back();
  };

  const handleExitContinue = () => {
    pendingLeaveAction.current = null;
    setExitSheetOpen(false);
  };

  const handleExitFinishAndSave = async () => {
    if (savingRef.current) {
      return;
    }
    pendingLeaveAction.current = null;
    setExitSheetOpen(false);
    const currentPhase = phaseRef.current;
    if (currentPhase === 'recording' || currentPhase === 'paused') {
      const stopped = await stopRecording();
      if (!stopped) {
        return;
      }
      await persistConversation(stopped.uri, stopped.durationMs);
      return;
    }
    if (currentPhase === 'review' && tempUriRef.current) {
      await persistConversation(
        tempUriRef.current,
        finishedDurationMs ?? displayElapsedMs,
      );
    }
  };

  const handleExitDiscard = () => {
    setExitSheetOpen(false);
    setDiscardOpen(true);
  };

  const confirmDiscardAndLeave = async () => {
    setDiscardOpen(false);
    setExitSheetOpen(false);
    allowLeaveRef.current = true;
    if (phaseRef.current === 'recording' || phaseRef.current === 'paused') {
      await recorder.stop().catch(() => undefined);
      await setAudioModeAsync({ allowsRecording: false }).catch(() => undefined);
    }
    if (tempUriRef.current) {
      discardDiaryMediaFile(tempUriRef.current);
      tempUriRef.current = null;
    }
    clockRef.current = null;
    updatePhase('idle');
    const repeat = pendingLeaveAction.current;
    pendingLeaveAction.current = null;
    if (repeat) {
      repeat();
    } else {
      router.back();
    }
  };

  const handleNudgeMark = (deltaMs: number) => {
    if (nudgeIndex === null) {
      return;
    }
    const current = marksRef.current[nudgeIndex];
    if (!current) {
      return;
    }
    const targetOffset = Math.max(0, current.offset_ms + deltaMs);
    const next = updateMarkOffset(marksRef.current, nudgeIndex, targetOffset);
    const newIndex = next.findIndex(
      (mark) =>
        mark.offset_ms === targetOffset &&
        mark.text === current.text &&
        (mark.media_id ?? null) === (current.media_id ?? null),
    );
    applyMarks(next);
    if (newIndex >= 0) {
      setNudgeIndex(newIndex);
    }
  };

  const handlePreviewSeek = (offsetMs: number) => {
    seekNonceRef.current += 1;
    setPreviewSeekRequest({ offsetMs, nonce: seekNonceRef.current });
  };

  const handlePreviewProgress = useCallback((positionMs: number) => {
    setPreviewPositionMs(positionMs);
  }, []);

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
  const draftHasText = markDraft.trim().length > 0;
  const draftMarkMs = draftHasText ? draftStartDisplayMs : null;

  const exitDurationMs =
    phase === 'review' ? (finishedDurationMs ?? 0) : displayElapsedMs;
  const exitDurationText = formatMarkOffset(exitDurationMs);
  const exitBody =
    marks.length === 1
      ? tt('conversation.exitBodyOne', { duration: exitDurationText })
      : tt('conversation.exitBody', {
          duration: exitDurationText,
          count: marks.length,
        });
  const discardBody =
    marks.length === 1
      ? tt('conversation.discardRecordingBodyOne', { duration: exitDurationText })
      : tt('conversation.discardRecordingBody', {
          duration: exitDurationText,
          count: marks.length,
        });

  const selectedTabName =
    ownTabs.find((tab) => tab.id === selectedTabId)?.name ?? tt('diary.defaultTab');
  const reviewDurationText = formatMarkOffset(finishedDurationMs ?? 0);
  const reviewSummary =
    marks.length === 1
      ? tt('conversation.reviewSummaryOne', { duration: reviewDurationText })
      : tt('conversation.reviewSummary', {
          duration: reviewDurationText,
          count: marks.length,
        });
  const previewActiveIndex = activeMarkIndex(marks, previewPositionMs);
  const nudgeMark = nudgeIndex !== null ? marks[nudgeIndex] : null;
  const editingMark =
    editingMarkIndex !== null ? marks[editingMarkIndex] : null;

  return (
    <Screen contentStyle={styles.screen} edges={['top']} scroll={false}>
      <StatusBar style="dark" />
      {isRecordingOrPaused ? <RecordingKeepAwake /> : null}

      <View style={styles.header}>
        <Pressable
          accessibilityLabel={tt('note.close')}
          accessibilityRole="button"
          onPress={handleClosePress}
          style={({ pressed }) => [styles.closeButton, pressed && styles.pressed]}
        >
          <Ionicons name="close" size={24} color={colors.text} />
        </Pressable>
        <Text style={styles.headerTitle}>{tt('conversation.title')}</Text>
        <View style={styles.headerSpacer} />
      </View>

      <View style={[styles.flex, { paddingBottom: keyboardHeight }]}>
        {permission === null ? (
          <View style={styles.centerBox}>
            <ActivityIndicator color={colors.primary} />
          </View>
        ) : !granted ? (
          <View style={styles.permissionWrap}>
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
            {error ? <Text style={styles.errorCentered}>{error}</Text> : null}
          </View>
        ) : phase === 'idle' ? (
          <>
            <View style={styles.idleArea}>
              <Pressable
                accessibilityLabel={tt('conversation.startRecording')}
                accessibilityRole="button"
                disabled={saving}
                onPress={() => {
                  void handleStartOrResume();
                }}
                style={({ pressed }) => [styles.heroPress, pressed && styles.pressed]}
              >
                <View style={styles.recordHero}>
                  <Ionicons name="mic" size={40} color={colors.white} />
                </View>
                <Text style={styles.recordHeroLabel}>
                  {tt('conversation.startRecording')}
                </Text>
              </Pressable>
              <View style={styles.consentRow}>
                <Ionicons
                  name="shield-checkmark-outline"
                  size={17}
                  color={colors.textMuted}
                />
                <Text style={styles.consentText}>
                  {tt('conversation.consentReminder')}
                </Text>
              </View>
              {error ? <Text style={styles.errorCentered}>{error}</Text> : null}
            </View>
            <MarkComposer
              bottomInset={composerBottomInset}
              enabled={false}
              markAtMs={null}
              onChangeText={handleDraftChange}
              onSubmit={handleAddMark}
              value={markDraft}
            />
          </>
        ) : phase === 'review' ? (
          <ScrollView
            contentContainerStyle={[
              styles.reviewContent,
              { paddingBottom: Math.max(insets.bottom, spacing.lg) + spacing.md },
            ]}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            <View style={styles.reviewCard}>
              <Text style={styles.reviewSummary}>{reviewSummary}</Text>
              {recordedUri ? (
                <DiaryAudioPlayer
                  marks={marks}
                  onProgress={handlePreviewProgress}
                  seekRequest={previewSeekRequest}
                  sourceUri={recordedUri}
                />
              ) : null}

              <View style={styles.fieldGroup}>
                <Text style={styles.fieldLabel}>{tt('conversation.titlePrompt')}</Text>
                <TextInput
                  accessibilityLabel={tt('conversation.titlePrompt')}
                  editable={!saving}
                  maxLength={200}
                  onChangeText={setTitleInput}
                  style={[styles.titleInput, saving && styles.inputDisabled]}
                  value={titleInput}
                />
              </View>

              <Pressable
                accessibilityRole="button"
                disabled={saving}
                onPress={() => setTabSheetOpen(true)}
                style={({ pressed }) => [
                  styles.tabRow,
                  saving && styles.disabled,
                  pressed && !saving && styles.pressed,
                ]}
              >
                <View style={styles.tabRowText}>
                  <Text style={styles.fieldLabel}>{tt('note.tabLabel')}</Text>
                  <Text numberOfLines={1} style={styles.tabValue}>
                    {selectedTabName}
                  </Text>
                </View>
                <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
              </Pressable>
            </View>

            {error ? <Text style={styles.error}>{error}</Text> : null}

            <View style={styles.marksHeader}>
              <Text style={styles.marksHeading}>{tt('conversation.marksTitle')}</Text>
              <Text style={styles.marksCount}>{marks.length}</Text>
            </View>

            {marks.length === 0 ? (
              <Text style={styles.marksEmpty}>{tt('conversation.marksEmpty')}</Text>
            ) : (
              <View style={styles.reviewMarksList}>
                {marks.map((mark, index) => (
                  <MarkRow
                    key={`${mark.offset_ms}-${index}`}
                    active={index === previewActiveIndex}
                    mark={mark}
                    onDelete={() => {
                      applyMarks(removeMark(marksRef.current, index));
                      if (nudgeIndex === index) {
                        setNudgeIndex(null);
                      }
                    }}
                    onEdit={() => {
                      setEditingMarkIndex(index);
                      setEditingMarkText(mark.text);
                    }}
                    onSeek={() => handlePreviewSeek(mark.offset_ms)}
                    onTimePress={() => setNudgeIndex(index)}
                  />
                ))}
              </View>
            )}

            <View style={styles.reviewActions}>
              <Button
                disabled={saving || !recordedUri}
                label={saving ? tt('conversation.saving') : tt('conversation.saveTitle')}
                onPress={() => {
                  if (recordedUri) {
                    void persistConversation(
                      recordedUri,
                      finishedDurationMs ?? displayElapsedMs,
                    );
                  }
                }}
              />
              <Pressable
                accessibilityRole="button"
                disabled={saving}
                onPress={() => setDiscardOpen(true)}
                style={({ pressed }) => [
                  styles.discardButton,
                  saving && styles.disabled,
                  pressed && !saving && styles.pressed,
                ]}
              >
                <Text style={styles.discardButtonLabel}>
                  {tt('conversation.discardRecording')}
                </Text>
              </Pressable>
            </View>
          </ScrollView>
        ) : (
          <>
            <RecorderBar
              elapsedMs={displayElapsedMs}
              onFinish={() => {
                void handleFinish();
              }}
              onPause={handlePause}
              onResume={() => {
                void handleStartOrResume();
              }}
              phase={phase}
            />

            <FlatList
              ref={listRef}
              contentContainerStyle={[
                styles.timelineContent,
                marks.length === 0 && styles.timelineEmpty,
              ]}
              data={marks}
              keyExtractor={(mark, index) => `${mark.offset_ms}-${index}`}
              keyboardShouldPersistTaps="handled"
              ListEmptyComponent={
                <Text style={styles.marksEmpty}>{tt('conversation.marksEmpty')}</Text>
              }
              onContentSizeChange={() => {
                if (shouldAutoScrollRef.current) {
                  shouldAutoScrollRef.current = false;
                  listRef.current?.scrollToEnd({ animated: true });
                }
              }}
              renderItem={({ item, index }) => (
                <MarkRow
                  mark={item}
                  onDelete={() => {
                    applyMarks(removeMark(marksRef.current, index));
                  }}
                  onEdit={() => {
                    setEditingMarkIndex(index);
                    setEditingMarkText(item.text);
                  }}
                />
              )}
              showsVerticalScrollIndicator={false}
            />

            {error ? <Text style={styles.errorBar}>{error}</Text> : null}

            <MarkComposer
              bottomInset={composerBottomInset}
              enabled={isRecordingOrPaused}
              markAtMs={draftMarkMs}
              onChangeText={handleDraftChange}
              onSubmit={handleAddMark}
              value={markDraft}
            />
          </>
        )}
      </View>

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
            <View style={styles.editHeader}>
              <Text style={styles.modalTitle}>{tt('conversation.editMarkTitle')}</Text>
              {editingMark ? (
                <View style={styles.editBadge}>
                  <Text style={styles.editBadgeText}>
                    {formatMarkOffset(editingMark.offset_ms)}
                  </Text>
                </View>
              ) : null}
            </View>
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
                    applyMarks(
                      updateMarkText(marksRef.current, editingMarkIndex, editingMarkText),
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

      <ExitRecordingSheet
        body={exitBody}
        busy={saving || phase === 'stopping'}
        continueLabel={tt('conversation.continueRecording')}
        discardLabel={tt('conversation.discardRecording')}
        finishAndSaveLabel={tt('conversation.finishAndSave')}
        onContinue={handleExitContinue}
        onDiscard={handleExitDiscard}
        onFinishAndSave={() => {
          void handleExitFinishAndSave();
        }}
        title={tt('conversation.exitTitle')}
        visible={exitSheetOpen}
      />

      <NudgeOffsetSheet
        offsetMs={nudgeMark?.offset_ms ?? 0}
        onClose={() => setNudgeIndex(null)}
        onNudge={handleNudgeMark}
        visible={nudgeMark !== null && phase === 'review'}
      />

      <ConfirmSheet
        body={discardBody}
        cancelLabel={tt('note.cancel')}
        confirmLabel={tt('conversation.discardRecording')}
        onCancel={() => {
          pendingLeaveAction.current = null;
          setDiscardOpen(false);
        }}
        onConfirm={() => {
          void confirmDiscardAndLeave();
        }}
        title={tt('conversation.discardRecordingTitle')}
        tone="danger"
        visible={discardOpen}
      />

      <SelectSheet
        hint={tt('note.tabSheetHint')}
        onClose={() => setTabSheetOpen(false)}
        onSelect={(selectedName) => {
          const picked = ownTabs.find((item) => item.name === selectedName);
          if (picked) {
            setSelectedTabId(picked.id);
          }
          setTabSheetOpen(false);
        }}
        options={ownTabs.map((item) => item.name)}
        selected={selectedTabName}
        title={tt('note.tabLabel')}
        visible={tabSheetOpen}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  loadingScreen: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  screen: {
    flex: 1,
    paddingTop: spacing.sm,
  },
  flex: {
    flex: 1,
  },
  header: {
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.xl,
  },
  closeButton: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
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
  permissionWrap: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: spacing.xl,
    gap: spacing.md,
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
  idleArea: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xxl,
    paddingHorizontal: spacing.xl,
  },
  heroPress: {
    alignItems: 'center',
    gap: spacing.md,
  },
  recordHero: {
    width: 96,
    height: 96,
    borderRadius: 48,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#D92D20',
    shadowColor: '#9B1C1C',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.28,
    shadowRadius: 18,
    elevation: 6,
  },
  recordHeroLabel: {
    fontFamily: fonts.extrabold,
    fontSize: 19,
    lineHeight: 26,
    color: colors.text,
  },
  consentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    maxWidth: 320,
  },
  consentText: {
    flexShrink: 1,
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: colors.textMuted,
  },
  timelineContent: {
    gap: spacing.sm,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.md,
    paddingBottom: spacing.xxl,
  },
  timelineEmpty: {
    flexGrow: 1,
    justifyContent: 'center',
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
  marksEmpty: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 21,
    textAlign: 'center',
    color: colors.textMuted,
  },
  reviewContent: {
    gap: spacing.md,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
  },
  reviewCard: {
    gap: spacing.md,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.divider,
    padding: spacing.lg,
    backgroundColor: colors.surface,
  },
  reviewSummary: {
    fontFamily: fonts.bold,
    fontSize: 15,
    lineHeight: 21,
    color: colors.text,
  },
  fieldGroup: {
    gap: 6,
  },
  fieldLabel: {
    fontFamily: fonts.bold,
    fontSize: 12,
    lineHeight: 16,
    color: colors.textMuted,
  },
  titleInput: {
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
  inputDisabled: {
    backgroundColor: colors.disabledBackground,
    color: colors.textMuted,
  },
  tabRow: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    borderRadius: radii.md,
    borderWidth: 1.5,
    borderColor: colors.border,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.background,
  },
  tabRowText: {
    flex: 1,
    gap: 2,
  },
  tabValue: {
    fontFamily: fonts.semibold,
    fontSize: 15,
    lineHeight: 20,
    color: colors.text,
  },
  reviewMarksList: {
    gap: spacing.sm,
  },
  reviewActions: {
    gap: spacing.xs,
    marginTop: spacing.sm,
  },
  discardButton: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  discardButtonLabel: {
    fontFamily: fonts.bold,
    fontSize: 15,
    lineHeight: 20,
    color: '#9B1C1C',
  },
  disabled: {
    opacity: 0.55,
  },
  error: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    lineHeight: 18,
    color: '#9B1C1C',
  },
  errorCentered: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    lineHeight: 18,
    textAlign: 'center',
    color: '#9B1C1C',
  },
  errorBar: {
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.sm,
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
  editHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  editBadge: {
    borderRadius: radii.sm,
    paddingHorizontal: 8,
    paddingVertical: 3,
    backgroundColor: colors.primarySoft,
  },
  editBadgeText: {
    fontFamily: fonts.mono,
    fontSize: 12,
    lineHeight: 16,
    color: colors.primaryDark,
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
