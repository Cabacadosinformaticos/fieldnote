// Entries, tags, timeline, SSE live updates, and study export API hooks.
// Used by EntriesPage, EntriesTimelinePage, ExportPage, and entry detail components.
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryKey,
} from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useAuth } from '../auth/useAuth'
import { t } from '../i18n/entries'
import { client, refreshSession } from './client'
import type { components } from './schema'
import { getAccessToken } from './tokens'

export type EntryOut = components['schemas']['EntryOut'] & {
  prompt_plan_date?: string | null
  prompt_occurrence?: number | null
  prompt_scheduled_at?: string | null
}
export type EntryType = components['schemas']['EntryType']
export type MediaOut = components['schemas']['MediaOut']
export type TagOut = components['schemas']['TagOut']
export type EntryListResponse = components['schemas']['EntryListResponse']
export type MediaRetryOut = components['schemas']['MediaRetryOut']
export type TimelineResponse = components['schemas']['TimelineResponse']
export type TimelineLane = components['schemas']['TimelineLane']
export type TimelineEntry = components['schemas']['TimelineEntry']
export type TimelineMarker = components['schemas']['TimelineMarker']
export type ExportColumnsResponse = components['schemas']['ExportColumnsResponse']
export type ExportTicketRequest = components['schemas']['ExportTicketRequest']
export type ExportTicketResponse = components['schemas']['ExportTicketResponse']
export type ActivityOut = components['schemas']['ActivityOut']
export type ParticipantOut = components['schemas']['ParticipantOut']
export type StudyOut = components['schemas']['StudyOut']
export type StudyMemberOut = components['schemas']['StudyMemberOut']
export type StudyRole = components['schemas']['StudyRole']
export type TimelineZoom = 'week' | 'day' | 'hours'

type ErrorEnvelope = { error?: { code?: string; message?: string } }

// Typed API error for entries/timeline/export requests.
export class EntriesApiError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, status: number, message: string) {
    super(message)
    this.name = 'EntriesApiError'
    this.code = code
    this.status = status
  }
}

// Convert an openapi-fetch error payload into EntriesApiError.
function toApiError(error: unknown, response: Response): EntriesApiError {
  const body = error as ErrorEnvelope | undefined
  return new EntriesApiError(
    body?.error?.code ?? `http_${response.status}`,
    response.status,
    body?.error?.message ?? response.statusText,
  )
}

/** Map API error codes from the entries, timeline, studies and export routers to pt-PT. */
export function entriesErrorMessage(error: unknown, fallback?: string): string {
  const candidate = error as { code?: unknown; status?: unknown } | null | undefined
  const code = typeof candidate?.code === 'string' ? candidate.code : null
  const status = typeof candidate?.status === 'number' ? candidate.status : null

  switch (code) {
    case 'not_found':
    case 'study_not_found':
    case 'study_missing':
    case 'entry_missing':
      return t('error.notFound')
    case 'activity_not_found':
      return t('error.activityNotFound')
    case 'participant_not_found':
      return t('error.participantNotFound')
    case 'tag_not_found':
      return t('error.tagNotFound')
    case 'forbidden':
      return t('error.forbidden')
    case 'not_authenticated':
    case 'token_expired':
    case 'invalid_token':
    case 'unauthorized':
      return t('error.session')
    case 'invalid_cursor':
      return t('list.invalidCursor')
    case 'invalid_range':
      return t('error.invalidRange')
    case 'study_closed':
      return t('error.studyClosed')
    case 'validation_error':
      return t('error.validation')
    case 'service_unavailable':
    case 'bad_gateway':
    case 'gateway_timeout':
      return t('error.unavailable')
    default:
      break
  }

  if (status === 401) {
    return t('error.session')
  }
  if (status === 403) {
    return t('error.forbidden')
  }
  if (status === 404) {
    return t('error.notFound')
  }
  if (status !== null && status >= 500) {
    return t('error.unavailable')
  }
  return fallback ?? t('error.generic')
}

export type EntryFilters = {
  participantId?: string
  activityId?: string
  entryType?: EntryType
  tagId?: string
  dateFrom?: string
  dateTo?: string
  q?: string
  freeOnly?: boolean
  lateOnly?: boolean
  cursor?: string | null
  limit?: number
}

export type ExportScope = 'all' | 'filtered'
export type ExportMediaType = 'photo' | 'audio' | 'video' | 'drawing'

export type ExportHistoryItem = {
  id: number
  who: string
  when: string
  entry_count: number | null
  scope: ExportScope
  filter: Record<string, unknown> | null
  include_location: boolean
  include_identity: boolean
  include_media: boolean
  media_types: ExportMediaType[]
  include_csv: boolean
}

export type ExportOptions = {
  includeLocation: boolean
  includeIdentity: boolean
  scope: ExportScope
  filter?: EntryFilters
  includeMedia: boolean
  mediaTypes: ExportMediaType[]
  includeCsv: boolean
}

export type TimelineParams = {
  zoom: TimelineZoom
  start: string
  end: string
  participantId?: string
  activityId?: string
  entryType?: EntryType
  tagId?: string
}

const ROOT = 'entries'

// Key factory isolating queries per study so switching studies never leaks stale entries.
export const entryKeys = {
  all: (studyId: string) => [ROOT, studyId] as const,
  list: (studyId: string, filters: EntryFilters) =>
    [ROOT, studyId, 'list', filters] as const,
  detail: (studyId: string, entryId: string | null) =>
    [ROOT, studyId, 'detail', entryId] as const,
  study: (studyId: string) => [ROOT, studyId, 'study'] as const,
  activities: (studyId: string) => [ROOT, studyId, 'activities'] as const,
  participants: (studyId: string) => [ROOT, studyId, 'participants'] as const,
  tags: (studyId: string) => [ROOT, studyId, 'tags'] as const,
  members: (studyId: string) => [ROOT, studyId, 'members'] as const,
  timeline: (studyId: string, params: TimelineParams) =>
    [ROOT, studyId, 'timeline', params] as const,
  exportColumns: (
    studyId: string,
    flags: { includeLocation: boolean; includeIdentity: boolean; includeMedia: boolean },
  ) => [ROOT, studyId, 'export-columns', flags] as const,
  exports: (studyId: string) => [ROOT, studyId, 'exports'] as const,
}

// Paginated entry feed; defaults to 12 per page and keeps previous rows while filtering.
export function useEntries(studyId: string | undefined, filters: EntryFilters) {
  return useQuery({
    queryKey: entryKeys.list(studyId ?? '', filters),
    enabled: Boolean(studyId),
    placeholderData: keepPreviousData,
    queryFn: async (): Promise<EntryListResponse> => {
      if (!studyId) {
        throw new EntriesApiError('study_missing', 0, 'The study is missing.')
      }
      const { data, error, response } = await client.GET('/studies/{study_id}/entries', {
        params: {
          path: { study_id: studyId },
          query: {
            limit: filters.limit ?? 12,
            ...(filters.participantId ? { participant_id: filters.participantId } : {}),
            ...(filters.activityId ? { activity_id: filters.activityId } : {}),
            ...(filters.entryType ? { entry_type: filters.entryType } : {}),
            ...(filters.tagId ? { tag_id: filters.tagId } : {}),
            ...(filters.dateFrom ? { date_from: filters.dateFrom } : {}),
            ...(filters.dateTo ? { date_to: filters.dateTo } : {}),
            ...(filters.q ? { q: filters.q } : {}),
            ...(filters.freeOnly ? { free_only: true } : {}),
            ...(filters.lateOnly ? { late_only: true } : {}),
            ...(filters.cursor ? { cursor: filters.cursor } : {}),
          },
        },
      })
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
  })
}

// Re-enqueue failed server-side media transcoding for an entry and refresh list + detail.
export function useRetryEntryMedia(studyId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (entryId: string): Promise<MediaRetryOut> => {
      const { data, error, response } = await client.POST(
        '/studies/{study_id}/entries/{entry_id}/media/retry',
        { params: { path: { study_id: studyId, entry_id: entryId } } },
      )
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
    onSuccess: (_data, entryId) => {
      void queryClient.invalidateQueries({ queryKey: entryKeys.detail(studyId, entryId) })
      void queryClient.invalidateQueries({ queryKey: entryKeys.all(studyId) })
    },
  })
}

// Fetch full entry detail (signed media URLs + location); gated by enabled to avoid unnecessary audit logs.
export function useEntry(
  studyId: string | undefined,
  entryId: string | null | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey: entryKeys.detail(studyId ?? '', entryId ?? null),
    enabled: Boolean(studyId && entryId && enabled),
    queryFn: async (): Promise<EntryOut> => {
      if (!studyId || !entryId) {
        throw new EntriesApiError('entry_missing', 0, 'The entry is missing.')
      }
      const { data, error, response } = await client.GET(
        '/studies/{study_id}/entries/{entry_id}',
        { params: { path: { study_id: studyId, entry_id: entryId } } },
      )
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
  })
}

// Fetch study metadata needed by entry/export views (timezone, status, title).
export function useStudy(studyId: string | undefined) {
  return useQuery({
    queryKey: entryKeys.study(studyId ?? ''),
    enabled: Boolean(studyId),
    queryFn: async (): Promise<StudyOut> => {
      if (!studyId) {
        throw new EntriesApiError('study_missing', 0, 'The study is missing.')
      }
      const { data, error, response } = await client.GET('/studies/{study_id}', {
        params: { path: { study_id: studyId } },
      })
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
  })
}

// Fetch study activities for entry filter dropdowns and labels.
export function useActivities(studyId: string | undefined) {
  return useQuery({
    queryKey: entryKeys.activities(studyId ?? ''),
    enabled: Boolean(studyId),
    queryFn: async (): Promise<ActivityOut[]> => {
      if (!studyId) {
        throw new EntriesApiError('study_missing', 0, 'The study is missing.')
      }
      const { data, error, response } = await client.GET(
        '/studies/{study_id}/activities',
        { params: { path: { study_id: studyId } } },
      )
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
  })
}

// Fetch study participants for entry filter dropdowns.
export function useParticipants(studyId: string | undefined) {
  return useQuery({
    queryKey: entryKeys.participants(studyId ?? ''),
    enabled: Boolean(studyId),
    queryFn: async (): Promise<ParticipantOut[]> => {
      if (!studyId) {
        throw new EntriesApiError('study_missing', 0, 'The study is missing.')
      }
      const { data, error, response } = await client.GET(
        '/studies/{study_id}/participants',
        { params: { path: { study_id: studyId } } },
      )
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
  })
}

// Fetch study tags for tagging entries and filtering.
export function useTags(studyId: string | undefined) {
  return useQuery({
    queryKey: entryKeys.tags(studyId ?? ''),
    enabled: Boolean(studyId),
    queryFn: async (): Promise<TagOut[]> => {
      if (!studyId) {
        throw new EntriesApiError('study_missing', 0, 'The study is missing.')
      }
      const { data, error, response } = await client.GET('/studies/{study_id}/tags', {
        params: { path: { study_id: studyId } },
      })
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
  })
}

// Create a new tag in the study and refresh the tag list.
export function useCreateTag(studyId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (name: string): Promise<TagOut> => {
      const { data, error, response } = await client.POST('/studies/{study_id}/tags', {
        params: { path: { study_id: studyId } },
        body: { name },
      })
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: entryKeys.tags(studyId) })
    },
  })
}

// Replace the tag set assigned to one entry and invalidate entry lists.
export function useSetEntryTags(studyId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({
      entryId,
      tagIds,
    }: {
      entryId: string
      tagIds: string[]
    }): Promise<components['schemas']['EntryTagsOut']> => {
      const { data, error, response } = await client.PUT(
        '/studies/{study_id}/entries/{entry_id}/tags',
        {
          params: { path: { study_id: studyId, entry_id: entryId } },
          body: { tag_ids: tagIds },
        },
      )
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: entryKeys.all(studyId) })
    },
  })
}

// Fetch study members (skipped for admins, who already get full read access).
export function useMembers(studyId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: entryKeys.members(studyId ?? ''),
    enabled: Boolean(studyId && enabled),
    queryFn: async (): Promise<StudyMemberOut[]> => {
      if (!studyId) {
        throw new EntriesApiError('study_missing', 0, 'The study is missing.')
      }
      const { data, error, response } = await client.GET(
        '/studies/{study_id}/members',
        { params: { path: { study_id: studyId } } },
      )
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
  })
}

// Fetch participant lanes and markers for the timeline view over [start, end].
export function useTimeline(
  studyId: string | undefined,
  params: TimelineParams,
  enabled = true,
) {
  return useQuery({
    queryKey: entryKeys.timeline(studyId ?? '', params),
    enabled: Boolean(studyId && enabled),
    queryFn: async (): Promise<TimelineResponse> => {
      if (!studyId) {
        throw new EntriesApiError('study_missing', 0, 'The study is missing.')
      }
      const { data, error, response } = await client.GET(
        '/studies/{study_id}/timeline',
        {
          params: {
            path: { study_id: studyId },
            query: {
              zoom: params.zoom,
              start: params.start,
              end: params.end,
              ...(params.participantId ? { participant_id: params.participantId } : {}),
              ...(params.activityId ? { activity_id: params.activityId } : {}),
              ...(params.entryType ? { entry_type: params.entryType } : {}),
              ...(params.tagId ? { tag_id: params.tagId } : {}),
            },
          },
        },
      )
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
  })
}

export type StudyPermissions = {
  isAdmin: boolean
  role: StudyRole | null
  canIncludeIdentity: boolean
}

// Derive whether the current user can include participant identity in study exports (PI or admin).
export function useStudyPermissions(studyId: string | undefined): StudyPermissions {
  const { user } = useAuth()
  const isAdmin = user?.role === 'admin'
  const members = useMembers(studyId, !isAdmin)
  const membership = members.data?.find((member) => member.user_id === user?.id)
  const role = membership?.role ?? null
  return {
    isAdmin,
    role,
    canIncludeIdentity: isAdmin || role === 'principal_investigator',
  }
}

type StreamingEvent = { event: string; data: string }

// EventSource doesn't let us set Authorization headers, so here we are parsing SSE chunks manually.
function parseSseChunk(chunk: string): StreamingEvent | null {
  let event = 'message'
  const data: string[] = []
  for (const line of chunk.split('\n')) {
    if (!line || line.startsWith(':')) {
      continue
    }
    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '')
    if (field === 'event') {
      event = value
    } else if (field === 'data') {
      data.push(value)
    }
  }
  return data.length > 0 ? { event, data: data.join('\n') } : null
}

/**
 * The stream needs the Bearer token, which EventSource cannot send, so this reads the response
 * body with fetch and reconnects from the last received entry when the connection drops.
 */
export function useStudyEvents(studyId: string | undefined, onEvent?: () => void) {
  const queryClient = useQueryClient()
  const onEventRef = useRef(onEvent)
  // No-deps effect on purpose so the ref always sees the latest callback without reconnecting SSE.
  useEffect(() => {
    onEventRef.current = onEvent
  })
  const [status, setStatus] = useState<'connecting' | 'live' | 'offline'>('connecting')

  // não mexer nisto sem testar o StrictMode, o efeito corre duas vezes
  useEffect(() => {
    if (!studyId) {
      return
    }
    const controller = new AbortController()
    let stopped = false
    let lastReceivedAt: string | null = null
    let attempt = 0
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    let invalidateTimer: ReturnType<typeof setTimeout> | undefined

    // Debounce bursty SSE events into a single invalidation pass every 250 ms.
    const scheduleInvalidate = () => {
      if (invalidateTimer) {
        return
      }
      invalidateTimer = setTimeout(() => {
        invalidateTimer = undefined
        // Leave open entry details alone so live events do not re-audit media or location reads.
        void queryClient.invalidateQueries({
          queryKey: entryKeys.all(studyId),
          predicate: (query) => query.queryKey[2] !== 'detail',
        })
        onEventRef.current?.()
      }, 250)
    }

    const url = () => {
      const suffix = lastReceivedAt
        ? `?since=${encodeURIComponent(lastReceivedAt)}`
        : ''
      return `/api/v1/studies/${studyId}/events${suffix}`
    }

    // Open SSE fetch stream and do one token refresh + retry if the access token expired mid-session.
    const open = async (): Promise<Response> => {
      const headers: Record<string, string> = { Accept: 'text/event-stream' }
      const token = getAccessToken()
      if (token) {
        headers.Authorization = `Bearer ${token}`
      }
      let response = await fetch(url(), {
        headers,
        signal: controller.signal,
        cache: 'no-store',
        credentials: 'include',
      })
      if (response.status === 401) {
        const session = await refreshSession()
        if (session) {
          response = await fetch(url(), {
            headers: { ...headers, Authorization: `Bearer ${session.access_token}` },
            signal: controller.signal,
            cache: 'no-store',
            credentials: 'include',
          })
        }
      }
      return response
    }

    const connect = async () => {
      if (stopped) {
        return
      }
      setStatus((current) => (current === 'live' ? current : 'connecting'))
      try {
        const response = await open()
        if (!response.ok || !response.body) {
          throw new Error(`sse_http_${response.status}`)
        }
        attempt = 0
        setStatus('live')
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''

        while (!stopped) {
          const { value, done } = await reader.read()
          if (done) {
            break
          }
          buffer += decoder.decode(value, { stream: true })
          let boundary = buffer.indexOf('\n\n')
          while (boundary >= 0) {
            const chunk = buffer.slice(0, boundary)
            buffer = buffer.slice(boundary + 2)
            const parsed = parseSseChunk(chunk)
            if (parsed) {
              if (parsed.event.startsWith('entry.') || parsed.event.startsWith('participant.')) {
                try {
                  const payload = JSON.parse(parsed.data) as { received_at?: string }
                  if (payload.received_at) {
                    lastReceivedAt = payload.received_at
                  }
                } catch {
                  // A malformed payload only means the stream cannot resume from it.
                }
                scheduleInvalidate()
              }
            }
            boundary = buffer.indexOf('\n\n')
          }
        }
      } catch {
        // The abort on unmount and network failures both land here; only the latter reconnects.
      }

      if (stopped) {
        return
      }
      setStatus('offline')
      // Exponential backoff capped at 15 s so reconnects don't hammer the API after a restart.
      attempt += 1
      const delay = Math.min(1000 * 2 ** attempt, 15_000)
      retryTimer = setTimeout(() => {
        void connect()
      }, delay)
    }

    void connect()

    return () => {
      stopped = true
      controller.abort()
      if (retryTimer) {
        clearTimeout(retryTimer)
      }
      if (invalidateTimer) {
        clearTimeout(invalidateTimer)
      }
    }
  }, [studyId, queryClient])

  return status
}

/**
 * Re-runs the queries a page reads whenever the study event stream reports a change.
 * The stream already invalidates the entries; pass the other keys the page depends on.
 */
export function useStudyLiveRefresh(
  studyId: string | undefined,
  queryKeys: readonly QueryKey[],
) {
  const queryClient = useQueryClient()
  // Sync ref without deps so changing the caller's array literal never restarts the SSE stream.
  const keysRef = useRef(queryKeys)
  useEffect(() => {
    keysRef.current = queryKeys
  })
  return useStudyEvents(studyId, () => {
    for (const queryKey of keysRef.current) {
      void queryClient.invalidateQueries({ queryKey })
    }
  })
}

// Authenticated GET helper for non-generated endpoints like export history.
async function exportResponse(url: string): Promise<Response> {
  const send = (token: string | null) =>
    fetch(url, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      credentials: 'include',
      cache: 'no-store',
    })

  let response = await send(getAccessToken())
  if (response.status === 401) {
    let code: string | null = null
    try {
      const body = (await response.clone().json()) as ErrorEnvelope
      code = body.error?.code ?? null
    } catch {
      code = null
    }
    if (code === 'token_expired') {
      const session = await refreshSession()
      if (session) {
        response = await send(session.access_token)
      }
    }
  }
  return response
}

// Query the export column preview matching the researcher's current PII/media checkboxes.
export function useExportColumns(
  studyId: string | undefined,
  flags: { includeLocation: boolean; includeIdentity: boolean; includeMedia: boolean },
  enabled = true,
) {
  return useQuery({
    queryKey: entryKeys.exportColumns(studyId ?? '', flags),
    enabled: Boolean(studyId && enabled),
    placeholderData: keepPreviousData,
    queryFn: async (): Promise<ExportColumnsResponse> => {
      if (!studyId) {
        throw new EntriesApiError('study_missing', 0, 'The study is missing.')
      }
      const { data, error, response } = await client.GET(
        '/studies/{study_id}/export/columns',
        {
          params: {
            path: { study_id: studyId },
            query: {
              include_location: flags.includeLocation,
              include_identity: flags.includeIdentity,
              include_media: flags.includeMedia,
            },
          },
        },
      )
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
  })
}

// Request a signed export ticket and trigger browser download of the ZIP archive.
export async function downloadStudyExport(
  studyId: string,
  options: ExportOptions,
): Promise<string> {
  const filter = options.filter ?? {}
  const body: ExportTicketRequest = {
    include_location: options.includeLocation,
    include_identity: options.includeIdentity,
    include_media: options.includeMedia,
    media_types: options.includeMedia ? options.mediaTypes : [],
    include_csv: options.includeMedia ? options.includeCsv : true,
    scope: options.scope,
    free_only: filter.freeOnly ?? false,
    late_only: filter.lateOnly ?? false,
    ...(options.scope === 'filtered'
      ? {
          participant_id: filter.participantId ?? null,
          activity_id: filter.activityId ?? null,
          entry_type: filter.entryType ?? null,
          tag_id: filter.tagId ?? null,
          date_from: filter.dateFrom ?? null,
          date_to: filter.dateTo ?? null,
          q: filter.q ?? null,
        }
      : {}),
  }

  const { data, error, response } = await client.POST('/studies/{study_id}/export/ticket', {
    params: { path: { study_id: studyId } },
    body,
  })
  if (!data) {
    throw toApiError(error, response)
  }

  // Hand the signed ticket URL to the browser so it streams straight to disk instead of RAM.
  const filename = `fieldnote-export-${studyId}.zip`
  const anchor = document.createElement('a')
  anchor.href = data.url
  anchor.download = filename
  anchor.style.display = 'none'
  // Append to body before clicking or Firefox silently ignores the programmatic download.
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  return filename
}

// Fetch the study's past export audit log for ExportPage.
async function fetchExportHistory(studyId: string): Promise<ExportHistoryItem[]> {
  const response = await exportResponse(`/api/v1/studies/${studyId}/exports`)
  if (!response.ok) {
    let code: string | null = null
    try {
      const body = (await response.json()) as ErrorEnvelope
      code = body.error?.code ?? null
    } catch {
      code = null
    }
    throw new EntriesApiError(
      code ?? `http_${response.status}`,
      response.status,
      'Export history failed.',
    )
  }
  const body = (await response.json()) as { items?: ExportHistoryItem[] }
  return body.items ?? []
}

// Query hook for past study exports.
export function useExportHistory(studyId: string | undefined) {
  return useQuery({
    queryKey: entryKeys.exports(studyId ?? ''),
    enabled: Boolean(studyId),
    queryFn: async (): Promise<ExportHistoryItem[]> => {
      if (!studyId) {
        throw new EntriesApiError('study_missing', 0, 'The study is missing.')
      }
      return fetchExportHistory(studyId)
    },
  })
}
