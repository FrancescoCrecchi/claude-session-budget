// session-budget: each Claude Code session gets a share of the plan's weekly
// limit and stops there. The figures and decisions are pure functions in lib/;
// this module reads the session, keeps this session's record in the store and
// acts on the decisions.
//
// In dry-run (the default) the branches that refuse never run: the mod counts,
// decides, shows notices and logs what it would have done.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, TurnStepResult } from 'claude-code'

import type { BudgetPane, BudgetRank, BudgetRow } from '../types'

import { account, observeFable } from './lib/account'
import { apply, HELP, parseArgs } from './lib/command'
import { figures, type Figures } from './lib/points'
import { stepUsd } from './lib/prices'
import { dataDirFor } from './lib/paths'
import { asDefault, DEFAULT_KEY, DEFAULTS, view, withDefault, type Config, type View } from './lib/quota'
import { asHostId, briefTask, family, parentFrom, TITLE_TAIL, titleFrom, withoutBrief } from './lib/lineage'
import { asRec, isBrokenRec, newRec, switchAccount, type Rec } from './lib/record'
import * as t from './lib/text'
import { parseUsage } from './lib/usage'

type Mode = 'enforce' | 'dry-run' | 'off'

const NAME = 'session-budget'
const USAGE_TOOL = 'mcp__ccd_session_mgmt__get_usage'
const KEY = 's:'
const OTHERS_TTL_MS = 5_000
const REFRESH_EVERY_MS = 60_000
const IDLE_MS = 8 * 24 * 3600 * 1000
const PRUNE_EVERY_MS = 3600 * 1000
/** Where the person's own words come from: the prompt box, an SDK host, remote control. */
const PERSON = new Set(['composer', 'sdk', 'bridge'])
const STORE_FILE = `plugins/store/${NAME}`
const PANE = 'budget'

// What the row and the pane draw: written after each count and refresh (the pane once
// `/budget status` has filled it), read while drawing.
const rowAtom = atom({ plugin: 'session-budget', key: 'row' } as const, null as BudgetRow | null, { shape: 'row-1' })
const paneAtom = atom({ plugin: 'session-budget', key: 'pane' } as const, null as BudgetPane | null, { shape: 'pane-1' })

// This process's state: a reload starts it over, the record stays in the store.
let mode: Mode = 'dry-run'
let cfg: Config = DEFAULTS
/** The default quota set with `/budget default`, read from the store at each refresh; null: block_pct. */
let defaultPct: number | null = null
let sid = ''
let dataDir = ''
let rec: Rec | null = null
let others: Rec[] = []
let figs: Figures | null = null
let othersAt = 0
let current: View | null = null
/** Whether the last view told (logged, and shown unless the caller said it) was over. */
let blockTold = false
let advisorFable = false
let writing: Promise<unknown> = Promise.resolve()
let prunedAt = 0
let seenValue: number | null = null
let seenRestarts = 0
let logLines: string[] = []
let logging = false
let logAgain = false
let painted = ''
/** The pane follows each count and refresh once `/budget pane` has opened it. */
let paneShown = false
/** The pane lists every session (`/budget pane all`, or `/budget status all` while it is open), not only this one's. */
let paneAll = false
/** This session's transcript, where its title is read, and how much of it was read already. */
let transcript: string | null = null
let titleSeen = 0
let panePainted = ''
/** The last error a refresh met, logged once; while refreshes fail, nothing is stopped. */
let refreshError = ''

/** The settings as they stand now: block_pct, or the default set with `/budget default`. */
function eff(): Config {
  return withDefault(cfg, defaultPct)
}

function logPath(): string {
  return `${dataDir}/log/${sid}.log`
}

async function flushLog($: EngineInterface) {
  if (logging) {
    logAgain = true
    return
  }
  logging = true
  try {
    do {
      logAgain = false
      await $.fs.write(logPath(), logLines.join('\n') + '\n')
    } while (logAgain)
  } catch {
    // the log is for the comparison: never worth failing a hook
  } finally {
    logging = false
  }
}

/** One line per decision: `<time> <session8> <kind> <detail>`. */
async function logLine($: EngineInterface, kind: string, detail: string) {
  try {
    if (!dataDir || !sid) return
    const at = new Date(await $.clock.now()).toISOString().slice(0, 19) + 'Z'
    logLines.push(`${at} ${sid.slice(0, 8)} ${kind} ${detail}`.trimEnd())
    if (logLines.length > 5000) logLines.splice(0, logLines.length - 5000)
    await flushLog($)
  } catch {
    // ignore
  }
}

async function notice($: EngineInterface, text: string) {
  try {
    await $.session.append({ message: { type: 'system', content: [{ type: 'text', text }] } })
  } catch {
    // ignore
  }
}

/**
 * The signed-in account's id, or null: withheld from the mod (the privacy
 * mods), none to name (an API key, a gateway), or no such call (an older engine).
 */
async function accountOf($: EngineInterface): Promise<{ id: string | null; note: string }> {
  try {
    const r = await $.session.identity()
    // the engine's reason, kept to one short line: refused to a plugin's tier, or unreadable
    if (r.deny !== undefined) return { id: null, note: `withheld: ${t.cut(String(r.deny).replace(/\s+/g, ' '), 200)}` }
    return typeof r.accountId === 'string' && r.accountId !== '' ? { id: r.accountId, note: 'named' } : { id: null, note: 'not named' }
  } catch {
    return { id: null, note: 'unavailable' }
  }
}

function save($: EngineInterface) {
  if (!rec || !sid) return
  const snapshot: unknown = JSON.parse(JSON.stringify(rec))
  writing = writing.then(() => $.store.set(KEY + sid, snapshot)).catch(() => undefined)
}

async function load($: EngineInterface, cwd: string) {
  sid = await $.session.id()
  try {
    // the plugin's own data folder, kept across updates; the call only names it (and makes it)
    dataDir = (await $.process.hookEnv()).CLAUDE_PLUGIN_DATA ?? ''
  } catch {
    dataDir = ''
  }
  if (!dataDir) {
    // an engine without that call: the same folder, from where the plugin is installed
    try {
      dataDir = dataDirFor($.plugin.root)
    } catch {
      dataDir = ''
    }
  }
  const now = await $.clock.now()
  rec = asRec(await $.store.get(KEY + sid)) ?? newRec(sid, cwd, now)
  // a label kept by an earlier version may hold tags; left empty, the next typed message sets it
  rec.head = t.cleanHead(rec.head)
  // the account the figures belong to; never logged, only whether the engine names it
  const account = await accountOf($)
  const switched = switchAccount(rec, account.id)
  // the desktop app's id of this session; outside the app there is none (lineage.ts)
  try {
    const host = asHostId(await $.env.get('CLAUDE_CODE_HOST_SESSION_ID'))
    if (host) rec.host = host
  } catch {
    // ignore: the session is only not linked to the ones it starts
  }
  // count what the session spends from now on; keep counting across a reload in the same week
  try {
    const cost = (await $.session.usage()).cost?.usd
    if (cost !== undefined && (rec.lastCost === null || cost < rec.lastCost || rec.resetsAt === null || rec.resetsAt <= now)) {
      rec.lastCost = cost
    }
  } catch {
    // the first count takes no more than its request (account.ts)
  }
  try {
    const model = await $.settings.read({ key: 'advisorModel' })
    advisorFable = typeof model === 'string' && /fable|mythos/i.test(model)
  } catch {
    advisorFable = false
  }
  try {
    if (dataDir && (await $.fs.exists(logPath()))) {
      const old = await $.fs.read(logPath())
      if (typeof old === 'string') logLines = old.split('\n').filter(l => l !== '')
    }
  } catch {
    // a log that cannot be read is started over
  }
  await readTitle($)
  save($)
  await logLine($, 'account', switched ? 'changed: the week starts over' : account.note)
}

/**
 * The session's title in the desktop app's sidebar, from the end of its
 * transcript: only what was added since the last read, and never more than
 * TITLE_TAIL. A session without one keeps the folder and its first message.
 */
async function readTitle($: EngineInterface) {
  if (!rec) return
  try {
    if (transcript === null) transcript = (await $.session.info()).transcriptPath || ''
    if (!transcript) return
    const { size } = await $.fs.stat(transcript)
    if (size === titleSeen) return
    const offset = Math.max(size < titleSeen ? 0 : titleSeen, size - TITLE_TAIL)
    const text = await $.fs.read(transcript, { offset, length: size - offset })
    titleSeen = size
    const title = titleFrom(text)
    if (title && title !== rec.title) {
      rec.title = title
      save($)
    }
  } catch {
    // no title: the label stays the folder and the first message
  }
}

/**
 * Decides again. The other sessions' records, and the default quota, are read
 * from the store at most every few seconds (and by the 60 s timer); this
 * session's own record always counts as it is now.
 */
async function refresh($: EngineInterface, force = false, quiet = false): Promise<View | null> {
  if (!rec) return null
  try {
    return await decide($, rec, force, quiet)
  } catch (err) {
    // fail open: the gates read `current`, so a refresh that keeps failing must not leave it over
    current = null
    const msg = String(err)
    if (msg !== refreshError) {
      refreshError = msg
      await logLine($, 'error', `refresh ${msg}`)
    }
    return null
  }
}

async function decide($: EngineInterface, rec: Rec, force: boolean, quiet: boolean): Promise<View> {
  const now = await $.clock.now()
  let changed = false
  if (force || now - othersAt >= OTHERS_TTL_MS) {
    const prune = now - prunedAt > PRUNE_EVERY_MS
    const list: Rec[] = []
    for (const key of await $.store.keys()) {
      if (!key.startsWith(KEY) || key === KEY + sid) continue
      const value: unknown = await $.store.get(key)
      const other = asRec(value)
      if (!other) {
        // a record of this version that cannot be read is skipped, and removed at the hourly prune
        if (prune && isBrokenRec(value)) writing = writing.then(() => $.store.delete(key)).catch(() => undefined)
        continue
      }
      if (prune && now - other.updatedAt > IDLE_MS) {
        writing = writing.then(() => $.store.delete(key)).catch(() => undefined)
        continue
      }
      list.push(other)
    }
    if (prune) prunedAt = now
    // another account's sessions share the store, not the bar
    const mine = rec.account
    others = mine === null ? list : list.filter(r => r.account === null || r.account === mine)
    othersAt = now
    const pct = asDefault(await $.store.get(DEFAULT_KEY))
    if (pct !== defaultPct) {
      defaultPct = pct
      changed = true
    }
  }
  figs = figures([...others, rec], now, { sid: rec.sid, account: rec.account })
  const v = view(rec, figs, eff(), now)
  refreshError = ''
  await setCurrent($, v, { said: quiet })
  // a higher default: the warnings come again at its own levels
  if (changed && rec.quota === null && v.level < rec.warned) {
    rec.warned = v.level
    save($)
  }
  return v
}

/**
 * The one place `current` changes, whoever computed the view: a count, the
 * 60 s timer, a command, a plan card. A block's start is logged here, and told
 * unless the caller's own reply says it (`said`); its end is logged, and ends
 * the stop a later `/budget` would otherwise send a resume note for.
 */
async function setCurrent($: EngineInterface, v: View, how: { said?: boolean; by?: string } = {}) {
  current = v
  if (!rec || v.over === blockTold) return
  blockTold = v.over
  const unit = v.unit === 'pct' ? 'pct' : 'usd'
  const used = `${t.num(v.used)}/${t.num(v.limit)}${unit}`
  if (v.over) {
    await logLine($, mode === 'enforce' ? 'block' : 'would-block', v.ownOver ? used : `week ${t.num(v.week?.used ?? 0)}%`)
    if (!how.said) await notice($, t.blockedText(v, rec.extra, mode !== 'enforce'))
    return
  }
  if (rec.stopped) {
    rec.stopped = false
    save($)
  }
  await logLine($, 'unblock', how.by ?? used)
}

/** After a count: the bar's moves for the log, and warnings once per level (blocks: `setCurrent`). */
async function settle($: EngineInterface) {
  const v = await refresh($)
  if (!v || !rec || !figs) return
  const all = figs.bars.all
  if (all.value !== seenValue) {
    seenValue = all.value
    const per = all.rate ? `${(1 / all.rate).toFixed(2)}$/pt` : '-'
    await logLine(
      $,
      'reading',
      `all=${all.value} week=${t.num(all.week ?? 0)} shared=${t.num(all.shared)} elsewhere=${t.num(all.elsewhere)} rate=${per} self=${t.num(v.pct)}`,
    )
  }
  if (all.restarts.length > seenRestarts) {
    seenRestarts = all.restarts.length
    await logLine($, 'restart', `at=${new Date(all.restarts[all.restarts.length - 1] ?? 0).toISOString()} all=${all.value}`)
  }
  const unit = v.unit === 'pct' ? 'pct' : 'usd'
  if (!v.over && v.level > rec.warned) {
    rec.warned = v.level
    save($)
    await logLine($, 'warn', `${t.num(v.used)}/${t.num(v.limit)}${unit}`)
    await notice($, t.warningText(v, rec.extra, mode !== 'enforce'))
  }
  if (v.week && !v.week.reached && v.week.left < 10 && !rec.weekWarned) {
    rec.weekWarned = true
    save($)
    await logLine($, 'week-warn', `${t.num(v.week.used)}%`)
    await notice($, t.weekWarningText(v, mode !== 'enforce'))
  }
  await paint($)
}

type StepSeen = {
  agentId?: string
  model: string
  result: Pick<TurnStepResult, 'usage' | 'serverToolUses'>
  sent: number
}

/** Counts one model request: the session's cost since the last count, at the bar it last read. */
async function count($: EngineInterface, s: StepSeen | null) {
  if (!rec) return
  // read at each count: the engine may name the account only once the server has answered
  if (switchAccount(rec, (await accountOf($)).id)) await logLine($, 'account', 'changed: the week starts over')
  const usage = await $.session.usage()
  const now = await $.clock.now()
  const week = usage.rateLimits.find(r => r.kind === 'seven_day')
  const response = s?.result.usage ?? null
  account(rec, {
    sent: s?.sent ?? now,
    now,
    cost: usage.cost?.usd,
    priced: response ? stepUsd(response) : 0,
    model: response?.model ?? s?.model,
    advisorFable: advisorFable && (s?.result.serverToolUses ?? []).some(u => u.name === 'advisor'),
    reading: response && week?.resetsAt ? { value: week.percentUsed, resetsAt: week.resetsAt } : null,
    plan: week !== undefined,
    fableValue: figs?.bars.fable.value ?? null,
  })
  save($)
  await settle($)
}

/** A plan card the model read (or, alone, the mod): the Fable bar's only source. */
async function readCard($: EngineInterface, result: unknown) {
  if (!rec) return
  const card = parseUsage(result)
  if (!card.fable) return
  observeFable(rec, card.fable.value, card.fable.resetsAt, await $.clock.now())
  save($)
  await logLine($, 'reading', `fable=${card.fable.value}`)
  await refresh($, true)
}

/**
 * The ranking `/budget status` shows: this session with the ones it started
 * (and theirs) in the desktop app, and one line for the rest. Until the store
 * holds a session started by another, or with `/budget status all`, every
 * session this week, as before.
 */
function paneData(): BudgetPane | null {
  if (!figs || !rec || !current) return null
  const f = figs
  const me = rec
  const ptsOf = (r: Rec) => {
    const s = f.sessions[r.sid]
    return Math.max(s?.points.all ?? 0, s?.points.fable ?? 0)
  }
  const usdOf = (r: Rec) => f.sessions[r.sid]?.usd.all ?? 0
  const used = (r: Rec) => usdOf(r) > 0 || ptsOf(r) > 0
  const rank = (r: Rec, depth: number): BudgetRank => {
    const isSelf = r.sid === me.sid
    const folder = r.cwd.split('/').filter(Boolean).pop() || r.sid.slice(0, 8)
    const head = isSelf ? '' : t.cleanHead(withoutBrief(r.head))
    // the sidebar's title where the session has one, else its folder and first message
    const label = t.cut(r.title ?? (head ? `${folder} · ${head}` : folder), 60)
    const limit = (r.quota?.unit === 'pct' ? r.quota.value : eff().blockPct) + (r.quota?.unit === 'usd' ? 0 : r.extra)
    return { label, points: ptsOf(r), limit, usd: usdOf(r), isSelf, ...(depth > 0 ? { depth } : {}) }
  }
  const status = t.statusText(current, me.extra, mode !== 'enforce', t.PLAIN)
  const foot = t.footText(f.bars.all)
  const grouped = !paneAll && [...others, me].some(r => r.parent !== null)
  if (!grouped) {
    const ranks = [...others, me]
      .map(r => rank(r, 0))
      .filter(x => x.usd > 0 || x.points > 0 || x.isSelf)
      .sort((a, b) => b.points - a.points)
      .slice(0, 20)
    return { status, ranks, foot }
  }
  const tree = family(me, others, (a, b) => ptsOf(b) - ptsOf(a))
  // a session that used nothing this week stays only to hold one under it that did
  const keep = tree.map(() => false)
  for (let i = tree.length - 1; i >= 0; i--) {
    const node = tree[i]
    if (!node) continue
    let below = false
    for (let j = i + 1; j < tree.length && (tree[j]?.depth ?? 0) > node.depth; j++) below ||= keep[j] === true
    keep[i] = node.rec.sid === me.sid || used(node.rec) || below
  }
  const ranks = tree.filter((_, i) => keep[i]).map(n => rank(n.rec, n.depth)).slice(0, 20)
  const inTree = new Set(tree.map(n => n.rec.sid))
  const rest = others.filter(r => !inTree.has(r.sid) && used(r))
  // one bar for the sum: every session's use is on the all-models bar
  const restPts = rest.reduce((sum, r) => sum + (f.sessions[r.sid]?.points.all ?? 0), 0)
  const restUsd = rest.reduce((sum, r) => sum + usdOf(r), 0)
  return { status, ranks, rest: { count: rest.length, points: restPts, usd: restUsd }, foot }
}

/** `/budget status` as the command's reply: the same as the pane, in markdown. */
function statusReply(p: BudgetPane, v: View, extra: number): string {
  const rest = p.rest ? t.restText(p.rest.count, p.rest.points, p.rest.usd) : ''
  return [t.statusText(v, extra, mode !== 'enforce'), t.rankTable(p.ranks), rest, p.foot].filter(Boolean).join('\n\n')
}

/** Redraws the row, and the pane once shown, when what they say changed. */
async function paint($: EngineInterface) {
  // no view (the budgets could not be read): no row, rather than one that says stopped
  const row: BudgetRow | null = current ? { text: t.row(current, mode !== 'enforce'), isOver: current.over } : null
  const key = JSON.stringify(row)
  if (key !== painted) {
    painted = key
    await update($, rowAtom, () => row)
  }
  const pane = paneShown ? paneData() : null
  if (!pane) return
  const paneKey = JSON.stringify(pane)
  if (paneKey === panePainted) return
  panePainted = paneKey
  await update($, paneAtom, () => pane)
}

export const register: Register = (on, options) => {
  const m = options.mode
  mode = m === 'enforce' || m === 'off' ? m : 'dry-run'
  if (mode === 'off') return
  cfg = {
    ...DEFAULTS,
    warnPct: typeof options.warn_pct === 'number' ? options.warn_pct : DEFAULTS.warnPct,
    blockPct: typeof options.block_pct === 'number' ? options.block_pct : DEFAULTS.blockPct,
    reservePct: typeof options.reserve_pct === 'number' ? options.reserve_pct : DEFAULTS.reservePct,
    weekCap: typeof options.week_cap === 'boolean' ? options.week_cap : DEFAULTS.weekCap,
  }

  on('session.start', async ($, e, next) => {
    const out = await next(e)
    try {
      await $.command.register({
        name: 'budget',
        description: "This session's share of the plan's weekly limit",
        argumentHint: '[status | status all | pane | 25% | +5% | reset | default 5% | help]',
      })
    } catch {
      // the command is a way in, not what counts
    }
    try {
      await load($, e.cwd)
    } catch {
      // fail open: a mod that cannot load its record counts nothing and stops nothing
    }
    if (!rec) return out
    try {
      await settle($) // a session already over its quota hears it now
    } catch {
      // ignore: the timer decides again
    }
    try {
      $.clock.every(REFRESH_EVERY_MS, () => {
        void readTitle($)
          .then(() => refresh($, true))
          .then(() => paint($))
          .catch(() => undefined)
      })
    } catch {
      // ignore
    }
    return out
  })

  // One hook per event. The branches that refuse run only in enforce mode; in
  // every hook a failure passes the event on unchanged (fail-open).

  on('turn.step', async function* ($, e, next) {
    if (mode === 'enforce' && current?.over === true) {
      if (e.agentId === undefined) {
        // the main loop: the request is never sent, and nothing goes into the transcript
        try {
          await $.turn.abort({ turnId: e.turnId })
          if (rec) {
            rec.stopped = true
            save($)
          }
          await logLine($, 'refuse', 'step')
        } catch {
          // ignore
        }
      } else {
        // a subagent: its loop cannot be aborted, so its request is answered here
        const text = 'Session budget: this request was not sent, the session is over its budget.'
        yield { kind: 'text', index: 0, text }
        yield { kind: 'stop', stopReason: 'end_turn', usage: null }
        await logLine($, 'refuse', `subagent ${e.agentId}`)
        return { turnId: e.turnId, index: e.index, answer: text, toolUses: [], stopReason: 'end_turn', usage: null }
      }
    }
    const sent = await $.clock.now()
    const result = yield* next(e)
    try {
      await count($, { agentId: e.agentId, model: e.model, result, sent })
    } catch {
      // ignore
    }
    return result
  })

  on('turn.complete', async ($, e, next) => {
    const out = await next(e)
    // what the session spent after its last request (auto mode's classifier, a compaction)
    if (e.agentId === undefined) {
      try {
        await count($, null)
      } catch {
        // ignore
      }
    }
    return out
  })

  on('prompt.submit', async ($, e, next) => {
    try {
      const person = e.command === undefined && PERSON.has(e.origin.kind)
      if (rec && person && !rec.head) {
        // the first message the mod sees: a side session's names the session that started it
        const parent = rec.parent === null ? parentFrom(e.text) : null
        if (parent && parent !== rec.host) {
          rec.parent = parent
          save($)
          await logLine($, 'parent', `${parent} (${e.origin.kind})`)
        }
        // a side session is named by its task, not by the background every brief opens with
        const head = t.cleanHead((parent ? briefTask(e.text) : null) ?? e.text)
        if (head) {
          rec.head = head.slice(0, 80)
          save($)
        }
      }
      // a command (/budget among them) always goes through; deliveries stop at their first request
      if (mode === 'enforce' && person) {
        const v = await refresh($, true, true)
        if (v?.over && rec) {
          rec.stopped = true
          save($)
          void $.prompt.fill({ text: t.typedText(e.text), mode: 'replace' }).catch(() => undefined)
          await logLine($, 'refuse', 'prompt')
          return { drop: t.blockedText(v, rec.extra, false) }
        }
      }
    } catch {
      // ignore
    }
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    if (mode === 'enforce') {
      try {
        if (current?.over) return { deny: t.blockedText(current, rec?.extra ?? 0, false) }
        if (JSON.stringify(e).includes(STORE_FILE)) {
          return { deny: `${NAME}: this file holds the session budgets and is not for tools.` }
        }
      } catch {
        // ignore
      }
    }
    const out = await next(e)
    if (String(e.tool) === USAGE_TOOL) {
      try {
        await readCard($, out.result)
      } catch {
        // ignore
      }
    }
    return out
  })

  on('command.run', { command: 'budget' }, async ($, e) => {
    try {
      const cmd = parseArgs(e.args)
      // quiet where the reply says where the session stands; help, the default and a refusal do not
      const shows =
        cmd.kind === 'status' ||
        (PERSON.has(e.origin.kind) && cmd.kind !== 'help' && cmd.kind !== 'pane' && !(cmd.kind === 'default' && cmd.value === 'show'))
      const before = await refresh($, true, shows)
      if (!rec) return { text: `${NAME} has not loaded in this session.` }
      if (!before || !figs) {
        return { text: `${NAME} could not read the session budgets (${refreshError || 'no figures'}); nothing is stopped meanwhile.` }
      }
      const dry = mode !== 'enforce'
      if (cmd.kind === 'help') return { text: HELP }
      if (cmd.kind === 'status' || cmd.kind === 'pane') {
        paneAll = cmd.all === true
        const pane = paneData()
        if (!pane) return { text: t.statusText(before, rec.extra, dry) }
        // the pane opens only when asked; once open, it shows what the last of the two asked for
        if (cmd.kind === 'pane' || paneShown) {
          await update($, paneAtom, () => pane)
          paneShown = true
          panePainted = JSON.stringify(pane)
        }
        if (cmd.kind === 'status') return { text: statusReply(pane, before, rec.extra) }
        // a plain -p run has no surface to open a pane on
        const surfaces = await $.session.surfaces().catch(() => [])
        if (surfaces.length === 0) return { text: 'No pane here: this session has no screen to show one on.' }
        void $.ui.open({ id: PANE, title: 'Session budget' }).catch(() => undefined)
        return { text: t.paneText(paneAll) }
      }
      if (cmd.kind === 'default' && cmd.value === 'show') return { text: t.defaultText(defaultPct, cfg, eff(), dry) }
      if (!PERSON.has(e.origin.kind)) {
        const what = cmd.kind === 'default' ? 'the default quota' : 'its budget'
        return {
          text: `Only the person at this session can change ${what}. If you typed this yourself, please open an issue; to go on meanwhile, set the mode to dry-run in /plugin.`,
        }
      }
      let lead: string
      if (cmd.kind === 'default') {
        // every session reads it at its next refresh: the 60 s timer, or sooner
        const pct = typeof cmd.value === 'number' ? cmd.value : null
        await writing
        if (pct === null) await $.store.delete(DEFAULT_KEY)
        else await $.store.set(DEFAULT_KEY, { v: 1, pct, at: await $.clock.now() })
        defaultPct = pct
        const d = eff()
        lead =
          pct === null
            ? `Done: the default quota is back to the block_pct setting, ${t.fmt(d.blockPct, 'pct')}, with the first warning at ${t.fmt(d.warnPct, 'pct')}.`
            : `Done: the default quota is now ${t.fmt(d.blockPct, 'pct')} for every session on this computer without a quota of its own, ` +
              `with the first warning at ${t.fmt(d.warnPct, 'pct')}. Open sessions pick it up within a minute.`
        if (rec.quota) lead += ` This session keeps its own quota, ${t.fmt(rec.quota.value, rec.quota.unit)}.`
      } else {
        // a session on a plan is measured in points, even before its first reading of the week
        const plan = await $.session
          .usage()
          .then(u => u.rateLimits.some(r => r.kind === 'seven_day'))
          .catch(() => false)
        lead = apply(cmd, rec, before, figs, { usdQuotas: !before.measured && !plan })
      }
      const after = view(rec, figs, eff(), await $.clock.now())
      const wasStopped = rec.stopped
      rec.warned = after.level
      save($)
      await logLine($, 'command', `'/budget ${e.args.trim()}' -> ${t.fmt(after.limit, after.unit)}`)
      await setCurrent($, after, { said: true, by: 'command' })
      if (before.over && !after.over && mode === 'enforce' && wasStopped) {
        const note = t.resumeNote(after, `/budget ${e.args.trim()}`)
        // the host refuses a submit from a command's own hook: a timer sends it once the command is done
        $.clock.after(200, () => {
          void $.prompt.submit({ text: note }).catch(() => undefined)
        })
      }
      await paint($)
      return { text: t.statusText(after, rec.extra, dry, t.MD, lead) }
    } catch (err) {
      return { text: `${NAME}: ${String(err)}` }
    }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    try {
      const row = await read($, rowAtom)
      if (!row || e.props.hasSurvey) return next(e)
      const { Text } = $.ui.resolve(e)
      return (
        <Text dimColor={!row.isOver} color={row.isOver ? 'red' : undefined}>
          {row.text}
        </Text>
      )
    } catch {
      return next(e)
    }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const pane = await read($, paneAtom)
    if (!pane) return <Text dimColor>Run /budget pane to see this week's sessions.</Text>
    return (
      <Box flexDirection="column">
        {pane.status.split('\n').map(line => (
          <Text>{line || ' '}</Text>
        ))}
        <Text> </Text>
        {pane.ranks.map(r => (
          <Text bold={r.isSelf}>{t.rankLine(r)}</Text>
        ))}
        {pane.rest ? <Text> </Text> : null}
        {pane.rest ? <Text>{t.restText(pane.rest.count, pane.rest.points, pane.rest.usd, t.PLAIN)}</Text> : null}
        <Text> </Text>
        <Text dimColor>{pane.foot}</Text>
      </Box>
    )
  })
}
