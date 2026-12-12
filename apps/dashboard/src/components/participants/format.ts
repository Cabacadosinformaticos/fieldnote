// Formatting, permission/action matrices, and recruitment pool option tables for Participants.

import type { ParticipantOut, ParticipantStatus, PoolCriteria } from '../../api/participants'
import { addDays } from '../../api/studies'
import { t } from '../../i18n/participants'

const dateFormat = new Intl.DateTimeFormat('pt-PT', { day: '2-digit', month: '2-digit' })
const dateTimeFormat = new Intl.DateTimeFormat('pt-PT', {
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
})

/** Format an ISO date or timestamp as "DD/MM", tackling bare dates at noon to dodge UTC-midnight shifts. */
export function formatDate(value: string | null | undefined): string {
  if (!value) return '–'
  // Tack on noon so a bare YYYY-MM-DD isn't parsed as UTC midnight and pulled back a day.
  const date = new Date(value.length === 10 ? `${value}T12:00:00` : value)
  return Number.isNaN(date.getTime()) ? '–' : dateFormat.format(date)
}

/** Format an ISO timestamp as "DD/MM HH:MM" in pt-PT locale. */
export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '–'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '–' : dateTimeFormat.format(date)
}

/** Deduplicated "HH:MM–HH:MM" time-window strings from a participant's availability summary. */
export function availabilityRanges(
  summary: ParticipantOut['availability_summary'],
): string[] {
  if (!summary || summary.any_time) {
    return []
  }
  const seen = new Set<string>()
  const ranges: string[] = []
  for (const interval of summary.intervals) {
    const range = `${interval.start_time.slice(0, 5)}–${interval.end_time.slice(0, 5)}`
    if (!seen.has(range)) {
      seen.add(range)
      ranges.push(range)
    }
  }
  return ranges
}

/** Weekday intervals (ISO 1 to 5) and weekend intervals (6 and 7), ready to display. */
export function availabilityGroups(summary: ParticipantOut['availability_summary']): {
  anyTime: boolean
  weekdays: string[]
  weekend: string[]
} {
  if (!summary) {
    return { anyTime: false, weekdays: [], weekend: [] }
  }
  if (summary.any_time) {
    return { anyTime: true, weekdays: [], weekend: [] }
  }
  const weekdays: string[] = []
  const weekend: string[] = []
  for (const interval of summary.intervals) {
    const range = `${interval.start_time.slice(0, 5)} às ${interval.end_time.slice(0, 5)}`
    if (interval.weekdays.some((day) => day >= 1 && day <= 5) && !weekdays.includes(range)) {
      weekdays.push(range)
    }
    if (interval.weekdays.some((day) => day >= 6) && !weekend.includes(range)) {
      weekend.push(range)
    }
  }
  return { anyTime: false, weekdays, weekend }
}

/** Tiny singular/plural selector for pt-PT count badges. */
export function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many
}

/** Derive a capitalized fallback display name from the local part of an email address. */
export function emailDisplayName(email: string): string {
  const localPart = email.split('@')[0] ?? email
  const words = localPart.split(/[._-]+/).filter(Boolean)
  if (words.length === 0) {
    return email
  }
  return words
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ')
}

/** Up to two uppercase initials derived from an email's display name, defaulting to "?". */
export function emailInitials(email: string): string {
  const words = emailDisplayName(email).split(' ').filter(Boolean)
  return (
    words
      .slice(0, 2)
      .map((word) => word.charAt(0))
      .join('')
      .toUpperCase() || '?'
  )
}

// Prefer the member's real name (keeps accents like "Inês Marques") over the email prefix.
// Convert structured PoolCriteria filters into human-readable pt-PT summary lines for confirmation dialogs.
// Examples:
// memberDisplayName({ name: 'Inês Marques', email: 'ines.marques@example.org' }) -> 'Inês Marques'
// memberDisplayName({ name: '   ', email: 'ines.marques@example.org' }) -> 'Ines Marques'
// memberDisplayName({ name: null, email: 'ines@example.org' }) -> 'Ines'
export function memberDisplayName(member: { name?: string | null; email: string }): string {
  return member.name?.trim() || emailDisplayName(member.email)
}

export type RowActionKind =
  | 'new_invite'
  | 'withdraw'
  | 'see_identity'
  | 'request_erasure'
  | 'review_approval'

// Allowed row menu actions per participant status; callers still filter by role permissions.
// Convert structured PoolCriteria filters into human-readable pt-PT summary lines for confirmation dialogs.
// Examples:
// rowActions('active') -> ['new_invite', 'withdraw', 'see_identity', 'request_erasure']
// rowActions('withdrawn') -> ['new_invite', 'request_erasure']
// rowActions('removed') -> ['request_erasure']
// rowActions('pending_approval') -> ['review_approval']
// rowActions('declined') -> []
// rowActions('erasure_scheduled') -> []
export function rowActions(status: ParticipantStatus): RowActionKind[] {
  switch (status) {
    case 'active':
      return ['new_invite', 'withdraw', 'see_identity', 'request_erasure']
    case 'withdrawn':
      return ['new_invite', 'request_erasure']
    case 'removed':
      return ['request_erasure']
    case 'pending_approval':
      return ['review_approval']
    default:
      return []
  }
}

export interface StudyCodeActions {
  toggle: boolean
  edit: boolean
  regenerate: boolean
  poster: boolean
}

// Allowed actions for a reusable study code given its server state ('active', 'off', 'limit_reached', 'ended').
// Convert structured PoolCriteria filters into human-readable pt-PT summary lines for confirmation dialogs.
// Examples:
// studyCodeActions('active') -> { toggle: true, edit: true, regenerate: true, poster: true }
// studyCodeActions('off') -> { toggle: true, edit: true, regenerate: true, poster: true }
// studyCodeActions('limit_reached') -> { toggle: true, edit: true, regenerate: true, poster: true }
// studyCodeActions('ended') -> { toggle: false, edit: false, regenerate: false, poster: false }
export function studyCodeActions(state: string): StudyCodeActions {
  if (state === 'ended') {
    return { toggle: false, edit: false, regenerate: false, poster: false }
  }
  return { toggle: true, edit: true, regenerate: true, poster: true }
}

// Default code end date: min(today + 14, study ends_on), never before today so the API does not reject it.
// Convert structured PoolCriteria filters into human-readable pt-PT summary lines for confirmation dialogs.
// Examples:
// defaultCodeEndDate('2026-12-09', '2026-12-18') -> '2026-12-18'
// defaultCodeEndDate('2026-12-09', '2027-01-20') -> '2026-12-23'
// defaultCodeEndDate('2026-12-09', null) -> '2026-12-23'
// defaultCodeEndDate('2026-12-20', '2026-12-18') -> '2026-12-20'
export function defaultCodeEndDate(
  today: string,
  studyEndsOn: string | null | undefined,
): string {
  const plus14 = addDays(today, 14)
  if (!studyEndsOn) {
    return plus14
  }
  const capped = studyEndsOn < plus14 ? studyEndsOn : plus14
  return capped < today ? today : capped
}

// Join items in European Portuguese prose (no Oxford comma).
// Convert structured PoolCriteria filters into human-readable pt-PT summary lines for confirmation dialogs.
// Examples:
// joinPtList([]) -> ''
// joinPtList(['fotos']) -> 'fotos'
// joinPtList(['fotos', 'texto']) -> 'fotos e texto'
// joinPtList(['fotos', 'texto', 'escala']) -> 'fotos, texto e escala'
export function joinPtList(items: readonly string[]): string {
  if (items.length === 0) return ''
  if (items.length === 1) return items[0]
  return `${items.slice(0, -1).join(', ')} e ${items[items.length - 1]}`
}

// Scope browser printing solely to the personal invite sheet via a body class so
// other pages and modals never leak into the printed invite or inherit its @media print rules.
export function printInviteSheet(onBeforePrint?: () => void): void {
  onBeforePrint?.()
  document.body.classList.add('pts-printing-invite')
  const cleanup = () => {
    document.body.classList.remove('pts-printing-invite')
    window.removeEventListener('afterprint', cleanup)
  }
  window.addEventListener('afterprint', cleanup)
  window.print()
  window.setTimeout(cleanup, 1000)
}

type AgeBand = NonNullable<PoolCriteria['age_band']>
type Occupation = NonNullable<PoolCriteria['occupation']>
type Gender = NonNullable<PoolCriteria['gender']>
type Transport = NonNullable<PoolCriteria['usual_transport']>
type Language = NonNullable<PoolCriteria['language']>

// Select options for recruitment pool filters (labels kept in pt-PT to match the portal UI).
export const occupationOptions: { id: Occupation; label: string }[] = [
  { id: 'student', label: 'Estudante' },
  { id: 'employee', label: 'Trabalhador por conta de outrem' },
  { id: 'self_employed', label: 'Trabalhador por conta própria' },
  { id: 'unemployed', label: 'Desempregado' },
  { id: 'retired', label: 'Reformado' },
  { id: 'other', label: 'Outra' },
]

export const ageOptions: { id: AgeBand; label: string }[] = [
  { id: '18-24', label: '18-24' },
  { id: '25-34', label: '25-34' },
  { id: '35-44', label: '35-44' },
  { id: '45-54', label: '45-54' },
  { id: '55-64', label: '55-64' },
  { id: '65+', label: '65 ou mais' },
]

export const genderOptions: { value: '' | Gender; label: string }[] = [
  { value: '', label: 'Qualquer' },
  { value: 'female', label: 'Feminino' },
  { value: 'male', label: 'Masculino' },
  { value: 'other', label: 'Outro' },
]

export const transportOptions: { value: '' | Transport; label: string }[] = [
  { value: '', label: 'Qualquer' },
  { value: 'walking', label: 'A pé' },
  { value: 'public_transport', label: 'Transporte público' },
  { value: 'car', label: 'Carro' },
  { value: 'bicycle', label: 'Bicicleta' },
  { value: 'scooter', label: 'Trotinete' },
  { value: 'other', label: 'Outro' },
]

export const languageOptions: { value: '' | Language; label: string }[] = [
  { value: '', label: 'Qualquer' },
  { value: 'pt', label: 'Português' },
  { value: 'en', label: 'Inglês' },
]

/** Look up the pt-PT display label for a stored pool criterion value, falling back to the raw key. */
function labelFor<T extends string>(
  value: T | null | undefined,
  options: readonly { value?: string; id?: string; label: string }[],
): string | null {
  if (!value) {
    return null
  }
  const match = options.find((item) => (item.id ?? item.value) === value)
  return match ? match.label : value
}

// Convert structured PoolCriteria filters into human-readable pt-PT summary lines for confirmation dialogs.
// Examples:
// - {} -> []
// - { concelho: 'Lisboa', occupation: 'student' } -> ['Concelho: Lisboa', 'Situação: Estudante']
// - { age_band: '65+', language: 'pt' } -> ['Faixa etária: 65 ou mais', 'Línguas: Português']
export function describePoolCriteria(criteria: PoolCriteria): string[] {
  const lines: string[] = []
  if (criteria.concelho) {
    lines.push(`${t('recruit.county')}: ${criteria.concelho}`)
  }
  const occupation = labelFor(criteria.occupation, occupationOptions)
  if (occupation) {
    lines.push(`${t('recruit.situation')}: ${occupation}`)
  }
  const age = labelFor(criteria.age_band, ageOptions)
  if (age) {
    lines.push(`${t('recruit.age')}: ${age}`)
  }
  const gender = labelFor(criteria.gender, genderOptions)
  if (gender) {
    lines.push(`Género: ${gender}`)
  }
  const transport = labelFor(criteria.usual_transport, transportOptions)
  if (transport) {
    lines.push(`Como se desloca: ${transport}`)
  }
  const language = labelFor(criteria.language, languageOptions)
  if (language) {
    lines.push(`Línguas: ${language}`)
  }
  if (criteria.freguesia) {
    lines.push(`Freguesia: ${criteria.freguesia}`)
  }
  return lines
}
