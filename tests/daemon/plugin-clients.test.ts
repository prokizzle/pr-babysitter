import { describe, expect, test } from 'vitest'
import type { PrFacts } from '../../src/core/facts.js'
import type { AgentRun, Forge, ForgeAction } from '../../src/core/ports.js'
import { agentClient, forgeClient, notifierClient } from '../../src/daemon/plugin-clients.js'
import type { PluginHandle } from '../../src/daemon/plugin-host.js'
import type { PluginKind } from '../../src/protocol/messages.js'
import { FORGE_METHODS } from '../../src/protocol/forge.js'
import { aComment, aPr, aProfile, aReview, aThread, bot, HEAD, NOW, read, unreadable, writer } from '../fakes/facts.js'
import { serving } from '../fakes/plugin-host.js'

const CLONE = { repo: 'a/app', path: '/clones/app' }
const PR = { ...CLONE, pr: 7 }
const RUN: AgentRun = {
  cwd: '/w', prompt: 'p', schema: { type: 'object' }, tier: 'mid', model: null, writable: false, sandbox: true,
  extraWritable: [], denyWrite: [], denyRead: ['/secret'], limitUsd: 1, limitMs: 60_000,
}
const NOTICE = { event: 'pr.merged', title: 't', body: 'b', data: { a: 1 } }

const { number, title, url, headSha, headBranch, baseBranch, draft, fromFork, mergeable, reviewDecision, armed, failed,
  pending, total, labels, updatedAt } = aPr()
const SUMMARY = { number, title, url, headSha, headBranch, baseBranch, draft, fromFork, mergeable, reviewDecision, armed,
  failed, pending, total, labels, updatedAt }
// Every list holds something, so that each shape is used.
const FULL_PR = aPr({
  autoMerge: { at: NOW, by: writer('olga') },
  checks: read([
    { name: 'test', state: 'failed', runId: '1', attempt: 1, link: 'https://ci.example/1' },
    { name: '', state: 'pending', runId: null, attempt: null, link: null },
  ]),
  reviews: read([aReview(), aReview({ id: 'review-2', author: bot('checker'), vote: 'commented' })]),
  threads: read([aThread(), aThread({ id: 'thread-2', path: null, line: null })]),
  comments: read([aComment({ markerId: 'm1', threadId: 'thread-1', body: '' })]),
  requested: read([{ name: 'core', kind: 'team', members: ['rita'], at: NOW }]),
  files: read([{ path: 'a.png', status: 'added', patch: null }]),
  pushes: unreadable(),
  dependencyUpdate: read({ changes: [{ name: 'zod', from: null, to: '4.0.0' }] }),
  supersededBy: 9,
})
const GOOD: { readonly [M in keyof Forge]: unknown } = {
  check: { ok: false, problems: [{ what: 'no login', fix: 'log in' }] },
  identify: { repo: 'a/app', defaultBranch: 'main' },
  profile: aProfile({ methods: ['squash', 'rebase', 'merge'], reviewBots: ['checker'] }),
  overview: {
    prs: [SUMMARY],
    health: { branch: 'main', sha: HEAD, red: [{ workflow: 'ci', url: 'https://ci.example/2' }], pending: false, completed: true },
    rate: { remaining: 4999, limit: 5000, resetsAt: NOW },
  },
  facts: FULL_PR,
  merged: [3],
  readFile: { text: null },
  saveLog: { bytes: 12 },
  act: { done: true, detail: 'merged', armedAt: null },
  workspace: { status: 'conflicts', path: '/w/7', headSha: HEAD, detail: 'a.ts' },
}
const callAll = (f: Forge): { readonly [M in keyof Forge]: () => Promise<unknown> } => ({
  check: () => f.check({}),
  identify: () => f.identify({ path: '/clones/app' }),
  profile: () => f.profile(CLONE),
  overview: () => f.overview(CLONE),
  facts: () => f.facts(PR),
  merged: () => f.merged({ ...CLONE, prs: [3, 4] }),
  readFile: () => f.readFile({ ...CLONE, file: '.babysit.toml' }),
  saveLog: () => f.saveLog({ ...CLONE, runId: '1', dest: '/logs/1' }),
  act: () => f.act({ ...PR, actionId: 'x', action: { type: 'disarm' } }),
  workspace: () => f.workspace({ ...PR, folder: '/w', op: 'start', expectSha: HEAD }),
})

// Answers without a process, as if a plugin had sent it.
const saying = (answer: unknown, kind: PluginKind = 'forge') => {
  let calls: readonly (readonly [method: string, params: unknown, timeoutMs: number, signal: unknown])[] = []
  const handle: PluginHandle = {
    name: 'fake',
    state: 'up',
    hello: { protocol: 1, kind, name: 'fake', version: '1' },
    call: async (method, params, { timeoutMs, signal }) => {
      calls = [...calls, [method, params, timeoutMs, signal]]
      return JSON.parse(JSON.stringify(answer))
    },
    stop: async () => {},
  }
  return { handle, calls: () => calls }
}
const without = (value: object, key: string) =>
  Object.fromEntries(Object.entries(value).filter(([name]) => name !== key))

describe('against a real process', () => {
  test('the forge client', async () => {
    const calls = callAll(forgeClient(serving('forge', GOOD)))
    for (const [method, call] of Object.entries(calls))
      expect(await call(), method).toEqual(GOOD[method as keyof Forge])
  })
  test('the agent client', async () => {
    const result = { ok: true, output: { a: [1] }, usd: 0.5, tokens: { in: 10, out: 2 } }
    const agent = agentClient(serving('agent', { run: result, check: { ok: true, problems: [] } }))
    expect(await agent.run(RUN)).toEqual(result)
    expect(await agent.check({})).toEqual({ ok: true, problems: [] })
  })
  test('the agent client, with the models and the price that the plugin knows', async () => {
    const price = { in: 1, out: 2 }
    const result = { ok: true, output: null, usd: null, tokens: { in: 10, out: 2 }, price }
    const report = { ok: true, problems: [], models: { defaults: { strong: { model: 'm', isSmall: true } }, prices: { m: price } } }
    const agent = agentClient(serving('agent', { run: result, check: report }))
    expect(await agent.run(RUN)).toEqual(result)
    expect(await agent.check({})).toEqual(report)
    const wrong = agentClient(serving('agent', { run: { ...result, price: { in: -1, out: 2 } } }))
    await expect(wrong.run(RUN)).rejects.toThrow(/run: .*price/s)
  })
  test('the notifier client', async () => {
    const notifier = notifierClient(serving('notifier', { notify: {} }))
    expect(await notifier.notify(NOTICE)).toEqual({})
    await expect(notifier.check({})).rejects.toThrow('unknown_method')
  })
  test('a bad answer', async () => {
    const forge = forgeClient(serving('forge', { facts: { ...FULL_PR, comments: [] } }))
    await expect(forge.facts(PR)).rejects.toThrow(/fake: facts: .*comments/s)
  })
})

describe('a bad answer is an error, never data:', () => {
  const facts = (over: object) => ({ ...FULL_PR, ...over })
  const listOf = (key: keyof PrFacts, item: object) => facts({ [key]: { ok: true, value: [item] } })
  test.each<[keyof Forge, string, unknown]>([
    ['check', 'no problems list', { ok: true }],
    ['identify', 'a name without its owner', { repo: 'app', defaultBranch: 'main' }],
    ['identify', 'no branch', { repo: 'a/app', defaultBranch: '' }],
    ['profile', 'an unknown method', aProfile({ methods: ['octopus' as 'merge'] })],
    ['profile', 'a flag that is text', { ...aProfile(), mergeQueue: 'false' }],
    ['overview', 'a PR without its commit', { ...(GOOD.overview as object), prs: [without(SUMMARY, 'headSha')] }],
    ['overview', 'a short commit', { ...(GOOD.overview as object), prs: [{ ...SUMMARY, headSha: 'abc' }] }],
    ['overview', 'a negative count', { ...(GOOD.overview as object), prs: [{ ...SUMMARY, failed: -1 }] }],
    ['overview', 'no rate', without(GOOD.overview as object, 'rate')],
    ['overview', 'the same PR twice', { ...(GOOD.overview as object), prs: [SUMMARY, SUMMARY] }],
    ['facts', 'another PR', facts({ number: 8 })],
    ['facts', 'null', null],
    ['facts', 'a list that is not marked as read', facts({ threads: [] })],
    ['facts', 'a failed read without its reason', facts({ checks: { ok: false } })],
    ['facts', 'a read without its value', facts({ reviews: { ok: true } })],
    ['facts', 'an unknown check state', listOf('checks', { name: 'a', state: 'skipped', runId: null, attempt: null, link: null })],
    ['facts', 'a thread without its state', listOf('threads', without(aThread(), 'resolved'))],
    ['facts', 'a comment without its author', listOf('comments', without(aComment(), 'author'))],
    ['facts', 'a comment without its marker field', listOf('comments', without(aComment(), 'markerId'))],
    ['facts', 'an author whose rights are unknown', facts({ author: { login: 'a', kind: 'person' } })],
    ['facts', 'an unknown vote', listOf('reviews', { ...aReview(), vote: 'dismissed' })],
    ['facts', 'a time in seconds with a fraction', facts({ readySince: 1.5 })],
    ['facts', 'an unknown state', facts({ state: 'locked' })],
    ['merged', 'a PR that was not asked about', [3, 5]],
    ['merged', 'text', ['3']],
    ['readFile', 'no text field', {}],
    ['saveLog', 'a negative size', { bytes: -1 }],
    ['act', 'a word for done', { done: 'yes', detail: '', armedAt: null }],
    ['act', 'no armedAt', { done: true, detail: '' }],
    ['workspace', 'an unknown status', { ...(GOOD.workspace as object), status: 'fine' }],
    ['workspace', 'a commit that is a flag', { ...(GOOD.workspace as object), headSha: '--force' }],
  ])('%s with %s', async (method, _, answer) => {
    const { handle } = saying(answer)
    await expect(callAll(forgeClient(handle))[method]()).rejects.toMatchObject({ code: 'bad_answer' })
  })
  test.each(Object.keys(FULL_PR))('facts without %s', async (field) => {
    const { handle } = saying(without(FULL_PR, field))
    await expect(forgeClient(handle).facts(PR)).rejects.toMatchObject({ code: 'bad_answer' })
  })
  test.each<[string, unknown]>([
    ['success without output', { ok: true, usd: 1, tokens: null }],
    ['a negative cost', { ok: true, output: 1, usd: -1, tokens: null }],
    ['no cost field', { ok: true, output: 1, tokens: null }],
    ['an unknown reason', { ok: false, why: 'tired', detail: '', usd: null, tokens: null }],
    ['tokens of one side', { ok: false, why: 'time', detail: '', usd: null, tokens: { in: 1 } }],
    ['text', 'done'],
  ])('an agent with %s', async (_, answer) => {
    const { handle } = saying(answer, 'agent')
    await expect(agentClient(handle).run(RUN)).rejects.toMatchObject({ code: 'bad_answer' })
  })
  test('a notifier with text', async () => {
    const { handle } = saying('sent', 'notifier')
    await expect(notifierClient(handle).notify(NOTICE)).rejects.toMatchObject({ code: 'bad_answer' })
  })
  test('a long list of problems gives a short message', async () => {
    const { handle } = saying(Array.from({ length: 10_000 }, () => 'x'))
    const error = await forgeClient(handle).merged({ ...CLONE, prs: [] }).catch(String)
    expect(String(error).length).toBeLessThan(2100)
  })
})

test('unknown fields do not come through', async () => {
  const { handle } = saying({ text: 'a', surprise: 1 })
  expect(await forgeClient(handle).readFile({ ...CLONE, file: 'f' })).toEqual({ text: 'a' })
})
test('odd names that a stranger can choose do not stop the overview', async () => {
  const pr = { ...SUMMARY, title: '', headBranch: '-rf', baseBranch: 'a b' }
  const answer = { ...(GOOD.overview as object), prs: [pr], health: null }
  expect((await forgeClient(saying(answer).handle).overview(CLONE)).prs).toEqual([pr])
})
test('a plugin of another kind is an error', async () => {
  const { handle, calls } = saying({ ok: true, problems: [] }, 'notifier')
  await expect(forgeClient(handle).check({})).rejects.toThrow('notifier')
  expect(calls(), 'it is already up, so nothing is sent to it').toEqual([])
})
test('a plugin whose kind is only known after its answer is an error too', async () => {
  const { handle: up } = saying({ ok: true, problems: [] }, 'notifier')
  let hello: PluginHandle['hello'] = null
  const starting: PluginHandle = {
    ...up,
    get hello() {
      return hello
    },
    call: async (...call) => {
      hello = up.hello
      return up.call(...call)
    },
  }
  await expect(forgeClient(starting).check({})).rejects.toThrow('notifier')
})
test('an agent gets its time limit and some time to end, and the signal', async () => {
  const { handle, calls } = saying({ ok: true, output: null, usd: null, tokens: null }, 'agent')
  const { signal } = new AbortController()
  await agentClient(handle).run(RUN, signal)
  const [method, params, timeoutMs, passed] = calls()[0] ?? []
  expect([method, params, passed]).toEqual(['run', RUN, signal])
  expect(timeoutMs).toBeGreaterThan(RUN.limitMs)
})
test('every other call has a time limit', async () => {
  for (const [method, answer] of Object.entries(GOOD)) {
    const { handle, calls } = saying(answer)
    await callAll(forgeClient(handle))[method as keyof Forge]()
    expect(calls()[0]?.[2], method).toBeGreaterThanOrEqual(30_000)
  }
})

test.each<ForgeAction>([
  { type: 'reply', commentId: 'c', text: 't', resolve: true },
  { type: 'resolve', threadId: 't' },
  { type: 'dismiss_bot_review', reviewId: 'r', sha: HEAD },
  { type: 'rerun_failed', runId: '1', attempt: 1 },
  { type: 'merge', how: 'when_allowed', method: 'rebase', sha: HEAD },
  { type: 'disarm' },
  { type: 'close', text: 't' },
  { type: 'note_scope', text: 't' },
])('a plugin is given the action $type as it was sent', (action) => {
  const params = { ...PR, actionId: 'x', action }
  expect(FORGE_METHODS.act.params.parse(params)).toEqual(params)
})
