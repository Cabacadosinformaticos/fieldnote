// Participant detail page (/estudos/:studyId/participantes/:participantId).
// Pulls adherence, recent entries, guarded PII reveal, and lifecycle actions
// (re-inviting, withdrawing, and GDPR erasure requests) into one view.
import { useState } from 'react'
import '../../styles/participants.css'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { useEntries, useStudyLiveRefresh, type EntryType } from '../../api/entries'
import {
  ErasureRequestsApiError,
  useCancelErasureRequest,
  useCreateErasureRequest,
  useParticipantErasureRequest,
} from '../../api/erasureRequests'
import {
  buildAdherenceView,
  entryRouteKey,
  participantLabel,
  ParticipantsApiError,
  participantsKeys,
  participantDisplayState,
  participantStatusMeta,
  useAdherence,
  useCanReadIdentity,
  useIssuePersonalCode,
  useParticipant,
  useParticipantIdentity,
  useRemoveParticipant,
  useStudy,
} from '../../api/participants'
import { todayInTimezone, useStudyRole } from '../../api/studies'
import { studyWriteReasonMessage, useStudyWritable } from '../../api/studyAccess'
import AdherenceMatrix from '../../components/participants/AdherenceMatrix'
import PersonalCodeModal from '../../components/participants/PersonalCodeModal'
import {
  availabilityGroups,
  formatDate,
  formatDateTime,
  plural,
} from '../../components/participants/format'
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  LockIcon,
  TicketIcon,
  TrashIcon,
  UserMinusIcon,
} from '../../components/participants/icons'
import { EyeIcon } from '../../components/icons'
import { errorKey, t, type ParticipantsKey } from '../../i18n/participants'

// drawing reuses the photo label until it gets its own copy
const entryKindKeys: Record<EntryType, ParticipantsKey> = {
  photo: 'entryKind.photo',
  text: 'entryKind.text',
  audio: 'entryKind.audio',
  video: 'entryKind.video',
  scale: 'entryKind.scale',
  choice: 'entryKind.choice',
  drawing: 'entryKind.photo',
}

// Local calendar date (YYYY-MM-DD) for the erasure date input.
// isto aqui é só para a data local não fugir um dia around midnight
function todayInput(): string {
  const now = new Date()
  const offset = now.getTimezoneOffset() * 60_000 // shift out UTC offset before slicing ISO string
  return new Date(now.getTime() - offset).toISOString().slice(0, 10)
}

/**
 * Full view for a single participant inside a study.
 * Handles deep-linked modal states from the table row menu and keeps
 * identity data masked until an authorised member explicitly reveals it.
 */
export default function ParticipantDetailPage() {
  const { studyId = '', participantId = '' } = useParams<{
    studyId: string
    participantId: string
  }>()
  const location = useLocation()
  const navigate = useNavigate()
  // Row actions on ParticipantsPage can navigate here with a panel pre-opened.
  const navState = location.state as {
    withdraw?: boolean
    identity?: boolean
    erasure?: boolean
  } | null
  const [confirming, setConfirming] = useState(Boolean(navState?.withdraw))
  const [identityShown, setIdentityShown] = useState(Boolean(navState?.identity))
  const [requesting, setRequesting] = useState(Boolean(navState?.erasure))
  const [receivedAt, setReceivedAt] = useState(todayInput)

  // Only active/withdrawn/removed participants have an adherence history to query.
  const participant = useParticipant(studyId, participantId)
  const visibleStatus =
    participant.data?.status === 'active' ||
    participant.data?.status === 'withdrawn' ||
    participant.data?.status === 'removed'
  const adherence = useAdherence(studyId, participantId, visibleStatus)
  const study = useStudy(studyId)
  const canReadIdentity = useCanReadIdentity(studyId)
  // Gate the PII query behind an explicit toggle so opening the page never logs an access by itself.
  const identity = useParticipantIdentity(studyId, participantId, identityShown && canReadIdentity)
  const issueCode = useIssuePersonalCode(studyId)
  const removeParticipant = useRemoveParticipant(studyId)
  const recentEntries = useEntries(studyId, { participantId, limit: 5 })
  const role = useStudyRole(studyId)
  const write = useStudyWritable(studyId, 'member')
  const erasureRequest = useParticipantErasureRequest(studyId, participantId, role.isMember)
  const createRequest = useCreateErasureRequest(studyId, participantId)
  const cancelRequest = useCancelErasureRequest(studyId, participantId)
  // Keep detail view in sync when SSE events arrive for this study.
  useStudyLiveRefresh(studyId, [participantsKeys.root])

  const listPath = `/estudos/${studyId}/participantes`
  const back = (
    <Link className="pts-back" to={listPath}>
      <ArrowLeftIcon />
      {t('action.backToList')}
    </Link>
  )

  if (participant.isLoading) {
    return (
      <div className="pts-page">
        {back}
        <div className="card pts-state">
          <p>{t('detail.loading')}</p>
        </div>
      </div>
    )
  }

  if (participant.isError || !participant.data) {
    const code =
      participant.error instanceof ParticipantsApiError ? participant.error.code : null
    return (
      <div className="pts-page">
        {back}
        <div className="card pts-state">
          <p>{code === 'participant_not_found' ? t('detail.notFound') : t('detail.error')}</p>
          <button type="button" className="btn btn-sm" onClick={() => participant.refetch()}>
            {t('detail.retry')}
          </button>
        </div>
      </div>
    )
  }

  const item = participant.data
  const alias = participantLabel(item)
  const status = participantStatusMeta[participantDisplayState(item)]
  // Withdrawn participants can still receive a fresh personal code if they ask to rejoin.
  const canIssueInvite = write.writable && (item.status === 'active' || item.status === 'withdrawn')
  const canWithdraw = write.writable && item.status === 'active'
  const pendingRequest = erasureRequest.data ?? null
  const canRequestErasure =
    item.status === 'active' || item.status === 'withdrawn' || item.status === 'removed'
  const canRequest = role.canManage && canRequestErasure && !pendingRequest
  const blockedMessage =
    !write.isLoading && !write.writable ? studyWriteReasonMessage(write.reason) : ''

  const requestError =
    createRequest.error instanceof ErasureRequestsApiError
      ? createRequest.error.code
      : null
  const cancelError =
    cancelRequest.error instanceof ErasureRequestsApiError ? cancelRequest.error.code : null
  // Compute "today" in the study's timezone so adherence day columns match the scheduler.
  const today = todayInTimezone(study.data?.timezone ?? 'Europe/Lisbon')
  const view = adherence.data ? buildAdherenceView(adherence.data, today) : null
  const entriesCount = view ? view.totals.answered + view.freeCount : null
  const entriesLabel =
    entriesCount === null
      ? t('table.dash')
      : plural(entriesCount, t('detail.entryOne'), t('detail.entriesValue', { count: entriesCount }))
  const freeLabel = view
    ? plural(view.freeCount, t('detail.freeOne'), t('detail.freeMany', { count: view.freeCount }))
    : ''
  const hours = availabilityGroups(item.availability_summary)
  const recent = recentEntries.data?.items ?? []
  const removeError =
    removeParticipant.error instanceof ParticipantsApiError ? removeParticipant.error.code : null
  const issueError =
    issueCode.error instanceof ParticipantsApiError ? issueCode.error.code : null

  const languageLabel =
    item.locale === 'pt'
      ? t('detail.language.pt')
      : item.locale === 'en'
        ? t('detail.language.en')
        : null
  const consentLabel = item.consented_at
    ? item.consent_version
      ? t('detail.consentVersion', { version: item.consent_version })
      : t('detail.consent')
    : t('detail.consentMissingShort')
  const subtitleParts = [
    languageLabel
      ? t('detail.subtitle', {
          study: study.data?.title ?? t('detail.loading'),
          language: languageLabel,
        })
      : t('detail.subtitleNoLanguage', {
          study: study.data?.title ?? t('detail.loading'),
        }),
    consentLabel,
    t(entryRouteKey(item.entry_route)),
  ]

  /** Submits a GDPR erasure request using the researcher-entered receipt date. */
  function submitRequest() {
    const day = receivedAt.trim()
    if (!day) {
      return
    }
    // Midnight UTC is fine here; the backend only stores the calendar day.
    createRequest.mutate(`${day}T00:00:00Z`, {
      onSuccess: () => {
        setRequesting(false)
        setReceivedAt(todayInput())
      },
    })
  }

  return (
    <div className="pts-page">
      {back}

      <header className="pts-detail-head">
        <div>
          <div className="pts-detail-title">
            <h1 className="page-title">{alias}</h1>
            <span className={`pill ${status.pill}`}>{t(status.labelKey)}</span>
          </div>
          <p className="sub">{subtitleParts.join(' · ')}</p>
        </div>
      </header>

      {blockedMessage ? (
        // role="status" announces read-only / closed-study state without interrupting navigation.
        <div className="pts-warning-box" role="status">
          <AlertTriangleIcon />
          <div>
            <strong>{blockedMessage}</strong>
          </div>
        </div>
      ) : null}

      {item.status === 'active' && view?.gap ? (
        <div className="pts-gap">
          <span className="pts-gap-icon">
            <AlertTriangleIcon />
          </span>
          <div>
            <strong>{t('detail.gapTitle', { days: view.gap.days })}</strong>
            <p>
              {view.gap.last
                ? t('detail.gapLast', { last: formatDate(view.gap.last) })
                : t('detail.gapNoLast')}{' '}
              {view.gap.sentToday === 0
                ? t('detail.gapSentNone')
                : plural(
                    view.gap.sentToday,
                    t('detail.gapSentOne', { count: view.gap.sentToday }),
                    t('detail.gapSentMany', { count: view.gap.sentToday }),
                  )}{' '}
              {t('detail.gapAction')}
            </p>
          </div>
        </div>
      ) : null}

      {item.status === 'removed' ? (
        <p className="pts-inline-note">{t('detail.removedNote')}</p>
      ) : null}
      {item.status === 'withdrawn' ? (
        <p className="pts-inline-note">{t('detail.withdrawnNote')}</p>
      ) : null}

      <div className="pts-stat-grid">
        <article className="card pts-stat">
          <span>{t('detail.status')}</span>
          <strong>
            <span className={`pill ${status.pill}`}>{t(status.labelKey)}</span>
          </strong>
        </article>
        <article className="card pts-stat">
          <span>{t('detail.consent')}</span>
          <strong className="mono">{formatDateTime(item.consented_at)}</strong>
          <small>
            {item.consented_at ? t('detail.consentAt') : t('detail.consentMissing')}
          </small>
        </article>
        <article className="card pts-stat">
          <span>{t('detail.entries')}</span>
          <strong>
            {view && view.freeCount > 0
              ? t('detail.entriesFreeValue', { entries: entriesLabel, free: freeLabel })
              : entriesLabel}
          </strong>
        </article>
        <article className="card pts-stat">
          <span>{t('detail.adherenceTotal')}</span>
          <strong>{view ? `${view.totals.percent} %` : t('table.dash')}</strong>
          <small>
            {view
              ? t('detail.adherenceLabel', {
                  answered: view.totals.answered,
                  total: view.totals.sent,
                  percent: view.totals.percent,
                })
              : t('detail.adherenceMissing')}
          </small>
        </article>
      </div>

      <div className="pts-detail-grid">
        <div className="pts-detail-main">
          {adherence.isLoading ? (
            <div className="card pts-state">
              <p>{t('detail.loading')}</p>
            </div>
          ) : view ? (
            <AdherenceMatrix view={view} today={today} />
          ) : (
            <div className="card pts-state">
              <p>{t('detail.adherenceUnavailable')}</p>
            </div>
          )}

          <section className="card pts-recent-card" aria-labelledby="pts-recent-title">
            <div className="pts-section-head">
              <h2 className="h2" id="pts-recent-title">
                {t('detail.recentTitle')}
              </h2>
              <Link className="btn btn-sm" to={`/estudos/${studyId}/registos`}>
                {t('detail.recentAll')}
              </Link>
            </div>
            {recentEntries.isError ? (
              <div className="pts-state-inline">
                <p className="pts-error">{t('detail.recentError')}</p>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => recentEntries.refetch()}
                >
                  {t('detail.retry')}
                </button>
              </div>
            ) : recentEntries.isLoading ? (
              <p className="pts-help">{t('detail.recentLoading')}</p>
            ) : recent.length === 0 ? (
              <p className="pts-help">{t('detail.recentEmpty')}</p>
            ) : (
              <ul className="pts-recent-list">
                {recent.map((entry) => (
                  <li key={entry.id}>
                    <div className="pts-recent-body">
                      <strong>{entry.activity_title ?? t('detail.recentFree')}</strong>
                      <small>
                        {t('detail.recentMeta', {
                          type: t(entryKindKeys[entry.entry_type]),
                          date: formatDateTime(entry.recorded_at),
                        })}
                      </small>
                    </div>
                    <Link
                      className="btn btn-sm"
                      to={`/estudos/${studyId}/registos?registo=${entry.id}`}
                    >
                      {t('detail.recentView')}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <aside className="pts-detail-aside">
          <section className="card pts-side-card" aria-labelledby="pts-actions-title">
            <h2 className="h2" id="pts-actions-title">
              {t('detail.actions')}
            </h2>
            {canIssueInvite || canRequest || canWithdraw ? (
              <div className="pts-side-actions">
                {canIssueInvite ? (
                  <div className="pts-side-action">
                    <button
                      type="button"
                      className="btn pts-full-button"
                      disabled={issueCode.isPending}
                      onClick={() => issueCode.mutate(participantId)}
                    >
                      <TicketIcon />
                      {issueCode.isPending ? t('personalCode.issuing') : t('action.newInvite')}
                    </button>
                    {item.status === 'active' ? (
                      <p className="pts-help">{t('detail.newInviteWarning')}</p>
                    ) : null}
                    {issueError ? <p className="pts-error">{t(errorKey(issueError))}</p> : null}
                  </div>
                ) : null}

                {canRequest ? (
                  <div className="pts-side-action">
                    <button
                      type="button"
                      className="btn pts-full-button"
                      // Tie the button to its consequence note so screen readers announce it on focus.
                      aria-describedby="pts-erasure-help"
                      onClick={() => setRequesting(true)}
                    >
                      <TrashIcon />
                      {t('action.requestErasure')}
                    </button>
                    <p className="pts-help" id="pts-erasure-help">
                      {t('detail.erasureHelp')}
                    </p>
                  </div>
                ) : null}

                {canWithdraw ? (
                  <div className="pts-side-action">
                    <button
                      type="button"
                      className="btn btn-d pts-full-button"
                      aria-describedby="pts-withdraw-help"
                      onClick={() => setConfirming(true)}
                    >
                      <UserMinusIcon />
                      {t('action.withdraw')}
                    </button>
                    <p className="pts-help" id="pts-withdraw-help">
                      {t('detail.withdrawHelp', { id: alias })}
                    </p>
                  </div>
                ) : null}
              </div>
            ) : (
              <p className="pts-help">{t('detail.noActions')}</p>
            )}
          </section>

          {pendingRequest ? (
            <section className="card pts-side-card" aria-labelledby="pts-erasure-title">
              <div className="pts-side-head">
                <h2 className="h2" id="pts-erasure-title">
                  {t('detail.erasureTitle')}
                </h2>
                <span className="pill wa">{t('detail.erasurePending')}</span>
              </div>
              <p className="pts-help">
                {t('detail.erasureReceived', {
                  date: formatDate(pendingRequest.received_at),
                })}
              </p>
              {pendingRequest.requested_by_name ? (
                <p className="pts-help">
                  {t('detail.erasureRequestedBy', {
                    name: pendingRequest.requested_by_name,
                  })}
                </p>
              ) : null}
              {role.canManage ? (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={cancelRequest.isPending}
                  onClick={() => cancelRequest.mutate()}
                >
                  {t('detail.erasureCancel')}
                </button>
              ) : null}
              {cancelError ? <p className="pts-error">{t(errorKey(cancelError))}</p> : null}
            </section>
          ) : null}

          <section className="card pts-side-card" aria-labelledby="pts-identity-title">
            <div className="pts-side-head">
              <h2 className="h2" id="pts-identity-title">
                {t('detail.identity')}
              </h2>
              <LockIcon />
            </div>
            {identityShown && canReadIdentity && item.status !== 'erasure_scheduled' ? (
              // Never show or toggle PII once erasure is already scheduled.
              identity.isLoading ? (
                <p className="pts-help">{t('detail.identityLoading')}</p>
              ) : identity.isError ? (
                <p className="pts-help">{t('detail.identityError')}</p>
              ) : identity.data?.name || identity.data?.email ? (
                <div className="pts-identity">
                  <strong>{identity.data?.name ?? t('table.dash')}</strong>
                  <span className="mono">{identity.data?.email ?? t('table.dash')}</span>
                </div>
              ) : (
                <p className="pts-help">{t('detail.noIdentity')}</p>
              )
            ) : (
              <div className="pts-identity is-masked">
                <strong>{t('detail.identityMasked')}</strong>
                <span className="mono">{t('detail.identityHidden')}</span>
              </div>
            )}
            {canReadIdentity && item.status !== 'erasure_scheduled' ? (
              <button
                type="button"
                className="btn btn-sm pts-full-button"
                onClick={() => setIdentityShown(!identityShown)}
              >
                <EyeIcon />
                {identityShown ? t('action.hideIdentity') : t('action.seeIdentity')}
              </button>
            ) : null}
            <p className="pts-help">{t('detail.identityHelp')}</p>
          </section>

          <section className="card pts-side-card" aria-labelledby="pts-hours-title">
            <h2 className="h2" id="pts-hours-title">
              {t('detail.hours')}
            </h2>
            <dl className="pts-hours-list">
              {hours.anyTime ? (
                <div>
                  <dt>{t('detail.anyDay')}</dt>
                  <dd>
                    <span>{t('table.anyTime')}</span>
                  </dd>
                </div>
              ) : (
                <>
                  <div>
                    <dt>{t('detail.weekdays')}</dt>
                    <dd>
                      {hours.weekdays.length > 0 ? (
                        hours.weekdays.map((range) => <span key={range}>{range}</span>)
                      ) : (
                        <span>{t('table.dash')}</span>
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>{t('detail.weekend')}</dt>
                    <dd>
                      {hours.weekend.length > 0 ? (
                        hours.weekend.map((range) => <span key={range}>{range}</span>)
                      ) : (
                        <span>{t('table.dash')}</span>
                      )}
                    </dd>
                  </div>
                </>
              )}
            </dl>
            <p className="pts-help">{t('detail.hoursHelp')}</p>
          </section>
        </aside>
      </div>

      {requesting && canRequest ? (
        // Standard dialog for erasure request; withdrawal below uses alertdialog because it is immediate.
        <div className="pts-modal-backdrop">
          <div
            className="pts-modal pts-confirm"
            role="dialog"
            aria-modal="true"
            aria-labelledby="pts-erasure-dialog-title"
            aria-describedby="pts-erasure-dialog-body"
          >
            <h2 id="pts-erasure-dialog-title">
              {t('detail.erasureDialogTitle', { id: alias })}
            </h2>
            <p id="pts-erasure-dialog-body">{t('detail.erasureDialogBody')}</p>
            <label className="pts-field pts-field-narrow">
              <span className="pts-label">{t('detail.erasureReceivedAt')}</span>
              <input
                className="pts-input"
                type="date"
                value={receivedAt}
                onChange={(event) => setReceivedAt(event.target.value)}
                disabled={createRequest.isPending}
              />
              <span className="pts-help">{t('detail.erasureReceivedAtHelp')}</span>
            </label>
            {requestError ? <p className="pts-error">{t(errorKey(requestError))}</p> : null}
            <footer className="pts-modal-foot">
              <button
                type="button"
                className="btn btn-d"
                disabled={createRequest.isPending || !receivedAt}
                onClick={submitRequest}
              >
                {createRequest.isPending
                  ? t('detail.erasureSending')
                  : t('detail.erasureSubmit')}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setRequesting(false)
                  createRequest.reset()
                }}
              >
                {t('action.cancel')}
              </button>
            </footer>
          </div>
        </div>
      ) : null}

      {confirming ? (
        <div className="pts-modal-backdrop">
          <div
            className="pts-modal pts-confirm"
            // alertdialog signals an irreversible destructive action to assistive tech
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="pts-confirm-title"
            aria-describedby="pts-confirm-body"
          >
            <h2 id="pts-confirm-title">{t('detail.confirmTitle', { id: alias })}</h2>
            <p id="pts-confirm-body">{t('detail.confirmBody', { id: alias })}</p>
            {removeError ? <p className="pts-error">{t(errorKey(removeError))}</p> : null}
            <footer className="pts-modal-foot">
              <button
                type="button"
                className="btn btn-d"
                disabled={removeParticipant.isPending}
                onClick={() =>
                  removeParticipant.mutate(participantId, {
                    onSuccess: () => navigate(listPath),
                  })
                }
              >
                {t('action.withdraw')}
              </button>
              <button type="button" className="btn" onClick={() => setConfirming(false)}>
                {t('action.cancel')}
              </button>
            </footer>
          </div>
        </div>
      ) : null}

      {issueCode.data ? (
        <PersonalCodeModal
          alias={alias}
          code={issueCode.data.code}
          expiresAt={issueCode.data.expires_at}
          studyTitle={study.data?.title}
          onClose={() => issueCode.reset()}
        />
      ) : null}
    </div>
  )
}
