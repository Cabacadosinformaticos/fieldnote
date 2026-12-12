// Status badge pill for studies, supporting both date-derived phases and coarse API status strings.

import type { StudyStatus } from '../../api/studies'
import { t, type StudiesKey } from '../../i18n/studies'
import '../../styles/studies.css'
import type { StudyPhase } from './format'

// Accept either an explicit StudyPhase or a coarse StudyStatus, never both at once.
type StudyStatusPillProps =
  | { phase: StudyPhase; status?: never }
  | { status: StudyStatus; phase?: never }

// Visual class, i18n label, and whether to show the live pulsing dot.
const phaseMeta: Record<StudyPhase, { className: string; labelKey: StudiesKey; live: boolean }> = {
  draft: { className: 'st-status-draft', labelKey: 'status.draft', live: false },
  upcoming: { className: 'st-status-upcoming', labelKey: 'status.upcoming', live: false },
  running: { className: 'st-status-ongoing', labelKey: 'status.ongoing', live: true },
  overdue: { className: 'st-status-overdue', labelKey: 'status.overdue', live: false },
  closed: { className: 'st-status-finished', labelKey: 'status.finished', live: false },
}

/** Fallback mapping when a caller only has the 3-value API StudyStatus. */
function phaseFromStatus(status: StudyStatus): StudyPhase {
  if (status === 'ongoing') {
    return 'running'
  }
  if (status === 'finished') {
    return 'closed'
  }
  return 'draft'
}

/** Renders a coloured study status pill with an optional decorative live indicator dot. */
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
