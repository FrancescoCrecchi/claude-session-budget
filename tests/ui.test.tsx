// The row above the prompt and the ranking pane, on the surfaces that draw them.
import { expect, test } from 'claude-code/testing'

import { overQuota, PERSON, PRESENTATION, runStep, SID, world } from './world'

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

test('the row says when the session is over its quota', async ($, on) => {
  world(on, { [`s:${SID}`]: overQuota(12) })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...ROW, surface: 'desktop' } as never)
  const row = await ui.find({ type: 'Text', text: /budget/ })
  expect(row?.text).toContain('stopped')
  await ui.unmount()
})

test('/budget status fills the pane with the ranking', async ($, on) => {
  world(on, { [`s:${SID}`]: overQuota(3) })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const status = await $.command.run({ command: 'budget', args: 'status', origin: PERSON, presentation: PRESENTATION })
  expect(JSON.stringify(status)).toContain("This week's sessions")
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface } as never)
    const mine = await ui.find({ type: 'Text', text: /work/ })
    expect(mine?.text).toContain('3/10%')
    await ui.unmount()
  }
})
