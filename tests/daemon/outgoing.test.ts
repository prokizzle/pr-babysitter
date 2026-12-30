import { expect, test } from 'vitest'
import { newLinesOf, outgoingProblems } from '../../src/daemon/outgoing.js'

// Joined, so that no secret scanner takes this file for a leak.
const TOKEN = ['ghp', 'a1B2'.repeat(9)].join('_')
const AWS = ['AKIA', 'Q'.repeat(16)].join('')
const PEM = ['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' ')

test('a secret in a reply, a commit message and an added line are each found by place and name', () => {
  const problems = outgoingProblems({
    texts: ['Fixed.', `I used ${TOKEN}`, `fix: a\n\n${AWS}`],
    addedLines: [{ path: 'src/a.ts', line: 'const a = 1' }, { path: 'src/b.ts', line: `const t = "${TOKEN}"` }],
  })
  expect(problems).toEqual([
    { where: 'text 2', pattern: 'GitHub token' },
    { where: 'text 3', pattern: 'AWS key' },
    { where: 'src/b.ts', pattern: 'GitHub token' },
  ])
  expect(JSON.stringify(problems)).not.toMatch(new RegExp(`${TOKEN}|${AWS}`))
})
test('each pattern is given once for a file, and a key over many lines is found', () => {
  const lines = [PEM, 'abc', TOKEN, TOKEN].map((line) => ({ path: 'a.pem', line }))
  expect(outgoingProblems({ texts: [], addedLines: lines.toReversed() }).map((p) => p.pattern).toSorted()).toEqual(['GitHub token', 'PEM key'])
})
test('a secret in the name of a file is found, and the name is not repeated', () => {
  const problems = outgoingProblems({ texts: [], addedLines: [{ path: `${TOKEN}/a.txt`, line: '' }] })
  expect(problems).toEqual([{ where: '[redacted]/a.txt', pattern: 'GitHub token' }])
})
test('harmless text has no problems', () => expect(outgoingProblems({ texts: ['Done.'], addedLines: [] })).toEqual([]))
test('lines that were already on the PR are not scanned, also when they are only moved', () => {
  const patch = [`@@ -1,4 +1,4 @@`, ` const old = "${TOKEN}"`, `-const gone = "${AWS}"`, `-const moved = "${TOKEN}"`, `+  const moved = "${TOKEN}"`, '+const b = 1'].join('\n')
  const addedLines = newLinesOf([{ path: 'a.ts', patch }])
  expect(addedLines).toEqual([{ path: 'a.ts', line: 'const b = 1' }])
  expect(outgoingProblems({ texts: [], addedLines })).toEqual([])
})
