// Printable recruitment poster builder (/estudos/:studyId/participantes/cartaz).
// Lets researchers pair a study invite code with a layout style and QR/code mode
// and print directly via @media print rules scoped by a body class.
import { useEffect, useState } from 'react'
import '../../styles/participants.css'
import '../../styles/activities.css'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useActivities } from '../../api/activities'
import { useStudyLiveRefresh } from '../../api/entries'
import {
  participantsKeys,
  useStudy,
  useStudyCodes,
  useStudyMembers,
  type StudyCodeOut,
} from '../../api/participants'
import Modal from '../../components/activities/Modal'
import PosterPreview, {
  type PosterContent,
  type PosterStyle,
} from '../../components/participants/PosterPreview'
import { formatDate, memberDisplayName } from '../../components/participants/format'
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  PrinterIcon,
} from '../../components/participants/icons'
import { t, type ParticipantsKey } from '../../i18n/participants'

const styles: { key: PosterStyle; labelKey: ParticipantsKey }[] = [
  { key: 'info', labelKey: 'poster.styleInfo' },
  { key: 'solid', labelKey: 'poster.styleSolid' },
  { key: 'circle', labelKey: 'poster.styleCircle' },
  { key: 'band', labelKey: 'poster.styleBand' },
  { key: 'minimal', labelKey: 'poster.styleMinimal' },
]

const contents: {
  key: PosterContent
  labelKey: ParticipantsKey
  subKey: ParticipantsKey
}[] = [
  { key: 'code', labelKey: 'poster.contentCode', subKey: 'poster.contentCodeSub' },
  { key: 'qr', labelKey: 'poster.contentQr', subKey: 'poster.contentQrSub' },
  { key: 'both', labelKey: 'poster.contentBoth', subKey: 'poster.contentBothSub' },
]

/** Derives status badge metadata and whether a code can still accept new joins. */
function codeStateMeta(code: StudyCodeOut): { labelKey: ParticipantsKey; pill: string; active: boolean } {
  if (!code.active || code.state === 'off') {
    return { labelKey: 'codes.off', pill: 'ne', active: false }
  }
  if (code.state === 'ended') {
    return { labelKey: 'codes.stateEnded', pill: 'ne', active: false }
  }
  if (code.state === 'limit_reached') {
    return { labelKey: 'codes.stateLimit', pill: 'wa', active: false }
  }
  return { labelKey: 'codes.active', pill: 'ok', active: true }
}

/** Decorative thumbnail inside each style picker button (hidden from screen readers). */
function StyleThumb({ style }: { style: PosterStyle }) {
  return (
    // Button text carries the accessible name, so keep the mini graphic decorative.
    <span className={`poster-thumb poster-thumb-${style}`} aria-hidden="true">
      <i className="poster-thumb-bar" />
      <i className="poster-thumb-line" />
      <i className="poster-thumb-block" />
      <i className="poster-thumb-dot" />
    </span>
  )
}

/**
 * Poster customiser and print preview page.
 * Warns before printing if the selected code is off, ended, or at its usage cap.
 */
export default function PosterPage() {
  const { studyId = '' } = useParams<{ studyId: string }>()
  const [searchParams, setSearchParams] = useSearchParams()
  const [style, setStyle] = useState<PosterStyle>('info')
  const [content, setContent] = useState<PosterContent>('both')
  const [confirmPrint, setConfirmPrint] = useState(false)
  const codes = useStudyCodes(studyId)
  const study = useStudy(studyId)
  const members = useStudyMembers(studyId)
  const activities = useActivities(studyId)
  useStudyLiveRefresh(studyId, [participantsKeys.root])

  // Scope poster print rules to this page so Ctrl+P elsewhere keeps normal layout.
  // Empty deps: only runs on mount/unmount so leaving the route always cleans up body.
  useEffect(() => {
    document.body.classList.add('pts-printing-poster')
    return () => {
      document.body.classList.remove('pts-printing-poster')
    }
  }, [])

  // Estimate daily participant effort shown on the flyer from all configured activities.
  const team = (members.data ?? []).map((member) => memberDisplayName(member))
  const minutesPerDay = (activities.data ?? []).reduce(
    (total, activity) => total + activity.expected_minutes * activity.prompts_per_day,
    0,
  )
  const styleName = t(styles.find((item) => item.key === style)?.labelKey ?? 'poster.styleInfo')

  // Fall back to the first code if ?code= is missing or points to a deleted code.
  const chosenId = searchParams.get('code')
  const selected = codes.data?.find((code) => code.id === chosenId) ?? codes.data?.[0]
  const selectedState = selected ? codeStateMeta(selected) : null

  /** Prints immediately for active codes, or prompts confirmation if the code cannot be used. */
  const triggerPrint = () => {
    if (!selected || !selectedState) return
    if (!selectedState.active) {
      setConfirmPrint(true)
      return
    }
    window.print()
  }

  return (
    <div className="pts-page pts-poster-page">
      <Link className="pts-back" to={`/estudos/${studyId}/participantes/codigos`}>
        <ArrowLeftIcon />
        {t('action.backToCodes')}
      </Link>

      <header className="pts-page-head pts-poster-head">
        <div>
          <h1 className="page-title">{t('poster.title')}</h1>
          <p className="sub pts-lead">{t('poster.sub')}</p>
        </div>
        <button
          type="button"
          className="btn btn-p"
          disabled={!selected}
          onClick={triggerPrint}
        >
          <PrinterIcon />
          {t('action.printPoster')}
        </button>
      </header>

      {codes.isLoading ? (
        <div className="card pts-state">
          <p>{t('poster.loading')}</p>
        </div>
      ) : codes.isError ? (
        <div className="card pts-state">
          <p>{t('poster.error')}</p>
          <button type="button" className="btn btn-sm" onClick={() => codes.refetch()}>
            {t('codes.retry')}
          </button>
        </div>
      ) : !selected || !selectedState ? (
        <div className="card pts-state">
          <p>{t('poster.noCode')}</p>
          <Link className="btn btn-sm" to={`/estudos/${studyId}/participantes/codigos/novo`}>
            {t('action.newPosterCode')}
          </Link>
        </div>
      ) : (
        <div className="poster-layout">
          <aside className="poster-controls">
            {!selectedState.active ? (
              <div className="pts-warning-box" role="status">
                <AlertTriangleIcon />
                <div>
                  <strong>
                    {t('poster.inactiveWarningTitle', {
                      state: t(selectedState.labelKey).toLowerCase(),
                    })}
                  </strong>
                  <p>{t('poster.inactiveWarningBody')}</p>
                </div>
              </div>
            ) : null}

            {codes.data && codes.data.length > 1 ? (
              <section className="card pts-control-card" aria-labelledby="poster-code-title">
                <h2 className="h2" id="poster-code-title">
                  {t('poster.selectCode')}
                </h2>
                <label className="pts-field">
                  <select
                    className="pts-input"
                    value={selected.id}
                    onChange={(event) => setSearchParams({ code: event.target.value })}
                  >
                    {codes.data.map((code) => (
                      <option key={code.id} value={code.id}>
                        {code.name}
                      </option>
                    ))}
                  </select>
                </label>
              </section>
            ) : null}

            <section className="card pts-control-card" aria-labelledby="poster-style-title">
              <h2 className="h2" id="poster-style-title">
                {t('poster.style')}
              </h2>
              <p className="sub">{t('poster.styleSub')}</p>
              <div className="poster-style-grid">
                {styles.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className={
                      style === item.key ? 'poster-style-button is-active' : 'poster-style-button'
                    }
                    // Expose selected state to assistive tech instead of relying only on .is-active.
                    aria-pressed={style === item.key}
                    onClick={() => setStyle(item.key)}
                  >
                    <StyleThumb style={item.key} />
                    <span>{t(item.labelKey)}</span>
                  </button>
                ))}
              </div>
            </section>

            <section className="card pts-control-card" aria-labelledby="poster-content-title">
              <h2 className="h2" id="poster-content-title">
                {t('poster.content')}
              </h2>
              <p className="sub">{t('poster.contentSub')}</p>
              <div className="poster-content-list">
                {contents.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className={
                      content === item.key
                        ? 'poster-content-button is-active'
                        : 'poster-content-button'
                    }
                    aria-pressed={content === item.key}
                    onClick={() => setContent(item.key)}
                  >
                    <span>
                      <strong>{t(item.labelKey)}</strong>
                      <small>{t(item.subKey)}</small>
                    </span>
                  </button>
                ))}
              </div>
            </section>

            <section className="card pts-control-card" aria-labelledby="poster-rules-title">
              <div className="pts-side-head">
                <h2 className="h2" id="poster-rules-title">
                  {t('poster.rules')}
                </h2>
                <span className={`pill ${selectedState.pill}`}>{t(selectedState.labelKey)}</span>
              </div>
              <p className="sub">
                {t('poster.rulesSub', {
                  name: selected.name,
                  date: formatDate(selected.expires_at),
                })}
              </p>
              <div className="poster-rule">
                <div>
                  <strong>{t('poster.limit')}</strong>
                  <p>{t('poster.limitHelp')}</p>
                </div>
                <span className="pill ne">
                  {selected.max_uses === null
                    ? t('poster.limitValueNone')
                    : selected.max_uses === 1
                      ? t('poster.limitValueOne')
                      : t('poster.limitValue', { count: selected.max_uses })}
                </span>
              </div>
              <div className="poster-rule">
                <div>
                  <strong>{t('poster.approval')}</strong>
                  <p>{t('poster.approvalHelp')}</p>
                </div>
                <span className={selected.requires_approval ? 'pill ok' : 'pill wa'}>
                  {selected.requires_approval
                    ? t('poster.approvalValueOn')
                    : t('poster.approvalValueOff')}
                </span>
              </div>
            </section>
          </aside>

          <section className="poster-preview-panel" aria-labelledby="poster-preview-title">
            <div className="pts-poster-preview-head">
              <h2 className="h2" id="poster-preview-title">
                {t('poster.preview')}
              </h2>
              <span className="pill ne">{t('poster.previewStyle', { name: styleName })}</span>
            </div>
            <div className="poster-stage">
              <PosterPreview
                style={style}
                content={content}
                studyTitle={study.data?.title ?? t('poster.unknownStudy')}
                startsOn={study.data?.starts_on ?? null}
                endsOn={study.data?.ends_on ?? null}
                team={team}
                code={selected.code}
                expiresAt={selected.expires_at}
                minutesPerDay={minutesPerDay > 0 ? minutesPerDay : null}
              />
            </div>
            <p className="pts-poster-note">{t('poster.previewNote')}</p>
          </section>
        </div>
      )}

      {confirmPrint && selected && selectedState ? (
        <Modal
          title={t('poster.printInactiveTitle')}
          closeLabel={t('action.close')}
          onClose={() => setConfirmPrint(false)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setConfirmPrint(false)}>
                {t('action.cancel')}
              </button>
              <button
                type="button"
                className="btn btn-p"
                onClick={() => {
                  setConfirmPrint(false)
                  // Wait one frame so the modal finishes unmounting before print captures the page.
                  window.requestAnimationFrame(() => window.print())
                }}
              >
                <PrinterIcon />
                {t('poster.printAnyway')}
              </button>
            </>
          }
        >
          <p className="sub">
            {t('poster.printInactiveBody', {
              name: selected.name,
              state: t(selectedState.labelKey).toLowerCase(),
            })}
          </p>
        </Modal>
      ) : null}
    </div>
  )
}
