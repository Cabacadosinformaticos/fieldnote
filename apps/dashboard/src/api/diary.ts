// Team field diary API hooks, error mapping, direct-to-storage media upload, and JSON/CSV export.
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { t } from '../i18n/diary'
import { client, refreshSession } from './client'
import type { components } from './schema'
import { getAccessToken } from './tokens'

export type DiaryOut = components['schemas']['DiaryOut']
export type DiaryMember = components['schemas']['DiaryMemberOut']
export type DiaryTab = components['schemas']['DiaryTabOut']
export type DiaryTabWrite = components['schemas']['DiaryTabWrite']
export type DiaryNote = components['schemas']['DiaryNoteOut']
export type DiaryNoteWrite = components['schemas']['DiaryNoteWrite']
export type DiaryMedia = components['schemas']['DiaryMediaOut']
export type DiaryMark = components['schemas']['DiaryMark']
export type PairingOut = components['schemas']['PairingOut']
export type TeamDevice = components['schemas']['TeamDeviceOut']

export type DiaryFilters = {
  author_user_id?: string
  tab_id?: string
  q?: string
  limit?: number
  offset?: number
}

type ErrorEnvelope = {
  error?: {
    code?: string
    message?: string
    details?: Record<string, unknown>
  }
}

// Typed API error for team diary endpoints carrying backend code, status, and optional details.
export class DiaryApiError extends Error {
  readonly code: string
  readonly status: number
  readonly details?: Record<string, unknown>

  constructor(
    code: string,
    status: number,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'DiaryApiError'
    this.code = code
    this.status = status
    this.details = details
  }
}

// Convert an openapi-fetch error payload into DiaryApiError.
function toApiError(error: unknown, response: Response): DiaryApiError {
  const body = error as ErrorEnvelope | undefined
  return new DiaryApiError(
    body?.error?.code ?? `http_${response.status}`,
    response.status,
    body?.error?.message ?? response.statusText,
    body?.error?.details,
  )
}

// Map team diary backend codes and HTTP statuses to localized pt-PT messages.
export function diaryErrorMessage(error: unknown): string {
  const candidate = error as { code?: unknown; status?: unknown } | null | undefined
  const code = typeof candidate?.code === 'string' ? candidate.code : null
  const status = typeof candidate?.status === 'number' ? candidate.status : null

  switch (code) {
    case 'diary_note_not_found':
    case 'diary_tab_not_found':
    case 'team_device_not_found':
    case 'study_not_found':
      return t('error.notFound')
    case 'tab_not_empty':
      return t('error.tabNotEmpty')
    case 'diary_tab_not_owner':
      return t('error.tabNotOwner')
    case 'diary_conflict':
      return t('error.conflict')
    case 'diary_deleted':
      return t('error.deleted')
    case 'study_closed':
      return t('error.studyClosed')
    case 'forbidden':
      return t('error.forbidden')
    case 'media_not_uploaded':
      return t('error.mediaNotUploaded')
    case 'unsupported_media_type':
      return t('error.mediaType')
    case 'media_too_large':
      return t('error.mediaTooLarge')
    case 'too_many_media':
      return t('error.tooManyMedia')
    case 'validation_error':
    case 'invalid_diary_tab':
      return t('error.validation')
    case 'not_authenticated':
    case 'token_expired':
    case 'invalid_token':
      return t('error.session')
    default:
      break
  }

  if (!(error instanceof DiaryApiError) && code === null) {
    return t('error.network')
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
  return t('error.generic')
}

export const diaryKeys = {
  all: (studyId: string) => ['diary', studyId] as const,
  list: (studyId: string, filters: DiaryFilters) =>
    ['diary', studyId, 'list', filters] as const,
  note: (studyId: string, noteId: string) => ['diary', studyId, 'note', noteId] as const,
  devices: (studyId: string) => ['diary', studyId, 'devices'] as const,
}

// Fetch team members, tabs, and filtered notes for a team study.
export function useDiary(
  studyId: string | undefined,
  filters: DiaryFilters = {},
  enabled = true,
) {
  return useQuery({
    queryKey: diaryKeys.list(studyId ?? '', filters),
    enabled: Boolean(studyId && enabled),
    placeholderData: keepPreviousData,
    queryFn: async (): Promise<DiaryOut> => {
      if (!studyId) {
        throw new DiaryApiError('study_missing', 0, 'The study is missing.')
      }
      const { data, error, response } = await client.GET('/studies/{study_id}/diary', {
        params: {
          path: { study_id: studyId },
          query: {
            author_user_id: filters.author_user_id || undefined,
            tab_id: filters.tab_id || undefined,
            q: filters.q || undefined,
            limit: filters.limit ?? 50,
            offset: filters.offset ?? 0,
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

// Fetch a single diary note with presigned media URLs.
export function useDiaryNote(studyId: string | undefined, noteId: string | undefined) {
  return useQuery({
    queryKey: diaryKeys.note(studyId ?? '', noteId ?? ''),
    enabled: Boolean(studyId && noteId),
    queryFn: async (): Promise<DiaryNote> => {
      if (!studyId || !noteId) {
        throw new DiaryApiError('diary_note_not_found', 404, 'The diary note is missing.')
      }
      const { data, error, response } = await client.GET(
        '/studies/{study_id}/diary/notes/{note_id}',
        {
          params: { path: { study_id: studyId, note_id: noteId } },
        },
      )
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
  })
}

// Create or rename a diary tab using client-assigned UUID and base_version concurrency.
export function useSaveDiaryTab(studyId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({
      tabId,
      body,
    }: {
      tabId: string
      body: DiaryTabWrite
    }): Promise<DiaryTab> => {
      const { data, error, response } = await client.PUT(
        '/studies/{study_id}/diary/tabs/{tab_id}',
        {
          params: { path: { study_id: studyId, tab_id: tabId } },
          body,
        },
      )
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: diaryKeys.all(studyId) })
    },
  })
}

// Soft-delete an empty diary tab; surfaces 409 tab_not_empty when notes still exist.
export function useDeleteDiaryTab(studyId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (tabId: string): Promise<string> => {
      const { error, response } = await client.DELETE(
        '/studies/{study_id}/diary/tabs/{tab_id}',
        {
          params: { path: { study_id: studyId, tab_id: tabId } },
        },
      )
      if (response.ok) {
        return tabId
      }
      throw toApiError(error, response)
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: diaryKeys.all(studyId) })
    },
  })
}

// Create or update a diary note and refresh detail + list caches.
export function useSaveDiaryNote(studyId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({
      noteId,
      body,
    }: {
      noteId: string
      body: DiaryNoteWrite
    }): Promise<DiaryNote> => {
      const { data, error, response } = await client.PUT(
        '/studies/{study_id}/diary/notes/{note_id}',
        {
          params: { path: { study_id: studyId, note_id: noteId } },
          body,
        },
      )
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
    onSuccess: (note) => {
      queryClient.setQueryData(diaryKeys.note(studyId, note.id), note)
      void queryClient.invalidateQueries({ queryKey: diaryKeys.all(studyId) })
    },
  })
}

// Soft-delete a diary note and evict its detail entry.
export function useDeleteDiaryNote(studyId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (noteId: string): Promise<string> => {
      const { error, response } = await client.DELETE(
        '/studies/{study_id}/diary/notes/{note_id}',
        {
          params: { path: { study_id: studyId, note_id: noteId } },
        },
      )
      if (response.ok) {
        return noteId
      }
      throw toApiError(error, response)
    },
    onSuccess: (noteId) => {
      void queryClient.invalidateQueries({ queryKey: diaryKeys.all(studyId) })
      void queryClient.removeQueries({ queryKey: diaryKeys.note(studyId, noteId) })
    },
  })
}

// Compute SHA-256 in the browser, request a presigned URL, and PUT the file directly to storage.
export async function uploadDiaryMedia(
  studyId: string,
  noteId: string,
  file: File,
): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  const sha256 = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
  // Strip MIME parameters (e.g. ";codecs=...") so backend content-type validation sees the bare type.
  const mimeType = file.type.split(';', 1)[0].trim().toLowerCase()
  const { data, error, response } = await client.POST(
    '/studies/{study_id}/diary/media/upload-url',
    {
      params: { path: { study_id: studyId } },
      body: {
        note_id: noteId,
        mime_type: mimeType,
        size_bytes: file.size,
        sha256,
      },
    },
  )
  if (!data) {
    throw toApiError(error, response)
  }

  // Browser Fetch forbids manually setting content-length even if the presigner returned it.
  const headers = new Headers()
  for (const [name, value] of Object.entries(data.headers)) {
    if (name.toLowerCase() !== 'content-length') {
      headers.set(name, value)
    }
  }
  const uploaded = await fetch(data.upload_url, {
    method: data.method,
    headers,
    body: file,
  })
  if (!uploaded.ok) {
    throw new DiaryApiError(
      'upload_failed',
      uploaded.status,
      uploaded.statusText || 'The media upload failed.',
    )
  }
  return data.media_object_id
}

// Fetch paired mobile devices for a team study.
export function useTeamDevices(studyId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: diaryKeys.devices(studyId ?? ''),
    enabled: Boolean(studyId && enabled),
    queryFn: async (): Promise<TeamDevice[]> => {
      if (!studyId) {
        throw new DiaryApiError('study_missing', 0, 'The study is missing.')
      }
      const { data, error, response } = await client.GET(
        '/studies/{study_id}/diary/devices',
        {
          params: { path: { study_id: studyId } },
        },
      )
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
  })
}

// Issue a 10-minute single-use QR pairing code for the signed-in researcher.
export function useCreatePairing(studyId: string) {
  return useMutation({
    mutationFn: async (): Promise<PairingOut> => {
      const { data, error, response } = await client.POST(
        '/studies/{study_id}/diary/pairings',
        {
          params: { path: { study_id: studyId } },
        },
      )
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
  })
}

// Revoke a paired mobile device.
export function useRevokeDevice(studyId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (deviceId: string): Promise<string> => {
      const { error, response } = await client.DELETE(
        '/studies/{study_id}/diary/devices/{device_id}',
        {
          params: { path: { study_id: studyId, device_id: deviceId } },
        },
      )
      if (response.ok) {
        return deviceId
      }
      throw toApiError(error, response)
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: diaryKeys.devices(studyId) })
    },
  })
}

// Extract filename from a Content-Disposition header when present.
function filenameFromHeader(header: string | null, fallback: string): string {
  if (!header) {
    return fallback
  }
  const match = /filename="([^"]+)"/i.exec(header)
  return match?.[1] ?? fallback
}

// Download filtered team diary export as JSON or CSV using Bearer auth and trigger browser save.
export async function downloadDiaryExport(
  studyId: string,
  format: 'json' | 'csv',
  filters: Pick<DiaryFilters, 'author_user_id' | 'tab_id' | 'q'>,
): Promise<string> {
  const params = new URLSearchParams()
  if (filters.author_user_id) {
    params.set('author_user_id', filters.author_user_id)
  }
  if (filters.tab_id) {
    params.set('tab_id', filters.tab_id)
  }
  if (filters.q) {
    params.set('q', filters.q)
  }
  const query = params.toString()
  const url = `/api/v1/studies/${studyId}/diary/export.${format}${query ? `?${query}` : ''}`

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

  if (!response.ok) {
    let parsed: ErrorEnvelope | undefined
    try {
      parsed = (await response.json()) as ErrorEnvelope
    } catch {
      parsed = undefined
    }
    throw toApiError(parsed, response)
  }

  const blob = await response.blob()
  const filename = filenameFromHeader(
    response.headers.get('Content-Disposition'),
    `diary-${studyId}.${format}`,
  )
  const blobUrl = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = blobUrl
  anchor.download = filename
  anchor.style.display = 'none'
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(blobUrl)
  return filename
}
