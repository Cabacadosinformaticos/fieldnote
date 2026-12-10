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
  const cancelRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    cancelRef.current?.focus()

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
        if (event.target === event.currentTarget && !submitting) {
          onClose()
        }
      }}
    >
      <div className="ad-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}>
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
