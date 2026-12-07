// One desktop-app session can leave several records: a compaction's
// continuation and a `/clear` start a new session id, with the same app id
// (`host`). They are one session to the person, so they count as one: one
// quota, one line in the ranking. Outside the app a record has no app id and
// is a session of its own.

import type { Figures, SessionFig } from './points'
import { BARS, type Rec } from './record'

/** Whether two records are the same desktop-app session. Records without an app id never are. */
export function isTwin(a: Rec, b: Rec): boolean {
  return a.host !== null && a.host === b.host && a.sid !== b.sid
}

/** The key the records of one session share: the app id, else the record's own id. */
export function sessionKey(r: Rec): string {
  return r.host ?? `sid:${r.sid}`
}

export function newest<T extends { updatedAt: number }>(recs: readonly T[]): T | null {
  let latest: T | null = null
  for (const r of recs) if (!latest || r.updatedAt > latest.updatedAt) latest = r
  return latest
}

/** The records' figures added up, bar by bar; null when none of them has any this week. */
export function summed(figs: Figures, recs: readonly Rec[]): SessionFig | null {
  let out: SessionFig | null = null
  for (const r of recs) {
    const s = figs.sessions[r.sid]
    if (!s) continue
    out ??= { points: { all: 0, fable: 0 }, tail: { all: 0, fable: 0 }, usd: { all: 0, fable: 0 } }
    for (const key of BARS) {
      out.points[key] += s.points[key]
      out.tail[key] += s.tail[key]
      out.usd[key] += s.usd[key]
    }
  }
  return out
}

/** A session's share of the plan: the bar it moved more, of the records' sums. */
export function pointsOf(s: SessionFig | null): number {
  return s ? Math.max(s.points.all, s.points.fable) : 0
}

/**
 * The figures with this session's records as one: what its quota is measured
 * against. Every other session's stay as they are.
 */
export function asOne(figs: Figures, self: Rec, others: readonly Rec[]): Figures {
  const twins = others.filter(o => isTwin(o, self))
  if (twins.length === 0) return figs
  const sum = summed(figs, [self, ...twins])
  return sum ? { ...figs, sessions: { ...figs.sessions, [self.sid]: sum } } : figs
}

/**
 * Takes over, once, what the session's newest earlier record holds, so a new
 * record does not start the session's quota over. The quota, and the parent
 * and the title where it has none. Not the first message: the record's own is
 * still to come, and it is read for the parent only while there is none (the
 * ranking takes the session's earliest). What belongs to the week (what was
 * added, the reserve, the warnings shown) only into a record that has no week
 * yet, with the week itself: its first reading would empty them otherwise, and
 * a record of an earlier version keeps its own. Returns the record taken over,
 * if any; call it only while `joined` is false.
 */
export function adopt(rec: Rec, others: readonly Rec[], now: number): Rec | null {
  rec.joined = true
  const twin = newest(others.filter(o => isTwin(o, rec)))
  if (!twin) return null
  if (rec.quota === null && twin.quota !== null) rec.quota = { ...twin.quota }
  if (rec.parent === null) rec.parent = twin.parent
  if (rec.title === null) rec.title = twin.title
  if (rec.week === null && twin.week !== null && twin.resetsAt !== null && twin.resetsAt > now) {
    rec.week = twin.week
    rec.resetsAt = twin.resetsAt
    rec.extra = twin.extra
    rec.reserve = twin.reserve ? { ...twin.reserve } : null
    rec.warned = twin.warned
    rec.weekWarned = twin.weekWarned
  }
  return twin
}
