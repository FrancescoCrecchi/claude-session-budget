# session-budget

Stop one Claude Code session from eating your week.

![A Claude Code session running subagents is warned, then stopped at its 10% quota; /budget status shows what each session used, and /budget +5% lets it pick up where it stopped](docs/demo.gif)

<sub>An illustration, not a screen recording: the sessions and numbers are samples.</sub>

Run five sessions in parallel and one of them can quietly eat a third of your
week. session-budget is a Claude Code mod that gives each session a quota of
your plan's weekly limit and stops it there. It watches every model request of
every session on your computer, works out how much of the plan's weekly bar
each session moved, and:

- warns a session at 5% of the week and stops it at 10% (both configurable);
- stops every session once the week reaches 90%, keeping the last 10% for
  claude.ai and your other devices;
- lets you raise one session's quota with `/budget +5%`. The session then picks
  up where it stopped.

The row above the prompt box, in dry run:

```
session budget ●●●○○○○○○○ 3.1% / 10% · weekly budget ●●●●●●○○○○ 55 / 90% · dry run
```

Past its quota, a session's row ends with ` · over quota, not stopped (dry run)`
in dry run, and with ` · stopped` in enforce mode.

A meter is ten dots, each full from half of its tenth. The figure beside it
says the rest: under one point it has two decimals, `0.03% / 0.2%`.

In the desktop app, the sessions this one started show under its row, and the
ones they started under them, drawn as `tree` draws a folder: each by its
name, then its share of the week against its own quota. One that has used
nothing this week shows at 0%; the mod knows a session once it has run in it,
and forgets one idle for 8 days. Which session started which comes from the
desktop app's own record of each session, so a side session reopened later,
or started before the mod was installed, is in its tree without running again.

```
session budget ●●●○○○○○○○ 3.1% / 10% · weekly budget ●●●●●●○○○○ 55 / 90% · dry run
├── Fix the login form   ●○○○○○○○○○ 1.2% / 10%
│   └── Record the demo  ○○○○○○○○○○ 0.4% / 10%
└── Write the tests      ●●●●●●●●●● 11% / 10% · over quota
```

The band shows up to six of them, fewer where it has less room, then how many
more there are. It follows the figures with each request here and every minute.

A session you archive or delete in the app leaves the band within a minute,
and comes back if you unarchive it. Its use still counts in the week, and it
is still held to its quota. One stays only to hold a session under it that you
kept, its line ending ` · archived` or ` · deleted`.

`/budget status` opens the session-budget pane: the week, then every
session on this computer this week, one line each, each under the one that
started it, with its share of the week against its quota and its cost (this
session's tree first), then where the week's points went. It follows them with
each request here and every minute. In the desktop app it opens as a tab
beside the chat, "Plugin session-budget"; in the terminal it is drawn above the
prompt, up to 30 lines, and Esc at an empty prompt closes it. Running
`/budget status` again brings back the same pane:

```
The week: 55% used of the 90% all sessions share, 35 points left · resets in 2 d 12 h

This session · api-server            ●●●○○○○○○○ 3.1% / 10%   $46.10
├── api-server · fix the login form  ●○○○○○○○○○ 1.2% / 10%   $18.40
│   └── web-app · record the demo    ○○○○○○○○○○ 0.4% / 10%    $6.20
└── api-server · write the tests     ●●●●●●●●●● 11% / 10%   $151.20 · over quota
docs · draft the guide               ●●○○○○○○○○ 2.3% / 10%   $35.00

Since counting started this week, 13.3 points went to the sessions here and 2 to claude.ai or other devices.
```

Where it has less room, this session's tree stays in view and the last line
says how many more sessions there are. In the chat, `/budget status` then says
only where this session stands. Where no pane can be drawn (`claude -p`, an SDK
host), and when the model or another session runs it, it answers in the chat
instead, like this for a session over its quota in dry run:

> **This session has used its quota: 10.2% of 10%.** Dry run: it goes on.
> In enforce mode it would be stopped now. To give it more: `/budget +5%` (5 more points this week) or `/budget 25%` (a new quota).
>
> **The week:** 55% used of the 90% all sessions share, 35 points left · resets in 2 d 12 h
>
> | Session | | Used | Cost |
> |---|---|---|---|
> | **This session** · api-server | ●●●●●●●●●● | 10.2% of 10% | $151.20 |
> | web-app · fix the login form | ●●●○○○○○○○ | 3.1% of 10% | $46.10 |
>
> Since counting started this week, 13.3 points went to the sessions here and 2 to claude.ai or other devices.

A session under its quota starts with **This session: 3.1% of its 10% quota.**
instead. In the desktop app each session is named by its title in the sidebar,
which the mod reads from the end of the session's transcript. A session without
one (in the terminal, unless renamed) is named by its folder and the start of
its first message, or of its task for a session another one started.

In the desktop app, a session started from another one is linked to it. Once
the mod has seen one such link, that table lists only this session and
the sessions it started, and the ones they started, each under the session
that started it, as the band does. The other sessions get one line:

> | Session | | Used | Cost |
> |---|---|---|---|
> | **This session** · api-server | ●●●○○○○○○○ | 3.1% of 10% | $46.10 |
> | ├── api-server · fix the login form | ●○○○○○○○○○ | 1.2% of 10% | $18.40 |
> | │   └── web-app · record the demo | ○○○○○○○○○○ | 0.4% of 10% | $6.20 |
> | └── api-server · write the tests | ○○○○○○○○○○ | 0.2% of 10% | $3.10 |
>
> The 3 other sessions on this computer: 6.8% of the week, $101.30. To list every session: `/budget status all`.

The pane, and `/budget status all` in the chat, list every session on this
computer: each with the ones it started under it, the tree that used more first
(in the pane, this session's tree before them), up to 20 sessions, then one line
for the rest. This session may show under the one that started it. Each session keeps its own quota: the
sessions it started do not count toward it.

The sessions archived or deleted in the app are left out of the chat's table
as they are of the band, and their use is in the line for the other sessions.
The pane and `/budget status all` list them in their place, marked `(archived)` or
`(deleted)` after their name.

One session in the desktop app is one line and one quota, however many times
it was compacted into a continuation or cleared with `/clear`: each of those
starts a new record, and the mod adds them up. The new record takes over the
quota, and what was added to it this week.

## How it counts

The plan's weekly bar is the number Claude Code shows as "Weekly · all models".
It moves in whole points, about once every $10–25 of use at API prices. The mod
does not guess a dollars-per-point rate. Instead:

- each session records its cost (what `/cost` shows) under the bar value it last
  read;
- when the bar moves from 30 to 31, that point goes to the sessions in proportion
  to what they spent while it read 30;
- a point nobody on this computer spent for was used elsewhere (claude.ai,
  another computer), and nobody here is charged for it.

Every session computes the same figures from the same records. There is nothing
to calibrate and no reset to detect: when the week ends, the figures start over.

## Install

The mod needs Claude Code 2.1.330 or later (mods are an early-access API).

```
/plugin install session-budget --marketplace FrancescoCrecchi/claude-session-budget
```

To try it from a clone:

```bash
claude --plugin-dir /path/to/claude-session-budget
```

It installs in **dry-run** mode. It counts and shows the row, and tells you when
it *would* stop a session, but never stops anything. Switch `mode` to `enforce`
in the plugin's settings once its figures look right to you.

## Commands

| Command | What it does |
|---|---|
| `/budget` or `/budget status` | This session's usage and quota, and the session-budget pane: every session on this computer this week, with its cost, updated as they go |
| `/budget status all` | Every session on this computer this week, in the chat |
| `/budget 25%` | Sets this session's quota to 25% of the week |
| `/budget +5%` | Adds 5 points for this week. With the week full, it takes them from the reserve |
| `/budget reset` | Back to the default quota |
| `/budget default 5%` | Sets the default quota to 5% for every session on this computer without a quota of its own. The first warning moves to half of it |
| `/budget default` | Shows the default quota and where it comes from |
| `/budget default reset` | Back to the `block_pct` setting |
| `/budget help` | The list above |

Claude cannot run them: its Skill tool refuses a mod's command. The mod also
refuses a change that arrives as another session's message.

`/budget default` keeps the default in the plugin's store, beside the
sessions' records, not in the plugin's settings: when this was written
(Claude Code 2.1.334, checked headless) a mod could not change its own settings
from a session. It overrides `block_pct` and `warn_pct` until
`/budget default reset`, so a later change to `block_pct` in `/plugin` waits
until then. Open sessions pick it up within a minute; new sessions start with
it.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `mode` | `dry-run` | `enforce` stops sessions; `dry-run` only counts and logs; `off` does nothing |
| `warn_pct` | 5 | First warning under the default quota, in points of the week. With a `/budget default`, half of that instead |
| `block_pct` | 10 | Default quota per session, in points of the week, until a `/budget default` overrides it |
| `reserve_pct` | 10 | Points kept for claude.ai and other devices: sessions stop at 100 minus this |
| `week_cap` | true | Whether all sessions stop when the week reaches that cap |

## What happens when a session is stopped

- Your next message is refused and put back in the prompt box, with the reason.
- The next model request is not sent: the main loop's turn ends, and a running
  subagent gets a one-line answer instead of a model call. The desktop app then
  asks the subagent for its report a few more times; each is answered the same
  way, at no cost.
- Tool calls are refused.
- Messages from other sessions still arrive. Claude reads them when the session
  resumes.

Each decision goes to `log/<session id>.log` in the plugin's data folder, under
`~/.claude/plugins/data/`.

## Limits

These are estimates. They come from one number that moves in whole points,
shared out after the fact. Specifically:

- **Shared use is attributed locally.** If claude.ai is used while sessions here
  are spending, the point that moves goes to the sessions here.
- **Jumps are capped.** One move gives the sessions here at most one point, or as
  many as their spending is worth at the week's rate. The rest of a big jump is
  counted as used elsewhere.
- **Up to one point late.** Spending since the bar last moved counts only after
  three points have been shared that week, and all sessions together count at
  most one point of it.
- **The Fable bar is partial.** Only the desktop app reports it, and the mod reads
  it only when something asks the app for it. The advisor's share of a request is
  an estimate.
- **Only this computer.** Sessions on another machine are "elsewhere".
- **Archived and deleted sessions come from the desktop app's own files.** In
  each of the app's folders of sessions the mod reads the index of the
  archived ones and the names of the small files the app leaves for the
  deleted ones. Of the app's record of a session the mod already counts, and
  only of one that names no parent yet, it reads one field: `spawnedFrom`,
  the session that started it. It keeps nothing else of it. It looks for that folder where
  the app keeps it, `~/Library/Application Support/Claude` on macOS and
  `%APPDATA%\Claude` on Windows: Claude Code does not tell a mod where it is.
  An app whose data is elsewhere, a second instance for example, is not read,
  and its sessions all show. None of this is documented: if the app changes
  it, every session shows again. Outside the app, nothing is read.
- **Which session started which comes from the desktop app's wording.** The app
  names the session that started a side session only in the last line of the
  first message it sends it. The mod reads that line (checked live with Claude
  Code 2.1.334). A session started before the mod was installed or updated, or
  one in the terminal, has no link. If the app changes that line, new sessions
  get none either, and `/budget status` lists every session again once the old
  links are gone.
- **One session, one quota, only in the desktop app.** The app's id is what
  tells that two records are one session. In the terminal there is none: a
  `/clear` there starts a session with a quota of its own.
- **Two accounts on one computer.** Sessions of two Claude accounts share the
  store. Each session counts the week of its own readings, so their figures mix
  only if both weeks reset within the same 10 minutes. Where Claude Code names
  the account to the mod, another account's sessions are left out entirely;
  2.1.334 names it only to a mod that managed settings enable. A new session
  shows no week until its first response, and the week cap lets that first
  request through.
- **A stale week does not block.** If the newest reading is over 30 minutes old,
  one request goes through to refresh it.
- **Not tamper-proof.** The records are a JSON file under `~/.claude/plugins/store/`.
  The mod refuses tool calls that name it, but a determined model or person can
  edit it.
- **Who can change a quota.** Changes to a quota or to the default are accepted
  only from the prompt box, an SDK host or remote control. A `/budget` typed in
  the desktop app passes as the person's (checked live).
- **Early-access API.** Mods may change between Claude Code releases.
- **What has been checked in a live session**, in enforce mode: a session stops
  at the request after the one that put it over, halfway through a turn; a
  running subagent's tool calls are refused and its next request is answered
  without the model; a full week stops every session; a prompt is refused;
  `/budget +1%` frees a session and `/budget reset` stops it again; a message
  from another session, or a background task's report, enters and its turn
  stops at the first request; a `/budget` typed in the desktop app passes as the
  person's; a session with a quota of 0.2% stops with its subagents, and the
  sessions it started go on. **Checked only by the tests**: the refused text put back in the
  desktop app's prompt box.

With an API key there is no weekly bar. Dollar quotas (`/budget 250$`) work
there instead, over seven-day periods.

## Development

```bash
claude plugin validate .
claude plugin test .
```

The figures are pure functions in `hooks/lib/`, tested in `tests/lib.test.ts`;
what the person reads (status, labels, the row, the default) in
`tests/text.test.ts`.
The hooks are tested against Claude Code's own test host in
`tests/hooks.test.ts` and `tests/ui.test.tsx`. One of those tests checks that a
session over its quota in dry-run mode is never stopped, and two that a
subagent's requests count on the session it runs in and stop with it.
`DESIGN.md` explains
the choices, and `SPIKES.md` records what each one was checked against.

## License

MIT
