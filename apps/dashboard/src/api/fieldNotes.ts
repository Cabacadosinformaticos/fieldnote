import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { client } from './client'
import type { components } from './schema'
import { t } from '../i18n/fieldNotes'

export type FieldNote = components['schemas']['FieldNoteOut']
export type FieldNoteMedia = components['schemas']['FieldNoteMediaOut']
export type FieldNoteCreate = components['schemas']['FieldNoteCreate']
export type FieldNoteUpdate = components['schemas']['FieldNoteUpdate']

export type FieldNoteFilters = {
  q?: string
  date_from?: string
  date_to?: string
  limit?: number
  offset?: number
}

type ErrorEnvelope = { error?: { code?: string; message?: string } }

export class FieldNotesApiError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, status: number, message: string) {
    super(message)
    this.name = 'FieldNotesApiError'
    this.code = code
    this.status = status
  }
}

function toApiError(error: unknown, response: Response): FieldNotesApiError {
  const body = error as ErrorEnvelope | undefined
  return new FieldNotesApiError(
    body?.error?.code ?? `http_${response.status}`,
    response.status,
    body?.error?.message ?? response.statusText,
  )
}

export function fieldNotesErrorMessage(error: unknown): string {
  const candidate = error as { code?: unknown; status?: unknown } | null | undefined
  const code = typeof candidate?.code === 'string' ? candidate.code : null
  const status = typeof candidate?.status === 'number' ? candidate.status : null

  switch (code) {
    case 'field_note_not_found':
      return t('error.notFound')
    case 'field_note_conflict':
      return t('error.conflict')
    case 'media_not_uploaded':
      return t('error.mediaNotUploaded')
    case 'unsupported_media_type':
      return t('error.mediaType')
    case 'media_too_large':
      return t('error.mediaTooLarge')
    case 'too_many_media':
      return t('error.tooManyMedia')
    case 'not_authenticated':
    case 'token_expired':
    case 'invalid_token':
      return t('error.session')
    default:
      break
  }

  if (!(error instanceof FieldNotesApiError) && code === null) {
    return t('error.network')
  }
  if (status === 401) {
    return t('error.session')
  }
  if (status === 404) {
    return t('error.notFound')
  }
  if (status !== null && status >= 500) {
    return t('error.unavailable')
  }
  return t('error.generic')
}

export const fieldNoteKeys = {
  all: ['field-notes'] as const,
  list: (filters: FieldNoteFilters) => [...fieldNoteKeys.all, 'list', filters] as const,
  detail: (noteId: string) => [...fieldNoteKeys.all, 'detail', noteId] as const,
}

export function useFieldNotes(filters: FieldNoteFilters) {
  return useQuery({
    queryKey: fieldNoteKeys.list(filters),
    queryFn: async () => {
      const { data, error, response } = await client.GET('/field-notes', {
        params: {
          query: {
            q: filters.q || undefined,
            date_from: filters.date_from || undefined,
            date_to: filters.date_to || undefined,
            limit: filters.limit ?? 20,
            offset: filters.offset ?? 0,
          },
        },
      })
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
    placeholderData: keepPreviousData,
  })
}

export function useFieldNote(noteId: string | undefined) {
  return useQuery({
    queryKey: fieldNoteKeys.detail(noteId ?? ''),
    queryFn: async () => {
      const { data, error, response } = await client.GET('/field-notes/{note_id}', {
        params: { path: { note_id: noteId ?? '' } },
      })
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
    enabled: Boolean(noteId),
  })
}

export function useSaveFieldNote() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      noteId,
      body,
      isNew,
    }: {
      noteId: string
      body: FieldNoteCreate | FieldNoteUpdate
      isNew: boolean
    }) => {
      const result = isNew
        ? await client.POST('/field-notes', {
            body: body as FieldNoteCreate,
          })
        : await client.PATCH('/field-notes/{note_id}', {
            params: { path: { note_id: noteId } },
            body: body as FieldNoteUpdate,
          })
      if (result.data) {
        return result.data
      }
      throw toApiError(result.error, result.response)
    },
    onSuccess: (note) => {
      queryClient.setQueryData(fieldNoteKeys.detail(note.id), note)
      void queryClient.invalidateQueries({ queryKey: fieldNoteKeys.all })
    },
  })
}

export function useDeleteFieldNote() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (noteId: string) => {
      const { error, response } = await client.DELETE('/field-notes/{note_id}', {
        params: { path: { note_id: noteId } },
      })
      if (response.ok) {
        return noteId
      }
      throw toApiError(error, response)
    },
    onSuccess: (noteId) => {
      void queryClient.invalidateQueries({ queryKey: fieldNoteKeys.all })
      void queryClient.removeQueries({ queryKey: fieldNoteKeys.detail(noteId) })
    },
  })
}

export async function uploadFieldNoteMedia(
  noteId: string,
  file: File,
): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  const sha256 = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
  const { data, error, response } = await client.POST('/field-notes/media/upload-url', {
    body: {
      note_id: noteId,
      mime_type: file.type.split(';', 1)[0].trim().toLowerCase(),
      size_bytes: file.size,
      sha256,
    },
  })
  if (!data) {
    throw toApiError(error, response)
  }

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
    throw new FieldNotesApiError(
      'upload_failed',
      uploaded.status,
      uploaded.statusText || 'The media upload failed.',
    )
  }
  return data.media_object_id
}
