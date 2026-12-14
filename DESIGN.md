# Design

Written before the code. Changes made while writing it are marked *(changed in the core)*.

A Claude Code mod that gives each session a share of the plan's weekly limit and
stops it there. It replaces an earlier version of the same idea, built on
settings hooks: a Python script that priced the transcripts. SPIKES.md has the
evidence each choice rests on.

## What changes from the hooks version

| | Hooks version | Mod |
|---|---|---|
| What is counted | transcripts read from disk | each request in `turn.step`, subagents included |
| What a point of the plan is | `$ per 1%`, calibrated, drifting 9–25 $ | no constant: each move of the real bar is shared out |
| Plan restarts | guessed from the local estimate (3 of 5 false) | seen in the real bar, confirmed by a second reading |
| Week total | last reading + local estimate | the real bar |
| Block | at the next tool call, shown as "blocked by hook" | before the next request, in any loop |
| Commands | messages starting with "budget" | a real `/budget` command |

## Counting

- `turn.step` (async generator): `yield* next(e)`, then read
  `$.session.usage()`. The session's cost (`cost.usd`, what `/cost` totals) is the
  authority for the `all` bar: it counts every priced request, the advisor's
  included, which `turn.step`'s `usage` leaves out (SPIKES.md, b). The log shows
  the cost already holds the step when `next` returns, to the cent.
- *(changed in the core)* `turn.complete` of the main loop counts too: auto
  mode's classifier and compactions add to the cost outside any step (seen in the
  log: $0.38 and $0.035 with no step).
- *(changed in the core)* The cost each count starts from is kept in the record.
  At load it is kept when the session is in the same week and its cost has not
  gone down; otherwise the mod starts from the current cost and counts nothing
  from before. A cost that goes down (`/clear`, a resumed total) counts no more
  than the request just made.
- The Fable bar takes the steps whose `model` is Fable, priced with the hook
  plugin's table, plus, *(changed in the core)* on a step that lists `advisor` in
  `serverToolUses` when the `advisorModel` setting is Fable, the cost delta minus
  the priced step, at most $20. That part is approximate: anything else outside
  the steps in the same interval lands in it too. The main loop has no per-model
  cost in the API (subagents do), and reading the transcript was dropped as too
  costly for what it buys.
- The same read gives the `seven_day` value this response reported. A reading
  counts only from a step that got a response.

## Points: sharing out the real bar

The bar has read whole points so far, and it moves about once every $10–25 of
use. So the unit is a **move of the bar**, not a time interval.

- Each session keeps its cost **by the bar value it last saw**:
  `segments[30] = $4.20`, `segments[31] = $0.80`. When a response shows a new value,
  later cost goes to that value. At most about 100 entries a week per bar.
- When the bar goes from v to v' (the next value anyone saw), the v' − v points
  are shared among sessions in proportion to their `segments[v]`. Cost spent
  while the bar read v is what moved it. A session that was idle while the bar
  moved marks the move at its next response, and its cost before that still
  belongs to v. That is correct.
- *(changed in the core)* **A move gives the sessions here at most one point**,
  or as many as their cost at v is worth at the week's rate once the rate is
  known. The rest of a jump goes to "elsewhere". Example from this session's own
  log: $6 at 30, seven idle hours, then 49. Without the cap the session would
  have taken all 19 points.
- If nobody here spent anything at v, the points were used elsewhere (claude.ai,
  another computer) and nobody gets them.
- **The tail** is the cost at the current value, which is not in the bar yet. It
  is worth `segments[v] × (points / cost of this week's moves)`, once 3 points have
  been shared out. All sessions' tails together are capped below 1 point, since
  the bar has not moved yet. Before 3 points it counts 0, so the block can come up
  to 1 point late at the start of a week.
- A session's usage is its shared points plus its tail. The week is the bar's
  latest value plus every tail.

**A limit to state plainly**: a point that moves while sessions here are
spending goes to them, even if part of it came from claude.ai at the same time.

### Weeks and restarts

- **Week.** A week is identified by `resetsAt`, rounded to 10 minutes
  (`rateLimits` says `21:00:00.000`, `get_usage` `20:59:59.685`). Once the clock
  passes `resetsAt`, that week's segments and grants are void without waiting for
  a reading: a blocked session must not wait for one nobody can make.
- **Account.** Two Claude accounts can share one `~/.claude`, and so the store,
  each with its own bar and week. A session counts the week of its own
  readings; one with no reading yet this week counts none, rather than the
  newest record's, which may be the other account's. Where the engine names the
  signed-in account (`$.session.identity()`), each record carries it, records
  of another account are left out, and a record whose account changes starts
  over, week included. A record without one (0.2.0 and earlier, or the id
  withheld) counts if its week is the session's. Claude Code 2.1.334 names the
  account only to a mod that managed settings enable; the log's `account` line
  at start says `named`, `withheld: <the engine's reason>`, `not named` or
  `unavailable`, never the id. The cost: before its first reading a new session
  counts no week, so it shows none and the week cap lets its first request by.
- **Restart.** A value below the week's highest from **the same source**,
  followed by a second reading from that source that is also below it. One stale
  reading must not zero everyone. The two sources (`rateLimits` and `get_usage`)
  are never compared with each other. From the restart a new epoch starts, and quotas set by hand stay. *(changed in
  the core)* Precisely: at least 2 points below the highest, from requests sent
  after the highest came back; a reading sent before that, or before the
  restart, is a late response and is ignored. Segments carry the time they
  began, so the epoch they belong to comes from the restart's time, not from a
  key. Each session's own value never goes down by less than 2 points.

## Fable

- The only source is the desktop app's `get_usage` tool, the plan card.
- A Fable reading never moves a record to another week: the Fable window can
  reset at another time than the all-models one. It names the week only while
  the record has no all-models reading this week, and the first one renames it.
- In 0.1 the mod never calls it. It reads the results of the calls Claude makes
  anyway (a `tool.call` hook on that tool), so its Fable points are partial.
  A settings hook on that tool's PostToolUse also sees every call a mod makes,
  which is why the earlier hooks version and the mod must not both poll it.
- Later: a desktop session calls it at most every 15 minutes across all
  sessions, and terminal sessions use the readings desktop sessions leave in the
  store; with none, the Fable check is off.

## Store: one writer per key

`$.store` has no versioned writes, so each session writes only its own key:
`s:<session id>` → `{ v, week, resetsAt, updatedAt, cwd, head, lastCost, bars: { all, fable },
quota, extra, reserve, warned, weekWarned, stopped, account, host, parent, title, joined }`, each bar
`{ cur, seenAt, segs: [[value, usd, since]], obs: [[sent, done, value]] }`.

- `head` is the start of the first prompt, shown in the ranking. *(changed in
  0.3.0)* For a side session, the start of its task: the app's first message
  opens with a background (`Background (from the session that started this
  one):`), then a line `Task:` and the task.
- *(added in 0.3.1)* `title` is the session's title in the desktop app's
  sidebar, read from its transcript (Commands, Names), or null.
- *(added in 0.2.2)* `host` is the desktop app's id of the session (`local_…`, from
  `CLAUDE_CODE_HOST_SESSION_ID`); `parent` is the app's id of the session that
  started it. The parent is in no API: the app writes it as the last line of a
  side session's first message ("Shared notes folder for this group of sessions
  … side-session-notes/local_<id>"), and the mod reads it there, from the first
  message it sees, sent as a person. That is the app's wording, not a contract:
  if it changes, no parent is found. Checked against the app's own list of who
  started whom; outside the app both are null. Since 0.3.0, `/budget status`
  groups a session with the ones it started (Commands). One session can hold
  several records (a `/clear` starts a new session id), so grouping goes by
  `host`, not by key.
- *(added in 0.4.0)* **One app session, one quota** (`twins.ts`). A
  compaction's continuation and a `/clear` start a new session id with the same
  `host`, so one session in the sidebar leaves several records. They count as
  one: `view` reads figures in which this session's entry is the sum of its
  records, bar by bar (`asOne`), and the ranking shows one line per `host`.
  Each record still has one writer, so nothing is merged in the store. A new
  record takes over once (`joined`) from the newest earlier one: the quota if it
  has none, the parent and the title; and, only while it has no week of its
  own, the week with what belongs to it (`extra`, `reserve`, `warned`,
  `weekWarned`). Not the first message: the parent is read from the record's
  own first message while it has none, and a continuation gets the app's
  notes-folder line again; the ranking names the session by its earliest. Without the week its first reading would empty them
  (`rollWeek`), and a record that already has a week keeps its own. The reserve
  is counted once per `host` in `figures`, the most any of its records holds.
  The earlier record keeps what it held, so the session's quota is read from
  its newest record alone once that one has joined: none there is the default
  (a `/budget reset` typed after the takeover), not a reason to look further
  back. The ranking did look until 0.4.10, and drew a session reset to 10%
  against the 0.2% of its earlier record, over quota and red, while `view`
  held it to 10%. A record that has not joined yet still shows the earlier
  one's quota.
  A record without a `host` (the terminal) is never joined to another. A
  `claude` started from a shell inside a desktop session inherits that
  session's `CLAUDE_CODE_HOST_SESSION_ID`, so it counts as that session.
- About 3 KB per session-week. The 820 KB test had no measurable cost. Reading
  every record, as each session does every 5 seconds at most: 9 ms for 50
  records of 3 KB, 28 ms for 50 of 20 KB (headless, measured).
- Records idle for more than 8 days are deleted by any session.
- Each record read is checked down to each reading. One this version wrote that
  fails the check is skipped, and deleted at the hourly prune; one with another
  `v` is skipped and kept. So a change to the record that this check would
  refuse (a field's type, a reading's shape) needs a new `v`, or sessions still
  on the older version delete the newer ones' records. Adding a field does not.
- *(added in 0.2.0)* One key outside `s:`, `default` → `{ v, pct, at }`: the
  default quota `/budget default` sets. Any session writes it, at the person's
  command, and the last write wins; every session reads it at its refresh
  (every 60 s at most). A value outside (0, 100] counts as none.
- The shared figures (moves, points, the week, reserve left) are a pure function
  of all the records, cached for a few seconds.

## Decisions

- **Over quota**: `used ≥ quota + extra` on any bar. The default quota is 10, with
  warnings at 5 and at 90% of the quota.
- **Week full**: `week ≥ 100 − reserve_pct` (90), and the session has no reserve
  points left.
- **Computed every time, never stored.** A block lasts only as long as the
  figures behind it.
- **A stale week does not hold.** If no bar past the ceiling has a reading
  under 30 minutes old, the week cap lets one request through. That request brings a fresh reading, so
  a full week blocks again and a restarted plan frees everyone.

## Blocking (enforce mode)

- **The person's prompt**: `prompt.submit` returns `{ drop }` with the reason, and
  `$.prompt.fill({ mode: 'replace' })` puts the text back in the box.
- **Deliveries** (another session, a subagent's report, a task notification):
  they enter the conversation, and their turn stops at the first step. Claude
  reads them at the resume, so nothing is kept aside.
- **Main loop**: `turn.step` calls `$.turn.abort({ turnId })` before the request.
  Nothing is written to the transcript.
- **Subagent**: its step is answered without the model, with one line and
  `end_turn`.
- **Tool calls**: `tool.call` returns `{ deny }` for calls already asked for in
  the last response. It also denies calls that name the mod's store file, as a
  best effort.
- **Fail-open**: every hook decides inside a `try` and, on any error, passes the
  event on unchanged. `turn.step` decides before `next` and does nothing that can
  fail after it. The gates read the last view, so a refresh that fails leaves
  none: nothing is stopped, and the row is taken away, until one succeeds.
- **Told once.** Every view goes through one setter, whoever computed it (a
  count, the 60-second refresh, a command, a plan card). A block's start is
  logged there and shown as a notice, unless a command's reply or a refused
  prompt says it; its end is logged, and clears `stopped`.

Checked live in 0.1.0: an abort in the middle of a turn (after tool results); a
running subagent's tool calls denied and its next step answered without the
model (the desktop app then asks the subagent for its report up to three more
times, each answered the same way); a full week stopping a session; a prompt
refused; a delivery entering a stopped session and stopping at its first step.

## Commands

`/budget`, `/budget 25%`, `/budget 250$`, `/budget +5%`, `/budget +50$`,
`/budget reset`, `/budget status`, `/budget status all`, `/budget help`.

- *(added in 0.3.0)* **Whose sessions `/budget status` ranks.** Once a record
  the session reads has a `parent`, the ranking holds this session and the ones
  under it in the desktop app, in tree order: each session followed by the ones
  it started, the larger first (`family` in `lineage.ts`). A session that used
  nothing this week is kept only to hold one under it that did. The rest is one
  line: how many used the week, their points on the all-models bar, and their
  cost. With no `parent` anywhere (the terminal, or before the app has linked
  any) it ranks every session, as before. `/budget status all` always does. The
  links change no figure or decision: each session keeps its own quota.
  *(changed in 0.4.4)* Listing every session keeps the links too (`forest` in
  `lineage.ts`): a tree for each session that none of the others started, the
  tree that used more first, and under a session the ones it started, the
  larger first. A session whose parent has no record starts a tree of its own.
  The same rule keeps a session that used nothing only where one under it did,
  so this session may show under the one that started it. 0.3.0 to 0.4.3
  listed them flat, which lost the one thing the default view shows.
  *(changed in 0.4.11)* Under this session (the band and `/budget status`)
  the sessions it started show whether or not they used the week, at 0% when
  not (the person's call: a side session just started was nowhere to be
  seen, as if it had not been linked). Listing every session still leaves
  out the ones that used nothing, or it would list every session of the
  last 8 days (`IDLE_MS`, how long a record is kept).
  *(changed in 0.4.11)* **A side session reopened in a later process is
  linked from its transcript.** The link came only from the first message
  `prompt.submit` saw, so a side session resumed in a new process, or started
  before the mod was installed, stayed unlinked: seen on 2026-12-14, a side
  session from November reopened under 0.4.11 was in no tree. Now, while a
  session in the app has no parent, the mod reads the start of its transcript
  once (`readParent`, at most 1 MB: a brief that carries its background was
  180 KB), takes the first `user` line that is not an engine note
  (`firstMessageFrom`) and reads the app's notes line from it as before. The
  transcript's first line is the app's brief to a side session; for any other
  session it names no parent.
  *(changed in 0.4.11)* **And from the app's record of each session.** The
  transcript links a side session only once it runs again, and the person
  asked for them to be linked without that. The app's record of a session,
  `local_<uuid>.json` in its folder of sessions (gone.ts), names the session
  that started it: `spawnedFrom.sessionId` (seen on 2026-12-14 in 25 of 402
  records, the side sessions and the `/btw` questions; anywhere in the file,
  158 KB at the median). In `readGone`, for each session of the store, this
  one too, with no parent in any of its records, the mod reads that record
  once a process and keeps that one field, in memory (`spawned`). The tree
  (`withLinks`) uses it for the others; their records are theirs to write
  (Store: one writer per key). This session's own record takes it
  (`linkSelf`, logged `parent <id> (app)`). A record caught half written is
  read again at the next pass. The log says how many links it found
  (`linked 3 from the app's records`). It is the only part of a record the
  mod reads, and only of a session it already counts: a session it has never
  seen (idle for 8 days, or not run since the mod was installed) stays
  unknown, as finding it would mean reading every record. The transcript's
  link stays for an app whose folder the mod does not read.
  *(changed in 0.4.0)* The ranking is built in `ranking.ts`, one line per app
  session, and the band above the prompt draws its lines below this session's.
  *(changed in 0.4.3)* The table's first column is the name, and the meter
  comes after it, as in the band: one order to read in both places.
- *(added in 0.3.1)* **Names.** A session is named by its title in the desktop
  app's sidebar. No API gives it: the app writes it into the session's
  transcript as `{"type":"custom-title","customTitle":…}`, again every so often,
  so the transcript's end holds the latest. Each session reads its own
  (`$.session.info().transcriptPath`), at start and with each 60 s refresh, only
  the bytes added since and never more than the last 256 KB, and keeps the
  title in its record. Without one, the folder and the first message (or task).

- **Claude cannot run them**: the Skill tool refuses a mod's command.
- **Changes come only from the person.** A typed `/budget` must reach
  `command.run` with an origin that another session's message does not have.
  A `/budget` typed in the desktop app does (seen with 0.1.0's development
  build); the same line sent by another session has not been tried live.
- **Dollar quotas** apply only where there is no `rateLimits` (an API key).
  *(changed in the core)* Such a session counts over seven-day periods of its
  own.
- *(changed in the core)* Changes are accepted only from the origins `composer`,
  `sdk` and `bridge`; a `/budget` typed in the desktop app arrives as one of them.
  Another session's message (`peer`) and the mod's own submissions are refused.
- **The reserve**: `/budget +X%` with the week full takes X points from the
  reserve (`reserve_pct` minus every grant this week), for that session and this
  week only.

## Resume

When a command unblocks the session, a short note goes out with
`$.prompt.submit`: the budget was raised, pick up where you stopped. A timer
sends it (`$.clock.after`), because the host refuses a submit from a command's
own hook. Claude reads the note under the mod's name.

## Interface

- **A row above the prompt**:
  `session budget ●●●○○○○○○○ 3.1% / 10% · weekly budget ●●●●●●○○○○ 55 / 90%`.
  The desktop app draws it above the prompt box (seen with 0.1.0).
  *(changed in 0.4.7)* The two meters are named `session budget` and
  `weekly budget`; before, `budget` and `week`, which did not say that the
  first is this session's alone and the second what every session shares.
- *(changed in 0.4.8)* **A figure under one point has two decimals**
  (`num` in `text.ts`): `0.03% / 0.2%`. A dot is a tenth of the quota, a
  point of the week under the default, about $20 of use, and under a quota
  of 0.2% the figure read `0%`, then `0.1%`, then the quota itself. So what
  is under a dot shows in the figure. The counting is the same: it already
  went by fractions between two moves of the bar (the tail, `points.ts`).
  0.4.8 also drew the dot being filled by quarters (`◔`, `◑`, `◕`), with all
  the dots full only at the limit. The desktop app draws them, one cell
  each, the column straight (seen with 0.4.8). *(changed in 0.4.9)* The
  quarters are gone again (the person's call, on seeing them): a meter is
  full dots and empty ones, a dot full from half of its tenth, as before.
- *(added in 0.4.0)* **The sessions under it, in the same band.** One line for
  each session this one started in the desktop app, and theirs under them:
  `├── <name>  ●○○○○○○○○○ 1.2% / 10%`, red with ` · over quota` at its end
  past its quota. *(changed in 0.4.1)* The tree is drawn as `tree` draws a
  folder (`treePrefixes` in `text.ts`): `├── ` before each session, `└── `
  before the last of its level, `│` under a level that goes on. It is drawn
  over the lines shown, so the line for the rest, when there is one, closes
  it. *(changed in 0.4.2)* The name comes first and the meter after it, the
  meters in one column (`bandTree`). The name is what the eye looks for, and
  at the line's end it was the first thing a narrow band cut. The column
  starts two cells after the longest name, at most 48 cells in, the tree's
  marks included. Where the band's `bodyColumns` would not hold the meters,
  the names are cut instead, down to 16 cells; past that the line is cut at
  its end (`wrap="truncate-end"`, the one cutting value the terminal and the
  desktop app both take). A column needs a font of one width. The terminal
  has one. The desktop app draws this session's row in a proportional font,
  but it drew 0.4.1's line under the row, the one that starts with `└── `, in
  a font of one width, and 0.4.2's the same, with its name whole and its
  meter after it (one session under the row both times; that the tree's marks
  are what selects that font is an inference). *(changed in 0.4.5)* Every
  line of the band, this session's row too, is a `Text mono`: one face, asked
  for instead of inferred. 0.4.5 also put a blank between the
  meters' dots off the terminal, where they touch in that face; 0.4.6 took
  it out again (the person's call). So the band's
  indentation and the blanks before the column are plain spaces. If the app
  draws those lines in its proportional font after all, the order holds and
  only the column is ragged. Seen in the app with 0.4.8: two sessions under a
  row, their meters in one column. With 0.4.9: a session two levels down, its meter in the same column. Widths are counted in characters: a name with a character two cells
  wide moves its own line's meter. In `/budget status` the same marks stand
  before the names in a table, whose font is proportional and whose cells
  fold plain spaces: there the indentation under a level is U+2007 (a blank
  as wide as a digit), and a name's cell that would start with blanks starts
  with U+200B, which a table's renderer does not take for padding. At most
  six lines, and never more than `maxRows` less this session's row; past
  that, the last line says how many more. This session's own row wraps as
  before, so its state at the end is never cut. Seeing who used what should
  need no command: the commands change a quota, and `/budget status` adds the
  costs and the rest of the computer's sessions.
- *(added in 0.4.11)* **Archived and deleted sessions leave the band.** The
  desktop app marks them in its folder of sessions, one per account and
  organisation under `<app data>/claude-code-sessions/`: an index,
  `archived-sessions.idx` (`{"v":1,"archived":["local_…"]}`), and an empty
  `deleted_<uuid>` file for each deleted `local_<uuid>`, whose record it
  removes. Seen on 2026-12-10: the index lists exactly the records flagged
  archived, and no deletion mark has a record left. The app's data folder is
  where the app keeps it by default: `$HOME/Library/Application Support/Claude`
  on macOS, `%APPDATA%\Claude` on Windows (the app's name under the system's
  folder for application data; macOS seen, Windows not). Nothing the engine
  gives a mod names it. Claude Code sets `CLAUDE_CODE_EXECPATH` only for the
  processes it starts, and the variables the app starts it with that hold the
  path (`CLAUDE_CODE_DESKTOP_SKILLS_PLUGIN_DIR`) are gone from its environment
  by the time a mod reads it: two builds of 0.4.11 tried them and found no
  folder (`why=no-var`, seen on 2026-12-10). So an app kept elsewhere, such as
  a second instance in a folder of its own, is not read: its sessions show,
  as without the feature.
  The mod reads every account's folder rather than finding its own: the
  engine withholds the account from it (see Account), and an app id is in one
  folder only. It keeps no folder's name and logs only how many sessions of
  the store are archived and deleted and how many folders it read
  (`gone archived=1 deleted=0 folders=1`), with no folder read why in a word
  (`why=not-found`, `no-dirs`, `no-var`), and on an error the step and its
  code (`gone failed list EACCES`), never a path, when that
  changes. It reads them again at the minute's refresh, for a typed prompt or
  a `/budget` command, and between those every 30 s at most, with the other
  sessions' records; never at each model request. A read that fails keeps the
  last set, so the lines do not leave and come back, and so does an index that
  is not JSON (perhaps caught half written); an index of another version marks
  none archived. `gone.ts` holds what is pure; `readGone` in
  `register.tsx` the reads. In the band and `/budget status` such a session
  is left out, used or not, kept only to hold one under it that stays, then
  marked. Its use goes to the line for the other sessions,
  so the table still adds up. `/budget status all` keeps it in its place,
  marked: it is the week's whole account. Nothing else changes: it counts in
  the week and is held to its quota, since it may be unarchived.
- *(removed in 0.4.0, back in 0.5.0)* **The pane.** 0.1.0 to 0.3.1 had one,
  which 0.4.0 removed for the band. The person wanted it back, with
  `/budget status`. It shows what the band has no room for: every session on
  this computer this week as `/budget status all` lists it (the band keeps to
  this session and the ones it started), each one's cost, the week in a line
  with its reset, and where the week's points went. One line per session in
  the surface's monospaced face, as the band: the tree's marks and the name,
  then the meter and share, then the cost, each in a column (`paneTable` in
  `text.ts`). A `Markdown` table was tried first: the terminal (2.1.316) boxes
  it with a rule between rows, two lines a session, and an inline pane showed
  four sessions. The tree that holds this session comes first (`ranking`'s
  `ownFirst`, before the cut at 20), the others by use. An inline pane gets 14 rows in a 50-row
  terminal unless it asks: the open asks for 30, and the frame is no taller than
  what it draws (a shorter terminal gives less: 11 rows at 24, 22 at 35). Where
  the room is short the notes go first, then the sessions past it, told in
  one dim line `… N more sessions: /budget status all` (`paneLines`); a
  focused pane scrolls, but nothing would say there is more. `paint` writes
  the rows after each count and the minute's refresh, whether or not the pane
  is open: a reload keeps the pane up and forgets the module's variables; the
  hook lays them out to the pane's `bodyColumns` and `bodyRows` as it draws.
  The value has its own shape tag, `pane-2`, since 0.1 to 0.3 kept another
  under the same key. The desktop app's small form of a pane (`placement:
  "widget"`) shows this session's row. Only the person's `/budget status` (or
  `/budget pane`) opens it, with `closeOnEscape`; it then answers in the chat
  with this session's headline and the week, and where the rest is. Where the
  open is not drawn (`claude -p`, an SDK host), or when the model or another
  session asks, the reply holds the table as before; `/budget status all`
  always answers in the chat. 0.3.1 had stopped opening it from `/budget
  status` because the desktop app opened a tab each time. Checked live in the
  terminal (2.1.316 at 100 and 150 columns): the reply and the pane in under
  0.2 s, one frame after a second `/budget status`, Esc closes it, 20 sessions
  drawn one a line. At 80 columns the pane's body is 76 wide, the width the
  tests lay the lines out to. Checked live in the desktop app (2.1.334): it
  opens as a tab beside the chat, which the app names "Plugin
  session-budget" whatever title the open gives (so the reply names the pane
  so), the lines in columns as in the terminal, the figures moving after the
  open; a second `/budget status` keeps the one tab, where 0.3.1 had a tab
  each time. Seen in the terminal of 2.1.334 at 133 columns: the pane opens on
  the right (columns 75 to 133), not above the prompt, and the lines fit the
  width it gets, names cut with "…". Esc and a second `/budget status` were not
  checked there.
- **Warnings and blocks** appear as notices the model never reads
  (`$.session.append` with `type: "system"`).

## Dry run and options

`userConfig`: `mode` (`enforce`, `dry-run`, `off`), `warn_pct`, `block_pct`,
`reserve_pct`, `week_cap`.

- **In `dry-run` the refusing branches never run.** *(changed in the core: the
  engine takes one hook per event, so they are branches on `mode` in the same
  hooks, not hooks left unregistered.)* A kit test drives a session over its quota
  in dry run and checks that nothing is dropped, denied, aborted or answered.
  The mod counts, decides, shows "would stop" notices and writes its decisions
  to a log. `dry-run` is the default.
- The log is `log/<session id>.log` in the plugin's data folder
  (`CLAUDE_PLUGIN_DATA`), one file per session. An engine without
  `$.process.hookEnv` (the terminal's 2.1.316) does not name that folder: the
  mod works it out from the folder it is installed in, and a plugin loaded from a
  folder in place writes no log. It never writes elsewhere under `~/.claude`.
- **The decision log** has one line per decision: `<time> <session8> warn|block|
  week-warn|week-block|unblock|command <used>/<limit>`, plus the readings and
  the restarts the mod accepted or refused.
