# Changelog

## 0.1.1 (2026-12-04)

### Fixed

- On a Claude Code without `$.process.hookEnv` (2.1.316 in the terminal), the
  decision log was written to `~/.claude/session-budget/log/`, a folder another
  tool may own. It now goes to the plugin's data folder, worked out from where
  the plugin is installed. A plugin loaded from a folder in place writes no log.

### Checked live

- A `/budget` typed in the desktop app passes as the person's.
- The desktop app draws the row above the prompt box.

## 0.1.0 (2026-12-03)

First release.

- Each session gets a share of the plan's weekly limit: a warning at 5 points,
  a stop at 10 (`warn_pct`, `block_pct`). Shares are measured on the plan's own
  weekly bar, split between the sessions that spent while it moved.
- Every session stops when the week reaches 90%, so the last 10% stays for
  claude.ai and other devices (`week_cap`, `reserve_pct`).
- A row above the prompt, and `/budget status` ranks this week's sessions.
- `/budget 25%`, `/budget +5%` and `/budget reset` change a session's quota;
  only the person at the session can change it. A stopped session picks up
  where it stopped.
- Installs in dry run: it counts, shows and logs what it would stop, and stops
  nothing. `mode: enforce` stops a session at its share, subagents included.
- With an API key there is no weekly bar: quotas are in dollars instead.
