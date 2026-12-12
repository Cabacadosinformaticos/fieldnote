// Participants directory page (/estudos/:studyId/participantes).
// Lists study participants with status filters, search, pending code approvals,
// and a 4-day rolling adherence summary table.
import { useMemo, useState } from 'react'
import '../../styles/participants.css'
import { Link, useParams } from 'react-router-dom'
import {
  participantFilterCount,
  participantDisplayState,
  participantFilters,
  participantsKeys,
  searchParticipants,
  useApprovals,
  useCanReadIdentity,
  useParticipants,
  useStudy,
  type FilterKey,
} from '../../api/participants'
import { useStudyLiveRefresh } from '../../api/entries'
import { addDays, todayInTimezone, useStudyRole } from '../../api/studies'
import { studyWriteReasonMessage, useStudyWritable } from '../../api/studyAccess'
import ParticipantsTable, {
  type ParticipantRow,
} from '../../components/participants/ParticipantsTable'
import ParticipantsTabs from '../../components/participants/ParticipantsTabs'
import {
  AlertTriangleIcon,
  SearchIcon,
  TicketIcon,
  UserPlusIcon,
} from '../../components/participants/icons'
import { t } from '../../i18n/participants'

// Four empty cells reused across rows that have no adherence data yet (saves per-row allocations).
const EMPTY_DAYS = [null, null, null, null]

/**
 * Main participants tab: fetches the roster, computes the trailing 4-day window
 * in the study's timezone, and wires filter/search state into ParticipantsTable.
 */
export default function ParticipantsPage() {
  const { studyId = '' } = useParams<{ studyId: string }>()
  const [filter, setFilter] = useState<FilterKey>('all')
  const [query, setQuery] = useState('')

  const participants = useParticipants(studyId)
  const studyQuery = useStudy(studyId)
  const approvals = useApprovals(studyId)
  const canReadIdentity = useCanReadIdentity(studyId)
  const role = useStudyRole(studyId)
  const write = useStudyWritable(studyId, 'member')
  // Refresh automatically when participants join, withdraw, or answer via SSE.
  useStudyLiveRefresh(studyId, [participantsKeys.root])
  const list = participants.data

  // Status filter runs before text search so the memo skips irrelevant rows early.
  const filtered = useMemo(
    () =>
      searchParticipants(
        filter === 'all'
          ? list ?? []
          : (list ?? []).filter((item) => participantDisplayState(item) === filter),
        query,
      ),
    [list, filter, query],
  )

  // Convert "today" using the study timezone rather than browser local time.
  const timeZone = studyQuery.data?.timezone ?? 'Europe/Lisbon'
  const today = todayInTimezone(timeZone)

  // The last four study days, ending today (or the study end once it has ended).
  const dayColumns = useMemo(() => {
    const startsOn = studyQuery.data?.starts_on
    if (!startsOn) {
      return []
    }
    const endsOn = studyQuery.data?.ends_on
    // Clamp the window anchor so pre-start studies show the start and closed studies freeze on ends_on.
    let last = today
    if (last < startsOn) {
      last = startsOn
    }
    if (endsOn && last > endsOn) {
      last = endsOn
    }
    const days: string[] = []
    for (let offset = 3; offset >= 0; offset -= 1) {
      const date = addDays(last, -offset)
      if (date >= startsOn && (!endsOn || date <= endsOn)) {
        days.push(date)
      }
    }
    return days
  }, [studyQuery.data?.starts_on, studyQuery.data?.ends_on, today])

  // Align each participant's recent adherence array with the exact 4 dates in dayColumns.
  const rows: ParticipantRow[] = useMemo(
    () =>
      filtered.map((participant) => {
        const state = participantDisplayState(participant)
        // Only participants who actually entered the study can have prompt history.
        const hasData = state === 'active' || state === 'withdrawn' || state === 'removed'
        if (!hasData || dayColumns.length === 0) {
          return { ...participant, days: EMPTY_DAYS }
        }
        const recent = participant.adherence_recent ?? []
        const days = dayColumns.map((date) => {
          const match = recent.find((item) => item.date === date)
          return match ? { answered: match.answered, sent: match.sent } : null
        })
        return { ...participant, days }
      }),
    [dayColumns, filtered],
  )

  const base = `/estudos/${studyId}/participantes`
  const waiting = approvals.data?.length ?? 0
  const blockedMessage =
    !write.isLoading && !write.writable ? studyWriteReasonMessage(write.reason) : ''

  return (
    <div className="pts-page">
      <header className="pts-page-head">
        <div>
          <h1 className="page-title">{t('area.title')}</h1>
          <p className="sub pts-lead">{t('area.subtitle')}</p>
        </div>
        {write.writable ? (
          <Link className="btn btn-p" to={`${base}/adicionar`}>
            <UserPlusIcon />
            {t('action.addParticipants')}
          </Link>
        ) : (
          <button
            type="button"
            className="btn btn-p"
            disabled
            title={blockedMessage || undefined}
          >
            <UserPlusIcon />
            {t('action.addParticipants')}
          </button>
        )}
      </header>

      {blockedMessage ? (
        <div className="pts-warning-box" role="status">
          <AlertTriangleIcon />
          <div>
            <strong>{blockedMessage}</strong>
          </div>
        </div>
      ) : null}

      <ParticipantsTabs studyId={studyId} waitingCount={waiting} />

      {waiting > 0 ? (
        <div className="pts-waiting">
          <span className="pts-waiting-icon">
            <TicketIcon />
          </span>
          <p>
            <strong>
              {t(
                waiting === 1 ? 'list.waitingBanner' : 'list.waitingBannerPlural',
                { count: waiting },
              )}
            </strong>
            <span>{t('list.waitingBannerNote')}</span>
          </p>
          <Link className="btn btn-sm" to={`${base}/codigos`}>
            {t('list.review')}
          </Link>
        </div>
      ) : null}

      <section className="pts-list">
        {participants.isError ? (
          <div className="card pts-state">
            <p>{t('list.error')}</p>
            <button type="button" className="btn btn-sm" onClick={() => participants.refetch()}>
              {t('list.retry')}
            </button>
          </div>
        ) : participants.isLoading ? (
          <div className="card pts-state">
            <p>{t('list.loading')}</p>
          </div>
        ) : !list || list.length === 0 ? (
          <div className="card pts-state">
            <p>{t('list.emptyAll')}</p>
          </div>
        ) : (
          <>
            <div className="pts-list-toolbar">
              <div
                className="pts-filters"
                // Toggle group: aria-pressed on each button tracks the active status filter.
                role="group"
                aria-label={t('list.filterLabel')}
              >
                {participantFilters.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className={filter === item.key ? 'pts-filter is-active' : 'pts-filter'}
                    aria-pressed={filter === item.key}
                    onClick={() => setFilter(item.key)}
                  >
                    {t(item.labelKey)}
                    <span className="pts-filter-count">
                      {participantFilterCount(list, item.key)}
                    </span>
                  </button>
                ))}
              </div>
              <label className="pts-search">
                <SearchIcon />
                <span
                  // Keep an accessible label even though visually only the placeholder shows.
                  className="sr-only"
                >
                  {t('list.searchLabel')}
                </span>
                <input
                  type="search"
                  value={query}
                  placeholder={t('list.searchPlaceholder')}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
            </div>

            <ParticipantsTable
              studyId={studyId}
              studyTitle={studyQuery.data?.title}
              rows={rows}
              dayColumns={dayColumns}
              studyStart={studyQuery.data?.starts_on ?? null}
              today={today}
              timeZone={timeZone}
              canReadIdentity={canReadIdentity}
              canManage={role.canManage}
              writable={write.writable}
            />

            <div className="pts-list-notes">
              <div className="pts-legend">
                <span className="pts-legend-title">{t('list.legendTitle')}</span>
                <span>
                  <i className="pts-key is-answered" /> {t('list.legend75')}
                </span>
                <span>
                  <i className="pts-key is-pending" /> {t('list.legend50')}
                </span>
                <span>
                  <i className="pts-key is-expired" /> {t('list.legendBelow')}
                </span>
              </div>
              <p className="pts-list-summary">
                {list?.length === 1
                  ? t('list.footerCountOne')
                  : t('list.footerCount', { count: list?.length ?? 0 })}
              </p>
            </div>
          </>
        )}
      </section>
    </div>
  )
}
