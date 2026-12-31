// What an agent plugin is asked, and what its answers must look like.
import { z } from 'zod'
import type { Agent } from '../core/ports.js'
import { CHECK, type MethodsOf } from './messages.js'

export type { Agent, AgentModels, AgentReport, AgentResult, AgentRun, Checkable, CheckReport, Nothing, Price } from '../core/ports.js'

const text = z.string()
const path = z.string().min(1)
const count = z.int().nonnegative()
const tier = z.enum(['cheap', 'mid', 'strong'])
const price = z.object({ in: z.number().nonnegative(), out: z.number().nonnegative() })
const models = z.object({
  defaults: z.partialRecord(tier, z.object({ model: z.string().min(1), isSmall: z.boolean() })),
  prices: z.record(text, price),
})
const cost = {
  usd: z.number().nonnegative().nullable(),
  tokens: z.object({ in: count, out: count }).nullable(),
  price: price.nullish(),
}

export const AGENT_METHODS: MethodsOf<Agent> = {
  check: { params: CHECK.params, result: CHECK.result.extend({ models: models.optional() }) },
  run: {
    params: z.object({
      cwd: path,
      prompt: text,
      schema: z.record(text, z.unknown()),
      tier,
      model: z.string().min(1).nullable(),
      writable: z.boolean(),
      sandbox: z.boolean(),
      extraWritable: z.array(path),
      denyRead: z.array(path),
      denyWrite: z.array(path),
      limitUsd: z.number().nonnegative(),
      limitMs: z.int().positive(),
    }),
    // The output itself is checked by whoever asked for it.
    result: z.discriminatedUnion('ok', [
      z.object({ ok: z.literal(true), output: z.unknown(), ...cost }),
      z.object({
        ok: z.literal(false),
        why: z.enum(['budget', 'time', 'login', 'unavailable', 'crash', 'bad_output']),
        detail: text,
        ...cost,
      }),
    ]),
  },
}
