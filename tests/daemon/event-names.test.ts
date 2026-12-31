// The list of event names must keep up with the code, or the owner is warned of an event that does exist.
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, test } from 'vitest'
import { isEventName } from '../../src/daemon/event-names.js'

const SRC = resolve(import.meta.dirname, '../../src')
const LITERAL = /'((?:config|default_branch|hard_call|limit|pr|problem|program|question|repo|summary)\.[a-z_]+)'/g

test('every event that the code names is known', () => {
  const names = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts'))
    .flatMap((name) => [...readFileSync(join(SRC, name), 'utf8').matchAll(LITERAL)].map((m) => m[1] ?? ''))
  expect(new Set(names).size).toBeGreaterThan(15)
  expect(names.filter((name) => !isEventName(name))).toEqual([])
})
test.each(['merge', 'merge.done', 'refresh.failed', 'would.merge', 'would.push'])('%s is an event', (name) =>
  expect(isEventName(name)).toBe(true))
test.each(['merged', 'pr.megred', 'would.merge.done', 'notice', 'notice.done', ''])('"%s" is none that a notifier can get', (name) =>
  expect(isEventName(name)).toBe(false))
