// Main authenticated application shell: sidebar navigation, study switcher, topbar
// breadcrumbs/status badges, and nested route outlet. Wraps all protected portal routes.

import { useEffect, useRef, useState, type ComponentType, type SVGProps } from 'react'
import { Link, Outlet, useLocation, useNavigate, useParams } from 'react-router-dom'
import { emailDisplayName, emailInitials } from '../components/participants/format'
import { useAuth } from '../auth/useAuth'
import { usePendingErasureRequests } from '../api/erasureRequests'
import { statusFromApi, useStudies } from '../api/studies'
import {
  ActivitiesIcon,
  ChevronRightIcon,
  EntriesIcon,
  ErasureIcon,
  ExportIcon,
  FolderIcon,
  KeyIcon,
  LogoMark,
  NotebookIcon,
  OverviewIcon,
  ParticipantsIcon,
  PlanIcon,
  PoolIcon,
  SettingsIcon,
  ShieldCheckIcon,
  SignOutIcon,
  SmartphoneIcon,
  UpDownIcon,
} from '../components/icons'
import { t, type TranslationKey } from '../i18n'

// Sidebar link descriptor rendered for both researcher and admin sections.
type NavItem = {
  key: TranslationKey
  to: string
  icon: ComponentType<SVGProps<SVGSVGElement>>
}

// Top-level routes visible when an administrator is outside a specific study.
const adminNav: NavItem[] = [
  { key: 'nav.admin.accounts', to: '/admin/contas', icon: ParticipantsIcon },
  { key: 'nav.admin.studies', to: '/admin/estudos', icon: FolderIcon },
  { key: 'nav.admin.audit', to: '/admin/auditoria', icon: ShieldCheckIcon },
  { key: 'nav.admin.erasure', to: '/admin/pedidos-de-apagamento', icon: ErasureIcon },
  { key: 'nav.admin.pool', to: '/admin/bolsa-de-voluntarios', icon: PoolIcon },
]

// Top-level routes for researchers when not inside a study context.
const studiesNav: NavItem[] = [
  { key: 'nav.myStudies', to: '/estudos', icon: FolderIcon },
  { key: 'nav.fieldNotes', to: '/caderno', icon: NotebookIcon },
]

// Subset of study sections an admin can inspect in read-only mode.
const adminStudyNavKeys: ReadonlySet<TranslationKey> = new Set([
  'nav.overview',
  'nav.plan',
  'nav.activities',
  'nav.participants',
  'nav.entries',
])

// Map normalized study phases to pt-PT status labels.
const statusKeys = {
  ongoing: 'study.status.ongoing',
  draft: 'study.status.draft',
  finished: 'study.status.finished',
} as const

// Authenticated shell layout; adapts sidebar links and topbar badges from role and route params.
export default function AppLayout() {
  const location = useLocation()
  const navigate = useNavigate()
  const { user, signOut } = useAuth()
  const params = useParams<{ studyId?: string }>()
  // studyId comes from the parent route params so the sidebar switches mode without prop drilling.
  const studyId = params.studyId
  const [switcherOpen, setSwitcherOpen] = useState(false)
  const switcherRef = useRef<HTMLDivElement>(null)

  // Close the study-switcher menu on Escape or outside click; listeners only live while open.
  // fechar o menu ao clicar fora, senão fica preso no ecrã
  useEffect(() => {
    if (!switcherOpen) {
      return
    }
    const closeOnKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSwitcherOpen(false)
      }
    }
    const closeOnOutside = (event: MouseEvent) => {
      if (switcherRef.current && !switcherRef.current.contains(event.target as Node)) {
        setSwitcherOpen(false)
      }
    }
    window.addEventListener('keydown', closeOnKey)
    window.addEventListener('mousedown', closeOnOutside)
    return () => {
      window.removeEventListener('keydown', closeOnKey)
      window.removeEventListener('mousedown', closeOnOutside)
    }
  }, [switcherOpen])

  const isAdmin = user?.role === 'admin'
  const inStudy = Boolean(studyId)
  const homePath = isAdmin ? '/admin/contas' : '/estudos'
  // One-shot confirmation banner forwarded via router state after ChangePasswordPage succeeds.
  const [notice] = useState<{ text: string; path: string } | null>(() => {
    const state = location.state as { passwordChanged?: boolean } | null
    return state?.passwordChanged
      ? { text: t('password.changed'), path: location.pathname }
      : null
  })

  // Keep admin users out of researcher-only study creation/list routes, re-checked on navigation.
  useEffect(() => {
    if (isAdmin && !inStudy && (location.pathname === '/estudos' || location.pathname === '/estudos/novo')) {
      navigate('/admin/contas', { replace: true })
    }
  }, [isAdmin, inStudy, location.pathname, navigate])

  // Gate queries by role/context so researchers never hit admin endpoints and admins outside
  // a study don't fetch the researcher study list unnecessarily.
  const studiesQuery = useStudies(inStudy || !isAdmin)
  const pendingErasuresQuery = usePendingErasureRequests(isAdmin)
  const studies = studiesQuery.data ?? []
  const currentStudy = studies.find((study) => study.id === studyId)
  const studyTitle =
    currentStudy?.title ?? (studiesQuery.isLoading ? t('study.switcherLoading') : t('study.switcherEmpty'))
  const studyStatus = currentStudy ? t(statusKeys[statusFromApi(currentStudy.status)]) : ''
  const subPath = studyId ? location.pathname.slice(`/estudos/${studyId}`.length) : ''
  const isTeamStudy =
    currentStudy?.kind === 'team' ||
    (!currentStudy && (subPath === '/diario' || subPath.startsWith('/diario/') || subPath === '/telemoveis'))
  const studyHomePath = studyId
    ? isTeamStudy
      ? `/estudos/${studyId}/diario`
      : `/estudos/${studyId}/visao-geral`
    : homePath

  // Guard study sub-routes by study kind and role once study metadata is loaded.
  useEffect(() => {
    if (!studyId || !currentStudy) {
      return
    }
    const diarySubRoute = subPath === '/diario' || subPath.startsWith('/diario/')
    const teamOnlySubRoute = diarySubRoute || subPath === '/telemoveis'
    if (currentStudy.kind === 'team') {
      if (isAdmin) {
        if (!diarySubRoute) {
          navigate(`/estudos/${studyId}/diario`, { replace: true })
        }
        return
      }
      const allowedTeamRoute =
        diarySubRoute ||
        subPath === '/telemoveis' ||
        subPath === '/exportar' ||
        subPath === '/definicoes'
      if (!allowedTeamRoute) {
        navigate(`/estudos/${studyId}/diario`, { replace: true })
      }
      return
    }
    if (teamOnlySubRoute) {
      navigate(`/estudos/${studyId}/visao-geral`, { replace: true })
    }
  }, [currentStudy, isAdmin, navigate, studyId, subPath])

  const teamNav: NavItem[] = studyId
    ? [
        { key: 'nav.diary', to: `/estudos/${studyId}/diario`, icon: NotebookIcon },
        { key: 'nav.teamDevices', to: `/estudos/${studyId}/telemoveis`, icon: SmartphoneIcon },
        { key: 'nav.export', to: `/estudos/${studyId}/exportar`, icon: ExportIcon },
        { key: 'nav.settings', to: `/estudos/${studyId}/definicoes`, icon: SettingsIcon },
      ]
    : []

  const researcherNav: NavItem[] = studyId
    ? isTeamStudy
      ? teamNav
      : [
          { key: 'nav.overview', to: `/estudos/${studyId}/visao-geral`, icon: OverviewIcon },
          { key: 'nav.plan', to: `/estudos/${studyId}/plano`, icon: PlanIcon },
          { key: 'nav.activities', to: `/estudos/${studyId}/atividades`, icon: ActivitiesIcon },
          { key: 'nav.participants', to: `/estudos/${studyId}/participantes`, icon: ParticipantsIcon },
          { key: 'nav.entries', to: `/estudos/${studyId}/registos`, icon: EntriesIcon },
          { key: 'nav.fieldNotes', to: '/caderno', icon: NotebookIcon },
          { key: 'nav.export', to: `/estudos/${studyId}/exportar`, icon: ExportIcon },
          { key: 'nav.settings', to: `/estudos/${studyId}/definicoes`, icon: SettingsIcon },
        ]
    : []

  // Administrators inspect a study in read-only mode (PT-021); Export and Settings remain researcher-only.
  const adminStudyNav = isTeamStudy
    ? teamNav.filter((item) => item.key === 'nav.diary')
    : researcherNav.filter((item) => adminStudyNavKeys.has(item.key))
  const navItems = inStudy
    ? isAdmin
      ? adminStudyNav
      : researcherNav
    : isAdmin
      ? adminNav
      : studiesNav
  const isAdminArea = isAdmin && !inStudy
  const currentItem = navItems.find(
    (item) => location.pathname === item.to || location.pathname.startsWith(`${item.to}/`),
  )
  const isStudiesIndex = location.pathname === '/estudos'
  const isPasswordPage = location.pathname === '/conta/palavra-passe'
  // The mockups draw the badge only on the pages that follow the study event stream.
  const studyBase = studyId ? `/estudos/${studyId}` : ''
  const showsRealtimeBadge =
    Boolean(studyId) &&
    (location.pathname === `${studyBase}/visao-geral` ||
      (location.pathname.startsWith(`${studyBase}/participantes`) &&
        !location.pathname.startsWith(`${studyBase}/participantes/convidar`)) ||
      location.pathname.startsWith(`${studyBase}/registos`))

  // Build sidebar user card display name and two-letter initials, falling back to email local part.
  const userEmail = user?.email ?? ''
  const userName = user?.name?.trim()
  const userCard = {
    name: userName || (userEmail ? emailDisplayName(userEmail) : ''),
    role: t(isAdmin ? 'user.role.admin' : 'user.role.researcher'),
    initials: userName
      ? userName
          .split(/\s+/)
          .filter(Boolean)
          .slice(0, 2)
          .map((word) => word.charAt(0))
          .join('')
          .toUpperCase()
      : userEmail
        ? emailInitials(userEmail)
        : '',
  }
  // Only pending team requests wait for the administrator; app-scheduled erasures run on their own.
  const pendingErasures = pendingErasuresQuery.isPending
    ? 0
    : (pendingErasuresQuery.data?.length ?? 0)

  // Clear auth session on the API/client and bounce back to sign-in.
  async function handleSignOut() {
    await signOut()
    navigate('/entrar', { replace: true })
  }

  // Navigate to the selected study's landing screen and collapse the dropdown menu.
  function switchStudy(nextId: string) {
    setSwitcherOpen(false)
    const nextStudy = studies.find((study) => study.id === nextId)
    navigate(
      nextStudy?.kind === 'team'
        ? `/estudos/${nextId}/diario`
        : `/estudos/${nextId}/visao-geral`,
    )
  }

  // Accessibility: switcher uses menu/menuitemradio roles, active links carry aria-current="page",
  // and the password-changed notice uses role="status" for polite screen-reader announcement.
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-inner">
          <Link className="brand" to={homePath}>
            <LogoMark />
            <span className="brand-name">{t('app.name')}</span>
          </Link>

          {!isAdmin && studyId ? (
            <div className="study-switcher-wrap" ref={switcherRef}>
              <button
                type="button"
                className="study-switcher"
                aria-haspopup="menu"
                aria-expanded={switcherOpen}
                aria-label={t('study.switcherAria', {
                  study: studyTitle,
                  status: studyStatus,
                })}
                onClick={() => setSwitcherOpen((open) => !open)}
              >
                <span className="study-switcher-text">
                  <span className="study-switcher-label">{t('study.switcherLabel')}</span>
                  <span className="study-switcher-name">{studyTitle}</span>
                  {currentStudy ? (
                    <span className="study-status-pill">
                      <span className="status-dot" aria-hidden="true" />
                      {studyStatus}
                    </span>
                  ) : null}
                </span>
                <UpDownIcon />
              </button>

              {switcherOpen ? (
                <div className="study-switcher-menu" role="menu">
                  {studies.map((study) => (
                    <button
                      key={study.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={study.id === studyId}
                      className="study-switcher-option"
                      onClick={() => switchStudy(study.id)}
                    >
                      <span className="study-switcher-option-name">{study.title}</span>
                      <span className="study-switcher-option-status">
                        {t(statusKeys[statusFromApi(study.status)])}
                      </span>
                    </button>
                  ))}
                  {studies.length === 0 && !studiesQuery.isLoading ? (
                    <span className="study-switcher-empty">{t('study.switcherNoStudies')}</span>
                  ) : null}
                  <Link className="study-switcher-all" to="/estudos" onClick={() => setSwitcherOpen(false)}>
                    {t('study.switcherAll')}
                  </Link>
                </div>
              ) : null}
            </div>
          ) : null}

          {navItems.length > 0 ? (
            <nav
              className="sidebar-nav"
              aria-label={inStudy ? t('nav.studySections') : t('nav.administration')}
            >
              {isAdminArea ? (
                <span className="sidebar-nav-label">{t('nav.administration')}</span>
              ) : null}
              {navItems.map((item) => {
                const Icon = item.icon
                const active = item.to === currentItem?.to
                const badge =
                  isAdmin && item.to === '/admin/pedidos-de-apagamento' && pendingErasures > 0
                    ? pendingErasures
                    : null

                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    className={isAdminArea ? 'nav-link nav-link-admin' : 'nav-link'}
                    aria-current={active ? 'page' : undefined}
                  >
                    <Icon
                      width={isAdminArea ? 18 : 20}
                      height={isAdminArea ? 18 : 20}
                      strokeWidth={isAdminArea ? 2 : 1.9}
                    />
                    <span className="nav-link-text">{t(item.key)}</span>
                    {badge !== null ? <span className="nav-badge">{badge}</span> : null}
                  </Link>
                )
              })}
            </nav>
          ) : null}

          <div className="sidebar-footer">
            <div className={isAdmin ? 'user-card user-card-admin' : 'user-card'}>
              <span className="user-avatar">{userCard.initials}</span>
              <span className="user-meta">
                <span className="user-name">{userCard.name}</span>
                <span className="user-role">{userCard.role}</span>
              </span>
              <Link
                className="user-card-link"
                to="/conta/palavra-passe"
                title={t('nav.password')}
                aria-label={t('nav.password')}
              >
                <KeyIcon width={16} height={16} />
              </Link>
            </div>
            <nav className="sidebar-nav" aria-label={t('nav.account')}>
              <button
                type="button"
                className="nav-link"
                style={{
                  width: '100%',
                  background: 'none',
                  border: 0,
                  cursor: 'pointer',
                  textAlign: 'left',
                }}
                onClick={handleSignOut}
              >
                <SignOutIcon width={isAdmin ? 18 : 20} height={isAdmin ? 18 : 20} />
                <span className="nav-link-text">{t('nav.signOut')}</span>
              </button>
            </nav>
          </div>
        </div>
      </aside>

      <div className="app-main">
        <header className="topbar">
          <nav className="breadcrumb" aria-label={t('breadcrumb.label')}>
            {isPasswordPage ? (
              <>
                <span>{t('nav.account')}</span>
                <ChevronRightIcon width={14} height={14} />
                <span className="breadcrumb-current">{t('nav.password')}</span>
              </>
            ) : isAdminArea ? (
              <>
                <span>{t('nav.administration')}</span>
                <ChevronRightIcon width={14} height={14} />
                <span className="breadcrumb-current">
                  {currentItem ? t(currentItem.key) : null}
                </span>
              </>
            ) : isStudiesIndex ? (
              <span className="breadcrumb-current">{t('breadcrumb.studies')}</span>
            ) : inStudy && isAdmin ? (
              <>
                <Link className="breadcrumb-link" to="/admin/contas">
                  {t('nav.administration')}
                </Link>
                <ChevronRightIcon width={14} height={14} />
                <Link className="breadcrumb-link" to="/admin/estudos">
                  {t('nav.admin.studies')}
                </Link>
                <ChevronRightIcon width={14} height={14} />
                <Link className="breadcrumb-link" to={studyHomePath}>
                  {studyTitle}
                </Link>
                <ChevronRightIcon width={14} height={14} />
                <span className="breadcrumb-current">
                  {currentItem ? t(currentItem.key) : null}
                </span>
              </>
            ) : studyId ? (
              <>
                <Link className="breadcrumb-link" to="/estudos">
                  {t('breadcrumb.studies')}
                </Link>
                <span aria-hidden="true">/</span>
                <Link className="breadcrumb-link" to={studyHomePath}>
                  {studyTitle}
                </Link>
                <span aria-hidden="true">/</span>
                <span className="breadcrumb-current">
                  {currentItem ? t(currentItem.key) : null}
                </span>
              </>
            ) : (
              <span className="breadcrumb-current">{t('breadcrumb.studies')}</span>
            )}
          </nav>

          {isAdmin ? (
            <span className="realtime-badge realtime-badge-admin">
              <ShieldCheckIcon width={16} height={16} />
              {t('topbar.totp')}
            </span>
          ) : showsRealtimeBadge ? (
            <span className="realtime-badge">
              <span className="status-dot" aria-hidden="true" />
              {t('topbar.realtime')}
            </span>
          ) : null}
        </header>

        <main className="app-content">
          {notice && notice.path === location.pathname ? (
            <div className="layout-notice" role="status">
              {notice.text}
            </div>
          ) : null}
          <Outlet />
        </main>
      </div>
    </div>
  )
}
