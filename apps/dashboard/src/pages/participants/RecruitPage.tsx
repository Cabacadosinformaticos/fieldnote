// Pool recruitment page (/estudos/:studyId/participantes/convidar).
// Filters the anonymous participant pool, enforces the k-anonymity floor (count >= 5),
// previews the mobile invite card, and sends invitations to matching volunteers.
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import '../../styles/participants.css'
import { Link, useParams } from 'react-router-dom'
import { useActivities, type CaptureType } from '../../api/activities'
import { poolConcelhos, poolFreguesias } from '../../api/concelhos'
import {
  hasPoolCriteria,
  ParticipantsApiError,
  useParticipants,
  usePoolCount,
  useSendPoolInvitations,
  useStudy,
  useStudyMembers,
  type PoolCriteria,
} from '../../api/participants'
import { todayInTimezone } from '../../api/studies'
import { studyWriteReasonMessage, useStudyWritable } from '../../api/studyAccess'
import {
  ageOptions,
  formatDate,
  genderOptions,
  joinPtList,
  languageOptions,
  memberDisplayName,
  occupationOptions,
  plural,
  transportOptions,
} from '../../components/participants/format'
import ParticipantsTabs from '../../components/participants/ParticipantsTabs'
import SendInvitationsDialog from '../../components/participants/SendInvitationsDialog'
import {
  AlertTriangleIcon,
  CalendarIcon,
  ChevronDownIcon,
  ClockIcon,
  CloseIcon,
  InfoIcon,
  ShieldCheckIcon,
  TicketIcon,
  UserPlusIcon,
  UsersIcon,
} from '../../components/participants/icons'
import { LogoMark } from '../../components/icons'
import { errorKey, t, type ParticipantsKey } from '../../i18n/participants'

type AgeBand = NonNullable<PoolCriteria['age_band']>
type Occupation = NonNullable<PoolCriteria['occupation']>

const situations = occupationOptions
const ages = ageOptions

type SelectFieldKey = 'gender' | 'transport' | 'language'

const selectFields: { key: SelectFieldKey; label: string; options: { value: string; label: string }[] }[] = [
  {
    key: 'gender',
    label: 'Género',
    options: genderOptions,
  },
  {
    key: 'transport',
    label: 'Como se desloca',
    options: transportOptions,
  },
  {
    key: 'language',
    label: 'Línguas',
    options: languageOptions,
  },
]

const entryTypeKeys: Record<CaptureType, ParticipantsKey> = {
  photo: 'recruit.entryType.photo',
  text: 'recruit.entryType.text',
  audio: 'recruit.entryType.audio',
  video: 'recruit.entryType.video',
  scale: 'recruit.entryType.scale',
  choice: 'recruit.entryType.choice',
}

// Strip diacritics (NFD + combining marks) so "evora" matches "Évora" in the county search.
function normalizeSearch(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

/**
 * Anonymous pool recruitment screen.
 * Keeps live pool count requests debounced/gated and previews the exact study
 * metadata participants will see on their mobile invitation card.
 */
export default function RecruitPage() {
  const { studyId = '' } = useParams<{ studyId: string }>()
  const [county, setCounty] = useState<string | null>(null)
  const [countySearch, setCountySearch] = useState('')
  const [countyOpen, setCountyOpen] = useState(false)
  const [countyHighlight, setCountyHighlight] = useState(0)
  const [situation, setSituation] = useState<Occupation | null>(null)
  const [age, setAge] = useState<AgeBand | null>(null)
  const [other, setOther] = useState<Record<SelectFieldKey, string>>({
    gender: '',
    transport: '',
    language: '',
  })
  const [freguesiaInput, setFreguesiaInput] = useState('')
  const [freguesiaFilter, setFreguesiaFilter] = useState('')
  const [confirmOpen, setConfirmOpen] = useState(false)

  const countyWrapRef = useRef<HTMLDivElement>(null)
  const listboxId = useId()
  const freguesiaListId = useId()

  // Debounce free-text freguesia input so typing does not fire a count request per keystroke.
  // Only depends on freguesiaInput; the timer cleanup cancels any pending keystroke update.
  useEffect(() => {
    const handle = window.setTimeout(() => {
      setFreguesiaFilter(freguesiaInput.trim())
    }, 250)
    return () => window.clearTimeout(handle)
  }, [freguesiaInput])

  // Only attach the global mousedown listener while the county listbox is open.
  useEffect(() => {
    if (!countyOpen) return
    const onPointerDown = (event: MouseEvent) => {
      if (countyWrapRef.current && !countyWrapRef.current.contains(event.target as Node)) {
        setCountyOpen(false)
        setCountySearch('')
      }
    }
    window.addEventListener('mousedown', onPointerDown)
    return () => window.removeEventListener('mousedown', onPointerDown)
  }, [countyOpen])

  // Accent-insensitive county filter over the static Portuguese concelhos list.
  const filteredConcelhos = useMemo(() => {
    const term = normalizeSearch(countySearch)
    if (!term) return poolConcelhos
    return poolConcelhos.filter((name) => normalizeSearch(name).includes(term))
  }, [countySearch])

  // Narrow freguesia datalist suggestions once a county is picked; otherwise offer all.
  const freguesiaSuggestions = useMemo(() => {
    if (county && poolFreguesias[county]) {
      return poolFreguesias[county]
    }
    return Object.values(poolFreguesias).flat()
  }, [county])

  // Rebuild query criteria only when one of the filter inputs (or debounced parish) changes.
  const criteria: PoolCriteria = useMemo(
    () => ({
      concelho: county,
      occupation: situation,
      age_band: age,
      gender: (other.gender || null) as PoolCriteria['gender'],
      usual_transport: (other.transport || null) as PoolCriteria['usual_transport'],
      language: (other.language || null) as PoolCriteria['language'],
      freguesia: freguesiaFilter || null,
    }),
    [county, situation, age, other, freguesiaFilter],
  )
  const hasCriteria = hasPoolCriteria(criteria)

  const studyQuery = useStudy(studyId)
  const activitiesQuery = useActivities(studyId)
  const participantsQuery = useParticipants(studyId)
  const membersQuery = useStudyMembers(studyId)
  const write = useStudyWritable(studyId, 'member')

  const study = studyQuery.data
  const studyStatus = study?.status
  const studyClosed = studyStatus === 'closed'
  const studyDraft = studyStatus === 'draft'
  const studyRunning = studyStatus === 'running'
  const canCountPool = studyDraft || studyRunning

  const countQuery = usePoolCount(studyId, criteria, canCountPool)
  const send = useSendPoolInvitations(studyId)

  const teamLabel =
    (membersQuery.data ?? []).map((member) => memberDisplayName(member)).join(', ') || '–'
  const datesLabel =
    study?.starts_on || study?.ends_on
      ? t('poster.dateRange', {
          start: formatDate(study.starts_on),
          end: formatDate(study.ends_on),
        })
      : '–'
  const count = countQuery.data?.count ?? null
  // API returns null when matches < 5 (k-anonymity floor) to prevent demographic inference.
  const known = typeof count === 'number'
  const meterMax = known && count > 50 ? Math.ceil(count / 50) * 50 : 50 // scale meter in steps of 50
  const bar = known ? Math.min(100, (count / meterMax) * 100) : 0
  const markerLeft = (5 / meterMax) * 100 // 5 is the privacy minimum before exact counts show
  const sendError = send.error instanceof ParticipantsApiError ? send.error.code : null

  const today = todayInTimezone(study?.timezone ?? 'Europe/Lisbon')
  const endDatePassed = Boolean(study?.ends_on && today > study.ends_on)
  const studyNotStarted = Boolean(study?.starts_on && today < study.starts_on)

  const activities = useMemo(() => activitiesQuery.data ?? [], [activitiesQuery.data])
  const minutesPerDay = activities.reduce(
    (total, activity) => total + activity.expected_minutes * activity.prompts_per_day,
    0,
  )
  // Summarise distinct capture types and GPS usage for the mock mobile invitation card.
  const entriesPreviewText = useMemo(() => {
    if (activities.length === 0) {
      return t('recruit.entriesEmpty')
    }
    const seenTypes: CaptureType[] = []
    for (const activity of activities) {
      for (const kind of activity.entry_types) {
        if (kind in entryTypeKeys && !seenTypes.includes(kind as CaptureType)) {
          seenTypes.push(kind as CaptureType)
        }
      }
    }
    const typesText = joinPtList(seenTypes.map((kind) => t(entryTypeKeys[kind])))
    const withLocation = activities.filter((activity) => activity.capture_location).length
    const locationText =
      withLocation === 0
        ? t('recruit.locationNone')
        : withLocation === activities.length
          ? t('recruit.locationAll')
          : t('recruit.locationSome')
    return t('recruit.entriesSummary', {
      types: typesText || t('recruit.entryType.text'),
      location: locationText,
    })
  }, [activities])

  const participantCount = participantsQuery.data?.length ?? 0
  // Closed studies already explain why sending is disabled in the right-hand card.
  const blockedMessage =
    !write.isLoading && !write.writable && write.reason !== 'closed'
      ? studyWriteReasonMessage(write.reason)
      : ''

  // Spoken description for the visual meter bar (role="img").
  const meterAriaLabel = studyClosed
    ? t('recruit.closedTitle')
    : !hasCriteria
      ? t('recruit.noCriteriaTitle')
      : countQuery.isLoading
        ? t('recruit.counting')
        : known
          ? count === 1
            ? t('recruit.matchOne')
            : t('recruit.match', { count })
          : t('recruit.matchUnderAria')

  // Each filter setter clears send state so an earlier "sent N invites" notice goes away.
  const selectCounty = (value: string | null) => {
    send.reset()
    setCounty(value)
    setCountySearch('')
    setCountyOpen(false)
  }

  /** Toggles a single occupation chip filter on/off. */
  const toggleSituation = (id: Occupation) => {
    send.reset()
    setSituation((current) => (current === id ? null : id))
  }

  /** Toggles a single age-band chip filter on/off. */
  const toggleAge = (id: AgeBand) => {
    send.reset()
    setAge((current) => (current === id ? null : id))
  }

  /** Updates one of the secondary dropdown filters (gender, transport, language). */
  const changeOther = (key: SelectFieldKey, value: string) => {
    send.reset()
    setOther((current) => ({ ...current, [key]: value }))
  }

  // Prepend null so keyboard navigation index 0 always maps to "Any county".
  const comboOptions: (string | null)[] = [null, ...filteredConcelhos]

  return (
    <div className="pts-page">
      <header className="pts-page-head">
        <div>
          <h1 className="page-title">{t('tabs.recruit')}</h1>
          <p className="sub pts-lead">{t('recruit.subtitle')}</p>
        </div>
      </header>

      <ParticipantsTabs studyId={studyId} />

      {blockedMessage ? (
        <div className="pts-warning-box" role="status">
          <AlertTriangleIcon />
          <div>
            <strong>{blockedMessage}</strong>
          </div>
        </div>
      ) : null}

      <div className="recruit-layout">
        <div className="recruit-main">
          <section className="card pts-control-card" aria-labelledby="recruit-criteria-title">
            <div className="pts-section-head">
              <div>
                <h2 className="h2" id="recruit-criteria-title">
                  {t('recruit.criteria')}
                </h2>
                <p className="sub">{t('recruit.criteriaSub')}</p>
              </div>
            </div>

            <div className="pts-chip-group">
              <div className="pts-chip-head">
                <label className="pts-label" htmlFor="recruit-county-input">
                  {t('recruit.county')}
                </label>
                <small>{t('recruit.countyHint')}</small>
              </div>
              <div className="pts-combobox" ref={countyWrapRef}>
                <div className="pts-combobox-input-wrap">
                  <input
                    id="recruit-county-input"
                    type="text"
                    className="pts-input"
                    // ARIA combobox contract: ties input to the conditional listbox below.
                    role="combobox"
                    aria-expanded={countyOpen}
                    aria-controls={listboxId}
                    aria-autocomplete="list"
                    placeholder={t('recruit.countyPlaceholder')}
                    value={countyOpen ? countySearch : (county ?? '')}
                    onFocus={() => {
                      setCountyOpen(true)
                      setCountyHighlight(0)
                    }}
                    onChange={(event) => {
                      setCountySearch(event.target.value)
                      setCountyOpen(true)
                      setCountyHighlight(0)
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'ArrowDown') {
                        event.preventDefault()
                        setCountyOpen(true)
                        setCountyHighlight((current) =>
                          Math.min(current + 1, Math.max(0, comboOptions.length - 1)),
                        )
                      } else if (event.key === 'ArrowUp') {
                        event.preventDefault()
                        setCountyOpen(true)
                        setCountyHighlight((current) => Math.max(0, current - 1))
                      } else if (event.key === 'Enter' && countyOpen) {
                        event.preventDefault()
                        const picked = comboOptions[countyHighlight]
                        if (picked !== undefined) {
                          selectCounty(picked)
                        }
                      } else if (event.key === 'Escape' && countyOpen) {
                        event.preventDefault()
                        setCountyOpen(false)
                        setCountySearch('')
                      }
                    }}
                  />
                  {county ? (
                    <button
                      type="button"
                      className="pts-combobox-clear"
                      aria-label={t('recruit.clearCounty')}
                      onClick={() => selectCounty(null)}
                    >
                      <CloseIcon />
                    </button>
                  ) : (
                    <span className="pts-combobox-chevron" aria-hidden="true">
                      <ChevronDownIcon />
                    </span>
                  )}
                </div>

                {countyOpen ? (
                  <ul
                    id={listboxId}
                    className="pts-combobox-list"
                    role="listbox"
                    aria-label={t('recruit.county')}
                  >
                    <li
                      role="option"
                      aria-selected={county === null}
                      className={
                        countyHighlight === 0
                          ? 'pts-combobox-option is-highlighted'
                          : county === null
                            ? 'pts-combobox-option is-selected'
                            : 'pts-combobox-option'
                      }
                      onMouseDown={(event) => {
                        // Prevent blur from closing the listbox before the selection takes effect.
                        event.preventDefault()
                        selectCounty(null)
                      }}
                    >
                      {t('recruit.anyOption')}
                    </li>
                    {filteredConcelhos.length === 0 ? (
                      <li className="pts-combobox-empty">{t('recruit.countyEmpty')}</li>
                    ) : (
                      filteredConcelhos.map((name, idx) => {
                        const optionIndex = idx + 1
                        const selected = county === name
                        const highlighted = countyHighlight === optionIndex
                        return (
                          <li
                            key={name}
                            role="option"
                            aria-selected={selected}
                            className={`pts-combobox-option${selected ? ' is-selected' : ''}${highlighted ? ' is-highlighted' : ''}`}
                            onMouseDown={(event) => {
                              // Keep input focus from dropping before selectCounty runs.
                              event.preventDefault()
                              selectCounty(name)
                            }}
                          >
                            {name}
                          </li>
                        )
                      })
                    )}
                  </ul>
                ) : null}
              </div>
            </div>

            <div className="pts-chip-group">
              <div className="pts-chip-head">
                <span className="pts-label">{t('recruit.situation')}</span>
              </div>
              <div className="pts-chips">
                {situations.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={situation === item.id ? 'pts-chip is-selected' : 'pts-chip'}
                    aria-pressed={situation === item.id}
                    onClick={() => toggleSituation(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="pts-chip-group">
              <div className="pts-chip-head">
                <span className="pts-label">{t('recruit.age')}</span>
              </div>
              <div className="pts-chips">
                {ages.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={age === item.id ? 'pts-chip is-selected' : 'pts-chip'}
                    aria-pressed={age === item.id}
                    onClick={() => toggleAge(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="pts-chip-group">
              <div className="pts-chip-head">
                <span className="pts-label">{t('recruit.other')}</span>
                <small>{t('recruit.otherHint')}</small>
              </div>
              <div className="pts-other-list">
                {selectFields.map((field) => (
                  <label className="pts-other-row" key={field.key}>
                    <span>{field.label}</span>
                    <span className="pts-select-wrap">
                      <select
                        value={other[field.key]}
                        onChange={(event) => changeOther(field.key, event.target.value)}
                      >
                        {field.options.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                      <ChevronDownIcon />
                    </span>
                  </label>
                ))}
                <label className="pts-other-row">
                  <span>Freguesia</span>
                  <span className="pts-other-input-wrap">
                    <input
                      type="text"
                      className="pts-other-input"
                      maxLength={120}
                      list={freguesiaListId}
                      placeholder={t('recruit.anyOption')}
                      value={freguesiaInput}
                      onChange={(event) => {
                        send.reset()
                        setFreguesiaInput(event.target.value)
                      }}
                    />
                    <datalist id={freguesiaListId}>
                      {freguesiaSuggestions.map((name) => (
                        <option key={name} value={name} />
                      ))}
                    </datalist>
                  </span>
                </label>
              </div>
              <p className="pts-help">{t('recruit.otherHelp')}</p>
            </div>
          </section>

          <section className="card recruit-preview-card" aria-labelledby="recruit-preview-title">
            <div className="pts-section-head">
              <div>
                <h2 className="h2" id="recruit-preview-title">
                  {t('recruit.preview')}
                </h2>
                <p className="sub">{t('recruit.previewSub')}</p>
              </div>
            </div>

            <div className="recruit-preview-grid">
              <div className="recruit-preview-col">
                <span className="pts-label">{t('recruit.notice')}</span>
                <div className="recruit-notice">
                  <span className="recruit-notice-logo">
                    <LogoMark width={26} height={30} />
                  </span>
                  <span>{t('recruit.noticeText')}</span>
                </div>
                <p className="pts-help">{t('recruit.noticeHelp')}</p>
              </div>

              <div className="recruit-preview-col">
                <span className="pts-label">{t('recruit.card')}</span>
                <div className="recruit-invite-card">
                  <span className="recruit-card-kicker">{t('recruit.cardKicker')}</span>
                  <h3>{study?.title ?? t('poster.unknownStudy')}</h3>
                  <dl>
                    <div>
                      <dt>{t('recruit.team')}</dt>
                      <dd>{teamLabel}</dd>
                    </div>
                    <div>
                      <dt>{t('recruit.dates')}</dt>
                      <dd>{datesLabel}</dd>
                    </div>
                    <div>
                      <dt>{t('recruit.requests')}</dt>
                      <dd>
                        {study
                          ? t('recruit.requestsValue', { max: study.max_prompts_per_day })
                          : t('table.dash')}
                      </dd>
                    </div>
                    <div>
                      <dt>{t('recruit.duration')}</dt>
                      <dd>
                        {minutesPerDay > 0
                          ? minutesPerDay === 1
                            ? t('recruit.durationMinutesOne')
                            : t('recruit.durationMinutes', { count: minutesPerDay })
                          : t('table.dash')}
                      </dd>
                    </div>
                    <div>
                      <dt>{t('recruit.entries')}</dt>
                      <dd>{entriesPreviewText}</dd>
                    </div>
                  </dl>
                  <p className="recruit-why">
                    {county ? t('recruit.why', { county }) : t('recruit.whyNoCounty')}
                  </p>
                  <p className="recruit-validity">{t('recruit.validity')}</p>
                  <div className="recruit-card-actions">
                    <span className="btn btn-p">{t('recruit.accept')}</span>
                    <span className="btn">{t('recruit.decline')}</span>
                    <span className="recruit-later">{t('recruit.later')}</span>
                  </div>
                </div>
              </div>
            </div>
          </section>
        </div>

        <aside className="recruit-side" aria-label={t('recruit.matchTitle')}>
          <section className="card recruit-count-card" aria-labelledby="recruit-match-title">
            <div className="recruit-count-top">
              <h2 className="h2" id="recruit-match-title">
                {t('recruit.matchTitle')}
              </h2>
              <span className="pill ok recruit-live">{t('recruit.changing')}</span>
            </div>

            <div className="recruit-big-row">
              {studyClosed ? (
                <strong className="recruit-big is-small">{t('recruit.closedTitle')}</strong>
              ) : !hasCriteria ? (
                <strong className="recruit-big is-small">{t('recruit.noCriteriaTitle')}</strong>
              ) : countQuery.isLoading || !canCountPool ? (
                <strong className="recruit-big is-small">{t('recruit.counting')}</strong>
              ) : (
                <>
                  <strong className={known ? 'recruit-big' : 'recruit-big is-small'}>
                    {known ? count : t('recruit.matchUnder')}
                  </strong>
                  {known ? <span>{t('recruit.people')}</span> : null}
                </>
              )}
            </div>

            <div className="recruit-meter" role="img" aria-label={meterAriaLabel}>
              <span
                className="recruit-meter-fill"
                style={{ width: `${hasCriteria && !studyClosed ? bar : 0}%` }}
              />
              <i className="recruit-meter-marker" style={{ left: `${markerLeft}%` }} />
            </div>
            <div className="recruit-meter-labels">
              <span>0</span>
              <span className="recruit-minimum-label">{t('recruit.minimum')}</span>
              <span>{meterMax}</span>
            </div>

            {studyClosed ? (
              <div className="recruit-status is-idle">
                <InfoIcon />
                <span>{t('recruit.closedCountNote')}</span>
              </div>
            ) : !hasCriteria ? (
              <div className="recruit-status is-idle">
                <InfoIcon />
                <span>{t('recruit.noCriteria')}</span>
              </div>
            ) : countQuery.isError ? (
              <p className="pts-error">{t('recruit.countError')}</p>
            ) : countQuery.isLoading || !canCountPool ? null : (
              <div className={known ? 'recruit-status is-ok' : 'recruit-status is-warning'}>
                {known ? <ShieldCheckIcon /> : <InfoIcon />}
                <span>{known ? t('recruit.aboveMinimum') : t('recruit.belowMinimumShort')}</span>
              </div>
            )}
            <p className="pts-help">{t('recruit.belowMinimum')}</p>
          </section>

          <section className="card recruit-send-card" aria-labelledby="recruit-send-title">
            <h2 className="h2" id="recruit-send-title">
              {t('recruit.send')}
            </h2>
            <ul className="recruit-send-list">
              <li>
                <ClockIcon />
                <span>{t('recruit.sendBullet1')}</span>
              </li>
              <li>
                <CalendarIcon />
                <span>
                  {studyClosed
                    ? study?.ends_on
                      ? t('recruit.sendBulletEnded', { date: formatDate(study.ends_on) })
                      : t('recruit.sendBulletEndedNoDate')
                    : studyDraft
                      ? study?.starts_on
                        ? t('recruit.sendBullet2', { date: formatDate(study.starts_on) })
                        : t('recruit.sendBullet2NoDate')
                      : studyRunning && studyNotStarted
                        ? t('recruit.sendBullet2', { date: formatDate(study?.starts_on) })
                        : study?.ends_on && !endDatePassed
                          ? t('recruit.sendBulletRunning', { date: formatDate(study.ends_on) })
                          : t('recruit.sendBulletRunningNoDate')}
                </span>
              </li>
              <li>
                <UsersIcon />
                <span>
                  {participantCount > 0
                    ? t('recruit.sendBulletParticipants', {
                        count: plural(
                          participantCount,
                          t('recruit.participantOne'),
                          t('recruit.participantMany', { count: participantCount }),
                        ),
                      })
                    : t('recruit.sendBullet3')}
                </span>
              </li>
            </ul>

            {!studyClosed && endDatePassed && study?.ends_on ? (
              <p className="pts-help is-warning">
                {t(
                  studyDraft ? 'recruit.endDatePassedDraft' : 'recruit.endDatePassedRunning',
                  { date: formatDate(study.ends_on) },
                )}
              </p>
            ) : null}

            {studyClosed ? (
              <p className="pts-help">{t('recruit.sendEndedBlocked')}</p>
            ) : (
              <button
                type="button"
                className="btn btn-p recruit-send"
                disabled={
                  !write.writable || !hasCriteria || !known || send.isPending || send.isSuccess
                }
                onClick={() => setConfirmOpen(true)}
              >
                <UserPlusIcon />
                {!hasCriteria
                  ? t('action.sendInvitesNeedCriteria')
                  : known
                    ? count === 1
                      ? t('action.sendInvitesOne')
                      : t('action.sendInvites', { count: count ?? 0 })
                    : t('action.sendInvitesUnder')}
              </button>
            )}
            {send.isSuccess ? (
              <p className="pts-success">
                {send.data.sent === 1
                  ? t('recruit.sentOne')
                  : t('recruit.sentCount', { count: send.data.sent })}
              </p>
            ) : null}
            {sendError ? <p className="pts-error">{t(errorKey(sendError))}</p> : null}
            <p className="pts-help">{t('recruit.sendNote')}</p>
          </section>

          <section className="card pts-info-card recruit-info-card">
            <div className="pts-info-head">
              <ShieldCheckIcon />
              <h2 className="h2">{t('recruit.privacyTitle')}</h2>
            </div>
            <p className="sub">{t('recruit.privacyText')}</p>
          </section>

          <section className="card pts-info-card recruit-info-card">
            <div className="pts-info-head">
              <TicketIcon />
              <h2 className="h2">{t('recruit.byCode')}</h2>
            </div>
            <p className="sub">{t('recruit.byCodeText')}</p>
            <Link className="btn btn-sm" to={`/estudos/${studyId}/participantes/adicionar`}>
              {t('action.addParticipant')}
            </Link>
          </section>
        </aside>
      </div>

      {confirmOpen && hasCriteria && known && !studyClosed ? (
        <SendInvitationsDialog
          count={count}
          criteria={criteria}
          isPending={send.isPending}
          error={sendError}
          onConfirm={() =>
            send.mutate(criteria, {
              onSuccess: () => setConfirmOpen(false),
            })
          }
          onClose={() => setConfirmOpen(false)}
        />
      ) : null}
    </div>
  )
}
