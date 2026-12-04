// The row above the prompt and the ranking pane, on the surfaces that draw them.
import { expect, test } from 'claude-code/testing'

import { other, overQuota, PERSON, PRESENTATION, runStep, SID, world } from './world'

const ROW_TEXT = /budget/

const ROW = {
  plugin: 'session-budget',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isWorking: false, maxRows: 12, bodyColumns: 85, scroll: { offset: 0, bodyRows: 1 }, view: {} },
} as const

const PANE = {
  plugin: 'session-budget',
  component: 'Pane',
  requestId: 'budget',
  props: { title: 'Session budget', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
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
  expect(row?.text).toBe('budget ●●●●●●●●●● 12% / 10% · week ●●●●○○○○○○ 32 / 90% · stopped')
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
  expect((await ui.find({ type: 'Text', text: ROW_TEXT }))?.text).toContain('3% / 2% · week ●●●○○○○○○○ 23 / 90% · over quota, not stopped (dry run)')

  // a value no session can use is ignored
  store.default = { v: 1, pct: 0, at: 0 }
  await w.clock.advance(60_000)
  expect((await ui.find({ type: 'Text', text: ROW_TEXT }))?.text).toContain('3% / 10%')
  await ui.unmount()
})

test('/budget status answers in the chat and opens no pane; /budget pane opens it with the ranking', async ($, on) => {
  const w = world(on, { [`s:${SID}`]: overQuota(3) })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const status = await $.command.run({ command: 'budget', args: 'status', origin: PERSON, presentation: PRESENTATION })
  expect(status.text).toContain('| | Session | Used | Cost |\n|---|---|---|---|\n| ●●●○○○○○○○ | **This session** · work | 3% of 10% | $40.00 |')
  expect(w.opened).toEqual([])
  const pane = await $.command.run({ command: 'budget', args: 'pane', origin: PERSON, presentation: PRESENTATION })
  expect(pane.text).toBe('The pane beside the chat shows what `/budget status` shows, and follows the figures every minute.')
  expect(w.opened).toEqual(['budget'])
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface } as never)
    const mine = await ui.find({ type: 'Text', text: /work/ })
    expect(mine?.text).toContain('3% of 10%')
    expect(mine?.text).toContain('This session · work')
    expect(await ui.find({ type: 'Text', text: /This session: 3% of its 10% quota\./ })).toBeTruthy()
    // the pane draws plain text: no markdown shows through
    expect(await ui.find({ type: 'Text', text: /\*\*|`/ })).toBeFalsy()
    await ui.unmount()
  }
})

test('the pane follows the figures after /budget pane opened it', async ($, on) => {
  const store: Record<string, unknown> = { [`s:${SID}`]: overQuota(3) }
  const w = world(on, store)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'budget', args: 'pane', origin: PERSON, presentation: PRESENTATION })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' } as never)
  expect((await ui.find({ type: 'Text', text: /work/ }))?.text).toContain('3% of 10%')
  store.default = { v: 1, pct: 5, at: 0 } // another session sets the default
  await w.clock.advance(60_000)
  expect((await ui.find({ type: 'Text', text: /work/ }))?.text).toContain('3% of 5%')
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

test('the pane shows the sessions this one started, and the line for the rest, in plain text', async ($, on) => {
  world(on, linked(), {}, () => 500, true, { env: { CLAUDE_CODE_HOST_SESSION_ID: 'local_me-1' } })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'budget', args: 'pane', origin: PERSON, presentation: PRESENTATION })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' } as never)
  expect((await ui.find({ type: 'Text', text: /fix the login form/ }))?.text).toContain('↳ api-server · fix the login form')
  expect(await ui.find({ type: 'Text', text: /draft the guide/ })).toBeFalsy()
  expect((await ui.find({ type: 'Text', text: /other session/ }))?.text).toContain('To list every session: "/budget status all".')
  await ui.unmount()
})

test('a pane opened by /budget pane all keeps every session at the next refresh', async ($, on) => {
  const w = world(on, linked(), {}, () => 500, true, { env: { CLAUDE_CODE_HOST_SESSION_ID: 'local_me-1' } })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'budget', args: 'pane all', origin: PERSON, presentation: PRESENTATION })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' } as never)
  expect(await ui.find({ type: 'Text', text: /draft the guide/ })).toBeTruthy()
  await w.clock.advance(60_000)
  expect(await ui.find({ type: 'Text', text: /draft the guide/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /↳/ })).toBeFalsy()
  // and /budget status, with the pane open, takes it back to this session's own
  await $.command.run({ command: 'budget', args: 'status', origin: PERSON, presentation: PRESENTATION })
  await w.clock.advance(60_000)
  expect(await ui.find({ type: 'Text', text: /draft the guide/ })).toBeFalsy()
  await ui.unmount()
})

