// What each kind of job has to return. Plugins hand on whatever an agent said, so it is checked against these here.
import { z } from 'zod'
import { needsCode } from '../core/hard-calls.js'
import type { JobKind } from '../core/history.js'
import { SITUATIONS } from '../core/settings-schema.js'

const text = z.string()
const words = z.string().trim().min(1)

const reading = z.strictObject({
  commentId: text,
  version: text,
  kind: z.enum(['hold', 'change', 'question', 'none']),
  quote: text,
  settles: z.array(text),
  waitsForPr: z.number().nullable(),
  isOnlyCondition: z.boolean(),
})

const changed = {
  summary: words,
  commits: z.array(z.strictObject({ message: words, paths: z.array(words) })),
  tests: z.array(z.strictObject({ command: text, passed: z.boolean() })),
  hardCall: z.strictObject({ situation: z.enum(SITUATIONS.filter(needsCode)), question: words }).nullable(),
  // Why, and what the code should look like after it.
  needsRefactor: words.nullable(),
  // Its name.
  missingCredential: words.nullable(),
}

export const JOB_SCHEMAS = {
  read_comments: z.strictObject({ readings: z.array(reading) }),
  diagnose_ci: z.strictObject({
    failure: words,
    file: text,
    cause: text,
    fix: text,
    flake: z.boolean(),
    kind: z.enum(['code', 'coverage', 'credentials', 'outage', 'unknown']),
    gaps: z.array(z.strictObject({ file: words, lines: words })),
    needsRefactor: z.boolean(),
  }),
  change: z.strictObject({
    ...changed,
    items: z.array(z.strictObject({ commentId: text, result: z.enum(['fixed', 'no_change', 'already_done']), reply: words })),
  }),
  refactor: z.strictObject(changed),
  decide: z.strictObject({
    choice: words,
    reason: words,
    alternatives: z.array(text),
    confidence: z.enum(['low', 'medium', 'high']),
    cannotFix: z.boolean(),
    proceed: z.boolean().nullable(),
  }),
  check_decision: z.strictObject({ agrees: z.boolean(), reason: words }),
  // One sentence for each place.
  review_change: z.strictObject({ weakensChecks: z.boolean(), where: z.array(words), reason: words }),
  assess_irreversible: z.strictObject({ irreversible: z.boolean(), reason: words }),
} as const satisfies Record<JobKind, z.ZodType>

export type JobOutputs = { readonly [K in JobKind]: z.output<(typeof JOB_SCHEMAS)[K]> }

export const reviewAnswer = JOB_SCHEMAS.review_change

type Json = { readonly [key: string]: unknown }

// Agents know different drafts, and some refuse a keyword that they do not know. The rest is checked here.
const plain = (schema: Json): Json => {
  const { type, enum: values, properties, required, items, anyOf } = schema as Json & {
    readonly properties?: Readonly<Record<string, Json>>
    readonly items?: Json
    readonly anyOf?: readonly Json[]
  }
  return {
    ...(type === undefined ? {} : { type }),
    ...(values === undefined ? {} : { enum: values }),
    ...(properties === undefined ? {} : {
      properties: Object.fromEntries(Object.entries(properties).map(([name, s]) => [name, plain(s)])),
      required,
      additionalProperties: false,
    }),
    ...(items === undefined ? {} : { items: plain(items) }),
    ...(anyOf === undefined ? {} : { anyOf: anyOf.map(plain) }),
  }
}

export const jsonSchemaOf = (kind: JobKind): object => plain(z.toJSONSchema(JOB_SCHEMAS[kind]) as Json)
