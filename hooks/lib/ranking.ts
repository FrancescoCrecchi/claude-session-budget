// The sessions this one shows: in `/budget status`, and under its row above
// the prompt. One line per desktop-app session (twins.ts), with what its
// records used together.

import type { Gone } from './gone'
import { family, forest, withoutBrief } from './lineage'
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
  /** How far under its tree's first session it was started: 0 for this session, or for one no session listed started; 1 for one that one started. */
  depth: number
  /** At or past its quota in points. */
  isOver: boolean
  /** Archived or deleted in the desktop app (gone.ts); null for one that is not, or one the app does not name. */
  gone: Gone | null
}

export type Ranking = {
  rows: Row[]
  /** The sessions left out, when the ranking shows this one with the ones it started; null listing every session. */
  rest: { count: number; points: number; usd: number } | null
  /** The sessions listed past the most rows shown, cut from the end; null when every one is shown. */
  more: { count: number; points: number; usd: number } | null
}

/**
 * The rows of a ranking with the tree that holds this session first, the
 * others in their order: a window that cannot show them all shows it.
 */
export function selfFirst(rows: readonly Row[]): Row[] {
  const trees: Row[][] = []
  for (const row of rows) {
    const last = trees[trees.length - 1]
    if (row.depth === 0 || !last) trees.push([row])
    else last.push(row)
  }
  const own = trees.findIndex(tree => tree.some(r => r.isSelf))
  if (own <= 0) return [...rows]
  return [...(trees[own] ?? []), ...trees.filter((_, i) => i !== own).flat()]
}

/** Whether the desktop app archived or deleted a session, by its app id. */
export type GoneOf = (host: string) => Gone | null

const MAX_ROWS = 20

/** The first MAX_ROWS rows, and what the ones past them add up to. */
function capped(rows: readonly Row[]): Pick<Ranking, 'rows' | 'more'> {
  const past = rows.slice(MAX_ROWS)
  if (past.length === 0) return { rows: [...rows], more: null }
  return {
    rows: rows.slice(0, MAX_ROWS),
    more: { count: past.length, points: past.reduce((sum, r) => sum + r.points, 0), usd: past.reduce((sum, r) => sum + r.usd, 0) },
  }
}

/** The records of one session as one line. */
function rowOf(recs: readonly Rec[], depth: number, me: Rec, figs: Figures, blockPct: number, goneOf: GoneOf): Row {
  const isSelf = recs.some(r => r.sid === me.sid)
  const lead = isSelf ? me : (newest(recs) ?? me)
  const sum = summed(figs, recs)
  const points = pointsOf(sum)
  // the session's quota is its newest record's: it took the earlier one's over when it joined it (twins.ts), and
  // none since then is the default, after a `/budget reset`. Until it has joined, the newest record that has one
  const quota: Quota | null = lead.joined ? lead.quota : (lead.quota ?? newest(recs.filter(r => r.quota !== null))?.quota ?? null)
  const limit = (quota?.unit === 'pct' ? quota.value : blockPct) + (quota?.unit === 'usd' ? 0 : lead.extra)
  const folder = lead.cwd.split('/').filter(Boolean).pop() || lead.sid.slice(0, 8)
  const title = lead.title ?? newest(recs.filter(r => r.title !== null))?.title ?? null
  // the session's first message is its oldest record's
  const first = [...recs].sort((a, b) => a.updatedAt - b.updatedAt).find(r => r.head !== '')
  const head = isSelf || !first ? '' : cleanHead(withoutBrief(first.head))
  // the sidebar's title where the session has one, else its folder and first message
  const label = cut(title ?? (head ? `${folder} · ${head}` : folder), 60)
  const host = recs.find(r => r.host !== null)?.host ?? null
  const gone = isSelf || host === null ? null : goneOf(host)
  return { label, points, limit, usd: sum?.usd.all ?? 0, isSelf, depth, isOver: quota?.unit !== 'usd' && points >= limit, gone }
}

const used = (r: Row) => r.usd > 0 || r.points > 0

/** One line per session: `family` and `forest` put a session's records next to each other, at one depth. */
function folded(nodes: readonly { rec: Rec; depth: number }[]): { recs: Rec[]; depth: number }[] {
  const groups: { recs: Rec[]; depth: number }[] = []
  for (const node of nodes) {
    const last = groups[groups.length - 1]
    const first = last?.recs[0]
    if (last && first && node.rec.host !== null && first.host === node.rec.host && last.depth === node.depth) last.recs.push(node.rec)
    else groups.push({ recs: [node.rec], depth: node.depth })
  }
  return groups
}

/**
 * Which of a tree's lines stay. Under this session (`family`): every session
 * but the ones the app archived or deleted, those that used nothing this week
 * too. Listing every session: the ones that used some of the week, those
 * marked. A line that would go stays to hold one under it that stays.
 */
function keptMask(tree: readonly Row[], family: boolean): boolean[] {
  const keep = tree.map(() => false)
  for (let i = tree.length - 1; i >= 0; i--) {
    const row = tree[i]
    if (!row) continue
    let below = false
    for (let j = i + 1; j < tree.length && (tree[j]?.depth ?? 0) > row.depth; j++) below ||= keep[j] === true
    keep[i] = row.isSelf || below || (family ? row.gone === null : used(row))
  }
  return keep
}

/**
 * This session with the ones it started (and theirs) in the desktop app,
 * those that used nothing this week too, and how much the rest used: the ones
 * the app archived or deleted are with the rest. Until the store holds a session started by another, or with `all`,
 * every session that used the week, those marked: each with the ones it
 * started under it, the tree that used more first.
 */
export function ranking(me: Rec, others: readonly Rec[], figs: Figures, blockPct: number, all: boolean, goneOf: GoneOf = () => null): Ranking {
  const recs = [...others, me]
  const bySession = new Map<string, Rec[]>()
  for (const r of recs) bySession.set(sessionKey(r), [...(bySession.get(sessionKey(r)) ?? []), r])
  const sessionPoints = (r: Rec) => pointsOf(summed(figs, bySession.get(sessionKey(r)) ?? [r]))
  const larger = (a: Rec, b: Rec) => sessionPoints(b) - sessionPoints(a)
  const groupsOf = (nodes: readonly { rec: Rec; depth: number }[]) =>
    folded(nodes).map(g => ({ recs: g.recs, row: rowOf(g.recs, g.depth, me, figs, blockPct, goneOf) }))
  const rowsOf = (nodes: readonly { rec: Rec; depth: number }[]) => {
    const groups = groupsOf(nodes)
    const keep = keptMask(groups.map(g => g.row), false)
    return groups.filter((_, i) => keep[i]).map(g => g.row)
  }

  if (all || !recs.some(r => r.parent !== null)) {
    const trees = forest(recs, larger)
      .map(rowsOf)
      .filter(rows => rows.length > 0)
      .map(rows => ({ rows, points: rows.reduce((sum, r) => sum + r.points, 0) }))
      .sort((a, b) => b.points - a.points)
    return { ...capped(trees.flatMap(tree => tree.rows)), rest: null }
  }

  const nodes = family(me, others, larger)
  const groups = groupsOf(nodes)
  const keep = keptMask(groups.map(g => g.row), true)
  const listed = capped(groups.filter((_, i) => keep[i]).map(g => g.row))

  // the sessions the app archived or deleted, left out of the tree, count with the rest
  const hidden = new Set(groups.filter((g, i) => !keep[i] && g.row.gone !== null).flatMap(g => g.recs.map(r => r.sid)))
  const inTree = new Set(nodes.map(n => n.rec.sid).filter(s => !hidden.has(s)))
  const rest = [...bySession.values()]
    .map(group => group.filter(r => !inTree.has(r.sid)))
    .filter(group => group.length > 0)
    .map(group => summed(figs, group))
    .filter(s => s !== null && (s.usd.all > 0 || pointsOf(s) > 0))
  return {
    ...listed,
    rest: {
      count: rest.length,
      // one bar for the sum: every session's use is on the all-models bar
      points: rest.reduce((sum, s) => sum + (s?.points.all ?? 0), 0),
      usd: rest.reduce((sum, s) => sum + (s?.usd.all ?? 0), 0),
    },
  }
}
