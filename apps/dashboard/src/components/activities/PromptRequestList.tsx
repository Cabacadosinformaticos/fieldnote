import {
  promptRequestsErrorMessage,
  usePromptRequests,
  type PromptRequest,
} from '../../api/promptRequests'
import { timeLabel } from '../../api/studies'
import { t, type ActivitiesKey } from '../../i18n/activities'

type PromptRequestListProps = {
  studyId: string
  activityId: string
  timezone: string
}

const reasonKeys: Record<string, ActivitiesKey> = {
  outside_availability: 'promptRequests.reason.outside_availability',
  min_gap_infeasible: 'promptRequests.reason.min_gap_infeasible',
  daily_cap: 'promptRequests.reason.daily_cap',
  slot_cap: 'promptRequests.reason.slot_cap',
  not_active: 'promptRequests.reason.not_active',
}

function reasonText(reason: string | null | undefined): string {
  if (reason && reason in reasonKeys) {
    return t(reasonKeys[reason])
  }
  return t('promptRequests.reason.unknown')
}

function statusMeta(
  item: PromptRequest,
  timezone: string,
): { tone: 'wa' | 'pr' | 'ok' | 'da'; label: string } {
  if (item.status === 'pending') {
    return { tone: 'wa', label: t('promptRequests.status.pending') }
  }
  if (item.status === 'planned') {
    if (item.sent_at) {
      return {
        tone: 'ok',
        label: t('promptRequests.status.sent', { time: timeLabel(item.sent_at, timezone) }),
      }
    }
    return {
      tone: 'pr',
      label: t('promptRequests.status.scheduled', {
        time: timeLabel(item.scheduled_at ?? null, timezone),
      }),
    }
  }
  return {
    tone: 'da',
    label: t('promptRequests.status.unplanned', { reason: reasonText(item.reason) }),
  }
}

export default function PromptRequestList({
  studyId,
  activityId,
  timezone,
}: PromptRequestListProps) {
  const requestsQuery = usePromptRequests(studyId, activityId)
  const items = requestsQuery.data ?? []

  if (requestsQuery.isLoading) {
    return <p className="ac-sub">{t('state.loading')}</p>
  }

  if (requestsQuery.error) {
    return (
      <div className="ac-warning-box" role="alert">
        <span>{promptRequestsErrorMessage(requestsQuery.error)}</span>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => void requestsQuery.refetch()}
        >
          {t('state.retry')}
        </button>
      </div>
    )
  }

  if (items.length === 0) {
    return <p className="ac-sub">{t('promptRequests.empty')}</p>
  }

  return (
    <ul className="ac-prompt-request-list">
      {items.map((item) => {
        const meta = statusMeta(item, timezone)
        return (
          <li className="ac-prompt-request-row" key={item.id}>
            <span className="ac-prompt-request-alias mono">
              {item.participant_alias ?? t('sendNow.unknownParticipant')}
            </span>
            <span className={`pill ${meta.tone}`}>{meta.label}</span>
          </li>
        )
      })}
    </ul>
  )
}
