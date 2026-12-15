import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import App from './App'

// Helper to create proper mock responses with text() method for version endpoint
// Meta tab thresholds every /api/statistics request carries (defaults: nothing saved in the browser)
const META_QUERY = '&pro_min_pick_ban=40&ultra_min_win=55&ultra_min_picks=5&pub_top=30&pub_min_win=52&patch_settle_days=14'

const createMockResponse = (data: unknown, ok = true, status = 200) => ({
    ok,
    status,
    text: () => Promise.resolve(JSON.stringify(data)),
    json: () => Promise.resolve(data),
})

// Helper to create version endpoint mock response
const createVersionResponse = () => {
    const versionResponse = JSON.stringify({ backend: '0.4.DEV' })
    return Promise.resolve({
        ok: true,
        text: () => Promise.resolve(versionResponse),
        json: () => Promise.resolve({ backend: '0.4.DEV' }),
    })
}

// Mock fetch globally
globalThis.fetch = vi.fn()

type FetchMock = Mock<(url: string, init?: RequestInit) => Promise<unknown>>

/** The global fetch as the vi.fn mock the tests install. */
const fetchMock = (): FetchMock => globalThis.fetch as unknown as FetchMock

describe('App Component', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        // A comparison left in the hash by an earlier test would be checked again on render
        window.history.replaceState(null, '', window.location.pathname)
            // Setup default fetch mock that handles all routes
            ; fetchMock().mockImplementation((url: string) => {
                if (url === '/api/matches') return Promise.resolve(createMockResponse({ upcoming: [], finished: [] }))
                if (url === '/api/version') {
                    return Promise.resolve(createMockResponse({ backend: '0.4.DEV' }))
                }
                if (url === '/api/predictions') {
                    return Promise.resolve(createMockResponse([]))
                }
                if (url.startsWith('/api/predictions/')) {
                    return Promise.resolve(createMockResponse({ message: 'Prediction not found' }, false, 404))
                }
                if (url.startsWith('/api/heroes/meta?')) {
                    return Promise.resolve(createMockResponse({ message: 'No hero stats in tests' }, false, 503))
                }
                // Default response for other endpoints
                return Promise.resolve(createMockResponse({ teams: [] }))
            })
    })

    describe('Rendering', () => {
        it('should render the main heading', async () => {
            await act(async () => {
                render(<App />)
            })
            expect(screen.getByRole('heading', { name: /Dota 2 Bet Analyzer/i })).toBeInTheDocument()
        })

        it('should render the tagline with a troll face under it', async () => {
            await act(async () => {
                render(<App />)
            })
            const tagline = screen.getByText('stealing from bookmakers since 2022')
            expect(tagline.nextElementSibling).toBe(screen.getByTestId('troll-face'))
        })

        it('should render both versions in header with the same style', async () => {
            await act(async () => {
                render(<App />)
            })
            const frontend = screen.getByText(/Frontend: v\d+\.\d+/)
            const backend = screen.getByText(/Backend:/)
            expect(frontend).toHaveClass('app-version')
            expect(backend).toHaveClass('app-version')
        })

        it('should render team input fields', async () => {
            await act(async () => {
                render(<App />)
            })
            expect(screen.getByPlaceholderText(/Enter first team name/i)).toBeInTheDocument()
            expect(screen.getByPlaceholderText(/Enter second team name/i)).toBeInTheDocument()
        })

        it('should render check button', async () => {
            await act(async () => {
                render(<App />)
            })
            expect(screen.getByRole('button', { name: /Check Statistics/i })).toBeInTheDocument()
        })

        it('should have team1 input autofocused', async () => {
            await act(async () => {
                render(<App />)
            })
            const team1Input = screen.getByPlaceholderText(/Enter first team name/i) as HTMLInputElement
            // Wait for both autofocus and version fetch to complete
            await waitFor(() => {
                expect(document.activeElement).toBe(team1Input)
            }, { timeout: 1000 })
        })
    })

    describe('Input Validation', () => {
        it('should show error when submitting with empty teams', async () => {
            render(<App />)
            const button = screen.getByRole('button', { name: /Check Statistics/i })

            await userEvent.click(button)

            expect(screen.getByText(/Please enter both team names/i)).toBeInTheDocument()
        })

        it('should show error when only team1 is filled', async () => {
            render(<App />)
            const team1Input = screen.getByPlaceholderText(/Enter first team name/i)
            const button = screen.getByRole('button', { name: /Check Statistics/i })

            await userEvent.type(team1Input, 'Team A')
            await userEvent.click(button)

            expect(screen.getByText(/Please enter both team names/i)).toBeInTheDocument()
        })

        it('should show error when only team2 is filled', async () => {
            render(<App />)
            const team2Input = screen.getByPlaceholderText(/Enter second team name/i)
            const button = screen.getByRole('button', { name: /Check Statistics/i })

            await userEvent.type(team2Input, 'Team B')
            await userEvent.click(button)

            expect(screen.getByText(/Please enter both team names/i)).toBeInTheDocument()
        })

        it('should accept whitespace-only input as empty', async () => {
            render(<App />)
            const team1Input = screen.getByPlaceholderText(/Enter first team name/i)
            const team2Input = screen.getByPlaceholderText(/Enter second team name/i)
            const button = screen.getByRole('button', { name: /Check Statistics/i })

            await userEvent.type(team1Input, '   ')
            await userEvent.type(team2Input, '   ')
            await userEvent.click(button)

            expect(screen.getByText(/Please enter both team names/i)).toBeInTheDocument()
        })
    })

    describe('API Integration', () => {
        it('should call fetch with correct parameters', async () => {
            const mockFetch = vi.fn((url: string) => {
                if (url === '/api/matches') return Promise.resolve(createMockResponse({ upcoming: [], finished: [] }))
                if (url === '/api/version') {
                    return Promise.resolve(createMockResponse({ backend: '0.4.DEV' }))
                }
                return Promise.resolve(createMockResponse({ teams: [] }))
            }) as unknown as typeof fetch

            globalThis.fetch = mockFetch

            render(<App />)
            const team1Input = screen.getByPlaceholderText(/Enter first team name/i)
            const team2Input = screen.getByPlaceholderText(/Enter second team name/i)
            const button = screen.getByRole('button', { name: /Check Statistics/i })

            await userEvent.type(team1Input, 'Nigma Galaxy')
            await userEvent.type(team2Input, 'Aurora')
            await userEvent.click(button)

            await waitFor(() => {
                expect(mockFetch).toHaveBeenCalledWith(`/api/statistics?team=Nigma+Galaxy&team=Aurora&days=20${META_QUERY}`, undefined)
            })
        })

        it('sends the Meta tab thresholds saved in the browser', async () => {
            localStorage.setItem('metaParams', JSON.stringify({ pro_min_pick_ban: 20, pub_top: 10 }))
            const mockFetch = vi.fn((url: string) => {
                if (url === '/api/matches') return Promise.resolve(createMockResponse({ upcoming: [], finished: [] }))
                if (url === '/api/version') return Promise.resolve(createMockResponse({ backend: '0.4.DEV' }))
                return Promise.resolve(createMockResponse({ teams: [] }))
            }) as unknown as typeof fetch
            globalThis.fetch = mockFetch

            try {
                render(<App />)
                await userEvent.type(screen.getByPlaceholderText(/Enter first team name/i), 'A')
                await userEvent.type(screen.getByPlaceholderText(/Enter second team name/i), 'B')
                await userEvent.click(screen.getByRole('button', { name: /Check Statistics/i }))

                await waitFor(() => {
                    expect(mockFetch).toHaveBeenCalledWith(
                        '/api/statistics?team=A&team=B&days=20&pro_min_pick_ban=20&ultra_min_win=55&ultra_min_picks=5&pub_top=10&pub_min_win=52&patch_settle_days=14',
                        undefined,
                    )
                })
            } finally {
                localStorage.removeItem('metaParams')
            }
        })

        it('should display loading state during fetch', async () => {
            const mockFetch = vi.fn((url: string) =>
                new Promise((resolve) =>
                    setTimeout(
                        () => {
                            if (url === '/api/matches') return Promise.resolve(createMockResponse({ upcoming: [], finished: [] }))
                            if (url === '/api/version') {
                                resolve(createMockResponse({ backend: '0.4.DEV' }))
                            } else {
                                resolve(createMockResponse({ teams: [] }))
                            }
                        },
                        100
                    )
                )
            ) as unknown as typeof fetch

            globalThis.fetch = mockFetch

            render(<App />)
            const team1Input = screen.getByPlaceholderText(/Enter first team name/i)
            const team2Input = screen.getByPlaceholderText(/Enter second team name/i)
            const button = screen.getByRole('button', { name: /Check Statistics/i })

            await userEvent.type(team1Input, 'Team A')
            await userEvent.type(team2Input, 'Team B')
            await userEvent.click(button)

            expect(screen.getByRole('button', { name: /Loading/i })).toBeInTheDocument()
        })

        it('should handle HTTP errors', async () => {
            const mockFetch = vi.fn((url: string) => {
                if (url === '/api/matches') return Promise.resolve(createMockResponse({ upcoming: [], finished: [] }))
                if (url === '/api/version') {
                    return Promise.resolve(createMockResponse({ backend: '0.4.DEV' }))
                }
                return Promise.resolve(createMockResponse({}, false, 500))
            }) as unknown as typeof fetch

            globalThis.fetch = mockFetch

            render(<App />)
            const team1Input = screen.getByPlaceholderText(/Enter first team name/i)
            const team2Input = screen.getByPlaceholderText(/Enter second team name/i)
            const button = screen.getByRole('button', { name: /Check Statistics/i })

            await userEvent.type(team1Input, 'Team A')
            await userEvent.type(team2Input, 'Team B')
            await userEvent.click(button)

            await waitFor(() => {
                expect(screen.getByText(/HTTP error! status: 500/i)).toBeInTheDocument()
            })
        })

        it('shows the backend error message', async () => {
            const mockFetch = vi.fn((url: string) => {
                if (url === '/api/matches') return Promise.resolve(createMockResponse({ upcoming: [], finished: [] }))
                if (url === '/api/version') return createVersionResponse()
                if (url.startsWith('/api/statistics')) {
                    return Promise.resolve(
                        createMockResponse({ status: 404, code: 'TEAM_NOT_FOUND', message: 'Team not found' }, false, 404)
                    )
                }
                return Promise.resolve(createMockResponse([]))
            }) as unknown as typeof fetch

            globalThis.fetch = mockFetch

            render(<App />)
            await userEvent.type(screen.getByPlaceholderText(/Enter first team name/i), 'Team A')
            await userEvent.type(screen.getByPlaceholderText(/Enter second team name/i), 'Team B')
            await userEvent.click(screen.getByRole('button', { name: /Check Statistics/i }))

            expect(await screen.findByText('Team not found')).toBeInTheDocument()
        })

        it('should handle network errors', async () => {
            const mockFetch = vi.fn((url: string) => {
                if (url === '/api/matches') return Promise.resolve(createMockResponse({ upcoming: [], finished: [] }))
                if (url === '/api/version') {
                    return createVersionResponse()
                }
                return Promise.reject(new Error('Network error'))
            }) as unknown as typeof fetch

            globalThis.fetch = mockFetch

            render(<App />)
            const team1Input = screen.getByPlaceholderText(/Enter first team name/i)
            const team2Input = screen.getByPlaceholderText(/Enter second team name/i)
            const button = screen.getByRole('button', { name: /Check Statistics/i })

            await userEvent.type(team1Input, 'Team A')
            await userEvent.type(team2Input, 'Team B')
            await userEvent.click(button)

            await waitFor(() => {
                expect(screen.getByText(/Network error/i)).toBeInTheDocument()
            })
        })
    })

    describe('Results Display', () => {
        it('should display statistics when data is returned', async () => {
            const mockData = {
                teams: [
                    {
                        team: 'Nigma Galaxy',
                        tag: 'NGX',
                        team_id: 10000118,
                        rating: 2500,
                        delta: 25.5,
                        logo_url: 'https://example.com/logo1.png',
                        error_code: null,
                        message: null,
                        details: null,
                        players: [],
                        other_players: [],
                        task_id: null,
                    },
                    {
                        team: 'Aurora Gaming',
                        tag: 'Aurora',
                        team_id: 9467224,
                        rating: 2400,
                        delta: -10.3,
                        logo_url: 'https://example.com/logo2.png',
                        error_code: null,
                        message: null,
                        details: null,
                        players: [],
                        other_players: [],
                        task_id: null,
                    },
                ],
            }

            const mockFetch = vi.fn((url: string) => {
                if (url === '/api/matches') return Promise.resolve(createMockResponse({ upcoming: [], finished: [] }))
                if (url === '/api/version') {
                    return Promise.resolve(createMockResponse({ backend: '0.4.DEV' }))
                }
                return Promise.resolve(createMockResponse(mockData))
            }) as unknown as typeof fetch

            globalThis.fetch = mockFetch

            render(<App />)
            const team1Input = screen.getByPlaceholderText(/Enter first team name/i)
            const team2Input = screen.getByPlaceholderText(/Enter second team name/i)
            const button = screen.getByRole('button', { name: /Check Statistics/i })

            await userEvent.type(team1Input, 'Nigma Galaxy')
            await userEvent.type(team2Input, 'Aurora Gaming')
            await userEvent.click(button)

            await waitFor(() => {
                expect(screen.getByText(/Team Comparison/i)).toBeInTheDocument()
                expect(screen.getAllByText('Nigma Galaxy').length).toBeGreaterThan(0)
                expect(screen.getAllByText('Aurora Gaming').length).toBeGreaterThan(0)
            })
        })

        it('should display team tags', async () => {
            const mockData = {
                teams: [
                    {
                        team: 'Nigma Galaxy',
                        tag: 'NGX',
                        team_id: 10000118,
                        rating: 2500,
                        delta: 25.5,
                        error_code: null,
                        message: null,
                        details: null,
                        players: [],
                        other_players: [],
                        task_id: null,
                    },
                    {
                        team: 'Aurora Gaming',
                        tag: 'Aurora',
                        team_id: 9467224,
                        rating: 2400,
                        delta: -10.3,
                        error_code: null,
                        message: null,
                        details: null,
                        players: [],
                        other_players: [],
                        task_id: null,
                    },
                ],
            }

            const mockFetch = vi.fn((url: string) => {
                if (url === '/api/matches') return Promise.resolve(createMockResponse({ upcoming: [], finished: [] }))
                if (url === '/api/version') {
                    return Promise.resolve(createMockResponse({ backend: '0.4.DEV' }))
                }
                return Promise.resolve(createMockResponse(mockData))
            }) as unknown as typeof fetch

            globalThis.fetch = mockFetch

            render(<App />)
            const team1Input = screen.getByPlaceholderText(/Enter first team name/i)
            const team2Input = screen.getByPlaceholderText(/Enter second team name/i)
            const button = screen.getByRole('button', { name: /Check Statistics/i })

            await userEvent.type(team1Input, 'Nigma Galaxy')
            await userEvent.type(team2Input, 'Aurora Gaming')
            await userEvent.click(button)

            await waitFor(() => {
                expect(screen.getByText('NGX')).toBeInTheDocument()
                expect(screen.getByText('Aurora')).toBeInTheDocument()
            })
        })

        it('should display team IDs', async () => {
            const mockData = {
                teams: [
                    {
                        team: 'Nigma Galaxy',
                        tag: 'NGX',
                        team_id: 10000118,
                        rating: 2500,
                        delta: 25.5,
                        error_code: null,
                        message: null,
                        details: null,
                        players: [],
                        other_players: [],
                        task_id: null,
                    },
                    {
                        team: 'Aurora Gaming',
                        tag: 'Aurora',
                        team_id: 9467224,
                        rating: 2400,
                        delta: -10.3,
                        error_code: null,
                        message: null,
                        details: null,
                        players: [],
                        other_players: [],
                        task_id: null,
                    },
                ],
            }

            const mockFetch = vi.fn((url: string) => {
                if (url === '/api/matches') return Promise.resolve(createMockResponse({ upcoming: [], finished: [] }))
                if (url === '/api/version') {
                    return Promise.resolve(createMockResponse({ backend: '0.4.DEV' }))
                }
                return Promise.resolve(createMockResponse(mockData))
            }) as unknown as typeof fetch

            globalThis.fetch = mockFetch

            render(<App />)
            const team1Input = screen.getByPlaceholderText(/Enter first team name/i)
            const team2Input = screen.getByPlaceholderText(/Enter second team name/i)
            const button = screen.getByRole('button', { name: /Check Statistics/i })

            await userEvent.type(team1Input, 'Nigma Galaxy')
            await userEvent.type(team2Input, 'Aurora Gaming')
            await userEvent.click(button)

            await waitFor(() => {
                expect(screen.getByText('10000118')).toBeInTheDocument()
                expect(screen.getByText('9467224')).toBeInTheDocument()
            })
        })

        it('should display ratings', async () => {
            const mockData = {
                teams: [
                    {
                        team: 'Nigma Galaxy',
                        tag: 'NGX',
                        team_id: 10000118,
                        rating: 2500,
                        delta: 25.5,
                        error_code: null,
                        message: null,
                        details: null,
                        players: [],
                        other_players: [],
                        task_id: null,
                    },
                    {
                        team: 'Aurora Gaming',
                        tag: 'Aurora',
                        team_id: 9467224,
                        rating: 2400,
                        delta: -10.3,
                        error_code: null,
                        message: null,
                        details: null,
                        players: [],
                        other_players: [],
                        task_id: null,
                    },
                ],
            }

            const mockFetch = vi.fn((url: string) => {
                if (url === '/api/matches') return Promise.resolve(createMockResponse({ upcoming: [], finished: [] }))
                if (url === '/api/version') {
                    return Promise.resolve(createMockResponse({ backend: '0.4.DEV' }))
                }
                return Promise.resolve(createMockResponse(mockData))
            }) as unknown as typeof fetch

            globalThis.fetch = mockFetch

            render(<App />)
            const team1Input = screen.getByPlaceholderText(/Enter first team name/i)
            const team2Input = screen.getByPlaceholderText(/Enter second team name/i)
            const button = screen.getByRole('button', { name: /Check Statistics/i })

            await userEvent.type(team1Input, 'Nigma Galaxy')
            await userEvent.type(team2Input, 'Aurora Gaming')
            await userEvent.click(button)

            await waitFor(() => {
                expect(screen.getByText('2500')).toBeInTheDocument()
                expect(screen.getByText('2400')).toBeInTheDocument()
            })
        })
    })

    describe('Summary Data Display', () => {
        it('should display summary statistics when task completes', async () => {
            const mockStats = {
                teams: [
                    {
                        team: 'Team A',
                        tag: 'A',
                        team_id: 1,
                        rating: 2500,
                        delta: 25.5,
                        error_code: null,
                        message: null,
                        details: null,
                        players: [],
                        other_players: [],
                        task_id: 'task_123',
                    },
                    {
                        team: 'Team B',
                        tag: 'B',
                        team_id: 2,
                        rating: 2400,
                        delta: -10.3,
                        error_code: null,
                        message: null,
                        details: null,
                        players: [],
                        other_players: [],
                        task_id: 'task_456',
                    },
                ],
            }

            const mockSummary = {
                task_123: {
                    results: [],
                    summary: {
                        rating_matches: 28,
                        tournament_matches: 20,
                        other_matches: 6,
                        matches_avg: 9,
                        matches_median: 4,
                        win_percentage: null,
                    },
                    successful: 6,
                    total: 6,
                },
                task_456: {
                    results: [],
                    summary: {
                        rating_matches: 15,
                        tournament_matches: 10,
                        other_matches: 3,
                        matches_avg: 5.6,
                        matches_median: 4,
                        win_percentage: null,
                    },
                    successful: 6,
                    total: 6,
                },
            }

            const mockFetch = vi.fn((url: string) => {
                if (url === `/api/statistics?team=Team+A&team=Team+B&days=20${META_QUERY}`) {
                    return Promise.resolve({
                        ok: true,
                        json: () => Promise.resolve(mockStats),
                    })
                }
                if (url.includes('/api/results/')) {
                    const taskId = url.split('/').pop()
                    return Promise.resolve({
                        ok: true,
                        json: () => Promise.resolve(mockSummary[taskId as keyof typeof mockSummary]),
                    })
                }
                if (url === '/api/matches') return Promise.resolve(createMockResponse({ upcoming: [], finished: [] }))
                if (url === '/api/version') {
                    return Promise.resolve(createMockResponse({ backend: '0.4.DEV' }))
                }
                return Promise.reject(new Error('Unknown URL'))
            }) as unknown as typeof fetch

            globalThis.fetch = mockFetch

            render(<App />)
            const team1Input = screen.getByPlaceholderText(/Enter first team name/i)
            const team2Input = screen.getByPlaceholderText(/Enter second team name/i)
            const button = screen.getByRole('button', { name: /Check Statistics/i })

            await userEvent.type(team1Input, 'Team A')
            await userEvent.type(team2Input, 'Team B')
            await userEvent.click(button)

            // The component should display the initial stats
            await waitFor(() => {
                expect(screen.getAllByText('Team A').length).toBeGreaterThan(0)
            })
        })

        it('should display rating matches in summary table', async () => {
            const mockStats = {
                teams: [
                    {
                        team: 'Team A',
                        tag: 'A',
                        team_id: 1,
                        rating: 2500,
                        delta: 25.5,
                        error_code: null,
                        message: null,
                        details: null,
                        players: [],
                        other_players: [],
                        task_id: 'task_rating_1',
                    },
                    {
                        team: 'Team B',
                        tag: 'B',
                        team_id: 2,
                        rating: 2400,
                        delta: -10.3,
                        error_code: null,
                        message: null,
                        details: null,
                        players: [],
                        other_players: [],
                        task_id: 'task_rating_2',
                    },
                ],
            }

            const mockSummary = {
                task_rating_1: {
                    results: [],
                    summary: {
                        rating_matches: 28,
                        tournament_matches: 20,
                        other_matches: 6,
                        matches_avg: 9,
                        matches_median: 4,
                        win_percentage: 65.0,
                        rating_win_percentage: 62.5,
                        tournament_win_percentage: 71.25,
                        avg_rank: 3500,
                        bad_rank_players: 2,
                    },
                    successful: 6,
                    total: 6,
                },
                task_rating_2: {
                    results: [],
                    summary: {
                        rating_matches: 15,
                        tournament_matches: 10,
                        other_matches: 3,
                        matches_avg: 5.6,
                        matches_median: 4,
                        win_percentage: 55.0,
                        rating_win_percentage: 48.0,
                        tournament_win_percentage: null,
                        avg_rank: 4000,
                        bad_rank_players: 3,
                    },
                    successful: 6,
                    total: 6,
                },
            }

            const mockFetch = vi.fn((url: string) => {
                if (url === '/api/matches') return Promise.resolve(createMockResponse({ upcoming: [], finished: [] }))
                if (url === '/api/version') {
                    return createVersionResponse()
                }
                if (url.includes('/api/statistics')) {
                    return Promise.resolve({
                        ok: true,
                        json: () => Promise.resolve(mockStats),
                    })
                }
                if (url.includes('/api/stream-progress/')) {
                    const taskId = url.split('/').pop()
                    return Promise.resolve({
                        ok: true,
                        text: () => Promise.resolve(JSON.stringify({
                            step: 1,
                            message: 'Complete',
                            progress: 100,
                            data: mockSummary[taskId as keyof typeof mockSummary],
                            timestamp: Date.now()
                        })),
                    })
                }
                if (url.includes('/api/results/')) {
                    const taskId = url.split('/').pop()
                    return Promise.resolve({
                        ok: true,
                        json: () => Promise.resolve(mockSummary[taskId as keyof typeof mockSummary]),
                    })
                }
                return Promise.reject(new Error('Unknown URL'))
            }) as unknown as typeof fetch

            globalThis.fetch = mockFetch

            render(<App />)
            const team1Input = screen.getByPlaceholderText(/Enter first team name/i)
            const team2Input = screen.getByPlaceholderText(/Enter second team name/i)
            const button = screen.getByRole('button', { name: /Check Statistics/i })

            await userEvent.type(team1Input, 'Team A')
            await userEvent.type(team2Input, 'Team B')
            await userEvent.click(button)

            // Wait for statistics to be displayed
            await waitFor(() => {
                expect(screen.getAllByText('Team A').length).toBeGreaterThan(0)
            })

            // Wait for summary data to be polled and rating matches to appear
            await waitFor(() => {
                expect(screen.getByText('Rating Matches')).toBeInTheDocument()
                expect(screen.getByText('28')).toBeInTheDocument()
                expect(screen.getByText('15')).toBeInTheDocument()
            }, { timeout: 5000 })

            // Pub and lobby win rates are shown separately; a missing lobby rate shows '-'
            const pubRow = screen.getByText('Pub Win %').closest('tr') as HTMLElement
            expect(pubRow).toHaveTextContent('62.5%')
            expect(pubRow).toHaveTextContent('48.0%')
            const lobbyRow = screen.getByText('Lobby Win %').closest('tr') as HTMLElement
            expect(lobbyRow).toHaveTextContent('71.3%')
            expect(lobbyRow.querySelectorAll('td')[2]).toHaveTextContent('-')
        }, 10000)
    })

    describe('Keyboard Input', () => {
        it('should submit form when Enter key is pressed in team1 input', async () => {
            const mockFetch = vi.fn((url: string) => {
                if (url === '/api/matches') return Promise.resolve(createMockResponse({ upcoming: [], finished: [] }))
                if (url === '/api/version') {
                    return Promise.resolve(createMockResponse({ backend: '0.4.DEV' }))
                }
                return Promise.resolve(createMockResponse({ teams: [] }))
            }) as unknown as typeof fetch

            globalThis.fetch = mockFetch

            render(<App />)
            const team1Input = screen.getByPlaceholderText(/Enter first team name/i)
            const team2Input = screen.getByPlaceholderText(/Enter second team name/i)

            await userEvent.type(team1Input, 'Team A')
            await userEvent.type(team2Input, 'Team B')
            fireEvent.keyDown(team1Input, { key: 'Enter', code: 'Enter' })

            await waitFor(() => {
                expect(mockFetch).toHaveBeenCalled()
            })
        })

        it('should submit form when Enter key is pressed in team2 input', async () => {
            const mockFetch = vi.fn((url: string) => {
                if (url === '/api/matches') return Promise.resolve(createMockResponse({ upcoming: [], finished: [] }))
                if (url === '/api/version') {
                    return Promise.resolve(createMockResponse({ backend: '0.4.DEV' }))
                }
                return Promise.resolve(createMockResponse({ teams: [] }))
            }) as unknown as typeof fetch

            globalThis.fetch = mockFetch

            render(<App />)
            const team1Input = screen.getByPlaceholderText(/Enter first team name/i)
            const team2Input = screen.getByPlaceholderText(/Enter second team name/i)

            await userEvent.type(team1Input, 'Team A')
            await userEvent.type(team2Input, 'Team B')
            fireEvent.keyDown(team2Input, { key: 'Enter', code: 'Enter' })

            await waitFor(() => {
                expect(mockFetch).toHaveBeenCalled()
            })
        })
    })

    describe('Delta Display', () => {
        it('should format delta with one decimal place', async () => {
            const mockData = {
                teams: [
                    {
                        team: 'Team A',
                        tag: 'A',
                        team_id: 1,
                        rating: 2500,
                        delta: 25.567,
                        error_code: null,
                        message: null,
                        details: null,
                        players: [],
                        other_players: [],
                        task_id: null,
                    },
                    {
                        team: 'Team B',
                        tag: 'B',
                        team_id: 2,
                        rating: 2400,
                        delta: -10.234,
                        error_code: null,
                        message: null,
                        details: null,
                        players: [],
                        other_players: [],
                        task_id: null,
                    },
                ],
            }

            const mockFetch = vi.fn((url: string) => {
                if (url === '/api/matches') return Promise.resolve(createMockResponse({ upcoming: [], finished: [] }))
                if (url === '/api/version') {
                    return Promise.resolve(createMockResponse({ backend: '0.4.DEV' }))
                }
                return Promise.resolve(createMockResponse(mockData))
            }) as unknown as typeof fetch

            globalThis.fetch = mockFetch

            render(<App />)
            const team1Input = screen.getByPlaceholderText(/Enter first team name/i)
            const team2Input = screen.getByPlaceholderText(/Enter second team name/i)
            const button = screen.getByRole('button', { name: /Check Statistics/i })

            await userEvent.type(team1Input, 'Team A')
            await userEvent.type(team2Input, 'Team B')
            await userEvent.click(button)

            await waitFor(() => {
                // Verify in the table, not in the raw JSON
                const tableCells = screen.getAllByRole('cell')
                const deltas = tableCells.filter(cell => cell.textContent?.includes('25.6') || cell.textContent?.includes('-10.2'))
                expect(deltas.length).toBeGreaterThan(0)
            })
        })
    })

    describe('Color Highlighting', () => {
        it('should apply positive color for higher rating', async () => {
            const mockData = {
                teams: [
                    {
                        team: 'Team A',
                        tag: 'A',
                        team_id: 1,
                        rating: 2500,
                        delta: 25.5,
                        error_code: null,
                        message: null,
                        details: null,
                        players: [],
                        other_players: [],
                        task_id: null,
                    },
                    {
                        team: 'Team B',
                        tag: 'B',
                        team_id: 2,
                        rating: 2300,
                        delta: -10.3,
                        error_code: null,
                        message: null,
                        details: null,
                        players: [],
                        other_players: [],
                        task_id: null,
                    },
                ],
            }

            const mockFetch = vi.fn((url: string) => {
                if (url === '/api/matches') return Promise.resolve(createMockResponse({ upcoming: [], finished: [] }))
                if (url === '/api/version') {
                    return Promise.resolve(createMockResponse({ backend: '0.4.DEV' }))
                }
                return Promise.resolve(createMockResponse(mockData))
            }) as unknown as typeof fetch

            globalThis.fetch = mockFetch

            render(<App />)
            const team1Input = screen.getByPlaceholderText(/Enter first team name/i)
            const team2Input = screen.getByPlaceholderText(/Enter second team name/i)
            const button = screen.getByRole('button', { name: /Check Statistics/i })

            await userEvent.type(team1Input, 'Team A')
            await userEvent.type(team2Input, 'Team B')
            await userEvent.click(button)

            // Wait for the table to render with statistics
            await waitFor(() => {
                expect(screen.getAllByText('Team A').length).toBeGreaterThan(0)
            })

            // Now query for rating cells
            const ratingCells = screen.getAllByRole('cell')
            const teamARatingCell = ratingCells.find(cell =>
                cell.parentElement?.children[0]?.firstChild?.textContent === 'Rating' && // label text, without the info tooltip
                cell.textContent === '2500'
            )

            expect(teamARatingCell).toHaveClass('cell-pos') // higher rating

            const teamBRatingCell = ratingCells.find(cell =>
                cell.parentElement?.children[0]?.firstChild?.textContent === 'Rating' && // label text, without the info tooltip
                cell.textContent === '2300'
            )

            expect(teamBRatingCell).toHaveClass('cell-neg') // lower rating
        })
    })

    describe('Summary Statistics - Team Quality Metrics', () => {
        it('should display average player rank in summary table', async () => {
            const mockStats = {
                teams: [
                    {
                        team: 'Team A',
                        tag: 'A',
                        team_id: 1,
                        rating: 2500,
                        delta: 25.5,
                        error_code: null,
                        message: null,
                        details: null,
                        players: [],
                        other_players: [],
                        task_id: 'task_avg_rank_1',
                    },
                    {
                        team: 'Team B',
                        tag: 'B',
                        team_id: 2,
                        rating: 2400,
                        delta: -10.3,
                        error_code: null,
                        message: null,
                        details: null,
                        players: [],
                        other_players: [],
                        task_id: 'task_avg_rank_2',
                    },
                ],
            }

            const mockSummary = {
                task_avg_rank_1: {
                    results: [],
                    summary: {
                        rating_matches: 28,
                        tournament_matches: 20,
                        other_matches: 6,
                        matches_avg: 9,
                        matches_median: 4,
                        win_percentage: 75.5,
                        avg_rank: 3500,
                        bad_rank_players: 2,
                    },
                    successful: 6,
                    total: 6,
                },
                task_avg_rank_2: {
                    results: [],
                    summary: {
                        rating_matches: 15,
                        tournament_matches: 10,
                        other_matches: 3,
                        matches_avg: 5.6,
                        matches_median: 4,
                        win_percentage: 60.0,
                        avg_rank: 4000,
                        bad_rank_players: 3,
                    },
                    successful: 6,
                    total: 6,
                },
            }

            const mockFetch = vi.fn((url: string) => {
                if (url === '/api/matches') return Promise.resolve(createMockResponse({ upcoming: [], finished: [] }))
                if (url === '/api/version') {
                    return createVersionResponse()
                }
                if (url.includes('/api/statistics')) {
                    return Promise.resolve({
                        ok: true,
                        json: () => Promise.resolve(mockStats),
                    })
                }
                if (url.includes('/api/stream-progress/')) {
                    const taskId = url.split('/').pop()
                    return Promise.resolve({
                        ok: true,
                        text: () => Promise.resolve(JSON.stringify({
                            step: 1,
                            message: 'Complete',
                            progress: 100,
                            data: mockSummary[taskId as keyof typeof mockSummary],
                            timestamp: Date.now()
                        })),
                    })
                }
                if (url.includes('/api/results/')) {
                    const taskId = url.split('/').pop()
                    return Promise.resolve({
                        ok: true,
                        json: () => Promise.resolve(mockSummary[taskId as keyof typeof mockSummary]),
                    })
                }
                return Promise.reject(new Error('Unknown URL'))
            }) as unknown as typeof fetch

            globalThis.fetch = mockFetch

            render(<App />)
            const team1Input = screen.getByPlaceholderText(/Enter first team name/i)
            const team2Input = screen.getByPlaceholderText(/Enter second team name/i)
            const button = screen.getByRole('button', { name: /Check Statistics/i })

            await userEvent.type(team1Input, 'Team A')
            await userEvent.type(team2Input, 'Team B')
            await userEvent.click(button)

            // Wait for statistics to be displayed
            await waitFor(() => {
                expect(screen.getAllByText('Team A').length).toBeGreaterThan(0)
            })

            // Wait for summary data to be polled and the rows to be rendered
            await waitFor(() => {
                expect(screen.getByText('Average Player Rank')).toBeInTheDocument()
            }, { timeout: 5000 })
        }, 10000)

        it('should display low rank players count in summary table', async () => {
            const mockStats = {
                teams: [
                    {
                        team: 'Team C',
                        tag: 'C',
                        team_id: 3,
                        rating: 2600,
                        delta: 35.5,
                        error_code: null,
                        message: null,
                        details: null,
                        players: [],
                        other_players: [],
                        task_id: 'task_bad_rank_1',
                    },
                    {
                        team: 'Team D',
                        tag: 'D',
                        team_id: 4,
                        rating: 2300,
                        delta: -20.3,
                        error_code: null,
                        message: null,
                        details: null,
                        players: [],
                        other_players: [],
                        task_id: 'task_bad_rank_2',
                    },
                ],
            }

            const mockSummary = {
                task_bad_rank_1: {
                    results: [],
                    summary: {
                        rating_matches: 32,
                        tournament_matches: 22,
                        other_matches: 7,
                        matches_avg: 10.5,
                        matches_median: 5,
                        win_percentage: 72.0,
                        avg_rank: 3200,
                        bad_rank_players: 1,
                    },
                    successful: 6,
                    total: 6,
                },
                task_bad_rank_2: {
                    results: [],
                    summary: {
                        rating_matches: 18,
                        tournament_matches: 12,
                        other_matches: 4,
                        matches_avg: 6.2,
                        matches_median: 4,
                        win_percentage: 55.5,
                        avg_rank: 4200,
                        bad_rank_players: 4,
                    },
                    successful: 6,
                    total: 6,
                },
            }

            const mockFetch = vi.fn((url: string) => {
                if (url.includes('/api/statistics')) {
                    return Promise.resolve({
                        ok: true,
                        json: () => Promise.resolve(mockStats),
                    })
                }
                if (url.includes('/api/stream-progress/')) {
                    const taskId = url.split('/').pop()
                    return Promise.resolve({
                        ok: true,
                        text: () => Promise.resolve(JSON.stringify({
                            step: 1,
                            message: 'Complete',
                            progress: 100,
                            data: mockSummary[taskId as keyof typeof mockSummary],
                            timestamp: Date.now()
                        })),
                    })
                }
                if (url.includes('/api/results/')) {
                    const taskId = url.split('/').pop()
                    return Promise.resolve({
                        ok: true,
                        json: () => Promise.resolve(mockSummary[taskId as keyof typeof mockSummary]),
                    })
                }
                if (url === '/api/matches') return Promise.resolve(createMockResponse({ upcoming: [], finished: [] }))
                if (url === '/api/version') {
                    return Promise.resolve(createMockResponse({ backend: '0.4.DEV' }))
                }
                return Promise.reject(new Error('Unknown URL'))
            }) as unknown as typeof fetch

            globalThis.fetch = mockFetch

            render(<App />)
            const team1Input = screen.getByPlaceholderText(/Enter first team name/i)
            const team2Input = screen.getByPlaceholderText(/Enter second team name/i)
            const button = screen.getByRole('button', { name: /Check Statistics/i })

            await userEvent.type(team1Input, 'Team C')
            await userEvent.type(team2Input, 'Team D')
            await userEvent.click(button)

            // Wait for statistics to be displayed
            await waitFor(() => {
                expect(screen.getAllByText('Team C').length).toBeGreaterThan(0)
            })

            // Wait for summary data to be polled and the rows to be rendered
            await waitFor(() => {
                expect(screen.getByText('Low Rank Players')).toBeInTheDocument()
            }, { timeout: 5000 })
        }, 10000)
    })

    describe('Tabs', () => {
        beforeEach(() => {
            window.location.hash = ''
        })

        it('starts on Compare and switches to Predictions through the URL hash', async () => {
            render(<App />)
            expect(screen.getByRole('link', { name: 'Compare' })).toHaveAttribute('aria-current', 'page')
            expect(screen.getByPlaceholderText(/Enter first team name/i)).toBeVisible()

            await userEvent.click(screen.getByRole('link', { name: 'Predictions' }))

            await waitFor(() => expect(screen.getByRole('link', { name: 'Predictions' })).toHaveAttribute('aria-current', 'page'))
            expect(window.location.hash).toBe('#predictions')
            expect(await screen.findByText(/No predictions yet/i)).toBeVisible()
            expect(screen.getByPlaceholderText(/Enter first team name/i)).not.toBeVisible()
            // Finished matches (only) under the predictions list; the hidden Compare tab's tables are not visible
            expect(await screen.findByRole('heading', { name: 'Finished Matches' })).toBeVisible()
            expect(screen.queryByRole('heading', { name: 'Upcoming Matches' })).not.toBeInTheDocument()
        })

        it('shows the Data status line under the tabs on every tab', async () => {
            const defaultFetch = fetchMock().getMockImplementation()
            ; fetchMock().mockImplementation((url: string, init?: RequestInit) =>
                url === '/api/jobs/stream'
                    ? Promise.resolve(createMockResponse({ jobs: [], budget: { used: 12, limit: 1800 } }))
                    : defaultFetch(url, init)
            )
            render(<App />)
            const line = await screen.findByRole('region', { name: 'Data status' })
            expect(line.previousElementSibling).toHaveClass('tab-row')
            expect(screen.getByText('OpenDota today: 12 / 1800')).toBeVisible()

            await userEvent.click(screen.getByRole('link', { name: 'Predictions' }))
            await waitFor(() => expect(window.location.hash).toBe('#predictions'))
            expect(screen.getByText('Data up to date')).toBeVisible()
        })

        it('shows the Meta tab after Predictions', () => {
            render(<App />)
            const tabs = within(screen.getByRole('navigation')).getAllByRole('link')
            expect(tabs.map((t) => t.textContent)).toEqual(['Compare', 'Predictions', 'Meta', 'Score weights'])
        })

        it('opens the Score weights editor on its own tab', async () => {
            render(<App />)
            await userEvent.click(screen.getByRole('link', { name: 'Score weights' }))
            await waitFor(() => expect(window.location.hash).toBe('#weights'))
            expect(screen.getByRole('heading', { name: 'Score weights' })).toBeVisible()
            expect(screen.getByText('Experimental')).toBeVisible()
            expect(screen.getByText('Calibration of the weights is in progress: the score and win chance may change.', { exact: false })).toBeVisible()
            expect(screen.getByRole('combobox', { name: 'Rating change: Weight' })).toBeVisible()
            expect(screen.getByPlaceholderText(/Enter first team name/i)).not.toBeVisible()
        })

        it('switches to the Meta tab and loads the meta heroes', async () => {
            render(<App />)
            await userEvent.click(screen.getByRole('link', { name: 'Meta' }))
            await waitFor(() => expect(screen.getByRole('link', { name: 'Meta' })).toHaveAttribute('aria-current', 'page'))
            expect(window.location.hash).toBe('#meta')
            await waitFor(() =>
                expect(globalThis.fetch).toHaveBeenCalledWith(expect.stringMatching(/^\/api\/heroes\/meta\?/), undefined),
            )
            expect(screen.getByRole('form', { name: 'Meta settings' })).toBeVisible()
            expect(await screen.findByText('Meta: No hero stats in tests')).toBeVisible()
            expect(screen.getByPlaceholderText(/Enter first team name/i)).not.toBeVisible()
        })

        it('names the Meta tab after the latest patch once the meta is loaded', async () => {
            const baseFetch = globalThis.fetch
            globalThis.fetch = vi.fn((url: string, init?: RequestInit) =>
                url.startsWith('/api/heroes/meta')
                    ? Promise.resolve(
                          createMockResponse({ fetched_at: 1, patch: '7.41', params: {}, pro_matches: 0, pub_matches: 0, heroes: [] }),
                      )
                    : baseFetch(url, init),
            ) as unknown as typeof fetch
            render(<App />)
            await userEvent.click(screen.getByRole('link', { name: 'Meta' }))

            expect(await screen.findByRole('link', { name: 'Meta 7.41' })).toHaveAttribute('aria-current', 'page')
        })

        it('opens the Predictions tab from a prediction link in the hash', async () => {
            window.location.hash = '#predictions/3'
            render(<App />)
            expect(screen.getByRole('link', { name: 'Predictions' })).toHaveAttribute('aria-current', 'page')
            await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith('/api/predictions/3', undefined))
            expect(screen.getByRole('link', { name: '← All predictions' })).toHaveAttribute('href', '#predictions')
            // the review screen also has the Finished Matches table below it
            expect(await screen.findByRole('heading', { name: 'Finished Matches' })).toBeVisible()
        })

        it('keeps the typed teams when switching tabs and back', async () => {
            render(<App />)
            await userEvent.type(screen.getByPlaceholderText(/Enter first team name/i), 'Team A')
            await userEvent.click(screen.getByRole('link', { name: 'Predictions' }))
            await userEvent.click(screen.getByRole('link', { name: 'Compare' }))
            await waitFor(() => expect(screen.getByPlaceholderText(/Enter first team name/i)).toBeVisible())
            expect(screen.getByPlaceholderText(/Enter first team name/i)).toHaveValue('Team A')
        })
    })

    describe('Backend Version', () => {
        it('retries the version request while the backend is starting', async () => {
            let versionCalls = 0
            // The first request fails on purpose, so silence the expected log and check it instead
            const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
            globalThis.fetch = vi.fn((url: string) => {
                if (url === '/api/matches') return Promise.resolve(createMockResponse({ upcoming: [], finished: [] }))
                if (url === '/api/version') {
                    versionCalls += 1
                    if (versionCalls === 1) return Promise.reject(new Error('backend not started yet'))
                    return Promise.resolve(createMockResponse({ backend: '0.11.DEV' }))
                }
                return Promise.resolve(createMockResponse({ teams: [] }))
            }) as unknown as typeof fetch

            render(<App />)
            expect(screen.getByText(/Backend: loading/)).toBeInTheDocument()
            await waitFor(() => expect(screen.getByText(/Backend: v0\.11\.DEV/)).toBeInTheDocument(), { timeout: 5000 })
            expect(versionCalls).toBe(2)
            expect(consoleError).toHaveBeenCalledWith('Failed to fetch backend version:', expect.any(Error))
            consoleError.mockRestore()
        }, 10000)
    })

    describe('Progress Messages', () => {
        it('keeps the rate-limit wait message when the progress stream times out', async () => {
            const waitLine = { step: 1, message: 'OpenDota rate limit reached, retrying account 7 in 20s', progress: 10, data: {}, timestamp: 1 }
            const timeoutLine = { step: -1, message: 'Task timed out - no progress updates for 30s', progress: -1, data: { error: true, timeout: true } }
            globalThis.fetch = vi.fn((url: string) => {
                if (url === '/api/matches') return Promise.resolve(createMockResponse({ upcoming: [], finished: [] }))
                if (url === '/api/version') {
                    return Promise.resolve(createMockResponse({ backend: '0.4.DEV' }))
                }
                if (url.includes('/api/stream-progress/')) {
                    return Promise.resolve({
                        ok: true,
                        text: () => Promise.resolve(`${JSON.stringify(waitLine)}\n${JSON.stringify(timeoutLine)}\n`),
                    })
                }
                return Promise.resolve(
                    createMockResponse({ teams: [{ team: 'Team A', team_id: 1, task_id: 'task_1', players: [], other_players: [] }] })
                )
            }) as unknown as typeof fetch

            render(<App />)
            await userEvent.type(screen.getByPlaceholderText(/Enter first team name/i), 'Team A')
            await userEvent.type(screen.getByPlaceholderText(/Enter second team name/i), 'Team B')
            await userEvent.click(screen.getByRole('button', { name: /Check Statistics/i }))

            await waitFor(() => {
                expect(screen.getByText(/OpenDota rate limit reached, retrying account 7 in 20s/)).toBeInTheDocument()
            }, { timeout: 5000 })
            expect(screen.queryByText(/Task timed out/)).not.toBeInTheDocument()
        }, 10000)

        it('shows the error and stops polling when the progress request fails', async () => {
            let progressCalls = 0
            globalThis.fetch = vi.fn((url: string) => {
                if (url === '/api/matches') return Promise.resolve(createMockResponse({ upcoming: [], finished: [] }))
                if (url === '/api/version') {
                    return Promise.resolve(createMockResponse({ backend: '0.4.DEV' }))
                }
                if (url.includes('/api/stream-progress/')) {
                    // Other tests may leave their polling running, so only count this test's task
                    if (url.endsWith('/task_err')) progressCalls += 1
                    return Promise.resolve({ ok: false, status: 500, text: () => Promise.resolve('') })
                }
                return Promise.resolve(
                    createMockResponse({ teams: [{ team: 'Team A', team_id: 1, task_id: 'task_err', players: [], other_players: [] }] })
                )
            }) as unknown as typeof fetch

            render(<App />)
            await userEvent.type(screen.getByPlaceholderText(/Enter first team name/i), 'Team A')
            await userEvent.type(screen.getByPlaceholderText(/Enter second team name/i), 'Team B')
            await userEvent.click(screen.getByRole('button', { name: /Check Statistics/i }))

            await waitFor(() => {
                expect(screen.getByText(/Failed to fetch progress for task task_err: HTTP 500/)).toBeInTheDocument()
            }, { timeout: 5000 })
            expect(screen.getByRole('button', { name: /Check Statistics/i })).not.toBeDisabled()
            await new Promise(resolve => setTimeout(resolve, 3500))
            expect(progressCalls).toBe(1)
        }, 15000)
        it('shows a failed task error right away and stops following its progress', async () => {
            let progressCalls = 0
            const failedLine = { step: -1, message: 'Task error: OpenDota unavailable', progress: -1, data: { error: true } }
            globalThis.fetch = vi.fn((url: string) => {
                if (url === '/api/matches') return Promise.resolve(createMockResponse({ upcoming: [], finished: [] }))
                if (url === '/api/version') {
                    return Promise.resolve(createMockResponse({ backend: '0.4.DEV' }))
                }
                if (url.includes('/api/stream-progress/')) {
                    if (url.endsWith('/task_failed')) progressCalls += 1
                    return Promise.resolve(new Response(`${JSON.stringify(failedLine)}\n`))
                }
                return Promise.resolve(
                    createMockResponse({ teams: [{ team: 'Team A', team_id: 1, task_id: 'task_failed', players: [], other_players: [] }] })
                )
            }) as unknown as typeof fetch

            render(<App />)
            await userEvent.type(screen.getByPlaceholderText(/Enter first team name/i), 'Team A')
            await userEvent.type(screen.getByPlaceholderText(/Enter second team name/i), 'Team B')
            await userEvent.click(screen.getByRole('button', { name: /Check Statistics/i }))

            await waitFor(() => {
                expect(screen.getByText(/Task error: OpenDota unavailable/)).toBeInTheDocument()
            })
            expect(screen.getByRole('button', { name: /Check Statistics/i })).not.toBeDisabled()
            await new Promise(resolve => setTimeout(resolve, 1500))
            expect(progressCalls).toBe(1)
        }, 10000)

        it('closes the open progress stream when the page is closed', async () => {
            let streamSignal: AbortSignal | undefined
            globalThis.fetch = vi.fn((url: string, init?: RequestInit) => {
                if (url === '/api/matches') return Promise.resolve(createMockResponse({ upcoming: [], finished: [] }))
                if (url === '/api/version') {
                    return Promise.resolve(createMockResponse({ backend: '0.4.DEV' }))
                }
                if (url.includes('/api/stream-progress/')) {
                    streamSignal = init?.signal ?? undefined
                    // A stream that stays open until it is aborted
                    return Promise.resolve(new Response(new ReadableStream()))
                }
                return Promise.resolve(
                    createMockResponse({ teams: [{ team: 'Team A', team_id: 1, task_id: 'task_open', players: [], other_players: [] }] })
                )
            }) as unknown as typeof fetch

            const { unmount } = render(<App />)
            await userEvent.type(screen.getByPlaceholderText(/Enter first team name/i), 'Team A')
            await userEvent.type(screen.getByPlaceholderText(/Enter second team name/i), 'Team B')
            await userEvent.click(screen.getByRole('button', { name: /Check Statistics/i }))

            await waitFor(() => expect(streamSignal).toBeDefined())
            expect(streamSignal?.aborted).toBe(false)
            unmount()
            expect(streamSignal?.aborted).toBe(true)
        }, 10000)
    })

    describe('Polling Management', () => {
        it('should clear previous results when checking new statistics', async () => {
            const mockData1 = {
                teams: [
                    {
                        team: 'Team A',
                        tag: 'A',
                        team_id: 1,
                        rating: 2500,
                        delta: 25.5,
                        error_code: null,
                        message: null,
                        details: null,
                        players: [],
                        other_players: [],
                        task_id: null,
                    },
                    {
                        team: 'Team B',
                        tag: 'B',
                        team_id: 2,
                        rating: 2400,
                        delta: -10.3,
                        error_code: null,
                        message: null,
                        details: null,
                        players: [],
                        other_players: [],
                        task_id: null,
                    },
                ],
            }

            const mockData2 = {
                teams: [
                    {
                        team: 'Team C',
                        tag: 'C',
                        team_id: 3,
                        rating: 2600,
                        delta: 35.5,
                        error_code: null,
                        message: null,
                        details: null,
                        players: [],
                        other_players: [],
                        task_id: null,
                    },
                    {
                        team: 'Team D',
                        tag: 'D',
                        team_id: 4,
                        rating: 2300,
                        delta: -20.3,
                        error_code: null,
                        message: null,
                        details: null,
                        players: [],
                        other_players: [],
                        task_id: null,
                    },
                ],
            }

            let callCount = 0
            const mockFetch = vi.fn((url: string) => {
                if (url === '/api/matches') return Promise.resolve(createMockResponse({ upcoming: [], finished: [] }))
                if (url === '/api/version') {
                    const versionResponse = JSON.stringify({ backend: '0.4.DEV' })
                    return Promise.resolve({
                        ok: true,
                        text: () => Promise.resolve(versionResponse),
                        json: () => Promise.resolve({ backend: '0.4.DEV' }),
                    })
                }

                if (url === '/api/jobs/stream') return Promise.resolve({ ok: false, status: 503 })
                if (url === '/api/auth/me') return Promise.resolve(createMockResponse({ signed_in: false, user: null }))

                callCount++
                // First call returns Team A vs B, second call returns Team C vs D
                const data = callCount === 1 ? mockData1 : mockData2
                return Promise.resolve({
                    ok: true,
                    json: () => Promise.resolve(data),
                })
            }) as unknown as typeof fetch

            globalThis.fetch = mockFetch

            render(<App />)
            const team1Input = screen.getByPlaceholderText(/Enter first team name/i)
            const team2Input = screen.getByPlaceholderText(/Enter second team name/i)
            const button = screen.getByRole('button', { name: /Check Statistics/i })

            // First search
            await userEvent.type(team1Input, 'Team A')
            await userEvent.type(team2Input, 'Team B')
            await userEvent.click(button)

            await waitFor(() => {
                expect(screen.getAllByText('Team A').length).toBeGreaterThan(0)
            }, { timeout: 5000 })

            // Clear inputs and do second search
            await userEvent.clear(team1Input)
            await userEvent.clear(team2Input)
            await userEvent.type(team1Input, 'Team C')
            await userEvent.type(team2Input, 'Team D')
            await userEvent.click(button)

            // Previous results should be cleared, new results should be displayed
            await waitFor(() => {
                expect(screen.getAllByText('Team C').length).toBeGreaterThan(0)
                expect(screen.queryByText('Team A')).not.toBeInTheDocument()
            }, { timeout: 5000 })
        }, 10000)

        it('should stop polling if a new search starts while polling', async () => {
            const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval')

            const mockData = {
                teams: [
                    {
                        team: 'Team A',
                        tag: 'A',
                        team_id: 1,
                        rating: 2500,
                        delta: 25.5,
                        error_code: null,
                        message: null,
                        details: null,
                        players: [],
                        other_players: [],
                        task_id: 'task_123', // Has task ID to trigger polling
                    },
                    {
                        team: 'Team B',
                        tag: 'B',
                        team_id: 2,
                        rating: 2400,
                        delta: -10.3,
                        error_code: null,
                        message: null,
                        details: null,
                        players: [],
                        other_players: [],
                        task_id: null,
                    },
                ],
            }

            const mockFetch = vi.fn((url: string) => {
                if (url === '/api/matches') return Promise.resolve(createMockResponse({ upcoming: [], finished: [] }))
                if (url === '/api/version') {
                    return Promise.resolve(createMockResponse({ backend: '0.4.DEV' }))
                }
                return Promise.resolve(createMockResponse(mockData))
            }) as unknown as typeof fetch

            globalThis.fetch = mockFetch

            render(<App />)
            const team1Input = screen.getByPlaceholderText(/Enter first team name/i)
            const team2Input = screen.getByPlaceholderText(/Enter second team name/i)
            const button = screen.getByRole('button', { name: /Check Statistics/i })

            // First search with task ID
            await userEvent.type(team1Input, 'Team A')
            await userEvent.type(team2Input, 'Team B')
            await userEvent.click(button)

            await waitFor(() => {
                expect(screen.getAllByText('Team A').length).toBeGreaterThan(0)
            })

            // Second search should clear previous polling
            await userEvent.clear(team1Input)
            await userEvent.clear(team2Input)
            await userEvent.type(team1Input, 'Team C')
            await userEvent.type(team2Input, 'Team D')
            await userEvent.click(button)

            // clearInterval should have been called to stop the previous polling
            await waitFor(() => {
                expect(clearIntervalSpy).toHaveBeenCalled()
            })

            clearIntervalSpy.mockRestore()
        })
    })

    describe('Players and Tournaments Rows', () => {
        const baseTeam = {
            error_code: null,
            rating: 2500,
            delta: 0,
            tag: 'T',
            task_id: null,
            other_players: [],
        }

        const renderComparison = async (teams: unknown[]) => {
            globalThis.fetch = vi.fn((url: string) => {
                if (url === '/api/matches') return Promise.resolve(createMockResponse({ upcoming: [], finished: [] }))
                if (url === '/api/version') {
                    return Promise.resolve(createMockResponse({ backend: '0.4.DEV' }))
                }
                return Promise.resolve(createMockResponse({ teams }))
            }) as unknown as typeof fetch

            render(<App />)
            await userEvent.type(screen.getByPlaceholderText(/Enter first team name/i), 'Team A')
            await userEvent.type(screen.getByPlaceholderText(/Enter second team name/i), 'Team B')
            await userEvent.click(screen.getByRole('button', { name: /Check Statistics/i }))
            await waitFor(() => expect(screen.getByText(/Team Comparison/i)).toBeInTheDocument())
        }

        const rowOf = (label: string | RegExp) => screen.getByText(label).closest('tr') as HTMLElement
        // Text of each player line in an insights cell
        const playerLines = (cell: Element) =>
            Array.from(cell.querySelectorAll('.roster > div:not(.roster-source)')).map((line) => line.textContent)

        it('shows the roster state in the comparison and core players and stand-ins in the insights', async () => {
            await renderComparison([
                {
                    ...baseTeam,
                    team: 'Team A',
                    team_id: 1,
                    players: [
                        { id: 11, name: 'Rain', games: 10, is_core: true },
                        { id: 13, name: 'Half', games: 8, is_core: true },
                        { id: 14, name: '#1150772339', games: 10, is_core: true },
                    ],
                    other_players: [
                        { id: 12, name: 'NewGuy', games: 3, is_core: false },
                        { id: 15, name: 'Backup', games: 2, is_core: false },
                        { id: 16, name: 'Benched', games: 0, is_core: false },
                    ],
                    roster_source: 'recent_matches',
                    roster_games: 10,
                    roster_state: 'standins',
                    roster_last_match_time: 1792244896,
                    latest_match_time: 1792244896,
                    latest_match_standins: 2,
                    standins_count: 2,
                    league_form: { days: 20, matches: 10, wins: 7, losses: 3, win_percentage: 70, last_match_time: 1792244896 },
                },
                {
                    ...baseTeam,
                    team: 'Team B',
                    team_id: 2,
                    players: [
                        { id: 21, name: 'Kiseki', games: 30, is_core: true },
                        { id: 22, name: 'Fresh', games: 30, is_core: true },
                    ],
                    other_players: [{ id: 23, name: 'Sub', games: 2, is_core: false }],
                    roster_source: 'recent_matches',
                    roster_games: 30,
                    roster_state: 'new_team',
                    roster_last_match_time: 1792244896,
                    latest_match_time: 1792244896,
                    latest_match_standins: 0,
                    standins_count: 1,
                    league_form: { days: 20, matches: 4, wins: 1, losses: 3, win_percentage: 25, last_match_time: 1792244896 },
                },
            ])

            // Comparison: roster state, worse state in the negative color
            const stateCells = rowOf('Roster Changes').querySelectorAll('td')
            expect(stateCells[1]).toHaveTextContent('Stand-ins (2 stand-ins)')
            expect(stateCells[2]).toHaveTextContent('New team (1 stand-in)')
            expect(stateCells[1].className).not.toEqual(stateCells[2].className)

            const cells = (label: string) => rowOf(label).querySelectorAll('td')
            // Core players: games per player, "of N" only when a player missed games; no rank before the task results
            expect(playerLines(cells('Core Players')[1])).toEqual([
                'Rain · games: 10',
                'Half · games: 8 of 10',
                'ID 1150772339 · games: 10',
            ])
            expect(playerLines(cells('Core Players')[2])).toEqual(['Kiseki · games: 30', 'Fresh · games: 30'])
            // A player without a name is shown as an account ID
            const accountId = cells('Core Players')[1].querySelector('.account-id') as HTMLElement
            expect(accountId).toHaveTextContent('ID 1150772339')
            expect(accountId).toHaveAttribute('title', 'No player name on OpenDota; this is the account ID')

            // Stand-ins: everyone outside the core, in the same format as the core players
            expect(playerLines(cells('Stand-ins')[1])).toEqual(['NewGuy · games: 3 of 10', 'Backup · games: 2 of 10'])
            expect(playerLines(cells('Stand-ins')[2])).toEqual(['Sub · games: 2 of 30'])

            // Last match: players outside the core are mentioned only when there were any
            expect(cells('Last Tournament Match with core players')[1]).toHaveTextContent('2 players outside the core')
            expect(cells('Last Tournament Match with core players')[2]).not.toHaveTextContent('outside the core')
            expect(cells('Stand-ins')[1]).not.toHaveTextContent('Benched')

            // Other players: on the team in OpenDota but no league games in the window
            expect(playerLines(cells('Other Players')[1])).toEqual(['Benched'])
            expect(cells('Other Players')[2]).toHaveTextContent('None')

            const recordRow = rowOf('Tournament matches, last 20 days')
            expect(recordRow).toHaveTextContent('7-3 (70.0%)')
            expect(recordRow).toHaveTextContent('1-3 (25.0%)')
            expect(screen.getByText('Last Match')).toBeInTheDocument()
        })

        it('shows each player\'s rank from the task results once they arrive', async () => {
            const teams = [
                {
                    ...baseTeam,
                    team: 'Team A',
                    team_id: 1,
                    task_id: 'task_insights_rank_1',
                    players: [
                        { id: 11, name: 'Rain', games: 10, is_core: true },
                        { id: 12, name: 'Ghost', games: 10, is_core: true },
                        { id: 13, name: 'Failed', games: 9, is_core: true },
                    ],
                    other_players: [
                        { id: 14, name: 'NewGuy', games: 3, is_core: false },
                        { id: 15, name: 'Backup', games: 2, is_core: false },
                    ],
                    roster_source: 'recent_matches',
                    roster_games: 10,
                    roster_state: 'standins',
                    standins_count: 2,
                },
                { ...baseTeam, team: 'Team B', team_id: 2, players: [], roster_source: 'pro_players', standins_count: 0 },
            ]
            const result = {
                // Ghost is not on the leaderboard; the fetch failed for Failed, so there is no rank for him
                results: [
                    { account_id: 11, match_count: 40, rank: 245 },
                    { account_id: 12, match_count: 12, rank: null },
                    { account_id: 13, error: 'boom' },
                    { account_id: 14, rank: 310 },
                ],
                successful: 2,
                total: 3,
                summary: { avg_rank: 245, bad_rank_players: 0 },
            }
            globalThis.fetch = vi.fn((url: string) => {
                if (url === '/api/version') return Promise.resolve(createMockResponse({ backend: '0.4.DEV' }))
                if (url.includes('/api/stream-progress/')) {
                    return Promise.resolve({
                        ok: true,
                        text: () =>
                            Promise.resolve(
                                JSON.stringify({ step: 1, message: 'Complete', progress: 100, data: { successful: 2, total: 3 } }),
                            ),
                    })
                }
                if (url.includes('/api/results/')) return Promise.resolve(createMockResponse(result))
                return Promise.resolve(createMockResponse({ teams }))
            }) as unknown as typeof fetch

            render(<App />)
            await userEvent.type(screen.getByPlaceholderText(/Enter first team name/i), 'Team A')
            await userEvent.type(screen.getByPlaceholderText(/Enter second team name/i), 'Team B')
            await userEvent.click(screen.getByRole('button', { name: /Check Statistics/i }))

            const cells = (label: string) => rowOf(label).querySelectorAll('td')
            await waitFor(() =>
                expect(playerLines(cells('Core Players')[1])).toEqual([
                    'Rain · games: 10 · rank: 245',
                    'Ghost · games: 10 · rank: -',
                    'Failed · games: 9 of 10',
                ]),
            )
            // Stand-ins get their rank from the task too; the task has no rank for Backup, so only games are shown
            expect(playerLines(cells('Stand-ins')[1])).toEqual(['NewGuy · games: 3 of 10 · rank: 310', 'Backup · games: 2 of 10'])
        })

        it('shows the Log prediction panel under the tables, enabled once both summaries arrive', async () => {
            const teams = [
                { ...baseTeam, team: 'Team A', team_id: 1, task_id: 'task_panel_1', players: [] },
                { ...baseTeam, team: 'Team B', team_id: 2, task_id: 'task_panel_2', players: [] },
            ]
            const result = { results: [], successful: 0, total: 0, summary: { avg_rank: 100, bad_rank_players: 0 } }
            globalThis.fetch = vi.fn((url: string) => {
                if (url === '/api/version') return Promise.resolve(createMockResponse({ backend: '0.4.DEV' }))
                if (url.includes('/api/stream-progress/')) {
                    return Promise.resolve({
                        ok: true,
                        text: () =>
                            Promise.resolve(
                                JSON.stringify({ step: 1, message: 'Complete', progress: 100, data: { successful: 0, total: 0 } }),
                            ),
                    })
                }
                if (url.includes('/api/results/')) return Promise.resolve(createMockResponse(result))
                return Promise.resolve(createMockResponse({ teams }))
            }) as unknown as typeof fetch

            render(<App />)
            await userEvent.type(screen.getByPlaceholderText(/Enter first team name/i), 'Team A')
            await userEvent.type(screen.getByPlaceholderText(/Enter second team name/i), 'Team B')
            await userEvent.click(screen.getByRole('button', { name: /Check Statistics/i }))

            expect(await screen.findByRole('heading', { name: 'Log prediction' })).toBeInTheDocument()
            await waitFor(() => expect(screen.getByRole('button', { name: 'Save prediction' })).toBeEnabled())
            expect(screen.getByText('Coefficient Team A')).toBeInTheDocument()
            expect(screen.queryByText(/Player statistics are not loaded/)).not.toBeInTheDocument()
        })

        it('enables the Log prediction panel without player statistics', async () => {
            await renderComparison([
                { ...baseTeam, team: 'Team A', team_id: 1, players: [] },
                { ...baseTeam, team: 'Team B', team_id: 2, players: [] },
            ])
            expect(screen.getByText(/Player statistics are not loaded/)).toBeInTheDocument()
            expect(screen.getByRole('button', { name: 'Save prediction' })).toBeEnabled()
        })

        it('shows a stable roster without stand-ins', async () => {
            await renderComparison([
                {
                    ...baseTeam,
                    team: 'Team A',
                    team_id: 1,
                    players: [{ id: 11, name: 'Rain', games: 4 }],
                    roster_source: 'recent_matches',
                    roster_games: 4,
                    roster_state: 'stable',
                    standins_count: 0,
                },
                { ...baseTeam, team: 'Team B', team_id: 2, players: [], roster_source: 'pro_players', standins_count: 0 },
            ])

            const stateCells = rowOf('Roster Changes').querySelectorAll('td')
            expect(stateCells[1]).toHaveTextContent('Stable')
            expect(stateCells[2]).toHaveTextContent('-')
        })

        it('marks the players as unconfirmed when there was no recent tournament match', async () => {
            await renderComparison([
                {
                    ...baseTeam,
                    team: 'Team A',
                    team_id: 1,
                    players: [{ id: 11, name: 'OldMember' }],
                    roster_source: 'pro_players',
                    standins_count: 0,
                    league_form: { days: 20, matches: 0, wins: 0, losses: 0, win_percentage: null, last_match_time: null },
                },
                { ...baseTeam, team: 'Team B', team_id: 2, players: [], roster_source: 'pro_players', standins_count: 0 },
            ])

            expect(screen.getByText('OldMember')).toBeInTheDocument()
            expect(screen.getByText('unconfirmed: no recent tournament match')).toBeInTheDocument()

            // Roster state is unknown for unconfirmed players and there is no tournament record, so both rows are hidden
            expect(screen.queryByText('Roster Changes')).not.toBeInTheDocument()
            expect(screen.queryByText('Tournament matches, last 20 days')).not.toBeInTheDocument()
        })
    })

    describe('Matches', () => {
        it('fills both inputs and checks statistics when an upcoming match is clicked', async () => {
            const matches = {
                upcoming: [{
                    start_time: 1_800_000_000,
                    best_of: 3,
                    team1: { name: 'Aurora', team_id: 9467224, logo_url: null },
                    team2: { name: 'New Squad', team_id: null, logo_url: null },
                }],
                finished: [],
            }
            const mockFetch = vi.fn((url: string) => {
                if (url === '/api/version') return Promise.resolve(createMockResponse({ backend: '0.4.DEV' }))
                if (url === '/api/matches') return Promise.resolve(createMockResponse(matches))
                return Promise.resolve(createMockResponse({ teams: [] }))
            }) as unknown as typeof fetch
            globalThis.fetch = mockFetch
            window.scrollTo = vi.fn() as typeof window.scrollTo

            render(<App />)
            await userEvent.click(await screen.findByText('New Squad'))

            await waitFor(() => {
                expect(mockFetch).toHaveBeenCalledWith(`/api/statistics?team_id=9467224&team=New+Squad&days=20${META_QUERY}`, undefined)
            })
            expect(screen.getByPlaceholderText(/Enter first team name/i)).toHaveValue('Aurora')
            expect(screen.getByPlaceholderText(/Enter second team name/i)).toHaveValue('New Squad')

        })
    })

    describe('Browser history', () => {
        const statisticsCalls = () =>
            fetchMock().mock.calls.map(([url]) => url).filter((url) => url.startsWith('/api/statistics'))
        const comparisonShown = () => screen.queryByRole('heading', { name: 'Team Comparison' })

        /** Type both teams and press Check Statistics. */
        const check = async (team1: string, team2: string) => {
            const [input1, input2] = [/Enter first team name/i, /Enter second team name/i].map((p) => screen.getByPlaceholderText(p))
            await userEvent.clear(input1)
            await userEvent.type(input1, team1)
            await userEvent.clear(input2)
            await userEvent.type(input2, team2)
            await userEvent.click(screen.getByRole('button', { name: /Check Statistics/i }))
        }

        it('adds a history entry per comparison and keeps the teams in the hash', async () => {
            render(<App />)
            const before = window.history.length
            await check('Team A', 'Team B')

            expect(window.location.hash).toBe('#compare?team1=Team+A&team2=Team+B')
            expect(window.history.length).toBe(before + 1)
            expect(await screen.findByRole('heading', { name: 'Team Comparison' })).toBeVisible()
            expect(screen.getByRole('link', { name: 'Compare' })).toHaveAttribute('href', '#compare?team1=Team+A&team2=Team+B')
        })

        it('does not add history entries while typing', async () => {
            render(<App />)
            const before = window.history.length
            await userEvent.type(screen.getByPlaceholderText(/Enter first team name/i), 'Team A')
            expect(window.history.length).toBe(before)
            expect(window.location.hash).toBe('')
        })

        it('clears the comparison on Back to the empty Compare tab', async () => {
            render(<App />)
            await check('Team A', 'Team B')
            expect(await screen.findByRole('heading', { name: 'Team Comparison' })).toBeVisible()

            act(() => window.history.back())

            await waitFor(() => expect(comparisonShown()).not.toBeInTheDocument())
            expect(screen.getByPlaceholderText(/Enter first team name/i)).toHaveValue('')
            expect(screen.getByPlaceholderText(/Enter second team name/i)).toHaveValue('')
            expect(screen.getByRole('link', { name: 'Compare' })).toHaveAttribute('href', '#compare')
        })

        it('checks the previous comparison again on Back', async () => {
            render(<App />)
            await check('Team A', 'Team B')
            await check('Team C', 'Team D')
            await waitFor(() => expect(window.location.hash).toBe('#compare?team1=Team+C&team2=Team+D'))
            fetchMock().mockClear()

            act(() => window.history.back())

            await waitFor(() =>
                expect(statisticsCalls()).toEqual([`/api/statistics?team=Team+A&team=Team+B&days=20${META_QUERY}`]),
            )
            expect(screen.getByPlaceholderText(/Enter first team name/i)).toHaveValue('Team A')
            expect(screen.getByPlaceholderText(/Enter second team name/i)).toHaveValue('Team B')
        })

        it('checks the comparison in the hash on load, by team id when one is given', async () => {
            window.location.hash = '#compare?team1=Aurora&team1_id=9467224&team2=New+Squad'
            render(<App />)

            await waitFor(() =>
                expect(statisticsCalls()).toEqual([`/api/statistics?team_id=9467224&team=New+Squad&days=20${META_QUERY}`]),
            )
            expect(screen.getByPlaceholderText(/Enter first team name/i)).toHaveValue('Aurora')
            expect(screen.getByPlaceholderText(/Enter second team name/i)).toHaveValue('New Squad')
        })

        it('keeps the comparison without checking again when coming Back from another tab', async () => {
            render(<App />)
            await check('Team A', 'Team B')
            expect(await screen.findByRole('heading', { name: 'Team Comparison' })).toBeVisible()
            await userEvent.click(screen.getByRole('link', { name: 'Meta' }))
            await waitFor(() => expect(window.location.hash).toBe('#meta'))
            fetchMock().mockClear()

            act(() => window.history.back())

            await waitFor(() => expect(screen.getByRole('link', { name: 'Compare' })).toHaveAttribute('aria-current', 'page'))
            expect(comparisonShown()).toBeVisible()
            expect(statisticsCalls()).toEqual([])
        })
    })
})
