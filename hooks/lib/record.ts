// One session's record in the store, under `s:<session id>`. Only that session
// writes it; every session reads all of them (points.ts).

import { asHostId } from './lineage'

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
  /**
   * The signed-in account the figures belong to, when the engine names it;
   * null when it does not (records of 0.2.0 and earlier have none either).
   */
  account: string | null
  /** The desktop app's id of this session (`local_…`), or null outside the app (lineage.ts). */
  host: string | null
  /** The app's id of the session that started this one, read from its first message, or null. */
  parent: string | null
  /** The session's title in the desktop app's sidebar, read from its transcript, or null. */
  title: string | null
  /**
   * This record has taken over, once, what the session's earlier record held
   * (twins.ts): a compaction's continuation or a `/clear` starts a new record
   * of the same desktop-app session.
   */
  joined: boolean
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
    account: null,
    host: null,
    parent: null,
    title: null,
    joined: false,
  }
}

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
const isNumOrNull = (x: unknown): x is number | null => x === null || isNum(x)
const isTriple = (x: unknown): boolean => Array.isArray(x) && x.length === 3 && x.every(isNum)
const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)

function isBar(x: unknown): x is BarRec {
  return (
    isObj(x) &&
    isNumOrNull(x.cur) &&
    isNum(x.seenAt) &&
    isNum(x.usd) &&
    Array.isArray(x.segs) &&
    x.segs.every(isTriple) &&
    Array.isArray(x.obs) &&
    x.obs.every(isTriple)
  )
}

/**
 * A record read from the store, or null when it is not one this version can
 * use. Everything the figures and the decisions read is checked, down to each
 * reading: one broken record would otherwise fail every session's count.
 */
export function asRec(value: unknown): Rec | null {
  if (!isObj(value)) return null
  const r = value
  if (r.v !== 1 || typeof r.sid !== 'string' || r.sid === '') return null
  if (!isObj(r.bars) || !isBar(r.bars.all) || !isBar(r.bars.fable)) return null
  if (!(r.week === null || typeof r.week === 'string') || !isNumOrNull(r.resetsAt)) return null
  if (!isNum(r.updatedAt) || !isNumOrNull(r.lastCost) || !isNum(r.extra) || !isNum(r.warned)) return null
  const q = r.quota
  if (q !== null && !(isObj(q) && (q.unit === 'pct' || q.unit === 'usd') && isNum(q.value))) return null
  const res = r.reserve
  if (res !== null && !(isObj(res) && isNum(res.granted) && isNum(res.base))) return null
  return {
    ...(r as unknown as Rec),
    // what only labels or flags: a safe value rather than a refusal
    cwd: typeof r.cwd === 'string' ? r.cwd : '',
    head: typeof r.head === 'string' ? r.head : '',
    weekWarned: r.weekWarned === true,
    stopped: r.stopped === true,
    account: typeof r.account === 'string' && r.account !== '' ? r.account : null,
    host: asHostId(r.host),
    parent: asHostId(r.parent),
    title: typeof r.title === 'string' && r.title.trim() !== '' ? r.title.trim().slice(0, 200) : null,
    joined: r.joined === true,
  }
}

/** A record of this version's shape that `asRec` refuses: safe to remove. One of another version is not. */
export function isBrokenRec(value: unknown): boolean {
  return isObj(value) && value.v === 1 && asRec(value) === null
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
  emptyWeek(rec)
  return true
}

/**
 * What belongs to one week of one account: the bars, what was added, the
 * warnings shown, a block's stop. The quota stays.
 */
function emptyWeek(rec: Rec): void {
  rec.bars = { all: bar(), fable: bar() }
  rec.extra = 0
  rec.reserve = null
  rec.warned = 0
  rec.weekWarned = false
  rec.stopped = false
}

/**
 * Stamps the record with the signed-in account. A record that changes account
 * starts over, its week included: the other account's bars, and a reset time
 * that would refuse this account's readings as an older week. An unknown id
 * (withheld, not read yet) changes nothing; a record without one is only stamped.
 */
export function switchAccount(rec: Rec, id: string | null): boolean {
  if (!id || rec.account === id) return false
  const before = rec.account
  rec.account = id
  if (before === null) return false
  rec.week = null
  rec.resetsAt = null
  emptyWeek(rec)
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
