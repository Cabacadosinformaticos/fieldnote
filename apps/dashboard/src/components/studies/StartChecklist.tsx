// Pre-flight readiness checklist shown on draft studies (creation preview and overview start gate).

import { useId } from 'react'
import { Link } from 'react-router-dom'
import {
  formatDate,
  formatStartMissingList,
  studiesErrorMessage,
  styleLabel,
  type Study,
} from '../../api/studies'
import { t } from '../../i18n/studies'
import '../../styles/studies.css'
import { CheckIcon } from '../icons'
import { evaluateStartChecklist } from './format'

/** Inclusive calendar day count between startsOn and endsOn, or null if missing/inverted. */
function daysBetween(startsOn: string | null, endsOn: string | null): number | null {
  if (!startsOn || !endsOn || endsOn < startsOn) {
    return null
  }
  return (
    Math.round(
      // + 1 para incluir o primeiro e o último dia no total
      (Date.parse(`${endsOn}T00:00:00Z`) - Date.parse(`${startsOn}T00:00:00Z`)) / 86_400_000,
    ) + 1
  )
}

/** Single checklist item with done/todo badge, description, and optional deep link to fix it. */
function ChecklistRow({
  done,
  title,
  detail,
  clamp,
  action,
}: {
  done: boolean
  title: string
  detail: string
  clamp?: boolean
  action?: { to: string; label: string }
}) {
  return (
    <li className="st-checklist-item">
      <span
        className={
          done ? 'st-check-icon st-check-icon-done' : 'st-check-icon st-check-icon-todo'
        }
        aria-hidden="true"
      >
        {done ? <CheckIcon width={14} height={14} /> : <strong>!</strong>}
      </span>
      <span className="st-checklist-copy">
        <span className="st-checklist-title">{title}</span>
        <span
          className={
            clamp ? 'st-checklist-detail st-checklist-detail-clamp' : 'st-checklist-detail'
          }
        >
          {detail}
        </span>
        {action ? (
          <Link className="st-link st-checklist-link" to={action.to}>
            {action.label}
          </Link>
        ) : null}
      </span>
    </li>
  )
}

export type StartChecklistProps = {
  title: string
  startsOn: string | null
  endsOn: string | null
  today: string
  scheduleStyle: Study['schedule_style']
  maxPerDay: number
  activityCount: number
  activitiesLoading?: boolean
  consentText: string | null
  studyId?: string
  showSettingsLink?: boolean
  showStartAction?: boolean
  canStart?: boolean
  onStart?: () => void
  starting?: boolean
  startError?: unknown
  startDisabledReason?: string
  layout?: 'vertical' | 'wide'
}

/**
 * Evaluates whether a draft study satisfies all backend start conditions (title & valid dates,
 * >= 1 activity, non-empty consent) and optionally renders the "Start study" action with aria-describedby.
 */
export default function StartChecklist({
  title,
  startsOn,
  endsOn,
  today,
  scheduleStyle,
  maxPerDay,
  activityCount,
  activitiesLoading = false,
  consentText,
  studyId,
  showSettingsLink = false,
  showStartAction = false,
  canStart = false,
  onStart,
  starting = false,
  startError,
  startDisabledReason,
  layout = 'vertical',
}: StartChecklistProps) {
  // Tie the Start button to the explanatory note below it so screen readers hear why it's disabled.
  const noteId = useId()
  const evaluation = evaluateStartChecklist({
    title,
    startsOn,
    endsOn,
    today,
    activityCount,
    consentText,
  })
  const studyDays = daysBetween(startsOn, endsOn)

  let titleDatesDetail: string
  if (!evaluation.hasTitle) {
    titleDatesDetail = t('new.checklist.titleMissing')
  } else if (evaluation.datesInvalid) {
    titleDatesDetail = t('new.checklist.datesInvalid')
  } else if (evaluation.datesInPast) {
    titleDatesDetail = t('new.checklist.datesPast')
  } else if (studyDays === null) {
    titleDatesDetail = t('new.checklist.titleDatesDetailUnknown', {
      start: formatDate(startsOn),
      end: formatDate(endsOn),
    })
  } else {
    titleDatesDetail = t('new.checklist.titleDatesDetail', {
      start: formatDate(startsOn),
      end: formatDate(endsOn),
      days: studyDays,
    })
  }

  let activitiesDetail: string
  if (activitiesLoading) {
    activitiesDetail = t('state.loading')
  } else if (evaluation.activitiesDone) {
    activitiesDetail =
      activityCount === 1
        ? t('new.checklist.activitiesOne')
        : t('new.checklist.activitiesCount', { count: activityCount })
  } else if (studyId) {
    activitiesDetail = t('new.checklist.activitiesMissingSaved')
  } else {
    activitiesDetail = t('new.checklist.activitiesMissing')
  }

  const trimmedConsent = consentText?.trim() ?? ''
  const consentDetail = evaluation.consentDone
    ? trimmedConsent
    : t('new.checklist.consentMissing')

  const buttonReady =
    evaluation.ready && !activitiesLoading && !startDisabledReason && Boolean(onStart)

  let actionNote: string
  if (startDisabledReason) {
    actionNote = startDisabledReason
  } else if (activitiesLoading) {
    actionNote = t('state.loading')
  } else if (evaluation.ready) {
    actionNote = t('start.readyHint')
  } else {
    actionNote = t('start.missingHint', {
      missing: formatStartMissingList(evaluation.missingTokens),
    })
  }

  return (
    <section
      className={
        layout === 'wide'
          ? 'card st-checklist-card st-checklist-wide'
          : 'card st-checklist-card'
      }
      aria-label={t('new.checklist.title')}
    >
      <h2 className="h2">{t('new.checklist.title')}</h2>
      <ul className="st-checklist">
        <ChecklistRow
          done={evaluation.titleAndDatesDone}
          title={t('new.checklist.titleDates')}
          detail={titleDatesDetail}
          action={
            !evaluation.titleAndDatesDone && studyId && showSettingsLink
              ? { to: `/estudos/${studyId}/definicoes`, label: t('new.checklist.openSettings') }
              : undefined
          }
        />
        <ChecklistRow
          done
          title={t('new.checklist.calendar')}
          detail={t('new.checklist.calendarDetail', {
            style: styleLabel(scheduleStyle),
            max: maxPerDay,
          })}
        />
        <ChecklistRow
          done={!activitiesLoading && evaluation.activitiesDone}
          title={t('new.checklist.activities')}
          detail={activitiesDetail}
          action={
            !activitiesLoading && !evaluation.activitiesDone && studyId
              ? { to: `/estudos/${studyId}/atividades`, label: t('new.addActivities') }
              : undefined
          }
        />
        <ChecklistRow
          done={evaluation.consentDone}
          title={t('new.checklist.consent')}
          detail={consentDetail}
          clamp={evaluation.consentDone}
          action={
            !evaluation.consentDone && studyId && showSettingsLink
              ? { to: `/estudos/${studyId}/definicoes`, label: t('new.checklist.openSettings') }
              : undefined
          }
        />
      </ul>

      {showStartAction ? (
        <div className="st-checklist-action">
          {startError ? (
            // Announce API start-gate failures immediately without moving focus.
            <span className="st-field-error" role="alert">
              {studiesErrorMessage(startError)}
            </span>
          ) : null}
          {canStart ? (
            <>
              <button
                type="button"
                className={
                  buttonReady ? 'st-btn st-btn-primary st-btn-lg' : 'st-btn st-btn-off st-btn-lg'
                }
                disabled={!buttonReady || starting}
                aria-describedby={noteId}
                onClick={onStart}
              >
                {starting ? t('new.starting') : t('new.start')}
              </button>
              <span id={noteId} className="st-field-help">
                {actionNote}
              </span>
            </>
          ) : (
            <span className="st-field-help">{t('start.onlyPrincipal')}</span>
          )}
        </div>
      ) : null}
    </section>
  )
}
