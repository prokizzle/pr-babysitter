// What the answer of an agent leads to: what is remembered of it, from which the core decides the next step.
import { z } from 'zod'
import type { JobRequest } from '../core/actions.js'
import type { PrFacts } from '../core/facts.js'
import { decisionsFor, mustHold, newCall, withAttempts, withRound, withVerdict } from '../core/hard-calls.js'
import { SITUATIONS } from '../core/settings-schema.js'
import type { HardCall, PrHistory, Work } from '../core/history.js'
import { credentialKey, earlierKey, keptAt, secretKey, structureKey, withKept } from '../core/kept.js'
import { attemptsAt, CHANGES, isConflict } from '../core/problem.js'
import { answersAboutLogin } from '../core/questions.js'
import { workId } from '../core/work.js'
import { outputOf, type WorkOutput } from '../core/work-output.js'
import type { LostJob } from './job-recovery.js'
import type { JobOutputs } from './job-schemas.js'
import type { EndedJob } from './job-types.js'

type Patch = Partial<PrHistory>

export interface JobAsked {
  readonly request: JobRequest
  readonly facts: PrFacts
  readonly now: number
  // Where the worktree was when the agent began. null: it had none.
  readonly begun: Pick<WorkOutput, 'startedAt' | 'how'> | null
  // Without one, the word of the agent about its tests has to do.
  readonly hasCheckCommand: boolean
}

const called = z.object({
  call: z.object({ id: z.string(), subject: z.string().nullable(), situation: z.enum(SITUATIONS), problem: z.string(), facts: z.string() }),
})
const forWriter = z.object({
  facts: z.string(),
  comments: z.array(z.object({ id: z.string(), version: z.string() })).default([]),
  then: z.custom<JobRequest>().optional(),
})

const isWriter = (kind: JobRequest['kind']): boolean => kind === 'change' || kind === 'refactor'

export const reviewKey = (work: Work): string => JSON.stringify(['review', work.id, outputOf(work)?.head ?? null])

const spent = (h: PrHistory): Patch => (h.workspace === null ? {} : { workspace: { ...h.workspace, isSpent: true } })

const oneMore = (attempts: PrHistory['attempts'], ...keys: readonly string[]): PrHistory['attempts'] =>
  keys.reduce((all, key) => new Map([...all, [key, (all.get(key) ?? 0) + 1]]), attempts)

// The attempt counts. The next one hears why this one was of no use.
const failedChange = (h: PrHistory, { problem }: Pick<JobRequest, 'problem'>, why: string): Patch =>
  ({ ...spent(h), attempts: oneMore(h.attempts, problem, CHANGES), results: withKept(h, earlierKey(problem), why) })

const addCall = (h: PrHistory, call: Omit<HardCall, 'id' | 'rounds' | 'state'>): Pick<PrHistory, 'hardCalls'> =>
  ({ hardCalls: [...h.hardCalls, newCall(h, call)] })

// A refactor made a test fail that passed before.
export const brokeTest = (h: PrHistory, problem: string, facts: string, detail: string): Patch => {
  // Somebody decided about this already, and it did not help.
  if (decisionsFor(h, problem).length > 0) return { results: withKept(h, earlierKey(problem), detail) }
  return addCall(h, { situation: 'refactor_broke_test', subject: null, problem, facts: `${facts}\nA refactor for it broke a test: ${detail}` })
}

type Changed = JobOutputs['change'] | JobOutputs['refactor']

// What the agent could not do by itself. null: nothing, or it said that before and it was settled.
const setAside = (h: PrHistory, { request: { kind, problem, input } }: JobAsked, o: Changed): Patch | null => {
  const { facts } = forWriter.parse(input)
  const attempts = oneMore(h.attempts, CHANGES)
  if (o.missingCredential !== null)
    return { ...spent(h), attempts, results: withKept(h, credentialKey(problem), o.missingCredential, answersAboutLogin(h, problem)) }
  const isDecided = decisionsFor(h, problem).length > 0
  if (o.hardCall !== null && !isDecided) {
    const { situation, question } = o.hardCall
    return { ...spent(h), attempts, ...addCall(h, { situation, subject: null, problem, facts: `${facts}\n${question}` }) }
  }
  const isNew = keptAt(h, structureKey(problem)) === null
  return o.needsRefactor !== null && kind === 'change' && !isDecided && isNew
    ? { ...spent(h), attempts, results: withKept(h, structureKey(problem), o.needsRefactor) }
    : null
}

// The problem of a hard call about these conflicts for which the owner was asked. Its answer is for all of the rebase.
const problemOfWork = (h: PrHistory, problem: string): string =>
  (isConflict(problem) ? h.hardCalls.find((c) => c.state === 'asked' && isConflict(c.problem))?.problem : undefined) ?? problem

const newWork = (h: PrHistory, a: JobAsked & { readonly begun: NonNullable<JobAsked['begun']> }, o: Changed): Work => {
  const { request: { kind, problem, attempt, input }, facts: pr, begun } = a
  const { facts, comments, then } = forWriter.parse(input)
  const job = kind === 'refactor' ? kind : 'change'
  const items = 'items' in o ? o.items : []
  // The refactor before it is in the same worktree, and is pushed with it.
  const before = h.work?.job === 'refactor' ? h.work : null
  const isToPush = o.commits.length > 0 || begun.how !== null || begun.startedAt !== pr.headSha
  const named = problemOfWork(h, problem)
  const onto = begun.how === null ? (outputOf(before)?.onto ?? null) : (h.refreshed?.stopped?.onto ?? null)
  const output: WorkOutput = {
    facts, comments, summary: o.summary, commits: o.commits, items, ...begun, onto, head: null, checkFolder: null,
    weakened: outputOf(before)?.weakened ?? [],
    files: outputOf(before)?.files ?? [],
    refactored: job === 'refactor' ? o.summary : (outputOf(before)?.refactored ?? null),
  }
  return {
    id: workId(problem, job, attempt), problem: named, job, headSha: pr.headSha, state: isToPush ? 'returned' : 'pushed',
    needsAnswer: before?.needsAnswer === true || mustHold(h, named), then: then ?? null, output,
  }
}

const whyUseless = (h: PrHistory, { request: { kind, problem }, begun, hasCheckCommand }: JobAsked, o: Changed): string | null => {
  if (o.hardCall !== null) return `the agent asked again: ${o.hardCall.question}`
  if (o.needsRefactor !== null) return `the agent says that a refactor is necessary: ${o.needsRefactor}`
  const failed = o.tests.filter((t) => !t.passed).map((t) => t.command)
  if (!hasCheckCommand && kind === 'change' && failed.length > 0) return `these tests failed: ${failed.join(', ')}`
  const items = 'items' in o ? o.items.length : 0
  // A rebase can go on without a change of the files.
  if (o.commits.length === 0 && items === 0 && begun?.how == null) return `the agent changed nothing: ${o.summary}`
  // The owner would be asked about code that is not there.
  return o.commits.length === 0 && begun?.how == null && mustHold(h, problem) ? 'the agent changed no code' : null
}

const afterChange = (h: PrHistory, a: JobAsked, o: Changed): Patch => {
  const { request, begun, hasCheckCommand } = a
  const aside = setAside(h, a, o)
  if (aside !== null) return aside
  const useless = begun === null ? 'it had no worktree' : whyUseless(h, a, o)
  if (begun === null || useless !== null) return failedChange(h, request, useless ?? '')
  const broken = o.tests.filter((t) => !t.passed).map((t) => t.command)
  if (request.kind === 'refactor' && !hasCheckCommand && broken.length > 0) {
    const counted = { ...h, ...failedChange(h, request, `the refactor broke ${broken.join(', ')}`) }
    return { ...failedChange(h, request, `the refactor broke ${broken.join(', ')}`), ...brokeTest(counted, request.problem, forWriter.parse(request.input).facts, broken.join(', ')) }
  }
  // A refactor is the first half of one attempt.
  const attempts = request.kind === 'refactor' ? oneMore(h.attempts, CHANGES) : oneMore(h.attempts, request.problem, CHANGES)
  return { attempts, work: newWork(h, { ...a, begun }, o) }
}

const withResult = (h: PrHistory, key: string, kind: JobRequest['kind'], output: unknown): Patch =>
  ({ results: new Map([...h.results, [key, { kind, output }]]) })

const afterAnswer = (h: PrHistory, a: JobAsked, output: EndedJob & { readonly is: 'done' }): Patch => {
  const { kind, problem, input } = a.request
  const o = output.output
  switch (kind) {
    case 'read_comments': {
      const { readings } = o as JobOutputs['read_comments']
      const isNew = (r: { readonly commentId: string; readonly version: string }) =>
        !readings.some((n) => n.commentId === r.commentId && n.version === r.version)
      return { readings: [...h.readings.filter(isNew), ...readings.map(({ isOnlyCondition: _, ...reading }) => reading)] }
    }
    case 'diagnose_ci':
      return withResult(h, problem, kind, { ...o, at: a.now })
    case 'review_change':
      return h.work === null ? {} : withResult(h, reviewKey(h.work), kind, o)
    case 'assess_irreversible':
      return withResult(h, z.object({ patch: z.string() }).parse(input).patch, kind, o)
    case 'decide':
      return withRound(h, called.parse(input).call, o as JobOutputs['decide'])
    case 'check_decision':
      return withVerdict(h, called.parse(input).call.id, o as JobOutputs['check_decision'])
    case 'change':
    case 'refactor':
      return afterChange(h, a, o as Changed)
  }
}

// The places and the patterns are remembered, never the secret.
const afterSecret = (h: PrHistory, { request, facts }: JobAsked, where: string): Patch => {
  // Without the review, its change cannot be pushed. So this is a secret of the change.
  const isReview = request.kind === 'review_change'
  const asked = isReview ? { ...request, kind: 'change' as const } : request
  return {
    ...(isReview ? spent(h) : {}),
    results: withKept(h, secretKey(asked, facts.headSha), where),
    ...(isWriter(request.kind) ? { attempts: oneMore(h.attempts, CHANGES) } : {}),
  }
}

export const inWords = (problems: Extract<EndedJob, { is: 'secret' }>['problems']): string =>
  problems.map((p) => `${p.where} (${p.pattern})`).join(', ')

export const patchFor = (h: PrHistory, a: JobAsked, o: EndedJob): Patch => {
  const gone = o.isWorktreeGone ? spent(h) : {}
  // Somebody pushed meanwhile, so this is about code that is no longer there. What a comment means stays true.
  const isStale = h.headSeen !== null && h.headSeen.sha !== a.facts.headSha && a.request.kind !== 'read_comments'
  if (isStale) return isWriter(a.request.kind) ? spent(h) : gone
  switch (o.is) {
    case 'done':
      return { ...gone, ...afterAnswer(h, a, o) }
    case 'secret':
      return { ...gone, ...afterSecret(h, a, inWords(o.problems)) }
    case 'failed':
      if (isWriter(a.request.kind)) return { ...gone, ...failedChange(h, a.request, o.detail) }
      // The others are asked again after a gap, and `giveUp` counts from the journal how often that may cost money.
      return a.request.kind === 'diagnose_ci' ? { ...gone, attempts: oneMore(h.attempts, a.request.problem) } : gone
    case 'waits':
    case 'cancelled':
      return gone
  }
}

// A job that the program did not see to its end.
export const patchForLost = (h: PrHistory, { kind, problem, isWorktreeGone }: LostJob): Patch => {
  const gone = isWorktreeGone ? spent(h) : {}
  if (isWriter(kind)) return { ...gone, attempts: oneMore(h.attempts, problem, CHANGES) }
  return kind === 'diagnose_ci' ? { ...gone, attempts: withAttempts(h, problem, attemptsAt(h, problem) + 1) } : gone
}
