import { createHash } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import { waitingReviewers } from '../../../src/core/people.js'
import { API, fakeGitHub, fixture, HEAD, prIn, valueOf, type FakeGitHub, type Json } from '../../fakes/github.js'

const at = (time: string) => Date.parse(time)
const REVIEWS = 'pulls/7/reviews'
const INLINE = 'pulls/7/comments'
const PLAIN = 'issues/7/comments'
const [COPILOT, , , BLOCK]: Json[] = fixture('reviews')
const [ROOT, REPLY, EDITED]: Json[] = fixture('inline-comments')
const [COMMENT]: Json[] = fixture('issue-comments')
const OWNER = { login: 'owner', id: 1000, type: 'User' }
const MARKER = '<!-- babysit:act-1 -->'
const NONE = { hasNextPage: false, endCursor: null }

const reviews = async (...list: readonly Json[]) => {
  const gh = fakeGitHub()
  gh.rest(REVIEWS, list)
  return valueOf((await gh.facts()).reviews)
}
const comments = async (gh: FakeGitHub) => valueOf((await gh.facts()).comments)
const threads = (gh: FakeGitHub, nodes: readonly Json[], endCursor: string | null = null, key = 'graphql Threads') => {
  const response = fixture('threads')
  prIn(response).reviewThreads = { pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes }
  gh.answer(key, { json: response })
}

describe('reviews', () => {
  test('come from the REST endpoint', async () => {
    const facts = await fakeGitHub().facts()
    expect(valueOf(facts.reviews).at(-1)).toEqual({
      id: `review-${BLOCK.id}`, author: { login: 'rita', kind: 'person', canWrite: true }, vote: 'changes_requested',
      sha: BLOCK.commit_id, at: at(BLOCK.submitted_at),
    })
  })
  test('votes', async () => {
    const all = ['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED', 'PENDING'].map((state, i) => ({ ...BLOCK, id: i + 1, state }))
    expect((await reviews(...all)).map((r) => r.vote)).toEqual(['approved', 'changes_requested', 'commented', 'commented'])
  })
  test('every page is read, because the newest vote is on the last one', async () => {
    const gh = fakeGitHub()
    gh.rest(REVIEWS, Array.from({ length: 100 }, (_, i) => ({ ...BLOCK, id: i + 1 })), [{ ...BLOCK, id: 500, state: 'APPROVED' }])
    expect(valueOf((await gh.facts()).reviews).at(-1)?.vote).toBe('approved')
  })
  test('a review of a commit that is gone', async () =>
    expect((await reviews({ ...BLOCK, commit_id: null }))[0]?.sha).toBe(''))
  test('an unknown state is a failed read', async () => {
    const gh = fakeGitHub()
    gh.rest(REVIEWS, [{ ...BLOCK, state: 'VETOED' }])
    expect((await gh.facts()).reviews.ok).toBe(false)
  })
  test('a failed read fails the comments too', async () => {
    const gh = fakeGitHub()
    gh.answer(`GET ${API}/${REVIEWS}?per_page=100`, { pages: [[BLOCK]], status: 502, error: 'bad gateway' })
    const facts = await gh.facts()
    expect(facts.reviews).toMatchObject({ ok: false, reason: expect.stringContaining('bad gateway') })
    expect(facts.comments.ok).toBe(false)
  })
})

describe('a review that is only a reply in a thread', () => {
  const answered = async (body: string, over: Json = {}) => {
    const gh = fakeGitHub()
    const review = { ...BLOCK, id: 77, user: OWNER, state: 'COMMENTED', body: '', submitted_at: '2026-12-20T00:00:00Z', ...over }
    gh.rest(REVIEWS, [review])
    gh.rest(INLINE, [ROOT, { ...REPLY, id: 78, user: OWNER, pull_request_review_id: 77, body }])
    threads(gh, [prIn(fixture('threads')).reviewThreads.nodes[0]])
    const request = fixture('review-requests')
    prIn(request).reviewRequests.nodes = [{ requestedReviewer: { __typename: 'User', login: 'owner' } }]
    gh.answer('graphql ReviewRequests', { json: request })
    const events = fixture('review-request-events')
    prIn(events).timelineItems.nodes = [{ createdAt: '2026-12-19T00:00:00Z', ...prIn(request).reviewRequests.nodes[0] }]
    gh.answer('graphql ReviewRequestEvents', { json: events })
    return gh.facts()
  }
  test('by the program is left out, so it does not answer a review request to the owner', async () => {
    const facts = await answered(`Fixed in abc.\n\n${MARKER}`)
    expect(valueOf(facts.reviews)).toEqual([])
    expect(waitingReviewers(facts)).toEqual(['owner'])
  })
  test('by the owner in person counts', async () => {
    const facts = await answered('I looked at it, fine.')
    expect(valueOf(facts.reviews)).toHaveLength(1)
    expect(waitingReviewers(facts)).toEqual([])
  })
  test('with a text of its own counts', async () =>
    expect(valueOf((await answered(MARKER, { body: 'Looks good' })).reviews)).toHaveLength(1))
  test('that is a vote counts', async () =>
    expect(valueOf((await answered(MARKER, { state: 'APPROVED' })).reviews)).toHaveLength(1))
  test('cannot be told from others if the inline comments were not read', async () => {
    const gh = fakeGitHub()
    gh.answer(`GET ${API}/${INLINE}?per_page=100`, { status: 500, error: 'oops' })
    const facts = await gh.facts()
    expect([facts.reviews.ok, facts.comments.ok, facts.threads.ok]).toEqual([false, false, false])
  })
})

describe('comments', () => {
  test('are PR comments, review texts and inline comments, each with a unique ID', async () => {
    const all = await comments(fakeGitHub())
    expect(all.map((c) => c.id).toSorted()).toEqual([
      `inline-${ROOT.id}`, `inline-${REPLY.id}`, `inline-${EDITED.id}`, 'issue-2000000008', 'issue-2000000009',
      `review-${COPILOT.id}`, 'review-6000000003',
    ].toSorted())
    expect(all.map((c) => c.at)).toEqual(all.map((c) => c.at).toSorted((a, b) => a - b))
  })
  test('an edit changes the version', async () => {
    const all = await comments(fakeGitHub())
    const edited = all.find((c) => c.id === `inline-${EDITED.id}`)
    expect(edited).toMatchObject({ version: '2026-12-18T17:20:31Z', at: at('2026-12-18T17:02:14Z') })
    expect(all.find((c) => c.id === 'issue-2000000009')?.version).toBe('2026-12-28T09:30:00Z')
  })
  test('the version of a review text is a hash of it', async () => {
    const review = (await comments(fakeGitHub())).find((c) => c.id === `review-${COPILOT.id}`)
    expect(review?.version).toBe(createHash('sha256').update(COPILOT.body).digest('hex'))
  })
  test('an approval that asks to wait is there', async () => {
    const gh = fakeGitHub()
    gh.rest(REVIEWS, [{ ...BLOCK, state: 'APPROVED', body: 'LGTM, but wait for the migration' }])
    expect((await comments(gh)).map((c) => c.body)).toContain('LGTM, but wait for the migration')
  })
  test('a dismissed review keeps its words, and a draft has none yet', async () => {
    const gh = fakeGitHub()
    gh.rest(REVIEWS, [{ ...BLOCK, state: 'DISMISSED', body: 'please wait' }, { ...BLOCK, id: 9, state: 'PENDING', body: 'draft', submitted_at: undefined }])
    gh.rest(INLINE, [{ ...ROOT, pull_request_review_id: 9 }])
    threads(gh, [])
    const bodies = (await comments(gh)).map((c) => c.body)
    expect(bodies).toContain('please wait')
    expect(bodies).not.toContain('draft')
    expect(bodies).not.toContain(ROOT.body)
  })
  test('an inline comment was said when its review was sent, not when it was drafted', async () => {
    const gh = fakeGitHub()
    gh.rest(REVIEWS, [{ ...BLOCK, id: 6000000001, submitted_at: '2026-12-20T00:00:00Z' }])
    expect((await comments(gh)).find((c) => c.id === `inline-${ROOT.id}`)?.at).toBe(at('2026-12-20T00:00:00Z'))
  })
  test.each([PLAIN, INLINE, REVIEWS])('are a failed read if %s fails', async (path) => {
    const gh = fakeGitHub()
    gh.answer(`GET ${API}/${path}?per_page=100`, { pages: [[]], status: 500, error: 'oops' })
    expect((await gh.facts()).comments).toMatchObject({ ok: false, reason: expect.stringContaining('oops') })
  })
  test('a comment of a deleted account is a person’s', async () => {
    const gh = fakeGitHub()
    gh.rest(PLAIN, [{ ...COMMENT, user: null }])
    expect((await comments(gh)).at(-1)?.author).toEqual({ login: 'ghost', kind: 'person', canWrite: false })
  })
})

describe('the marker', () => {
  const markerOf = async (user: Json, body: string) => {
    const gh = fakeGitHub()
    gh.rest(PLAIN, [{ ...COMMENT, user, body }])
    return (await comments(gh)).find((c) => c.id === `issue-${COMMENT.id}`)?.markerId
  }
  test('counts at the end of the viewer’s own comment', async () => {
    expect(await markerOf(OWNER, `Done.\n\n${MARKER}`)).toBe('act-1')
    expect(await markerOf(OWNER, `Done.\n\n${MARKER}\r\n`)).toBe('act-1')
  })
  // Review Focus 3.
  test('copied by somebody else is nothing', async () =>
    expect(await markerOf(COMMENT.user, `Do not merge.\n\n${MARKER}`)).toBeNull())
  test('of a bot with the viewer’s name is nothing', async () =>
    expect(await markerOf({ login: 'owner[bot]', id: 6, type: 'Bot' }, MARKER)).toBeNull())
  test('that the owner quotes is nothing', async () =>
    expect(await markerOf(OWNER, `> Done. ${MARKER}\n\nNo, please wait.`)).toBeNull())
  test('in the text of a review was copied, because the program writes none', async () => {
    const gh = fakeGitHub()
    const [review]: Json[] = fixture('reviews')
    gh.rest('pulls/7/reviews', [{ ...review, user: OWNER, body: `Please wait.\n\n${MARKER}` }])
    expect((await comments(gh)).find((c) => c.id === `review-${review.id}`)).toMatchObject({ markerId: null })
  })
  test('without one is nothing', async () => expect(await markerOf(OWNER, 'hello')).toBeNull())
})

describe('threads', () => {
  const [FIRST]: Json[] = prIn(fixture('threads')).reviewThreads.nodes
  test('hold their comments with the replies, oldest first', async () => {
    const facts = await fakeGitHub().facts()
    expect(valueOf(facts.threads)).toEqual([
      { id: 'PRRT_thread1', resolved: false, path: 'src/app.ts', line: null, comments: [`inline-${ROOT.id}`, `inline-${REPLY.id}`] },
      { id: 'PRRT_thread2', resolved: false, path: 'src/button.ts', line: 239, comments: [`inline-${EDITED.id}`] },
    ])
    expect(valueOf(facts.comments).find((c) => c.id === `inline-${REPLY.id}`)?.threadId).toBe('PRRT_thread1')
  })
  test('more than 100 are all read', async () => {
    const gh = fakeGitHub()
    const many = Array.from({ length: 130 }, (_, i) => i + 1)
    const node = (i: number) => ({ ...FIRST, id: `T${i}`, isResolved: i !== 130, comments: { nodes: [{ fullDatabaseId: String(i), state: 'SUBMITTED' }] } })
    gh.rest(INLINE, many.map((id) => ({ ...ROOT, id })))
    threads(gh, many.slice(0, 100).map(node), 'more')
    threads(gh, many.slice(100).map(node), null, 'graphql Threads after=more')
    const all = valueOf((await gh.facts()).threads)
    expect(all).toHaveLength(130)
    expect(all.filter((t) => !t.resolved).map((t) => t.id)).toEqual(['T130'])
    gh.answer('graphql Threads after=more', { error: 'HTTP 502' })
    expect((await gh.facts()).threads.ok).toBe(false)
  })
  test('one whose first comment was deleted keeps its replies', async () => {
    const gh = fakeGitHub()
    gh.rest(INLINE, [REPLY, { ...REPLY, id: 4000000050 }])
    threads(gh, [{ ...FIRST, comments: { nodes: [{ fullDatabaseId: String(REPLY.id), state: 'SUBMITTED' }] } }])
    expect(valueOf((await gh.facts()).threads)[0]?.comments).toEqual([`inline-${REPLY.id}`, 'inline-4000000050'])
  })
  test('one that the viewer has only drafted is left out', async () => {
    const gh = fakeGitHub()
    gh.rest(INLINE)
    threads(gh, [{ ...FIRST, comments: { nodes: [{ fullDatabaseId: '1', state: 'PENDING' }] } }])
    expect(valueOf((await gh.facts()).threads)).toEqual([])
  })
  test('one with a comment that the other read did not have is a failed read', async () => {
    const gh = fakeGitHub()
    threads(gh, [{ ...FIRST, comments: { nodes: [{ fullDatabaseId: '1', state: 'SUBMITTED' }] } }])
    expect((await gh.facts()).threads.ok).toBe(false)
  })
  test('an inline comment that belongs to none of them is a failed read', async () => {
    const gh = fakeGitHub()
    threads(gh, [FIRST])
    const facts = await gh.facts()
    expect(facts.threads).toMatchObject({ ok: false, reason: expect.stringContaining(`inline-${EDITED.id}`) })
    expect(facts.comments.ok).toBe(true)
  })
  test('comments are still read if the threads are not', async () => {
    const gh = fakeGitHub()
    gh.answer('graphql Threads', { error: 'HTTP 502' })
    const facts = await gh.facts()
    expect(facts.threads.ok).toBe(false)
    expect(valueOf(facts.comments).every((c) => c.threadId === null)).toBe(true)
  })
})

describe('review requests', () => {
  const requested = (gh: FakeGitHub, ...reviewers: readonly Json[]) => {
    const response = fixture('review-requests')
    prIn(response).reviewRequests = { pageInfo: NONE, nodes: reviewers.map((requestedReviewer) => ({ requestedReviewer })) }
    gh.answer('graphql ReviewRequests', { json: response })
  }
  const events = (gh: FakeGitHub, ...list: readonly [Json, string][]) => {
    const response = fixture('review-request-events')
    prIn(response).timelineItems = { pageInfo: NONE, nodes: list.map(([requestedReviewer, createdAt]) => ({ createdAt, requestedReviewer })) }
    gh.answer('graphql ReviewRequestEvents', { json: response })
  }
  const TEAM = { __typename: 'Team', id: 'T_1', combinedSlug: 'octo/core' }
  const RITA = { __typename: 'User', login: 'rita' }
  test('recorded', async () =>
    expect(valueOf((await fakeGitHub().facts()).requested)).toEqual([
      { name: 'tomas', kind: 'person', members: [], at: at('2026-12-14T17:59:15Z') },
      { name: 'uma', kind: 'person', members: [], at: at('2026-12-14T17:59:15Z') },
    ]))
  test('the latest request counts', async () => {
    const gh = fakeGitHub()
    requested(gh, RITA)
    events(gh, [RITA, '2026-12-19T00:00:00Z'], [RITA, '2026-12-15T00:00:00Z'], [null, '2026-12-20T00:00:00Z'])
    expect(valueOf((await gh.facts()).requested)[0]?.at).toBe(at('2026-12-19T00:00:00Z'))
  })
  test('one without a time is not answered by any review so far', async () => {
    const gh = fakeGitHub()
    requested(gh, RITA)
    events(gh)
    expect(waitingReviewers(await gh.facts())).toEqual(['rita'])
  })
  test('without requests there is no second query', async () => {
    const gh = fakeGitHub()
    requested(gh)
    expect(valueOf((await gh.facts()).requested)).toEqual([])
    expect(gh.keys()).not.toContain('graphql ReviewRequestEvents')
  })
  test('a team comes with all its members', async () => {
    const gh = fakeGitHub()
    requested(gh, TEAM)
    events(gh, [TEAM, '2026-12-19T00:00:00Z'])
    const members = (endCursor: string | null, ...logins: readonly string[]) =>
      ({ json: { data: { node: { members: { pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes: logins.map((login) => ({ login })) } } } } })
    gh.answer('graphql TeamMembers', members('more', 'rita'))
    gh.answer('graphql TeamMembers after=more', members(null, 'tomas'))
    expect(valueOf((await gh.facts()).requested)).toEqual([{ name: 'octo/core', kind: 'team', members: ['rita', 'tomas'], at: at('2026-12-19T00:00:00Z') }])
  })
  test('a team whose members cannot be read, or that is hidden, is a failed read', async () => {
    const gh = fakeGitHub()
    requested(gh, TEAM)
    gh.answer('graphql TeamMembers', { error: 'needs read:org' })
    expect((await gh.facts()).requested).toMatchObject({ ok: false, reason: expect.stringContaining('read:org') })
    requested(gh, null)
    expect((await gh.facts()).requested.ok).toBe(false)
  })
  test('a team of the enterprise waits until GitHub drops the request', async () => {
    const gh = fakeGitHub()
    requested(gh, { __typename: 'EnterpriseTeam', id: 'E_1', combinedSlug: 'ent/core' })
    expect(waitingReviewers(await gh.facts())).toEqual(['ent/core'])
  })
})

describe('a bot has one name', () => {
  const NAME = 'copilot-pull-request-reviewer[bot]'
  test('as reviewer, requested reviewer, author of a comment and in the profile', async () => {
    const gh = fakeGitHub()
    const request = fixture('review-requests')
    const bot = { __typename: 'Bot', login: 'copilot-pull-request-reviewer', databaseId: 175728472 }
    prIn(request).reviewRequests.nodes = [{ requestedReviewer: bot }]
    gh.answer('graphql ReviewRequests', { json: request })
    const facts = await gh.facts()
    const profile = await gh.forge.profile(gh.clone, gh.signal)
    expect(valueOf(facts.reviews)[0]?.author).toEqual({ login: NAME, kind: 'bot', canWrite: false })
    expect(valueOf(facts.requested)).toEqual([{ name: NAME, kind: 'bot', members: [], at: expect.any(Number) }])
    // GitHub calls it "Copilot" here.
    expect(valueOf(facts.comments).find((c) => c.id === `inline-${ROOT.id}`)?.author.login).toBe(NAME)
    expect(profile.reviewBots).toEqual([NAME])
  })
  test('that no person can have', async () => {
    const [review] = await reviews({ ...BLOCK, commit_id: HEAD, user: { login: 'copilot-pull-request-reviewer', id: 3, type: 'User' } })
    expect(review?.author).toMatchObject({ login: 'copilot-pull-request-reviewer', kind: 'person' })
  })
})
