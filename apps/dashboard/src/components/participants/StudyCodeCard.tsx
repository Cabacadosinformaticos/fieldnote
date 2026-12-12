// Card displaying a reusable study enrollment code, its QR, usage stats, limits, and lifecycle actions.

import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import '../../styles/activities.css'
import {
  ParticipantsApiError,
  useRegenerateStudyCode,
  useUpdateStudyCode,
  type StudyCodeOut,
} from '../../api/participants'
import { errorKey, t, type ParticipantsKey } from '../../i18n/participants'
import Modal from '../activities/Modal'
import { formatDate, formatDateTime, studyCodeActions } from './format'
import { CheckIcon, CopyIcon, PrinterIcon } from './icons'
import QrCode from './QrCode'

/** Map server active/state flags to badge copy, tone, and muted card state. */
function stateLabel(code: StudyCodeOut): { key: ParticipantsKey; tone: string; off: boolean } {
  if (!code.active || code.state === 'off') {
    return { key: 'codes.off', tone: 'ne', off: true }
  }
  if (code.state === 'ended') {
    return { key: 'codes.stateEnded', tone: 'ne', off: true }
  }
  if (code.state === 'limit_reached') {
    return { key: 'codes.stateLimit', tone: 'wa', off: true }
  }
  return { key: 'codes.active', tone: 'ok', off: false }
}

/** Pick singular/zero/plural i18n key for code redemption count. */
function usesLabel(code: StudyCodeOut): ParticipantsKey {
  if (code.uses === 1) return 'codes.usesOne'
  if (code.uses === 0) return 'codes.usesNone'
  return 'codes.usesCount'
}

/** Format a singular-or-plural count sub-label (approved / declined / waiting). */
function countPart(count: number, one: ParticipantsKey, many: ParticipantsKey): string {
  return count === 1 ? t(one) : t(many, { count })
}

/**
 * Renders one reusable study code with copy-to-clipboard feedback, QR preview, limits summary,
 * toggle/edit/poster actions, and a confirmation modal before regenerating the code string.
 */
export default function StudyCodeCard({
  studyId,
  code,
  writable = true,
  onEdit,
}: {
  studyId: string
  code: StudyCodeOut
  writable?: boolean
  onEdit: (code: StudyCodeOut) => void
}) {
  const [copied, setCopied] = useState(false)
  const [confirmRegenerate, setConfirmRegenerate] = useState(false)
  const copyTimerRef = useRef<number | null>(null)
  const update = useUpdateStudyCode(studyId)
  const regenerate = useRegenerateStudyCode(studyId)
  // se o código foi desligado manualmente, sobrepõe-se ao estado vindo do servidor
  const effectiveState = !code.active ? 'off' : code.state
  const state = stateLabel(code)
  const actions = studyCodeActions(effectiveState)
  const error =
    update.error instanceof ParticipantsApiError
      ? update.error.code
      : regenerate.error instanceof ParticipantsApiError
        ? regenerate.error.code
        : null

  /** Clear any active "Copied" pill timeout. */
  const clearCopyTimer = useCallback(() => {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = null
    }
  }, [])

  // Clear copy-feedback timer on unmount; clearCopyTimer is stable ([]).
  useEffect(() => clearCopyTimer, [clearCopyTimer])

  /** Copy the study code to the clipboard and flash "Copied" for 2 seconds. */
  const copy = () => {
    if (!navigator.clipboard) return
    navigator.clipboard
      .writeText(code.code)
      .then(() => {
        setCopied(true)
        clearCopyTimer()
        copyTimerRef.current = window.setTimeout(() => {
          setCopied(false)
          copyTimerRef.current = null
        }, 2000)
      })
      .catch(() => setCopied(false))
  }

  /** Flip the code's active flag if writable and permitted by its current state. */
  const toggle = () => {
    if (!writable || !actions.toggle) return
    update.mutate({
      codeId: code.id,
      payload: { active: !code.active },
    })
  }

  const hasActions = actions.toggle || actions.edit || actions.regenerate || actions.poster

  return (
    <article className={state.off ? 'card pts-code-card is-off' : 'card pts-code-card'}>
      <header className="pts-code-head">
        <div>
          <h3>{code.name}</h3>
          <div className="pts-code-line">
            <span className="mono">{code.code}</span>
            <button type="button" className="pts-copy-button" onClick={copy}>
              {copied ? <CheckIcon /> : <CopyIcon />}
              {copied ? t('action.copied') : t('action.copyCode')}
            </button>
          </div>
        </div>
        <span className={`pill ${state.tone}`}>{t(state.key)}</span>
      </header>

      <div className="pts-code-body">
        <div className="pts-code-qr">
          <QrCode value={code.code} label={code.code} />
        </div>
        <dl className="pts-code-facts">
          <div>
            <dt>{t('codes.uses')}</dt>
            <dd>
              <strong>{t(usesLabel(code), { count: code.uses })}</strong>
              <small>
                {t('codes.usesCounts', {
                  approved: countPart(
                    code.approved_count,
                    'codes.approvedOne',
                    'codes.approvedMany',
                  ),
                  declined: countPart(
                    code.declined_count,
                    'codes.declinedOne',
                    'codes.declinedMany',
                  ),
                  waiting: countPart(
                    code.waiting_count,
                    'codes.waitingOne',
                    'codes.waitingMany',
                  ),
                })}
              </small>
            </dd>
          </div>
          <div>
            <dt>{t('codes.until')}</dt>
            <dd>
              <strong>{formatDate(code.expires_at)}</strong>
              <small>{t('codes.createdAt', { date: formatDateTime(code.created_at) })}</small>
            </dd>
          </div>
          <div>
            <dt>{t('codes.approval')}</dt>
            <dd>
              <strong>
                {code.requires_approval ? t('codes.approvalOn') : t('codes.approvalOff')}
              </strong>
            </dd>
          </div>
          <div>
            <dt>{t('codes.limit')}</dt>
            <dd>
              <strong>
                {code.max_uses === null
                  ? t('codes.noMaximum')
                  : code.max_uses === 1
                    ? t('codes.limitOne')
                    : t('codes.limitCount', { count: code.max_uses })}
              </strong>
            </dd>
          </div>
          <div>
            <dt>{t('codes.hourly')}</dt>
            <dd>
              <strong>
                {code.max_per_hour === null
                  ? t('codes.noMaximum')
                  : t('codes.hourlyCount', { count: code.max_per_hour })}
              </strong>
            </dd>
          </div>
          <div>
            <dt>{t('codes.account')}</dt>
            <dd>
              <strong>{code.requires_account ? t('codes.accountYes') : t('codes.accountNo')}</strong>
            </dd>
          </div>
        </dl>
      </div>

      {error ? <p className="pts-error">{t(errorKey(error))}</p> : null}

      {hasActions ? (
        <footer className="pts-code-foot">
          {actions.toggle ? (
            <button
              type="button"
              className={code.active ? 'btn btn-sm btn-d' : 'btn btn-sm'}
              disabled={!writable || update.isPending}
              onClick={toggle}
            >
              {code.active ? t('action.turnOff') : t('action.turnOn')}
            </button>
          ) : null}
          {actions.edit ? (
            <button
              type="button"
              className="btn btn-sm"
              disabled={!writable}
              onClick={() => onEdit(code)}
            >
              {t('codes.edit')}
            </button>
          ) : null}
          {actions.regenerate ? (
            <button
              type="button"
              className="btn btn-sm"
              disabled={!writable || regenerate.isPending}
              onClick={() => setConfirmRegenerate(true)}
            >
              {t('action.newCode')}
            </button>
          ) : null}
          {actions.poster ? (
            <Link
              className="btn btn-sm btn-dk"
              to={`/estudos/${studyId}/participantes/codigos/cartaz?code=${code.id}`}
            >
              <PrinterIcon />
              {t('action.seePrintPoster')}
            </Link>
          ) : null}
        </footer>
      ) : (
        <footer className="pts-code-foot">
          <p className="pts-help">{t('codes.endedNote')}</p>
        </footer>
      )}

      {confirmRegenerate ? (
        <Modal
          title={t('codes.regenerateConfirmTitle')}
          closeLabel={t('action.close')}
          onClose={() => {
            if (!regenerate.isPending) {
              setConfirmRegenerate(false)
            }
          }}
          footer={
            <>
              <button
                type="button"
                className="btn"
                disabled={regenerate.isPending}
                onClick={() => setConfirmRegenerate(false)}
              >
                {t('action.cancel')}
              </button>
              <button
                type="button"
                className="btn btn-d"
                disabled={regenerate.isPending}
                onClick={() =>
                  regenerate.mutate(code.id, {
                    onSuccess: () => setConfirmRegenerate(false),
                  })
                }
              >
                {t('action.newCode')}
              </button>
            </>
          }
        >
          <p className="sub">{t('codes.regenerateConfirmBody')}</p>
        </Modal>
      ) : null}
    </article>
  )
}
