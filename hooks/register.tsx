// session-budget: each Claude Code session gets a share of the plan's weekly
// limit and stops there. The figures and decisions are pure functions in lib/;
// this module reads the session, keeps this session's record in the store and
// acts on the decisions.
//
// In dry-run (the default) the branches that refuse never run: the mod counts,
// decides, shows notices and logs what it would have done.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, TurnStepResult } from 'claude-code'

import type { BudgetLine, BudgetPane, BudgetRow, BudgetUnder } from '../types'

import { account, observeFable } from './lib/account'
import { apply, HELP, parseArgs } from './lib/command'
import { ARCHIVED_IDX, goneIn, recordName, sessionsDirs, spawnedFrom, type Gone } from './lib/gone'
import { figures, type Figures } from './lib/points'
import { stepUsd } from './lib/prices'
import { dataDirFor } from './lib/paths'
import { asDefault, DEFAULT_KEY, DEFAULTS, view, withDefault, type Config, type View } from './lib/quota'
import { asHostId, briefTask, firstMessageFrom, parentFrom, TITLE_TAIL, titleFrom } from './lib/lineage'
import { ranking, selfFirst } from './lib/ranking'
import { asRec, isBrokenRec, newRec, switchAccount, type Rec } from './lib/record'
import * as t from './lib/text'
import { adopt, asOne } from './lib/twins'
import { parseUsage } from './lib/usage'

type Mode = 'enforce' | 'dry-run' | 'off'

const NAME = 'session-budget'
const USAGE_TOOL = 'mcp__ccd_session_mgmt__get_usage'
const KEY = 's:'
const OTHERS_TTL_MS = 5_000
const REFRESH_EVERY_MS = 60_000
const IDLE_MS = 8 * 24 * 3600 * 1000
const PRUNE_EVERY_MS = 3600 * 1000
/** How often the desktop app's marks of archived and deleted sessions are read again (gone.ts). */
const GONE_EVERY_MS = 30_000
/**
 * How much of the transcript's start is read for its first message (`readParent`): a brief that carries
 * the background can be large, 180 KB seen.
 */
const HEAD_BYTES = 1024 * 1024
/** Where the person's own words come from: the prompt box, an SDK host, remote control. */
const PERSON = new Set(['composer', 'sdk', 'bridge'])
const STORE_FILE = `plugins/store/${NAME}`
/** The most lines the band shows under this session's row, room allowing. */
const BAND_LINES = 6
/** The pane `/budget status` opens, and its tab's title. */
const PANE = 'budget'
const PANE_TITLE = 'Session budget'
/** How long `/budget status` waits to hear whether the pane is drawn before it decides from the surfaces. */
const OPEN_WAIT_MS = 2_000
/** The most rows the pane asks for above the prompt; past them its last line says how many more. */
const PANE_ROWS = 30
/** Rows asked for beyond one a line, for the lines that wrap: an inline pane is no taller than what it draws. */
const PANE_WRAP_ROWS = 4

// What the band above the prompt and the pane draw: written after each count and refresh, read while drawing.
// The pane's value is kept whether or not the pane is open: a reload keeps the pane up and forgets the module.
const rowAtom = atom({ plugin: 'session-budget', key: 'row' } as const, null as BudgetRow | null, { shape: 'row-4' })
// 0.1 to 0.3 kept another value under this key: a different tag reads it as none
const paneAtom = atom({ plugin: 'session-budget', key: 'pane' } as const, null as BudgetPane | null, { shape: 'pane-2' })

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
let panePainted = ''
/** This session's transcript, where its title is read, and how much of it was read already. */
let transcript: string | null = null
let titleSeen = 0
/** The last error a refresh met, logged once; while refreshes fail, nothing is stopped. */
let refreshError = ''
/** The sessions of the store the desktop app archived or deleted, by app id; the last set read well. */
let gone = new Map<string, Gone>()
let goneAt: number | null = null
let goneLogged = ''
/** The transcript's first message was read for the session that started this one: once a process. */
let parentRead = false
/** How many of the app's folders of sessions that read found. */
let goneFolders = 0
/**
 * The session that started each of the store's sessions, by app id, from the
 * app's record of it: read once a process for each one that has no parent
 * (null: nothing started it). Kept here, not in the other session's record,
 * which only that session writes.
 */
const spawned = new Map<string, string | null>()
let linkedLogged = -1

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
 * The session that started this one, for a side session resumed in a later
 * process than the one that sent its first message: `prompt.submit` sees only
 * the messages of this process, so the link is read from the first message at
 * the transcript's start, once. A side session from before the mod was
 * installed is linked so too.
 */
async function readParent($: EngineInterface) {
  if (!rec || parentRead || rec.parent !== null || rec.host === null) return
  try {
    if (transcript === null) transcript = (await $.session.info()).transcriptPath || ''
    if (!transcript) return
    const { size } = await $.fs.stat(transcript)
    if (size === 0) return
    const text = await $.fs.read(transcript, { offset: 0, length: Math.min(size, HEAD_BYTES) })
    const first = firstMessageFrom(typeof text === 'string' ? text : '')
    // no first message yet: it comes by `prompt.submit`; past the part read, none ever
    if (first === null && size < HEAD_BYTES) return
    parentRead = true
    const parent = first === null ? null : parentFrom(first)
    if (parent && parent !== rec.host && rec.parent === null) {
      rec.parent = parent
      save($)
      await logLine($, 'parent', `${parent} (transcript)`)
    }
  } catch {
    // unlinked: the session shows in no tree but its own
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
    // a new record of a desktop-app session the store already knows: it goes on from the earlier one
    if (!rec.joined) {
      const twin = adopt(rec, others, now)
      save($)
      if (twin) await logLine($, 'joined', twin.sid.slice(0, 8))
    }
    const pct = asDefault(await $.store.get(DEFAULT_KEY))
    if (pct !== defaultPct) {
      defaultPct = pct
      changed = true
    }
    // a /budget status just after a session was archived: the marks are read again
    if (force || goneAt === null || now - goneAt >= GONE_EVERY_MS) {
      goneAt = now
      await readGone($, rec)
    }
  }
  figs = figures([...others, rec], now, { sid: rec.sid, account: rec.account })
  // the quota is measured with the session's earlier records (twins.ts); the ranking reads each record's own
  const v = view(rec, asOne(figs, rec, others), eff(), now)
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
 * Which sessions of the store the desktop app archived or deleted, from its
 * marks in each of its folders of sessions (gone.ts). Only in the app. A read
 * that fails keeps the last set, so the band does not lose and find them
 * again; a format this version cannot read gives none. The log says how many,
 * never which or where.
 */
async function readGone($: EngineInterface, rec: Rec) {
  if (rec.host === null) return
  // with no folder read, why: the log says it in a word, never a path
  let why = ''
  let step = 'env'
  // the sessions of the store with no parent, this one too, whose app record has not been read yet
  const linked = new Set([...others, rec].filter(r => r.parent !== null).map(r => r.host))
  const unread = new Set(
    [...others, rec].flatMap(r => (r.host !== null && r.parent === null && !linked.has(r.host) && !spawned.has(r.host) ? [r.host] : [])),
  )
  try {
    // where the app keeps it by default: Claude Code names it to the processes it starts
    // (CLAUDE_CODE_EXECPATH), and to a mod nothing
    const candidates = sessionsDirs(await $.env.get('HOME'), await $.env.get('APPDATA'))
    const found = new Map<string, Gone>()
    let folders = 0
    step = 'exists'
    const roots: string[] = []
    for (const dir of candidates) if (await $.fs.exists(dir)) roots.push(dir)
    if (candidates.length === 0) why = 'no-var'
    else if (roots.length === 0) why = 'not-found'
    step = 'list'
    for (const root of roots) {
      const sep = root.includes('\\') && !root.includes('/') ? '\\' : '/'
      for (const account of await $.fs.list(root)) {
        if (account.kind !== 'dir') continue
        for (const org of await $.fs.list(root + sep + account.name)) {
          if (org.kind !== 'dir') continue
          const dir = root + sep + account.name + sep + org.name
          folders++
          const names = (await $.fs.list(dir)).map(e => e.name)
          step = 'read'
          const idx = names.includes(ARCHIVED_IDX) ? await $.fs.read(dir + sep + ARCHIVED_IDX) : null
          step = 'list'
          for (const [id, kind] of goneIn(names, typeof idx === 'string' ? idx : null)) found.set(id, kind)
          for (const host of unread) {
            if (!names.includes(recordName(host))) continue
            try {
              const text = await $.fs.read(dir + sep + recordName(host))
              const parent = spawnedFrom(typeof text === 'string' ? text : '')
              // one not read whole is read again at the next pass
              if (parent !== undefined) spawned.set(host, parent === host ? null : parent)
            } catch {
              // unread: the session stays where its own record puts it
            }
          }
        }
      }
    }
    if (roots.length > 0 && folders === 0) why = 'no-dirs'
    // only the sessions of the store: the rest of the app's are no business of the mod's
    const hosts = new Set(others.map(r => r.host))
    gone = new Map([...found].filter(([id]) => hosts.has(id)))
    goneFolders = folders
  } catch (err) {
    // what failed and its code (EACCES, ENOENT, ...), not its message, which may hold a path
    const code = err && typeof err === 'object' && 'code' in err && typeof err.code === 'string' ? err.code : 'error'
    const note = `failed ${step} ${/^[A-Za-z_]{1,20}$/.test(code) ? code : 'error'}`
    if (note !== goneLogged) {
      goneLogged = note
      await logLine($, 'gone', note)
    }
    return
  }
  await linkSelf($, rec)
  const links = [...spawned.values()].filter(p => p !== null).length
  if (links !== linkedLogged) {
    linkedLogged = links
    await logLine($, 'linked', `${links} from the app's records`)
  }
  const kinds = [...gone.values()]
  // folders=0: nothing is hidden; `why` says what was missing
  const note =
    `archived=${kinds.filter(k => k === 'archived').length} deleted=${kinds.filter(k => k === 'deleted').length} folders=${goneFolders}` +
    (why ? ` why=${why}` : '')
  if (note !== goneLogged) {
    goneLogged = note
    await logLine($, 'gone', note)
  }
}

const goneOf = (host: string): Gone | null => gone.get(host) ?? null

/** This session, with no parent of its own yet: the app's record names the one that started it. Its own record is this session's to write. */
async function linkSelf($: EngineInterface, rec: Rec) {
  const parent = rec.host === null || rec.parent !== null ? null : (spawned.get(rec.host) ?? null)
  if (parent === null) return
  rec.parent = parent
  save($)
  await logLine($, 'parent', `${parent} (app)`)
}

/** The other sessions with the parents the app's records name, for the ones whose own record has none. */
function withLinks(recs: readonly Rec[]): Rec[] {
  return recs.map(r => {
    const parent = r.parent === null && r.host !== null ? spawned.get(r.host) : null
    return parent ? { ...r, parent } : r
  })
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
 * `/budget status` where no pane is drawn, and `/budget status all`: where this
 * session stands, the sessions it shows, and where the week's points went.
 */
function statusReply(v: View, extra: number, all: boolean): string {
  const status = t.statusText(v, extra, mode !== 'enforce')
  if (!figs || !rec) return status
  const r = ranking(rec, withLinks(others), figs, eff().blockPct, all, goneOf)
  const more = r.more ? t.moreText(r.more.count, r.more.points, r.more.usd) : ''
  const rest = r.rest ? t.restText(r.rest.count, r.rest.points, r.rest.usd) : ''
  return [status, t.rankTable(r.rows), more, rest, t.footText(figs.bars.all)].filter(Boolean).join('\n\n')
}

/**
 * The pane: the week, every session on this computer this week as `/budget
 * status all` lists them, this session's tree first, each one's cost, and
 * where the week's points went.
 */
function paneData(v: View): BudgetPane | null {
  if (!figs || !rec) return null
  const dry = mode !== 'enforce'
  const r = ranking(rec, withLinks(others), figs, eff().blockPct, true, goneOf)
  const rows = selfFirst(r.rows).map(row => ({
    depth: row.depth,
    label: (row.isSelf ? 'This session · ' : '') + row.label,
    share: t.paneShare(row),
    cost: t.fmt(row.usd, 'usd'),
    after: t.paneAfter(row),
    isSelf: row.isSelf,
    isOver: row.isOver,
  }))
  return {
    // with no week to tell (no reading yet, an API key), where this session stands
    week: t.weekLine(v, dry, t.PLAIN) || (t.headline(v, rec.extra, dry, t.PLAIN)[0] ?? ''),
    rows,
    moreCount: r.more?.count ?? 0,
    more: r.more ? t.moreText(r.more.count, r.more.points, r.more.usd) : '',
    foot: t.footText(figs.bars.all),
    glance: t.row(v, dry),
    isOver: v.over,
  }
}

/**
 * Opens the pane, or brings it back, with the figures as they are now and the
 * rows they need: whether a surface draws it. An open the person asked for is
 * drawn on any attached surface; where the engine does not answer soon, that
 * is what decides.
 */
async function openPane($: EngineInterface): Promise<boolean> {
  await paint($)
  try {
    const pane = current ? paneData(current) : null
    const rows = Math.min(PANE_ROWS, pane ? t.paneRows(pane) + PANE_WRAP_ROWS : PANE_ROWS)
    const opened = $.ui.open({ id: PANE, title: PANE_TITLE, closeOnEscape: true, rows }).catch(() => null)
    const late = new Promise<'late'>(done => {
      $.clock.after(OPEN_WAIT_MS, () => done('late'))
    })
    const r = await Promise.race([opened, late])
    if (r === null) return false
    if (r !== 'late') return r.isPlaced
    return (await $.session.surfaces()).length > 0
  } catch {
    return false
  }
}

/** The sessions this one started in the desktop app (and theirs), in tree order, as lines under its row. */
function bandLines(): BudgetUnder[] {
  if (!figs || !rec) return []
  return ranking(rec, withLinks(others), figs, eff().blockPct, false, goneOf)
    .rows.filter(r => r.depth > 0)
    .map(r => ({ depth: r.depth, label: r.label, tail: t.bandTail(r), isOver: r.isOver }))
}

/** Redraws the band and the pane when what they say changed. */
async function paint($: EngineInterface) {
  // no view (the budgets could not be read): no row, rather than one that says stopped
  const text = current ? t.row(current, mode !== 'enforce') : ''
  const row: BudgetRow | null = current ? { text, isOver: current.over, under: bandLines() } : null
  const key = JSON.stringify(row)
  if (key !== painted) {
    painted = key
    await update($, rowAtom, () => row)
  }
  const pane = current ? paneData(current) : null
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
        argumentHint: '[status | status all | 25% | +5% | reset | default 5% | help]',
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
    await readParent($)
    try {
      await settle($) // a session already over its quota hears it now
    } catch {
      // ignore: the timer decides again
    }
    try {
      $.clock.every(REFRESH_EVERY_MS, () => {
        void readTitle($)
          .then(() => readParent($))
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
        (PERSON.has(e.origin.kind) && cmd.kind !== 'help' && !(cmd.kind === 'default' && cmd.value === 'show'))
      const before = await refresh($, true, shows)
      if (!rec) return { text: `${NAME} has not loaded in this session.` }
      if (!before || !figs) {
        return { text: `${NAME} could not read the session budgets (${refreshError || 'no figures'}); nothing is stopped meanwhile.` }
      }
      const dry = mode !== 'enforce'
      if (cmd.kind === 'help') return { text: HELP }
      if (cmd.kind === 'status') {
        // the person's `/budget status` opens the pane, which lists every session: the reply keeps to this one
        if (!cmd.all && PERSON.has(e.origin.kind) && (await openPane($))) {
          return { text: [t.statusText(before, rec.extra, dry), t.paneNote()].join('\n\n') }
        }
        return { text: statusReply(before, rec.extra, cmd.all === true) }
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
      // measured as `decide` measures it: with the session's earlier records
      const after = view(rec, asOne(figs, rec, others), eff(), await $.clock.now())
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

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const pane = await read($, paneAtom)
    if (!pane) return <Text dimColor>No figures right now: the next request or the minute's refresh brings them.</Text>
    // the desktop app's small form of the pane: this session's row, as above the prompt
    if (e.props.placement === 'widget') {
      return (
        <Text mono dimColor={!pane.isOver} color={pane.isOver ? 'red' : undefined}>
          {pane.glance}
        </Text>
      )
    }
    // one face, as the band: the columns count on it
    const lines = t.paneLines(pane, e.props.bodyColumns, e.props.scroll.bodyRows)
    return (
      <Box flexDirection="column">
        {lines.map(l => (
          <Text mono bold={l.isSelf === true} dimColor={l.isDim === true} color={l.isOver ? 'red' : undefined} wrap={l.isRow ? 'truncate-end' : undefined}>
            {l.text || ' '}
          </Text>
        ))}
      </Box>
    )
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    try {
      const row = await read($, rowAtom)
      if (!row || e.props.hasSurvey) return next(e)
      const { Box, Text } = $.ui.resolve(e)
      // this session's row wraps where the band is narrow; a line under it is one row, cut at its end if it must
      // one face for the whole band, the surface's monospaced one: the app draws a line with the tree's marks in
      // it anyway, and the meters' column counts on it
      const line = (l: BudgetLine, isOwn = false) => (
        <Text mono dimColor={!l.isOver} color={l.isOver ? 'red' : undefined} wrap={isOwn ? undefined : 'truncate-end'}>
          {l.text}
        </Text>
      )
      const under = row.under ?? []
      if (under.length === 0) return line(row, true)
      // the lines under this session's row, as many as the band has room for; past them, how many more
      const room = Math.max(0, Math.min(BAND_LINES, e.props.maxRows - 1))
      const shown: BudgetUnder[] = under.length <= room ? [...under] : under.slice(0, Math.max(0, room - 1))
      const more = under.length - shown.length
      if (more > 0 && room > 0) shown.push({ depth: 1, label: t.bandMore(more), tail: '', isOver: false })
      // drawn as `tree` draws a folder, over the lines shown: the last one closes the tree; names first, meters in a column
      const tree = t.bandTree(shown, e.props.bodyColumns)
      return (
        <Box flexDirection="column">
          {line(row, true)}
          {shown.map((l, i) => line({ text: tree[i] ?? '', isOver: l.isOver }))}
        </Box>
      )
    } catch {
      return next(e)
    }
  })
}
