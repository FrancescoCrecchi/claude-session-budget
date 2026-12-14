# session-budget

Stop one Claude Code session from eating your week.

![A Claude Code session running subagents is warned, then stopped at its 10% quota; /budget status shows what each session used, and /budget +5% lets it pick up where it stopped](docs/demo.gif)

<sub>An illustration, not a screen recording: the sessions and numbers are samples.</sub>

## Install

```
/plugin install session-budget --marketplace FrancescoCrecchi/claude-session-budget
```

Type it in Claude Code 2.1.330 or later (mods are an early-access API). It
starts in **dry-run** mode: it counts and warns, but stops nothing. Switch
`mode` to `enforce` in the plugin's settings once its figures look right to you.

## What it does

Run five sessions in parallel and one of them can quietly eat a third of your
week. session-budget gives each session a quota of your plan's weekly limit:

- it warns a session at 5% of the week and stops it at 10% (both configurable);
- it stops every session once the week reaches 90%, keeping the rest for
  claude.ai and your other devices;
- `/budget +5%` gives a stopped session more, and it picks up where it stopped.

A row above the prompt shows where the session stands:

```
session budget ●●●○○○○○○○ 3.1% / 10% · weekly budget ●●●●●●○○○○ 55 / 90% · dry run
```

`/budget status` opens a pane with every session on this computer this week:
what each one used of its quota, and what it cost.

## Commands

| Command | What it does |
|---|---|
| `/budget status` | Where this session stands, and the pane with every session this week |
| `/budget +5%` | 5 more points for this session, this week |
| `/budget 25%` | This session's quota becomes 25% of the week |
| `/budget reset` | Back to the default quota |
| `/budget default 5%` | The default quota for every session without one of its own |
| `/budget help` | Every command |

Claude can't run them, so it can't raise its own quota.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `mode` | `dry-run` | `enforce` stops sessions; `dry-run` only counts and logs; `off` does nothing |
| `warn_pct` | 5 | First warning under the default quota, in points of the week. With a `/budget default`, half of that instead |
| `block_pct` | 10 | Default quota per session, in points of the week, until a `/budget default` overrides it |
| `reserve_pct` | 10 | Points kept for claude.ai and other devices: sessions stop at 100 minus this |
| `week_cap` | true | Whether all sessions stop when the week reaches that cap |

## How it counts

Claude Code shows the plan's weekly bar ("Weekly · all models") in whole
points. Each session records what it spends while the bar reads a value; when
the bar moves up a point, that point is shared among the sessions in proportion
to what they spent. A point nobody here spent for went to claude.ai or another
computer. The figures are estimates: see [the limits](docs/details.md#limits).

## More

[docs/details.md](docs/details.md): the row and the tree of sessions, the pane,
every command, what happens when a session stops, the limits, and how to work
on the mod.

## License

MIT
