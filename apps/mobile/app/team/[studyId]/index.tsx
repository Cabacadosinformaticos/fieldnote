// Team study diary screen (/team/[studyId]): mine/team scopes, tabs, notes, conversation & note FABs.

import { Ionicons } from '@expo/vector-icons';
import * as Crypto from 'expo-crypto';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type ScrollViewInstance,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { BackButton } from '@/components/BackButton';
import { Card } from '@/components/Card';
import { Pill } from '@/components/Pill';
import { Screen } from '@/components/Screen';
import { Note } from '@/components/account/Note';
import { ConversationCardMeta } from '@/components/team/ConversationCardMeta';
import { DeviceInfoSheet } from '@/components/team/DeviceInfoSheet';
import { DiaryScopeSwitch } from '@/components/team/DiaryScopeSwitch';
import { splitConversationMedia } from '@/components/team/conversationMedia';
import {
  TEAM_FEATURES,
  consumeNoteSavedToast,
  ensureDefaultLocalTab,
  formatDiaryNoteDate,
  formatNotePreview,
  syncStudy,
  useDiary,
  type DiarySavedToast,
  type DiaryScope,
  type DiarySyncStatus,
} from '@/diary';
import { tt } from '@/i18n/tt';
import { teamHref } from '@/team/navigation';
import {
  getTeamSession,
  subscribeTeamSessions,
  type TeamMember,
  type TeamSession,
} from '@/team/session';
import { colors, fonts, radii, spacing } from '@/theme';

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

/** Shows the researcher's diary tabs, team members' diaries, sync status, and create actions. */
export default function TeamDiaryScreen() {
  const { studyId } = useLocalSearchParams<{ studyId: string }>();
  const insets = useSafeAreaInsets();

  const [session, setSession] = useState<TeamSession | null>(null);
  const [sessionLoaded, setSessionLoaded] = useState(false);
  const [selectedTabId, setSelectedTabId] = useState<string | null>(null);
  const [selectedMemberId, setSelectedMemberId] = useState<string | null>(null);
  const [scope, setScope] = useState<DiaryScope>('mine');
  const [deviceSheetOpen, setDeviceSheetOpen] = useState(false);
  const [savedToast, setSavedToast] = useState<DiarySavedToast | null>(null);
  const [focusRequest, setFocusRequest] = useState<{
    noteId: string;
    tabId?: string;
    nonce: number;
  } | null>(null);
  const [layoutTick, setLayoutTick] = useState(0);
  const scrollRef = useRef<ScrollViewInstance>(null);
  const notesListOffsetRef = useRef(0);
  const cardOffsetsRef = useRef<Record<string, { tabId: string; y: number }>>({});

  const {
    tabs,
    notes,
    localMediaByNote,
    dirtyCount,
    syncStatus,
    syncStatusLabel,
    lastSyncedAt,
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

  const hasSession = sessionLoaded && Boolean(session);

  useFocusEffect(
    useCallback(() => {
      if (studyId) {
        void syncStudy(studyId);
      }
      if (!hasSession) {
        return;
      }
      const saved = consumeNoteSavedToast(studyId);
      if (!saved) {
        return;
      }
      setSavedToast(saved);
      if (saved.noteId) {
        setScope('mine');
        if (saved.tabId) {
          setSelectedTabId(saved.tabId);
        }
        setFocusRequest({
          noteId: saved.noteId,
          tabId: saved.tabId,
          nonce: Date.now(),
        });
      }
      const timer = setTimeout(() => {
        setSavedToast(null);
      }, 2200);
      return () => {
        clearTimeout(timer);
        setSavedToast(null);
      };
    }, [hasSession, studyId]),
  );

  const myTabs = useMemo(() => {
    if (!session) {
      return [];
    }
    return tabs.filter(
      (tab) => tab.ownerUserId === session.user.id || tab.ownerUserId === null,
    );
  }, [session, tabs]);

  const otherMembers = useMemo<TeamMember[]>(() => {
    if (!session) {
      return [];
    }
    const byId = new Map<string, string>();
    for (const member of session.members ?? []) {
      if (member.user_id !== session.user.id) {
        byId.set(member.user_id, member.name);
      }
    }
    for (const tab of tabs) {
      if (tab.ownerUserId && tab.ownerUserId !== session.user.id && !byId.has(tab.ownerUserId)) {
        byId.set(tab.ownerUserId, tab.ownerName ?? tt('diary.otherAuthorFallback'));
      }
    }
    for (const note of notes) {
      if (note.authorUserId && note.authorUserId !== session.user.id && !byId.has(note.authorUserId)) {
        byId.set(note.authorUserId, note.authorName ?? tt('diary.otherAuthorFallback'));
      }
    }
    return Array.from(byId.entries())
      .map(([user_id, name]) => ({ user_id, name }))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-PT'));
  }, [notes, session, tabs]);

  const activeMemberId = useMemo(() => {
    if (selectedMemberId && otherMembers.some((m) => m.user_id === selectedMemberId)) {
      return selectedMemberId;
    }
    return otherMembers[0]?.user_id ?? null;
  }, [otherMembers, selectedMemberId]);

  const visibleTabs = useMemo(() => {
    if (!session) {
      return [];
    }
    if (scope === 'team' && TEAM_FEATURES.teamView) {
      if (!activeMemberId) {
        return [];
      }
      return tabs.filter((tab) => tab.ownerUserId === activeMemberId);
    }
    return myTabs;
  }, [activeMemberId, myTabs, scope, session, tabs]);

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

  // After a save returns to the list, scroll the saved note's card into view once its tab is active.
  useEffect(() => {
    if (!focusRequest || loading || scope !== 'mine') {
      return;
    }
    const targetNote = notes.find((note) => note.id === focusRequest.noteId);
    if (!targetNote) {
      return;
    }
    const targetTabId =
      focusRequest.tabId && myTabs.some((tab) => tab.id === focusRequest.tabId)
        ? focusRequest.tabId
        : targetNote.tabId;
    if (!myTabs.some((tab) => tab.id === targetTabId) || activeTabId !== targetTabId) {
      return;
    }
    const offset = cardOffsetsRef.current[targetNote.id];
    if (!offset || offset.tabId !== activeTabId) {
      return;
    }
    const targetY = Math.max(0, notesListOffsetRef.current + offset.y - spacing.sm);
    scrollRef.current?.scrollTo({ y: targetY, animated: true });
    const clearTimer = setTimeout(() => setFocusRequest(null), 0);
    return () => clearTimeout(clearTimer);
  }, [
    activeTabId,
    focusRequest,
    layoutTick,
    loading,
    myTabs,
    notes,
    scope,
  ]);

  const handleBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace(teamHref('/team'));
    }
  };

  const resolveOwnTargetTabId = async (): Promise<string | null> => {
    if (!studyId || !session) {
      return null;
    }
    if (scope === 'mine' && activeTabId) {
      return activeTabId;
    }
    if (myTabs.length > 0) {
      return myTabs[0].id;
    }
    const createdTab = await ensureDefaultLocalTab(
      studyId,
      session.user.id,
      session.user.name,
      Crypto.randomUUID(),
      tt('diary.defaultTab'),
    );
    return createdTab.id;
  };

  const handleNewNote = async () => {
    if (!studyId) {
      return;
    }
    const targetTabId = await resolveOwnTargetTabId();
    if (!targetTabId) {
      return;
    }
    if (scope === 'mine') {
      setSelectedTabId(targetTabId);
    }

    const newNoteId = Crypto.randomUUID();
    router.push(
      teamHref(
        `/team/${encodeURIComponent(studyId)}/note/${encodeURIComponent(newNoteId)}?new=1&tabId=${encodeURIComponent(targetTabId)}`,
      ),
    );
  };

  const handleNewConversation = async () => {
    if (!studyId) {
      return;
    }
    const targetTabId = await resolveOwnTargetTabId();
    if (!targetTabId) {
      return;
    }
    const newNoteId = Crypto.randomUUID();
    router.push(
      teamHref(
        `/team/${encodeURIComponent(studyId)}/conversation/${encodeURIComponent(newNoteId)}?tabId=${encodeURIComponent(targetTabId)}`,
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
  const fabHeight = 52;
  const bottomFabOffset = Math.max(insets.bottom, spacing.lg) + spacing.md;
  const contentBottomPadding =
    scope === 'mine' ? bottomFabOffset + fabHeight + spacing.xxl : spacing.xxl;
  const toastBottom =
    scope === 'mine'
      ? bottomFabOffset + fabHeight + spacing.md
      : Math.max(insets.bottom, spacing.lg) + spacing.md;

  return (
    <View style={styles.root}>
      <SafeAreaView edges={['top']} style={styles.safeArea}>
        <ScrollView
          ref={scrollRef}
          contentContainerStyle={[styles.content, { paddingBottom: contentBottomPadding }]}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              colors={[colors.primary]}
              onRefresh={() => {
                void refresh();
              }}
              refreshing={refreshing}
              tintColor={colors.primary}
            />
          }
          showsVerticalScrollIndicator={false}
        >
        <StatusBar style="dark" />

        <View style={styles.header}>
          <View style={styles.headerTop}>
            <BackButton onPress={handleBack} />
            <View style={styles.headerRight}>
              <Pill icon={pillConfig.icon} tone={pillConfig.tone}>
                {syncStatusLabel}
              </Pill>
              <Pressable
                accessibilityLabel={tt('team.device.menuLabel')}
                accessibilityRole="button"
                onPress={() => setDeviceSheetOpen(true)}
                style={({ pressed }) => [styles.menuButton, pressed && styles.pressed]}
              >
                <Ionicons name="ellipsis-horizontal" size={20} color={colors.text} />
              </Pressable>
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

        {scope === 'team' ? (
          otherMembers.length === 0 ? (
            <Card style={styles.emptyCard}>
              <Ionicons name="people-outline" size={26} color={colors.textMuted} />
              <Text style={styles.emptyText}>{tt('diary.teamMembersEmpty')}</Text>
            </Card>
          ) : (
            <ScrollView
              accessibilityLabel={tt('diary.memberSelectLabel')}
              contentContainerStyle={styles.fullWidthScrollContent}
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.fullWidthScroll}
            >
              {otherMembers.map((member) => {
                const active = member.user_id === activeMemberId;
                return (
                  <Pressable
                    key={member.user_id}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => setSelectedMemberId(member.user_id)}
                    style={({ pressed }) => [
                      styles.memberChip,
                      active ? styles.memberChipActive : styles.memberChipIdle,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Ionicons
                      name="person-outline"
                      size={15}
                      color={active ? colors.primaryDark : colors.textMuted}
                    />
                    <Text
                      style={[
                        styles.memberLabel,
                        active ? styles.memberLabelActive : styles.memberLabelIdle,
                      ]}
                    >
                      {member.name}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          )
        ) : null}

        {scope === 'mine' || (scope === 'team' && activeMemberId) ? (
          <View style={styles.tabsSection}>
            {scope === 'mine' ? (
              <View style={styles.tabsHeaderRow}>
                <Text style={styles.tabsSectionLabel}>{tt('tabs.title')}</Text>
                <Pressable
                  accessibilityLabel={tt('tabs.manage')}
                  accessibilityRole="button"
                  onPress={() =>
                    router.push(
                      teamHref(`/team/${encodeURIComponent(studyId)}/tabs`),
                    )
                  }
                  style={({ pressed }) => [styles.manageTabsBtn, pressed && styles.pressed]}
                >
                  <Ionicons name="options-outline" size={15} color={colors.primaryDark} />
                  <Text style={styles.manageTabsLabel}>{tt('tabs.manage')}</Text>
                </Pressable>
              </View>
            ) : null}

            <ScrollView
              contentContainerStyle={styles.fullWidthScrollContent}
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.fullWidthScroll}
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
          </View>
        ) : null}

        {loading ? (
          <View style={styles.loadingNotes}>
            <ActivityIndicator color={colors.primary} size="small" />
          </View>
        ) : scope === 'team' && !activeMemberId ? null : tabNotes.length === 0 ? (
          <Card style={styles.emptyCard}>
            <Ionicons name="document-text-outline" size={26} color={colors.textMuted} />
            <Text style={styles.emptyText}>{tt('diary.emptyTab')}</Text>
          </Card>
        ) : (
          <View
            onLayout={(event) => {
              notesListOffsetRef.current = event.nativeEvent.layout.y;
              if (focusRequest) {
                setLayoutTick((value) => value + 1);
              }
            }}
            style={styles.notesList}
          >
            {tabNotes.map((note) => {
              const preview = formatNotePreview(
                note.title,
                note.body,
                tt('diary.untitled'),
              );
              const noteLocalMedia = localMediaByNote[note.id] ?? [];
              // A conversation's own recording is not an attachment; only generic media gets the paperclip.
              const attachmentCount =
                note.kind === 'conversation'
                  ? (() => {
                      const split = splitConversationMedia(
                        note.marks,
                        note.media,
                        noteLocalMedia,
                      );
                      return (
                        split.genericServerMedia.length +
                        split.genericLocalMedia.filter(
                          (item) => item.state === 'local',
                        ).length
                      );
                    })()
                  : note.media.length +
                    noteLocalMedia.filter((item) => item.state === 'local').length;
              const isOtherAuthor =
                note.authorUserId !== null && note.authorUserId !== session.user.id;

              return (
                <Pressable
                  key={note.id}
                  accessibilityRole="button"
                  onLayout={(event) => {
                    cardOffsetsRef.current[note.id] = {
                      tabId: activeTabId ?? '',
                      y: event.nativeEvent.layout.y,
                    };
                    if (focusRequest?.noteId === note.id) {
                      setLayoutTick((value) => value + 1);
                    }
                  }}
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
                      <Text numberOfLines={2} style={styles.noteTitle}>
                        {preview.title}
                      </Text>
                      {note.dirty ? (
                        <View style={styles.unsentBadge}>
                          <View style={styles.unsentDot} />
                          <Text style={styles.unsentLabel}>{tt('diary.unsent')}</Text>
                        </View>
                      ) : null}
                    </View>

                    {note.kind === 'conversation' ? (
                      <ConversationCardMeta
                        marksCount={note.marks.length}
                        noteId={note.id}
                      />
                    ) : null}

                    {isOtherAuthor || scope === 'team' ? (
                      <Text style={styles.noteAuthor}>
                        {tt('diary.authorNote', {
                          name: note.authorName ?? tt('diary.otherAuthorFallback'),
                        })}
                      </Text>
                    ) : null}

                    {preview.excerpt ? (
                      <Text numberOfLines={2} style={styles.noteExcerpt}>
                        {preview.excerpt}
                      </Text>
                    ) : null}

                    <View style={styles.noteMetaRow}>
                      <Text style={styles.noteDate}>
                        {formatDiaryNoteDate(note.takenAt)}
                      </Text>

                      <View style={styles.noteBadges}>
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
        </ScrollView>
      </SafeAreaView>

      {scope === 'mine' ? (
        <View style={[styles.fabRow, { bottom: bottomFabOffset }]}>
          <Pressable
            accessibilityLabel={tt('diary.newConversation')}
            accessibilityRole="button"
            onPress={() => {
              void handleNewConversation();
            }}
            style={({ pressed }) => [styles.fabSecondary, pressed && styles.fabPressed]}
          >
            <Ionicons name="mic-outline" size={20} color={colors.primaryDark} />
            <Text style={styles.fabSecondaryLabel}>{tt('diary.newConversation')}</Text>
          </Pressable>

          <Pressable
            accessibilityLabel={tt('diary.newNote')}
            accessibilityRole="button"
            onPress={() => {
              void handleNewNote();
            }}
            style={({ pressed }) => [styles.fab, pressed && styles.fabPressed]}
          >
            <Ionicons name="add" size={22} color={colors.white} />
            <Text style={styles.fabLabel}>{tt('diary.newNote')}</Text>
          </Pressable>
        </View>
      ) : null}

      <DeviceInfoSheet
        dirtyCount={dirtyCount}
        lastSyncedAt={lastSyncedAt}
        onClose={() => setDeviceSheetOpen(false)}
        onUnpaired={() => router.replace(teamHref('/team'))}
        session={session}
        visible={deviceSheetOpen}
      />

      {savedToast ? (
        <View
          accessibilityLiveRegion="polite"
          pointerEvents="none"
          style={[styles.savedToastOverlay, { bottom: toastBottom }]}
        >
          <View style={styles.savedToast}>
            <Ionicons name="checkmark-circle" size={18} color={colors.successText} />
            <Text style={styles.savedToastText}>
              {savedToast.kind === 'conversation'
                ? tt('conversation.savedConfirmation')
                : tt('note.savedConfirmation')}
            </Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.background,
  },
  safeArea: {
    flex: 1,
  },
  loadingScreen: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xxl,
    gap: spacing.md,
  },
  savedToastOverlay: {
    position: 'absolute',
    left: spacing.xl,
    right: spacing.xl,
    alignItems: 'center',
    zIndex: 20,
  },
  savedToast: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'center',
    gap: spacing.xs,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: '#CBE7D3',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    backgroundColor: colors.successBackground,
    shadowColor: '#131A2A',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.14,
    shadowRadius: 10,
    elevation: 5,
  },
  savedToastText: {
    fontFamily: fonts.bold,
    fontSize: 13,
    lineHeight: 18,
    color: colors.successText,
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
  headerRight: {
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  menuButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontFamily: fonts.extrabold,
    fontSize: 26,
    lineHeight: 32,
    letterSpacing: -0.4,
    color: colors.text,
  },
  tabsSection: {
    gap: spacing.xs,
  },
  tabsHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  tabsSectionLabel: {
    fontFamily: fonts.bold,
    fontSize: 12,
    lineHeight: 16,
    color: colors.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  fullWidthScroll: {
    flexGrow: 0,
    flexShrink: 0,
    marginHorizontal: -spacing.xl,
  },
  fullWidthScrollContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.xxs,
  },
  memberChip: {
    minHeight: 40,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: radii.pill,
    borderWidth: 1.5,
    paddingHorizontal: spacing.md,
    paddingVertical: 8,
  },
  memberChipActive: {
    borderColor: colors.primary,
    backgroundColor: colors.primarySoft,
  },
  memberChipIdle: {
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  memberLabel: {
    fontFamily: fonts.bold,
    fontSize: 13,
    lineHeight: 18,
  },
  memberLabelActive: {
    color: colors.primaryDark,
  },
  memberLabelIdle: {
    color: colors.text,
  },
  tabChip: {
    minHeight: 42,
    alignSelf: 'center',
    justifyContent: 'center',
    borderRadius: radii.pill,
    borderWidth: 1.5,
    paddingHorizontal: spacing.lg,
    paddingVertical: 8,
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
  manageTabsBtn: {
    minHeight: 34,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.sm,
  },
  manageTabsLabel: {
    fontFamily: fonts.bold,
    fontSize: 12,
    lineHeight: 16,
    color: colors.primaryDark,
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
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  noteTitle: {
    flex: 1,
    minWidth: 0,
    fontFamily: fonts.extrabold,
    fontSize: 17,
    lineHeight: 23,
    color: colors.text,
  },
  noteAuthor: {
    fontFamily: fonts.semibold,
    fontSize: 12,
    lineHeight: 16,
    color: colors.primaryDark,
  },
  unsentBadge: {
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderRadius: radii.pill,
    paddingHorizontal: 8,
    paddingVertical: 3,
    marginTop: 2,
    backgroundColor: '#FFF3DC',
  },
  unsentDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: colors.accent,
  },
  unsentLabel: {
    fontFamily: fonts.bold,
    fontSize: 11,
    lineHeight: 14,
    color: '#8A5300',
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
  fabRow: {
    position: 'absolute',
    right: spacing.xl,
    left: spacing.xl,
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.sm,
  },
  fabSecondary: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: radii.pill,
    borderWidth: 1.5,
    borderColor: colors.border,
    paddingHorizontal: spacing.lg,
    backgroundColor: colors.surface,
    shadowColor: '#131A2A',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.12,
    shadowRadius: 8,
    elevation: 4,
  },
  fabSecondaryLabel: {
    fontFamily: fonts.extrabold,
    fontSize: 14,
    lineHeight: 20,
    color: colors.primaryDark,
  },
  fab: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.lg,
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
    fontSize: 14,
    lineHeight: 20,
    color: colors.white,
  },
  pressed: {
    opacity: 0.8,
  },
});
