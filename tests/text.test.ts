// What the person reads: the status in its states, labels, the row, the default quota.
import { describe, expect, test } from 'claude-code/testing'

import { parseArgs } from '../hooks/lib/command'
import type { Figures } from '../hooks/lib/points'
import { asDefault, DEFAULTS, view, withDefault, type View } from '../hooks/lib/quota'
import { newRec, type Rec } from '../hooks/lib/record'
import * as t from '../hooks/lib/text'

const RESET = Date.parse('2026-12-06T21:00:00.000Z')
const T0 = Date.parse('2026-12-02T09:00:00Z')

function figs(points: number, week: number, extra: Partial<Figures> = {}): Figures {
  const bar = { value: Math.floor(week), week, rate: 0.1, shared: 3, elsewhere: 0, epochStart: -Infinity, restarts: [], seenAt: T0 }
  return {
    week: 'w',
    resetsAt: RESET,
    bars: { all: bar, fable: { ...bar, value: null, week: null } },
    sessions: { a: { points: { all: points, fable: 0 }, tail: { all: 0, fable: 0 }, usd: { all: points * 10, fable: 0 } } },
    granted: {},
    ...extra,
  }
}

function at(points: number, week: number, edit: (r: Rec) => void = () => undefined): { v: View; rec: Rec } {
  const rec = newRec('a', '/work', T0)
  edit(rec)
  return { v: view(rec, figs(points, week), DEFAULTS, T0), rec }
}

/** Whether a dry-run text says anything is stopped, beyond what enforce mode would do. */
function saysStopped(text: string): boolean {
  return /stop/i.test(text.replace(/would (be )?stop(ped)?/g, ''))
}

/** The blank the tree is indented with: as wide as a digit. */
const B = '\u2007'

describe('/budget status', () => {
  test('a session under its quota: its share, then the week', () => {
    const { v } = at(3, 40)
    expect(t.statusText(v, 0, true)).toBe(
      '**This session: 3% of its 10% quota.**\n\n' + '**The week:** 40% used of the 90% all sessions share, 50 points left · resets in 4 d 12 h',
    )
  })

  test('a quota set by hand, raised this week', () => {
    const { v } = at(3, 40, r => {
      r.quota = { unit: 'pct', value: 20 }
      r.extra = 5
    })
    expect(t.headline(v, 5, true)).toEqual(['**This session: 3% of its 25% quota.** Set for this session, with 5% added this week.'])
  })

  test('dry run, over its quota: it goes on, and nothing says it is stopped', () => {
    const { v } = at(12, 40)
    const text = t.statusText(v, 0, true)
    expect(text).toBe(
      '**This session has used its quota: 12% of 10%.** Dry run: it goes on.\n' +
        'In enforce mode it would be stopped now. To give it more: `/budget +5%` (5 more points this week) or `/budget 25%` (a new quota).\n\n' +
        '**The week:** 40% used of the 90% all sessions share, 50 points left · resets in 4 d 12 h',
    )
    expect(saysStopped(text)).toBe(false)
  })

  test('enforce, over its quota: stopped, with the way out', () => {
    const { v } = at(12, 40)
    expect(t.headline(v, 0, false)).toEqual([
      '**This session has used its quota: 12% of 10%.** It is stopped.',
      'To go on: `/budget +5%` (5 more points this week) or `/budget 25%` (a new quota), or start a new session.',
    ])
  })

  test('the week used up: every session, with the reserve', () => {
    const { v } = at(1, 91)
    const dry = t.statusText(v, 0, true)
    expect(dry).toContain('**The week is used up: 91% of the 90% all sessions share.** Dry run: every session goes on.')
    expect(dry).toContain('In enforce mode every session on this computer would stop until the weekly reset in 4 d 12 h.')
    expect(dry).toContain('`/budget +5%` takes 5 points from the reserve kept for claude.ai and other devices (10% left)')
    expect(saysStopped(dry)).toBe(false)
    // the headline says it: no week line under it
    expect(dry).not.toContain('**The week:**')

    const enforce = t.headline(v, 0, false).join('\n')
    expect(enforce).toContain('Every session on this computer is stopped until the weekly reset in 4 d 12 h.')
  })

  test('the week used up, and the reserve too', () => {
    const rec = newRec('a', '/work', T0)
    const v = view(rec, figs(1, 91, { granted: { b: 10 } }), DEFAULTS, T0)
    expect(t.headline(v, 0, false).join('\n')).toContain("The reserve is used up too: to go on anyway, lower reserve_pct in the plugin's settings.")
  })

  test('over its quota while the week is used up: both, and still no "stopped" in dry run', () => {
    const { v } = at(12, 91)
    const dry = t.statusText(v, 0, true)
    expect(dry).toContain('Besides, the week is used up (91% of the 90% all sessions share): in enforce mode every session')
    expect(saysStopped(dry)).toBe(false)
  })

  test('the week nearly gone: the session would stop before its quota', () => {
    const { v } = at(1, 88)
    expect(t.weekLine(v, true)).toBe(
      '**The week:** 88% used of the 90% all sessions share, 2 points left: this session would stop there, before its quota · resets in 4 d 12 h',
    )
  })

  test('no reading of the plan yet', () => {
    const rec = newRec('a', '/work', T0)
    const f = figs(0, 0)
    f.bars.all = { ...f.bars.all, value: null, week: null }
    const v = view(rec, f, DEFAULTS, T0)
    expect(t.statusText(v, 0, true)).toBe(
      "**This session: not measured yet, its quota is 10%.** The plan's weekly bar has not been read this week.",
    )
  })

  test('the reset as time left', () => {
    expect(t.timeLeft(T0 + (2 * 24 + 12) * 3600_000, T0)).toBe('2 d 12 h')
    expect(t.timeLeft(T0 + (5 * 60 + 20) * 60_000, T0)).toBe('5 h 20 min')
    expect(t.timeLeft(T0 + 12 * 60_000, T0)).toBe('12 min')
    expect(t.timeLeft(T0 + 10_000, T0)).toBe('under a minute')
  })

  test('the foot says where the points went', () => {
    expect(t.footText({ value: 31, shared: 1, elsewhere: 0 })).toBe(
      'Since counting started this week, 1 point went to the sessions here and none to claude.ai or other devices.',
    )
    expect(t.footText({ value: 31, shared: 0, elsewhere: 3 })).toBe(
      'Since counting started this week, no points went to the sessions here and 3 points to claude.ai or other devices.',
    )
    expect(t.footText({ value: null, shared: 0, elsewhere: 0 })).toBe('No reading of the plan this week yet.')
  })

  test('the plain style, for the notices, has no markdown', () => {
    const { v } = at(12, 91)
    const plain = t.statusText(v, 0, true, t.PLAIN)
    expect(plain).not.toMatch(/\*\*|`/)
    expect(plain).toContain('"/budget +5%"')
  })
})

test('a stale reading says when it is read again: the next request, or the next plan card for Fable', () => {
  const rec = newRec('a', '/work', T0)
  const late = T0 + 40 * 60_000
  const all = view(rec, figs(1, 92), DEFAULTS, late)
  expect(t.weekLine(all, true)).toContain('over half an hour ago: the next request reads it again.')
  const f = figs(1, 40)
  f.bars.fable = { ...f.bars.all, value: 92, week: 92 }
  const mine = f.sessions.a
  if (mine) mine.usd.fable = 2 // the session used Fable
  const fable = view(rec, f, DEFAULTS, late)
  expect(t.weekLine(fable, true)).toContain('92% on the Fable bar over half an hour ago: the Fable bar is read again with the next plan card.')
})

describe('labels', () => {
  test('tags go, a shell command keeps its command, a block cut short goes to the end', () => {
    expect(t.cleanHead('<bash-input>claude plugin uninstall x</bash-input>')).toBe('! claude plugin uninstall x')
    expect(t.cleanHead('<\\~bash-input>claude plugin uninstall…<\\~/bash-input>')).toBe('! claude plugin uninstall…')
    expect(t.cleanHead('<artifact-view-context artifact="9f83"> {"contex')).toBe('')
    expect(t.cleanHead('<command-message>budget</command-message> hello')).toBe('hello')
    expect(t.cleanHead('<system-reminder>x</system-reminder>\nfix the <b>login</b>   bug')).toBe('fix the login bug')
    expect(t.cleanHead('is 3 < 4 and 5 > 2?')).toBe('is 3 < 4 and 5 > 2?')
  })

  test('a table cell escapes what markdown would read', () => {
    expect(t.escapeMd('a|b *c* _d_ `e` [f] <g> \\')).toBe('a\\|b \\*c\\* \\_d\\_ \\`e\\` \\[f\\] \\<g\\> \\\\')
    expect(t.rankTable([{ label: 'api-server · ls | wc', points: 1, limit: 10, usd: 2, isSelf: false, depth: 0, isOver: false, gone: null }])).toContain(
      '| api-server · ls \\| wc | ●○○○○○○○○○ | 1% of 10% | $2.00 |',
    )
  })

  test('long labels are cut', () => {
    expect(t.cut('x'.repeat(70), 60)).toBe('x'.repeat(59) + '…')
    expect(t.cut('short', 60)).toBe('short')
  })
})

describe('the meter and the figures', () => {
  const under = (points: number, limit: number) => t.bandTail({ label: 'x', points, limit, usd: 0, isSelf: false, depth: 1, isOver: points >= limit, gone: null })

  test('the dots are full or empty, and a figure under one point has two decimals', () => {
    expect(under(0.03, 0.2)).toBe('●●○○○○○○○○ 0.03% / 0.2%')
    expect(under(0.18, 0.2)).toBe('●●●●●●●●●○ 0.18% / 0.2%')
    expect(under(0.3, 10)).toBe('○○○○○○○○○○ 0.3% / 10%')
    expect(under(1.4, 10)).toBe('●○○○○○○○○○ 1.4% / 10%')
  })

  test('a dot is full from half of its tenth', () => {
    expect(t.meter(0, 10)).toBe('○○○○○○○○○○')
    expect(t.meter(0.4, 10)).toBe('○○○○○○○○○○')
    expect(t.meter(0.6, 10)).toBe('●○○○○○○○○○')
    expect(t.meter(1, 10)).toBe('●○○○○○○○○○')
    expect(t.meter(5.6, 10)).toBe('●●●●●●○○○○')
    expect(t.meter(9.4, 10)).toBe('●●●●●●●●●○')
    expect(t.meter(9.6, 10)).toBe('●●●●●●●●●●')
    expect(t.meter(12, 10)).toBe('●●●●●●●●●●')
    // a quota of nothing is reached at once
    expect(t.meter(0, 0)).toBe('●●●●●●●●●●')
  })

  test('a meter is as many characters as it is wide, whatever it is given', () => {
    const drawn = [t.meter(-1, 10), t.meter(Number.NaN, 10), t.meter(3, Number.NaN), t.meter(1e9, 10), t.meter(0.37, 0.4), t.meter(55, 90)]
    for (const m of drawn) expect([...m]).toHaveLength(10)
    for (const m of drawn) expect([...m].every(c => t.METER.includes(c))).toBe(true)
    expect([...t.meter(1.3, 4, 4)]).toHaveLength(4)
  })

  test('figures: one decimal from one point up, two under it, no trailing zero', () => {
    expect([0, 0.004, 0.03, 0.25, 0.3, 0.996, 1, 1.44, 13.4, 12, -0.001].map(t.num)).toEqual(['0', '0', '0.03', '0.25', '0.3', '1', '1', '1.4', '13.4', '12', '0'])
    // a quota typed with two decimals reads as it was typed
    expect(t.fmt(0.25, 'pct')).toBe('0.25%')
  })
})

describe('the row above the prompt', () => {
  test('dry run: over quota, not stopped; enforce: stopped', () => {
    const { v: over } = at(12, 40)
    expect(t.row(over, true)).toBe('session budget ●●●●●●●●●● 12% / 10% · weekly budget ●●●●○○○○○○ 40 / 90% · over quota, not stopped (dry run)')
    expect(t.row(over, false)).toBe('session budget ●●●●●●●●●● 12% / 10% · weekly budget ●●●●○○○○○○ 40 / 90% · stopped')
    const { v: full } = at(1, 91)
    expect(t.row(full, true).endsWith('· week full, not stopped (dry run)')).toBe(true)
    const { v: fine } = at(3, 40)
    expect(t.row(fine, true).endsWith('40 / 90% · dry run')).toBe(true)
    expect(t.row(fine, false).endsWith('40 / 90%')).toBe(true)
  })
})

describe('the default quota', () => {
  test('/budget default parses a share of the week, reset, or nothing', () => {
    expect(parseArgs('default')).toEqual({ kind: 'default', value: 'show' })
    expect(parseArgs('default show')).toEqual({ kind: 'default', value: 'show' })
    expect(parseArgs('default 5%')).toEqual({ kind: 'default', value: 5 })
    expect(parseArgs('DEFAULT 2,5')).toEqual({ kind: 'default', value: 2.5 })
    expect(parseArgs('default reset')).toEqual({ kind: 'default', value: 'reset' })
    for (const bad of ['default 0', 'default 101%', 'default 50$', 'default lots', 'default -5%']) {
      expect(parseArgs(bad).kind).toBe('unknown')
    }
  })

  test('a value no session can use reads as none', () => {
    expect(asDefault({ v: 1, pct: 5 })).toBe(5)
    for (const bad of [null, 5, {}, { pct: 0 }, { pct: -1 }, { pct: 101 }, { pct: '5' }, { pct: Infinity }]) {
      expect(asDefault(bad)).toBeNull()
    }
  })

  test('it replaces block_pct, and the first warning moves to half of it', () => {
    const cfg = withDefault(DEFAULTS, 5)
    expect(cfg.blockPct).toBe(5)
    expect(cfg.warnPct).toBe(2.5)
    expect(withDefault(DEFAULTS, null)).toBe(DEFAULTS)
    const rec = newRec('a', '/work', T0)
    expect(view(rec, figs(2.4, 40), cfg, T0).level).toBe(0)
    expect(view(rec, figs(2.5, 40), cfg, T0).level).toBe(1)
    expect(view(rec, figs(5, 40), cfg, T0).ownOver).toBe(true)
  })

  test('/budget default says where the default comes from', () => {
    expect(t.defaultText(null, DEFAULTS, DEFAULTS, true)).toBe(
      '**The default quota is 10%**, from the block_pct setting: every session on this computer without a quota of its own ' +
        'would stop there in enforce mode, and is first warned at 5%. To change it for every session: `/budget default 5%`.',
    )
    expect(t.defaultText(5, DEFAULTS, withDefault(DEFAULTS, 5), false)).toBe(
      '**The default quota is 5%**, set with `/budget default`: every session on this computer without a quota of its own ' +
        'stops there, and is first warned at 2.5%. It overrides the block_pct setting (10%) until `/budget default reset`.',
    )
  })
})

describe('the line for the sessions left out', () => {
  test('how many, how much, and where to see them all', () => {
    expect(t.restText(3, 6.8, 101.3)).toBe('The 3 other sessions on this computer: 6.8% of the week, $101.30. To list every session: `/budget status all`.')
    expect(t.restText(1, 0.4, 6, t.PLAIN)).toBe('The 1 other session on this computer: 0.4% of the week, $6.00. To list every session: "/budget status all".')
    expect(t.restText(0, 0, 0)).toBe('No other session on this computer used any of the week.')
  })

  test('the sessions under this one are drawn as a tree in their names', () => {
    const r = { label: 'web-app · record the demo', points: 1, limit: 10, usd: 6, isSelf: false, depth: 0, isOver: false, gone: null }
    const table = t.rankTable([{ ...r, isSelf: true, label: 'api-server' }, { ...r, depth: 1 }, { ...r, depth: 2 }, { ...r, depth: 1 }, { ...r, depth: 2 }])
    // the names are the first column, the meters the one after
    expect(table.split('\n')[0]).toBe('| Session | | Used | Cost |')
    expect(table.split('\n').slice(2).map(l => l.split('|')[1])).toEqual([
      ' **This session** · api-server ',
      ' ├── web-app · record the demo ',
      ` │${B}${B} └── web-app · record the demo `,
      ' └── web-app · record the demo ',
      // blanks at a cell's start would be taken for its padding: an unseen mark stands before them
      ` \u200b${B}${B}${B} └── web-app · record the demo `,
    ])
    // listing every session, this one may stand under the one that started it
    expect(t.rankTable([r, { ...r, isSelf: true, label: 'api-server', depth: 1 }]).split('\n')[3]).toContain('| └── **This session** · api-server |')
    // none under another: no tree
    expect(t.rankTable([r])).toContain('| web-app · record the demo |')
    // one the app archived or deleted, after its name
    expect(t.rankTable([{ ...r, gone: 'archived' }, { ...r, depth: 1, gone: 'deleted' }]).split('\n').slice(2)).toEqual([
      '| web-app · record the demo (archived) | ●○○○○○○○○○ | 1% of 10% | $6.00 |',
      '| └── web-app · record the demo (deleted) | ●○○○○○○○○○ | 1% of 10% | $6.00 |',
    ])
  })
})

describe('the tree under a session', () => {
  test('as `tree` draws a folder: a branch before each, the last one closed, a bar under a level that goes on', () => {
    expect(t.treePrefixes([1, 2, 2, 1, 2, 3, 1])).toEqual([
      '├── ',
      '│   ├── ',
      '│   └── ',
      '├── ',
      '│   └── ',
      '│       └── ',
      '└── ',
    ])
  })

  test('under the last session of a level, blanks instead of the bar', () => {
    expect(t.treePrefixes([1, 2, 3])).toEqual(['└── ', '    └── ', '        └── '])
  })

  test('the indentation is made of the blank it is given: one as wide as a digit, in a table', () => {
    expect(t.treePrefixes([1, 2, 1, 2], B)).toEqual(['├── ', `│${B}${B} └── `, '└── ', `${B}${B}${B} └── `])
  })

  test('the root has nothing before it, and one session is the last', () => {
    expect(t.treePrefixes([0, 1])).toEqual(['', '└── '])
    expect(t.treePrefixes([])).toEqual([])
  })
})

describe('the band above the prompt', () => {
  const r = { label: 'web-app · record the demo', points: 1.2, limit: 10, usd: 6, isSelf: false, depth: 1, isOver: false, gone: null }

  test('to the right of a session under this one: its meter against its quota', () => {
    expect(t.bandTail(r)).toBe('●○○○○○○○○○ 1.2% / 10%')
  })

  test('one past its quota says so at the end', () => {
    expect(t.bandTail({ ...r, points: 11, isOver: true })).toBe('●●●●●●●●●● 11% / 10% · over quota')
  })

  test('one the app archived or deleted, kept to hold one under it, says so at the end', () => {
    expect(t.bandTail({ ...r, gone: 'archived' })).toBe('●○○○○○○○○○ 1.2% / 10% · archived')
    expect(t.bandTail({ ...r, points: 11, isOver: true, gone: 'deleted' })).toBe('●●●●●●●●●● 11% / 10% · over quota · deleted')
  })

  test('the line for what the band leaves out', () => {
    expect(t.bandMore(3)).toBe('… 3 more: /budget status')
  })

  test('the names come first, after the tree, and the meters stand in one column', () => {
    const lines = [
      { depth: 1, label: 'Fix the login form', tail: '●○○○○○○○○○ 1.2% / 10%' },
      { depth: 2, label: 'Record the demo', tail: '○○○○○○○○○○ 0.4% / 10%' },
      { depth: 1, label: 'Write the tests', tail: '●●●●●●●●●● 11% / 10% · over quota' },
    ]
    expect(t.bandTree(lines, 85)).toEqual([
      '├── Fix the login form   ●○○○○○○○○○ 1.2% / 10%',
      '│   └── Record the demo  ○○○○○○○○○○ 0.4% / 10%',
      '└── Write the tests      ●●●●●●●●●● 11% / 10% · over quota',
    ])
  })

  test('a long name is cut where the column ends, so the meters stay near the names', () => {
    const long = 'Rewrite the whole billing service from the ground up, twice'
    const [first, second] = t.bandTree(
      [
        { depth: 1, label: long, tail: '●○○○○○○○○○ 1.2% / 10%' },
        { depth: 1, label: 'Short', tail: '○○○○○○○○○○ 0.4% / 10%' },
      ],
      200,
    )
    // 48 cells for the tree and the name; the cut leaves no blank before its mark
    expect(first).toBe('├── Rewrite the whole billing service from the…   ●○○○○○○○○○ 1.2% / 10%')
    expect(second?.indexOf('○○○○○○○○○○')).toBe(first?.indexOf('●○○○○○○○○○'))
    expect(second?.startsWith('└── Short ')).toBe(true)
  })

  test('in a narrow band the names give way to the meters, down to a few characters', () => {
    const lines = [
      { depth: 1, label: 'Fix the login form in the admin pages', tail: '●○○○○○○○○○ 1.2% / 10%' },
      { depth: 1, label: 'Write the tests', tail: '●●●●●●●●●● 11% / 10% · over quota' },
    ]
    // 60 cells: the longest tail takes 33 and the gap 2, so the names get 25
    const fitted = t.bandTree(lines, 60)
    expect(fitted).toEqual([
      '├── Fix the login form i…  ●○○○○○○○○○ 1.2% / 10%',
      '└── Write the tests        ●●●●●●●●●● 11% / 10% · over quota',
    ])
    expect(Math.max(...fitted.map(l => [...l].length))).toBe(60)
    // narrower than the meters need: the names keep 16 cells, and the line is cut at its end by who draws it
    expect(t.bandTree(lines, 30)[0]).toBe('├── Fix the log…  ●○○○○○○○○○ 1.2% / 10%')
    // a surface that gives no width leaves the names whole
    expect(t.bandTree(lines, 0)[0]).toBe('├── Fix the login form in the admin pages  ●○○○○○○○○○ 1.2% / 10%')
    expect(t.bandTree(lines, Number.NaN)[0]).toBe('├── Fix the login form in the admin pages  ●○○○○○○○○○ 1.2% / 10%')
  })

  test('the line for the rest is its text alone, and does not move the column', () => {
    expect(
      t.bandTree(
        [
          { depth: 1, label: 'Short', tail: '○○○○○○○○○○ 0.4% / 10%' },
          { depth: 1, label: t.bandMore(3), tail: '' },
        ],
        85,
      ),
    ).toEqual(['├── Short  ○○○○○○○○○○ 0.4% / 10%', '└── … 3 more: /budget status'])
    expect(t.bandTree([], 85)).toEqual([])
  })
})
