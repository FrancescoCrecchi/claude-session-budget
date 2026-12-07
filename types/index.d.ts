/** A line of the band above the prompt. */
export type BudgetLine = { text: string; isOver: boolean }

/** A session under this one: how far under (1 for one it started), and its line without the tree's marks. */
export type BudgetUnder = BudgetLine & { depth: number }

/**
 * The band above the prompt: this session's row, then, drawn as a tree, a
 * line for each session it started in the desktop app (and theirs), as many
 * as the band has room for.
 */
export type BudgetRow = BudgetLine & { under: BudgetUnder[] }

declare module 'claude-code' {
  interface PluginState {
    'session-budget': { row: Shaped<BudgetRow | null> }
  }
}
