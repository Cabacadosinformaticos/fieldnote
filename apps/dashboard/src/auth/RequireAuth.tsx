// Route guard enforcing authentication and optional admin / researcher role splits.
import { Navigate, Outlet } from 'react-router-dom'
import { t } from '../i18n'
import { useAuth } from './useAuth'

// Renders child routes when authorized, a loading notice during boot refresh, or redirects by role.
export default function RequireAuth({
  admin = false,
  researcher = false,
}: {
  admin?: boolean
  researcher?: boolean
}) {
  const { status, user, sessionLost } = useAuth()

  // Announce loading state to screen readers while the initial refresh check resolves.
  if (status === 'loading') {
    return (
      <div
        style={{ display: 'grid', placeItems: 'center', minHeight: '100vh' }}
        aria-busy="true"
      >
        {t('auth.loading')}
      </div>
    )
  }

  // Preserve sessionLost flag so SignInPage can explain an expired-session redirect.
  if (status === 'anonymous' || !user) {
    return (
      <Navigate
        to="/entrar"
        replace
        state={sessionLost ? { sessionLost: true } : undefined}
      />
    )
  }

  // Keep researchers out of /admin and admins out of researcher-only /estudos and /caderno.
  if (admin && user.role !== 'admin') {
    return <Navigate to="/estudos" replace />
  }

  if (researcher && user.role === 'admin') {
    return <Navigate to="/admin/contas" replace />
  }

  return <Outlet />
}
