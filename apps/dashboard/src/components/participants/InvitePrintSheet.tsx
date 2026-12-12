// Print-only single-use invite sheet portalled directly into document.body.

import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { t } from '../../i18n/participants'
import { LogoMark } from '../icons'
import { formatDate } from './format'
import QrCode from './QrCode'

/**
 * Renders the printable participant invite card outside #root so @media print can hide the
 * dashboard shell while printing only this sheet. Marked aria-hidden since it's invisible on screen.
 */
export default function InvitePrintSheet({
  alias,
  code,
  expiresAt,
  studyTitle,
}: {
  alias: string
  code: string
  expiresAt: string
  studyTitle?: string | null
}) {
  // Safety net: clear the print-mode body class on unmount if navigation interrupts printing ([] deps).
  useEffect(() => {
    return () => {
      document.body.classList.remove('pts-printing-invite')
    }
  }, [])

  // Portal straight to body so print CSS can hide the entire app shell cleanly.
  return createPortal(
    <article className="pts-invite-print-sheet" aria-hidden="true">
      <header className="pts-print-head">
        <div className="pts-print-brand">
          <LogoMark width={24} height={29} />
          <div>
            <strong>Fieldnote</strong>
            <span>{studyTitle ?? t('add.printTitle')}</span>
          </div>
        </div>
        <span className="pts-print-badge">{t('add.singleUse')}</span>
      </header>

      <div className="pts-print-main">
        <p className="pts-print-eyebrow">{t('add.assignedPseudonym', { id: alias })}</p>
        <h1>{t('add.printTitle')}</h1>
        <p className="pts-print-sub">{t('add.printSubtitle')}</p>

        <div className="pts-print-code-box">
          <div className="pts-print-qr">
            <QrCode value={code} label={code} />
          </div>
          <div className="pts-print-code-meta">
            <span>{t('add.codeLabel', { id: alias })}</span>
            <strong className="mono">{code}</strong>
            <small>{t('add.validUntil', { date: formatDate(expiresAt) })}</small>
            <small>
              {t('add.language')}: {t('add.languagePt')}
            </small>
          </div>
        </div>

        <section className="pts-print-steps">
          <h2>{t('add.printStepsTitle')}</h2>
          <ol>
            <li>{t('add.printStep1')}</li>
            <li>{t('add.printStep2', { code })}</li>
            <li>{t('add.printStep3', { id: alias })}</li>
          </ol>
        </section>
      </div>
    </article>,
    document.body,
  )
}
