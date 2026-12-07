// The band above the prompt, on the surfaces that draw it.
import { expect, test } from 'claude-code/testing'

import { DOT, other, overQuota, PERSON, PRESENTATION, runStep, SID, T0, world } from './world'

const ROW_TEXT = /^session budget/

const ROW = {
  plugin: 'session-budget',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isWorking: false, maxRows: 12, bodyColumns: 85, scroll: { offset: 0, bodyRows: 1 }, view: {} },
} as const

test('the row shows the session against its quota and the week against the cap', async ($, on) => {
  world(on, {})
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await runStep($)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...ROW, surface } as never)
    const row = await ui.find({ type: 'Text', text: /budget/ })
    expect(row?.text).toContain('week')
    expect(row?.text).toContain('/ 90%')
    expect(row?.text).toContain('dry run')
    await ui.unmount()
  }
})

test('dry run: the row says the session is over its quota and not stopped', async ($, on) => {
  world(on, { [`s:${SID}`]: overQuota(12) })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...ROW, surface: 'desktop' } as never)
  const row = await ui.find({ type: 'Text', text: ROW_TEXT })
  expect(row?.text.endsWith('· over quota, not stopped (dry run)')).toBe(true)
  await ui.unmount()
})

test('enforce: the row says the session is stopped', { options: { mode: 'enforce' } }, async ($, on) => {
  world(on, { [`s:${SID}`]: overQuota(12) })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...ROW, surface: 'desktop' } as never)
  const row = await ui.find({ type: 'Text', text: ROW_TEXT })
  expect(row?.text).toBe('session budget ●●●●●●●●●● 12% / 10% · weekly budget ●●●●○○○○○○ 32 / 90% · stopped')
  await ui.unmount()
})

test("another session's /budget default reaches this one at the next 60 s refresh", async ($, on) => {
  const store: Record<string, unknown> = { [`s:${SID}`]: overQuota(3) }
  const w = world(on, store)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...ROW, surface: 'desktop' } as never)
  expect((await ui.find({ type: 'Text', text: ROW_TEXT }))?.text).toContain('3% / 10%')

  // written by another session, straight into the store
  store.default = { v: 1, pct: 5, at: 0 }
  await w.clock.advance(59_000)
  expect((await ui.find({ type: 'Text', text: ROW_TEXT }))?.text).toContain('3% / 10%')
  await w.clock.advance(1_000)
  expect((await ui.find({ type: 'Text', text: ROW_TEXT }))?.text).toContain('3% / 5%')

  store.default = { v: 1, pct: 2, at: 0 }
  await w.clock.advance(60_000)
  expect((await ui.find({ type: 'Text', text: ROW_TEXT }))?.text).toContain('3% / 2% · weekly budget ●●●○○○○○○○ 23 / 90% · over quota, not stopped (dry run)')

  // a value no session can use is ignored
  store.default = { v: 1, pct: 0, at: 0 }
  await w.clock.advance(60_000)
  expect((await ui.find({ type: 'Text', text: ROW_TEXT }))?.text).toContain('3% / 10%')
  await ui.unmount()
})

test('/budget status answers in the chat and opens no pane', async ($, on) => {
  const w = world(on, { [`s:${SID}`]: overQuota(3) })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const status = await $.command.run({ command: 'budget', args: 'status', origin: PERSON, presentation: PRESENTATION })
  expect(status.text).toContain('| Session | | Used | Cost |\n|---|---|---|---|\n| **This session** · work | ●●●○○○○○○○ | 3% of 10% | $40.00 |')
  expect(w.opened).toEqual([])
})

test('/budget pane says the pane is gone, and where the sessions are now', async ($, on) => {
  const w = world(on, { [`s:${SID}`]: overQuota(3) })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  for (const args of ['pane', 'pane all']) {
    const r = await $.command.run({ command: 'budget', args, origin: PERSON, presentation: PRESENTATION })
    expect(r.text).toContain('Not applied: there is no pane any more. The band above the prompt shows this session and the ones it started')
  }
  expect(w.opened).toEqual([])
})

/** This session, one it started, and one of its own. */
function linked(): Record<string, unknown> {
  return {
    [`s:${SID}`]: { ...overQuota(2), host: 'local_me-1', parent: null },
    's:sid-kid-0001': { ...other('sid-kid-0001', '/home/someone/api-server', 'fix the login form', 3), host: 'local_kid-1', parent: 'local_me-1' },
    's:sid-solo-0001': { ...other('sid-solo-0001', '/home/someone/docs', 'draft the guide', 4), host: 'local_solo-1', parent: null },
  }
}

const ME = { env: { CLAUDE_CODE_HOST_SESSION_ID: 'local_me-1' } }

test('the band shows the sessions this one started under its row, and no other', async ($, on) => {
  world(on, linked(), {}, () => 500, true, ME)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...ROW, surface } as never)
    // the surface draws the tree it was given: a refused one rejects here
    expect(await ui.drawn()).toMatchObject({ type: 'Box' })
    const lines = await ui.findAll({ type: 'Text' })
    expect(lines.map(l => l.text.replace(new RegExp(`${DOT}+`, 'g'), '#'))).toEqual([
      'session budget # 0.67% / 10% · weekly budget # 24 / 90% · dry run',
      '└── api-server · fix the login form  # 1.2% / 10%',
    ])
    // the line under is one row, cut at the band's width if it must; this session's own row wraps, as it did
    expect(lines[1]?.props.wrap).toBe('truncate-end')
    // one face for the whole band
    expect(lines.every(l => l.props.mono === true)).toBe(true)
    expect(lines[0]?.props.wrap).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /draft the guide/ })).toBeFalsy()
    await ui.unmount()
  }
})

test('a session started from one this session started shows one level further in', async ($, on) => {
  const store = linked()
  store['s:sid-grand-0001'] = { ...other('sid-grand-0001', '/home/someone/web-app', 'record the demo', 1), host: 'local_grand-1', parent: 'local_kid-1' }
  world(on, store, {}, () => 500, true, ME)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...ROW, surface: 'desktop' } as never)
  const lines = (await ui.findAll({ type: 'Text' })).map(l => l.text)
  expect(lines[1]).toMatch(new RegExp(`^└── api-server · fix the login form  ${DOT}{10} [\\d.]+% / 10%$`))
  // four plain spaces: the band draws these lines in a font of one width
  expect(lines[2]).toMatch(new RegExp(`^    └── web-app · record the demo {4}${DOT}{10} [\\d.]+% / 10%$`))
  // the meters start in one column
  expect(lines[2]?.search(new RegExp(DOT))).toBe(lines[1]?.search(new RegExp(DOT)))
  await ui.unmount()
})

test('a session over its quota is red, and says so', async ($, on) => {
  const store = linked()
  store['s:sid-kid-0001'] = { ...(store['s:sid-kid-0001'] as object), quota: { unit: 'pct', value: 1 } }
  world(on, store, {}, () => 500, true, ME)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...ROW, surface: 'desktop' } as never)
  const kid = await ui.find({ type: 'Text', text: /fix the login form/ })
  expect(kid?.text).toMatch(new RegExp(`^└── api-server · fix the login form  ${DOT}{10} [\\d.]+% / 1% · over quota$`))
  expect(kid?.props.color).toBe('red')
  // this session's own row is not
  expect((await ui.find({ type: 'Text', text: /^session budget/ }))?.props.color).toBeUndefined()
  await ui.unmount()
})

test("a session reset to the default in a later record shows against the default, not its earlier record's quota", async ($, on) => {
  const store = linked()
  // the earlier record of the session this one started: a quota of 1%, used three times over
  store['s:sid-kid-0001'] = { ...(store['s:sid-kid-0001'] as object), quota: { unit: 'pct', value: 1 } }
  // its new record took the quota over, then the person typed /budget reset there
  store['s:sid-kid-0002'] = {
    ...other('sid-kid-0002', '/home/someone/api-server', 'go on', 1),
    host: 'local_kid-1',
    parent: 'local_me-1',
    joined: true,
    updatedAt: T0 - 60_000,
  }
  world(on, store, {}, () => 500, true, ME)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...ROW, surface: 'desktop' } as never)
  const kid = await ui.find({ type: 'Text', text: /fix the login form/ })
  expect(kid?.text).toMatch(new RegExp(`^└── api-server · fix the login form  ${DOT}{10} [\\d.]+% / 10%$`))
  expect(kid?.props.color).toBeUndefined()
  await ui.unmount()
})

test('the band shows as many as it has room for, then how many more', async ($, on) => {
  const store: Record<string, unknown> = { [`s:${SID}`]: { ...overQuota(2), host: 'local_me-1', parent: null } }
  for (let i = 1; i <= 8; i++) {
    const sid = `sid-kid-000${i}`
    store[`s:${sid}`] = { ...other(sid, '/home/someone/api-server', `task ${i}`, 1), host: `local_kid-${i}`, parent: 'local_me-1' }
  }
  world(on, store, {}, () => 500, true, ME)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  // room for six lines under the row at most
  let ui = await $.ui.mount({ ...ROW, surface: 'desktop' } as never)
  let lines = (await ui.findAll({ type: 'Text' })).map(l => l.text)
  expect(lines).toHaveLength(7)
  expect(lines.filter(l => l.startsWith('├── '))).toHaveLength(5)
  // the line for the rest closes the tree
  expect(lines[6]).toBe('└── … 3 more: /budget status')
  await ui.unmount()
  // and fewer where the band has fewer rows
  ui = await $.ui.mount({ ...ROW, props: { ...ROW.props, maxRows: 3 }, surface: 'desktop' } as never)
  lines = (await ui.findAll({ type: 'Text' })).map(l => l.text)
  expect(lines).toHaveLength(3)
  expect(lines[1]?.startsWith('├── ')).toBe(true)
  expect(lines[2]).toBe('└── … 7 more: /budget status')
  await ui.unmount()
})

test('the band follows the sessions this one starts, at the next 60 s refresh', async ($, on) => {
  const store: Record<string, unknown> = { [`s:${SID}`]: { ...overQuota(2), host: 'local_me-1', parent: null } }
  const w = world(on, store, {}, () => 500, true, ME)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...ROW, surface: 'desktop' } as never)
  expect(await ui.findAll({ type: 'Text' })).toHaveLength(1)
  // a session it started counts its first requests
  store['s:sid-kid-0001'] = { ...other('sid-kid-0001', '/home/someone/api-server', 'fix the login form', 3), host: 'local_kid-1', parent: 'local_me-1' }
  await w.clock.advance(60_000)
  expect((await ui.find({ type: 'Text', text: /fix the login form/ }))?.text).toMatch(/^└── /)
  await ui.unmount()
})

test('/budget status all lists every session; the band keeps this one with its own', async ($, on) => {
  world(on, linked(), {}, () => 500, true, ME)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const all = await $.command.run({ command: 'budget', args: 'status all', origin: PERSON, presentation: PRESENTATION })
  expect(all.text).toContain('| docs · draft the guide |')
  // every session, the one this session started still under it
  expect(all.text).toContain('| **This session** · work |')
  expect(all.text).toContain('| └── api-server · fix the login form |')
  const ui = await $.ui.mount({ ...ROW, surface: 'desktop' } as never)
  expect(await ui.find({ type: 'Text', text: /draft the guide/ })).toBeFalsy()
  expect(await ui.find({ type: 'Text', text: /fix the login form/ })).toBeTruthy()
  await ui.unmount()
})

test("enforce: a quota under a point fills at each request and stops the session, the week's bar not moving", { options: { mode: 'enforce' } }, async ($, on) => {
  // another session shared four points at $12.50 each: the week has a rate, so this session's cost counts before the bar moves
  let cost = 0
  const w = world(on, { 's:sid-bbbb-0002': other('sid-bbbb-0002', '/home/someone/api-server', 'fix the login form', 4) }, {}, () => cost)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'budget', args: '0.2%', origin: PERSON, presentation: PRESENTATION })
  const ui = await $.ui.mount({ ...ROW, surface: 'desktop' } as never)
  const row = async () => (await ui.find({ type: 'Text', text: ROW_TEXT }))?.text ?? ''
  // each request costs $0.30, 0.024 points, every other one a subagent's; the 60 s timer never runs in between
  const drawn: string[] = []
  for (let i = 0; i < 9; i++) {
    cost += 0.3
    expect((await runStep($, i % 2 ? 'agent-1' : undefined))?.answer).toBe('hi')
    drawn.push((await row()).split(' · ')[0] ?? '')
  }
  expect(drawn).toEqual([
    'session budget ●○○○○○○○○○ 0.02% / 0.2%',
    'session budget ●●○○○○○○○○ 0.05% / 0.2%',
    'session budget ●●●●○○○○○○ 0.07% / 0.2%',
    'session budget ●●●●●○○○○○ 0.1% / 0.2%',
    'session budget ●●●●●●○○○○ 0.12% / 0.2%',
    'session budget ●●●●●●●○○○ 0.14% / 0.2%',
    'session budget ●●●●●●●●○○ 0.17% / 0.2%',
    'session budget ●●●●●●●●●● 0.19% / 0.2%',
    'session budget ●●●●●●●●●● 0.22% / 0.2%',
  ])
  expect((await row()).endsWith(' · stopped')).toBe(true)
  // one reading, at 40: the bar stayed there, and the log says the fractions too
  expect(w.logs.filter(l => l.includes(' reading all='))).toHaveLength(1)
  expect(w.logs.filter(l => / (warn|block) /.test(l)).map(l => l.replace(/^.* (warn|block) /, '$1 '))).toEqual([
    'warn 0.12/0.2pct',
    'warn 0.19/0.2pct',
    'block 0.22/0.2pct',
  ])
  await ui.unmount()
})
