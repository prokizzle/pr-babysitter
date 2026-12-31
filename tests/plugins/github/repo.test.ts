import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { fakeGitHub, fixture, hasFile, REPO, type Json } from '../../fakes/github.js'

describe('the profile', () => {
  const profile = (over: Json = {}) => {
    const gh = fakeGitHub()
    const response = fixture('profile')
    Object.assign(response.data.repository, over)
    gh.answer('graphql Profile', { json: response })
    return { gh, profile: gh.forge.profile(gh.clone, gh.signal) }
  }
  const workflow = (text: string | null, isTruncated = false) => ({ object: { entries: [{ name: 'a.yml', object: { text, isTruncated } }] } })
  const noChecks = { pullRequests: { nodes: [{ statusCheckRollup: null, reviews: { nodes: [{ author: null }] } }] } }

  test('takes one request', async () => {
    const { gh, profile: asked } = profile()
    expect(await asked).toEqual({
      viewer: 'owner', methods: ['squash', 'rebase', 'merge'], reviewBots: ['copilot-pull-request-reviewer[bot]'],
      runsChecksOnPrs: true, recentPrsHadChecks: true, mergeQueue: false,
    })
    expect(gh.keys()).toEqual(['graphql Profile'])
  })
  test.each(['READ', 'TRIAGE', null])('without write access (%s) says what to do, for the whole repo at once', async (viewerPermission) =>
    await expect(profile({ viewerPermission }).profile).rejects.toThrow(/no write access to octo\/app.*Get write access.*babysit remove/))
  test('merge methods are those of the repo that no rule forbids', async () => {
    expect((await profile({ squashMergeAllowed: false }).profile).methods).toEqual(['rebase', 'merge'])
    const rules = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ parameters: {} }, { parameters: { allowedMergeMethods: ['MERGE'] } }] }
    expect((await profile({ defaultBranchRef: { rules } }).profile).methods).toEqual(['merge'])
  })
  describe('with branch rules on more than one page', () => {
    const rules = (allowed: string, endCursor: string | null) =>
      ({ rules: { pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes: [{ parameters: { allowedMergeMethods: allowed.split(' ') } }] } })
    const next = (defaultBranchRef: Json) => ({ json: { data: { repository: { defaultBranchRef } } } })
    test('every page counts', async () => {
      const { gh, profile: asked } = profile({ defaultBranchRef: rules('SQUASH REBASE MERGE', 'p2') })
      gh.answer('graphql BranchRules after=p2', next(rules('REBASE MERGE', 'p3')))
      gh.answer('graphql BranchRules after=p3', next(rules('MERGE SQUASH', null)))
      expect((await asked).methods).toEqual(['merge'])
    })
    test.each<[string, Json]>([
      ['fails', { error: 'HTTP 502' }],
      ['is gone', next(null)],
    ])('a page that %s fails the read', async (_, answer) => {
      const { gh, profile: asked } = profile({ defaultBranchRef: rules('MERGE', 'p2') })
      gh.answer('graphql BranchRules after=p2', answer)
      await expect(asked).rejects.toThrow()
    })
  })
  test('a merge queue', async () => expect((await profile({ mergeQueue: { id: 'MQ_1' } }).profile).mergeQueue).toBe(true))
  test('a repo without checks', async () =>
    expect(await profile({ ...noChecks, ...workflow('on: push\n# not for pull_request\n') }).profile)
      .toMatchObject({ runsChecksOnPrs: false, recentPrsHadChecks: false, reviewBots: [] }))
  test('a repo without workflows', async () => expect((await profile({ object: null }).profile).runsChecksOnPrs).toBe(false))
  test.each<[string, Json]>([
    ['on: [push, pull_request]', workflow('on: [push, pull_request]')],
    ['pull_request_target', workflow('on:\n  pull_request_target:\n')],
    ['a merge queue', workflow('on: merge_group')],
    ['a file that is cut short', workflow('name: x', true)],
    ['a file that is not text', workflow(null)],
  ])('checks may run on PRs: %s', async (_, over) => expect((await profile(over).profile).runsChecksOnPrs).toBe(true))
})

describe('identify', () => {
  test('asks gh in the clone', async () => {
    const gh = fakeGitHub()
    gh.answer('repo view', { json: { nameWithOwner: REPO, defaultBranchRef: { name: 'main' } } })
    expect(await gh.forge.identify({ path: gh.folder }, gh.signal)).toEqual({ repo: REPO, defaultBranch: 'main' })
  })
  test('a folder that is gone is an error that names it', async () => {
    const gh = fakeGitHub()
    await expect(gh.forge.identify({ path: '/no/such/clone' }, gh.signal)).rejects.toThrow('/no/such/clone')
  })
})

describe('merged', () => {
  test('names those that merged, in one request, and passes over issues and numbers that do not exist', async () => {
    const gh = fakeGitHub()
    const repository = { pr3: { state: 'MERGED' }, pr4: { state: 'OPEN' }, pr5: {}, pr99: null }
    const errors = [{ type: 'NOT_FOUND', path: ['repository', 'pr99'], message: 'Could not resolve' }]
    gh.answer('graphql Merged', { json: { data: { repository }, errors }, error: 'Could not resolve' })
    expect(await gh.forge.merged({ ...gh.clone, prs: [3, 4, 5, 99] }, gh.signal)).toEqual([3])
    expect(gh.keys()).toHaveLength(1)
  })
  test('another error is an error', async () => {
    const gh = fakeGitHub()
    gh.answer('graphql Merged', { json: { data: { repository: { pr3: null } }, errors: [{ type: 'FORBIDDEN', path: ['repository', 'pr3'], message: 'no' }] }, error: 'no' })
    await expect(gh.forge.merged({ ...gh.clone, prs: [3] }, gh.signal)).rejects.toThrow('no')
    gh.answer('graphql Merged', { json: { data: { repository: null }, errors: [{ type: 'NOT_FOUND', path: ['repository'], message: 'no repo' }] }, error: 'no repo' })
    await expect(gh.forge.merged({ ...gh.clone, prs: [3] }, gh.signal)).rejects.toThrow('no repo')
  })
  test('nothing to ask takes no request, and many are asked in parts', async () => {
    const gh = fakeGitHub()
    expect(await gh.forge.merged({ ...gh.clone, prs: [] }, gh.signal)).toEqual([])
    expect(gh.keys()).toEqual([])
    gh.answer('graphql Merged', { json: { data: { repository: Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`pr${i + 1}`, { state: 'MERGED' }])) } } })
    expect(await gh.forge.merged({ ...gh.clone, prs: Array.from({ length: 150 }, (_, i) => i + 1) }, gh.signal)).toHaveLength(150)
    expect(gh.keys()).toHaveLength(2)
  })
})

describe('readFile', () => {
  const read = async (object: Json) => {
    const gh = fakeGitHub()
    gh.answer('graphql ReadFile', { json: { data: { repository: { object } } } })
    const answer = await gh.forge.readFile({ ...gh.clone, file: '.babysit.toml' }, gh.signal)
    expect(JSON.parse(gh.calls()[0]?.stdin ?? '').variables.expression).toBe('HEAD:.babysit.toml')
    return answer
  }
  test('from the default branch', async () =>
    expect(await read({ __typename: 'Blob', text: 'merge = "never"', isTruncated: false })).toEqual({ text: 'merge = "never"' }))
  test('no such file', async () => expect(await read(null)).toEqual({ text: null }))
  test.each<[string, Json]>([
    ['a folder', { __typename: 'Tree' }],
    ['a binary file', { __typename: 'Blob', text: null, isTruncated: false }],
    ['a file that is cut short', { __typename: 'Blob', text: 'a', isTruncated: true }],
  ])('%s is an error, not a missing file', async (_, object) => await expect(read(object)).rejects.toThrow('.babysit.toml'))
  test('a repo that is gone is an error, not a missing file', async () => {
    const gh = fakeGitHub()
    gh.answer('graphql ReadFile', { json: { data: { repository: null }, errors: [{ type: 'NOT_FOUND', path: ['repository'], message: 'gone' }] }, error: 'gone' })
    await expect(gh.forge.readFile({ ...gh.clone, file: 'a' }, gh.signal)).rejects.toThrow('gone')
  })
})

describe('saveLog', () => {
  test('writes the log of the failed jobs, for the owner’s eyes only', async () => {
    const gh = fakeGitHub()
    const dest = join(gh.folder, 'run.log')
    gh.answer('run view', { text: 'test\terror: é\n' })
    expect(await gh.forge.saveLog({ ...gh.clone, runId: '52', dest }, gh.signal)).toEqual({ bytes: 15 })
    expect(readFileSync(dest, 'utf8')).toBe('test\terror: é\n')
    expect(gh.calls()[0]?.args).toEqual(['run', 'view', '52', '--repo', REPO, '--log-failed'])
  })
  test('a failure leaves no file', async () => {
    const gh = fakeGitHub()
    const dest = join(gh.folder, 'run.log')
    gh.answer('run view', { text: 'half', error: 'log not found' })
    await expect(gh.forge.saveLog({ ...gh.clone, runId: '52', dest }, gh.signal)).rejects.toThrow('log not found')
    expect(hasFile(dest)).toBe(false)
  })
  test('a run ID that is an option is refused', async () => {
    const gh = fakeGitHub()
    await expect(gh.forge.saveLog({ ...gh.clone, runId: '--web', dest: '/x' }, gh.signal)).rejects.toThrow('--web')
    expect(gh.keys()).toEqual([])
  })
})

describe('check', () => {
  test('all is there', async () => {
    const gh = fakeGitHub()
    gh.answer('GET user', { json: { login: 'owner' } })
    gh.answer('--version', { text: 'gh version 2' })
    expect(await gh.forge.check({}, gh.signal)).toEqual({ ok: true, problems: [] })
  })
  test('no login', async () => {
    const gh = fakeGitHub()
    gh.answer('--version', { text: 'gh version 2' })
    gh.answer('GET user', { status: 401, error: 'Bad credentials' })
    const { ok, problems } = await gh.forge.check({}, gh.signal)
    expect(ok).toBe(false)
    // Without the words of gh, because doctor shows this and the journal keeps it.
    expect(problems).toEqual([{ what: 'gh has no login that GitHub accepts', fix: 'Log in: gh auth login' }])
  })
  test('no login at all', async () => {
    const gh = fakeGitHub()
    gh.answer('--version', { text: 'gh version 2' })
    gh.answer('GET user', { error: 'To get started with GitHub CLI, please run:  gh auth login' })
    expect((await gh.forge.check({}, gh.signal)).problems).toEqual([{ what: 'gh has no login that GitHub accepts', fix: 'Log in: gh auth login' }])
  })
  test('no answer is not taken for a missing login', async () => {
    const gh = fakeGitHub()
    gh.answer('--version', { text: 'gh version 2' })
    gh.answer('GET user', { error: 'error connecting to api.github.com as olga' })
    expect((await gh.forge.check({}, gh.signal)).problems).toEqual([
      { what: 'GitHub did not say whether it accepts the login of gh', fix: 'Check the network. Then look at: gh auth status' },
    ])
  })
})
