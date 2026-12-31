// Whether what an agent returned can be used. This comes before anything of it is stored: the journal takes secrets
// out of what it stores, so afterwards nobody could see that there was one.
import { z } from 'zod'
import type { JobRequest } from '../core/actions.js'
import { checkedReadings, groupFor } from '../core/comment-groups.js'
import type { PrFacts } from '../core/facts.js'
import type { JobKind } from '../core/history.js'
import type { Known } from '../core/people.js'
import { SITUATIONS, type Situation } from '../core/settings-schema.js'
import { JOB_SCHEMAS, type JobOutputs } from './job-schemas.js'
import { outgoingProblems, type OutgoingProblem } from './outgoing.js'
import { commentRefs } from './prompts/common.js'

export interface AskedFor {
  readonly request: JobRequest
  readonly facts: PrFacts
  readonly known: Known
}

export type JobOutput = JobOutputs[JobKind]

export type Checked =
  | { readonly is: 'good'; readonly output: JobOutput }
  // It is not what the schema asks for.
  | { readonly is: 'unfit' }
  // The place in the output and the kind of secret, never the secret.
  | { readonly is: 'secret'; readonly problems: readonly OutgoingProblem[] }

const textsIn = (value: unknown, where: readonly string[] = []): readonly { readonly where: string; readonly text: string }[] => {
  if (typeof value === 'string') return [{ where: where.join('.'), text: value }]
  if (typeof value !== 'object' || value === null) return []
  return Object.entries(value).flatMap(([key, inner]) => textsIn(inner, [...where, key]))
}

// The names in it come from the schema, so they can hold no secret themselves.
const secretsIn = (output: JobOutput): readonly OutgoingProblem[] =>
  textsIn(output).flatMap(({ where, text }) => outgoingProblems({ texts: [text], addedLines: [] }).map(({ pattern }) => ({ where, pattern })))

const MUST_SAY: readonly Situation[] = ['major_dependency_update', 'superseded_pr']
const aboutCall = z.object({ call: z.object({ situation: z.enum(SITUATIONS) }) })
const withComments = z.object({ comments: commentRefs.default([]) })

const good = (output: JobOutput): Checked => ({ is: 'good', output })

const checkDecision = (input: unknown, output: JobOutputs['decide']): Checked => {
  if (!MUST_SAY.includes(aboutCall.parse(input).call.situation)) return good({ ...output, proceed: null })
  return output.proceed === null ? { is: 'unfit' } : good(output)
}

const checkReadings = ({ request, facts, known }: AskedFor, { readings }: JobOutputs['read_comments']): Checked => {
  const group = groupFor(facts, known, withComments.parse(request.input).comments)
  return good({ readings: checkedReadings(group, readings).map((r) => ({ ...r, settles: [...r.settles] })) })
}

const checkItems = (input: unknown, output: JobOutputs['change']): Checked => {
  const asked = new Set(withComments.parse(input).comments.map((c) => c.id))
  return good({ ...output, items: output.items.filter((i) => asked.has(i.commentId)) })
}

export const checkAnswer = (asked: AskedFor, output: unknown): Checked => {
  const { kind, input } = asked.request
  const read = JOB_SCHEMAS[kind].safeParse(output)
  if (!read.success) return { is: 'unfit' }
  const problems = secretsIn(read.data)
  if (problems.length > 0) return { is: 'secret', problems }
  switch (kind) {
    case 'read_comments':
      return checkReadings(asked, read.data as JobOutputs['read_comments'])
    case 'decide':
      return checkDecision(input, read.data as JobOutputs['decide'])
    case 'change':
      return checkItems(input, read.data as JobOutputs['change'])
    default:
      return good(read.data)
  }
}
