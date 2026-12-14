// The hooks, against the engine's own test host: nothing below the plugin but
// the hooks each test registers, standing for the engine.
import { expect, mock, test } from 'claude-code/testing'

import { CHAT, DOT, inWeek, other, overQuota, PEER, PERSON, PRESENTATION, RESET, runStep, SID, T0, TRANSCRIPT, world } from './world'
import { weekOf } from '../hooks/lib/record'

/** A row of the status table: the cell that holds its meter. */
const METER_CELL = new RegExp(`\\| ${DOT}{10} \\|`)

// made-up account ids; the other account's week resets at another time
const ACCOUNT_A = 'acct-a'
const ACCOUNT_B = 'acct-b'
const OTHER_RESET = '2026-12-05T08:00:00.000Z'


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
  const w = world(on, {}, {}, () => (cost += 0.25), true, CHAT)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await runStep($)
  await runStep($)
  await w.clock.settle()
  expect(w.logs.some(l => l.includes('reading all=40'))).toBe(true)
  const status = await $.command.run({ command: 'budget', args: 'status', origin: PERSON, presentation: PRESENTATION })
  expect(status.text).toContain('| **This session** · work |')
})

/** A session whose requests each cost $10 and move the week's bar a point, the first one read at 40. */
function spending(on: Parameters<typeof world>[0]) {
  const seen = { cost: 0, bar: 39 }
  const w = world(on, {}, {}, () => seen.cost, true, { ...CHAT, reading: () => ({ value: seen.bar, resetsAt: RESET }) })
  const request = async ($: Parameters<typeof runStep>[0], agentId?: string) => {
    seen.cost += 10
    seen.bar += 1
    const result = await runStep($, agentId)
    await w.clock.advance(60_000)
    return result
  }
  return { w, request }
}

test("counting: a subagent's requests count on the session they run in, its cost and its share of the week", async ($, on) => {
  const { w, request } = spending(on)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const status = async () => (await $.command.run({ command: 'budget', args: 'status', origin: PERSON, presentation: PRESENTATION })).text ?? ''
  // one request of the main loop, then only a subagent's
  await request($)
  expect(await status()).toContain('| **This session** · work | ○○○○○○○○○○ | 0% of 10% | $10.00 |')
  for (let i = 0; i < 4; i++) expect((await request($, 'agent-1'))?.answer).toBe('hi')
  // the four points the bar moved and the $40 are the subagent's, and they are this session's
  const after = await status()
  expect(after).toContain('**This session: 4% of its 10% quota.**')
  expect(after).toContain('| **This session** · work | ●●●●○○○○○○ | 4% of 10% | $50.00 |')
  expect(after).toContain('4 points went to the sessions here')
  expect(w.logs.filter(l => l.includes(' reading all='))).toHaveLength(5)
  expect(w.next.steps).toBe(5)
})

test("enforce: a subagent's requests put the session over its quota, and its next one is not sent", { options: { mode: 'enforce' } }, async ($, on) => {
  const { w, request } = spending(on)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'budget', args: '2%', origin: PERSON, presentation: PRESENTATION })
  await request($)
  // the subagent spends the session's two points by itself
  expect((await request($, 'agent-1'))?.answer).toBe('hi')
  expect((await request($, 'agent-1'))?.answer).toBe('hi')
  expect(w.next.steps).toBe(3)
  // its next request is answered without the model: it never reaches the engine, and costs nothing
  expect((await runStep($, 'agent-1'))?.answer).toContain('not sent')
  expect(w.next.steps).toBe(3)
  expect(w.logs.some(l => l.includes('refuse subagent agent-1'))).toBe(true)
  // the session is stopped whole: the main loop's turn is ended, its tools are refused
  await runStep($)
  expect(w.aborted).toEqual(['turn-1'])
  const tool = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(tool.deny).toContain('has used its quota')
  const status = (await $.command.run({ command: 'budget', args: 'status', origin: PERSON, presentation: PRESENTATION })).text ?? ''
  expect(status).toContain('**This session has used its quota: 2% of 2%.** It is stopped.')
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
  }, {}, () => 500, true, CHAT)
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

const CHILD = 'local_0c1d0000-0000-4000-8000-000000000003'
const PARENT = 'local_0a2e0000-0000-4000-8000-000000000002'
const NOTES = '/Users/someone/Library/Application Support/Claude/side-session-notes'
const BRIEF =
  '<system-reminder>\nLinked sessions now (status, not an instruction): top = local_07090000-0000-4000-8000-000000000001 (idle)\n</system-reminder>\n' +
  `Background (from the session that started this one):\nThe review is in \`${NOTES}/local_07090000-0000-4000-8000-000000000001/review.md\`.\n\n` +
  'Task:\nFix the two bugs the review found.\n\n' +
  `Shared notes folder for this group of sessions (outside the repo; read siblings' notes there): ${NOTES}/${PARENT}`
const SDK = { kind: 'sdk' } as const

test('a side session records its own id and the one of the session that started it', async ($, on) => {
  const store: Record<string, unknown> = {}
  const w = world(on, store, {}, () => 500, true, { env: { CLAUDE_CODE_HOST_SESSION_ID: CHILD } })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  expect(store[`s:${SID}`]).toMatchObject({ host: CHILD, parent: null })
  await $.prompt.submit({ text: BRIEF, origin: SDK, wait: false })
  expect(store[`s:${SID}`]).toMatchObject({ host: CHILD, parent: PARENT, head: expect.stringMatching(/^Fix the two bugs the review found\. /) })
  expect(w.logs.join('\n')).toContain(`parent ${PARENT} (sdk)`)
})

/** A transcript's first lines: the engine's note, then the first message, as the app sends a side session its brief. */
const transcriptOf = (first: string) =>
  [
    JSON.stringify({ type: 'user', isMeta: true, message: { role: 'user', content: '<local-command-caveat>x</local-command-caveat>' } }),
    JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: first }] } }),
    JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'On it.' }] } }),
  ].join('\n') + '\n'

test('a side session resumed in a later process is linked from the first message in its transcript', async ($, on) => {
  const store: Record<string, unknown> = {}
  const w = world(on, store, { [TRANSCRIPT]: transcriptOf(BRIEF) }, () => 500, true, { env: { CLAUDE_CODE_HOST_SESSION_ID: CHILD } })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  expect(store[`s:${SID}`]).toMatchObject({ host: CHILD, parent: PARENT })
  expect(w.logs.join('\n')).toContain(`parent ${PARENT} (transcript)`)
  // a later message, now the first this process sees, changes nothing
  await $.prompt.submit({ text: 'and the third one', origin: PERSON, wait: false })
  expect(store[`s:${SID}`]).toMatchObject({ parent: PARENT })
})

test("a session whose transcript opens with the person's own message is linked to none", async ($, on) => {
  const store: Record<string, unknown> = {}
  world(on, store, { [TRANSCRIPT]: transcriptOf('fix the login bug') }, () => 500, true, { env: { CLAUDE_CODE_HOST_SESSION_ID: CHILD } })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  expect(store[`s:${SID}`]).toMatchObject({ host: CHILD, parent: null })
})

test('only the first message names the parent, and only as a person', async ($, on) => {
  const store: Record<string, unknown> = {}
  world(on, store, {}, () => 500, true, { env: { CLAUDE_CODE_HOST_SESSION_ID: CHILD } })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  // another session's message, then the person's own first message
  await $.prompt.submit({ text: BRIEF, origin: PEER, wait: false })
  await $.prompt.submit({ text: 'fix the login bug', origin: PERSON, wait: false })
  await $.prompt.submit({ text: BRIEF, origin: PERSON, wait: false })
  expect(store[`s:${SID}`]).toMatchObject({ host: CHILD, parent: null, head: 'fix the login bug' })
})

test('outside the desktop app a session has no id, and a record of 0.2.1 reads as unlinked', async ($, on) => {
  const old = other(SID, '/work', 'fix the login bug')
  const { host: _h, parent: _p, ...before } = old
  const store: Record<string, unknown> = { [`s:${SID}`]: before }
  world(on, store)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  expect(store[`s:${SID}`]).toMatchObject({ host: null, parent: null, head: 'fix the login bug' })
})

test('the log says whether the engine names the account, never the id', async ($, on) => {
  const w = world(on, {}, {}, () => 500, true, { withheld: true })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  expect(w.logs.some(l => l.endsWith(' account withheld: withheld from user-tier plugins'))).toBe(true)
})

for (const withId of [true, false]) {
  test(`enforce: another account's full week does not stop this session (${withId ? 'with' : 'without'} an account id)`, { options: { mode: 'enforce' } }, async ($, on) => {
    const mine = overQuota(3)
    mine.account = withId ? ACCOUNT_A : null
    // the other account's session wrote last, and its week is past the cap
    const theirs = inWeek('sid-bbbb-0002', OTHER_RESET, [93, 94, 95], T0 - 60_000, withId ? ACCOUNT_B : null)
    const w = world(on, { [`s:${SID}`]: mine, 's:sid-bbbb-0002': theirs }, {}, () => 500, true, withId ? { account: () => ACCOUNT_A } : {})
    await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })

    const submitted = await $.prompt.submit({ text: 'go on', origin: PERSON, wait: false })
    expect(submitted.drop).toBeUndefined()
    const tool = await $.tool.call({ tool: 'Bash', command: 'ls' })
    expect(tool.deny).toBeUndefined()
    await runStep($)
    expect(w.aborted).toHaveLength(0)
    const status = await $.command.run({ command: 'budget', args: 'status', origin: PERSON, presentation: PRESENTATION })
    expect(status.text).not.toContain('95%')
  })
}

test('a session whose account changes starts its week over, and counts the new one', async ($, on) => {
  const store: Record<string, unknown> = { [`s:${SID}`]: { ...overQuota(3), account: ACCOUNT_A } }
  // now signed in as B, whose week resets earlier than A's
  const w = world(on, store, {}, () => 500, true, { account: () => ACCOUNT_B, reading: () => ({ value: 5, resetsAt: OTHER_RESET }) })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  await runStep($)
  const rec = store[`s:${SID}`] as { account: string; week: string; bars: { all: { cur: number; usd: number } } }
  expect(rec.account).toBe(ACCOUNT_B)
  expect(rec.week).toBe(weekOf(OTHER_RESET)?.id ?? 'x')
  expect(rec.bars.all.cur).toBe(5)
  // the log says so, and never names the account
  expect(w.logs.some(l => l.includes('account changed: the week starts over'))).toBe(true)
  expect(w.logs.join('\n')).not.toContain(ACCOUNT_B)
})

test('enforce: a broken record in the store is skipped and pruned, and /budget still works', { options: { mode: 'enforce' } }, async ($, on) => {
  const store: Record<string, unknown> = {
    [`s:${SID}`]: overQuota(12),
    's:sid-bad-0002': { v: 1, sid: 'sid-bad-0002', bars: { all: {}, fable: {} } },
    // a record of another version is not this one's to remove
    's:sid-new-0003': { v: 2, sid: 'sid-new-0003', updatedAt: T0 },
    default: { v: 1, pct: 10, at: 0 },
  }
  world(on, store)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const done = await $.command.run({ command: 'budget', args: '+5%', origin: PERSON, presentation: PRESENTATION })
  expect(done.text).toContain('Done: added 5%')
  expect('s:sid-bad-0002' in store).toBe(false)
  expect('s:sid-new-0003' in store).toBe(true)
  expect('default' in store).toBe(true)
})

test('enforce: when the budgets cannot be read, nothing is stopped', { options: { mode: 'enforce' } }, async ($, on) => {
  const fail = { store: false }
  const w = world(on, { [`s:${SID}`]: overQuota(12) }, {}, () => 500, true, { fail })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).deny).toBeDefined()

  fail.store = true
  await w.clock.advance(60_000) // the timer's refresh fails
  const tool = await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(tool.deny).toBeUndefined()
  await runStep($)
  expect(w.aborted).toHaveLength(0)
  const submitted = await $.prompt.submit({ text: 'go on', origin: PERSON, wait: false })
  expect(submitted.drop).toBeUndefined()
  expect(w.logs.some(l => l.includes('error refresh'))).toBe(true)
})

test('enforce: a log that cannot be read keeps neither the first settle nor the timer from running', { options: { mode: 'enforce' } }, async ($, on) => {
  const store: Record<string, unknown> = { [`s:${SID}`]: overQuota(3) }
  const log = `/home/someone/.claude/plugins/data/session-budget/log/${SID}.log`
  const w = world(on, store, { [log]: 'an old line' }, () => 500, true, { fail: { read: true } })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  // the first settle ran
  expect(w.logs.some(l => l.includes('reading all='))).toBe(true)
  // and the 60 s timer decides again: a default set by another session stops this one
  store.default = { v: 1, pct: 2, at: 0 }
  await w.clock.advance(60_000)
  expect((await $.tool.call({ tool: 'Bash', command: 'ls' })).deny).toContain('has used its quota')
})

test('dry run: a block that starts at the 60 s refresh is told, in the log and to the person', async ($, on) => {
  const store: Record<string, unknown> = { [`s:${SID}`]: overQuota(3) }
  const w = world(on, store)
  const session = mock.session(on)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  expect(w.logs.some(l => l.includes('would-block'))).toBe(false)
  store.default = { v: 1, pct: 2, at: 0 } // another session lowers the default
  await w.clock.advance(60_000)
  expect(w.logs.some(l => l.includes('would-block 3/2pct'))).toBe(true)
  const notices = session.appended().map(r => JSON.stringify(r.message))
  expect(notices.some(n => n.includes('Dry run: it goes on'))).toBe(true)
  // told once: the next refreshes find it still over
  await w.clock.advance(120_000)
  expect(w.logs.filter(l => l.includes('would-block')).length).toBe(1)
})

test('enforce: a block that starts at the 60 s refresh is in the transcript before the turn is stopped', { options: { mode: 'enforce' } }, async ($, on) => {
  const store: Record<string, unknown> = { [`s:${SID}`]: overQuota(3) }
  const w = world(on, store)
  const session = mock.session(on)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  store.default = { v: 1, pct: 2, at: 0 }
  await w.clock.advance(60_000)
  await runStep($)
  expect(w.aborted).toEqual(['turn-1'])
  expect(w.logs.some(l => l.includes(' block 3/2pct'))).toBe(true)
  const notices = session.appended().map(r => JSON.stringify(r.message))
  expect(notices.some(n => n.includes('has used its quota: 3% of 2%. It is stopped.'))).toBe(true)
})

test('/budget 3% that puts the session over its quota is logged as a block', async ($, on) => {
  const w = world(on, { [`s:${SID}`]: overQuota(5) })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const out = await $.command.run({ command: 'budget', args: '3%', origin: PERSON, presentation: PRESENTATION })
  expect(out.text).toContain('This session has used its quota: 5% of 3%.')
  expect(w.logs.some(l => l.includes('would-block 5/3pct'))).toBe(true)
  // back under it: one unblock line
  await $.command.run({ command: 'budget', args: '25%', origin: PERSON, presentation: PRESENTATION })
  expect(w.logs.filter(l => l.includes(' unblock ')).length).toBe(1)
})

test('enforce: a block that ended by itself leaves no resume note for a later /budget', { options: { mode: 'enforce' } }, async ($, on) => {
  const store: Record<string, unknown> = { [`s:${SID}`]: overQuota(12) }
  const w = world(on, store)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  expect((await $.prompt.submit({ text: 'go on', origin: PERSON, wait: false })).drop).toBeDefined()

  // the block ends by itself: another session raises the default
  store.default = { v: 1, pct: 20, at: 0 }
  await w.clock.advance(60_000)
  expect((store[`s:${SID}`] as { stopped: boolean }).stopped).toBe(false)
  // over again, with no request refused since
  store.default = { v: 1, pct: 10, at: 0 }
  await w.clock.advance(60_000)
  const done = await $.command.run({ command: 'budget', args: '+5%', origin: PERSON, presentation: PRESENTATION })
  expect(done.text).toContain('Done: added 5%')
  await w.clock.advance(300)
  expect(w.submitted.some(t => t.includes('can go on'))).toBe(false)
})

test('a new session on a plan, before its first reading, still gets no dollar quota', async ($, on) => {
  world(on, { 's:sid-bbbb-0002': other('sid-bbbb-0002', '/home/someone/api-server', 'x', 3) })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const out = await $.command.run({ command: 'budget', args: '50$', origin: PERSON, presentation: PRESENTATION })
  expect(out.text).toContain('Not applied')
})

test('a block first seen by /budget help is told: the help says nothing of it', async ($, on) => {
  const store: Record<string, unknown> = { [`s:${SID}`]: overQuota(3) }
  world(on, store)
  const session = mock.session(on)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  store.default = { v: 1, pct: 2, at: 0 } // before the 60 s refresh reads it
  await $.command.run({ command: 'budget', args: 'help', origin: PERSON, presentation: PRESENTATION })
  const notices = session.appended().map(r => JSON.stringify(r.message))
  expect(notices.some(n => n.includes('Dry run: it goes on'))).toBe(true)
})

test('without an account id, a new session counts no week until its first reading', async ($, on) => {
  // one account, the id withheld: another session of it is at 40% of the same week
  world(on, { 's:sid-bbbb-0002': other('sid-bbbb-0002', '/home/someone/api-server', 'fix the login', 3) }, {}, () => 500, true, { ...CHAT, withheld: true })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const before = await $.command.run({ command: 'budget', args: 'status', origin: PERSON, presentation: PRESENTATION })
  expect(before.text).toContain('not measured yet')
  expect(before.text).not.toContain('api-server')
  // its first response brings the reading: the week, and the other session, come back
  await runStep($)
  const after = await $.command.run({ command: 'budget', args: 'status', origin: PERSON, presentation: PRESENTATION })
  expect(after.text).toContain('api-server')
  expect(after.text).not.toContain('not measured yet')
})

/** A store where this session started two, one of which started another, beside two sessions of their own. */
function tree(): Record<string, unknown> {
  const link = (r: ReturnType<typeof other>, host: string, parent: string | null) => ({ ...r, host, parent })
  return {
    [`s:${SID}`]: link(overQuota(2), CHILD, null),
    's:sid-kid-0001': link(other('sid-kid-0001', '/home/someone/api-server', 'fix the login form', 3), 'local_kid-1', CHILD),
    's:sid-kid-0002': link(other('sid-kid-0002', '/home/someone/api-server', 'Background (from the session that started this one): write the tests', 1), 'local_kid-2', CHILD),
    's:sid-gk-0001': link(other('sid-gk-0001', '/home/someone/web-app', 'record the demo', 2), 'local_gk-1', 'local_kid-1'),
    's:sid-solo-0001': link(other('sid-solo-0001', '/home/someone/docs', 'draft the guide', 4), 'local_solo-1', null),
    's:sid-solo-0002': other('sid-solo-0002', '/home/someone/docs', 'proofread', 1),
  }
}

test('/budget status shows this session with the ones it started, and one line for the rest', async ($, on) => {
  world(on, tree(), {}, () => 500, true, { ...CHAT, env: { CLAUDE_CODE_HOST_SESSION_ID: CHILD } })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const text = (await $.command.run({ command: 'budget', args: 'status', origin: PERSON, presentation: PRESENTATION })).text ?? ''
  const rows = text.split('\n').filter(l => METER_CELL.test(l))
  expect(rows.map(r => r.split('|')[1]?.trim())).toEqual([
    '**This session** · work',
    '├── api-server · fix the login form',
    '│\u2007\u2007 └── web-app · record the demo',
    '└── api-server · write the tests',
  ])
  expect(text).toContain('The 2 other sessions on this computer: 2.1% of the week, $70.00. To list every session: `/budget status all`.')
  expect(text).not.toContain('draft the guide')
})

test('/budget status all lists every session, each with the ones it started under it', async ($, on) => {
  world(on, tree(), {}, () => 500, true, { env: { CLAUDE_CODE_HOST_SESSION_ID: CHILD } })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const text = (await $.command.run({ command: 'budget', args: 'status all', origin: PERSON, presentation: PRESENTATION })).text ?? ''
  const rows = text.split('\n').filter(l => METER_CELL.test(l))
  expect(rows.map(r => r.split('|')[1]?.trim())).toEqual([
    '**This session** · work',
    '├── api-server · fix the login form',
    '│\u2007\u2007 └── web-app · record the demo',
    '└── api-server · write the tests',
    'docs · draft the guide',
    'docs · proofread',
  ])
  expect(text).not.toContain('other sessions on this computer')
})

test('a session that started none, once the store links some, shows itself and the rest', async ($, on) => {
  // the session is not in the tree: the desktop app gave it no id
  const store = tree()
  store[`s:${SID}`] = { ...(store[`s:${SID}`] as object), host: null }
  world(on, store, {}, () => 500, true, CHAT)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const text = (await $.command.run({ command: 'budget', args: '', origin: PERSON, presentation: PRESENTATION })).text ?? ''
  expect(text).toContain('**This session** · work')
  expect(text).not.toContain('fix the login form')
  expect(text).toContain('The 5 other sessions on this computer: 3.6% of the week, $160.00.')
})

const titled = (title: string) => JSON.stringify({ type: 'custom-title', customTitle: title, sessionId: SID }) + '\n'

test("sessions are named by the sidebar's title, read from their transcript", async ($, on) => {
  const store = tree()
  store['s:sid-kid-0001'] = { ...(store['s:sid-kid-0001'] as object), title: 'Fix the login form for good' }
  const files = { [TRANSCRIPT]: '{"type":"user"}\n' + titled('Budget per session') + '{"type":"assistant"}\n' }
  world(on, store, files, () => 500, true, { ...CHAT, env: { CLAUDE_CODE_HOST_SESSION_ID: CHILD } })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  expect(store[`s:${SID}`]).toMatchObject({ title: 'Budget per session' })
  const text = (await $.command.run({ command: 'budget', args: 'status', origin: PERSON, presentation: PRESENTATION })).text ?? ''
  expect(text).toContain('| **This session** · Budget per session |')
  expect(text).toContain('| ├── Fix the login form for good |')
  // one without a title keeps its folder and first message
  expect(text).toContain('| └── api-server · write the tests |')
})

test('a session renamed in the sidebar is renamed here within a minute', async ($, on) => {
  const store: Record<string, unknown> = {}
  const files: Record<string, string> = { [TRANSCRIPT]: titled('First name') }
  const w = world(on, store, files)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  expect(store[`s:${SID}`]).toMatchObject({ title: 'First name' })
  files[TRANSCRIPT] += '{"type":"user"}\n' + titled('Second name')
  await w.clock.advance(60_000)
  expect(store[`s:${SID}`]).toMatchObject({ title: 'Second name' })
})

test('without a transcript a session keeps its folder and first message', async ($, on) => {
  const store: Record<string, unknown> = {}
  world(on, store)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  expect(store[`s:${SID}`]).toMatchObject({ title: null })
})


/** An earlier record of this desktop-app session, as a compaction's continuation or a `/clear` leaves it. */
function earlier(points: number, more: object = {}): Record<string, unknown> {
  return {
    's:sid-old-0001': {
      ...other('sid-old-0001', '/work', 'plan the budget', points),
      host: CHILD,
      parent: PARENT,
      title: 'Budget per session',
      ...more,
    },
  }
}

test('a new record of the same app session goes on from the earlier one: one quota, one row', async ($, on) => {
  const store = earlier(6, { extra: 5, warned: 1 })
  const w = world(on, store, {}, () => 500, true, { ...CHAT, env: { CLAUDE_CODE_HOST_SESSION_ID: CHILD } })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const old = store['s:sid-old-0001'] as { week: string; resetsAt: number }
  expect(store[`s:${SID}`]).toMatchObject({ joined: true, parent: PARENT, title: 'Budget per session', extra: 5, warned: 1, week: old.week })
  expect(w.logs.some(l => l.includes('joined sid-old-'))).toBe(true)

  const status = async () => (await $.command.run({ command: 'budget', args: 'status', origin: PERSON, presentation: PRESENTATION })).text ?? ''
  const before = await status()
  expect(before).toContain('**This session: 6% of its 15% quota.** It includes 5% added this week.')
  // one row: the session, not one per record
  expect(before.split('\n').filter(l => METER_CELL.test(l))).toEqual(['| **This session** · Budget per session | ●●●●○○○○○○ | 6% of 15% | $70.00 |'])
  expect(before).toContain('No other session on this computer used any of the week.')

  // its first response reads the same week: what it took over stays
  await runStep($)
  expect(store[`s:${SID}`]).toMatchObject({ extra: 5, week: old.week })
  const after = await status()
  expect(after).toMatch(/\*\*This session: [\d.]+% of its 15% quota\.\*\*/)
  expect(after.split('\n').filter(l => METER_CELL.test(l))).toHaveLength(1)

  // a reload takes nothing over twice
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  expect(store[`s:${SID}`]).toMatchObject({ extra: 5 })
})

test('a continuation whose earlier record has no parent still reads it from its own first message', async ($, on) => {
  // the earlier record was made before the mod read parents: a first message, no parent
  const store = earlier(3, { parent: null })
  const w = world(on, store, {}, () => 500, true, { env: { CLAUDE_CODE_HOST_SESSION_ID: CHILD } })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  expect(store[`s:${SID}`]).toMatchObject({ joined: true, parent: null, head: '' })
  await $.prompt.submit({ text: BRIEF, origin: SDK, wait: false })
  expect(store[`s:${SID}`]).toMatchObject({ parent: PARENT })
  expect(w.logs.join('\n')).toContain(`parent ${PARENT} (sdk)`)
  // the row keeps the session's earliest first message
  const all = (await $.command.run({ command: 'budget', args: 'status all', origin: PERSON, presentation: PRESENTATION })).text ?? ''
  expect(all).toContain('| **This session** · Budget per session |')
})

test('a record of an earlier version keeps its own week, and takes the quota over', async ($, on) => {
  const store = { ...earlier(3, { quota: { unit: 'pct', value: 20 }, extra: 5 }), [`s:${SID}`]: { ...overQuota(2), host: CHILD, extra: 1 } }
  world(on, store, {}, () => 500, true, { env: { CLAUDE_CODE_HOST_SESSION_ID: CHILD } })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  expect(store[`s:${SID}`]).toMatchObject({ joined: true, quota: { unit: 'pct', value: 20 }, extra: 1 })
  const text = (await $.command.run({ command: 'budget', args: 'status', origin: PERSON, presentation: PRESENTATION })).text ?? ''
  expect(text).toContain('of its 21% quota.** Set for this session, with 1% added this week.')
})

test("/budget reset in a new record is not undone by the earlier record's quota, in the header or in the row", async ($, on) => {
  const store = earlier(6, { quota: { unit: 'pct', value: 20 }, extra: 5 })
  world(on, store, {}, () => 500, true, { ...CHAT, env: { CLAUDE_CODE_HOST_SESSION_ID: CHILD } })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  const status = async () => (await $.command.run({ command: 'budget', args: 'status', origin: PERSON, presentation: PRESENTATION })).text ?? ''
  const rows = (text: string) => text.split('\n').filter(l => METER_CELL.test(l))
  // the new record took the quota over, with what was added to it
  const before = await status()
  expect(before).toContain('**This session: 6% of its 25% quota.**')
  expect(rows(before)).toEqual(['| **This session** · Budget per session | ●●○○○○○○○○ | 6% of 25% | $70.00 |'])
  await $.command.run({ command: 'budget', args: 'reset', origin: PERSON, presentation: PRESENTATION })
  expect(store[`s:${SID}`]).toMatchObject({ quota: null, extra: 0 })
  // the earlier record still holds 20%: the session's quota is the default all the same
  expect(store['s:sid-old-0001']).toMatchObject({ quota: { unit: 'pct', value: 20 } })
  const after = await status()
  expect(after).toContain('**This session: 6% of its 10% quota.**')
  expect(rows(after)).toEqual(['| **This session** · Budget per session | ●●●●●●○○○○ | 6% of 10% | $70.00 |'])
})

test('enforce: a quota raised past one record but not past both keeps the session stopped', { options: { mode: 'enforce' } }, async ($, on) => {
  const w = world(on, earlier(12), {}, () => 500, true, { env: { CLAUDE_CODE_HOST_SESSION_ID: CHILD } })
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  // the earlier record alone is over the quota: the new one starts stopped
  const submitted = await $.prompt.submit({ text: 'go on', origin: PERSON, wait: false })
  expect(submitted.drop).toContain('This session has used its quota: 12% of 10%.')
  const raised = await $.command.run({ command: 'budget', args: '+1%', origin: PERSON, presentation: PRESENTATION })
  expect(raised.text).toContain('This session has used its quota: 12% of 11%.')
  await w.clock.advance(1_000)
  expect(w.logs.some(l => l.includes(' unblock '))).toBe(false)
  expect(w.submitted).toEqual([])
  const freed = await $.command.run({ command: 'budget', args: '+5%', origin: PERSON, presentation: PRESENTATION })
  expect(freed.text).toContain('This session: 12% of its 16% quota.')
  await w.clock.advance(1_000)
  expect(w.submitted).toHaveLength(1)
})

test('outside the desktop app two records never count as one', async ($, on) => {
  const store = earlier(12, { host: null })
  world(on, store, {}, () => 500, true, CHAT)
  await $.session.start({ cwd: '/work', surface: 'desktop', isInteractive: true })
  expect(store[`s:${SID}`]).toMatchObject({ joined: true, extra: 0, parent: null, title: null })
  const status = async () => (await $.command.run({ command: 'budget', args: 'status', origin: PERSON, presentation: PRESENTATION })).text ?? ''
  expect(await status()).toContain('This session: not measured yet, its quota is 10%.')
  // its first reading: the earlier record's 12 points stay that record's
  await runStep($)
  const text = await status()
  expect(text).toContain('**This session: 0% of its 10% quota.**')
  expect(text).toContain('The 1 other session on this computer: 12% of the week')
})
