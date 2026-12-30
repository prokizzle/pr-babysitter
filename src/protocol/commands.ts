// The messages between the `babysit` commands and the background program: one JSON object per line, over a local
// socket. Requests and responses are those of messages.ts. After its response, `subscribe` gets each new event:
//
//   event     { "event": { ... } }
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import type { JournalEvent } from '../core/history.js'
import type { Nothing } from '../core/ports.js'
import type { RepoStatus, StatusView } from '../core/status.js'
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

export interface Commands {
  add(p: { readonly path: string; readonly watchOnly: boolean }): Promise<Added>
  remove(p: { readonly path: string }): Promise<{ readonly repo: Watched }>
  status(p: Nothing): Promise<StatusReply>
  // `repo` is a short or a full name.
  why(p: { readonly repo: string; readonly pr: number }): Promise<WhyReply>
  // Without a repo, all of them.
  pause(p: { readonly repo: string | null }): Promise<ReposReply>
  resume(p: { readonly repo: string | null }): Promise<ReposReply>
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
  neverRead: z.boolean(), working: count, needYou: count, prs: z.array(line),
})
const event: z.ZodType<JournalEvent> = z.object({
  id: z.int(), at: z.number(), repo: z.string(), pr: z.int().nullable(), type: z.string(),
  actionId: z.string().nullable(), reason: z.string(), data: z.unknown(),
})
const somePause = { params: z.strictObject({ repo: z.string().nullable() }), result: z.object({ repos: z.array(watched) }) }

export const COMMANDS: MethodsOf<Commands> = {
  add: {
    params: z.strictObject({ path, watchOnly: z.boolean() }),
    result: z.object({ repo: watched, isNew: z.boolean(), warning: z.string() }),
  },
  remove: { params: z.strictObject({ path }), result: z.object({ repo: watched }) },
  status: {
    params: nothing,
    result: z.object({
      repos: z.array(repoStatus), problem: z.string().nullable(),
      today: z.object({ merged: count, hardCalls: count, questions: count, usd: z.number(), estimated: z.boolean() }),
    }),
  },
  why: {
    params: z.strictObject({ repo: z.string(), pr: z.int().positive() }),
    result: z.object({ prs: z.array(z.object({ repo: z.string(), pr: z.int(), events: z.array(event) })) }),
  },
  pause: somePause,
  resume: somePause,
}

export const SUBSCRIBE = { params: nothing }
