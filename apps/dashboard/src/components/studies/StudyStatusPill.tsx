import type { StudyStatus } from '../../api/studies'
import { t, type StudiesKey } from '../../i18n/studies'
import '../../styles/studies.css'
import type { StudyPhase } from './format'

type StudyStatusPillProps =
  | { phase: StudyPhase; status?: never }
  | { status: StudyStatus; phase?: never }

const phaseMeta: Record<StudyPhase, { className: string; labelKey: StudiesKey; live: boolean }> = {
  draft: { className: 'st-status-draft', labelKey: 'status.draft', live: false },
  upcoming: { className: 'st-status-upcoming', labelKey: 'status.upcoming', live: false },
  running: { className: 'st-status-ongoing', labelKey: 'status.ongoing', live: true },
  overdue: { className: 'st-status-overdue', labelKey: 'status.overdue', live: false },
  closed: { className: 'st-status-finished', labelKey: 'status.finished', live: false },
}

function phaseFromStatus(status: StudyStatus): StudyPhase {
  if (status === 'ongoing') {
    return 'running'
  }
  if (status === 'finished') {
    return 'closed'
  }
  return 'draft'
}

export default function StudyStatusPill(props: StudyStatusPillProps) {
  const phase = props.phase ?? phaseFromStatus(props.status)
  const meta = phaseMeta[phase]
  return (
    <span className={`st-status ${meta.className}`}>
      {meta.live ? <span className="st-status-dot" aria-hidden="true" /> : null}
      {t(meta.labelKey)}
    </span>
  )
}
