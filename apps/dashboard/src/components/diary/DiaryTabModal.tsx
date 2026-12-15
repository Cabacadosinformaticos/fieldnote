// Modal dialog for creating or renaming a diary tab.

import { useState, type FormEvent } from 'react'
import { diaryErrorMessage } from '../../api/diary'
import { t } from '../../i18n/diary'
import { DiaryModal } from './DiaryModal'

type Props = {
  mode: 'create' | 'rename'
  initialName?: string
  saving: boolean
  error: unknown
  onClose: () => void
  onSubmit: (name: string) => void
}

// Collects a 1..60 character tab name and delegates persistence to the parent mutation.
export default function DiaryTabModal({
  mode,
  initialName = '',
  saving,
  error,
  onClose,
  onSubmit,
}: Props) {
  const [name, setName] = useState(initialName)
  const [validationError, setValidationError] = useState('')

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) {
      setValidationError(t('diary.tabNameRequired'))
      return
    }
    setValidationError('')
    onSubmit(trimmed)
  }

  return (
    <DiaryModal
      title={mode === 'create' ? t('diary.tabCreateTitle') : t('diary.tabRenameTitle')}
      busy={saving}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" disabled={saving} onClick={onClose}>
            {t('diary.tabCancel')}
          </button>
          <button type="submit" form="diary-tab-form" className="btn btn-p" disabled={saving}>
            {saving ? t('diary.tabSaving') : t('diary.tabSave')}
          </button>
        </>
      }
    >
      <form id="diary-tab-form" onSubmit={handleSubmit} className="dy-field">
        <label htmlFor="diary-tab-name">{t('diary.tabNameLabel')}</label>
        <input
          id="diary-tab-name"
          className="dy-input"
          type="text"
          maxLength={60}
          placeholder={t('diary.tabNamePlaceholder')}
          value={name}
          autoFocus
          onChange={(event) => {
            setName(event.target.value)
            setValidationError('')
          }}
        />
        {validationError ? (
          <div className="dy-alert dy-alert-danger" role="alert">
            {validationError}
          </div>
        ) : null}
        {error ? (
          <div className="dy-alert dy-alert-danger" role="alert">
            {diaryErrorMessage(error)}
          </div>
        ) : null}
      </form>
    </DiaryModal>
  )
}
