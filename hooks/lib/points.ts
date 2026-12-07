// Sharing the plan's real bar out among the sessions on this computer.
//
// The bar reads whole points and moves about once every $10-25 of use, so the
// unit is a move of the bar. Each session keeps its cost by the bar value it had
// last read (record.ts). When the bar goes from v to v', the points go to the
// sessions in proportion to the cost they spent at v: that cost is what moved it.
// A move nobody here spent for was used elsewhere (claude.ai, another computer).
// A pure function of all the records, so every session computes the same figures.

import { BARS, RESTART_DROP, type BarKey, type Rec } from './record'

/** Points shared before the session's cost at the current value starts to count (the tail). */
export const MIN_SHARED = 3
/** All the tails together stay below one point: the bar has not moved yet. */
export const TAIL_CAP = 0.99

export type BarFig = {
  /** The bar's latest value in the current epoch; null with no reading this week. */
  value: number | null
  /** `value` plus every session's tail: the week as it stands. */
  week: number | null
  /** Points per $ of the cost spent here, once MIN_SHARED points have been shared. */
  rate: number | null
  /** Points given to sessions here, and points nobody here spent for. */
  shared: number
  elsewhere: number
  /** When the current epoch began (a restart of the plan), -Infinity for the week's start. */
  epochStart: number
  /** The times of the restarts seen this week. */
  restarts: number[]
  /** The newest reading of this bar by any session. */
  seenAt: number
}

export type SessionFig = {
  /** Shared points plus the tail, per bar. */
  points: Record<BarKey, number>
  tail: Record<BarKey, number>
  /** Cost this week, per bar, in $. */
  usd: Record<BarKey, number>
}

export type Figures = {
  week: string | null
  resetsAt: number | null
  bars: Record<BarKey, BarFig>
  sessions: Record<string, SessionFig>
  /** Reserve points given this week, per session. */
  granted: Record<string, number>
}

function emptyBar(): BarFig {
  return { value: null, week: null, rate: null, shared: 0, elsewhere: 0, epochStart: -Infinity, restarts: [], seenAt: 0 }
}

type O = { sent: number; done: number; value: number }

/**
 * Restarts: a value at least RESTART_DROP below the highest, from a request
 * sent after the highest came back, confirmed by a second such reading. One
 * late or stale reading never restarts the week.
 */
function epochs(obs: O[]): { start: number; restarts: number[]; noise: Set<O> } {
  let start = -Infinity
  let max = -Infinity
  let maxAt = -Infinity
  let pending: O | null = null
  const restarts: number[] = []
  const noise = new Set<O>()
  for (const o of obs) {
    if (o.sent < start) {
      noise.add(o) // it left before the restart: a reading of the old epoch
      continue
    }
    if (o.value > max) {
      if (pending) noise.add(pending)
      max = o.value
      maxAt = o.done
      pending = null
      continue
    }
    if (o.value <= max - RESTART_DROP) {
      if (o.sent > maxAt) {
        if (pending) {
          start = pending.sent
          restarts.push(pending.done)
          max = Math.max(pending.value, o.value)
          maxAt = Math.max(pending.done, o.done)
          pending = null
        } else {
          pending = o
        }
      } else {
        noise.add(o) // it left before the highest came back: a late response
      }
      continue
    }
    if (pending && o.sent > maxAt) {
      noise.add(pending) // back near the highest: the drop was one stale reading
      pending = null
    }
  }
  if (pending) noise.add(pending) // not confirmed yet
  return { start, restarts, noise }
}

function barFigure(recs: Rec[], key: BarKey, points: Record<string, SessionFig>): BarFig {
  const fig = emptyBar()
  const obs: O[] = []
  for (const r of recs) {
    const b = r.bars[key]
    fig.seenAt = Math.max(fig.seenAt, b.seenAt)
    for (const [sent, done, value] of b.obs) obs.push({ sent, done, value })
  }
  if (obs.length === 0) return fig
  obs.sort((a, b) => a.done - b.done || a.sent - b.sent)
  const { start, restarts, noise } = epochs(obs)
  fig.epochStart = start
  fig.restarts = restarts

  // the values of the current epoch, in the order the bar reached them
  const inEpoch = obs.filter(o => o.done >= start && !noise.has(o))
  const values = [...new Set(inEpoch.map(o => o.value))].sort((a, b) => a - b)
  if (values.length === 0) return fig
  // the bar's value in effect at a time: the highest read by then
  const timeline: [number, number][] = []
  let high = -Infinity
  for (const o of inEpoch) {
    if (o.value > high) {
      high = o.value
      timeline.push([o.done, high])
    }
  }
  const valueAt = (t: number): number => {
    let v = values[0] as number
    for (const [at, value] of timeline) {
      if (at > t) break
      v = value
    }
    return v
  }
  const known = new Set(values)

  // cost per value, in all and per session
  const total = new Map<number, number>()
  const bySession = new Map<string, Map<number, number>>()
  for (const r of recs) {
    for (const [value, usd, t] of r.bars[key].segs) {
      if (t < start || value < 0) continue
      const v = known.has(value) ? value : valueAt(t)
      total.set(v, (total.get(v) ?? 0) + usd)
      let mine = bySession.get(r.sid)
      if (!mine) bySession.set(r.sid, (mine = new Map()))
      mine.set(v, (mine.get(v) ?? 0) + usd)
    }
  }

  // each move of the bar, lowest first
  let sharedUsd = 0
  for (let i = 0; i + 1 < values.length; i++) {
    const v = values[i] as number
    const pts = (values[i + 1] as number) - v
    const cost = total.get(v) ?? 0
    if (!(cost > 0)) {
      fig.elsewhere += pts
      continue
    }
    // cost read at v pushed the bar one step, or as far as the rate says it could:
    // the rest of a jump was spent by something that never reported here
    const local = Math.min(pts, fig.rate === null ? 1 : Math.max(1, cost * fig.rate))
    fig.elsewhere += pts - local
    for (const [sid, mine] of bySession) {
      const part = mine.get(v) ?? 0
      if (part > 0) (points[sid] as SessionFig).points[key] += (local * part) / cost
    }
    fig.shared += local
    sharedUsd += cost
    if (fig.shared >= MIN_SHARED) fig.rate = fig.shared / sharedUsd
  }

  // the cost at the current value, not in the bar yet
  const current = values[values.length - 1] as number
  fig.value = current
  let tails = 0
  if (fig.rate !== null) {
    for (const [sid, mine] of bySession) {
      const tail = (mine.get(current) ?? 0) * fig.rate
      ;(points[sid] as SessionFig).tail[key] = tail
      tails += tail
    }
    if (tails > TAIL_CAP) {
      const scale = TAIL_CAP / tails
      for (const sid of bySession.keys()) (points[sid] as SessionFig).tail[key] *= scale
      tails = TAIL_CAP
    }
  }
  for (const sid of bySession.keys()) {
    const s = points[sid] as SessionFig
    s.points[key] += s.tail[key]
  }
  fig.week = current + tails
  return fig
}

/** The session the figures are for, and its signed-in account (null when the engine does not name it). */
export type Self = { sid: string; account: string | null }

function newest(recs: readonly Rec[]): Rec | null {
  let latest: Rec | null = null
  for (const r of recs) if (!latest || r.updatedAt > latest.updatedAt) latest = r
  return latest
}

/**
 * The week's figures, from every session's record. Records of a week that has
 * ended count for nothing, and so do those of another account: two accounts
 * can share this computer's store, each with its own bar and week.
 */
export function figures(all: readonly Rec[], now: number, self?: Self): Figures {
  const account = self?.account ?? null
  const live = all.filter(
    r =>
      r.week !== null &&
      !r.week.startsWith('local:') &&
      r.resetsAt !== null &&
      r.resetsAt > now &&
      // a record without an account may be this one's: it counts if its week is
      (account === null || r.account === null || r.account === account),
  )
  // the week of the most recent record of this account (another live week is a
  // plan whose reset moved); without an id, the session's own week: the newest
  // record may be another account's. A session with neither has no figures yet.
  const own = self ? live.find(r => r.sid === self.sid) : undefined
  const latest = newest(account === null ? [] : live.filter(r => r.account === account)) ?? own ?? (self ? null : newest(live))
  const week = latest?.week ?? null
  const recs = live.filter(r => r.week === week)
  const sessions: Record<string, SessionFig> = {}
  for (const r of recs) {
    sessions[r.sid] = {
      points: { all: 0, fable: 0 },
      tail: { all: 0, fable: 0 },
      usd: { all: r.bars.all.usd, fable: r.bars.fable.usd },
    }
  }
  const bars = {} as Record<BarKey, BarFig>
  for (const key of BARS) bars[key] = barFigure(recs, key, sessions)
  return { week, resetsAt: latest?.resetsAt ?? null, bars, sessions, granted: grantedOnce(recs, self?.sid) }
}

/**
 * The reserve given this week, once per desktop-app session: a later record of
 * the session takes the earlier one's over (twins.ts), and both stay in the
 * store. The most any of its records holds, under this session's id when it is
 * one of them, else under the newest record's.
 */
function grantedOnce(recs: readonly Rec[], selfSid: string | undefined): Record<string, number> {
  type Lead = { sid: string; at: number; granted: number; isSelf: boolean }
  const by = new Map<string, Lead>()
  for (const r of recs) {
    const granted = r.reserve?.granted ?? 0
    const key = r.host ?? `sid:${r.sid}`
    const isSelf = r.sid === selfSid
    const was = by.get(key)
    const leads = !was || isSelf || (!was.isSelf && r.updatedAt > was.at)
    by.set(key, {
      sid: leads ? r.sid : (was?.sid ?? r.sid),
      at: leads ? r.updatedAt : (was?.at ?? r.updatedAt),
      granted: Math.max(was?.granted ?? 0, granted),
      isSelf: isSelf || (was?.isSelf ?? false),
    })
  }
  const out: Record<string, number> = {}
  for (const lead of by.values()) if (lead.granted > 0) out[lead.sid] = lead.granted
  return out
}
