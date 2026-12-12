// Per-participant prompt-slot x study-day adherence grid rendered on the participant detail page.

import type { AdherenceView, MatrixState } from '../../api/participants'
import { t } from '../../i18n/participants'
import { formatDate, plural } from './format'
import { CheckIcon, ClockIcon, CloseIcon, DashIcon } from './icons'

// Accessible status labels for each matrix cell glyph.
const cellLabels = {
  answered: 'detail.cellAnswered',
  expired: 'detail.cellExpired',
  pending: 'detail.cellPending',
  notSent: 'detail.cellNotSent',
} as const

// Icon component for each prompt cell outcome.
const cellIcons: Record<MatrixState, typeof CheckIcon> = {
  answered: CheckIcon,
  expired: CloseIcon,
  pending: ClockIcon,
  notSent: DashIcon,
}

// Ordered footer key mapping states to their legend strings.
const legendItems: { state: MatrixState; labelKey: 'detail.legendAnswered' | 'detail.legendExpired' | 'detail.legendPending' | 'detail.legendNotSent' }[] = [
  { state: 'answered', labelKey: 'detail.legendAnswered' },
  { state: 'expired', labelKey: 'detail.legendExpired' },
  { state: 'pending', labelKey: 'detail.legendPending' },
  { state: 'notSent', labelKey: 'detail.legendNotSent' },
]

/**
 * Table of daily prompt outcomes (rows = scheduled slots, columns = study days) plus a
 * bottom row counting spontaneous free entries. Highlights today's column with aria-current="date".
 */
export default function AdherenceMatrix({
  view,
  today,
}: {
  view: AdherenceView
  today?: string
}) {
  const firstDay = view.days[0]
  const lastDay = view.days[view.days.length - 1]

  return (
    <section className="card pts-matrix-card" aria-labelledby="pts-matrix-title">
      <div className="pts-section-head">
        <div>
          <h2 className="h2" id="pts-matrix-title">
            {t('detail.adherenceTitle')}
          </h2>
          <p className="sub">
            {firstDay && lastDay
              ? t('detail.adherenceSub', {
                  start: formatDate(firstDay),
                  end: formatDate(lastDay),
                })
              : t('detail.adherenceSubPlain')}
          </p>
        </div>
        <div className="pts-matrix-score">
          <strong>{t('detail.adherenceValue', { percent: view.totals.percent })}</strong>
          <span>
            {t('detail.adherenceOf', {
              answered: view.totals.answered,
              total: view.totals.sent,
            })}
          </span>
        </div>
      </div>

      <div className="pts-matrix-legend">
        <span className="pill ok">
          {plural(
            view.counts.answered,
            t('detail.answeredPillOne'),
            t('detail.answeredPill', { count: view.counts.answered }),
          )}
        </span>
        <span className="pill ne">
          {plural(
            view.counts.expired,
            t('detail.expiredPillOne'),
            t('detail.expiredPill', { count: view.counts.expired }),
          )}
        </span>
        <span className="pill wa">
          {plural(
            view.counts.pending,
            t('detail.pendingPillOne'),
            t('detail.pendingPill', { count: view.counts.pending }),
          )}
        </span>
      </div>

      <div className="pts-matrix-scroll">
        <table className="pts-matrix">
          <thead>
            <tr>
              <th scope="col" className="pts-matrix-corner" />
              {view.days.map((date, index) => {
                const isToday = Boolean(today) && date === today
                return (
                  <th
                    scope="col"
                    key={`day-${date}-${index}`}
                    className={isToday ? 'pts-matrix-day is-today' : 'pts-matrix-day'}
                    aria-current={isToday ? 'date' : undefined}
                    title={isToday ? t('table.todayTitle', { n: index + 1 }) : undefined}
                  >
                    <span>{isToday ? t('table.today') : index + 1}</span>
                    <small>{formatDate(date)}</small>
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {view.matrix.map((row, requestIndex) => (
              <tr key={`request-${view.slots[requestIndex] ?? requestIndex}`}>
                <th scope="row">{t('detail.request', { n: requestIndex + 1 })}</th>
                {row.map((cell, dayIndex) => {
                  const Icon = cellIcons[cell]
                  const isToday = Boolean(today) && view.days[dayIndex] === today
                  return (
                    <td
                      key={`r${requestIndex}-d${dayIndex}`}
                      className={isToday ? 'is-today' : undefined}
                    >
                      <span
                        // Expose each icon cell as an image with its translated status label.
                        role="img"
                        className={`pts-matrix-cell is-${cell}`}
                        title={t(cellLabels[cell])}
                        aria-label={t(cellLabels[cell])}
                      >
                        <Icon width={13} height={13} />
                      </span>
                    </td>
                  )
                })}
              </tr>
            ))}
            <tr className="pts-matrix-free">
              <th scope="row">{t('detail.free')}</th>
              {view.free.map((value, dayIndex) => {
                const isToday = Boolean(today) && view.days[dayIndex] === today
                return (
                  <td key={`free-${dayIndex}`} className={isToday ? 'is-today' : undefined}>
                    {value === null ? (
                      <span className="pts-free-empty">{t('table.dash')}</span>
                    ) : (
                      <span className={value > 0 ? 'pts-free-value has-value' : 'pts-free-value'}>
                        {value}
                      </span>
                    )}
                  </td>
                )
              })}
            </tr>
          </tbody>
        </table>
      </div>

      <div className="pts-matrix-key">
        {legendItems.map((item) => {
          const Icon = cellIcons[item.state]
          return (
            <span key={item.state}>
              <span className={`pts-key is-${item.state}`} aria-hidden="true">
                <Icon width={11} height={11} />
              </span>
              {t(item.labelKey)}
            </span>
          )
        })}
      </div>
    </section>
  )
}
