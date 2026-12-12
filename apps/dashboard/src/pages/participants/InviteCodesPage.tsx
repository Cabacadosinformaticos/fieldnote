// Study invite codes and waiting-room approvals page (/estudos/:studyId/participantes/codigos).
// Lets researchers create/edit poster codes and approve or decline participants waiting to join.
import { useMemo, useState } from 'react'
import '../../styles/participants.css'
import '../../styles/activities.css'
import { Link, useParams } from 'react-router-dom'
import {
  ParticipantsApiError,
  participantsKeys,
  useApprovals,
  useApproveEntry,
  useDeclineEntry,
  useStudyCodes,
  type ApprovalOut,
  type StudyCodeOut,
} from '../../api/participants'
import { useStudyLiveRefresh } from '../../api/entries'
import { studyWriteReasonMessage, useStudyWritable } from '../../api/studyAccess'
import Modal from '../../components/activities/Modal'
import EditStudyCodeModal from '../../components/participants/EditStudyCodeModal'
import ParticipantsTabs from '../../components/participants/ParticipantsTabs'
import StudyCodeCard from '../../components/participants/StudyCodeCard'
import { formatDate, formatDateTime } from '../../components/participants/format'
import {
  AlertTriangleIcon,
  CalendarIcon,
  CheckIcon,
  PlusIcon,
  ShieldCheckIcon,
  TicketIcon,
} from '../../components/participants/icons'
import { errorKey, t } from '../../i18n/participants'

type ConfirmDecision = {
  mode: 'approve' | 'decline'
  entry: ApprovalOut
}

// Main invite codes and waiting-room management view with live SSE refresh.
export default function InviteCodesPage() {
  const { studyId = '' } = useParams<{ studyId: string }>()
  const approvals = useApprovals(studyId)
  const codes = useStudyCodes(studyId)
  const approve = useApproveEntry(studyId)
  const decline = useDeclineEntry(studyId)
  const write = useStudyWritable(studyId, 'member')
  const [editing, setEditing] = useState<StudyCodeOut | null>(null)
  const [confirming, setConfirming] = useState<ConfirmDecision | null>(null)
  // Subscribe to SSE study events so new waiting-room entries appear without manual reload.
  useStudyLiveRefresh(studyId, [participantsKeys.root])

  const waiting = useMemo(() => approvals.data ?? [], [approvals.data])
  const base = `/estudos/${studyId}/participantes`
  const blockedMessage =
    !write.isLoading && !write.writable ? studyWriteReasonMessage(write.reason) : ''

  // One shared slot for whichever mutation failed last.
  const actionError =
    approve.error instanceof ParticipantsApiError
      ? approve.error.code
      : decline.error instanceof ParticipantsApiError
        ? decline.error.code
        : null

  // Collect every distinct study code with waiting entries, sorted earliest deadline first.
  const waitingCodes = useMemo(() => {
    const codeList = codes.data ?? []
    const byId = new Map(codeList.map((item) => [item.id, item]))
    const byRaw = new Map(codeList.map((item) => [item.code, item]))
    const matched = new Map<string, StudyCodeOut>()
    for (const entry of waiting) {
      const found =
        (entry.invite_code_id ? byId.get(entry.invite_code_id) : undefined) ??
        (entry.code ? byRaw.get(entry.code) : undefined)
      if (found) {
        matched.set(found.id, found)
      }
    }
    return [...matched.values()].sort((a, b) => a.expires_at.localeCompare(b.expires_at))
  }, [codes.data, waiting])

  const singleWaitingCode = waitingCodes.length === 1 ? waitingCodes[0] : null
  const pendingDecision = approve.isPending || decline.isPending

  // Confirms the queued approve or decline action and closes the modal once settled.
  function submitDecision() {
    if (!confirming || !write.writable) return
    const targetId = confirming.entry.participant_id
    if (confirming.mode === 'approve') {
      approve.mutate(targetId, { onSuccess: () => setConfirming(null) })
    } else {
      decline.mutate(targetId, { onSuccess: () => setConfirming(null) })
    }
  }

  return (
    <div className="pts-page">
      <header className="pts-page-head">
        <div>
          <h1 className="page-title">{t('tabs.codes')}</h1>
          <p className="sub pts-lead">{t('codes.subtitle')}</p>
        </div>
        {write.writable ? (
          <Link className="btn btn-p" to={`${base}/codigos/novo`}>
            <PlusIcon />
            {t('action.newPosterCode')}
          </Link>
        ) : (
          <button
            type="button"
            className="btn btn-p"
            // Keep disabled button visible with an explanation when the study is read-only.
            disabled
            title={blockedMessage || undefined}
          >
            <PlusIcon />
            {t('action.newPosterCode')}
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

      <ParticipantsTabs studyId={studyId} waitingCount={waiting.length} />

      <section className="card pts-waiting-card" aria-labelledby="pts-waiting-title">
        <div className="pts-waiting-head">
          <div>
            <h2 className="h2" id="pts-waiting-title">
              {t('codes.waitingTitle', { count: waiting.length })}
            </h2>
            <p className="sub">
              {singleWaitingCode
                ? t('codes.waitingSub', { code: singleWaitingCode.name })
                : t('codes.waitingSubCount')}
            </p>
          </div>
          <span className="pill wa">{t('codes.waitingPill', { count: waiting.length })}</span>
        </div>

        {approvals.isLoading ? (
          <p className="pts-empty">{t('codes.loading')}</p>
        ) : approvals.isError ? (
          <div className="pts-state-inline">
            <p>{t('codes.error')}</p>
            <button type="button" className="btn btn-sm" onClick={() => approvals.refetch()}>
              {t('codes.retry')}
            </button>
          </div>
        ) : waiting.length > 0 ? (
          <ul className="pts-waiting-list">
            {waiting.map((entry) => {
              const approving = approve.isPending && approve.variables === entry.participant_id
              const declining = decline.isPending && decline.variables === entry.participant_id
              const codeName =
                (entry.invite_code_id
                  ? codes.data?.find((item) => item.id === entry.invite_code_id)?.name
                  : undefined) ?? entry.code
              return (
                <li key={entry.participant_id}>
                  <span className="pts-waiting-number">{entry.order}</span>
                  <div className="pts-waiting-who">
                    <strong>{t('codes.waitingPerson', { order: entry.order })}</strong>
                    <span>
                      {t('codes.enteredAt', { when: formatDateTime(entry.entered_at) })}{' '}
                      {codeName ? t('codes.enteredWith', { code: codeName }) : null}
                    </span>
                  </div>
                  <div className="pts-waiting-actions">
                    <button
                      type="button"
                      className="btn btn-sm btn-d"
                      disabled={!write.writable || declining || approving}
                      onClick={() => {
                        approve.reset()
                        decline.reset()
                        setConfirming({ mode: 'decline', entry })
                      }}
                    >
                      {t('action.decline')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-p"
                      disabled={!write.writable || declining || approving}
                      onClick={() => {
                        approve.reset()
                        decline.reset()
                        setConfirming({ mode: 'approve', entry })
                      }}
                    >
                      <CheckIcon /> {t('action.approve')}
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        ) : (
          <p className="pts-empty">{t('codes.waitingEmpty')}</p>
        )}

        {actionError && !confirming ? (
          <p className="pts-error">{t(errorKey(actionError))}</p>
        ) : null}

        <p className="pts-help pts-waiting-privacy">
          <ShieldCheckIcon />
          {t('codes.waitingPrivacy')}
        </p>

        {waiting.length > 0 ? (
          <div className="pts-deadline">
            <CalendarIcon />
            <div>
              <strong>
                {singleWaitingCode
                  ? t('codes.waitingDeadlineTitleCode', {
                      name: singleWaitingCode.name,
                      date: formatDate(singleWaitingCode.expires_at),
                    })
                  : waitingCodes.length > 1
                    ? t('codes.waitingDeadlineTitleCodes', {
                        date: formatDate(waitingCodes[0].expires_at),
                      })
                    : t('codes.waitingDeadlineTitle')}
              </strong>
              {waitingCodes.length > 1 ? (
                <ul className="pts-deadline-list">
                  {waitingCodes.map((code) => (
                    <li key={code.id}>
                      {t('codes.waitingDeadlineItem', {
                        name: code.name,
                        date: formatDate(code.expires_at),
                      })}
                    </li>
                  ))}
                </ul>
              ) : null}
              <p>{t('codes.waitingDeadlineBodyPlain')}</p>
            </div>
          </div>
        ) : null}
      </section>

      <section className="pts-codes-section" aria-labelledby="pts-codes-title">
        <div className="pts-section-head">
          <div>
            <h2 className="h2" id="pts-codes-title">
              {t('codes.title')}
            </h2>
            <p className="sub">{t('codes.sub')}</p>
          </div>
        </div>

        {codes.isLoading ? (
          <div className="card pts-state">
            <p>{t('codes.loading')}</p>
          </div>
        ) : codes.isError ? (
          <div className="card pts-state">
            <p>{t('codes.error')}</p>
            <button type="button" className="btn btn-sm" onClick={() => codes.refetch()}>
              {t('codes.retry')}
            </button>
          </div>
        ) : codes.data && codes.data.length > 0 ? (
          <div className="pts-code-grid">
            {codes.data.map((code) => (
              <StudyCodeCard
                key={code.id}
                studyId={studyId}
                code={code}
                writable={write.writable}
                onEdit={setEditing}
              />
            ))}
          </div>
        ) : (
          <div className="card pts-state">
            <p>{t('codes.empty')}</p>
          </div>
        )}
      </section>

      <div className="pts-info-grid">
        <section className="card pts-info-card" aria-labelledby="pts-two-types">
          <div className="pts-info-head">
            <TicketIcon />
            <h2 className="h2" id="pts-two-types">
              {t('codes.twoTypes')}
            </h2>
          </div>
          <dl className="pts-type-list">
            <div>
              <dt>{t('codes.personal')}</dt>
              <dd className="mono">{t('codes.personalExample')}</dd>
              <dd>
                <ul>
                  <li>{t('codes.personalBullet1')}</li>
                  <li>{t('codes.personalBullet2')}</li>
                  <li>{t('codes.personalBullet3')}</li>
                </ul>
              </dd>
            </div>
            <div>
              <dt>{t('codes.studyCode')}</dt>
              <dd>
                <ul>
                  <li>{t('codes.studyBullet1')}</li>
                  <li>{t('codes.studyBullet2')}</li>
                  <li>{t('codes.studyBullet3')}</li>
                </ul>
              </dd>
            </div>
          </dl>
        </section>

        <section className="card pts-info-card" aria-labelledby="pts-protections">
          <div className="pts-info-head">
            <ShieldCheckIcon />
            <h2 className="h2" id="pts-protections">
              {t('codes.protections')}
            </h2>
          </div>
          <ul className="pts-check-list">
            <li>{t('codes.protection1')}</li>
            <li>{t('codes.protection2')}</li>
            <li>{t('codes.protection3')}</li>
            <li>{t('codes.protection4')}</li>
            <li>{t('codes.protection5')}</li>
            <li>{t('codes.protection6')}</li>
            <li>{t('codes.protection7')}</li>
          </ul>
        </section>
      </div>

      {editing ? (
        <EditStudyCodeModal
          studyId={studyId}
          code={editing}
          onClose={() => setEditing(null)}
        />
      ) : null}

      {confirming ? (
        <Modal
          title={
            confirming.mode === 'approve'
              ? t('codes.approveConfirmTitle')
              : t('codes.declineConfirmTitle')
          }
          closeLabel={t('action.close')}
          onClose={() => {
            // Keep the modal open while approve/decline is in flight so the user sees errors or completion.
            if (!pendingDecision) setConfirming(null)
          }}
          footer={
            <>
              <button
                type="button"
                className="btn"
                disabled={pendingDecision}
                onClick={() => setConfirming(null)}
              >
                {t('action.cancel')}
              </button>
              <button
                type="button"
                className={confirming.mode === 'approve' ? 'btn btn-p' : 'btn btn-d'}
                disabled={pendingDecision}
                onClick={submitDecision}
              >
                {confirming.mode === 'approve' ? t('action.approve') : t('action.decline')}
              </button>
            </>
          }
        >
          <p className="sub">
            {t(
              confirming.mode === 'approve'
                ? 'codes.approveConfirmBody'
                : 'codes.declineConfirmBody',
              {
                person: t('codes.waitingPerson', { order: confirming.entry.order }),
                when: formatDateTime(confirming.entry.entered_at),
              },
            )}
          </p>
          {actionError ? (
            <p className="pts-error" role="alert">
              {t(errorKey(actionError))}
            </p>
          ) : null}
        </Modal>
      ) : null}
    </div>
  )
}
