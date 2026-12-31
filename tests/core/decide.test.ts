import { describe, expect, test } from 'vitest'
import type { PrFacts, Reading } from '../../src/core/facts.js'
import type { JobKind, PrHistory } from '../../src/core/history.js'
import type { RepoSettings } from '../../src/core/settings-schema.js'
import {
  actionOn, aHardCall, aLastPass, aQuestion, aRefresh, aWork, aWorkspace, on, type Situation,
} from '../fakes/decide.js'
import {
  aComment, aPr, aReading, aReview, aThread, bot, HEAD, MINUTE, NOW, OLD_HEAD, read, someSettings, stranger, unreadable, writer,
} from '../fakes/facts.js'

const A_REVIEW_AWAY = NOW + 15 * MINUTE
const merges = (how: 'now' | 'admin' | 'when_allowed', method = 'squash') =>
  ({ type: 'forge', action: { type: 'merge', how, method, sha: HEAD } })
const DISARM = { type: 'forge', action: { type: 'disarm' } }
const RESOLVE = { type: 'forge', action: { type: 'resolve', threadId: 'thread-1' } }
const REFRESH = { type: 'refresh' }
const needsAgent = { type: 'job', job: expect.objectContaining({ attempt: 1 }) }
const job = (kind: JobKind) => ({ type: 'job', job: expect.objectContaining({ kind }) })
const waits = (waitsFor: string, retryAt: number | null = null) =>
  ({ type: 'none', outcome: 'blocked', waitsFor: expect.stringContaining(waitsFor), retryAt })
const discards = { type: 'clean_up', discard: true, why: expect.any(String) }

const TOMORROW = NOW + 9 * 60 * MINUTE
const NO_JOBS: Situation['rest'] = { jobs: { allowed: false, retryAt: TOMORROW } }

const saying = (kind: Reading['kind'], by = writer('rita')) => ({
  facts: { comments: read([aComment({ author: by })]) },
  history: { readings: [aReading({ kind })] },
})
const HOLD = saying('hold')
const BOT_COMMENT: Partial<PrFacts> = {
  threads: read([aThread()]), comments: read([aComment({ id: 'inline-1', threadId: 'thread-1', author: bot('lint') })]),
}
const BOT_REVIEW: Partial<PrFacts> = {
  reviews: read([aReview({ id: 'review-5', author: bot('lint'), vote: 'changes_requested' })]),
}
const FAILED: Partial<PrFacts> = { failed: 1, checks: read([{ name: 'test', state: 'failed', runId: '1', attempt: 1, link: null }]) }
const FORK: Partial<PrFacts> = { fromFork: true, author: stranger('sam') }
const DEPENDENCY: Partial<PrFacts> = {
  author: bot('updates'),
  pushes: read([{ by: bot('updates'), sha: HEAD }]),
  dependencyUpdate: read({ changes: [{ name: 'left', from: '4.1.0', to: '4.2.0' }] }),
}
const MAJOR: Partial<PrFacts> = {
  ...DEPENDENCY, dependencyUpdate: read({ changes: [{ name: 'left', from: '4.1.0', to: '5.0.0' }] }),
}
const DONE_THREAD = {
  facts: { threads: read([aThread()]), comments: read([aComment({ id: 'inline-1', threadId: 'thread-1' })]) },
  history: { readings: [aReading({ commentId: 'inline-1' })] },
}
const MIGRATION: Partial<PrFacts> = {
  files: read([{ path: 'db/migrations/1.sql', status: 'added', patch: '@@ -0,0 +1 @@\n+DROP TABLE users;' }]),
}
const RISKY: Partial<PrFacts> = {
  files: read([{ path: 'db/migrations/1.sql', status: 'added', patch: '@@ -0,0 +1 @@\n+CREATE TABLE users (id int);' }]),
}
const armedAt = NOW - 30 * MINUTE
const ARMED: Partial<PrFacts> = { armed: true, autoMerge: { at: armedAt, by: writer('owner') } }
// In the merge queue.
const QUEUED: Partial<PrFacts> = { armed: true, autoMerge: null }
const OURS: Partial<PrHistory> = { ourArmings: new Set([armedAt]) }
const ANYTIME: Partial<RepoSettings> = { mergeWhen: 'anytime' }
const withoutStop = (item: keyof RepoSettings['alwaysStop']): Partial<RepoSettings> =>
  ({ alwaysStop: { ...someSettings().alwaysStop, [item]: false } })

describe('row 1: not open', () => {
  test.each(['merged', 'closed'] as const)('a %s PR is cleaned up, also when paused', (state) =>
    expect(on({ facts: { state }, rest: { paused: true } })).toMatchObject({ row: 1, action: discards }))
})

describe('row 2: paused or draft', () => {
  test('a pause leaves the last pass as it was', () => {
    const paused = { type: 'none', outcome: null, waitsFor: expect.any(String), retryAt: null }
    expect(actionOn({ rest: { paused: true } })).toEqual(paused)
    expect(actionOn({ facts: { draft: true }, rest: { paused: true } })).toEqual(paused)
  })
  test('a draft waits', () => expect(on({ facts: { draft: true } })).toMatchObject({ row: 2, action: waits('draft') }))
})

describe('row 3: auto-merge must be off', () => {
  const armed = (s: Situation) => ({
    ...s, facts: { ...ARMED, ...s.facts }, history: { ...OURS, ...s.history }, settings: { ...ANYTIME, ...s.settings },
  })
  const REQUESTED = { reviews: read([aReview({ vote: 'changes_requested' })]) }
  const by = (login: string) => ({ autoMerge: { at: armedAt, by: writer(login) } })

  test('a hold turns it off, whoever turned it on', () => {
    // A person's own arming settles older holds, so this one came later.
    const facts = { ...ARMED, comments: read([aComment({ at: NOW - MINUTE })]) }
    expect(on({ ...HOLD, facts })).toMatchObject({ row: 3, action: DISARM })
    expect(actionOn(armed({ ...HOLD, facts }))).toEqual(DISARM)
  })
  test.each([{}, ANYTIME, { merge: 'admin' }] as const)('a new hold takes a PR out of the merge queue with %o', (settings) =>
    expect(on({ ...HOLD, facts: { ...QUEUED, ...HOLD.facts }, settings })).toMatchObject({ row: 3, action: DISARM }))
  test('a hold does not count when the owner turned that stop off', () =>
    expect(actionOn({ ...HOLD, facts: { ...ARMED, ...HOLD.facts }, settings: withoutStop('human_hold') })).toEqual(merges('now')))
  test('ours is turned off when a person requests changes', () => {
    expect(actionOn(armed({ facts: REQUESTED }))).toEqual(DISARM)
    expect(actionOn({ facts: { ...ARMED, ...REQUESTED } })).toMatchObject({ type: 'none' })
  })
  test('ours is turned off when a person asks for a change outside a review, which the gate does not know', () => {
    expect(actionOn(armed(saying('change')))).toEqual(DISARM)
    expect(actionOn({ ...saying('change'), facts: { ...ARMED, ...saying('change').facts } })).toEqual(needsAgent)
  })
  test('ours is turned off for a bot comment in an unresolved thread, but not for one outside a thread', () => {
    expect(actionOn(armed({ facts: BOT_COMMENT }))).toEqual(DISARM)
    const report = { comments: read([aComment({ author: bot('lint') })]) }
    expect(on(armed({ facts: report }))).toMatchObject({ row: 22, action: { outcome: 'merge-ready' } })
  })
  test.each([{ mergeWhen: 'awake' }, { merge: 'admin' }, { merge: 'never' }] as const)(
    'ours is turned off when the setting becomes %o', (settings) =>
      expect(actionOn(armed({ settings }))).toEqual(DISARM))
  test('an arming that did not finish counts as ours, but not one by somebody else', () => {
    const history = { ourArmings: new Set<number>(), armingUnfinished: true }
    expect(actionOn(armed({ facts: REQUESTED, history }))).toEqual(DISARM)
    expect(actionOn(armed({ facts: { ...REQUESTED, ...by('rita') }, history }))).toMatchObject({ type: 'none' })
  })
  test('what time or the next reading settles leaves it on', () => {
    expect(actionOn(armed({ facts: { pending: 1 } }))).toMatchObject({ type: 'none' })
    expect(actionOn(armed({ facts: { mergeable: 'unknown' } }))).toMatchObject({ type: 'none' })
    expect(actionOn(armed({ facts: { comments: read([aComment()]) } }))).toEqual(needsAgent)
  })
  test('an armed PR of which only the summary is known is not taken for ours', () =>
    expect(actionOn({ facts: { armed: true, ...REQUESTED } })).toMatchObject({ type: 'none' }))
  test.each([{ mergeWhen: 'awake' }, { merge: 'admin' }] as const)(
    'a merge queue does not let ours stay on under %o', (settings) =>
      expect(on({ ...armed({ settings, facts: { pending: 1 } }), profile: { mergeQueue: true } }))
        .toMatchObject({ row: 3, action: DISARM }))
})

test('row 4: a running job is left alone', () =>
  expect(on({ history: { runningJob: { kind: 'change', jobId: 'j' }, work: aWork({ state: 'pushed' }) } }))
    .toMatchObject({ row: 4, action: waits('job') }))

describe('row 5: pushed work is answered', () => {
  const answer = { type: 'work', workId: 'work-1', step: 'answer' }
  const history = { work: aWork({ state: 'pushed' }) }
  test('also without trust, for a moved head and at the daily limit', () => {
    expect(on({ history })).toMatchObject({ row: 5, action: answer })
    expect(actionOn({ facts: FORK, history })).toEqual(answer)
    expect(actionOn({ history: { ...history, workspace: aWorkspace({ headSha: OLD_HEAD }) } })).toEqual(answer)
    expect(actionOn({ history, rest: NO_JOBS })).toEqual(answer)
  })
})

describe('row 6: a worktree that is no longer right is discarded', () => {
  test.each<[string, Partial<PrHistory>]>([
    ['another head', { workspace: aWorkspace({ headSha: OLD_HEAD }), work: aWork() }],
    ['another base branch', { workspace: aWorkspace({ baseBranch: 'develop' }) }],
    ['dropped work', { workspace: aWorkspace(), work: aWork({ state: 'dropped' }) }],
    ['dropped work without a worktree', { work: aWork({ state: 'dropped' }) }],
  ])('%s', (_, history) => {
    expect(on({ history })).toMatchObject({ row: 6, action: discards })
    expect(on({ history, facts: FORK })).toMatchObject({ row: 6 })
  })
  test('watch-only and a changed PR', () => {
    const history = { workspace: aWorkspace(), last: aLastPass({ updatedAt: 'before' }) }
    expect(on({ history, rest: { watchOnly: true } })).toMatchObject({ row: 6, action: discards })
    expect(actionOn({ history })).toEqual(merges('now'))
    expect(actionOn({ history: { ...history, last: aLastPass() }, rest: { watchOnly: true } })).toEqual(merges('now'))
    expect(actionOn({ history: { ...history, last: null }, rest: { watchOnly: true } })).toEqual(merges('now'))
    expect(actionOn({ history: { ...history, workspace: null }, rest: { watchOnly: true } })).toEqual(merges('now'))
  })
})

describe('row 7: not trusted', () => {
  const EVERYTHING = { ...FAILED, behindBase: true, mergeable: 'no', comments: read([aComment()]) } as const
  test.each<[string, Situation]>([
    ['a fork', { facts: { ...FORK, ...EVERYTHING } }],
    ['an author without write access', { facts: { author: stranger('sam'), ...EVERYTHING } }],
    ['a dependency update under approve', { facts: { ...DEPENDENCY, ...EVERYTHING }, settings: { dependencyUpdates: 'approve' } }],
  ])('%s waits for an approval, and nothing of it is run', (_, s) => {
    const history = { seenBefore: false, work: aWork() }
    expect(on({ ...s, history })).toMatchObject({ row: 7, action: waits(`approval of ${HEAD}`, A_REVIEW_AWAY) })
  })
  test('an approval of this commit is enough', () =>
    expect(actionOn({ facts: { ...FORK, reviews: read([aReview()]) } })).toEqual(merges('now')))
})

describe('row 8: comments are read first', () => {
  test('an unread comment', () =>
    expect(on({ facts: { comments: read([aComment()]), behindBase: true, mergeable: 'no' } }))
      .toMatchObject({ row: 8, action: needsAgent }))
})

describe('rows 9 and 10: questions and unpushed work', () => {
  test('an open question waits for the owner', () => {
    expect(on({ history: { questions: [aQuestion()] } })).toMatchObject({ row: 9, action: waits('owner') })
    expect(actionOn({ history: { questions: [aQuestion({ state: 'closed' }), aQuestion({ state: 'answered' })] } }))
      .toEqual(merges('now'))
  })
  test.each([['returned', 'verify'], ['verified', 'review'], ['reviewed', 'push']] as const)('%s work never goes on to a rebase or merge', (state, step) => {
    const s = { facts: { behindBase: true, ...FAILED }, history: { work: aWork({ state }) } }
    const action = { type: 'work', workId: 'work-1', step }
    expect(on(s)).toMatchObject({ row: 10, action })
    // The look at it can need an agent. It waits there instead of being passed over.
    expect(on({ ...s, rest: NO_JOBS })).toMatchObject({ row: 10, action: state === 'verified' ? waits('agent', TOMORROW) : action })
  })
  test.each([[[]], [[aQuestion()]]])('work that needs an answer is not pushed or rebased (questions: %#)', (questions) => {
    const history = { work: aWork({ state: 'reviewed', needsAnswer: true }), questions }
    const action = actionOn({ facts: { behindBase: true, ...FAILED }, history })
    expect(action.type).not.toBe('refresh')
    expect(action.type).not.toBe('work')
  })
})

describe('rows 11 and 12: hard calls', () => {
  test.each(['open', 'asked', 'blocked'] as const)('an %s hard call stops the PR', (state) =>
    expect(on({ history: { hardCalls: [aHardCall({ state })] } }))
      .toMatchObject({ row: 11, action: state === 'blocked' ? { type: 'block' } : job('decide') }))
  test.each(['applied', 'closed'] as const)('an %s one does not', (state) =>
    expect(actionOn({ history: { hardCalls: [aHardCall({ state })] } })).toEqual(merges('now')))
  test.each<[string, Situation]>([
    ['a major update', { facts: MAJOR }],
    ['a question by a person', saying('question')],
    ['a superseded PR', { facts: { supersededBy: 9 } }],
  ])('%s is a hard call', (_, s) => {
    expect(on(s)).toMatchObject({ row: 12, action: job('decide') })
    expect(on({ ...s, rest: NO_JOBS })).toMatchObject({ row: 18, action: waits('agent', TOMORROW) })
  })
  test('a minor update is none, nor is a major one under all', () => {
    expect(actionOn({ facts: DEPENDENCY })).toEqual(merges('now'))
    expect(actionOn({ facts: MAJOR, settings: { dependencyUpdates: 'all' } })).toEqual(merges('now'))
  })
})

describe('row 14: work for an agent', () => {
  const stopped = { at: 'e'.repeat(40), onto: 'c'.repeat(40), files: ['a.ts'] }
  const CONFLICT = { facts: { mergeable: 'no' }, history: { workspace: aWorkspace(), refreshed: aRefresh({ status: 'conflicts', stopped }) } } as const
  test.each<[string, Situation]>([
    ['a conflict', CONFLICT],
    ['a requested change', saying('change')],
    ['a change requested by the author', saying('change', stranger('olga'))],
    ['a bot comment in an unresolved thread', { facts: BOT_COMMENT }],
    ['a failed check', { facts: FAILED }],
    ['a failed check that only the list shows', { facts: { ...FAILED, failed: 0 } }],
  ])('%s', (_, s) => {
    expect(on(s)).toMatchObject({ row: 14, action: needsAgent })
    expect(on({ ...s, rest: NO_JOBS })).toMatchObject({ row: 18, action: waits('agent', TOMORROW) })
  })
  test('what was dealt with is no work', () => {
    const handled = new Map([['issue-1', 'v1']])
    expect(actionOn({ ...saying('change'), history: { ...saying('change').history, handled } })).toEqual(merges('now'))
    const inThread = new Map([['inline-1', 'v1']])
    expect(actionOn({ facts: BOT_COMMENT, history: { handled: inThread } })).toEqual(RESOLVE)
    const edited = read([aComment({ id: 'inline-1', threadId: 'thread-1', author: bot('lint'), version: 'v2' })])
    expect(actionOn({ facts: { ...BOT_COMMENT, comments: edited }, history: { handled: inThread } })).toEqual(needsAgent)
  })
  test("a stranger's request on a trusted PR starts nothing", () => {
    const by = stranger('sam')
    const approvedLater = { ...saying('change', by), facts: { ...saying('change', by).facts, author: writer('olga') } }
    expect(actionOn(approvedLater)).toEqual(merges('now'))
  })
})

describe('rows 15 and 16: closing what is finished', () => {
  test('a finished thread is resolved, once', () => {
    expect(on(DONE_THREAD)).toMatchObject({ row: 15, action: RESOLVE })
    const resolvedOnce = new Set([JSON.stringify(['thread-1', [['inline-1', 'v1']]])])
    expect(on({ ...DONE_THREAD, history: { ...DONE_THREAD.history, resolvedOnce } }))
      .toMatchObject({ row: 19, action: waits('1 unresolved thread', A_REVIEW_AWAY) })
  })
  const dismiss = { type: 'forge', action: { type: 'dismiss_bot_review', reviewId: 'review-5', sha: HEAD } }
  test("a bot's request for changes is dismissed when no thread is open", () => {
    expect(on({ facts: BOT_REVIEW })).toMatchObject({ row: 16, action: dismiss })
    const personsThread = { threads: read([aThread({ comments: [] })]) }
    expect(on({ facts: { ...BOT_REVIEW, ...personsThread } })).toMatchObject({ row: 19 })
  })
  test('they also run at the daily limit', () => {
    const facts = { ...FAILED }
    expect(actionOn({ ...DONE_THREAD, facts: { ...DONE_THREAD.facts, ...facts }, rest: NO_JOBS })).toEqual(RESOLVE)
    expect(actionOn({ facts: { ...BOT_REVIEW, ...facts }, rest: NO_JOBS })).toEqual(dismiss)
  })
  test('a review is not dismissed while a comment by a bot was passed over', () =>
    expect(on({ facts: { ...BOT_REVIEW, ...BOT_COMMENT }, rest: NO_JOBS })).toMatchObject({ row: 18 }))
})

describe('row 17: changes that cannot be undone', () => {
  test('come up when nothing else stops the merge', () => {
    expect(on({ facts: MIGRATION })).toMatchObject({ row: 17, action: { type: 'ask' } })
    expect(on({ facts: { ...MIGRATION, pending: 1 } })).toMatchObject({ row: 19 })
  })
  test('a risky place is assessed once for each patch', () => {
    const assessed = (key: string, irreversible: boolean) =>
      ({ results: new Map([[key, { kind: 'assess_irreversible' as const, output: { irreversible } }]]) })
    expect(on({ facts: RISKY })).toMatchObject({ row: 17, action: job('assess_irreversible') })
    expect(on({ facts: { ...RISKY, pending: 1 } })).toMatchObject({ row: 19 })
    expect(actionOn({ facts: RISKY, history: assessed('patch-1', false) })).toEqual(merges('now'))
    expect(on({ facts: RISKY, history: assessed('patch-1', true) })).toMatchObject({ row: 17, action: { type: 'ask' } })
    expect(on({ facts: RISKY, history: assessed('patch-0', false) })).toMatchObject({ row: 17, action: { type: 'job' } })
  })
  test('the owner can turn this stop off or allow the change', () => {
    const settings = withoutStop('irreversible_change')
    expect(actionOn({ facts: MIGRATION, settings })).toEqual(merges('now'))
    expect(actionOn({ facts: RISKY, settings })).toEqual(merges('now'))
    expect(actionOn({ facts: RISKY, rest: { allowedIrreversible: true } })).toEqual(merges('now'))
  })
  test('do not come up while other work was passed over', () => {
    const s = { ...saying('change'), rest: NO_JOBS }
    expect(on({ ...s, facts: { ...s.facts, ...MIGRATION } }))
      .toMatchObject({ row: 18, action: waits('change by rita', TOMORROW) })
  })
})

test('row 18: a request that no gate rule knows never merges at the daily limit', () => {
  const s = saying('change')
  expect(on({ ...s, rest: NO_JOBS })).toMatchObject({ row: 18, action: waits('agent', TOMORROW) })
  expect(actionOn({ ...s, rest: { jobs: { allowed: false, retryAt: null } } })).toEqual(waits('agent', null))
})

describe('row 19: the gate has failures', () => {
  test('a person comes first, and is looked at again within 15 minutes', () => {
    const requested = read([{ name: 'rita', kind: 'person' as const, members: [], at: NOW - 60 * MINUTE }])
    expect(on({ facts: { requested, pending: 1 } })).toMatchObject({ row: 19, action: waits('rita', A_REVIEW_AWAY) })
    expect(actionOn({ facts: { requested, lastPushAt: NOW - MINUTE } })).toEqual(waits('rita', NOW + 9 * MINUTE))
  })
  test('then the soonest time', () => {
    expect(actionOn({ facts: { pending: 1, lastPushAt: NOW - 4 * MINUTE } })).toEqual(waits('minutes since', NOW + 6 * MINUTE))
    expect(actionOn({ facts: { mergeable: 'unknown', lastPushAt: NOW } })).toEqual(waits('worked out', NOW + MINUTE))
  })
  test('checks that run have no time', () =>
    expect(actionOn({ facts: { pending: 1 } })).toEqual(waits('pending', null)))
  test('no checks an hour after the last push is a problem', () => {
    const none = (minutes: number) => ({ total: 0, checks: read([]), lastPushAt: NOW - minutes * MINUTE })
    const late = { type: 'block', why: 'no checks have started' }
    expect(actionOn({ facts: none(59) })).toEqual(waits('no checks', NOW + MINUTE))
    expect(on({ facts: none(60) })).toMatchObject({ row: 19, action: { ...late, retryAt: null } })
    // Something else can still change with time.
    const slowBot = { settings: { botReviewWaitMinutes: 90 }, profile: { reviewBots: ['lint'] } }
    expect(actionOn({ facts: none(60), ...slowBot })).toEqual({ ...late, retryAt: NOW + 30 * MINUTE })
    expect(actionOn({ facts: { ...none(60), files: unreadable() } })).toEqual(waits('could not read', NOW + MINUTE))
  })
})

describe('rows 20 to 23: the merge', () => {
  const ready = { type: 'none', outcome: 'merge-ready', waitsFor: expect.any(String), retryAt: null }
  test('row 20: never', () => expect(on({ settings: { merge: 'never' } })).toMatchObject({ row: 20, action: ready }))
  test('row 21: a required approval is waited for only by a plain merge', () => {
    const facts = { reviewDecision: 'required' as const }
    expect(on({ facts })).toMatchObject({ row: 21, action: waits('approval', A_REVIEW_AWAY) })
    expect(actionOn({ facts, settings: ANYTIME })).toEqual(merges('when_allowed'))
    expect(actionOn({ facts, settings: { merge: 'admin' } })).toEqual(merges('admin'))
  })
  test('row 22: already armed', () => {
    expect(on({ facts: ARMED, settings: ANYTIME })).toMatchObject({ row: 22, action: ready })
    expect(on({ facts: ARMED, history: OURS, settings: ANYTIME })).toMatchObject({ row: 22, action: ready })
  })
  test('row 22: a PR in the merge queue is merging, but auto-merge alone does not count while awake', () => {
    const profile = { mergeQueue: true }
    for (const settings of [{}, ANYTIME, { merge: 'admin' }] as const) {
      expect(on({ facts: QUEUED, profile, settings })).toMatchObject({ row: 22, action: ready })
      // The profile only knows the queue of the default branch. Another base branch can have one too.
      expect(on({ facts: QUEUED, settings })).toMatchObject({ row: 22, action: ready })
    }
    expect(on({ facts: ARMED, profile })).toMatchObject({ row: 23, action: merges('now') })
  })
  test('row 23: who merges', () => {
    expect(on()).toMatchObject({ row: 23, action: merges('now') })
    expect(actionOn({ settings: ANYTIME })).toEqual(merges('when_allowed'))
    expect(actionOn({ settings: { merge: 'admin', mergeWhen: 'anytime' } })).toEqual(merges('admin'))
  })
  test('a PR that a person armed is still merged by the program', () => {
    expect(actionOn({ facts: ARMED })).toEqual(merges('now'))
    expect(actionOn({ facts: ARMED, settings: { merge: 'admin' } })).toEqual(merges('admin'))
  })
  test.each([
    [['merge', 'rebase', 'squash'], 'squash'], [['merge', 'rebase'], 'rebase'], [['merge'], 'merge'],
  ] as const)('of %o it takes %s', (methods, method) =>
    expect(actionOn({ profile: { methods } })).toEqual(merges('now', method)))
})

describe('an open hold', () => {
  const held = (facts: Partial<PrFacts>, history: Partial<PrHistory> = {}, over: Situation = {}) =>
    on({
      ...over, facts: { ...HOLD.facts, ...facts }, history: { ...HOLD.history, ...history },
    })
  test('lets rows 13 to 16 run', () => {
    expect(held({ behindBase: true }, { seenBefore: false })).toMatchObject({ row: 13, action: REFRESH })
    expect(held(FAILED)).toMatchObject({ row: 14 })
    const both = read([aComment(), aComment({ id: 'inline-1', threadId: 'thread-1' })])
    const readings = [aReading({ kind: 'hold' }), aReading({ commentId: 'inline-1' })]
    expect(held({ comments: both, threads: read([aThread()]) }, { readings })).toMatchObject({ row: 15 })
    expect(held(BOT_REVIEW)).toMatchObject({ row: 16 })
  })
  test.each([{}, ANYTIME, { merge: 'admin' }, { merge: 'never' }] as const)('never gets to the merge with %o', (settings) =>
    expect(held({}, {}, { settings })).toMatchObject({ row: 19, action: waits('rita asked to wait', A_REVIEW_AWAY) }))
})

test('every decision has a reason', () => {
  const all: readonly Situation[] = [
    {}, HOLD, DONE_THREAD, { facts: FORK }, { facts: FAILED }, { facts: BOT_REVIEW }, { rest: { paused: true } },
    { facts: { behindBase: true }, history: { seenBefore: false, refreshed: aRefresh({ status: 'stopped' }) } },
  ]
  expect(all.map((s) => on(s).reason.length > 0)).toEqual(all.map(() => true))
})
