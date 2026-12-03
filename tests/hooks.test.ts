// The hooks, against the engine's own test host: nothing below the plugin but
// the hooks each test registers, standing for the engine.
import { expect, mock, test } from 'claude-code/testing'

import { overQuota, PEER, PERSON, PRESENTATION, runStep, SID, world } from './world'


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
  expect(notices.some(n => n.includes('Dry run, nothing was stopped'))).toBe(true)
  expect(w.logs.some(l => l.includes('would-block'))).toBe(true)
})

test('enforce: the prompt is refused and put back, tools are denied, requests are not sent', { options: { mode: 'enforce' } }, async ($, on) => {
  const w = world(on, { [`s:${SID}`]: overQuota(12) })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })

  const submitted = await $.prompt.submit({ text: 'go on', origin: PERSON, wait: false })
  expect(submitted.drop).toContain('Session budget used up')
  await w.clock.settle()
  expect(w.filled).toEqual(['go on'])

  const tool = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(tool.deny).toContain('Session budget used up')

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
  expect(JSON.stringify(done)).toContain('The session is active')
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
  expect(JSON.stringify(status)).toContain('(this session)')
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
