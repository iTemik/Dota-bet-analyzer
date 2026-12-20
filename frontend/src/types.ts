// Shapes of the backend responses the app reads

// GET /api/statistics: teams[].players[] and teams[].other_players[]
export interface Player {
  name: string
  id: number
  games?: number | null
  is_core?: boolean | null
}

// GET /api/statistics: teams[].league_form.farm (medians of each tournament game's top 1 and top 2 GPM and XPM)
export interface FarmStats {
  games: number
  gold_per_min_top1: number
  gold_per_min_top2: number
  xp_per_min_top1: number
  xp_per_min_top2: number
}

// GET /api/statistics: teams[].league_form
// Fields after last_match_time were added later and are missing in older saved snapshots
export interface LeagueForm {
  days: number
  matches: number
  wins: number
  losses: number
  win_percentage: number | null
  last_match_time: number | null
  duration_median?: number | null // seconds
  farm?: FarmStats | null
}

// Values the backend sends in teams[].roster_state (backend/rosters.py ROSTER_*)
export type RosterState = 'stable' | 'standins' | 'new_team'

// GET /api/statistics: teams[]
export interface TeamData {
  error_code: null | string
  rating: null | number
  delta: number
  rating_change?: number | null // estimated rating change over the window; missing in older saved snapshots
  logo_url?: string
  task_id?: string | null
  other_players: Player[]
  players: Player[]
  roster_source?: 'recent_matches' | 'pro_players' | null
  roster_games?: number | null
  standins_count?: number
  roster_last_match_time?: number | null
  latest_match_time?: number | null
  latest_match_standins?: number | null
  roster_state?: RosterState | null
  league_form?: LeagueForm | null
  tag: string
  team: string
  team_id: number
}

// GET /api/statistics
export interface Statistics {
  teams: TeamData[]
}

// GET /api/results/{task_id}: summary (backend/stats.py MatchesSummary)
export interface MatchesSummary {
  rating_matches: number
  tournament_matches: number
  other_matches: number
  matches_median: number | null
  matches_avg: number | null
  win_percentage: number | null
  rating_win_percentage: number | null
  tournament_win_percentage: number | null
  avg_rank: number | null
  bad_rank_players: number | null
}

// GET /api/results/{task_id}: results[] (one entry per player: match count and leaderboard rank, or the error that stopped the fetch)
export interface PlayerResult {
  account_id: number
  match_count?: number
  rank?: number | null
  error?: string
}

// GET /api/results/{task_id}. If that request fails, the app keeps the final progress data instead,
// which has only `successful` and `total`, so `summary` is optional here.
// The comparison table reads `summary`; Team Insights reads each player's rank from `results`
export interface StatisticsResult {
  results?: PlayerResult[]
  successful?: number
  total?: number
  summary?: MatchesSummary
  meta?: TeamMeta | null // null for a task without a team
}

// GET /api/results/{task_id} meta: does the team play the meta heroes
export type TeamMetaState = 'actively' | 'tries' | 'players_know' | 'doesnt_play' | 'no_info'

// meta.recent (the `days` window) and meta.deep (`deep_days`); both start no earlier than the latest patch
export interface TeamMetaWindow {
  start: number
  games: number
  heroes?: number // different heroes the team picked (hero pool size)
}

// meta.sample: the newest sample_games league games the states come from
export interface TeamMetaSample extends Omit<TeamMetaWindow, 'start'> {
  meta2_games_pct: number | null // games with 2+ meta heroes, percent
  meta3_games_pct: number | null // games with 3+ meta heroes, percent
  meta_picks_pct: number | null
  start: number | null // start time of the oldest game in the sample
  window: 'recent' | 'deep' // recent when the recent window had enough games
}

export type TeamPoolState = 'narrow' | 'normal' | 'wide'

export interface TeamMetaHero {
  hero_id: number
  localized_name: string
  icon: string
  ultra: boolean
  games: number
  recent_games: number
  practice_players: number
}

export interface TeamMeta {
  state?: TeamMetaState
  pool_state?: TeamPoolState | null // null without a full sample
  sample?: TeamMetaSample
  patch?: string | null // the windows start no earlier than this patch
  patch_start?: number | null // latest patch release (unix seconds)
  patch_fresh?: boolean // the meta is not settled yet after the latest patch
  recent?: TeamMetaWindow
  deep?: TeamMetaWindow
  pro_meta_picks_pct?: number | null
  meta_heroes_total?: number // size of the meta list the team was checked against
  heroes?: TeamMetaHero[]
  players?: { account_id: number; meta_heroes: number[]; pub_known: boolean }[]
  params?: Record<string, number | boolean>
  error?: string // set instead of the rest when the hero stats were unavailable
}

// GET /api/predictions: [].team1 and [].team2 (name, tag and logo as saved in the snapshot)
export interface PredictionTeam {
  snapshot_id: number
  team_id: number
  name: string | null
  tag: string | null
  logo_url: string | null
}

// GET /api/predictions: one entry; bet_won is null while pending or without a bet
export interface Prediction {
  prediction_id: number
  created_at: number
  team1: PredictionTeam
  team2: PredictionTeam
  team1_odds: number
  team2_odds: number
  best_of: number | null
  bet_team: number | null
  stake: number | null
  comment: string
  team1_maps_won: number | null
  team2_maps_won: number | null
  review_note: string | null
  bet_won: boolean | null
}

// GET /api/snapshots/{id}: data, as the Compare page sent it (old snapshots may lack newer fields)
export interface SnapshotData {
  team: Partial<TeamData>
  summary: MatchesSummary | null
  players: {
    account_id: number
    rank: number | null
    match_count: number | null
  }[]
  meta?: TeamMeta | null // team meta (hero pool, meta state); snapshots saved before it was added lack it
}

// GET /api/predictions/{id}: team1_snapshot and team2_snapshot
export interface Snapshot {
  snapshot_id: number
  team_id: number
  team_name: string | null
  snapshot_date: string
  days: number
  last_match_time: number
  taken_at: number
  app_version: string
  data: SnapshotData
}

// GET /api/predictions/{id}
export interface PredictionDetail extends Prediction {
  team1_snapshot: Snapshot
  team2_snapshot: Snapshot
}

// GET /api/predictions/{id}/head-to-head: matches[] (team1_won is null when the result is unknown)
export interface HeadToHeadMatch {
  match_id: number
  start_time: number
  team1_won: boolean | null
  before_prediction: boolean
}

// GET /api/predictions/{id}/head-to-head
export interface HeadToHead {
  since: number
  matches: HeadToHeadMatch[]
}

// GET /api/odds/{bookmaker}: match-winner odds of the soonest series, in the requested team order
export interface BookmakerOdds {
  team1_odds: number
  team2_odds: number
  start_time: number | null
  tournament: string
  live: boolean
  names: string[] // team names as the bookmaker spells them
  fuzzy: boolean // one team only matched by a close name, so the names are worth a check
}

// GET /api/settings/liquipedia-contact: contact sent to Liquipedia (contact is null for anyone but the owner)
export interface LiquipediaContact {
  source: 'env' | 'email' | 'none'
  contact: string | null
  editable: boolean
}

// GET /api/matches: a team of a Liquipedia series (team_id and logo_url are null when the name is not in the teams table)
export interface MatchTeam {
  name: string
  team_id: number | null
  logo_url: string | null
}

// GET /api/matches: tournament of a series (url is a Liquipedia link; icon is served by our backend; null when missing)
export interface MatchTournament {
  name: string
  url: string | null
  icon: string | null
}

// GET /api/matches: one series; score1/score2 only on finished series
export interface Match {
  start_time: number
  best_of: number | null
  team1: MatchTeam
  team2: MatchTeam
  tournament: MatchTournament | null
  score1?: number | null
  score2?: number | null
}

// GET /api/matches
export interface Matches {
  upcoming: Match[]
  finished: Match[]
}

// Meta a hero is in; an ultra meta hero is pro meta too
export type MetaKind = 'ultra' | 'pro' | 'pub'

// GET /api/heroes/meta: heroes[], every hero in at least one meta with its pro and pub stats
export interface MetaHero {
  hero_id: number
  localized_name: string
  icon: string
  meta: MetaKind[]
  pro_picks: number
  pro_bans: number
  pro_wins: number
  pro_pick_ban_rate: number | null
  pro_win_rate: number | null
  pub_picks: number
  pub_wins: number
  pub_pick_rate: number | null
  pub_win_rate: number | null
}

// GET /api/heroes/meta query parameters (thresholds) and `params` in the answer
export interface MetaParams {
  pro_min_pick_ban: number
  ultra_min_win: number
  ultra_min_picks: number
  pub_top: number
  pub_min_win: number
  patch_settle_days: number // days after the latest patch before the meta counts as settled
}

// GET /api/heroes/meta
export interface Meta {
  fetched_at: number
  patch?: string | null // latest Dota patch, shown in the tab name
  patch_start?: number | null // latest patch release (unix seconds)
  patch_fresh?: boolean // fewer than params.patch_settle_days days since the latest patch
  params: MetaParams
  pro_matches: number
  pub_matches: number
  heroes: MetaHero[]
}

// GET /api/auth/me and POST /api/auth/logout: the optional Steam sign-in
export interface AuthUser {
  user_id: number
  steam_id: string // SteamID64 as a string (17 digits do not fit a JS number)
  profile_url: string // the user's OpenDota profile page
  name: string | null // OpenDota profile name, null when unknown
  avatar: string | null // avatar image URL, null when unknown
  opendota_key_hint: string | null // last 4 characters of the user's own OpenDota API key ("…1a2b"), null = none
}

export interface AuthState {
  signed_in: boolean
  user: AuthUser | null
}
