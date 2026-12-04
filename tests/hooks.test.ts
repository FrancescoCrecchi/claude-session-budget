// The hooks, against the engine's own test host: nothing below the plugin but
// the hooks each test registers, standing for the engine.
import { expect, mock, test } from 'claude-code/testing'

import { other, overQuota, PEER, PERSON, PRESENTATION, runStep, SID, world } from './world'


test('dry run: a session over its quota is never stopped', async ($, on) => {
  const w = world(on, { [`s:${SID}`]: overQuota(12) })
  const session = mock.session(on)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })

  const submitted = await $.prompt.submit({ text: 'go on', origin: PERSON, wait: false })
  expect(submitted.drop).toBeUndefined()
  const tool = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(tool.deny).toBeUndefined()
  const main = await runStep($)
  expect(main?.answer).toBe('hi')
  const sub = await runStep($, 'agent-1')
  expect(sub?.answer).toBe('hi')
  expect(w.aborted).toHaveLength(0)
  expect(w.filled).toHaveLength(0)
  expect(w.next.steps).toBe(2)

  // it says what it would have done, to the person and in its log
  const notices = session.appended().map(r => JSON.stringify(r.message))
  expect(notices.some(n => n.includes('Dry run: it goes on'))).toBe(true)
  expect(notices.every(n => !n.replace(/would (be )?stop/g, '').includes('stop'))).toBe(true)
  expect(w.logs.some(l => l.includes('would-block'))).toBe(true)
})

test('enforce: the prompt is refused and put back, tools are denied, requests are not sent', { options: { mode: 'enforce' } }, async ($, on) => {
  const w = world(on, { [`s:${SID}`]: overQuota(12) })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })

  const submitted = await $.prompt.submit({ text: 'go on', origin: PERSON, wait: false })
  expect(submitted.drop).toContain('This session has used its quota: 12% of 10%. It is stopped.')
  await w.clock.settle()
  expect(w.filled).toEqual(['go on'])

  const tool = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(tool.deny).toContain('has used its quota')

  await runStep($)
  expect(w.aborted).toEqual(['turn-1'])

  const sub = await runStep($, 'agent-1')
  expect(sub?.answer).toContain('not sent')
  // the main step went on to the engine after the abort; the subagent's never did
  expect(w.next.steps).toBe(1)
})

test('enforce: a message from another session enters, and a slash command always goes through', { options: { mode: 'enforce' } }, async ($, on) => {
  const w = world(on, { [`s:${SID}`]: overQuota(12) })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const delivered = await $.prompt.submit({ text: 'from a peer', origin: PEER, wait: false, isMeta: true })
  expect(delivered.drop).toBeUndefined()
  expect(w.submitted).toContain('from a peer')
})

test('enforce: /budget +5% frees the session and resumes it; another session cannot', { options: { mode: 'enforce' } }, async ($, on) => {
  const w = world(on, { [`s:${SID}`]: overQuota(12) })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: 'go on', origin: PERSON, wait: false })

  const refused = await $.command.run({ command: 'budget', args: '+5%', origin: PEER, presentation: PRESENTATION })
  expect(JSON.stringify(refused)).toContain('Only the person')

  const done = await $.command.run({ command: 'budget', args: '+5%', origin: PERSON, presentation: PRESENTATION })
  expect(JSON.stringify(done)).toContain('Done: added 5%')
  expect(done.text).toContain('**This session: 12% of its 15% quota.**')
  await w.clock.advance(300)
  expect(w.submitted.some(t => t.includes('can go on'))).toBe(true)

  const tool = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(tool.deny).toBeUndefined()
})

test('counting: each request adds the session cost it moved, at the bar it read', async ($, on) => {
  let cost = 500
  const w = world(on, {}, {}, () => (cost += 0.25))
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await runStep($)
  await runStep($)
  await w.clock.settle()
  expect(w.logs.some(l => l.includes('reading all=40'))).toBe(true)
  const status = await $.command.run({ command: 'budget', args: 'status', origin: PERSON, presentation: PRESENTATION })
  expect(status.text).toContain('| **This session** · work |')
})

test('the log goes to the plugin data folder, and nowhere else when the engine does not name it', async ($, on) => {
  const w = world(on, { [`s:${SID}`]: overQuota(12) })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'budget', args: '5%', origin: PERSON, presentation: PRESENTATION })
  expect(w.written.length > 0).toBe(true)
  expect(w.written.every(p => p.startsWith('/home/someone/.claude/plugins/data/session-budget/log/'))).toBe(true)
})

test('without the data folder call, a plugin loaded from a folder writes no log', async ($, on) => {
  const w = world(on, { [`s:${SID}`]: overQuota(12) }, {}, () => 500, false)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const out = await $.command.run({ command: 'budget', args: '5%', origin: PERSON, presentation: PRESENTATION })
  expect(out.text).toContain('quota set to 5%')
  expect(w.written).toEqual([])
})

test('/budget default sets, shows and resets the default of every session; another session cannot change it', async ($, on) => {
  const store: Record<string, unknown> = { [`s:${SID}`]: overQuota(3) }
  const w = world(on, store)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })

  const set = await $.command.run({ command: 'budget', args: 'default 5%', origin: PERSON, presentation: PRESENTATION })
  expect(set.text).toContain('Done: the default quota is now 5%')
  expect(set.text).toContain('first warning at 2.5%')
  expect(set.text).toContain('**This session: 3% of its 5% quota.**')
  expect(store.default).toMatchObject({ pct: 5 })
  expect(w.logs.some(l => l.includes("command '/budget default 5%' -> 5%"))).toBe(true)

  // anyone may read it; only the person may change it
  const shown = await $.command.run({ command: 'budget', args: 'default', origin: PEER, presentation: PRESENTATION })
  expect(shown.text).toContain('**The default quota is 5%**, set with `/budget default`')
  expect(shown.text).toContain('overrides the block_pct setting (10%)')
  const refused = await $.command.run({ command: 'budget', args: 'default 50%', origin: PEER, presentation: PRESENTATION })
  expect(refused.text).toContain('Only the person at this session can change the default quota')
  expect(store.default).toMatchObject({ pct: 5 })

  const bad = await $.command.run({ command: 'budget', args: 'default 0', origin: PERSON, presentation: PRESENTATION })
  expect(bad.text).toContain('Not applied')
  const dollars = await $.command.run({ command: 'budget', args: 'default 50$', origin: PERSON, presentation: PRESENTATION })
  expect(dollars.text).toContain('in points of the weekly limit')
  expect(store.default).toMatchObject({ pct: 5 })

  const reset = await $.command.run({ command: 'budget', args: 'default reset', origin: PERSON, presentation: PRESENTATION })
  expect(reset.text).toContain('Done: the default quota is back to the block_pct setting, 10%, with the first warning at 5%.')
  expect('default' in store).toBe(false)
  const after = await $.command.run({ command: 'budget', args: 'default', origin: PERSON, presentation: PRESENTATION })
  expect(after.text).toContain('**The default quota is 10%**, from the block_pct setting')
})

test('a session with a quota of its own keeps it under a new default', async ($, on) => {
  const rec = overQuota(3)
  rec.quota = { unit: 'pct', value: 20 }
  world(on, { [`s:${SID}`]: rec })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const set = await $.command.run({ command: 'budget', args: 'default 5%', origin: PERSON, presentation: PRESENTATION })
  expect(set.text).toContain('This session keeps its own quota, 20%.')
  expect(set.text).toContain('**This session: 3% of its 20% quota.** Set for this session.')
})

test('the ranking labels a session by its folder and first message, without tags', async ($, on) => {
  world(on, {
    [`s:${SID}`]: overQuota(3),
    's:sid-bbbb-0002': other('sid-bbbb-0002', '/home/someone/api-server', '<bash-input>ls | grep *_x_*</bash-input>'),
    's:sid-cccc-0003': other('sid-cccc-0003', '/home/someone/web_app', '<artifact-view-context artifact="9f83"> {"contex'),
  })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const status = await $.command.run({ command: 'budget', args: 'status', origin: PERSON, presentation: PRESENTATION })
  expect(status.text).toContain('| api-server · ! ls \\| grep \\*\\_x\\_\\* |')
  expect(status.text).toContain('| web\\_app |')
  expect(status.text).not.toContain('bash-input')
  expect(status.text).not.toContain('artifact')
})

test('a typed message is stored as a label without its tags', async ($, on) => {
  const store: Record<string, unknown> = {}
  world(on, store)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ text: '<artifact-view-context artifact="1">{}</artifact-view-context>', origin: PERSON, wait: false })
  await $.prompt.submit({ text: '<system-reminder>x</system-reminder>fix the <b>login</b> bug', origin: PERSON, wait: false })
  expect((store[`s:${SID}`] as { head: string }).head).toBe('fix the login bug')
})
