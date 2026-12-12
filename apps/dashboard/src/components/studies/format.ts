// Study date formatters, supported timezone list, phase derivation, and start-readiness rules.

const dayMonth = new Intl.DateTimeFormat('pt-PT', {
  day: '2-digit',
  month: '2-digit',
})

const dayMonthYear = new Intl.DateTimeFormat('pt-PT', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
})

/** Anchor date-only strings at UTC noon so local timezone offsets never push them to the previous day. */
function toDate(isoDate: string): Date {
  return new Date(`${isoDate}T12:00:00Z`)
}

/** Numeric pt-PT date, zero padded everywhere: 04/11. */
export function formatDayMonth(isoDate: string | null | undefined): string {
  return isoDate ? dayMonth.format(toDate(isoDate)) : '–'
}

/** Numeric pt-PT date, zero padded everywhere: 04/11/2026. */
export function formatDayMonthYear(isoDate: string | null | undefined): string {
  return isoDate ? dayMonthYear.format(toDate(isoDate)) : '–'
}

/** Study period: 20/10 a 02/11/2026. */
export function formatDateRange(
  startsOn: string | null | undefined,
  endsOn: string | null | undefined,
): string {
  if (startsOn && endsOn) {
    return `${formatDayMonth(startsOn)} a ${formatDayMonthYear(endsOn)}`
  }
  return formatDayMonthYear(startsOn ?? endsOn)
}

/** Format a study date as short weekday + DD/MM in the study's timezone. */
export function formatWeekdayDayMonth(isoDate: string, timeZone: string): string {
  return new Intl.DateTimeFormat('pt-PT', {
    timeZone,
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
  }).format(toDate(isoDate))
}

// Portugal has three zones and UTC is handy for synthetic test studies.
export const STUDY_TIMEZONES = [
  'Europe/Lisbon',
  'Atlantic/Azores',
  'Atlantic/Madeira',
  'UTC',
] as const

export type StudyPhase = 'draft' | 'upcoming' | 'running' | 'overdue' | 'closed'

type StudyPhaseInput = {
  status: 'draft' | 'running' | 'closed'
  starts_on: string | null
  ends_on: string | null
}

// Derive the visible study phase from server status and the study's local date.
// A running study whose end date passed stays 'overdue' until closed so the UI
// never claims it is still collecting live responses, while drafts never say "ended".
// Examples:
// studyPhase({ status: 'draft', starts_on: '2026-01-01', ends_on: '2026-01-10' }, '2026-01-20') -> 'draft'
// studyPhase({ status: 'running', starts_on: '2026-06-01', ends_on: '2026-06-14' }, '2026-05-25') -> 'upcoming'
// studyPhase({ status: 'running', starts_on: '2026-06-01', ends_on: '2026-06-14' }, '2026-06-15') -> 'overdue'
export function studyPhase(study: StudyPhaseInput, today: string): StudyPhase {
  if (study.status === 'draft') {
    return 'draft'
  }
  if (study.status === 'closed') {
    return 'closed'
  }
  if (study.ends_on && today > study.ends_on) {
    return 'overdue'
  }
  if (study.starts_on && today < study.starts_on) {
    return 'upcoming'
  }
  return 'running'
}

export type StartMissingToken = 'activity' | 'consent_text' | 'dates'

export type StartChecklistInput = {
  title: string
  startsOn: string | null
  endsOn: string | null
  today: string
  activityCount: number
  consentText: string | null
}

export type StartChecklistResult = {
  hasTitle: boolean
  datesInvalid: boolean
  datesInPast: boolean
  titleAndDatesDone: boolean
  activitiesDone: boolean
  consentDone: boolean
  ready: boolean
  missingTokens: StartMissingToken[]
}

// Mirrors the backend start gate in services/api/app/services/studies.py so the
// button disables with the exact same requirements before hitting POST /start.
// Examples:
// evaluateStartChecklist({ title: 'Mobilidade', startsOn: '2026-12-10', endsOn: '2026-12-20', today: '2026-12-09', activityCount: 2, consentText: 'Aceito participar.' })
//   -> { hasTitle: true, datesInvalid: false, datesInPast: false, titleAndDatesDone: true, activitiesDone: true, consentDone: true, ready: true, missingTokens: [] }
// evaluateStartChecklist({ title: 'Mobilidade', startsOn: '2026-12-01', endsOn: '2026-12-05', today: '2026-12-09', activityCount: 1, consentText: 'Texto.' })
//   -> { hasTitle: true, datesInvalid: false, datesInPast: true, titleAndDatesDone: false, activitiesDone: true, consentDone: true, ready: false, missingTokens: ['dates'] }
// evaluateStartChecklist({ title: 'Mobilidade', startsOn: '2026-12-10', endsOn: '2026-12-20', today: '2026-12-09', activityCount: 0, consentText: '' })
//   -> { hasTitle: true, datesInvalid: false, datesInPast: false, titleAndDatesDone: true, activitiesDone: false, consentDone: false, ready: false, missingTokens: ['activity', 'consent_text'] }
export function evaluateStartChecklist(input: StartChecklistInput): StartChecklistResult {
  const hasTitle = input.title.trim().length > 0
  const hasDates = Boolean(input.startsOn && input.endsOn)
  const datesInvalid =
    !hasDates ||
    (input.startsOn !== null && input.endsOn !== null && input.endsOn < input.startsOn)
  const datesInPast = !datesInvalid && input.endsOn !== null && input.endsOn < input.today
  const titleAndDatesDone = hasTitle && !datesInvalid && !datesInPast
  const activitiesDone = input.activityCount > 0
  const consentDone = Boolean(input.consentText && input.consentText.trim().length > 0)

  const missingTokens: StartMissingToken[] = []
  if (!activitiesDone) {
    missingTokens.push('activity')
  }
  if (!consentDone) {
    missingTokens.push('consent_text')
  }
  if (datesInvalid || datesInPast || !hasTitle) {
    missingTokens.push('dates')
  }

  return {
    hasTitle,
    datesInvalid,
    datesInPast,
    titleAndDatesDone,
    activitiesDone,
    consentDone,
    ready: titleAndDatesDone && activitiesDone && consentDone,
    missingTokens,
  }
}
