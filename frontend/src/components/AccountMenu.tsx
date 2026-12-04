import { useState } from 'react'
import { postJson } from '../api'
import { SIGN_IN_URL } from '../auth'
import type { AuthState } from '../types'

const SIGN_IN_FAILED_PARAM = 'signin'

// True once when the Steam callback sent the browser back with ?signin=failed; removes the parameter from the URL
const takeSignInFailed = (): boolean => {
  const url = new URL(window.location.href)
  if (url.searchParams.get(SIGN_IN_FAILED_PARAM) !== 'failed') return false
  url.searchParams.delete(SIGN_IN_FAILED_PARAM)
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
  return true
}

interface AccountMenuProps {
  auth: AuthState | null // from useAuth (auth.ts); nothing is shown while it loads
  onChange: (state: AuthState) => void // called after Sign out
}

// Optional Steam sign-in in the header: "Sign in with Steam", or the signed-in user with "Sign out"
function AccountMenu({ auth, onChange }: AccountMenuProps) {
  const [error, setError] = useState<string | null>(() =>
    takeSignInFailed() ? 'Steam sign-in failed, try again' : null,
  )

  const signOut = async () => {
    try {
      onChange(await postJson<AuthState>('/api/auth/logout', {}))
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
          <a className="account-name" href={user.profile_url} target="_blank" rel="noreferrer">
            {user.name || 'OpenDota profile'}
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
