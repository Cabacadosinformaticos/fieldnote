// Two-step modal for enrolling a participant manually and handing them a single-use invite code.

import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ParticipantsApiError, useAddParticipant, useStudy } from '../../api/participants'
import { studyWriteReasonMessage, useStudyWritable } from '../../api/studyAccess'
import { errorKey, t } from '../../i18n/participants'
import { formatDate, printInviteSheet } from './format'
import {
  AlertTriangleIcon,
  CheckIcon,
  CloseIcon,
  CopyIcon,
  LockIcon,
  PrinterIcon,
  ShieldCheckIcon,
} from './icons'
import InvitePrintSheet from './InvitePrintSheet'
import QrCode from './QrCode'

type Step = 'data' | 'invite'
type PendingDiscard = 'close' | 'another' | null

/**
 * Step 1 collects optional name/email (held separately from pseudonymized study data);
 * Step 2 displays the assigned pseudonym, single-use code, QR, and printable sheet,
 * guarding against closing before the researcher copies or prints the code.
 */
export default function AddParticipantModal({ studyId }: { studyId: string }) {
  const navigate = useNavigate()
  const addParticipant = useAddParticipant(studyId)
  const study = useStudy(studyId)
  const write = useStudyWritable(studyId, 'member')
  const [step, setStep] = useState<Step>('data')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [copied, setCopied] = useState(false)
  // Single-use codes can't be retrieved once closed, so nag the researcher if they didn't copy or print it.
  const [codeSaved, setCodeSaved] = useState(false)
  const [pendingDiscard, setPendingDiscard] = useState<PendingDiscard>(null)
  const copyTimerRef = useRef<number | null>(null)

  const created = addParticipant.data
  const participantAlias = created?.alias ?? ''
  const invite = created?.invite_code
  const blockedMessage =
    !write.isLoading && !write.writable ? studyWriteReasonMessage(write.reason) : ''

  /** Cancel any active "Copied" pill timeout so we don't setState after unmount or reset. */
  const clearCopyTimer = useCallback(() => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = null
    }
  }, [])

  // Cleanup timer on unmount; clearCopyTimer is stable ([]).
  useEffect(() => clearCopyTimer, [clearCopyTimer])

  /** Leave the modal route back to the participants list. */
  const closeNow = useCallback(() => {
    navigate(`/estudos/${studyId}/participantes`)
  }, [navigate, studyId])

  /** Clear form and mutation state so another participant can be added in the same modal session. */
  const resetForm = useCallback(() => {
    clearCopyTimer()
    addParticipant.reset()
    setStep('data')
    setName('')
    setEmail('')
    setCopied(false)
    setCodeSaved(false)
    setPendingDiscard(null)
  }, [addParticipant, clearCopyTimer])

  /** Confirm before closing if a fresh single-use invite hasn't been copied or printed yet. */
  const requestClose = useCallback(() => {
    if (step === 'invite' && invite && !codeSaved) {
      setPendingDiscard('close')
      return
    }
    closeNow()
  }, [closeNow, codeSaved, invite, step])

  /** Same unsaved-code guard as requestClose, but resets to Step 1 instead of leaving the modal. */
  const requestAnother = () => {
    if (step === 'invite' && invite && !codeSaved) {
      setPendingDiscard('another')
      return
    }
    resetForm()
  }

  // Bind Escape globally: dismiss the nested discard prompt first if open, otherwise attempt close.
  // Deps keep the handler in sync with the nested dialog flag and latest codeSaved state.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (pendingDiscard) {
        setPendingDiscard(null)
        return
      }
      requestClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pendingDiscard, requestClose])

  /** Copy the generated invite code and mark it as saved so closing won't prompt. */
  const copy = () => {
    if (!invite || !navigator.clipboard) return
    navigator.clipboard
      .writeText(invite.code)
      .then(() => {
        setCopied(true)
        setCodeSaved(true)
        clearCopyTimer()
        copyTimerRef.current = window.setTimeout(() => {
          setCopied(false)
          copyTimerRef.current = null
        }, 2000)
      })
      .catch(() => setCopied(false))
  }

  /** Open the browser print dialog scoped to InvitePrintSheet and mark the code as saved. */
  const handlePrint = () => {
    if (!invite) return
    printInviteSheet(() => setCodeSaved(true))
  }

  /** Create the participant via API (converting blank optional fields to null) and advance to Step 2. */
  const submit = () => {
    if (!write.writable) return
    addParticipant.mutate(
      {
        name: name.trim() ? name.trim() : null,
        email: email.trim() ? email.trim() : null,
      },
      {
        onSuccess: () => {
          setCodeSaved(false)
          setCopied(false)
          setStep('invite')
        },
      },
    )
  }

  const error =
    addParticipant.error instanceof ParticipantsApiError ? addParticipant.error.code : null

  return (
    <div className="pts-modal-backdrop">
      <div
        className="pts-modal pts-add-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pts-add-title"
      >
        <header className="pts-modal-head">
          <div>
            <h2 id="pts-add-title">{t('add.title')}</h2>
          </div>
          <button
            type="button"
            className="pts-icon-button"
            aria-label={t('action.close')}
            onClick={requestClose}
          >
            <CloseIcon />
          </button>
        </header>

        <ol className="pts-steps">
          <li className={step === 'data' ? 'is-current' : 'is-done'}>
            <span className="pts-step-dot">{step === 'data' ? 1 : <CheckIcon />}</span>
            {t('add.stepData')}
          </li>
          <li className={step === 'invite' ? 'is-current' : ''}>
            <span className="pts-step-dot">2</span>
            {t('add.stepInvite')}
          </li>
        </ol>

        {step === 'data' ? (
          <>
            <div className="pts-modal-body">
              {blockedMessage ? (
                <div className="pts-warning-box" role="status">
                  <AlertTriangleIcon />
                  <div>
                    <strong>{blockedMessage}</strong>
                  </div>
                </div>
              ) : null}

              <div className="pts-field-row">
                <div className="pts-field">
                  <span className="pts-label">{t('add.language')}</span>
                  <p className="pts-fixed-value">{t('add.languagePt')}</p>
                </div>
                <div className="pts-field">
                  <span className="pts-label">
                    {t('add.pseudonym')} <em>{t('add.pseudonymAuto')}</em>
                  </span>
                  <p className="pts-help">{t('add.pseudonymAutoHint')}</p>
                </div>
              </div>

              <div className="pts-field-row">
                <label className="pts-field">
                  <span className="pts-label">{t('add.name')}</span>
                  <input
                    className="pts-input"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    disabled={!write.writable || addParticipant.isPending}
                    autoComplete="off"
                  />
                </label>
                <label className="pts-field">
                  <span className="pts-label">{t('add.email')}</span>
                  <input
                    className="pts-input"
                    type="email"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    disabled={!write.writable || addParticipant.isPending}
                    autoComplete="off"
                  />
                </label>
              </div>
              <div className="pts-info-box">
                <LockIcon />
                <p>{t('add.privacy')}</p>
              </div>
              {error ? <p className="pts-error">{t(errorKey(error))}</p> : null}
            </div>
            <footer className="pts-modal-foot">
              <button type="button" className="btn" onClick={closeNow}>
                {t('action.cancel')}
              </button>
              <button
                type="button"
                className="btn btn-p"
                disabled={!write.writable || addParticipant.isPending}
                onClick={submit}
              >
                {addParticipant.isPending ? t('add.generating') : t('add.generate')}
              </button>
            </footer>
          </>
        ) : (
          <>
            <div className="pts-modal-body">
              <div className="pts-assigned-banner">
                <strong className="mono">
                  {t('add.assignedPseudonym', { id: participantAlias })}
                </strong>
                <span>{t('add.languagePt')}</span>
              </div>

              <section className="pts-summary-box" aria-label={t('add.summaryTitle')}>
                <span className="pts-eyebrow">{t('add.summaryTitle')}</span>
                <dl className="pts-summary-grid">
                  <div>
                    <dt>{t('add.pseudonym')}</dt>
                    <dd className="mono">{participantAlias}</dd>
                  </div>
                  <div>
                    <dt>{t('add.language')}</dt>
                    <dd>{t('add.languagePt')}</dd>
                  </div>
                  <div>
                    <dt>{t('add.summaryName')}</dt>
                    <dd>{name.trim() || t('add.summaryNotProvided')}</dd>
                  </div>
                  <div>
                    <dt>{t('add.summaryEmail')}</dt>
                    <dd>{email.trim() || t('add.summaryNotProvided')}</dd>
                  </div>
                </dl>
              </section>

              <div className="pts-invite-grid">
                <div>
                  <span className="pts-eyebrow">
                    {t('add.codeLabel', { id: participantAlias })}
                  </span>
                  <p className="pts-invite-code mono">{invite?.code}</p>
                  <div className="pts-invite-meta">
                    <span className="pill ok">{t('add.singleUse')}</span>
                    <span className="pill ne">
                      {t('add.validUntil', { date: formatDate(invite?.expires_at) })}
                    </span>
                  </div>
                  <div className="pts-warning-box">
                    <AlertTriangleIcon />
                    <div>
                      <strong>{t('add.warningTitle')}</strong>
                      <p>{t('add.warningBody', { id: participantAlias })}</p>
                    </div>
                  </div>
                  <p className="sub">{t('add.delivery', { id: participantAlias })}</p>
                </div>
                <div className="pts-invite-qr">
                  <QrCode value={invite?.code ?? ''} label={invite?.code} />
                  <p className="sub">{t('add.qrNote')}</p>
                  <div className="pts-invite-qr-actions">
                    <button type="button" className="btn btn-sm" onClick={copy}>
                      {copied ? <CheckIcon /> : <CopyIcon />}
                      {copied ? t('action.copied') : t('action.copyCode')}
                    </button>
                    <button type="button" className="btn btn-sm" onClick={handlePrint}>
                      <PrinterIcon />
                      {t('action.printInvite')}
                    </button>
                  </div>
                </div>
              </div>
              <div className="pts-code-note">
                <ShieldCheckIcon />
                <p>
                  {t('add.posterLead')}{' '}
                  <Link to={`/estudos/${studyId}/participantes/codigos`}>{t('add.seeCodes')}</Link>
                </p>
              </div>
            </div>
            <footer className="pts-modal-foot">
              <button type="button" className="btn" onClick={requestAnother}>
                {t('add.another')}
              </button>
              <button type="button" className="btn btn-p" onClick={requestClose}>
                {t('action.finish')}
              </button>
            </footer>
            {invite ? (
              <InvitePrintSheet
                alias={participantAlias}
                code={invite.code}
                expiresAt={invite.expires_at}
                studyTitle={study.data?.title}
              />
            ) : null}
          </>
        )}
      </div>

      {pendingDiscard ? (
        <div className="pts-modal-backdrop pts-modal-nested">
          <div
            // alertdialog + aria-describedby lets screen readers announce both the title and warning copy.
            className="pts-modal pts-confirm"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="pts-discard-title"
            aria-describedby="pts-discard-body"
          >
            <h2 id="pts-discard-title">{t('add.confirmDiscardTitle')}</h2>
            <p id="pts-discard-body">{t('add.confirmDiscardBody')}</p>
            <footer className="pts-modal-foot">
              <button type="button" className="btn" onClick={() => setPendingDiscard(null)}>
                {t('action.keepOpen')}
              </button>
              <button
                type="button"
                className="btn btn-d"
                onClick={() => (pendingDiscard === 'another' ? resetForm() : closeNow())}
              >
                {t('action.closeAnyway')}
              </button>
            </footer>
          </div>
        </div>
      ) : null}
    </div>
  )
}
