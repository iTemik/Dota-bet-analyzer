import { useState } from 'react'
import { postJson, putJson, requestJson } from '../api'
import { SIGN_IN_URL } from '../auth'
import type { AuthState } from '../types'

const SIGN_IN_FAILED_PARAM = 'signin'
const OPENDOTA_KEY_URL = '/api/account/opendota-key'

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

  const [keyOpen, setKeyOpen] = useState(false)
  const [keyInput, setKeyInput] = useState('')
  const [keySaving, setKeySaving] = useState(false)

  // Save (key given) or remove (null) the user's own OpenDota key; the answer is the updated user
  const changeKey = async (key: string | null) => {
    setKeySaving(true)
    try {
      const state = key
        ? await putJson<AuthState>(OPENDOTA_KEY_URL, { key })
        : await requestJson<AuthState>(OPENDOTA_KEY_URL, { method: 'DELETE' })
      onChange(state)
      setKeyInput('')
      setKeyOpen(false)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Saving the key failed')
    } finally {
      setKeySaving(false)
    }
  }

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
          <button type="button" className="account-signout" onClick={() => setKeyOpen((open) => !open)}>
            {user.opendota_key_hint ? `OpenDota key ${user.opendota_key_hint}` : 'OpenDota key'}
          </button>
          <button type="button" className="account-signout" onClick={signOut}>
            Sign out
          </button>
          {keyOpen && (
            <form
              className="account-key"
              onSubmit={(event) => {
                event.preventDefault()
                if (keyInput.trim()) changeKey(keyInput.trim())
              }}
            >
              <span className="account-key-info">
                Your own <a href="https://www.opendota.com/api-keys" target="_blank" rel="noreferrer">OpenDota API
                key</a>, used for your requests only after the site's free daily limit is spent. OpenDota bills it per
                call.
              </span>
              <input
                type="password"
                aria-label="OpenDota API key"
                placeholder="OpenDota API key"
                value={keyInput}
                onChange={(event) => setKeyInput(event.target.value)}
                autoComplete="off"
              />
              <button type="submit" className="account-signout" disabled={keySaving || !keyInput.trim()}>
                Save key
              </button>
              {user.opendota_key_hint && (
                <button
                  type="button"
                  className="account-signout"
                  disabled={keySaving}
                  onClick={() => changeKey(null)}
                >
                  Remove key
                </button>
              )}
            </form>
          )}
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
