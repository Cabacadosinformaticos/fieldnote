// Paired phones management page for team diary studies (/estudos/:studyId/telemoveis).
// Issues 10-minute QR pairing codes and lists paired phones with revocation confirmation.

import { useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import {
  diaryErrorMessage,
  diaryKeys,
  useCreatePairing,
  useRevokeDevice,
  useTeamDevices,
  type PairingOut,
  type TeamDevice,
} from '../../api/diary'
import { useStudyRole } from '../../api/studies'
import { studyWriteReasonMessage, useStudyWritable } from '../../api/studyAccess'
import { useAuth } from '../../auth/useAuth'
import { DiaryConfirmDialog, DiaryModal } from '../../components/diary/DiaryModal'
import QrCode from '../../components/participants/QrCode'
import { SmartphoneIcon } from '../../components/icons'
import { t } from '../../i18n/diary'
import '../../styles/activities.css'
import '../../styles/diary.css'

// Format ISO timestamp in European Portuguese medium date + short time.
function formatTimestamp(value: string): string {
  return new Intl.DateTimeFormat('pt-PT', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value))
}

// Format remaining milliseconds as mm:ss.
function formatCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

// Paired devices table + QR pairing modal with live 10-minute expiration countdown.
export default function TeamDevicesPage() {
  const { studyId = '' } = useParams<{ studyId: string }>()
  const { user } = useAuth()
  const queryClient = useQueryClient()
  const access = useStudyRole(studyId)
  const writeAccess = useStudyWritable(studyId, 'member')
  const writable = writeAccess.writable

  const devicesQuery = useTeamDevices(studyId)
  const createPairing = useCreatePairing(studyId)
  const revokeDevice = useRevokeDevice(studyId)

  const [pairingOpen, setPairingOpen] = useState(false)
  const [pairing, setPairing] = useState<PairingOut | null>(null)
  const [pairedDevice, setPairedDevice] = useState<TeamDevice | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [revokingDevice, setRevokingDevice] = useState<TeamDevice | null>(null)
  const [revokeError, setRevokeError] = useState('')
  const baselineDeviceIdsRef = useRef<Set<string>>(new Set())

  const signedInName = user?.name?.trim() || user?.email || ''
  const remainingMs = pairing ? Date.parse(pairing.expires_at) - nowMs : 0
  const expired = pairing !== null && remainingMs <= 0

  // Tick the countdown every second while the pairing modal has an active code.
  useEffect(() => {
    if (!pairingOpen || !pairing || pairedDevice) {
      return
    }
    const timer = window.setInterval(() => {
      setNowMs(Date.now())
    }, 1000)
    return () => window.clearInterval(timer)
  }, [pairingOpen, pairing, pairedDevice])

  // Refresh the paired phones list periodically while waiting for the researcher to scan.
  useEffect(() => {
    if (!pairingOpen || expired || pairedDevice) {
      return
    }
    const poller = window.setInterval(() => {
      void queryClient.invalidateQueries({ queryKey: diaryKeys.devices(studyId) })
    }, 5000)
    return () => window.clearInterval(poller)
  }, [expired, pairedDevice, pairingOpen, queryClient, studyId])

  // Switch the modal to a success state as soon as the polling sees the new phone.
  useEffect(() => {
    if (!pairingOpen || !pairing || pairedDevice) {
      return
    }
    const devices = devicesQuery.data ?? []
    const freshlyPaired = devices.find(
      (device) =>
        device.revoked_at === null &&
        !baselineDeviceIdsRef.current.has(device.id) &&
        device.user_id === user?.id,
    )
    if (freshlyPaired) {
      setPairedDevice(freshlyPaired)
    }
  }, [devicesQuery.data, pairing, pairingOpen, pairedDevice, user?.id])

  function requestPairing() {
    createPairing.reset()
    setPairing(null)
    setPairedDevice(null)
    baselineDeviceIdsRef.current = new Set(
      (queryClient.getQueryData<TeamDevice[]>(diaryKeys.devices(studyId)) ?? []).map(
        (device) => device.id,
      ),
    )
    setPairingOpen(true)
    createPairing.mutate(undefined, {
      onSuccess: (data) => {
        setNowMs(Date.now())
        setPairing(data)
      },
    })
  }

  function closePairingModal() {
    setPairingOpen(false)
    setPairing(null)
    setPairedDevice(null)
    void queryClient.invalidateQueries({ queryKey: diaryKeys.devices(studyId) })
  }

  async function confirmRevoke() {
    if (!revokingDevice) {
      return
    }
    setRevokeError('')
    try {
      await revokeDevice.mutateAsync(revokingDevice.id)
      setRevokingDevice(null)
    } catch (error) {
      setRevokeError(diaryErrorMessage(error))
    }
  }

  const devices = devicesQuery.data ?? []
  const readOnlyReason = !writeAccess.isLoading && !writable ? writeAccess.reason : null

  return (
    <div className="dy-page">
      <header className="dy-header">
        <div className="dy-header-copy">
          <h1 className="dy-title">{t('devices.title')}</h1>
          <p className="dy-subtitle">{t('devices.explanation')}</p>
        </div>
        <div className="dy-header-actions">
          <button
            type="button"
            className="btn btn-p"
            disabled={!writable || createPairing.isPending}
            onClick={requestPairing}
          >
            <SmartphoneIcon width={18} height={18} />
            {t('devices.pairButton')}
          </button>
        </div>
      </header>

      {readOnlyReason ? (
        <div className="dy-alert dy-alert-info" role="status">
          {studyWriteReasonMessage(readOnlyReason)}
        </div>
      ) : null}

      {devicesQuery.isLoading ? (
        <div className="dy-state" aria-busy="true">
          <span>{t('devices.loading')}</span>
        </div>
      ) : null}

      {devicesQuery.error ? (
        <div className="dy-alert dy-alert-danger" role="alert">
          <span>{diaryErrorMessage(devicesQuery.error)}</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void devicesQuery.refetch()}
          >
            {t('diary.retry')}
          </button>
        </div>
      ) : null}

      {!devicesQuery.isLoading && !devicesQuery.error && devices.length === 0 ? (
        <div className="dy-state dy-state-empty">
          <p>{t('devices.empty')}</p>
        </div>
      ) : null}

      {!devicesQuery.isLoading && !devicesQuery.error && devices.length > 0 ? (
        <div className="dy-table-wrap">
          <table className="dy-table">
            <thead>
              <tr>
                <th>{t('devices.col.person')}</th>
                <th>{t('devices.col.label')}</th>
                <th>{t('devices.col.pairedAt')}</th>
                <th>{t('devices.col.lastSeen')}</th>
                <th>{t('devices.col.status')}</th>
                <th>{t('devices.col.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {devices.map((device) => {
                const revoked = device.revoked_at !== null
                const canRevoke =
                  !revoked &&
                  writable &&
                  (device.user_id === user?.id || access.canManage)
                return (
                  <tr key={device.id}>
                    <td>{device.user_name}</td>
                    <td>{device.label}</td>
                    <td>{formatTimestamp(device.created_at)}</td>
                    <td>
                      {device.last_seen_at
                        ? formatTimestamp(device.last_seen_at)
                        : t('devices.neverSeen')}
                    </td>
                    <td>
                      <span className={revoked ? 'pill ne' : 'pill ok'}>
                        {revoked ? t('devices.status.revoked') : t('devices.status.active')}
                      </span>
                    </td>
                    <td>
                      {canRevoke ? (
                        <button
                          type="button"
                          className="btn btn-sm btn-d"
                          aria-label={t('devices.revokeAria', {
                            label: device.label,
                            person: device.user_name,
                          })}
                          onClick={() => {
                            setRevokeError('')
                            setRevokingDevice(device)
                          }}
                        >
                          {t('devices.revoke')}
                        </button>
                      ) : (
                        <span className="dy-muted">–</span>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : null}

      {pairingOpen ? (
        <DiaryModal
          title={t('devices.modalTitle')}
          closeLabel={t('devices.modalClose')}
          onClose={closePairingModal}
          footer={
            <button type="button" className="btn" onClick={closePairingModal}>
              {t('devices.modalClose')}
            </button>
          }
        >
          {createPairing.isPending ? (
            <p className="dy-muted" aria-busy="true">
              {t('devices.modalLoading')}
            </p>
          ) : createPairing.error ? (
            <div className="dy-alert dy-alert-danger" role="alert">
              <span>{diaryErrorMessage(createPairing.error)}</span>
              <button type="button" className="btn btn-sm" onClick={requestPairing}>
                {t('diary.retry')}
              </button>
            </div>
          ) : pairedDevice ? (
            <div className="dy-pairing-body" role="status">
              <p className="dy-pairing-success">
                {t('devices.modalSuccess', {
                  label: pairedDevice.label,
                  person: pairedDevice.user_name,
                })}
              </p>
              <p className="sub">{t('devices.modalSuccessHint')}</p>
            </div>
          ) : pairing ? (
            <div className="dy-pairing-body">
              <p className="sub">{t('devices.modalHint')}</p>
              <p className="sub">{t('devices.modalIdentity', { name: signedInName })}</p>
              <div className={expired ? 'dy-pairing-qr is-expired' : 'dy-pairing-qr'}>
                <QrCode value={pairing.qr_payload} label={t('devices.modalQrAlt')} />
              </div>
              <code className="dy-pairing-code">{pairing.code}</code>
              {expired ? (
                <>
                  <div className="dy-alert dy-alert-danger" role="status">
                    {t('devices.modalExpired')}
                  </div>
                  <button
                    type="button"
                    className="btn btn-p"
                    disabled={createPairing.isPending}
                    onClick={requestPairing}
                  >
                    {t('devices.modalRegenerate')}
                  </button>
                </>
              ) : (
                <span className="dy-pairing-countdown" aria-live="off">
                  {t('devices.modalCountdown', { time: formatCountdown(remainingMs) })}
                </span>
              )}
            </div>
          ) : null}
        </DiaryModal>
      ) : null}

      {revokingDevice ? (
        <DiaryConfirmDialog
          title={t('devices.revokeTitle')}
          confirmLabel={revokeDevice.isPending ? t('devices.revoking') : t('devices.revoke')}
          tone="danger"
          submitting={revokeDevice.isPending}
          error={revokeError}
          onClose={() => {
            setRevokingDevice(null)
            setRevokeError('')
          }}
          onConfirm={() => void confirmRevoke()}
        >
          {t('devices.revokeConfirm', {
            label: revokingDevice.label,
            person: revokingDevice.user_name,
          })}
        </DiaryConfirmDialog>
      ) : null}
    </div>
  )
}
