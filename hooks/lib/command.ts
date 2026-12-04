// `/budget` and its arguments.

import type { Rec } from './record'
import type { View } from './quota'
import type { Figures } from './points'
import { fmt, num } from './text'

export type Command =
  /** `all`: every session, not only this one and the ones under it. */
  | { kind: 'status'; all?: true }
  /** `/budget pane`: opens the pane beside the chat; `all` as for status. */
  | { kind: 'pane'; all?: true }
  | { kind: 'help' }
  | { kind: 'reset' }
  | { kind: 'set'; value: number; unit: 'pct' | 'usd' | null }
  | { kind: 'add'; value: number; unit: 'pct' | 'usd' | null }
  /** `/budget default`: `show`, a new default in points, or `reset` to block_pct. */
  | { kind: 'default'; value: number | 'show' | 'reset' }
  | { kind: 'unknown'; text: string; why?: string }

const ARGS_RE = /^\s*(?:(reset)|(\+)?\s*(\$)?\s*(\d+(?:[.,]\d+)?)\s*([%$])?)?\s*$/i

export function parseArgs(args: string): Command {
  const text = args.trim()
  if (/^(status|show)?$/i.test(text)) return { kind: 'status' }
  if (/^((status|show)\s+)?all$/i.test(text)) return { kind: 'status', all: true }
  const pane = /^pane(\s+all)?$/i.exec(text)
  if (pane) return pane[1] ? { kind: 'pane', all: true } : { kind: 'pane' }
  if (/^help$/i.test(text)) return { kind: 'help' }
  const d = /^default(?:\s+(.*))?$/i.exec(text)
  if (d) return parseDefault(d[1]?.trim() ?? '', text)
  const m = ARGS_RE.exec(text)
  if (!m) return { kind: 'unknown', text }
  const [, reset, plus, dollar, number, suffix] = m
  if (reset) return { kind: 'reset' }
  if (!number) return { kind: 'unknown', text }
  const value = Number(number.replace(',', '.'))
  const unit = dollar || suffix === '$' ? 'usd' : suffix === '%' ? 'pct' : null
  return plus ? { kind: 'add', value, unit } : { kind: 'set', value, unit }
}

const DEFAULT_RE = /^(\d{1,3}(?:[.,]\d+)?)\s*%?$/

function parseDefault(arg: string, text: string): Command {
  if (arg === '' || /^(show|status)$/i.test(arg)) return { kind: 'default', value: 'show' }
  if (/^reset$/i.test(arg)) return { kind: 'default', value: 'reset' }
  const m = DEFAULT_RE.exec(arg)
  const value = m?.[1] ? Number(m[1].replace(',', '.')) : NaN
  if (!(value > 0 && value <= 100)) {
    const why = arg.includes('$')
      ? 'the default quota is in points of the weekly limit, for example "/budget default 5%".'
      : 'the default quota is a share of the weekly limit above 0 and at most 100, for example "/budget default 5%".'
    return { kind: 'unknown', text, why }
  }
  return { kind: 'default', value }
}

/**
 * Applies a command to the session's record and says what was done. A quota is
 * the most the session may use: raising it takes nothing from the others. Once
 * the week is used up, `+N` also gives the session N points of the reserve, for
 * this week only.
 */
export function apply(cmd: Command, rec: Rec, v: View, figs: Figures, opts: { usdQuotas: boolean }): string {
  if (cmd.kind === 'status' || cmd.kind === 'pane' || cmd.kind === 'help' || cmd.kind === 'default') return ''
  if (cmd.kind === 'unknown') return cmd.why ? `Not applied: ${cmd.why}` : `Not understood: "${cmd.text}".\n\n${HELP}`
  if (cmd.kind === 'reset') {
    rec.quota = null
    rec.extra = 0
    return 'Done: quota back to the default.'
  }
  const unit = cmd.unit ?? v.unit
  if (unit === 'usd' && !opts.usdQuotas) {
    return 'Not applied: this session reads the plan\'s weekly limit, so its quota is in points of it (for example "/budget 25%").'
  }
  if (cmd.kind === 'set') {
    rec.quota = { unit, value: cmd.value }
    rec.extra = 0
    return `Done: quota set to ${fmt(cmd.value, unit)}.`
  }
  if (unit !== v.unit) {
    const kind = v.unit === 'usd' ? 'dollars' : 'percent'
    return `Not applied: this session's quota is in ${kind}, ${fmt(cmd.value, unit)} cannot be added to it.`
  }
  const w = v.week
  if (w && w.reached) {
    const rate = figs.bars.all.rate
    const pts = unit === 'pct' ? cmd.value : rate ? cmd.value * rate : Infinity
    if (pts > w.reserveLeft + 1e-9) {
      if (w.reserveLeft < 0.1) return 'Not applied: the week is used up and so is its reserve.'
      return (
        `Not applied: the week is used up and its reserve has only ${num(w.reserveLeft)}% left: ` +
        `send "/budget +${num(Math.floor(w.reserveLeft * 10) / 10)}%" or less.`
      )
    }
    const own = rec.reserve
    rec.reserve = { granted: (own?.granted ?? 0) + pts, base: own?.base ?? v.pct }
    rec.extra += cmd.value
    return (
      `Done: added ${fmt(cmd.value, unit)} for this week, taken from the reserve because the week is used up ` +
      `(${num(w.reserveLeft - pts)}% of the reserve left).`
    )
  }
  rec.extra += cmd.value
  return `Done: added ${fmt(cmd.value, unit)} for this week.`
}

export const HELP = [
  '- `/budget` or `/budget status`: this session\'s usage and quota, with the sessions it started in the desktop app',
  '- `/budget status all`: every session on this computer this week',
  '- `/budget pane`: the same figures in a pane beside the chat, kept up to date (`/budget pane all`: every session)',
  '- `/budget 25%`: sets this session\'s quota',
  '- `/budget +5%`: adds to it for this week (from the reserve once the week is used up)',
  '- `/budget reset`: back to the default quota',
  '- `/budget default 5%`: sets the default quota of every session on this computer without one of its own',
  '- `/budget default`: shows the default quota; `/budget default reset` goes back to the block_pct setting',
].join('\n')
