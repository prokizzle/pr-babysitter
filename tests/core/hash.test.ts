import { createHash } from 'node:crypto'
import * as fc from 'fast-check'
import { expect, test } from 'vitest'
import { canonical, sha256 } from '../../src/core/hash.js'

const reference = (text: string) => createHash('sha256').update(text).digest('hex')

test.each(['', 'abc', 'é 🙂'])('hashes "%s" as the standard does', (text) =>
  expect(sha256(text)).toBe(reference(text)))
// The length of the text decides how many blocks there are.
test('hashes every length around the block limits as the standard does', () => {
  for (let n = 0; n < 200; n += 1) expect(sha256('x'.repeat(n))).toBe(reference('x'.repeat(n)))
})
test('hashes any text as the standard does', () =>
  fc.assert(fc.property(fc.string({ unit: 'binary', maxLength: 300 }), (text) => sha256(text) === reference(text))))

test('the order of keys does not matter, that of a list does', () => {
  expect(canonical({ a: 1, b: { d: [1, 2], c: null } })).toBe(canonical({ b: { c: null, d: [1, 2] }, a: 1 }))
  expect(canonical([1, 2])).not.toBe(canonical([2, 1]))
  expect(canonical(undefined)).toBe('[null]')
})
