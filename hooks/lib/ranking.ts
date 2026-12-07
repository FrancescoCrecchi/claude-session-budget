// The sessions this one shows: in `/budget status`, and under its row above
// the prompt. One line per desktop-app session (twins.ts), with what its
// records used together.

import { family, withoutBrief } from './lineage'
import type { Figures } from './points'
import type { Quota, Rec } from './record'
import { cleanHead, cut } from './text'
import { newest, pointsOf, sessionKey, summed } from './twins'

/** One session in the ranking: its share of the plan against its quota. */
export type Row = {
  label: string
  points: number
  /** The quota in points of the plan: one in dollars is shown against the default. */
  limit: number
  usd: number
  isSelf: boolean
  /** How far under this session it was started: 0 for this one (or any, listing every session), 1 for one it started. */
  depth: number
  /** At or past its quota in points. */
  isOver: boolean
}

export type Ranking = {
  rows: Row[]
  /** The sessions left out, when the ranking shows this one with the ones it started; null listing every session. */
  rest: { count: number; points: number; usd: number } | null
}

const MAX_ROWS = 20

/** The records of one session as one line. */
function rowOf(recs: readonly Rec[], depth: number, me: Rec, figs: Figures, blockPct: number): Row {
  const isSelf = recs.some(r => r.sid === me.sid)
  const lead = isSelf ? me : (newest(recs) ?? me)
  const sum = summed(figs, recs)
  const points = pointsOf(sum)
  // the session's own quota, kept by its newest record that has one
  const quota: Quota | null = lead.quota ?? newest(recs.filter(r => r.quota !== null))?.quota ?? null
  const limit = (quota?.unit === 'pct' ? quota.value : blockPct) + (quota?.unit === 'usd' ? 0 : lead.extra)
  const folder = lead.cwd.split('/').filter(Boolean).pop() || lead.sid.slice(0, 8)
  const title = lead.title ?? newest(recs.filter(r => r.title !== null))?.title ?? null
  // the session's first message is its oldest record's
  const first = [...recs].sort((a, b) => a.updatedAt - b.updatedAt).find(r => r.head !== '')
  const head = isSelf || !first ? '' : cleanHead(withoutBrief(first.head))
  // the sidebar's title where the session has one, else its folder and first message
  const label = cut(title ?? (head ? `${folder} · ${head}` : folder), 60)
  return { label, points, limit, usd: sum?.usd.all ?? 0, isSelf, depth, isOver: quota?.unit !== 'usd' && points >= limit }
}

const used = (r: Row) => r.usd > 0 || r.points > 0

/**
 * This session with the ones it started (and theirs) in the desktop app, and
 * how much the rest used. Until the store holds a session started by another,
 * or with `all`, every session that used the week, the larger first.
 */
export function ranking(me: Rec, others: readonly Rec[], figs: Figures, blockPct: number, all: boolean): Ranking {
  const recs = [...others, me]
  const bySession = new Map<string, Rec[]>()
  for (const r of recs) bySession.set(sessionKey(r), [...(bySession.get(sessionKey(r)) ?? []), r])
  const sessionPoints = (r: Rec) => pointsOf(summed(figs, bySession.get(sessionKey(r)) ?? [r]))

  if (all || !recs.some(r => r.parent !== null)) {
    const rows = [...bySession.values()]
      .map(group => rowOf(group, 0, me, figs, blockPct))
      .filter(r => used(r) || r.isSelf)
      .sort((a, b) => b.points - a.points)
      .slice(0, MAX_ROWS)
    return { rows, rest: null }
  }

  // family() puts a session's records next to each other, at one depth
  const groups: { recs: Rec[]; depth: number }[] = []
  for (const node of family(me, others, (a, b) => sessionPoints(b) - sessionPoints(a))) {
    const last = groups[groups.length - 1]
    const first = last?.recs[0]
    if (last && first && node.rec.host !== null && first.host === node.rec.host && last.depth === node.depth) last.recs.push(node.rec)
    else groups.push({ recs: [node.rec], depth: node.depth })
  }
  const tree = groups.map(g => rowOf(g.recs, g.depth, me, figs, blockPct))
  // a session that used nothing this week stays only to hold one under it that did
  const keep = tree.map(() => false)
  for (let i = tree.length - 1; i >= 0; i--) {
    const row = tree[i]
    if (!row) continue
    let below = false
    for (let j = i + 1; j < tree.length && (tree[j]?.depth ?? 0) > row.depth; j++) below ||= keep[j] === true
    keep[i] = row.isSelf || used(row) || below
  }
  const rows = tree.filter((_, i) => keep[i]).slice(0, MAX_ROWS)

  const inTree = new Set(groups.flatMap(g => g.recs.map(r => r.sid)))
  const rest = [...bySession.values()]
    .map(group => group.filter(r => !inTree.has(r.sid)))
    .filter(group => group.length > 0)
    .map(group => summed(figs, group))
    .filter(s => s !== null && (s.usd.all > 0 || pointsOf(s) > 0))
  return {
    rows,
    rest: {
      count: rest.length,
      // one bar for the sum: every session's use is on the all-models bar
      points: rest.reduce((sum, s) => sum + (s?.points.all ?? 0), 0),
      usd: rest.reduce((sum, s) => sum + (s?.usd.all ?? 0), 0),
    },
  }
}
