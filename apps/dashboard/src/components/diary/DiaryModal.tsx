// Accessible modal and confirmation dialog primitives styled with diary.css tokens.

import { useEffect, useId, useRef, type ReactNode } from 'react'
import { XIcon } from '../activities/ActivityIcons'
import { t } from '../../i18n/diary'

type ModalProps = {
  title: string
  closeLabel?: string
  busy?: boolean
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
}

// Generic accessible dialog supporting Escape key, backdrop dismiss, and focus restoration.
export function DiaryModal({
  title,
  closeLabel = t('devices.modalClose'),
  busy = false,
  onClose,
  children,
  footer,
}: ModalProps) {
  const titleId = useId()
  const closeRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeRef.current?.focus()

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !busy) {
        onClose()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      previous?.focus()
    }
  }, [onClose, busy])

  return (
    <div
      className="ac-modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) {
          onClose()
        }
      }}
    >
      <div className="ac-modal" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="ac-modal-header">
          <h2 className="ac-modal-title" id={titleId}>
            {title}
          </h2>
          <button
            ref={closeRef}
            type="button"
            className="ac-icon-button"
            aria-label={closeLabel}
            disabled={busy}
            onClick={onClose}
          >
            <XIcon />
          </button>
        </div>
        <div className="ac-modal-body">{children}</div>
        {footer ? <div className="ac-modal-footer">{footer}</div> : null}
      </div>
    </div>
  )
}

type ConfirmProps = {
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

// Confirmation modal that focuses Cancel by default to prevent accidental destructive actions.
export function DiaryConfirmDialog({
  title,
  confirmLabel,
  cancelLabel = t('diary.tabCancel'),
  tone = 'primary',
  submitting = false,
  error = '',
  onClose,
  onConfirm,
  children,
}: ConfirmProps) {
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
      className="ac-modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !submitting) {
          onClose()
        }
      }}
    >
      <div className="ac-modal" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="ac-modal-header">
          <h2 className="ac-modal-title" id={titleId}>
            {title}
          </h2>
          <button
            type="button"
            className="ac-icon-button"
            aria-label={t('devices.modalClose')}
            disabled={submitting}
            onClick={onClose}
          >
            <XIcon />
          </button>
        </div>
        <div className="ac-modal-body">
          <div>{children}</div>
          {error ? (
            <div className="dy-alert dy-alert-danger" role="alert">
              {error}
            </div>
          ) : null}
        </div>
        <div className="ac-modal-footer">
          <button
            ref={cancelRef}
            type="button"
            className="btn"
            disabled={submitting}
            onClick={onClose}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={tone === 'danger' ? 'btn btn-d' : 'btn btn-p'}
            disabled={submitting}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
