// Study settings page: general metadata, scheduling limits, consent text versioning,
// onboarding questions (with reorder), team membership, and study closure.

import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  GripIcon,
  InfoIcon,
  LockIcon,
  PencilIcon,
  PlusIcon,
  TrashIcon,
  WarningIcon,
  XIcon,
} from '../../components/activities/ActivityIcons'
import Modal from '../../components/activities/Modal'
import { parseIntegerInRange, useActivities } from '../../api/activities'
import {
  studiesErrorMessage,
  todayInTimezone,
  useAddStudyMember,
  useChangeStudyMemberRole,
  useCloseStudy,
  useCreateQuestion,
  useDeleteQuestion,
  useRemoveStudyMember,
  useReorderQuestions,
  useStartStudy,
  useStudy,
  useStudyConsent,
  useStudyMembers,
  useStudyQuestions,
  useUpdateQuestion,
  useUpdateStudy,
  type QuestionKind,
  type Study,
  type StudyMember,
  type StudyQuestion,
  type StudyRole,
  type StudyUpdate,
} from '../../api/studies'
import { studyWriteReasonMessage, useStudyWritable } from '../../api/studyAccess'
import { useAuth } from '../../auth/useAuth'
import StartChecklist from '../../components/studies/StartChecklist'
import StudyStatusPill from '../../components/studies/StudyStatusPill'
import {
  formatDayMonthYear,
  STUDY_TIMEZONES,
  studyPhase,
} from '../../components/studies/format'
import { t, type ActivitiesKey } from '../../i18n/activities'
import '../../styles/activities.css'

// Scheduling styles offered by the CSP planner (fixed routine, balanced, or varied across the day).
const scheduleStyles: {
  id: Study['schedule_style']
  label: ActivitiesKey
  hint: ActivitiesKey
}[] = [
  { id: 'fixed', label: 'settings.style.fixed', hint: 'settings.style.fixedHint' },
  { id: 'balanced', label: 'settings.style.balanced', hint: 'settings.style.balancedHint' },
  { id: 'varied', label: 'settings.style.varied', hint: 'settings.style.variedHint' },
]

// Controls how today's optional/free entries appear in the mobile app.
const todayDisplays: {
  id: Study['today_free_entry_display']
  label: ActivitiesKey
  hint: ActivitiesKey
}[] = [
  { id: 'both', label: 'settings.today.both', hint: 'settings.today.bothHint' },
  { id: 'request_only', label: 'settings.today.requestOnly', hint: 'settings.today.requestOnlyHint' },
  { id: 'notice', label: 'settings.today.notice', hint: 'settings.today.noticeHint' },
]

// Display labels and pill colour tokens for onboarding question types.
const questionTypeLabels: Record<QuestionKind, ActivitiesKey> = {
  single_choice: 'settings.questions.single',
  multiple_choice: 'settings.questions.multiple',
  yes_no: 'settings.questions.yesno',
  short_text: 'settings.questions.shortText',
}

const questionTypePills: Record<QuestionKind, string> = {
  single_choice: 'pr',
  multiple_choice: 'pr',
  yes_no: 'ne',
  short_text: 'da',
}

// Study role labels shown in the team list and confirmation modal.
const roleLabels: Record<StudyRole, ActivitiesKey> = {
  principal_investigator: 'settings.team.principal',
  co_investigator: 'settings.team.coInvestigator',
  member: 'settings.team.member',
}

// Palette classes cycled for team member avatars and validation bounds matching the API.
const avatarTones = ['teal', 'amber', 'violet', 'blue']

const QUESTION_TEXT_MAX = 300
const STUDY_LIMIT_MIN = 1
const STUDY_LIMIT_MAX = 20

type Draft = {
  title: string
  description: string
  startsOn: string
  endsOn: string
  timezone: string
  scheduleStyle: Study['schedule_style']
  todayDisplay: Study['today_free_entry_display']
  maxDay: string
  maxSlot: string
}

type StudyFieldErrors = Partial<Record<'title' | 'dates' | 'maxDay' | 'maxSlot', string>>

type QuestionEditor = {
  id: string | null
  text: string
  kind: QuestionKind
  optionsText: string
}

type QuestionFieldErrors = Partial<Record<'text' | 'options', string>>

// True for question types that require at least two newline-separated choices.
function isChoice(kind: QuestionKind): boolean {
  return kind === 'single_choice' || kind === 'multiple_choice'
}

// Build a clean editable draft from the server study record.
// Examples:
// draftFromStudy(study).maxDay -> String(study.max_prompts_per_day)
function draftFromStudy(study: Study): Draft {
  return {
    title: study.title,
    description: study.description ?? '',
    startsOn: study.starts_on ?? '',
    endsOn: study.ends_on ?? '',
    timezone: study.timezone,
    scheduleStyle: study.schedule_style,
    todayDisplay: study.today_free_entry_display,
    maxDay: String(study.max_prompts_per_day),
    maxSlot: String(study.max_prompts_per_slot),
  }
}

// Compare two drafts field-by-field so refetches only sync when there are no unsaved edits.
// Examples:
// draftsEqual(a, a) -> true
function draftsEqual(a: Draft, b: Draft): boolean {
  return (
    a.title === b.title &&
    a.description === b.description &&
    a.startsOn === b.startsOn &&
    a.endsOn === b.endsOn &&
    a.timezone === b.timezone &&
    a.scheduleStyle === b.scheduleStyle &&
    a.todayDisplay === b.todayDisplay &&
    a.maxDay === b.maxDay &&
    a.maxSlot === b.maxSlot
  )
}

// Format the activity prompt total with singular/plural agreement in pt-PT.
// Examples:
// formatMaxPerDayHint(1) -> 'Hoje as atividades somam 1 pedido por dia.'
// formatMaxPerDayHint(4) -> 'Hoje as atividades somam 4 pedidos por dia.'
function formatMaxPerDayHint(count: number): string {
  return count === 1
    ? t('settings.plan.maxPerDayHintOne')
    : t('settings.plan.maxPerDayHint', { count })
}

// Validate study settings fields independently so each field gets its own error message.
// Examples:
// validateStudyDraft({ ...base, title: '  ' }) -> { title: '...' }
// validateStudyDraft({ ...base, startsOn: '2026-05-10', endsOn: '2026-05-01' }) -> { dates: '...' }
function validateStudyDraft(draft: Draft): StudyFieldErrors {
  const errors: StudyFieldErrors = {}
  if (!draft.title.trim()) {
    errors.title = t('settings.field.titleMissing')
  }
  if (draft.startsOn && draft.endsOn && draft.endsOn < draft.startsOn) {
    errors.dates = t('settings.field.invalidDates')
  }
  if (!parseIntegerInRange(draft.maxDay, STUDY_LIMIT_MIN, STUDY_LIMIT_MAX).valid) {
    errors.maxDay = t('settings.plan.invalidRange')
  }
  if (!parseIntegerInRange(draft.maxSlot, STUDY_LIMIT_MIN, STUDY_LIMIT_MAX).valid) {
    errors.maxSlot = t('settings.plan.invalidRange')
  }
  return errors
}

// Validate onboarding question text (<= 300 chars) and choice options per field.
// Examples:
// validateQuestionEditor({ id: null, text: '', kind: 'short_text', optionsText: '' }) -> { text: '...' }
// validateQuestionEditor({ id: null, text: 'Ok?', kind: 'single_choice', optionsText: 'Sim' }) -> { options: '...' }
function validateQuestionEditor(editor: QuestionEditor): {
  errors: QuestionFieldErrors
  text: string
  options: string[]
} {
  const errors: QuestionFieldErrors = {}
  const text = editor.text.trim()
  if (!text) {
    errors.text = t('settings.questions.textMissing')
  } else if (editor.text.length > QUESTION_TEXT_MAX) {
    errors.text = t('settings.questions.textTooLong')
  }

  const options = isChoice(editor.kind)
    ? editor.optionsText
        .split('\n')
        .map((option) => option.trim())
        .filter(Boolean)
    : []

  if (isChoice(editor.kind)) {
    if (options.length < 2) {
      errors.options = t('settings.questions.optionsMin')
    } else if (new Set(options).size !== options.length) {
      errors.options = t('settings.questions.optionsDuplicate')
    }
  }

  return { errors, text, options }
}

// Turn `ana.silva@iade.pt` into `Ana Silva` when a team member has no display name set.
function emailName(email: string): string {
  const localPart = email.split('@')[0] ?? email
  return (
    localPart
      .split(/[._-]+/)
      .filter(Boolean)
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
      .join(' ') || email
  )
}

// Prefer the account's explicit name and fall back to a formatted email prefix.
function memberName(member: { email: string; name?: string | null }): string {
  return member.name?.trim() || emailName(member.email)
}

// Compute two-letter uppercase initials for the member's avatar badge (NC if empty).
function memberInitials(member: { email: string; name?: string | null }): string {
  const words = memberName(member).split(' ').filter(Boolean)
  return (
    words
      .map((word) => word.charAt(0))
      .join('')
      .slice(0, 2)
      .toUpperCase() || 'NC'
  )
}

// Main study configuration screen; separates `manage` permissions (metadata, team, closure)
// from `design` permissions (onboarding questions).
export default function StudySettingsPage() {
  const { studyId = '' } = useParams<{ studyId: string }>()
  const navigate = useNavigate()
  const { user } = useAuth()

  const studyQuery = useStudy(studyId)
  const isParticipantsStudy = studyQuery.data?.kind === 'participants'
  const activitiesQuery = useActivities(isParticipantsStudy ? studyId : undefined)
  // só o investigador principal pode mexer nas definições de gestão
  const manageWrite = useStudyWritable(studyId, 'manage')
  const designWrite = useStudyWritable(studyId, 'design')
  const membersQuery = useStudyMembers(studyId)
  const questionsQuery = useStudyQuestions(isParticipantsStudy ? studyId : undefined)
  const consentQuery = useStudyConsent(isParticipantsStudy ? studyId : undefined)

  // Two separate useUpdateStudy instances so saving consent in its modal doesn't trigger
  // the topbar Save button's pending spinner.
  const updateStudy = useUpdateStudy(studyId)
  const updateConsent = useUpdateStudy(studyId)
  const startStudy = useStartStudy(studyId)
  const createQuestion = useCreateQuestion(studyId)
  const updateQuestion = useUpdateQuestion(studyId)
  const deleteQuestion = useDeleteQuestion(studyId)
  const reorderQuestions = useReorderQuestions(studyId)
  const addMember = useAddStudyMember(studyId)
  const changeRole = useChangeStudyMemberRole(studyId)
  const removeMember = useRemoveStudyMember(studyId)
  const closeStudy = useCloseStudy(studyId)

  const study = studyQuery.data
  const isTeam = study?.kind === 'team'
  const questions = questionsQuery.data ?? []
  const members = membersQuery.data ?? []
  const today = study ? todayInTimezone(study.timezone) : ''
  const phase = study ? studyPhase(study, today) : 'draft'
  const isDraft = study?.status === 'draft'
  const closed = phase === 'closed'
  const canManage = manageWrite.writable
  const canDesign = designWrite.writable

  const [draft, setDraft] = useState<Draft | null>(null)
  const serverSnapshotRef = useRef<{ studyId: string; draft: Draft } | null>(null)
  const [saved, setSaved] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [collaboratorEmail, setCollaboratorEmail] = useState('')
  const [collaboratorRole, setCollaboratorRole] = useState<StudyRole>('co_investigator')
  const [teamError, setTeamError] = useState('')
  const [pendingRoleChange, setPendingRoleChange] = useState<{
    member: StudyMember
    nextRole: StudyRole
  } | null>(null)
  const [consentExpanded, setConsentExpanded] = useState(false)
  const [consentEditor, setConsentEditor] = useState<string | null>(null)
  const [consentError, setConsentError] = useState('')
  const consentEditButtonRef = useRef<HTMLButtonElement>(null)
  const [questionEditor, setQuestionEditor] = useState<QuestionEditor | null>(null)
  const [questionSubmitted, setQuestionSubmitted] = useState(false)
  const [dragId, setDragId] = useState<string | null>(null)
  const [endOpen, setEndOpen] = useState(false)
  const [endText, setEndText] = useState('')

  // Sync server data into local draft whenever `study` refetches, unless the user has dirty edits.
  useEffect(() => {
    if (!study) {
      return
    }
    const nextServerDraft = draftFromStudy(study)
    const prev = serverSnapshotRef.current
    serverSnapshotRef.current = { studyId: study.id, draft: nextServerDraft }
    setDraft((current) => {
      // Keep unsaved form edits across background refetches; only overwrite when clean or switching study.
      if (!current || !prev || prev.studyId !== study.id || draftsEqual(current, prev.draft)) {
        return nextServerDraft
      }
      return current
    })
  }, [study])

  // Apply a local form edit and reset any stale saved/error banners.
  function patch(values: Partial<Draft>) {
    setDraft((current) => (current ? { ...current, ...values } : current))
    setSaved(false)
    setSaveError('')
  }

  // Validate and persist study settings; `starts_on` and `timezone` are locked after draft.
  function saveStudy() {
    if (!draft || !canManage) {
      return
    }
    if (isTeam) {
      if (!draft.title.trim()) {
        setSaveError(t('settings.field.titleMissing'))
        return
      }
      updateStudy.mutate(
        {
          title: draft.title.trim(),
          description: draft.description.trim() || null,
        },
        {
          onSuccess: (updatedStudy) => {
            const next = draftFromStudy(updatedStudy)
            serverSnapshotRef.current = { studyId: updatedStudy.id, draft: next }
            setDraft(next)
            setSaved(true)
            setSaveError('')
          },
        },
      )
      return
    }
    const errors = validateStudyDraft(draft)
    const firstError = errors.title ?? errors.dates ?? errors.maxDay ?? errors.maxSlot
    if (firstError) {
      setSaveError(firstError)
      return
    }
    const maxDay = Number.parseInt(draft.maxDay, 10)
    const maxSlot = Number.parseInt(draft.maxSlot, 10)
    const body: StudyUpdate = {
      title: draft.title.trim(),
      description: draft.description.trim() || null,
      ends_on: draft.endsOn || null,
      schedule_style: draft.scheduleStyle,
      today_free_entry_display: draft.todayDisplay,
      max_prompts_per_day: maxDay,
      max_prompts_per_slot: maxSlot,
    }
    if (isDraft) {
      body.starts_on = draft.startsOn || null
      body.timezone = draft.timezone
    }
    updateStudy.mutate(body, {
      onSuccess: (updatedStudy) => {
        const next = draftFromStudy(updatedStudy)
        serverSnapshotRef.current = { studyId: updatedStudy.id, draft: next }
        setDraft(next)
        setSaved(true)
        setSaveError('')
      },
    })
  }

  // Open the consent-text editor modal seeded with the current study consent copy.
  function openConsentDialog() {
    if (!canManage) {
      return
    }
    updateConsent.reset()
    setConsentError('')
    setConsentEditor(study?.consent_text ?? '')
  }

  // Dismiss the consent modal and return keyboard focus to the button that opened it.
  function closeConsentDialog() {
    setConsentEditor(null)
    setConsentError('')
    // Restore keyboard focus to the trigger button once the modal unmounts.
    window.requestAnimationFrame(() => consentEditButtonRef.current?.focus())
  }

  // Require non-empty consent text before saving, since publishing bumps the consent version.
  function saveConsent() {
    if (consentEditor === null || !canManage) {
      return
    }
    const nextText = consentEditor.trim()
    if (!nextText) {
      setConsentError(t('settings.consent.dialogEmptyError'))
      return
    }
    updateConsent.mutate(
      { consent_text: nextText },
      {
        onSuccess: () => {
          closeConsentDialog()
          setSaved(true)
        },
      },
    )
  }

  // Transition a ready draft study to running and jump straight to its overview.
  function startDraftStudy() {
    if (!canManage || !isDraft) {
      return
    }
    startStudy.mutate(undefined, {
      onSuccess: () => {
        navigate(`/estudos/${studyId}/visao-geral`)
      },
    })
  }

  // Invite an existing researcher account to the study team with the chosen role.
  function addCollaborator() {
    const email = collaboratorEmail.trim()
    if (!email || !canManage) {
      return
    }
    addMember.mutate(
      { email, role: collaboratorRole },
      {
        onSuccess: () => {
          setCollaboratorEmail('')
          setTeamError('')
        },
      },
    )
  }

  // Remove a collaborator from the study team (self and last PI are guarded in UI + API).
  function removeTeamMember(userId: string) {
    if (!canManage) {
      return
    }
    removeMember.mutate(userId)
  }

  // Open the onboarding question modal in creation mode.
  function openNewQuestion() {
    setQuestionEditor({ id: null, text: '', kind: 'single_choice', optionsText: '' })
    setQuestionSubmitted(false)
  }

  // Open the onboarding question modal prefilled with an existing question.
  function openQuestion(question: StudyQuestion) {
    setQuestionEditor({
      id: question.id,
      text: question.text,
      kind: question.kind,
      optionsText: question.options.join('\n'),
    })
    setQuestionSubmitted(false)
  }

  // Validate question text/options and either create or update the onboarding question.
  function saveQuestion() {
    if (!questionEditor || !canDesign) {
      return
    }
    setQuestionSubmitted(true)
    const { errors, text, options } = validateQuestionEditor(questionEditor)
    if (errors.text || errors.options) {
      return
    }

    const onSuccess = () => {
      setQuestionEditor(null)
      setQuestionSubmitted(false)
    }

    if (questionEditor.id) {
      updateQuestion.mutate(
        {
          questionId: questionEditor.id,
          body: { text, kind: questionEditor.kind, options },
        },
        { onSuccess },
      )
    } else {
      createQuestion.mutate({ text, kind: questionEditor.kind, options }, { onSuccess })
    }
  }

  // Delete an onboarding question immediately; only allowed when designWrite is enabled.
  function removeQuestion(questionId: string) {
    if (!canDesign) {
      return
    }
    deleteQuestion.mutate(questionId)
  }

  // Keyboard-accessible question reordering via the up/down arrow buttons.
  function moveQuestion(index: number, delta: number) {
    if (!canDesign) {
      return
    }
    const to = index + delta
    if (to < 0 || to >= questions.length) {
      return
    }
    const ids = questions.map((question) => question.id)
    const [moved] = ids.splice(index, 1)
    ids.splice(to, 0, moved)
    reorderQuestions.mutate(ids)
  }

  // Pointer drag-and-drop reordering counterpart to moveQuestion.
  function reorderQuestion(targetId: string) {
    if (!dragId || dragId === targetId || !canDesign) {
      setDragId(null)
      return
    }
    const ids = questions.map((question) => question.id)
    const from = ids.indexOf(dragId)
    const to = ids.indexOf(targetId)
    if (from === -1 || to === -1) {
      setDragId(null)
      return
    }
    const [moved] = ids.splice(from, 1)
    ids.splice(to, 0, moved)
    reorderQuestions.mutate(ids)
    setDragId(null)
  }

  // Permanently close a running study after the user types the exact study title to confirm.
  function confirmTerminate() {
    if (!study || endText.trim() !== study.title.trim()) {
      return
    }
    closeStudy.mutate(undefined, {
      onSuccess: () => {
        setEndOpen(false)
        setEndText('')
      },
    })
  }

  if (studyQuery.isLoading && !study) {
    return (
      <div className="ac-page">
        <p className="ac-sub">{t('state.loading')}</p>
      </div>
    )
  }

  if (!study || !draft) {
    return (
      <div className="ac-page">
        <div className="st-note st-note-error" role="alert">
          <span>{studiesErrorMessage(studyQuery.error)}</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void studyQuery.refetch()}
          >
            {t('state.retry')}
          </button>
        </div>
      </div>
    )
  }

  const statusNote: ActivitiesKey =
    phase === 'draft'
      ? 'settings.subtitleDraft'
      : phase === 'upcoming'
        ? 'settings.subtitleUpcoming'
        : phase === 'overdue'
          ? 'settings.subtitleOverdue'
          : phase === 'closed'
            ? 'settings.subtitleClosed'
            : 'settings.subtitleRunning'
  const isDirty =
    draft.title.trim() !== study.title ||
    (draft.description.trim() || null) !== (study.description ?? null) ||
    draft.endsOn !== (study.ends_on ?? '') ||
    (isDraft && draft.startsOn !== (study.starts_on ?? '')) ||
    (isDraft && draft.timezone !== study.timezone) ||
    draft.scheduleStyle !== study.schedule_style ||
    draft.todayDisplay !== study.today_free_entry_display ||
    draft.maxDay !== String(study.max_prompts_per_day) ||
    draft.maxSlot !== String(study.max_prompts_per_slot)
  const timezoneOptions = STUDY_TIMEZONES.includes(
    study.timezone as (typeof STUDY_TIMEZONES)[number],
  )
    ? [...STUDY_TIMEZONES]
    : [study.timezone, ...STUDY_TIMEZONES]
  const currentConsent = study.consent_text?.trim() ?? ''
  const questionMutationError =
    createQuestion.error ?? updateQuestion.error ?? deleteQuestion.error ?? reorderQuestions.error
  const teamMutationError = addMember.error ?? changeRole.error ?? removeMember.error
  const requestsPerDay = (activitiesQuery.data ?? []).reduce(
    (total, activity) => total + activity.prompts_per_day,
    0,
  )
  const fieldErrors = isTeam
    ? draft.title.trim()
      ? {}
      : { title: t('settings.field.titleMissing') }
    : validateStudyDraft(draft)
  const hasFieldErrors = Object.keys(fieldErrors).length > 0
  const principalCount = members.filter((member) => member.role === 'principal_investigator').length
  const questionValidation = questionEditor ? validateQuestionEditor(questionEditor) : null
  const questionFieldErrors: QuestionFieldErrors = questionValidation
    ? {
        text:
          questionSubmitted || (questionEditor && questionEditor.text.length > QUESTION_TEXT_MAX)
            ? questionValidation.errors.text
            : undefined,
        options: questionSubmitted ? questionValidation.errors.options : undefined,
      }
    : {}
  const readOnlyBanner =
    !manageWrite.isLoading && !manageWrite.writable
      ? manageWrite.reason === 'role'
        ? t('settings.readOnly')
        : studyWriteReasonMessage(manageWrite.reason)
      : ''

  // Accessibility: segmented selectors expose radiogroup/radio semantics, the consent preview
  // toggle tracks aria-expanded, icon-only question buttons carry numbered aria-labels, and
  // closing the consent modal restores focus back to the Edit trigger button.
  return (
    <div className="ac-page">
      <header className="ac-header">
        <div className="ac-header-copy">
          <div className="ac-title-row">
            <h1 className="ac-title">{t('settings.title')}</h1>
            <StudyStatusPill phase={phase} />
          </div>
          <p className="ac-subtitle">
            {t('settings.subtitle', { study: study.title })} {t(statusNote)}
          </p>
        </div>
        <div className="ac-header-actions">
          <Link className="btn" to={isTeam ? `/estudos/${studyId}/diario` : `/estudos/${studyId}/visao-geral`}>
            {t('settings.cancel')}
          </Link>
          <button
            type="button"
            className="btn btn-p"
            disabled={!canManage || updateStudy.isPending || hasFieldErrors}
            title={!canManage && readOnlyBanner ? readOnlyBanner : undefined}
            onClick={saveStudy}
          >
            {updateStudy.isPending ? t('settings.saving') : t('settings.save')}
          </button>
        </div>
      </header>

      {readOnlyBanner ? (
        <p className="ac-info-box" role="status">
          {closed ? <LockIcon width={16} height={16} /> : <InfoIcon />}
          <span>{readOnlyBanner}</span>
        </p>
      ) : null}

      {saved ? (
        <p className="ac-saved-note" role="status">
          {t('settings.saved')}
        </p>
      ) : null}

      {saveError || updateStudy.error ? (
        <p className="ac-field-error" role="alert">
          {saveError || studiesErrorMessage(updateStudy.error)}
        </p>
      ) : null}

      <div className="ac-settings-layout">
        <div className="ac-column">
          <section className="card ac-section" aria-label={t('settings.section.data')}>
            <h2 className="h2">{t('settings.section.data')}</h2>

            <div className="ac-field">
              <label className="ac-label" htmlFor="study-title">
                {t('settings.field.title')}
              </label>
              <input
                id="study-title"
                className="ac-input"
                aria-invalid={Boolean(fieldErrors.title)}
                value={draft.title}
                disabled={!canManage}
                onChange={(event) => patch({ title: event.target.value })}
              />
              {fieldErrors.title ? (
                <span className="ac-field-error" role="alert">
                  {fieldErrors.title}
                </span>
              ) : null}
            </div>

            <div className="ac-field">
              <label className="ac-label" htmlFor="study-description">
                {t('settings.field.description')}
              </label>
              <textarea
                id="study-description"
                className="ac-textarea"
                rows={2}
                value={draft.description}
                disabled={!canManage}
                onChange={(event) => patch({ description: event.target.value })}
              />
              <span className="ac-sub">{t('settings.field.descriptionHint')}</span>
            </div>

            {!isTeam ? (
              <>
                <div className="ac-two-col">
              <div className="ac-field">
                {isDraft ? (
                  <>
                    <label className="ac-label" htmlFor="study-start">
                      {t('settings.field.start')}
                    </label>
                    <input
                      id="study-start"
                      className="ac-input"
                      type="date"
                      value={draft.startsOn}
                      disabled={!canManage}
                      onChange={(event) => patch({ startsOn: event.target.value })}
                    />
                    <span className="ac-sub">{t('settings.field.startDraftHint')}</span>
                  </>
                ) : (
                  <>
                    <span className="ac-label">{t('settings.field.start')}</span>
                    <div className="ac-locked-field">
                      <LockIcon width={16} height={16} />
                      {formatDayMonthYear(study.starts_on)}
                    </div>
                    <span className="ac-sub">{t('settings.field.started')}</span>
                  </>
                )}
              </div>
              <div className="ac-field">
                <label className="ac-label" htmlFor="study-end">
                  {t('settings.field.end')}
                </label>
                <input
                  id="study-end"
                  className="ac-input"
                  type="date"
                  aria-invalid={Boolean(fieldErrors.dates)}
                  value={draft.endsOn}
                  disabled={!canManage}
                  onChange={(event) => patch({ endsOn: event.target.value })}
                />
                <span className="ac-sub">{t('settings.field.endHint')}</span>
              </div>
            </div>
            {fieldErrors.dates ? (
              <p className="ac-field-error" role="alert">
                {fieldErrors.dates}
              </p>
            ) : null}

            <div className="ac-field">
              {isDraft ? (
                <>
                  <label className="ac-label" htmlFor="study-timezone">
                    {t('settings.field.timezone')}
                  </label>
                  <select
                    id="study-timezone"
                    className="ac-input"
                    value={draft.timezone}
                    disabled={!canManage}
                    onChange={(event) => patch({ timezone: event.target.value })}
                  >
                    {timezoneOptions.map((zone) => (
                      <option key={zone} value={zone}>
                        {zone}
                      </option>
                    ))}
                  </select>
                  <span className="ac-sub">{t('settings.field.timezoneDraftHint')}</span>
                </>
              ) : (
                <>
                  <span className="ac-label">{t('settings.field.timezone')}</span>
                  <div className="ac-locked-field">
                    <LockIcon width={16} height={16} />
                    {study.timezone}
                  </div>
                  <span className="ac-sub">{t('settings.field.timezoneHint')}</span>
                </>
              )}
            </div>
              </>
            ) : null}
          </section>

          {!isTeam ? (
            <>
          <section className="card ac-section" aria-label={t('settings.section.plan')}>
            <div className="ac-section-heading">
              <h2 className="h2">{t('settings.section.plan')}</h2>
              <p className="ac-sub">{t('settings.plan.hint')}</p>
            </div>

            <div className="ac-field">
              <span className="ac-label" id="schedule-style">
                {t('settings.plan.style')}
              </span>
              <div
                className="ac-segmented"
                role="radiogroup"
                aria-labelledby="schedule-style"
              >
                {scheduleStyles.map((style) => {
                  const selected = draft.scheduleStyle === style.id
                  return (
                    <button
                      key={style.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      disabled={!canManage}
                      className={selected ? 'ac-segment ac-segment-on' : 'ac-segment'}
                      onClick={() => patch({ scheduleStyle: style.id })}
                    >
                      <span className="ac-segment-label">{t(style.label)}</span>
                      <span className="ac-segment-hint">{t(style.hint)}</span>
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="ac-two-col">
              <div className="ac-field">
                <label className="ac-label" htmlFor="max-per-day">
                  {t('settings.plan.maxPerDay')}
                </label>
                <input
                  id="max-per-day"
                  className="ac-input mono"
                  type="number"
                  min={STUDY_LIMIT_MIN}
                  max={STUDY_LIMIT_MAX}
                  aria-invalid={Boolean(fieldErrors.maxDay)}
                  value={draft.maxDay}
                  disabled={!canManage}
                  onChange={(event) => patch({ maxDay: event.target.value })}
                />
                {fieldErrors.maxDay ? (
                  <span className="ac-field-error" role="alert">
                    {fieldErrors.maxDay}
                  </span>
                ) : null}
                <span className="ac-sub">{formatMaxPerDayHint(requestsPerDay)}</span>
              </div>
              <div className="ac-field">
                <label className="ac-label" htmlFor="max-per-window">
                  {t('settings.plan.maxPerWindow')}
                </label>
                <input
                  id="max-per-window"
                  className="ac-input mono"
                  type="number"
                  min={STUDY_LIMIT_MIN}
                  max={STUDY_LIMIT_MAX}
                  aria-invalid={Boolean(fieldErrors.maxSlot)}
                  value={draft.maxSlot}
                  disabled={!canManage}
                  onChange={(event) => patch({ maxSlot: event.target.value })}
                />
                {fieldErrors.maxSlot ? (
                  <span className="ac-field-error" role="alert">
                    {fieldErrors.maxSlot}
                  </span>
                ) : null}
                <span className="ac-sub">{t('settings.plan.maxPerWindowHint')}</span>
              </div>
            </div>
          </section>

          <section className="card ac-section" aria-label={t('settings.section.today')}>
            <div className="ac-section-heading">
              <h2 className="h2" id="today-display">
                {t('settings.section.today')}
              </h2>
              <p className="ac-sub">{t('settings.today.hint')}</p>
            </div>

            <div className="ac-field">
              <div
                className="ac-segmented"
                role="radiogroup"
                aria-labelledby="today-display"
              >
                {todayDisplays.map((option) => {
                  const selected = draft.todayDisplay === option.id
                  return (
                    <button
                      key={option.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      disabled={!canManage}
                      className={selected ? 'ac-segment ac-segment-on' : 'ac-segment'}
                      onClick={() => patch({ todayDisplay: option.id })}
                    >
                      <span className="ac-segment-label">{t(option.label)}</span>
                      <span className="ac-segment-hint">{t(option.hint)}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          </section>

          <section className="card ac-section" aria-label={t('settings.section.consent')}>
            <div className="ac-section-head">
              <div className="ac-section-heading">
                <h2 className="h2">{t('settings.section.consent')}</h2>
                <p className="ac-sub">
                  {consentQuery.data
                    ? t(
                        consentQuery.data.accepted === 1
                          ? 'settings.consent.subtitleOne'
                          : 'settings.consent.subtitle',
                        {
                          version: consentQuery.data.version,
                          count: consentQuery.data.accepted,
                        },
                      )
                    : t('state.loading')}
                </p>
              </div>
              {consentQuery.data ? (
                <span className="pill ok">
                  {t('settings.consent.pill', { version: consentQuery.data.version })}
                </span>
              ) : null}
            </div>

            {currentConsent ? (
              <div className="ac-consent-box">
                <p
                  className={
                    consentExpanded ? 'ac-consent-text ac-consent-text-expanded' : 'ac-consent-text'
                  }
                >
                  {currentConsent}
                </p>
                <button
                  type="button"
                  className="ac-link-button"
                  aria-expanded={consentExpanded}
                  onClick={() => setConsentExpanded((open) => !open)}
                >
                  {consentExpanded ? t('settings.consent.collapse') : t('settings.consent.readFull')}
                </button>
              </div>
            ) : (
              <p className="ac-consent-empty">{t('settings.consent.empty')}</p>
            )}

            {canManage ? (
              <div className="ac-button-row">
                <button
                  ref={consentEditButtonRef}
                  type="button"
                  className="btn"
                  onClick={openConsentDialog}
                >
                  <PencilIcon />
                  {t('settings.consent.edit')}
                </button>
              </div>
            ) : null}

            {consentQuery.data ? (
              <div className="ac-info-box">
                <InfoIcon />
                <span>{t('settings.consent.info', { version: consentQuery.data.version })}</span>
              </div>
            ) : null}
          </section>

          <section className="card ac-section" aria-label={t('settings.section.questions')}>
            <div className="ac-section-head">
              <div className="ac-section-heading">
                <h2 className="h2">{t('settings.section.questions')}</h2>
                <p className="ac-sub">{t('settings.questions.subtitle')}</p>
              </div>
              <span className="pill ne">
                {questions.length === 1
                  ? t('settings.questions.countOne')
                  : t('settings.questions.count', { count: questions.length })}
              </span>
            </div>

            {!canDesign ? (
              <p className="ac-sub">{t('settings.questions.permission')}</p>
            ) : null}

            {questionsQuery.isLoading ? (
              <p className="ac-sub">{t('state.loading')}</p>
            ) : questions.length === 0 ? (
              <p className="ac-sub">{t('settings.questions.empty')}</p>
            ) : (
              <ol className="ac-question-list">
                {questions.map((question, index) => (
                  <li
                    key={question.id}
                    className="ac-question-item"
                    draggable={canDesign}
                    onDragStart={() => canDesign && setDragId(question.id)}
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={() => reorderQuestion(question.id)}
                    onDragEnd={() => setDragId(null)}
                  >
                    <button
                      type="button"
                      className="ac-grip"
                      disabled={!canDesign}
                      aria-label={t('settings.questions.reorderAria', { number: index + 1 })}
                    >
                      <GripIcon />
                    </button>
                    <div className="ac-question-copy">
                      <div className="ac-question-title-row">
                        <span className="ac-question-title">
                          {index + 1}. {question.text}
                        </span>
                        <span className={`pill ${questionTypePills[question.kind]}`}>
                          {t(questionTypeLabels[question.kind])}
                        </span>
                      </div>
                      <span className="ac-sub">{question.options.join(' · ')}</span>
                    </div>
                    <div className="ac-question-actions">
                      <button
                        type="button"
                        className="btn btn-sm ac-icon-only"
                        disabled={!canDesign || index === 0 || reorderQuestions.isPending}
                        aria-label={t('settings.questions.moveUpAria', { number: index + 1 })}
                        onClick={() => moveQuestion(index, -1)}
                      >
                        <span aria-hidden="true">↑</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm ac-icon-only"
                        disabled={
                          !canDesign ||
                          index === questions.length - 1 ||
                          reorderQuestions.isPending
                        }
                        aria-label={t('settings.questions.moveDownAria', { number: index + 1 })}
                        onClick={() => moveQuestion(index, 1)}
                      >
                        <span aria-hidden="true">↓</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm ac-icon-only"
                        disabled={!canDesign}
                        aria-label={t('settings.questions.editAria', { number: index + 1 })}
                        onClick={() => openQuestion(question)}
                      >
                        <PencilIcon />
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm ac-icon-only"
                        disabled={!canDesign || deleteQuestion.isPending}
                        aria-label={t('settings.questions.removeAria', { number: index + 1 })}
                        onClick={() => removeQuestion(question.id)}
                      >
                        <TrashIcon />
                      </button>
                    </div>
                  </li>
                ))}
              </ol>
            )}

            <div>
              <button type="button" className="btn" disabled={!canDesign} onClick={openNewQuestion}>
                <PlusIcon />
                {t('settings.questions.add')}
              </button>
            </div>

            {questionMutationError ? (
              <p className="ac-field-error" role="alert">
                {studiesErrorMessage(questionMutationError)}
              </p>
            ) : null}

            <div className="ac-info-box">
              <InfoIcon />
              <span>{t('settings.questions.info')}</span>
            </div>
          </section>

          <section className="card ac-section" aria-label={t('settings.rules.title')}>
            <h2 className="h2">{t('settings.rules.title')}</h2>
            <div className="ac-rules-list">
              {(
                [
                  {
                    pill: 'ok',
                    pillKey: 'settings.rules.now',
                    titleKey: 'settings.rules.titleDesc',
                    hintKey: 'settings.rules.titleDescHint',
                  },
                  {
                    pill: 'ok',
                    pillKey: 'settings.rules.now',
                    titleKey: 'settings.rules.endTeam',
                    hintKey: 'settings.rules.endTeamHint',
                  },
                  {
                    pill: 'pr',
                    pillKey: 'settings.rules.later',
                    titleKey: 'settings.rules.plan',
                    hintKey: 'settings.rules.planHint',
                  },
                  {
                    pill: 'pr',
                    pillKey: 'settings.rules.later',
                    titleKey: 'settings.rules.consent',
                    hintKey: 'settings.rules.consentHint',
                  },
                  {
                    pill: 'pr',
                    pillKey: 'settings.rules.later',
                    titleKey: 'settings.rules.questions',
                    hintKey: 'settings.rules.questionsHint',
                  },
                  {
                    pill: 'ne',
                    pillKey: 'settings.rules.never',
                    titleKey: 'settings.rules.locked',
                    hintKey: 'settings.rules.lockedHint',
                    locked: true,
                  },
                ] as const
              ).map((row) => (
                <div className="ac-rule-row" key={row.titleKey}>
                  <span>
                    <span className={`pill ${row.pill}`}>
                      {'locked' in row ? <LockIcon width={14} height={14} /> : null}
                      {t(row.pillKey)}
                    </span>
                  </span>
                  <div className="ac-rule-copy">
                    <span className="ac-rule-title">{t(row.titleKey)}</span>
                    <span className="ac-sub">{t(row.hintKey)}</span>
                  </div>
                </div>
              ))}
            </div>
          </section>
            </>
          ) : null}
        </div>

        <div className="ac-column">
          {!isTeam && phase === 'draft' ? (
            <StartChecklist
              title={study.title}
              startsOn={study.starts_on}
              endsOn={study.ends_on}
              today={today}
              scheduleStyle={study.schedule_style}
              maxPerDay={study.max_prompts_per_day}
              activityCount={activitiesQuery.data?.length ?? 0}
              activitiesLoading={activitiesQuery.isLoading}
              consentText={study.consent_text ?? null}
              studyId={study.id}
              showStartAction
              canStart={canManage}
              onStart={startDraftStudy}
              starting={startStudy.isPending}
              startError={startStudy.error}
              startDisabledReason={isDirty ? t('settings.start.unsaved') : undefined}
            />
          ) : null}

          <section className="card ac-section" aria-label={t('settings.section.team')}>
            <h2 className="h2">{t('settings.section.team')}</h2>
            <div className="ac-team-list">
              {members.length === 0 ? (
                <p className="ac-sub">{t('settings.team.empty')}</p>
              ) : null}
              {members.map((member, index) => {
                const isSelf = member.user_id === user?.id
                const isLastPrincipal =
                  member.role === 'principal_investigator' && principalCount <= 1
                const memberLocked = isSelf || isLastPrincipal
                const lockReason = isSelf
                  ? t('settings.team.selfLocked')
                  : isLastPrincipal
                    ? t('settings.team.lastPrincipalLocked')
                    : undefined

                return (
                  <div className="ac-team-row" key={member.user_id}>
                    <span className={`ac-avatar ac-avatar-${avatarTones[index % avatarTones.length]}`}>
                      {memberInitials(member)}
                    </span>
                    <div className="ac-team-copy">
                      <span className="ac-team-name">{memberName(member)}</span>
                      <span className="ac-team-note">{member.email}</span>
                      {canManage && lockReason ? <span className="ac-sub">{lockReason}</span> : null}
                    </div>
                    {canManage ? (
                      <div className="ac-team-actions">
                        <select
                          className="ac-input ac-role-select"
                          aria-label={t('settings.team.role')}
                          value={member.role}
                          disabled={changeRole.isPending || memberLocked}
                          title={lockReason}
                          onChange={(event) => {
                            const nextRole = event.target.value as StudyRole
                            if (nextRole !== member.role) {
                              changeRole.reset()
                              setPendingRoleChange({ member, nextRole })
                            }
                          }}
                        >
                          {(Object.keys(roleLabels) as StudyRole[]).map((role) => (
                            <option key={role} value={role}>
                              {t(roleLabels[role])}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="btn btn-sm ac-icon-only"
                          disabled={removeMember.isPending || memberLocked}
                          title={lockReason}
                          aria-label={t('settings.team.removeAria', {
                            name: memberName(member),
                          })}
                          onClick={() => removeTeamMember(member.user_id)}
                        >
                          <XIcon width={16} height={16} />
                        </button>
                      </div>
                    ) : (
                      <span className="pill ne">{t(roleLabels[member.role])}</span>
                    )}
                  </div>
                )
              })}
            </div>

            {canManage ? (
              <div className="ac-field">
                <label className="ac-label" htmlFor="collaborator-email">
                  {t('settings.team.addLabel')}
                </label>
                <div className="ac-add-row">
                  <input
                    id="collaborator-email"
                    className="ac-input"
                    type="email"
                    placeholder={t('settings.team.addPlaceholder')}
                    value={collaboratorEmail}
                    onChange={(event) => {
                      setCollaboratorEmail(event.target.value)
                      setTeamError('')
                    }}
                  />
                  <select
                    className="ac-input ac-role-select"
                    aria-label={t('settings.team.addRole')}
                    value={collaboratorRole}
                    onChange={(event) => setCollaboratorRole(event.target.value as StudyRole)}
                  >
                    {(Object.keys(roleLabels) as StudyRole[]).map((role) => (
                      <option key={role} value={role}>
                        {t(roleLabels[role])}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn btn-p"
                    disabled={addMember.isPending}
                    onClick={addCollaborator}
                  >
                    {t('settings.team.add')}
                  </button>
                </div>
                {teamError ? (
                  <span className="ac-field-error" role="alert">
                    {teamError}
                  </span>
                ) : null}
                {teamMutationError ? (
                  <span className="ac-field-error" role="alert">
                    {studiesErrorMessage(teamMutationError)}
                  </span>
                ) : null}
                <span className="ac-sub">{t('settings.team.hint')}</span>
              </div>
            ) : null}
          </section>

          <section className="card ac-danger-card" aria-label={t('settings.section.end')}>
            <div className="ac-danger-head">
              <WarningIcon width={22} height={22} />
              <h2 className="ac-danger-title">{t('settings.section.end')}</h2>
            </div>
            {closed ? (
              <div className="ac-end-done">
                <span className="pill ok">{t('settings.end.donePill')}</span>
                <span className="ac-sub">{t('settings.end.done')}</span>
              </div>
            ) : (
              <>
                <p className="ac-sub ac-body-strong">{t('settings.end.text')}</p>
                <button
                  type="button"
                  className="btn btn-d ac-self-start"
                  disabled={!canManage || study.status !== 'running'}
                  onClick={() => setEndOpen(true)}
                >
                  {t('settings.end.button')}
                </button>
                <p className="ac-sub">
                  {study.status === 'running' ? t('settings.end.hint') : t('settings.end.onlyRunning')}
                </p>
              </>
            )}
          </section>
        </div>
      </div>

      {consentEditor !== null ? (
        <Modal
          title={t('settings.consent.dialogTitle')}
          closeLabel={t('common.close')}
          onClose={closeConsentDialog}
          footer={
            <>
              <button type="button" className="btn" onClick={closeConsentDialog}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="btn btn-p"
                disabled={
                  updateConsent.isPending ||
                  !consentEditor.trim() ||
                  consentEditor.trim() === currentConsent
                }
                onClick={saveConsent}
              >
                {updateConsent.isPending ? t('settings.saving') : t('settings.consent.dialogSave')}
              </button>
            </>
          }
        >
          <div className="ac-warning-box" role="note">
            <WarningIcon width={18} height={18} />
            <span>{t('settings.consent.dialogWarning')}</span>
          </div>

          <div className="ac-field">
            <label className="ac-label" htmlFor="consent-editor">
              {t('settings.consent.dialogLabel')}
            </label>
            <textarea
              id="consent-editor"
              className="ac-textarea ac-modal-textarea"
              rows={8}
              autoFocus
              placeholder={t('settings.consent.placeholder')}
              value={consentEditor}
              onChange={(event) => {
                setConsentEditor(event.target.value)
                setConsentError('')
              }}
            />
          </div>

          {consentError || updateConsent.error ? (
            <span className="ac-field-error" role="alert">
              {consentError || studiesErrorMessage(updateConsent.error)}
            </span>
          ) : null}
        </Modal>
      ) : null}

      {questionEditor ? (
        <Modal
          title={
            questionEditor.id
              ? t('settings.questions.editTitle')
              : t('settings.questions.addTitle')
          }
          closeLabel={t('common.close')}
          onClose={() => setQuestionEditor(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setQuestionEditor(null)}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="btn btn-p"
                disabled={createQuestion.isPending || updateQuestion.isPending}
                onClick={saveQuestion}
              >
                {t('settings.questions.save')}
              </button>
            </>
          }
        >
          <div className="ac-field">
            <label className="ac-label" htmlFor="question-text">
              {t('settings.questions.text')}
            </label>
            <input
              id="question-text"
              className="ac-input"
              aria-invalid={Boolean(questionFieldErrors.text)}
              aria-describedby={`question-text-count${questionFieldErrors.text ? ' question-text-error' : ''}`}
              value={questionEditor.text}
              onChange={(event) =>
                setQuestionEditor((current) =>
                  current ? { ...current, text: event.target.value } : current,
                )
              }
            />
            <span className="ac-choice-count" id="question-text-count">
              {t('settings.questions.charCount', { count: questionEditor.text.length })}
            </span>
            {questionFieldErrors.text ? (
              <span className="ac-field-error" id="question-text-error" role="alert">
                {questionFieldErrors.text}
              </span>
            ) : null}
          </div>

          <div className="ac-field">
            <label className="ac-label" htmlFor="question-type">
              {t('settings.questions.type')}
            </label>
            <select
              id="question-type"
              className="ac-input"
              value={questionEditor.kind}
              onChange={(event) =>
                setQuestionEditor((current) =>
                  current
                    ? { ...current, kind: event.target.value as QuestionKind }
                    : current,
                )
              }
            >
              {(Object.keys(questionTypeLabels) as QuestionKind[]).map((kind) => (
                <option key={kind} value={kind}>
                  {t(questionTypeLabels[kind])}
                </option>
              ))}
            </select>
          </div>

          {questionEditor.kind === 'short_text' ? (
            <div className="ac-warning-box" role="note">
              <WarningIcon width={18} height={18} />
              <span>{t('settings.questions.shortTextWarning')}</span>
            </div>
          ) : null}

          {isChoice(questionEditor.kind) ? (
            <div className="ac-field">
              <label className="ac-label" htmlFor="question-options">
                {t('settings.questions.options')}
              </label>
              <textarea
                id="question-options"
                className="ac-textarea"
                rows={4}
                aria-invalid={Boolean(questionFieldErrors.options)}
                value={questionEditor.optionsText}
                onChange={(event) =>
                  setQuestionEditor((current) =>
                    current ? { ...current, optionsText: event.target.value } : current,
                  )
                }
              />
              <span className="ac-sub">{t('settings.questions.optionsHint')}</span>
              {questionFieldErrors.options ? (
                <span className="ac-field-error" role="alert">
                  {questionFieldErrors.options}
                </span>
              ) : null}
            </div>
          ) : null}

          {createQuestion.error || updateQuestion.error ? (
            <span className="ac-field-error" role="alert">
              {studiesErrorMessage(createQuestion.error ?? updateQuestion.error)}
            </span>
          ) : null}
        </Modal>
      ) : null}

      {pendingRoleChange ? (
        <Modal
          title={t('settings.team.roleConfirmTitle')}
          closeLabel={t('common.close')}
          onClose={() => setPendingRoleChange(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setPendingRoleChange(null)}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="btn btn-p"
                disabled={changeRole.isPending}
                onClick={() =>
                  changeRole.mutate(
                    {
                      userId: pendingRoleChange.member.user_id,
                      role: pendingRoleChange.nextRole,
                    },
                    { onSuccess: () => setPendingRoleChange(null) },
                  )
                }
              >
                {changeRole.isPending ? t('settings.saving') : t('settings.team.roleConfirmButton')}
              </button>
            </>
          }
        >
          <p className="ac-sub ac-body-strong">
            {t('settings.team.roleConfirmText', {
              name: memberName(pendingRoleChange.member),
              role: t(roleLabels[pendingRoleChange.nextRole]),
            })}
          </p>
          {changeRole.error ? (
            <span className="ac-field-error" role="alert">
              {studiesErrorMessage(changeRole.error)}
            </span>
          ) : null}
        </Modal>
      ) : null}

      {endOpen ? (
        <Modal
          title={t('settings.end.dialogTitle')}
          closeLabel={t('common.close')}
          onClose={() => setEndOpen(false)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setEndOpen(false)}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="btn btn-d"
                disabled={endText.trim() !== study.title.trim() || closeStudy.isPending}
                onClick={confirmTerminate}
              >
                {closeStudy.isPending ? t('settings.saving') : t('settings.end.dialogConfirm')}
              </button>
            </>
          }
        >
          <span className="ac-sub">{t('settings.end.dialogText')}</span>
          <p className="ac-dialog-study-title">{study.title}</p>
          <input
            className="ac-input"
            placeholder={t('settings.end.dialogPlaceholder')}
            value={endText}
            onChange={(event) => setEndText(event.target.value)}
          />
          {closeStudy.error ? (
            <span className="ac-field-error" role="alert">
              {studiesErrorMessage(closeStudy.error)}
            </span>
          ) : null}
        </Modal>
      ) : null}
    </div>
  )
}
