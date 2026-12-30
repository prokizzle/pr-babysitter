import { describe, expect, test } from 'vitest'
import type { ForgeAction } from '../../../src/core/ports.js'
import { API, fakeGitHub, fixture, HEAD, prIn, REPO, type FakeGitHub, type Json } from '../../fakes/github.js'

const ID = 'act-1'
const MARKER = `<!-- babysit:${ID} -->`
const ARMED_AT = '2026-12-30T10:00:00Z'
const OWNER = { login: 'owner', id: 1000, type: 'User' }
const [ROOT, REPLY]: Json[] = fixture('inline-comments')
const [COMMENT]: Json[] = fixture('issue-comments')
const [THREAD]: Json[] = prIn(fixture('threads')).reviewThreads.nodes
const BLOCK: Json = fixture('reviews').at(-1)

const act = (gh: FakeGitHub, action: ForgeAction) =>
  gh.forge.act({ ...gh.clone, pr: 7, actionId: ID, action }, gh.signal)
const state = (over: Json = {}) => ({
  json: {
    data: {
      viewer: { login: 'owner' },
      repository: { pullRequest: { id: 'PR_7', state: 'OPEN', headRefOid: HEAD, isInMergeQueue: false, autoMergeRequest: null, ...over } },
    },
  },
})
const MERGED = state({ state: 'MERGED' })
const armed = (login = 'owner') => state({ autoMergeRequest: { enabledAt: ARMED_AT, enabledBy: { login } } })
const withStates = (...states: ReturnType<typeof state>[]) => {
  const gh = fakeGitHub()
  gh.answer('graphql MergeState', states)
  gh.answer('pr merge', { text: '' })
  return gh
}
const bodyOf = (gh: FakeGitHub, at = 0): Json => JSON.parse(gh.writes()[at]?.stdin ?? '')

describe('merge', () => {
  const merge = (gh: FakeGitHub, how: 'now' | 'admin' | 'when_allowed', method: 'squash' | 'rebase' | 'merge' = 'squash') =>
    act(gh, { type: 'merge', how, method, sha: HEAD })
  const COMMON = ['pr', 'merge', '7', '--repo', REPO, '--squash', '--match-head-commit', HEAD]
  test('now: neither waits nor overrules', async () => {
    const gh = withStates(state(), MERGED)
    expect(await merge(gh, 'now')).toMatchObject({ done: true, armedAt: null })
    expect(gh.writes().map((c) => c.args)).toEqual([COMMON])
  })
  test('as an admin', async () => {
    const gh = withStates(state(), MERGED)
    expect((await merge(gh, 'admin')).done).toBe(true)
    expect(gh.writes()[0]?.args).toEqual([...COMMON, '--admin'])
  })
  test('when allowed: gives GitHub’s own time', async () => {
    const gh = withStates(state(), armed())
    expect(await merge(gh, 'when_allowed')).toMatchObject({ done: true, armedAt: Date.parse(ARMED_AT) })
    expect(gh.writes()[0]?.args).toEqual([...COMMON, '--auto'])
  })
  test.each(['rebase', 'merge'] as const)('by %s', async (method) => {
    const gh = withStates(state(), MERGED)
    await merge(gh, 'now', method)
    expect(gh.writes()[0]?.args).toContain(`--${method}`)
  })
  test('when allowed, and it was allowed at once', async () =>
    expect(await merge(withStates(state(), MERGED), 'when_allowed')).toMatchObject({ done: true, armedAt: null }))
  // With a merge queue, `gh pr merge` may turn auto-merge on although nobody asked for it.
  describe.each(['now', 'admin'] as const)('%s, but gh turned auto-merge on', (how) => {
    const DISABLE = ['pr', 'merge', '7', '--repo', REPO, '--disable-auto']
    const TIME = Date.parse(ARMED_AT)
    test('it is turned off again, and the merge is not done', async () => {
      const gh = withStates(state(), armed(), state())
      expect(await merge(gh, how)).toEqual({ done: false, detail: 'GitHub does not allow the merge yet', armedAt: null })
      expect(gh.writes()).toHaveLength(2)
      expect(gh.writes()[1]?.args).toEqual(DISABLE)
    })
    test('it cannot be turned off: its time is kept', async () => {
      const gh = withStates(state(), armed(), armed())
      gh.answer('pr merge', [{ text: '' }, { error: 'no permission' }])
      expect(await merge(gh, how)).toEqual({ done: false, detail: expect.stringContaining('no permission'), armedAt: TIME })
    })
    test('nobody can see whether it is off: its time is kept', async () => {
      const gh = fakeGitHub()
      gh.answer('graphql MergeState', [state(), armed(), { error: 'HTTP 502' }])
      gh.answer('pr merge', { text: '' })
      expect(await merge(gh, how)).toEqual({ done: false, detail: expect.stringContaining('502'), armedAt: TIME })
    })
    test('GitHub merged the PR in the meantime', async () =>
      expect(await merge(withStates(state(), armed(), MERGED), how)).toMatchObject({ done: true, armedAt: null }))
    test('the PR entered the queue with auto-merge on: its time is kept', async () => {
      const queued = state({ ...armed().json.data.repository.pullRequest, isInMergeQueue: true })
      expect(await merge(withStates(state(), armed(), queued), how)).toMatchObject({ done: true, armedAt: TIME })
    })
    test('the PR entered the queue in the meantime: it stays there', async () => {
      const gh = withStates(state(), armed(), state({ isInMergeQueue: true }))
      expect(await merge(gh, how)).toMatchObject({ done: true, armedAt: null })
      expect(gh.writes()).toHaveLength(2)
    })
  })
  test('now, and auto-merge is on when the PR enters the queue: its time is kept', async () => {
    const queued = state({ ...armed().json.data.repository.pullRequest, isInMergeQueue: true })
    expect(await merge(withStates(state(), queued), 'now')).toMatchObject({ done: true, armedAt: Date.parse(ARMED_AT) })
  })
  test.each([['was on before', armed(), armed()], ['was turned on by somebody else', state(), armed('olga')]])(
    'now, and auto-merge %s: that is not the program’s arming', async (_, before, after) => {
      const gh = withStates(before, after)
      expect(await merge(gh, 'now')).toMatchObject({ done: false, armedAt: null })
      expect(gh.writes()).toHaveLength(1)
    })
  test('already armed by the viewer: the same answer, and no second call', async () => {
    const gh = withStates(armed())
    expect(await merge(gh, 'when_allowed')).toMatchObject({ done: true, armedAt: Date.parse(ARMED_AT) })
    expect(gh.writes()).toEqual([])
  })
  test('already armed, but at another commit', async () => {
    const gh = withStates(state({ ...armed().json.data.repository.pullRequest, headRefOid: 'e'.repeat(40) }))
    expect(await merge(gh, 'when_allowed')).toMatchObject({ done: false, armedAt: null })
    expect(gh.writes()).toEqual([])
  })
  test('armed by somebody else is not the program’s arming', async () =>
    expect(await merge(withStates(armed('olga')), 'when_allowed')).toMatchObject({ done: true, armedAt: null }))
  test('already merged', async () => {
    const gh = withStates(MERGED)
    expect((await merge(gh, 'now')).done).toBe(true)
    expect(gh.writes()).toEqual([])
  })
  test.each([['closed', state({ state: 'CLOSED' })], ['at another commit', state({ headRefOid: 'e'.repeat(40) })]])(
    '%s: nothing is merged', async (_, now) => {
      const gh = withStates(now)
      expect((await merge(gh, 'admin')).done).toBe(false)
      expect(gh.writes()).toEqual([])
    })
  test('GitHub says no: its reason is the detail', async () => {
    const gh = withStates(state())
    gh.answer('pr merge', { error: 'the base branch policy prohibits the merge' })
    expect(await merge(gh, 'now')).toEqual({ done: false, detail: expect.stringContaining('policy prohibits'), armedAt: null })
  })
  test('GitHub merged, but its answer was lost', async () => {
    const gh = withStates(state(), MERGED)
    gh.answer('pr merge', { error: 'HTTP 502' })
    expect((await merge(gh, 'now')).done).toBe(true)
  })
  test('in a merge queue', async () =>
    expect(await merge(withStates(state(), state({ isInMergeQueue: true })), 'when_allowed')).toMatchObject({ done: true, armedAt: null }))
  test('a state that cannot be read is an error', async () => {
    const gh = fakeGitHub()
    gh.answer('graphql MergeState', { error: 'HTTP 502' })
    await expect(merge(gh, 'now')).rejects.toThrow('502')
    expect(gh.writes()).toEqual([])
  })
})

describe('disarm', () => {
  const disarm = (gh: FakeGitHub) => act(gh, { type: 'disarm' })
  test('turns auto-merge off', async () => {
    const gh = withStates(armed(), state())
    expect((await disarm(gh)).done).toBe(true)
    expect(gh.writes()[0]?.args).toEqual(['pr', 'merge', '7', '--repo', REPO, '--disable-auto'])
  })
  test('is not needed', async () => {
    const gh = withStates(state())
    expect((await disarm(gh)).done).toBe(true)
    expect(gh.writes()).toEqual([])
  })
  test('takes the PR out of a merge queue', async () => {
    const gh = withStates(state({ isInMergeQueue: true }), state())
    gh.answer('graphql Dequeue', { json: { data: { dequeuePullRequest: { clientMutationId: null } } } })
    expect((await disarm(gh)).done).toBe(true)
    expect(bodyOf(gh).variables).toEqual({ id: 'PR_7' })
  })
  test('did not work', async () => {
    const gh = withStates(armed())
    gh.answer('pr merge', { error: 'no permission' })
    expect(await disarm(gh)).toMatchObject({ done: false, detail: expect.stringContaining('no permission') })
  })
})

describe('reply', () => {
  const TEXT = 'Fixed in `abc`. $(rm -rf /) "quoted"'
  const reply = (gh: FakeGitHub, commentId: string, resolve = false, text = TEXT) =>
    act(gh, { type: 'reply', commentId, text, resolve })
  const world = () => {
    const gh = withStates(state())
    gh.answer(`POST ${API}/issues/7/comments`, { json: { id: 1 } })
    gh.answer(`POST ${API}/pulls/7/comments/${ROOT.id}/replies`, { json: { id: 2 } })
    gh.answer('graphql Thread', { json: { data: { node: { isResolved: false, pullRequest: { number: 7, repository: { nameWithOwner: REPO } } } } } })
    gh.answer('graphql ResolveThread', { json: { data: { resolveReviewThread: { thread: { isResolved: true } } } } })
    return gh
  }
  test('to a PR comment. The text goes through standard input', async () => {
    const gh = world()
    expect((await reply(gh, `issue-${COMMENT.id}`)).done).toBe(true)
    expect(gh.writes().map((c) => c.key)).toEqual([`POST ${API}/issues/7/comments`])
    expect(bodyOf(gh)).toEqual({ body: `${TEXT}\n\n${MARKER}` })
    expect(gh.writes()[0]?.args.join(' ')).not.toContain('Fixed')
  })
  test('to a review text goes below the PR', async () => {
    const gh = world()
    await reply(gh, 'review-6000000003', true)
    expect(gh.writes().map((c) => c.key)).toEqual([`POST ${API}/issues/7/comments`])
  })
  test('to a reply in a thread goes to the thread, and resolves it', async () => {
    const gh = world()
    expect((await reply(gh, `inline-${REPLY.id}`, true)).done).toBe(true)
    expect(gh.writes().map((c) => c.key)).toEqual([`POST ${API}/pulls/7/comments/${ROOT.id}/replies`, 'graphql ResolveThread'])
    expect(bodyOf(gh, 1).variables).toEqual({ id: THREAD.id })
  })
  test('already there: nothing is posted, and the thread is resolved', async () => {
    const gh = world()
    gh.rest('pulls/7/comments', [ROOT, { ...REPLY, user: OWNER, body: `Done\n\n${MARKER}` }, fixture('inline-comments')[2]])
    expect((await reply(gh, `inline-${ROOT.id}`, true)).done).toBe(true)
    expect(gh.writes().map((c) => c.key)).toEqual(['graphql ResolveThread'])
  })
  test('somebody else’s copy of the marker does not count', async () => {
    const gh = world()
    gh.rest('issues/7/comments', [{ ...COMMENT, body: MARKER }])
    await reply(gh, `issue-${COMMENT.id}`)
    expect(gh.writes()).toHaveLength(1)
  })
  test('a marker inside the text is taken out', async () => {
    const gh = world()
    await reply(gh, `issue-${COMMENT.id}`, false, 'a <!-- babysit:other --> b')
    expect(bodyOf(gh).body).toBe(`a  b\n\n${MARKER}`)
  })
  test('to a comment that is gone', async () => {
    const gh = world()
    expect(await reply(gh, 'issue-5')).toMatchObject({ done: false })
    expect(gh.writes()).toEqual([])
  })
  test('nothing is posted if the program cannot see whether it already did', async () => {
    const gh = world()
    gh.answer(`GET ${API}/issues/7/comments?per_page=100`, { status: 500, error: 'oops' })
    await expect(reply(gh, `inline-${ROOT.id}`)).rejects.toThrow('oops')
    expect(gh.writes()).toEqual([])
  })
  test('an action ID that would break the marker is refused', async () => {
    const gh = world()
    const action = { type: 'reply', commentId: `issue-${COMMENT.id}`, text: 'a', resolve: false } as const
    await expect(gh.forge.act({ ...gh.clone, pr: 7, actionId: 'a --> b', action }, gh.signal)).rejects.toThrow('action ID')
    expect(gh.writes()).toEqual([])
  })
})

describe('resolve', () => {
  const resolve = (node: Json) => {
    const gh = fakeGitHub()
    gh.answer('graphql Thread', { json: { data: { node } } })
    gh.answer('graphql ResolveThread', { json: { data: { resolveReviewThread: { thread: { isResolved: true } } } } })
    return { gh, result: act(gh, { type: 'resolve', threadId: 'T1' }) }
  }
  const node = { isResolved: false, pullRequest: { number: 7, repository: { nameWithOwner: REPO } } }
  test('a thread', async () => {
    const { gh, result } = resolve(node)
    expect((await result).done).toBe(true)
    expect(gh.writes()).toHaveLength(1)
  })
  test('one that is resolved', async () => {
    const { gh, result } = resolve({ ...node, isResolved: true })
    expect((await result).done).toBe(true)
    expect(gh.writes()).toEqual([])
  })
  test('one of another PR, or one that is gone', async () => {
    for (const other of [{ ...node, pullRequest: { ...node.pullRequest, number: 8 } }, null]) {
      const { gh, result } = resolve(other)
      expect((await result).done).toBe(false)
      expect(gh.writes()).toEqual([])
    }
  })
})

describe('dismiss_bot_review', () => {
  const BOT = { login: 'copilot-pull-request-reviewer[bot]', id: 175728472, type: 'Bot' }
  const PATH = `${API}/pulls/7/reviews/${BLOCK.id}`
  const dismiss = (review: Json, now = state()) => {
    const gh = withStates(now)
    gh.answer(`GET ${PATH}`, { json: { ...BLOCK, ...review } })
    gh.answer(`PUT ${PATH}/dismissals`, { json: {} })
    return { gh, result: act(gh, { type: 'dismiss_bot_review', reviewId: `review-${BLOCK.id}`, sha: HEAD }) }
  }
  test('of a bot', async () => {
    const { gh, result } = dismiss({ user: BOT })
    expect((await result).done).toBe(true)
    expect(bodyOf(gh)).toEqual({ message: `All review comments addressed in ${HEAD.slice(0, 7)}` })
  })
  test.each<[string, Json]>([['a person', {}], ['a deleted account', { user: null }]])('of %s is refused', async (_, review) => {
    const { gh, result } = dismiss(review)
    expect(await result).toMatchObject({ done: false, detail: expect.stringContaining('person') })
    expect(gh.writes()).toEqual([])
  })
  test('that no longer blocks is done', async () => {
    const { gh, result } = dismiss({ user: BOT, state: 'DISMISSED' })
    expect((await result).done).toBe(true)
    expect(gh.writes()).toEqual([])
  })
  test('for a commit that is no longer the head is refused', async () => {
    const { gh, result } = dismiss({ user: BOT }, state({ headRefOid: 'e'.repeat(40) }))
    expect((await result).done).toBe(false)
    expect(gh.writes()).toEqual([])
  })
  test('that is no review', async () =>
    expect((await act(withStates(state()), { type: 'dismiss_bot_review', reviewId: 'issue-1', sha: HEAD })).done).toBe(false))
})

describe('rerun_failed', () => {
  const rerun = (run: Json, runId = '52') => {
    const gh = fakeGitHub()
    gh.answer(`GET ${API}/actions/runs/52`, { json: { run_attempt: 1, status: 'completed', ...run } })
    gh.answer(`POST ${API}/actions/runs/52/rerun-failed-jobs`, { json: {} })
    return { gh, result: act(gh, { type: 'rerun_failed', runId, attempt: 1 }) }
  }
  test('starts the failed jobs again', async () => {
    const { gh, result } = rerun({})
    expect((await result).done).toBe(true)
    expect(gh.writes()).toHaveLength(1)
  })
  test('does nothing if that has already happened', async () => {
    const { gh, result } = rerun({ run_attempt: 2, status: 'in_progress' })
    expect((await result).done).toBe(true)
    expect(gh.writes()).toEqual([])
  })
  test.each<[string, Json, string]>([['a run that has not ended', { status: 'in_progress' }, '52'], ['no run ID', {}, '52/x']])(
    '%s', async (_, run, runId) => {
      const { gh, result } = rerun(run, runId)
      expect((await result).done).toBe(false)
      expect(gh.writes()).toEqual([])
    })
})

describe('close', () => {
  const close = (now = state(), comments: readonly Json[] = []) => {
    const gh = withStates(now)
    gh.rest('issues/7/comments', comments)
    gh.answer(`POST ${API}/issues/7/comments`, { json: {} })
    gh.answer(`PATCH ${API}/pulls/7`, { json: {} })
    return { gh, result: act(gh, { type: 'close', text: 'Replaced by #12.' }) }
  }
  test('says why, then closes', async () => {
    const { gh, result } = close()
    expect((await result).done).toBe(true)
    expect(gh.writes().map((c) => [c.key, JSON.parse(c.stdin)])).toEqual([
      [`POST ${API}/issues/7/comments`, { body: `Replaced by #12.\n\n${MARKER}` }],
      [`PATCH ${API}/pulls/7`, { state: 'closed' }],
    ])
  })
  test('says why only once', async () => {
    const { gh, result } = close(state(), [{ ...COMMENT, user: OWNER, body: `Replaced\n\n${MARKER}` }])
    await result
    expect(gh.writes().map((c) => c.key)).toEqual([`PATCH ${API}/pulls/7`])
  })
  test.each([['closed', state({ state: 'CLOSED' })], ['merged', MERGED]])('a %s PR stays as it is', async (_, now) => {
    const { gh, result } = close(now)
    expect((await result).done).toBe(true)
    expect(gh.writes()).toEqual([])
  })
})

describe('note_scope', () => {
  const note = (body: string | null) => {
    const gh = fakeGitHub()
    gh.answer(`GET ${API}/pulls/7`, { json: { body } })
    gh.answer(`PATCH ${API}/pulls/7`, { json: {} })
    return { gh, result: act(gh, { type: 'note_scope', text: 'Also split the class.' }) }
  }
  const NOTE = `## Scope expanded\n\nAlso split the class.\n\n${MARKER}`
  test('is added to the description', async () => {
    const { gh, result } = note('Adds a button.\r\n')
    expect((await result).done).toBe(true)
    expect(bodyOf(gh)).toEqual({ body: `Adds a button.\n\n${NOTE}` })
  })
  test('is the description if there was none', async () => {
    const { gh, result } = note(null)
    await result
    expect(bodyOf(gh)).toEqual({ body: NOTE })
  })
  test('is added once, also if somebody wrote below it', async () => {
    const { gh, result } = note(`a\n\n${NOTE}\n\nmore`)
    expect((await result).done).toBe(true)
    expect(gh.writes()).toEqual([])
  })
})
