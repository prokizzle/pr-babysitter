import { expect, test } from 'vitest'
import type { RepoStatus } from '../../src/core/status.js'
import { renderStatus, renderWhy } from '../../src/cli/render.js'
import type { StatusReply } from '../../src/protocol/commands.js'

const at = (hour: number, minute: number, day = 30) => new Date(2026, 11, day, hour, minute).getTime()
const NOW = at(12, 0)
const repo = (over: Partial<RepoStatus> = {}): RepoStatus => ({
  repo: 'me/goodparts', mode: 'act', paused: false, quietSince: null, problem: null, problemKind: null, checkedAt: null, neverRead: false, working: 0, needYou: 0, prs: [], ...over,
})
const reply = (repos: readonly RepoStatus[], over: Partial<StatusReply> = {}): StatusReply =>
  ({ repos, problem: null, problems: [], agents: null, today: { merged: 0, hardCalls: 0, questions: 0, usd: 0, estimated: false }, ...over })
const pr = (n: number, line = 'l') => ({ pr: n, title: `title ${n}`, line, stuck: null, neverRead: false })

test('is exactly the example of the design', () => {
  const state = reply([
    repo({
      working: 1,
      prs: [pr(812, 'fixing CI: snapshot test, attempt 1 of 2'), pr(809, 'green, waiting on Copilot review'), pr(805, 'waits for #812')],
    }),
    repo({ repo: 'me/image-pipeline', quietSince: at(9, 14) }),
  ], { today: { merged: 4, hardCalls: 2, questions: 0, usd: 0, estimated: false } })
  expect(renderStatus(state, NOW)).toBe(`goodparts        3 open   1 working   0 need you
  #812  fixing CI: snapshot test, attempt 1 of 2
  #809  green, waiting on Copilot review
  #805  waits for #812
image-pipeline   quiet since 09:14
Today: 4 merged, 2 hard calls decided, 0 questions
`)
})
test('says who does the work only if it is not the usual one', () => {
  const agents = { work: 'codex', secondOpinions: 'claude', isUsual: false, why: 'codex does the work, because claude failed 4 of its last 6 runs\u001b', agents: [] }
  const first = (over: Partial<typeof agents>) => renderStatus(reply([repo()], { agents: { ...agents, ...over } }), NOW).split('\n')[0]
  expect(first({})).toBe('Agents: codex does the work, because claude failed 4 of its last 6 runs\\u{1b}')
  expect(first({ isUsual: true })).toMatch(/^goodparts/)
  // The problem of it says more.
  expect(renderStatus(reply([repo()], { agents: { ...agents, work: null } as never }), NOW)).toMatch(/^goodparts/)
})
test('shows the mode, a pause, a problem and what waits also in a quiet repo', () => {
  const quiet = repo({ mode: 'watch-only', paused: true, quietSince: at(9, 14, 28), problem: 'gone\u001b', needYou: 1, prs: [pr(5), pr(12)] })
  expect(renderStatus(reply([quiet], { problem: 'bad\nconfig' }), NOW)).toBe(`Problem: bad\\u{a}config
goodparts   2 open   0 working   1 need you   quiet since 2026-12-28 09:14   watch-only   paused
  gone\\u{1b}
  #5   l
  #12  l
Today: 0 merged, 0 hard calls decided, 0 questions
`)
})
test('begins with what is wrong for longer, and says nothing twice', () => {
  const problem = (reason: string, over: object = {}) => ({ repo: '', pr: null, reason, since: at(9, 5, 28), ...over })
  const ofApp = { repo: 'me/goodparts' }
  const problems = [
    problem('the agent claude\u001b cannot be used'), problem('The last good config stays in force. bad config'),
    problem('the clone is gone', ofApp), problem('odd', { ...ofApp, pr: 5 }), problem('a job may still run', { ...ofApp, pr: 6 }),
  ]
  const [state] = [repo({ problem: 'the clone is gone', prs: [pr(5, 'cannot be handled: odd')] })]
  expect(renderStatus(reply([state], { problem: 'bad config', problems }), NOW).split('\n').slice(0, 5)).toEqual([
    'Problem: bad config',
    'Problem: the agent claude\\u{1b} cannot be used (since 2026-12-28 09:05). To repair it, run: babysit doctor',
    'Problem: me/goodparts#6: a job may still run (since 2026-12-28 09:05)',
    'goodparts   1 open   0 working   0 need you',
    '  the clone is gone',
  ])
})
test('gives the full name of two repos that share a short one, and counts one as one', () => {
  const today = { merged: 1, hardCalls: 1, questions: 1, usd: 1.5, estimated: true }
  expect(renderStatus(reply([repo({ repo: 'a/app' }), repo({ repo: 'b/App' })], { today }), NOW)).toBe(`a/app   0 open   0 working   0 need you
b/App   0 open   0 working   0 need you
Today: 1 merged, 1 hard call decided, 1 question, about $1.50 spent (an estimate)
`)
})
test('why has one harmless line for each event', () => {
  const event = { id: 1, at: at(9, 5), repo: 'a/app', pr: 5, type: 'pr.seen', actionId: null, reason: 'a\nb\u202e', data: null }
  expect(renderWhy({ prs: [{ repo: 'a/app', pr: 5, events: [event, { ...event, type: 'merge' }] }] })).toBe(
    '2026-12-30 09:05  pr.seen  a\\u{a}b\\u{202e}\n2026-12-30 09:05  merge    a\\u{a}b\\u{202e}\n')
  expect(renderWhy({ prs: [{ repo: 'a/app', pr: 5, events: [event] }, { repo: 'b/app', pr: 5, events: [] }] })).toBe(
    'a/app#5\n2026-12-30 09:05  pr.seen  a\\u{a}b\\u{202e}\nb/app#5\nNothing is known of it.\n')
})
