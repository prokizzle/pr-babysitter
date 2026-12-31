import { expect, test } from 'vitest'
import { dependencyLevel } from '../../src/core/dependencies.js'
import type { PrFacts } from '../../src/core/facts.js'
import { aPr, bot, HEAD, OLD_HEAD, read, unreadable, writer } from '../fakes/facts.js'

const NONE: ReadonlySet<string> = new Set()
const byBot = read([{ by: bot('updates'), sha: HEAD }])
const update = (...versions: readonly (readonly [string | null, string | null])[]): Partial<PrFacts> => ({
  author: bot('updates'),
  pushes: byBot,
  dependencyUpdate: read({ changes: versions.map(([from, to]) => ({ name: 'left', from, to })) }),
})
const level = (facts: Partial<PrFacts>, ourPushes = NONE) => dependencyLevel(aPr(facts), ourPushes)

test.each([
  ['4.1.0', '4.2.0', 'minor'],
  ['4.1.0', '4.1.1', 'minor'],
  ['v4', 'v4.2', 'minor'],
  ['4', '5', 'major'],
  ['4.9.0', '5.0.0', 'major'],
  ['5.0.0', '4.9.0', 'major'],
  ['4', '40', 'major'],
  ['0.3.1', '0.3.2', 'minor'],
  ['0.3', '0.4', 'major'],
  ['0', '0.4', 'major'],
  ['0', '0', 'major'],
  ['0.9.0', '1.0.0', 'major'],
  [null, '4.2.0', 'major'],
  ['4.1.0', null, 'major'],
  ['4.1.0', 'latest', 'major'],
  ['^4.1.0', '^4.2.0', 'major'],
  ['4.2.0-rc.1', '4.2.0', 'major'],
  ['4.1.0', '4.2.0 or 5', 'major'],
  ['', '', 'major'],
] as const)('%s to %s is %s', (from, to, expected) => expect(level(update([from, to]))).toBe(expected))

test('a group takes its largest change', () => {
  expect(level(update(['4.1.0', '4.2.0'], ['1.0.0', '2.0.0'], ['3.1.0', '3.1.1']))).toBe('major')
  expect(level(update(['4.1.0', '4.2.0'], ['3.1.0', '3.1.1']))).toBe('minor')
})
test('an update that lists no change is major', () => expect(level(update())).toBe('major'))
test('any other PR has no level', () => expect(level({})).toBe('none'))
test('a failed read is major', () => {
  expect(level({ dependencyUpdate: unreadable() })).toBe('major')
  expect(level({ ...update(['4.1.0', '4.2.0']), pushes: unreadable() })).toBe('major')
})
test('a person’s push makes it that person’s PR, and ours does not', () => {
  const pushes = read([{ by: writer('owner'), sha: OLD_HEAD }, { by: bot('updates'), sha: HEAD }])
  const facts = { ...update(['4.0.0', '5.0.0']), pushes }
  expect(level(facts)).toBe('none')
  expect(level(facts, new Set([OLD_HEAD]))).toBe('major')
})
