import { useEffect, useState } from 'react'
import type { JobStatus } from '../dataStatus'
import { formatShortDateTime } from '../format'
import { ApiError, requestJson } from '../api'
import type { Match, Matches, MatchTournament } from '../types'
import { bestOfLabel, scoreLabel, usePage } from '../series'
import { Pager, TeamCells } from './seriesTable'

interface MatchesTablesProps {
  // Called with an upcoming series the user clicked
  onSelect?: (match: Match) => void
  finishedOnly?: boolean // only the Finished Matches table (Predictions tab)
}

// A series with a team still to be decided can't be checked
const isCheckable = (match: Match): boolean => match.team1.name !== 'TBD' && match.team2.name !== 'TBD'

/** Two cells for the tournament: icon, then the name linked to its Liquipedia page. */
function TournamentCells({ tournament }: { tournament: MatchTournament | null }) {
  return (
    <>
      <td className="match-team-icon">
        {tournament?.icon && <img src={tournament.icon} alt={`${tournament.name} icon`} />}
      </td>
      <td>
        {tournament?.url ? (
          // A click on the link opens Liquipedia, not the statistics of the row
          <a href={tournament.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
            {tournament.name}
          </a>
        ) : (
          (tournament?.name ?? '-')
        )}
      </td>
    </>
  )
}

interface MatchesTableProps {
  label: string
  matches: Match[]
  finished: boolean
  onSelect?: (match: Match) => void
}

/** One table of series, PAGE_SIZE rows per page with Previous / Next buttons when there is more than one page. */
function MatchesTable({ label, matches, finished, onSelect }: MatchesTableProps) {
  const { page, pages, shown, setPage } = usePage(matches)

  return (
    <>
      <table className="stats-table matches-table" aria-label={label}>
        <thead>
          <tr>
            <th>Time</th>
            <th colSpan={2}>Tournament</th>
            <th>Best of</th>
            <th colSpan={2}>Team #1</th>
            <th colSpan={2}>Team #2</th>
            {finished && <th>Score</th>}
          </tr>
        </thead>
        <tbody>
          {shown.map((m, i) => {
            const select = onSelect && isCheckable(m) ? () => onSelect(m) : undefined
            return (
              <tr
                key={`${page}-${i}-${m.start_time}-${m.team1.name}-${m.team2.name}`}
                className={select ? 'match-row-clickable' : undefined}
                onClick={select}
                title={select ? 'Check statistics of these teams' : undefined}
              >
                <td>{formatShortDateTime(m.start_time)}</td>
                <TournamentCells tournament={m.tournament} />
                <td>{bestOfLabel(m.best_of)}</td>
                <TeamCells name={m.team1.name} logoUrl={m.team1.logo_url} />
                <TeamCells name={m.team2.name} logoUrl={m.team2.logo_url} />
                {finished && <td>{scoreLabel(m.score1, m.score2)}</td>}
              </tr>
            )
          })}
        </tbody>
      </table>
      <Pager page={page} pages={pages} setPage={setPage} />
    </>
  )
}

const REFRESH_POLL_MS = 2000
const REFRESH_MAX_POLLS = 60 // about 2 minutes: the job may wait 30 s for Liquipedia's parse limit

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// Run the `matches` job now and wait until it ends; throws with its error when it fails
const refreshMatches = async (): Promise<void> => {
  try {
    await requestJson<JobStatus>('/api/jobs/matches/run', { method: 'POST' })
  } catch (err) {
    // Already queued or running (409): wait for that run instead
    if (!(err instanceof ApiError && err.code === 'JOB_RUNNING')) throw err
  }
  for (let i = 0; i < REFRESH_MAX_POLLS; i++) {
    await wait(REFRESH_POLL_MS)
    const job = (await requestJson<JobStatus[]>('/api/jobs')).find((j) => j.name === 'matches')
    if (job?.state === 'failed') throw new Error(job.last_error || 'Matches update failed')
    if (job?.state === 'idle') return
  }
  throw new Error('Matches update is taking longer than usual; the list updates when it ends')
}

/** Upcoming (soonest first) and recently finished (newest first) series from Liquipedia; finishedOnly hides upcoming. */
function MatchesTables({ onSelect, finishedOnly = false }: MatchesTablesProps) {
  const [data, setData] = useState<Matches | null>(null)
  const [error, setError] = useState<{ message: string; unblockUrl: string | null } | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState<string | null>(null)
  const [loads, setLoads] = useState(0) // bumped after a manual refresh to read the list again

  const refresh = async () => {
    setRefreshing(true)
    setRefreshError(null)
    try {
      await refreshMatches()
      setError(null)
      setLoads((n) => n + 1)
    } catch (err) {
      const message = err instanceof Error ? err.message : `Could not refresh matches: ${err}`
      // Under the error box the new error replaces the old one, so the same text never shows twice
      if (error) setError({ ...error, message })
      else setRefreshError(message)
    } finally {
      setRefreshing(false)
    }
  }

  // Manual refresh: Liquipedia allows one page read per 30 s, the app reads it on its own every hour.
  // After a block it also ends the app's 15-minute pause (the user has done the CAPTCHA)
  const refreshButton = (
    <button type="button" className="data-status-button" disabled={refreshing} onClick={() => void refresh()}>
      {refreshing ? 'Refreshing matches...' : 'Refresh matches'}
    </button>
  )

  useEffect(() => {
    let cancelled = false
    requestJson<Matches>('/api/matches')
      .then((result) => !cancelled && setData(result))
      .catch((err: Error) => {
        if (cancelled) return
        // Liquipedia's block page is lifted only by its CAPTCHA, in a browser on the same network
        const blocked = err instanceof ApiError && err.code === 'LIQUIPEDIA_BLOCKED'
        const url = blocked ? err.details.unblock_url : null
        setError({ message: err.message, unblockUrl: typeof url === 'string' ? url : null })
      })
    return () => {
      cancelled = true
    }
  }, [loads])

  if (error) {
    return (
      <div className="error-message matches-error">
        <p>Matches: {error.message}</p>
        {error.unblockUrl && (
          <p>
            <a href={error.unblockUrl} target="_blank" rel="noreferrer">
              Open Liquipedia to unblock
            </a>
            , then press Refresh matches.
          </p>
        )}
        {refreshButton}
      </div>
    )
  }
  if (!data) return <p>Loading matches...</p>
  const upcoming = data.upcoming ?? []
  const finished = data.finished ?? []

  return (
    <div className="matches-section">
      <div className="matches-refresh">
        {refreshError && <span className="data-status-failed">{refreshError}</span>}
        {refreshButton}
      </div>
      {!finishedOnly && (
        <>
          <h2>Upcoming Matches</h2>
          {upcoming.length ? (
            <MatchesTable label="Upcoming matches" matches={upcoming} finished={false} onSelect={onSelect} />
          ) : (
            <p className="prediction-hint">No upcoming matches.</p>
          )}
        </>
      )}
      <h2>Finished Matches</h2>
      {finished.length ? (
        <MatchesTable label="Finished matches" matches={finished} finished />
      ) : (
        <p className="prediction-hint">No finished matches.</p>
      )}
      {/* Liquipedia content is CC-BY-SA 3.0, which requires naming it as the source */}
      <p className="prediction-hint">
        Match data:{' '}
        <a href="https://liquipedia.net/dota2/Liquipedia:Matches" target="_blank" rel="noreferrer">
          Liquipedia
        </a>{' '}
        (CC-BY-SA 3.0)
      </p>
    </div>
  )
}

export default MatchesTables
