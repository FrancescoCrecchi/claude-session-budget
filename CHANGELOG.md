# Changelog

## 0.2.0 (2026-12-04)

### Added

- `/budget default 5%` sets the default quota of every session on this computer
  that has no quota of its own, and the first warning moves to half of it.
  Open sessions pick it up within a minute. `/budget default` shows it and
  where it comes from; `/budget default reset` goes back to `block_pct`. Only
  the person at a session can change it. It is kept in the plugin's store,
  not in the plugin's settings: in Claude Code 2.1.334, checked headless, a mod
  could not change its own settings from a session.

### Changed

- `/budget status` is markdown: a bold headline on where the session stands,
  one line on the week with the reset as time left, a table of this week's
  sessions, and where the bar's points went. Nothing says a session is stopped
  in dry run: a session over its quota "goes on", and enforce mode "would" stop
  it. The replies to `/budget 25%`, `+5%` and `reset` use the same headline.
- The pane draws the same figures as plain text.
- The row above the prompt ends with ` · over quota, not stopped (dry run)` in
  dry run and ` · stopped` in enforce mode, instead of ` · stopped · dry run`.
- Sessions in the ranking are named `<folder> · <first message>`, without the
  tags the app wraps around a message (`<bash-input>`, context blocks), and
  escaped for the table. Labels stored by 0.1 are cleaned when shown.
- Notices and refusals give the weekly reset as time left, not a UTC time.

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
