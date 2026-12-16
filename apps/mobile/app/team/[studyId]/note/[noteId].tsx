// Team diary note editor screen (/team/[studyId]/note/[noteId]): edit text, media, location, weather, and conversation marks.

import { Ionicons } from '@expo/vector-icons';
import NetInfo from '@react-native-community/netinfo';
import * as Crypto from 'expo-crypto';
import * as Location from 'expo-location';
import { router, useLocalSearchParams, usePreventRemove } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { BackButton } from '@/components/BackButton';
import { Card } from '@/components/Card';
import { Screen } from '@/components/Screen';
import { ConfirmSheet } from '@/components/account/ConfirmSheet';
import { SelectSheet } from '@/components/account/SelectSheet';
import { formatFullRecorded } from '@/components/daily/entryFormat';
import {
  DiaryAudioPlayer,
  type SeekRequest,
} from '@/components/team/DiaryAudioPlayer';
import { DiaryAudioModal } from '@/components/team/DiaryAudioModal';
import { DiaryDrawingModal } from '@/components/team/DiaryDrawingModal';
import { DiaryPhotoModal } from '@/components/team/DiaryPhotoModal';
import { DiaryVideoModal } from '@/components/team/DiaryVideoModal';
import { NoteAttachments } from '@/components/team/NoteAttachments';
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
import { tt } from '@/i18n/tt';
import { teamHref } from '@/team/navigation';
import { getTeamSession, type TeamSession } from '@/team/session';
import { colors, fonts, radii, spacing } from '@/theme';
import { fetchCurrentWeather } from '@/weather/openMeteo';

const LOCATION_TIMEOUT_MS = 10_000;

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function localDateInputOf(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function localTimeInputOf(iso: string): string {
  const date = new Date(iso);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function parseLocalDateTime(dateText: string, timeText: string): string | null {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateText.trim());
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(timeText.trim());
  if (!dateMatch || !timeMatch) {
    return null;
  }

  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);

  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }

  const candidate = new Date(year, month - 1, day, hour, minute, 0, 0);
  if (
    candidate.getFullYear() !== year ||
    candidate.getMonth() !== month - 1 ||
    candidate.getDate() !== day
  ) {
    return null;
  }
  return candidate.toISOString();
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

/** Creates or edits a team diary note (text, media, location, weather, conversation marks). */
export default function TeamNoteEditorScreen() {
  const { studyId, noteId, new: isNewParam, tabId: initialTabParam } =
    useLocalSearchParams<{
      studyId: string;
      noteId: string;
      new?: string;
      tabId?: string;
    }>();
  const isNewInitial = isNewParam === '1';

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
  const [dateInput, setDateInput] = useState('');
  const [timeInput, setTimeInput] = useState('');
  const [dateError, setDateError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [savedSnapshot, setSavedSnapshot] = useState<string>('');
  const [hasPersisted, setHasPersisted] = useState<boolean>(!isNewInitial);

  const [locating, setLocating] = useState(false);
  const [fetchingWeather, setFetchingWeather] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [locationNeedsSettings, setLocationNeedsSettings] = useState(false);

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

  const savedSnapshotRef = useRef<string>('');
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
        draftRef.current = loadedDraft;
        hasPersistedRef.current = true;
        setHasPersisted(true);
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

  const persistDraft = useCallback(
    async (forceSave: boolean): Promise<boolean> => {
      if (deletedRef.current || !studyId || !noteId || !session) {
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

      const nextKey = snapshotKey({ ...current, tabId: resolvedTabId });
      savedSnapshotRef.current = nextKey;
      setSavedSnapshot(nextKey);
      hasPersistedRef.current = true;
      setHasPersisted(true);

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

  const handleExplicitSave = async () => {
    setSaving(true);
    try {
      await persistDraft(true);
      skipPreventRemoveRef.current = true;
      markNoteSavedToast();
      if (router.canGoBack()) {
        router.back();
      } else if (studyId) {
        router.replace(teamHref(`/team/${encodeURIComponent(studyId)}`));
      }
    } finally {
      setSaving(false);
    }
  };

  const handleBackPress = async () => {
    await persistDraft(false);
    router.back();
  };

  const confirmDelete = async () => {
    if (!noteId || !studyId) {
      return;
    }
    deletedRef.current = true;
    setDeleteOpen(false);
    await markLocalNoteDeleted(noteId);
    void syncStudy(studyId);
    router.back();
  };

  const openDateEditor = () => {
    setDateInput(localDateInputOf(takenAt));
    setTimeInput(localTimeInputOf(takenAt));
    setDateError(null);
    setDateSheetOpen(true);
  };

  const applyDateEdit = () => {
    const parsed = parseLocalDateTime(dateInput, timeInput);
    if (!parsed) {
      setDateError(tt('note.dateTimeInvalid'));
      return;
    }
      draftRef.current = {
        ...draftRef.current,
        takenAt: parsed,
      };
      setSavedNotice(false);
      setTakenAt(parsed);
      setDateSheetOpen(false);
  };

  const handleAddLocation = async () => {
    if (locating) {
      return;
    }
    setLocating(true);
    setLocationError(null);
    setLocationNeedsSettings(false);
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (!permission.granted) {
        setLocationError(tt('note.locationPermissionDenied'));
        setLocationNeedsSettings(!permission.canAskAgain);
        return;
      }

      const current = await withTimeout(
        Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
        LOCATION_TIMEOUT_MS,
      );
      const position =
        current ??
        (await withTimeout(Location.getLastKnownPositionAsync(), LOCATION_TIMEOUT_MS));
      if (!position) {
        setLocationError(tt('note.locationError'));
        return;
      }

      const { latitude: lat, longitude: lon, accuracy } = position.coords;
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
        setLocationError(tt('note.locationError'));
        return;
      }

      const safeAccuracy =
        typeof accuracy === 'number' &&
        Number.isFinite(accuracy) &&
        accuracy >= 0 &&
        accuracy <= 100_000
          ? Math.round(accuracy)
          : null;

      const nonce = ++locationNonceRef.current;
      setSavedNotice(false);
      setLatitude(lat);
      setLongitude(lon);
      setAccuracyM(safeAccuracy);
      setWeather(null);
      draftRef.current = {
        ...draftRef.current,
        latitude: lat,
        longitude: lon,
        accuracyM: safeAccuracy,
        weather: null,
      };

      const net = await NetInfo.fetch().catch(() => null);
      if (net === null || net.isConnected !== false) {
        setFetchingWeather(true);
        const task = fetchCurrentWeather(lat, lon)
          .then((fetchedWeather) => {
            if (locationNonceRef.current !== nonce) {
              return null;
            }
            draftRef.current = {
              ...draftRef.current,
              weather: fetchedWeather,
            };
            setWeather(fetchedWeather);
            return fetchedWeather;
          })
          .finally(() => {
            if (weatherPromiseRef.current === task) {
              weatherPromiseRef.current = null;
            }
            if (locationNonceRef.current === nonce) {
              setFetchingWeather(false);
            }
          });
        weatherPromiseRef.current = task;
        await task;
      }
    } catch {
      setLocationError(tt('note.locationError'));
    } finally {
      setLocating(false);
    }
  };

  const handleRemoveLocation = () => {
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
    setLocationError(null);
    setLocationNeedsSettings(false);
  };

  const handleStageMedia = async (
    uri: string,
    mimeType: string,
    isTempFile: boolean,
    kind?: DiaryAttachmentKind,
  ) => {
    if (!studyId || !noteId || !session) {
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
    if (!studyId || !noteId || !session) {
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
    if (!studyId || !noteId || !session) {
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

  const conversationAudioUri = useMemo(() => {
    const localAudio = localMedia.find((item) => item.mimeType.startsWith('audio/'));
    if (localAudio) {
      return localAudio.localUri;
    }
    const remoteAudio = serverMedia.find((item) => item.mime_type.startsWith('audio/'));
    return remoteAudio?.url ?? null;
  }, [localMedia, serverMedia]);

  const weatherLine = useMemo(() => formatDiaryWeather(weather), [weather]);
  const isOtherAuthor = Boolean(
    session && authorUserId && authorUserId !== session.user.id,
  );

  if (loading || !session) {
    return (
      <Screen contentStyle={styles.loadingScreen}>
        <StatusBar style="dark" />
        <ActivityIndicator color={colors.primary} size="large" />
      </Screen>
    );
  }

  return (
    <Screen contentStyle={styles.content}>
      <StatusBar style="dark" />

      <View style={styles.header}>
        <BackButton
          onPress={() => {
            void handleBackPress();
          }}
        />
        <View style={styles.headerActions}>
          {hasPersisted || !isNewInitial ? (
            <Pressable
              accessibilityLabel={tt('note.delete')}
              accessibilityRole="button"
              onPress={() => setDeleteOpen(true)}
              style={({ pressed }) => [styles.deleteButton, pressed && styles.pressed]}
            >
              <Ionicons name="trash-outline" size={20} color="#9B1C1C" />
            </Pressable>
          ) : null}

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
        </View>
      </View>

      {isOtherAuthor ? (
        <View style={styles.authorBanner}>
          <Ionicons name="person-outline" size={16} color={colors.primaryDark} />
          <Text style={styles.authorBannerText}>
            {tt('diary.authorNote', {
              name: authorName ?? tt('diary.otherAuthorFallback'),
            })}
          </Text>
        </View>
      ) : null}

      <TextInput
        accessibilityLabel={tt('note.titleLabel')}
        maxLength={200}
        multiline
        onChangeText={(value) => {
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
          accessibilityRole="button"
          disabled={tabs.length === 0}
          onPress={() => setTabSheetOpen(true)}
          style={({ pressed }) => [styles.metaRow, styles.metaDivider, pressed && styles.pressed]}
        >
          <Ionicons name="folder-outline" size={18} color={colors.textMuted} />
          <Text style={styles.metaLabel}>{tt('note.tabLabel')}</Text>
          <Text numberOfLines={1} style={styles.metaValue}>
            {currentTabName}
          </Text>
          <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
        </Pressable>

        <View style={[styles.dateTimeBlock, styles.metaDivider]}>
          <View style={styles.dateTimeTopRow}>
            <Ionicons name="time-outline" size={18} color={colors.textMuted} />
            <Text style={styles.metaLabel}>{tt('note.dateTimeLabel')}</Text>
            <View style={styles.dateTimeActions}>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  const nextTakenAt = new Date().toISOString();
                  draftRef.current = { ...draftRef.current, takenAt: nextTakenAt };
                  setSavedNotice(false);
                  setTakenAt(nextTakenAt);
                }}
                style={styles.inlineChip}
              >
                <Text style={styles.inlineChipLabel}>{tt('note.dateTimeNow')}</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={openDateEditor}
                style={styles.inlineChip}
              >
                <Text style={styles.inlineChipLabel}>{tt('note.dateTimeEdit')}</Text>
              </Pressable>
            </View>
          </View>
          <Text style={styles.dateTimeValue}>{formatFullRecorded(takenAt)}</Text>
        </View>

        <View style={styles.locationBlock}>
          <View style={styles.metaRow}>
            <Ionicons name="location-outline" size={18} color={colors.textMuted} />
            <Text style={styles.metaLabel}>{tt('note.locationLabel')}</Text>

            {latitude !== null && longitude !== null ? (
              <Text
                adjustsFontSizeToFit
                minimumFontScale={0.8}
                numberOfLines={1}
                style={styles.locationCoords}
              >
                {formatDiaryCoordinates(latitude, longitude, accuracyM)}
              </Text>
            ) : null}
          </View>

          <View style={styles.locationActionRow}>
            {latitude !== null && longitude !== null ? (
              <>
                <View style={styles.locationSubWrap}>
                  {fetchingWeather ? (
                    <Text style={styles.locationSub}>{tt('note.weatherLoading')}</Text>
                  ) : weatherLine ? (
                    <Text numberOfLines={1} style={styles.weatherLine}>
                      {weatherLine}
                    </Text>
                  ) : null}
                </View>
                <Pressable
                  accessibilityLabel={tt('note.locationRemove')}
                  accessibilityRole="button"
                  onPress={handleRemoveLocation}
                  style={styles.removeChip}
                >
                  <Text style={styles.removeChipLabel}>{tt('note.locationRemove')}</Text>
                </Pressable>
              </>
            ) : (
              <View style={styles.locationAddWrap}>
                <Pressable
                  accessibilityRole="button"
                  disabled={locating}
                  onPress={() => {
                    void handleAddLocation();
                  }}
                  style={styles.inlineChip}
                >
                  {locating ? (
                    <ActivityIndicator color={colors.primaryDark} size="small" />
                  ) : (
                    <Text style={styles.inlineChipLabel}>{tt('note.locationAdd')}</Text>
                  )}
                </Pressable>
              </View>
            )}
          </View>

          {locationError ? (
            <View style={styles.locationErrorRow}>
              <Text style={styles.locationError}>{locationError}</Text>
              {locationNeedsSettings ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    void Linking.openSettings().catch(() => undefined);
                  }}
                >
                  <Text style={styles.settingsLink}>{tt('note.locationOpenSettings')}</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </View>
      </View>

      {noteKind === 'conversation' || marks.length > 0 ? (
        <Card style={styles.conversationCard}>
          <Text style={styles.sectionHeading}>{tt('conversation.audioPlayerTitle')}</Text>
          {conversationAudioUri ? (
            <DiaryAudioPlayer
              onProgress={handlePlaybackProgress}
              seekRequest={seekRequest}
              sourceUri={conversationAudioUri}
            />
          ) : (
            <Text style={styles.mutedHint}>{tt('conversation.noAudioAvailable')}</Text>
          )}

          {marks.length > 0 ? (
            <View style={styles.marksBlock}>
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
                      disabled={!conversationAudioUri}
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
                      onPress={() => {
                        setSavedNotice(false);
                        setMarks((prev) => {
                          const next = removeMark(prev, index);
                          draftRef.current = { ...draftRef.current, marks: next };
                          return next;
                        });
                      }}
                      style={({ pressed }) => [styles.markIconBtn, pressed && styles.pressed]}
                    >
                      <Ionicons name="trash-outline" size={16} color="#9B1C1C" />
                    </Pressable>
                  </View>
                );
              })}
            </View>
          ) : null}
        </Card>
      ) : null}

      <View style={styles.bodyCard}>
        <TextInput
          accessibilityLabel={tt('note.bodyLabel')}
          maxLength={50000}
          multiline
          onChangeText={(value) => {
            draftRef.current = { ...draftRef.current, body: value };
            setSavedNotice(false);
            setBody(value);
          }}
          placeholder={tt('note.bodyPlaceholder')}
          placeholderTextColor={colors.textMuted}
          style={styles.bodyInput}
          textAlignVertical="top"
          value={body}
        />
      </View>

      <NoteAttachments
        attaching={attachingMedia}
        editable
        error={mediaError}
        localMedia={localMedia}
        media={serverMedia}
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
          const picked = tabs.find((item) => item.name === selectedName);
          if (picked) {
            draftRef.current = { ...draftRef.current, tabId: picked.id };
            setSavedNotice(false);
            setTabId(picked.id);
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

      <Modal
        animationType="fade"
        onRequestClose={() => setDateSheetOpen(false)}
        statusBarTranslucent
        transparent
        visible={dateSheetOpen}
      >
        <View style={styles.modalOverlay}>
          <Pressable
            accessibilityLabel={tt('note.cancel')}
            accessibilityRole="button"
            onPress={() => setDateSheetOpen(false)}
            style={StyleSheet.absoluteFill}
          />
          <View accessibilityViewIsModal style={styles.modalCard}>
            <Text style={styles.modalTitle}>{tt('note.dateTimeSheetTitle')}</Text>

            <View style={styles.modalField}>
              <Text style={styles.modalFieldLabel}>{tt('note.dateLabel')}</Text>
              <TextInput
                accessibilityLabel={tt('note.dateLabel')}
                keyboardType="numbers-and-punctuation"
                maxLength={10}
                onChangeText={setDateInput}
                placeholder="2026-12-14"
                placeholderTextColor={colors.textMuted}
                style={styles.modalInput}
                value={dateInput}
              />
            </View>

            <View style={styles.modalField}>
              <Text style={styles.modalFieldLabel}>{tt('note.timeLabel')}</Text>
              <TextInput
                accessibilityLabel={tt('note.timeLabel')}
                keyboardType="numbers-and-punctuation"
                maxLength={5}
                onChangeText={setTimeInput}
                placeholder="14:30"
                placeholderTextColor={colors.textMuted}
                style={styles.modalInput}
                value={timeInput}
              />
            </View>

            {dateError ? <Text style={styles.modalError}>{dateError}</Text> : null}

            <View style={styles.modalActions}>
              <Pressable
                accessibilityRole="button"
                onPress={() => setDateSheetOpen(false)}
                style={styles.modalCancel}
              >
                <Text style={styles.modalCancelLabel}>{tt('note.cancel')}</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={applyDateEdit}
                style={styles.modalApply}
              >
                <Text style={styles.modalApplyLabel}>{tt('note.confirm')}</Text>
              </Pressable>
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
                  if (editingMarkIndex !== null) {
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
    </Screen>
  );
}

const styles = StyleSheet.create({
  loadingScreen: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xxxl,
    gap: spacing.md,
  },
  header: {
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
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
    minHeight: 44,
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
    gap: spacing.xs,
    alignSelf: 'flex-start',
    borderRadius: radii.pill,
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    backgroundColor: colors.primarySoft,
  },
  authorBannerText: {
    fontFamily: fonts.bold,
    fontSize: 13,
    lineHeight: 18,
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
    borderRadius: radii.xl,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.surface,
    overflow: 'hidden',
  },
  metaRow: {
    minHeight: 50,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
  metaDivider: {
    borderBottomWidth: 1,
    borderBottomColor: colors.divider,
  },
  metaLabel: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    lineHeight: 18,
    color: colors.textMuted,
  },
  dateTimeBlock: {
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  dateTimeTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  dateTimeActions: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.xs,
  },
  dateTimeValue: {
    paddingLeft: 18 + spacing.sm,
    fontFamily: fonts.bold,
    fontSize: 14,
    lineHeight: 20,
    color: colors.text,
  },
  metaValue: {
    flex: 1,
    fontFamily: fonts.bold,
    fontSize: 14,
    lineHeight: 20,
    color: colors.text,
    textAlign: 'right',
  },
  inlineChip: {
    minHeight: 34,
    justifyContent: 'center',
    borderRadius: radii.pill,
    paddingHorizontal: spacing.sm,
    backgroundColor: colors.primarySoft,
  },
  inlineChipLabel: {
    fontFamily: fonts.bold,
    fontSize: 12,
    lineHeight: 16,
    color: colors.primaryDark,
  },
  locationBlock: {
    gap: spacing.xs,
    paddingBottom: spacing.xs,
  },
  locationActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingLeft: 34,
    paddingRight: spacing.md,
  },
  locationAddWrap: {
    flex: 1,
    alignItems: 'flex-end',
  },
  locationSubWrap: {
    flex: 1,
    minWidth: 0,
  },
  locationCoords: {
    flex: 1,
    minWidth: 0,
    fontFamily: fonts.mono,
    fontSize: 12,
    lineHeight: 17,
    color: colors.text,
    textAlign: 'right',
  },
  locationSub: {
    fontFamily: fonts.regular,
    fontSize: 12,
    lineHeight: 16,
    color: colors.textMuted,
  },
  weatherLine: {
    fontFamily: fonts.semibold,
    fontSize: 12,
    lineHeight: 16,
    color: colors.primaryDark,
  },
  removeChip: {
    minHeight: 34,
    justifyContent: 'center',
    borderRadius: radii.pill,
    paddingHorizontal: spacing.sm,
    backgroundColor: '#FDECEC',
  },
  removeChipLabel: {
    fontFamily: fonts.bold,
    fontSize: 12,
    lineHeight: 16,
    color: '#9B1C1C',
  },
  locationErrorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm,
  },
  locationError: {
    flex: 1,
    fontFamily: fonts.semibold,
    fontSize: 12,
    lineHeight: 16,
    color: '#9B1C1C',
  },
  settingsLink: {
    fontFamily: fonts.bold,
    fontSize: 12,
    lineHeight: 16,
    color: colors.primaryDark,
  },
  conversationCard: {
    gap: spacing.md,
    padding: spacing.lg,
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
  modalField: {
    gap: 6,
  },
  modalFieldLabel: {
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
    fontFamily: fonts.mono,
    fontSize: 16,
    color: colors.text,
    backgroundColor: colors.background,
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
  modalError: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    lineHeight: 18,
    color: '#9B1C1C',
  },
  modalActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.sm,
    marginTop: spacing.xs,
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
