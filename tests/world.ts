// The engine beneath the plugin in the tests: a session, its cost, a store, a clock.
import { mock, type Engine } from 'claude-code/testing'
import type { On, PromptOrigin, TurnStepResult } from 'claude-code'

import { account } from '../hooks/lib/account'
import { newRec, type Rec } from '../hooks/lib/record'

export const SID = 'sid-aaaa-0001'
export const RESET = '2026-12-06T21:00:00.000Z'
export const T0 = Date.parse('2026-12-02T09:00:00Z')
/** Where the session's transcript is, for its title: a test puts it in `files` to give the session one. */
export const TRANSCRIPT = '/home/someone/.claude/projects/work/sid-aaaa-0001.jsonl'
/** A character of a meter, as a regular expression's class: full or empty. */
export const DOT = '[●○]'
export const PERSON: PromptOrigin = { kind: 'composer' }
export const PEER: PromptOrigin = { kind: 'peer' }

/** A record of this session at `points` points of the plan: one move of the bar per $10, all its own. */
export function overQuota(points: number): Rec {
  const rec = newRec(SID, '/work', T0 - 3600_000)
  let cost = 0
  let t = T0 - 3600_000
  for (let v = 20; v <= 20 + points; v++) {
    cost += 10
    account(rec, {
      sent: t, now: (t += 60_000), cost, priced: 10, model: 'claude-opus-5-5', advisorFable: false,
      reading: { value: v, resetsAt: RESET }, plan: true, fableValue: null,
    })
  }
  return rec
}

/**
 * A session's record in the week that resets at `resetsAt`: one request per
 * value read, $10 each, a minute apart, the last one at `end`.
 */
export function inWeek(sid: string, resetsAt: string, values: number[], end: number, acct: string | null = null): Rec {
  const rec = newRec(sid, '/elsewhere', end)
  rec.account = acct
  let cost = 0
  let t = end - values.length * 60_000
  for (const value of values) {
    cost += 10
    account(rec, {
      sent: t, now: (t += 60_000), cost, priced: 10, model: 'claude-opus-5-5', advisorFable: false,
      reading: { value, resetsAt }, plan: true, fableValue: null,
    })
  }
  return rec
}

/** Another session's record, in another folder, at `points` points of the plan. */
export function other(sid: string, cwd: string, head: string, points = 2): Rec {
  const rec = overQuota(points)
  rec.sid = sid
  rec.cwd = cwd
  rec.head = head
  return rec
}

/**
 * `$.store` over `store` itself, so a test can write what another session
 * would, while the plugin runs.
 */
function liveStore(on: On, store: Record<string, unknown>, fail: Fail) {
  const copy = (v: unknown) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)))
  on('store.keys', () => {
    if (fail.store) throw new Error('store unreadable')
    return { value: Object.keys(store) }
  })
  on('store.get', (_, e) => ({ value: copy(store[e.key]) }))
  on('store.set', (_, e) => {
    store[e.key] = copy(e.value)
    return { value: undefined }
  })
  on('store.delete', (_, e) => {
    delete store[e.key]
    return { value: undefined }
  })
}

/** Switches a test turns on to make a part of the engine fail. */
export type Fail = { store?: boolean; read?: boolean; list?: boolean }

/** What the engine beneath answers, beyond the defaults. */
export type WorldOptions = {
  /** The signed-in account's id, read at each call; without it the engine has no identity call (as in the kit). */
  account?: () => string | undefined
  /** The identity call answers `{ deny }`, as the privacy mods answer a mod. */
  withheld?: boolean
  /** The plan's weekly bar as each response reports it; 40% of the week that resets at RESET by default. */
  reading?: () => { value: number; resetsAt: string }
  fail?: Fail
  /** More of the process's environment, beside HOME. */
  env?: Record<string, string>
  /** False: no surface draws a pane (`claude -p`, an SDK host), and `/budget status` answers whole in the chat. */
  panes?: false
}

/** A session where no pane is drawn: `/budget status` puts the ranking in the chat. */
export const CHAT: WorldOptions = { panes: false }

export type World = {
  aborted: string[]
  dropped: string[]
  submitted: string[]
  filled: string[]
  logs: string[]
  written: string[]
  /** The panes the plugin opened, by id. */
  opened: string[]
  next: { steps: number }
}

/** The engine beneath the plugin: a session at 30% of the week, a cost ledger, a store, a clock. */
export function world(
  on: On,
  store: Record<string, unknown>,
  files: Record<string, string> = {},
  cost: () => number = () => 500,
  hookEnv = true,
  opts: WorldOptions = {},
): World & { clock: ReturnType<typeof mock.clock> } {
  const fail = opts.fail ?? {}
  const w: World = { aborted: [], dropped: [], submitted: [], filled: [], logs: [], written: [], opened: [], next: { steps: 0 } }
  const clock = mock.clock(on, { now: T0 })
  liveStore(on, store, fail)
  mock.env(on, { HOME: '/home/someone', ...opts.env })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'budget' } }))
  on('session.id', () => ({ value: SID }))
  on('session.surfaces', () => ({ value: opts.panes === false ? [] : ['desktop'] }))
  // an engine without the call (CLI 2.1.316) has no implementation for it
  if (hookEnv) on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: '/home/someone/.claude/plugins/data/session-budget' } }))
  if (opts.withheld) on('session.identity', () => ({ value: { deny: 'withheld from user-tier plugins' } }))
  if (opts.account) {
    const id = opts.account
    on('session.identity', () => ({ value: { kind: 'claude.ai', accountId: id(), isVerified: false } }))
  }
  on('session.usage', () => {
    const r = opts.reading?.() ?? { value: 40, resetsAt: RESET }
    return {
      value: {
        startedAt: T0,
        context: { tokens: 1000, window: 200000, percent: 1 },
        rateLimits: [{ kind: 'seven_day', percentUsed: r.value, resetsAt: r.resetsAt }],
        cost: { usd: cost() },
      },
    }
  })
  on('settings.read', () => ({ value: { advisorModel: 'fable' } }))
  // a folder is there when a file is under it
  on('fs.exists', (_, e) => ({ value: e.path in files || Object.keys(files).some(f => f.startsWith(e.path + '/')) }))
  on('fs.list', (_, e) => {
    if (fail.list) throw new Error('unlistable')
    const dir = (e.path ?? '.') + '/'
    const entries = new Map<string, 'file' | 'dir'>()
    for (const f of Object.keys(files)) {
      if (!f.startsWith(dir)) continue
      const [name = '', ...more] = f.slice(dir.length).split('/')
      entries.set(name, more.length > 0 ? 'dir' : 'file')
    }
    if (entries.size === 0) throw new Error(`no such folder: ${e.path}`)
    return { value: [...entries].map(([name, kind]) => ({ name, kind, size: 0, mtimeMs: T0, isLink: false })) }
  })
  on('fs.read', (_, e) => {
    if (fail.read) throw new Error('unreadable')
    const text = files[e.path] ?? ''
    const from = e.offset ?? 0
    return { value: e.length === undefined ? text.slice(from) : text.slice(from, from + e.length) }
  })
  on('fs.stat', (_, e) => {
    const text = files[e.path]
    if (text === undefined) throw new Error(`no such file: ${e.path}`)
    return { value: { kind: 'file', size: text.length, mtimeMs: T0, isLink: false } }
  })
  on('session.info', () => ({ value: { transcriptPath: TRANSCRIPT } }))
  on('fs.write', (_, e) => {
    w.written.push(e.path)
    if (e.path.endsWith('.log')) w.logs = e.text.split('\n').filter(l => l !== '')
    return { value: undefined }
  })
  on('turn.abort', (_, e) => {
    w.aborted.push(e.turnId)
    return { value: undefined }
  })
  on('prompt.fill', (_, e) => {
    w.filled.push(e.text)
    return { isFilled: true }
  })
  on('prompt.submit', (_, e) => {
    w.submitted.push(e.text)
    return { text: e.text }
  })
  on('tool.call', () => ({ result: { stdout: 'ok' } }))
  on('ui.open', (_, e) => {
    w.opened.push(e.id)
    return { value: opts.panes === false ? { isPlaced: false, reason: 'no-surface: a -p run' } : { isPlaced: true } }
  })
  on('turn.step', async function* (_, e) {
    w.next.steps++
    yield { kind: 'text', index: 0, text: 'hi' }
    const result: TurnStepResult = {
      turnId: e.turnId, index: e.index, answer: 'hi', toolUses: [], stopReason: 'end_turn',
      usage: { input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: e.model },
    }
    yield { kind: 'stop', stopReason: 'end_turn', usage: result.usage }
    return result
  })
  return Object.assign(w, { clock })
}

export async function runStep($: Engine, agentId?: string) {
  const stream = $.turn.step({ turnId: 'turn-1', index: 0, model: 'claude-opus-5-5', messageCount: 3, ...(agentId ? { agentId } : {}) })
  let result: TurnStepResult | undefined
  for (;;) {
    const r = await stream.next()
    if (r.done) {
      result = r.value as TurnStepResult
      break
    }
  }
  return result
}

export const PRESENTATION = { isFullscreen: false } as never
