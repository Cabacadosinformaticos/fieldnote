// Paired team studies list screen (/team): shows study title, researcher name, last sync, and pairing CTA.

import { Ionicons } from '@expo/vector-icons';
import { router, useFocusEffect } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { BackButton } from '@/components/BackButton';
import { Button } from '@/components/Button';
import { Card } from '@/components/Card';
import { Pill } from '@/components/Pill';
import { Screen } from '@/components/Screen';
import { formatRecorded } from '@/components/daily/entryFormat';
import { DeviceInfoSheet } from '@/components/team/DeviceInfoSheet';
import {
  countDirtyChangesByStudy,
  listSyncStates,
  subscribeDiary,
  syncAllTeamStudies,
  type DiarySyncState,
} from '@/diary';
import { tt } from '@/i18n/tt';
import { teamHref } from '@/team/navigation';
import {
  listTeamSessions,
  subscribeTeamSessions,
  type TeamSession,
} from '@/team/session';
import { colors, fonts, spacing, typography } from '@/theme';

type TeamStudyRow = {
  session: TeamSession;
  syncState: DiarySyncState | undefined;
  dirtyCount: number;
};

/** Lists all paired researcher team studies stored on this phone. */
export default function TeamStudiesScreen() {
  const [rows, setRows] = useState<TeamStudyRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selectedRow, setSelectedRow] = useState<TeamStudyRow | null>(null);

  const load = useCallback(async () => {
    try {
      const [sessions, syncStates, dirtyCounts] = await Promise.all([
        listTeamSessions().catch(() => []),
        listSyncStates().catch(() => ({} as Record<string, DiarySyncState>)),
        countDirtyChangesByStudy().catch(() => ({} as Record<string, number>)),
      ]);
      setRows(
        sessions.map((session) => ({
          session,
          syncState: syncStates[session.study.id],
          dirtyCount: dirtyCounts[session.study.id] ?? 0,
        })),
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  useEffect(() => {
    const unsubSessions = subscribeTeamSessions(() => {
      void load();
    });
    const unsubDiary = subscribeDiary(() => {
      void load();
    });
    return () => {
      unsubSessions();
      unsubDiary();
    };
  }, [load]);

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await syncAllTeamStudies();
      await load();
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <Screen
      contentStyle={styles.content}
      onRefresh={() => {
        void onRefresh();
      }}
      refreshing={refreshing}
    >
      <StatusBar style="dark" />

      <View style={styles.header}>
        {router.canGoBack() ? <BackButton onPress={() => router.back()} /> : null}
        <View style={styles.headerText}>
          <Text style={typography.title}>{tt('team.title')}</Text>
          <Text style={styles.subtitle}>{tt('team.subtitle')}</Text>
        </View>
      </View>

      {!loading && rows.length === 0 ? (
        <Card style={styles.emptyCard}>
          <View style={styles.emptyIcon}>
            <Ionicons name="journal-outline" size={28} color={colors.primaryDark} />
          </View>
          <Text style={styles.emptyTitle}>{tt('team.emptyTitle')}</Text>
          <Text style={styles.emptyBody}>{tt('team.emptyBody')}</Text>
          <View style={styles.emptyActions}>
            <Button
              icon={<Ionicons name="qr-code-outline" size={20} color={colors.white} />}
              label={tt('team.scanQr')}
              onPress={() => router.push(teamHref('/team/scan'))}
            />
            <Button
              icon={<Ionicons name="keypad-outline" size={20} color={colors.text} />}
              label={tt('team.writeCode')}
              onPress={() => router.push(teamHref('/team/code'))}
              variant="secondary"
            />
          </View>
        </Card>
      ) : (
        <View style={styles.list}>
          {rows.map(({ session, syncState, dirtyCount }) => {
            const lastSyncLabel = syncState?.lastSyncedAt
              ? tt('team.lastSync', { when: formatRecorded(syncState.lastSyncedAt) })
              : tt('team.neverSynced');

            return (
              <Pressable
                key={session.study.id}
                accessibilityRole="button"
                onPress={() => router.push(teamHref(`/team/${session.study.id}`))}
                style={({ pressed }) => [pressed && styles.pressed]}
              >
                <Card style={styles.studyCard}>
                  <View style={styles.studyHeader}>
                    <Text style={styles.studyTitle}>{session.study.title}</Text>
                    <Pressable
                      accessibilityLabel={tt('team.device.menuLabel')}
                      accessibilityRole="button"
                      hitSlop={8}
                      onPress={(event) => {
                        event.stopPropagation();
                        setSelectedRow({ session, syncState, dirtyCount });
                      }}
                      style={({ pressed }) => [styles.deviceMenuBtn, pressed && styles.pressed]}
                    >
                      <Ionicons
                        name="ellipsis-horizontal"
                        size={18}
                        color={colors.textMuted}
                      />
                    </Pressable>
                    <Ionicons
                      name="chevron-forward"
                      size={20}
                      color={colors.textMuted}
                    />
                  </View>

                  <View style={styles.metaRow}>
                    <Ionicons name="person-outline" size={16} color={colors.textMuted} />
                    <Text style={styles.metaText}>{session.user.name}</Text>
                  </View>

                  <View style={styles.metaRow}>
                    <Ionicons name="sync-outline" size={16} color={colors.textMuted} />
                    <Text style={styles.metaText}>{lastSyncLabel}</Text>
                  </View>

                  {dirtyCount > 0 ? (
                    <View style={styles.pillRow}>
                      <Pill tone="primary">
                        {dirtyCount === 1
                          ? tt('team.unsentOne')
                          : tt('team.unsentCount', { count: dirtyCount })}
                      </Pill>
                    </View>
                  ) : null}
                </Card>
              </Pressable>
            );
          })}
        </View>
      )}

      <View style={styles.spacer} />

      {rows.length > 0 ? (
        <Button
          icon={<Ionicons name="qr-code-outline" size={20} color={colors.text} />}
          label={tt('team.linkAnother')}
          onPress={() => router.push(teamHref('/team/scan'))}
          variant="secondary"
        />
      ) : null}

      <DeviceInfoSheet
        dirtyCount={selectedRow?.dirtyCount ?? 0}
        lastSyncedAt={selectedRow?.syncState?.lastSyncedAt ?? null}
        onClose={() => setSelectedRow(null)}
        onUnpaired={() => {
          setSelectedRow(null);
          void load();
        }}
        session={selectedRow?.session ?? null}
        visible={selectedRow !== null}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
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
  list: {
    gap: spacing.md,
  },
  studyCard: {
    gap: spacing.sm,
    padding: spacing.lg,
  },
  studyHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  studyTitle: {
    flex: 1,
    fontFamily: fonts.extrabold,
    fontSize: 18,
    lineHeight: 24,
    color: colors.text,
  },
  deviceMenuBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.background,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  metaText: {
    flex: 1,
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 20,
    color: colors.textMuted,
  },
  pillRow: {
    alignItems: 'flex-start',
    marginTop: spacing.xs,
  },
  emptyCard: {
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.xxl,
  },
  emptyIcon: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primarySoft,
  },
  emptyTitle: {
    fontFamily: fonts.extrabold,
    fontSize: 18,
    lineHeight: 24,
    textAlign: 'center',
    color: colors.text,
  },
  emptyBody: {
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 22,
    textAlign: 'center',
    color: colors.textBody,
  },
  emptyActions: {
    width: '100%',
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  spacer: {
    flexGrow: 1,
  },
  pressed: {
    opacity: 0.8,
  },
});
