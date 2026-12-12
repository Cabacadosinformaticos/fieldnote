// Portuguese date, period, entry-type, request-budget, and team formatting helpers for join and study cards.

import type { JoinKey } from '@/i18n/join';
import { tj } from '@/i18n/tj';

const MONTHS = [
  'jan.',
  'fev.',
  'mar.',
  'abr.',
  'mai.',
  'jun.',
  'jul.',
  'ago.',
  'set.',
  'out.',
  'nov.',
  'dez.',
];

// milissegundos num dia para calcular a duração do estudo
const DAY_MS = 24 * 60 * 60 * 1000;

const ENTRY_TYPE_LABELS: Record<string, JoinKey> = {
  text: 'entryType.text',
  photo: 'entryType.photo',
  video: 'entryType.video',
  audio: 'entryType.audio',
  scale: 'entryType.scale',
  choice: 'entryType.choice',
  drawing: 'entryType.drawing',
};

// Keep drawing beside photos; both use an image, while the written answers follow.
// Yes, we keep a hardcoded order array so photos and drawings always lead the invitation list.
const ENTRY_TYPE_ORDER = ['photo', 'drawing', 'text', 'video', 'audio', 'scale', 'choice'] as const;

// Date-only strings (<=10 chars) are parsed as UTC so negative timezone offsets don't shift dates back a day.
function parseDate(value: string): Date {
  return value.length <= 10
    ? new Date(`${value}T00:00:00Z`)
    : new Date(value);
}

function dateParts(value: string): [number, number, number] {
  const date = parseDate(value);

  return value.length <= 10
    ? [date.getUTCDate(), date.getUTCMonth(), date.getUTCFullYear()]
    : [date.getDate(), date.getMonth(), date.getFullYear()];
}

/** `6 out. 2026` for a date, `9 out. 2026` for a timestamp. */
export function formatDate(value: string | null | undefined): string {
  if (!value) {
    return '';
  }

  const date = parseDate(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  const [day, month, year] = dateParts(value);
  return `${day} ${MONTHS[month]} ${year}`;
}

/**
 * Formats a date omitting the year when it falls in the current year.
 *
 * // Examples:
 * // formatDateCompact('2026-10-09T11:08:00Z', new Date('2026-12-09T12:00:00Z')) -> '9 out.'
 * // formatDateCompact('2025-10-09T11:08:00Z', new Date('2026-12-09T12:00:00Z')) -> '9 out. 2025'
 * // formatDateCompact(null) -> ''
 */
export function formatDateCompact(
  value: string | null | undefined,
  now = new Date(),
): string {
  if (!value) {
    return '';
  }

  const date = parseDate(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  const [day, month, year] = dateParts(value);
  return year === now.getFullYear()
    ? `${day} ${MONTHS[month]}`
    : `${day} ${MONTHS[month]} ${year}`;
}

/** `9 out. 2026, 11:08` for an ISO timestamp. */
export function formatDateTime(value: string | null | undefined): string {
  if (!value) {
    return '';
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${formatDate(value)}, ${hours}:${minutes}`;
}

/**
 * Formats a timestamp omitting the year when it falls in the current year.
 *
 * // Examples:
 * // formatDateTimeCompact('2026-10-09T11:08:00Z', new Date('2026-12-09T12:00:00Z')) -> '9 out., 11:08' (in UTC)
 * // formatDateTimeCompact('2025-10-09T11:08:00Z', new Date('2026-12-09T12:00:00Z')) -> '9 out. 2025, 11:08' (in UTC)
 */
export function formatDateTimeCompact(
  value: string | null | undefined,
  now = new Date(),
): string {
  if (!value) {
    return '';
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${formatDateCompact(value, now)}, ${hours}:${minutes}`;
}

/** Formats a study date range ("6 a 20 out. 2026 · 15 dias"), collapsing shared year or month. */
export function formatPeriod(
  startsOn: string | null | undefined,
  endsOn: string | null | undefined,
): string {
  if (!startsOn && !endsOn) {
    return tj('date.unknown');
  }

  if (!startsOn || !endsOn) {
    return formatDate(startsOn ?? endsOn);
  }

  const start = parseDate(startsOn);
  const end = parseDate(endsOn);
  const startDay = start.getUTCDate();
  const endDay = end.getUTCDate();
  const startMonth = start.getUTCMonth();
  const endMonth = end.getUTCMonth();
  const startYear = start.getUTCFullYear();
  const endYear = end.getUTCFullYear();
  // +1 makes the study duration inclusive of both start and end days.
  const days = Math.max(1, Math.round((end.getTime() - start.getTime()) / DAY_MS) + 1);

  if (startYear === endYear && startMonth === endMonth) {
    return tj('date.periodSameMonth', {
      from: startDay,
      to: endDay,
      month: MONTHS[endMonth],
      year: endYear,
      days,
    });
  }

  if (startYear === endYear) {
    return tj('date.periodSameYear', {
      fromDay: startDay,
      fromMonth: MONTHS[startMonth],
      toDay: endDay,
      toMonth: MONTHS[endMonth],
      year: endYear,
      days,
    });
  }

  return tj('date.periodFull', {
    from: formatDate(startsOn),
    to: formatDate(endsOn),
    days,
  });
}

/**
 * Formats entry types in the invitation's canonical order ("Fotos, texto, vídeo, áudio e escala").
 *
 * // Examples:
 * // formatEntryTypes(['text', 'photo', 'scale', 'video', 'audio']) -> 'Fotos, texto, vídeo, áudio e escala'
 * // formatEntryTypes(['scale']) -> 'Escala'
 * // formatEntryTypes([]) -> 'Ainda não definido'
 */
export function formatEntryTypes(types: string[], capitalize = true): string {
  if (types.length === 0) {
    return tj('entryType.empty');
  }

  const ordered = [...types].sort((left, right) => {
    const leftIndex = ENTRY_TYPE_ORDER.indexOf(left as (typeof ENTRY_TYPE_ORDER)[number]);
    const rightIndex = ENTRY_TYPE_ORDER.indexOf(right as (typeof ENTRY_TYPE_ORDER)[number]);
    if (leftIndex === -1 && rightIndex === -1) {
      return left.localeCompare(right);
    }
    if (leftIndex === -1) {
      return 1;
    }
    if (rightIndex === -1) {
      return -1;
    }
    return leftIndex - rightIndex;
  });

  const labels = ordered.map((type) => {
    const key = ENTRY_TYPE_LABELS[type];
    return key ? tj(key) : type;
  });

  const list =
    labels.length === 1
      ? labels[0]
      : `${labels.slice(0, -1).join(', ')} e ${labels[labels.length - 1]}`;

  return capitalize ? list.charAt(0).toUpperCase() + list.slice(1) : list;
}

/** `Até 4 pedidos por dia, cerca de 8 min por dia`, with the singular form when needed. */
export function formatRequestsPerDay(count: number, minutes: number): string {
  return tj(count === 1 ? 'invitation.requestsValueOne' : 'invitation.requestsValue', {
    count,
    minutes,
  });
}

/** A team member from the API or from an older cached list that held only the email. */
export type TeamMemberLike =
  | string
  | { name?: string | null; email?: string | null; institution?: string | null };

export type TeamMember = {
  name: string | null;
  email: string | null;
  institution: string | null;
};

/** Normalizes legacy string team entries (email or name) and structured API objects into TeamMember records. */
export function teamMembers(team: TeamMemberLike[]): TeamMember[] {
  return team.map((member) => {
    if (typeof member === 'string') {
      return member.includes('@')
        ? { name: null, email: member, institution: null }
        : { name: member, email: null, institution: null };
    }
    return {
      name: member.name ?? null,
      email: member.email ?? null,
      institution: member.institution ?? null,
    };
  });
}

/**
 * Formats the study team, including each member's institution when the API sends one.
 *
 * // Examples:
 * // formatTeam([{ name: 'Inês Marques', email: 'ines@ua.pt', institution: 'UA' }]) -> 'Inês Marques (UA)'
 * // formatTeam([{ name: 'Inês Marques', email: 'ines@ua.pt' }]) -> 'Inês Marques'
 * // formatTeam([]) -> 'Equipa do estudo'
 */
export function formatTeam(team: TeamMemberLike[]): string {
  const labels = teamMembers(team)
    .map((member) => {
      const identity = member.name?.trim() || member.email?.trim() || '';
      const institution = member.institution?.trim() || '';
      if (identity && institution) {
        return `${identity} (${institution})`;
      }
      return identity || institution;
    })
    .filter(Boolean);
  return labels.length > 0 ? labels.join(', ') : tj('invitation.teamEmpty');
}
