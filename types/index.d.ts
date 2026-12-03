/** The row above the prompt. */
export type BudgetRow = { text: string; isOver: boolean }

/** One session in the ranking: its share of the plan against its quota. */
export type BudgetRank = { label: string; points: number; limit: number; usd: number; isSelf: boolean }

/** What the pane shows: this session's state, the ranking, the bar. */
export type BudgetPane = { status: string; ranks: BudgetRank[]; foot: string }

declare module 'claude-code' {
  interface PluginState {
    'session-budget': { row: Shaped<BudgetRow | null>; pane: Shaped<BudgetPane | null> }
  }
}
