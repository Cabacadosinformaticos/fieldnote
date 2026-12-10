import { Navigate, Outlet } from 'react-router-dom'
import { t } from '../i18n'
import { useAuth } from './useAuth'

export default function RequireAuth({
  admin = false,
  researcher = false,
}: {
  admin?: boolean
  researcher?: boolean
}) {
  const { status, user, sessionLost } = useAuth()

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

  if (status === 'anonymous' || !user) {
    return (
      <Navigate
        to="/entrar"
        replace
        state={sessionLost ? { sessionLost: true } : undefined}
      />
    )
  }

  if (admin && user.role !== 'admin') {
    return <Navigate to="/estudos" replace />
  }

  if (researcher && user.role === 'admin') {
    return <Navigate to="/admin/contas" replace />
  }

  return <Outlet />
}
