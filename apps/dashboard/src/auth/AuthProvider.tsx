// Auth state provider: restores the session on boot, handles 2-step TOTP login, and wipes cache on sign-out.
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import * as authApi from '../api/auth'
import type { AuthUser } from '../api/auth'
import { setOnSessionLost } from '../api/client'
import { AuthContext, type AuthStatus } from './context'

// Keep email+password in React state only for the short jump between step 1 and the TOTP screen.
type PendingSignIn = { email: string; password: string }

// Top-level auth provider wrapping the router in main.tsx.
export default function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const [status, setStatus] = useState<AuthStatus>('loading')
  const [user, setUser] = useState<AuthUser | null>(null)
  const [pending, setPending] = useState<PendingSignIn | null>(null)
  const [sessionLost, setSessionLost] = useState(false)
  // Ref mirrors status so the global 401 listener never reads a stale closure value.
  const statusRef = useRef<AuthStatus>('loading')

  // Shared by sign-out and failed session restoration so the next account on the same tab
  // never sees cached queries from the previous user.
  const endSession = useCallback(() => {
    statusRef.current = 'anonymous'
    // limpar a cache toda senão a conta seguinte ainda vê estudos da anterior
    queryClient.clear()
    setPending(null)
    setUser(null)
    setStatus('anonymous')
  }, [queryClient])

  // Clear the transient "your session expired" banner once the login page shows it.
  const clearSessionLost = useCallback(() => {
    setSessionLost(false)
  }, [])

  // Subscribe client.ts to session loss; [endSession] is stable via useCallback.
  useEffect(() => {
    setOnSessionLost(() => {
      // Ignore 401s when not signed in so initial silent refresh or login errors never loop.
      if (statusRef.current !== 'authenticated') {
        return
      }
      setSessionLost(true)
      endSession()
    })
    return () => {
      setOnSessionLost(null)
    }
  }, [endSession])

  // Silent boot refresh using the HttpOnly cookie; `active` guards against StrictMode double-mount races.
  // Depends only on [endSession] so this runs once per mount.
  useEffect(() => {
    let active = true
    void authApi
      .refresh()
      .then((restored) => {
        if (!active) {
          return
        }
        if (restored) {
          statusRef.current = 'authenticated'
          setSessionLost(false)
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

  // Step 1 sign-in: either authenticates immediately or stashes credentials for step 2 (TOTP).
  const signIn = useCallback(async (email: string, password: string) => {
    const outcome = await authApi.signIn(email, password)
    if (outcome.status === 'totp_required' || outcome.status === 'totp_enrolment_required') {
      setPending({ email, password })
      return outcome.status
    }
    statusRef.current = 'authenticated'
    setSessionLost(false)
    setPending(null)
    setUser(outcome.user)
    setStatus('authenticated')
    return 'authenticated' as const
  }, [])

  // Step 2 sign-in with 6-digit TOTP code; depends on [pending] from step 1.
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
      statusRef.current = 'authenticated'
      setSessionLost(false)
      setPending(null)
      setUser(nextUser)
      setStatus('authenticated')
    },
    [pending],
  )

  // Fetch provisional TOTP secret + QR URI using the pending credentials from step 1.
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

  // Confirm first TOTP code and immediately sign in with that same code to obtain an access token.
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
      statusRef.current = 'authenticated'
      setSessionLost(false)
      setPending(null)
      setUser(nextUser)
      setStatus('authenticated')
    },
    [pending],
  )

  // Sign out server-side and always clear local state even if the network request fails.
  const signOut = useCallback(async () => {
    try {
      await authApi.signOut()
    } finally {
      setSessionLost(false)
      endSession()
    }
  }, [endSession])

  // Memoize context value so unrelated AuthProvider renders don't re-render the whole route tree.
  const value = useMemo(
    () => ({
      status,
      user,
      pendingEmail: pending?.email ?? null,
      sessionLost,
      clearSessionLost,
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
      sessionLost,
      clearSessionLost,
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
