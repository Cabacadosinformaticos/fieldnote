// Live status list of ad-hoc prompt requests sent from SendNowDialog.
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

// The scheduler stores a reason code when the CSP cannot place a request. Showing the code as
// text tells the researcher what to change (availability, gap, daily or slot limit) instead of
// a generic failure. Codes not listed here (for example search_cut) use the unknown text.
// Backend unplanned_reason enum -> pt-PT explanation key.
const reasonKeys: Record<string, ActivitiesKey> = {
  outside_availability: 'promptRequests.reason.outside_availability',
  min_gap_infeasible: 'promptRequests.reason.min_gap_infeasible',
  daily_cap: 'promptRequests.reason.daily_cap',
  slot_cap: 'promptRequests.reason.slot_cap',
  not_active: 'promptRequests.reason.not_active',
}

// Resolve a localized explanation for why the scheduler left a request unplanned.
function reasonText(reason: string | null | undefined): string {
  if (reason && reason in reasonKeys) {
    return t(reasonKeys[reason])
  }
  return t('promptRequests.reason.unknown')
}

// Derive badge tone and localized time/reason label for each prompt request status.
function statusMeta(
  item: PromptRequest,
  timezone: string,
): { tone: 'wa' | 'pr' | 'ok' | 'da'; label: string } {
  if (item.status === 'pending') {
    return { tone: 'wa', label: t('promptRequests.status.pending') }
  }
  // planned: the scheduler found a time. sent_at is set only after the notification went out.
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

// Renders recent "send now" requests for one activity with auto-polling while any item is pending.
export default function PromptRequestList({
  studyId,
  activityId,
  timezone,
}: PromptRequestListProps) {
  // The hook refetches every 5 s while a request is pending, so rows change from pending to
  // planned or unplanned without the researcher reloading the page.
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
