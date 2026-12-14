# Changelog

## 0.5.0 (2026-12-14)

### Added

- `/budget status` opens the session-budget pane again, as 0.3.0 did. It
  shows what the band above the prompt has no room for: the week and when it
  resets, then every session on this computer this week, one line each, each
  under the one that started it, with its share against its quota and its
  cost, this session's tree first; then where the week's points went. It
  follows each request and the minute's refresh. In the desktop app it opens
  as a tab beside the chat, the same tab each time; in the terminal it is drawn
  above the prompt, up to 30 lines, or on the right in a wide terminal (Claude
  Code 2.1.334 at 133 columns); where it has less room this session's tree
  stays in view and the last line says how many more there are. Esc at an
  empty prompt closes it. `/budget pane` opens it too.

### Changed

- With the pane open, the reply to `/budget status` keeps to where this
  session stands and the week. Where no pane is drawn (`claude -p`, an SDK
  host), and when the model or another session runs it, the reply holds the
  table as before. `/budget status all` still answers in the chat.
- Listing every session, those past the 20 shown are added up in one line
  instead of being left out.

## 0.4.11 (2026-12-14)

### Added

- In the desktop app, a session archived or deleted there leaves the band
  and `/budget status` within a minute, and comes back if it is unarchived.
  Its use goes to the line for the other sessions. One stays only to hold a
  session under it that was kept, its line ending ` · archived` or
  ` · deleted`. `/budget status all` lists them in their place, marked
  `(archived)` or `(deleted)`.
- The mod reads the app's index of archived sessions and the names of its
  marks for deleted ones, in each of the app's folders of sessions, and
  nothing else of them. It looks for them where the app keeps its data,
  `~/Library/Application Support/Claude` on macOS and `%APPDATA%\Claude` on
  Windows; an app kept elsewhere is not read. The log says how many sessions
  of the store are archived and deleted, never which, and in a word why it
  found no folder.

Nothing changes in the counting: such a session still counts in the week and
is still held to its quota.

### Changed

- The sessions this one started show in the band and `/budget status` even
  when they have used nothing this week, at 0%. Before, they showed only once
  they had. `/budget status all` still lists only the sessions that used some
  of the week.

### Fixed

- A side session reopened in a later process, or started before the mod was
  installed, was linked to no session: the link came only from the first
  message the mod saw sent. It is now read from the desktop app's record of
  the session (its `spawnedFrom`, the one field read, for a session the mod
  counts and that has no parent yet), so a session sees the side sessions it
  started without their running again; and from the first message at the
  start of the session's transcript, once.

## 0.4.10 (2026-12-07)

### Fixed

- A session that has several records (a compaction or a `/clear` in the
  desktop app starts a new one) was shown against the quota of an earlier
  record once `/budget reset` had been typed in its newest one: its line
  under the session that started it read `0.79% / 0.2% · over quota`, in
  red, while the session ran under the default 10%. So did its row in
  `/budget status`, its own included, under a header that had the right
  quota. The line and the row now show the newest record's quota, which is
  what the session is held to.

Only what was drawn was wrong: no session was stopped or freed by it.

## 0.4.9 (2026-12-07)

### Changed

- A meter is full dots and empty ones again. The quarters 0.4.8 drew (`◔`,
  `◑`, `◕`) are gone, and with them its rule that all the dots are full only
  at the quota: a dot is full from half of its tenth, as before 0.4.8.

The figures keep 0.4.8's two decimals under one point.

## 0.4.8 (2026-12-07)

### Changed

- A meter moves by quarters of a dot: the dot being filled is drawn `◔`, `◑`
  or `◕`. Before, a dot showed only once half of it was used, which under
  the default quota is half a point of the week.
- All the dots of a meter are full only once the quota is reached. Before,
  95% of it drew them all.
- A figure under one point is written with two decimals: `0.03% / 0.2%`,
  where it read `0% / 0.2%`. A quota typed as `/budget 0.25%` reads `0.25%`,
  not `0.3%`. The log's lines follow (`warn 0.18/0.2pct`).

The counting is the same.

## 0.4.7 (2026-12-07)

### Changed

- The row above the prompt names its two meters: `session budget` before this
  session's, `weekly budget` before the week's. Before, they read `budget` and
  `week`.

## 0.4.6 (2026-12-07)

### Changed

- The meters' dots stand together again in the desktop app, as in the
  terminal. 0.4.5 put a blank between them. The band stays in one face.

## 0.4.5 (2026-12-07)

### Changed

- The whole band above the prompt is drawn in the surface's monospaced face
  (`mono`). The desktop app drew the lines with the tree's marks in it and
  this session's row in its proportional one: two faces in one band. Off the
  terminal the meters' dots stand a blank apart, since in that face they touch.

## 0.4.4 (2026-12-07)

### Changed

- `/budget status all` keeps the tree: every session on this computer, each
  with the ones it started under it, the tree that used more first. Before, it
  listed them flat, and a session stood apart from the ones it started. This
  session may now show under the one that started it.

## 0.4.3 (2026-12-07)

### Changed

- In `/budget status`, the table's first column is the session's name, and its
  meter comes after it, as in the band above the prompt since 0.4.2. The
  figures are the same.

## 0.4.2 (2026-12-07)

### Changed

- In the band above the prompt, a session under this one reads name first:
  the tree's mark, its name, then its meter and its share against its quota,
  with the meters in one column. ` · over quota` ends the line. Before, the
  meter came first and the name last, where a narrow band cut it; now a long
  name is cut to keep the figures in view.
- The band's indentation is plain spaces again. The desktop app drew 0.4.1's
  line under the row, the one with the tree's marks, in a font of one width.

## 0.4.1 (2026-12-07)

### Changed

- The sessions under a session are drawn as `tree` draws a folder, in the band
  above the prompt and in `/budget status`: `├── ` before each, `└── ` before
  the last, and `│` under a level that goes on. The band's line for the
  sessions it has no room for closes the tree. 0.4.0 drew `↳` behind spaces,
  which did not read as a tree.

## 0.4.0 (2026-12-07)

### Changed

- The band above the prompt shows, under this session's row, the sessions it
  started in the desktop app and the ones they started, each with its share of
  the week against its quota and its name. Up to six lines, fewer where the
  band has less room, then how many more. A session past its quota is red.
  Seeing them needs no command.
- One desktop-app session is one line and one quota. A compaction's
  continuation and a `/clear` start a new record with the same app id: the
  records are added up, in the ranking and against the quota, and the new one
  takes over the quota, the parent, the name and what was added this week.
  Before, each new record started the quota over. A session already continued
  when it gets this version may find itself over its quota: both records count
  now.
- The reserve given with `/budget +N%` counts once per app session.

### Removed

- The pane and `/budget pane`: the band shows the same sessions unasked.
  `/budget status` and `/budget status all` stay, for the costs and the rest of
  the computer's sessions.

## 0.3.1 (2026-12-04)

### Changed

- In the desktop app, sessions are named by their title in the sidebar, read
  from the end of each session's transcript (at start and every minute, at most
  the last 256 KB). A session without one keeps its folder and first message.
- `/budget status` no longer opens the pane: in the desktop app it opened a tab
  each time. `/budget pane` (or `/budget pane all`) opens it.

## 0.3.0 (2026-12-04)

### Changed

- In the desktop app, `/budget status` and its pane list this session and the
  sessions it started (and the ones they started), each under the session that
  started it. The other sessions get one line with their number, their share
  of the week and their cost. Until the mod has seen a session started by
  another one, and in the terminal, it lists every session as before.
- A session started by another one is named by the start of its task, not by
  the background the app's first message opens with, which read the same for
  every such session. Labels stored before keep only the background's start.

### Added

- `/budget status all` lists every session on this computer this week.

## 0.2.2 (2026-12-04)

### Added

- Each record keeps the desktop app's id of its session and, for a session
  another one started, the id of that session, read from the first message the
  app sends it. Nothing shows them yet: they are for grouping a session with the
  ones it started. The log says once where a parent was found.

## 0.2.1 (2026-12-04)

### Fixed

- Two Claude accounts sharing one `~/.claude`: a session's figures followed
  whichever account's session wrote last, so the row could flip between the
  two weeks, and in enforce mode one account's full week could stop the other's
  sessions. Each session now counts the week of its own readings. A new session
  counts none until its first response brings a reading: until then
  `/budget status` says "not measured yet" and ranks only itself, and in
  enforce mode the week cap lets its first request through.
- Each record also carries the signed-in account where Claude Code names it to
  the mod. Records of another account are then left out, and a session whose
  account changes starts its week over. Claude Code 2.1.334 names it only to a
  mod that managed settings enable (checked headless; the engine's reason is in
  the log's `account withheld: …` line): elsewhere only the first fix applies.
- One broken record in the store made every session's count fail, and in
  enforce mode a session could stay stopped on its last figures. Records are
  now checked down to each reading. A broken one is skipped and removed at the
  hourly prune; a record of another version is left alone. A refresh that fails
  stops nothing, takes the row away and is logged once as `error`; `/budget`
  says the budgets could not be read. A failure while loading (the old log, the
  session's cost) no longer skips the first notice and the 60-second timer.
- A block that started at the 60-second refresh or through `/budget 3%` was
  never told: no `would-block` or `block` line, no notice, and in enforce mode
  the turn stopped with nothing in the transcript. Every change of the
  session's state now goes through one place, which logs a block's start and
  end once and shows the notice. A command's reply says it instead.
- The week cap lapsed when the Fable bar read higher than the all-models one
  but long ago, even with the all-models bar fresh and past the cap. A bar past
  the cap with a reading under 30 minutes old now holds the week. The line on a
  stale week no longer says the next request reads the Fable bar again: only a
  plan card does.
- A Fable window that resets at another time than the all-models one emptied
  the record mid-week, and then no all-models reading counted. Only the
  all-models window moves a record to another week now.
- A session stopped by a block that ended by itself (a new week, a higher
  default) stayed marked as stopped, so a later `/budget +5%` could send a
  resume note for a stop long over.
- The pane kept the figures of the last `/budget status`. It now follows each
  count and the 60-second refresh.

### Changed

- A session on a plan is refused a dollar quota even before its first reading
  of the week (with the change above it has no figures until then).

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
