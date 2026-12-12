// GDPR erasure management page (/admin/apagamentos).
// Displays app-scheduled deletions, pending researcher-escalated requests requiring TOTP confirmation, and history.
import { useState, type FormEvent } from 'react'
import {
  AdminApiError,
  useErasures,
  useEraseParticipant,
  type CompletedErasure,
} from '../../api/admin'
import {
  usePendingErasureRequests,
  type PendingErasureRequest,
} from '../../api/erasureRequests'
import {
  formatDateOnly,
  formatDateTimeInZone,
  formatDay,
  formatDayWithYear,
  formatHourMinute,
  isUuid,
  shortId,
} from '../../components/admin/format'
import {
  AlertTriangleIcon,
  CheckIcon,
  CloseIcon,
  ShieldCheckIcon,
  TrashIcon,
} from '../../components/admin/icons'
import { t, type AdminKey } from '../../i18n/admin'
import '../../styles/admin.css'

const steps: { n: string; titleKey: AdminKey; noteKey: AdminKey }[] = [
  { n: '1', titleKey: 'erasure.steps.oneTitle', noteKey: 'erasure.steps.oneNote' },
  { n: '2', titleKey: 'erasure.steps.twoTitle', noteKey: 'erasure.steps.twoNote' },
  { n: '3', titleKey: 'erasure.steps.threeTitle', noteKey: 'erasure.steps.threeNote' },
]

const entryTypeKeys: { type: string; one: AdminKey; many: AdminKey }[] = [
  { type: 'text', one: 'erasure.type.textOne', many: 'erasure.type.textMany' },
  { type: 'photo', one: 'erasure.type.photoOne', many: 'erasure.type.photoMany' },
  { type: 'audio', one: 'erasure.type.audioOne', many: 'erasure.type.audioMany' },
  { type: 'video', one: 'erasure.type.videoOne', many: 'erasure.type.videoMany' },
  { type: 'scale', one: 'erasure.type.scaleOne', many: 'erasure.type.scaleMany' },
  { type: 'choice', one: 'erasure.type.choiceOne', many: 'erasure.type.choiceMany' },
]

// Singular/plural helper for entry and file counts.
function countText(one: AdminKey, many: AdminKey, count: number): string {
  return count === 1 ? t(one) : t(many, { count })
}

// Builds a comma-separated breakdown of entry counts per media/response type.
function entryBreakdown(request: PendingErasureRequest): string {
  return entryTypeKeys
    .filter((item) => (request.counts.entry_types[item.type] ?? 0) > 0)
    .map((item) => countText(item.one, item.many, request.counts.entry_types[item.type]))
    .join(', ')
}

// Formats who escalated the request together with their study role.
function requesterText(request: PendingErasureRequest): string {
  const name = request.requested_by_name ?? t('erasure.pending.unknownRequester')
  if (!request.requested_by_role) {
    return name
  }
  return `${name}, ${t(`studies.role.${request.requested_by_role}` as AdminKey)}`
}

// Picks the string the admin must retype to unlock erasure (alias if human-readable, else 8-char UUID prefix).
// Nobody wants to type a full UUID by hand to confirm a delete.
// Examples:
// erasureConfirmationTarget({ alias: 'P-05', participant_id: '12345678-0000-0000-0000-000000000000' }) -> { value: 'P-05', hasAlias: true }
// erasureConfirmationTarget({ alias: null, participant_id: '12345678-0000-0000-0000-000000000000' }) -> { value: '12345678', hasAlias: false }
function erasureConfirmationTarget(
  request: Pick<PendingErasureRequest, 'alias' | 'participant_id'>,
): { value: string; hasAlias: boolean } {
  const clean = request.alias?.trim()
  if (clean && !isUuid(clean)) {
    return { value: clean, hasAlias: true }
  }
  return { value: request.participant_id.slice(0, 8), hasAlias: false }
}

// Summarises study lifecycle status and end date under the participant header.
function studyMetaLine(
  status: 'draft' | 'running' | 'closed' | null | undefined,
  endsOn: string | null | undefined,
): string {
  const statusKey: Record<'draft' | 'running' | 'closed', AdminKey> = {
    draft: 'erasure.studyMeta.draft',
    running: 'erasure.studyMeta.running',
    closed: 'erasure.studyMeta.closed',
  }
  const stateLabel = status ? t(statusKey[status]) : null
  let endLabel: string | null = null
  if (endsOn) {
    const formatted = formatDateOnly(endsOn)
    endLabel =
      status === 'closed'
        ? t('erasure.studyMeta.endedOn', { date: formatted })
        : t('erasure.studyMeta.endsOn', { date: formatted })
  } else if (status) {
    endLabel = t('erasure.studyMeta.noEnd')
  }
  return [stateLabel, endLabel].filter(Boolean).join(' · ') || '—'
}

// Renders the selected pending erasure request with deleted vs retained impact cards.
function PendingRequestCard({
  request,
  index,
  total,
}: {
  request: PendingErasureRequest
  index: number
  total: number
}) {
  const target = erasureConfirmationTarget(request)
  const alias = target.hasAlias ? target.value : shortId(request.participant_id)
  const remaining = Math.max(0, request.counts.study_entries - request.counts.entries)
  const breakdown = entryBreakdown(request)
  const studySummary = studyMetaLine(request.study_status, request.study_ends_on)

  return (
    <>
      <section className="ad-pending-card" aria-labelledby={`ad-pending-title-${request.id}`}>
        <div className="ad-pending-head">
          <div className="ad-pending-copy">
            <span className="ad-eyebrow">
              {t('erasure.pending.eyebrow')}
              {total > 1 ? ` · ${t('erasure.pending.counter', { index: index + 1, total })}` : ''}
            </span>
            <h2 id={`ad-pending-title-${request.id}`} className="ad-pending-title">
              {t('erasure.pending.title', {
                alias,
                study: request.study_title,
              })}
            </h2>
            <span className="ad-cell-note">{studySummary}</span>
          </div>
          <span className="ad-warning-pill">{t('erasure.pending.status')}</span>
        </div>
        <div className="ad-meta-box">
          <div>
            <span className="ad-meta-key">{t('erasure.pending.requestedBy')}</span>
            <span className="ad-meta-value">{requesterText(request)}</span>
          </div>
          <div>
            <span className="ad-meta-key">{t('erasure.pending.receivedAt')}</span>
            <span className="ad-meta-value">
              {formatDateTimeInZone(request.received_at, request.study_timezone)}
            </span>
          </div>
          <div>
            <span className="ad-meta-key">{t('erasure.pending.decision')}</span>
            <span className="ad-meta-value">
              {t('erasure.pending.acceptedAt', {
                date: formatDateTimeInZone(request.created_at, request.study_timezone),
              })}
            </span>
          </div>
        </div>
      </section>

      <div className="ad-erasure-cards">
        <section className="ad-erasure-card">
          <div className="ad-erasure-card-head">
            <span className="ad-icon-square is-danger">
              <TrashIcon />
            </span>
            <h2 className="ad-card-title">{t('erasure.deletedTitle')}</h2>
          </div>
          <ul className="ad-detail-list">
            <li>
              <span className="ad-detail-title">{t('erasure.deleted.identity')}</span>
              <span className="ad-detail-note">
                {request.counts.has_identity
                  ? t('erasure.deleted.identityNote')
                  : t('erasure.deleted.identityAbsent')}
              </span>
            </li>
            <li>
              <span className="ad-detail-title">
                {countText('erasure.counts.entryOne', 'erasure.counts.entries', request.counts.entries)}
              </span>
              <span className="ad-detail-note">{breakdown || t('erasure.counts.none')}</span>
            </li>
            <li>
              <span className="ad-detail-title">
                {countText('erasure.counts.fileOne', 'erasure.counts.files', request.counts.files)}
              </span>
              <span className="ad-detail-note">{t('erasure.deleted.filesNote')}</span>
            </li>
            <li>
              <span className="ad-detail-title">{t('erasure.deleted.link')}</span>
              <span className="ad-detail-note">{t('erasure.deleted.linkNote')}</span>
            </li>
          </ul>
        </section>

        <section className="ad-erasure-card">
          <div className="ad-erasure-card-head">
            <span className="ad-icon-square is-primary">
              <ShieldCheckIcon width={18} height={18} />
            </span>
            <h2 className="ad-card-title">{t('erasure.keptTitle')}</h2>
          </div>
          <ul className="ad-detail-list">
            <li>
              <span className="ad-detail-title">{t('erasure.kept.audit')}</span>
              <span className="ad-detail-note">{t('erasure.kept.auditNote')}</span>
            </li>
            <li>
              <span className="ad-detail-title">{t('erasure.kept.counts')}</span>
              <span className="ad-detail-note">
                {t('erasure.kept.countsNoteDynamic', {
                  study: request.study_title,
                  participants: request.counts.study_participants,
                  participantsAfter: Math.max(0, request.counts.study_participants - 1),
                  total: request.counts.study_entries,
                  remaining,
                })}
              </span>
            </li>
            <li>
              <span className="ad-detail-title">{t('erasure.kept.backups')}</span>
              <span className="ad-detail-note">{t('erasure.kept.backupsNote')}</span>
            </li>
            <li>
              <span className="ad-detail-title">{t('erasure.kept.outside')}</span>
              <span className="ad-detail-note">{t('erasure.kept.outsideNote')}</span>
            </li>
          </ul>
        </section>
      </div>
    </>
  )
}

// Maps backend AdminApiError codes (missing/invalid TOTP, locked account) to UI messages.
function erasureErrorText(error: unknown): string {
  if (!(error instanceof AdminApiError)) {
    return t('erasure.error.generic', { code: 'unknown' })
  }
  switch (error.code) {
    case 'participant_not_found':
      return t('erasure.error.notFound')
    case 'erasure_scheduled':
      return t('erasure.error.scheduled')
    case 'totp_required':
      return t('erasure.error.totpRequired')
    case 'invalid_totp':
      return t('erasure.error.totpInvalid')
    case 'totp_enrolment_required':
      return t('erasure.error.totpNotEnrolled')
    case 'account_locked':
      return t('erasure.error.accountLocked')
    default:
      return t('erasure.error.generic', { code: error.code })
  }
}

// Adds 7 days in UTC; 7 days is hardcoded in the backup rotation script too, keep them in sync.
function backupUntil(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return '—'
  }
  date.setUTCDate(date.getUTCDate() + 7)
  return formatDateOnly(date.toISOString().slice(0, 10))
}

// Formats the executor of a completed erasure (automated job vs named admin).
function historyActor(item: CompletedErasure): string {
  if (item.actor_type === 'system') {
    return t('erasure.historySystemActor')
  }
  if (item.actor_name) {
    return t('erasure.historyActorName', { name: item.actor_name })
  }
  return t('erasure.historyActorUnknown')
}

type LastErasureResult = {
  alias: string
  entries: number
  files: number
  at: string
}

// Main admin erasure console combining scheduled app erasures, manual TOTP confirmation, and history.
export default function AdminErasurePage() {
  const erasuresQuery = useErasures()
  const eraseParticipant = useEraseParticipant()
  const pendingQuery = usePendingErasureRequests()

  const [confirmation, setConfirmation] = useState('')
  const [totpCode, setTotpCode] = useState('')
  // Kept on the page rather than inside the confirm card, which unmounts once the last request is erased.
  const [lastResult, setLastResult] = useState<LastErasureResult | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)

  const scheduled = erasuresQuery.data?.scheduled ?? []
  const completed = erasuresQuery.data?.completed ?? []
  const pendingRequests = pendingQuery.data ?? []
  // Fall back to the first pending request if the previously selected one disappeared.
  const selected =
    pendingRequests.find((request) => request.id === selectedId) ?? pendingRequests[0] ?? null
  const selectedIndex = selected
    ? pendingRequests.findIndex((request) => request.id === selected.id)
    : -1

  const confirmationTarget = selected ? erasureConfirmationTarget(selected) : null
  const expected = confirmationTarget?.value ?? ''
  // obrigar a escrever o alias e o TOTP antes de deixar carregar no botão
  const canErase =
    selected !== null &&
    confirmation.trim() === expected &&
    /^\d{6}$/.test(totpCode.trim()) &&
    !eraseParticipant.isPending

  // Executes the irreversible participant erasure and records the result banner on success.
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selected || !canErase) {
      return
    }
    const target = erasureConfirmationTarget(selected)
    const alias = target.hasAlias ? target.value : shortId(selected.participant_id)
    setLastResult(null)
    eraseParticipant.mutate(
      { participantId: selected.participant_id, totpCode: totpCode.trim() },
      {
        onSuccess: (result) => {
          setLastResult({
            alias,
            entries: result.entries_deleted,
            files: result.files_deleted,
            at: new Date().toISOString(),
          })
          setConfirmation('')
          setTotpCode('')
          setSelectedId(null)
        },
      },
    )
  }

  // Resets typed confirmation/TOTP fields and clears any prior mutation error.
  function handleCancel() {
    setConfirmation('')
    setTotpCode('')
    setSelectedId(null)
    eraseParticipant.reset()
  }

  return (
    <div className="ad-page">
      <header className="ad-page-head">
        <div className="ad-head-copy">
          <h1 className="ad-title">{t('erasure.title')}</h1>
          <p className="ad-subtitle">{t('erasure.subtitle')}</p>
        </div>
      </header>

      {lastResult ? (
        <div className="ad-notice ad-banner" role="status">
          <span>
            {t('erasure.result.banner', {
              alias: lastResult.alias,
              time: formatHourMinute(lastResult.at),
              entries: countText(
                'erasure.counts.entryOne',
                'erasure.counts.entries',
                lastResult.entries,
              ),
              files: countText('erasure.counts.fileOne', 'erasure.counts.files', lastResult.files),
            })}
          </span>
          <button
            type="button"
            className="ad-banner-dismiss"
            aria-label={t('erasure.banner.dismiss')}
            onClick={() => setLastResult(null)}
          >
            <CloseIcon width={16} height={16} />
          </button>
        </div>
      ) : null}

      {eraseParticipant.error ? (
        <div className="ad-error-notice ad-banner" role="alert">
          <span>{erasureErrorText(eraseParticipant.error)}</span>
          <button
            type="button"
            className="ad-banner-dismiss"
            aria-label={t('erasure.banner.dismiss')}
            onClick={() => eraseParticipant.reset()}
          >
            <CloseIcon width={16} height={16} />
          </button>
        </div>
      ) : null}

      <section className="ad-table-card" aria-labelledby="ad-app-erasure-title">
        <div className="ad-app-head">
          <div className="ad-app-heading">
            <div className="ad-app-title-row">
              <h2 id="ad-app-erasure-title" className="ad-card-title">
                {t('erasure.app.title')}
              </h2>
              <span className="ad-readonly">{t('erasure.readOnly')}</span>
            </div>
            <p className="ad-app-note">{t('erasure.app.note')}</p>
          </div>
        </div>

        <div className="ad-table-scroll">
          <div className="ad-erasure-grid ad-table-head">
            <span>{t('erasure.col.participant')}</span>
            <span>{t('erasure.col.study')}</span>
            <span>{t('erasure.col.asked')}</span>
            <span>{t('erasure.col.auto')}</span>
            <span>{t('erasure.col.backups')}</span>
            <span>{t('erasure.col.state')}</span>
          </div>

          {erasuresQuery.isPending ? (
            <div className="ad-empty" aria-busy="true">
              {t('erasure.app.loading')}
            </div>
          ) : null}

          {erasuresQuery.isError ? (
            <div className="ad-empty">
              <p>{t('erasure.app.loadError')}</p>
              <button type="button" className="ad-btn-sm" onClick={() => void erasuresQuery.refetch()}>
                {t('common.retry')}
              </button>
            </div>
          ) : null}

          {!erasuresQuery.isPending && !erasuresQuery.isError
            ? scheduled.map((row) => (
                <div key={row.participant_id} className="ad-erasure-grid ad-erasure-row">
                  <span className="ad-mono ad-cell-strong">{row.alias ?? shortId(row.participant_id)}</span>
                  <div className="ad-stack">
                    <span className="ad-cell-strong">{row.study_title ?? '—'}</span>
                    <span className="ad-cell-note">
                      {studyMetaLine(row.study_status, row.study_ends_on)}
                    </span>
                  </div>
                  <span className="ad-cell-strong">
                    {formatDateTimeInZone(row.requested_at, 'Europe/Lisbon')}
                  </span>
                  <span className="ad-cell-strong">
                    {formatDateTimeInZone(row.due_at, 'Europe/Lisbon')}
                  </span>
                  <span className="ad-cell-note">
                    {row.due_at
                      ? t('erasure.backupsUntil', { date: formatDayWithYear(row.due_at) })
                      : '—'}
                  </span>
                  <div>
                    <span className="ad-warning-pill">{t('erasure.scheduledState')}</span>
                  </div>
                </div>
              ))
            : null}

          {!erasuresQuery.isPending && !erasuresQuery.isError && scheduled.length === 0 ? (
            <div className="ad-empty">{t('erasure.app.empty')}</div>
          ) : null}
        </div>
      </section>

      <div className="ad-erasure-layout">
        <div className="ad-erasure-main">
          {pendingQuery.isPending ? (
            <section className="ad-pending-card">
              <p className="ad-cell-note">{t('erasure.pending.loading')}</p>
            </section>
          ) : null}

          {pendingQuery.isError ? (
            <section className="ad-pending-card">
              <p className="ad-cell-note">{t('erasure.pending.loadError')}</p>
              <button
                type="button"
                className="ad-btn-sm"
                onClick={() => void pendingQuery.refetch()}
              >
                {t('common.retry')}
              </button>
            </section>
          ) : null}

          {selected ? (
            <PendingRequestCard
              request={selected}
              index={selectedIndex}
              total={pendingRequests.length}
            />
          ) : null}

          {!pendingQuery.isPending && !pendingQuery.isError && pendingRequests.length === 0 ? (
            <section className="ad-pending-card">
              <p className="ad-cell-note">{t('erasure.pending.empty')}</p>
            </section>
          ) : null}

          {selected ? (
            <section className="ad-erasure-card">
              <h2 className="ad-card-title">{t('erasure.afterTitle')}</h2>
              <ol className="ad-steps">
                {steps.map((step) => (
                  <li key={step.n}>
                    <span className="ad-step-number">{step.n}</span>
                    <span className="ad-detail-title">{t(step.titleKey)}</span>
                    <span className="ad-detail-note">{t(step.noteKey)}</span>
                  </li>
                ))}
              </ol>
            </section>
          ) : null}
        </div>

        <aside
          className="ad-erasure-aside"
          aria-label={selected ? t('erasure.confirm.title') : t('erasure.historyTitle')}
        >
          {selected ? (
            <section className="ad-confirm-card">
              <div className="ad-confirm-heading">
                <h2 className="ad-confirm-title">
                  <AlertTriangleIcon />
                  {t('erasure.confirm.title')}
                </h2>
                <p className="ad-confirm-body">{t('erasure.confirm.body')}</p>
              </div>

              <form className="ad-confirm-form" onSubmit={handleSubmit}>
                <div className="ad-field">
                  <label className="ad-label" htmlFor="ad-erasure-request">
                    {t('erasure.pending.select')}
                  </label>
                  {pendingRequests.length > 1 ? (
                    <select
                      id="ad-erasure-request"
                      className="ad-input ad-select"
                      value={selected.id}
                      onChange={(event) => {
                        setSelectedId(event.target.value)
                        setConfirmation('')
                        setTotpCode('')
                        eraseParticipant.reset()
                      }}
                      disabled={eraseParticipant.isPending}
                    >
                      {pendingRequests.map((request) => (
                        <option key={request.id} value={request.id}>
                          {request.alias ?? shortId(request.participant_id)} ·{' '}
                          {request.study_title}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className="ad-meta-value">
                      {selected.alias ?? shortId(selected.participant_id)} ·{' '}
                      {selected.study_title}
                    </span>
                  )}
                </div>

                <div className="ad-field">
                  <label className="ad-label" htmlFor="ad-erasure-confirm">
                    {confirmationTarget?.hasAlias
                      ? t('erasure.confirm.alias', { alias: expected })
                      : t('erasure.confirm.idPrefix', { prefix: expected })}
                  </label>
                  <input
                    id="ad-erasure-confirm"
                    type="text"
                    className="ad-input ad-mono ad-input-alias"
                    value={confirmation}
                    onChange={(event) => setConfirmation(event.target.value)}
                    autoComplete="off"
                    disabled={eraseParticipant.isPending}
                  />
                </div>

                <div className="ad-field">
                  <label className="ad-label" htmlFor="ad-erasure-totp">
                    {t('erasure.confirm.totp')}
                  </label>
                  <input
                    id="ad-erasure-totp"
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    className="ad-input ad-mono ad-input-alias"
                    value={totpCode}
                    onChange={(event) => setTotpCode(event.target.value)}
                    // Link the input to the 6-digit hint text and opt into password-manager OTP autofill.
                    aria-describedby="ad-erasure-totp-hint"
                    autoComplete="one-time-code"
                    disabled={eraseParticipant.isPending}
                  />
                  <span id="ad-erasure-totp-hint" className="ad-hint">
                    {t('erasure.confirm.totpHint')}
                  </span>
                </div>

                <div className="ad-confirm-actions">
                  <button type="submit" className="ad-danger-btn" disabled={!canErase}>
                    <TrashIcon />
                    {t('erasure.confirm.erase')}
                  </button>
                  <button type="button" className="ad-cancel-btn" onClick={handleCancel}>
                    {t('erasure.confirm.cancel')}
                  </button>
                </div>

                <p className="ad-confirm-note">{t('erasure.confirm.pendingNote')}</p>
              </form>
            </section>
          ) : null}

          <section className="ad-history-card">
            <h2 className="ad-history-title">{t('erasure.historyTitle')}</h2>
            {completed.length === 0 ? (
              <p className="ad-detail-note">{t('erasure.historyEmpty')}</p>
            ) : (
              completed.map((item, index) => (
                <div
                  key={`${item.participant_id ?? item.alias ?? index}-${item.at}`}
                  className="ad-history-item"
                >
                  <CheckIcon width={18} height={18} />
                  <div>
                    <span className="ad-detail-title">
                      {t('erasure.historyItem', {
                        alias: item.alias ?? t('erasure.historyUnknownParticipant'),
                        study: item.study_title ?? '—',
                      })}
                    </span>
                    <span className="ad-detail-note">
                      {t('erasure.historyMeta', {
                        date: formatDay(item.at),
                        time: formatHourMinute(item.at),
                        actor: historyActor(item),
                        entries: item.entries,
                        files: item.files,
                        until: backupUntil(item.at),
                      })}
                    </span>
                  </div>
                </div>
              ))
            )}
          </section>
        </aside>
      </div>
    </div>
  )
}
