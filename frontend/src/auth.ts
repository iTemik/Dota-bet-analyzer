// Optional Steam sign-in: the sign-in URL and who is signed in on this browser
import { useEffect, useState } from 'react'
import { requestJson } from './api'
import type { AuthState } from './types'

export const SIGN_IN_URL = '/api/auth/steam/login'
const SIGNED_OUT: AuthState = { signed_in: false, user: null }

// Who is signed in on this browser (null while loading); a failed /api/auth/me counts as signed out
export const useAuth = (): [AuthState | null, (state: AuthState) => void] => {
  const [auth, setAuth] = useState<AuthState | null>(null)
  useEffect(() => {
    let cancelled = false
    requestJson<AuthState>('/api/auth/me')
      .then((state) => {
        if (!cancelled) setAuth(state?.signed_in ? state : SIGNED_OUT)
      })
      .catch(() => {
        // Signing in is optional: without an answer the page offers the sign-in link
        if (!cancelled) setAuth(SIGNED_OUT)
      })
    return () => {
      cancelled = true
    }
  }, [])
  return [auth, setAuth]
}
