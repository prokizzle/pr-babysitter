// The shape of a PR's history as JSON. Reading and writing share it, so that each text is known to be
// either an ID, which must stay as it is, or free text, which can be redacted.
import { z } from 'zod'
import type { JobRequest } from '../core/actions.js'
import {
  JOB_KINDS,
  WORK_STATES,
  type HardCall,
  type PrHistory,
  type Question,
  type Work,
} from '../core/history.js'
import { MODES, SITUATIONS, STOP_ITEMS } from '../core/settings-schema.js'

export interface Leaves {
  // Compared with other IDs or used as a key: also versions, SHAs, branches, paths and problems.
  readonly id: z.ZodType<string>
  readonly text: z.ZodType<string>
  // What a job got or gave back.
  readonly data: z.ZodType<unknown>
}

const flag = z.boolean()
const time = z.int()
const count = z.int()
const jobKind = z.enum(JOB_KINDS)

const setOf = <T extends z.ZodType>(item: T) => z.array(item).transform((items) => new Set(items))
const mapOf = <T extends z.ZodType>(key: Leaves['id'], value: T) =>
  z
    .array(z.tuple([key, value]))
    // TypeScript cannot work out the pair's type while T is open.
    .transform((entries) => new Map(entries as (readonly [string, z.output<T>])[]))

const jobRequest = ({ id, data }: Leaves): z.ZodType<JobRequest> =>
  z.strictObject({
    kind: jobKind,
    problem: id,
    tier: z.enum(['cheap', 'mid', 'strong']),
    input: data,
    vendor: z.enum(['any', 'other']),
    attempt: count,
  })

const work = (leaves: Leaves): z.ZodType<Work> =>
  z.strictObject({
    id: leaves.id,
    problem: leaves.id,
    job: z.enum(['change', 'refactor']),
    headSha: leaves.id,
    state: z.enum(WORK_STATES),
    needsAnswer: flag,
    then: jobRequest(leaves).nullable(),
    output: leaves.data,
  })

const round = ({ text }: Leaves) =>
  z.strictObject({
    choice: text,
    reason: text,
    alternatives: z.array(text),
    confidence: z.enum(['low', 'medium', 'high']),
    cannotFix: flag,
    proceed: flag.nullable(),
    verdict: z.strictObject({ agrees: flag, reason: text }).nullable(),
  })

const hardCall = (leaves: Leaves): z.ZodType<HardCall> =>
  z.strictObject({
    id: leaves.id,
    subject: leaves.id.nullable(),
    situation: z.enum(SITUATIONS),
    problem: leaves.id,
    facts: leaves.text,
    rounds: z.array(round(leaves)),
    state: z.enum(['open', 'applied', 'asked', 'blocked', 'closed']),
  })

const answer = ({ text }: Leaves) =>
  z.strictObject({
    choice: z.enum(['approve', 'reject', 'instead']),
    text: text.nullable(),
    scope: z.enum(['once', 'always']),
    mode: z.enum(MODES).nullable(),
  })

const question = (leaves: Leaves): z.ZodType<Question> =>
  z.strictObject({
    id: leaves.id,
    subject: leaves.id.nullable(),
    situation: z.enum([...SITUATIONS, ...STOP_ITEMS, 'weakened_check']),
    problem: leaves.id,
    text: leaves.text,
    proposal: leaves.text.nullable(),
    patchId: leaves.id.nullable(),
    headSha: leaves.id,
    canBeAlways: flag,
    state: z.enum(['open', 'answered', 'closed']),
    answer: answer(leaves).nullable(),
  })

const lastPass = ({ id }: Leaves) =>
  z.strictObject({
    signature: id,
    headSha: id,
    baseBranch: id,
    outcome: z.enum(['merge-ready', 'refactored', 'updated', 'blocked', 'skipped']),
    unresolved: count,
    retryAt: time.nullable(),
  })

const reading = ({ id, text }: Leaves) =>
  z.strictObject({
    commentId: id,
    version: id,
    kind: z.enum(['hold', 'change', 'question', 'none']),
    quote: text,
    settles: z.array(id),
    waitsForPr: count.nullable(),
  })

const refreshed = ({ id, text }: Leaves) =>
  z.strictObject({
    headSha: id,
    baseSha: id,
    status: z.enum(['ok', 'not_rebased', 'conflicts', 'stopped']),
    detail: text,
    retryAt: time.nullable(),
    stopped: z.strictObject({ at: id, onto: id, files: z.array(id) }).nullable(),
  })

const workspace = ({ id }: Leaves) =>
  z.strictObject({
    path: id, headSha: id, baseBranch: id, gitFile: id, gitLinks: mapOf(id, id), gitState: mapOf(id, id).nullable(), isSpent: flag,
  })

export const historyShape = (leaves: Leaves): z.ZodType<PrHistory> => {
  const { id, data } = leaves
  return z.strictObject({
    last: lastPass(leaves).nullable(),
    seenBefore: flag,
    headSeen: z.strictObject({ sha: id, at: time }).nullable(),
    baseSeen: z.strictObject({ branch: id, isRefreshed: flag }).nullable(),
    judgedHead: z.strictObject({ sha: id, patchId: id.nullable() }).nullable(),
    readings: z.array(reading(leaves)),
    ours: setOf(id),
    handled: mapOf(id, id),
    settledByProgram: mapOf(id, id),
    resolvedOnce: setOf(id),
    ourArmings: setOf(time),
    armingUnfinished: flag,
    lastDisarmId: id.nullable(),
    queuedHead: id.nullable(),
    ourPushes: setOf(id),
    attempts: mapOf(id, count),
    results: mapOf(id, z.strictObject({ kind: jobKind, output: data })),
    runningJob: z.strictObject({ kind: jobKind, jobId: id }).nullable(),
    workspace: workspace(leaves).nullable(),
    refreshed: refreshed(leaves).nullable(),
    work: work(leaves).nullable(),
    hardCalls: z.array(hardCall(leaves)),
    questions: z.array(question(leaves)),
  })
}
