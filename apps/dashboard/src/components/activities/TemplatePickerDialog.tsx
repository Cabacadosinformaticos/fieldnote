// Dialog for browsing saved activity templates, creating an activity from one, or deleting a template.
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  activityTemplatesErrorMessage,
  useActivityTemplates,
  useCreateFromTemplate,
  useDeleteTemplate,
  type ActivityTemplate,
} from '../../api/activityTemplates'
import { studyWriteReasonMessage, useStudyWritable } from '../../api/studyAccess'
import { t } from '../../i18n/activityTemplates'
import ConfirmDialog from '../admin/ConfirmDialog'
import Modal from './Modal'

type Props = {
  studyId: string
  onClose: () => void
}

const typeLabels: Record<string, string> = {
  photo: t('type.photo'),
  text: t('type.text'),
  video: t('type.video'),
  audio: t('type.audio'),
  scale: t('type.scale'),
  choice: t('type.choice'),
  drawing: t('type.drawing'),
}

// Modal dialog listing the researcher's templates with nested ConfirmDialog deletion support.
export default function TemplatePickerDialog({ studyId, onClose }: Props) {
  const navigate = useNavigate()
  const templatesQuery = useActivityTemplates()
  const createActivity = useCreateFromTemplate(studyId)
  const deleteTemplate = useDeleteTemplate()
  const write = useStudyWritable(studyId, 'design')
  const [confirming, setConfirming] = useState<ActivityTemplate | null>(null)
  const dialogContentRef = useRef<HTMLDivElement | null>(null)
  const blockedMessage =
    !write.isLoading && !write.writable ? studyWriteReasonMessage(write.reason) : ''

  // Focus the dialog close button on mount and trap Tab within whichever [role="dialog"] is on top
  // (the picker itself or the nested ConfirmDialog); restores focus on unmount. Empty deps [] = mount only.
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const content = dialogContentRef.current
    const initialDialog = content?.closest('[role="dialog"]') as HTMLElement | null
    initialDialog?.querySelector<HTMLElement>('.ac-icon-button')?.focus()

    function trapTopDialog(event: KeyboardEvent) {
      if (event.key !== 'Tab') {
        return
      }
      const dialogs = document.querySelectorAll<HTMLElement>('[role="dialog"]')
      const dialog = dialogs[dialogs.length - 1]
      if (!dialog) {
        return
      }
      const elements = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => !element.hidden)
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

    // captura na fase de capture para apanhar o diálogo de confirmação por cima
    document.addEventListener('keydown', trapTopDialog, true)
    return () => {
      document.removeEventListener('keydown', trapTopDialog, true)
      previous?.focus()
    }
  }, [])

  // Guard against closing the underlying picker while the delete confirmation modal is open.
  function closePicker() {
    if (!confirming) {
      onClose()
    }
  }

  // Instantiate the chosen template inside this study and open it in ActivityEditPage.
  function createFromTemplate(template: ActivityTemplate) {
    createActivity.mutate(
      { templateId: template.id },
      {
        onSuccess: (activity) => {
          onClose()
          navigate(`/estudos/${studyId}/atividades/${activity.id}`)
        },
      },
    )
  }

  // Delete the template selected in the confirmation modal and close the confirmation prompt.
  function confirmDelete() {
    if (!confirming) {
      return
    }
    deleteTemplate.mutate(confirming.id, {
      onSuccess: () => setConfirming(null),
    })
  }

  return (
    <>
      <Modal title={t('picker.title')} closeLabel={t('picker.close')} onClose={closePicker}>
        <div ref={dialogContentRef} className="tp-dialog-content">
          {templatesQuery.isLoading ? (
            <p className="tp-muted" role="status">
              {t('picker.loading')}
            </p>
          ) : templatesQuery.error ? (
            <p className="tp-error" role="alert">
              {activityTemplatesErrorMessage(templatesQuery.error)}
            </p>
          ) : templatesQuery.data?.length ? (
            <ul className="tp-template-list">
              {templatesQuery.data.map((template) => (
                <li className="tp-template" key={template.id}>
                  <div className="tp-template-copy">
                    <h3>{template.name}</h3>
                    <p className="tp-template-title">{template.title}</p>
                    <p className="tp-muted">
                      {t('picker.types', {
                        types: template.entry_types
                          .map((type) => typeLabels[type] ?? type)
                          .join(', '),
                      })}
                      {' · '}
                      {t(
                        template.prompts_per_day === 1
                          ? 'picker.requestsOne'
                          : 'picker.requestsMany',
                        { count: template.prompts_per_day },
                      )}
                      {' · '}
                      {t('picker.minutes', { count: template.expected_minutes })}
                    </p>
                  </div>
                  <div className="tp-template-actions">
                    <button
                      type="button"
                      className="btn btn-sm btn-p"
                      disabled={write.isLoading || !write.writable || createActivity.isPending}
                      title={blockedMessage || undefined}
                      onClick={() => createFromTemplate(template)}
                    >
                      {createActivity.isPending
                        ? t('picker.creating')
                        : t('picker.create')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-d"
                      disabled={deleteTemplate.isPending}
                      onClick={() => setConfirming(template)}
                    >
                      {t('picker.delete')}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="tp-muted">{t('picker.empty')}</p>
          )}

          {blockedMessage ? (
            <p className="tp-muted" role="status">
              {t('picker.readOnly', { reason: blockedMessage })}
            </p>
          ) : null}

          {createActivity.error ? (
            <p className="tp-error" role="alert">
              {activityTemplatesErrorMessage(createActivity.error)}
            </p>
          ) : null}
        </div>
      </Modal>

      {confirming ? (
        <ConfirmDialog
          title={t('picker.deleteTitle')}
          confirmLabel={t('picker.deleteAction')}
          cancelLabel={t('save.cancel')}
          tone="danger"
          submitting={deleteTemplate.isPending}
          error={
            deleteTemplate.error ? activityTemplatesErrorMessage(deleteTemplate.error) : ''
          }
          onClose={() => {
            if (!deleteTemplate.isPending) {
              setConfirming(null)
              deleteTemplate.reset()
            }
          }}
          onConfirm={confirmDelete}
        >
          {t('picker.deleteConfirm', { name: confirming.name })}
        </ConfirmDialog>
      ) : null}
    </>
  )
}
