import { useCallback, useEffect, useRef, useState } from 'react'
import { t } from '../../i18n/participants'
import { formatDate, printInviteSheet } from './format'
import { AlertTriangleIcon, CheckIcon, CloseIcon, CopyIcon, PrinterIcon } from './icons'
import InvitePrintSheet from './InvitePrintSheet'
import QrCode from './QrCode'

export default function PersonalCodeModal({
  alias,
  code,
  expiresAt,
  studyTitle,
  onClose,
}: {
  alias: string
  code: string
  expiresAt: string
  studyTitle?: string | null
  onClose: () => void
}) {
  const [copied, setCopied] = useState(false)
  const [codeSaved, setCodeSaved] = useState(false)
  const [confirmingClose, setConfirmingClose] = useState(false)
  const copyTimerRef = useRef<number | null>(null)

  const clearCopyTimer = useCallback(() => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = null
    }
  }, [])

  useEffect(() => clearCopyTimer, [clearCopyTimer])

  const requestClose = useCallback(() => {
    if (!codeSaved) {
      setConfirmingClose(true)
      return
    }
    onClose()
  }, [codeSaved, onClose])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (confirmingClose) {
        setConfirmingClose(false)
        return
      }
      requestClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [confirmingClose, requestClose])

  const copy = () => {
    if (!navigator.clipboard) return
    navigator.clipboard
      .writeText(code)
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

  const handlePrint = () => {
    printInviteSheet(() => setCodeSaved(true))
  }

  return (
    <div className="pts-modal-backdrop">
      <div
        className="pts-modal pts-add-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pts-personal-code-title"
      >
        <header className="pts-modal-head">
          <div>
            <h2 id="pts-personal-code-title">{t('personalCode.title', { id: alias })}</h2>
            <p className="sub">{t('personalCode.sub')}</p>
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

        <div className="pts-modal-body">
          <div className="pts-invite-grid">
            <div>
              <span className="pts-eyebrow">{t('personalCode.label', { id: alias })}</span>
              <p className="pts-invite-code mono">{code}</p>
              <div className="pts-invite-meta">
                <span className="pill ok">{t('add.singleUse')}</span>
                <span className="pill ne">
                  {t('add.validUntil', { date: formatDate(expiresAt) })}
                </span>
              </div>
              <div className="pts-warning-box">
                <AlertTriangleIcon />
                <div>
                  <strong>{t('personalCode.warningTitle')}</strong>
                  <p>{t('personalCode.warningBody')}</p>
                </div>
              </div>
              <p className="sub">{t('personalCode.delivery', { id: alias })}</p>
            </div>
            <div className="pts-invite-qr">
              <QrCode value={code} label={code} />
              <p className="sub">{t('personalCode.qrNote')}</p>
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
        </div>

        <footer className="pts-modal-foot">
          <button type="button" className="btn btn-p" onClick={requestClose}>
            {t('action.finish')}
          </button>
        </footer>
      </div>

      <InvitePrintSheet alias={alias} code={code} expiresAt={expiresAt} studyTitle={studyTitle} />

      {confirmingClose ? (
        <div className="pts-modal-backdrop pts-modal-nested">
          <div
            className="pts-modal pts-confirm"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="pts-personal-discard-title"
            aria-describedby="pts-personal-discard-body"
          >
            <h2 id="pts-personal-discard-title">{t('add.confirmDiscardTitle')}</h2>
            <p id="pts-personal-discard-body">{t('add.confirmDiscardBody')}</p>
            <footer className="pts-modal-foot">
              <button type="button" className="btn" onClick={() => setConfirmingClose(false)}>
                {t('action.keepOpen')}
              </button>
              <button type="button" className="btn btn-d" onClick={onClose}>
                {t('action.closeAnyway')}
              </button>
            </footer>
          </div>
        </div>
      ) : null}
    </div>
  )
}
