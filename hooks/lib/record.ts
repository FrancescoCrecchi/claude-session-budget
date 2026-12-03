// One session's record in the store, under `s:<session id>`. Only that session
// writes it; every session reads all of them (points.ts).

export type BarKey = 'all' | 'fable'
export const BARS: readonly BarKey[] = ['all', 'fable']

/** Cost spent while this session's reading of the bar was `value`, from `t` on. -1: no reading yet. */
export type Seg = [value: number, usd: number, t: number]
/** A reading that changed this session's value: when its request was sent, when it came back, the value. */
export type Obs = [sent: number, done: number, value: number]

export type BarRec = {
  /** The value later cost goes to; it only goes down on a drop of RESTART_DROP or more. */
  cur: number | null
  /** When this session last read the bar, changed or not. */
  seenAt: number
  segs: Seg[]
  obs: Obs[]
  /** All cost this week on this bar, in $. */
  usd: number
}

export type Quota = { unit: 'pct' | 'usd'; value: number }

export type Rec = {
  v: 1
  sid: string
  cwd: string
  /** The start of the session's first prompt, for the ranking. */
  head: string
  /** The week the bars' figures belong to: `resetsAt` rounded to 10 minutes, as ISO text. */
  week: string | null
  resetsAt: number | null
  updatedAt: number
  /** The session's cost (`/cost`) when it was last counted; null until the first count. */
  lastCost: number | null
  bars: Record<BarKey, BarRec>
  quota: Quota | null
  /** Added with `/budget +N` for this week, in the quota's unit. */
  extra: number
  /** Reserve points given to this session this week, and its usage when it first got them. */
  reserve: { granted: number; base: number } | null
  /** The warning levels already shown (quota), and whether the week warning was. */
  warned: number
  weekWarned: boolean
  /** The model was stopped by a block it has not been told the end of. */
  stopped: boolean
}

/** A drop this large (points) may be a restart of the plan; a smaller one is a late response. */
export const RESTART_DROP = 2
const MAX_SEGS = 400
// a week's moves (0 to 100) and a few restarts
const MAX_OBS = 300

function bar(): BarRec {
  return { cur: null, seenAt: 0, segs: [], obs: [], usd: 0 }
}

export function newRec(sid: string, cwd: string, now: number): Rec {
  return {
    v: 1,
    sid,
    cwd,
    head: '',
    week: null,
    resetsAt: null,
    updatedAt: now,
    lastCost: null,
    bars: { all: bar(), fable: bar() },
    quota: null,
    extra: 0,
    reserve: null,
    warned: 0,
    weekWarned: false,
    stopped: false,
  }
}

/** A record read from the store, or null when it is not one this version can use. */
export function asRec(value: unknown): Rec | null {
  if (!value || typeof value !== 'object') return null
  const r = value as Partial<Rec>
  if (r.v !== 1 || typeof r.sid !== 'string' || !r.bars || !r.bars.all || !r.bars.fable) return null
  return r as Rec
}

const TEN_MINUTES = 10 * 60 * 1000

/** The week a reading belongs to: its reset time rounded to 10 minutes (the two sources differ by under a second). */
export function weekOf(resetsAt: string): { id: string; at: number } | null {
  const t = Date.parse(resetsAt)
  if (!Number.isFinite(t)) return null
  const at = Math.round(t / TEN_MINUTES) * TEN_MINUTES
  return { id: new Date(at).toISOString(), at }
}

/** Moves the record to `week`, emptying what belonged to the week before. */
export function rollWeek(rec: Rec, week: { id: string; at: number }): boolean {
  if (rec.week === week.id) return false
  // an older week's late reading; a plan's week always replaces a local one (no plan reading before)
  if (rec.week !== null && !rec.week.startsWith('local:') && rec.resetsAt !== null && week.at < rec.resetsAt) return false
  rec.week = week.id
  rec.resetsAt = week.at
  rec.bars = { all: bar(), fable: bar() }
  rec.extra = 0
  rec.reserve = null
  rec.warned = 0
  rec.weekWarned = false
  return true
}

/** Adds cost spent at `value` (-1 when the bar has no reading yet). */
export function spend(rec: Rec, key: BarKey, value: number, usd: number, t: number): void {
  if (!(usd > 0)) return
  const b = rec.bars[key]
  b.usd += usd
  const last = b.segs[b.segs.length - 1]
  if (last && last[0] === value) {
    last[1] += usd
    return
  }
  b.segs.push([value, usd, t])
  if (b.segs.length > MAX_SEGS) {
    // fold the two oldest together: the older value keeps both, a small error on old moves
    const [a, c] = b.segs
    if (a && c) b.segs.splice(0, 2, [a[0], a[1] + c[1], a[2]])
  }
}

/**
 * A reading of the bar from a response. The value later cost goes to never goes
 * down by less than RESTART_DROP: a response that left before the bar moved can
 * come back after one that left later.
 */
export function observe(rec: Rec, key: BarKey, value: number, sent: number, done: number): void {
  const b = rec.bars[key]
  b.seenAt = Math.max(b.seenAt, done)
  if (b.cur === value) {
    // a drop counts as a restart only when a second request reads it too: keep one
    // repeat of a low value, so a session alone can confirm it
    const last = b.obs[b.obs.length - 1]
    const before = b.obs[b.obs.length - 2]
    if (last && before && last[2] === value && before[2] >= value + RESTART_DROP && sent > last[1]) {
      b.obs.push([sent, done, value])
    }
    return
  }
  if (b.cur !== null && value <= b.cur && value > b.cur - RESTART_DROP) return
  b.cur = value
  b.obs.push([sent, done, value])
  if (b.obs.length > MAX_OBS) b.obs.splice(0, b.obs.length - MAX_OBS)
}
