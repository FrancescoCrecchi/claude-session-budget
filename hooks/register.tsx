// session-budget: each Claude Code session gets a share of the plan's weekly
// limit and stops there. The figures and decisions are pure functions in lib/;
// this module reads the session, keeps this session's record in the store and
// acts on the decisions.
//
// In dry-run (the default) the branches that refuse never run: the mod counts,
// decides, shows notices and logs what it would have done.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, TurnStepResult } from 'claude-code'

import type { BudgetPane, BudgetRow } from '../types'

import { account, observeFable } from './lib/account'
import { apply, HELP, parseArgs } from './lib/command'
import { figures, type Figures } from './lib/points'
import { stepUsd } from './lib/prices'
import { dataDirFor } from './lib/paths'
import { asDefault, DEFAULT_KEY, DEFAULTS, view, withDefault, type Config, type View } from './lib/quota'
import { asRec, newRec, type Rec } from './lib/record'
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

// What the row and the pane draw: written after each count, read while drawing.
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
let advisorFable = false
let writing: Promise<unknown> = Promise.resolve()
let prunedAt = 0
let seenValue: number | null = null
let seenRestarts = 0
let logLines: string[] = []
let logging = false
let logAgain = false
let painted = ''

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
  // count what the session spends from now on; keep counting across a reload in the same week
  const cost = (await $.session.usage()).cost?.usd
  if (cost !== undefined && (rec.lastCost === null || cost < rec.lastCost || rec.resetsAt === null || rec.resetsAt <= now)) {
    rec.lastCost = cost
  }
  try {
    const model = await $.settings.read({ key: 'advisorModel' })
    advisorFable = typeof model === 'string' && /fable|mythos/i.test(model)
  } catch {
    advisorFable = false
  }
  if (dataDir && (await $.fs.exists(logPath()))) {
    const old = await $.fs.read(logPath())
    if (typeof old === 'string') logLines = old.split('\n').filter(l => l !== '')
  }
  save($)
}

/**
 * Decides again. The other sessions' records, and the default quota, are read
 * from the store at most every few seconds (and by the 60 s timer); this
 * session's own record always counts as it is now.
 */
async function refresh($: EngineInterface, force = false): Promise<View | null> {
  if (!rec) return null
  const now = await $.clock.now()
  let changed = false
  if (force || now - othersAt >= OTHERS_TTL_MS) {
    const prune = now - prunedAt > PRUNE_EVERY_MS
    const list: Rec[] = []
    for (const key of await $.store.keys()) {
      if (!key.startsWith(KEY) || key === KEY + sid) continue
      const other = asRec(await $.store.get(key))
      if (!other) continue
      if (prune && now - other.updatedAt > IDLE_MS) {
        writing = writing.then(() => $.store.delete(key)).catch(() => undefined)
        continue
      }
      list.push(other)
    }
    if (prune) prunedAt = now
    others = list
    othersAt = now
    const pct = asDefault(await $.store.get(DEFAULT_KEY))
    if (pct !== defaultPct) {
      defaultPct = pct
      changed = true
    }
  }
  figs = figures([...others, rec], now)
  current = view(rec, figs, eff(), now)
  // a higher default: the warnings come again at its own levels
  if (changed && rec.quota === null && current.level < rec.warned) {
    rec.warned = current.level
    save($)
  }
  return current
}

/** After a count: the bar's moves for the log, warnings once per level, blocks and their end. */
async function settle($: EngineInterface, before: View | null) {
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
  const was = before?.over ?? false
  if (v.over && !was) {
    const why = v.ownOver ? `${t.num(v.used)}/${t.num(v.limit)}${unit}` : `week ${t.num(v.week?.used ?? 0)}%`
    await logLine($, mode === 'enforce' ? 'block' : 'would-block', why)
    await notice($, t.blockedText(v, rec.extra, mode !== 'enforce'))
  } else if (!v.over && was) {
    await logLine($, 'unblock', `${t.num(v.used)}/${t.num(v.limit)}${unit}`)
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
  const before = current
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
  await settle($, before)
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

function paneData(): BudgetPane | null {
  if (!figs || !rec || !current) return null
  const ranks = [...others, rec]
    .map(r => {
      const s = figs?.sessions[r.sid]
      const points = Math.max(s?.points.all ?? 0, s?.points.fable ?? 0)
      const isSelf = r.sid === rec?.sid
      const folder = r.cwd.split('/').filter(Boolean).pop() || r.sid.slice(0, 8)
      const head = isSelf ? '' : t.cleanHead(r.head)
      const label = t.cut(head ? `${folder} · ${head}` : folder, 60)
      return { label, points, limit: (r.quota?.unit === 'pct' ? r.quota.value : eff().blockPct) + (r.quota?.unit === 'usd' ? 0 : r.extra), usd: s?.usd.all ?? 0, isSelf }
    })
    .filter(x => x.usd > 0 || x.points > 0 || x.isSelf)
    .sort((a, b) => b.points - a.points)
    .slice(0, 20)
  return { status: t.statusText(current, rec.extra, mode !== 'enforce', t.PLAIN), ranks, foot: t.footText(figs.bars.all) }
}

/** `/budget status` as the command's reply: the same as the pane, in markdown. */
function statusReply(p: BudgetPane, v: View, extra: number): string {
  return [t.statusText(v, extra, mode !== 'enforce'), t.rankTable(p.ranks), p.foot].join('\n\n')
}

/** Redraws the row when what it says changed. */
async function paint($: EngineInterface) {
  if (!current) return
  const row: BudgetRow = { text: t.row(current, mode !== 'enforce'), isOver: current.over }
  const key = JSON.stringify(row)
  if (key === painted) return
  painted = key
  await update($, rowAtom, () => row)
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
        argumentHint: '[status | 25% | +5% | reset | default 5% | help]',
      })
      await load($, e.cwd)
      await refresh($, true)
      await settle($, null) // a session already over its quota hears it now
      $.clock.every(REFRESH_EVERY_MS, () => {
        void refresh($, true)
          .then(() => paint($))
          .catch(() => undefined)
      })
    } catch {
      // fail open: a mod that cannot load its record counts nothing and stops nothing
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
        const head = t.cleanHead(e.text)
        if (head) {
          rec.head = head.slice(0, 80)
          save($)
        }
      }
      // a command (/budget among them) always goes through; deliveries stop at their first request
      if (mode === 'enforce' && person) {
        const v = await refresh($, true)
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
      const before = await refresh($, true)
      if (!rec || !before || !figs) return { text: `${NAME} has not loaded in this session.` }
      const cmd = parseArgs(e.args)
      const dry = mode !== 'enforce'
      if (cmd.kind === 'help') return { text: HELP }
      if (cmd.kind === 'status') {
        const pane = paneData()
        if (!pane) return { text: t.statusText(before, rec.extra, dry) }
        await update($, paneAtom, () => pane)
        // a plain -p run has no surface to open a pane on
        const surfaces = await $.session.surfaces().catch(() => [])
        if (surfaces.length > 0) void $.ui.open({ id: PANE, title: 'Session budget' }).catch(() => undefined)
        return { text: statusReply(pane, before, rec.extra) }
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
        lead = apply(cmd, rec, before, figs, { usdQuotas: !before.measured })
      }
      const after = view(rec, figs, eff(), await $.clock.now())
      current = after
      rec.warned = after.level
      save($)
      await logLine($, 'command', `'/budget ${e.args.trim()}' -> ${t.fmt(after.limit, after.unit)}`)
      if (before.over && !after.over) {
        await logLine($, 'unblock', 'command')
        if (mode === 'enforce' && rec.stopped) {
          rec.stopped = false
          save($)
          const note = t.resumeNote(after, `/budget ${e.args.trim()}`)
          // the host refuses a submit from a command's own hook: a timer sends it once the command is done
          $.clock.after(200, () => {
            void $.prompt.submit({ text: note }).catch(() => undefined)
          })
        }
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
    if (!pane) return <Text dimColor>Run /budget status to see this week's sessions.</Text>
    return (
      <Box flexDirection="column">
        {pane.status.split('\n').map(line => (
          <Text>{line || ' '}</Text>
        ))}
        <Text> </Text>
        {pane.ranks.map(r => (
          <Text bold={r.isSelf}>{t.rankLine(r)}</Text>
        ))}
        <Text> </Text>
        <Text dimColor>{pane.foot}</Text>
      </Box>
    )
  })
}
