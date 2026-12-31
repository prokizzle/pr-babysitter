// Which PR the base branch belongs to, and which branches belong to none because they stay.
import { describe, expect, test } from 'vitest'
import { fakeGitHub, fixture, prIn, type Json } from '../../fakes/github.js'

const ASKED = 'graphql PrsOfBranch'
const page = (nodes: readonly Json[], endCursor: string | null = null) =>
  ({ json: { data: { repository: { pullRequests: { pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes } } } } })
const pr = (number: number, state: string, isCrossRepository = false) => ({ number, state, isCrossRepository })
const base = (over: Json = {}) => ({
  baseRefName: 'feature-1',
  baseRef: { ...prIn(fixture('pull-request')).baseRef, rules: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] }, ...over },
})
const onBase = (over: Json, ...pages: readonly Json[]) => {
  const gh = fakeGitHub()
  gh.pr(base(over))
  gh.answer(ASKED, page(pages))
  return gh
}
const rule = (type: string, include: readonly string[] = ['~ALL']) => ({
  rules: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ type, repositoryRuleset: { conditions: { refName: { include } } }, parameters: null }] },
})
const classic = (over: Json) => ({ refUpdateRule: { pattern: '*', requiredApprovingReviewCount: null, requiredStatusCheckContexts: null, ...over } })

describe('the PR of the base branch', () => {
  test.each<[string, readonly Json[], Json]>([
    ['is the one that is open', [pr(5, 'CLOSED'), pr(3, 'OPEN'), pr(2, 'MERGED')], { number: 3, isOpen: true }],
    ['is the newest that has ended', [pr(5, 'CLOSED'), pr(2, 'MERGED')], { number: 5, isOpen: false }],
    ['is never one of a fork', [pr(6, 'OPEN', true), pr(5, 'MERGED', true)], null],
    ['does not have to exist', [], null],
  ])('%s', async (_, prs, expected) => {
    const gh = onBase({}, ...prs)
    expect((await gh.facts()).basePr).toEqual(expected)
    const asked = gh.calls().find((c) => c.key === ASKED)
    expect(JSON.parse(asked?.stdin ?? '{}').variables).toMatchObject({ branch: 'feature-1' })
  })
  test('is looked for on every page', async () => {
    const gh = onBase({})
    gh.answer(ASKED, page([pr(9, 'CLOSED', true)], 'more'))
    gh.answer(`${ASKED} after=more`, page([pr(1, 'MERGED')]))
    expect((await gh.facts()).basePr).toEqual({ number: 1, isOpen: false })
  })
  test.each<[string, Json]>([
    ['fails', { error: 'HTTP 502' }],
    ['has a state that nobody knows', page([pr(1, 'NEW_WORD')])],
  ])('is never a guess: a read that %s is an error', async (_, answer) => {
    const gh = onBase({})
    gh.answer(ASKED, answer)
    await expect(gh.facts()).rejects.toThrow()
  })
})

describe('a branch that stays', () => {
  test('is the default branch, and is not asked about', async () => {
    const gh = fakeGitHub()
    expect((await gh.facts()).basePr).toBeNull()
    expect(gh.keys()).not.toContain(ASKED)
  })
  test.each<[string, Json]>([
    ['by its name', classic({ pattern: 'feature-1' })],
    ['by a narrower pattern that asks for reviews', classic({ pattern: 'feature-*', requiredApprovingReviewCount: 1 })],
    ['by a narrower pattern that asks for checks', classic({ pattern: 'feature-*', requiredStatusCheckContexts: ['test'] })],
    ['by a ruleset that names it', rule('DELETION', ['refs/heads/feature-1'])],
    ['by a ruleset that names it beside all branches', rule('DELETION', ['~ALL', 'refs/heads/feature-1'])],
    ['by a ruleset with a narrower pattern that asks for a PR', rule('PULL_REQUEST', ['refs/heads/release/*', 'refs/heads/feature-*'])],
  ])('is one that is protected %s', async (_, over) =>
    expect((await onBase(over, pr(1, 'MERGED')).facts()).basePr).toBeNull())
  // Such rules hold for the branch of every PR, or ask for nothing that a work branch cannot have.
  test.each<[string, Json]>([
    ['a pattern for all branches', classic({ requiredStatusCheckContexts: [] })],
    ...['*', '**', '**/*'].flatMap((pattern): [string, Json][] => [
      [`the pattern ${pattern} that asks for reviews`, classic({ pattern, requiredApprovingReviewCount: 1 })],
      [`the pattern ${pattern} that asks for checks`, classic({ pattern, requiredStatusCheckContexts: ['test'] })],
      [`a ruleset for ${pattern} that asks for a PR`, rule('PULL_REQUEST', [`refs/heads/${pattern}`])],
    ]),
    ['a ruleset for all branches', rule('DELETION')],
    ['a ruleset for all branches that asks for a PR', rule('PULL_REQUEST')],
    ['a ruleset for all branches and some more', rule('PULL_REQUEST', ['refs/heads/release/*', '~ALL'])],
    ['a narrower pattern that asks for nothing', classic({ pattern: 'feature-*' })],
    ['a ruleset without names', { rules: { ...rule('DELETION').rules, nodes: [{ type: 'DELETION', repositoryRuleset: { conditions: { refName: null } }, parameters: null }] } }],
    ['no rules at all', { rules: null }],
  ])('is not one because of %s', async (_, over) =>
    expect((await onBase(over, pr(1, 'MERGED')).facts()).basePr).toEqual({ number: 1, isOpen: false }))
  test('is not known by a ruleset that the organization does not show', async () => {
    const gh = onBase({}, pr(1, 'MERGED'))
    const response = fixture('pull-request')
    Object.assign(prIn(response), base({ rules: { ...rule('DELETION').rules, nodes: [{ type: 'DELETION', repositoryRuleset: null, parameters: null }] } }))
    const path = ['repository', 'pullRequest', 'baseRef', 'rules', 'nodes', 0, 'repositoryRuleset']
    gh.answer('graphql PullRequest', { json: { ...response, errors: [{ type: 'FORBIDDEN', path, message: 'Resource not accessible' }] }, error: 'Resource not accessible' })
    expect((await gh.facts()).basePr).toEqual({ number: 1, isOpen: false })
  })
  test('is no branch that is gone', async () => {
    const gh = fakeGitHub()
    gh.pr({ baseRefName: 'feature-1', baseRef: null })
    gh.answer(ASKED, page([pr(1, 'MERGED')]))
    expect((await gh.facts()).basePr).toEqual({ number: 1, isOpen: false })
  })
})
