import type { StudyCardState } from '@/components/more/StudyCard';
import type { Participation } from '@/state/participations';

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
    const end = new Date(`${participation.endsOn}T23:59:59`);
    if (!Number.isNaN(end.getTime()) && end.getTime() < now.getTime()) {
      return 'ended';
    }
  }

  return 'active';
}
