/** The row above the prompt. */
export type BudgetRow = { text: string; isOver: boolean }

/** One session in the ranking: its share of the plan against its quota. */
export type BudgetRank = {
  label: string
  points: number
  limit: number
  usd: number
  isSelf: boolean
  /** How far under this session it was started: 1 for one it started, 2 for one of theirs. */
  depth?: number
}

/** What the pane shows: this session's state, the ranking, the sessions left out of it, the bar. */
export type BudgetPane = {
  status: string
  ranks: BudgetRank[]
  /** The sessions left out of the ranking, when it shows this session with the ones it started. */
  rest?: { count: number; points: number; usd: number }
  foot: string
}

declare module 'claude-code' {
  interface PluginState {
    'session-budget': { row: Shaped<BudgetRow | null>; pane: Shaped<BudgetPane | null> }
  }
}
