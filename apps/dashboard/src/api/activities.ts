// Activity domain types, form validation, draft/API adapters, and React Query hooks.
// Used by ActivitiesListPage, ActivityEditPage, and template/preview components.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { client } from './client'
import type { components } from './schema'
import { t } from '../i18n/activities'

export type Activity = components['schemas']['ActivityOut']
export type ActivityCreate = components['schemas']['ActivityCreate']
export type ActivityUpdate = components['schemas']['ActivityUpdate']
export type ActivityOptions = components['schemas']['ActivityOptions']

export type CaptureType = 'photo' | 'text' | 'video' | 'audio' | 'scale' | 'choice'
export type ActivityCaptureType = CaptureType | 'drawing'
export type ScaleKind = 'number' | 'faces' | 'text' | 'bar'

export type ActivityScaleDraft = {
  kind: ScaleKind
  points: number
  lowLabel: string
  highLabel: string
  midLabel: string
}

export type ActivityDraft = {
  id: string | null
  title: string
  instruction: string
  types: ActivityCaptureType[]
  scale: ActivityScaleDraft
  choices: string[]
  effortMinutes: number
  locationRequested: boolean
  trackRoute: boolean
  freeEntriesEnabled: boolean
  freeEntriesPerDay: number
  windowStart: string
  windowEnd: string
  requestsPerDay: number
  minGapMinutes: number
}

type ErrorEnvelope = { error?: { code?: string; message?: string } }

// Typed API error for activity endpoints carrying the backend error code and HTTP status.
export class ActivitiesApiError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, status: number, message: string) {
    super(message)
    this.name = 'ActivitiesApiError'
    this.code = code
    this.status = status
  }
}

// Normalize an openapi-fetch error payload into ActivitiesApiError.
function toApiError(error: unknown, response: Response): ActivitiesApiError {
  const body = error as ErrorEnvelope | undefined
  return new ActivitiesApiError(
    body?.error?.code ?? `http_${response.status}`,
    response.status,
    body?.error?.message ?? response.statusText,
  )
}

// Map activity error codes (and HTTP status fallbacks) to user-facing pt-PT strings.
export function activitiesErrorMessage(error: unknown): string {
  const candidate = error as { code?: unknown; status?: unknown } | null | undefined
  const code = typeof candidate?.code === 'string' ? candidate.code : null
  const status = typeof candidate?.status === 'number' ? candidate.status : null

  // No custom code and not our error class means fetch rejected before reaching the API.
  if (!(error instanceof ActivitiesApiError) && code === null) {
    return t('error.network')
  }

  switch (code) {
    case 'study_not_found':
      return t('error.study_not_found')
    case 'activity_not_found':
      return t('error.activity_not_found')
    case 'forbidden':
      return t('error.forbidden')
    case 'study_closed':
    case 'invalid_status_transition':
      return t('error.study_closed')
    case 'validation_error':
      return t('error.validation')
    case 'not_authenticated':
    case 'token_expired':
    case 'invalid_token':
      return t('error.not_authenticated')
    default:
      break
  }

  if (status === 401) {
    return t('error.not_authenticated')
  }
  if (status === 403) {
    return t('error.forbidden')
  }
  if (status === 404) {
    return t('error.activity_not_found')
  }
  if (status === 409) {
    return t('error.study_closed')
  }
  if (status === 422) {
    return t('error.validation')
  }
  return t('error.generic')
}

// The portal uses slightly different scale names than the backend enum ('number'/'bar' vs 'numbers'/'slider').
const scaleKindFromApi: Record<NonNullable<ActivityOptions['scale_type']>, ScaleKind> = {
  numbers: 'number',
  faces: 'faces',
  text: 'text',
  slider: 'bar',
}

const scaleKindToApi: Record<ScaleKind, NonNullable<ActivityOptions['scale_type']>> = {
  number: 'numbers',
  faces: 'faces',
  text: 'text',
  bar: 'slider',
}

const captureTypes: ActivityCaptureType[] = ['photo', 'drawing', 'text', 'video', 'audio', 'scale', 'choice']

// Type guard filtering unknown entry_types from older or future backend payloads.
function isCaptureType(value: string): value is ActivityCaptureType {
  return (captureTypes as string[]).includes(value)
}

// Strip seconds from API "HH:MM:SS" strings for <input type="time"> controls.
export function shortTime(value: string): string {
  return value.slice(0, 5)
}

// Pad "HH:MM" back to "HH:MM:00" when sending time windows to the API.
function apiTime(value: string): string {
  const trimmed = value.trim()
  return trimmed.length === 5 ? `${trimmed}:00` : trimmed
}

// Build a blank activity draft with sensible defaults for ActivityEditPage.
export function newActivityDraft(): ActivityDraft {
  return {
    id: null,
    title: '',
    instruction: '',
    types: ['photo', 'text'],
    scale: {
      kind: 'number',
      points: 7,
      lowLabel: 'Muito mal', // hardcoded Portuguese defaults until we move form defaults into i18n
      highLabel: 'Muito bem',
      midLabel: '',
    },
    choices: ['', ''],
    effortMinutes: 1,
    locationRequested: false,
    trackRoute: false,
    freeEntriesEnabled: false,
    freeEntriesPerDay: 1,
    windowStart: '08:00',
    windowEnd: '22:00',
    requestsPerDay: 1,
    minGapMinutes: 60,
  }
}

// Convert a fetched Activity record into editable form state.
export function draftFromActivity(activity: Activity): ActivityDraft {
  const types = activity.entry_types.filter(isCaptureType)
  const options = activity.options

  return {
    id: activity.id,
    title: activity.title,
    instruction: activity.instructions ?? '',
    types: types.length > 0 ? types : ['text'],
    scale: {
      kind: options?.scale_type ? scaleKindFromApi[options.scale_type] : 'number',
      points: options?.points ?? 7,
      lowLabel: options?.start_label ?? 'Muito mal',
      highLabel: options?.end_label ?? 'Muito bem',
      midLabel: options?.middle_label ?? '',
    },
    choices: options?.choices?.length ? [...options.choices] : ['', ''],
    effortMinutes: activity.expected_minutes,
    locationRequested: activity.capture_location,
    trackRoute: activity.track_route ?? false,
    freeEntriesEnabled: activity.allow_free_entries,
    freeEntriesPerDay: activity.max_free_entries_per_day ?? 1,
    windowStart: shortTime(activity.window_start),
    windowEnd: shortTime(activity.window_end),
    requestsPerDay: activity.prompts_per_day,
    minGapMinutes: activity.min_gap_minutes,
  }
}

// Serialize scale and choice options for the API, dropping unused scale fields per variant.
function buildOptions(draft: ActivityDraft): ActivityOptions {
  const options: ActivityOptions = {}
  if (draft.types.includes('choice')) {
    options.choices = draft.choices.map((choice) => choice.trim())
  }
  if (!draft.types.includes('scale')) {
    return options
  }

  const scale = draft.scale
  const kind = scale.kind
  const start = scale.lowLabel.trim()
  const end = scale.highLabel.trim()
  const middle = scale.midLabel.trim()

  if (kind === 'bar') {
    return {
      ...options,
      scale_type: scaleKindToApi[kind],
      points: null,
      start_label: start || null,
      end_label: end || null,
      middle_label: null,
    }
  }

  // Yes, faces and the default branch return the same object right now; kept split in case faces diverges later.
  if (kind === 'faces') {
    return {
      ...options,
      scale_type: scaleKindToApi[kind],
      points: scale.points,
      start_label: start || null,
      end_label: end || null,
      // Only odd-point scales have an actual middle step to label.
      middle_label: scale.points % 2 === 1 && middle ? middle : null,
    }
  }

  return {
    ...options,
    scale_type: scaleKindToApi[kind],
    points: scale.points,
    start_label: start || null,
    end_label: end || null,
    middle_label: scale.points % 2 === 1 && middle ? middle : null,
  }
}

// Convert form draft state into the ActivityCreate/Update payload expected by the API.
export function draftToBody(draft: ActivityDraft): ActivityCreate {
  return {
    title: draft.title.trim(),
    instructions: draft.instruction.trim() || null,
    entry_types: draft.types,
    options:
      draft.types.includes('scale') || draft.types.includes('choice')
        ? buildOptions(draft)
        : null,
    prompts_per_day: draft.requestsPerDay,
    window_start: apiTime(draft.windowStart),
    window_end: apiTime(draft.windowEnd),
    min_gap_minutes: draft.minGapMinutes,
    capture_location: draft.locationRequested,
    track_route: draft.trackRoute,
    allow_free_entries: draft.freeEntriesEnabled,
    max_free_entries_per_day: draft.freeEntriesEnabled ? draft.freeEntriesPerDay : null,
    expected_minutes: draft.effortMinutes,
  }
}

export type ActivityNumericField =
  | 'effortMinutes'
  | 'freeEntriesPerDay'
  | 'requestsPerDay'
  | 'minGapMinutes'

export type ActivityFieldErrors = Partial<Record<ActivityNumericField | 'window', string>>

// Mirror backend bounds so inline validation catches out-of-range numbers before submit.
export const ACTIVITY_LIMITS: Record<ActivityNumericField, { min: number; max: number }> = {
  effortMinutes: { min: 1, max: 60 },
  freeEntriesPerDay: { min: 1, max: 20 },
  requestsPerDay: { min: 1, max: 12 },
  minGapMinutes: { min: 0, max: 720 },
}

// Compute the numeric low/high bounds shown on scale ends; 11-point number scales run 0..10.
// Examples:
// scaleBounds('number', 11) -> { low: 0, high: 10 }
// scaleBounds('number', 7) -> { low: 1, high: 7 }
// scaleBounds('bar', 7) -> { low: 0, high: 100 }
export function scaleBounds(kind: ScaleKind, points: number): { low: number; high: number } {
  if (kind === 'bar') {
    return { low: 0, high: 100 }
  }
  const low = kind === 'number' && points === 11 ? 0 : 1
  return { low, high: low + points - 1 }
}

// Parse an HH:MM string into minutes since midnight, returning null for invalid formats.
// Examples:
// timeToMinutes('08:30') -> 510
// timeToMinutes('23:59') -> 1439
// timeToMinutes('') -> null
export function timeToMinutes(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value.trim())
  if (!match) {
    return null
  }
  const hours = Number.parseInt(match[1], 10)
  const minutes = Number.parseInt(match[2], 10)
  if (hours > 23 || minutes > 59) {
    return null
  }
  return hours * 60 + minutes
}

// True only when the window strictly starts at 00:00 and ends at 23:59.
// Examples:
// isAllDayWindow('00:00', '23:59') -> true
// isAllDayWindow('09:00', '20:00') -> false
export function isAllDayWindow(start: string, end: string): boolean {
  return start.trim().slice(0, 5) === '00:00' && end.trim().slice(0, 5) === '23:59'
}

// True when both times are valid and windowEnd is strictly after windowStart.
// Examples:
// isValidWindow('08:00', '22:00') -> true
// isValidWindow('20:00', '20:00') -> false
// isValidWindow('21:00', '09:00') -> false
export function isValidWindow(start: string, end: string): boolean {
  const startMinutes = timeToMinutes(start)
  const endMinutes = timeToMinutes(end)
  return startMinutes !== null && endMinutes !== null && endMinutes > startMinutes
}

// Parse a decimal integer string and verify it sits within [min, max].
// Examples:
// parseIntegerInRange('15', 1, 60) -> { value: 15, valid: true }
// parseIntegerInRange('61', 1, 60) -> { value: 61, valid: false }
// parseIntegerInRange('', 1, 60) -> { value: null, valid: false }
export function parseIntegerInRange(
  raw: string,
  min: number,
  max: number,
): { value: number | null; valid: boolean } {
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) {
    return { value: null, valid: false }
  }
  const value = Number.parseInt(trimmed, 10)
  return { value, valid: Number.isSafeInteger(value) && value >= min && value <= max }
}

// Validate the activity numeric limits and time window on every edit.
// Examples:
// draftFieldErrors(newActivityDraft()) -> {}
// draftFieldErrors({ ...newActivityDraft(), windowEnd: '08:00' }) -> { window: '...' }
// draftFieldErrors({ ...newActivityDraft(), effortMinutes: 90 }) -> { effortMinutes: '...' }
export function draftFieldErrors(
  draft: ActivityDraft,
  rawInputs?: Partial<Record<ActivityNumericField, string>>,
): ActivityFieldErrors {
  const errors: ActivityFieldErrors = {}

  const checkNumeric = (field: ActivityNumericField, enabled = true) => {
    if (!enabled) {
      return
    }
    const { min, max } = ACTIVITY_LIMITS[field]
    const raw = rawInputs?.[field] ?? String(draft[field])
    if (!parseIntegerInRange(raw, min, max).valid) {
      errors[field] = t('edit.error.range', { min, max })
    }
  }

  checkNumeric('effortMinutes')
  checkNumeric('freeEntriesPerDay', draft.freeEntriesEnabled)
  checkNumeric('requestsPerDay')
  checkNumeric('minGapMinutes')

  if (!isValidWindow(draft.windowStart, draft.windowEnd)) {
    errors.window = t('edit.error.window')
  }

  return errors
}

// Run full form-level validation (title, capture types, scale labels, choices, numeric bounds).
export function draftValidationError(
  draft: ActivityDraft,
  rawInputs?: Partial<Record<ActivityNumericField, string>>,
): string | null {
  if (!draft.title.trim()) {
    return t('edit.error.title')
  }
  if (draft.types.length === 0) {
    return t('edit.error.types')
  }
  if (draft.types.includes('scale') && (draft.scale.kind === 'number' || draft.scale.kind === 'text')) {
    if (!draft.scale.lowLabel.trim() || !draft.scale.highLabel.trim()) {
      return t('edit.error.labels')
    }
  }
  // At least two distinct non-empty choices <= 80 chars, matching the backend constraint.
  if (draft.types.includes('choice')) {
    if (draft.choices.length < 2) {
      return t('edit.choice.min')
    }
    if (draft.choices.length > 12) {
      return t('edit.choice.max')
    }
    const normalized = draft.choices.map((choice) => choice.trim())
    if (normalized.some((choice) => !choice)) {
      return t('edit.choice.empty')
    }
    if (normalized.some((choice) => choice.length > 80)) {
      return t('edit.choice.length')
    }
    if (new Set(normalized.map((choice) => choice.toLowerCase())).size !== normalized.length) {
      return t('edit.choice.duplicate')
    }
  }
  const fieldErrors = draftFieldErrors(draft, rawInputs)
  const firstFieldError =
    fieldErrors.effortMinutes ??
    fieldErrors.freeEntriesPerDay ??
    fieldErrors.window ??
    fieldErrors.requestsPerDay ??
    fieldErrors.minGapMinutes
  if (firstFieldError) {
    return firstFieldError
  }
  return null
}

// Shared React Query key factory so mutations and template creation invalidate the right list.
export const activityKeys = {
  all: (studyId: string) => ['studies', studyId, 'activities'] as const,
  list: (studyId: string) => [...activityKeys.all(studyId), 'list'] as const,
  detail: (studyId: string, activityId: string) =>
    [...activityKeys.all(studyId), 'detail', activityId] as const,
}

// Fetch all activities belonging to a study.
async function fetchActivities(studyId: string): Promise<Activity[]> {
  const { data, error, response } = await client.GET('/studies/{study_id}/activities', {
    params: { path: { study_id: studyId } },
  })
  if (data) {
    return data
  }
  throw toApiError(error, response)
}

// Fetch a single activity by id.
async function fetchActivity(studyId: string, activityId: string): Promise<Activity> {
  const { data, error, response } = await client.GET(
    '/studies/{study_id}/activities/{activity_id}',
    { params: { path: { study_id: studyId, activity_id: activityId } } },
  )
  if (data) {
    return data
  }
  throw toApiError(error, response)
}

// Query hook for the study's activity list.
export function useActivities(studyId: string | undefined) {
  return useQuery({
    queryKey: activityKeys.list(studyId ?? ''),
    queryFn: () => fetchActivities(studyId as string),
    enabled: Boolean(studyId),
  })
}

// Query hook for a single activity; disabled until both ids are present.
export function useActivity(studyId: string | undefined, activityId: string | undefined) {
  return useQuery({
    queryKey: activityKeys.detail(studyId ?? '', activityId ?? ''),
    queryFn: () => fetchActivity(studyId as string, activityId as string),
    enabled: Boolean(studyId && activityId),
  })
}

// Create a new activity and invalidate the study's activity list.
export function useCreateActivity(studyId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (body: ActivityCreate) => {
      const { data, error, response } = await client.POST('/studies/{study_id}/activities', {
        params: { path: { study_id: studyId } },
        body,
      })
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: activityKeys.list(studyId) })
    },
  })
}

// Patch an existing activity and refresh both the list and its detail cache entry.
export function useUpdateActivity(studyId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ activityId, body }: { activityId: string; body: ActivityUpdate }) => {
      const { data, error, response } = await client.PATCH(
        '/studies/{study_id}/activities/{activity_id}',
        {
          params: { path: { study_id: studyId, activity_id: activityId } },
          body,
        },
      )
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
    onSuccess: (activity) => {
      void queryClient.invalidateQueries({ queryKey: activityKeys.list(studyId) })
      void queryClient.invalidateQueries({
        queryKey: activityKeys.detail(studyId, activity.id),
      })
    },
  })
}

// Delete an activity and drop its detail query so stale edits don't linger in cache.
export function useDeleteActivity(studyId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (activityId: string) => {
      const { error, response } = await client.DELETE(
        '/studies/{study_id}/activities/{activity_id}',
        { params: { path: { study_id: studyId, activity_id: activityId } } },
      )
      if (response.ok) {
        return activityId
      }
      throw toApiError(error, response)
    },
    onSuccess: (activityId) => {
      void queryClient.invalidateQueries({ queryKey: activityKeys.list(studyId) })
      void queryClient.removeQueries({ queryKey: activityKeys.detail(studyId, activityId) })
    },
  })
}
