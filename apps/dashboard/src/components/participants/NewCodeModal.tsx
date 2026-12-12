// Route modal for creating a new reusable self-enrollment study code.

import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ParticipantsApiError, useCreateStudyCode, useStudy } from '../../api/participants'
import { todayInTimezone } from '../../api/studies'
import { studyWriteReasonMessage, useStudyWritable } from '../../api/studyAccess'
import { errorKey, t } from '../../i18n/participants'
import { defaultCodeEndDate } from './format'
import { AlertTriangleIcon, CloseIcon } from './icons'
import Switch from './Switch'

/**
 * Creates a named study code with optional total/hourly caps, approval gate, and account requirement.
 * Defaults end_date to min(today + 14, study ends_on) until the user picks a custom date.
 */
export default function NewCodeModal({ studyId }: { studyId: string }) {
  const navigate = useNavigate()
  const createCode = useCreateStudyCode(studyId)
  const study = useStudy(studyId)
  const write = useStudyWritable(studyId, 'member')
  const [name, setName] = useState('')
  const [endOverride, setEndOverride] = useState<string | null>(null)
  const [limitOn, setLimitOn] = useState(false)
  const [limit, setLimit] = useState('10')
  const [hourlyOn, setHourlyOn] = useState(false)
  const [hourly, setHourly] = useState('20')
  const [approvalOn, setApprovalOn] = useState(true)
  const [accountOn, setAccountOn] = useState(false)

  const today = todayInTimezone(study.data?.timezone ?? 'Europe/Lisbon')
  const end = endOverride ?? defaultCodeEndDate(today, study.data?.ends_on)
  const blockedMessage =
    !write.isLoading && !write.writable ? studyWriteReasonMessage(write.reason) : ''

  /** Navigate back to the study codes tab when dismissed or after creation. */
  const close = useCallback(() => {
    navigate(`/estudos/${studyId}/participantes/codigos`)
  }, [navigate, studyId])

  // Dismiss on Escape; re-subscribes only if close identity changes (studyId).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [close])

  /** Submit the new study code if the user has write permission in this study. */
  const submit = () => {
    if (!write.writable) return
    createCode.mutate(
      {
        name: name.trim(),
        end_date: end,
        max_uses: limitOn ? Number(limit) || null : null,
        max_per_hour: hourlyOn ? Number(hourly) || null : null,
        requires_approval: approvalOn,
        requires_account: accountOn,
      },
      { onSuccess: close },
    )
  }

  const error = createCode.error instanceof ParticipantsApiError ? createCode.error.code : null

  return (
    <div className="pts-modal-backdrop">
      <div
        className="pts-modal pts-code-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pts-code-title"
      >
        <header className="pts-modal-head">
          <div>
            <h2 id="pts-code-title">{t('newCode.title')}</h2>
            <p className="sub">{t('newCode.sub')}</p>
          </div>
          <button
            type="button"
            className="pts-icon-button"
            aria-label={t('action.close')}
            onClick={close}
          >
            <CloseIcon />
          </button>
        </header>

        <div className="pts-modal-body">
          {blockedMessage ? (
            <div className="pts-warning-box" role="status">
              <AlertTriangleIcon />
              <div>
                <strong>{blockedMessage}</strong>
              </div>
            </div>
          ) : null}

          <label className="pts-field">
            <span className="pts-label">{t('newCode.name')}</span>
            <input
              className="pts-input"
              value={name}
              onChange={(event) => setName(event.target.value)}
              disabled={!write.writable || createCode.isPending}
            />
            <span className="pts-help">{t('newCode.nameHelp')}</span>
          </label>

          <label className="pts-field pts-field-narrow">
            <span className="pts-label">{t('newCode.end')}</span>
            <input
              className="pts-input"
              type="date"
              min={today}
              value={end}
              onChange={(event) => setEndOverride(event.target.value)}
              disabled={!write.writable || createCode.isPending}
            />
            <span className="pts-help">{t('newCode.endHelp')}</span>
          </label>

          <div className="pts-switch-list">
            <div className="pts-switch-row">
              <div>
                <span className="pts-label">{t('newCode.limit')}</span>
                <span className="pts-help">{t('newCode.limitHelp')}</span>
                {limitOn ? (
                  <input
                    className="pts-input pts-input-inline"
                    type="number"
                    min={1}
                    value={limit}
                    onChange={(event) => setLimit(event.target.value)}
                    disabled={!write.writable || createCode.isPending}
                    aria-label={t('newCode.limit')}
                  />
                ) : null}
              </div>
              <Switch
                checked={limitOn}
                onChange={setLimitOn}
                label={t('newCode.limit')}
                disabled={!write.writable || createCode.isPending}
              />
            </div>

            <div className="pts-switch-row">
              <div>
                <span className="pts-label">{t('newCode.hourly')}</span>
                <span className="pts-help">{t('newCode.hourlyHelp')}</span>
                {hourlyOn ? (
                  <input
                    className="pts-input pts-input-inline"
                    type="number"
                    min={1}
                    value={hourly}
                    onChange={(event) => setHourly(event.target.value)}
                    disabled={!write.writable || createCode.isPending}
                    aria-label={t('newCode.hourly')}
                  />
                ) : null}
              </div>
              <Switch
                checked={hourlyOn}
                onChange={setHourlyOn}
                label={t('newCode.hourly')}
                disabled={!write.writable || createCode.isPending}
              />
            </div>

            <div className="pts-switch-row">
              <div>
                <span className="pts-label">{t('newCode.approval')}</span>
                <span className="pts-help">{t('newCode.approvalHelp')}</span>
                {!approvalOn ? (
                  <span className="pts-help is-warning" role="alert">
                    {limitOn
                      ? t('newCode.approvalOffWarning')
                      : t('newCode.approvalOffNoLimitWarning')}
                  </span>
                ) : null}
              </div>
              <Switch
                checked={approvalOn}
                onChange={setApprovalOn}
                label={t('newCode.approval')}
                disabled={!write.writable || createCode.isPending}
              />
            </div>

            <div className="pts-switch-row">
              <div>
                <span className="pts-label">{t('newCode.account')}</span>
                <span className="pts-help">{t('newCode.accountHelp')}</span>
              </div>
              <Switch
                checked={accountOn}
                onChange={setAccountOn}
                label={t('newCode.account')}
                disabled={!write.writable || createCode.isPending}
              />
            </div>
          </div>

          <p className="pts-note">{t('newCode.note')}</p>
          {error ? <p className="pts-error">{t(errorKey(error))}</p> : null}
        </div>

        <footer className="pts-modal-foot">
          <button type="button" className="btn" onClick={close}>
            {t('action.cancel')}
          </button>
          <button
            type="button"
            className="btn btn-p"
            disabled={!write.writable || !name.trim() || !end || createCode.isPending}
            onClick={submit}
          >
            {createCode.isPending ? t('newCode.creating') : t('newCode.create')}
          </button>
        </footer>
      </div>
    </div>
  )
}
