// The lines in which a test case begins, in the languages that the program knows.
import type { FileRole } from './check-files.js'

const COMMENT = /^\s*(?:\/\/|#(?!\[)|\*(?!\/)|--\s)/
export const isComment = (line: string): boolean => COMMENT.test(line)

const CASES: readonly RegExp[] = [
  /^\s*(?:async\s+)?def\s+test\w*/,
  /^\s*(?:@Test\b.*?\s)?(?:\w+\s+)*func\s+(?:\([^)]*\)\s*)?[Tt]est\w*\s*[(<]/,
  /#\[(?:\w+::)*test\b/,
  /@(?:Parameterized|Repeated)?Test\b/,
  /^\s*\[(?:Fact|Theory|Test|TestMethod|TestCase)\b/,
  /^\s*(?:public\s+)?function\s+test\w*/,
]
// As in `it('...')`, `test.each([...])` and Ruby's `it '...'`. Elsewhere `test(` can be anything.
const CASE_IN_TEST = /(?<![\w.$])(?:x?it|x?test|fit|specify)(?:\.\w+)*\s*[(`"']/

export const isCaseIn = (role: FileRole): ((line: string) => boolean) => {
  const patterns = role.test ? [...CASES, CASE_IN_TEST] : CASES
  return (line) => !isComment(line) && patterns.some((p) => p.test(line))
}

const BLOCK_COMMENT = /\/\*[\s\S]*?(?:\*\/|$)/g
const uncommented = (lines: readonly string[]): readonly string[] =>
  lines.join('\n').replace(BLOCK_COMMENT, (text) => text.replace(/[^\n]/g, ' ')).split('\n')

// What looks like a comment can be part of a text, so both ways of reading count.
export const READINGS: readonly ((lines: readonly string[]) => readonly string[])[] = [(lines) => lines, uncommented]
