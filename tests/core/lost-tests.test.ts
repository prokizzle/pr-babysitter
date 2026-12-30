// Tests of a PR that are gone after its conflicts were resolved.
import { describe, expect, test } from 'vitest'
import { findLostTests } from '../../src/core/lost-tests.js'
import { isLinear } from '../fakes/cpu-time.js'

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

describe('a test with the same name in another group', () => {
  const group = (title: string, ...tests: readonly string[]) => text(`describe('${title}', () => {`, ...tests.map((t) => `  ${t}`), '})')
  test.each<[string, string, string, string, string]>([
    ['describe', JS, group('add', A), group('remove', A), `${A} (in add)`],
    ['nested describes', JS, group('list', group('add', A).replaceAll('\n', '\n  ')), group('list', group('remove', A).replaceAll('\n', '\n  ')), `${A} (in list > add)`],
    ['a table of groups', JS, text('describe.each([', '  1,', "])('add %s', () => {", `  ${A}`, '})'), text('describe.each([', '  1,', "])('remove %s', () => {", `  ${A}`, '})'), `${A} (in add %s)`],
    ['a title on the next line', JS, text('describe(', "  'add',", '  () => {', `    ${A}`, '  })'), text('describe(', "  'remove',", '  () => {', `    ${A}`, '  })'), `${A} (in add)`],
    ['one line for all', JS, `describe('add', () => { ${A} })`, `describe('remove', () => { ${A} })`, `describe('add', () => { ${A} }) (in add)`],
    ['a class in Python', 'tests/test_a.py', 'class TestAdd:\n    def test_b(self):', 'class TestRemove:\n    def test_b(self):', 'def test_b(self): (in TestAdd)'],
    ['a class in Java', 'src/ATest.java', '@Nested\nclass Add {\n  @Test\n  void b() {', '@Nested\nclass Remove {\n  @Test\n  void b() {', '@Test void b() { (in Add)'],
    ['a type in Swift', 'Tests/A.swift', '@Suite("x") struct Add {\n  @Test func b() {', '@Suite("x") struct Remove {\n  @Test func b() {', '@Test func b() { (in Add)'],
    ['a class in C#', 'ATests.cs', 'public sealed class Add\n{\n  [Fact]\n  public void B() {', 'public sealed class Remove\n{\n  [Fact]\n  public void B() {', '[Fact] public void B() { (in Add)'],
    ['a module in Rust', 'src/lib.rs', 'mod add {\n    #[test]\n    fn b() {', 'mod remove {\n    #[test]\n    fn b() {', '#[test] fn b() { (in add)'],
    ['Ruby', 'spec/a_spec.rb', "RSpec.describe Add do\n  it 'works' do\n  end\nend", "RSpec.describe Remove do\n  it 'works' do\n  end\nend", "it 'works' do (in Add)"],
  ])('is another test: %s', (_, path, mine, other, line) => {
    expect(lost(path, null, mine, other)).toEqual([`fewer test cases: ${line}`])
    expect(lost(path, null, mine, text(other, mine))).toEqual([])
  })
  test('a group ends where it is closed, and what follows is not in it', () => {
    const helper = 'class Fake { run() {} }'
    expect(lost(JS, '', text(group('add', B), '', '// describe', helper, A), '')).toEqual([`fewer test cases: ${B} (in add)`, `fewer test cases: ${A}`])
    expect(lost(JS, '', text(group('add', B), A), text(A, group('add', B)))).toEqual([])
  })
  test('a group at the end of the file has nothing in it', () => expect(lost(JS, null, text(A, 'describe('), '')).toEqual([`fewer test cases: ${A}`]))
  test('a group without a name in its line is one as it is written', () =>
    expect(lost(JS, null, text('describe(name, () => {', `  ${A}`, '})'), '')).toEqual([`fewer test cases: ${A} (in describe(name, () => {)`]))
  test.each<[string, (n: number) => string]>([
    ['spaces', (n) => `describe(${' '.repeat(n)}`], ['words', (n) => 'a '.repeat(n)], ['attributes', (n) => '@a '.repeat(n)],
    ['a title without an end', (n) => `describe('${'a\\'.repeat(n)}`], ['a test without an end', (n) => `it('${'a\\'.repeat(n)}`], ['many groups', (n) => `describe('a', () => {\n  ${A}\n})\n`.repeat(n / 10)],
  ])('is looked for in linear time: %s', (_, textOf) =>
    expect(isLinear((t) => findLostTests([{ path: JS, base: null, was: t, now: '' }]), textOf)).toBe(true))
})
