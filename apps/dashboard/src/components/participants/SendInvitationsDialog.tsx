// Confirmation dialog shown before dispatching recruitment pool invitation emails.

import { useEffect, useRef } from 'react'
import '../../styles/activities.css'
import type { PoolCriteria } from '../../api/participants'
import { errorKey, t } from '../../i18n/participants'
import Modal from '../activities/Modal'
import { describePoolCriteria } from './format'

/**
 * Summarizes the matching participant count and active pool criteria before triggering bulk invites,
 * locking focus on Cancel on mount and restoring previous focus if still in the DOM on close.
 */
export default function SendInvitationsDialog({
  count,
  criteria,
  isPending,
  error,
  onConfirm,
  onClose,
}: {
  count: number
  criteria: PoolCriteria
  isPending: boolean
  error: string | null
  onConfirm: () => void
  onClose: () => void
}) {
  const cancelRef = useRef<HTMLButtonElement>(null)
  const criteriaLines = describePoolCriteria(criteria)

  // Mount-only ([]): focus Cancel on open and restore prior focus on unmount if still connected.
  useEffect(() => {
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    cancelRef.current?.focus()
    return () => {
      if (previousFocus?.isConnected) {
        previousFocus.focus()
      }
    }
  }, [])

  /** Prevent dismissing the dialog while the invitation batch request is in flight. */
  const safeClose = () => {
    if (!isPending) {
      onClose()
    }
  }

  return (
    <Modal
      title={t('recruit.confirmTitle')}
      closeLabel={t('action.close')}
      onClose={safeClose}
      footer={
        <>
          <button
            ref={cancelRef}
            type="button"
            className="btn"
            disabled={isPending}
            onClick={safeClose}
          >
            {t('action.cancel')}
          </button>
          <button
            type="button"
            className="btn btn-p"
            disabled={isPending}
            onClick={onConfirm}
          >
            {isPending
              ? t('recruit.sending')
              : count === 1
                ? t('action.sendInvitesOne')
                : t('action.sendInvites', { count })}
          </button>
        </>
      }
    >
      <p className="sub">
        {count === 1
          ? t('recruit.confirmBodyOne')
          : t('recruit.confirmBody', { count })}
      </p>
      <ul className="pts-confirm-criteria">
        {criteriaLines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <p className="pts-help">{t('recruit.confirmNote')}</p>
      {error ? (
        <p className="pts-error" role="alert">
          {t(errorKey(error))}
        </p>
      ) : null}
    </Modal>
  )
}
