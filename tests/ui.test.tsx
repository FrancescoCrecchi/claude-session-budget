// The band above the prompt, on the surfaces that draw it.
import { expect, test } from 'claude-code/testing'

import { other, overQuota, PERSON, PRESENTATION, runStep, SID, world } from './world'

const ROW_TEXT = /budget/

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
  expect(row?.text).toBe('budget ● ● ● ● ● ● ● ● ● ● 12% / 10% · week ● ● ● ● ○ ○ ○ ○ ○ ○ 32 / 90% · stopped')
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
  expect((await ui.find({ type: 'Text', text: ROW_TEXT }))?.text).toContain('3% / 2% · week ● ● ● ○ ○ ○ ○ ○ ○ ○ 23 / 90% · over quota, not stopped (dry run)')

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
    expect(lines.map(l => l.text.replace(/[●○](?: ?[●○])*/g, '#'))).toEqual([
      'budget # 0.7% / 10% · week # 24 / 90% · dry run',
      '└── api-server · fix the login form  # 1.2% / 10%',
    ])
    // the line under is one row, cut at the band's width if it must; this session's own row wraps, as it did
    expect(lines[1]?.props.wrap).toBe('truncate-end')
    // one face for the whole band; the dots stand apart off the terminal, where they would touch
    expect(lines.every(l => l.props.mono === true)).toBe(true)
    expect(lines[1]?.text.includes('● ○')).toBe(surface === 'desktop')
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
  expect(lines[1]).toMatch(/^└── api-server · fix the login form  [●○ ]{19} [\d.]+% \/ 10%$/)
  // four plain spaces: the band draws these lines in a font of one width
  expect(lines[2]).toMatch(/^    └── web-app · record the demo {4}[●○ ]{19} [\d.]+% \/ 10%$/)
  // the meters start in one column
  expect(lines[2]?.search(/[●○]/)).toBe(lines[1]?.search(/[●○]/))
  await ui.unmount()
})

test('a session over its quota is red, and says so', async ($, on) => {
  const store = linked()
  store['s:sid-kid-0001'] = { ...(store['s:sid-kid-0001'] as object), quota: { unit: 'pct', value: 1 } }
  world(on, store, {}, () => 500, true, ME)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...ROW, surface: 'desktop' } as never)
  const kid = await ui.find({ type: 'Text', text: /fix the login form/ })
  expect(kid?.text).toMatch(/^└── api-server · fix the login form  [●○ ]{19} [\d.]+% \/ 1% · over quota$/)
  expect(kid?.props.color).toBe('red')
  // this session's own row is not
  expect((await ui.find({ type: 'Text', text: /^budget/ }))?.props.color).toBeUndefined()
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
