// Tab management screen (/team/[studyId]/tabs): create, rename, reorder, and delete empty tabs.

import { Ionicons } from '@expo/vector-icons';
import * as Crypto from 'expo-crypto';
import { router, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useMemo, useState } from 'react';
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
import { Card } from '@/components/Card';
import { Screen } from '@/components/Screen';
import { ConfirmSheet } from '@/components/account/ConfirmSheet';
import {
  markLocalTabDeleted,
  reorderLocalTabs,
  saveLocalTab,
  syncStudy,
  useDiary,
  type LocalDiaryTab,
} from '@/diary';
import { tt } from '@/i18n/tt';
import { teamHref } from '@/team/navigation';
import { getTeamSession, type TeamSession } from '@/team/session';
import { colors, fonts, radii, spacing, typography } from '@/theme';

/** Manages the current researcher's diary tabs for one paired team study. */
export default function TeamTabsScreen() {
  const { studyId } = useLocalSearchParams<{ studyId: string }>();
  const { tabs, notes, loading } = useDiary(studyId);

  const [session, setSession] = useState<TeamSession | null>(null);
  const [loadedStudyId, setLoadedStudyId] = useState<string | null>(null);
  const sessionLoaded = !studyId || loadedStudyId === studyId;
  const [newTabName, setNewTabName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [renamingTab, setRenamingTab] = useState<LocalDiaryTab | null>(null);
  const [renameInput, setRenameInput] = useState('');
  const [renameError, setRenameError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<LocalDiaryTab | null>(null);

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
        setSession(found);
        setLoadedStudyId(studyId);
        if (!found) {
          router.replace(teamHref('/team'));
        }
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

  const myTabs = useMemo(() => {
    if (!session) {
      return [];
    }
    return tabs.filter(
      (tab) => tab.ownerUserId === session.user.id || tab.ownerUserId === null,
    );
  }, [session, tabs]);

  const noteCountsByTab = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const note of notes) {
      counts[note.tabId] = (counts[note.tabId] ?? 0) + 1;
    }
    return counts;
  }, [notes]);

  const handleCreate = async () => {
    if (!studyId || !session) {
      return;
    }
    const trimmed = newTabName.trim();
    if (!trimmed) {
      setError(tt('tabs.nameRequired'));
      return;
    }
    setError(null);
    const nextPosition =
      myTabs.reduce((max, tab) => Math.max(max, tab.position), -1) + 1;

    await saveLocalTab({
      id: Crypto.randomUUID(),
      studyId,
      ownerUserId: session.user.id,
      ownerName: session.user.name,
      name: trimmed.slice(0, 60),
      position: nextPosition,
    });
    setNewTabName('');
    void syncStudy(studyId);
  };

  const handleMove = async (index: number, delta: -1 | 1) => {
    if (!studyId) {
      return;
    }
    const targetIndex = index + delta;
    if (targetIndex < 0 || targetIndex >= myTabs.length) {
      return;
    }
    setError(null);
    const orderedIds = myTabs.map((tab) => tab.id);
    const [moved] = orderedIds.splice(index, 1);
    orderedIds.splice(targetIndex, 0, moved);
    await reorderLocalTabs(studyId, orderedIds);
    void syncStudy(studyId);
  };

  const openRename = (tab: LocalDiaryTab) => {
    setError(null);
    setRenameError(null);
    setRenameInput(tab.name);
    setRenamingTab(tab);
  };

  const applyRename = async () => {
    if (!studyId || !session || !renamingTab) {
      return;
    }
    const trimmed = renameInput.trim();
    if (!trimmed) {
      setRenameError(tt('tabs.nameRequired'));
      return;
    }
    await saveLocalTab({
      id: renamingTab.id,
      studyId,
      ownerUserId: renamingTab.ownerUserId ?? session.user.id,
      ownerName: renamingTab.ownerName ?? session.user.name,
      name: trimmed.slice(0, 60),
      position: renamingTab.position,
    });
    setRenamingTab(null);
    void syncStudy(studyId);
  };

  const requestDelete = (tab: LocalDiaryTab) => {
    const count = noteCountsByTab[tab.id] ?? 0;
    if (count > 0) {
      setError(tt('tabs.notEmptyError'));
      return;
    }
    setError(null);
    setDeleteTarget(tab);
  };

  const confirmDelete = async () => {
    if (!studyId || !deleteTarget) {
      return;
    }
    const target = deleteTarget;
    setDeleteTarget(null);
    if ((noteCountsByTab[target.id] ?? 0) > 0) {
      setError(tt('tabs.notEmptyError'));
      return;
    }
    await markLocalTabDeleted(target.id);
    void syncStudy(studyId);
  };

  if (!sessionLoaded || !session) {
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
        <BackButton onPress={() => router.back()} />
        <View style={styles.headerText}>
          <Text style={typography.title}>{tt('tabs.title')}</Text>
          <Text style={styles.subtitle}>{tt('tabs.subtitle')}</Text>
        </View>
      </View>

      <View style={styles.createRow}>
        <TextInput
          accessibilityLabel={tt('tabs.createPlaceholder')}
          maxLength={60}
          onChangeText={(value) => {
            setError(null);
            setNewTabName(value);
          }}
          onSubmitEditing={() => {
            void handleCreate();
          }}
          placeholder={tt('tabs.createPlaceholder')}
          placeholderTextColor={colors.textMuted}
          returnKeyType="done"
          style={styles.createInput}
          value={newTabName}
        />
        <Pressable
          accessibilityLabel={tt('tabs.createAction')}
          accessibilityRole="button"
          onPress={() => {
            void handleCreate();
          }}
          style={({ pressed }) => [styles.createButton, pressed && styles.pressed]}
        >
          <Text style={styles.createButtonLabel}>{tt('tabs.createAction')}</Text>
        </Pressable>
      </View>

      {error ? <Text style={styles.errorText}>{error}</Text> : null}

      {loading ? (
        <ActivityIndicator color={colors.primary} />
      ) : myTabs.length === 0 ? (
        <Card style={styles.emptyCard}>
          <Text style={styles.emptyText}>{tt('tabs.emptyList')}</Text>
        </Card>
      ) : (
        <View style={styles.list}>
          {myTabs.map((tab, index) => {
            const count = noteCountsByTab[tab.id] ?? 0;
            const isFirst = index === 0;
            const isLast = index === myTabs.length - 1;

            return (
              <Card key={tab.id} style={styles.tabCard}>
                <View style={styles.tabMain}>
                  <Text numberOfLines={1} style={styles.tabName}>
                    {tab.name}
                  </Text>
                  <Text style={styles.tabCount}>{count}</Text>
                </View>

                <View style={styles.tabActions}>
                  <Pressable
                    accessibilityLabel={tt('tabs.moveUp')}
                    accessibilityRole="button"
                    disabled={isFirst}
                    onPress={() => {
                      void handleMove(index, -1);
                    }}
                    style={({ pressed }) => [
                      styles.iconButton,
                      isFirst && styles.disabled,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Ionicons name="chevron-up" size={18} color={colors.text} />
                  </Pressable>

                  <Pressable
                    accessibilityLabel={tt('tabs.moveDown')}
                    accessibilityRole="button"
                    disabled={isLast}
                    onPress={() => {
                      void handleMove(index, 1);
                    }}
                    style={({ pressed }) => [
                      styles.iconButton,
                      isLast && styles.disabled,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Ionicons name="chevron-down" size={18} color={colors.text} />
                  </Pressable>

                  <Pressable
                    accessibilityLabel={tt('tabs.renameAction')}
                    accessibilityRole="button"
                    onPress={() => openRename(tab)}
                    style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}
                  >
                    <Ionicons name="pencil-outline" size={18} color={colors.primaryDark} />
                  </Pressable>

                  <Pressable
                    accessibilityLabel={tt('tabs.delete')}
                    accessibilityRole="button"
                    onPress={() => requestDelete(tab)}
                    style={({ pressed }) => [styles.deleteIconBtn, pressed && styles.pressed]}
                  >
                    <Ionicons name="trash-outline" size={18} color="#9B1C1C" />
                  </Pressable>
                </View>
              </Card>
            );
          })}
        </View>
      )}

      <Modal
        animationType="fade"
        onRequestClose={() => setRenamingTab(null)}
        statusBarTranslucent
        transparent
        visible={renamingTab !== null}
      >
        <View style={styles.modalOverlay}>
          <Pressable
            accessibilityLabel={tt('note.cancel')}
            accessibilityRole="button"
            onPress={() => setRenamingTab(null)}
            style={StyleSheet.absoluteFill}
          />
          <View accessibilityViewIsModal style={styles.modalCard}>
            <Text style={styles.modalTitle}>{tt('tabs.renameTitle')}</Text>
            <TextInput
              accessibilityLabel={tt('tabs.renameTitle')}
              maxLength={60}
              onChangeText={(value) => {
                setRenameError(null);
                setRenameInput(value);
              }}
              style={styles.modalInput}
              value={renameInput}
            />
            {renameError ? <Text style={styles.errorText}>{renameError}</Text> : null}
            <View style={styles.modalActions}>
              <Pressable
                accessibilityRole="button"
                onPress={() => setRenamingTab(null)}
                style={styles.modalCancel}
              >
                <Text style={styles.modalCancelLabel}>{tt('note.cancel')}</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  void applyRename();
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
        body={tt('tabs.deleteConfirmBody', { name: deleteTarget?.name ?? '' })}
        cancelLabel={tt('note.cancel')}
        confirmLabel={tt('tabs.deleteConfirm')}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          void confirmDelete();
        }}
        title={tt('tabs.deleteConfirmTitle')}
        tone="danger"
        visible={deleteTarget !== null}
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
    paddingBottom: spacing.xxl,
    gap: spacing.lg,
  },
  header: {
    gap: spacing.md,
  },
  headerText: {
    gap: 2,
  },
  subtitle: {
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 21,
    color: colors.textMuted,
  },
  createRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  createInput: {
    flex: 1,
    height: 48,
    borderRadius: radii.lg,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.md,
    fontFamily: fonts.regular,
    fontSize: 15,
    color: colors.text,
  },
  createButton: {
    height: 48,
    justifyContent: 'center',
    borderRadius: radii.lg,
    paddingHorizontal: spacing.lg,
    backgroundColor: colors.primary,
  },
  createButtonLabel: {
    fontFamily: fonts.extrabold,
    fontSize: 14,
    lineHeight: 20,
    color: colors.white,
  },
  errorText: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    lineHeight: 18,
    color: '#9B1C1C',
  },
  emptyCard: {
    alignItems: 'center',
    padding: spacing.xl,
  },
  emptyText: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: colors.textMuted,
  },
  list: {
    gap: spacing.sm,
  },
  tabCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    padding: spacing.md,
  },
  tabMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  tabName: {
    flexShrink: 1,
    fontFamily: fonts.bold,
    fontSize: 16,
    lineHeight: 22,
    color: colors.text,
  },
  tabCount: {
    fontFamily: fonts.mono,
    fontSize: 12,
    lineHeight: 16,
    color: colors.textMuted,
  },
  tabActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  iconButton: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.background,
  },
  deleteIconBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FDECEC',
  },
  disabled: {
    opacity: 0.35,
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
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.sm,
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
