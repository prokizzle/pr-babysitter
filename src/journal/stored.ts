// Turns history and events into JSON and back. What comes back is checked in full: a damaged row must
// be an error, because an empty history would forget holds and finished actions.
import { z } from 'zod'
import type { JournalEvent, PrHistory } from '../core/history.js'
import { findSecrets, redact } from '../shared/redact.js'
import { historyShape } from './history-shape.js'

const text = z.string()

const storedEvent = z.strictObject({
  id: z.int().positive(),
  at: z.int(),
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

const toJson = (value: unknown): string => JSON.stringify(value, (_, item: unknown) => listed(item))

export const encodeEventData = (data: unknown): string =>
  JSON.stringify(data ?? null, (_, value: unknown) => redacted(value))

const secretIn = (id: string): string | null => {
  const names = findSecrets(id)
  return names.length === 0 ? null : `it holds a secret (${names.join(', ')})`
}

// A changed ID would match nothing, and one with a secret must not be stored. The value is not named.
export const refuseSecret = (what: string, id: string | null): void => {
  const problem = id === null ? null : secretIn(id)
  if (problem !== null) throw new Error(`The ${what} cannot be stored: ${problem}`)
}

const storedHistory = historyShape({ id: text, text, data: z.unknown() })
const newHistory = historyShape({
  id: text.superRefine((id, context) => {
    const problem = secretIn(id)
    if (problem !== null) context.addIssue({ code: 'custom', message: problem })
  }),
  text: text.transform(redact),
  data: z.unknown().transform((data): unknown => JSON.parse(encodeEventData(data))),
})

const checked = (shape: z.ZodType<PrHistory>, json: string, problem: string): PrHistory => {
  const parsed = parseJson(json)
  if (parsed === null) throw new Error(`${problem}: it is not JSON`)
  const result = shape.safeParse(parsed.value)
  if (!result.success) throw new Error(`${problem}: ${z.prettifyError(result.error)}`)
  return result.data
}

// Throws for what could not be read back, so that it never replaces what can.
export const encodeHistory = (history: PrHistory, problem: string): string =>
  toJson(checked(newHistory, toJson(history), problem))

export const decodeHistory = (json: string, problem: string): PrHistory =>
  checked(storedHistory, json, problem)

export const decodeEvent = (row: Readonly<Record<string, unknown>>): JournalEvent => {
  const result = storedEvent.safeParse(row)
  const data = result.success ? parseJson(result.data.data) : null
  if (!result.success || data === null)
    throw new Error(`Event ${String(row['id'])} in the journal is damaged`)
  return { ...result.data, data: data.value }
}
