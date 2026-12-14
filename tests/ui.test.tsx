// The band above the prompt, on the surfaces that draw it.
import { expect, test, type Engine } from 'claude-code/testing'

import { newRec } from '../hooks/lib/record'
import { CHAT, DOT, other, overQuota, PERSON, PRESENTATION, runStep, SID, T0, world, type Fail } from './world'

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

const PANE = {
  plugin: 'session-budget',
  component: 'Pane',
  requestId: 'budget',
  props: { title: 'Session budget', isFocused: false, bodyColumns: 90, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
} as const

type Mounted = Awaited<ReturnType<Engine['ui']['mount']>>

/** What the pane draws, line by line. */
async function paneLines(ui: Mounted): Promise<string[]> {
  return (await ui.findAll({ type: 'Text' })).map(l => l.text)
}

async function paneText(ui: Mounted): Promise<string> {
  return (await paneLines(ui)).join('\n')
}

test("the person's /budget status opens the pane, and the reply keeps to this session", async ($, on) => {
  const w = world(on, linked(), {}, () => 500, true, ME)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const r = await $.command.run({ command: 'budget', args: 'status', origin: PERSON, presentation: PRESENTATION })
  expect(w.opened).toEqual(['budget'])
  expect(r.text).toContain('**This session: 0.67% of its 10% quota.**')
  expect(r.text).toContain('are in the **session-budget** pane')
  expect(r.text).not.toContain('| Session |')
  // the pane lists every session this week, the one this session did not start too, with its cost
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface } as never)
    const lines = await paneLines(ui)
    expect(lines[0]).toStartWith('The week: 24% used of the 90% all sessions share')
    // this session's tree first, one line each, the meters and the costs in columns
    expect(lines[2]).toStartWith('This session · work')
    expect(lines[3]).toStartWith('└── api-server · fix the login form')
    expect(lines[4]).toContain('draft the guide')
    const cost = (l: string) => l.indexOf('$')
    expect(cost(lines[3] ?? '')).toBe(cost(lines[2] ?? ''))
    expect(cost(lines[4] ?? '')).toBe(cost(lines[2] ?? ''))
    expect(lines.at(-1)).toContain('Since counting started this week')
    const self = await ui.find({ type: 'Text', text: /^This session · work/ })
    expect(self?.props.bold).toBe(true)
    expect(self?.props.mono).toBe(true)
    await ui.unmount()
  }
})

test('a pane with less room keeps this session in view and says how many more', async ($, on) => {
  const store = linked()
  for (let i = 0; i < 6; i++) store[`s:sid-more-000${i}`] = { ...other(`sid-more-000${i}`, '/home/someone/docs', `task ${i}`, 9), host: `local_more-${i}`, parent: null }
  world(on, store, {}, () => 500, true, ME)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'budget', args: 'status', origin: PERSON, presentation: PRESENTATION })
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, scroll: { offset: 0, bodyRows: 6 } }, surface: 'terminal' } as never)
  const lines = await paneLines(ui)
  expect(lines).toHaveLength(6)
  expect(lines[2]).toStartWith('This session · work')
  expect(lines[5]).toBe('… 6 more sessions: /budget status all')
  await ui.unmount()
})

test("with more than 20 sessions, this session's tree is in the pane, not in the ones past them", async ($, on) => {
  const store = linked()
  for (let i = 0; i < 25; i++) store[`s:sid-big-${String(i).padStart(4, '0')}`] = { ...other(`sid-big-${String(i).padStart(4, '0')}`, '/home/someone/docs', `big ${i}`, 9), host: `local_big-${i}`, parent: null }
  world(on, store, {}, () => 500, true, ME)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'budget', args: 'status', origin: PERSON, presentation: PRESENTATION })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' } as never)
  const lines = await paneLines(ui)
  expect(lines[2]).toStartWith('This session · work')
  expect(lines.some(l => /^\d+ more sessions this week, not listed/.test(l))).toBe(true)
  await ui.unmount()
})

test('/budget status again, and /budget pane, open the same pane', async ($, on) => {
  const w = world(on, { [`s:${SID}`]: overQuota(3) })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  for (const args of ['status', '', 'pane', 'pane all']) {
    const r = await $.command.run({ command: 'budget', args, origin: PERSON, presentation: PRESENTATION })
    expect(r.text).toContain('**session-budget** pane')
  }
  expect(w.opened).toEqual(['budget', 'budget', 'budget', 'budget'])
})

test('where no pane is drawn, /budget status answers whole in the chat', async ($, on) => {
  world(on, { [`s:${SID}`]: overQuota(3) }, {}, () => 500, true, CHAT)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const r = await $.command.run({ command: 'budget', args: 'status', origin: PERSON, presentation: PRESENTATION })
  expect(r.text).toContain('| Session | | Used | Cost |\n|---|---|---|---|\n| **This session** · work | ●●●○○○○○○○ | 3% of 10% | $40.00 |')
  expect(r.text).not.toContain('session-budget** pane')
})

test('/budget status all, or /budget status from the model or another session, answers in the chat and opens no pane', async ($, on) => {
  const w = world(on, { [`s:${SID}`]: overQuota(3) })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const all = await $.command.run({ command: 'budget', args: 'status all', origin: PERSON, presentation: PRESENTATION })
  expect(all.text).toContain('| **This session** · work | ●●●○○○○○○○ | 3% of 10% | $40.00 |')
  for (const origin of [{ kind: 'model' }, { kind: 'peer' }] as const) {
    const r = await $.command.run({ command: 'budget', args: 'status', origin: origin as never, presentation: PRESENTATION })
    expect(r.text).toContain('| **This session** · work |')
  }
  expect(w.opened).toEqual([])
})

test('the pane follows each request and the 60 s refresh', async ($, on) => {
  const store: Record<string, unknown> = { [`s:${SID}`]: overQuota(3) }
  const w = world(on, store)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'budget', args: 'status', origin: PERSON, presentation: PRESENTATION })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' } as never)
  const first = await paneText(ui)
  expect(first).toContain('$40.00')

  await runStep($)
  const second = await paneText(ui)
  expect(second).not.toBe(first)

  // another session's record, written straight into the store: the pane has it within a minute
  store['s:sid-bbbb-0002'] = other('sid-bbbb-0002', '/home/someone/api-server', 'fix the login form', 2)
  await w.clock.advance(60_000)
  expect(await paneText(ui)).toContain('fix the login form')
  await ui.unmount()
})

test("the desktop app's small form of the pane shows this session's row", async ($, on) => {
  world(on, { [`s:${SID}`]: overQuota(12) })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'budget', args: 'status', origin: PERSON, presentation: PRESENTATION })
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, placement: 'widget' }, surface: 'desktop' } as never)
  const row = await ui.find({ type: 'Text', text: ROW_TEXT })
  expect(row?.text).toContain('12% / 10%')
  expect(row?.props.color).toBe('red')
  await ui.unmount()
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

/** The desktop app's data folder, where the app keeps it under HOME (`/home/someone`); a session in the app. */
const APP = '/home/someone/Library/Application Support/Claude'
const APP_ENV = { env: { ...ME.env } }
const FOLDER = `${APP}/claude-code-sessions/account-1/org-1`
const IDX = `${FOLDER}/archived-sessions.idx`

/** The app's folder of sessions: its index of the archived ones, at version `v`, and a mark for each deleted one. */
function appFiles(archived: string[], deleted: string[] = [], v = 1): Record<string, string> {
  const files: Record<string, string> = { [IDX]: JSON.stringify({ v, archived }), [`${FOLDER}/local_me-1.json`]: '{}' }
  for (const id of deleted) files[`${FOLDER}/deleted_${id.slice('local_'.length)}`] = '1796895771648'
  return files
}

const budget = async ($: Engine, args: string) =>
  (await $.command.run({ command: 'budget', args, origin: PERSON, presentation: PRESENTATION })).text ?? ''

test('a session this one started that the app archived leaves the band and /budget status, and comes back once unarchived', async ($, on) => {
  const files = appFiles(['local_kid-1'])
  const w = world(on, linked(), files, () => 500, true, { ...APP_ENV, ...CHAT })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...ROW, surface: 'desktop' } as never)
  const lines = async () => (await ui.findAll({ type: 'Text' })).map(l => l.text)
  expect(await lines()).toHaveLength(1)
  const mine = await budget($, 'status')
  expect(mine).not.toContain('fix the login form')
  // its use is with the other sessions', beside the one no one here started
  expect(mine).toContain('The 2 other sessions on this computer')
  // every session: in its place, marked
  expect(await budget($, 'status all')).toContain('└── api-server · fix the login form (archived) |')
  // the log says how many, never which or where
  expect(w.logs.filter(l => l.includes(' gone '))).toEqual([expect.stringMatching(/ gone archived=1 deleted=0 folders=1$/)])
  // unarchived: back within a minute
  files[IDX] = JSON.stringify({ v: 1, archived: [] })
  await w.clock.advance(60_000)
  expect((await lines())[1]).toMatch(new RegExp(`^└── api-server · fix the login form  ${DOT}{10} [\\d.]+% / 10%$`))
  expect(w.logs.filter(l => l.includes(' gone ')).at(-1)).toMatch(/ gone archived=0 deleted=0 folders=1$/)
  await ui.unmount()
})

test('/budget status reads the marks again at once: a session archived a moment ago is not in it', async ($, on) => {
  const files = appFiles([])
  const w = world(on, linked(), files, () => 500, true, { ...APP_ENV, ...CHAT })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  expect(await budget($, 'status')).toContain('fix the login form')
  await w.clock.advance(1_000)
  files[IDX] = JSON.stringify({ v: 1, archived: ['local_kid-1'] })
  expect(await budget($, 'status')).not.toContain('fix the login form')
})

test("one the app deleted leaves too, whichever of the app's folders marks it; listing every session, it is marked", async ($, on) => {
  const files = { ...appFiles([]), [`${APP}/claude-code-sessions/account-2/org-2/deleted_kid-1`]: '1796895771648' }
  const w = world(on, linked(), files, () => 500, true, APP_ENV)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...ROW, surface: 'desktop' } as never)
  expect(await ui.findAll({ type: 'Text' })).toHaveLength(1)
  expect(await budget($, 'status all')).toContain('└── api-server · fix the login form (deleted) |')
  expect(w.logs.filter(l => l.includes(' gone '))).toEqual([expect.stringMatching(/ gone archived=0 deleted=1 folders=2$/)])
  await ui.unmount()
})

test('an archived session holding one under it that is not stays in the band, marked', async ($, on) => {
  const store = linked()
  store['s:sid-grand-0001'] = { ...other('sid-grand-0001', '/home/someone/web-app', 'record the demo', 1), host: 'local_grand-1', parent: 'local_kid-1' }
  world(on, store, appFiles(['local_kid-1']), () => 500, true, APP_ENV)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...ROW, surface: 'desktop' } as never)
  const lines = (await ui.findAll({ type: 'Text' })).map(l => l.text)
  expect(lines[1]).toMatch(new RegExp(`^└── api-server · fix the login form  ${DOT}{10} [\\d.]+% / 10% · archived$`))
  expect(lines[2]).toMatch(new RegExp(`^    └── web-app · record the demo {4}${DOT}{10} [\\d.]+% / 10%$`))
  await ui.unmount()
})

test('an app that keeps its data elsewhere is not read: nothing is hidden, and the log says no folder was found', async ($, on) => {
  // a second instance of the app, in a folder of its own; the path of the Claude Code it runs is no help
  const elsewhere = '/home/someone/Library/Application Support/Other/Claude (Work)'
  const files = Object.fromEntries(Object.entries(appFiles(['local_kid-1'])).map(([k, v]) => [k.replace(APP, elsewhere), v]))
  const env = { env: { ...ME.env, CLAUDE_CODE_EXECPATH: `${elsewhere}/claude-code/2.1.334/claude.app/Contents/MacOS/claude` } }
  const w = world(on, linked(), files, () => 500, true, env)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...ROW, surface: 'desktop' } as never)
  expect(await ui.findAll({ type: 'Text' })).toHaveLength(2)
  expect(w.logs.filter(l => l.includes(' gone '))).toEqual([expect.stringMatching(/ gone archived=0 deleted=0 folders=0 why=not-found$/)])
  await ui.unmount()
})

test("the log says in a word why it read no folder, or which read failed, and never a path", async ($, on) => {
  const fail: Fail = {}
  // the variable is there, the app's folder is not
  const files: Record<string, string> = {}
  const w = world(on, linked(), files, () => 500, true, { ...APP_ENV, fail })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const gone = () => w.logs.filter(l => l.includes(' gone '))
  expect(gone()).toEqual([expect.stringMatching(/ gone archived=0 deleted=0 folders=0 why=not-found$/)])
  // a folder there that cannot be listed
  Object.assign(files, appFiles(['local_kid-1']))
  fail.list = true
  await w.clock.advance(60_000)
  expect(gone().at(-1)).toMatch(/ gone failed list error$/)
  expect(gone().join('\n')).not.toContain('/')
})

test('marks it cannot read hide nothing, and a read that fails keeps the last ones it read', async ($, on) => {
  const fail: Fail = {}
  // an index of a version this one does not know
  const files = appFiles(['local_kid-1'], [], 2)
  const w = world(on, linked(), files, () => 500, true, { ...APP_ENV, fail })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...ROW, surface: 'desktop' } as never)
  const count = async () => (await ui.findAll({ type: 'Text' })).length
  expect(await count()).toBe(2)
  // the app writes one it reads
  files[IDX] = JSON.stringify({ v: 1, archived: ['local_kid-1'] })
  await w.clock.advance(60_000)
  expect(await count()).toBe(1)
  // an index caught half written: what was read stays
  files[IDX] = '{"v":1,"archived":["local_ki'
  await w.clock.advance(60_000)
  expect(await count()).toBe(1)
  // then its folder cannot be listed: what was read stays
  fail.list = true
  await w.clock.advance(60_000)
  expect(await count()).toBe(1)
  await ui.unmount()
})

test('a session this one started that used nothing this week shows in the band at 0', async ($, on) => {
  const store = linked()
  // a record with no request in it: opened, never sent anything
  const idle = newRec('sid-idle-0001', '/home/someone/web-app', T0 - 3600_000)
  store['s:sid-idle-0001'] = { ...idle, head: 'record the demo', host: 'local_idle-1', parent: 'local_me-1' }
  world(on, store, {}, () => 500, true, ME)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...ROW, surface: 'desktop' } as never)
  const lines = (await ui.findAll({ type: 'Text' })).map(l => l.text)
  expect(lines).toHaveLength(3)
  expect(lines[2]).toMatch(/^└── web-app · record the demo +○{10} 0% \/ 10%$/)
  await ui.unmount()
})

/** The app's record of a session: what its `spawnedFrom` says started it. */
const appRecord = (from: string | null) => JSON.stringify({ title: 'x', cwd: '/work', ...(from ? { spawnedFrom: { sessionId: from, taskId: 't' } } : {}) })

/** The store with a session this one started whose own record names no parent: reopened, say, after it was started. */
function unlinkedKid(): Record<string, unknown> {
  const store = linked()
  store['s:sid-kid-0002'] = { ...other('sid-kid-0002', '/home/someone/web-app', 'record the demo', 1), host: 'local_kid-2', parent: null }
  return store
}

test("a session this one started is in its tree from the app's record of it, though its own record names no parent", async ($, on) => {
  const store = unlinkedKid()
  const files = { ...appFiles([]), [`${FOLDER}/local_kid-2.json`]: appRecord('local_me-1') }
  const w = world(on, store, files, () => 500, true, { ...APP_ENV, ...CHAT })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...ROW, surface: 'desktop' } as never)
  const lines = (await ui.findAll({ type: 'Text' })).map(l => l.text)
  expect(lines).toHaveLength(3)
  expect(lines.join('\n')).toContain('web-app · record the demo')
  // not with the rest any more: only the session no one here started is
  expect(await budget($, 'status')).toContain('The 1 other session on this computer')
  // the link is this session's to know; the other's record is the other's to write
  expect((store['s:sid-kid-0002'] as { parent: unknown }).parent).toBeNull()
  expect(w.logs.filter(l => l.includes(' linked '))).toEqual([expect.stringMatching(/ linked 1 from the app's records$/)])
  await ui.unmount()
})

test("without the app's record of it, a session that names no parent is not in the tree", async ($, on) => {
  world(on, unlinkedKid(), appFiles([]), () => 500, true, { ...APP_ENV, ...CHAT })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...ROW, surface: 'desktop' } as never)
  expect(await ui.findAll({ type: 'Text' })).toHaveLength(2)
  expect(await budget($, 'status')).toContain('The 2 other sessions on this computer')
  await ui.unmount()
})

test("a record caught half written is read again, and links the session at the next pass", async ($, on) => {
  const files = { ...appFiles([]), [`${FOLDER}/local_kid-2.json`]: '{"title":"x","spawnedFrom":{"sessionId":"local_me' }
  const w = world(on, unlinkedKid(), files, () => 500, true, APP_ENV)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...ROW, surface: 'desktop' } as never)
  expect(await ui.findAll({ type: 'Text' })).toHaveLength(2)
  files[`${FOLDER}/local_kid-2.json`] = appRecord('local_me-1')
  await w.clock.advance(60_000)
  expect(await ui.findAll({ type: 'Text' })).toHaveLength(3)
  await ui.unmount()
})

test("a session the app's record says another started records that parent itself", async ($, on) => {
  const store: Record<string, unknown> = {
    's:sid-dad-0001': { ...other('sid-dad-0001', '/home/someone/api-server', 'plan the release', 3), host: 'local_me-1', parent: null },
  }
  const files = { ...appFiles([]), [`${FOLDER}/local_kid-2.json`]: appRecord('local_me-1') }
  const w = world(on, store, files, () => 500, true, { env: { CLAUDE_CODE_HOST_SESSION_ID: 'local_kid-2' } })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  expect(store[`s:${SID}`]).toMatchObject({ host: 'local_kid-2', parent: 'local_me-1' })
  expect(w.logs.join('\n')).toContain('parent local_me-1 (app)')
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
