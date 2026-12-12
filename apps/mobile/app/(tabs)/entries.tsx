// Entries tab: shows locally queued, sending, failed, and sent diary entries for the focused study
// or across all joined studies.
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { Screen } from '@/components/Screen';
import { EntryRow } from '@/components/daily/EntryRow';
import {
  entriesForStudy,
  groupIdOf,
  groupLabelOf,
} from '@/components/daily/entryFormat';
import { studyLineOf } from '@/components/daily/studyLine';
import { td } from '@/i18n/td';
import { useOutboxEntries } from '@/queue/hooks';
import { summaryOf, type OutboxEntry } from '@/queue/types';
import {
  listParticipations,
  type Participation,
} from '@/state/participations';
import { useStudyFocus } from '@/state/studyFocus';
import { colors, fonts, radii, spacing } from '@/theme';

const waitingColors = {
  background: '#FFF3D6',
  border: '#F5D38A',
  text: '#5C3900',
} as const;

// Groups non-failed entries by local day bucket; failed ones get their own attention section.
function dateGroups(entries: OutboxEntry[]): { id: string; label: string; entries: OutboxEntry[] }[] {
  const groups = new Map<string, OutboxEntry[]>();
  for (const entry of entries) {
    // separar as falhadas primeiro para ficarem logo no topo
    if (entry.state === 'failed') {
      continue;
    }
    const id = groupIdOf(entry.recordedAt);
    const group = groups.get(id);
    if (group) {
      group.push(entry);
    } else {
      groups.set(id, [entry]);
    }
  }

  // Preserves insertion order, which matches the outbox newest-first sort.
  return [...groups.values()].map((group) => ({
    id: groupIdOf(group[0].recordedAt),
    label: groupLabelOf(group[0].recordedAt),
    entries: group,
  }));
}

// Lists outbox entries for the focused study, with a toggle to inspect all studies at once.
export default function EntriesScreen() {
  const { focusedStudyId } = useStudyFocus();
  const { entries, loading } = useOutboxEntries();
  const [participations, setParticipations] = useState<Participation[]>([]);
  const [showAllStudies, setShowAllStudies] = useState(false);

  // Refresh local participations on tab focus; falls back to empty list if storage read fails.
  useFocusEffect(
    useCallback(() => {
      void listParticipations()
        .then(setParticipations)
        .catch(() => setParticipations([]));
    }, []),
  );

  // Match Today's study selection: explicit focus first, otherwise first active, otherwise any.
  const active = participations.filter(
    (participation) => participation.status === 'active',
  );
  const currentParticipation =
    participations.find(
      (participation) => participation.studyId === focusedStudyId,
    ) ??
    active[0] ??
    participations[0];
  const effectiveStudyId = focusedStudyId ?? currentParticipation?.studyId ?? null;
  const focusedEntries = entriesForStudy(entries, effectiveStudyId);
  const studyTitles = new Map(
    participations.map((participation) => [
      participation.studyId,
      participation.title,
    ]),
  );
  const otherCount = entries.length - focusedEntries.length;
  const visibleEntries = entriesForStudy(entries, effectiveStudyId, showAllStudies);
  const summary = summaryOf(visibleEntries);
  const failed = visibleEntries.filter((entry) => entry.state === 'failed');
  const groups = dateGroups(visibleEntries);

  // When "view all" is toggled, bucket by studyId first so each study gets its own failed + date sections.
  // Yes, this runs on every render when expanded, but outbox lists on a phone are small.
  const studyGroups = showAllStudies
    ? [...entries.reduce((groups, entry) => {
        const group = groups.get(entry.studyId);
        if (group) {
          group.entries.push(entry);
        } else {
          groups.set(entry.studyId, {
            id: entry.studyId,
            title: studyTitles.get(entry.studyId) ?? entry.studyId,
            entries: [entry],
          });
        }
        return groups;
      }, new Map<string, { id: string; title: string; entries: OutboxEntry[] }>()).values()]
    : [];

  return (
    <Screen contentStyle={styles.content} edges={['top']}>
      <StatusBar style="dark" />

      <View style={styles.header}>
        {currentParticipation ? (
          <Text numberOfLines={1} style={styles.studyLine}>
            {studyLineOf(
              currentParticipation,
              currentParticipation.status === 'active',
            )}
          </Text>
        ) : null}
        <Text style={styles.title}>{td('entries.title')}</Text>
        <Text style={styles.subtitle}>
          {visibleEntries.length === 1
            ? td('entries.subtitleOne')
            : td('entries.subtitle', { count: visibleEntries.length })}
        </Text>
        {otherCount > 0 ? (
          <View style={styles.otherStudiesRow}>
            <Text style={styles.otherStudiesText}>
              {otherCount === 1
                ? td('entries.otherStudiesOne')
                : td('entries.otherStudies', { count: otherCount })}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => setShowAllStudies((current) => !current)}
              style={({ pressed }) => [
                styles.viewAllButton,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.viewAllLabel}>
                {td(showAllStudies ? 'entries.viewFocused' : 'entries.viewAll')}
              </Text>
            </Pressable>
          </View>
        ) : null}
      </View>

      {summary.waiting > 0 ? (
        <View style={styles.waitingBanner}>
          <Ionicons name="cloud-upload-outline" size={20} color={waitingColors.text} />
          <View style={styles.waitingText}>
            <Text style={styles.waitingTitle}>
              {summary.waiting === 1
                ? td('entries.waitingTitleOne')
                : td('entries.waitingTitle', { count: summary.waiting })}
            </Text>
            <Text style={styles.waitingBody}>{td('entries.waitingBody')}</Text>
          </View>
        </View>
      ) : null}

      {loading ? (
        <View style={styles.loading}>
          <ActivityIndicator color={colors.primaryDark} />
        </View>
      ) : null}

      {!loading && visibleEntries.length === 0 ? (
        <View style={styles.emptyCard}>
          <View style={styles.emptyIcon}>
            <Ionicons name="albums-outline" size={28} color={colors.primaryDark} />
          </View>
          <Text style={styles.emptyTitle}>{td('entries.emptyTitle')}</Text>
          <Text style={styles.emptyBody}>{td('entries.emptyBody')}</Text>
        </View>
      ) : null}

      {!showAllStudies && failed.length > 0 ? (
        <View style={styles.group}>
          <Text style={[styles.groupLabel, styles.groupLabelAttention]}>
            {td('entries.group.attention')}
          </Text>
          {failed.map((entry) => (
            <EntryRow entry={entry} key={entry.id} />
          ))}
        </View>
      ) : null}

      {!showAllStudies ? groups.map((group) => (
        <View key={group.id} style={styles.group}>
          <Text style={styles.groupLabel}>{group.label}</Text>
          {group.entries.map((entry) => (
            <EntryRow entry={entry} key={entry.id} />
          ))}
        </View>
      )) : null}

      {studyGroups.map((study) => {
        const studyFailed = study.entries.filter((entry) => entry.state === 'failed');
        const studyDates = dateGroups(study.entries);
        return (
          <View key={study.id} style={styles.group}>
            <Text style={styles.studyGroupTitle}>{study.title}</Text>
            {studyFailed.length > 0 ? (
              <View style={styles.group}>
                <Text style={[styles.groupLabel, styles.groupLabelAttention]}>
                  {td('entries.group.attention')}
                </Text>
                {studyFailed.map((entry) => (
                  <EntryRow entry={entry} key={entry.id} />
                ))}
              </View>
            ) : null}
            {studyDates.map((group) => (
              <View key={group.id} style={styles.group}>
                <Text style={styles.groupLabel}>{group.label}</Text>
                {group.entries.map((entry) => (
                  <EntryRow entry={entry} key={entry.id} />
                ))}
              </View>
            ))}
          </View>
        );
      })}
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingTop: spacing.sm,
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.xxl,
    gap: spacing.md,
  },
  header: {
    gap: 2,
    paddingBottom: spacing.xs,
  },
  studyLine: {
    fontFamily: fonts.regular,
    fontSize: 13,
    lineHeight: 18,
    color: colors.textMuted,
  },
  title: {
    fontFamily: fonts.extrabold,
    fontSize: 28,
    lineHeight: 32,
    letterSpacing: -0.28,
    color: colors.text,
  },
  subtitle: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 19,
    color: colors.textMuted,
  },
  otherStudiesRow: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  otherStudiesText: {
    flex: 1,
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 19,
    color: colors.textMuted,
  },
  viewAllButton: {
    minHeight: 48,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radii.md,
    backgroundColor: colors.primarySoft,
  },
  viewAllLabel: {
    fontFamily: fonts.extrabold,
    fontSize: 14,
    lineHeight: 20,
    color: colors.primaryDark,
  },
  waitingBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    paddingVertical: 14,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.xl,
    borderWidth: 1,
    borderColor: waitingColors.border,
    backgroundColor: waitingColors.background,
  },
  waitingText: {
    flex: 1,
    gap: 2,
  },
  waitingTitle: {
    fontFamily: fonts.extrabold,
    fontSize: 16,
    lineHeight: 22,
    color: waitingColors.text,
  },
  waitingBody: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 19,
    color: waitingColors.text,
  },
  loading: {
    minHeight: 120,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyCard: {
    gap: spacing.md,
    paddingVertical: spacing.xxl,
    paddingHorizontal: spacing.xl,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.surface,
  },
  emptyIcon: {
    width: 56,
    height: 56,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 28,
    backgroundColor: colors.primarySoft,
  },
  emptyTitle: {
    fontFamily: fonts.extrabold,
    fontSize: 22,
    lineHeight: 28,
    color: colors.text,
  },
  emptyBody: {
    fontFamily: fonts.regular,
    fontSize: 16,
    lineHeight: 24,
    color: colors.textBody,
  },
  group: {
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  groupLabel: {
    fontFamily: fonts.extrabold,
    fontSize: 13,
    lineHeight: 18,
    letterSpacing: 0.78,
    textTransform: 'uppercase',
    color: colors.textMuted,
  },
  groupLabelAttention: {
    color: '#9B1C1C',
  },
  studyGroupTitle: {
    fontFamily: fonts.extrabold,
    fontSize: 17,
    lineHeight: 23,
    color: colors.text,
  },
  pressed: {
    opacity: 0.75,
  },
});
