// New study wizard (/estudos/novo).
// Handles initial draft creation, incremental PATCH updates before launch,
// team collaborator management, and the pre-start readiness checklist.
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useActivities } from '../../api/activities'
import {
  formatStartMissingList,
  studiesErrorMessage,
  StudiesApiError,
  todayInTimezone,
  useAddStudyMember,
  useCreateStudy,
  useRemoveStudyMember,
  useStartStudy,
  useStudyMembers,
  useUpdateStudy,
  type Study,
  type StudyKind,
  type StudyUpdate,
} from '../../api/studies'
import { useAuth } from '../../auth/useAuth'
import { CheckIcon } from '../../components/icons'
import { emailDisplayName, emailInitials } from '../../components/participants/format'
import { evaluateStartChecklist, STUDY_TIMEZONES } from '../../components/studies/format'
import {
  SLOT_LIMIT_MAX,
  SLOT_LIMIT_MIN,
  suggestMaxPerSlot,
} from '../../components/studies/slotSuggestion'
import StartChecklist from '../../components/studies/StartChecklist'
import { InfoIcon } from '../../components/studies/StudyIcons'
import { t } from '../../i18n/studies'
import '../../styles/studies.css'

type CalendarStyleId = 'fixed' | 'balanced' | 'varied'
type CalendarStyle = { id: CalendarStyleId; dots: { x: number; y: number }[] }
type SaveNotice = 'none' | 'created' | 'updated'

// Dot coordinates for the tiny 132x40 SVG previews on the three schedule-style cards.
const calendarStyles: CalendarStyle[] = [
  {
    id: 'fixed',
    dots: [22, 60, 98].flatMap((x) => [9, 20, 31].map((y) => ({ x, y }))),
  },
  {
    id: 'balanced',
    dots: [
      ...[22, 60, 98].map((x) => ({ x, y: 9 })),
      ...[28, 66, 94].map((x) => ({ x, y: 20 })),
    ],
  },
  {
    id: 'varied',
    dots: [
      ...[22, 60, 98].map((x) => ({ x, y: 9 })),
      ...[40, 84, 112].map((x) => ({ x, y: 20 })),
      ...[16, 52, 104].map((x) => ({ x, y: 31 })),
    ],
  },
]

// Errors tied to collaborator emails belong under the team box, not the bottom save card.
const collaboratorErrorCodes = ['user_not_found', 'not_a_researcher', 'already_a_member']

const styleKeys: Record<
  CalendarStyleId,
  {
    name: 'new.style.fixed.name' | 'new.style.balanced.name' | 'new.style.varied.name'
    description:
      | 'new.style.fixed.description'
      | 'new.style.balanced.description'
      | 'new.style.varied.description'
  }
> = {
  fixed: { name: 'new.style.fixed.name', description: 'new.style.fixed.description' },
  balanced: { name: 'new.style.balanced.name', description: 'new.style.balanced.description' },
  varied: { name: 'new.style.varied.name', description: 'new.style.varied.description' },
}

const PARTICIPANTS_MIN = 1
const PARTICIPANTS_MAX = 1000
const HOURS_PER_DAY_MIN = 1
const HOURS_PER_DAY_MAX = 24

/** Parses a whole number within [min, max], returning null for empty or invalid input. */
function parseWholeNumber(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) {
    return null
  }
  const value = Number.parseInt(trimmed, 10)
  return value >= min && value <= max ? value : null
}

/** Returns today's local date in YYYY-MM-DD format for date input defaults. */
function todayIso() {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

/** Shifts an ISO date by N days; noon UTC keeps DST transitions from shifting the day. */
function addDaysIso(iso: string, days: number) {
  const date = new Date(`${iso}T12:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

/** Inclusive day count between two ISO dates (e.g. same day = 1), or null if invalid. */
function daysBetweenIso(start: string, end: string): number | null {
  if (!start || !end || end < start) {
    return null
  }
  return (
    Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000) + 1
  )
}

/**
 * Computes a minimal StudyUpdate diff between the last saved draft and current form state.
 * Keeps "Save changes" disabled when nothing actually changed.
 */
// não mexer nisto sem testar os rascunhos outra vez
function buildStudyChanges(
  created: Study,
  form: {
    title: string
    description: string
    start: string
    end: string
    timezone: string
    maxPerDay: number
    maxPerSlot: number
    calendarStyle: CalendarStyleId
    consentText: string
  },
): StudyUpdate {
  const changes: StudyUpdate = {}
  const nextTitle = form.title.trim()
  const nextDescription = form.description.trim() || null
  const nextConsent = form.consentText.trim() || null
  const currentConsent = created.consent_text?.trim() || null

  if (nextTitle !== created.title) {
    changes.title = nextTitle
  }
  if (nextDescription !== (created.description ?? null)) {
    changes.description = nextDescription
  }
  if (form.start !== (created.starts_on ?? '')) {
    changes.starts_on = form.start || null
  }
  if (form.end !== (created.ends_on ?? '')) {
    changes.ends_on = form.end || null
  }
  if (form.timezone !== created.timezone) {
    changes.timezone = form.timezone
  }
  if (form.maxPerDay !== created.max_prompts_per_day) {
    changes.max_prompts_per_day = form.maxPerDay
  }
  if (form.maxPerSlot !== created.max_prompts_per_slot) {
    changes.max_prompts_per_slot = form.maxPerSlot
  }
  if (form.calendarStyle !== created.schedule_style) {
    changes.schedule_style = form.calendarStyle
  }
  if (nextConsent !== currentConsent) {
    changes.consent_text = nextConsent
  }
  return changes
}

/** Numbered section header; hides the decorative step badge from screen readers. */
function SectionHeading({
  id,
  step,
  title,
  hint,
}: {
  id: string
  step: number
  title: string
  hint?: string
}) {
  return (
    <div className="st-section-heading">
      <span className="st-step" aria-hidden="true">
        {step}
      </span>
      <div className="st-section-heading-copy">
        <h2 className="h2" id={id}>
          {title}
        </h2>
        {hint ? <p className="st-section-hint">{hint}</p> : null}
      </div>
    </div>
  )
}

/** Bounded integer stepper (1..12) for daily and 15-minute slot prompt caps. */
function Counter({
  id,
  label,
  help,
  value,
  onChange,
}: {
  id: string
  label: string
  help: string
  value: number
  onChange: (value: number) => void
}) {
  return (
    <div className="st-field">
      <label htmlFor={id}>{label}</label>
      <div className="st-counter">
        <button
          type="button"
          className="st-counter-btn"
          aria-label={t('new.counter.decrease')}
          onClick={() => onChange(Math.max(1, value - 1))}
        >
          −
        </button>
        <input
          id={id}
          className="st-counter-input"
          type="number"
          min={SLOT_LIMIT_MIN}
          max={SLOT_LIMIT_MAX}
          value={value}
          onChange={(event) => {
            const next = Number.parseInt(event.target.value, 10)
            onChange(
              Number.isNaN(next)
                ? SLOT_LIMIT_MIN
                : Math.min(SLOT_LIMIT_MAX, Math.max(SLOT_LIMIT_MIN, next)),
            )
          }}
        />
        <button
          type="button"
          className="st-counter-btn"
          aria-label={t('new.counter.increase')}
          onClick={() => onChange(Math.min(SLOT_LIMIT_MAX, value + 1))}
        >
          +
        </button>
      </div>
      <span className="st-field-help">{help}</span>
    </div>
  )
}

/** Decorative SVG showing fixed, balanced, or varied prompt spacing. */
function StylePreview({ style }: { style: CalendarStyle }) {
  return (
    <svg
      className="st-style-preview"
      viewBox="0 0 132 40"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <rect width="132" height="40" rx="6" fill="#F4F6FB" />
      {style.dots.map((dot) => (
        <circle key={`${dot.x}-${dot.y}`} cx={dot.x} cy={dot.y} r="3.4" fill="#2F5BEA" />
      ))}
    </svg>
  )
}

/**
 * Multi-section draft builder for creating and launching a new study.
 * Before the first save, collaborators live in local state; once created,
 * member additions/removals go straight to the study members API.
 */
export default function StudyNewPage() {
  const { user } = useAuth()
  const navigate = useNavigate()
  const [kind, setKind] = useState<StudyKind>('participants')
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [start, setStart] = useState(todayIso())
  const [end, setEnd] = useState(addDaysIso(todayIso(), 13)) // +13 days = 14 inclusive days (two weeks)
  const [timezone, setTimezone] = useState<string>('Europe/Lisbon')
  const [calendarStyle, setCalendarStyle] = useState<CalendarStyleId>('varied')
  const [maxPerDay, setMaxPerDay] = useState(3)
  const [maxPerSlot, setMaxPerSlot] = useState(2)
  const [expectedParticipants, setExpectedParticipants] = useState('20')
  const [availableHours, setAvailableHours] = useState('12')
  const [consentText, setConsentText] = useState('')
  const [collaboratorEmail, setCollaboratorEmail] = useState('')
  const [collaborators, setCollaborators] = useState<string[]>([])
  const [formError, setFormError] = useState('')
  const [teamError, setTeamError] = useState('')
  const [created, setCreated] = useState<Study | null>(null)
  const [saveNotice, setSaveNotice] = useState<SaveNotice>('none')

  const createdId = created?.id ?? ''
  const createStudy = useCreateStudy()
  const updateStudy = useUpdateStudy(createdId)
  const startStudy = useStartStudy(createdId)
  const activitiesQuery = useActivities(created?.id)
  const membersQuery = useStudyMembers(created?.id)
  const addMember = useAddStudyMember(createdId)
  const removeMember = useRemoveStudyMember(createdId)

  const ownerEmail = user?.email ?? ''
  const ownerEmailLower = ownerEmail.trim().toLowerCase()
  const ownerName = ownerEmail ? emailDisplayName(ownerEmail) : ''
  const ownerInitials = ownerEmail ? emailInitials(ownerEmail) : ''
  const studyDays = daysBetweenIso(start, end)
  const suggestedMaxPerSlot = suggestMaxPerSlot({
    participants: parseWholeNumber(expectedParticipants, PARTICIPANTS_MIN, PARTICIPANTS_MAX),
    promptsPerDay: maxPerDay,
    hoursPerDay: parseWholeNumber(availableHours, HOURS_PER_DAY_MIN, HOURS_PER_DAY_MAX),
  })
  const today = todayInTimezone(timezone)
  const activityCount = created ? (activitiesQuery.data?.length ?? 0) : 0
  const activitiesLoading = Boolean(created && activitiesQuery.isLoading)

  const pendingChanges = created
    ? buildStudyChanges(created, {
        title,
        description,
        start,
        end,
        timezone,
        maxPerDay,
        maxPerSlot,
        calendarStyle,
        consentText,
      })
    : null
  const hasChanges = pendingChanges !== null && Object.keys(pendingChanges).length > 0

  const checklist = evaluateStartChecklist({
    title,
    startsOn: start || null,
    endsOn: end || null,
    today,
    activityCount,
    consentText: consentText || null,
  })

  // Require a clean saved draft so starting never launches with unsaved form edits.
  const canStart =
    created !== null &&
    created.status === 'draft' &&
    !hasChanges &&
    !activitiesLoading &&
    checklist.ready
  const saving = createStudy.isPending || updateStudy.isPending
  const starting = startStudy.isPending
  const createErrorCode =
    createStudy.error instanceof StudiesApiError ? createStudy.error.code : null
  const collaboratorError =
    createErrorCode !== null && collaboratorErrorCodes.includes(createErrorCode)
  const memberMutationError = addMember.error ?? removeMember.error

  /** Validates a collaborator email and either stages it locally or calls the API if saved. */
  function addCollaborator() {
    const email = collaboratorEmail.trim().toLowerCase()
    if (!email.includes('@') || !email.includes('.')) {
      setTeamError(t('new.team.errorInvalid'))
      return
    }
    // Once the draft exists on the server, mutate membership immediately instead of local array.
    if (created) {
      const existing = membersQuery.data ?? []
      if (
        email === ownerEmailLower ||
        existing.some((member) => member.email.trim().toLowerCase() === email)
      ) {
        setTeamError(t('new.team.errorDuplicate'))
        return
      }
      addMember.mutate(
        { email, role: 'member' },
        {
          onSuccess: () => {
            setCollaboratorEmail('')
            setTeamError('')
          },
        },
      )
      return
    }
    if (
      email === ownerEmailLower ||
      collaborators.some((item) => item.toLowerCase() === email)
    ) {
      setTeamError(t('new.team.errorDuplicate'))
      return
    }
    setCollaborators((current) => [...current, email])
    setCollaboratorEmail('')
    setTeamError('')
  }

  /** Removes a collaborator from the pre-save local list. */
  function removePendingCollaborator(email: string) {
    setCollaborators((current) => current.filter((item) => item !== email))
    setTeamError('')
  }

  const isTeam = kind === 'team'

  /** Validates required fields and either creates the draft/team diary or patches only changed fields. */
  function saveDraft() {
    setFormError('')
    if (!title.trim()) {
      setFormError(t('new.error.title'))
      return
    }
    if (isTeam) {
      createStudy.mutate(
        {
          kind: 'team',
          title: title.trim(),
          description: description.trim() || null,
          collaborators,
        },
        {
          onSuccess: (study) => {
            navigate(`/estudos/${study.id}/diario`)
          },
        },
      )
      return
    }
    if (!start || !end || end < start) {
      setFormError(t('new.error.dates'))
      return
    }
    if (created && pendingChanges) {
      if (!hasChanges) {
        return
      }
      updateStudy.mutate(pendingChanges, {
        onSuccess: (study) => {
          setCreated(study)
          setSaveNotice('updated')
        },
      })
      return
    }
    createStudy.mutate(
      {
        kind: 'participants',
        title: title.trim(),
        description: description.trim() || null,
        starts_on: start,
        ends_on: end,
        timezone,
        max_prompts_per_day: maxPerDay,
        max_prompts_per_slot: maxPerSlot,
        schedule_style: calendarStyle,
        consent_text: consentText.trim() || null,
        collaborators,
      },
      {
        onSuccess: (study) => {
          setCreated(study)
          setSaveNotice('created')
        },
      },
    )
  }

  /** Launches the saved draft and redirects to its overview dashboard. */
  function startCreatedStudy() {
    if (!created || !canStart) {
      return
    }
    startStudy.mutate(undefined, {
      onSuccess: (study) => {
        setCreated(study)
        navigate(`/estudos/${study.id}/visao-geral`)
      },
    })
  }

  let startNote: string
  if (!created) {
    startNote = t('new.startNote')
  } else if (hasChanges) {
    startNote = t('new.saveBeforeStart')
  } else if (activitiesLoading) {
    startNote = t('state.loading')
  } else if (checklist.ready) {
    startNote = t('start.readyHint')
  } else {
    startNote = t('start.missingHint', {
      missing: formatStartMissingList(checklist.missingTokens),
    })
  }

  const savedStatusText = !created
    ? ''
    : hasChanges
      ? t('new.unsavedChanges')
      : saveNotice === 'updated'
        ? t('new.changesSaved')
        : t('new.saved')

  const serverMembers = membersQuery.data ?? []

  return (
    <div className="st-page">
      <header className="st-page-header">
        <div className="st-header-copy">
          <h1 className="st-title">{t('new.title')}</h1>
          <p className="st-subtitle">{isTeam ? t('new.subtitleTeam') : t('new.subtitle')}</p>
        </div>
      </header>

      <div className="st-new-layout">
        <div className="st-new-form">
          {!created ? (
            <section className="card st-section" aria-labelledby="new-kind">
              <div className="st-section-heading">
                <div className="st-section-heading-copy">
                  <h2 className="h2" id="new-kind">
                    {t('new.section.kind')}
                  </h2>
                  <p className="st-section-hint">{t('new.section.kindHint')}</p>
                </div>
              </div>
              <div
                className="st-kind-options"
                role="radiogroup"
                aria-labelledby="new-kind"
              >
                {(['participants', 'team'] as const).map((optionKind) => {
                  const active = kind === optionKind
                  return (
                    <label
                      key={optionKind}
                      className={active ? 'st-style-card st-style-card-active' : 'st-style-card'}
                    >
                      <input
                        type="radio"
                        name="study-kind"
                        value={optionKind}
                        checked={active}
                        onChange={() => {
                          setKind(optionKind)
                          setFormError('')
                        }}
                        className="st-radio"
                      />
                      <span className="st-style-name">{t(`new.kind.${optionKind}.name`)}</span>
                      <span className="st-kind-description">
                        {t(`new.kind.${optionKind}.description`)}
                      </span>
                    </label>
                  )
                })}
              </div>
            </section>
          ) : null}

          <section className="card st-section" aria-labelledby="new-info">
            <SectionHeading id="new-info" step={1} title={t('new.section.info')} />
            <div className="st-field">
              <label htmlFor="study-title">{t('new.field.title')}</label>
              <input
                id="study-title"
                className="st-input"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
            </div>
            <div className="st-field">
              <label htmlFor="study-description">{t('new.field.description')}</label>
              <textarea
                id="study-description"
                className="st-textarea"
                rows={3}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </div>
            {!isTeam ? (
              <>
                <div className="st-grid-3">
                  <div className="st-field">
                    <label htmlFor="study-start">{t('new.field.start')}</label>
                    <input
                      id="study-start"
                      className="st-input"
                      type="date"
                      value={start}
                      onChange={(event) => setStart(event.target.value)}
                    />
                  </div>
                  <div className="st-field">
                    <label htmlFor="study-end">{t('new.field.end')}</label>
                    <input
                      id="study-end"
                      className="st-input"
                      type="date"
                      value={end}
                      onChange={(event) => setEnd(event.target.value)}
                    />
                  </div>
                  <div className="st-field">
                    <label htmlFor="study-timezone">{t('new.field.timezone')}</label>
                    <select
                      id="study-timezone"
                      className="st-input"
                      value={timezone}
                      onChange={(event) => setTimezone(event.target.value)}
                    >
                      {STUDY_TIMEZONES.map((zone) => (
                        <option key={zone} value={zone}>
                          {zone}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <span className="st-field-help">
                  {studyDays === null
                    ? t('new.daysNoteUnknown')
                    : t('new.daysNote', { days: studyDays })}
                </span>
              </>
            ) : null}
          </section>

          {!isTeam ? (
            <>
              <section className="card st-section" aria-labelledby="new-calendar">
            <SectionHeading
              id="new-calendar"
              step={2}
              title={t('new.section.calendar')}
              hint={t('new.section.calendarHint')}
            />
            <div
              className="st-style-options"
              // Radio cards look like tiles but still expose standard radiogroup semantics.
              role="radiogroup"
              aria-label={t('new.style.label')}
            >
              {calendarStyles.map((style) => {
                const keys = styleKeys[style.id]
                const active = calendarStyle === style.id
                return (
                  <label
                    key={style.id}
                    className={active ? 'st-style-card st-style-card-active' : 'st-style-card'}
                  >
                    <input
                      type="radio"
                      name="calendar-style"
                      value={style.id}
                      checked={active}
                      onChange={() => setCalendarStyle(style.id)}
                      className="st-radio"
                    />
                    <span className="st-style-name">{t(keys.name)}</span>
                    <span className="st-style-description">{t(keys.description)}</span>
                    <StylePreview style={style} />
                    <span className="st-style-caption">{t('new.style.preview')}</span>
                  </label>
                )
              })}
            </div>

            <div className="st-grid-2">
              <Counter
                id="max-per-day"
                label={t('new.counter.maxDay')}
                help={t('new.counter.maxDayHelp')}
                value={maxPerDay}
                onChange={setMaxPerDay}
              />
              <div className="st-slot-group">
                <Counter
                  id="max-per-slot"
                  label={t('new.counter.maxSlot')}
                  help={t('new.counter.maxSlotHelp')}
                  value={maxPerSlot}
                  onChange={setMaxPerSlot}
                />
                <div className="st-slot-suggestion">
                  <div className="st-slot-suggestion-inputs">
                    <div className="st-field">
                      <label htmlFor="expected-participants">
                        {t('new.slotSuggestion.participants')}
                      </label>
                      <input
                        id="expected-participants"
                        className="st-input st-slot-suggestion-input"
                        type="number"
                        inputMode="numeric"
                        min={PARTICIPANTS_MIN}
                        max={PARTICIPANTS_MAX}
                        step={1}
                        value={expectedParticipants}
                        onChange={(event) => setExpectedParticipants(event.target.value)}
                      />
                    </div>
                    <div className="st-field">
                      <label htmlFor="available-hours">{t('new.slotSuggestion.hours')}</label>
                      <input
                        id="available-hours"
                        className="st-input st-slot-suggestion-input"
                        type="number"
                        inputMode="numeric"
                        min={HOURS_PER_DAY_MIN}
                        max={HOURS_PER_DAY_MAX}
                        step={1}
                        value={availableHours}
                        onChange={(event) => setAvailableHours(event.target.value)}
                      />
                    </div>
                  </div>
                  <div className="st-slot-suggestion-result" aria-live="polite">
                    {suggestedMaxPerSlot === null ? (
                      <span className="st-field-help">{t('new.slotSuggestion.invalid')}</span>
                    ) : (
                      <>
                        <span className="st-slot-suggestion-value">
                          {suggestedMaxPerSlot === 1
                            ? t('new.slotSuggestion.resultOne')
                            : t('new.slotSuggestion.resultMany', { count: suggestedMaxPerSlot })}
                        </span>
                        {maxPerSlot === suggestedMaxPerSlot ? (
                          <span className="st-slot-suggestion-applied">
                            {t('new.slotSuggestion.applied')}
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="st-btn st-btn-outline st-btn-xs"
                            onClick={() => setMaxPerSlot(suggestedMaxPerSlot)}
                          >
                            {t('new.slotSuggestion.apply')}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                  <span className="st-field-help">{t('new.slotSuggestion.hint')}</span>
                </div>
              </div>
            </div>
          </section>

          <section className="card st-section" aria-labelledby="new-consent">
            <SectionHeading
              id="new-consent"
              step={3}
              title={t('new.section.consent')}
              hint={t('new.section.consentHint')}
            />
            <div className="st-field">
              <label htmlFor="study-consent">{t('new.consent.label')}</label>
              <textarea
                id="study-consent"
                className="st-textarea st-consent-textarea"
                rows={6}
                placeholder={t('new.consent.textPlaceholder')}
                value={consentText}
                onChange={(event) => setConsentText(event.target.value)}
              />
              <span className="st-field-help">{t('new.consent.versionHint')}</span>
            </div>
          </section>

          <section className="card st-section" aria-labelledby="new-recruitment">
            <SectionHeading
              id="new-recruitment"
              step={4}
              title={t('new.section.recruitment')}
              hint={t('new.section.recruitmentHint')}
            />
            <div className="st-recruit-row st-recruit-row-static">
              <span className="st-check-square st-check-square-muted" aria-hidden="true">
                <CheckIcon width={14} height={14} />
              </span>
              <span className="st-recruit-copy">
                <span className="st-recruit-title">
                  {t('new.recruitment.code.title')}
                  <span className="st-mini-tag">{t('new.recruitment.code.badge')}</span>
                </span>
                <span className="st-recruit-description">
                  {t('new.recruitment.code.description')}
                </span>
              </span>
            </div>

            <div className="st-note st-note-info">
              <InfoIcon />
              <span>
                {t('new.recruitment.criteriaBefore')}
                <strong>{t('new.recruitment.criteriaStrong')}</strong>
                {t('new.recruitment.criteriaAfter')}
              </span>
            </div>
          </section>
            </>
          ) : null}

          <section className="card st-section" aria-labelledby="new-team">
            <SectionHeading
              id="new-team"
              step={isTeam ? 2 : 5}
              title={t('new.section.team')}
              hint={t('new.section.teamHint')}
            />
            <div className="st-team-list">
              {created && serverMembers.length > 0 ? (
                serverMembers.map((member) => {
                  const isSelf = member.user_id === user?.id
                  const displayName = member.name?.trim() || emailDisplayName(member.email)
                  return (
                    <div className="st-team-row" key={member.user_id}>
                      <span
                        className={
                          isSelf ? 'st-team-avatar' : 'st-team-avatar st-team-avatar-alt'
                        }
                      >
                        {emailInitials(member.email)}
                      </span>
                      <span className="st-team-copy">
                        <span className="st-team-name">{displayName}</span>
                        <span className="st-team-email">{member.email}</span>
                      </span>
                      <div className="st-team-row-actions">
                        <span className="st-mini-tag">
                          {isSelf ? t('new.team.owner') : t('new.team.collaborator')}
                        </span>
                        {!isSelf ? (
                          <button
                            type="button"
                            className="st-btn st-btn-ghost st-btn-xs"
                            disabled={removeMember.isPending}
                            aria-label={t('new.team.removeAria', { email: member.email })}
                            onClick={() => removeMember.mutate(member.user_id)}
                          >
                            {t('new.team.remove')}
                          </button>
                        ) : null}
                      </div>
                    </div>
                  )
                })
              ) : (
                <>
                  <div className="st-team-row">
                    <span className="st-team-avatar">{ownerInitials}</span>
                    <span className="st-team-copy">
                      <span className="st-team-name">{ownerName}</span>
                      <span className="st-team-email">{ownerEmail}</span>
                    </span>
                    <span className="st-mini-tag">{t('new.team.owner')}</span>
                  </div>
                  {collaborators.map((email) => (
                    <div className="st-team-row" key={email}>
                      <span className="st-team-avatar st-team-avatar-alt">
                        {emailInitials(email)}
                      </span>
                      <span className="st-team-copy">
                        <span className="st-team-name">{emailDisplayName(email)}</span>
                        <span className="st-team-email">{email}</span>
                      </span>
                      <div className="st-team-row-actions">
                        <span className="st-mini-tag">{t('new.team.collaborator')}</span>
                        <button
                          type="button"
                          className="st-btn st-btn-ghost st-btn-xs"
                          aria-label={t('new.team.removeAria', { email })}
                          onClick={() => removePendingCollaborator(email)}
                        >
                          {t('new.team.remove')}
                        </button>
                      </div>
                    </div>
                  ))}
                </>
              )}
            </div>

            <div className="st-team-add">
              <div className="st-field">
                <label htmlFor="collaborator-email">{t('new.team.addLabel')}</label>
                <input
                  id="collaborator-email"
                  className="st-input"
                  type="email"
                  placeholder={t('new.team.addPlaceholder')}
                  value={collaboratorEmail}
                  onChange={(event) => {
                    setCollaboratorEmail(event.target.value)
                    setTeamError('')
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      addCollaborator()
                    }
                  }}
                />
                {teamError ? (
                  <span className="st-field-error" role="alert">
                    {teamError}
                  </span>
                ) : null}
              </div>
              <button
                type="button"
                className="st-btn st-btn-ghost"
                disabled={addMember.isPending}
                onClick={addCollaborator}
              >
                {t('new.team.add')}
              </button>
            </div>
            {collaboratorError && createStudy.error ? (
              <span className="st-field-error" role="alert">
                {studiesErrorMessage(createStudy.error)}
              </span>
            ) : null}
            {memberMutationError ? (
              <span className="st-field-error" role="alert">
                {studiesErrorMessage(memberMutationError)}
              </span>
            ) : null}
            <span className="st-field-help">{t('new.team.note')}</span>
          </section>
        </div>

        <aside className="st-new-aside" aria-label={isTeam ? t('new.teamAside.title') : t('new.checklist.title')}>
          {!isTeam ? (
            <StartChecklist
              title={title}
              startsOn={start || null}
              endsOn={end || null}
              today={today}
              scheduleStyle={calendarStyle}
              maxPerDay={maxPerDay}
              activityCount={activityCount}
              activitiesLoading={activitiesLoading}
              consentText={consentText || null}
              studyId={created?.id}
            />
          ) : (
            <section className="card st-checklist-card">
              <h2 className="h2">{t('new.teamAside.title')}</h2>
              <p className="st-section-hint">{t('new.teamAside.body')}</p>
            </section>
          )}

          <section className="card st-save-card">
            {formError ? (
              <span className="st-field-error" role="alert">
                {formError}
              </span>
            ) : null}
            {createStudy.error && !collaboratorError ? (
              <span className="st-field-error" role="alert">
                {studiesErrorMessage(createStudy.error)}
              </span>
            ) : null}
            {updateStudy.error ? (
              <span className="st-field-error" role="alert">
                {studiesErrorMessage(updateStudy.error)}
              </span>
            ) : null}
            {startStudy.error ? (
              <span className="st-field-error" role="alert">
                {studiesErrorMessage(startStudy.error)}
              </span>
            ) : null}
            <button
              type="button"
              className={
                isTeam || created
                  ? 'st-btn st-btn-primary st-btn-lg'
                  : 'st-btn st-btn-outline st-btn-lg'
              }
              onClick={saveDraft}
              disabled={saving || (!isTeam && created !== null && !hasChanges)}
            >
              {saving
                ? t('new.saving')
                : isTeam
                  ? t('new.createTeam')
                  : created
                    ? t('new.saveChanges')
                    : t('new.saveDraft')}
            </button>
            {!isTeam ? (
              <>
                <button
                  type="button"
                  className={canStart ? 'st-btn st-btn-primary st-btn-lg' : 'st-btn st-btn-off st-btn-lg'}
                  disabled={!canStart || starting}
                  // Read the blocking reason (startNote) when focusing the disabled/ready Start button.
                  aria-describedby="start-study-note"
                  onClick={startCreatedStudy}
                >
                  {starting ? t('new.starting') : t('new.start')}
                </button>
                <span id="start-study-note" className="st-field-help">
                  {startNote}
                </span>
                <span
                  className="st-saved"
                  // Polite live region announces "Saved" / "Unsaved changes" without stealing focus.
                  role="status"
                  aria-live="polite"
                >
                  {savedStatusText}
                </span>
              </>
            ) : null}
            {created ? (
              <div className="st-saved-links">
                <Link className="st-link" to={`/estudos/${created.id}/atividades`}>
                  {t('new.addActivities')}
                </Link>
                <Link className="st-link" to={`/estudos/${created.id}/visao-geral`}>
                  {t('new.openCreated')}
                </Link>
              </div>
            ) : null}
          </section>
        </aside>
      </div>
    </div>
  )
}
