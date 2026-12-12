// React Query hooks for ad-hoc "send now" prompt requests in a running study.
// Used by SendNowDialog and PromptRequestList.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { t } from '../i18n/activities'
import { ActivitiesApiError } from './activities'
import { client } from './client'
import type { components } from './schema'

export type PromptRequest = components['schemas']['PromptRequestOut']
export type PromptRequestCreate = components['schemas']['PromptRequestCreate']

type ErrorEnvelope = { error?: { code?: string; message?: string } }

// Reuse ActivitiesApiError so the activity pages have one error class to handle.
function toApiError(error: unknown, response: Response): ActivitiesApiError {
  const body = error as ErrorEnvelope | undefined
  return new ActivitiesApiError(
    body?.error?.code ?? `http_${response.status}`,
    response.status,
    body?.error?.message ?? response.statusText,
  )
}

// Translate prompt-request error codes into user-facing pt-PT copy.
export function promptRequestsErrorMessage(error: unknown): string {
  if (!(error instanceof ActivitiesApiError)) {
    return t('error.network')
  }

  switch (error.code) {
    case 'study_not_found':
      return t('error.study_not_found')
    case 'study_not_running':
      return t('error.study_not_running')
    case 'activity_not_in_study':
      return t('error.activity_not_in_study')
    case 'participant_not_in_study':
      return t('error.participant_not_in_study')
    case 'participant_not_active':
      return t('error.participant_not_active')
    case 'prompt_request_pending':
      return t('error.prompt_request_pending')
    case 'forbidden':
      return t('error.forbidden')
    case 'validation_error':
      return t('error.validation')
    default:
      return t('error.generic')
  }
}

export const promptRequestKeys = {
  all: (studyId: string) => ['studies', studyId, 'promptRequests'] as const,
  list: (studyId: string, activityId?: string) =>
    [...promptRequestKeys.all(studyId), activityId ?? 'all'] as const,
}

// Fetch recent ad-hoc prompt requests, optionally filtered to one activity.
async function fetchPromptRequests(
  studyId: string,
  activityId?: string,
  limit = 100,
): Promise<PromptRequest[]> {
  const { data, error, response } = await client.GET('/studies/{study_id}/prompt-requests', {
    params: {
      path: { study_id: studyId },
      query: activityId ? { activity_id: activityId, limit } : { limit },
    },
  })
  if (data) {
    return data
  }
  throw toApiError(error, response)
}

// Poll every 5s while any request is still pending so the researcher sees scheduler results live.
export function usePromptRequests(
  studyId: string | undefined,
  activityId?: string,
  enabled = true,
) {
  return useQuery({
    queryKey: promptRequestKeys.list(studyId ?? '', activityId),
    queryFn: () => fetchPromptRequests(studyId as string, activityId),
    enabled: Boolean(studyId) && enabled,
    refetchInterval: (query) => {
      const hasPending = query.state.data?.some((item) => item.status === 'pending')
      return hasPending ? 5000 : false
    },
  })
}

// Dispatch an immediate prompt request for a batch of active participants.
export function useCreatePromptRequests(studyId: string) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (body: PromptRequestCreate) => {
      const { data, error, response } = await client.POST('/studies/{study_id}/prompt-requests', {
        params: { path: { study_id: studyId } },
        body,
      })
      if (data) {
        return data
      }
      throw toApiError(error, response)
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: promptRequestKeys.all(studyId) })
    },
  })
}
