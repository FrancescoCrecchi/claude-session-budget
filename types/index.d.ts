/** A line of the band above the prompt. */
export type BudgetLine = { text: string; isOver: boolean }

/**
 * The band above the prompt: this session's row, then a line for each session
 * it started in the desktop app (and theirs), as many as the band has room for.
 */
export type BudgetRow = BudgetLine & { under: BudgetLine[] }

declare module 'claude-code' {
  interface PluginState {
    'session-budget': { row: Shaped<BudgetRow | null> }
  }
}
