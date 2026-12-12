import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Matches } from '../types'
import MatchesTables from './MatchesTables'
import { PAGE_SIZE } from '../series'

const mockFetch = (data: unknown, ok = true, status = 200) => {
  const fetchMock = vi.fn(() => Promise.resolve({ ok, status, json: () => Promise.resolve(data) }))
  globalThis.fetch = fetchMock as unknown as typeof fetch
  return fetchMock
}

const alpha = { name: 'Team Alpha', team_id: 11, logo_url: 'https://logo/alpha.png' }
const beta = { name: 'Beta Squad', team_id: null, logo_url: null }
const tbd = { name: 'TBD', team_id: null, logo_url: null }
const league = { name: 'EPC Season 3', url: 'https://liquipedia.net/dota2/EPC/3', icon: 'https://liquipedia.net/epc.png' }

const matches: Matches = {
  upcoming: [
    { start_time: 1_800_003_600, best_of: 3, team1: alpha, team2: beta, tournament: league },
    { start_time: 1_800_009_000, best_of: null, team1: tbd, team2: tbd, tournament: null },
  ],
  finished: [
    { start_time: 1_799_990_000, best_of: 3, team1: beta, team2: alpha, tournament: league, score1: 2, score2: 1 },
    { start_time: 1_799_980_000, best_of: null, team1: alpha, team2: beta, tournament: null, score1: 0, score2: 2 },
  ],
}

const table = (heading: string) => screen.getByRole('heading', { name: heading }).nextElementSibling as HTMLElement

describe('MatchesTables', () => {
  beforeEach(() => vi.restoreAllMocks())

  it('shows upcoming and finished series with tournament, Bo, icons and scores', async () => {
    const fetchMock = mockFetch(matches)
    render(<MatchesTables onSelect={vi.fn()} />)

    await screen.findByRole('heading', { name: 'Upcoming Matches' })
    expect(fetchMock).toHaveBeenCalledWith('/api/matches', undefined)

    const upcoming = within(table('Upcoming Matches')).getAllByRole('row').slice(1)
    expect(upcoming).toHaveLength(2)
    const cells = within(upcoming[0]).getAllByRole('cell').map((c) => c.textContent)
    expect(cells.slice(1)).toEqual(['', 'EPC Season 3', 'Bo3', '', 'Team Alpha', '', 'Beta Squad'])
    expect(cells[0]).toMatch(/^[A-Z][a-z]{2} \d+/)
    expect(within(upcoming[0]).getByRole('img', { name: 'Team Alpha logo' })).toHaveAttribute('src', alpha.logo_url)
    expect(within(upcoming[0]).queryByRole('img', { name: 'Beta Squad logo' })).not.toBeInTheDocument()
    expect(within(upcoming[0]).getByRole('img', { name: 'EPC Season 3 icon' })).toHaveAttribute('src', league.icon)
    expect(within(upcoming[0]).getByRole('link', { name: 'EPC Season 3' })).toHaveAttribute('href', league.url)
    // No tournament on Liquipedia
    expect(within(upcoming[1]).getAllByRole('cell')[2]).toHaveTextContent('-')

    const finished = within(table('Finished Matches')).getAllByRole('row').slice(1)
    expect(finished.map((r) => r.lastElementChild?.textContent)).toEqual(['2:1', '0:2'])
    expect(within(finished[0]).getByRole('link', { name: 'EPC Season 3' })).toBeInTheDocument()
    expect(within(finished[1]).getAllByRole('cell')[3]).toHaveTextContent('-')
    expect(screen.getByRole('link', { name: 'Liquipedia' })).toHaveAttribute(
      'href',
      'https://liquipedia.net/dota2/Liquipedia:Matches',
    )
  })

  it('calls onSelect with a clicked upcoming series, finished and TBD rows are not clickable', async () => {
    mockFetch(matches)
    const onSelect = vi.fn()
    render(<MatchesTables onSelect={onSelect} />)

    await userEvent.click(await screen.findByText('Bo3', { selector: '.match-row-clickable td' }))
    expect(onSelect).toHaveBeenCalledWith(matches.upcoming[0])

    // The tournament link opens Liquipedia without checking the teams
    await userEvent.click(within(table('Upcoming Matches')).getByRole('link', { name: 'EPC Season 3' }))
    await userEvent.click(within(table('Finished Matches')).getByText('2:1'))
    await userEvent.click(within(table('Upcoming Matches')).getAllByText('TBD')[0])
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(within(table('Upcoming Matches')).getAllByRole('row')[2]).not.toHaveClass('match-row-clickable')
  })

  it('shows 10 matches per page with Previous and Next buttons', async () => {
    const many = Array.from({ length: 23 }, (_, i) => ({
      start_time: 1_800_000_000 + i * 3600,
      best_of: 3,
      team1: { ...alpha, name: `Team ${i}` },
      team2: beta,
      tournament: null,
    }))
    mockFetch({ upcoming: many, finished: matches.finished })
    render(<MatchesTables onSelect={vi.fn()} />)

    const upcomingTable = await screen.findByRole('table', { name: 'Upcoming matches' })
    const names = () => within(upcomingTable).getAllByRole('row').slice(1).map((r) => r.children[5].textContent)
    expect(PAGE_SIZE).toBe(10)
    expect(names()).toHaveLength(10)
    expect(names()[0]).toBe('Team 0')
    expect(screen.getByText('Page 1 of 3')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled()

    await userEvent.click(screen.getByRole('button', { name: 'Next' }))
    await userEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(screen.getByText('Page 3 of 3')).toBeInTheDocument()
    expect(names()).toEqual(['Team 20', 'Team 21', 'Team 22'])
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()

    // The finished table has a single page, so no buttons of its own
    expect(screen.getAllByRole('button', { name: 'Next' })).toHaveLength(1)
  })

  it('shows only the finished series with finishedOnly', async () => {
    mockFetch(matches)
    render(<MatchesTables finishedOnly />)
    expect(within(await screen.findByRole('table', { name: 'Finished matches' })).getAllByRole('row')).toHaveLength(3)
    expect(screen.queryByRole('heading', { name: 'Upcoming Matches' })).not.toBeInTheDocument()
  })

  it('says when there are no matches', async () => {
    mockFetch({ upcoming: [], finished: [] })
    render(<MatchesTables onSelect={vi.fn()} />)

    expect(await screen.findByText('No upcoming matches.')).toBeInTheDocument()
    expect(screen.getByText('No finished matches.')).toBeInTheDocument()
  })

  it('shows the backend error', async () => {
    mockFetch({ message: 'Failed to fetch matches from Liquipedia' }, false, 503)
    render(<MatchesTables onSelect={vi.fn()} />)

    expect(await screen.findByText('Matches: Failed to fetch matches from Liquipedia')).toBeInTheDocument()
  })

  it('links to Liquipedia when it blocked the app', async () => {
    const message = 'Liquipedia has temporarily blocked this IP address for too many requests.'
    const details = { url: '/api/matches', unblock_url: 'https://liquipedia.net/dota2/Main_Page' }
    mockFetch({ status: 429, code: 'LIQUIPEDIA_BLOCKED', message, details }, false, 429)
    render(<MatchesTables onSelect={vi.fn()} />)

    const link = await screen.findByRole('link', { name: 'Open Liquipedia to unblock' })
    expect(link).toHaveAttribute('href', 'https://liquipedia.net/dota2/Main_Page')
    expect(link.parentElement).toHaveTextContent('Open Liquipedia to unblock, then press Refresh matches.')
    expect(screen.getByText(`Matches: ${message}`)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Refresh matches' })).toBeInTheDocument()
  })

  it('shows no unblock link for other errors', async () => {
    mockFetch({ code: 'FAILED_TO_FETCH_MATCHES', message: 'down', details: {} }, false, 503)
    render(<MatchesTables onSelect={vi.fn()} />)
    await screen.findByText('Matches: down')
    expect(screen.queryByRole('link', { name: 'Open Liquipedia to unblock' })).not.toBeInTheDocument()
  })

  describe('Refresh matches', () => {
    // Answers by URL: the list (first `first`, then `second`), the job run and the jobs list
    const mockRefresh = (jobStates: { state: string; last_error?: string }[], runStatus = 202) => {
      let listCalls = 0
      let jobCalls = 0
      const json = (data: unknown, status = 200) =>
        Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(data) })
      const fetchMock = vi.fn((url: string) => {
        if (url === '/api/matches') {
          listCalls++
          return json(listCalls === 1 ? matches : { upcoming: [], finished: [] })
        }
        if (url === '/api/jobs/matches/run') {
          return runStatus === 409
            ? json({ code: 'JOB_RUNNING', message: 'Job is already queued or running', details: {} }, 409)
            : json({ name: 'matches', state: 'queued' }, runStatus)
        }
        if (url === '/api/jobs') {
          const state = jobStates[Math.min(jobCalls++, jobStates.length - 1)]
          return json([{ name: 'teams', state: 'idle' }, { name: 'matches', last_error: null, ...state }])
        }
        return Promise.reject(new Error(`unexpected ${url}`))
      })
      globalThis.fetch = fetchMock as unknown as typeof fetch
      return fetchMock
    }

    afterEach(() => {
      vi.useRealTimers()
    })

    it('runs the matches job and reloads the list when it ends', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      const fetchMock = mockRefresh([{ state: 'running' }, { state: 'idle' }])
      render(<MatchesTables onSelect={vi.fn()} />)
      await screen.findByRole('heading', { name: 'Upcoming Matches' })

      fireEvent.click(screen.getByRole('button', { name: 'Refresh matches' }))
      expect(await screen.findByRole('button', { name: 'Refreshing matches...' })).toBeDisabled()
      await vi.advanceTimersByTimeAsync(4000)

      expect(await screen.findByText('No upcoming matches.')).toBeInTheDocument()
      expect(fetchMock).toHaveBeenCalledWith('/api/jobs/matches/run', { method: 'POST' })
      expect(screen.getByRole('button', { name: 'Refresh matches' })).toBeEnabled()
    })

    it('waits for a run that is already going', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      mockRefresh([{ state: 'idle' }], 409)
      render(<MatchesTables onSelect={vi.fn()} />)
      await screen.findByRole('heading', { name: 'Upcoming Matches' })

      fireEvent.click(screen.getByRole('button', { name: 'Refresh matches' }))
      await vi.advanceTimersByTimeAsync(2000)
      expect(await screen.findByText('No upcoming matches.')).toBeInTheDocument()
    })

    it('shows why the update failed and keeps the list', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      mockRefresh([{ state: 'failed', last_error: 'HTTP 503 from Liquipedia' }])
      render(<MatchesTables onSelect={vi.fn()} />)
      await screen.findByRole('heading', { name: 'Upcoming Matches' })

      fireEvent.click(screen.getByRole('button', { name: 'Refresh matches' }))
      await vi.advanceTimersByTimeAsync(2000)
      expect(await screen.findByText('HTTP 503 from Liquipedia')).toHaveClass('data-status-failed')
      expect(screen.getByRole('heading', { name: 'Upcoming Matches' })).toBeInTheDocument()
    })

    it('shows a failed refresh in the error box, not twice', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      const blocked = 'Liquipedia has temporarily blocked this IP address.'
      const json = (data: unknown, status = 200) =>
        Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(data) })
      globalThis.fetch = vi.fn((url: string) => {
        if (url === '/api/matches') {
          const details = { unblock_url: 'https://liquipedia.net/dota2/Main_Page' }
          return json({ code: 'LIQUIPEDIA_BLOCKED', message: blocked, details }, 429)
        }
        if (url === '/api/jobs/matches/run') return json({ name: 'matches', state: 'queued' }, 202)
        return json([{ name: 'matches', state: 'failed', last_error: 'Still blocked' }])
      }) as unknown as typeof fetch
      render(<MatchesTables onSelect={vi.fn()} />)
      await screen.findByText(`Matches: ${blocked}`)

      fireEvent.click(screen.getByRole('button', { name: 'Refresh matches' }))
      await vi.advanceTimersByTimeAsync(2000)
      expect(await screen.findByText('Matches: Still blocked')).toBeInTheDocument()
      expect(screen.queryByText(`Matches: ${blocked}`)).not.toBeInTheDocument()
      expect(screen.getAllByText(/Still blocked/)).toHaveLength(1)
      expect(screen.getByRole('link', { name: 'Open Liquipedia to unblock' })).toBeInTheDocument()
    })

    it('offers the button under an error too', async () => {
      mockFetch({ code: 'FAILED_TO_FETCH_MATCHES', message: 'down', details: {} }, false, 503)
      render(<MatchesTables onSelect={vi.fn()} />)
      await screen.findByText('Matches: down')
      expect(screen.getByRole('button', { name: 'Refresh matches' })).toBeInTheDocument()
    })
  })
})
