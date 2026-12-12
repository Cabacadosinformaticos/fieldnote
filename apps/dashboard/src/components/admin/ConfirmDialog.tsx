// Modal confirmation dialog used across the admin pages for destructive or irreversible actions.

import { useEffect, useId, useRef, type ReactNode } from 'react'
import { t } from '../../i18n/admin'
import { CloseIcon } from './icons'

type Props = {
  title: string
  confirmLabel: string
  cancelLabel?: string
  tone?: 'primary' | 'danger'
  submitting?: boolean
  error?: string
  onClose: () => void
  onConfirm: () => void
  children: ReactNode
}

/**
 * Accessible confirmation modal that traps Escape/backdrop dismissal while a request is in flight
 * and hands focus back to whatever opened it once closed.
 */
export default function ConfirmDialog({
  title,
  confirmLabel,
  cancelLabel = t('common.cancel'),
  tone = 'primary',
  submitting = false,
  error = '',
  onClose,
  onConfirm,
  children,
}: Props) {
  const titleId = useId()
  // Focus Cancel first, not Confirm, so an accidental Enter doesn't wipe anything.
  const cancelRef = useRef<HTMLButtonElement | null>(null)

  // Move focus into the dialog on mount and bind Escape; depends on onClose/submitting so
  // the key handler always sees the latest lock state without re-focusing unless those change.
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    cancelRef.current?.focus()

    // Keep keyboard users from closing mid-request while the confirm mutation is running.
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !submitting) {
        onClose()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      previous?.focus()
    }
  }, [onClose, submitting])

  return (
    <div
      className="ad-overlay ad-overlay-confirm"
      onMouseDown={(event) => {
        // Only treat clicks directly on the backdrop as a dismiss, not drags starting inside the card.
        if (event.target === event.currentTarget && !submitting) {
          onClose()
        }
      }}
    >
      <div
        className="ad-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        // role="dialog" + aria-modal hides background content from screen readers while open.
      >
        <div className="ad-dialog-head">
          <h2 id={titleId} className="ad-dialog-title">
            {title}
          </h2>
          <button
            type="button"
            className="ad-dialog-close"
            aria-label={t('common.close')}
            onClick={onClose}
            disabled={submitting}
          >
            <CloseIcon />
          </button>
        </div>

        <div className="ad-dialog-body">
          <div className="ad-confirm-dialog-copy">{children}</div>
          {error ? (
            // role="alert" announces failed confirmations immediately without shifting focus.
            <p className="ad-form-error" role="alert">
              {error}
            </p>
          ) : null}
        </div>

        <div className="ad-dialog-foot">
          <button
            ref={cancelRef}
            type="button"
            className="btn"
            onClick={onClose}
            disabled={submitting}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={tone === 'danger' ? 'btn btn-d' : 'btn btn-p'}
            onClick={onConfirm}
            disabled={submitting}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
