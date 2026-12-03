// API list prices, used only to tell Fable's part of the session's cost from
// the rest. The session's own cost (`$.session.usage().cost`) is what counts
// for the all-models bar.

// $ per million tokens: [input, cache read]. Output is 5x input; cache writes
// are 1.25x input (5 minutes) and 2x input (1 hour).
const PRICES: Record<string, readonly [number, number]> = {
  'fable-5-2': [8.0, 0.2],
  'mythos-5-2': [8.0, 0.2],
  'fable-5-1': [10.0, 0.25],
  'mythos-5-1': [10.0, 0.25],
  'fable-5': [10.0, 1.0],
  'mythos-5': [10.0, 1.0],
  'opus-5-5': [4.0, 0.2],
  'opus-5': [5.0, 0.5],
  'opus-4': [5.0, 0.5],
  'sonnet-5-5': [2.0, 0.1],
  'sonnet-5': [2.0, 0.2],
  'sonnet-4': [3.0, 0.3],
  'haiku-5-5': [0.1, 0.01],
  'haiku-4': [1.0, 0.1],
}
const KEYS = Object.keys(PRICES).sort((a, b) => b.length - a.length)
// an unknown model is priced as the dearest one, never as free
const UNKNOWN: readonly [number, number] = [10.0, 1.0]

export type StepUsage = {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
  ephemeral_5m_input_tokens?: number
  ephemeral_1h_input_tokens?: number
  model?: string
}

export function price(model: string): readonly [number, number] {
  for (const key of KEYS) if (model.includes(key)) return PRICES[key] ?? UNKNOWN
  return UNKNOWN
}

export function stepUsd(u: StepUsage): number {
  const [pin, pread] = price(u.model ?? '')
  const flat = u.cache_creation_input_tokens ?? 0
  const w1 = u.ephemeral_1h_input_tokens ?? 0
  let w5 = u.ephemeral_5m_input_tokens ?? 0
  if (flat > w5 + w1) w5 = flat - w1
  return (
    ((u.input_tokens ?? 0) * pin +
      w5 * 1.25 * pin +
      w1 * 2 * pin +
      (u.cache_read_input_tokens ?? 0) * pread +
      (u.output_tokens ?? 0) * 5 * pin) /
    1e6
  )
}

export function isFable(model: string | undefined): boolean {
  return model !== undefined && /fable|mythos/i.test(model)
}
