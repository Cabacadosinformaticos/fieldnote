// Team study diary screen (/team/[studyId]): horizontal tabs, note list, sync status, and new note FAB.

import { Ionicons } from '@expo/vector-icons';
import * as Crypto from 'expo-crypto';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BackButton } from '@/components/BackButton';
import { Card } from '@/components/Card';
import { Pill } from '@/components/Pill';
import { Screen } from '@/components/Screen';
import { Note } from '@/components/account/Note';
import { formatRecorded } from '@/components/daily/entryFormat';
import { DiaryScopeSwitch } from '@/components/team/DiaryScopeSwitch';
import {
  TEAM_FEATURES,
  ensureDefaultLocalTab,
  syncStudy,
  useDiary,
  type DiaryScope,
  type DiarySyncStatus,
  type LocalDiaryNote,
} from '@/diary';
import { tt } from '@/i18n/tt';
import { teamHref } from '@/team/navigation';
import {
  getTeamSession,
  subscribeTeamSessions,
  type TeamSession,
} from '@/team/session';
import { colors, fonts, radii, spacing } from '@/theme';

function notePreview(note: LocalDiaryNote): { title: string; excerpt: string } {
  const trimmedTitle = note.title.trim();
  if (trimmedTitle.length > 0) {
    return {
      title: trimmedTitle,
      excerpt: note.body.trim(),
    };
  }

  const lines = note.body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length > 0) {
    return {
      title: lines[0],
      excerpt: lines.slice(1).join(' '),
    };
  }

  return {
    title: tt('diary.untitled'),
    excerpt: '',
  };
}

function syncPillConfig(status: DiarySyncStatus) {
  switch (status) {
    case 'synced':
      return {
        tone: 'success' as const,
        icon: <Ionicons name="checkmark-circle-outline" size={16} color={colors.successText} />,
      };
    case 'syncing':
      return {
        tone: 'primary' as const,
        icon: <ActivityIndicator color={colors.primary} size="small" />,
      };
    case 'offline':
      return {
        tone: 'neutral' as const,
        icon: <Ionicons name="cloud-offline-outline" size={16} color={colors.textMuted} />,
      };
    case 'pending':
      return {
        tone: 'neutral' as const,
        icon: <Ionicons name="cloud-upload-outline" size={16} color={colors.textMuted} />,
      };
  }
}

/** Shows the researcher's diary tabs and notes for one paired team study. */
export default function TeamDiaryScreen() {
  const { studyId } = useLocalSearchParams<{ studyId: string }>();
  const insets = useSafeAreaInsets();

  const [session, setSession] = useState<TeamSession | null>(null);
  const [sessionLoaded, setSessionLoaded] = useState(false);
  const [selectedTabId, setSelectedTabId] = useState<string | null>(null);
  const [scope, setScope] = useState<DiaryScope>('mine');

  const {
    tabs,
    notes,
    localMediaCounts,
    syncStatus,
    syncStatusLabel,
    loading,
    refreshing,
    refresh,
  } = useDiary(studyId);

  useEffect(() => {
    let active = true;

    const refreshSession = () => {
      if (!studyId) {
        Promise.resolve().then(() => {
          if (active) {
            setSession(null);
            setSessionLoaded(true);
          }
        });
        return;
      }

      void getTeamSession(studyId)
        .then((current) => {
          if (!active) {
            return;
          }
          setSession(current);
          setSessionLoaded(true);
          if (!current) {
            router.replace(teamHref('/team'));
          }
        })
        .catch(() => {
          if (active) {
            setSession(null);
            setSessionLoaded(true);
          }
        });
    };

    refreshSession();
    const unsubscribe = subscribeTeamSessions(refreshSession);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [studyId]);

  // Trigger a single-flight sync whenever the study diary screen opens or regains focus.
  useFocusEffect(
    useCallback(() => {
      if (studyId) {
        void syncStudy(studyId);
      }
    }, [studyId]),
  );

  // Shows the paired researcher's own tabs; the team scope switch is still off.
  const visibleTabs = useMemo(() => {
    if (!session) {
      return [];
    }
    if (scope === 'team' && TEAM_FEATURES.teamView) {
      return tabs;
    }
    return tabs.filter(
      (tab) => tab.ownerUserId === session.user.id || tab.ownerUserId === null,
    );
  }, [scope, session, tabs]);

  const activeTabId = useMemo(() => {
    if (selectedTabId && visibleTabs.some((tab) => tab.id === selectedTabId)) {
      return selectedTabId;
    }
    return visibleTabs[0]?.id ?? null;
  }, [selectedTabId, visibleTabs]);

  const tabNotes = useMemo(() => {
    if (!activeTabId) {
      return [];
    }
    return notes.filter((note) => note.tabId === activeTabId);
  }, [activeTabId, notes]);

  const handleBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace(teamHref('/team'));
    }
  };

  const handleNewNote = async () => {
    if (!studyId || !session) {
      return;
    }
    let targetTabId = activeTabId;
    if (!targetTabId) {
      const createdTab = await ensureDefaultLocalTab(
        studyId,
        session.user.id,
        session.user.name,
        Crypto.randomUUID(),
        tt('diary.defaultTab'),
      );
      targetTabId = createdTab.id;
      setSelectedTabId(createdTab.id);
    }

    const newNoteId = Crypto.randomUUID();
    router.push(
      teamHref(
        `/team/${encodeURIComponent(studyId)}/note/${encodeURIComponent(newNoteId)}?new=1&tabId=${encodeURIComponent(targetTabId)}`,
      ),
    );
  };

  if (!sessionLoaded || !session) {
    return (
      <Screen contentStyle={styles.loadingScreen}>
        <StatusBar style="dark" />
        <ActivityIndicator color={colors.primary} size="large" />
      </Screen>
    );
  }

  const pillConfig = syncPillConfig(syncStatus);

  return (
    <View style={styles.root}>
      <Screen
        contentStyle={styles.content}
        edges={['top']}
        onRefresh={() => {
          void refresh();
        }}
        refreshing={refreshing}
      >
        <StatusBar style="dark" />

        <View style={styles.header}>
          <View style={styles.headerTop}>
            <BackButton onPress={handleBack} />
            <View style={styles.syncPillWrap}>
              <Pill icon={pillConfig.icon} tone={pillConfig.tone}>
                {syncStatusLabel}
              </Pill>
            </View>
          </View>

          <Text style={styles.title}>{session.study.title}</Text>

          <DiaryScopeSwitch
            enabled={TEAM_FEATURES.teamView}
            onChange={setScope}
            scope={scope}
          />
        </View>

        {session.study.status === 'closed' ? (
          <Note
            body={tt('diary.studyClosedNotice')}
            icon="lock-closed-outline"
            tone="warning"
          />
        ) : null}

        {visibleTabs.length > 0 ? (
          <ScrollView
            contentContainerStyle={styles.tabsRow}
            horizontal
            showsHorizontalScrollIndicator={false}
          >
            {visibleTabs.map((tab) => {
              const active = tab.id === activeTabId;
              return (
                <Pressable
                  key={tab.id}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                  onPress={() => setSelectedTabId(tab.id)}
                  style={({ pressed }) => [
                    styles.tabChip,
                    active ? styles.tabChipActive : styles.tabChipIdle,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text
                    style={[
                      styles.tabLabel,
                      active ? styles.tabLabelActive : styles.tabLabelIdle,
                    ]}
                  >
                    {tab.name}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}

        {loading ? (
          <View style={styles.loadingNotes}>
            <ActivityIndicator color={colors.primary} size="small" />
          </View>
        ) : tabNotes.length === 0 ? (
          <Card style={styles.emptyCard}>
            <Ionicons name="document-text-outline" size={26} color={colors.textMuted} />
            <Text style={styles.emptyText}>{tt('diary.emptyTab')}</Text>
          </Card>
        ) : (
          <View style={styles.notesList}>
            {tabNotes.map((note) => {
              const preview = notePreview(note);
              const attachmentCount =
                note.media.length + (localMediaCounts[note.id] ?? 0);

              return (
                <Pressable
                  key={note.id}
                  accessibilityRole="button"
                  onPress={() =>
                    router.push(
                      teamHref(
                        `/team/${encodeURIComponent(studyId)}/note/${encodeURIComponent(note.id)}`,
                      ),
                    )
                  }
                  style={({ pressed }) => [pressed && styles.pressed]}
                >
                  <Card style={styles.noteCard}>
                    <View style={styles.noteTitleRow}>
                      <Text numberOfLines={1} style={styles.noteTitle}>
                        {preview.title}
                      </Text>
                      {note.dirty ? <View style={styles.unsentDot} /> : null}
                    </View>

                    {preview.excerpt ? (
                      <Text numberOfLines={2} style={styles.noteExcerpt}>
                        {preview.excerpt}
                      </Text>
                    ) : null}

                    <View style={styles.noteMetaRow}>
                      <Text style={styles.noteDate}>{formatRecorded(note.takenAt)}</Text>

                      <View style={styles.noteBadges}>
                        {note.kind === 'conversation' ? (
                          <View style={styles.badgeItem}>
                            <Ionicons
                              name="mic-outline"
                              size={15}
                              color={colors.primaryDark}
                            />
                          </View>
                        ) : null}
                        {attachmentCount > 0 ? (
                          <View style={styles.badgeItem}>
                            <Ionicons
                              name="attach-outline"
                              size={15}
                              color={colors.textMuted}
                            />
                            <Text style={styles.badgeCount}>{attachmentCount}</Text>
                          </View>
                        ) : null}
                      </View>
                    </View>
                  </Card>
                </Pressable>
              );
            })}
          </View>
        )}
      </Screen>

      <Pressable
        accessibilityLabel={tt('diary.newNote')}
        accessibilityRole="button"
        onPress={() => {
          void handleNewNote();
        }}
        style={({ pressed }) => [
          styles.fab,
          { bottom: Math.max(insets.bottom, spacing.lg) + spacing.md },
          pressed && styles.fabPressed,
        ]}
      >
        <Ionicons name="add" size={22} color={colors.white} />
        <Text style={styles.fabLabel}>{tt('diary.newNote')}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.background,
  },
  loadingScreen: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.sm,
    paddingBottom: 112,
    gap: spacing.md,
  },
  header: {
    gap: spacing.md,
  },
  headerTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  syncPillWrap: {
    flexShrink: 1,
    alignItems: 'flex-end',
  },
  title: {
    fontFamily: fonts.extrabold,
    fontSize: 26,
    lineHeight: 32,
    letterSpacing: -0.4,
    color: colors.text,
  },
  tabsRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingVertical: spacing.xxs,
  },
  tabChip: {
    minHeight: 44,
    justifyContent: 'center',
    borderRadius: radii.pill,
    borderWidth: 1.5,
    paddingHorizontal: spacing.lg,
  },
  tabChipActive: {
    borderColor: colors.primary,
    backgroundColor: colors.primary,
  },
  tabChipIdle: {
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  tabLabel: {
    fontFamily: fonts.bold,
    fontSize: 14,
    lineHeight: 20,
  },
  tabLabelActive: {
    color: colors.white,
  },
  tabLabelIdle: {
    color: colors.text,
  },
  loadingNotes: {
    paddingVertical: spacing.xxxl,
    alignItems: 'center',
  },
  emptyCard: {
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.xxxl,
  },
  emptyText: {
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 22,
    textAlign: 'center',
    color: colors.textMuted,
  },
  notesList: {
    gap: spacing.sm,
  },
  noteCard: {
    gap: spacing.xs,
    padding: spacing.lg,
  },
  noteTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  noteTitle: {
    flex: 1,
    fontFamily: fonts.extrabold,
    fontSize: 17,
    lineHeight: 23,
    color: colors.text,
  },
  unsentDot: {
    width: 9,
    height: 9,
    borderRadius: 5,
    backgroundColor: colors.accent,
  },
  noteExcerpt: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: colors.textBody,
  },
  noteMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: spacing.xs,
  },
  noteDate: {
    fontFamily: fonts.semibold,
    fontSize: 12,
    lineHeight: 16,
    color: colors.textMuted,
  },
  noteBadges: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  badgeItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  badgeCount: {
    fontFamily: fonts.semibold,
    fontSize: 12,
    lineHeight: 16,
    color: colors.textMuted,
  },
  fab: {
    position: 'absolute',
    right: spacing.xl,
    minHeight: 54,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.xl,
    backgroundColor: colors.primary,
    shadowColor: '#131A2A',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.2,
    shadowRadius: 12,
    elevation: 6,
  },
  fabPressed: {
    opacity: 0.85,
  },
  fabLabel: {
    fontFamily: fonts.extrabold,
    fontSize: 15,
    lineHeight: 20,
    color: colors.white,
  },
  pressed: {
    opacity: 0.8,
  },
});
