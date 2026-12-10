import { createContext } from 'react'
import type { AuthUser, TotpEnrolment } from '../api/auth'

export type AuthStatus = 'loading' | 'authenticated' | 'anonymous'

export type AuthContextValue = {
  status: AuthStatus
  user: AuthUser | null
  pendingEmail: string | null
  sessionLost: boolean
  clearSessionLost: () => void
  signIn: (
    email: string,
    password: string,
  ) => Promise<'authenticated' | 'totp_required' | 'totp_enrolment_required'>
  signInTotp: (totpCode: string) => Promise<void>
  enrolTotp: () => Promise<TotpEnrolment>
  confirmTotpEnrolment: (totpCode: string) => Promise<void>
  signOut: () => Promise<void>
  endSession: () => void
}

export const AuthContext = createContext<AuthContextValue | null>(null)
