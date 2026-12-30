// Turns history and events into JSON and back. What comes back is checked in full: a damaged row must
// be an error, because an empty history would forget holds and finished actions.
import { z } from 'zod'
import type { JobRequest } from '../core/actions.js'
import type { HardCall, JournalEvent, PrHistory, Question, Work } from '../core/history.js'
import { MODES, SITUATIONS, STOP_ITEMS } from '../core/settings-schema.js'
import { redact } from '../shared/redact.js'

const text = z.string()
const flag = z.boolean()
const time = z.int()
const count = z.int()
const setOf = <T extends z.ZodType>(item: T) => z.array(item).transform((items) => new Set(items))
const mapOf = <T extends z.ZodType>(value: T) =>
  z
    .array(z.tuple([text, value]))
    // TypeScript cannot work out the pair's type while T is open.
    .transform((entries) => new Map(entries as (readonly [string, z.output<T>])[]))

const jobKind = z.enum([
  'read_comments',
  'diagnose_ci',
  'change',
  'refactor',
  'decide',
  'check_decision',
  'review_change',
  'assess_irreversible',
])

const jobRequest: z.ZodType<JobRequest> = z.strictObject({
  kind: jobKind,
  problem: text,
  tier: z.enum(['cheap', 'mid', 'strong']),
  input: z.unknown(),
  vendor: z.enum(['any', 'other']),
  attempt: count,
})

const work: z.ZodType<Work> = z.strictObject({
  id: text,
  problem: text,
  job: z.enum(['change', 'refactor']),
  headSha: text,
  state: z.enum(['returned', 'verified', 'reviewed', 'pushed', 'dropped']),
  needsAnswer: flag,
  then: jobRequest.nullable(),
  output: z.unknown(),
})

const round = z.strictObject({
  choice: text,
  reason: text,
  alternatives: z.array(text),
  confidence: z.enum(['low', 'medium', 'high']),
  cannotFix: flag,
  proceed: flag.nullable(),
  verdict: z.strictObject({ agrees: flag, reason: text }).nullable(),
})

const hardCall: z.ZodType<HardCall> = z.strictObject({
  id: text,
  subject: text.nullable(),
  situation: z.enum(SITUATIONS),
  problem: text,
  facts: text,
  rounds: z.array(round),
  state: z.enum(['open', 'applied', 'asked', 'blocked', 'closed']),
})

const answer = z.strictObject({
  choice: z.enum(['approve', 'reject', 'instead']),
  text: text.nullable(),
  scope: z.enum(['once', 'always']),
  mode: z.enum(MODES).nullable(),
})

const question: z.ZodType<Question> = z.strictObject({
  id: text,
  subject: text.nullable(),
  situation: z.enum([...SITUATIONS, ...STOP_ITEMS, 'weakened_check']),
  problem: text,
  text,
  proposal: text.nullable(),
  patchId: text.nullable(),
  headSha: text,
  canBeAlways: flag,
  state: z.enum(['open', 'answered', 'closed']),
  answer: answer.nullable(),
})

const lastPass = z.strictObject({
  signature: text,
  headSha: text,
  baseBranch: text,
  outcome: z.enum(['merge-ready', 'refactored', 'updated', 'blocked', 'skipped']),
  unresolved: count,
  retryAt: time.nullable(),
})

const reading = z.strictObject({
  commentId: text,
  version: text,
  kind: z.enum(['hold', 'change', 'question', 'none']),
  quote: text,
  settles: z.array(text),
  waitsForPr: count.nullable(),
})

const refreshed = z.strictObject({
  headSha: text,
  baseSha: text,
  status: z.enum(['ok', 'not_rebased', 'conflicts', 'stopped']),
  detail: text,
  retryAt: time.nullable(),
})

const storedHistory: z.ZodType<PrHistory> = z.strictObject({
  last: lastPass.nullable(),
  seenBefore: flag,
  headSeen: z.strictObject({ sha: text, at: time }).nullable(),
  readings: z.array(reading),
  ours: setOf(text),
  handled: mapOf(text),
  settledByProgram: mapOf(text),
  resolvedOnce: setOf(text),
  ourArmings: setOf(time),
  armingUnfinished: flag,
  lastDisarmId: text.nullable(),
  ourPushes: setOf(text),
  attempts: mapOf(count),
  results: mapOf(z.strictObject({ kind: jobKind, output: z.unknown() })),
  runningJob: z.strictObject({ kind: jobKind, jobId: text }).nullable(),
  workspace: z
    .strictObject({ path: text, headSha: text, baseBranch: text, gitFile: text })
    .nullable(),
  refreshed: refreshed.nullable(),
  work: work.nullable(),
  hardCalls: z.array(hardCall),
  questions: z.array(question),
})

const storedEvent = z.strictObject({
  id: z.int().positive(),
  at: time,
  repo: text,
  pr: z.int().positive().nullable(),
  type: text,
  actionId: text.nullable(),
  reason: text,
  data: text,
})

// JSON.parse puts a piece of the text in its message, so that message is not used.
const parseJson = (json: string): { readonly value: unknown } | null => {
  try {
    return { value: JSON.parse(json) }
  } catch {
    return null
  }
}

// JSON has no sets and maps. They become lists.
const listed = (value: unknown): unknown =>
  value instanceof Set || value instanceof Map ? [...value] : value

const redacted = (value: unknown): unknown => {
  const plain = listed(value)
  if (typeof plain === 'string') return redact(plain)
  if (typeof plain !== 'object' || plain === null || Array.isArray(plain)) return plain
  return Object.fromEntries(Object.entries(plain).map(([key, item]) => [redact(key), item]))
}

export const encodeEventData = (data: unknown): string =>
  JSON.stringify(data ?? null, (_, value: unknown) => redacted(value))

export const encodeHistory = (history: PrHistory): string =>
  JSON.stringify(history, (_, value: unknown) => listed(value))

export const decodeHistory = (json: string, problem: string): PrHistory => {
  const parsed = parseJson(json)
  if (parsed === null) throw new Error(`${problem}: it is not JSON`)
  const result = storedHistory.safeParse(parsed.value)
  if (!result.success) throw new Error(`${problem}: ${z.prettifyError(result.error)}`)
  return result.data
}

export const decodeEvent = (row: Readonly<Record<string, unknown>>): JournalEvent => {
  const result = storedEvent.safeParse(row)
  const data = result.success ? parseJson(result.data.data) : null
  if (!result.success || data === null)
    throw new Error(`Event ${String(row['id'])} in the journal is damaged`)
  return { ...result.data, data: data.value }
}
