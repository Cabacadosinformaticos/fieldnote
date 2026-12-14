// Dialog allowing researchers to trigger an immediate prompt for all or selected active participants.
import { useState } from 'react'
import { type Activity } from '../../api/activities'
import { participantLabel, useParticipants } from '../../api/participants'
import { promptRequestsErrorMessage, useCreatePromptRequests } from '../../api/promptRequests'
import { t } from '../../i18n/activities'
import { CheckIcon, InfoIcon, WarningIcon } from './ActivityIcons'
import Modal from './Modal'
import PromptRequestList from './PromptRequestList'

type SendNowDialogProps = {
  studyId: string
  activity: Activity
  timezone: string
  onClose: () => void
}

// Who gets the prompt: every active participant or a hand-picked subset.
type RecipientMode = 'all' | 'selected'

// Modal combining recipient selection (all active vs checklist), send-now dispatch, and request history.
export default function SendNowDialog({
  studyId,
  activity,
  timezone,
  onClose,
}: SendNowDialogProps) {
  const participantsQuery = useParticipants(studyId)
  // Posts to POST /studies/{id}/prompt-requests. The API only stores pending rows (202); the
  // scheduler decides the time and sends the notification later.
  const createRequests = useCreatePromptRequests(studyId)
  const [mode, setMode] = useState<RecipientMode>('all')
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [sentCount, setSentCount] = useState<number | null>(null)
  const [validationError, setValidationError] = useState('')

  // Only active participants can receive prompts; pending/withdrawn/erasure rows are excluded.
  const activeParticipants = (participantsQuery.data ?? []).filter(
    (participant) => participant.status === 'active',
  )
  const activeIds = activeParticipants.map((participant) => participant.id)
  const targetIds =
    mode === 'all' ? activeIds : activeIds.filter((id) => selectedIds.includes(id))
  const targetCount = targetIds.length

  // Toggle a single participant id in custom selection mode and clear stale feedback banners.
  function toggleParticipant(participantId: string) {
    setSentCount(null)
    setValidationError('')
    setSelectedIds((current) =>
      current.includes(participantId)
        ? current.filter((id) => id !== participantId)
        : [...current, participantId],
    )
  }

  // Switch between "all active" and "selected"; pre-selects everyone the first time "selected" is opened.
  function changeMode(nextMode: RecipientMode) {
    setMode(nextMode)
    setSentCount(null)
    setValidationError('')
    if (nextMode === 'selected' && selectedIds.length === 0) {
      setSelectedIds(activeIds)
    }
  }

  // Validate batch size (1..200) and enqueue immediate prompt requests on the backend.
  function submit() {
    setSentCount(null)
    setValidationError('')
    if (targetIds.length === 0) {
      setValidationError(t('sendNow.selectAtLeastOne'))
      return
    }
    // 200 cap matches the backend limit so we fail before sending a huge array.
    if (targetIds.length > 200) {
      setValidationError(t('sendNow.tooManySelected'))
      return
    }
    // Success here only means "queued", not "sent". The real outcome (planned, unplanned with a
    // reason) shows up in the history list below once the scheduler closes each request.
    createRequests.mutate(
      { activity_id: activity.id, participant_ids: targetIds },
      {
        onSuccess: (created) => {
          setSentCount(created.length)
        },
      },
    )
  }

  // Button text shows the count so the researcher knows how many participants will be notified.
  const confirmLabel = createRequests.isPending
    ? t('sendNow.sending')
    : targetCount === 1
      ? t('sendNow.confirmOne')
      : t('sendNow.confirm', { count: targetCount })

  const errorMessage =
    validationError || (createRequests.error ? promptRequestsErrorMessage(createRequests.error) : '')

  return (
    <Modal
      title={t('sendNow.dialogTitle', { title: activity.title })}
      closeLabel={t('common.close')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            {t('common.close')}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-p"
            disabled={
              createRequests.isPending ||
              participantsQuery.isLoading ||
              targetCount === 0 ||
              targetCount > 200
            }
            onClick={submit}
          >
            {confirmLabel}
          </button>
        </>
      }
    >
      <div className="ac-info-box">
        <InfoIcon />
        <span>{t('sendNow.explanation')}</span>
      </div>

      {participantsQuery.isLoading ? (
        <p className="ac-sub">{t('state.loading')}</p>
      ) : activeParticipants.length === 0 ? (
        <p className="ac-sub">{t('sendNow.noActiveParticipants')}</p>
      ) : (
        <div className="ac-field">
          <span className="ac-label" id="send-now-mode">
            {t('sendNow.modeLabel')}
          </span>
          <div className="ac-send-modes" role="radiogroup" aria-labelledby="send-now-mode">
            <label className="ac-send-mode">
              <input
                type="radio"
                name="send-now-mode"
                checked={mode === 'all'}
                onChange={() => changeMode('all')}
              />
              <span>
                {activeParticipants.length === 1
                  ? t('sendNow.modeAllOne')
                  : t('sendNow.modeAll', { count: activeParticipants.length })}
              </span>
            </label>
            <label className="ac-send-mode">
              <input
                type="radio"
                name="send-now-mode"
                checked={mode === 'selected'}
                onChange={() => changeMode('selected')}
              />
              <span>{t('sendNow.modeSelected')}</span>
            </label>
          </div>

          {mode === 'selected' ? (
            <div className="ac-send-picker">
              <div className="ac-send-picker-actions">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    setSentCount(null)
                    setSelectedIds(activeIds)
                  }}
                >
                  {t('sendNow.selectAll')}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    setSentCount(null)
                    setSelectedIds([])
                  }}
                >
                  {t('sendNow.clearSelection')}
                </button>
              </div>
              <div className="ac-send-participants">
                {activeParticipants.map((participant) => {
                  const checked = selectedIds.includes(participant.id)
                  return (
                    <label className="ac-send-participant-row" key={participant.id}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleParticipant(participant.id)}
                      />
                      <span className="mono">{participantLabel(participant)}</span>
                    </label>
                  )
                })}
              </div>
            </div>
          ) : null}
        </div>
      )}

      {errorMessage ? (
        <div className="ac-warning-box" role="alert">
          <WarningIcon />
          <span>{errorMessage}</span>
        </div>
      ) : null}

      {sentCount !== null ? (
        <div className="ac-success-box" role="status">
          <CheckIcon />
          <span>
            {sentCount === 1
              ? t('sendNow.successOne')
              : t('sendNow.success', { count: sentCount })}
          </span>
        </div>
      ) : null}

      {/* History of requests for this activity. It polls while any request is pending. */}
      <div className="ac-send-history">
        <h3 className="ac-label">{t('promptRequests.title')}</h3>
        <PromptRequestList studyId={studyId} activityId={activity.id} timezone={timezone} />
      </div>
    </Modal>
  )
}
