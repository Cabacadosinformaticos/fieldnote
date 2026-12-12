// Main participants table with rolling adherence columns, horizontal scroll shadows, and row action menus.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
// Main participants table with rolling adherence columns, horizontal scroll shadows, and row action menus.

import { createPortal } from 'react-dom'
// Main participants table with rolling adherence columns, horizontal scroll shadows, and row action menus.

import { Link } from 'react-router-dom'
// Main participants table with rolling adherence columns, horizontal scroll shadows, and row action menus.

import {
  adherenceTone,
  entryRouteKey,
  participantLabel,
  ParticipantsApiError,
  participantDisplayState,
  participantStatusMeta,
  useIssuePersonalCode,
  type DayStat,
  type ParticipantOut,
} from '../../api/participants'
// Main participants table with rolling adherence columns, horizontal scroll shadows, and row action menus.

import { errorKey, t } from '../../i18n/participants'
// Main participants table with rolling adherence columns, horizontal scroll shadows, and row action menus.

import {
  availabilityGroups,
  formatDate,
  formatDateTime,
  rowActions,
  type RowActionKind,
} from './format'
// Main participants table with rolling adherence columns, horizontal scroll shadows, and row action menus.

import {
  CheckIcon,
  EllipsisIcon,
  LockIcon,
  TicketIcon,
  TrashIcon,
  UserMinusIcon,
} from './icons'
import PersonalCodeModal from './PersonalCodeModal'

export interface ParticipantRow extends ParticipantOut {
  days: (DayStat | null)[]
}

interface MenuState {
  id: string
  anchor: { top: number; bottom: number; right: number }
  top: number
  left: number
}

const MENU_WIDTH = 300
const VIEWPORT_MARGIN = 12
const MENU_GAP = 6

/** Map a day's answered/sent prompt ratio to its CSS tone class. */
function rowTone(stats: DayStat | null): string {
  if (!stats || stats.sent === 0) return 'is-dash'
  return `is-${adherenceTone(stats.answered, stats.sent)}`
}

// dia 1 é a data de início do estudo, não dia 0
function dayNumber(date: string, studyStart: string | null): number | null {
  if (!date || !studyStart) {
    return null
  }
  const diff = Math.round(
    (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${studyStart}T00:00:00Z`)) / 86_400_000,
  )
  return diff + 1
}

/** Extract YYYY-MM-DD in the study timezone for same-day comparison. */
function dateInZone(value: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(value))
}

/** Format HH:MM (24h) in the study timezone for today's "last entry" label. */
function timeInZone(value: string, timeZone: string): string {
  return new Intl.DateTimeFormat('pt-PT', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(value))
}

/** Full weekday + weekend availability string used as the cell tooltip. */
function availabilityText(item: ParticipantOut): string {
  const summary = item.availability_summary
  if (!summary) {
    return t('table.dash')
  }
  if (summary.any_time) {
    return t('table.anyTime')
  }
  // The same interval can apply only to weekends; without the days the hours look wider than
  // they are and the plan's "outside the participant's hours" reason seems wrong.
  const groups = availabilityGroups(summary)
  const parts: string[] = []
  if (groups.weekdays.length > 0) {
    parts.push(`${t('detail.weekdays')} ${groups.weekdays.join(', ')}`)
  }
  if (groups.weekend.length > 0) {
    parts.push(`${t('detail.weekend')} ${groups.weekend.join(', ')}`)
  }
  return parts.length > 0 ? parts.join(' · ') : t('table.dash')
}

/** Deduplicated time ranges for the compact table cell (full detail stays in the title tooltip). */
function compactAvailabilityText(item: ParticipantOut): string {
  const summary = item.availability_summary
  if (!summary) {
    return t('table.dash')
  }
  if (summary.any_time) {
    return t('table.anyTime')
  }
  const seen = new Set<string>()
  const ranges: string[] = []
  for (const interval of summary.intervals) {
    const range = `${interval.start_time.slice(0, 5)}-${interval.end_time.slice(0, 5)}`
    if (!seen.has(range)) {
      seen.add(range)
      ranges.push(range)
    }
  }
  return ranges.length > 0 ? ranges.join(', ') : t('table.dash')
}

/** Render today's last entry as "Today HH:MM" and older ones with full date/time. */
function lastEntryText(value: string | null | undefined, today: string, timeZone: string): string {
  if (!value) {
    return t('table.dash')
  }
  if (dateInZone(value, timeZone) === today) {
    return t('table.lastToday', { time: timeInZone(value, timeZone) })
  }
  return formatDateTime(value)
}

/** Filter status-allowed row actions down to what the current user's role permits. */
function visibleRowActions(
  item: ParticipantOut,
  {
    canReadIdentity,
    canManage,
    writable,
  }: { canReadIdentity: boolean; canManage: boolean; writable: boolean },
): RowActionKind[] {
  return rowActions(item.status).filter((action) => {
    if (action === 'see_identity') return canReadIdentity
    if (action === 'request_erasure') return canManage
    if (action === 'new_invite' || action === 'withdraw' || action === 'review_approval') {
      return writable
    }
    return true
  })
}

/**
 * Renders the participants roster, rolling day adherence ratios, and a portalized row-action menu
 * with full WAI-ARIA keyboard navigation and viewport collision flipping.
 */
export default function ParticipantsTable({
  studyId,
  studyTitle,
  rows,
  dayColumns,
  studyStart,
  today,
  timeZone,
  canReadIdentity,
  canManage,
  writable,
}: {
  studyId: string
  studyTitle?: string | null
  rows: ParticipantRow[]
  dayColumns: string[]
  studyStart: string | null
  today: string
  timeZone: string
  canReadIdentity: boolean
  canManage: boolean
  writable: boolean
}) {
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [issueAlias, setIssueAlias] = useState('')
  const [scrollEdge, setScrollEdge] = useState({ left: false, right: false })
  const cardRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const buttonRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
  const issueCode = useIssuePersonalCode(studyId)
  const issueError =
    issueCode.error instanceof ParticipantsApiError ? issueCode.error.code : null

  /** Close the row menu and optionally return focus to its trigger button after portal unmount. */
  const closeMenu = useCallback(
    (restoreFocus = false) => {
      const triggerId = menu?.id
      setMenu(null)
      if (restoreFocus && triggerId) {
        window.requestAnimationFrame(() => {
          buttonRefs.current.get(triggerId)?.focus()
        })
      }
    },
    [menu?.id],
  )

  /** Open the row menu below the trigger button with an initial viewport-clamped X coordinate. */
  const openMenuFor = useCallback((id: string, button: HTMLButtonElement) => {
    const rect = button.getBoundingClientRect()
    const left = Math.max(
      VIEWPORT_MARGIN,
      Math.min(rect.right - MENU_WIDTH, window.innerWidth - MENU_WIDTH - VIEWPORT_MARGIN),
    )
    setMenu({
      id,
      anchor: { top: rect.top, bottom: rect.bottom, right: rect.right },
      top: rect.bottom + MENU_GAP,
      left,
    })
  }, [])

  // Measure the rendered menu height and flip above the trigger button when the bottom edge
  // would clip against the viewport.
  useLayoutEffect(() => {
    if (!menu || !menuRef.current) return
    const measured = menuRef.current.getBoundingClientRect()
    const fitsBelow = menu.anchor.bottom + MENU_GAP + measured.height <= window.innerHeight - VIEWPORT_MARGIN
    const nextTop = fitsBelow
      ? menu.anchor.bottom + MENU_GAP
      : menu.anchor.top - MENU_GAP - measured.height >= VIEWPORT_MARGIN
        ? menu.anchor.top - MENU_GAP - measured.height
        : Math.max(VIEWPORT_MARGIN, window.innerHeight - measured.height - VIEWPORT_MARGIN)
    const nextLeft = Math.max(
      VIEWPORT_MARGIN,
      Math.min(
        menu.anchor.right - measured.width,
        window.innerWidth - measured.width - VIEWPORT_MARGIN,
      ),
    )
    if (Math.abs(nextTop - menu.top) > 1 || Math.abs(nextLeft - menu.left) > 1) {
      setMenu((prev) => (prev && prev.id === menu.id ? { ...prev, top: nextTop, left: nextLeft } : prev))
    }
  }, [menu])

  // Move focus to the first enabled menu item once the portal mounts for openMenuId.
  const openMenuId = menu?.id ?? null
  useEffect(() => {
    if (!openMenuId) return
    const first = menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')
    first?.focus()
  }, [openMenuId])

  // Close the floating menu on viewport resize/scroll (capture phase catches inner scrollables) or Escape.
  useEffect(() => {
    if (!menu) return
    const closeOnViewportChange = () => closeMenu(false)
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeMenu(true)
      }
    }
    window.addEventListener('resize', closeOnViewportChange)
    window.addEventListener('scroll', closeOnViewportChange, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('resize', closeOnViewportChange)
      window.removeEventListener('scroll', closeOnViewportChange, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [closeMenu, menu])

  // Track horizontal overflow edges so CSS can show left/right scroll shadows as columns or rows change.
  useEffect(() => {
    const el = cardRef.current
    if (!el) return
    const updateScrollEdge = () => {
      const left = el.scrollLeft > 1
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1
      setScrollEdge((prev) =>
        prev.left === left && prev.right === right ? prev : { left, right },
      )
    }
    updateScrollEdge()
    el.addEventListener('scroll', updateScrollEdge, { passive: true })
    const observer = new ResizeObserver(updateScrollEdge)
    observer.observe(el)
    return () => {
      el.removeEventListener('scroll', updateScrollEdge)
      observer.disconnect()
    }
  }, [rows.length, dayColumns.length])

  /** WAI-ARIA menu keyboard handler: ArrowUp/Down wrap, Home/End jump, Tab dismisses, Space clicks links. */
  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])'),
    )
    if (items.length === 0) return
    const active = document.activeElement as HTMLElement | null
    const index = active ? items.indexOf(active) : -1

    if (event.key === 'ArrowDown') {
      event.preventDefault()
      items[(index + 1) % items.length]?.focus()
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      items[(index - 1 + items.length) % items.length]?.focus()
    } else if (event.key === 'Home') {
      event.preventDefault()
      items[0]?.focus()
    } else if (event.key === 'End') {
      event.preventDefault()
      items[items.length - 1]?.focus()
    } else if (event.key === 'Tab') {
      closeMenu(false)
    } else if (event.key === ' ' && active && active.tagName === 'A') {
      // Links only fire on Enter natively, so fake Space activation for menuitem consistency.
      event.preventDefault()
      active.click()
    }
  }

  if (rows.length === 0) {
    return (
      <div
        ref={cardRef}
        className={`card pts-table-card${scrollEdge.left ? ' has-scroll-left' : ''}${scrollEdge.right ? ' has-scroll-right' : ''}`}
      >
        <p className="pts-empty">{t('list.empty')}</p>
      </div>
    )
  }

  const columns = dayColumns.length > 0 ? dayColumns : ['', '', '', '']
  const activeMenuRow = menu ? rows.find((item) => item.id === menu.id) ?? null : null
  const activeMenuActions = activeMenuRow
    ? visibleRowActions(activeMenuRow, { canReadIdentity, canManage, writable })
    : []

  return (
    <>
      {issueError ? (
        <p className="pts-error" role="alert">
          {t(errorKey(issueError))}
        </p>
      ) : null}

      <div
        ref={cardRef}
        className={`card pts-table-card${scrollEdge.left ? ' has-scroll-left' : ''}${scrollEdge.right ? ' has-scroll-right' : ''}`}
      >
        <table className="pts-table">
          <thead>
            <tr>
              <th scope="col">{t('table.participant')}</th>
              <th scope="col">{t('table.status')}</th>
              <th scope="col">{t('table.entry')}</th>
              <th scope="col">{t('table.consent')}</th>
              <th scope="col">{t('table.language')}</th>
              <th scope="col">{t('table.hours')}</th>
              {columns.map((date, index) => {
                const isToday = Boolean(date) && date === today
                const number = dayNumber(date, studyStart)
                return (
                  <th
                    scope="col"
                    key={`head-${index}`}
                    className={isToday ? 'pts-day-head is-today' : 'pts-day-head'}
                    title={
                      isToday
                        ? t('table.todayTitle', { n: number ?? index + 1 })
                        : number !== null
                          ? t('table.dayTitle', { n: number, date: formatDate(date) })
                          : undefined
                    }
                  >
                    {isToday
                      ? t('table.today')
                      : number !== null
                        ? t('table.day', { n: number })
                        : t('table.dash')}
                    <small>{date ? formatDate(date) : t('table.dash')}</small>
                  </th>
                )
              })}
              <th scope="col">{t('table.lastEntry')}</th>
              <th scope="col" className="pts-actions-head">
                <span className="sr-only">{t('table.actions')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((item) => {
              const status = participantStatusMeta[participantDisplayState(item)]
              const detailsTo = `/estudos/${studyId}/participantes/${item.id}`
              const menuOpen = menu?.id === item.id
              const actions = visibleRowActions(item, { canReadIdentity, canManage, writable })

              return (
                <tr key={item.id}>
                  <td>
                    <Link className="pts-id-link mono" to={detailsTo}>
                      {participantLabel(item)}
                    </Link>
                  </td>
                  <td>
                    <span className={`pill ${status.pill}`}>{t(status.labelKey)}</span>
                  </td>
                  <td>{t(entryRouteKey(item.entry_route))}</td>
                  <td className="mono pts-consent">{formatDateTime(item.consented_at)}</td>
                  <td>
                    {item.locale === 'pt'
                      ? t('table.localePt')
                      : item.locale === 'en'
                        ? t('table.localeEn')
                        : t('table.dash')}
                  </td>
                  <td className="mono pts-hours-cell" title={availabilityText(item)}>
                    {compactAvailabilityText(item)}
                  </td>
                  {item.days.map((stats, index) => (
                    <td
                      key={`${item.id}-day-${index}`}
                      className={dayColumns[index] === today ? 'pts-day is-today' : 'pts-day'}
                    >
                      {stats && stats.sent > 0 ? (
                        <span
                          className={`pts-ratio ${rowTone(stats)}`}
                          title={t('table.adherenceTitle', {
                            answered: stats.answered,
                            sent: stats.sent,
                          })}
                        >
                          {stats.answered}/{stats.sent}
                        </span>
                      ) : (
                        <span className="pts-ratio is-dash">{t('table.dash')}</span>
                      )}
                    </td>
                  ))}
                  <td className="mono">{lastEntryText(item.last_entry_at, today, timeZone)}</td>
                  <td className="pts-actions-cell">
                    {actions.length > 0 ? (
                      <button
                        ref={(node) => {
                          if (node) {
                            buttonRefs.current.set(item.id, node)
                          } else {
                            buttonRefs.current.delete(item.id)
                          }
                        }}
                        type="button"
                        className="pts-row-menu-button"
                        aria-haspopup="menu"
                        aria-expanded={menuOpen}
                        aria-label={t('list.menuAria', { id: participantLabel(item) })}
                        onClick={(event) => {
                          if (menuOpen) {
                            closeMenu(false)
                            return
                          }
                          openMenuFor(item.id, event.currentTarget)
                        }}
                        onKeyDown={(event) => {
                          // Allow ArrowDown/ArrowUp on the trigger button to open the menu directly.
                          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                            event.preventDefault()
                            openMenuFor(item.id, event.currentTarget)
                          }
                        }}
                      >
                        <EllipsisIcon />
                      </button>
                    ) : null}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {menu && activeMenuRow && activeMenuActions.length > 0
        ? createPortal(
            <>
              <div className="pts-menu-scrim" onClick={() => closeMenu(true)} />
              <div
                ref={menuRef}
                className="pts-row-menu"
                role="menu"
                aria-label={t('list.menuAria', { id: participantLabel(activeMenuRow) })}
                style={{ top: menu.top, left: menu.left, width: MENU_WIDTH }}
                onKeyDown={onMenuKeyDown}
              >
                {activeMenuActions.map((action, index) => {
                  const prev = activeMenuActions[index - 1]
                  const needsSep =
                    (action === 'see_identity' || action === 'request_erasure') &&
                    prev !== undefined &&
                    prev !== 'see_identity'

                  const node = (() => {
                    switch (action) {
                      case 'new_invite':
                        return (
                          <button
                            key={action}
                            type="button"
                            className="pts-menu-item"
                            role="menuitem"
                            disabled={issueCode.isPending}
                            onClick={() => {
                              setIssueAlias(participantLabel(activeMenuRow))
                              issueCode.mutate(activeMenuRow.id)
                              closeMenu(false)
                            }}
                          >
                            <TicketIcon />
                            <span>
                              {t('action.newInvite')}
                              <small>
                                {activeMenuRow.status === 'active'
                                  ? t('list.menuNewCodeActiveHint')
                                  : t('list.menuNewCodeHint')}
                              </small>
                            </span>
                          </button>
                        )
                      case 'withdraw':
                        return (
                          <Link
                            key={action}
                            className="pts-menu-item is-danger"
                            role="menuitem"
                            to={`/estudos/${studyId}/participantes/${activeMenuRow.id}`}
                            state={{ withdraw: true }}
                            onClick={() => closeMenu(false)}
                          >
                            <UserMinusIcon />
                            <span>
                              {t('action.withdraw')}
                              <small>{t('list.menuRemoveHint')}</small>
                            </span>
                          </Link>
                        )
                      case 'see_identity':
                        return (
                          <Link
                            key={action}
                            className="pts-menu-item"
                            role="menuitem"
                            to={`/estudos/${studyId}/participantes/${activeMenuRow.id}`}
                            state={{ identity: true }}
                            onClick={() => closeMenu(false)}
                          >
                            <LockIcon />
                            <span>
                              {t('action.seeIdentity')}
                              <small>{t('list.menuIdentityHint')}</small>
                            </span>
                          </Link>
                        )
                      case 'request_erasure':
                        return (
                          <Link
                            key={action}
                            className="pts-menu-item is-danger"
                            role="menuitem"
                            to={`/estudos/${studyId}/participantes/${activeMenuRow.id}`}
                            state={{ erasure: true }}
                            onClick={() => closeMenu(false)}
                          >
                            <TrashIcon />
                            <span>
                              {t('action.requestErasure')}
                              <small>{t('list.menuErasureHint')}</small>
                            </span>
                          </Link>
                        )
                      case 'review_approval':
                        return (
                          <Link
                            key={action}
                            className="pts-menu-item"
                            role="menuitem"
                            to={`/estudos/${studyId}/participantes/codigos`}
                            onClick={() => closeMenu(false)}
                          >
                            <CheckIcon />
                            <span>
                              {t('action.reviewApproval')}
                              <small>{t('list.menuApprovalHint')}</small>
                            </span>
                          </Link>
                        )
                    }
                  })()

                  return needsSep ? (
                    <div key={`sep-${action}`}>
                      <div className="pts-menu-sep" role="separator" />
                      {node}
                    </div>
                  ) : (
                    node
                  )
                })}
              </div>
            </>,
            document.body,
          )
        : null}

      {issueCode.data && issueAlias ? (
        <PersonalCodeModal
          alias={issueAlias}
          code={issueCode.data.code}
          expiresAt={issueCode.data.expires_at}
          studyTitle={studyTitle}
          onClose={() => {
            issueCode.reset()
            setIssueAlias('')
          }}
        />
      ) : null}
    </>
  )
}
