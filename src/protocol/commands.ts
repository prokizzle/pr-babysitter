// The messages between the `babysit` commands and the background program: one JSON object per line, over a local
// socket. Requests and responses are those of messages.ts. After its response, `subscribe` gets each new event:
//
//   event     { "event": { ... } }
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import type { Answer, JournalEvent, Question } from '../core/history.js'
import type { Nothing } from '../core/ports.js'
import type { AgentsNow } from '../core/agent-order.js'
import { AGENT_USES } from '../core/agent-use.js'
import { MODES, SITUATIONS, STOP_ITEMS, type Mode } from '../core/settings-schema.js'
import { REPO_PROBLEMS, type OpenProblem, type RepoStatus, type StatusView } from '../core/status.js'
import type { MethodsOf } from './messages.js'

interface Watched {
  readonly repo: string
  readonly path: string
  readonly mode: 'act' | 'watch-only'
  readonly paused: boolean
}
export interface Added {
  readonly repo: Watched
  // false: it was already there, just like this.
  readonly isNew: boolean
  readonly warning: string
  // What a sandbox does not keep from the code of its PRs.
  readonly limits: readonly string[]
}
export interface Removed {
  readonly repo: Watched
  // Folders that nobody cleans up any more.
  readonly worktrees: readonly string[]
}
export interface StatusReply extends StatusView {
  // Why the config files as they are now are not in force.
  readonly problem: string | null
}
export interface Timeline {
  readonly repo: string
  readonly pr: number
  readonly events: readonly JournalEvent[]
}
export interface WhyReply {
  // More than one if repos share the short name.
  readonly prs: readonly Timeline[]
}
export interface ReposReply {
  readonly repos: readonly Watched[]
}
export interface OpenQuestion extends Pick<Question, 'id' | 'situation' | 'text' | 'proposal' | 'canBeAlways'> {
  readonly repo: string
  readonly pr: number
  // null: it was asked by a version that did not note it.
  readonly title: string | null
  readonly link: string | null
  // Finished code that is pushed if the answer is yes.
  readonly prepared: { readonly path: string; readonly files: readonly string[] } | null
}
export interface QuestionsReply {
  readonly questions: readonly OpenQuestion[]
  // What could not be read. There can be more questions behind it.
  readonly problems: readonly string[]
}
export interface Summary {
  readonly at: number
  // The day on which it was due.
  readonly day: string
  readonly title: string
  readonly body: string
}
export interface AnswerRequest {
  readonly id: string
  readonly choice: Answer['choice']
  // Only for `instead`.
  readonly text: string | null
  // The mode of a standing rule for such cases. null: the answer counts once.
  readonly always: Mode | null
}
export interface Answered {
  readonly id: string
  readonly repo: string
  readonly pr: number
  readonly choice: Answer['choice']
  // false: the same answer was there already.
  readonly isNew: boolean
  // Whether finished code was thrown away for it.
  readonly dropped: boolean
  // The rule that belongs to the question, if there is or was one:
  //   stored    this answer stored it
  //   in_force  it was there before, and the answer too
  //   earlier   it is in force, but from a try that stored no answer. This answer makes no rule
  //   gone      the answer had stored it, and the owner has removed it since
  readonly rule: { readonly id: string; readonly situation: string; readonly mode: Mode; readonly state: 'stored' | 'in_force' | 'earlier' | 'gone' } | null
}

export interface Commands {
  add(p: { readonly path: string; readonly watchOnly: boolean }): Promise<Added>
  remove(p: { readonly path: string }): Promise<Removed>
  status(p: Nothing): Promise<StatusReply>
  // The last daily one. null: there was none.
  summary(p: Nothing): Promise<{ readonly summary: Summary | null }>
  // `repo` is a short or a full name.
  why(p: { readonly repo: string; readonly pr: number }): Promise<WhyReply>
  // Without a repo, all of them.
  pause(p: { readonly repo: string | null }): Promise<ReposReply>
  resume(p: { readonly repo: string | null }): Promise<ReposReply>
  questions(p: Nothing): Promise<QuestionsReply>
  // One that can be answered now. Otherwise the error says why not.
  question(p: { readonly id: string }): Promise<OpenQuestion>
  answer(p: AnswerRequest): Promise<Answered>
}

const mode = z.enum(['act', 'watch-only'])
const watched = z.object({ repo: z.string(), path: z.string(), mode, paused: z.boolean() })
const path = z.string().refine(isAbsolute, 'expected an absolute path')
const nothing = z.strictObject({})
const count = z.int().nonnegative()
const line = z.object({
  pr: z.int(), title: z.string(), line: z.string(), stuck: z.enum(['blocked', 'person']).nullable(), neverRead: z.boolean(),
})
const repoStatus: z.ZodType<RepoStatus> = z.object({
  repo: z.string(), mode, paused: z.boolean(), quietSince: z.number().nullable(), problem: z.string().nullable(),
  problemKind: z.enum(REPO_PROBLEMS).nullable(),
  checkedAt: z.number().nullable(), neverRead: z.boolean(), working: count, needYou: count, prs: z.array(line),
})
const openProblem: z.ZodType<OpenProblem> = z.object({ repo: z.string(), pr: z.int().nullable(), reason: z.string(), since: z.number() })
const agentsNow: z.ZodType<AgentsNow> = z.object({
  work: z.string().nullable(), secondOpinions: z.string().nullable(), isUsual: z.boolean(), why: z.string(),
  agents: z.array(z.object({ name: z.string(), use: z.enum(AGENT_USES), problem: z.string().nullable(), isFromRun: z.boolean(), runs: count, faults: count, isBehind: z.boolean() })),
})
const event: z.ZodType<JournalEvent> = z.object({
  id: z.int(), at: z.number(), repo: z.string(), pr: z.int().nullable(), type: z.string(),
  actionId: z.string().nullable(), reason: z.string(), data: z.unknown(),
})
const somePause = { params: z.strictObject({ repo: z.string().nullable() }), result: z.object({ repos: z.array(watched) }) }
const situation = z.enum([...SITUATIONS, ...STOP_ITEMS, 'weakened_check'])
const openQuestion: z.ZodType<OpenQuestion> = z.object({
  id: z.string(), repo: z.string(), pr: z.int(), title: z.string().nullable(), link: z.string().nullable(), situation,
  text: z.string(), proposal: z.string().nullable(), canBeAlways: z.boolean(),
  prepared: z.object({ path: z.string(), files: z.array(z.string()) }).nullable(),
})
const choice = z.enum(['approve', 'reject', 'instead'])
const ruleMode = z.enum(MODES)

export const COMMANDS: MethodsOf<Commands> = {
  add: {
    params: z.strictObject({ path, watchOnly: z.boolean() }),
    result: z.object({ repo: watched, isNew: z.boolean(), warning: z.string(), limits: z.array(z.string()) }),
  },
  remove: { params: z.strictObject({ path }), result: z.object({ repo: watched, worktrees: z.array(z.string()) }) },
  status: {
    params: nothing,
    result: z.object({
      repos: z.array(repoStatus), problems: z.array(openProblem), problem: z.string().nullable(), agents: agentsNow.nullable(),
      today: z.object({ merged: count, hardCalls: count, questions: count, usd: z.number(), estimated: z.boolean() }),
    }),
  },
  summary: {
    params: nothing,
    result: z.object({ summary: z.object({ at: z.number(), day: z.string(), title: z.string(), body: z.string() }).nullable() }),
  },
  why: {
    params: z.strictObject({ repo: z.string(), pr: z.int().positive() }),
    result: z.object({ prs: z.array(z.object({ repo: z.string(), pr: z.int(), events: z.array(event) })) }),
  },
  pause: somePause,
  resume: somePause,
  questions: { params: nothing, result: z.object({ questions: z.array(openQuestion), problems: z.array(z.string()) }) },
  question: { params: z.strictObject({ id: z.string() }), result: openQuestion },
  answer: {
    params: z.strictObject({ id: z.string(), choice, text: z.string().nullable(), always: ruleMode.nullable() })
      .refine((p) => p.choice === 'instead' || p.text === null, 'only instead has a text'),
    result: z.object({
      id: z.string(), repo: z.string(), pr: z.int(), choice, isNew: z.boolean(), dropped: z.boolean(),
      rule: z.object({ id: z.string(), situation: z.string(), mode: ruleMode, state: z.enum(['stored', 'in_force', 'earlier', 'gone']) }).nullable(),
    }),
  },
}

export const SUBSCRIBE = { params: nothing }
