// Admin accounts directory and lifecycle page (/admin/contas and /admin/contas/nova).
// Handles listing, filtering, creating accounts, role changes, locking/unlocking, and TOTP resets.
import { useMemo, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import {
  AdminApiError,
  useAccounts,
  useCreateAccount,
  useLockAccount,
  useResetAccountTotp,
  useSendAccountLink,
  useUnlockAccount,
  useUpdateAccount,
  type AdminAccount,
  type CreatedAccount,
  type UserRole,
} from '../../api/admin'
import AccountDialog, { type AccountDraft } from '../../components/admin/AccountDialog'
import ConfirmDialog from '../../components/admin/ConfirmDialog'
import {
  formatDateTime,
  formatDay,
  formatHourMinute,
} from '../../components/admin/format'
import {
  ClockIcon,
  LockIcon,
  PlusIcon,
  SearchIcon,
  ShieldCheckIcon,
} from '../../components/admin/icons'
import { useAuth } from '../../auth/useAuth'
import { t, type AdminKey } from '../../i18n/admin'
import '../../styles/admin.css'

type FilterKey = 'all' | 'active' | 'deactivated' | 'locked'

// Filter tabs shown in the accounts toolbar; counts are computed from the loaded list.
const filters: { key: FilterKey; labelKey: AdminKey }[] = [
  { key: 'all', labelKey: 'acct.filter.all' },
  { key: 'active', labelKey: 'acct.filter.active' },
  { key: 'deactivated', labelKey: 'acct.filter.deactivated' },
  { key: 'locked', labelKey: 'acct.filter.locked' },
]

// Maps the internal role union to its localised display label.
function roleLabel(role: UserRole) {
  return role === 'admin' ? t('acct.role.admin') : t('acct.role.researcher')
}

// Formats study membership count; admins implicitly have access to every study.
function studiesLabel(account: AdminAccount) {
  if (account.role === 'admin') {
    return t('acct.studiesAll')
  }
  if (account.studies === 0) {
    return t('acct.studiesNone')
  }
  if (account.studies === 1) {
    return t('acct.studiesOne')
  }
  return t('acct.studiesCount', { count: account.studies })
}

// Shows "Today" when the timestamp matches today's UTC date string, otherwise the short day.
// yes, building a new Date().toISOString() per row is fine here
function sessionDay(value: string) {
  return formatDay(value) === formatDay(new Date().toISOString())
    ? t('acct.lastSessionToday')
    : formatDay(value)
}

// Translates backend AdminApiError codes (duplicate email, self-guard, rate limit) into UI copy.
function accountErrorText(error: unknown): string {
  if (!(error instanceof AdminApiError)) {
    return t('acct.error.generic', { code: 'unknown' })
  }
  switch (error.code) {
    case 'email_in_use':
      return t('acct.error.emailInUse')
    case 'invalid_email':
      return t('acct.error.invalidEmail')
    case 'cannot_lock_own_account':
    case 'cannot_change_own_role':
    case 'cannot_reset_own_totp':
      return t('acct.error.self')
    case 'account_not_found':
      return t('acct.error.notFound')
    case 'link_limit_reached':
      return t('acct.error.linkLimit')
    case 'account_deactivated':
      return t('acct.error.deactivated')
    default:
      return t('acct.error.generic', { code: error.code })
  }
}

// Main accounts management view; opens the create modal straight away when mounted at /nova.
export default function AdminAccountsPage({ newAccountOpen = false }: { newAccountOpen?: boolean }) {
  const navigate = useNavigate()
  const location = useLocation()
  const { user } = useAuth()
  const accountsQuery = useAccounts()
  const createAccount = useCreateAccount()
  const updateAccount = useUpdateAccount()
  const lockAccount = useLockAccount()
  const unlockAccount = useUnlockAccount()
  const sendLink = useSendAccountLink()
  const resetTotp = useResetAccountTotp()

  const [createOpen, setCreateOpen] = useState(newAccountOpen)
  // Pick up newly created account state passed via router navigation from /admin/contas/nova.
  const [created, setCreated] = useState<CreatedAccount | null>(() => {
    const state = location.state as { createdAccount?: CreatedAccount } | null
    return state?.createdAccount ?? null
  })
  const [editing, setEditing] = useState<AdminAccount | null>(null)
  const [pendingRoleChange, setPendingRoleChange] = useState<{
    account: AdminAccount
    draft: AccountDraft
  } | null>(null)
  const [confirmDeactivate, setConfirmDeactivate] = useState<AdminAccount | null>(null)
  const [confirmTotpReset, setConfirmTotpReset] = useState<AdminAccount | null>(null)
  const [filter, setFilter] = useState<FilterKey>('all')
  const [query, setQuery] = useState('')
  const [notice, setNotice] = useState(() => {
    const state = location.state as { createdAccount?: CreatedAccount } | null
    return state?.createdAccount?.mail_sent
      ? t('acct.createdMailed', { email: state.createdAccount.email })
      : ''
  })
  const [actionError, setActionError] = useState('')

  const accounts = useMemo(() => accountsQuery.data ?? [], [accountsQuery.data])

  // Four passes over a tiny list, way simpler than building a reducer.
  const counts = useMemo(
    () => ({
      all: accounts.length,
      active: accounts.filter((account) => account.state === 'active').length,
      deactivated: accounts.filter((account) => account.state === 'deactivated').length,
      locked: accounts.filter((account) => account.state === 'locked').length,
    }),
    [accounts],
  )

  // Client-side filter by account state tab and substring match on email or name.
  const visibleAccounts = useMemo(() => {
    const term = query.trim().toLowerCase()
    return accounts.filter((account) => {
      const matchesFilter = filter === 'all' || account.state === filter
      const matchesQuery =
        term.length === 0 ||
        account.email.toLowerCase().includes(term) ||
        (account.name ?? '').toLowerCase().includes(term)
      return matchesFilter && matchesQuery
    })
  }, [accounts, filter, query])

  // Closes the create dialog and returns to the list URL if opened on /nova.
  function closeCreate() {
    createAccount.reset()
    if (newAccountOpen) {
      navigate('/admin/contas')
      return
    }
    setCreateOpen(false)
  }

  // Submits new account creation and redirects back to the list with the result.
  function handleCreate(draft: AccountDraft) {
    createAccount.mutate(draft, {
      onSuccess: (account) => {
        setCreateOpen(false)
        setActionError('')
        // Carry the result back to the list, which mounts a fresh page at /admin/contas.
        navigate('/admin/contas', { replace: true, state: { createdAccount: account } })
      },
    })
  }

  // Persists account name/role changes once any role-change confirmation is done.
  function commitUpdate(target: AdminAccount, draft: AccountDraft) {
    updateAccount.mutate(
      { userId: target.id, role: draft.role, name: draft.name },
      {
        onSuccess: () => {
          setNotice(t('acct.updated', { email: target.email }))
          setActionError('')
          setPendingRoleChange(null)
          setEditing(null)
        },
      },
    )
  }

  // Intercepts role changes with an extra confirmation step to avoid accidental privilege grants.
  function handleUpdate(draft: AccountDraft) {
    if (!editing) {
      return
    }
    if (draft.role !== editing.role) {
      setPendingRoleChange({ account: editing, draft })
      return
    }
    commitUpdate(editing, draft)
  }

  // Locks or deactivates the target account after confirmation.
  function handleConfirmDeactivate() {
    if (!confirmDeactivate) {
      return
    }
    const target = confirmDeactivate
    setActionError('')
    lockAccount.mutate(target.id, {
      onSuccess: () => {
        setConfirmDeactivate(null)
        setNotice(t('acct.locked', { email: target.email }))
      },
      onError: (error) => {
        setNotice('')
        setActionError(accountErrorText(error))
      },
    })
  }

  // Clears an admin's TOTP secret so they must enrol again on next login.
  function handleConfirmTotpReset() {
    if (!confirmTotpReset) {
      return
    }
    const target = confirmTotpReset
    setActionError('')
    resetTotp.mutate(target.id, {
      onSuccess: () => {
        setConfirmTotpReset(null)
        setNotice(t('acct.totpReset', { email: target.email }))
      },
      onError: (error) => {
        setNotice('')
        setActionError(accountErrorText(error))
      },
    })
  }

  // Re-enables a locked or deactivated account; copy differs depending on which state it came from.
  function handleUnlock(account: AdminAccount) {
    setActionError('')
    const wasLocked = account.state === 'locked'
    unlockAccount.mutate(account.id, {
      onSuccess: () =>
        setNotice(t(wasLocked ? 'acct.unblocked' : 'acct.unlocked', { email: account.email })),
      onError: (error) => {
        setNotice('')
        setActionError(accountErrorText(error))
      },
    })
  }

  // (Re)sends the password-setup email; HTTP 200 can still carry mail_sent: false if SMTP failed.
  function handleSendLink(account: AdminAccount | CreatedAccount) {
    setActionError('')
    sendLink.mutate(account.id, {
      onSuccess: (result) => {
        if (result.mail_sent) {
          setCreated(null)
          setNotice(t('acct.linkSent', { email: account.email }))
          return
        }
        setNotice('')
        setActionError(t('acct.linkFailed', { email: account.email }))
      },
      onError: (error) => {
        setNotice('')
        setActionError(accountErrorText(error))
      },
    })
  }

  return (
    <div className="ad-page">
      <header className="ad-page-head">
        <div className="ad-head-copy">
          <h1 className="ad-title">{t('acct.title')}</h1>
          <p className="ad-subtitle">{t('acct.subtitle')}</p>
        </div>
        <Link
          className="btn btn-p"
          to="/admin/contas/nova"
          onClick={() => {
            createAccount.reset()
            setCreateOpen(true)
            setCreated(null)
            setActionError('')
          }}
        >
          <PlusIcon />
          {t('acct.new')}
        </Link>
      </header>

      <div className="ad-toolbar">
        <div className="ad-toolbar-left">
          <div className="ad-search">
            <SearchIcon />
            <label className="ad-visually-hidden" htmlFor="ad-account-search">
              {t('acct.searchLabel')}
            </label>
            <input
              id="ad-account-search"
              type="search"
              className="ad-input"
              placeholder={t('acct.searchLabel')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <div className="ad-filters" role="group" aria-label={t('acct.filterLabel')}>
            {filters.map((item) => (
              <button
                key={item.key}
                type="button"
                className={filter === item.key ? 'ad-filter is-active' : 'ad-filter'}
                // Expose pressed state so screen readers announce the active filter tab.
                aria-pressed={filter === item.key}
                onClick={() => setFilter(item.key)}
              >
                {t(item.labelKey)} <span className="ad-filter-count">{counts[item.key]}</span>
              </button>
            ))}
          </div>
        </div>
        <span className="ad-muted">{t('acct.sortNote')}</span>
      </div>

      {notice ? (
        <div className="ad-notice" role="status">
          {notice}
        </div>
      ) : null}

      {actionError ? (
        <div className="ad-error-notice" role="alert">
          {actionError}
        </div>
      ) : null}

      {created && !created.mail_sent ? (
        <section className="ad-temp-card" role="alert">
          <div>
            <h2 className="ad-info-title">{t('acct.linkFailedTitle')}</h2>
            <p className="ad-info-text">
              {t('acct.linkFailedBody', { email: created.email })}
            </p>
          </div>
          <div>
            <button
              type="button"
              className="btn btn-p"
              onClick={() => handleSendLink(created)}
              disabled={sendLink.isPending}
            >
              {t('acct.sendLink')}
            </button>
          </div>
        </section>
      ) : null}

      <section className="ad-table-card" aria-label={t('acct.listLabel')}>
        <div className="ad-table-scroll">
          <div className="ad-account-grid ad-table-head">
            <span>{t('acct.col.account')}</span>
            <span>{t('acct.col.role')}</span>
            <span>{t('acct.col.studies')}</span>
            <span>{t('acct.col.lastSession')}</span>
            <span>{t('acct.col.state')}</span>
            <span>{t('acct.col.totp')}</span>
            <span>{t('acct.col.actions')}</span>
          </div>

          {accountsQuery.isPending ? (
            <div className="ad-empty" aria-busy="true">
              {t('acct.loading')}
            </div>
          ) : null}

          {accountsQuery.isError ? (
            <div className="ad-empty">
              <p>{t('acct.loadError')}</p>
              <button type="button" className="ad-btn-sm" onClick={() => void accountsQuery.refetch()}>
                {t('common.retry')}
              </button>
            </div>
          ) : null}

          {!accountsQuery.isPending && !accountsQuery.isError
            ? visibleAccounts.map((account) => {
                const isSelf = account.id === user?.id
                return (
                  <div
                    key={account.id}
                    className={
                      isSelf ? 'ad-account-grid ad-table-row is-self' : 'ad-account-grid ad-table-row'
                    }
                  >
                    <div className="ad-account-identity">
                      <span
                        className={
                          account.state === 'active' ? 'ad-account-name' : 'ad-account-name is-disabled'
                        }
                      >
                        {account.name?.trim() || account.email}
                      </span>
                      <span className="ad-account-email">
                        {account.name?.trim()
                          ? account.email
                          : formatDateTime(account.created_at)}
                      </span>
                    </div>

                    <span className="ad-cell-strong">{roleLabel(account.role)}</span>

                    <span
                      className={
                        account.role === 'admin' || account.studies > 0
                          ? 'ad-cell'
                          : 'ad-cell ad-cell-muted'
                      }
                    >
                      {studiesLabel(account)}
                    </span>

                    <div className="ad-session-cell">
                      {account.last_session_at ? (
                        <>
                          <span className="ad-cell-strong">
                            {sessionDay(account.last_session_at)}
                          </span>
                          <span className="ad-cell ad-cell-muted ad-mono">
                            {formatHourMinute(account.last_session_at)}
                          </span>
                        </>
                      ) : (
                        <span className="ad-cell ad-cell-muted">{t('acct.lastSessionNever')}</span>
                      )}
                    </div>

                    <div>
                      <span
                        className={`pill ${
                          account.state === 'active' ? 'ok' : 'ne'
                        } ad-state-pill`}
                      >
                        <span
                          className={`ad-state-dot ${
                            account.state === 'active' ? 'is-active' : ''
                          }`}
                          aria-hidden="true"
                        />
                        {t(
                          account.state === 'active'
                            ? 'acct.state.active'
                            : account.state === 'deactivated'
                              ? 'acct.state.deactivated'
                              : 'acct.state.locked',
                        )}
                      </span>
                    </div>

                    <div>
                      {account.totp_enrolled ? (
                        <span className="pill ok ad-totp-pill">
                          <ShieldCheckIcon width={14} height={14} />
                          {t('acct.totp.active')}
                        </span>
                      ) : (
                        <span className="ad-cell ad-cell-muted">
                          {account.role === 'admin'
                            ? t('acct.totp.pending')
                            : t('acct.totp.notRequired')}
                        </span>
                      )}
                    </div>

                    <div className="ad-row-actions">
                      <button
                        type="button"
                        className={isSelf ? 'ad-btn-sm ad-btn-muted' : 'ad-btn-sm'}
                        // Swap aria-label on own row so disabled buttons explain why they are locked.
                        aria-label={isSelf ? t('acct.selfAria') : t('acct.editAria', { email: account.email })}
                        onClick={() => setEditing(account)}
                        disabled={isSelf || updateAccount.isPending}
                      >
                        {t('common.edit')}
                      </button>

                      {account.state === 'deactivated' ? (
                        <button
                          type="button"
                          className="ad-btn-sm"
                          aria-label={t('acct.unlockAria', { email: account.email })}
                          onClick={() => handleUnlock(account)}
                          disabled={unlockAccount.isPending}
                        >
                          {t('acct.unlock')}
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="ad-btn-sm"
                            aria-label={t('acct.sendLinkAria', { email: account.email })}
                            onClick={() => handleSendLink(account)}
                            disabled={sendLink.isPending}
                          >
                            {t('acct.sendLink')}
                          </button>

                          {account.role === 'admin' && !isSelf ? (
                            <button
                              type="button"
                              className="ad-btn-sm"
                              aria-label={t('acct.resetTotpAria', { email: account.email })}
                              onClick={() => {
                                resetTotp.reset()
                                setConfirmTotpReset(account)
                              }}
                              disabled={resetTotp.isPending}
                            >
                              {t('acct.resetTotp')}
                            </button>
                          ) : null}

                          {account.state === 'locked' ? (
                            <button
                              type="button"
                              className="ad-btn-sm"
                              aria-label={t('acct.unlockLockedAria', { email: account.email })}
                              onClick={() => handleUnlock(account)}
                              disabled={unlockAccount.isPending}
                            >
                              {t('acct.unlockLocked')}
                            </button>
                          ) : (
                            <button
                              type="button"
                              className={isSelf ? 'ad-btn-sm ad-btn-muted' : 'ad-btn-sm ad-btn-danger'}
                              aria-label={isSelf ? t('acct.selfAria') : t('acct.lockAria', { email: account.email })}
                              onClick={() => {
                                lockAccount.reset()
                                setConfirmDeactivate(account)
                              }}
                              disabled={isSelf || lockAccount.isPending}
                            >
                              {t('acct.lock')}
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                )
              })
            : null}

          {!accountsQuery.isPending && !accountsQuery.isError && visibleAccounts.length === 0 ? (
            <div className="ad-empty">
              {query.trim() ? t('acct.emptySearch') : t('acct.empty')}
            </div>
          ) : null}
        </div>

        <div className="ad-table-foot">
          <span>
            {visibleAccounts.length === 1
              ? t('acct.footerCountOne')
              : t('acct.footerCount', { count: visibleAccounts.length })}
          </span>
          <span>{t('acct.footerNote')}</span>
        </div>
      </section>

      <div className="ad-info-grid">
        <section className="ad-info-card">
          <LockIcon />
          <div>
            <h2 className="ad-info-title">{t('acct.protectionTitle')}</h2>
            <p className="ad-info-text">{t('acct.protectionText')}</p>
          </div>
        </section>
        <section className="ad-info-card">
          <ClockIcon />
          <div>
            <h2 className="ad-info-title">{t('acct.deactivateTitle')}</h2>
            <p className="ad-info-text">{t('acct.deactivateText')}</p>
          </div>
        </section>
      </div>

      {createOpen ? (
        <AccountDialog
          mode="create"
          submitting={createAccount.isPending}
          error={createAccount.error ? accountErrorText(createAccount.error) : ''}
          onClose={closeCreate}
          onSubmit={handleCreate}
        />
      ) : null}

      {editing ? (
        // Key by account id so the form draft resets cleanly if the admin switches rows.
        <AccountDialog
          key={editing.id}
          mode="edit"
          account={editing}
          submitting={updateAccount.isPending}
          error={!pendingRoleChange && updateAccount.error ? accountErrorText(updateAccount.error) : ''}
          onClose={() => {
            updateAccount.reset()
            setPendingRoleChange(null)
            setEditing(null)
          }}
          onSubmit={handleUpdate}
        />
      ) : null}

      {pendingRoleChange ? (
        <ConfirmDialog
          title={t('acct.confirm.roleTitle')}
          confirmLabel={t('acct.confirm.roleSubmit')}
          submitting={updateAccount.isPending}
          error={updateAccount.error ? accountErrorText(updateAccount.error) : ''}
          onClose={() => {
            updateAccount.reset()
            setPendingRoleChange(null)
          }}
          onConfirm={() => commitUpdate(pendingRoleChange.account, pendingRoleChange.draft)}
        >
          <p>
            {t(
              pendingRoleChange.draft.role === 'admin'
                ? 'acct.confirm.roleToAdminBody'
                : 'acct.confirm.roleToResearcherBody',
              { email: pendingRoleChange.account.email },
            )}
          </p>
        </ConfirmDialog>
      ) : null}

      {confirmDeactivate ? (
        <ConfirmDialog
          title={t('acct.confirm.deactivateTitle')}
          confirmLabel={t('acct.confirm.deactivateSubmit')}
          tone="danger"
          submitting={lockAccount.isPending}
          error={lockAccount.error ? accountErrorText(lockAccount.error) : ''}
          onClose={() => {
            lockAccount.reset()
            setConfirmDeactivate(null)
          }}
          onConfirm={handleConfirmDeactivate}
        >
          <p>{t('acct.confirm.deactivateBody', { email: confirmDeactivate.email })}</p>
        </ConfirmDialog>
      ) : null}

      {confirmTotpReset ? (
        <ConfirmDialog
          title={t('acct.confirm.resetTotpTitle')}
          confirmLabel={t('acct.confirm.resetTotpSubmit')}
          submitting={resetTotp.isPending}
          error={resetTotp.error ? accountErrorText(resetTotp.error) : ''}
          onClose={() => {
            resetTotp.reset()
            setConfirmTotpReset(null)
          }}
          onConfirm={handleConfirmTotpReset}
        >
          <p>{t('acct.confirm.resetTotpBody', { email: confirmTotpReset.email })}</p>
        </ConfirmDialog>
      ) : null}
    </div>
  )
}
