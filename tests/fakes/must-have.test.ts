// An empty path is the folder that the tests run in, which is this project. A test must never take it for another one.
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, test } from 'vitest'
import { mustHave } from './must-have.js'

const TESTS = resolve(import.meta.dirname, '..')
const EMPTY_PATH = /(?:path|cwd|folder|dir|root|tree)\s*(?:\?\?|\|\|)\s*(?:''|"")|(?:dirname|existsSync|rmSync)\(.*\?\?\s*''\)/i

test.each([null, undefined, ''])('a value that is not there is an error: %j', (value) =>
  expect(() => mustHave(value, 'the worktree')).toThrow('the worktree is missing'))
test('a value that is there is given back', () => expect(mustHave('/tmp/a', 'the worktree')).toBe('/tmp/a'))
test('no test takes an empty path for one that is missing', () => {
  const found = readdirSync(TESTS, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts'))
    .flatMap((name) => readFileSync(join(TESTS, name), 'utf8').split('\n').flatMap((line, n) => (EMPTY_PATH.test(line) ? [`${name}:${n + 1}`] : [])))
  expect(found).toEqual([])
})
