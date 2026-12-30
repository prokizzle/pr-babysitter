// The core and the GitHub plugin together, in a repo with a merge queue. There `gh pr merge` turns auto-merge on
// by itself while GitHub still misses something, such as a required check that never reported.
import { expect, test } from 'vitest'
import { actionId, causeOf } from '../../src/core/actions.js'
import { decide } from '../../src/core/decide.js'
import type { PrHistory } from '../../src/core/history.js'
import type { RepoSettings } from '../../src/core/settings-schema.js'
import type { Gh } from '../../src/plugins/github/gh.js'
import { disarm, merge } from '../../src/plugins/github/merge.js'
import { DEQUEUE } from '../../src/plugins/github/queries.js'
import { aDecideInput, aHistory } from '../fakes/decide.js'
import { aComment, aReading, HEAD, NOW, read, writer } from '../fakes/facts.js'
import { fakeGitHub } from '../fakes/github.js'

const REF = { repo: 'octo/app', path: '/clone', pr: 7 }
const VIEWER = 'owner'

const aQueueRepo = () => {
  let armedAt: number | null = null
  let armings = 0
  let isAllowed = false
  let isQueued = false
  const command = async (args: readonly string[]): Promise<string> => {
    if (args.includes('--disable-auto')) armedAt = null
    else if (isAllowed) isQueued = true
    else armedAt = NOW + ++armings
    return ''
  }
  const graphql = async (query: string) => {
    if (query === DEQUEUE) isQueued = false
    return answer()
  }
  const answer = () => ({
    viewer: { login: VIEWER },
    repository: {
      pullRequest: {
        id: 'PR_7', state: 'OPEN', headRefOid: HEAD, isInMergeQueue: isQueued,
        autoMergeRequest: armedAt === null ? null : { enabledAt: armedAt, enabledBy: { login: VIEWER } },
      },
    },
  })
  return {
    gh: { command, graphql } as unknown as Gh,
    armedAt: () => armedAt,
    isQueued: () => isQueued,
    allow: () => { isAllowed = true },
  }
}

// One pass: decide, act, and remember what the engine has to remember.
const pass = async (repo: ReturnType<typeof aQueueRepo>, history: PrHistory, settings: Partial<RepoSettings>) => {
  const at = repo.armedAt()
  const facts = { armed: at !== null, autoMerge: at === null ? null : { at, by: writer(VIEWER) } }
  const i = aDecideInput({ facts, history, settings, profile: { mergeQueue: true } })
  const { action } = decide(i)
  if (action.type !== 'forge') throw new Error(`expected a forge action, not ${action.type}`)
  const id = actionId(REF.repo, REF.pr, action, HEAD, causeOf(action, i.facts, history))
  if (action.action.type === 'disarm') {
    const result = await disarm(repo.gh, REF)
    return { id, type: 'disarm', result, history: { ...history, lastDisarmId: id } }
  }
  if (action.action.type !== 'merge') throw new Error(`did not expect ${action.action.type}`)
  const result = await merge(repo.gh, REF, action.action)
  const ourArmings = new Set([...history.ourArmings, ...(result.armedAt === null ? [] : [result.armedAt])])
  return { id, type: 'merge', result, history: { ...history, ourArmings } }
}

test.each<Partial<RepoSettings>>([{ mergeWhen: 'awake' }, { merge: 'admin' }])(
  '%o: a merge that GitHub does not allow yet stays one failed action, and auto-merge is off between the passes',
  async (settings) => {
    const repo = aQueueRepo()
    const first = await pass(repo, aHistory(), settings)
    expect(first).toMatchObject({ type: 'merge', result: { done: false, armedAt: null } })
    expect(repo.armedAt()).toBeNull()

    // The same ID, so the engine sees a failed action that it tries again later, not a new one.
    const second = await pass(repo, first.history, settings)
    expect(second).toMatchObject({ type: 'merge', id: first.id, result: { done: false } })
    expect(repo.armedAt()).toBeNull()

    repo.allow()
    const third = await pass(repo, second.history, settings)
    expect(third).toMatchObject({ type: 'merge', id: first.id, result: { done: true, armedAt: null } })
  },
)

test.each<Partial<RepoSettings>>([{ mergeWhen: 'awake' }, { mergeWhen: 'anytime' }, { merge: 'admin' }])(
  '%o: a PR in the queue is left to GitHub, and a new hold takes it out',
  async (settings) => {
    const repo = aQueueRepo()
    repo.allow()
    const { history } = await pass(repo, aHistory(), settings)
    expect(repo.isQueued()).toBe(true)

    // What the plugin says about such a PR.
    const gh = fakeGitHub()
    gh.pr({ isInMergeQueue: true, autoMergeRequest: null })
    const { armed, autoMerge } = await gh.facts()
    const queued = { facts: { armed, autoMerge }, history, settings, profile: { mergeQueue: true } }
    expect(decide(aDecideInput(queued)).action).toMatchObject({ type: 'none', outcome: 'merge-ready' })

    const held = aDecideInput({
      ...queued,
      facts: { ...queued.facts, comments: read([aComment()]) },
      history: { ...history, readings: [aReading({ kind: 'hold' })] },
    })
    expect(decide(held).action).toEqual({ type: 'forge', action: { type: 'disarm' } })
    expect(await disarm(repo.gh, REF)).toMatchObject({ done: true })
    expect(repo.isQueued()).toBe(false)
  },
)
