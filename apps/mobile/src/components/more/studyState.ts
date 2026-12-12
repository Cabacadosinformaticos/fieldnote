// Computes the UI state of a study card from local participation state, study status, and date.
import type { StudyCardState } from '@/components/more/StudyCard';
import type { Participation } from '@/state/participations';

/**
 * Resolves card state in priority order: scheduled erasure overrides everything, followed by
 * non-active participation statuses, then study closure or past end date.
 */
export function studyStateOf(
  participation: Participation,
  studyStatus: string | undefined,
  now: Date,
  erasureDueAt: string | null = null,
): StudyCardState {
  if (erasureDueAt || participation.status === 'erasure_scheduled') {
    return 'erasing';
  }

  switch (participation.status) {
    case 'pending_approval':
      return 'pending';
    case 'withdrawn':
      return 'withdrawn';
    case 'removed':
      return 'removed';
    case 'declined':
      return 'declined';
    default:
      break;
  }

  if (studyStatus === 'closed') {
    return 'ended';
  }

  if (participation.endsOn) {
    // End date is inclusive through the end of that local calendar day.
    const end = new Date(`${participation.endsOn}T23:59:59`);
    if (!Number.isNaN(end.getTime()) && end.getTime() < now.getTime()) {
      return 'ended';
    }
  }

  return 'active';
}
