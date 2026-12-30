import { execFileSync } from 'node:child_process'
import { describe, expect, test } from 'vitest'
import { replaces } from '../../../src/plugins/github/superseded.js'
import { FORGE_METHODS } from '../../../src/protocol/forge.js'
import {
  ACTIVITY, API, DIFF, fakeGitHub, fixture, freshness, HEAD, MAIN, permission, prIn, REPO, valueOf, type Json,
} from '../../fakes/github.js'

const at = (time: string) => Date.parse(time)
const OLD_SHA = 'e'.repeat(40)

describe('the PR itself', () => {
  test('recorded answers give valid facts', async () => {
    const facts = await fakeGitHub().facts()
    expect(FORGE_METHODS.facts.result.parse(facts)).toEqual(facts)
    expect(facts).toMatchObject({
      number: 7, state: 'open', headSha: HEAD, baseSha: MAIN, author: { login: 'olga', kind: 'person', canWrite: true },
      fromFork: false, behindBase: false, mustBeCurrent: false, canPush: true, supersededBy: null,
      dependencyUpdate: { ok: true, value: null }, readySince: at('2026-12-14T18:15:08Z'),
      autoMerge: { at: at('2026-12-14T18:40:51Z'), by: { login: 'olga', kind: 'person', canWrite: true } },
    })
  })
  test('it is ready since it was opened, if it never was a draft', async () => {
    const gh = fakeGitHub()
    gh.pr({ timelineItems: { nodes: [] } })
    expect((await gh.facts()).readySince).toBe(at('2026-12-14T17:51:36Z'))
  })
  test.each([['MERGED', 'merged'], ['CLOSED', 'closed']])('%s', async (state, expected) => {
    const gh = fakeGitHub()
    gh.pr({ state, autoMergeRequest: null })
    expect(await gh.facts()).toMatchObject({ state: expected, autoMerge: null, armed: false })
  })
  test('in the merge queue without auto-merge', async () => {
    const gh = fakeGitHub()
    gh.pr({ isInMergeQueue: true, autoMergeRequest: null })
    expect(await gh.facts()).toMatchObject({ armed: true, autoMerge: null })
  })
  test('nobody knows who turned auto-merge on: that must not settle a hold as a person would', async () => {
    const gh = fakeGitHub()
    gh.pr({ autoMergeRequest: { enabledAt: '2026-12-14T18:40:51Z', enabledBy: null } })
    expect((await gh.facts()).autoMerge?.by.kind).toBe('bot')
  })
  test('a deleted author has no rights', async () => {
    const gh = fakeGitHub()
    gh.pr({ author: null })
    expect((await gh.facts()).author).toEqual({ login: 'ghost', kind: 'person', canWrite: false })
    expect(gh.keys()).not.toContain(permission('ghost'))
  })
  test('a PR that cannot be read is an error', async () => {
    const gh = fakeGitHub()
    gh.answer('graphql PullRequest', { error: 'HTTP 502' })
    await expect(gh.facts()).rejects.toThrow('502')
  })
  test('a push during the read is an error, because the facts are then about two commits', async () => {
    const gh = fakeGitHub()
    gh.answer('graphql Freshness', { json: freshness(OLD_SHA, 0) })
    await expect(gh.facts()).rejects.toThrow('changed while it was read')
  })
})

describe('the base branch', () => {
  test('is behind', async () => {
    const gh = fakeGitHub()
    gh.answer('graphql Freshness', { json: freshness(HEAD, 3) })
    expect((await gh.facts()).behindBase).toBe(true)
  })
  const rules = (over: Json) => ({ baseRef: { ...prIn(fixture('pull-request')).baseRef, ...over } })
  const rule = (over: Json) => ({ type: 'REQUIRED_STATUS_CHECKS', repositoryRuleset: null, parameters: null, ...over })
  const NO_MORE = { hasNextPage: false, endCursor: null }
  test.each<[string, Json]>([
    ['GitHub says so', { mergeStateStatus: 'BEHIND' }],
    ['a branch rule asks for it', rules({ branchProtectionRule: { requiresStrictStatusChecks: true } })],
    ['a ruleset asks for it', rules({ rules: { pageInfo: NO_MORE, nodes: [rule({}),
      rule({ parameters: { strictRequiredStatusChecksPolicy: true } })] } })],
    ['there are more rules than were read', rules({ rules: { pageInfo: { hasNextPage: true, endCursor: 'x' }, nodes: [] } })],
  ])('must be current if %s', async (_, over) => {
    const gh = fakeGitHub()
    gh.pr(over)
    expect((await gh.facts()).mustBeCurrent).toBe(true)
  })
  test('is gone', async () => {
    const gh = fakeGitHub()
    gh.pr({ baseRef: null })
    const answer = freshness(HEAD, 0)
    prIn(answer).baseRef = null
    gh.answer('graphql Freshness', { json: answer })
    expect(await gh.facts()).toMatchObject({ baseSha: prIn(fixture('pull-request')).baseRefOid, behindBase: false })
  })
})

describe('who can push', () => {
  const fork = { isCrossRepository: true, headRepository: { nameWithOwner: 'sam/app', viewerPermission: 'READ' } }
  test.each<[string, Json, boolean]>([
    ['own repo without write access', { headRepository: { nameWithOwner: REPO, viewerPermission: 'READ' } }, false],
    ['a closed fork', fork, false],
    ['a fork that lets maintainers edit', { ...fork, maintainerCanModify: true }, true],
    ['a fork of the viewer', { ...fork, headRepository: { ...fork.headRepository, viewerPermission: 'ADMIN' } }, true],
    ['a deleted fork', { isCrossRepository: true, headRepository: null, maintainerCanModify: true }, false],
  ])('%s', async (_, over, canPush) => {
    const gh = fakeGitHub()
    gh.pr(over)
    expect((await gh.facts()).canPush).toBe(canPush)
  })
  test.each<[string, Json]>([
    ['that lets maintainers edit', { ...fork, maintainerCanModify: true }],
    ['of the viewer', { ...fork, headRepository: { ...fork.headRepository, viewerPermission: 'ADMIN' } }],
  ])('not to a fork %s if the viewer cannot write to the base repo', async (_, over) => {
    for (const viewerPermission of ['READ', 'TRIAGE', null]) {
      const gh = fakeGitHub()
      const response = fixture('pull-request')
      Object.assign(prIn(response), over)
      response.data.repository.viewerPermission = viewerPermission
      gh.answer('graphql PullRequest', { json: response })
      expect((await gh.facts()).canPush).toBe(false)
    }
  })
})

describe('write access', () => {
  test.each([['admin', true], ['write', true], ['read', false], ['none', false]])('%s', async (level, canWrite) => {
    const gh = fakeGitHub()
    gh.answer(permission('olga'), { json: { permission: level } })
    expect((await gh.facts()).author.canWrite).toBe(canWrite)
  })
  test('an account that GitHub does not find has none', async () => {
    const gh = fakeGitHub()
    gh.answer(permission('olga'), { status: 404, error: 'Not Found' })
    const facts = await gh.facts()
    expect(facts.author.canWrite).toBe(false)
    expect(valueOf(facts.comments).filter((c) => c.author.login === 'olga').every((c) => !c.author.canWrite)).toBe(true)
  })
  const DOWN = { status: 502, error: 'Bad gateway' }
  test('what cannot be read is not a no: the comments and reviews of that person were not read', async () => {
    const gh = fakeGitHub()
    gh.answer(permission('rita'), DOWN)
    const failed = { ok: false, reason: expect.stringMatching(/rita.*502/) }
    expect(await gh.facts()).toMatchObject({ author: { login: 'olga', canWrite: true }, comments: failed, reviews: failed, pushes: { ok: true } })
  })
  test('nor were the pushes', async () => {
    const gh = fakeGitHub()
    gh.answer(ACTIVITY, { pages: [fixture('activity').map((e: Json) => ({ ...e, actor: { ...e.actor, login: 'paul' } }))] })
    gh.answer(permission('paul'), DOWN)
    expect(await gh.facts()).toMatchObject({ comments: { ok: true }, pushes: { ok: false, reason: expect.stringMatching(/paul.*502/) } })
  })
  test('one person who cannot be read says nothing about the next, however many there are', async () => {
    const gh = fakeGitHub()
    const [first]: Json[] = fixture('issue-comments')
    const people = Array.from({ length: 8 }, (_, n) => `p${n}`)
    gh.rest('issues/7/comments', people.map((login, n) => ({ ...first, id: 900 + n, user: { ...first.user, login } })))
    gh.answer(ACTIVITY, { pages: [fixture('activity').map((e: Json) => ({ ...e, actor: { ...e.actor, login: 'paul' } }))] })
    people.forEach((login) => gh.answer(permission(login), DOWN))
    gh.answer(permission('paul'), { json: { permission: 'write' } })
    expect(await gh.facts()).toMatchObject({ comments: { ok: false }, pushes: { ok: true } })
  })
  test.each<[string, Json]>([
    ['the author', {}],
    ['who turned auto-merge on', { author: null }],
  ])('without the rights of %s, nothing is known', async (_, over) => {
    const gh = fakeGitHub()
    gh.pr(over)
    gh.answer(permission('olga'), DOWN)
    await expect(gh.facts()).rejects.toThrow('502')
  })
  test('a login that may not ask who can write is told what to do', async () => {
    const gh = fakeGitHub()
    gh.answer(permission('olga'), { status: 403, error: 'Must have push access to view collaborator permission.' })
    await expect(gh.facts()).rejects.toThrow(/no write access to octo\/app.*Get write access.*babysit remove/)
  })
  test('a rate limit is not taken for that', async () => {
    const gh = fakeGitHub()
    gh.answer(permission('olga'), { status: 403, error: 'API rate limit exceeded' })
    await expect(gh.facts()).rejects.toThrow('rate limit')
  })
  test('each person is asked about once, and a bot only as the author', async () => {
    const gh = fakeGitHub()
    await gh.facts()
    expect(gh.keys().filter((k) => k.includes('/collaborators/')).toSorted()).toEqual([permission('olga'), permission('rita')])
  })
  test('a bot that opened the PR', async () => {
    const gh = fakeGitHub()
    gh.pr({ author: { __typename: 'Bot', login: 'releaser', databaseId: 5 } })
    gh.answer(permission('releaser%5Bbot%5D'), { json: { permission: 'write' } })
    expect((await gh.facts()).author).toEqual({ login: 'releaser[bot]', kind: 'bot', canWrite: true })
  })
})

describe('pushes', () => {
  const [LAST, EARLIER, CREATED]: Json[] = fixture('activity')
  test('the last push is the time of the entry for the head, not of a commit', async () => {
    const facts = await fakeGitHub().facts()
    expect(facts.lastPushAt).toBe(at(LAST.timestamp))
    expect(valueOf(facts.pushes).map((p) => [p.by.login, p.sha])).toEqual([LAST, EARLIER, CREATED].map((e) => ['olga', e.after]))
  })
  test('a commit that was pushed twice counts from the later time', async () => {
    const gh = fakeGitHub()
    const again = { ...LAST, timestamp: '2026-12-29T00:00:00Z', activity_type: 'force_push' }
    gh.answer(ACTIVITY, { pages: [[LAST], [again, EARLIER]] })
    expect((await gh.facts()).lastPushAt).toBe(at(again.timestamp))
  })
  test('pushes from before the branch was made again belong to another PR', async () => {
    const gh = fakeGitHub()
    const before = [{ ...CREATED, activity_type: 'branch_deletion', after: '0'.repeat(40), timestamp: '2026-12-01T02:00:00Z' },
      { ...EARLIER, actor: { login: 'rita', type: 'User', id: 1002 }, timestamp: '2026-12-01T01:00:00Z' }]
    gh.answer(ACTIVITY, { pages: [[LAST, EARLIER, CREATED, ...before]] })
    expect(valueOf((await gh.facts()).pushes).map((p) => p.by.login)).toEqual(['olga', 'olga', 'olga'])
  })
  test('a push of nobody is a person without rights', async () => {
    const gh = fakeGitHub()
    gh.answer(ACTIVITY, { pages: [[{ ...LAST, actor: null }]] })
    expect(valueOf((await gh.facts()).pushes)[0]?.by).toEqual({ login: 'ghost', kind: 'person', canWrite: false })
  })
  test.each([
    ['refused', { status: 403, error: 'no access' }],
    ['a list without the head', { pages: [[EARLIER]] }],
    ['an empty list', { pages: [[]] }],
  ])('%s is a failed read', async (_, answer) => {
    const gh = fakeGitHub()
    gh.answer(ACTIVITY, answer)
    expect(await gh.facts()).toMatchObject({ lastPushAt: null, pushes: { ok: false } })
  })
  test('those of a fork are read there', async () => {
    const gh = fakeGitHub()
    gh.pr({ isCrossRepository: true, headRefName: 'a b/#1', headRepository: { nameWithOwner: 'sam/app', viewerPermission: 'READ' } })
    gh.answer('GET repos/sam/app/activity?ref=refs/heads/a%20b%2F%231&per_page=100', { pages: [[LAST]] })
    expect((await gh.facts()).lastPushAt).toBe(at(LAST.timestamp))
  })
  test('a deleted fork has none', async () => {
    const gh = fakeGitHub()
    gh.pr({ isCrossRepository: true, headRepository: null })
    expect(await gh.facts()).toMatchObject({ lastPushAt: null, pushes: { ok: false } })
  })
})

describe('checks', () => {
  const contexts = (nodes: readonly Json[], endCursor: string | null = null) => {
    const response = fixture('checks')
    prIn(response).statusCheckRollup.contexts = { pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes }
    return { json: response }
  }
  const [, ACTION, STATUS]: Json[] = prIn(fixture('checks')).statusCheckRollup.contexts.nodes
  const states = async (nodes: readonly Json[]) => {
    const gh = fakeGitHub()
    gh.answer('graphql Checks', contexts(nodes))
    return valueOf((await gh.facts()).checks).map((c) => c.state)
  }
  test('a run of GitHub Actions can be started again, others cannot', async () => {
    expect(valueOf((await fakeGitHub().facts()).checks)).toEqual([
      { name: 'license/cla', state: 'passed', runId: null, attempt: null, link: 'https://cla.example/7' },
      { name: 'CI / test', state: 'passed', runId: '52000000001', attempt: 1, link: ACTION.detailsUrl },
      { name: 'deploy/preview', state: 'passed', runId: null, attempt: null, link: 'https://deploy.example/7' },
    ])
  })
  test('passed', async () =>
    expect(await states(['SUCCESS', 'NEUTRAL', 'SKIPPED'].map((conclusion) => ({ ...ACTION, conclusion })))).toEqual(['passed', 'passed', 'passed']))
  test('pending', async () => {
    const runs = ['QUEUED', 'IN_PROGRESS', 'NEW_WORD'].map((status) => ({ ...ACTION, status, conclusion: null }))
    const statuses = ['PENDING', 'EXPECTED'].map((state) => ({ ...STATUS, state }))
    expect(new Set(await states([...runs, ...statuses]))).toEqual(new Set(['pending']))
  })
  test('failed', async () => {
    const runs = ['FAILURE', 'CANCELLED', 'STALE', 'NEW_WORD', null].map((conclusion) => ({ ...ACTION, conclusion }))
    const statuses = ['ERROR', 'FAILURE', 'NEW_WORD'].map((state) => ({ ...STATUS, state }))
    expect(new Set(await states([...runs, ...statuses]))).toEqual(new Set(['failed']))
  })
  test('all pages', async () => {
    const gh = fakeGitHub()
    gh.answer('graphql Checks', contexts(Array.from({ length: 100 }, () => ACTION), 'more'))
    gh.answer('graphql Checks after=more', contexts([{ ...ACTION, conclusion: 'FAILURE' }]))
    expect(valueOf((await gh.facts()).checks).at(-1)?.state).toBe('failed')
    gh.answer('graphql Checks after=more', { error: 'HTTP 502' })
    expect((await gh.facts()).checks).toMatchObject({ ok: false, reason: expect.stringContaining('502') })
  })
  test('none', async () => {
    const gh = fakeGitHub()
    const response = fixture('checks')
    prIn(response).statusCheckRollup = null
    gh.answer('graphql Checks', { json: response })
    expect(valueOf((await gh.facts()).checks)).toEqual([])
  })
})

describe('changed files', () => {
  test('with their patches', async () =>
    expect(valueOf((await fakeGitHub().facts()).files)).toEqual([
      { path: 'src/app.ts', status: 'modified', patch: '@@ -1 +1 @@\n-const size = 1\n+const size = 2' },
      { path: 'docs/button.png', status: 'added', patch: null },
    ]))
  test('a list that GitHub cut short is a failed read', async () => {
    const gh = fakeGitHub()
    gh.pr({ changedFiles: 3001 })
    expect((await gh.facts()).files).toMatchObject({ ok: false, reason: expect.stringContaining('3001') })
  })
  test('a failure on page 2 is a failed read', async () => {
    const gh = fakeGitHub()
    gh.answer(`GET ${API}/pulls/7/files?per_page=100`, { pages: [fixture('files')], error: 'HTTP 500', status: 500 })
    expect((await gh.facts()).files).toMatchObject({ ok: false })
  })
  test('the patch ID is that of git, and does not depend on line numbers', async () => {
    const gh = fakeGitHub()
    const expected = execFileSync('git', ['patch-id', '--stable'], { input: DIFF, encoding: 'utf8' }).split(' ')[0]
    expect((await gh.facts()).patchId).toBe(expected)
    gh.answer(`GET ${API}/pulls/7`, { text: DIFF.replace('-1 +1', '-40 +40') })
    expect((await gh.facts()).patchId).toBe(expected)
  })
  test('no patch ID for a diff that is too large or empty', async () => {
    const gh = fakeGitHub()
    gh.answer(`GET ${API}/pulls/7`, { status: 406, error: 'Sorry, the diff exceeded the maximum number of files (300).' })
    expect((await gh.facts()).patchId).toBeNull()
    gh.answer(`GET ${API}/pulls/7`, { text: '' })
    expect((await gh.facts()).patchId).toBeNull()
  })
  test('a diff that fails for another reason is an error, not a changed patch', async () => {
    const gh = fakeGitHub()
    gh.answer(`GET ${API}/pulls/7`, { status: 500, error: 'oops' })
    await expect(gh.facts()).rejects.toThrow('oops')
  })
})

describe('a newer PR that replaces this one', () => {
  const NEWER: Json = prIn(fixture('references')).timelineItems.nodes[0].source
  const supersededBy = async (...sources: readonly Json[]) => {
    const gh = fakeGitHub()
    const response = fixture('references')
    prIn(response).timelineItems.nodes = sources.map((source) => ({ source }))
    gh.answer('graphql References', { json: response })
    return (await gh.facts()).supersededBy
  }
  test('open or merged, by an author with write access', async () => {
    expect(await supersededBy(NEWER)).toBe(12)
    expect(await supersededBy({ ...NEWER, state: 'MERGED', body: `This supersedes https://github.com/${REPO}/pull/7` })).toBe(12)
    expect(await supersededBy({ ...NEWER, title: 'Button v2 (replaces octo/app#7)', body: '' })).toBe(12)
    expect(await supersededBy(NEWER, { ...NEWER, number: 15 }, { ...NEWER, number: 14 })).toBe(15)
  })
  test.each<[string, Json]>([
    ['closed', { state: 'CLOSED' }],
    ['by a stranger', { author: { __typename: 'User', login: 'sam' } }],
    ['by nobody', { author: null }],
    ['older', { number: 6 }],
    ['of another repo', { repository: { nameWithOwner: 'sam/app' } }],
    ['about another PR', { body: 'Replaces #71. See #7.' }],
    ['about a PR elsewhere', { body: 'Replaces sam/app#7' }],
    ['that only names it', { body: 'Builds on #7' }],
    ['without a text', { body: '' }],
  ])('not one %s', async (_, over) => expect(await supersededBy({ ...NEWER, ...over })).toBeNull())
  test.each(['Replaces: #7', 'Superseding\r\n\r\n#7', 'replaces : #7'])('written as %j', async (body) =>
    expect(await supersededBy({ ...NEWER, body })).toBe(12))
  test('an issue that names this one is not one', async () =>
    expect(await supersededBy({ __typename: 'Issue' })).toBeNull())
  test.each<[string, Json]>([
    ['without a text', { body: null }],
    ['without a number', { number: undefined }],
    ['without a state', { state: undefined }],
  ])('an unexpected answer, a PR %s, is an error and not "no newer PR"', async (_, over) =>
    await expect(supersededBy({ ...NEWER, ...over })).rejects.toThrow('unexpected answer'))
  test('a long run of spaces takes no time, also from an author with write access', () => {
    const start = performance.now()
    expect(replaces({ title: '', body: `replaces${' '.repeat(65_000)}` }, REPO, 7)).toBe(false)
    expect(replaces({ title: '', body: 'replaces  '.repeat(6_500) }, REPO, 7)).toBe(false)
    expect(performance.now() - start).toBeLessThan(1000)
  })
  test('is not "none" if the rights of its author cannot be read', async () => {
    const gh = fakeGitHub()
    gh.answer('graphql References', { json: fixture('references') })
    gh.answer(permission(NEWER.author.login), { status: 502, error: 'Bad gateway' })
    await expect(gh.facts()).rejects.toThrow('502')
  })
  test('on any page', async () => {
    const gh = fakeGitHub()
    const first = fixture('references')
    prIn(first).timelineItems = { pageInfo: { hasNextPage: true, endCursor: 'more' }, nodes: [] }
    gh.answer('graphql References', { json: first })
    gh.answer('graphql References after=more', { json: fixture('references') })
    expect((await gh.facts()).supersededBy).toBe(12)
  })
})
