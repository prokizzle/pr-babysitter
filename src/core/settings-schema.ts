// The shapes of the settings: what the TOML files may say and what comes out of them.
import { parse, TomlError } from 'smol-toml'
import { z } from 'zod'
import { AGENT_USES, type AgentUse } from './agent-use.js'

export const MODES = ['decide', 'second-opinion', 'ask-me'] as const
export const SITUATIONS = [
  'semantic_conflict',
  'product_decision',
  'undiagnosed_ci',
  'refactor_broke_test',
  'unreachable_coverage',
  'question_from_person',
  'major_dependency_update',
  'superseded_pr',
] as const
export const STOP_ITEMS = [
  'human_hold',
  'human_changes_requested',
  'missing_credentials',
  'irreversible_change',
] as const
export const MERGES = ['auto', 'admin', 'never'] as const
export const MERGE_TIMES = ['awake', 'anytime'] as const
export const DEPENDENCY_UPDATES = ['minor', 'all', 'approve'] as const

export type Mode = (typeof MODES)[number]
export type Situation = (typeof SITUATIONS)[number]
export type StopItem = (typeof STOP_ITEMS)[number]
export const TIERS = ['cheap', 'mid', 'strong'] as const
export type Tier = (typeof TIERS)[number]

const text = z.string().min(1)
const amount = z.number().nonnegative()
const count = z.int().nonnegative()
const slots = z.int().positive()
const mode = z.enum(MODES)
// Agents would take these characters for a pattern, and open or close something else.
const folders = z
  .array(z.string().regex(
    /^~?(?:\/(?!\.{1,2}(?:\/|$))[^/*?[\](){}!\\\p{Cc}]+)+$/u,
    'expected the path of a file or folder that begins with ~/ or /, without . or .. as a part, and without any of * ? [ ] ( ) { } ! \\',
  ))
  .readonly()
const command = z.array(text).min(1).readonly()

const situations = z.partialRecord(z.enum(SITUATIONS), mode).readonly()
const stops = z.partialRecord(z.enum(STOP_ITEMS), z.boolean()).readonly()
const autonomy = z.strictObject({
  on_hard_call: mode.optional(),
  second_opinion_retries: count.optional(),
  situations: situations.optional(),
})

// `[defaults]`, `[repo."name"]` and a repo's own file share these keys.
export const repoTable = z
  .strictObject({
    ...autonomy.shape,
    always_stop: stops.optional(),
    merge: z.enum(MERGES).optional(),
    merge_when: z.enum(MERGE_TIMES).optional(),
    wait_for_reviewers: z.boolean().optional(),
    hold_labels: z.array(text).readonly().optional(),
    dependency_updates: z.enum(DEPENDENCY_UPDATES).optional(),
    check_command: text.optional(),
    daily_limit_usd: amount.optional(),
    job_limit_usd: amount.optional(),
    settle_minutes: amount.optional(),
    bot_review_wait_minutes: amount.optional(),
    sandbox: z.boolean().optional(),
  })
  .readonly()

const price = z.strictObject({ in: amount, out: amount }).readonly()
const tiers = <T extends z.ZodType>(value: T) =>
  z.strictObject({ cheap: value.optional(), mid: value.optional(), strong: value.optional() })

export const ownerFile = z.strictObject({
  autonomy: autonomy.optional(),
  always_stop: stops.optional(),
  defaults: repoTable.optional(),
  repo: z.record(z.string(), repoTable).optional(),
  jobs: z.strictObject({ total: slots.optional(), per_repo: slots.optional() }).optional(),
  summary: z
    .strictObject({ at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'expected HH:MM').optional() })
    .optional(),
  sandbox: z.strictObject({ caches: folders.optional(), closed: folders.optional() }).optional(),
  worktrees: z.strictObject({ dir: text.optional() }).optional(),
  agent: z
    .array(
      z.strictObject({
        name: text,
        use: z.enum(AGENT_USES).optional(),
        models: tiers(text).readonly().optional(),
        prices: tiers(price).readonly().optional(),
      }),
    )
    .optional(),
  notify: z
    .array(
      z.strictObject({
        plugin: text,
        command: command.optional(),
        events: z.array(text).readonly().optional(),
      }),
    )
    .optional(),
  plugin: z.array(z.strictObject({ name: text, command }).readonly()).readonly().optional(),
})

export const rulesFile = z.strictObject({
  rule: z
    .array(
      z
        .strictObject({
          id: text,
          repo: z.string().regex(/^[^/\s]+\/[^/\s]+$/, 'expected owner/name'),
          situation: z.enum(SITUATIONS),
          mode,
          guidance: text.nullable().default(null),
          date: z.iso.date(),
          question: text,
        })
        .readonly(),
    )
    .readonly()
    .optional(),
})

export type RepoConfig = z.output<typeof repoTable>
export type StandingRule = NonNullable<z.output<typeof rulesFile>['rule']>[number]

export interface SituationSetting {
  readonly mode: Mode
  readonly guidance: readonly string[]
  // The level that set the mode.
  readonly source: string
}

export interface RepoSettings {
  readonly modes: Readonly<Record<Situation, SituationSetting>>
  readonly secondOpinionRetries: number
  readonly alwaysStop: Readonly<Record<StopItem, boolean>>
  readonly merge: (typeof MERGES)[number]
  readonly mergeWhen: (typeof MERGE_TIMES)[number]
  readonly waitForReviewers: boolean
  // A PR with one of these labels waits.
  readonly holdLabels: readonly string[]
  readonly dependencyUpdates: (typeof DEPENDENCY_UPDATES)[number]
  readonly checkCommand: string | null
  readonly dailyLimitUsd: number
  readonly jobLimitUsd: number
  readonly settleMinutes: number
  readonly botReviewWaitMinutes: number
  readonly sandbox: boolean
}

export interface GlobalSettings {
  readonly jobsTotal: number
  readonly jobsPerRepo: number
  readonly summaryAt: string
  // null: the daemon uses its own default folder.
  readonly worktreesDir: string | null
  // For jobs that run code of a PR, besides those that the program knows. Each path begins with `~/` or `/`.
  readonly sandbox: {
    // Folders that they may write to.
    readonly caches: readonly string[]
    // Files and folders that they must not read.
    readonly closed: readonly string[]
  }
  readonly agents: readonly {
    readonly name: string
    // null: the agent's own default.
    readonly use: AgentUse | null
    readonly models: Readonly<Partial<Record<Tier, string>>>
    readonly prices: Readonly<Partial<Record<Tier, { readonly in: number; readonly out: number }>>>
  }[]
  readonly notify: readonly {
    readonly plugin: string
    readonly command: readonly string[] | null
    // null: the four default notices.
    readonly events: readonly string[] | null
  }[]
  readonly plugins: readonly { readonly name: string; readonly command: readonly string[] }[]
}

export interface OwnerConfig {
  // `[autonomy]`, `[always_stop]` and `[defaults]` as one table.
  readonly defaults: RepoConfig
  // Keyed by the full repo name in lower case.
  readonly repos: Readonly<Record<string, RepoConfig>>
  // The names, as written, of tables that belong to no watched repo. One can be a typo.
  readonly unwatched: readonly string[]
  readonly global: GlobalSettings
}

export type Parsed<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: readonly string[] }

export const failed = (errors: readonly string[]) => ({ ok: false, errors }) as const

export const parseToml = <S extends z.ZodType>(source: string, schema: S): Parsed<z.output<S>> => {
  let data: unknown
  try {
    data = parse(source)
  } catch (error) {
    if (!(error instanceof TomlError)) throw error
    return failed([`line ${error.line}: ${error.message.split('\n', 1).join('')}`])
  }
  const result = schema.safeParse(data)
  if (result.success) return { ok: true, value: result.data }
  return failed(result.error.issues.map((i) => `${i.path.join('.') || 'top level'}: ${i.message}`))
}
