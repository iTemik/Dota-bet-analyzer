import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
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
    expect(link.parentElement).toHaveTextContent(`Matches: ${message} Open Liquipedia to unblock`)
  })

  it('shows no unblock link for other errors', async () => {
    mockFetch({ code: 'FAILED_TO_FETCH_MATCHES', message: 'down', details: {} }, false, 503)
    render(<MatchesTables onSelect={vi.fn()} />)
    await screen.findByText('Matches: down')
    expect(screen.queryByRole('link', { name: 'Open Liquipedia to unblock' })).not.toBeInTheDocument()
  })
})
