// Where a session stands: against its own quota, and against the week all the
// sessions here share. Computed from the figures each time, never stored: a
// block lasts only as long as the figures behind it.

import type { BarKey, Rec } from './record'
import type { Figures } from './points'

export type Config = {
  /** The first warning under the default quota, in points of the plan. */
  warnPct: number
  /** The default quota, in points of the plan. */
  blockPct: number
  /** Points of the week kept for claude.ai, other devices and surprises. */
  reservePct: number
  /** Whether the sessions share the week: together they stop at 100 - reservePct. */
  weekCap: boolean
  /** A week figure older than this does not block (ms). */
  staleMs: number
}

export const DEFAULTS: Config = { warnPct: 5, blockPct: 10, reservePct: 10, weekCap: true, staleMs: 30 * 60 * 1000 }

/** Where `/budget default` keeps the default quota, beside the sessions' `s:` records. */
export const DEFAULT_KEY = 'default'

/** A default quota read from the store, or null when there is none or it is not one a session can use. */
export function asDefault(value: unknown): number | null {
  if (!value || typeof value !== 'object') return null
  const pct = (value as { pct?: unknown }).pct
  return typeof pct === 'number' && Number.isFinite(pct) && pct > 0 && pct <= 100 ? pct : null
}

/**
 * The settings with the default quota set by `/budget default`: it replaces
 * block_pct until reset, and the first warning comes at half of it.
 */
export function withDefault(cfg: Config, pct: number | null): Config {
  return pct === null ? cfg : { ...cfg, blockPct: pct, warnPct: pct / 2 }
}

export type WeekView = {
  used: number
  bar: BarKey
  ceiling: number
  left: number
  reached: boolean
  full: boolean
  /** Reserve points this session still has to spend. */
  spare: number
  reserveLeft: number
  /** The newest reading is too old to block on. */
  stale: boolean
  resetsAt: number | null
}

export type View = {
  /** What the session used, in the quota's unit. */
  used: number
  /** Its share of the plan in points, whatever the quota's unit. */
  pct: number
  limit: number
  unit: 'pct' | 'usd'
  custom: boolean
  warnAt: number
  /** 0 below the first warning, 1 past it, 2 past 90% of the quota. */
  level: number
  ownOver: boolean
  /** Whether the plan's bar has been read this week: without it a quota in points cannot be measured. */
  measured: boolean
  week: WeekView | null
  over: boolean
  bar: BarKey
  /** When the view was computed: what the reset's time left is counted from. */
  at: number
}

function sessionPct(rec: Rec, figs: Figures): { pct: number; bar: BarKey } {
  const s = figs.sessions[rec.sid]
  if (!s) return { pct: 0, bar: 'all' }
  return s.points.fable > s.points.all ? { pct: s.points.fable, bar: 'fable' } : { pct: s.points.all, bar: 'all' }
}

export function view(rec: Rec, figs: Figures, cfg: Config, now: number): View {
  const s = figs.sessions[rec.sid]
  const measured = figs.bars.all.value !== null || figs.bars.fable.value !== null
  const own = sessionPct(rec, figs)
  const q = rec.quota
  const unit = q?.unit ?? 'pct'
  const used = unit === 'usd' ? (s?.usd.all ?? rec.bars.all.usd) : own.pct
  const limit = (q ? q.value : cfg.blockPct) + rec.extra
  // the default quota warns at warnPct; one set by hand at half of it
  const warnAt = q ? 0.5 * limit : cfg.warnPct
  const level = (used >= warnAt ? 1 : 0) + (used >= 0.9 * limit ? 1 : 0)
  const ownOver = used >= limit && (unit === 'usd' || measured)

  let week: WeekView | null = null
  if (cfg.weekCap) {
    // the session is held by every bar it uses; one that used nothing yet by all of them
    const usedAny = (s?.usd.all ?? 0) > 0 || (s?.usd.fable ?? 0) > 0
    const ceiling = 100 - cfg.reservePct
    type Pick = { used: number; bar: BarKey; seenAt: number }
    let best: Pick | null = null
    // a bar past the ceiling with a fresh reading holds the week, even below a
    // higher one read long ago: the Fable bar is read again only with a plan card
    let held: Pick | null = null
    for (const key of ['all', 'fable'] as const) {
      const b = figs.bars[key]
      if (b.week === null) continue
      if (key === 'fable' && usedAny && !((s?.usd.fable ?? 0) > 0)) continue
      const p = { used: b.week, bar: key, seenAt: b.seenAt }
      if (!best || p.used > best.used) best = p
      if (p.used >= ceiling && now - p.seenAt <= cfg.staleMs && (!held || p.used > held.used)) held = p
    }
    if (held) best = held
    if (best) {
      const granted = rec.reserve?.granted ?? 0
      const spare = granted > 0 ? Math.max(0, granted - (own.pct - (rec.reserve?.base ?? 0))) : 0
      let others = 0
      for (const [sid, g] of Object.entries(figs.granted)) if (sid !== rec.sid) others += g
      const reached = best.used >= ceiling
      const stale = now - best.seenAt > cfg.staleMs
      week = {
        used: best.used,
        bar: best.bar,
        ceiling,
        left: Math.max(0, ceiling - best.used),
        reached,
        full: reached && spare <= 0 && !stale,
        spare,
        reserveLeft: Math.max(0, cfg.reservePct - others - granted),
        stale,
        resetsAt: figs.resetsAt,
      }
    }
  }
  return {
    used,
    pct: own.pct,
    limit,
    unit,
    custom: q !== null,
    warnAt,
    level,
    ownOver,
    measured,
    week,
    over: ownOver || (week?.full ?? false),
    bar: own.bar,
    at: now,
  }
}
