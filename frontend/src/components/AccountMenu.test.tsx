import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AccountMenu, { SIGN_IN_URL } from './AccountMenu'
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

describe('AccountMenu', () => {
  beforeEach(() => window.history.replaceState(null, '', '/'))
  afterEach(() => vi.restoreAllMocks())

  it('offers the Steam sign-in when nobody is signed in', async () => {
    mockFetch(SIGNED_OUT)
    render(<AccountMenu />)
    const link = await screen.findByRole('link', { name: 'Sign in with Steam' })
    expect(link).toHaveAttribute('href', SIGN_IN_URL)
  })

  it('still offers the sign-in when /api/auth/me fails', async () => {
    mockFetch(null)
    render(<AccountMenu />)
    expect(await screen.findByRole('link', { name: 'Sign in with Steam' })).toBeInTheDocument()
  })

  it('shows the signed-in user with avatar and OpenDota link', async () => {
    mockFetch(SIGNED_IN)
    const { container } = render(<AccountMenu />)
    const name = await screen.findByRole('link', { name: 'Someone' })
    expect(name).toHaveAttribute('href', 'https://www.opendota.com/players/22202')
    expect(container.querySelector('.account-avatar')).toHaveAttribute('src', 'https://avatars.example/a.jpg')
    expect(screen.queryByRole('link', { name: 'Sign in with Steam' })).not.toBeInTheDocument()
  })

  it('shows "OpenDota profile" when the user has no name', async () => {
    mockFetch({ signed_in: true, user: { ...SIGNED_IN.user!, name: null, avatar: null } })
    render(<AccountMenu />)
    expect(await screen.findByRole('link', { name: 'OpenDota profile' })).toBeInTheDocument()
  })

  it('signs out', async () => {
    const fetchMock = mockFetch(SIGNED_IN)
    render(<AccountMenu />)
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }))
    expect(await screen.findByRole('link', { name: 'Sign in with Steam' })).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/api/auth/logout', expect.objectContaining({ method: 'POST' }))
  })

  it('reports a failed Steam sign-in once and cleans the URL', async () => {
    window.history.replaceState(null, '', '/?signin=failed#predictions')
    mockFetch(SIGNED_OUT)
    render(<AccountMenu />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Steam sign-in failed, try again')
    await waitFor(() => expect(window.location.search).toBe(''))
    expect(window.location.hash).toBe('#predictions')
  })
})
