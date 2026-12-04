// Counting one model request into the session's record.

import { isFable } from './prices'
import { observe, rollWeek, spend, weekOf, type Rec } from './record'

export type Step = {
  /** When the request was sent and when its response was counted. */
  sent: number
  now: number
  /** The session's cost as `/cost` totals it, after this response; undefined where the host keeps none. */
  cost: number | undefined
  /** This request priced at list prices (0 when no response came). */
  priced: number
  model: string | undefined
  /** The response ran the advisor, and the advisor's model is Fable. */
  advisorFable: boolean
  /** The plan's weekly bar as this response reported it; null when no response came. */
  reading: { value: number; resetsAt: string } | null
  /** The session reports a plan bar at all (false with an API key). */
  plan: boolean
  /** The Fable bar's latest value any session has read, or null. */
  fableValue: number | null
}

/** An advisor call costs a few dollars at most; anything above it in one step is something else. */
export const ADVISOR_MAX_USD = 20
const WEEK_MS = 7 * 24 * 3600 * 1000

/**
 * Adds a request's cost to the record. The session's cost is the authority: it
 * holds every priced request, the advisor's, compactions' and auto mode's
 * classifier's included, which a step's own usage leaves out. Returns what was
 * counted.
 */
export function account(rec: Rec, s: Step): { usd: number; fable: number } {
  let current = false // the reading belongs to the record's week
  if (s.reading) {
    const week = weekOf(s.reading.resetsAt)
    if (week && rec.week !== week.id && week.at > s.now && fableOnly(rec)) {
      // a week named by a Fable card alone: the all-models window names it, and what was read of Fable stays
      rec.week = week.id
      rec.resetsAt = week.at
    }
    if (week) current = rollWeek(rec, week) || rec.week === week.id
  } else if (!s.plan && (rec.week === null || (rec.week.startsWith('local:') && rec.resetsAt !== null && s.now >= rec.resetsAt))) {
    // no plan reading (an API key): dollar quotas count over seven-day periods of the session's own
    const start = rec.resetsAt !== null && rec.week?.startsWith('local:') ? rec.resetsAt : s.now
    rollWeek(rec, { id: `local:${new Date(start).toISOString()}`, at: start + WEEK_MS })
  }

  let usd: number
  if (s.cost === undefined) usd = s.priced
  else if (rec.lastCost === null || s.cost < rec.lastCost) usd = Math.min(s.cost, s.priced) // /clear or a new total
  else usd = s.cost - rec.lastCost
  if (s.cost !== undefined) rec.lastCost = s.cost

  let fable = isFable(s.model) ? s.priced : 0
  if (s.advisorFable) fable += Math.min(ADVISOR_MAX_USD, Math.max(0, usd - s.priced))
  fable = Math.min(fable, usd)

  const all = rec.bars.all
  spend(rec, 'all', all.cur ?? (current ? s.reading?.value : undefined) ?? -1, usd, s.now)
  if (fable > 0) spend(rec, 'fable', s.fableValue ?? rec.bars.fable.cur ?? -1, fable, s.now)
  if (s.reading && current) observe(rec, 'all', s.reading.value, s.sent, s.now)
  rec.updatedAt = s.now
  return { usd, fable }
}

/** The record's week came from a Fable card: a plan week, and no all-models reading in it. */
function fableOnly(rec: Rec): boolean {
  return rec.week !== null && !rec.week.startsWith('local:') && rec.bars.all.seenAt === 0
}

/**
 * A reading of the Fable bar (and the all-models one, which is not used: the
 * sources are never mixed). Only the all-models window moves the record to
 * another week: the Fable one can reset at another time, and moving to it
 * would empty the record mid-week and refuse every later all-models reading.
 */
export function observeFable(rec: Rec, value: number, resetsAt: string, now: number): void {
  const week = weekOf(resetsAt)
  if (!week) return
  if (rec.week === null || rec.week.startsWith('local:') || (rec.resetsAt !== null && rec.resetsAt <= now)) {
    // no all-models reading this week yet: the Fable window names the week until one comes
    rollWeek(rec, week)
  } else if (rec.week !== week.id && week.at <= now) {
    return // a Fable window that has ended
  }
  observe(rec, 'fable', value, now, now)
  rec.updatedAt = now
}
