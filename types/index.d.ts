/** A line of the band above the prompt. */
export type BudgetLine = { text: string; isOver: boolean }

/**
 * A session under this one: how far under (1 for one it started), its name,
 * and what the band draws to its right (its meter and figures).
 */
export type BudgetUnder = { depth: number; label: string; tail: string; isOver: boolean }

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
