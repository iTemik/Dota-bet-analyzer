import { describe, expect, it } from 'vitest'
import { compareHash, compareKey, parseCompareHash } from './urlState'

describe('urlState', () => {
  it('keeps names and the ids of picked teams in the hash', () => {
    const hash = compareHash([
      { name: 'Team Spirit', team_id: 7119388 },
      { name: 'New Squad', team_id: null },
    ])
    expect(hash).toBe('#compare?team1=Team+Spirit&team1_id=7119388&team2=New+Squad')
    expect(parseCompareHash(hash)).toEqual([
      { name: 'Team Spirit', team_id: 7119388 },
      { name: 'New Squad', team_id: null },
    ])
  })

  it('reads no comparison from other hashes or a missing team', () => {
    expect(parseCompareHash('')).toBeNull()
    expect(parseCompareHash('#compare')).toBeNull()
    expect(parseCompareHash('#meta')).toBeNull()
    expect(parseCompareHash('#compare?team1=OG')).toBeNull()
    expect(parseCompareHash('#compare?team1=OG&team2=%20')).toBeNull()
  })

  it('drops an id that is not a positive number', () => {
    expect(parseCompareHash('#compare?team1=OG&team1_id=abc&team2=B')?.[0]).toEqual({ name: 'OG', team_id: null })
  })

  it('gives the same key however the browser encoded the hash', () => {
    expect(compareKey('#compare?team1=Team%20A&team2=B')).toBe('#compare?team1=Team+A&team2=B')
    expect(compareKey('#predictions')).toBe('')
  })
})
