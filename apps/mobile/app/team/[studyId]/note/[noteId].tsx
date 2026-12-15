// Team diary note editor screen (/team/[studyId]/note/[noteId]): create, edit, autosave, and delete.

import { Ionicons } from '@expo/vector-icons';
import * as Crypto from 'expo-crypto';
import { router, useLocalSearchParams, usePreventRemove } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { BackButton } from '@/components/BackButton';
import { Screen } from '@/components/Screen';
import { ConfirmSheet } from '@/components/account/ConfirmSheet';
import { SelectSheet } from '@/components/account/SelectSheet';
import { formatFullRecorded } from '@/components/daily/entryFormat';
import { NoteAttachments } from '@/components/team/NoteAttachments';
import {
  ensureDefaultLocalTab,
  getLocalNote,
  listLocalMediaForNote,
  listStudyTabs,
  markLocalNoteDeleted,
  saveLocalNote,
  syncStudy,
  type DiaryMediaItem,
  type LocalDiaryMedia,
  type LocalDiaryTab,
} from '@/diary';
import { tt } from '@/i18n/tt';
import { teamHref } from '@/team/navigation';
import { getTeamSession, type TeamSession } from '@/team/session';
import { colors, fonts, radii, spacing } from '@/theme';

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

type DraftSnapshot = {
  title: string;
  body: string;
  takenAt: string;
  tabId: string;
};

function snapshotKey(draft: DraftSnapshot): string {
  return JSON.stringify({
    title: draft.title.trim(),
    body: draft.body,
    takenAt: draft.takenAt,
    tabId: draft.tabId,
  });
}

/** Creates or edits a single researcher diary note with autosave on exit and delete confirmation. */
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
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [takenAt, setTakenAt] = useState(() => new Date().toISOString());
  const [tabId, setTabId] = useState(initialTabParam ?? '');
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

  const savedSnapshotRef = useRef<string>('');
  const hasPersistedRef = useRef<boolean>(!isNewInitial);
  const deletedRef = useRef<boolean>(false);
  const draftRef = useRef<DraftSnapshot>({ title: '', body: '', takenAt, tabId });

  useEffect(() => {
    draftRef.current = { title, body, takenAt, tabId };
  }, [body, tabId, takenAt, title]);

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
      const ownTabs = allTabs.filter(
        (tab) => tab.ownerUserId === teamSession.user.id || tab.ownerUserId === null,
      );
      setTabs(ownTabs);

      if (existingNote) {
        const loadedDraft: DraftSnapshot = {
          title: existingNote.title,
          body: existingNote.body,
          takenAt: existingNote.takenAt,
          tabId: existingNote.tabId,
        };
        setTitle(loadedDraft.title);
        setBody(loadedDraft.body);
        setTakenAt(loadedDraft.takenAt);
        setTabId(loadedDraft.tabId);
        setServerMedia(existingNote.media);
        setLocalMedia(stagedMedia);
        hasPersistedRef.current = true;
        setHasPersisted(true);
        const key = snapshotKey(loadedDraft);
        savedSnapshotRef.current = key;
        setSavedSnapshot(key);
      } else {
        const nowIso = new Date().toISOString();
        const fallbackTabId =
          ownTabs.find((tab) => tab.id === initialTabParam)?.id ?? ownTabs[0]?.id ?? '';
        const initialDraft: DraftSnapshot = {
          title: '',
          body: '',
          takenAt: nowIso,
          tabId: fallbackTabId,
        };
        setTitle('');
        setBody('');
        setTakenAt(nowIso);
        setTabId(fallbackTabId);
        setServerMedia([]);
        setLocalMedia(stagedMedia);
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

  const persistDraft = useCallback(
    async (forceSave: boolean): Promise<boolean> => {
      if (deletedRef.current || !studyId || !noteId || !session) {
        return false;
      }

      const current = draftRef.current;
      const key = snapshotKey(current);
      const hasChanges = key !== savedSnapshotRef.current;

      // Never create an empty blank note when leaving a brand-new screen without typing.
      if (
        !forceSave &&
        !hasPersistedRef.current &&
        current.title.trim().length === 0 &&
        current.body.trim().length === 0
      ) {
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

      // Advance the saved snapshot before awaiting SQLite so back + usePreventRemove never double-save.
      const nextKey = snapshotKey({ ...current, tabId: resolvedTabId });
      savedSnapshotRef.current = nextKey;
      setSavedSnapshot(nextKey);
      hasPersistedRef.current = true;
      setHasPersisted(true);

      await saveLocalNote({
        id: noteId,
        studyId,
        tabId: resolvedTabId,
        authorUserId: session.user.id,
        authorName: session.user.name,
        updatedByName: session.user.name,
        title: current.title,
        body: current.body,
        takenAt: current.takenAt,
      });

      void syncStudy(studyId);
      return true;
    },
    [noteId, session, studyId],
  );

  const currentKey = snapshotKey({ title, body, takenAt, tabId });
  const hasContent = title.trim().length > 0 || body.trim().length > 0;
  const shouldAutosaveOnLeave =
    !loading &&
    Boolean(session) &&
    savedSnapshot.length > 0 &&
    currentKey !== savedSnapshot &&
    (hasPersisted || hasContent);

  // Autosave before leaving via back button, hardware back, or swipe gesture.
  usePreventRemove(
    shouldAutosaveOnLeave,
    useCallback(
      ({ repeat }) => {
        if (deletedRef.current) {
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
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 1800);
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
    setTakenAt(parsed);
    setDateSheetOpen(false);
  };

  const currentTabName = useMemo(() => {
    return tabs.find((tab) => tab.id === tabId)?.name ?? tt('diary.defaultTab');
  }, [tabId, tabs]);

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

      <TextInput
        accessibilityLabel={tt('note.titleLabel')}
        maxLength={200}
        onChangeText={(value) => {
          setSavedNotice(false);
          setTitle(value);
        }}
        placeholder={tt('note.titlePlaceholder')}
        placeholderTextColor={colors.textMuted}
        style={styles.titleInput}
        value={title}
      />

      <View style={styles.metaCard}>
        <Pressable
          accessibilityRole="button"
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

        <View style={styles.metaRow}>
          <Ionicons name="time-outline" size={18} color={colors.textMuted} />
          <Text style={styles.metaLabel}>{tt('note.dateTimeLabel')}</Text>
          <Text numberOfLines={1} style={styles.metaValue}>
            {formatFullRecorded(takenAt)}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setSavedNotice(false);
              setTakenAt(new Date().toISOString());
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

      <View style={styles.bodyCard}>
        <TextInput
          accessibilityLabel={tt('note.bodyLabel')}
          maxLength={50000}
          multiline
          onChangeText={(value) => {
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
        editable={false}
        localMedia={localMedia}
        media={serverMedia}
      />

      <SelectSheet
        hint={tt('note.tabSheetHint')}
        onClose={() => setTabSheetOpen(false)}
        onSelect={(selectedName) => {
          const picked = tabs.find((item) => item.name === selectedName);
          if (picked) {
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
  titleInput: {
    fontFamily: fonts.extrabold,
    fontSize: 24,
    lineHeight: 30,
    color: colors.text,
    paddingVertical: spacing.xs,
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
  bodyCard: {
    flex: 1,
    minHeight: 240,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.surface,
    padding: spacing.lg,
  },
  bodyInput: {
    flex: 1,
    minHeight: 210,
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
