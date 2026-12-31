import { expect, test } from 'vitest'
import { JOB_KINDS } from '../../src/core/history.js'
import { jsonSchemaOf, JOB_SCHEMAS } from '../../src/daemon/job-schemas.js'
import { ANSWERS } from '../fakes/agent.js'

const PLAIN = ['type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'anyOf']
type Schema = { readonly [key: string]: unknown }
// Every schema in it, without the names of the fields.
const parts = (s: Schema): readonly Schema[] => [
  s,
  ...Object.values((s['properties'] ?? {}) as Record<string, Schema>).flatMap(parts),
  ...(s['items'] === undefined ? [] : parts(s['items'] as Schema)),
  ...((s['anyOf'] ?? []) as readonly Schema[]).flatMap(parts),
]

test.each(JOB_KINDS)('%s has a schema with plain keywords only, and every field is required', (kind) => {
  const all = parts(jsonSchemaOf(kind) as Schema)
  expect([...new Set(all.flatMap(Object.keys))].filter((key) => !PLAIN.includes(key))).toEqual([])
  for (const s of all.filter((p) => p['type'] === 'object')) {
    expect(s['additionalProperties']).toBe(false)
    expect(s['required']).toEqual(Object.keys(s['properties'] as object))
  }
})
test.each(JOB_KINDS)('%s takes its own output, and neither null nor one with more or less in it', (kind) => {
  const schema = JOB_SCHEMAS[kind]
  const good = ANSWERS[kind] as Record<string, unknown>
  expect(schema.safeParse(good).success).toBe(true)
  for (const bad of [null, undefined, 'text', [], {}, { ...good, more: 1 }, Object.fromEntries(Object.entries(good).slice(1))])
    expect(schema.safeParse(bad).success).toBe(false)
})
