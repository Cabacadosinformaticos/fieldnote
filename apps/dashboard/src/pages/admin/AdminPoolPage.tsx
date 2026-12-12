// Aggregate participant pool overview page (/admin/bolsa).
// Shows municipality distribution, profile completeness, and study invitation stats without exposing identities.
import { usePoolOverview, type PoolOverview } from '../../api/admin'
import { LockIcon } from '../../components/admin/icons'
import { t, type AdminKey } from '../../i18n/admin'
import '../../styles/admin.css'

// Rounded integer percentage guarded against a zero total.
function percent(value: number, total: number) {
  return total > 0 ? Math.round((value * 100) / total) : 0
}

// Maps aggregate profile completeness counts into display order for the horizontal bar chart.
function fieldRows(data: PoolOverview): { labelKey: AdminKey; count: number }[] {
  if (!data.fields) {
    return []
  }
  return [
    { labelKey: 'pool.field.town', count: data.fields.concelho },
    { labelKey: 'pool.field.parish', count: data.fields.freguesia },
    { labelKey: 'pool.field.age', count: data.fields.age_band },
    { labelKey: 'pool.field.gender', count: data.fields.gender },
    { labelKey: 'pool.field.situation', count: data.fields.occupation },
    { labelKey: 'pool.field.travel', count: data.fields.usual_transport },
    { labelKey: 'pool.field.languages', count: data.fields.languages },
  ]
}

// Renders pool KPIs, municipality/field bar charts, and per-study invitation breakdowns.
export default function AdminPoolPage() {
  const overview = usePoolOverview()

  if (overview.isLoading) {
    return (
      <div className="ad-page">
        <header className="ad-page-head">
          <div className="ad-head-copy">
            <h1 className="ad-title">{t('pool.title')}</h1>
            <p className="ad-subtitle">{t('pool.subtitle')}</p>
          </div>
        </header>
        <p className="ad-empty">{t('pool.loading')}</p>
      </div>
    )
  }

  if (overview.isError || !overview.data) {
    return (
      <div className="ad-page">
        <header className="ad-page-head">
          <div className="ad-head-copy">
            <h1 className="ad-title">{t('pool.title')}</h1>
            <p className="ad-subtitle">{t('pool.subtitle')}</p>
          </div>
        </header>
        <div className="ad-empty" role="alert">
          <span>{t('pool.loadError')}</span>
          <button type="button" className="btn btn-sm" onClick={() => void overview.refetch()}>
            {t('pool.retry')}
          </button>
        </div>
      </div>
    )
  }

  const data = overview.data
  const total = data.members_total
  const townRows = data.concelhos
  // Clamp to at least 1 so an empty pool doesn't divide by zero on bar widths.
  const maxTown = Math.max(1, ...townRows.map((town) => town.members))
  const fields = data.fields ? fieldRows(data) : null
  // Top 3 named municipalities feed the KPI subtitle, excluding the grouped "Other" bucket.
  const topNames = townRows
    .filter((town) => !town.is_other && Boolean(town.concelho))
    .slice(0, 3)
    .map((town) => town.concelho as string)
  const others = townRows.find((town) => town.is_other)
  const pendingInvites = data.invitations_pending

  const kpis: { labelKey: AdminKey; value: string; note: string }[] = [
    {
      labelKey: 'pool.kpi.members',
      value: String(total),
      note: t('pool.kpi.membersNote'),
    },
    {
      labelKey: 'pool.kpi.topTowns',
      value: data.top_concelhos === null ? '—' : String(data.top_concelhos),
      note:
        data.top_concelhos !== null && topNames.length > 0
          ? t('pool.kpi.topTownsNote', { names: topNames.join(', ') })
          : t('pool.kpi.topTownsNoteEmpty'),
    },
    {
      labelKey: 'pool.kpi.invited',
      value: String(data.invitations_sent),
      note: t('pool.kpi.invitedNote', { pending: pendingInvites }),
    },
    {
      labelKey: 'pool.kpi.accepted',
      value: String(data.invitations_accepted),
      note: t('pool.kpi.acceptedNote', {
        percent: percent(data.invitations_accepted, data.invitations_sent),
      }),
    },
  ]

  return (
    <div className="ad-page">
      <header className="ad-page-head">
        <div className="ad-head-copy">
          <h1 className="ad-title">{t('pool.title')}</h1>
          <p className="ad-subtitle">{t('pool.subtitle')}</p>
        </div>
      </header>

      <section className="ad-kpis" aria-label={t('pool.title')}>
        {kpis.map((kpi) => (
          <div key={kpi.labelKey} className="ad-kpi">
            <span className="ad-kpi-label">{t(kpi.labelKey)}</span>
            <span className="ad-kpi-value">{kpi.value}</span>
            <span className="ad-kpi-note">{kpi.note}</span>
          </div>
        ))}
      </section>

      <div className="ad-pool-grid">
        <section className="ad-chart-card">
          <div className="ad-card-heading">
            <h2 className="ad-card-title">{t('pool.townsTitle')}</h2>
            <span className="ad-card-lead">{t('pool.townsNote', { total })}</span>
          </div>

          {townRows.length === 0 ? (
            <p className="ad-card-footnote">{t('pool.townsEmpty')}</p>
          ) : (
            <>
              <ul className="ad-bars ad-town-bars">
                {townRows.map((town) => {
                  const label = town.is_other ? t('pool.town.other') : (town.concelho ?? '')
                  return (
                    <li key={town.is_other ? '__other__' : label}>
                      <span className="ad-bar-name">{label}</span>
                      <div className="ad-bar ad-bar-lg">
                        <div
                          className={town.is_other ? 'ad-bar-fill is-muted' : 'ad-bar-fill'}
                          style={{ width: `${(town.members * 100) / maxTown}%` }}
                        />
                      </div>
                      <span className="ad-bar-value">
                        {town.members}{' '}
                        <span className="ad-bar-pct">{percent(town.members, total)} %</span>
                      </span>
                    </li>
                  )
                })}
              </ul>

              <p className="ad-card-footnote">
                {others
                  ? t('pool.townsFootnote', { others: others.members })
                  : t('pool.townsFootnoteEmpty')}
              </p>
            </>
          )}
        </section>

        <section className="ad-chart-card">
          <div className="ad-card-heading">
            <h2 className="ad-card-title">{t('pool.fieldsTitle')}</h2>
            <span className="ad-card-lead">{t('pool.fieldsNote', { total })}</span>
          </div>

          {fields === null ? (
            <p className="ad-card-footnote">{t('pool.fieldsEmpty')}</p>
          ) : (
            <>
              <ul className="ad-bars ad-field-bars">
                {fields.map((field, index) => (
                  <li key={field.labelKey}>
                    <span className="ad-bar-name">{t(field.labelKey)}</span>
                    <div className="ad-bar ad-bar-sm">
                      <div
                        className={index === 0 ? 'ad-bar-fill is-strong' : 'ad-bar-fill'}
                        style={{ width: `${percent(field.count, total)}%` }}
                      />
                    </div>
                    <span className="ad-bar-value">
                      {field.count}{' '}
                      <span className="ad-bar-pct">{percent(field.count, total)} %</span>
                    </span>
                  </li>
                ))}
              </ul>

              <p className="ad-card-footnote">{t('pool.fieldsFootnote')}</p>
            </>
          )}
        </section>
      </div>

      <section className="ad-chart-card">
        <div className="ad-card-heading">
          <h2 className="ad-card-title">{t('pool.invitesTitle')}</h2>
          <span className="ad-card-lead">{t('pool.invitesNote')}</span>
        </div>

        {data.invitation_results.length === 0 ? (
          <p className="ad-card-footnote">{t('pool.invitesEmpty')}</p>
        ) : (
          data.invitation_results.map((invite) => {
            const totalSent = invite.total_sent
            return (
              <div className="ad-invites" key={invite.study_id}>
                <div className="ad-invites-head">
                  <span className="ad-invites-title">{invite.study_title}</span>
                  <span className="ad-invites-meta">
                    {t('pool.invitesMeta', { count: totalSent })}
                  </span>
                </div>

                <div
                  className="ad-invites-bar"
                  // Expose the whole stacked bar as one accessible image with a full breakdown in aria-label.
                  role="img"
                  aria-label={t('pool.invitesBarAria', {
                    total: totalSent,
                    accepted: invite.accepted,
                    refused: invite.declined,
                    expired: invite.expired,
                    pending: invite.pending,
                  })}
                >
                  {invite.accepted > 0 ? (
                    <div
                      className="ad-invites-seg is-accepted"
                      style={{ width: `${percent(invite.accepted, totalSent)}%` }}
                    >
                      {invite.accepted}
                    </div>
                  ) : null}
                  {invite.declined > 0 ? (
                    <div
                      className="ad-invites-seg is-refused"
                      style={{ width: `${percent(invite.declined, totalSent)}%` }}
                    >
                      {invite.declined}
                    </div>
                  ) : null}
                  {invite.expired > 0 ? (
                    <div
                      className="ad-invites-seg is-expired"
                      style={{ width: `${percent(invite.expired, totalSent)}%` }}
                    >
                      {invite.expired}
                    </div>
                  ) : null}
                  {invite.pending > 0 ? (
                    <div
                      className="ad-invites-seg is-pending"
                      style={{ width: `${percent(invite.pending, totalSent)}%` }}
                    >
                      {invite.pending}
                    </div>
                  ) : null}
                </div>

                <div className="ad-invites-legend">
                  <span>
                    <span className="ad-swatch is-accepted" aria-hidden="true" />
                    <strong>{invite.accepted}</strong> {t('pool.legend.accepted')} (
                    {percent(invite.accepted, totalSent)} %)
                  </span>
                  <span>
                    <span className="ad-swatch is-refused" aria-hidden="true" />
                    <strong>{invite.declined}</strong> {t('pool.legend.refused')} (
                    {percent(invite.declined, totalSent)} %)
                  </span>
                  <span>
                    <span className="ad-swatch is-expired" aria-hidden="true" />
                    <strong>{invite.expired}</strong> {t('pool.legend.expired')} (
                    {percent(invite.expired, totalSent)} %)
                  </span>
                  {invite.pending > 0 ? (
                    <span>
                      <span className="ad-swatch is-pending" aria-hidden="true" />
                      <strong>{invite.pending}</strong> {t('pool.legend.pending')} (
                      {percent(invite.pending, totalSent)} %)
                    </span>
                  ) : null}
                </div>
              </div>
            )
          })
        )}
      </section>

      <section className="ad-info-card">
        <LockIcon />
        <div>
          <h2 className="ad-info-title">{t('pool.rulesTitle')}</h2>
          <ul className="ad-info-list">
            <li>{t('pool.rule1')}</li>
            <li>{t('pool.rule2')}</li>
            <li>{t('pool.rule3')}</li>
          </ul>
        </div>
      </section>
    </div>
  )
}
