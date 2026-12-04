import { render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AccountMenu from './AccountMenu'
import { SIGN_IN_URL, useAuth } from '../auth'
import GuestNote from './GuestNote'
import type { AuthState } from '../types'

const SIGNED_OUT: AuthState = { signed_in: false, user: null }
const SIGNED_IN: AuthState = {
  signed_in: true,
  user: {
    user_id: 1,
    steam_id: '76561197960287930',
    profile_url: 'https://www.opendota.com/players/22202',
    name: 'Someone',
    avatar: 'https://avatars.example/a.jpg',
  },
}

const jsonResponse = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }))

const mockFetch = (me: AuthState | null, logout: AuthState = SIGNED_OUT) => {
  const fetchMock = vi.fn((url: string) => {
    if (url === '/api/auth/me') return me ? jsonResponse(me) : jsonResponse({ message: 'db down' }, 500)
    if (url === '/api/auth/logout') return jsonResponse(logout)
    return jsonResponse({}, 404)
  })
  globalThis.fetch = fetchMock as unknown as typeof fetch
  return fetchMock
}

describe('useAuth', () => {
  afterEach(() => vi.restoreAllMocks())

  it('loads the signed-in user', async () => {
    mockFetch(SIGNED_IN)
    const { result } = renderHook(() => useAuth())
    expect(result.current[0]).toBeNull()
    await waitFor(() => expect(result.current[0]).toEqual(SIGNED_IN))
  })

  it('counts a failed /api/auth/me as signed out', async () => {
    mockFetch(null)
    const { result } = renderHook(() => useAuth())
    await waitFor(() => expect(result.current[0]).toEqual(SIGNED_OUT))
  })
})

describe('AccountMenu', () => {
  beforeEach(() => window.history.replaceState(null, '', '/'))
  afterEach(() => vi.restoreAllMocks())

  it('shows nothing while loading', () => {
    const { container } = render(<AccountMenu auth={null} onChange={() => {}} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('offers the Steam sign-in when nobody is signed in', () => {
    render(<AccountMenu auth={SIGNED_OUT} onChange={() => {}} />)
    expect(screen.getByRole('link', { name: 'Sign in with Steam' })).toHaveAttribute('href', SIGN_IN_URL)
  })

  it('shows the signed-in user with avatar and OpenDota link', () => {
    const { container } = render(<AccountMenu auth={SIGNED_IN} onChange={() => {}} />)
    expect(screen.getByRole('link', { name: 'Someone' })).toHaveAttribute(
      'href',
      'https://www.opendota.com/players/22202',
    )
    expect(container.querySelector('.account-avatar')).toHaveAttribute('src', 'https://avatars.example/a.jpg')
    expect(screen.queryByRole('link', { name: 'Sign in with Steam' })).not.toBeInTheDocument()
  })

  it('shows "OpenDota profile" when the user has no name', () => {
    const auth: AuthState = { signed_in: true, user: { ...SIGNED_IN.user!, name: null, avatar: null } }
    render(<AccountMenu auth={auth} onChange={() => {}} />)
    expect(screen.getByRole('link', { name: 'OpenDota profile' })).toBeInTheDocument()
  })

  it('signs out', async () => {
    const fetchMock = mockFetch(SIGNED_IN)
    const onChange = vi.fn()
    render(<AccountMenu auth={SIGNED_IN} onChange={onChange} />)
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(SIGNED_OUT))
    expect(fetchMock).toHaveBeenCalledWith('/api/auth/logout', expect.objectContaining({ method: 'POST' }))
  })

  it('reports a failed Steam sign-in once and cleans the URL', async () => {
    window.history.replaceState(null, '', '/?signin=failed#predictions')
    render(<AccountMenu auth={SIGNED_OUT} onChange={() => {}} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Steam sign-in failed, try again')
    await waitFor(() => expect(window.location.search).toBe(''))
    expect(window.location.hash).toBe('#predictions')
  })
})

describe('GuestNote', () => {
  it('says predictions stay in this browser and links the sign-in', () => {
    const { container } = render(<GuestNote />)
    expect(container).toHaveTextContent(
      'Predictions are saved in this browser only. Sign in with Steam to keep them on any device.',
    )
    expect(screen.getByRole('link', { name: 'Sign in with Steam' })).toHaveAttribute('href', SIGN_IN_URL)
  })
})
