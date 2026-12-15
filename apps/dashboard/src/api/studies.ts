// Study lifecycle, team permissions, consent/questions, plan, overview, and date/timezone helpers.
// Not proud of how many separate hooks live here, each page needed slightly different keys.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../auth/useAuth'
import { studyPhase, type StudyPhase } from '../components/studies/format'
import { t } from '../i18n/studies'
import { client } from './client'
import type { components } from './schema'

export type Study = components['schemas']['StudyOut']
export type StudyListItem = components['schemas']['StudyListItemOut'] & {
  my_role: StudyRole | null
}
export type StudyMember = components['schemas']['StudyMemberOut']
export type StudyRole = components['schemas']['StudyRole']
export type StudyKind = components['schemas']['StudyKind']
export type StudyStatusApi = components['schemas']['StudyStatus']
export type Participant = components['schemas']['ParticipantOut']
export type Approval = components['schemas']['ApprovalOut']
export type Adherence = components['schemas']['AdherenceResponse']
export type Timeline = components['schemas']['TimelineResponse']
export type TimelineEntry = components['schemas']['TimelineEntry']
export type Entry = components['schemas']['EntryOut']
export type EntryType = components['schemas']['EntryType']
export type OverviewDay = {
  date: string
  answered: number
  expired: number
  sent_pending: number
  planned: number
  unplanned: number
  free_entries: number
}
export type OverviewActivityEntries = {
  activity_id: string
  title: string
  total: number
  free: number
  late: number
}
export type OverviewAlertKind =
  | 'pending_approval'
  | 'no_entries'
  | 'failed_media'
  | 'unplanned_prompts'
  | 'code_ending'
  | 'invitation_expiring'
export type OverviewAlert = Omit<
  components['schemas']['OverviewAlert'],
  'kind' | 'participant_id' | 'alias' | 'entered_at' | 'last_entry_at'
> & {
  kind: OverviewAlertKind
  participant_id?: string | null
  alias?: string | null
  entered_at?: string | null
  last_entry_at?: string | null
  entry_id?: string | null
  activity_title?: string | null
  count?: number | null
  code_name?: string | null
  ends_at?: string | null
  waiting_count?: number | null
}
export type StudyOverview = Omit<
  components['schemas']['StudyOverviewOut'],
  'alerts' | 'days' | 'entries_by_type' | 'entries_by_activity' | 'late_total'
> & {
  days: OverviewDay[]
  entries_by_type: Partial<Record<EntryType, number>>
  entries_by_activity: OverviewActivityEntries[]
  late_total: number
  alerts: OverviewAlert[]
}
export type StudyPlan = components['schemas']['StudyPlanOut']
export type PlanParticipant = components['schemas']['PlanParticipant']
export type PlanPrompt = components['schemas']['PlanPrompt']
export type StudyQuestion = components['schemas']['app__schemas__studies__StudyQuestionOut']
export type QuestionKind = components['schemas']['QuestionKind']
export type StudyConsent = components['schemas']['StudyConsentOut']
export type StudyUpdate = components['schemas']['StudyUpdate']
export type PromptStatus = components['schemas']['PromptStatus']
export type UnplannedReason = components['schemas']['UnplannedReason']

export type StudyStatus = 'ongoing' | 'draft' | 'finished'

export type StudyMetricKind =
  | 'participants'
  | 'entries'
  | 'adherence'
  | 'adherenceFinal'
  | 'adherenceDraft'

export type StudyMetric = {
  kind: StudyMetricKind
  value: string
  note: string
}

export type StudySummary = {
  id: string
  title: string
  description: string
  kind: StudyKind
  status: StudyStatus
  phase: StudyPhase
  role: StudyRole | null
  period: string
  schedule: string
  metrics: StudyMetric[]
}

export type EntryKind = 'photo' | 'text' | 'audio' | 'video'

export type FeedItem = {
  alias: string
  type: string
  activity: string
  recorded: string
  received: string
  delay: string
  late: boolean
  kind: EntryKind
  sky?: string
  ground?: string
  tree?: string
}

type ErrorEnvelope = { error?: { code?: string; message?: string } }

// Typed API error for study endpoints.
export class StudiesApiError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, status: number, message: string) {
    super(message)
    this.name = 'StudiesApiError'
    this.code = code
    this.status = status
  }
}

// Convert an openapi-fetch error into StudiesApiError.
function toApiError(error: unknown, response: Response): StudiesApiError {
  const body = error as ErrorEnvelope | undefined
  return new StudiesApiError(
    body?.error?.code ?? `http_${response.status}`,
    response.status,
    body?.error?.message ?? response.statusText,
  )
}

const startMissingLabels = {
  activity: 'start.missing.activity',
  consent_text: 'start.missing.consent_text',
  dates: 'start.missing.dates',
} as const

export type StartMissingToken = keyof typeof startMissingLabels

// Parse the stable comma-separated tokens after "missing:" in a 409 study_not_ready response.
// Examples:
// parseStartMissing('The study is not ready to start; missing: activity, dates') -> ['activity', 'dates']
// parseStartMissing('missing: consent_text') -> ['consent_text']
// parseStartMissing('unexpected error') -> []
export function parseStartMissing(message: string): StartMissingToken[] {
  const match = /missing:\s*(.+)$/i.exec(message)
  if (!match) {
    return []
  }
  return match[1]
    .split(',')
    .map((token) => token.trim())
    .filter((token): token is StartMissingToken => token in startMissingLabels)
}

// Format the missing start prerequisites as a Portuguese list ("A, B e C").
export function formatStartMissingList(tokens: readonly StartMissingToken[]): string {
  const labels = tokens.map((token) => t(startMissingLabels[token]))
  if (labels.length <= 1) {
    return labels[0] ?? ''
  }
  return `${labels.slice(0, -1).join(', ')} e ${labels[labels.length - 1]}`
}

// Map study API error codes to localized pt-PT messages.
export function studiesErrorMessage(error: unknown): string {
  if (!(error instanceof StudiesApiError)) {
    return t('error.network')
  }

  switch (error.code) {
    case 'study_not_found':
      return t('error.study_not_found')
    case 'forbidden':
      return t('error.forbidden')
    case 'study_closed':
      return t('error.study_closed')
    case 'invalid_status_transition':
      return t('error.invalid_status_transition')
    case 'study_not_ready': {
      const missing = parseStartMissing(error.message)
      if (missing.length === 0) {
        return t('error.study_not_ready')
      }
      return t('error.study_not_ready_detail', { missing: formatStartMissingList(missing) })
    }
    case 'user_not_found':
      return t('error.user_not_found')
    case 'not_a_researcher':
      return t('error.not_a_researcher')
    case 'already_a_member':
      return t('error.already_a_member')
    case 'last_principal_investigator':
      return t('error.last_principal_investigator')
    case 'invalid_question':
      return t('error.invalid_question')
    case 'validation_error':
      return t('error.validation')
    case 'not_authenticated':
      return t('error.not_authenticated')
    default:
      return t('error.generic')
  }
}

// Map backend status enum ('draft'|'running'|'closed') to UI status keys.
export function statusFromApi(status: StudyStatusApi): StudyStatus {
  if (status === 'running') {
    return 'ongoing'
  }
  if (status === 'closed') {
    return 'finished'
  }
  return 'draft'
}

const styleLabels = {
  fixed: 'new.style.fixed.name',
  balanced: 'new.style.balanced.name',
  varied: 'new.style.varied.name',
} as const

// Return the localized name for a study's scheduling style.
export function styleLabel(style: Study['schedule_style']): string {
  return t(styleLabels[style])
}

// Format a YYYY-MM-DD date in pt-PT without year; noon UTC keeps DST shifts from flipping the day.
export function formatDate(iso: string | null): string {
  if (!iso) {
    return t('common.none')
  }
  return new Intl.DateTimeFormat('pt-PT', { day: 'numeric', month: 'short' }).format(
    new Date(`${iso}T12:00:00Z`),
  )
}

// Format a YYYY-MM-DD date in pt-PT including the year.
export function formatFullDate(iso: string): string {
  return new Intl.DateTimeFormat('pt-PT', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(`${iso}T12:00:00Z`))
}

// Whole-day difference between two YYYY-MM-DD strings (86_400_000 ms/day).
function dayDiff(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000,
  )
}

// Shift a YYYY-MM-DD string by N days via noon UTC to sidestep DST boundary jumps.
export function addDays(iso: string, days: number): string {
  const date = new Date(`${iso}T12:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

// en-CA is the sneaky standard trick to get YYYY-MM-DD without building it by hand.
export function dateInTimezone(value: string | Date, timezone: string): string {
  // isto assume que o fuso do estudo é válido para o Intl
  const date = typeof value === 'string' ? new Date(value) : value
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date)
}

// Current YYYY-MM-DD calendar date in the study's IANA timezone.
export function todayInTimezone(timezone: string): string {
  return dateInTimezone(new Date(), timezone)
}

type Clock = { hour: number; minute: number }

// Extract 24-hour {hour, minute} in the study's timezone using formatToParts.
export function clockInTimezone(value: string | Date, timezone: string): Clock {
  const date = typeof value === 'string' ? new Date(value) : value
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(date)
  const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? '0')
  const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? '0')
  return { hour, minute }
}

// Current wall-clock hour/minute in the study's timezone.
export function nowClockInTimezone(timezone: string): Clock {
  return clockInTimezone(new Date(), timezone)
}

// Format an ISO timestamp as "HH:MM" in the study's timezone, or an en-dash when missing.
export function timeLabel(value: string | null, timezone: string): string {
  if (!value) {
    return '–'
  }
  const { hour, minute } = clockInTimezone(value, timezone)
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

// Short weekday + day + month label for timeline/plan day headers.
export function shortDateLabel(value: string, timezone: string): string {
  return new Intl.DateTimeFormat('pt-PT', {
    timeZone: timezone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(new Date(`${value}T12:00:00Z`))
}

// Human-readable date span for a study card (e.g. "6 out a 19 out 2026").
export function studyRange(study: Study): string {
  if (!study.starts_on && !study.ends_on) {
    return t('common.none')
  }
  if (study.starts_on && study.ends_on) {
    return `${formatDate(study.starts_on)} a ${formatFullDate(study.ends_on)}`
  }
  return formatDate(study.starts_on ?? study.ends_on)
}

// Compute inclusive current day index clamped to [0, total] for progress display.
export function studyDay(
  study: Study,
  today: string,
): { day: number; total: number } {
  if (!study.starts_on || !study.ends_on) {
    return { day: 0, total: 0 }
  }
  const total = dayDiff(study.starts_on, study.ends_on) + 1
  const day = Math.min(Math.max(dayDiff(study.starts_on, today) + 1, 0), total)
  return { day, total }
}

// React Query key factory for study resources.
export const studyKeys = {
  all: ['studies'] as const,
  list: () => [...studyKeys.all, 'list'] as const,
  detail: (studyId: string) => [...studyKeys.all, 'detail', studyId] as const,
  members: (studyId: string) => [...studyKeys.all, 'members', studyId] as const,
  participants: (studyId: string) => [...studyKeys.all, 'participants', studyId] as const,
  approvals: (studyId: string) => [...studyKeys.all, 'approvals', studyId] as const,
  timeline: (studyId: string, start: string, end: string) =>
    [...studyKeys.all, 'timeline', studyId, start, end] as const,
  entries: (studyId: string) => [...studyKeys.all, 'entries', studyId] as const,
  overview: (studyId: string) => [...studyKeys.all, 'overview', studyId] as const,
  plan: (studyId: string, date: string) => [...studyKeys.all, 'plan', studyId, date] as const,
  questions: (studyId: string) => [...studyKeys.all, 'questions', studyId] as const,
  consent: (studyId: string) => [...studyKeys.all, 'consent', studyId] as const,
}

// Fetch a single study record.
async function fetchStudy(studyId: string): Promise<Study> {
  const { data, error, response } = await client.GET('/studies/{study_id}', {
    params: { path: { study_id: studyId } },
  })
  if (data) {
    return data
  }
  throw toApiError(error, response)
}

// Fetch study team members.
async function fetchMembers(studyId: string): Promise<StudyMember[]> {
  const { data, error, response } = await client.GET('/studies/{study_id}/members', {
    params: { path: { study_id: studyId } },
  })
  if (data) {
    return data
  }
  throw toApiError(error, response)
}

// Fetch study participants.
async function fetchParticipants(studyId: string): Promise<Participant[]> {
  const { data, error, response } = await client.GET('/studies/{study_id}/participants', {
    params: { path: { study_id: studyId } },
  })
  if (data) {
    return data
  }
  throw toApiError(error, response)
}

// Fetch pending approvals for a study.
async function fetchApprovals(studyId: string): Promise<Approval[]> {
  const { data, error, response } = await client.GET('/studies/{study_id}/approvals', {
    params: { path: { study_id: studyId } },
  })
  if (data) {
    return data
  }
  throw toApiError(error, response)
}

// Fetch day-resolution timeline data over [start, end].
async function fetchTimeline(studyId: string, start: string, end: string): Promise<Timeline> {
  const { data, error, response } = await client.GET('/studies/{study_id}/timeline', {
    params: {
      path: { study_id: studyId },
      query: { start, end, zoom: 'day' },
    },
  })
  if (data) {
    return data
  }
  throw toApiError(error, response)
}

// List studies accessible to the signed-in user.
export function useStudies(enabled = true) {
  return useQuery({
    queryKey: studyKeys.list(),
    enabled,
    queryFn: async () => {
      const { data, error, response } = await client.GET('/studies')
      if (data) {
        return data as StudyListItem[]
      }
      throw toApiError(error, response)
    },
  })
}

// Adapt a StudyListItem into the summary card model expected by StudiesListPage.
export function useStudyCard(study: StudyListItem): StudySummary {
  const { user } = useAuth()
  const role: StudyRole | null =
    user?.role === 'admin' ? 'principal_investigator' : (study.my_role ?? null)
  const status = statusFromApi(study.status)
  const phase = studyPhase(study, todayInTimezone(study.timezone))
  const studyDays =
    study.starts_on && study.ends_on
      ? dayDiff(study.starts_on, study.ends_on) + 1
      : 0

  // Show today's adherence only while the study is actively running; overdue and closed
  // studies display the overall study adherence instead of zeroed-out "today" numbers.
  let adherenceMetric: StudyMetric
  if (phase === 'draft' || phase === 'upcoming') {
    adherenceMetric = {
      kind: 'adherenceDraft',
      value: '–',
      note: t('list.metric.adherenceNotStarted'),
    }
  } else if (phase === 'closed' || phase === 'overdue') {
    const adherence = study.adherence_study
    adherenceMetric = {
      kind: 'adherenceFinal',
      value: adherence.out > 0 ? `${Math.round(adherence.percentage)} %` : '–',
      note:
        studyDays > 0
          ? t('list.metric.adherenceFinalNote', { days: studyDays })
          : t('list.metric.adherenceNote', {
              answered: adherence.answered,
              out: adherence.out,
            }),
    }
  } else {
    const adherence = study.adherence_today
    adherenceMetric = {
      kind: 'adherence',
      value: adherence.out > 0 ? `${Math.round(adherence.percentage)} %` : '–',
      note: t('list.metric.adherenceNote', {
        answered: adherence.answered,
        out: adherence.out,
      }),
    }
  }

  return {
    id: study.id,
    title: study.title,
    description: study.description ?? t('list.noDescription'),
    kind: study.kind,
    status,
    phase,
    role,
    period: studyRange(study),
    schedule:
      study.kind === 'team'
        ? t('list.kind.teamMeta')
        : t('list.schedule', {
            style: styleLabel(study.schedule_style),
            max: study.max_prompts_per_day,
          }),
    metrics:
      study.kind === 'team'
        ? []
        : [
            {
              kind: 'participants',
              value: String(study.participant_count),
              note: '',
            },
            {
              kind: 'entries',
              value: String(study.entry_count),
              note: '',
            },
            adherenceMetric,
          ],
  }
}

// Query hook for a single study.
export function useStudy(studyId: string | undefined) {
  return useQuery({
    queryKey: studyKeys.detail(studyId ?? ''),
    queryFn: () => fetchStudy(studyId as string),
    enabled: Boolean(studyId),
  })
}

// Query hook for a study's team members.
export function useStudyMembers(studyId: string | undefined) {
  return useQuery({
    queryKey: studyKeys.members(studyId ?? ''),
    queryFn: () => fetchMembers(studyId as string),
    enabled: Boolean(studyId),
  })
}

// Query hook for a study's participants.
export function useParticipants(studyId: string | undefined) {
  return useQuery({
    queryKey: studyKeys.participants(studyId ?? ''),
    queryFn: () => fetchParticipants(studyId as string),
    enabled: Boolean(studyId),
  })
}

// Query hook for pending approvals.
export function useApprovals(studyId: string | undefined) {
  return useQuery({
    queryKey: studyKeys.approvals(studyId ?? ''),
    queryFn: () => fetchApprovals(studyId as string),
    enabled: Boolean(studyId),
  })
}

// Default to a 90-day lookback window when a study doesn't have starts_on set yet.
function timelineRange(study: Study | undefined): { start: string; end: string } {
  const end = new Date()
  const start = study?.starts_on
    ? new Date(`${study.starts_on}T00:00:00Z`)
    : new Date(end.getTime() - 90 * 86_400_000)
  return { start: start.toISOString(), end: end.toISOString() }
}

// Query hook for a study's day-level timeline.
export function useTimeline(studyId: string | undefined, study: Study | undefined) {
  const { start, end } = timelineRange(study)
  return useQuery({
    queryKey: studyKeys.timeline(studyId ?? '', start, end),
    queryFn: () => fetchTimeline(studyId as string, start, end),
    enabled: Boolean(studyId && study),
  })
}

export type StudyAccess = {
  role: StudyRole | null
  isAdmin: boolean
  isMember: boolean
  canDesign: boolean
  canManage: boolean
  isLoading: boolean
  error: unknown
}

// Derive role-based capabilities; portal admins inherit PI view permissions here.
export function useStudyRole(studyId: string | undefined): StudyAccess {
  const { user } = useAuth()
  const members = useStudyMembers(studyId)
  const isAdmin = user?.role === 'admin'
  const member = members.data?.find((item) => item.user_id === user?.id)
  const role = isAdmin ? 'principal_investigator' : (member?.role ?? null)
  const isMember = isAdmin || Boolean(member)

  return {
    role,
    isAdmin,
    isMember,
    canDesign: role === 'principal_investigator' || role === 'co_investigator',
    canManage: role === 'principal_investigator',
    isLoading: members.isLoading,
    error: members.error,
  }
}

// Fetch aggregated KPIs, daily adherence, and alerts for StudyOverviewPage.
export function useStudyOverview(studyId: string | undefined) {
  return useQuery({
    queryKey: studyKeys.overview(studyId ?? ''),
    queryFn: async (): Promise<StudyOverview> => {
      if (!studyId) {
        throw new StudiesApiError('study_missing', 0, 'The study is missing.')
      }
      const { data, error, response } = await client.GET('/studies/{study_id}/overview', {
        params: { path: { study_id: studyId } },
      })
      if (data) {
        return data as StudyOverview
      }
      throw toApiError(error, response)
    },
    enabled: Boolean(studyId),
  })
}

// Fetch the scheduler plan for one study day; keeps previous day rendered while switching dates.
export function useStudyPlan(studyId: string | undefined, date: string | undefined) {
  return useQuery({
    queryKey: studyKeys.plan(studyId ?? '', date ?? ''),
    queryFn: async (): Promise<StudyPlan> => {
      if (!studyId || !date) {
        throw new StudiesApiError('study_missing', 0, 'The study or date is missing.')
      }
      const { data, error, response } = await client.GET('/studies/{study_id}/plan', {
        params: { path: { study_id: studyId }, query: { date } },
      })
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
    enabled: Boolean(studyId && date),
    placeholderData: (previous) => previous,
  })
}

// Fetch custom onboarding questions configured for the study.
export function useStudyQuestions(studyId: string | undefined) {
  return useQuery({
    queryKey: studyKeys.questions(studyId ?? ''),
    queryFn: async (): Promise<StudyQuestion[]> => {
      if (!studyId) {
        throw new StudiesApiError('study_missing', 0, 'The study is missing.')
      }
      const { data, error, response } = await client.GET('/studies/{study_id}/questions', {
        params: { path: { study_id: studyId } },
      })
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
    enabled: Boolean(studyId),
  })
}

// Fetch the study's informed consent text and acceptance count.
export function useStudyConsent(studyId: string | undefined) {
  return useQuery({
    queryKey: studyKeys.consent(studyId ?? ''),
    queryFn: async (): Promise<StudyConsent> => {
      if (!studyId) {
        throw new StudiesApiError('study_missing', 0, 'The study is missing.')
      }
      const { data, error, response } = await client.GET('/studies/{study_id}/consent', {
        params: { path: { study_id: studyId } },
      })
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
    enabled: Boolean(studyId),
  })
}

// Create a new draft study and refresh the study list.
export function useCreateStudy() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (body: components['schemas']['StudyCreate']) => {
      const { data, error, response } = await client.POST('/studies', { body })
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: studyKeys.list() })
    },
  })
}

// Transition a draft study to running and refresh detail, list, and overview caches.
export function useStartStudy(studyId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async () => {
      const { data, error, response } = await client.POST('/studies/{study_id}/start', {
        params: { path: { study_id: studyId } },
      })
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: studyKeys.detail(studyId) })
      void queryClient.invalidateQueries({ queryKey: studyKeys.list() })
      void queryClient.invalidateQueries({ queryKey: studyKeys.overview(studyId) })
    },
  })
}

// Close a running study (irreversible) and refresh detail, list, and overview caches.
export function useCloseStudy(studyId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async () => {
      const { data, error, response } = await client.POST('/studies/{study_id}/close', {
        params: { path: { study_id: studyId } },
      })
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: studyKeys.detail(studyId) })
      void queryClient.invalidateQueries({ queryKey: studyKeys.list() })
      void queryClient.invalidateQueries({ queryKey: studyKeys.overview(studyId) })
    },
  })
}

// Update study settings or consent text and invalidate dependent caches.
export function useUpdateStudy(studyId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (body: StudyUpdate) => {
      const { data, error, response } = await client.PATCH('/studies/{study_id}', {
        params: { path: { study_id: studyId } },
        body,
      })
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: studyKeys.detail(studyId) })
      void queryClient.invalidateQueries({ queryKey: studyKeys.list() })
      void queryClient.invalidateQueries({ queryKey: studyKeys.consent(studyId) })
      void queryClient.invalidateQueries({ queryKey: studyKeys.overview(studyId) })
    },
  })
}

// Add a new onboarding question to the study.
export function useCreateQuestion(studyId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (body: components['schemas']['StudyQuestionCreate']) => {
      const { data, error, response } = await client.POST('/studies/{study_id}/questions', {
        params: { path: { study_id: studyId } },
        body,
      })
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: studyKeys.questions(studyId) })
    },
  })
}

// Edit an existing onboarding question.
export function useUpdateQuestion(studyId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({
      questionId,
      body,
    }: {
      questionId: string
      body: components['schemas']['StudyQuestionUpdate']
    }) => {
      const { data, error, response } = await client.PATCH(
        '/studies/{study_id}/questions/{question_id}',
        { params: { path: { study_id: studyId, question_id: questionId } }, body },
      )
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: studyKeys.questions(studyId) })
    },
  })
}

// Delete an onboarding question.
export function useDeleteQuestion(studyId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (questionId: string) => {
      const { error, response } = await client.DELETE(
        '/studies/{study_id}/questions/{question_id}',
        { params: { path: { study_id: studyId, question_id: questionId } } },
      )
      if (!response.ok) {
        throw toApiError(error, response)
      }
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: studyKeys.questions(studyId) })
    },
  })
}

// Persist a new ordering of onboarding question IDs.
export function useReorderQuestions(studyId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (questionIds: string[]) => {
      const { data, error, response } = await client.PUT(
        '/studies/{study_id}/questions/order',
        {
          params: { path: { study_id: studyId } },
          body: { question_ids: questionIds },
        },
      )
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: studyKeys.questions(studyId) })
    },
  })
}

// Invite/add a researcher to the study team.
export function useAddStudyMember(studyId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (body: components['schemas']['StudyMemberCreate']) => {
      const { data, error, response } = await client.POST('/studies/{study_id}/members', {
        params: { path: { study_id: studyId } },
        body,
      })
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: studyKeys.members(studyId) })
    },
  })
}

// Change a study team member's role.
export function useChangeStudyMemberRole(studyId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ userId, role }: { userId: string; role: StudyRole }) => {
      const { data, error, response } = await client.PATCH(
        '/studies/{study_id}/members/{user_id}',
        { params: { path: { study_id: studyId, user_id: userId } }, body: { role } },
      )
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: studyKeys.members(studyId) })
    },
  })
}

// Remove a researcher from the study team.
export function useRemoveStudyMember(studyId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (userId: string) => {
      const { error, response } = await client.DELETE(
        '/studies/{study_id}/members/{user_id}',
        { params: { path: { study_id: studyId, user_id: userId } } },
      )
      if (!response.ok) {
        throw toApiError(error, response)
      }
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: studyKeys.members(studyId) })
    },
  })
}
