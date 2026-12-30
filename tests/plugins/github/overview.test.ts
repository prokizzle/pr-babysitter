import { describe, expect, test } from 'vitest'
import { fakeGitHub, fixture, MAIN, RUNS, type FakeGitHub, type Json } from '../../fakes/github.js'

const CURSOR = 'page2'
const [GREEN, FORK, THIRD]: Json[] = fixture('overview').data.repository.pullRequests.nodes

const page = (nodes: readonly Json[], endCursor: string | null, remaining = 4000) => {
  const response = fixture('overview')
  response.data.rateLimit.remaining = remaining
  response.data.repository.pullRequests = { pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes }
  return { json: response }
}
// From the recorded PRs.
const manyPrs = (count: number): readonly Json[] =>
  Array.from({ length: count }, (_, i) => ({ ...[GREEN, FORK, THIRD][i % 3], number: i + 1 }))
const only = async (gh: FakeGitHub, over: Json) => {
  gh.answer('graphql Overview', page([{ ...GREEN, ...over }], null))
  return (await gh.overview()).prs[0]
}
const counts = (runs: Record<string, number>, statuses: Record<string, number> = {}) => {
  const list = (of: Record<string, number>) => Object.entries(of).map(([state, count]) => ({ state, count }))
  const totalCount = [...Object.values(runs), ...Object.values(statuses)].reduce((a, b) => a + b, 0)
  const contexts = { totalCount, checkRunCountsByState: list(runs), statusContextCountsByState: list(statuses) }
  return { statusCheckRollup: { contexts } }
}

describe('open PRs', () => {
  test('a quiet repo takes two requests', async () => {
    const gh = fakeGitHub()
    const { prs } = await gh.overview()
    expect(gh.keys().toSorted()).toEqual([RUNS, 'graphql Overview'])
    expect(prs[0]).toEqual({
      number: 7, title: 'feat: add a button', url: 'https://github.com/octo/app/pull/7', headSha: GREEN.headRefOid,
      headBranch: 'olga/button', baseBranch: 'main', draft: false, fromFork: false, mergeable: 'yes',
      reviewDecision: 'changes_requested', armed: true, failed: 0, pending: 0, total: 1, labels: { ok: true, value: ['bug'] },
      updatedAt: GREEN.updatedAt,
    })
    expect(prs[1]).toMatchObject({ number: 8, draft: true, fromFork: true, mergeable: 'no', reviewDecision: 'required',
      armed: false, total: 0 })
  })
  test('all 130 come back', async () => {
    const gh = fakeGitHub()
    const all = manyPrs(130)
    gh.answer('graphql Overview', page(all.slice(0, 100), CURSOR, 3999))
    gh.answer(`graphql Overview after=${CURSOR}`, page(all.slice(100), null, 3998))
    const { prs, rate } = await gh.overview()
    expect(prs.map((p) => p.number)).toEqual(all.map((p) => p.number))
    expect(rate.remaining).toBe(3998)
  })
  test('a failure on page 2 fails the read', async () => {
    const gh = fakeGitHub()
    gh.answer('graphql Overview', page(manyPrs(100), CURSOR))
    gh.answer(`graphql Overview after=${CURSOR}`, { error: 'something went wrong' })
    await expect(gh.overview()).rejects.toThrow('something went wrong')
  })
  test.each([
    ['a PR that GitHub left out', page([GREEN, null], null)],
    ['an answer with errors', { json: { ...page([GREEN], null).json, errors: [{ message: 'timed out' }] } }],
    ['an answer that is no JSON', { text: '<html>' }],
    ['a next page without its cursor', { json: (() => {
      const { json } = page([GREEN], null)
      json.data.repository.pullRequests.pageInfo.hasNextPage = true
      return json
    })() }],
  ])('%s fails the read', async (_, answer) => {
    const gh = fakeGitHub()
    gh.answer('graphql Overview', answer)
    await expect(gh.overview()).rejects.toThrow()
  })
  test('a page that is too much work for GitHub is asked for in smaller parts, and so is the next check', async () => {
    const gh = fakeGitHub()
    gh.answer('graphql Overview', [{ error: 'HTTP 502' }, page([GREEN], null)])
    expect((await gh.overview()).prs).toHaveLength(1)
    await gh.overview()
    const sizes = gh.calls().filter((c) => c.key === 'graphql Overview').map((c) => JSON.parse(c.stdin).variables.size)
    expect(sizes).toEqual([100, 50, 50])
  })
  test('a GitHub that stays down is asked only a few times', async () => {
    const gh = fakeGitHub()
    gh.answer('graphql Overview', { error: 'HTTP 502' })
    await expect(gh.overview()).rejects.toThrow('502')
    // The last one is free, and tells whether a rate limit is the reason.
    expect(gh.keys()).toEqual([...Array(3).fill('graphql Overview'), 'GET rate_limit'])
  })
  test('every call turns colors off', async () => {
    const gh = fakeGitHub()
    await gh.overview()
    for (const { env } of gh.calls()) expect(env).toEqual({ NO_COLOR: '1', CLICOLOR_FORCE: '0' })
  })
  test('a PR in the merge queue counts as armed, also without auto-merge', async () => {
    expect(await only(fakeGitHub(), { isInMergeQueue: true, autoMergeRequest: null })).toMatchObject({ armed: true })
    expect(await only(fakeGitHub(), { isInMergeQueue: false, autoMergeRequest: null })).toMatchObject({ armed: false })
  })
  test('labels that GitHub does not show in full are a failed read', async () => {
    const labels = (hasNextPage: boolean) => ({ pageInfo: { hasNextPage }, nodes: [{ name: 'bug' }] })
    expect(await only(fakeGitHub(), { labels: labels(false) })).toMatchObject({ labels: { ok: true, value: ['bug'] } })
    expect(await only(fakeGitHub(), { labels: labels(true) })).toMatchObject({ labels: { ok: false } })
    expect(await only(fakeGitHub(), { labels: null })).toMatchObject({ labels: { ok: false } })
  })
  test('unknown words are never good news', async () => {
    const gh = fakeGitHub()
    expect(await only(gh, { mergeable: 'MAYBE', reviewDecision: 'PONDERING' }))
      .toMatchObject({ mergeable: 'unknown', reviewDecision: 'required' })
    expect(await only(gh, { reviewDecision: null })).toMatchObject({ reviewDecision: 'none' })
  })
})

describe('the counts of checks', () => {
  test('passed ones are only in the total', async () => {
    const counted = counts({ SUCCESS: 2, NEUTRAL: 1, SKIPPED: 3 }, { SUCCESS: 1 })
    expect(await only(fakeGitHub(), counted)).toMatchObject({ failed: 0, pending: 0, total: 7 })
  })
  test('unfinished ones are pending', async () => {
    const runs = { QUEUED: 1, IN_PROGRESS: 1, WAITING: 1, PENDING: 1, REQUESTED: 1 }
    expect(await only(fakeGitHub(), counts(runs, { PENDING: 1, EXPECTED: 1 }))).toMatchObject({ failed: 0, pending: 7, total: 7 })
  })
  test('all others failed, unknown ones too', async () => {
    const runs = { FAILURE: 1, TIMED_OUT: 1, CANCELLED: 1, ACTION_REQUIRED: 1, STALE: 1, STARTUP_FAILURE: 1, NEW_WORD: 1 }
    expect(await only(fakeGitHub(), counts(runs, { ERROR: 1, FAILURE: 1 }))).toMatchObject({ failed: 9, pending: 0, total: 9 })
  })
  test('one that is in the total but in no count failed', async () => {
    const counted = counts({ SUCCESS: 1 })
    counted.statusCheckRollup.contexts.totalCount = 2
    expect(await only(fakeGitHub(), counted)).toMatchObject({ failed: 1, total: 2 })
  })
})

describe('the default branch', () => {
  const [RUN]: Json[] = fixture('runs').workflow_runs
  const health = async (runs: readonly Json[]) => {
    const gh = fakeGitHub()
    gh.answer(RUNS, { json: { total_count: runs.length, workflow_runs: runs } })
    return (await gh.overview()).health
  }
  const red = (over: Json = {}) => ({ ...RUN, conclusion: 'failure', ...over })
  test('is healthy', async () =>
    expect((await fakeGitHub().overview()).health).toEqual({ branch: 'main', sha: MAIN, red: [], pending: false, completed: true }))
  test('a failed push run is red', async () =>
    expect((await health([red()]))?.red).toEqual([{ workflow: RUN.name, url: RUN.html_url }]))
  test('only the latest run of a workflow counts', async () => {
    const old = red({ created_at: '2026-12-30T04:00:00Z' })
    expect((await health([RUN, old]))?.red).toEqual([])
    expect((await health([{ ...RUN, created_at: '2026-12-30T04:00:00Z' }, red()]))?.red).toHaveLength(1)
  })
  test('whether something still runs, and whether anything has completed, is told', async () => {
    const running = { ...RUN, workflow_id: 2, status: 'in_progress', conclusion: null }
    const later = { ...running, workflow_id: RUN.workflow_id, created_at: '2099-12-30T04:00:00Z' }
    expect(await health([])).toMatchObject({ red: [], pending: false, completed: false })
    expect(await health([RUN, running])).toMatchObject({ red: [], pending: true, completed: true })
    expect(await health([running])).toMatchObject({ red: [], pending: true, completed: false })
    // The first one says nothing about how the second one ends.
    expect(await health([red(), later])).toMatchObject({ red: [], pending: true, completed: false })
    expect(await health([red(), running])).toMatchObject({ red: [{ workflow: RUN.name }], pending: true })
  })
  test('two workflows with one name are two workflows', async () =>
    expect((await health([{ ...RUN, created_at: '2026-12-30T09:00:00Z' }, red({ workflow_id: 77 })]))?.red).toHaveLength(1))
  test('a workflow without an ID goes by its name', async () =>
    expect((await health([red({ workflow_id: null, name: 'A' }), red({ workflow_id: null, name: 'B' })]))?.red).toHaveLength(2))
  test('unfinished, skipped and neutral runs are not red', async () =>
    expect((await health([
      red({ status: 'in_progress', conclusion: null }), red({ workflow_id: 2, conclusion: 'skipped' }),
      red({ workflow_id: 3, conclusion: 'neutral' }),
    ]))?.red).toEqual([]))
  test('all pages are read', async () => {
    const gh = fakeGitHub()
    const many = Array.from({ length: 100 }, (_, i) => ({ ...RUN, workflow_id: i }))
    gh.answer(RUNS, { json: { total_count: 101, workflow_runs: many } })
    gh.answer(RUNS.replace(/1$/, '2'), { json: { total_count: 101, workflow_runs: [red({ workflow_id: 500 })] } })
    expect((await gh.overview()).health?.red).toHaveLength(1)
  })
  test('a failed read is not known, and the PRs still come', async () => {
    const gh = fakeGitHub()
    gh.answer(RUNS, { status: 403, error: 'no permission' })
    expect(await gh.overview()).toMatchObject({ health: null, prs: [{ number: 7 }, { number: 8 }, { number: 9 }] })
  })
  test('a repo without commits is never asked about an empty commit', async () => {
    const gh = fakeGitHub()
    const { json } = page([], null)
    json.data.repository.defaultBranchRef = null
    gh.answer('graphql Overview', { json })
    expect((await gh.overview()).health).toBeNull()
    expect(gh.keys()).toEqual(['graphql Overview'])
  })
})

describe('the rate limit', () => {
  const withHeaders = (remaining: string) => {
    const gh = fakeGitHub()
    const headers = { 'X-Ratelimit-Limit': '5000', 'X-Ratelimit-Remaining': remaining, 'X-Ratelimit-Reset': '1798627052' }
    gh.answer('graphql Overview', page([], null, 2000))
    gh.answer(RUNS, { json: fixture('runs'), headers })
    return gh.overview()
  }
  test('is the one of the two that is nearer to its end', async () => {
    expect((await withHeaders('100')).rate).toEqual({ remaining: 100, limit: 5000, resetsAt: 1_798_627_052_000 })
    expect((await withHeaders('4900')).rate).toMatchObject({ remaining: 2000 })
  })
  test('without headers it is the one of the query', async () =>
    expect((await fakeGitHub().overview()).rate).toMatchObject({ limit: 5000 }))
})

describe('a rate limit that is used up', () => {
  const RESET = 1_800_000_000
  const limits = (graphql: number, core: number) =>
    ({ json: { resources: { graphql: { limit: 5000, remaining: graphql, reset: RESET }, core: { limit: 5000, remaining: core, reset: RESET + 60 } } } })
  const failedWith = (gh: FakeGitHub) => gh.overview().then(() => null, (error: unknown) => error)
  const refused = { error: 'API rate limit already exceeded for user ID 1' }

  test.each([
    ['of GraphQL', limits(0, 4000), RESET],
    ['of REST', limits(4000, 0), RESET + 60],
    ['of both, so the later reset counts', limits(0, 0), RESET + 60],
  ])('%s is an error of its own, with the time of the reset', async (_, answer, reset) => {
    const gh = fakeGitHub()
    gh.answer('graphql Overview', refused)
    gh.answer('GET rate_limit', answer)
    expect(await failedWith(gh)).toMatchObject({ code: 'rate_limit', resetsAt: reset * 1000 })
  })
  test.each([['another failure', limits(1, 1)], ['a GitHub that does not say its limits', { error: 'no network' }]])('%s stays what it is', async (_, answer) => {
    const gh = fakeGitHub()
    gh.answer('graphql Overview', { error: 'something went wrong' })
    gh.answer('GET rate_limit', answer)
    const error = await failedWith(gh)
    expect(error).toMatchObject({ message: 'gh: something went wrong' })
    expect(error).not.toHaveProperty('resetsAt')
  })
  test('of REST alone is in the answer, although the PRs could be read', async () => {
    const gh = fakeGitHub()
    gh.answer(RUNS, { error: 'API rate limit exceeded', status: 403 })
    gh.answer('GET rate_limit', limits(4000, 0))
    expect(await gh.overview()).toMatchObject({ health: null, rate: { limit: 5000, remaining: 0, resetsAt: (RESET + 60) * 1000 } })
  })
})
