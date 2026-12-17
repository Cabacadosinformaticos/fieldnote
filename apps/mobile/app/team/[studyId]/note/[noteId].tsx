// Team diary note editor screen (/team/[studyId]/note/[noteId]): edit text, media, date/time,
// location and weather, and a saved conversation's recording and marks.
// Notes written by other team members open read-only.

import { Ionicons } from '@expo/vector-icons';
import NetInfo from '@react-native-community/netinfo';
import * as Crypto from 'expo-crypto';
import * as ExpoLinking from 'expo-linking';
import * as Location from 'expo-location';
import { router, useLocalSearchParams, usePreventRemove } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ScrollViewInstance,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BackButton } from '@/components/BackButton';
import { Card } from '@/components/Card';
import { Screen } from '@/components/Screen';
import { ConfirmSheet } from '@/components/account/ConfirmSheet';
import { SelectSheet } from '@/components/account/SelectSheet';
import { DateTimeSheet } from '@/components/team/DateTimeSheet';
import {
  DiaryAudioPlayer,
  type SeekRequest,
} from '@/components/team/DiaryAudioPlayer';
import { DiaryAudioModal } from '@/components/team/DiaryAudioModal';
import { DiaryDrawingModal } from '@/components/team/DiaryDrawingModal';
import { DiaryPhotoModal } from '@/components/team/DiaryPhotoModal';
import { DiaryVideoModal } from '@/components/team/DiaryVideoModal';
import { NoteAttachments } from '@/components/team/NoteAttachments';
import { splitConversationMedia } from '@/components/team/conversationMedia';
import { useKeyboardHeight } from '@/components/team/useKeyboardHeight';
import {
  DiaryMediaError,
  activeMarkIndex,
  discardDiaryMediaFile,
  ensureDefaultLocalTab,
  formatDiaryCoordinates,
  formatDiaryWeather,
  formatMarkOffset,
  getLocalNote,
  listLocalMediaForNote,
  listStudyTabs,
  markLocalNoteDeleted,
  markNoteSavedToast,
  removeLocalDiaryMedia,
  removeMark,
  removeServerDiaryMedia,
  saveLocalNote,
  stageDiaryMedia,
  subscribeDiary,
  syncStudy,
  updateMarkText,
  type DiaryAttachmentKind,
  type DiaryMark,
  type DiaryMediaItem,
  type LocalDiaryMedia,
  type LocalDiaryTab,
} from '@/diary';
import {
  diaryAccuracyLevel,
  formatDiaryAccuracyBadge,
  formatDiaryClock,
  formatDiaryDateTime,
} from '@/diary/format';
import { isWithinWeatherWindow } from '@/diary/weather';
import { tt } from '@/i18n/tt';
import { teamHref } from '@/team/navigation';
import { getTeamSession, type TeamSession } from '@/team/session';
import { colors, fonts, radii, spacing } from '@/theme';
import { fetchCurrentWeather } from '@/weather/openMeteo';

const LOCATION_TIMEOUT_MS = 10_000;
const WEATHER_RETRY_DELAY_MS = 1_500;

/**
 * Weather can fail once on a cold network even when the phone is online; retry once after
 * 1.5 s before surfacing the error, and stop early if the location attempt was cancelled.
 */
async function fetchWeatherWithOneRetry(
  latitude: number,
  longitude: number,
  isCancelled: () => boolean,
): Promise<Record<string, unknown> | null> {
  const first = await fetchCurrentWeather(latitude, longitude).catch(() => null);
  if (first || isCancelled()) {
    return first;
  }
  await new Promise<void>((resolve) => {
    setTimeout(resolve, WEATHER_RETRY_DELAY_MS);
  });
  if (isCancelled()) {
    return null;
  }
  return fetchCurrentWeather(latitude, longitude).catch(() => null);
}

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

type DraftSnapshot = {
  title: string;
  body: string;
  takenAt: string;
  tabId: string;
  latitude: number | null;
  longitude: number | null;
  accuracyM: number | null;
  weather: Record<string, unknown> | null;
  marks: DiaryMark[];
};

function snapshotKey(draft: DraftSnapshot): string {
  return JSON.stringify({
    title: draft.title.trim(),
    body: draft.body,
    takenAt: draft.takenAt,
    tabId: draft.tabId,
    latitude: draft.latitude,
    longitude: draft.longitude,
    accuracyM: draft.accuracyM,
    weather: draft.weather,
    marks: draft.marks,
  });
}

type WeatherDisplay = {
  kind: 'loading' | 'text' | 'muted';
  text: string;
};

/** Creates or edits a team diary note (text, media, date/time, location, weather, conversation marks). */
export default function TeamNoteEditorScreen() {
  const { studyId, noteId, new: isNewParam, tabId: initialTabParam } =
    useLocalSearchParams<{
      studyId: string;
      noteId: string;
      new?: string;
      tabId?: string;
    }>();
  const isNewInitial = isNewParam === '1';
  // Edge-to-edge Android ignores KeyboardAvoidingView padding, so shrink the editor manually.
  const keyboardHeight = useKeyboardHeight();

  const [session, setSession] = useState<TeamSession | null>(null);
  const [tabs, setTabs] = useState<LocalDiaryTab[]>([]);
  const [loading, setLoading] = useState(true);
  const [noteKind, setNoteKind] = useState<'note' | 'conversation'>('note');
  const [authorUserId, setAuthorUserId] = useState<string | null>(null);
  const [authorName, setAuthorName] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [takenAt, setTakenAt] = useState(() => new Date().toISOString());
  const [tabId, setTabId] = useState(initialTabParam ?? '');
  const [latitude, setLatitude] = useState<number | null>(null);
  const [longitude, setLongitude] = useState<number | null>(null);
  const [accuracyM, setAccuracyM] = useState<number | null>(null);
  const [weather, setWeather] = useState<Record<string, unknown> | null>(null);
  const [marks, setMarks] = useState<DiaryMark[]>([]);
  const [serverMedia, setServerMedia] = useState<DiaryMediaItem[]>([]);
  const [localMedia, setLocalMedia] = useState<LocalDiaryMedia[]>([]);

  const [tabSheetOpen, setTabSheetOpen] = useState(false);
  const [dateSheetOpen, setDateSheetOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [savedSnapshot, setSavedSnapshot] = useState<string>('');
  const [hasPersisted, setHasPersisted] = useState<boolean>(!isNewInitial);
  // True once the note existed before opening or the user pressed Guardar (autosaved drafts stay "Nova nota").
  const [savedByUser, setSavedByUser] = useState<boolean>(!isNewInitial);

  const [locating, setLocating] = useState(false);
  const [fetchingWeather, setFetchingWeather] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [locationNeedsSettings, setLocationNeedsSettings] = useState(false);
  const [weatherOutcome, setWeatherOutcome] = useState<'offline' | 'error' | null>(null);
  const [offline, setOffline] = useState(false);
  const [locationOpen, setLocationOpen] = useState(true);
  const [removeLocationOpen, setRemoveLocationOpen] = useState(false);

  const [photoModalOpen, setPhotoModalOpen] = useState(false);
  const [videoModalOpen, setVideoModalOpen] = useState(false);
  const [audioModalOpen, setAudioModalOpen] = useState(false);
  const [drawingModalOpen, setDrawingModalOpen] = useState(false);
  const [attachingMedia, setAttachingMedia] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);

  const [seekRequest, setSeekRequest] = useState<SeekRequest | null>(null);
  const seekNonceRef = useRef(0);
  const [playbackPositionMs, setPlaybackPositionMs] = useState(0);
  const [playbackActive, setPlaybackActive] = useState(false);
  const [editingMarkIndex, setEditingMarkIndex] = useState<number | null>(null);
  const [editingMarkText, setEditingMarkText] = useState('');
  const [deleteMarkIndex, setDeleteMarkIndex] = useState<number | null>(null);

  const savedSnapshotRef = useRef<string>('');
  const scrollRef = useRef<ScrollViewInstance>(null);
  const bodyLayoutYRef = useRef(0);
  const [bodyFocused, setBodyFocused] = useState(false);
  const hasPersistedRef = useRef<boolean>(!isNewInitial);
  const deletedRef = useRef<boolean>(false);
  const skipPreventRemoveRef = useRef<boolean>(false);
  const weatherPromiseRef = useRef<Promise<Record<string, unknown> | null> | null>(null);
  const locationNonceRef = useRef(0);
  const draftRef = useRef<DraftSnapshot>({
    title: '',
    body: '',
    takenAt,
    tabId,
    latitude: null,
    longitude: null,
    accuracyM: null,
    weather: null,
    marks: [],
  });

  useEffect(() => {
    draftRef.current = {
      title,
      body,
      takenAt,
      tabId,
      latitude,
      longitude,
      accuracyM,
      weather,
      marks,
    };
  }, [accuracyM, body, latitude, longitude, marks, tabId, takenAt, title, weather]);

  useEffect(() => {
    let active = true;

    async function hydrate() {
      if (!studyId || !noteId) {
        if (active) {
          setLoading(false);
        }
        return;
      }

      const [teamSession, allTabs, existingNote, stagedMedia] = await Promise.all([
        getTeamSession(studyId).catch(() => null),
        listStudyTabs(studyId).catch(() => []),
        getLocalNote(noteId).catch(() => null),
        listLocalMediaForNote(noteId).catch(() => []),
      ]);

      if (!active) {
        return;
      }

      if (!teamSession) {
        router.replace(teamHref('/team'));
        return;
      }

      setSession(teamSession);

      if (existingNote) {
        const noteOwnerId = existingNote.authorUserId ?? teamSession.user.id;
        const ownerTabs = allTabs.filter(
          (tab) => tab.ownerUserId === noteOwnerId || tab.ownerUserId === null,
        );
        setTabs(ownerTabs);
        setNoteKind(existingNote.kind);
        setAuthorUserId(existingNote.authorUserId);
        setAuthorName(existingNote.authorName);

        const loadedDraft: DraftSnapshot = {
          title: existingNote.title,
          body: existingNote.body,
          takenAt: existingNote.takenAt,
          tabId: existingNote.tabId,
          latitude: existingNote.latitude,
          longitude: existingNote.longitude,
          accuracyM: existingNote.accuracyM,
          weather: existingNote.weather,
          marks: existingNote.marks,
        };
        setTitle(loadedDraft.title);
        setBody(loadedDraft.body);
        setTakenAt(loadedDraft.takenAt);
        setTabId(loadedDraft.tabId);
        setLatitude(loadedDraft.latitude);
        setLongitude(loadedDraft.longitude);
        setAccuracyM(loadedDraft.accuracyM);
        setWeather(loadedDraft.weather);
        setMarks(loadedDraft.marks);
        setServerMedia(existingNote.media);
        setLocalMedia(stagedMedia);
        setWeatherOutcome(null);
        setLocationOpen(true);
        draftRef.current = loadedDraft;
        hasPersistedRef.current = true;
        setHasPersisted(true);
        setSavedByUser(true);
        const key = snapshotKey(loadedDraft);
        savedSnapshotRef.current = key;
        setSavedSnapshot(key);
      } else {
        const ownTabs = allTabs.filter(
          (tab) => tab.ownerUserId === teamSession.user.id || tab.ownerUserId === null,
        );
        setTabs(ownTabs);
        setNoteKind('note');
        setAuthorUserId(teamSession.user.id);
        setAuthorName(teamSession.user.name);

        const nowIso = new Date().toISOString();
        const fallbackTabId =
          ownTabs.find((tab) => tab.id === initialTabParam)?.id ?? ownTabs[0]?.id ?? '';
        const initialDraft: DraftSnapshot = {
          title: '',
          body: '',
          takenAt: nowIso,
          tabId: fallbackTabId,
          latitude: null,
          longitude: null,
          accuracyM: null,
          weather: null,
          marks: [],
        };
        setTitle('');
        setBody('');
        setTakenAt(nowIso);
        setTabId(fallbackTabId);
        setLatitude(null);
        setLongitude(null);
        setAccuracyM(null);
        setWeather(null);
        setMarks([]);
        setServerMedia([]);
        setLocalMedia(stagedMedia);
        setWeatherOutcome(null);
        setLocationOpen(true);
        draftRef.current = initialDraft;
        hasPersistedRef.current = false;
        setHasPersisted(false);
        const key = snapshotKey(initialDraft);
        savedSnapshotRef.current = key;
        setSavedSnapshot(key);
      }

      setLoading(false);
    }

    void hydrate();
    return () => {
      active = false;
    };
  }, [initialTabParam, noteId, studyId]);

  // Keep media and server-updated marks fresh when background sync finishes.
  useEffect(() => {
    if (!studyId || !noteId) {
      return;
    }
    return subscribeDiary((changedStudyId) => {
      if (changedStudyId && changedStudyId !== studyId) {
        return;
      }
      void Promise.all([
        getLocalNote(noteId).catch(() => null),
        listLocalMediaForNote(noteId).catch(() => []),
      ]).then(([latestNote, latestLocal]) => {
        setLocalMedia(latestLocal);
        if (latestNote) {
          setServerMedia(latestNote.media);
          if (!latestNote.dirty) {
            setMarks(latestNote.marks);
          }
        }
      });
    });
  }, [noteId, studyId]);

  // Track connectivity so the "Local e tempo" block can explain missing weather while offline.
  useEffect(() => {
    const unsubscribe = NetInfo.addEventListener((state) => {
      setOffline(state.isConnected === false);
    });
    void NetInfo.fetch()
      .then((state) => setOffline(state.isConnected === false))
      .catch(() => undefined);
    return unsubscribe;
  }, []);

  const isOtherAuthor = Boolean(
    session && authorUserId && authorUserId !== session.user.id,
  );

  const persistDraft = useCallback(
    async (forceSave: boolean): Promise<boolean> => {
      if (deletedRef.current || !studyId || !noteId || !session) {
        return false;
      }
      if (authorUserId && authorUserId !== session.user.id) {
        return false;
      }

      if (weatherPromiseRef.current) {
        await weatherPromiseRef.current.catch(() => null);
      }

      const current = draftRef.current;
      const key = snapshotKey(current);
      const hasChanges = key !== savedSnapshotRef.current;

      const isBlankNew =
        !hasPersistedRef.current &&
        current.title.trim().length === 0 &&
        current.body.trim().length === 0 &&
        current.latitude === null &&
        current.longitude === null &&
        current.marks.length === 0;

      if (!forceSave && isBlankNew) {
        return false;
      }
      if (!forceSave && !hasChanges) {
        return false;
      }

      let resolvedTabId = current.tabId;
      if (!resolvedTabId) {
        const defaultTab = await ensureDefaultLocalTab(
          studyId,
          session.user.id,
          session.user.name,
          Crypto.randomUUID(),
          tt('diary.defaultTab'),
        );
        resolvedTabId = defaultTab.id;
        setTabId(defaultTab.id);
        setTabs((prev) =>
          prev.some((item) => item.id === defaultTab.id) ? prev : [...prev, defaultTab],
        );
      }

      await saveLocalNote({
        id: noteId,
        studyId,
        tabId: resolvedTabId,
        authorUserId: authorUserId ?? session.user.id,
        authorName: authorName ?? session.user.name,
        updatedByName: session.user.name,
        kind: noteKind,
        title: current.title,
        body: current.body,
        takenAt: current.takenAt,
        latitude: current.latitude,
        longitude: current.longitude,
        accuracyM: current.accuracyM,
        weather: current.weather,
        marks: current.marks,
      });

      // Only mark the draft as saved after SQLite accepted it, so a write error never looks saved.
      const nextKey = snapshotKey({ ...current, tabId: resolvedTabId });
      savedSnapshotRef.current = nextKey;
      setSavedSnapshot(nextKey);
      hasPersistedRef.current = true;
      setHasPersisted(true);

      void syncStudy(studyId);
      return true;
    },
    [authorName, authorUserId, noteKind, noteId, session, studyId],
  );

  const currentKey = snapshotKey({
    title,
    body,
    takenAt,
    tabId,
    latitude,
    longitude,
    accuracyM,
    weather,
    marks,
  });
  const hasContent =
    title.trim().length > 0 ||
    body.trim().length > 0 ||
    latitude !== null ||
    marks.length > 0;
  const shouldAutosaveOnLeave =
    !loading &&
    Boolean(session) &&
    !isOtherAuthor &&
    savedSnapshot.length > 0 &&
    currentKey !== savedSnapshot &&
    (hasPersisted || hasContent);

  usePreventRemove(
    shouldAutosaveOnLeave,
    useCallback(
      ({ repeat }) => {
        if (deletedRef.current || skipPreventRemoveRef.current) {
          repeat();
          return;
        }
        void persistDraft(false).finally(() => {
          repeat();
        });
      },
      [persistDraft],
    ),
  );

  // A brand-new note with no title, text, attachments, location or marks has nothing to store.
  const isBlankNewDraft = (): boolean =>
    !hasPersistedRef.current &&
    draftRef.current.title.trim().length === 0 &&
    draftRef.current.body.trim().length === 0 &&
    draftRef.current.latitude === null &&
    draftRef.current.longitude === null &&
    draftRef.current.marks.length === 0 &&
    localMedia.length === 0 &&
    serverMedia.length === 0;

  const leaveAfterSave = () => {
    skipPreventRemoveRef.current = true;
    if (router.canGoBack()) {
      router.back();
    } else if (studyId) {
      router.replace(teamHref(`/team/${encodeURIComponent(studyId)}`));
    }
  };

  const handleExplicitSave = async () => {
    if (isOtherAuthor) {
      return;
    }
    if (isBlankNewDraft()) {
      leaveAfterSave();
      return;
    }
    setSaving(true);
    try {
      await persistDraft(true);
      setSavedByUser(true);
      const savedNote = await getLocalNote(noteId).catch(() => null);
      markNoteSavedToast({
        studyId,
        tabId: savedNote?.tabId,
        noteId,
      });
      leaveAfterSave();
    } finally {
      setSaving(false);
    }
  };

  const handleBackPress = async () => {
    if (!isOtherAuthor) {
      await persistDraft(false);
    }
    router.back();
  };

  const confirmDelete = async () => {
    if (!noteId || !studyId || isOtherAuthor) {
      return;
    }
    deletedRef.current = true;
    setDeleteOpen(false);
    await markLocalNoteDeleted(noteId);
    void syncStudy(studyId);
    router.back();
  };

  // Starts a background weather lookup for the given coordinates, guarded by a request nonce.
  const requestWeather = (lat: number, lon: number, attempt: number) => {
    setFetchingWeather(true);
    const task = (async () => {
      try {
        const net = await NetInfo.fetch().catch(() => null);
        if (locationNonceRef.current !== attempt) {
          return null;
        }
        if (!isWithinWeatherWindow(draftRef.current.takenAt)) {
          return null;
        }
        if (net !== null && net.isConnected === false) {
          setWeatherOutcome('offline');
          return null;
        }
        const fetchedWeather = await fetchWeatherWithOneRetry(
          lat,
          lon,
          () => locationNonceRef.current !== attempt,
        );
        if (locationNonceRef.current !== attempt) {
          return null;
        }
        if (!isWithinWeatherWindow(draftRef.current.takenAt)) {
          setWeather(null);
          setWeatherOutcome(null);
          return null;
        }
        if (fetchedWeather) {
          draftRef.current = {
            ...draftRef.current,
            weather: fetchedWeather,
          };
          setWeather(fetchedWeather);
          setWeatherOutcome(null);
        } else {
          setWeatherOutcome('error');
        }
        return fetchedWeather;
      } catch {
        if (locationNonceRef.current === attempt) {
          setWeatherOutcome('error');
        }
        return null;
      }
    })().finally(() => {
      if (weatherPromiseRef.current === task) {
        weatherPromiseRef.current = null;
      }
      if (locationNonceRef.current === attempt) {
        setFetchingWeather(false);
      }
    });
    weatherPromiseRef.current = task;
    return task;
  };

  const applyDateEdit = (nextIso: string) => {
    if (isOtherAuthor) {
      return;
    }
    const weatherAllowed = isWithinWeatherWindow(nextIso);
    draftRef.current = {
      ...draftRef.current,
      takenAt: nextIso,
      ...(weatherAllowed ? {} : { weather: null }),
    };
    if (!weatherAllowed) {
      locationNonceRef.current += 1;
      weatherPromiseRef.current = null;
      setLocating(false);
      setWeather(null);
      setWeatherOutcome(null);
      setFetchingWeather(false);
    } else if (
      draftRef.current.latitude !== null &&
      draftRef.current.longitude !== null &&
      !draftRef.current.weather &&
      !weatherPromiseRef.current &&
      !fetchingWeather
    ) {
      // The note's time became "now" again: fetch current weather once for the existing location.
      const attempt = ++locationNonceRef.current;
      setWeatherOutcome(null);
      void requestWeather(
        draftRef.current.latitude,
        draftRef.current.longitude,
        attempt,
      );
    }
    setSavedNotice(false);
    setTakenAt(nextIso);
    setDateSheetOpen(false);
  };

  const cancelLocate = () => {
    // Bumping the nonce makes the in-flight location/weather callbacks ignore their result.
    locationNonceRef.current += 1;
    setLocating(false);
    setFetchingWeather(false);
    setLocationError(null);
    setLocationNeedsSettings(false);
  };

  const handleAddLocation = async () => {
    if (locating || isOtherAuthor) {
      return;
    }
    const attempt = ++locationNonceRef.current;
    setLocating(true);
    setFetchingWeather(false);
    setLocationError(null);
    setLocationNeedsSettings(false);
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (locationNonceRef.current !== attempt) {
        return;
      }
      if (!permission.granted) {
        setLocationError(tt('note.locationPermissionDenied'));
        setLocationNeedsSettings(true);
        setLocationOpen(true);
        return;
      }

      const current = await withTimeout(
        Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
        LOCATION_TIMEOUT_MS,
      );
      if (locationNonceRef.current !== attempt) {
        return;
      }
      const position =
        current ??
        (await withTimeout(Location.getLastKnownPositionAsync(), LOCATION_TIMEOUT_MS));
      if (locationNonceRef.current !== attempt) {
        return;
      }
      if (!position) {
        setLocationError(tt('note.locationError'));
        setLocationOpen(true);
        return;
      }

      const { latitude: lat, longitude: lon, accuracy } = position.coords;
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
        setLocationError(tt('note.locationError'));
        setLocationOpen(true);
        return;
      }

      const safeAccuracy =
        typeof accuracy === 'number' &&
        Number.isFinite(accuracy) &&
        accuracy >= 0 &&
        accuracy <= 100_000
          ? Math.round(accuracy)
          : null;

      setSavedNotice(false);
      setLatitude(lat);
      setLongitude(lon);
      setAccuracyM(safeAccuracy);
      setWeather(null);
      setWeatherOutcome(null);
      setLocationError(null);
      setLocationOpen(true);
      draftRef.current = {
        ...draftRef.current,
        latitude: lat,
        longitude: lon,
        accuracyM: safeAccuracy,
        weather: null,
      };

      // Current weather only makes sense for notes written around now.
      if (!isWithinWeatherWindow(draftRef.current.takenAt)) {
        setWeatherOutcome(null);
        return;
      }

      // Weather is optional enrichment: never block on it, just show "A obter tempo…" until done.
      void requestWeather(lat, lon, attempt);
    } catch {
      if (locationNonceRef.current === attempt) {
        setLocationError(tt('note.locationError'));
        setLocationOpen(true);
      }
    } finally {
      if (locationNonceRef.current === attempt) {
        setLocating(false);
      }
    }
  };

  const confirmRemoveLocation = () => {
    setRemoveLocationOpen(false);
    if (isOtherAuthor) {
      return;
    }
    locationNonceRef.current += 1;
    weatherPromiseRef.current = null;
    draftRef.current = {
      ...draftRef.current,
      latitude: null,
      longitude: null,
      accuracyM: null,
      weather: null,
    };
    setFetchingWeather(false);
    setSavedNotice(false);
    setLatitude(null);
    setLongitude(null);
    setAccuracyM(null);
    setWeather(null);
    setWeatherOutcome(null);
    setLocationError(null);
    setLocationNeedsSettings(false);
    setLocationOpen(true);
  };

  const openLocationInMap = () => {
    if (latitude === null || longitude === null) {
      return;
    }
    void ExpoLinking.openURL(`geo:${latitude},${longitude}?q=${latitude},${longitude}`).catch(
      () => undefined,
    );
  };

  const handleLocationRowPress = () => {
    if (isOtherAuthor) {
      return;
    }
    if (latitude !== null && longitude !== null) {
      setLocationOpen((prev) => !prev);
      return;
    }
    void handleAddLocation();
  };

  const handleStageMedia = async (
    uri: string,
    mimeType: string,
    isTempFile: boolean,
    kind?: DiaryAttachmentKind,
  ) => {
    if (!studyId || !noteId || !session || isOtherAuthor) {
      return;
    }
    setAttachingMedia(true);
    setMediaError(null);
    try {
      // Flush any unsaved editor state (e.g. weather/location/body) to SQLite before staging media and syncing.
      await persistDraft(!hasPersistedRef.current);
      await stageDiaryMedia({
        studyId,
        noteId,
        sourceUri: uri,
        mimeType,
        kind,
        updatedByName: session.user.name,
      });
      if (isTempFile) {
        discardDiaryMediaFile(uri);
      }
      const nextLocal = await listLocalMediaForNote(noteId);
      setLocalMedia(nextLocal);
      setSavedNotice(false);
      void syncStudy(studyId);
    } catch (cause) {
      const message =
        cause instanceof DiaryMediaError ? cause.message : tt('note.media.invalid');
      setMediaError(message);
      throw new Error(message);
    } finally {
      setAttachingMedia(false);
    }
  };

  const handleRemoveLocalMedia = async (localMediaId: string) => {
    if (!studyId || !noteId || !session || isOtherAuthor) {
      return;
    }
    setMediaError(null);
    await persistDraft(false);
    await removeLocalDiaryMedia(studyId, noteId, localMediaId, session.user.name);
    const nextLocal = await listLocalMediaForNote(noteId);
    setLocalMedia(nextLocal);
    void syncStudy(studyId);
  };

  const handleRemoveServerMedia = async (mediaId: string) => {
    if (!studyId || !noteId || !session || isOtherAuthor) {
      return;
    }
    setMediaError(null);
    await persistDraft(false);
    await removeServerDiaryMedia(noteId, mediaId, session.user.name);
    setServerMedia((prev) => prev.filter((item) => item.id !== mediaId));
    void syncStudy(studyId);
  };

  const handleSeekMark = (offsetMs: number) => {
    seekNonceRef.current += 1;
    setPlaybackPositionMs(offsetMs);
    setPlaybackActive(true);
    setSeekRequest({ offsetMs, nonce: seekNonceRef.current });
  };

  const handlePlaybackProgress = useCallback((positionMs: number, active: boolean) => {
    setPlaybackPositionMs(positionMs);
    setPlaybackActive(active);
  }, []);

  const playingMarkIndex = useMemo(
    () => (playbackActive ? activeMarkIndex(marks, playbackPositionMs) : -1),
    [marks, playbackActive, playbackPositionMs],
  );

  const currentTabName = useMemo(() => {
    return tabs.find((tab) => tab.id === tabId)?.name ?? tt('diary.defaultTab');
  }, [tabId, tabs]);

  const hasConversationSection = noteKind === 'conversation' || marks.length > 0;
  const conversationMedia = useMemo(() => {
    if (!hasConversationSection) {
      return {
        recordingServerId: null,
        recordingLocalId: null,
        recordingUri: null,
        genericServerMedia: serverMedia,
        genericLocalMedia: localMedia,
      };
    }
    return splitConversationMedia(marks, serverMedia, localMedia);
  }, [hasConversationSection, localMedia, marks, serverMedia]);

  // Keep the focused body text area visible above the keyboard once the editor shrinks.
  useEffect(() => {
    if (keyboardHeight <= 0 || !bodyFocused) {
      return;
    }
    const timer = setTimeout(() => {
      scrollRef.current?.scrollTo({
        y: Math.max(0, bodyLayoutYRef.current - spacing.md),
        animated: true,
      });
    }, 80);
    return () => clearTimeout(timer);
  }, [bodyFocused, keyboardHeight]);

  const weatherSummaryLine = useMemo(() => {
    const text = formatDiaryWeather(weather);
    if (!text) {
      return null;
    }
    const fetchedAt =
      weather && typeof weather.fetched_at === 'string' ? weather.fetched_at : null;
    const clock = formatDiaryClock(fetchedAt);
    return clock ? `${text} · ${tt('note.weatherObtainedAt', { time: clock })}` : text;
  }, [weather]);

  const hasLocation = latitude !== null && longitude !== null;
  const locationState: 'empty' | 'locating' | 'located' | 'denied' | 'error' = locating
    ? 'locating'
    : hasLocation
      ? 'located'
      : locationError
        ? locationNeedsSettings
          ? 'denied'
          : 'error'
        : 'empty';

  let locationRowValue: string;
  if (isOtherAuthor && locationState === 'empty') {
    locationRowValue = tt('note.locationNone');
  } else if (locationState === 'locating') {
    locationRowValue = tt('note.locationLocating');
  } else if (locationState === 'located') {
    locationRowValue = tt('note.locationAdded');
  } else if (locationState === 'denied') {
    locationRowValue = tt('note.locationDeniedValue');
  } else if (locationState === 'error') {
    locationRowValue = tt('note.locationErrorValue');
  } else {
    locationRowValue = tt('note.locationAdd');
  }

  let weatherDisplay: WeatherDisplay | null = null;
  if (fetchingWeather) {
    weatherDisplay = { kind: 'loading', text: tt('note.weatherLoading') };
  } else if (weatherSummaryLine) {
    weatherDisplay = { kind: 'text', text: weatherSummaryLine };
  } else if (isOtherAuthor) {
    weatherDisplay = null;
  } else if (!isWithinWeatherWindow(takenAt)) {
    weatherDisplay = { kind: 'muted', text: tt('note.weatherOnlyNow') };
  } else if (offline || weatherOutcome === 'offline') {
    weatherDisplay = { kind: 'muted', text: tt('note.weatherOffline') };
  } else if (weatherOutcome === 'error') {
    weatherDisplay = { kind: 'muted', text: tt('note.weatherError') };
  } else {
    weatherDisplay = { kind: 'muted', text: tt('note.weatherNotRecorded') };
  }

  const accuracyLabel = formatDiaryAccuracyBadge(accuracyM);
  const accuracyLevel = diaryAccuracyLevel(accuracyM);
  const showLocationDetails = !isOtherAuthor
    ? locationState === 'locating' ||
      (locationState === 'located' && locationOpen) ||
      locationState === 'denied' ||
      locationState === 'error'
    : hasLocation;

  const screenTitle = isOtherAuthor
    ? tt('note.viewTitle')
    : noteKind === 'conversation'
      ? tt('conversation.title')
      : !savedByUser
        ? tt('note.newTitle')
        : tt('note.editTitle');

  const marksCountLabel =
    marks.length === 1
      ? tt('diary.markCountOne')
      : tt('diary.markCount', { count: marks.length });

  if (loading || !session) {
    return (
      <Screen contentStyle={styles.loadingScreen}>
        <StatusBar style="dark" />
        <ActivityIndicator color={colors.primary} size="large" />
      </Screen>
    );
  }

  return (
    <View style={[styles.root, { paddingBottom: keyboardHeight }]}>
      <SafeAreaView
        edges={keyboardHeight > 0 ? ['top'] : ['top', 'bottom']}
        style={styles.safeArea}
      >
        <ScrollView
          ref={scrollRef}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
      <StatusBar style="dark" />

      <View style={styles.header}>
        <BackButton
          onPress={() => {
            void handleBackPress();
          }}
        />
        <Text numberOfLines={1} style={styles.headerTitle}>
          {screenTitle}
        </Text>
        <View style={styles.headerActions}>
          {!isOtherAuthor && savedByUser ? (
            <Pressable
              accessibilityLabel={tt('note.delete')}
              accessibilityRole="button"
              onPress={() => setDeleteOpen(true)}
              style={({ pressed }) => [styles.deleteButton, pressed && styles.pressed]}
            >
              <Ionicons name="trash-outline" size={20} color="#9B1C1C" />
            </Pressable>
          ) : null}

          {!isOtherAuthor ? (
            <Pressable
              accessibilityRole="button"
              disabled={saving}
              onPress={() => {
                void handleExplicitSave();
              }}
              style={({ pressed }) => [
                styles.savePill,
                savedNotice && styles.savePillDone,
                pressed && styles.pressed,
              ]}
            >
              <Text style={[styles.saveLabel, savedNotice && styles.saveLabelDone]}>
                {saving ? tt('note.saving') : savedNotice ? tt('note.saved') : tt('note.save')}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>

      {isOtherAuthor ? (
        <View style={styles.authorBanner}>
          <Ionicons name="lock-closed-outline" size={15} color={colors.primaryDark} />
          <Text style={styles.authorBannerText}>
            {tt('diary.authorNote', {
              name: authorName ?? tt('diary.otherAuthorFallback'),
            })}
          </Text>
        </View>
      ) : null}

      <TextInput
        accessibilityLabel={tt('note.titleLabel')}
        editable={!isOtherAuthor}
        maxLength={200}
        multiline
        onChangeText={(value) => {
          if (isOtherAuthor) {
            return;
          }
          const nextTitle = value.replace(/[\r\n]+/g, ' ');
          draftRef.current = { ...draftRef.current, title: nextTitle };
          setSavedNotice(false);
          setTitle(nextTitle);
        }}
        placeholder={tt('note.titlePlaceholder')}
        placeholderTextColor={colors.textMuted}
        returnKeyType="done"
        style={styles.titleInput}
        submitBehavior="blurAndSubmit"
        value={title}
      />

      <View style={styles.metaCard}>
        <Pressable
          accessibilityRole={isOtherAuthor ? undefined : 'button'}
          disabled={isOtherAuthor || tabs.length === 0}
          onPress={() => setTabSheetOpen(true)}
          style={({ pressed }) => [
            styles.metaRow,
            styles.metaDivider,
            pressed && !isOtherAuthor && styles.pressed,
          ]}
        >
          <View style={styles.metaIconWrap}>
            <Ionicons name="folder-outline" size={18} color={colors.primary} />
          </View>
          <View style={styles.metaText}>
            <Text style={styles.metaLabel}>{tt('note.tabLabel')}</Text>
            <Text style={styles.metaValue}>{currentTabName}</Text>
          </View>
          {!isOtherAuthor ? (
            <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
          ) : null}
        </Pressable>

        <Pressable
          accessibilityRole={isOtherAuthor ? undefined : 'button'}
          disabled={isOtherAuthor}
          onPress={() => setDateSheetOpen(true)}
          style={({ pressed }) => [
            styles.metaRow,
            styles.metaDivider,
            pressed && !isOtherAuthor && styles.pressed,
          ]}
        >
          <View style={styles.metaIconWrap}>
            <Ionicons name="time-outline" size={18} color={colors.primary} />
          </View>
          <View style={styles.metaText}>
            <Text style={styles.metaLabel}>{tt('note.dateTimeLabel')}</Text>
            <Text style={styles.metaValue}>{formatDiaryDateTime(takenAt)}</Text>
          </View>
          {!isOtherAuthor ? (
            <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
          ) : null}
        </Pressable>

        <Pressable
          accessibilityRole={isOtherAuthor ? undefined : 'button'}
          disabled={isOtherAuthor || locationState === 'locating'}
          onPress={handleLocationRowPress}
          style={({ pressed }) => [
            styles.metaRow,
            pressed && !isOtherAuthor && locationState !== 'locating' && styles.pressed,
          ]}
        >
          <View style={styles.metaIconWrap}>
            <Ionicons name="location-outline" size={18} color={colors.primary} />
          </View>
          <View style={styles.metaText}>
            <Text style={styles.metaLabel}>{tt('note.locationAndWeather')}</Text>
            <View style={styles.metaValueRow}>
              {locationState === 'locating' ? (
                <ActivityIndicator color={colors.primary} size="small" />
              ) : null}
              <Text
                style={[
                  styles.metaValue,
                  !isOtherAuthor && locationState === 'empty' && styles.metaValueAction,
                ]}
              >
                {locationRowValue}
              </Text>
            </View>
          </View>
          {!isOtherAuthor ? (
            <Ionicons
              name={
                locationState === 'located'
                  ? locationOpen
                    ? 'chevron-up'
                    : 'chevron-down'
                  : 'chevron-forward'
              }
              size={18}
              color={colors.textMuted}
            />
          ) : null}
        </Pressable>

        {showLocationDetails ? (
          <View style={styles.locationDetail}>
            {locationState === 'locating' ? (
              // The row already shows a spinner and "A obter localização…"; avoid a second one.
              !isOtherAuthor ? (
                <View style={styles.locationActions}>
                  <Pressable
                    accessibilityRole="button"
                    onPress={cancelLocate}
                    style={({ pressed }) => [styles.actionChip, pressed && styles.pressed]}
                  >
                    <Text style={styles.actionChipLabel}>
                      {tt('note.locationCancel')}
                    </Text>
                  </Pressable>
                </View>
              ) : null
            ) : null}

            {locationState === 'located' && latitude !== null && longitude !== null ? (
              <>
                <Text style={styles.locationCoords}>
                  {formatDiaryCoordinates(latitude, longitude, null)}
                </Text>
                <View style={styles.locationFactsRow}>
                  {accuracyLabel ? (
                    <View
                      style={[
                        styles.accuracyBadge,
                        accuracyLevel === 'good'
                          ? styles.accuracyBadgeGood
                          : accuracyLevel === 'fair'
                            ? styles.accuracyBadgeFair
                            : styles.accuracyBadgePoor,
                      ]}
                    >
                      <Text
                        style={[
                          styles.accuracyBadgeText,
                          accuracyLevel === 'good'
                            ? styles.accuracyTextGood
                            : accuracyLevel === 'fair'
                              ? styles.accuracyTextFair
                              : styles.accuracyTextPoor,
                        ]}
                      >
                        {accuracyLabel}
                      </Text>
                    </View>
                  ) : null}
                  {weatherDisplay ? (
                    <View style={styles.weatherRow}>
                      {weatherDisplay.kind === 'loading' ? (
                        <ActivityIndicator color={colors.textMuted} size="small" />
                      ) : (
                        <Ionicons
                          name="partly-sunny-outline"
                          size={15}
                          color={
                            weatherDisplay.kind === 'text'
                              ? colors.primaryDark
                              : colors.textMuted
                          }
                        />
                      )}
                      <Text
                        style={[
                          styles.weatherText,
                          weatherDisplay.kind === 'muted' && styles.weatherTextMuted,
                        ]}
                      >
                        {weatherDisplay.text}
                      </Text>
                    </View>
                  ) : null}
                </View>
                {locationError ? (
                  <Text style={styles.locationError}>{locationError}</Text>
                ) : null}
                {!isOtherAuthor ? (
                  <View style={styles.locationActions}>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {
                        void handleAddLocation();
                      }}
                      style={({ pressed }) => [
                        styles.actionChip,
                        styles.actionChipPrimary,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Ionicons name="refresh-outline" size={15} color={colors.primaryDark} />
                      <Text style={styles.actionChipLabel}>
                        {tt('note.locationRefresh')}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      onPress={openLocationInMap}
                      style={({ pressed }) => [
                        styles.actionChip,
                        styles.actionChipPrimary,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Ionicons name="map-outline" size={15} color={colors.primaryDark} />
                      <Text style={styles.actionChipLabel}>
                        {tt('note.locationOpenMap')}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => setRemoveLocationOpen(true)}
                      style={({ pressed }) => [
                        styles.actionChip,
                        styles.actionChipDanger,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Ionicons name="trash-outline" size={15} color="#9B1C1C" />
                      <Text style={styles.actionChipLabelDanger}>
                        {tt('note.locationRemove')}
                      </Text>
                    </Pressable>
                  </View>
                ) : null}
              </>
            ) : null}

            {locationState === 'denied' || locationState === 'error' ? (
              <View style={styles.locationIssue}>
                <Text style={styles.locationError}>{locationError}</Text>
                {locationState === 'denied' ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      void Linking.openSettings().catch(() => undefined);
                    }}
                    style={({ pressed }) => [
                      styles.actionChip,
                      styles.actionChipPrimary,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Ionicons name="settings-outline" size={15} color={colors.primaryDark} />
                    <Text style={styles.actionChipLabel}>
                      {tt('note.locationOpenSettings')}
                    </Text>
                  </Pressable>
                ) : (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      void handleAddLocation();
                    }}
                    style={({ pressed }) => [
                      styles.actionChip,
                      styles.actionChipPrimary,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Ionicons name="refresh-outline" size={15} color={colors.primaryDark} />
                    <Text style={styles.actionChipLabel}>
                      {tt('note.locationRetry')}
                    </Text>
                  </Pressable>
                )}
              </View>
            ) : null}
          </View>
        ) : null}
      </View>

      {hasConversationSection ? (
        <Card style={styles.conversationCard}>
          <View style={styles.sectionHeaderRow}>
            <Text style={styles.sectionHeading}>
              {tt('conversation.audioPlayerTitle')}
            </Text>
          </View>
          {conversationMedia.recordingUri ? (
            <DiaryAudioPlayer
              marks={marks}
              onProgress={handlePlaybackProgress}
              seekRequest={seekRequest}
              sourceUri={conversationMedia.recordingUri}
            />
          ) : (
            <Text style={styles.mutedHint}>{tt('conversation.noAudioAvailable')}</Text>
          )}

          {marks.length > 0 ? (
            <View style={styles.marksBlock}>
              <View style={styles.marksHeaderRow}>
                <Text style={styles.marksHeading}>{tt('conversation.marksTitle')}</Text>
                <Text style={styles.marksCountLabel}>{marksCountLabel}</Text>
              </View>
              <Text style={styles.marksHint}>{tt('conversation.tapMarkHint')}</Text>
              {marks.map((mark, index) => {
                const isPlayingMark = index === playingMarkIndex;
                return (
                  <View
                    key={`${mark.offset_ms}-${index}`}
                    style={[styles.markRow, isPlayingMark && styles.markRowActive]}
                  >
                    <Pressable
                      accessibilityRole="button"
                      disabled={!conversationMedia.recordingUri}
                      onPress={() => handleSeekMark(mark.offset_ms)}
                      style={({ pressed }) => [styles.markSeekArea, pressed && styles.pressed]}
                    >
                      <View
                        style={[
                          styles.markTimeBadge,
                          isPlayingMark && styles.markTimeBadgeActive,
                        ]}
                      >
                        <Text
                          style={[
                            styles.markTimeText,
                            isPlayingMark && styles.markTimeTextActive,
                          ]}
                        >
                          {formatMarkOffset(mark.offset_ms)}
                        </Text>
                      </View>
                      <Text
                        style={[
                          styles.markText,
                          isPlayingMark && styles.markTextActive,
                        ]}
                      >
                        {mark.text}
                      </Text>
                    </Pressable>
                    {!isOtherAuthor ? (
                      <>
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
                          onPress={() => setDeleteMarkIndex(index)}
                          style={({ pressed }) => [styles.markIconBtn, pressed && styles.pressed]}
                        >
                          <Ionicons name="trash-outline" size={16} color="#9B1C1C" />
                        </Pressable>
                      </>
                    ) : null}
                  </View>
                );
              })}
            </View>
          ) : null}
        </Card>
      ) : null}

      <View
        onLayout={(event) => {
          bodyLayoutYRef.current = event.nativeEvent.layout.y;
        }}
        style={styles.bodyCard}
      >
        <TextInput
          accessibilityLabel={tt('note.bodyLabel')}
          editable={!isOtherAuthor}
          maxLength={50000}
          multiline
          onBlur={() => setBodyFocused(false)}
          onChangeText={(value) => {
            if (isOtherAuthor) {
              return;
            }
            draftRef.current = { ...draftRef.current, body: value };
            setSavedNotice(false);
            setBody(value);
          }}
          onFocus={() => setBodyFocused(true)}
          placeholder={tt('note.bodyPlaceholder')}
          placeholderTextColor={colors.textMuted}
          style={styles.bodyInput}
          textAlignVertical="top"
          value={body}
        />
      </View>

      <NoteAttachments
        attaching={attachingMedia}
        editable={!isOtherAuthor}
        error={mediaError}
        localMedia={conversationMedia.genericLocalMedia}
        media={conversationMedia.genericServerMedia}
        onAttachAudio={() => {
          setMediaError(null);
          setAudioModalOpen(true);
        }}
        onAttachDrawing={() => {
          setMediaError(null);
          setDrawingModalOpen(true);
        }}
        onAttachPhoto={() => {
          setMediaError(null);
          setPhotoModalOpen(true);
        }}
        onAttachVideo={() => {
          setMediaError(null);
          setVideoModalOpen(true);
        }}
        onRemoveLocalMedia={(localMediaId) => {
          void handleRemoveLocalMedia(localMediaId);
        }}
        onRemoveServerMedia={(mediaId) => {
          void handleRemoveServerMedia(mediaId);
        }}
      />

      <SelectSheet
        hint={tt('note.tabSheetHint')}
        onClose={() => setTabSheetOpen(false)}
        onSelect={(selectedName) => {
          if (!isOtherAuthor) {
            const picked = tabs.find((item) => item.name === selectedName);
            if (picked) {
              draftRef.current = { ...draftRef.current, tabId: picked.id };
              setSavedNotice(false);
              setTabId(picked.id);
            }
          }
          setTabSheetOpen(false);
        }}
        options={tabs.map((item) => item.name)}
        selected={currentTabName}
        title={tt('note.tabLabel')}
        visible={tabSheetOpen}
      />

      <ConfirmSheet
        body={tt('note.deleteConfirmBody')}
        cancelLabel={tt('note.cancel')}
        confirmLabel={tt('note.deleteConfirm')}
        onCancel={() => setDeleteOpen(false)}
        onConfirm={() => {
          void confirmDelete();
        }}
        title={tt('note.deleteConfirmTitle')}
        tone="danger"
        visible={deleteOpen}
      />

      <ConfirmSheet
        body={tt('note.locationRemoveConfirmBody')}
        cancelLabel={tt('note.cancel')}
        confirmLabel={tt('note.locationRemoveConfirm')}
        onCancel={() => setRemoveLocationOpen(false)}
        onConfirm={confirmRemoveLocation}
        title={tt('note.locationRemoveTitle')}
        tone="danger"
        visible={removeLocationOpen}
      />

      <ConfirmSheet
        body={tt('conversation.deleteMarkConfirmBody')}
        cancelLabel={tt('note.cancel')}
        confirmLabel={tt('conversation.deleteMarkConfirm')}
        onCancel={() => setDeleteMarkIndex(null)}
        onConfirm={() => {
          if (deleteMarkIndex !== null) {
            setSavedNotice(false);
            setMarks((prev) => {
              const next = removeMark(prev, deleteMarkIndex);
              draftRef.current = { ...draftRef.current, marks: next };
              return next;
            });
          }
          setDeleteMarkIndex(null);
        }}
        title={tt('conversation.deleteMarkConfirmTitle')}
        tone="danger"
        visible={deleteMarkIndex !== null}
      />

      <DateTimeSheet
        onClose={() => setDateSheetOpen(false)}
        onConfirm={applyDateEdit}
        valueIso={takenAt}
        visible={dateSheetOpen}
      />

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
              style={styles.markEditInput}
              value={editingMarkText}
            />
            <View style={styles.modalActions}>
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
                  if (editingMarkIndex !== null && !isOtherAuthor) {
                    setSavedNotice(false);
                    setMarks((prev) => {
                      const next = updateMarkText(prev, editingMarkIndex, editingMarkText);
                      draftRef.current = { ...draftRef.current, marks: next };
                      return next;
                    });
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

      <DiaryPhotoModal
        onAttach={(uri, mimeType, isTempFile) =>
          handleStageMedia(uri, mimeType, isTempFile, 'photo')
        }
        onClose={() => setPhotoModalOpen(false)}
        visible={photoModalOpen}
      />
      <DiaryVideoModal
        onAttach={(uri, mimeType, isTempFile) =>
          handleStageMedia(uri, mimeType, isTempFile, 'video')
        }
        onClose={() => setVideoModalOpen(false)}
        visible={videoModalOpen}
      />
      <DiaryAudioModal
        onAttach={(uri, mimeType, isTempFile) =>
          handleStageMedia(uri, mimeType, isTempFile, 'audio')
        }
        onClose={() => setAudioModalOpen(false)}
        visible={audioModalOpen}
      />
      <DiaryDrawingModal
        onAttach={(uri, mimeType, isTempFile) =>
          handleStageMedia(uri, mimeType, isTempFile, 'drawing')
        }
        onClose={() => setDrawingModalOpen(false)}
        visible={drawingModalOpen}
      />
        </ScrollView>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  loadingScreen: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  root: {
    flex: 1,
    backgroundColor: colors.background,
  },
  safeArea: {
    flex: 1,
  },
  content: {
    flexGrow: 1,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xxxl,
    gap: spacing.md,
  },
  header: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  headerTitle: {
    flex: 1,
    fontFamily: fonts.bold,
    fontSize: 17,
    lineHeight: 22,
    color: colors.text,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  deleteButton: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 24,
    borderWidth: 1,
    borderColor: '#EDB4B4',
    backgroundColor: '#FDECEC',
  },
  savePill: {
    minHeight: 48,
    justifyContent: 'center',
    borderRadius: radii.pill,
    paddingHorizontal: spacing.lg,
    backgroundColor: colors.primary,
  },
  savePillDone: {
    backgroundColor: colors.successBackground,
  },
  saveLabel: {
    fontFamily: fonts.extrabold,
    fontSize: 14,
    lineHeight: 20,
    color: colors.white,
  },
  saveLabelDone: {
    color: colors.successText,
  },
  authorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: '#C9D7FF',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.primarySoft,
  },
  authorBannerText: {
    flex: 1,
    fontFamily: fonts.bold,
    fontSize: 14,
    lineHeight: 19,
    color: colors.primaryDark,
  },
  titleInput: {
    fontFamily: fonts.extrabold,
    fontSize: 24,
    lineHeight: 30,
    color: colors.text,
    paddingVertical: spacing.xs,
    textAlignVertical: 'top',
  },
  metaCard: {
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.surface,
    overflow: 'hidden',
  },
  metaRow: {
    minHeight: 68,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  metaDivider: {
    borderBottomWidth: 1,
    borderBottomColor: colors.divider,
  },
  metaIconWrap: {
    width: 36,
    height: 36,
    borderRadius: radii.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primarySoft,
  },
  metaText: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  metaLabel: {
    fontFamily: fonts.semibold,
    fontSize: 12,
    lineHeight: 16,
    color: colors.textMuted,
  },
  metaValueRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  metaValue: {
    flexShrink: 1,
    fontFamily: fonts.bold,
    fontSize: 15,
    lineHeight: 21,
    color: colors.text,
  },
  metaValueAction: {
    color: colors.primaryDark,
  },
  locationDetail: {
    borderTopWidth: 1,
    borderTopColor: colors.divider,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.lg,
    gap: spacing.sm,
  },
  locationCoords: {
    fontFamily: fonts.mono,
    fontSize: 14,
    lineHeight: 20,
    color: colors.text,
  },
  locationFactsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  accuracyBadge: {
    borderRadius: radii.pill,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  accuracyBadgeGood: {
    borderColor: '#CBE7D3',
    backgroundColor: colors.successBackground,
  },
  accuracyBadgeFair: {
    borderColor: '#F2D9A6',
    backgroundColor: '#FFF3DC',
  },
  accuracyBadgePoor: {
    borderColor: '#EDB4B4',
    backgroundColor: '#FDECEC',
  },
  accuracyBadgeText: {
    fontFamily: fonts.bold,
    fontSize: 12,
    lineHeight: 16,
  },
  accuracyTextGood: {
    color: colors.successText,
  },
  accuracyTextFair: {
    color: '#8A5300',
  },
  accuracyTextPoor: {
    color: '#9B1C1C',
  },
  weatherRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
    gap: 5,
  },
  weatherText: {
    flexShrink: 1,
    fontFamily: fonts.semibold,
    fontSize: 12,
    lineHeight: 17,
    color: colors.primaryDark,
  },
  weatherTextMuted: {
    fontFamily: fonts.regular,
    color: colors.textMuted,
  },
  locationStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  locationStatusText: {
    fontFamily: fonts.semibold,
    fontSize: 14,
    lineHeight: 20,
    color: colors.textBody,
  },
  locationActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  actionChip: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: spacing.md,
    backgroundColor: colors.surface,
  },
  actionChipPrimary: {
    borderColor: '#C9D7FF',
    backgroundColor: colors.primarySoft,
  },
  actionChipDanger: {
    borderColor: '#EDB4B4',
    backgroundColor: '#FDECEC',
  },
  actionChipLabel: {
    fontFamily: fonts.bold,
    fontSize: 13,
    lineHeight: 18,
    color: colors.primaryDark,
  },
  actionChipLabelDanger: {
    fontFamily: fonts.bold,
    fontSize: 13,
    lineHeight: 18,
    color: '#9B1C1C',
  },
  locationIssue: {
    alignItems: 'flex-start',
    gap: spacing.sm,
  },
  locationError: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    lineHeight: 18,
    color: '#9B1C1C',
  },
  conversationCard: {
    gap: spacing.md,
    padding: spacing.lg,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionHeading: {
    fontFamily: fonts.bold,
    fontSize: 14,
    lineHeight: 19,
    color: colors.text,
  },
  mutedHint: {
    fontFamily: fonts.regular,
    fontSize: 13,
    lineHeight: 18,
    color: colors.textMuted,
  },
  marksBlock: {
    gap: spacing.xs,
  },
  marksHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  marksHeading: {
    fontFamily: fonts.bold,
    fontSize: 13,
    lineHeight: 18,
    color: colors.text,
  },
  marksCountLabel: {
    fontFamily: fonts.semibold,
    fontSize: 12,
    lineHeight: 16,
    color: colors.textMuted,
  },
  marksHint: {
    fontFamily: fonts.regular,
    fontSize: 12,
    lineHeight: 16,
    color: colors.textMuted,
    marginBottom: spacing.xxs,
  },
  markRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.background,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm,
  },
  markRowActive: {
    borderColor: colors.primary,
    backgroundColor: colors.primarySoft,
  },
  markSeekArea: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    paddingVertical: 4,
  },
  markTimeBadge: {
    marginTop: 1,
    borderRadius: radii.sm,
    paddingHorizontal: 6,
    paddingVertical: 2,
    backgroundColor: colors.primarySoft,
  },
  markTimeBadgeActive: {
    backgroundColor: colors.primary,
  },
  markTimeText: {
    fontFamily: fonts.mono,
    fontSize: 12,
    lineHeight: 16,
    color: colors.primaryDark,
  },
  markTimeTextActive: {
    color: colors.white,
  },
  markText: {
    flex: 1,
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: colors.text,
  },
  markTextActive: {
    fontFamily: fonts.bold,
    color: colors.primaryDark,
  },
  markIconBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bodyCard: {
    flex: 1,
    minHeight: 200,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.surface,
    padding: spacing.lg,
  },
  bodyInput: {
    flex: 1,
    minHeight: 170,
    fontFamily: fonts.regular,
    fontSize: 16,
    lineHeight: 24,
    color: colors.text,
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
  markEditInput: {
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
  modalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  modalCancel: {
    minHeight: 48,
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
    minHeight: 48,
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
