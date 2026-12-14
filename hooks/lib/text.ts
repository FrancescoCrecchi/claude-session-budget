// What the person and the model read.
//
// The command's replies are markdown (the desktop app and the terminal draw
// them so); the band above the prompt, the notices and what the model reads
// are plain text. The same functions write both, through a Style.

import type { BarKey } from './record'
import type { Config, View } from './quota'
import type { Row } from './ranking'

export type Style = { b: (s: string) => string; code: (s: string) => string }
export const MD: Style = { b: s => `**${s}**`, code: s => '`' + s + '`' }
export const PLAIN: Style = { b: s => s, code: s => `"${s}"` }

/**
 * A figure as the person reads it: one decimal, and two under one, so a small
 * quota and what is used of it do not read as the same tenth.
 */
export function num(x: number): string {
  const places = Math.abs(x) < 1 ? 100 : 10
  // `|| 0`: a figure that rounds to nothing reads "0", never "-0"
  return String(Math.round(x * places) / places || 0)
}

export function fmt(value: number, unit: 'pct' | 'usd'): string {
  if (unit === 'pct') return `${num(value)}%`
  return '$' + (value && Math.abs(value) < 0.1 ? value.toFixed(4).replace(/0+$/, '').replace(/\.$/, '') : value.toFixed(2))
}

function points(x: number): string {
  return `${num(x)} ${num(x) === '1' ? 'point' : 'points'}`
}

/** Every character a meter is drawn with. */
export const METER = '●○'

/**
 * The share used, as dots: ●●○○○○○○○○. A dot is full from half of its tenth.
 * What is under a dot is in the figure beside the meter, which has the
 * decimals: 0.4.8 drew the dot being filled by quarters (◔ ◑ ◕) and 0.4.9
 * took them out again.
 */
export function meter(used: number, limit: number, width = 10): string {
  const share = limit <= 0 ? 1 : used / limit
  const ratio = Number.isFinite(share) ? Math.min(1, Math.max(0, share)) : 0
  const filled = Math.round(ratio * width)
  return '●'.repeat(filled) + '○'.repeat(width - filled)
}

export function barLabel(bar: BarKey): string {
  return bar === 'all' ? 'weekly limit (all models)' : 'weekly limit (Fable)'
}

/** How long until `at`: "2 d 12 h", "5 h 20 min", "12 min". */
export function timeLeft(at: number, now: number): string {
  const min = Math.max(0, Math.round((at - now) / 60_000))
  const d = Math.floor(min / 1440)
  const h = Math.floor((min % 1440) / 60)
  const m = min % 60
  if (d > 0) return `${d} d ${h} h`
  if (h > 0) return `${h} h ${m} min`
  return m > 0 ? `${m} min` : 'under a minute'
}

function resetIn(v: View): string {
  const at = v.week?.resetsAt ?? null
  return at === null ? '' : ` in ${timeLeft(at, v.at)}`
}

export function usedText(v: View): string {
  if (v.unit === 'usd') return `${fmt(v.used, 'usd')} API-equivalent`
  if (!v.measured) return 'not measured yet (no reading of the plan this week)'
  return `${num(v.used)}% of the ${barLabel(v.bar)}`
}

export function quotaText(v: View, extra: number): string {
  const origin = v.custom ? 'set for this session' : 'default'
  const raised = extra ? `, including ${fmt(extra, v.unit)} added for this week` : ''
  return `Quota ${fmt(v.limit, v.unit)} (${origin}${raised})`
}

function unblockHint(v: View, s: Style): string {
  if (v.unit === 'usd') return `${s.code('/budget +50$')} (50 more dollars this week) or ${s.code('/budget 300$')} (a new quota)`
  return `${s.code('/budget +5%')} (5 more points this week) or ${s.code('/budget 25%')} (a new quota)`
}

/** What lets this session go on once the week is used up: points of the reserve, or nothing. */
function reserveHint(v: View, s: Style): string {
  const w = v.week
  if (!w) return ''
  if (w.reserveLeft >= 0.1) {
    const pts = num(Math.min(5, Math.floor(w.reserveLeft * 10) / 10))
    return (
      `To let this session go on: ${s.code(`/budget +${pts}%`)} takes ${pts} points from the reserve kept for ` +
      `claude.ai and other devices (${num(w.reserveLeft)}% left), for this week only.`
    )
  }
  return "The reserve is used up too: to go on anyway, lower reserve_pct in the plugin's settings."
}

/** The week used up, for a session whose own quota is not. */
function weekFullLines(v: View, dry: boolean, s: Style): string[] {
  const w = v.week
  if (!w) return []
  const head = `${s.b(`The week is used up: ${num(w.used)}% of the ${num(w.ceiling)}% all sessions share.`)}`
  const until = `until the weekly reset${resetIn(v)}`
  if (dry) {
    return [
      `${head} Dry run: every session goes on.`,
      `In enforce mode every session on this computer would stop ${until}. ${reserveHint(v, s)}`,
    ]
  }
  return [`${head} Every session on this computer is stopped ${until}.`, reserveHint(v, s)]
}

/** The first lines of every reply: where this session stands, and what to do when it is over. */
export function headline(v: View, extra: number, dry: boolean, s: Style = MD): string[] {
  if (v.ownOver) {
    const used = `${fmt(v.used, v.unit)} of ${fmt(v.limit, v.unit)}`
    const lines = dry
      ? [
          `${s.b(`This session has used its quota: ${used}.`)} Dry run: it goes on.`,
          `In enforce mode it would be stopped now. To give it more: ${unblockHint(v, s)}.`,
        ]
      : [`${s.b(`This session has used its quota: ${used}.`)} It is stopped.`, `To go on: ${unblockHint(v, s)}, or start a new session.`]
    const w = v.week
    if (w?.full) {
      const who = dry ? 'in enforce mode every session on this computer would stop' : 'every session on this computer is stopped'
      lines.push(
        `Besides, the week is used up (${num(w.used)}% of the ${num(w.ceiling)}% all sessions share): ${who} ` +
          `until the weekly reset${resetIn(v)}. ${reserveHint(v, s)}`,
      )
    }
    return lines
  }
  if (v.week?.full) return weekFullLines(v, dry, s)
  if (v.unit === 'pct' && !v.measured) {
    return [`${s.b(`This session: not measured yet, its quota is ${fmt(v.limit, 'pct')}.`)} The plan's weekly bar has not been read this week.`]
  }
  let note = ''
  if (v.custom) note = extra ? ` Set for this session, with ${fmt(extra, v.unit)} added this week.` : ' Set for this session.'
  else if (extra) note = ` It includes ${fmt(extra, v.unit)} added this week.`
  return [`${s.b(`This session: ${fmt(v.used, v.unit)} of its ${fmt(v.limit, v.unit)} quota.`)}${note}`]
}

/** The week all the sessions here share, in one line; empty with no cap or no reading. */
export function weekLine(v: View, dry: boolean, s: Style = MD): string {
  const w = v.week
  if (!w) return ''
  const label = s.b('The week:')
  const bar = w.bar === 'fable' ? ' on the Fable bar' : ''
  const resets = w.resetsAt === null ? '' : ` · resets${resetIn(v)}`
  if (w.reached && !w.full) {
    if (w.stale) {
      const again = w.bar === 'fable' ? 'the Fable bar is read again with the next plan card' : 'the next request reads it again'
      return `${label} it read ${num(w.used)}%${bar} over half an hour ago: ${again}.`
    }
    return (
      `${label} used up (${num(w.used)}% of the ${num(w.ceiling)}% all sessions share${bar}): ` +
      `this session goes on with ${points(w.spare)} from the reserve${resets}`
    )
  }
  let text = `${label} ${num(w.used)}% used${bar} of the ${num(w.ceiling)}% all sessions share, ${w.left > 0 ? `${points(w.left)} left` : 'none left'}`
  if (v.unit === 'pct' && !v.over && w.left < v.limit - v.used) {
    text += dry ? ': this session would stop there, before its quota' : ': this session stops there, before its quota'
  }
  return text + resets
}

/** `/budget status`, and the replies to the commands that change a quota: the headline, the week, and what is given. */
export function statusText(v: View, extra: number, dry: boolean, s: Style = MD, lead = ''): string {
  const head = headline(v, extra, dry, s).filter(Boolean).join('\n')
  // a week line under a headline that already says the week is used up says it twice
  const week = v.week?.full && !v.ownOver ? '' : weekLine(v, dry, s)
  return [lead, head, week].filter(Boolean).join('\n\n')
}

/** Escapes what a markdown table cell would read as markup. */
export function escapeMd(text: string): string {
  return text.replace(/[\\`*_|[\]<>~#]/g, c => '\\' + c)
}

export function cut(text: string, max: number): string {
  return text.length > max ? text.slice(0, max - 1).trimEnd() + '…' : text
}

/**
 * A blank as wide as a digit (U+2007), for the tree's indentation in a table:
 * drawn as HTML, plain spaces fold into one and a table's font is
 * proportional, where a plain space is half as wide as the tree's marks.
 */
const BLANK = '\u2007'
/** Nothing to see, and not a space: a table cell that would start with blanks keeps them behind it. */
const GUARD = '\u200b'

/**
 * What stands before each session in a tree drawn as `tree` draws a folder,
 * from the sessions' depths in tree order (0: the root, nothing before it):
 * `├── ` before one with a later one beside it, `└── ` before the last, and
 * under each level above, `│` while that level goes on. `blank` is what the
 * indentation is made of: a space where the font has one width, as in the band.
 */
export function treePrefixes(depths: readonly number[], blank = ' '): string[] {
  // whether, after line i, another session comes at `level` before the tree goes back above it
  const goesOn = (i: number, level: number) => {
    for (let j = i + 1; j < depths.length; j++) {
      const d = depths[j] ?? 0
      if (d < level) return false
      if (d === level) return true
    }
    return false
  }
  return depths.map((depth, i) => {
    if (depth <= 0) return ''
    let above = ''
    for (let level = 1; level < depth; level++) above += (goesOn(i, level) ? '│' + blank + blank : blank + blank + blank) + ' '
    return above + (goesOn(i, depth) ? '├── ' : '└── ')
  })
}

/**
 * The ranking as a markdown table: the sessions under this one drawn as a tree
 * in their names, and each session's meter after its name, as in the band.
 */
export function rankTable(ranks: readonly Row[]): string {
  const before = treePrefixes(ranks.map(r => r.depth), BLANK)
  const rows = ranks.map((r, i) => {
    const tree = before[i] ?? ''
    // listing every session, this one may stand under the one that started it
    const label = (tree.startsWith(BLANK) ? GUARD : '') + tree + (r.isSelf ? '**This session** · ' : '') + escapeMd(r.label) + (r.gone ? ` (${r.gone})` : '')
    return `| ${label} | ${meter(r.points, r.limit)} | ${num(r.points)}% of ${num(r.limit)}% | ${fmt(r.usd, 'usd')} |`
  })
  return ['| Session | | Used | Cost |', '|---|---|---|---|', ...rows].join('\n')
}

/** A session under this one, in the band above the prompt: how far under, its name, and what stands to its right. */
export type BandLine = { depth: number; label: string; tail: string }

/**
 * What stands to the right of a session's name in the band: its share of the
 * plan against its quota, and whether the app archived or deleted it (one that
 * stays only to hold a session under it).
 */
export function bandTail(r: Row): string {
  return `${meter(r.points, r.limit)} ${num(r.points)}% / ${num(r.limit)}%${r.isOver ? ' · over quota' : ''}${r.gone ? ` · ${r.gone}` : ''}`
}

/** What the band leaves out past its rows, as the tree's last line: the sessions `/budget status` lists. */
export function bandMore(count: number): string {
  return `… ${count} more: /budget status`
}

/** The widest the names' column gets, the tree's marks included: the meters stay near the names. */
const BAND_NAMES = 48
/** The narrowest it gets in a band too narrow for both: past that the line is cut at its end. */
const BAND_NAMES_MIN = 16
const BAND_GAP = 2

/**
 * The lines under a session's row: the tree's marks, each session's name,
 * then its meter, the meters in one column. The column starts after the
 * longest name; names are cut where the meters would not fit `columns`
 * otherwise. A line without a tail (the one for the rest) is its name alone.
 * Widths are counted in characters: the band draws these lines in a font of
 * one width.
 */
export function bandTree(lines: readonly BandLine[], columns: number): string[] {
  const width = (text: string) => [...text].length
  const marks = treePrefixes(lines.map(l => l.depth))
  const heads = lines.map((l, i) => ({ ...l, mark: marks[i] ?? '' }))
  const measured = heads.filter(h => h.tail !== '')
  const tail = Math.max(0, ...measured.map(h => width(h.tail)))
  const longest = Math.max(0, ...measured.map(h => width(h.mark) + width(h.label)))
  // a surface that gives no width leaves the names whole
  const fits = Number.isFinite(columns) && columns > 0 ? columns - tail - BAND_GAP : BAND_NAMES
  const column = Math.min(longest, BAND_NAMES, Math.max(BAND_NAMES_MIN, fits))
  return heads.map(h => {
    if (h.tail === '') return h.mark + h.label
    const name = h.mark + cut(h.label, Math.max(1, column - width(h.mark)))
    return name + ' '.repeat(Math.max(0, column - width(name)) + BAND_GAP) + h.tail
  })
}

/**
 * The sessions `/budget status` leaves out, when it shows this one with the
 * ones under it: how many used the week, and how much of it.
 */
export function restText(count: number, pts: number, usd: number, s: Style = MD): string {
  if (count === 0) return 'No other session on this computer used any of the week.'
  const which = count === 1 ? 'The 1 other session' : `The ${count} other sessions`
  return `${which} on this computer: ${num(pts)}% of the week, ${fmt(usd, 'usd')}. To list every session: ${s.code('/budget status all')}.`
}

/** A session in the pane: as `BudgetPaneRow` in the contract. */
export type PaneRow = { depth: number; label: string; share: string; cost: string; after: string; isSelf: boolean; isOver: boolean }

/** A line the pane draws: a session's (`isRow`, cut at its end where narrow), or a note in dim. */
export type PaneLine = { text: string; isRow?: true; isSelf?: boolean; isOver?: boolean; isDim?: true }

/** A session's meter and share in the pane, as in the band. */
export function paneShare(r: Row): string {
  return `${meter(r.points, r.limit)} ${num(r.points)}% / ${num(r.limit)}%`
}

/** What ends a session's line in the pane, after its cost. */
export function paneAfter(r: Row): string {
  return `${r.isOver ? ' · over quota' : ''}${r.gone ? ` · ${r.gone}` : ''}`
}

/** The widest the pane's names get, the tree's marks included. */
const PANE_NAMES = 56

/**
 * The pane's sessions, one line each: the tree's marks and the name, then the
 * meter and share, then the cost, each in a column, and what ends the line.
 * Names are cut where the columns would not fit `columns`. Counted in
 * characters: the pane draws them in a font of one width.
 */
export function paneTable(rows: readonly PaneRow[], columns: number): string[] {
  const width = (text: string) => [...text].length
  const marks = treePrefixes(rows.map(r => r.depth))
  const share = Math.max(0, ...rows.map(r => width(r.share)))
  const cost = Math.max(0, ...rows.map(r => width(r.cost)))
  const right = share + BAND_GAP + cost
  const longest = Math.max(0, ...rows.map((r, i) => width(marks[i] ?? '') + width(r.label)))
  // a surface that gives no width leaves the names whole, up to the widest
  const fits = Number.isFinite(columns) && columns > 0 ? columns - right - BAND_GAP : PANE_NAMES
  const column = Math.min(longest, PANE_NAMES, Math.max(BAND_NAMES_MIN, fits))
  return rows.map((r, i) => {
    const mark = marks[i] ?? ''
    const name = mark + cut(r.label, Math.max(1, column - width(mark)))
    const pad = (text: string, to: number) => text + ' '.repeat(Math.max(0, to - width(text)))
    return pad(name, column) + ' '.repeat(BAND_GAP) + pad(r.share, share) + ' '.repeat(BAND_GAP) + ' '.repeat(Math.max(0, cost - width(r.cost))) + r.cost + r.after
  })
}

/** What the pane lays out: as `BudgetPane` in the contract. */
export type PaneParts = { week: string; rows: readonly PaneRow[]; moreCount: number; more: string; foot: string }

/** The lines the pane needs to show everything, for the room it asks for when it opens. */
export function paneRows(p: PaneParts): number {
  const notes = [p.more, p.foot].filter(Boolean).length
  return (p.week ? 2 : 0) + p.rows.length + (notes ? notes + 1 : 0)
}

/**
 * What the pane draws in `bodyRows` rows of `columns`: the week, the sessions,
 * then the notes. Where they do not all fit, the notes go first, then the
 * sessions past the room, told in one line: the sessions come first, this
 * session's tree at their head.
 */
export function paneLines(p: PaneParts, columns: number, bodyRows: number): PaneLine[] {
  const table = paneTable(p.rows, columns)
  const wide = Number.isFinite(columns) && columns > 0 ? columns : Infinity
  const head: PaneLine[] = p.week ? [{ text: p.week }, { text: '' }] : []
  const headRows = p.week ? Math.ceil([...p.week].length / wide) + 1 : 0
  const body: PaneLine[] = p.rows.map((r, i) => ({ text: table[i] ?? '', isRow: true, isSelf: r.isSelf, isOver: r.isOver }))
  const notes: PaneLine[] = [p.more, p.foot].filter(Boolean).map(text => ({ text, isDim: true }))
  const room = Number.isFinite(bodyRows) && bodyRows > 0 ? bodyRows : Infinity
  const noteRows = notes.reduce((sum, n) => sum + Math.ceil([...n.text].length / wide), notes.length ? 1 : 0)
  if (headRows + body.length + noteRows <= room) return [...head, ...body, ...(notes.length ? [{ text: '' }, ...notes] : [])]
  const left = Math.max(1, room - headRows)
  if (body.length <= left) return [...head, ...body]
  const shown = body.slice(0, Math.max(0, left - 1))
  const hidden = body.length - shown.length + p.moreCount
  return [...head, ...shown, { text: `… ${hidden} more ${hidden === 1 ? 'session' : 'sessions'}: /budget status all`, isDim: true }]
}

/** The sessions a ranking lists past its most rows: how many, and how much of the week they used. */
export function moreText(count: number, pts: number, usd: number): string {
  const which = count === 1 ? '1 more session' : `${count} more sessions`
  return `${which} this week, not listed: ${num(pts)}% of the week, ${fmt(usd, 'usd')}.`
}

/** `/budget status` once the pane is open: where the other sessions are. */
export function paneNote(s: Style = MD): string {
  return (
    `The sessions on this computer this week, with their cost, are in the ${s.b('Session budget')} pane, ` +
    `updated as they go. To list them here: ${s.code('/budget status all')}.`
  )
}

/** Where the bar's points went this week. */
export function footText(all: { value: number | null; shared: number; elsewhere: number }): string {
  if (all.value === null) return 'No reading of the plan this week yet.'
  const here = all.shared > 0 ? points(all.shared) : 'no points'
  const away = all.elsewhere <= 0 ? 'none' : all.shared > 0 ? num(all.elsewhere) : points(all.elsewhere)
  return `Since counting started this week, ${here} went to the sessions here and ${away} to claude.ai or other devices.`
}

/** `/budget default`: the default quota, and where it comes from. */
export function defaultText(pct: number | null, cfg: Config, effective: Config, dry: boolean, s: Style = MD): string {
  const stops = dry ? 'would stop there in enforce mode' : 'stops there'
  const what =
    `every session on this computer without a quota of its own ${stops}, and is first warned at ` +
    `${fmt(effective.warnPct, 'pct')}.`
  if (pct === null) {
    return (
      `${s.b(`The default quota is ${fmt(cfg.blockPct, 'pct')}`)}, from the block_pct setting: ${what} ` +
      `To change it for every session: ${s.code('/budget default 5%')}.`
    )
  }
  return (
    `${s.b(`The default quota is ${fmt(pct, 'pct')}`)}, set with ${s.code('/budget default')}: ${what} ` +
    `It overrides the block_pct setting (${fmt(cfg.blockPct, 'pct')}) until ${s.code('/budget default reset')}.`
  )
}

export function warningText(v: View, extra: number, dry: boolean): string {
  const stops = dry ? 'would stop (dry run)' : 'stops'
  const week = weekLine(v, dry, PLAIN)
  return (
    `Session budget: ${meter(v.used, v.limit)} ${usedText(v)} used this week. ` +
    `${quotaText(v, extra)}: the session ${stops} when it reaches it.${week ? ' ' + week + '.' : ''}`
  )
}

export function weekWarningText(v: View, dry: boolean): string {
  const w = v.week
  if (!w) return ''
  const stops = dry ? 'would stop in enforce mode' : 'stops'
  return (
    `Session budget: the week is at ${num(w.used)}% of the ${barLabel(w.bar)}, ${num(w.left)}% before the ` +
    `${num(w.ceiling)}% all sessions share: there every session on this computer ${stops}, whatever its quota.`
  )
}

/** A session over its quota or a full week, as a notice, a refused prompt or a refused tool call reads it. */
export function blockedText(v: View, extra: number, dry: boolean): string {
  return 'Session budget: ' + headline(v, extra, dry, PLAIN).filter(Boolean).join(' ')
}

/** For the model, when a command freed the session. */
export function resumeNote(v: View, command: string): string {
  return (
    `The person ran "${command}": this session had been stopped by its budget and can go on. Its quota is now ` +
    `${fmt(v.limit, v.unit)} and it has used ${usedText(v)} this week. If the block stopped you in the middle of a ` +
    'task, pick it up from where you stopped, without asking to confirm; messages that arrived during the block ' +
    'are above. If nothing was left to do, say in one line that the session is active again.'
  )
}

/** The prompt as the person typed it, without the reminders the app puts in front. */
export function typedText(prompt: string): string {
  return prompt.replace(/<system-reminder>[\s\S]*?<\/system-reminder>\s*/g, '').trim()
}

// An opening tag, with or without the `\~` some surfaces write after the `<`.
const OPEN = String.raw`<(?:\\?~)?`

/**
 * A prompt as a label: the typed words without the blocks the app wraps around
 * them (context, command output) and without tags. A shell command typed with
 * `!` keeps its command. A block cut short (heads are stored cut) goes to the end.
 */
export function cleanHead(text: string): string {
  let s = typedText(text)
  s = s.replace(new RegExp(`${OPEN}bash-input>([\\s\\S]*?)(?:${OPEN}/bash-input>|$)`, 'gi'), ' ! $1 ')
  s = s.replace(new RegExp(`${OPEN}([a-z]\\w*(?:-\\w+)+)\\b[^>]*>[\\s\\S]*?(?:${OPEN}/\\1>|$)`, 'gi'), ' ')
  s = s.replace(new RegExp(`${OPEN}/?[a-z][\\w:-]*(?:\\s[^<>]*)?/?>`, 'gi'), ' ')
  return s.replace(/\s+/g, ' ').trim()
}

/** The row above the prompt: the session against its quota, then the week all sessions share against its cap. */
export function row(v: View, dry: boolean): string {
  const own = v.measured || v.unit === 'usd' ? `${meter(v.used, v.limit)} ${fmt(v.used, v.unit)} / ${fmt(v.limit, v.unit)}` : 'not measured yet'
  const w = v.week ? ` · weekly budget ${meter(v.week.used, v.week.ceiling)} ${num(v.week.used)} / ${num(v.week.ceiling)}%` : ''
  const state = !v.over
    ? dry
      ? ' · dry run'
      : ''
    : !dry
      ? ' · stopped'
      : v.ownOver
        ? ' · over quota, not stopped (dry run)'
        : ' · week full, not stopped (dry run)'
  return `session budget ${own}${w}${state}`
}
