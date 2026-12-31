// The messages between the program and a plugin: one JSON object per line, over the plugin's standard
// input and output. Everything else that a plugin prints to standard output is logged and ignored.
//
//   request   { "id": 1, "method": "facts", "params": { ... } }     program to plugin
//   cancel    { "cancel": 1 }                                       program to plugin; needs no answer
//   response  { "id": 1, "result": ... }                            plugin to program
//             { "id": 1, "error": { "code": "...", "message": "..." } }
//             `resetsAt` in an error: a limit is used up until this time, in milliseconds since 1970
//
// `id` comes first in a response, so that one that is too long can still be matched with its request.
// The first request is `hello`. A plugin always answers it with the version that it speaks itself.
// When its standard input ends, a plugin stops its work and exits.
import { z } from 'zod'
import type { Agent, Forge, Notifier } from '../core/ports.js'

export const PROTOCOL_VERSION = 1
export const PLUGIN_KINDS = ['forge', 'agent', 'notifier'] as const

export type PluginKind = (typeof PLUGIN_KINDS)[number]

export interface Ports {
  readonly forge: Forge
  readonly agent: Agent
  readonly notifier: Notifier
}

// Every kind has this method.
export const CHECK = {
  params: z.object({}),
  result: z.object({
    ok: z.boolean(),
    problems: z.array(z.object({ what: z.string(), fix: z.string() })),
  }),
}

type Method<P, R> = { readonly params: z.ZodType<P>; readonly result: z.ZodType<R> }

// The schemas of an interface's methods. Both sides use them: neither trusts what it gets.
export type MethodsOf<T> = {
  readonly [M in keyof T]: T[M] extends (p: infer P, ...rest: never) => Promise<infer R>
    ? Method<P, R>
    : never
}

const callId = z.int().nonnegative()
const name = z.string().min(1)

export const request = z.object({ id: callId, method: z.string(), params: z.unknown().optional() })
export const cancellation = z.object({ cancel: callId })

export const response = z.object({ id: callId })
export const failure = z.object({ error: z.object({ code: z.string(), message: z.string(), resetsAt: z.number().optional() }) })
export const success = z.object({ result: z.unknown() })

// Another version can have another hello, so this is read first.
export const versionOnly = z.object({ protocol: z.number() })
export const hello = z
  .object({ protocol: z.literal(PROTOCOL_VERSION), kind: z.enum(PLUGIN_KINDS), name, version: name })
  .readonly()

export type Hello = z.output<typeof hello>

// JSON.parse puts a piece of the text in its message, so that message is not used.
export const parseLine = (line: string): unknown => {
  try {
    return JSON.parse(line)
  } catch {
    return undefined
  }
}
