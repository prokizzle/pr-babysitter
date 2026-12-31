// Which agent does the work, from how its last runs ended.
import { describe, expect, test } from 'vitest'
import { chooseAgents, isAgentFault, standingsOf, type AgentRunEnd, type AgentState } from '../../src/core/agent-order.js'
import { MINUTE, NOW } from '../fakes/facts.js'

const HOUR = 60 * MINUTE
const [A, B] = ['ada', 'bob']
// 'a' is a run of ada that went well, 'A' one that failed through her own fault. The last one is the newest.
const runs = (text: string, newest = NOW - 1): readonly AgentRunEnd[] =>
  [...text].map((c, i) => ({ agent: c.toLowerCase() === 'a' ? A : B, isFault: c !== c.toLowerCase(), at: newest - (text.length - i) * 1000 }))
const behind = (text: string, names: readonly string[] = [A, B], now = NOW) =>
  standingsOf(names, runs(text), now).filter((s) => s.isBehind).map((s) => s.name)

describe('an agent comes after the others', () => {
  test.each([
    ['nothing is known', '', []],
    ['one fault is not enough', 'A', []],
    ['one fault among good runs of both', 'aAbbab', []],
    ['two faults, and the other one never ran', 'AA', [A]],
    ['two faults, and the other one works', 'AbAb', [A]],
    ['four of six', 'aAAaAAb', [A]],
    ['both fail, so there is no clear difference', 'ABAB', []],
    ['one fails a little more than the other', 'aaaaAAbbbbbB', []],
    ['the second one fails', 'aBaB', [B]],
    ['faults that are older than the last six runs', 'AAaaaaaa', []],
  ])('%s: %s', (_, text, expected) => expect(behind(text)).toEqual(expected))
  test('not if it is the only one', () => expect(behind('AAAA', [A])).toEqual([]))
  test('not because of an agent that is not in use', () => {
    expect(behind('ABAB')).toEqual([])
    expect(behind('AABBBB', [A])).toEqual([])
  })
})

describe('its place', () => {
  test('is not lost and won again at each run', () => {
    // A fault, then a good run, again and again.
    const text = 'aAaAaAaAaAaA'
    const places = Array.from({ length: text.length }, (_, i) => behind(`${text.slice(0, i + 1)}b`).length)
    expect(places).toEqual([0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1])
  })
  test('comes back after good runs, once fewer than two of its last six failed', () => {
    expect(behind('AAbaaaa')).toEqual([A])
    expect(behind('AAbaaaaa')).toEqual([])
  })
  test('comes back a day after the faults, without any run', () => {
    expect(behind('AA', [A, B], NOW + 23 * HOUR)).toEqual([A])
    expect(behind('AA', [A, B], NOW + 24 * HOUR)).toEqual([])
  })
  test('goes to the one that fails less if both have failed', () => {
    expect(behind('aAaAaABBB')).toEqual([])
    expect(behind('AAAaaaBBBBBB')).toEqual([B])
    expect(behind('aAaAaABBBbbbbb')).toEqual([A])
  })
})
test('the counts are those of the last six runs', () =>
  expect(standingsOf([A, B], runs('AaAAaAAb'), NOW)).toEqual([
    { name: A, runs: 6, faults: 4, isBehind: true }, { name: B, runs: 1, faults: 0, isBehind: false },
  ]))

test.each([
  ['login', true], ['unavailable', true], ['crash', true], ['bad_output', true], ['time', true],
  // The limit of the job was too small, or the worktree was tampered with.
  ['budget', false], ['worktree', false],
])('%s is a fault of the agent: %s', (why, expected) => expect(isAgentFault(why)).toBe(expected))

describe('who does what, and why', () => {
  const agent = (name: string, over: Partial<AgentState> = {}): AgentState =>
    ({ name, use: 'auto', problem: null, isFromRun: false, runs: 0, faults: 0, isBehind: false, ...over })
  const failing = { runs: 6, faults: 4, isBehind: true }
  test.each<[string, readonly AgentState[], string | null, string | null, boolean, string]>([
    ['both', [agent(A), agent(B)], A, B, true, 'ada does the work. bob gives the second opinions'],
    ['one', [agent(A), agent(B, { problem: 'bob: not logged in' })], A, A, true, 'ada does the work. It gives the second opinions too, because bob: not logged in'],
    ['the other one', [agent(A, { problem: 'ada: not logged in' }), agent(B)], B, B, false, 'bob does the work, because ada: not logged in. It gives the second opinions too'],
    ['one that fails', [agent(A, failing), agent(B)], B, A, false, 'bob does the work, because ada failed 4 of its last 6 runs. ada gives the second opinions'],
    ['one that fails, alone', [agent(A, failing), agent(B, { problem: 'bob: not logged in' })], A, A, true, 'ada does the work. It gives the second opinions too, because bob: not logged in'],
    ['none', [agent(A, { problem: 'ada: gone' }), agent(B, { problem: 'bob: gone' })], null, null, false, 'no agent can be used: ada: gone; bob: gone'],
    ['nobody at all', [], null, null, true, 'no agent may do the work'],
    ['only for opinions', [agent(B, { use: 'second-opinion' })], null, B, true, 'no agent may do the work. bob gives the second opinions'],
    ['only one in use', [agent(A)], A, A, true, 'ada does the work. It gives the second opinions too'],
    ["the owner's word wins", [agent(A), agent(B, { use: 'everything' })], B, A, true, 'bob does the work. ada gives the second opinions'],
    ['also over the runs', [agent(A), agent(B, { use: 'everything', ...failing })], B, A, true, 'bob does the work. ada gives the second opinions'],
    ['the owner named one for opinions', [agent(A), agent(B, { use: 'second-opinion' })], A, B, true, 'ada does the work. bob gives the second opinions'],
  ])('%s', (_, agents, work, secondOpinions, isUsual, why) =>
    expect(chooseAgents(agents)).toEqual({ work, secondOpinions, isUsual, why, agents }))
})
