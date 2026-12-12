// Dialog for saving an existing activity as a reusable template in the researcher's library.
import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  activityTemplatesErrorMessage,
  useSaveAsTemplate,
} from '../../api/activityTemplates'
import { t } from '../../i18n/activityTemplates'
import type { Activity } from '../../api/activities'
import Modal from './Modal'

type Props = {
  studyId: string
  activity: Activity
  onClose: () => void
  onOpenTemplates: () => void
}

// Modal form with focus trapping, initial input focus, and success shortcut to the template picker.
export default function SaveTemplateDialog({
  studyId,
  activity,
  onClose,
  onOpenTemplates,
}: Props) {
  const [name, setName] = useState(activity.title)
  const [saved, setSaved] = useState(false)
  const [nameError, setNameError] = useState('')
  const inputRef = useRef<HTMLInputElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const saveTemplate = useSaveAsTemplate(studyId)

  // Capture the opener element, move focus into the name input, trap Tab cycling inside the dialog,
  // and restore focus when closed. Empty deps [] because this runs for the dialog's mount lifetime.
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const dialog = contentRef.current?.closest('[role="dialog"]') as HTMLElement | null
    const focusable = () =>
      Array.from(
        dialog?.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter((element) => !element.hidden)

    inputRef.current?.focus()
    function trapFocus(event: KeyboardEvent) {
      if (event.key !== 'Tab' || !dialog) {
        return
      }
      const elements = focusable()
      const first = elements[0]
      const last = elements[elements.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last?.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first?.focus()
      }
    }

    dialog?.addEventListener('keydown', trapFocus)
    return () => {
      dialog?.removeEventListener('keydown', trapFocus)
      previous?.focus()
    }
  }, [])

  // Validate non-empty template name and submit via React Query mutation.
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setNameError('')
    if (!name.trim()) {
      setNameError(t('save.nameRequired'))
      inputRef.current?.focus()
      return
    }
    saveTemplate.mutate(
      { activityId: activity.id, name: name.trim() },
      { onSuccess: () => setSaved(true) },
    )
  }

  const errorMessage = nameError || (
    saveTemplate.error ? activityTemplatesErrorMessage(saveTemplate.error) : ''
  )

  return (
    <Modal title={t('save.title')} closeLabel={t('picker.close')} onClose={onClose}>
      <div ref={contentRef} className="tp-dialog-content">
        {saved ? (
          <div className="tp-success" role="status">
            <p>{t('save.success')}</p>
            <button type="button" className="tp-link-button" onClick={onOpenTemplates}>
              {t('save.viewTemplates')}
            </button>
          </div>
        ) : (
          <form id="tp-save-form" onSubmit={submit}>
            <div className="tp-field">
              <label htmlFor="tp-template-name">{t('save.name')}</label>
              <input
                ref={inputRef}
                id="tp-template-name"
                name="name"
                type="text"
                maxLength={80}
                required
                value={name}
                aria-describedby={errorMessage ? 'tp-template-name-error' : undefined}
                onChange={(event) => {
                  setName(event.target.value)
                  setNameError('')
                }}
              />
            </div>
            {errorMessage ? (
              <p id="tp-template-name-error" className="tp-error" role="alert">
                {errorMessage}
              </p>
            ) : null}
          </form>
        )}
      </div>
      {!saved ? (
        <div className="tp-modal-actions">
          <button type="button" className="btn btn-sm" onClick={onClose}>
            {t('save.cancel')}
          </button>
          <button
            type="submit"
            form="tp-save-form"
            className="btn btn-sm btn-p"
            disabled={saveTemplate.isPending}
          >
            {t('save.submit')}
          </button>
        </div>
      ) : null}
    </Modal>
  )
}
