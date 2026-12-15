import { useEffect, useRef, useState } from 'react'
import './App.css'
import AccountMenu from './components/AccountMenu'
import GuestNote from './components/GuestNote'
import ComparisonTable from './components/ComparisonTable'
import Bar from './components/Bar'
import Collapsible from './components/Collapsible'
import DataStatus from './components/DataStatus'
import MatchesTables from './components/MatchesTables'
import MetaTab from './components/MetaTab'
import InsightsTable, { type PlayerRanks } from './components/InsightsTable'
import PredictionDetail from './components/PredictionDetail'
import PredictionList from './components/PredictionList'
import PredictionPanel, { type BookmakerLine } from './components/PredictionPanel'
import ScorePanel from './components/ScorePanel'
import ScoreWeightsEditor from './components/ScoreWeightsEditor'
import TeamAutocomplete from './components/TeamAutocomplete'
import { requestJson } from './api'
import { useAuth } from './auth'
import { loadMetaParams } from './meta'
import { computeScore, type ScoreInput } from './score'
import { SCORE_RULES, useScoreSettings } from './scoreRules'
import { type ProgressData, ProgressStreamError, followProgress } from './progress'
import type { Match, MatchesSummary, Statistics, StatisticsResult, TeamData } from './types'
import { useTeamInput } from './useTeamInput'
import { type ComparePair, compareHash, compareKey, parseCompareHash } from './urlState'
import { VERSION } from './version'
import trollFace from './assets/trollface.png'

// Roster and match history window, sent to /api/statistics as `days` (same default as the backend)
const STATS_DAYS = 20

// Page tabs, kept in the URL hash so a refresh stays on the tab ("#predictions/12" is the Predictions tab too,
// "#compare?team1=..." the Compare tab with a comparison, see urlState.ts)
type Tab = 'compare' | 'meta' | 'predictions' | 'weights'
const TABS: { id: Tab; label: string }[] = [
  { id: 'compare', label: 'Compare' },
  { id: 'predictions', label: 'Predictions' },
  { id: 'meta', label: 'Meta' },
  { id: 'weights', label: 'Score weights' },
]
const tabFromHash = (hash: string): Tab =>
  hash.startsWith('#predictions') ? 'predictions' : hash === '#meta' ? 'meta' : hash === '#weights' ? 'weights' : 'compare'
// Prediction opened on the Predictions tab ("#predictions/12"), null for the list
const predictionIdFromHash = (hash: string): number | null => {
  const id = /^#predictions\/(\d+)$/.exec(hash)?.[1]
  return id ? Number(id) : null
}

/**
 * Team roster (account lists) is collected indirectly:
 *    - Frontend calls: GET /api/statistics?team=Alliance&team=OG
 *    - Backend fetches team data from OpenDota API (compute_statistics() -> _create_team_stats() -> resolve_roster())
 *    - Player accounts are the players with the most tournament games in the window (stale team list as fallback)
 *    - This is a background task (players_statistics_task).
 *    - It's needed to follow progress /api/stream-progress/{task_id} and get results at /api/results/{task_id}
 */
const nowSeconds = (): number => Date.now() / 1000

function App() {
  const team1 = useTeamInput()
  const team2 = useTeamInput()
  const [statistics, setStatistics] = useState<Statistics | null>(null)
  const [line, setLine] = useState<BookmakerLine | null>(null) // the Log prediction panel's odds and series
  const [scoreSettings, setScoreSettings] = useScoreSettings() // Team Score weights, shared with the score panel
  const [shownAt, setShownAt] = useState(0) // when the statistics arrived: the score's Last Match rule is judged then
  const [summaryData, setSummaryData] = useState<Record<string, StatisticsResult> | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [metaPatch, setMetaPatch] = useState<string | null>(null) // latest patch from the Meta tab, in its tab name
  const [progress, setProgress] = useState<ProgressData | null>(null)
  const [backendVersion, setBackendVersion] = useState<string | null>(null)
  const [hash, setHash] = useState(() => window.location.hash)
  const [auth, setAuth] = useAuth() // optional Steam sign-in; signed out, predictions belong to this browser only
  const tab = tabFromHash(hash)
  const predictionId = predictionIdFromHash(hash)
  const pollAbortRef = useRef<AbortController | null>(null)
  const currentSearchIdRef = useRef<number>(0)
  const shownKeyRef = useRef('') // compareKey of the comparison on screen ('' for none)
  const [compareLink, setCompareLink] = useState('#compare') // Compare tab link: back to the comparison on screen

  useEffect(() => {
    // The backend may still be starting (it syncs pro players on startup), so retry for a while
    const VERSION_RETRIES = 15
    const VERSION_RETRY_DELAY = 2000
    let cancelled = false
    let retryTimer: ReturnType<typeof setTimeout> | null = null

    const fetchBackendVersion = async (attempt: number) => {
      try {
        const response = await fetch('/api/version')
        const text = await response.text()
        if (response.ok) {
          const data = JSON.parse(text)
          if (!cancelled) setBackendVersion(data.backend || data.backend_version || 'unknown')
          return
        }
        console.error('Backend version response not ok:', response.status)
      } catch (err) {
        console.error('Failed to fetch backend version:', err)
      }
      if (cancelled) return
      if (attempt < VERSION_RETRIES) {
        retryTimer = setTimeout(() => fetchBackendVersion(attempt + 1), VERSION_RETRY_DELAY)
      } else {
        setBackendVersion('unavailable')
      }
    }

    fetchBackendVersion(1)
    return () => {
      cancelled = true
      if (retryTimer) clearTimeout(retryTimer)
    }
  }, [])

  // Close open progress streams when the page goes away
  useEffect(() => () => pollAbortRef.current?.abort(), [])

  const stopPolling = () => {
    pollAbortRef.current?.abort()
    pollAbortRef.current = null
  }

  // Stop polling and show the error
  const failPolling = (message: string) => {
    setError(message)
    setLoading(false)
    stopPolling()
  }

  // Empty inputs and no results (Back to a Compare tab with no comparison)
  const clearComparison = () => {
    currentSearchIdRef.current += 1
    stopPolling()
    shownKeyRef.current = ''
    setCompareLink('#compare')
    team1.fill({ name: '', team_id: null })
    team2.fill({ name: '', team_id: null })
    setLoading(false)
    setError(null)
    setStatistics(null)
    setSummaryData(null)
    setProgress(null)
  }

  // A clicked upcoming match: fill both inputs, check them and scroll up to the results
  const checkMatch = (match: Match) => {
    if (loading) return
    handleCheck([match.team1, match.team2])
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  // `pair` fills the inputs and is checked as given (their state updates later); `push` adds a browser history entry
  const handleCheck = async (pair?: ComparePair, push = true) => {
    if (!pair && (!team1.value.trim() || !team2.value.trim())) {
      setError('Please enter both team names')
      return
    }
    const checked: ComparePair = pair ?? [team1.current(), team2.current()]
    const params = [team1.fill(checked[0]), team2.fill(checked[1])]

    // One history entry per comparison, so Back returns to the previous one (or to the empty Compare tab)
    const newHash = compareHash(checked)
    shownKeyRef.current = newHash
    setCompareLink(newHash)
    if (push && compareKey(window.location.hash) !== newHash) {
      window.history.pushState(null, '', newHash) // fires no hashchange, so the hash state is set here
      setHash(newHash)
    }

    // Increment search ID to mark this as a new search
    currentSearchIdRef.current += 1
    const thisSearchId = currentSearchIdRef.current

    stopPolling()

    setLoading(true)
    setError(null)
    setStatistics(null)
    setSummaryData(null)
    setProgress(null)

    try {
      const [param1, param2] = params
      const query = new URLSearchParams()
      query.append(...param1)
      query.append(...param2)
      query.append('days', String(STATS_DAYS))
      // The Meta tab thresholds decide which heroes count as meta for the team meta state
      for (const [key, value] of Object.entries(loadMetaParams())) query.append(key, String(value))

      // Throws with the backend's message ("Team not found"...) on an error status
      const data = await requestJson<Statistics>(`/api/statistics?${query.toString()}`)

      // Reset summary data when new statistics are loaded
      // This ensures old data doesn't persist between searches
      setSummaryData(null)
      setStatistics(data)
      setShownAt(nowSeconds())

      // Check if any team has a task_id (ongoing background task)
      const taskIds = data.teams.map((team) => team.task_id).filter((taskId): taskId is string => Boolean(taskId))

      if (taskIds.length > 0) {
        // Poll progress for all tasks
        await pollTasksProgress(taskIds, thisSearchId)
      } else {
        setLoading(false)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'An error occurred')
      setStatistics(null)
      setSummaryData(null)
      setLoading(false)
    }
  }

  const pollTasksProgress = async (taskIds: (string | undefined)[], searchId: number) => {
    const MAX_POLLING_TIME = 5 * 60 * 1000 // 5 minutes in milliseconds
    const controller = new AbortController()
    pollAbortRef.current = controller
    const pollTimeout = setTimeout(
      () => failPolling('Polling timeout: Task took longer than 5 minutes'),
      MAX_POLLING_TIME
    )
    controller.signal.addEventListener('abort', () => clearTimeout(pollTimeout))

    const isCurrentSearch = () => currentSearchIdRef.current === searchId
    const onProgress = (progressData: ProgressData) => {
      // Stop if a new search has started
      if (!isCurrentSearch()) controller.abort()
      else setProgress(progressData)
    }

    const ids = taskIds.filter((taskId): taskId is string => Boolean(taskId))
    let summaries: Record<string, StatisticsResult>
    try {
      // Follow all task streams at once; each line updates the progress bar as it arrives
      const finals = await Promise.all(ids.map(taskId => followProgress(taskId, controller.signal, onProgress)))
      summaries = Object.fromEntries(ids.map((taskId, i) => [taskId, finals[i].data as StatisticsResult]))
    } catch (err) {
      if (controller.signal.aborted) return
      if (err instanceof ProgressStreamError) {
        failPolling(err.message)
      } else {
        console.error('Error polling progress:', err)
        failPolling(`Polling error: ${err instanceof Error ? err.message : String(err)}`)
      }
      return
    }
    if (!isCurrentSearch()) return

    // All tasks are complete, fetch detailed results
    setLoading(false)
    stopPolling()

    // Fetch detailed results for each completed task
    try {
      const detailedResults: Record<string, StatisticsResult> = {}

      for (const taskId of taskIds) {
        if (!taskId) continue

        try {
          detailedResults[taskId] = await requestJson<StatisticsResult>(`/api/results/${taskId}`)
        } catch (err) {
          console.warn(`Failed to fetch results for task ${taskId}: ${err instanceof Error ? err.message : err}`)
          detailedResults[taskId] = summaries[taskId]
        }
      }

      setSummaryData(detailedResults)
    } catch (err) {
      console.error('Error fetching detailed results:', err)
      // Fall back to summary data if results fetch fails
      setSummaryData(summaries)
    }
  }

  // Back, Forward, a refresh or a shared link: show the comparison in the hash, or clear it for a bare "#compare"
  const syncCompareFromHash = (newHash: string) => {
    if (tabFromHash(newHash) !== 'compare') return
    const key = compareKey(newHash)
    if (key === shownKeyRef.current) return
    const pair = parseCompareHash(newHash)
    if (pair) {
      handleCheck(pair, false)
    } else {
      clearComparison()
    }
  }
  const syncRef = useRef(syncCompareFromHash)
  useEffect(() => {
    syncRef.current = syncCompareFromHash // the listener below calls the latest render's version
  })

  useEffect(() => {
    const onHashChange = () => {
      setHash(window.location.hash)
      syncRef.current(window.location.hash)
    }
    syncRef.current(window.location.hash)
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  // Leaderboard rank per account, from the team's task results (only the players the task fetched)
  const getPlayerRanks = (team: TeamData | undefined): PlayerRanks => {
    const results = (team?.task_id && summaryData?.[team.task_id]?.results) || []
    return new Map(results.filter((r) => 'rank' in r).map((r) => [r.account_id, r.rank ?? null]))
  }

  const getSummaryForTeam = (taskId: string | null | undefined): MatchesSummary | null =>
    (taskId && summaryData?.[taskId]?.summary) || null

  const teams = [statistics?.teams?.[0], statistics?.teams?.[1]]
  const summaries = teams.map((team) => getSummaryForTeam(team?.task_id))
  const results = teams.map((team) => (team?.task_id ? summaryData?.[team.task_id] : undefined))
  const metas = results.map((r) => r?.meta)
  // Same score as the Team Score panel, for the comparison table header and the prediction form
  const score = statistics
    ? computeScore(
        {
          teams: [0, 1].map((i) => ({ team: teams[i], summary: summaries[i], meta: metas[i] })) as ScoreInput['teams'],
          now: shownAt,
        },
        SCORE_RULES,
        scoreSettings,
      ).score
    : 0

  return (
    <div className="container">
      <div className="app-header">
        <div className="app-title">
          <h1>Dota 2 Bet Analyzer</h1>
          <div className="app-tagline">stealing from bookmakers since 2022</div>
          <img className="app-tagline-troll" src={trollFace} alt="" data-testid="troll-face" />
        </div>
        <div className="app-versions">
          <AccountMenu auth={auth} onChange={setAuth} />
          <span className="app-version">Frontend: v{VERSION}</span>
          <span className="app-version">Backend: {backendVersion ? `v${backendVersion}` : 'loading...'}</span>
        </div>
      </div>

      {/* Tabs under the header */}
      <div className="tab-row">
        <nav className="tab-bar">
          {TABS.map((t) => (
            <a
              key={t.id}
              href={t.id === 'compare' ? compareLink : `#${t.id}`}
              className={`tab ${tab === t.id ? 'active' : ''}`}
              aria-current={tab === t.id ? 'page' : undefined}
            >
              {t.id === 'meta' && metaPatch ? `Meta ${metaPatch}` : t.label}
            </a>
          ))}
        </nav>
      </div>
      <DataStatus />

      {tab === 'meta' && (
        <div className="tab-panel">
          <MetaTab onPatch={setMetaPatch} />
        </div>
      )}

      {tab === 'weights' && (
        <div className="tab-panel">
          <h2>Score weights</h2>
          <p className="prediction-hint">
            <span className="simulation-badge">Experimental</span> Calibration of the weights is in progress: the score and win chance may change.
          </p>
          <p className="prediction-hint">
            Weights of the Team Score rules. Changes apply at once on Compare and Predictions and are kept in the browser.
          </p>
          <ScoreWeightsEditor settings={scoreSettings} onChange={setScoreSettings} />
        </div>
      )}

      {/* Mounted only while open, so the list is loaded again after logging a new prediction */}
      {tab === 'predictions' && (
        <div className="tab-panel">
          {auth && !auth.signed_in && <GuestNote />}
          {predictionId ? <PredictionDetail key={predictionId} predictionId={predictionId} /> : <PredictionList />}
          {/* Finished matches under the list and under a prediction's review screen */}
          <MatchesTables finishedOnly />
        </div>
      )}

      {/* Hidden rather than unmounted, so the loaded teams and the prediction form survive a tab switch */}
      <div className="tab-panel" hidden={tab !== 'compare'}>
        <div className="form-section">
          <div className="input-groups-row">
            <div className="input-group">
              <label htmlFor="team1">Team #1</label>
              <TeamAutocomplete
                value={team1.value}
                onChange={team1.onChange}
                onSelect={team1.onSelect}
                placeholder="Enter first team name"
                autoFocus
              />
            </div>

            <div className="input-group">
              <label htmlFor="team2">Team #2</label>
              <TeamAutocomplete
                value={team2.value}
                onChange={team2.onChange}
                onSelect={team2.onSelect}
                placeholder="Enter second team name"
              />
            </div>
          </div>

          <button onClick={() => handleCheck()} disabled={loading} className="check-btn">
            {loading ? 'Loading...' : 'Check Statistics'}
          </button>
        </div>

        {error && <div className="error-message">{error}</div>}

        {progress && loading && (
          <div className="progress-section">
            <h2>Task Progress</h2>
            <p>{progress.message}</p>
            <Bar value={progress.progress} size="large" />
            <p>{progress.progress}% complete</p>
          </div>
        )}

        {statistics && (
          <div className="results-section">
            <div className="results-columns">
              <div className="results-column">
                <h2>Team Comparison</h2>
                <ComparisonTable
                  teams={teams}
                  summaries={summaries}
                  showSummaryRows={Boolean(summaryData)}
                  days={STATS_DAYS}
                  metas={metas}
                  score={score}
                />
              </div>

              <div className="results-column">
                <h2>Team Insights</h2>
                <InsightsTable teams={teams} ranks={teams.map(getPlayerRanks)} metas={results.map((r) => r?.meta)} />
              </div>
            </div>

            <ScorePanel
              teams={teams}
              summaries={summaries}
              metas={results.map((r) => r?.meta)}
              bestOf={line ? line.bestOf : 3}
              odds={line?.odds}
            />

            <PredictionPanel
              key={teams.map((team) => team?.task_id).join()}
              teams={teams}
              results={results}
              days={STATS_DAYS}
              onLineChange={setLine}
              score={score}
            />
          </div>
        )}

        <MatchesTables onSelect={checkMatch} />

        {/* Raw JSON stays at the very bottom, below the matches */}
        {summaryData && (
          <div className="results-section raw-json-section">
            <Collapsible title="Match Statistics Summary">
              <pre>{JSON.stringify(summaryData, null, 2)}</pre>
            </Collapsible>
          </div>
        )}
      </div>
    </div>
  )
}

export default App
