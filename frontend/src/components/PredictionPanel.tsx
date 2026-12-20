import { useEffect, useRef, useState } from 'react'
import { postJson, requestJson } from '../api'
import { formatDateTime, formatSigned, teamName } from '../format'
import { type BetChoice, SERIES_OPTIONS, decisionBody, decisionErrors, parseDecimal } from '../predictions'
import type { BookmakerOdds, StatisticsResult, TeamData } from '../types'
import FavourTag from './FavourTag'

interface PredictionPanelProps {
  teams: (TeamData | undefined)[] // team 1 and team 2
  results: (StatisticsResult | undefined)[] // GET /api/results/{task_id} per team
  days: number // statistics window the teams were loaded with
  onLineChange?: (line: BookmakerLine) => void // the bookmaker box as typed, for the team score's bookmaker rows
  score?: number // team score (positive = team 1 favoured): Better / Worse tag and score on the bet options
}

/** Bookmaker box values: odds of team 1 and team 2 (null until valid) and the series length (null = n/a). */
export interface BookmakerLine {
  odds: [number, number] | null
  bestOf: number | null
}

// Both odds when both are valid decimal odds above 1
const parseOdds = (odds: string[]): [number, number] | null => {
  const [a, b] = odds.map(parseDecimal)
  return a > 1 && b > 1 ? [a, b] : null
}

// Bookmakers with a "Get odds from ..." button: name shown and GET /api/odds/{key}
const BOOKMAKERS = [{ key: 'pari', name: 'Pari' }]

type OddsStatus = { kind: 'loading' } | { kind: 'found'; text: string } | { kind: 'error'; text: string }

// Query of GET /api/odds/{bookmaker}: both team names and tags
const oddsQuery = (teams: TeamData[]) =>
  new URLSearchParams({ team1: teams[0].team, team2: teams[1].team, tag1: teams[0].tag ?? '', tag2: teams[1].tag ?? '' })

// Which series the odds came from: "Pari: A vs B, Tournament, date" (live series marked); a close-name match says so
const foundText = (bookmaker: string, odds: BookmakerOdds) =>
  `${bookmaker}${odds.fuzzy ? ' (matched by a similar name, check the teams)' : ''}: ${odds.names.join(' vs ')}, ` +
  `${odds.tournament}, ${odds.live ? 'live' : formatDateTime(odds.start_time)}`

type SaveResult = { kind: 'prediction'; id: number } | { kind: 'snapshots'; ids: number[] }

// Body of POST /api/snapshots: the team as shown (task_id dropped), its summary, the players' ranks and the team meta
const snapshotBody = (team: TeamData, result: StatisticsResult | undefined, days: number) => {
  const shown: Partial<TeamData> = { ...team }
  delete shown.task_id
  return {
    team_id: team.team_id,
    days,
    team: shown,
    summary: result?.summary ?? null,
    players: (result?.results ?? [])
      .filter((r) => !r.error)
      .map((r) => ({ account_id: r.account_id, rank: r.rank ?? null, match_count: r.match_count ?? null })),
    meta: result?.meta ?? null, // so the saved prediction scores the hero pool like Compare did
  }
}

/**
 * "Log prediction" panel under the comparison tables. Bookmaker values (odds, series) are in their own box,
 * apart from the decision (bet, stake, comment). Saving stores both team snapshots, then the prediction.
 */
function PredictionPanel({ teams, results, days, onLineChange, score }: PredictionPanelProps) {
  const [odds, setOdds] = useState(['', ''])
  const [bestOf, setBestOf] = useState('3')
  const [bet, setBet] = useState<BetChoice>('none')
  const [stake, setStake] = useState('')
  const [comment, setComment] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<SaveResult | null>(null)
  const [oddsStatus, setOddsStatus] = useState<OddsStatus | null>(null)

  // Tell the page about the bookmaker box (also on mount, so a new comparison starts from empty odds)
  const onLineChangeRef = useRef(onLineChange)
  useEffect(() => {
    onLineChangeRef.current = onLineChange
  })
  useEffect(() => {
    onLineChangeRef.current?.({ odds: parseOdds(odds), bestOf: bestOf ? Number(bestOf) : null })
  }, [odds, bestOf])

  // Player statistics are optional: without them the snapshot is saved with an empty summary
  const ready = teams.every(Boolean)
  const statsMissing = ready && !results.every((r) => r?.summary)
  const names = teams.map(teamName)

  // Any change makes the form a new prediction again
  const edit = <T,>(setter: (value: T) => void) => (value: T) => {
    setter(value)
    setSaved(null)
  }

  const { oddsErrors, stakeError, invalid } = decisionErrors(odds, bet, stake)

  // Fill both coefficients from the bookmaker's current line (still editable)
  const fetchOdds = async (key: string, name: string) => {
    setOddsStatus({ kind: 'loading' })
    try {
      const found = await requestJson<BookmakerOdds>(`/api/odds/${key}?${oddsQuery(teams as TeamData[])}`)
      edit(setOdds)([String(found.team1_odds), String(found.team2_odds)])
      setOddsStatus({ kind: 'found', text: foundText(name, found) })
    } catch (err) {
      setOddsStatus({ kind: 'error', text: err instanceof Error ? err.message : 'An error occurred' })
    }
  }

  const saveSnapshots = async (): Promise<number[]> => {
    const snapshots = await Promise.all(
      teams.map((team, i) => postJson<{ snapshot_id: number }>('/api/snapshots', snapshotBody(team as TeamData, results[i], days))),
    )
    return snapshots.map((s) => s.snapshot_id)
  }

  const run = async (action: () => Promise<SaveResult>) => {
    setSaving(true)
    setError(null)
    try {
      setSaved(await action())
    } catch (err) {
      setError(err instanceof Error ? err.message : 'An error occurred')
    } finally {
      setSaving(false)
    }
  }

  const handleSavePrediction = () => {
    setSubmitted(true)
    if (invalid) return
    run(async () => {
      const [team1SnapshotId, team2SnapshotId] = await saveSnapshots()
      const prediction = await postJson<{ prediction_id: number }>('/api/predictions', {
        team1_snapshot_id: team1SnapshotId,
        team2_snapshot_id: team2SnapshotId,
        ...decisionBody(odds, bestOf, bet, stake, comment),
      })
      return { kind: 'prediction', id: prediction.prediction_id }
    })
  }

  const handleSaveSnapshots = () => run(async () => ({ kind: 'snapshots', ids: await saveSnapshots() }))

  const fieldError = (message: string | null) =>
    submitted && message ? <span className="field-error">{message}</span> : null

  return (
    <section className="prediction-panel" aria-labelledby="prediction-panel-title">
      <h2 id="prediction-panel-title">Log prediction</h2>
      {statsMissing && (
        <p className="prediction-hint">Player statistics are not loaded, the snapshots are saved without them.</p>
      )}

      <fieldset disabled={!ready || saving} className="prediction-fieldset">
        <fieldset className="bookmaker-box">
          <legend>From bookmaker</legend>
          <div className="prediction-row">
            {names.map((name, i) => (
              <label key={i} className="prediction-field">
                <span>Coefficient {name}</span>
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="1.85"
                  value={odds[i]}
                  onChange={(e) => edit(setOdds)(odds.map((v, j) => (j === i ? e.target.value : v)))}
                />
                {fieldError(oddsErrors[i])}
              </label>
            ))}
            <label className="prediction-field">
              <span>Series</span>
              <select value={bestOf} onChange={(e) => edit(setBestOf)(e.target.value)}>
                {SERIES_OPTIONS.map((o) => (
                  <option key={o.label} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="odds-fetch">
            {BOOKMAKERS.map((b) => (
              <button
                key={b.key}
                type="button"
                className="secondary-btn"
                disabled={oddsStatus?.kind === 'loading'}
                onClick={() => fetchOdds(b.key, b.name)}
              >
                Get odds from {b.name}
              </button>
            ))}
            {oddsStatus?.kind === 'loading' && <span className="prediction-hint">Loading odds...</span>}
            {oddsStatus?.kind === 'found' && <span className="prediction-hint">{oddsStatus.text}</span>}
            {oddsStatus?.kind === 'error' && <span className="field-error">{oddsStatus.text}</span>}
          </div>
        </fieldset>

        <fieldset className="decision-box">
          <legend>My decision</legend>
          <div className="prediction-row">
            <div className="prediction-field" role="radiogroup" aria-label="Bet on">
              <span>Bet on</span>
              <div className="bet-options">
                {(['1', '2', 'none'] as const).map((choice) => (
                  <label key={choice}>
                    <input
                      type="radio"
                      name="bet-team"
                      value={choice}
                      checked={bet === choice}
                      onChange={() => edit(setBet)(choice)}
                    />
                    {choice === 'none' ? 'No bet' : names[Number(choice) - 1]}
                    {choice !== 'none' && score !== undefined && (
                      <>
                        {score !== 0 && <FavourTag favoured={(choice === '1') === score > 0} />}
                        <span className="team-score">{formatSigned(choice === '1' ? score : -score)}</span>
                      </>
                    )}
                  </label>
                ))}
              </div>
            </div>
            <label className="prediction-field">
              <span>Stake</span>
              <input
                type="text"
                inputMode="decimal"
                value={stake}
                disabled={bet === 'none'}
                onChange={(e) => edit(setStake)(e.target.value)}
              />
              {fieldError(stakeError)}
            </label>
          </div>
          <label className="prediction-field">
            <span>Comment</span>
            <textarea rows={3} value={comment} onChange={(e) => edit(setComment)(e.target.value)} />
          </label>
        </fieldset>

        <div className="prediction-actions">
          <button type="button" className="secondary-btn" onClick={handleSaveSnapshots}>
            Save snapshots only
          </button>
          <button
            type="button"
            className="check-btn"
            onClick={handleSavePrediction}
            disabled={saved?.kind === 'prediction'}
          >
            {saving ? 'Saving...' : 'Save prediction'}
          </button>
        </div>
      </fieldset>

      {error && <div className="error-message">{error}</div>}
      {saved?.kind === 'prediction' && (
        <p className="prediction-saved">
          Prediction saved: <a href={`#predictions/${saved.id}`}>#{saved.id}</a>
        </p>
      )}
      {saved?.kind === 'snapshots' && (
        <p className="prediction-saved">Snapshots saved: {saved.ids.map((id) => `#${id}`).join(', ')}</p>
      )}
    </section>
  )
}

export default PredictionPanel
