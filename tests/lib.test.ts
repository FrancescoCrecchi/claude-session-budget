// The pure parts: counting, sharing the bar, decisions, commands.
import { describe, expect, test } from 'claude-code/testing'

import { account, observeFable, type Step } from '../hooks/lib/account'
import { apply, parseArgs } from '../hooks/lib/command'
import { asHostId, briefTask, family, firstMessageFrom, forest, parentFrom, titleFrom, withoutBrief } from '../hooks/lib/lineage'
import { archivedFrom, deletedFrom, goneIn, sessionsDirs, spawnedFrom } from '../hooks/lib/gone'
import { figures, type Figures } from '../hooks/lib/points'
import { dataDirFor } from '../hooks/lib/paths'
import { DEFAULTS, view } from '../hooks/lib/quota'
import { asRec, newRec, weekOf, type Rec } from '../hooks/lib/record'
import { ranking } from '../hooks/lib/ranking'
import { adopt, asOne, isTwin } from '../hooks/lib/twins'
import { parseUsage } from '../hooks/lib/usage'

const RESET = '2026-12-06T21:00:00.000Z'
const NEXT_RESET = '2026-12-13T21:00:00.000Z'
const T0 = Date.parse('2026-12-02T09:00:00Z')
const MIN = 60_000

/** A session whose cost (as /cost totals it) we move by hand. */
function session(sid: string): { rec: Rec; cost: number } {
  const rec = newRec(sid, '/work', T0)
  rec.lastCost = 0
  return { rec, cost: 0 }
}

/** One request: `usd` more on the session's cost, and the bar the response reported. */
function step(s: { rec: Rec; cost: number }, at: number, usd: number, bar: number | null, extra: Partial<Step> = {}) {
  s.cost += usd
  return account(s.rec, {
    sent: at - 1000,
    now: at,
    cost: s.cost,
    priced: usd,
    model: 'claude-opus-5-5',
    advisorFable: false,
    reading: bar === null ? null : { value: bar, resetsAt: RESET },
    plan: true,
    fableValue: null,
    ...extra,
  })
}

describe('sharing the bar', () => {
  test('a move goes to the sessions in proportion to the cost they spent at the old value', () => {
    const a = session('a')
    const b = session('b')
    step(a, T0 + 1 * MIN, 8, 30)
    step(b, T0 + 2 * MIN, 4, 30)
    step(a, T0 + 3 * MIN, 1, 31) // spent at 30, then reads 31
    const f = figures([a.rec, b.rec], T0 + 4 * MIN)
    expect(f.bars.all.value).toBe(31)
    expect(Math.abs((f.sessions.a?.points.all ?? 0) - 9 / 13)).toBeLessThan(1e-9)
    expect(Math.abs((f.sessions.b?.points.all ?? 0) - 4 / 13)).toBeLessThan(1e-9)
    expect(f.bars.all.elsewhere).toBe(0)
  })

  test('a jump no session here could have made goes elsewhere, past one point', () => {
    // 30 for $6, seven idle hours, then 49 at the next response
    const a = session('a')
    step(a, T0, 6, 30)
    step(a, T0 + 7 * 60 * MIN, 0.1, 49)
    const f = figures([a.rec], T0 + 7 * 60 * MIN + 1)
    expect(f.bars.all.value).toBe(49)
    expect(Math.abs((f.sessions.a?.points.all ?? 0) - 1)).toBeLessThan(1e-9)
    expect(f.bars.all.elsewhere).toBe(18)
  })

  test('a move nobody here spent for goes elsewhere', () => {
    const a = session('a')
    step(a, T0, 0.5, 30)
    const b = session('b')
    step(b, T0 + MIN, 0.5, 32) // b first read 32: nobody here spent at 31
    step(a, T0 + 2 * MIN, 0.5, 32)
    const f = figures([a.rec, b.rec], T0 + 3 * MIN)
    // 30 -> 32: a spent at 30, gets one point; the second went elsewhere
    expect(Math.abs((f.sessions.a?.points.all ?? 0) - 1)).toBeLessThan(1e-9)
    expect(f.bars.all.elsewhere).toBe(1)
  })

  test('the tail counts once three points are shared, and all tails stay under one point', () => {
    const a = session('a')
    const b = session('b')
    let t = T0
    for (let v = 20; v < 24; v++) {
      step(a, (t += MIN), 10, v) // all from a
    }
    const before = figures([a.rec, b.rec], (t += MIN))
    expect(before.bars.all.rate).not.toBeNull()
    // $20 at 20 (the first request too), $10 at 21 and at 22: three points for $40
    expect(Math.abs((before.bars.all.rate ?? 0) - 3 / 40)).toBeLessThan(1e-9)
    // at 23 now: a spent $10 there, b spends $30
    step(b, (t += MIN), 30, 23)
    const f = figures([a.rec, b.rec], (t += MIN))
    expect(f.bars.all.value).toBe(23)
    const tails = (f.sessions.a?.tail.all ?? 0) + (f.sessions.b?.tail.all ?? 0)
    expect(tails).toBeLessThan(1)
    expect(Math.abs((f.bars.all.week ?? 0) - (23 + tails))).toBeLessThan(1e-9)
  })
})

describe('restarts and weeks', () => {
  test('a late response does not restart the week', () => {
    const a = session('a')
    const b = session('b')
    step(a, T0 + 1 * MIN, 1, 30)
    step(a, T0 + 6 * MIN, 1, 31)
    // b's request left before a read 31, and came back after with an old, low value
    step(b, T0 + 7 * MIN, 1, 20, { sent: T0 + 2 * MIN })
    const f = figures([a.rec, b.rec], T0 + 8 * MIN)
    expect(f.bars.all.restarts).toHaveLength(0)
    expect(f.bars.all.value).toBe(31)
  })

  test('one low reading, not confirmed by the next, does not restart the week', () => {
    const a = session('a')
    const b = session('b')
    step(a, T0 + 1 * MIN, 1, 45)
    step(b, T0 + 3 * MIN, 1, 2)
    step(a, T0 + 5 * MIN, 1, 45)
    const f = figures([a.rec, b.rec], T0 + 6 * MIN)
    expect(f.bars.all.restarts).toHaveLength(0)
    expect(f.bars.all.value).toBe(45)
  })

  test('two low readings sent after the high one restart the week', () => {
    const a = session('a')
    const b = session('b')
    step(a, T0 + 1 * MIN, 5, 44)
    step(a, T0 + 2 * MIN, 5, 45)
    step(b, T0 + 3 * MIN, 1, 2)
    step(a, T0 + 4 * MIN, 1, 3)
    const f = figures([a.rec, b.rec], T0 + 5 * MIN)
    expect(f.bars.all.restarts).toHaveLength(1)
    expect(f.bars.all.value).toBe(3)
    // the points of the old epoch are gone
    expect(f.sessions.a?.points.all ?? 0).toBeLessThan(1.01)
  })

  test('a session alone confirms a restart with its next request', () => {
    const a = session('a')
    step(a, T0 + 1 * MIN, 5, 45)
    step(a, T0 + 2 * MIN, 1, 2)
    expect(figures([a.rec], T0 + 3 * MIN).bars.all.restarts).toHaveLength(0)
    step(a, T0 + 4 * MIN, 1, 2)
    const f = figures([a.rec], T0 + 5 * MIN)
    expect(f.bars.all.restarts).toHaveLength(1)
    expect(f.bars.all.value).toBe(2)
  })

  test('a session that sees the whole week keeps every move', () => {
    const a = session('a')
    let t = T0
    for (let v = 0; v <= 90; v++) step(a, (t += MIN), 10, v)
    const f = figures([a.rec], (t += MIN))
    expect(f.bars.all.value).toBe(90)
    expect(f.bars.all.elsewhere).toBe(0)
    expect(Math.abs((f.sessions.a?.points.all ?? 0) - 90)).toBeLessThan(1)
  })

  test('a week that has ended counts for nothing, without waiting for a reading', () => {
    const a = session('a')
    step(a, T0, 50, 80)
    const f = figures([a.rec], Date.parse(RESET) + MIN)
    expect(f.bars.all.value).toBeNull()
    expect(f.sessions.a).toBeUndefined()
  })

  test('a new week ends the block the session was stopped by', () => {
    const a = session('a')
    step(a, T0, 5, 40)
    a.rec.stopped = true
    step(a, Date.parse(RESET) + MIN, 1, 0, { reading: { value: 0, resetsAt: NEXT_RESET } })
    expect(a.rec.stopped).toBe(false)
  })

  test("a reading of the next week empties the record but keeps the quota", () => {
    const a = session('a')
    step(a, T0, 5, 40)
    a.rec.quota = { unit: 'pct', value: 25 }
    a.rec.extra = 5
    step(a, Date.parse(RESET) + MIN, 1, 0, { reading: { value: 0, resetsAt: NEXT_RESET } })
    expect(a.rec.week).toBe(weekOf(NEXT_RESET)?.id ?? 'x')
    expect(a.rec.extra).toBe(0)
    expect(a.rec.quota).toEqual({ unit: 'pct', value: 25 })
    expect(a.rec.bars.all.usd).toBe(1)
  })
})

describe('two accounts on one computer', () => {
  // made-up ids; another account's week resets at another time
  const A = 'acct-a'
  const B = 'acct-b'
  const OTHER_RESET = '2026-12-05T08:00:00.000Z'

  function inWeek(sid: string, reset: string, values: number[], end: number, account: string | null): Rec {
    const s = session(sid)
    let t = end - values.length * MIN
    for (const value of values) step(s, (t += MIN), 10, null, { reading: { value, resetsAt: reset } })
    s.rec.account = account
    return s.rec
  }

  test('a session counts only the records of its own account, whichever wrote last', () => {
    const a = inWeek('a', RESET, [70, 71, 72], T0, A)
    const b = inWeek('b', OTHER_RESET, [1, 2, 3], T0 + MIN, B) // the newest record
    const fa = figures([a, b], T0 + 2 * MIN, { sid: 'a', account: A })
    expect(fa.bars.all.value).toBe(72)
    expect(fa.sessions.b).toBeUndefined()
    const fb = figures([a, b], T0 + 2 * MIN, { sid: 'b', account: B })
    expect(fb.bars.all.value).toBe(3)
    expect(fb.sessions.a).toBeUndefined()
    // a new session of account A, before its first reading: the week of A's records
    const c = newRec('c', '/work', T0)
    c.account = A
    expect(figures([a, b, c], T0 + 2 * MIN, { sid: 'c', account: A }).bars.all.value).toBe(72)
  })

  test("in the same week, another account's record never counts", () => {
    const a = inWeek('a', RESET, [30, 31], T0, A)
    const b = inWeek('b', RESET, [50, 51], T0 + MIN, B)
    const f = figures([a, b], T0 + 2 * MIN, { sid: 'a', account: A })
    expect(f.bars.all.value).toBe(31)
    expect(f.sessions.b).toBeUndefined()
  })

  test('without an account id, a session keeps to its own week, not the newest record', () => {
    const a = inWeek('a', RESET, [70, 71, 72], T0, null)
    const b = inWeek('b', OTHER_RESET, [1, 2, 3], T0 + MIN, null)
    expect(figures([a, b], T0 + 2 * MIN, { sid: 'a', account: null }).bars.all.value).toBe(72)
    expect(figures([a, b], T0 + 2 * MIN, { sid: 'b', account: null }).bars.all.value).toBe(3)
    // a new session with no id and no reading yet has no figures: nothing to stop it on
    const c = newRec('c', '/work', T0)
    const fc = figures([a, b, c], T0 + 2 * MIN, { sid: 'c', account: null })
    expect(fc.bars.all.value).toBeNull()
    expect(fc.week).toBeNull()
  })

  test('records without an account (an older version, an engine that withholds the id) count in the same week', () => {
    const a = inWeek('a', RESET, [70, 71], T0, A)
    const old = inWeek('old', RESET, [71, 72], T0 + MIN, null)
    const f = figures([a, old], T0 + 2 * MIN, { sid: 'a', account: A })
    expect(f.bars.all.value).toBe(72)
    expect(f.sessions.old).toBeDefined()
  })
})

describe('records read from the store', () => {
  test('a record the figures cannot use is refused, however deep the fault', () => {
    const good = session('a')
    step(good, T0, 10, 30)
    const copy = (): Record<string, unknown> => JSON.parse(JSON.stringify(good.rec))
    expect(asRec(copy())).not.toBeNull()
    // written by 0.2.0: no account
    const old = copy()
    delete old.account
    expect(asRec(old)?.account).toBeNull()

    const broken: unknown[] = [
      { v: 1, sid: 'x', bars: { all: {}, fable: {} } },
      { ...copy(), bars: { all: { ...good.rec.bars.all, obs: undefined }, fable: good.rec.bars.fable } },
      { ...copy(), bars: { all: { ...good.rec.bars.all, segs: [[30, 'ten', T0]] }, fable: good.rec.bars.fable } },
      { ...copy(), bars: { all: good.rec.bars.all, fable: { ...good.rec.bars.fable, usd: null } } },
      { ...copy(), updatedAt: 'yesterday' },
      { ...copy(), resetsAt: '2026-12-06' },
      { ...copy(), quota: { unit: 'pct' } },
      { ...copy(), reserve: { granted: 3 } },
      { ...copy(), extra: null },
      null,
      'text',
    ]
    for (const b of broken) expect(asRec(b)).toBeNull()
  })
})

describe('counting', () => {
  test("the session's cost is the authority: what the steps leave out still counts", () => {
    const a = session('a')
    a.cost = 0
    a.rec.lastCost = 0
    const counted = account(a.rec, {
      sent: T0, now: T0 + 1, cost: 1.044, priced: 0.666, model: 'claude-opus-5-5', advisorFable: false,
      reading: { value: 30, resetsAt: RESET }, plan: true, fableValue: null,
    })
    expect(Math.abs(counted.usd - 1.044)).toBeLessThan(1e-9)
    expect(counted.fable).toBe(0)
  })

  test("an advisor step's extra cost goes to Fable when the advisor is Fable", () => {
    const a = session('a')
    const counted = account(a.rec, {
      sent: T0, now: T0 + 1, cost: 3.2, priced: 0.15, model: 'claude-opus-5-5', advisorFable: true,
      reading: { value: 30, resetsAt: RESET }, plan: true, fableValue: 9,
    })
    expect(Math.abs(counted.fable - 3.05)).toBeLessThan(1e-9)
    expect(a.rec.bars.fable.segs[0]?.[0]).toBe(9)
  })

  test('a cost that went down (/clear, a resumed total) counts no more than the request', () => {
    const a = session('a')
    a.rec.lastCost = 10
    const counted = account(a.rec, {
      sent: T0, now: T0 + 1, cost: 3, priced: 0.5, model: 'claude-opus-5-5', advisorFable: false,
      reading: { value: 30, resetsAt: RESET }, plan: true, fableValue: null,
    })
    expect(counted.usd).toBe(0.5)
    expect(a.rec.lastCost).toBe(3)
  })

  test('a Fable window that resets at another time leaves the week and the all-models bar alone', () => {
    const a = session('a')
    step(a, T0, 5, 30)
    step(a, T0 + MIN, 5, 31)
    const week = a.rec.week
    // the Fable window resets three hours after the all-models one
    observeFable(a.rec, 12, '2026-12-07T00:00:00.000Z', T0 + 2 * MIN)
    expect(a.rec.week).toBe(week)
    expect(a.rec.bars.all.obs).toHaveLength(2)
    expect(a.rec.bars.all.usd).toBe(10)
    expect(a.rec.bars.fable.cur).toBe(12)
    // the next all-models reading still counts
    step(a, T0 + 3 * MIN, 5, 32)
    expect(a.rec.bars.all.obs).toHaveLength(3)
    expect(figures([a.rec], T0 + 4 * MIN).bars.all.value).toBe(32)
  })

  test('a Fable card after the week has ended moves the record to the new week', () => {
    const a = session('a')
    step(a, T0, 5, 80)
    observeFable(a.rec, 1, NEXT_RESET, Date.parse(RESET) + MIN)
    expect(a.rec.week).toBe(weekOf(NEXT_RESET)?.id ?? 'x')
    expect(a.rec.bars.fable.cur).toBe(1)
    expect(a.rec.bars.all.usd).toBe(0)
  })

  test('a week first named by a Fable card gives way to the all-models one', () => {
    const a = session('a')
    observeFable(a.rec, 12, '2026-12-07T00:00:00.000Z', T0) // later than RESET
    step(a, T0 + MIN, 5, 30)
    expect(a.rec.week).toBe(weekOf(RESET)?.id ?? 'x')
    expect(a.rec.bars.all.cur).toBe(30)
    expect(a.rec.bars.fable.cur).toBe(12)
  })

  test('a Fable reading goes on the Fable bar, and its moves are shared like the other', () => {
    const a = session('a')
    observeFable(a.rec, 9, '2026-12-06T20:59:59.685Z', T0)
    step(a, T0 + MIN, 3, 30, { model: 'claude-fable-5-2', fableValue: 9 })
    observeFable(a.rec, 10, '2026-12-06T20:59:59.685Z', T0 + 2 * MIN)
    const f = figures([a.rec], T0 + 3 * MIN)
    expect(f.bars.fable.value).toBe(10)
    expect(Math.abs((f.sessions.a?.points.fable ?? 0) - 1)).toBeLessThan(1e-9)
  })
})

function figs(points: number, week: number | null, seenAt = T0, extra: Partial<Figures> = {}): Figures {
  const bar = { value: week === null ? null : Math.floor(week), week, rate: 0.1, shared: 3, elsewhere: 0, epochStart: -Infinity, restarts: [], seenAt }
  return {
    week: 'w',
    resetsAt: Date.parse(RESET),
    bars: { all: bar, fable: { ...bar, value: null, week: null } },
    sessions: { a: { points: { all: points, fable: 0 }, tail: { all: 0, fable: 0 }, usd: { all: points * 10, fable: 0 } } },
    granted: {},
    ...extra,
  }
}

describe('decisions', () => {
  const rec = () => newRec('a', '/work', T0)

  test('the default quota warns at 5 and 9, and stops at 10', () => {
    expect(view(rec(), figs(4.9, 40), DEFAULTS, T0).level).toBe(0)
    expect(view(rec(), figs(5, 40), DEFAULTS, T0).level).toBe(1)
    expect(view(rec(), figs(9, 40), DEFAULTS, T0).level).toBe(2)
    const v = view(rec(), figs(10, 40), DEFAULTS, T0)
    expect(v.ownOver).toBe(true)
    expect(v.over).toBe(true)
  })

  test('a quota set by hand warns at half of it', () => {
    const r = rec()
    r.quota = { unit: 'pct', value: 30 }
    expect(view(r, figs(14, 40), DEFAULTS, T0).level).toBe(0)
    expect(view(r, figs(15, 40), DEFAULTS, T0).level).toBe(1)
    expect(view(r, figs(25, 40), DEFAULTS, T0).over).toBe(false)
  })

  test('the week stops every session at 90, unless the reading is stale', () => {
    const full = view(rec(), figs(1, 90), DEFAULTS, T0 + MIN)
    expect(full.week?.full).toBe(true)
    expect(full.over).toBe(true)
    const stale = view(rec(), figs(1, 90), DEFAULTS, T0 + 31 * MIN)
    expect(stale.week?.stale).toBe(true)
    expect(stale.over).toBe(false)
  })

  test('a stale Fable reading above a fresh all-models one past the cap does not lift the cap', () => {
    // all models read 91 a minute ago; Fable read 95 when a plan card was last read, 40 minutes ago
    const f = figs(1, 91, T0)
    f.bars.fable = { ...f.bars.all, value: 95, week: 95, seenAt: T0 - 39 * MIN }
    const s = f.sessions.a
    if (s) s.usd.fable = 2 // the session used Fable
    const v = view(rec(), f, DEFAULTS, T0 + MIN)
    expect(v.week?.bar).toBe('all')
    expect(v.week?.full).toBe(true)
    expect(v.over).toBe(true)
    // both stale: not stopped
    expect(view(rec(), f, DEFAULTS, T0 + 31 * MIN).over).toBe(false)
  })

  test('a session with no plan reading cannot be measured in points and is not stopped', () => {
    const f = figs(0, null)
    const v = view(rec(), f, DEFAULTS, T0)
    expect(v.measured).toBe(false)
    expect(v.over).toBe(false)
  })
})

describe('commands', () => {
  test('parses what the hook plugin accepted', () => {
    expect(parseArgs('')).toEqual({ kind: 'status' })
    expect(parseArgs('status')).toEqual({ kind: 'status' })
    expect(parseArgs('status all')).toEqual({ kind: 'status', all: true })
    expect(parseArgs('ALL')).toEqual({ kind: 'status', all: true })
    expect(parseArgs('status everything').kind).toBe('unknown')
    expect(parseArgs('help')).toEqual({ kind: 'help' })
    expect(parseArgs('reset')).toEqual({ kind: 'reset' })
    expect(parseArgs('25%')).toEqual({ kind: 'set', value: 25, unit: 'pct' })
    expect(parseArgs('+5%')).toEqual({ kind: 'add', value: 5, unit: 'pct' })
    expect(parseArgs('+ 2,5')).toEqual({ kind: 'add', value: 2.5, unit: null })
    expect(parseArgs('$250')).toEqual({ kind: 'set', value: 250, unit: 'usd' })
    expect(parseArgs('+50$')).toEqual({ kind: 'add', value: 50, unit: 'usd' })
    expect(parseArgs('lots').kind).toBe('unknown')
  })

  test('+N adds to the quota for this week; past the week cap it takes from the reserve', () => {
    const r = newRec('a', '/work', T0)
    const open = figs(10, 40)
    expect(apply({ kind: 'add', value: 5, unit: 'pct' }, r, view(r, open, DEFAULTS, T0), open, { usdQuotas: false })).toContain('Done')
    expect(r.extra).toBe(5)
    expect(r.reserve).toBeNull()

    const full = figs(2, 91)
    const lead = apply({ kind: 'add', value: 3, unit: 'pct' }, r, view(r, full, DEFAULTS, T0), full, { usdQuotas: false })
    expect(lead).toContain('reserve')
    expect(r.reserve?.granted).toBe(3)
    expect(view(r, full, DEFAULTS, T0).over).toBe(false)
  })

  test('the reserve cannot be overdrawn', () => {
    const r = newRec('a', '/work', T0)
    const full = figs(2, 91, T0, { granted: { b: 8 } })
    const lead = apply({ kind: 'add', value: 5, unit: 'pct' }, r, view(r, full, DEFAULTS, T0), full, { usdQuotas: false })
    expect(lead).toContain('Not applied')
    expect(r.reserve).toBeNull()
  })

  test('a dollar quota is refused where the plan is read', () => {
    const r = newRec('a', '/work', T0)
    const f = figs(2, 40)
    expect(apply({ kind: 'set', value: 250, unit: 'usd' }, r, view(r, f, DEFAULTS, T0), f, { usdQuotas: false })).toContain('Not applied')
    expect(r.quota).toBeNull()
  })
})

test('reads the plan card of the desktop app', () => {
  const card = {
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          plan: {
            windows: [
              { label: 'Weekly · all models', percentUsed: 30, resetsAt: '2026-12-06T20:59:59.685Z' },
              { label: 'Weekly · Fable', percentUsed: 9, resetsAt: '2026-12-06T20:59:59.685Z' },
            ],
          },
        }),
      },
    ],
  }
  expect(parseUsage(card)).toEqual({
    all: { value: 30, resetsAt: '2026-12-06T20:59:59.685Z' },
    fable: { value: 9, resetsAt: '2026-12-06T20:59:59.685Z' },
  })
  expect(weekOf('2026-12-06T20:59:59.685Z')?.id).toBe(weekOf(RESET)?.id ?? 'x')
})

describe('dataDirFor', () => {
  test('a marketplace install: the folder the engine names', () => {
    expect(dataDirFor('/home/someone/.claude/plugins/cache/claude-session-budget/session-budget/0.1.1')).toBe(
      '/home/someone/.claude/plugins/data/session-budget-claude-session-budget',
    )
    expect(dataDirFor('/tmp/cfg/plugins/cache/mkt/session-budget/0.1.1/')).toBe('/tmp/cfg/plugins/data/session-budget-mkt')
  })
  test('a folder loaded in place: none', () => {
    expect(dataDirFor('/home/someone/src/claude-session-budget')).toBe('')
    expect(dataDirFor('')).toBe('')
  })
})

describe('lineage', () => {
  const NOTES = '/Users/someone/Library/Application Support/Claude/side-session-notes'
  const line = (id: string) => `Shared notes folder for this group of sessions (outside the repo; read siblings' notes there): ${NOTES}/${id}`

  test("the parent is the app's notes line, the last one, not a folder the brief names in its prose", () => {
    const text = `Read \`${NOTES}/local_aaaa-1/review.md\` first.\n\n${line('local_bbbb-2')}`
    expect(parentFrom(text)).toBe('local_bbbb-2')
    expect(parentFrom(`${line('local_aaaa-1')}\n\nmore\n${line('local_bbbb-2')}\n`)).toBe('local_bbbb-2')
  })

  test('no app line, or one in other words, names no parent', () => {
    expect(parentFrom(`see ${NOTES}/local_aaaa-1`)).toBeNull()
    expect(parentFrom(`> ${line('local_aaaa-1')}`)).toBeNull()
    expect(parentFrom(`${line('local_aaaa-1')}/notes.md`)).toBeNull()
    expect(parentFrom('')).toBeNull()
  })

  test('a side session is named by its task, not by the background', () => {
    const brief = `Background (from the session that started this one):\nThe review found two bugs.\n\nTask:\nFix them in \`api-server\`.\n\n${line('local_bbbb-2')}`
    expect(briefTask(brief)?.startsWith('Fix them in `api-server`.\n\nShared notes folder')).toBe(true)
    expect(briefTask('Task:\nnot a brief')).toBeNull()
    expect(briefTask('Background (from the session that started this one): no task line')).toBeNull()
    expect(withoutBrief('Background (from the session that started this one): The review found')).toBe('The review found')
    expect(withoutBrief('fix the login bug')).toBe('fix the login bug')
  })

  test("only the app's ids are kept", () => {
    expect(asHostId('local_0c1d0000-0000-4000-8000-000000000003')).toBe('local_0c1d0000-0000-4000-8000-000000000003')
    for (const bad of [undefined, null, '', 'local_', 'cse_1234', 'local_a b', 'local_../x', 42]) expect(asHostId(bad)).toBeNull()
  })
})

describe('family', () => {
  type N = { sid: string; host: string | null; parent: string | null; pts: number }
  const n = (sid: string, host: string | null, parent: string | null, pts = 1): N => ({ sid, host, parent, pts })
  const byPts = (a: N, b: N) => b.pts - a.pts
  const shape = (rows: { rec: N; depth: number }[]) => rows.map(r => `${r.depth}:${r.rec.sid}`)

  test('each session is followed by the ones it started, the larger first, at any depth', () => {
    const me = n('me', 'local_me', null)
    const others = [
      n('small', 'local_small', 'local_me', 1),
      n('big', 'local_big', 'local_me', 5),
      n('grandkid', 'local_gk', 'local_big', 2),
      n('stranger', 'local_x', null, 9),
    ]
    expect(shape(family(me, others, byPts))).toEqual(['0:me', '1:big', '2:grandkid', '1:small'])
  })

  test("a session's other records come with it; one whose parent has no record is left out", () => {
    const me = n('me', 'local_me', null)
    const others = [n('me-before-clear', 'local_me', null), n('kid', 'local_kid', 'local_me'), n('orphan', 'local_o', 'local_gone')]
    expect(shape(family(me, others, byPts))).toEqual(['0:me', '0:me-before-clear', '1:kid'])
  })

  test('a loop in the links stops where it comes back', () => {
    const me = n('a', 'local_a', 'local_b')
    const others = [n('b', 'local_b', 'local_a'), n('c', 'local_c', 'local_b')]
    expect(shape(family(me, others, byPts))).toEqual(['0:a', '1:b', '2:c'])
  })

  test('outside the desktop app a session is alone', () => {
    expect(shape(family(n('me', null, null), [n('kid', 'local_k', null)], byPts))).toEqual(['0:me'])
  })

  test('every session: a tree for each one that no other here started', () => {
    const recs = [
      n('kid', 'local_kid', 'local_top', 1),
      n('top', 'local_top', null, 2),
      n('grandkid', 'local_gk', 'local_kid', 4),
      n('solo', 'local_solo', null, 9),
      // its parent has no record here: a tree of its own
      n('orphan', 'local_o', 'local_gone', 3),
      n('terminal', null, null, 1),
    ]
    expect(forest(recs, byPts).map(shape)).toEqual([['0:solo'], ['0:orphan'], ['0:top', '1:kid', '2:grandkid'], ['0:terminal']])
  })

  test("every session: a session's records stay together, under its parent if any of them names one", () => {
    const recs = [
      // the record after a compaction read the parent; the one before it never did, and used more
      n('kid-before', 'local_kid', null, 8),
      n('kid-after', 'local_kid', 'local_top', 1),
      n('top', 'local_top', null, 2),
    ]
    expect(forest(recs, byPts).map(shape)).toEqual([['0:top', '1:kid-after', '1:kid-before']])
  })

  test('every session: the sessions of a loop in the links are listed once, after the others', () => {
    const recs = [n('a', 'local_a', 'local_b', 5), n('b', 'local_b', 'local_a', 1), n('own', 'local_own', 'local_own', 2), n('solo', 'local_solo', null, 1)]
    expect(forest(recs, byPts).map(shape)).toEqual([['0:own'], ['0:solo'], ['0:a', '1:b']])
    expect(forest([], byPts)).toEqual([])
  })
})

describe('the title from the transcript', () => {
  const rec = (o: object) => JSON.stringify(o)
  test("the last custom-title record, as the sidebar shows it", () => {
    const text = [
      'ion":"half a line cut by the range"}',
      rec({ type: 'custom-title', customTitle: 'Fix the login', sessionId: 'x' }),
      rec({ type: 'user', message: { content: 'say "custom-title" here' } }),
      rec({ type: 'custom-title', customTitle: '  Fix the login\n form ', sessionId: 'x' }),
      rec({ type: 'assistant', message: { content: 'ok' } }),
      '',
    ].join('\n')
    expect(titleFrom(text)).toBe('Fix the login form')
  })

  test('none, or one in another shape, gives none', () => {
    expect(titleFrom('')).toBeNull()
    expect(titleFrom(rec({ type: 'user', message: { content: '"custom-title"' } }))).toBeNull()
    expect(titleFrom(rec({ type: 'custom-title', customTitle: '   ' }))).toBeNull()
    expect(titleFrom(rec({ type: 'custom-title', title: 'renamed field' }))).toBeNull()
    expect(titleFrom('{"type":"custom-title","customTitle":"cut')).toBeNull()
  })
})


describe('one app session, several records', () => {
  /** A record of the app session `host`, as `/budget status` reads it. */
  const rec = (sid: string, host: string | null, more: Partial<Rec> = {}): Rec => ({ ...newRec(sid, '/work', T0), host, ...more })
  /** Figures that give each record `[all, fable]` points and $10 a point. */
  const figsOf = (pts: Record<string, [number, number]>): Figures => {
    const f = figures([], T0)
    const sessions: Figures['sessions'] = {}
    for (const [sid, [all, fable]] of Object.entries(pts)) {
      sessions[sid] = { points: { all, fable }, tail: { all: 0, fable: 0 }, usd: { all: all * 10, fable: fable * 10 } }
    }
    return { ...f, bars: { ...f.bars, all: { ...f.bars.all, value: 40 } }, sessions }
  }

  test('only records with the same app id are one session', () => {
    expect(isTwin(rec('a', 'local_x'), rec('b', 'local_x'))).toBe(true)
    expect(isTwin(rec('a', 'local_x'), rec('b', 'local_y'))).toBe(false)
    expect(isTwin(rec('a', null), rec('b', null))).toBe(false)
    expect(isTwin(rec('a', 'local_x'), rec('a', 'local_x'))).toBe(false)
  })

  test('the quota is measured on the records added up bar by bar, then the larger bar', () => {
    const me = rec('me', 'local_x')
    const before = rec('before', 'local_x')
    const f = figsOf({ me: [3, 0], before: [1, 3], stranger: [9, 0] })
    const v = view(me, asOne(f, me, [before, rec('stranger', 'local_y')]), DEFAULTS, T0)
    // 3 + 1 on the all-models bar against 0 + 3 on Fable: 4, not 3 + 3
    expect(v.pct).toBe(4)
    expect(v.bar).toBe('all')
    // and the ranking's row for this session says the same
    expect(ranking(me, [before], f, 10, false).rows[0]).toMatchObject({ points: 4, usd: 40, isSelf: true })
    // without another record, the figures are the session's own
    expect(asOne(f, me, [rec('stranger', 'local_y')])).toBe(f)
  })

  test("a new record takes over the newest earlier one's quota, links, and week", () => {
    const now = T0
    const week = { week: '2026-12-06T21:00:00.000Z', resetsAt: Date.parse(RESET) }
    const older = rec('older', 'local_x', { updatedAt: T0 - 9 * MIN, quota: { unit: 'pct', value: 30 } })
    const newer = rec('newer', 'local_x', {
      ...week,
      updatedAt: T0 - MIN,
      quota: { unit: 'pct', value: 20 },
      extra: 5,
      reserve: { granted: 2, base: 7 },
      warned: 1,
      weekWarned: true,
      parent: 'local_top',
      title: 'Budget per session',
      head: 'plan the budget',
    })
    const me = rec('me', 'local_x')
    expect(adopt(me, [older, newer, rec('stranger', 'local_y', { quota: { unit: 'pct', value: 50 } })], now)?.sid).toBe('newer')
    expect(me).toMatchObject({
      joined: true,
      quota: { unit: 'pct', value: 20 },
      parent: 'local_top',
      title: 'Budget per session',
      // its own first message is still to come
      head: '',
      ...week,
      extra: 5,
      reserve: { granted: 2, base: 7 },
      warned: 1,
      weekWarned: true,
    })
    // copies: the earlier record is not changed through the new one
    me.reserve!.granted = 9
    expect(newer.reserve?.granted).toBe(2)
  })

  test("a record with a week of its own, or an earlier one of a week that ended, takes over no week's figures", () => {
    const week = { week: '2026-12-06T21:00:00.000Z', resetsAt: Date.parse(RESET) }
    const before = rec('before', 'local_x', { ...week, extra: 5, quota: { unit: 'pct', value: 20 } })
    const mine = rec('me', 'local_x', { ...week, extra: 1, quota: { unit: 'pct', value: 15 } })
    adopt(mine, [before], T0)
    expect(mine).toMatchObject({ extra: 1, quota: { unit: 'pct', value: 15 } })
    const fresh = rec('fresh', 'local_x')
    adopt(fresh, [{ ...before, resetsAt: T0 - 1 }], T0)
    expect(fresh).toMatchObject({ week: null, extra: 0, quota: { unit: 'pct', value: 20 } })
  })

  test('with no earlier record, or outside the app, nothing is taken over', () => {
    const me = rec('me', null)
    expect(adopt(me, [rec('other', null, { quota: { unit: 'pct', value: 20 } })], T0)).toBeNull()
    expect(me).toMatchObject({ joined: true, quota: null })
  })

  test('the reserve counts once per app session, under this session when it is one of its records', () => {
    const a = session('a')
    const b = session('b')
    const c = session('c')
    step(a, T0 + 1 * MIN, 8, 30)
    step(b, T0 + 2 * MIN, 4, 30)
    step(c, T0 + 3 * MIN, 4, 30)
    a.rec.host = 'local_x'
    b.rec.host = 'local_x'
    a.rec.reserve = { granted: 3, base: 1 }
    b.rec.reserve = { granted: 3, base: 1 }
    c.rec.reserve = { granted: 2, base: 0 }
    expect(figures([a.rec, b.rec, c.rec], T0 + 4 * MIN, { sid: 'a', account: null }).granted).toEqual({ a: 3, c: 2 })
    // seen from another session, under the newest record
    expect(figures([a.rec, b.rec, c.rec], T0 + 4 * MIN, { sid: 'c', account: null }).granted).toEqual({ b: 3, c: 2 })
  })

  test("the ranking shows a session's records as one row, and counts the rest by session", () => {
    const me = rec('me', 'local_me', { title: 'Budget per session' })
    const others = [
      rec('kid', 'local_kid', { parent: 'local_me', head: 'fix the login form', updatedAt: T0 - 9 * MIN, cwd: '/home/someone/api-server' }),
      rec('kid-later', 'local_kid', { parent: null, head: 'go on', updatedAt: T0 - MIN, cwd: '/home/someone/api-server' }),
      rec('solo', 'local_solo'),
      rec('solo-later', 'local_solo'),
      rec('terminal', null),
    ]
    const f = figsOf({ me: [1, 0], kid: [2, 0], 'kid-later': [1, 0], solo: [1, 0], 'solo-later': [2, 0], terminal: [1, 0] })
    const r = ranking(me, others, f, 10, false)
    expect(r.rows.map(row => [row.depth, row.label, row.points])).toEqual([
      [0, 'Budget per session', 1],
      // the first message is the earliest record's
      [1, 'api-server · fix the login form', 3],
    ])
    expect(r.rest).toEqual({ count: 2, points: 4, usd: 40 })
    // every session, one row each, the one this session started still under it; the tree that used more first
    const all = ranking(me, others, f, 10, true)
    expect(all.rows.map(row => [row.depth, row.label, row.points])).toEqual([
      [0, 'Budget per session', 1],
      [1, 'api-server · fix the login form', 3],
      [0, 'work', 3],
      [0, 'work', 1],
    ])
    expect(all.rest).toBeNull()
  })

  test('under this session, a session it started that used nothing this week shows at 0; listing every session, it does not', () => {
    const me = rec('me', 'local_me', { title: 'Write the tests' })
    const others = [
      rec('kid', 'local_kid', { title: 'Fix the login form', parent: 'local_me' }),
      rec('idle', 'local_idle', { title: 'Record the demo', parent: 'local_me' }),
      rec('gone', 'local_gone', { title: 'Cut the video', parent: 'local_me' }),
      rec('other', 'local_other', { title: 'Plan the release' }),
    ]
    // `idle` and `gone` used nothing this week
    const f = figsOf({ me: [1, 0], kid: [2, 0], other: [5, 0] })
    const archived = (host: string) => (host === 'local_gone' ? 'archived' : null)
    const r = ranking(me, others, f, 10, false, archived)
    expect(r.rows.map(row => [row.depth, row.label, row.points])).toEqual([
      [0, 'Write the tests', 1],
      [1, 'Fix the login form', 2],
      // the one archived stays out, used or not
      [1, 'Record the demo', 0],
    ])
    expect(r.rest).toEqual({ count: 1, points: 5, usd: 50 })
    expect(ranking(me, others, f, 10, true, archived).rows.map(row => row.label)).toEqual([
      'Plan the release',
      'Write the tests',
      'Fix the login form',
    ])
  })

  test('a session the app archived or deleted leaves the tree, its use counted with the rest; listing every session, it is marked', () => {
    const me = rec('me', 'local_me', { title: 'Write the tests' })
    const others = [
      rec('kid', 'local_kid', { title: 'Fix the login form', parent: 'local_me' }),
      rec('gone', 'local_gone', { title: 'Record the demo', parent: 'local_me' }),
      rec('later', 'local_gone', { title: 'Record the demo', parent: 'local_me', updatedAt: T0 + MIN }),
      rec('other', 'local_other', { title: 'Plan the release' }),
    ]
    const f = figsOf({ me: [1, 0], kid: [2, 0], gone: [3, 0], later: [1, 0], other: [5, 0] })
    const archived = (host: string) => (host === 'local_gone' ? 'archived' : null)
    const r = ranking(me, others, f, 10, false, archived)
    expect(r.rows.map(row => [row.depth, row.label, row.gone])).toEqual([
      [0, 'Write the tests', null],
      [1, 'Fix the login form', null],
    ])
    // both its records, with the session no one here started
    expect(r.rest).toEqual({ count: 2, points: 9, usd: 90 })
    // every session: the archived one in its place, marked
    expect(ranking(me, others, f, 10, true, archived).rows.map(row => [row.depth, row.label, row.gone])).toEqual([
      [0, 'Write the tests', null],
      [1, 'Record the demo', 'archived'],
      [1, 'Fix the login form', null],
      [0, 'Plan the release', null],
    ])
    // this session is never marked, whatever the app says of its id
    expect(ranking(me, others, f, 10, false, () => 'deleted').rows[0]).toMatchObject({ isSelf: true, gone: null })
  })

  test('a session the app archived stays, marked, to hold one under it that it did not', () => {
    const me = rec('me', 'local_me', { title: 'Write the tests' })
    const others = [
      rec('gone', 'local_gone', { title: 'Record the demo', parent: 'local_me' }),
      rec('grand', 'local_grand', { title: 'Cut the video', parent: 'local_gone' }),
    ]
    const f = figsOf({ me: [1, 0], gone: [3, 0], grand: [1, 0] })
    const deleted = (host: string) => (host === 'local_gone' ? 'deleted' : null)
    const r = ranking(me, others, f, 10, false, deleted)
    expect(r.rows.map(row => [row.depth, row.label, row.gone])).toEqual([
      [0, 'Write the tests', null],
      [1, 'Record the demo', 'deleted'],
      [2, 'Cut the video', null],
    ])
    expect(r.rest).toEqual({ count: 0, points: 0, usd: 0 })
    // with the one under it gone too, neither stays
    const both = ranking(me, others, f, 10, false, () => 'archived')
    expect(both.rows.map(row => row.label)).toEqual(['Write the tests'])
    expect(both.rest).toEqual({ count: 2, points: 4, usd: 40 })
  })

  test("a session's row shows its newest record's quota: the default after a reset, not the earlier record's", () => {
    const me = rec('me', 'local_me')
    // the earlier record: /budget 0.2%, then /budget +0.2%
    const older = rec('older', 'local_kid', { parent: 'local_me', updatedAt: T0 - 9 * MIN, quota: { unit: 'pct', value: 0.2 }, extra: 0.2 })
    // the new record took them over, then /budget reset
    const newer = rec('newer', 'local_kid', { parent: 'local_me', joined: true })
    const f = figsOf({ me: [2.2, 0], older: [0.2, 0], newer: [0.59, 0] })
    const kid = (others: Rec[]) => ranking(me, others, f, 10, false).rows[1]
    expect(kid([older, newer])).toMatchObject({ points: 0.79, limit: 10, isOver: false })
    // which is what the session itself is held to
    expect(view(newer, asOne(f, newer, [older, me]), DEFAULTS, T0)).toMatchObject({ pct: 0.79, limit: 10, over: false })
    // a quota set in the new record, with what was added to it
    expect(kid([older, { ...newer, quota: { unit: 'pct', value: 3 }, extra: 1 }])).toMatchObject({ limit: 4, isOver: false })
    // a record that has not joined the earlier one yet shows the earlier one's quota
    expect(kid([older, { ...newer, joined: false }])).toMatchObject({ limit: 0.2, isOver: true })
  })

  test('listing every session, this one stands under the one that started it, kept though it used nothing', () => {
    const me = rec('me', 'local_me', { title: 'Write the tests', parent: 'local_top' })
    const others = [
      rec('top', 'local_top', { title: 'Plan the release' }),
      rec('kid', 'local_kid', { title: 'Record the demo', parent: 'local_me' }),
      rec('idle', 'local_idle', { title: 'Nothing this week' }),
      rec('idle-kid', 'local_idle_kid', { title: 'Nor this one', parent: 'local_idle' }),
      rec('big', 'local_big', { title: 'Rewrite the billing' }),
    ]
    const all = ranking(me, others, figsOf({ me: [1, 0], kid: [2, 0], big: [5, 0] }), 10, true)
    expect(all.rows.map(row => [row.depth, row.label, row.points, row.isSelf])).toEqual([
      [0, 'Rewrite the billing', 5, false],
      // 3 points under it, none its own
      [0, 'Plan the release', 0, false],
      [1, 'Write the tests', 1, true],
      [2, 'Record the demo', 2, false],
    ])
    // `/budget status` starts at this session, as before
    expect(ranking(me, others, figsOf({ me: [1, 0], kid: [2, 0], big: [5, 0] }), 10, false).rows.map(row => [row.depth, row.label])).toEqual([
      [0, 'Write the tests'],
      [1, 'Record the demo'],
    ])
  })

  test('listing every session, the ones past 20 rows are counted, not dropped', () => {
    const me = rec('me', 'local_me')
    const others = Array.from({ length: 23 }, (_, i) => rec(`s${i}`, `local_s${i}`, { title: `Session ${i}` }))
    const pts: Record<string, [number, number]> = { me: [30, 0] }
    others.forEach((r, i) => (pts[r.sid] = [23 - i, 0]))
    const all = ranking(me, others, figsOf(pts), 10, true)
    expect(all.rows).toHaveLength(20)
    expect(all.rows[0]).toMatchObject({ isSelf: true })
    // the last four, with 4, 3, 2 and 1 points
    expect(all.more).toEqual({ count: 4, points: 10, usd: 100 })
    expect(ranking(me, others.slice(0, 5), figsOf(pts), 10, true).more).toBeNull()
  })
})


describe("the sessions the desktop app archived or deleted", () => {
  test('its folders of sessions are where the app keeps its data: on macOS under HOME, on Windows under APPDATA', () => {
    expect(sessionsDirs('/Users/someone', undefined)).toEqual(['/Users/someone/Library/Application Support/Claude/claude-code-sessions'])
    expect(sessionsDirs('/Users/someone/', '')).toEqual(['/Users/someone/Library/Application Support/Claude/claude-code-sessions'])
    expect(sessionsDirs(undefined, 'C:\\Users\\someone\\AppData\\Roaming')).toEqual([
      'C:\\Users\\someone\\AppData\\Roaming\\Claude\\claude-code-sessions',
    ])
    // a Windows shell with HOME set too: both are looked for, and the one there is read
    expect(sessionsDirs('C:/Users/someone', 'C:\\Users\\someone\\AppData\\Roaming\\')).toHaveLength(2)
    expect(sessionsDirs(undefined, undefined)).toEqual([])
  })

  test('the index lists the archived ones; a version it does not know lists none', () => {
    const idx = (v: unknown, archived: unknown) => JSON.stringify({ v, archived })
    expect(archivedFrom(idx(1, ['local_aaaa-1', 'local_bbbb-2']))).toEqual(['local_aaaa-1', 'local_bbbb-2'])
    // what is not an app id is left out
    expect(archivedFrom(idx(1, ['local_aaaa-1', 'aaaa-1', 7, null, 'local_../x']))).toEqual(['local_aaaa-1'])
    for (const text of [idx(2, ['local_aaaa-1']), idx(1, 'local_aaaa-1'), '{"archived":["local_aaaa-1"]}', 'null', '[]']) {
      expect(archivedFrom(text)).toBeNull()
    }
    // not JSON: perhaps caught half written, which the caller treats as a read that failed
    for (const text of ['{"v":1,"archived":["local_aa', '']) expect(() => archivedFrom(text)).toThrow()
  })

  test("the app's record of a session names the one that started it, or none", () => {
    const record = (o: object) => JSON.stringify({ title: 'Record the demo', cwd: '/work', ...o })
    expect(spawnedFrom(record({ spawnedFrom: { sessionId: 'local_aaaa-1', taskId: 't', title: 'x' } }))).toBe('local_aaaa-1')
    for (const o of [{}, { spawnedFrom: null }, { spawnedFrom: 'local_aaaa-1' }, { spawnedFrom: { sessionId: '../x' } }, { spawnedFrom: {} }]) {
      expect(spawnedFrom(record(o))).toBeNull()
    }
    expect(spawnedFrom('[]')).toBeNull()
    // caught half written: read again later
    expect(spawnedFrom('{"spawnedFrom":{"sessionId":"local_aa')).toBeUndefined()
  })

  test("a deletion mark names the deleted session's app id", () => {
    expect(deletedFrom('deleted_0c1d0000-0000-4000-8000-000000000003')).toBe('local_0c1d0000-0000-4000-8000-000000000003')
    for (const name of ['local_0c1d0000-0000-4000-8000-000000000003.json', 'archived-sessions.idx', 'deleted_', 'deleted_../x', 'backlog']) {
      expect(deletedFrom(name)).toBeNull()
    }
  })

  test("one folder's marks: deleted wins over archived, and an index it cannot read marks none archived", () => {
    const names = ['archived-sessions.idx', 'local_aaaa-1.json', 'deleted_bbbb-2', 'deleted_cccc-3', 'backlog']
    const idx = JSON.stringify({ v: 1, archived: ['local_aaaa-1', 'local_cccc-3'] })
    expect([...goneIn(names, idx)].sort()).toEqual([
      ['local_aaaa-1', 'archived'],
      ['local_bbbb-2', 'deleted'],
      ['local_cccc-3', 'deleted'],
    ])
    expect([...goneIn(names, '{"v":2}')].sort()).toEqual([
      ['local_bbbb-2', 'deleted'],
      ['local_cccc-3', 'deleted'],
    ])
    expect(goneIn(['local_aaaa-1.json'], null).size).toBe(0)
  })
})

describe("a transcript's first message", () => {
  const user = (content: unknown, extra: object = {}) => JSON.stringify({ type: 'user', ...extra, message: { role: 'user', content } })
  test("is the first user line that is not the engine's note, as text", () => {
    const lines = [
      JSON.stringify({ type: 'summary', summary: 'x' }),
      user('<local-command-caveat>x</local-command-caveat>', { isMeta: true }),
      user([{ type: 'text', text: 'Task:' }, { type: 'image', source: {} }, { type: 'text', text: 'Fix it.' }]),
      user('a later one'),
    ]
    expect(firstMessageFrom(lines.join('\n'))).toBe('Task:\nFix it.')
    expect(firstMessageFrom(user('fix the login bug'))).toBe('fix the login bug')
  })

  test('none when the part read cuts it, holds none, or it has no text', () => {
    expect(firstMessageFrom(user('fix the login bug').slice(0, 30))).toBeNull()
    expect(firstMessageFrom(JSON.stringify({ type: 'assistant', message: { content: 'user' } }))).toBeNull()
    expect(firstMessageFrom(user([{ type: 'image', source: {} }]))).toBeNull()
    expect(firstMessageFrom('')).toBeNull()
  })
})
