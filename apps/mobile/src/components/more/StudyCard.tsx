// Study summary card rendered in the Studies tab list.
import { Ionicons } from '@expo/vector-icons';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { formatDate } from '@/components/join/format';
import { StatusPill } from '@/components/more/StatusPill';
import { tm } from '@/i18n/tm';
import { isStudyEnded } from '@/state/actions';
import { colors, fonts, radii, spacing } from '@/theme';

/** Display states mapped from participation status, study closure, and erasure schedule. */
export type StudyCardState =
  | 'active'
  | 'pending'
  | 'withdrawn'
  | 'removed'
  | 'erasing'
  | 'ended'
  | 'declined';

export type StudyCardModel = {
  id: string;
  title: string;
  state: StudyCardState;
  erasureDueAt?: string | null;
  endsOn?: string | null;
  timezone?: string | null;
  studyStatus?: string | null;
};

type StudyCardProps = {
  study: StudyCardModel;
  current?: boolean;
  requestLabel?: string | null;
  onOpen: () => void;
  onDetails: () => void;
};

// Builds the fallback subtitle when the caller does not pass an active request count.
function metaFor(study: StudyCardModel): string {
  switch (study.state) {
    case 'erasing':
      return tm('studies.erasingNote');
    case 'ended':
      return study.endsOn
        ? tm('studies.endedOn', { date: formatDate(study.endsOn) })
        : tm('studies.ended');
    case 'pending':
      return tm('studies.pendingNote');
    case 'withdrawn':
      return tm('studies.withdrawnNote');
    case 'removed':
      return tm('studies.removedNote');
    case 'declined':
      return tm('studies.declinedNote');
    default:
      return tm('studies.activeNote');
  }
}

/**
 * Renders a study card with two separate press targets: tapping the main row opens the study
 * context, while "Details" jumps straight to the management/consent screen.
 */
export function StudyCard({
  study,
  current = false,
  requestLabel = null,
  onOpen,
  onDetails,
}: StudyCardProps) {
  const active = study.state === 'active';
  // An erasing study may also have closed in the meantime, so we compute ended separately.
  const ended =
    study.state === 'ended' ||
    isStudyEnded({
      studyStatus: study.studyStatus,
      endsOn: study.endsOn,
      timezone: study.timezone,
    });

  return (
    <View style={styles.card}>
      <Pressable
        accessibilityLabel={study.title}
        accessibilityRole="button"
        onPress={onOpen}
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      >
        <View style={styles.text}>
          <Text style={styles.title}>{study.title}</Text>

          <View style={styles.pills}>
            {current && active ? (
              <StatusPill label={tm('studies.now')} tone="now" />
            ) : null}
            {study.state === 'active' ? (
              <StatusPill label={tm('studies.active')} tone="active" />
            ) : null}
            {study.state === 'pending' ? (
              <StatusPill label={tm('studies.pending')} tone="now" />
            ) : null}
            {study.state === 'withdrawn' ? (
              <StatusPill label={tm('studies.withdrawn')} tone="ended" />
            ) : null}
            {study.state === 'removed' ? (
              <StatusPill label={tm('studies.removed')} tone="erasing" />
            ) : null}
            {study.state === 'declined' ? (
              <StatusPill label={tm('studies.declined')} tone="ended" />
            ) : null}
            {study.state === 'ended' ? (
              <StatusPill label={tm('studies.ended')} tone="ended" />
            ) : null}
            {
              // Erasing cards stack the Ended pill if the study period is already over.
              study.state === 'erasing' ? (
              <>
                {ended ? (
                  <StatusPill label={tm('studies.ended')} tone="ended" />
                ) : null}
                <StatusPill
                  label={tm('studies.erasing', {
                    date: study.erasureDueAt
                      ? formatDate(study.erasureDueAt)
                      : '',
                  })}
                  tone="erasing"
                />
              </>
            ) : null}
          </View>

          {requestLabel || study.state !== 'active' ? (
            <View style={styles.meta}>
              {active ? <View style={styles.dot} /> : null}
              <Text
                numberOfLines={2}
                style={[styles.metaText, !active && styles.metaTextMuted]}
              >
                {
                  // requestLabel overrides the status note when there are open prompts waiting.
                  requestLabel ?? metaFor(study)
                }
              </Text>
            </View>
          ) : null}
        </View>

        <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
      </Pressable>

      <Pressable
        accessibilityLabel={tm('studies.details')}
        accessibilityRole="button"
        onPress={onDetails}
        style={({ pressed }) => [styles.details, pressed && styles.pressed]}
      >
        <Text style={styles.detailsLabel}>{tm('studies.details')}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    overflow: 'hidden',
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.surface,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingTop: 14,
    paddingRight: spacing.md,
    paddingBottom: spacing.sm,
    paddingLeft: spacing.lg,
  },
  pressed: {
    opacity: 0.7,
  },
  text: {
    minWidth: 0,
    flex: 1,
    gap: spacing.sm,
  },
  title: {
    fontFamily: fonts.extrabold,
    fontSize: 17,
    lineHeight: 23,
    color: colors.text,
  },
  pills: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  meta: {
    minHeight: 19,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.accent,
  },
  metaText: {
    flexShrink: 1,
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 19,
    color: colors.text,
  },
  metaTextMuted: {
    color: colors.textMuted,
  },
  details: {
    alignSelf: 'flex-start',
    minHeight: 48, // manter os 48dp mínimos para a área de toque
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
  },
  detailsLabel: {
    fontFamily: fonts.extrabold,
    fontSize: 14,
    lineHeight: 19,
    color: colors.primaryDark,
  },
});
