// Auth API wrappers used by AuthProvider and the sign-in / password-reset pages.
import { client, refreshSession, type AuthUser as SessionUser } from './client'
import { setAccessToken } from './tokens'

// UserOut in schema.d.ts doesn't expose name everywhere yet, so extend it locally.
export type AuthUser = SessionUser & { name?: string | null }

export type SignInOutcome =
  | { status: 'authenticated'; user: AuthUser }
  | { status: 'totp_required' }
  | { status: 'totp_enrolment_required' }

export type TotpEnrolment = {
  secret: string
  otpauth_uri: string
}

// Typed auth error carrying the backend error code (e.g. totp_required, account_locked).
export class AuthError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, status: number, message: string) {
    super(message)
    this.name = 'AuthError'
    this.code = code
    this.status = status
  }
}

type ErrorEnvelope = { error?: { code?: string; message?: string } }

// Extract backend error envelope or fall back to synthetic http_<status>.
function toAuthError(error: unknown, response: Response): AuthError {
  const body = error as ErrorEnvelope | undefined
  return new AuthError(
    body?.error?.code ?? `http_${response.status}`,
    response.status,
    body?.error?.message ?? response.statusText,
  )
}

// Shared credential post; totpCode is omitted on step 1 and sent on step 2.
async function login(email: string, password: string, totpCode?: string): Promise<AuthUser> {
  const { data, error, response } = await client.POST('/auth/login', {
    body: { email, password, totp_code: totpCode },
  })
  if (data) {
    setAccessToken(data.access_token)
    return data.user
  }
  throw toAuthError(error, response)
}

// Step 1 of login: returns authenticated directly or asks for TOTP verification/enrolment.
export async function signIn(email: string, password: string): Promise<SignInOutcome> {
  try {
    const user = await login(email, password)
    return { status: 'authenticated', user }
  } catch (error) {
    if (error instanceof AuthError && error.code === 'totp_required') {
      return { status: 'totp_required' }
    }
    if (error instanceof AuthError && error.code === 'totp_enrolment_required') {
      return { status: 'totp_enrolment_required' }
    }
    throw error
  }
}

// Request a provisional TOTP secret and otpauth URI for an admin's first login.
export async function enrolTotp(email: string, password: string): Promise<TotpEnrolment> {
  const { data, error, response } = await client.POST('/auth/totp/enrolment', {
    body: { email, password },
  })
  if (data) {
    return data
  }
  throw toAuthError(error, response)
}

// Verify the first 6-digit code to persist TOTP enrolment on the account.
export async function confirmTotpEnrolment(
  email: string,
  password: string,
  totpCode: string,
): Promise<void> {
  const { error, response } = await client.POST('/auth/totp/enrolment/confirm', {
    body: { email, password, totp_code: totpCode },
  })
  if (!response.ok) {
    throw toAuthError(error, response)
  }
}

// Step 2 of login once TOTP is already enrolled on the account.
export async function signInTotp(
  email: string,
  password: string,
  totpCode: string,
): Promise<AuthUser> {
  return login(email, password, totpCode)
}

// Silent session restore on app boot using the HttpOnly refresh cookie.
export async function refresh(): Promise<AuthUser | null> {
  const session = await refreshSession()
  return session?.user ?? null
}

// Ask the backend to email a password-reset link; returns the generic confirmation copy.
export async function requestPasswordReset(email: string): Promise<string> {
  const { data, error, response } = await client.POST('/auth/password-reset/request', {
    body: { email },
  })
  if (data) {
    return data.message
  }
  throw toAuthError(error, response)
}

// Finish password reset using the single-use token from the email link.
export async function confirmPasswordReset(
  token: string,
  newPassword: string,
): Promise<void> {
  const { error, response } = await client.POST('/auth/password-reset/confirm', {
    body: { token, new_password: newPassword },
  })
  if (!response.ok) {
    throw toAuthError(error, response)
  }
}

// Change password for the currently signed-in user.
export async function changePassword(
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  const { error, response } = await client.POST('/auth/password/change', {
    body: { current_password: currentPassword, new_password: newPassword },
  })
  if (!response.ok) {
    throw toAuthError(error, response)
  }
}

// Revoke refresh cookie server-side and always wipe the in-memory token even if the call fails.
export async function signOut(): Promise<void> {
  try {
    await client.POST('/auth/logout')
  } finally {
    setAccessToken(null)
  }
}

// Fetch the current authenticated user profile.
export async function me(): Promise<AuthUser> {
  const { data, error, response } = await client.GET('/auth/me')
  if (data) {
    return data
  }
  throw toAuthError(error, response)
}
