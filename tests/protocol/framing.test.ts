import { expect, test } from 'vitest'
import { createLineReader, encodeLine, LineTooLong, MAX_LINE_BYTES } from '../../src/protocol/framing.js'

const reader = (maxBytes?: number) => {
  const lines: string[] = []
  const tooLong: string[] = []
  const read = createLineReader({ onLine: (l) => lines.push(l), onTooLong: (start) => tooLong.push(start), maxBytes })
  return { lines, tooLong, read: (text: string | Buffer) => read(Buffer.from(text)) }
}

test('a line may be 64 MB long', () => expect(MAX_LINE_BYTES).toBe(64 * 1024 * 1024))

test('a message that is split across chunks arrives once and whole', () => {
  const { lines, read } = reader()
  const bytes = Buffer.from('{"a":"é€😀"}\n')
  for (const byte of bytes) read(Buffer.from([byte]))
  expect(lines).toEqual(['{"a":"é€😀"}'])
})

test('two messages in one chunk, and the start of a third', () => {
  const { lines, read } = reader()
  read('{"a":1}\n{"b":2}\n{"c"')
  expect(lines).toEqual(['{"a":1}', '{"b":2}'])
  read(':3}\n')
  expect(lines).toEqual(['{"a":1}', '{"b":2}', '{"c":3}'])
})

test('empty lines are left out', () => {
  const { lines, read } = reader()
  read('\n{"a":1}\r\n  \n\n')
  expect(lines).toEqual(['{"a":1}'])
})

test.each([1, 3, 100])('a line that is too long gives its start, once, and the next one is read: chunks of %i', (size) => {
  const { lines, tooLong, read } = reader(10)
  const text = '0123456789\nabcdefghijkl\nmore\n'
  for (let i = 0; i < text.length; i += size) read(text.slice(i, i + size))
  expect(lines).toEqual(['0123456789', 'more'])
  expect(tooLong).toHaveLength(1)
  expect('abcdefghijkl'.startsWith(tooLong[0] ?? '-')).toBe(true)
  expect(tooLong[0]?.length).toBeGreaterThanOrEqual(10)
})

test('a line that is too long is reported before it ends', () => {
  const { tooLong, read } = reader(10)
  read('{"id":7,"result":"')
  expect(tooLong).toEqual(['{"id":7,"result":"'])
})

test('a message becomes one line', () => {
  expect(encodeLine({ a: 'x\ny' })).toBe('{"a":"x\\ny"}\n')
  expect(() => encodeLine({ a: 'é'.repeat(10) }, 20)).toThrow(LineTooLong)
  expect(encodeLine({ a: 'é'.repeat(6) }, 20)).toHaveLength(15)
})
