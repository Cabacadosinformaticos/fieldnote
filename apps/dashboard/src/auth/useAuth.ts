// Convenience hook to read AuthContext with a clear error when used outside AuthProvider.
import { useContext } from 'react'
import { AuthContext, type AuthContextValue } from './context'

// Return current auth status, user profile, and login/logout actions.
export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext)
  if (!value) {
    throw new Error('useAuth must be used inside AuthProvider')
  }
  return value
}
