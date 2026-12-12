// The access token lives in memory only: a page reload restores the session through the
// HttpOnly refresh cookie instead of reading a token from storage.
let accessToken: string | null = null

// Read the current Bearer token kept in JS memory (null when signed out or before refresh).
export function getAccessToken(): string | null {
  return accessToken
}

// Store or clear the Bearer token; never persisted to localStorage to avoid XSS theft.
export function setAccessToken(token: string | null): void {
  accessToken = token
}
