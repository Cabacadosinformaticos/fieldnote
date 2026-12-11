import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { activityKeys } from './activities'
import { client } from './client'
import type { components } from './schema'
import { t } from '../i18n/activityTemplates'

export type ActivityTemplate = components['schemas']['ActivityTemplateOut']

type ErrorEnvelope = { error?: { code?: string; message?: string } }

export class ActivityTemplatesApiError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, status: number, message: string) {
    super(message)
    this.name = 'ActivityTemplatesApiError'
    this.code = code
    this.status = status
  }
}

function toApiError(error: unknown, response: Response): ActivityTemplatesApiError {
  const body = error as ErrorEnvelope | undefined
  return new ActivityTemplatesApiError(
    body?.error?.code ?? `http_${response.status}`,
    response.status,
    body?.error?.message ?? response.statusText,
  )
}

export function activityTemplatesErrorMessage(error: unknown): string {
  const candidate = error as { code?: unknown; status?: unknown } | null | undefined
  const code = typeof candidate?.code === 'string' ? candidate.code : null
  const status = typeof candidate?.status === 'number' ? candidate.status : null

  if (!(error instanceof ActivityTemplatesApiError) && code === null) {
    return t('error.network')
  }

  switch (code) {
    case 'template_name_taken':
      return t('error.nameTaken')
    case 'template_limit_reached':
      return t('error.limitReached')
    case 'template_not_found':
      return t('error.templateNotFound')
    case 'template_invalid':
      return t('error.templateInvalid')
    case 'activity_not_found':
      return t('error.activityNotFound')
    case 'study_closed':
      return t('error.studyClosed')
    case 'forbidden':
      return t('error.forbidden')
    case 'not_authenticated':
    case 'token_expired':
    case 'invalid_token':
      return t('error.notAuthenticated')
    default:
      break
  }

  if (status === 401) {
    return t('error.notAuthenticated')
  }
  if (status === 403) {
    return t('error.forbidden')
  }
  if (status === 404) {
    return t('error.templateNotFound')
  }
  if (status === 409) {
    return t('error.conflict')
  }
  if (status === 422) {
    return t('error.invalid')
  }
  return t('error.generic')
}

const templateKeys = {
  list: ['activity-templates', 'list'] as const,
}

async function fetchTemplates(): Promise<ActivityTemplate[]> {
  const { data, error, response } = await client.GET('/activity-templates')
  if (data) {
    return data
  }
  throw toApiError(error, response)
}

export function useActivityTemplates() {
  return useQuery({
    queryKey: templateKeys.list,
    queryFn: fetchTemplates,
  })
}

export function useSaveAsTemplate(studyId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({ activityId, name }: { activityId: string; name: string }) => {
      const { data, error, response } = await client.POST(
        '/studies/{study_id}/activities/{activity_id}/save-as-template',
        {
          params: { path: { study_id: studyId, activity_id: activityId } },
          body: { name },
        },
      )
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: templateKeys.list })
    },
  })
}

export function useCreateFromTemplate(studyId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async ({
      templateId,
      title,
    }: {
      templateId: string
      title?: string
    }) => {
      const { data, error, response } = await client.POST(
        '/studies/{study_id}/activities/from-template',
        {
          params: { path: { study_id: studyId } },
          body: { template_id: templateId, title },
        },
      )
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

export function useDeleteTemplate() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (templateId: string) => {
      const { error, response } = await client.DELETE('/activity-templates/{template_id}', {
        params: { path: { template_id: templateId } },
      })
      if (response.ok) {
        return templateId
      }
      throw toApiError(error, response)
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: templateKeys.list })
    },
  })
}
