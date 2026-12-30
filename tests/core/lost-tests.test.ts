// Tests of a PR that are gone after its conflicts were resolved.
import { expect, test } from 'vitest'
import { findLostTests } from '../../src/core/lost-tests.js'

const text = (...lines: readonly string[]) => lines.join('\n')
const JS = 'src/a.test.ts'
const A = "test('a', () => expect(1).toBe(1))"
const B = "test('b', () => expect(2).toBe(2))"
const lost = (path: string, base: string | null, was: string | null, now: string | null) =>
  findLostTests([{ path, base, was, now }]).map((w) => `${w.kind}: ${w.line}`)

test.each<[string, string, string, string, string]>([
  ['in place of which the base branch has another one', JS, B, "test('c', () => {})", B],
  ['with its name on the next line', JS, "  it(\n    'b', () => {})", "  it(\n    'c', () => {})", 'it('],
  ['that is now in a comment', JS, B, `// ${B}`, B],
  ['that is now in a comment of many lines', JS, B, `/*\n${B}\n*/`, B],
  ['in Python', 'tests/test_a.py', 'def test_b(self):', 'def test_c(self):', 'def test_b(self):'],
  ['in Go', 'a_test.go', 'func TestB(t *testing.T) {', 'func TestC(t *testing.T) {', 'func TestB(t *testing.T) {'],
  ['in Java', 'src/ATest.java', '  @Test\n  @Tag("x")\n  void b() {', '  @Test\n  void c() {', '@Test void b() {'],
  ['in Kotlin', 'src/ATest.kt', '@Test\nfun `b works`() {', '@Test\nfun `c works`() {', '@Test fun `b works`() {'],
  ['in Swift', 'Tests/A.swift', '@Test func b() {', '@Test func c() {', '@Test func b() {'],
  ['in C#', 'ATests.cs', '[Fact]\npublic void B() {', '[Fact]\npublic void C() {', '[Fact] public void B() {'],
  ['next to the code, in Rust', 'src/lib.rs', '#[test]\nfn b() {', '#[test]\nfn c() {', '#[test] fn b() {'],
  ['at the end of the file', 'src/ATest.java', '@Test', '', '@Test'],
])('a test is lost %s', (_, path, added, other, line) => {
  const base = path === JS ? A : ''
  expect(lost(path, base, text(base, added), text(base, other))).toEqual([`fewer test cases: ${line}`])
  expect(lost(path, base, text(base, added), text(base, other, '', added))).toEqual([])
})

test('of several tests with one name, as many are lost as the PR had added and are gone', () => {
  expect(lost(JS, A, text(A, A, A), A)).toHaveLength(1)
  expect(lost(JS, A, text(A, A, A), text(A, A, A))).toEqual([])
})
test('a test with other content is still there, and what the PR never added is not its loss', () => {
  expect(lost(JS, A, text(A, B), text(A, B.replace('toBe(2)', 'toBe(3)')))).toEqual([])
  expect(lost(JS, A, A, '')).toEqual([])
  expect(lost(JS, A, null, null)).toEqual([])
})
test.each([[JS, 'deleted test file: '], ['.github/workflows/ci.yml', 'deleted CI file: '], ['vitest.config.ts', 'deleted check config: ']])(
  'a file %s that the PR added and that is gone is lost as a whole', (path, found) => expect(lost(path, null, A, null)).toEqual([found]))
test('a file that is no check is no loss, and one that the base branch deleted takes only the new tests with it', () => {
  expect(lost('src/a.ts', null, 'x', null)).toEqual([])
  expect(lost('tests/notes.md', null, A, null)).toEqual([])
  expect(lost(JS, A, text(A, B), null)).toEqual([`fewer test cases: ${B}`])
})
