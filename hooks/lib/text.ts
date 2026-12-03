// What the person and the model read.

import type { BarKey } from './record'
import type { View } from './quota'

export function num(x: number): string {
  const r = Math.round(x * 10) / 10
  return Number.isInteger(r) ? String(r) : r.toFixed(1)
}

export function fmt(value: number, unit: 'pct' | 'usd'): string {
  if (unit === 'pct') return `${num(value)}%`
  return '$' + (value && Math.abs(value) < 0.1 ? value.toFixed(4).replace(/0+$/, '').replace(/\.$/, '') : value.toFixed(2))
}

/** The share used, drawn with characters the desktop app's font has: ●●○○○○○○○○. */
export function meter(used: number, limit: number, width = 10): string {
  const ratio = limit <= 0 ? 1 : Math.min(1, Math.max(0, used / limit))
  const filled = Math.round(ratio * width)
  return '●'.repeat(filled) + '○'.repeat(width - filled)
}

export function barLabel(bar: BarKey): string {
  return bar === 'all' ? 'weekly limit (all models)' : 'weekly limit (Fable)'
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

function reset(at: number | null): string {
  if (at === null) return 'the weekly reset'
  const d = new Date(at)
  return `the weekly reset (${d.toISOString().slice(0, 16).replace('T', ' ')} UTC)`
}

export function weekText(v: View): string {
  const w = v.week
  if (!w) return ''
  if (w.reached && !w.full) {
    if (w.stale) return ` The week read ${num(w.used)}% over half an hour ago: the next request reads it again.`
    return ` The week is used up (${num(w.used)}% of the ${barLabel(w.bar)}): this session goes on with ${num(w.spare)}% from the reserve.`
  }
  let text = ` The week: ${num(w.used)}% of the ${barLabel(w.bar)} used, ${num(w.left)}% left before the ${num(w.ceiling)}% all sessions share`
  if (v.unit === 'pct' && !v.over && w.left < v.limit - v.used) text += ': this session stops there, before its quota'
  return text + '.'
}

export function weekFullText(v: View): string {
  const w = v.week
  if (!w) return ''
  const text =
    `the week is used up: ${num(w.used)}% of the ${barLabel(w.bar)}, and the sessions share ${num(w.ceiling)}%. ` +
    `Every session on this computer stops until ${reset(w.resetsAt)}.`
  if (w.reserveLeft >= 0.1) {
    const pts = num(Math.min(5, Math.floor(w.reserveLeft * 10) / 10))
    return (
      text +
      ` To let this session go on, run "/budget +${pts}%": it takes ${pts} points from the reserve kept for ` +
      `claude.ai and other devices (${num(w.reserveLeft)}% left), for this week only.`
    )
  }
  return text + ' The reserve is used up too: to go on anyway, lower reserve_pct in the plugin\'s settings.'
}

function unblockHint(v: View): string {
  if (v.unit === 'usd') return '"/budget +50$" (50 more dollars for this week) or "/budget 300$" (a new quota)'
  return '"/budget +5%" (5 more points for this week) or "/budget 25%" (a new quota)'
}

export function warningText(v: View, extra: number): string {
  return (
    `Session budget: ${meter(v.used, v.limit)} ${usedText(v)} used this week. ` +
    `${quotaText(v, extra)}: the session stops when it reaches it.${weekText(v)}`
  )
}

export function weekWarningText(v: View): string {
  const w = v.week
  if (!w) return ''
  return (
    `Session budget: the week is at ${num(w.used)}% of the ${barLabel(w.bar)}, ${num(w.left)}% before the ` +
    `${num(w.ceiling)}% all sessions share: there every session on this computer stops, whatever its quota.`
  )
}

export function blockedText(v: View): string {
  if (!v.ownOver) return `Session budget: ${meter(v.used, v.limit)} ${usedText(v)} used this week, but ${weekFullText(v)}`
  return (
    `Session budget used up: ${meter(v.used, v.limit)} ${usedText(v)} used this week (quota ${fmt(v.limit, v.unit)}). ` +
    `To go on, run ${unblockHint(v)}, or start a new session.` +
    (v.week?.full ? ' Besides, ' + weekFullText(v) : '')
  )
}

export function statusText(v: View, extra: number, lead: string, dryRun: boolean): string {
  const state = !v.over
    ? 'The session is active.'
    : v.ownOver
      ? `The session is stopped: run ${unblockHint(v)}.`
      : 'The session is stopped: ' + weekFullText(v)
  const mode = dryRun ? ' (Dry run: nothing is stopped, decisions go to the log.)' : ''
  return [lead, state, `Used: ${meter(v.used, v.limit)} ${usedText(v)}.`, `${quotaText(v, extra)}.${weekText(v)}${mode}`]
    .filter(Boolean)
    .join(' ')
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

/** The row above the prompt. */
export function row(v: View): string {
  const own = v.measured || v.unit === 'usd' ? `${meter(v.used, v.limit)} ${fmt(v.used, v.unit)} / ${fmt(v.limit, v.unit)}` : 'not measured yet'
  const w = v.week ? ` · week ${meter(v.week.used, v.week.ceiling)} ${num(v.week.used)} / ${num(v.week.ceiling)}%` : ''
  const state = v.over ? ' · stopped' : ''
  return `budget ${own}${w}${state}`
}
