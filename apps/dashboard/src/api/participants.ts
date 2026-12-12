// Participants, invite codes, volunteer pool recruitment, and adherence matrix helpers.
// Used across the participants pages, modals, and adherence widgets.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../auth/useAuth'
import { t, type ParticipantsKey } from '../i18n/participants'
import { client } from './client'
import type { components } from './schema'

export type ParticipantOut = components['schemas']['ParticipantOut']
export type ParticipantStatus = components['schemas']['ParticipantStatus']
export type ParticipantCreate = components['schemas']['ParticipantCreate']
export type ParticipantAddedOut = components['schemas']['ParticipantAddedOut']
export type PersonalInviteCodeOut = components['schemas']['PersonalInviteCodeOut']
export type ParticipantIdentityOut = components['schemas']['ParticipantIdentityOut']
export type ApprovalOut = components['schemas']['ApprovalOut']
export type AdherenceResponse = components['schemas']['AdherenceResponse']
export type AdherenceDay = components['schemas']['AdherenceDay']
export type AdherenceCell = components['schemas']['AdherenceCell']
export type StudyCodeOut = components['schemas']['StudyCodeOut']
export type StudyCodeCreate = components['schemas']['StudyCodeCreate']
export type StudyCodeUpdate = components['schemas']['StudyCodeUpdate']
export type StudyOut = components['schemas']['StudyOut']
export type StudyMemberOut = components['schemas']['StudyMemberOut']
export type StudyRole = components['schemas']['StudyRole']

// Typed API error for participant and recruitment endpoints.
export class ParticipantsApiError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, status: number, message: string) {
    super(message)
    this.name = 'ParticipantsApiError'
    this.code = code
    this.status = status
  }
}

type ErrorEnvelope = { error?: { code?: string; message?: string } }

// Unwrap openapi-fetch response or throw ParticipantsApiError with backend code.
async function unwrap<T>(result: {
  data?: T
  error?: unknown
  response: Response
}): Promise<T> {
  if (result.data !== undefined) {
    return result.data
  }
  const body = result.error as ErrorEnvelope | undefined
  throw new ParticipantsApiError(
    body?.error?.code ?? `http_${result.response.status}`,
    result.response.status,
    body?.error?.message ?? result.response.statusText,
  )
}

export const participantsKeys = {
  root: ['participants'] as const,
  list: (studyId: string) => ['participants', 'list', studyId] as const,
  detail: (studyId: string, participantId: string) =>
    ['participants', 'detail', studyId, participantId] as const,
  adherence: (studyId: string, participantId: string) =>
    ['participants', 'adherence', studyId, participantId] as const,
  identity: (studyId: string, participantId: string) =>
    ['participants', 'identity', studyId, participantId] as const,
  approvals: (studyId: string) => ['participants', 'approvals', studyId] as const,
  codes: (studyId: string) => ['participants', 'codes', studyId] as const,
  study: (studyId: string) => ['participants', 'study', studyId] as const,
  members: (studyId: string) => ['participants', 'members', studyId] as const,
  poolCount: (studyId: string, criteria: PoolCriteria) =>
    ['participants', 'pool-count', studyId, criteria] as const,
}

// Fetch all participants in a study.
export async function listParticipants(studyId: string): Promise<ParticipantOut[]> {
  return unwrap(
    await client.GET('/studies/{study_id}/participants', {
      params: { path: { study_id: studyId } },
    }),
  )
}

// Fetch a single participant record.
export async function getParticipant(
  studyId: string,
  participantId: string,
): Promise<ParticipantOut> {
  return unwrap(
    await client.GET('/studies/{study_id}/participants/{participant_id}', {
      params: { path: { study_id: studyId, participant_id: participantId } },
    }),
  )
}

// List participants waiting for researcher approval on an open study code.
export async function listApprovals(studyId: string): Promise<ApprovalOut[]> {
  return unwrap(
    await client.GET('/studies/{study_id}/approvals', {
      params: { path: { study_id: studyId } },
    }),
  )
}

// Fetch day-by-day prompt adherence and free entry counts for one participant.
export async function getAdherence(
  studyId: string,
  participantId: string,
): Promise<AdherenceResponse> {
  return unwrap(
    await client.GET('/studies/{study_id}/participants/{participant_id}/adherence', {
      params: { path: { study_id: studyId, participant_id: participantId } },
    }),
  )
}

// Audited read of a participant's real name/contact (restricted to PI and admins).
export async function getParticipantIdentity(
  studyId: string,
  participantId: string,
): Promise<ParticipantIdentityOut> {
  return unwrap(
    await client.GET('/studies/{study_id}/participants/{participant_id}/identity', {
      params: { path: { study_id: studyId, participant_id: participantId } },
    }),
  )
}

// List study-wide QR/poster invite codes.
export async function listStudyCodes(studyId: string): Promise<StudyCodeOut[]> {
  return unwrap(
    await client.GET('/studies/{study_id}/invite-codes', {
      params: { path: { study_id: studyId } },
    }),
  )
}

// Fetch parent study details.
export async function getStudy(studyId: string): Promise<StudyOut> {
  return unwrap(
    await client.GET('/studies/{study_id}', {
      params: { path: { study_id: studyId } },
    }),
  )
}

// Fetch study team members for role checks.
export async function listStudyMembers(studyId: string): Promise<StudyMemberOut[]> {
  return unwrap(
    await client.GET('/studies/{study_id}/members', {
      params: { path: { study_id: studyId } },
    }),
  )
}

// Enrol a participant directly and generate their personal invite code.
export async function addParticipant(
  studyId: string,
  payload: ParticipantCreate,
): Promise<ParticipantAddedOut> {
  return unwrap(
    await client.POST('/studies/{study_id}/participants', {
      params: { path: { study_id: studyId } },
      body: payload,
    }),
  )
}

// Re-issue a single-use personal invite code (invalidating any previous unused code).
export async function issuePersonalCode(
  studyId: string,
  participantId: string,
): Promise<PersonalInviteCodeOut> {
  return unwrap(
    await client.POST('/studies/{study_id}/participants/{participant_id}/invite-code', {
      params: { path: { study_id: studyId, participant_id: participantId } },
    }),
  )
}

// Remove an active participant from the study (stops future prompts).
export async function removeParticipant(
  studyId: string,
  participantId: string,
): Promise<void> {
  const result = await client.POST('/studies/{study_id}/participants/{participant_id}/remove', {
    params: { path: { study_id: studyId, participant_id: participantId } },
  })
  if (result.response.ok) {
    return
  }
  const body = result.error as ErrorEnvelope | undefined
  throw new ParticipantsApiError(
    body?.error?.code ?? `http_${result.response.status}`,
    result.response.status,
    body?.error?.message ?? result.response.statusText,
  )
}

// Approve a pending self-enrolled participant into the study.
export async function approveEntry(
  studyId: string,
  participantId: string,
): Promise<ParticipantOut> {
  return unwrap(
    await client.POST('/studies/{study_id}/approvals/{participant_id}/approve', {
      params: { path: { study_id: studyId, participant_id: participantId } },
    }),
  )
}

// Decline a pending self-enrolled participant.
export async function declineEntry(
  studyId: string,
  participantId: string,
): Promise<ParticipantOut> {
  return unwrap(
    await client.POST('/studies/{study_id}/approvals/{participant_id}/decline', {
      params: { path: { study_id: studyId, participant_id: participantId } },
    }),
  )
}

// Create a new study-wide invite code (poster/link recruitment).
export async function createStudyCode(
  studyId: string,
  payload: StudyCodeCreate,
): Promise<StudyCodeOut> {
  return unwrap(
    await client.POST('/studies/{study_id}/invite-codes', {
      params: { path: { study_id: studyId } },
      body: payload,
    }),
  )
}

// Update limits, dates, or active flag on an existing study invite code.
export async function updateStudyCode(
  studyId: string,
  codeId: string,
  payload: StudyCodeUpdate,
): Promise<StudyCodeOut> {
  return unwrap(
    await client.PATCH('/studies/{study_id}/invite-codes/{code_id}', {
      params: { path: { study_id: studyId, code_id: codeId } },
      body: payload,
    }),
  )
}

// Rotate the random token of a study invite code while keeping its settings.
export async function regenerateStudyCode(
  studyId: string,
  codeId: string,
): Promise<StudyCodeOut> {
  return unwrap(
    await client.POST('/studies/{study_id}/invite-codes/{code_id}/regenerate', {
      params: { path: { study_id: studyId, code_id: codeId } },
    }),
  )
}

// Query hook for a study's participants.
export function useParticipants(studyId: string) {
  return useQuery({
    queryKey: participantsKeys.list(studyId),
    queryFn: () => listParticipants(studyId),
    enabled: Boolean(studyId),
  })
}

// Query hook for a single participant.
export function useParticipant(studyId: string, participantId: string) {
  return useQuery({
    queryKey: participantsKeys.detail(studyId, participantId),
    queryFn: () => getParticipant(studyId, participantId),
    enabled: Boolean(studyId && participantId),
  })
}

// Query hook for participant adherence; retry disabled since 404 is valid for declined/erased rows.
export function useAdherence(studyId: string, participantId: string, enabled = true) {
  return useQuery({
    queryKey: participantsKeys.adherence(studyId, participantId),
    queryFn: () => getAdherence(studyId, participantId),
    enabled: Boolean(studyId && participantId && enabled),
    retry: false,
  })
}

// Query hook for pending invite-code approvals.
export function useApprovals(studyId: string) {
  return useQuery({
    queryKey: participantsKeys.approvals(studyId),
    queryFn: () => listApprovals(studyId),
    enabled: Boolean(studyId),
  })
}

// Query hook for study invite codes.
export function useStudyCodes(studyId: string) {
  return useQuery({
    queryKey: participantsKeys.codes(studyId),
    queryFn: () => listStudyCodes(studyId),
    enabled: Boolean(studyId),
  })
}

// Query hook for study metadata.
export function useStudy(studyId: string) {
  return useQuery({
    queryKey: participantsKeys.study(studyId),
    queryFn: () => getStudy(studyId),
    enabled: Boolean(studyId),
  })
}

// Query hook for study team members.
export function useStudyMembers(studyId: string) {
  return useQuery({
    queryKey: participantsKeys.members(studyId),
    queryFn: () => listStudyMembers(studyId),
    enabled: Boolean(studyId),
  })
}

// Query hook for sensitive participant identity; kept disabled until explicitly revealed.
export function useParticipantIdentity(
  studyId: string,
  participantId: string,
  enabled: boolean,
) {
  return useQuery({
    queryKey: participantsKeys.identity(studyId, participantId),
    queryFn: () => getParticipantIdentity(studyId, participantId),
    enabled: Boolean(studyId && participantId && enabled),
    retry: false,
  })
}

/** Only the principal investigator and administrators may read an identity. */
export function useCanReadIdentity(studyId: string): boolean {
  const { user } = useAuth()
  const members = useStudyMembers(studyId)
  if (user?.role === 'admin') {
    return true
  }
  return members.data?.some(
    (member) =>
      member.user_id === user?.id && member.role === 'principal_investigator',
  ) ?? false
}

// Invalidate both the participant table and pending approvals queue after status changes.
function useInvalidateParticipants(studyId: string) {
  const queryClient = useQueryClient()
  return () => {
    void queryClient.invalidateQueries({ queryKey: participantsKeys.list(studyId) })
    void queryClient.invalidateQueries({ queryKey: participantsKeys.approvals(studyId) })
  }
}

// Mutation hook to add a participant and refresh the list.
export function useAddParticipant(studyId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (payload: ParticipantCreate) => addParticipant(studyId, payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: participantsKeys.list(studyId) })
    },
  })
}

// Mutation hook to issue a fresh personal code and refresh participant + adherence views.
export function useIssuePersonalCode(studyId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (participantId: string) => issuePersonalCode(studyId, participantId),
    onSuccess: (_data, participantId) => {
      void queryClient.invalidateQueries({ queryKey: participantsKeys.list(studyId) })
      void queryClient.invalidateQueries({
        queryKey: participantsKeys.detail(studyId, participantId),
      })
      void queryClient.invalidateQueries({
        queryKey: participantsKeys.adherence(studyId, participantId),
      })
    },
  })
}

// Mutation hook to remove a participant from the study.
export function useRemoveParticipant(studyId: string) {
  const invalidate = useInvalidateParticipants(studyId)
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (participantId: string) => removeParticipant(studyId, participantId),
    onSuccess: (_data, participantId) => {
      invalidate()
      void queryClient.invalidateQueries({
        queryKey: participantsKeys.detail(studyId, participantId),
      })
      void queryClient.invalidateQueries({
        queryKey: participantsKeys.adherence(studyId, participantId),
      })
    },
  })
}

// Mutation hook to approve a pending join request and refresh invite code counters.
export function useApproveEntry(studyId: string) {
  const invalidate = useInvalidateParticipants(studyId)
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (participantId: string) => approveEntry(studyId, participantId),
    onSuccess: () => {
      invalidate()
      void queryClient.invalidateQueries({ queryKey: participantsKeys.codes(studyId) })
    },
  })
}

// Mutation hook to decline a pending join request.
export function useDeclineEntry(studyId: string) {
  const invalidate = useInvalidateParticipants(studyId)
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (participantId: string) => declineEntry(studyId, participantId),
    onSuccess: () => {
      invalidate()
      void queryClient.invalidateQueries({ queryKey: participantsKeys.codes(studyId) })
    },
  })
}

// Mutation hook to create a study invite code.
export function useCreateStudyCode(studyId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (payload: StudyCodeCreate) => createStudyCode(studyId, payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: participantsKeys.codes(studyId) })
    },
  })
}

// Mutation hook to update a study invite code.
export function useUpdateStudyCode(studyId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ codeId, payload }: { codeId: string; payload: StudyCodeUpdate }) =>
      updateStudyCode(studyId, codeId, payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: participantsKeys.codes(studyId) })
    },
  })
}

// Mutation hook to regenerate a study invite code string.
export function useRegenerateStudyCode(studyId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (codeId: string) => regenerateStudyCode(studyId, codeId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: participantsKeys.codes(studyId) })
    },
  })
}

export type PoolCriteria = components['schemas']['PoolCriteria']

// True when at least one volunteer-pool filter is non-empty (prevents querying the whole pool).
// Examples:
// - {} -> false
// - { concelho: null, occupation: null, age_band: null } -> false
// - { concelho: 'Lisboa', occupation: null } -> true
export function hasPoolCriteria(criteria: PoolCriteria): boolean {
  return Boolean(
    criteria.concelho ||
      criteria.occupation ||
      criteria.age_band ||
      criteria.gender ||
      criteria.usual_transport ||
      criteria.language ||
      criteria.freguesia,
  )
}

// Fetch the count of matching volunteers (backend enforces minimum bucket size for privacy).
export function usePoolCount(studyId: string, criteria: PoolCriteria, enabled = true) {
  return useQuery({
    queryKey: participantsKeys.poolCount(studyId, criteria),
    queryFn: async () =>
      unwrap(
        await client.POST('/studies/{study_id}/pool/count', {
          params: { path: { study_id: studyId } },
          body: criteria,
        }),
      ),
    enabled: Boolean(studyId) && enabled && hasPoolCriteria(criteria),
    // Never retry 4xx (for example 409 study_closed); transient 5xx/network errors can retry.
    retry: (failureCount, error) => {
      if (error instanceof ParticipantsApiError && error.status >= 400 && error.status < 500) {
        return false
      }
      return failureCount < 3
    },
  })
}

// Send study invitations to all pool volunteers matching the chosen criteria.
export function useSendPoolInvitations(studyId: string) {
  return useMutation({
    mutationFn: async (criteria: PoolCriteria) =>
      unwrap(
        await client.POST('/studies/{study_id}/pool/invitations', {
          params: { path: { study_id: studyId } },
          body: criteria,
        }),
      ),
  })
}

// ---------------------------------------------------------------------------------------------
// View helpers.

export type PillTone = 'ok' | 'wa' | 'ne' | 'da' | 'pr'
export type InviteState = 'invite_unused' | 'invite_expired'
export type DisplayState = ParticipantStatus | InviteState
export type FilterKey = 'all' | DisplayState

// UI metadata (i18n label + pill colour) for each derived participant display state.
export const participantStatusMeta: Record<
  DisplayState,
  { labelKey: ParticipantsKey; pill: PillTone }
> = {
  active: { labelKey: 'status.active', pill: 'ok' },
  invite_unused: { labelKey: 'status.inviteUnused', pill: 'wa' },
  invite_expired: { labelKey: 'status.inviteExpired', pill: 'ne' },
  pending_approval: { labelKey: 'status.pendingApproval', pill: 'wa' },
  declined: { labelKey: 'status.declined', pill: 'ne' },
  withdrawn: { labelKey: 'status.withdrawn', pill: 'ne' },
  removed: { labelKey: 'status.removed', pill: 'ne' },
  erasure_scheduled: { labelKey: 'status.deleting', pill: 'ne' },
}

/** The state a researcher sees: an invitation not yet accepted replaces "active". */
export function participantDisplayState(
  participant: Pick<ParticipantOut, 'status' | 'invite_state'>,
): DisplayState {
  if (participant.status === 'active' && participant.invite_state === 'unused') {
    return 'invite_unused'
  }
  if (participant.status === 'active' && participant.invite_state === 'expired') {
    return 'invite_expired'
  }
  return participant.status
}

// Filter chips shown above the participants table ("all" plus every display state).
export const participantFilters: { key: FilterKey; labelKey: ParticipantsKey }[] = [
  { key: 'all', labelKey: 'list.filterAll' },
  ...(Object.keys(participantStatusMeta) as DisplayState[]).map((key) => ({
    key,
    labelKey: participantStatusMeta[key].labelKey,
  })),
]

// Count how many participants match a given filter tab.
export function participantFilterCount(
  participants: ParticipantOut[],
  key: FilterKey,
): number {
  return key === 'all'
    ? participants.length
    : participants.filter((participant) => participantDisplayState(participant) === key).length
}

/**
 * A participant may exist before an alias is assigned (for example a pending entry).
 * The raw id is an implementation detail, so the state supplies the label instead.
 */
export function participantLabel(
  participant: Pick<ParticipantOut, 'alias' | 'status'>,
): string {
  if (participant.alias) {
    return participant.alias
  }
  return participant.status === 'pending_approval'
    ? t('label.pendingAlias')
    : t('label.awaitingAlias')
}

// Filter participants by alias (case-insensitive substring match).
export function searchParticipants(
  participants: ParticipantOut[],
  query: string,
): ParticipantOut[] {
  const term = query.trim().toLowerCase()
  if (!term) {
    return participants
  }
  return participants.filter((participant) =>
    participantLabel(participant).toLowerCase().includes(term),
  )
}

// Map how the participant joined the study to its i18n label key.
export function entryRouteKey(route: string | null): ParticipantsKey {
  if (route === 'personal_code') return 'entry.personalCode'
  if (route === 'study_code') return 'entry.studyCode'
  if (route === 'pool') return 'entry.pool'
  return 'entry.none'
}

export type MatrixState = 'answered' | 'expired' | 'pending' | 'notSent'

const promptState: Record<string, MatrixState> = {
  answered: 'answered',
  expired: 'expired',
  sent: 'pending',
  planned: 'notSent',
  unplanned: 'notSent',
}

export interface AdherenceGap {
  days: number
  last: string | null
  sentToday: number
}

export interface AdherenceView {
  slots: number[]
  days: string[]
  matrix: MatrixState[][]
  free: (number | null)[]
  freeCount: number
  totals: { answered: number; sent: number; percent: number }
  counts: { answered: number; expired: number; pending: number }
  gap: AdherenceGap | null
}

// Check if a participant recorded at least one answered prompt or free entry on that day.
function dayHasEntry(day: AdherenceDay): boolean {
  if (day.free_entries > 0) {
    return true
  }
  return (day.cells ?? []).some(
    (cell) =>
      cell.state === 'answered' ||
      (cell.prompts ?? []).some((prompt) => prompt.status === 'answered'),
  )
}

// True if the day has any scheduled/sent activity or free entries (distinguishes active days from gaps before start).
function dayHasData(day: AdherenceDay): boolean {
  return day.free_entries > 0 || (day.cells ?? []).length > 0
}

// Detect >= 2 consecutive completed days with zero entries so the UI can flag silent dropouts.
// Examples:
// - ('2026-11-13', [10/11(answered, free=0), 11/11(expired, free=0), 12/11(expired, free=0), 13/11(1 sent, free=0)]) -> { days: 2, last: '2026-11-10', sentToday: 1 }
// - ('2026-11-13', [11/11(expired, free=0), 12/11(expired, free=0), 13/11(2 sent, free=0)]) -> { days: 2, last: null, sentToday: 2 }
// - ('2026-11-13', [11/11(expired, free=0), 12/11(expired, free=1), 13/11(1 sent, free=0)]) -> null
export function computeAdherenceGap(
  today: string,
  days: readonly AdherenceDay[],
): AdherenceGap | null {
  const ordered = [...days].sort((a, b) => a.date.localeCompare(b.date))
  const todayDay = ordered.find((day) => day.date === today)
  // An entry recorded today ends any gap immediately so the banner never sits above today's entries.
  if (todayDay && dayHasEntry(todayDay)) {
    return null
  }

  // cuidado com os fusos horários, isto assume YYYY-MM-DD limpo
  // Only days strictly before today are complete; today is still in progress.
  const completeDays = ordered.filter((day) => day.date < today && dayHasData(day))
  if (completeDays.length < 2) {
    return null
  }

// Walk backwards from yesterday until we hit a day with an entry.
  let consecutive = 0
  for (let index = completeDays.length - 1; index >= 0; index -= 1) {
    if (dayHasEntry(completeDays[index])) {
      break
    }
    consecutive += 1
  }
  if (consecutive < 2) {
    return null
  }

  const lastEntryDay = [...completeDays].reverse().find(dayHasEntry)
  return {
    days: consecutive,
    last: lastEntryDay ? lastEntryDay.date : null,
    sentToday: todayDay ? dayStat(todayDay).sent : 0,
  }
}

// Reshape the API adherence payload into a slot-by-day matrix and summary totals for the detail view.
export function buildAdherenceView(
  data: AdherenceResponse,
  today: string,
): AdherenceView {
  // The API groups cells by the activity's occurrence index, so several activities that
  // prompt once a day all share occurrence 0. Each day is really a list of requests, so
  // rows are built from the individual prompts, ordered by their scheduled time.
  const dayPrompts = data.days.map((day) =>
    (day.cells ?? [])
      .flatMap((cell) => cell.prompts ?? [])
      .sort((a, b) => (a.scheduled_at ?? '').localeCompare(b.scheduled_at ?? '')),
  )
  const rowCount = Math.max(1, ...dayPrompts.map((prompts) => prompts.length))
  const slots = Array.from({ length: rowCount }, (_, index) => index + 1)
  const matrix = slots.map((_, row) =>
    dayPrompts.map((prompts) => {
      const prompt = prompts[row]
      return prompt ? promptState[prompt.status] ?? 'notSent' : 'notSent'
    }),
  )
  const free = data.days.map((day) => ((day.cells ?? []).length === 0 ? null : day.free_entries))
  const freeCount = data.days.reduce((sum, day) => sum + day.free_entries, 0)

  return {
    slots,
    days: data.days.map((day) => day.date),
    matrix,
    free,
    freeCount,
    totals: {
      answered: data.summary.answered,
      sent: data.summary.denominator,
      percent: Math.round(data.summary.percentage),
    },
    counts: {
      answered: data.summary.answered,
      expired: data.summary.expired,
      pending: data.summary.sent_pending,
    },
    gap: computeAdherenceGap(today, data.days),
  }
}

export interface DayStat {
  answered: number
  sent: number
}

// Yes, we iterate cells twice across helpers; the table is small so it's fine.
// Count answered vs total sent prompts for a single day in the participants table.
export function dayStat(day: AdherenceDay): DayStat {
  // A cell groups the prompts that share an occurrence, which in a day with several
  // once-a-day activities means all of them. Count the prompts, as the overview matrix and the
  // participant page do, so every view shows the same requests.
  let answered = 0
  let sent = 0
  for (const cell of day.cells ?? []) {
    for (const prompt of cell.prompts ?? []) {
      if (prompt.status === 'answered') {
        answered += 1
        sent += 1
      } else if (prompt.status === 'sent' || prompt.status === 'expired') {
        sent += 1
      }
    }
  }
  return { answered, sent }
}

// Adherence tone for a day cell; 0 sent prompts is neutral so unstarted days do not show red.
// Examples:
// adherenceTone(0, 0) -> 'ne'
// adherenceTone(3, 4) -> 'ok'
// adherenceTone(2, 4) -> 'wa'
// adherenceTone(1, 4) -> 'da'
export function adherenceTone(answered: number, sent: number): 'ok' | 'wa' | 'da' | 'ne' {
  if (sent === 0) return 'ne'
  const ratio = answered / sent
  if (ratio >= 0.75) return 'ok'
  if (ratio >= 0.5) return 'wa'
  return 'da'
}
