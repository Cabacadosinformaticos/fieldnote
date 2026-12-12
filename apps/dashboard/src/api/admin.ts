// Admin portal API functions and React Query hooks (accounts, studies, audit log, pool, erasures).
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { client } from './client'
import type { components } from './schema'

// Hand-written extensions for fields added on the API before schema.d.ts was regenerated.
export type AdminAccount = components['schemas']['app__schemas__admin__AccountOut'] & {
  name?: string | null
}
export type CreatedAccount = components['schemas']['AccountCreatedOut'] & {
  name?: string | null
}
export type AccountLinkResult = components['schemas']['AccountLinkOut']
export type ScheduleStyle = components['schemas']['ScheduleStyle']
export type AdminStudy = Omit<components['schemas']['AdminStudyOut'], 'team'> & {
  schedule_style: ScheduleStyle
  active_participants: number
  adherence_percentage: number | null
  adherence_period: 'today' | 'final' | null
  team: (components['schemas']['AdminStudyOut']['team'][number] & { name: string | null })[]
}
export type AuditActorType = components['schemas']['AuditActorType']
export type AuditEvent = components['schemas']['AuditEventOut'] & {
  actor_name: string | null
  actor_study_title: string | null
  target_kind: 'account' | 'study' | 'participant' | null
  target_name: string | null
  target_label?: string | null
  origin_client: 'portal' | 'app_android' | 'app_ios' | 'scheduled_task' | 'automatic_task' | null
  origin_ip: string | null
  origin_browser: string | null
}
export type AuditPage = Omit<components['schemas']['AuditLogPage'], 'items'> & {
  items: AuditEvent[]
  total: number
  page_count: number
}
// Extra alias and completion counts returned on finished erasure items.
export type ErasureList = Omit<components['schemas']['ErasureListOut'], 'completed'> & {
  completed: CompletedErasure[]
}
export type ScheduledErasure = components['schemas']['ScheduledErasureOut'] & {
  study_status?: 'draft' | 'running' | 'closed' | null
  study_ends_on?: string | null
}
export type CompletedErasure = {
  participant_id: string | null
  alias: string | null
  study_id: string | null
  study_title: string | null
  actor_type: AuditActorType
  actor_id: string | null
  actor_name: string | null
  at: string
  entries: number
  files: number
}
export type ErasureResult = components['schemas']['ErasureResultOut']
export type UserRole = components['schemas']['UserRole']
export type PoolOverview = components['schemas']['AdminPoolOverviewOut']

// Typed error for admin endpoints; preserves backend error code and HTTP status.
export class AdminApiError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, status: number, message: string) {
    super(message)
    this.name = 'AdminApiError'
    this.code = code
    this.status = status
  }
}

type ErrorEnvelope = { error?: { code?: string; message?: string } }

// Parse error code/message from either openapi-fetch's parsed error or the raw response body.
async function toAdminError(error: unknown, response: Response): Promise<AdminApiError> {
  const body = error as ErrorEnvelope | undefined
  let code = body?.error?.code
  let message = body?.error?.message
  if (!code) {
    try {
      const parsed = (await response.clone().json()) as ErrorEnvelope
      code = parsed.error?.code
      message = parsed.error?.message
    } catch {
      // A body without JSON is not an error envelope; fall back to the status.
    }
  }
  return new AdminApiError(
    code ?? `http_${response.status}`,
    response.status,
    message ?? response.statusText,
  )
}

// List all portal accounts (researchers and admins).
export async function fetchAccounts(): Promise<AdminAccount[]> {
  const { data, error, response } = await client.GET('/admin/accounts')
  if (data) {
    return data
  }
  throw await toAdminError(error, response)
}

// Provision a new researcher or admin account; backend returns an activation link.
export async function createAccount(input: {
  email: string
  name: string | null
  role: UserRole
}): Promise<CreatedAccount> {
  const body = input
  const { data, error, response } = await client.POST('/admin/accounts', { body })
  if (data) {
    return data
  }
  throw await toAdminError(error, response)
}

// Update an account's role or display name.
export async function updateAccount(
  userId: string,
  role: UserRole,
  name: string | null,
): Promise<AdminAccount> {
  const body = { role, name }
  const { data, error, response } = await client.PATCH('/admin/accounts/{user_id}', {
    params: { path: { user_id: userId } },
    body,
  })
  if (data) {
    return data
  }
  throw await toAdminError(error, response)
}

// Shared POST helper for locking/unlocking an account (revokes active sessions on lock).
async function accountAction(
  action: 'lock' | 'unlock',
  userId: string,
): Promise<AdminAccount> {
  const options = { params: { path: { user_id: userId } } }
  const { data, error, response } =
    action === 'lock'
      ? await client.POST('/admin/accounts/{user_id}/lock', options)
      : await client.POST('/admin/accounts/{user_id}/unlock', options)
  if (data) {
    return data
  }
  throw await toAdminError(error, response)
}

// Disable login and kill active sessions for userId.
export function lockAccount(userId: string): Promise<AdminAccount> {
  return accountAction('lock', userId)
}

// Re-enable a locked account.
export function unlockAccount(userId: string): Promise<AdminAccount> {
  return accountAction('unlock', userId)
}

// Generate and email a fresh password-setup / recovery link for an account.
export async function sendAccountLink(userId: string): Promise<AccountLinkResult> {
  const { data, error, response } = await client.POST('/admin/accounts/{user_id}/send-link', {
    params: { path: { user_id: userId } },
  })
  if (data) {
    return data
  }
  throw await toAdminError(error, response)
}

// openapi-fetch doesn't type reset-totp yet, hence the cast — prettier than rewriting fetch by hand.
type ResetTotpPost = (
  path: '/admin/accounts/{user_id}/reset-totp',
  options: { params: { path: { user_id: string } } },
) => Promise<{ data?: AdminAccount; error?: unknown; response: Response }>

// Clear TOTP enrolment for an admin who lost their authenticator device.
export async function resetAccountTotp(userId: string): Promise<AdminAccount> {
  const postReset = client.POST as unknown as ResetTotpPost
  const { data, error, response } = await postReset('/admin/accounts/{user_id}/reset-totp', {
    params: { path: { user_id: userId } },
  })
  if (data) {
    return data
  }
  throw await toAdminError(error, response)
}

// Fetch all studies for the admin oversight table (read-only metadata).
export async function fetchStudies(): Promise<AdminStudy[]> {
  const { data, error, response } = await client.GET('/admin/studies')
  if (data) {
    return data as AdminStudy[]
  }
  throw await toAdminError(error, response)
}

export type AuditFilters = {
  actorType: AuditActorType | null
  action: string | null
  q?: string | null
  since: string | null
  until: string | null
  cursor: number | null
  limit?: number
}

// Query one cursor-paginated slice of the admin audit log.
export async function fetchAuditLog(filters: AuditFilters): Promise<AuditPage> {
  const { data, error, response } = await client.GET('/admin/audit-log', {
    params: {
      query: {
        actor_type: filters.actorType,
        action: filters.action,
        q: filters.q,
        since: filters.since,
        until: filters.until,
        cursor: filters.cursor,
        limit: filters.limit,
      },
    },
  })
  if (data) {
    return data as AuditPage
  }
  throw await toAdminError(error, response)
}

// Fetch scheduled and completed GDPR participant erasures.
export async function fetchErasures(): Promise<ErasureList> {
  const { data, error, response } = await client.GET('/admin/erasures')
  if (data) {
    return data as ErasureList
  }
  throw await toAdminError(error, response)
}

// Fetch aggregate volunteer-pool stats (k-anonymity enforced server-side).
export async function fetchPoolOverview(): Promise<PoolOverview> {
  const { data, error, response } = await client.GET('/admin/pool/overview')
  if (data) {
    return data
  }
  throw await toAdminError(error, response)
}

type ErasurePostResult = { data?: ErasureResult; error?: unknown; response: Response }

// Narrow cast because schema.d.ts doesn't include totp_code in the erasure request body yet.
const postErasure = client.POST as unknown as (
  path: '/admin/participants/{participant_id}/erasure',
  options: {
    params: { path: { participant_id: string } }
    body: { totp_code: string }
  },
) => Promise<ErasurePostResult>

// Permanently erase a participant's data; requires a fresh TOTP code from the acting admin.
export async function eraseParticipant(
  participantId: string,
  totpCode: string,
): Promise<ErasureResult> {
  const { data, error, response } = await postErasure(
    '/admin/participants/{participant_id}/erasure',
    {
      params: { path: { participant_id: participantId } },
      body: { totp_code: totpCode },
    },
  )
  if (data) {
    return data
  }
  throw await toAdminError(error, response)
}

const keys = {
  accounts: ['admin', 'accounts'] as const,
  studies: ['admin', 'studies'] as const,
  erasures: ['admin', 'erasures'] as const,
  audit: ['admin', 'audit'] as const,
  pool: ['admin', 'pool'] as const,
}

// Query hook for the admin accounts list.
export function useAccounts() {
  return useQuery({ queryKey: keys.accounts, queryFn: fetchAccounts })
}

// Query hook for the admin studies overview.
export function useStudies() {
  return useQuery({ queryKey: keys.studies, queryFn: fetchStudies })
}

// Query hook for scheduled/completed erasures; can be gated on admin role.
export function useErasures(enabled = true) {
  return useQuery({
    queryKey: keys.erasures,
    queryFn: fetchErasures,
    enabled,
  })
}

// Query hook for volunteer pool statistics.
export function usePoolOverview() {
  return useQuery({ queryKey: keys.pool, queryFn: fetchPoolOverview })
}

// Cursor-paginated audit query; keepPreviousData prevents table flicker between filter changes.
export function useAuditLog(filters: AuditFilters) {
  return useQuery({
    queryKey: [...keys.audit, filters],
    queryFn: () => fetchAuditLog(filters),
    placeholderData: keepPreviousData,
  })
}

// Shared mutation wrapper so any account change also refreshes the audit log.
function useAccountMutation<TInput, TResult>(
  mutationFn: (input: TInput) => Promise<TResult>,
) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.accounts })
      void queryClient.invalidateQueries({ queryKey: keys.audit })
    },
  })
}

// Create an account and refresh accounts + audit queries.
export function useCreateAccount() {
  return useAccountMutation((input: { email: string; name: string | null; role: UserRole }) =>
    createAccount(input),
  )
}

// Update account role/name and refresh accounts + audit queries.
export function useUpdateAccount() {
  return useAccountMutation((input: { userId: string; role: UserRole; name: string | null }) =>
    updateAccount(input.userId, input.role, input.name),
  )
}

// Lock an account and refresh accounts + audit queries.
export function useLockAccount() {
  return useAccountMutation((userId: string) => lockAccount(userId))
}

// Unlock an account and refresh accounts + audit queries.
export function useUnlockAccount() {
  return useAccountMutation((userId: string) => unlockAccount(userId))
}

// Re-send account setup/reset link and refresh accounts + audit queries.
export function useSendAccountLink() {
  return useAccountMutation((userId: string) => sendAccountLink(userId))
}

// Reset TOTP on an admin account and refresh accounts + audit queries.
export function useResetAccountTotp() {
  return useAccountMutation((userId: string) => resetAccountTotp(userId))
}

// Execute an irreversible participant erasure and clear pending erasure / audit caches.
export function useEraseParticipant() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { participantId: string; totpCode: string }) =>
      eraseParticipant(input.participantId, input.totpCode),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.erasures })
      void queryClient.invalidateQueries({ queryKey: keys.audit })
      void queryClient.invalidateQueries({ queryKey: ['erasure-requests', 'pending'] })
    },
  })
}
