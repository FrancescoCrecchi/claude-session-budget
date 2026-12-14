# Spikes

What the mod API of Claude Code 2.1.330 does for a per-session budget, checked
before writing the core. Each item says how it was checked and what it means for
the design. "Headless" means the 2.1.330 binary the desktop app ships, run as
`claude -p --plugin-dir <spike>` from an empty folder, with a clean
environment and the earlier hooks version of the budget switched off for that run.

The spike mods were two throwaway mods, not part of this repository:

- `observe`: observe only. It never refuses, rewrites or answers
  anything, so it can run in a working session. It logs usage, steps, commands,
  deliveries and the band above the prompt.
- `active`: the parts that refuse, answer or write (drop, deny, a step
  answered without the model, `$.turn.abort`, `$.store`, resume). Each refusal
  is keyed to a marker word. Run headless only, never in a working session.

## Summary

| | Question | Result |
|---|---|---|
| a | `rateLimits` with `seven_day` and `five_hour` in the desktop app | **`seven_day` only** (30, whole points so far); no `five_hour` |
| b | `turn.step` usage and model per request, subagents included | **yes, request by request**; the advisor's tokens are not there, but **`$.session.usage().cost` counts them** |
| c | refuse without calling the model | **verified headless at step 0 of the main loop only**: `{ drop }`, a step answered without `next`, `$.turn.abort` |
| d | `$.mcp.call` to the app's `get_usage` (Fable bar) | **works** in a desktop session; it also fires the settings hooks' PostToolUse |
| e | `/budget` out of reach of Claude and of other sessions | Claude: **yes** (the Skill tool refuses a mod's command); a person's prompt reads `composer`, another session's `peer`; a typed `/budget` in the app: **passes** as the person's |
| f | resume after `/budget +N%` with `$.prompt.submit` | **verified headless**, with a timer (see below) |
| g | `$.store` shared by sessions running in parallel | **verified headless**: live and lossless across processes; **no versioned writes** |
| h | a row above the prompt in the desktop app | **drawn**: the app requests `AbovePrompt` when it shows the session, and shows the row above the prompt box |

## a. The plan's bar in a desktop session

`$.session.usage().rateLimits` (and the same figures at `turn.complete`):
`[{ kind: 'seven_day', percentUsed: 30, resetsAt: '2026-12-06T21:00:00.000Z' }]`.
No `five_hour` window on this plan, no Fable window. Every reading so far is a
whole number, while the type allows one decimal. A reading is "what the last API
response reported", so an idle session's figure is as old as its last response.

`session.measure` fires at the end of a main-loop turn (`changed: context,
rateLimits, cost`), not after each request. The design does not depend on it:
`turn.step` reads `$.session.usage()` after each response.

## b. Requests in `turn.step`

Observe-only mod in a desktop session, then a script comparing its log with the
transcripts:

- Every request of the main loop and of a subagent (`e.agentId` set) reached
  `turn.step`, with `usage` (the four counts and the 5-minute / 1-hour split of
  cache writes) and `model`. Priced at list prices, each matched its transcript
  line to the cent (7 Opus requests, 2 Haiku requests of the subagent).
- **The advisor is not there.** A step whose `serverToolUses` lists `advisor`
  reports only the executor's tokens (4 in, 799 out, 637,565 cache reads, about
  $0.15). The transcript's `usage.iterations` for the same message also hold an
  `advisor_message` of Fable 5.2: 324,693 input and 11,589 output tokens, about
  $3 at list prices, and on the Fable bar.
- **`$.session.usage().cost` counts it.** Between two `turn.complete` readings the
  session cost rose by $5.0983; the 14 steps in between, priced from `turn.step`,
  came to $2.0372. The difference, $3.0611, is exactly that advisor iteration at
  Fable 5.2 list prices ($8 in, $40 out per million tokens).
- A subagent's report reaches the main loop as `prompt.submit` with origin
  `peer`, the same kind as another session's message.

## c. Refusing

- **`prompt.submit` → `{ drop: reason }`**: the prompt never enters, no request,
  cost 0. Headless prints `Prompt dropped by a hook: <reason>`. Whether the
  desktop app puts the text back in the prompt box is not documented and not
  checked yet; the mod can put it back itself with `$.prompt.fill({ text, mode:
  'replace' })`, which does not double it if the app already did.
- **`turn.step` answered without `next`**: no request is sent, cost 0, and the
  turn ends (`stop_reason: end_turn`). The made-up text **is recorded in the
  transcript as an assistant message of the session's model**, so later the model
  reads it as its own words. It works in any loop, a subagent's too (`e.agentId`).
- **`$.turn.abort({ turnId })`** called inside `turn.step` before `next`: the
  request is not sent (step result `usage: null`), cost 0, the turn ends with
  `reason: 'aborted'` (headless: `error_during_execution`), nothing is written to
  the transcript. It takes the main loop's `turnId` (from `turn.start` with no
  `agentId`), and only the main loop's: a subagent cannot be aborted this way.
- **`tool.call` → `{ deny }`**: documented ("the model receives the text as an
  error result"); the headless check could not reach the model (see Limits).
- **Not exercised**: a subagent's step answered without `next`, `$.turn.abort`
  in the middle of a turn (after tool results), `tool.call` deny. They are the
  enforce path: they need a session that reaches the model, and the test kit
  cannot stand in for the engine there.

Design consequence: block at the step, not only at the prompt and the tools.
`turn.step` sees every request of every loop, so a session over its quota is
stopped before the next request, subagents included, instead of one tool call
late. Main loop: `$.turn.abort` (nothing in the transcript). Subagent: answer
the step with one short line and `end_turn`.

## d. The Fable bar

`$.mcp.call('ccd_session_mgmt', 'get_usage', {})` from a mod in a desktop session
returns the app's plan card: `Weekly · all models` 30%, `Weekly · Fable` 9%, with
`resetsAt` (here `20:59:59.685Z`, where `rateLimits` says `21:00:00.000Z`).

**It also fires the settings hooks' PostToolUse.** The earlier hooks version of
the budget, installed on the same computer, took the mod's call as a plan
reading and recalibrated (`9.393 → 10.246 $ per 1%`, the second the mod called).
Next to such a hook the mod must not call it.
Readings the model makes anyway can be read from `tool.call` results for free.

The server exists only in desktop sessions: a terminal session has no Fable bar.

## e. Who can run a command

`command.run` carries `origin` (`PromptOrigin`): `composer` (Enter at the
prompt), `bridge`, `sdk`, `peer`, `peer-send-message`, `plugin`, `channel`,
`scheduled-trigger`, `unclassified` and others. Headless a typed `/budget-spike`
reads `{ kind: 'sdk' }`.

- A plugin's own `$.command.run` never reaches its own `command.run` hook (the
  re-entry rule), and called from a `command.run` hook the host refuses it.
- **Claude cannot run a mod's command**: the Skill tool answers `budget-observe is
  a built-in CLI command, not a skill. Ask the user to run /budget-observe
  themselves`.
- A message from another session reaches `session.receive` and then
  `prompt.submit` with origin `{ kind: 'peer' }` (`isMeta: true`), as a subagent's
  report does.
- The person's answer to a question box in the desktop app (a button) reached
  `prompt.submit` with origin `composer`; messages from other sessions and
  subagents' reports read `peer`.
- A typed `/budget` in the desktop app reaches `command.run` with an origin in
  the person's set (`composer`, `sdk`, `bridge`; which one was not logged). Still
  to check: the origin of the same line sent by another session.
- The store is a plain JSON file: a model that writes files can edit it. The mod
  can deny tool calls that name it, as a best effort, and the README must say so.

## f. Resume

- `$.prompt.submit` **from a `command.run` hook is refused by the host**:
  `prompt.submit: called from a command.run hook, it would wait on the turn this
  hook is holding; submit from a later event (turn.complete)`.
- **What works**: schedule it from the command with `$.clock.after(200, () =>
  $.prompt.submit({ text }))`. Headless, in a session kept open, the submit
  resolved with `origin: { kind: 'plugin', name: 'budget-spike' }` and a new turn
  started by itself. The model reads it as "The budget-spike plugin sent a
  message: ...", unless submitted `asUser`.
- The plugin's own `prompt.submit` hook does not see its own submission.
- Not checked in the desktop app.

## g. `$.store`

- One JSON file per plugin under `~/.claude/plugins/store/`, named after the
  plugin **and how it was loaded** (`budget-spike_inline-<hash>.json` for a
  `--plugin-dir`). A mod loaded with `--plugin-dir` and the same mod installed
  from a marketplace do not share a store.
- Two processes writing 300 keys each at the same time (2.5 ms a write): 600
  keys at the end, none lost. Each process read the other's keys while both were
  writing, so reads go to the file, not to a copy taken at load.
- **There is no `ifVersion` on `$.store`** in this build (`get`, `set`,
  `delete`, `keys`). Versioned writes exist only on `$.state`, which is one
  session's. So two sessions doing read-modify-write on one key can lose an
  update.
- At real size: 40 records of 20 KB (an 820 KB file), then two processes each
  rewriting a 20 KB record 150 times at once: 263 and 525 ms in all, slowest write
  271 ms under contention, no write lost, each read the other's last value.
- Limit: 4 MiB of JSON text for the whole store.
- Reads, as the core does them (`keys()` then a `get` per key): 9 ms for 50
  records of 3 KB, 28 ms for 50 of 20 KB (a 1 MB store).

Design consequence: **one writer per key**. Each session writes only its own
key; anything shared (the week, the ranking) is computed by every reader from
all the keys, as a pure function. Old keys are deleted by whoever sees them
expired (a delete of a key nobody writes any more is safe).

## Limits of these checks

- The 2.1.330 binary run headless has no valid sign-in (`OAuth session expired
  and could not be refreshed`): every check that needs a model response was
  stopped before the request. The desktop app signs its own sessions in.
- Headless sessions report no `rateLimits` (no response, no reading).
- A mod in a project's `.claude/skills/<name>` did not load in a headless run
  from that project (`project: 0`), possibly because the folder is not trusted.

## h. The row above the prompt

The observe-only mod answers `ui.render` for `AbovePrompt`. While the session ran
in the background no surface was attached (`$.session.surfaces()` empty) and
nothing was drawn. When FC opened it in the app, `session.attach` came with
`surface: 'desktop'` and the app asked for `AbovePrompt` right away
(`props: { hasSurvey: false, isWorking, maxRows: 12, bodyColumns: 85 }`), again
at the next turn. The row is requested.

## i. The sessions under the row (0.4.0)

- The band's tree (a column of `Text` with `wrap="truncate-end"`) is drawn by
  the kit's terminal and desktop surfaces (`ui.drawn()` rejects a tree the
  surface refuses). Seen in the desktop app on 2026-12-07 with 0.4.0: the row
  and one session under it, two lines, leading spaces kept, both in the app's
  proportional font. With 0.4.1: the line under the row starts with `└── `
  and is drawn in a font of one width, the row above it still in the
  proportional one. With 0.4.2: the line reads `└── <name>  ○○○○○○○○○○ 0% /
  10%` in that font, the name whole (39 characters with its mark, so the band
  gave at least 60 cells). With 0.4.8: two sessions under a row, their names
  whole and their meters in one column, every line in a font of one width.
  With 0.4.9: four sessions under a row on two levels, the two a session
  started drawn `│   ├── ` and `│   └── ` under its `├── `, all the meters in
  one column, and the line of a session over its quota in red, ending
  ` · over quota`.
- That band read `0.79% / 0.2% · over quota` for a session held to 10% and
  running: `/budget 0.2%` had been typed in its earlier record and
  `/budget reset` in its newer one, and the ranking read the earlier one's
  quota where the newer had none. Fixed in 0.4.10; the tests have the case
  in the figures, in `/budget status` and in the band.
- `/budget status all` on a copy of the real store, headless on 2.1.334 with
  0.4.4: eight sessions in five trees, this session under the one that started
  it (which used nothing this week) and the one it started under it.
- Headless on 2.1.334, in a home of its own with a seeded store: a new session
  id with the app id of a seeded record logs `joined`, takes over its parent,
  title and the 5 points added this week, and `/budget status` shows the two as
  one row against a 15% quota; two records of a session it started show as one
  row under it. A second run takes nothing over twice.
- A compaction's continuation gets the notes-folder line again in its first
  message (seen in the real store: the continuation's record has a parent).

## j. A quota under a point (0.4.7 live, 0.4.8 in the tests)

- Live in the desktop app on 2026-12-07, 0.4.7 in enforce mode: a session
  given `/budget 0.2%` ran rounds of two subagents that read files. Its log
  has `warn 0.1/0.2pct`, two minutes later the bar's move from 13 to 14 and
  `warn 0.2/0.2pct` (between 0.18 and 0.2: that version wrote one decimal),
  then `block 0.2/0.2pct` 13 s after. The next request of each running subagent was not
  sent (`refuse subagent`, four times each: the app asked each for its report
  again) and the main loop's turn ended (`refuse step`). The two sessions it
  had started kept their own quota, and one answered a message while it was
  stopped. `/budget +0.2%` typed there freed it (`unblock command`).
- The model of the stopped session got no text from the mod: its subagents
  came back without a report, and it learned why from the reply to
  `/budget +0.2%`.
- While the costs of all sessions at the bar's current value were worth more
  than a point, each one's share was scaled down (`TAIL_CAP`), so the session
  reached its quota later than its own cost says.
- In the tests (0.4.8, `tests/ui.test.tsx`): under a quota of 0.2%, with
  requests worth 0.024 points, the row is redrawn at each request, a
  subagent's too, with no timer in between, and the
  session stops at the ninth, the bar never moving.
- Seen in the desktop app's band with 0.4.8: `◑` and `◕` are drawn, one cell
  each, a meter with one as wide as a meter without. 0.4.9 draws full dots
  and empty ones only (the person's call), seen in the band the same day.

## k. Archived and deleted sessions (0.4.11)

- On 2026-12-10, in the data folder of a second instance of the desktop app:
  one folder of sessions per account and organisation, each with a record per
  session (`local_<uuid>.json`, a few hundred KB, conversation included), an
  index `archived-sessions.idx` (`{"v":1,"archived":[…]}`, 10 KB) and a
  13-byte `deleted_<uuid>` file per deleted session (a time in ms). The index
  listed 221 ids, exactly the records whose `isArchived` is true. None of the
  63 deletion marks had a record left, and a link in a surviving session to
  a deleted one used `local_` and the mark's uuid: the mark names the app id.
- The first build read the app's folder from `CLAUDE_CODE_EXECPATH` and, live,
  found none (`gone archived=0 deleted=0` in every session, with 222 sessions
  archived in the app). Claude Code sets that variable for the processes it
  starts (it was in the Bash tool's environment) and not in its own: in the
  CLI process's environment it was missing.
- The second build read it from `CLAUDE_CODE_DESKTOP_SKILLS_PLUGIN_DIR`, which
  `ps` shows in the environment the app started the CLI with. Live it logged
  `folders=0 why=no-var`: the variable is gone from the CLI's environment by
  the time a mod reads it (nor is it in the Bash tool's), as `ps` shows only
  what a process started with. No variable left there names the app's folder.
- So the mod looks where the app keeps its data by default (macOS:
  `~/Library/Application Support/Claude`). The app there has the same layout:
  one account folder, an index v1, records and deletion marks. A second
  instance kept elsewhere is not read.
- The engine's `$.fs` takes absolute paths; where a mod may go is an `fs.*`
  hook's to say (2.1.334's types). Seen live on 2026-12-11: every session
  logged `folders=1`, the engine let the mod list and read the standard app's
  folder. Seen live on 2026-12-14 in the standard app: a side session
  archived left the band of the session that started it about 30 seconds
  later (`gone archived=1`), and came back when it was restored
  (`archived=0`). Not yet seen live: a session deleted.
- The app's record of a session names the one that started it,
  `spawnedFrom.sessionId` (with `taskId`, `title`, and for side sessions
  `sideSession`, `name`, `btw`, `userFork`): 25 of 402 records on 2026-12-14,
  the key anywhere from a third of the way into the file to its end. A side
  session from November reopened on 2026-12-14 had it, and its own record in
  the store had no parent.

## Versions

- Checks: the desktop app's Claude Code 2.1.330. Release: 2.1.334.
