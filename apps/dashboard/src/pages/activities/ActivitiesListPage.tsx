// Activities list page for a study: displays the daily participant effort bar,
// activity cards, and modals for templates and immediate "send now" prompts.

import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { InfoIcon, MapPinIcon, PencilIcon, PlusIcon, WarningIcon } from '../../components/activities/ActivityIcons'
import SaveTemplateDialog from '../../components/activities/SaveTemplateDialog'
import SendNowDialog from '../../components/activities/SendNowDialog'
import TemplatePickerDialog from '../../components/activities/TemplatePickerDialog'
import TypeIcon from '../../components/activities/TypeIcon'
import {
  activitiesErrorMessage,
  scaleBounds,
  shortTime,
  useActivities,
  type Activity,
  type ActivityCaptureType,
} from '../../api/activities'
import { studiesErrorMessage, useStudy } from '../../api/studies'
import { studyWriteReasonMessage, useStudyWritable } from '../../api/studyAccess'
import { t as templateT } from '../../i18n/activityTemplates'
import { t, type ActivitiesKey } from '../../i18n/activities'
import '../../styles/activities.css'
import '../../styles/templates.css'

// Maps non-scale capture types to their pt-PT chip label keys.
const typeLabels: Record<Exclude<ActivityCaptureType, 'scale'>, ActivitiesKey> = {
  photo: 'type.photo',
  text: 'type.text',
  video: 'type.video',
  audio: 'type.audio',
  choice: 'type.choice',
  drawing: 'type.drawing',
}

// Three alternating accent tones cycled across activity badges and effort segments.
const tones = ['blue', 'teal', 'amber'] as const

// Pick a deterministic CSS tone class by list position (A1, A2, A3, ...).
function toneClass(index: number) {
  return `ac-tone-${tones[index % tones.length]}`
}

// Type guard narrowing API `entry_types` strings to supported capture types.
function isCaptureType(value: string): value is ActivityCaptureType {
  return (
    value === 'photo' ||
    value === 'text' ||
    value === 'video' ||
    value === 'audio' ||
    value === 'scale' ||
    value === 'choice' ||
    value === 'drawing'
  )
}

// Format the chip label for a capture type; scale chips include the computed min-max bounds.
function typeLabel(activity: Activity, type: ActivityCaptureType): string {
  if (type === 'scale') {
    const scaleType = activity.options?.scale_type
    const kind =
      scaleType === 'slider'
        ? 'bar'
        : scaleType === 'faces'
          ? 'faces'
          : scaleType === 'text'
            ? 'text'
            : 'number'
    const { low, high } = scaleBounds(kind, activity.options?.points ?? 7)
    return t('type.scaleRange', { low, high })
  }

  return t(typeLabels[type])
}

// Study activities overview and launchpad for creating, editing, templating, or sending prompts.
export default function ActivitiesListPage() {
  const { studyId = '' } = useParams<{ studyId: string }>()
  const basePath = `/estudos/${studyId}/atividades`
  const studyQuery = useStudy(studyId)
  const activitiesQuery = useActivities(studyId)
  const write = useStudyWritable(studyId)
  const study = studyQuery.data
  const activities = activitiesQuery.data ?? []
  const maxRequestsPerDay = study?.max_prompts_per_day ?? 0
  // Aggregate daily prompt count and participant burden across all configured activities.
  const requestsPerDay = activities.reduce(
    (total, activity) => total + activity.prompts_per_day,
    0,
  )
  const totalMinutes = activities.reduce(
    (total, activity) => total + activity.expected_minutes * activity.prompts_per_day,
    0,
  )
  const minutesBreakdown = activities
    .map((activity) =>
      activity.prompts_per_day === 1
        ? String(activity.expected_minutes)
        : `${activity.prompts_per_day} × ${activity.expected_minutes}`,
    )
    .join(' + ')
  const breakdown = activities.map((activity) => activity.prompts_per_day).join(' + ')
  const loading = studyQuery.isLoading || activitiesQuery.isLoading
  const error = studyQuery.error ?? activitiesQuery.error ?? null
  const errorMessage = studyQuery.error
    ? studiesErrorMessage(studyQuery.error)
    : activitiesQuery.error
      ? activitiesErrorMessage(activitiesQuery.error)
      : ''
  const blockedMessage = !write.isLoading && !write.writable ? studyWriteReasonMessage(write.reason) : ''
  // Only active, running studies with write permission allow ad-hoc "send now" prompts.
  const canSendNow = write.writable && study?.status === 'running'
  const [sendActivity, setSendActivity] = useState<Activity | null>(null)
  const [templateActivity, setTemplateActivity] = useState<Activity | null>(null)
  const [showTemplatePicker, setShowTemplatePicker] = useState(false)

  // Accessibility: the effort bar uses role="img" with a combined summary aria-label,
  // disabled read-only buttons explain why via `title`, and icon links have per-activity labels.
  // Yes, each bar segment uses flexGrow: minutes so zero-effort activities collapse cleanly.
  return (
    <div className="ac-page">
      <header className="ac-header">
        <div className="ac-header-copy">
          <h1 className="ac-title">{t('list.title')}</h1>
          <p className="ac-subtitle">{t('list.subtitle')}</p>
        </div>
        <div className="ac-header-actions">
          <button
            type="button"
            className="btn"
            onClick={() => setShowTemplatePicker(true)}
          >
            {templateT('picker.title')}
          </button>
          {write.writable ? (
            <Link className="btn btn-p" to={`${basePath}/nova`}>
              <PlusIcon />
              {t('list.new')}
            </Link>
          ) : (
            <button
              type="button"
              className="btn btn-p"
              disabled
              title={blockedMessage || undefined}
            >
              <PlusIcon />
              {t('list.new')}
            </button>
          )}
        </div>
      </header>

      {blockedMessage ? (
        <div className="ac-warning-box" role="status">
          <WarningIcon />
          <span>{blockedMessage}</span>
        </div>
      ) : null}

      {error ? (
        <div className="ac-warning-box" role="alert">
          <span>{errorMessage}</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              void studyQuery.refetch()
              void activitiesQuery.refetch()
            }}
          >
            {t('state.retry')}
          </button>
        </div>
      ) : null}

      {loading ? <p className="ac-empty">{t('state.loading')}</p> : null}

      <section className="card ac-effort-card" aria-label={t('list.effortTitle')}>
        <div className="ac-effort-head">
          <div className="ac-effort-copy">
            <h2 className="h2">{t('list.effortTitle')}</h2>
            <p className="ac-sub">
              {activities.length > 0
                ? t('list.effortSubtitle', {
                    breakdown: minutesBreakdown,
                    total: totalMinutes,
                  })
                : t('list.effortSubtitleEmpty')}
            </p>
          </div>
          <div className="ac-effort-total">
            <span className="ac-effort-value">{t('list.effortTotal', { total: totalMinutes })}</span>
            <span className="ac-sub">{t('common.perDay')}</span>
          </div>
        </div>

        <div
          className="ac-effort-bar"
          role="img"
          aria-label={activities
            .map((activity, index) =>
              t('list.effortAria', {
                code: `A${index + 1}`,
                minutes: activity.expected_minutes * activity.prompts_per_day,
              }),
            )
            .join(', ')}
        >
          {activities.map((activity, index) => {
            const minutes = activity.expected_minutes * activity.prompts_per_day
            return (
              <span
                key={activity.id}
                className={`ac-effort-segment ${toneClass(index)}${
                  index === 0 ? ' ac-effort-segment-first' : ''
                }${index === activities.length - 1 ? ' ac-effort-segment-last' : ''}`}
                style={{ flexGrow: minutes, flexBasis: 0 }}
              >
                {t('list.effortSegment', { code: `A${index + 1}`, minutes })}
              </span>
            )
          })}
        </div>

        <div className="ac-effort-legend">
          {activities.map((activity, index) => {
            const minutes = activity.expected_minutes * activity.prompts_per_day
            return (
              <span key={activity.id}>
                {t(
                  activity.prompts_per_day === 1 ? 'list.effortLegendOne' : 'list.effortLegendMany',
                  {
                    code: `A${index + 1}`,
                    requests: activity.prompts_per_day,
                    minutes: activity.expected_minutes,
                  },
                )}
                <b>{t('list.effortTotal', { total: minutes })}</b>
              </span>
            )
          })}
          <span className="ac-muted">{t('list.effortNote')}</span>
        </div>

        <div className="ac-info-box">
          <InfoIcon />
          <span>
            {requestsPerDay === maxRequestsPerDay
              ? t(
                  requestsPerDay === 1 ? 'list.effortLimitOnePrefix' : 'list.effortLimitPrefix',
                  { count: requestsPerDay, breakdown, max: maxRequestsPerDay },
                )
              : t(
                  requestsPerDay === 1
                    ? 'list.effortLimitOneDifferentPrefix'
                    : 'list.effortLimitDifferentPrefix',
                  { count: requestsPerDay, breakdown, max: maxRequestsPerDay },
                )}
            <Link to={`/estudos/${studyId}/definicoes`}>{t('list.effortLimitLink')}</Link>
            {t('list.effortLimitSuffix')}
          </span>
        </div>
      </section>

      <section className="ac-activity-list" aria-label={t('list.title')}>
        {activities.map((activity, index) => {
          const types = activity.entry_types.filter(isCaptureType)

          return (
            <article className="card ac-activity-card" key={activity.id}>
              <div className="ac-activity-head">
                <div className="ac-activity-heading">
                  <span
                    className={`ac-activity-badge ${toneClass(index)}`}
                    aria-label={t('list.activityAria', { code: `A${index + 1}` })}
                  >
                    A{index + 1}
                  </span>
                  <div className="ac-activity-copy">
                    <h2 className="h2">{activity.title}</h2>
                    <p className="ac-sub ac-activity-description">
                      {activity.instructions ?? t('list.noInstructions')}
                    </p>
                  </div>
                </div>
                <div className="ac-activity-actions">
                  {canSendNow ? (
                    <button
                      type="button"
                      className="btn btn-sm btn-p"
                      aria-label={t('sendNow.buttonAria', { title: activity.title })}
                      onClick={() => setSendActivity(activity)}
                    >
                      {t('sendNow.button')}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setTemplateActivity(activity)}
                  >
                    {templateT('save.button')}
                  </button>
                  {write.writable ? (
                    <Link
                      className="btn btn-sm ac-activity-edit"
                      to={`${basePath}/${activity.id}`}
                      aria-label={t('list.editAria', { title: activity.title })}
                    >
                      <PencilIcon width={16} height={16} />
                      {t('common.edit')}
                    </Link>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-sm ac-activity-edit"
                      disabled
                      title={blockedMessage || undefined}
                      aria-label={t('list.editAria', { title: activity.title })}
                    >
                      <PencilIcon width={16} height={16} />
                      {t('common.edit')}
                    </button>
                  )}
                </div>
              </div>

              <div className="ac-type-row" aria-label={t('list.typesAria')}>
                {types.map((type) => (
                  <span className="ac-type-chip" key={type}>
                    <TypeIcon type={type} size={14} />
                    {typeLabel(activity, type)}
                  </span>
                ))}
              </div>

              <dl className="ac-activity-details">
                <div className="ac-detail">
                  <dt>{t('list.details.window')}</dt>
                  <dd className="mono">
                    {t('list.windowValue', {
                      start: shortTime(activity.window_start),
                      end: shortTime(activity.window_end),
                    })}
                  </dd>
                </div>
                <div className="ac-detail">
                  <dt>{t('list.details.requests')}</dt>
                  <dd>{activity.prompts_per_day}</dd>
                </div>
                <div className="ac-detail">
                  <dt>{t('list.details.gap')}</dt>
                  <dd>{t('list.gapValue', { minutes: activity.min_gap_minutes })}</dd>
                </div>
                <div className="ac-detail">
                  <dt>{t('list.details.effort')}</dt>
                  <dd>{t('list.effortValue', { minutes: activity.expected_minutes })}</dd>
                </div>
                <div className="ac-detail">
                  <dt>{t('list.details.location')}</dt>
                  <dd>
                    {activity.capture_location ? (
                      <span className="ac-location-on">
                        <MapPinIcon width={16} height={16} />
                        {t('list.locationRequested')}
                      </span>
                    ) : (
                      t('list.locationNotRequested')
                    )}
                  </dd>
                </div>
                <div className="ac-detail">
                  <dt>{t('list.details.free')}</dt>
                  <dd>
                    {activity.allow_free_entries
                      ? t('list.freeYes', { max: activity.max_free_entries_per_day ?? 0 })
                      : t('list.freeNo')}
                  </dd>
                </div>
              </dl>
            </article>
          )
        })}

        {!loading && !error && activities.length === 0 ? (
          <p className="ac-empty">{t('list.empty')}</p>
        ) : null}
      </section>

      {sendActivity ? (
        <SendNowDialog
          studyId={studyId}
          activity={sendActivity}
          timezone={study?.timezone ?? 'Europe/Lisbon'}
          onClose={() => setSendActivity(null)}
        />
      ) : null}
      {templateActivity ? (
        <SaveTemplateDialog
          key={templateActivity.id}
          studyId={studyId}
          activity={templateActivity}
          onClose={() => setTemplateActivity(null)}
          onOpenTemplates={() => {
            setTemplateActivity(null)
            setShowTemplatePicker(true)
          }}
        />
      ) : null}
      {showTemplatePicker ? (
        <TemplatePickerDialog
          studyId={studyId}
          onClose={() => setShowTemplatePicker(false)}
        />
      ) : null}
    </div>
  )
}
