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

/**
 * A session in the pane: how far under its tree's first session, its name, its
 * meter and share against its quota, its cost, and what ends its line.
 */
export type BudgetPaneRow = {
  depth: number
  label: string
  share: string
  cost: string
  after: string
  isSelf: boolean
  isOver: boolean
}

/**
 * The pane `/budget status` opens: the week in one line, every session on this
 * computer this week (this session's tree first), how many more there are, where
 * the week's points went, and for the desktop app's small form of the pane this
 * session's row (`glance`).
 */
export type BudgetPane = {
  week: string
  rows: BudgetPaneRow[]
  /** The sessions past the ranking's rows: how many, and the line that says so. */
  moreCount: number
  more: string
  foot: string
  glance: string
  isOver: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'session-budget': { row: Shaped<BudgetRow | null>; pane: Shaped<BudgetPane | null> }
  }
}
