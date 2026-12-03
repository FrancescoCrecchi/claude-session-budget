// The desktop app's plan card (`get_usage`), as the model's tool call or the
// mod's own call returns it.

export type PlanReading = { value: number; resetsAt: string }

function textOf(result: unknown): string {
  if (typeof result === 'string') return result
  if (result && typeof result === 'object') {
    const content = (result as { content?: unknown }).content
    if (Array.isArray(content)) {
      return content
        .map(b => (b && typeof b === 'object' && typeof (b as { text?: unknown }).text === 'string' ? (b as { text: string }).text : ''))
        .join('\n')
    }
    const text = (result as { text?: unknown }).text
    if (typeof text === 'string') return text
  }
  return ''
}

/** The weekly windows of the plan card: `fable` for the Fable one, `all` for all models. */
export function parseUsage(result: unknown): { all?: PlanReading; fable?: PlanReading } {
  const out: { all?: PlanReading; fable?: PlanReading } = {}
  let data: unknown
  try {
    data = JSON.parse(textOf(result))
  } catch {
    return out
  }
  const windows = (data as { plan?: { windows?: unknown } })?.plan?.windows
  if (!Array.isArray(windows)) return out
  for (const w of windows) {
    if (!w || typeof w !== 'object') continue
    const { label, percentUsed, resetsAt } = w as { label?: unknown; percentUsed?: unknown; resetsAt?: unknown }
    if (typeof label !== 'string' || typeof percentUsed !== 'number' || typeof resetsAt !== 'string') continue
    if (!/weekly/i.test(label)) continue
    if (/fable|mythos/i.test(label)) out.fable = { value: percentUsed, resetsAt }
    else if (/all models/i.test(label)) out.all = { value: percentUsed, resetsAt }
  }
  return out
}
