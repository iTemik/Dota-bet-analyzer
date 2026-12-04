import { useEffect, useState } from 'react'
import { postJson, requestJson } from '../api'
import type { AuthState } from '../types'

export const SIGN_IN_URL = '/api/auth/steam/login'
const SIGN_IN_FAILED_PARAM = 'signin'

// True once when the Steam callback sent the browser back with ?signin=failed; removes the parameter from the URL
const takeSignInFailed = (): boolean => {
  const url = new URL(window.location.href)
  if (url.searchParams.get(SIGN_IN_FAILED_PARAM) !== 'failed') return false
  url.searchParams.delete(SIGN_IN_FAILED_PARAM)
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
  return true
}

// Optional Steam sign-in in the header: "Sign in with Steam", or the signed-in user with "Sign out"
function AccountMenu() {
  const [auth, setAuth] = useState<AuthState | null>(null)
  const [error, setError] = useState<string | null>(() =>
    takeSignInFailed() ? 'Steam sign-in failed, try again' : null,
  )

  useEffect(() => {
    let cancelled = false
    requestJson<AuthState>('/api/auth/me')
      .then((state) => {
        if (!cancelled) setAuth(state)
      })
      .catch(() => {
        // Signing in is optional: without an answer the page offers the sign-in link
        if (!cancelled) setAuth({ signed_in: false, user: null })
      })
    return () => {
      cancelled = true
    }
  }, [])

  const signOut = async () => {
    try {
      setAuth(await postJson<AuthState>('/api/auth/logout', {}))
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign out failed')
    }
  }

  if (auth === null) return null
  const user = auth.signed_in ? auth.user : null

  return (
    <div className="account-menu">
      {user ? (
        <>
          {user.avatar && <img className="account-avatar" src={user.avatar} alt="" />}
          <a
            className="account-name"
            href={`https://www.opendota.com/players/${user.account_id}`}
            target="_blank"
            rel="noreferrer"
          >
            {user.name || `ID ${user.account_id}`}
          </a>
          <button type="button" className="account-signout" onClick={signOut}>
            Sign out
          </button>
        </>
      ) : (
        <a className="account-signin" href={SIGN_IN_URL}>
          Sign in with Steam
        </a>
      )}
      {error && (
        <span className="account-error" role="alert">
          {error}
        </span>
      )}
    </div>
  )
}

export default AccountMenu
