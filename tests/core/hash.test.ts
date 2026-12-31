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
})
class Point { readonly x = 1 }
test.each<[string, unknown]>([
  ['a Map', new Map([['a', 1]])],
  ['a Set', new Set([1])],
  ['a Date', new Date(0)],
  ['an instance of a class', new Point()],
  ['undefined', undefined],
  ['NaN', Number.NaN],
  ['a function', () => 1],
  ['a bigint', 1n],
])('%s is not plain JSON, so it has no text', (_, value) => {
  for (const place of [value, [value], { a: { b: value } }]) expect(() => canonical(place)).toThrow('plain JSON')
})
test('a list with a gap has no text', () => expect(() => canonical(new Array(1))).toThrow('plain JSON'))
test('all of JSON has a text', () => {
  const value = { b: [null, true, 'x', 1.5], a: {}, ['__proto__x']: [] }
  expect(canonical(value)).toBe('[{"__proto__x":[],"a":{},"b":[null,true,"x",1.5]}]')
  expect(canonical(Object.assign(Object.create(null), { a: 1 }))).toBe('[{"a":1}]')
})
