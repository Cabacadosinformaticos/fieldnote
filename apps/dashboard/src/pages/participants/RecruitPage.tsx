import { useMemo, useState } from 'react'
import '../../styles/participants.css'
import { Link, useParams } from 'react-router-dom'
import {
  hasPoolCriteria,
  ParticipantsApiError,
  usePoolCount,
  useSendPoolInvitations,
  useStudy,
  useStudyMembers,
  type PoolCriteria,
} from '../../api/participants'
import { todayInTimezone } from '../../api/studies'
import {
  ageOptions,
  emailDisplayName,
  formatDate,
  genderOptions,
  languageOptions,
  occupationOptions,
  transportOptions,
} from '../../components/participants/format'
import ParticipantsTabs from '../../components/participants/ParticipantsTabs'
import SendInvitationsDialog from '../../components/participants/SendInvitationsDialog'
import {
  CalendarIcon,
  ChevronDownIcon,
  ClockIcon,
  InfoIcon,
  PlusIcon,
  ShieldCheckIcon,
  TicketIcon,
  UserPlusIcon,
  UsersIcon,
} from '../../components/participants/icons'
import { LogoMark } from '../../components/icons'
import { errorKey, t } from '../../i18n/participants'

interface Option {
  id: string
  label: string
}

type AgeBand = NonNullable<PoolCriteria['age_band']>
type Occupation = NonNullable<PoolCriteria['occupation']>

const initialCounties: Option[] = [
  { id: 'Lisboa', label: 'Lisboa' },
  { id: 'Amadora', label: 'Amadora' },
  { id: 'Odivelas', label: 'Odivelas' },
]

const extraCounties: Option[] = [
  { id: 'Setúbal', label: 'Setúbal' },
  { id: 'Sintra', label: 'Sintra' },
  { id: 'Loures', label: 'Loures' },
]

const situations = occupationOptions
const ages = ageOptions

type OtherKey = 'gender' | 'transport' | 'language' | 'freguesia'

const otherFields: { key: OtherKey; label: string; options: { value: string; label: string }[] }[] = [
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
  {
    key: 'freguesia',
    label: 'Freguesia',
    options: [
      { value: '', label: 'Qualquer' },
      { value: 'Estrela', label: 'Estrela' },
      { value: 'Misericórdia', label: 'Misericórdia' },
      { value: 'Ajuda', label: 'Ajuda' },
    ],
  },
]

const initialOther: Record<OtherKey, string> = {
  gender: '',
  transport: '',
  language: '',
  freguesia: '',
}

export default function RecruitPage() {
  const { studyId = '' } = useParams<{ studyId: string }>()
  const [counties, setCounties] = useState(initialCounties)
  const [county, setCounty] = useState<string | null>(null)
  const [situation, setSituation] = useState<Occupation | null>(null)
  const [age, setAge] = useState<AgeBand | null>(null)
  const [other, setOther] = useState(initialOther)
  const [confirmOpen, setConfirmOpen] = useState(false)

  const criteria: PoolCriteria = useMemo(
    () => ({
      concelho: county,
      occupation: situation,
      age_band: age,
      gender: (other.gender || null) as PoolCriteria['gender'],
      usual_transport: (other.transport || null) as PoolCriteria['usual_transport'],
      language: (other.language || null) as PoolCriteria['language'],
      freguesia: other.freguesia || null,
    }),
    [county, situation, age, other],
  )
  const hasCriteria = hasPoolCriteria(criteria)

  const countQuery = usePoolCount(studyId, criteria)
  const send = useSendPoolInvitations(studyId)
  const studyQuery = useStudy(studyId)
  const membersQuery = useStudyMembers(studyId)
  const study = studyQuery.data
  const teamLabel =
    (membersQuery.data ?? [])
      .map((member) => emailDisplayName(member.email))
      .join(', ') || '–'
  const datesLabel =
    study?.starts_on || study?.ends_on
      ? t('poster.dateRange', {
          start: formatDate(study.starts_on),
          end: formatDate(study.ends_on),
        })
      : '–'
  const count = countQuery.data?.count ?? null
  const known = typeof count === 'number'
  const bar = typeof count === 'number' ? Math.min(100, (count / 50) * 100) : 0
  const sendError =
    send.error instanceof ParticipantsApiError ? send.error.code : null
  const today = todayInTimezone(study?.timezone ?? 'Europe/Lisbon')
  const studyEnded = Boolean(study?.ends_on && today > study.ends_on)
  const studyNotStarted = Boolean(study?.starts_on && today < study.starts_on)
  const studyRunning = Boolean(
    study?.starts_on && today >= study.starts_on && !studyEnded,
  )

  const toggleCounty = (id: string) => {
    send.reset()
    setCounty((current) => (current === id ? null : id))
  }

  const toggleSituation = (id: Occupation) => {
    send.reset()
    setSituation((current) => (current === id ? null : id))
  }

  const toggleAge = (id: AgeBand) => {
    send.reset()
    setAge((current) => (current === id ? null : id))
  }

  const changeOther = (key: OtherKey, value: string) => {
    send.reset()
    setOther((current) => ({ ...current, [key]: value }))
  }

  return (
    <div className="pts-page">
      <header className="pts-page-head">
        <div>
          <h1 className="page-title">{t('tabs.recruit')}</h1>
          <p className="sub pts-lead">{t('recruit.subtitle')}</p>
        </div>
      </header>

      <ParticipantsTabs studyId={studyId} />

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
                <span className="pts-label">{t('recruit.county')}</span>
                <small>{t('recruit.countyHint')}</small>
              </div>
              <div className="pts-chips">
                {counties.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={county === item.id ? 'pts-chip is-selected' : 'pts-chip'}
                    aria-pressed={county === item.id}
                    onClick={() => toggleCounty(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
                {counties.length === initialCounties.length ? (
                  <button
                    type="button"
                    className="pts-chip is-dashed"
                    onClick={() => setCounties([...counties, ...extraCounties])}
                  >
                    <PlusIcon />
                    {t('action.addCounty')}
                  </button>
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
                {otherFields.map((field) => (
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
                      <dt>{t('recruit.entries')}</dt>
                      <dd>{t('recruit.entriesValue')}</dd>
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
              {!hasCriteria ? (
                <strong className="recruit-big is-small">{t('recruit.noCriteriaTitle')}</strong>
              ) : countQuery.isLoading ? (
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

            <div
              className="recruit-meter"
              role="img"
              aria-label={t('recruit.match', { count: hasCriteria ? count ?? 0 : 0 })}
            >
              <span
                className="recruit-meter-fill"
                style={{ width: `${hasCriteria ? bar : 0}%` }}
              />
              <i className="recruit-meter-marker" />
            </div>
            <div className="recruit-meter-labels">
              <span>0</span>
              <span className="recruit-minimum-label">{t('recruit.minimum')}</span>
              <span>50</span>
            </div>

            {!hasCriteria ? (
              <div className="recruit-status is-idle">
                <InfoIcon />
                <span>{t('recruit.noCriteria')}</span>
              </div>
            ) : countQuery.isError ? (
              <p className="pts-error">{t('recruit.countError')}</p>
            ) : (
              <div className={known ? 'recruit-status is-ok' : 'recruit-status is-warning'}>
                {known ? <ShieldCheckIcon /> : <InfoIcon />}
                <span>
                  {known
                    ? studyEnded
                      ? t('recruit.aboveMinimumEnded')
                      : t('recruit.aboveMinimum')
                    : t('recruit.belowMinimumShort')}
                </span>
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
                  {studyEnded
                    ? t('recruit.sendBulletEnded', { date: formatDate(study?.ends_on) })
                    : studyRunning
                      ? study?.ends_on
                        ? t('recruit.sendBulletRunning', { date: formatDate(study.ends_on) })
                        : t('recruit.sendBulletRunningNoDate')
                      : studyNotStarted
                        ? t('recruit.sendBullet2', { date: formatDate(study?.starts_on) })
                        : t('recruit.sendBullet2NoDate')}
                </span>
              </li>
              <li>
                <UsersIcon />
                <span>{t('recruit.sendBullet3')}</span>
              </li>
            </ul>
            {studyEnded ? (
              <p className="pts-help">{t('recruit.sendEndedBlocked')}</p>
            ) : (
              <button
                type="button"
                className="btn btn-p recruit-send"
                disabled={!hasCriteria || !known || send.isPending || send.isSuccess}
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

      {confirmOpen && hasCriteria && known ? (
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
