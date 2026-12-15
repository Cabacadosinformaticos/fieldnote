// Studies index page (/estudos).
// Lists all studies the researcher belongs to, grouped behind status filter tabs
// with phase-specific actions on each card.
import { useState } from 'react'
import { Link } from 'react-router-dom'
import StudyStatusPill from '../../components/studies/StudyStatusPill'
import { PlusIcon } from '../../components/studies/StudyIcons'
import { formatDateRange } from '../../components/studies/format'
import {
  studiesErrorMessage,
  useStudies,
  useStudyCard,
  type StudyListItem,
  type StudyMetricKind,
  type StudyStatus,
} from '../../api/studies'
import { t, type StudiesKey } from '../../i18n/studies'
import '../../styles/studies.css'

type Filter = 'all' | StudyStatus

const filters: { id: Filter; labelKey: StudiesKey }[] = [
  { id: 'all', labelKey: 'list.filter.all' },
  { id: 'ongoing', labelKey: 'status.ongoing' },
  { id: 'draft', labelKey: 'status.draft' },
  { id: 'finished', labelKey: 'status.finished' },
]

const metricLabel: Record<StudyMetricKind, StudiesKey> = {
  participants: 'list.metric.participants',
  entries: 'list.metric.entries',
  adherence: 'list.metric.adherence',
  adherenceFinal: 'list.metric.adherenceFinal',
  adherenceDraft: 'list.metric.adherenceDraft',
}

/** Renders a single study card with derived schedule/metric summary and phase actions. */
function StudyCard({ study }: { study: StudyListItem }) {
  const summary = useStudyCard(study)
  const isTeam = summary.kind === 'team'

  return (
    <article className={isTeam ? 'st-study-card st-study-card-team' : 'st-study-card'}>
      <div className="st-study-main">
        <div className="st-pill-row">
          <StudyStatusPill phase={summary.phase} />
          {isTeam ? (
            <span className="st-tag st-tag-team">{t('list.kind.team')}</span>
          ) : null}
          {summary.role ? (
            <span className="st-tag">{t(`role.${summary.role}`)}</span>
          ) : null}
        </div>
        <h2 className="st-study-title">{summary.title}</h2>
        <p className="st-study-description">{summary.description}</p>
        <div className="st-study-meta">
          {!isTeam ? (
            <span>
              {study.starts_on || study.ends_on
                ? formatDateRange(study.starts_on, study.ends_on)
                : summary.period}
            </span>
          ) : null}
          <span>{summary.schedule}</span>
        </div>
      </div>

      {!isTeam ? (
        <div className="st-study-metrics">
          {summary.metrics.map((metric) => (
            <div className="st-study-metric" key={metric.kind}>
              <span className="st-metric-label">{t(metricLabel[metric.kind])}</span>
              <span className="st-metric-value">{metric.value}</span>
              <span className="st-metric-note">{metric.note}</span>
            </div>
          ))}
        </div>
      ) : null}

      <div className="st-study-actions">
        {isTeam ? (
          <>
            <Link className="st-btn st-btn-primary" to={`/estudos/${summary.id}/diario`}>
              {t('list.openDiary')}
            </Link>
            {summary.phase === 'closed' ? (
              <Link className="st-btn st-btn-ghost" to={`/estudos/${summary.id}/exportar`}>
                {t('list.exportData')}
              </Link>
            ) : (
              <Link className="st-btn st-btn-ghost" to={`/estudos/${summary.id}/telemoveis`}>
                {t('list.teamDevices')}
              </Link>
            )}
          </>
        ) : (
          <>
            {summary.phase === 'running' ||
            summary.phase === 'upcoming' ||
            summary.phase === 'overdue' ? (
              // Upcoming and overdue studies still live in overview/entries until explicitly closed.
              <>
                <Link className="st-btn st-btn-primary" to={`/estudos/${summary.id}/visao-geral`}>
                  {t('list.openOverview')}
                </Link>
                <Link className="st-btn st-btn-ghost" to={`/estudos/${summary.id}/registos`}>
                  {t('list.viewEntries')}
                </Link>
              </>
            ) : null}

            {summary.phase === 'draft' ? (
              <Link className="st-btn st-btn-ghost" to={`/estudos/${summary.id}/definicoes`}>
                {t('list.continueEditing')}
              </Link>
            ) : null}

            {summary.phase === 'closed' ? (
              <>
                <Link className="st-btn st-btn-ghost" to={`/estudos/${summary.id}/visao-geral`}>
                  {t('list.viewResults')}
                </Link>
                <Link className="st-btn st-btn-ghost" to={`/estudos/${summary.id}/exportar`}>
                  {t('list.exportData')}
                </Link>
              </>
            ) : null}
          </>
        )}
      </div>
    </article>
  )
}

/** Top-level studies directory with status filter tabs and empty/error states. */
export default function StudiesListPage() {
  const [filter, setFilter] = useState<Filter>('all')
  const studiesQuery = useStudies()
  const studies = studiesQuery.data ?? []

  // UI tabs call them ongoing/finished while the API status enum is running/closed.
  const counts = {
    all: studies.length,
    ongoing: studies.filter((study) => study.status === 'running').length,
    draft: studies.filter((study) => study.status === 'draft').length,
    finished: studies.filter((study) => study.status === 'closed').length,
  }

  const visible =
    filter === 'all'
      ? studies
      : studies.filter((study) =>
          filter === 'ongoing'
            ? study.status === 'running'
            : filter === 'draft'
              ? study.status === 'draft'
              : study.status === 'closed',
        )

  return (
    <div className="st-page">
      <header className="st-page-header st-page-header-split">
        <div className="st-header-copy">
          <h1 className="st-title">{t('list.title')}</h1>
          <p className="st-subtitle">
            {t(counts.all === 1 ? 'list.subtitleOne' : 'list.subtitle', {
              count: counts.all,
              ongoing: counts.ongoing,
              draft: counts.draft,
              finishedLabel: t(
                counts.finished === 1 ? 'list.finishedOne' : 'list.finishedMany',
                { count: counts.finished },
              ),
            })}
          </p>
        </div>
        <Link className="st-btn st-btn-primary st-btn-lg" to="/estudos/novo">
          <PlusIcon />
          {t('list.newStudy')}
        </Link>
      </header>

      <div
        className="st-tabs"
        // Tablist semantics match the filter pills switching the visible study list below.
        role="tablist"
        aria-label={t('list.filter.label')}
      >
        {filters.map((item) => {
          const active = filter === item.id
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              className={active ? 'st-tab st-tab-active' : 'st-tab'}
              onClick={() => setFilter(item.id)}
            >
              {t(item.labelKey)}
              <span className="st-tab-count">{counts[item.id]}</span>
            </button>
          )
        })}
      </div>

      {studiesQuery.error ? (
        // Announce fetch failures immediately via alert role.
        <div className="st-note st-note-error" role="alert">
          <span>{studiesErrorMessage(studiesQuery.error)}</span>
          <button
            type="button"
            className="st-btn st-btn-ghost st-btn-xs"
            onClick={() => void studiesQuery.refetch()}
          >
            {t('state.retry')}
          </button>
        </div>
      ) : null}

      <div className="st-study-list">
        {studiesQuery.isLoading ? <p className="st-empty">{t('state.loading')}</p> : null}
        {visible.map((study) => (
          <StudyCard study={study} key={study.id} />
        ))}
        {!studiesQuery.isLoading && !studiesQuery.error && visible.length === 0 ? (
          <p className="st-empty">
            {t(filter === 'all' && studies.length === 0 ? 'list.emptyAll' : 'list.empty')}
          </p>
        ) : null}
      </div>
    </div>
  )
}
