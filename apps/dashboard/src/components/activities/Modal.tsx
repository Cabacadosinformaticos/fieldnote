// Reusable accessible modal shell shared by activity dialogs (SaveTemplate, TemplatePicker, SendNow).
import { useEffect, useId, type ReactNode } from 'react'
import { XIcon } from './ActivityIcons'

type ModalProps = {
  title: string
  closeLabel: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
}

// Dialog container with backdrop-click dismissal, Escape key handling, and aria-labelledby wiring.
export default function Modal({ title, closeLabel, onClose, children, footer }: ModalProps) {
  const titleId = useId()

  // Register Escape handler; depends on [onClose] so the latest close callback is always invoked.
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        onClose()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  return (
    <div
      className="ac-modal-backdrop"
      // Only close on backdrop mousedown when the click originated on the backdrop itself, not inside the dialog.
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose()
        }
      }}
    >
      <div className="ac-modal" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="ac-modal-header">
          <h2 className="ac-modal-title" id={titleId}>
            {title}
          </h2>
          <button type="button" className="ac-icon-button" aria-label={closeLabel} onClick={onClose}>
            <XIcon />
          </button>
        </div>
        <div className="ac-modal-body">{children}</div>
        {footer ? <div className="ac-modal-footer">{footer}</div> : null}
      </div>
    </div>
  )
}
