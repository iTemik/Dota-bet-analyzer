// Compared teams kept in the URL hash ("#compare?team1=OG&team1_id=2586976&team2=..."), so Back, Forward,
// refresh and shared links bring the comparison back

/** One compared team: the input's text, and the id when it was picked from the list. */
export interface CompareTeam {
  name: string
  team_id: number | null
}

export type ComparePair = [CompareTeam, CompareTeam]

const COMPARE_PREFIX = '#compare?'

/** URL hash of a comparison; `teamN_id` is left out for a typed team. */
export function compareHash(pair: ComparePair): string {
  const query = new URLSearchParams()
  pair.forEach((team, i) => {
    query.append(`team${i + 1}`, team.name)
    if (team.team_id !== null) query.append(`team${i + 1}_id`, String(team.team_id))
  })
  return `${COMPARE_PREFIX}${query.toString()}`
}

/** Teams of a comparison hash, or null when the hash holds no comparison (both names are needed). */
export function parseCompareHash(hash: string): ComparePair | null {
  if (!hash.startsWith(COMPARE_PREFIX)) return null
  const query = new URLSearchParams(hash.slice(COMPARE_PREFIX.length))
  const team = (n: number): CompareTeam | null => {
    const name = query.get(`team${n}`)
    if (!name?.trim()) return null
    const id = Number(query.get(`team${n}_id`))
    return { name, team_id: Number.isInteger(id) && id > 0 ? id : null }
  }
  const [team1, team2] = [team(1), team(2)]
  return team1 && team2 ? [team1, team2] : null
}

/** Same hash for the same teams however the browser encoded it; '' for no comparison. */
export function compareKey(hash: string): string {
  const pair = parseCompareHash(hash)
  return pair ? compareHash(pair) : ''
}
