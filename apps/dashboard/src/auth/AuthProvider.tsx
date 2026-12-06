import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import * as authApi from '../api/auth'
import type { AuthUser } from '../api/auth'
import { AuthContext, type AuthStatus } from './context'

type PendingSignIn = { email: string; password: string }

export default function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const [status, setStatus] = useState<AuthStatus>('loading')
  const [user, setUser] = useState<AuthUser | null>(null)
  const [pending, setPending] = useState<PendingSignIn | null>(null)

  // Shared by sign-out and failed session restoration so the next account on the same tab
  // never sees cached queries from the previous user.
  const endSession = useCallback(() => {
    queryClient.clear()
    setPending(null)
    setUser(null)
    setStatus('anonymous')
  }, [queryClient])

  useEffect(() => {
    let active = true
    void authApi
      .refresh()
      .then((restored) => {
        if (!active) {
          return
        }
        if (restored) {
          setUser(restored)
          setStatus('authenticated')
          return
        }
        endSession()
      })
      .catch(() => {
        if (!active) {
          return
        }
        endSession()
      })
    return () => {
      active = false
    }
  }, [endSession])

  const signIn = useCallback(async (email: string, password: string) => {
    const outcome = await authApi.signIn(email, password)
    if (outcome.status === 'totp_required' || outcome.status === 'totp_enrolment_required') {
      setPending({ email, password })
      return outcome.status
    }
    setPending(null)
    setUser(outcome.user)
    setStatus('authenticated')
    return 'authenticated' as const
  }, [])

  const signInTotp = useCallback(
    async (totpCode: string) => {
      if (!pending) {
        throw new authApi.AuthError(
          'totp_session_missing',
          401,
          'The sign-in was restarted. Enter the password again.',
        )
      }
      const nextUser = await authApi.signInTotp(pending.email, pending.password, totpCode)
      setPending(null)
      setUser(nextUser)
      setStatus('authenticated')
    },
    [pending],
  )

  const enrolTotp = useCallback(async () => {
    if (!pending) {
      throw new authApi.AuthError(
        'totp_session_missing',
        401,
        'The sign-in was restarted. Enter the password again.',
      )
    }
    return authApi.enrolTotp(pending.email, pending.password)
  }, [pending])

  const confirmTotpEnrolment = useCallback(
    async (totpCode: string) => {
      if (!pending) {
        throw new authApi.AuthError(
          'totp_session_missing',
          401,
          'The sign-in was restarted. Enter the password again.',
        )
      }
      await authApi.confirmTotpEnrolment(pending.email, pending.password, totpCode)
      const nextUser = await authApi.signInTotp(pending.email, pending.password, totpCode)
      setPending(null)
      setUser(nextUser)
      setStatus('authenticated')
    },
    [pending],
  )

  const signOut = useCallback(async () => {
    try {
      await authApi.signOut()
    } finally {
      endSession()
    }
  }, [endSession])

  const value = useMemo(
    () => ({
      status,
      user,
      pendingEmail: pending?.email ?? null,
      signIn,
      signInTotp,
      enrolTotp,
      confirmTotpEnrolment,
      signOut,
      endSession,
    }),
    [
      status,
      user,
      pending,
      signIn,
      signInTotp,
      enrolTotp,
      confirmTotpEnrolment,
      signOut,
      endSession,
    ],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
