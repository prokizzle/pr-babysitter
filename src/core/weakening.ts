// Finds changes that make a check easier to pass, such as a test that is deleted or skipped. They always become a
// question to the owner, so to find too much costs a question, and to find too little can cost a bad merge.
import { isTestOrCiFile, roleOf, type FileRole } from './check-files.js'
import { hunksOf, type Hunk, type Line } from './patch.js'
import { addedEntries, type ListRule } from './config-lists.js'
import { openersOf } from './openers.js'
import { easierThresholds } from './thresholds.js'

export { isTestOrCiFile } from './check-files.js'

export interface Weakening {
  readonly path: string
  // The changed line. Empty if it is about the whole file.
  readonly line: string
  readonly kind: string
}

type Found = Omit<Weakening, 'path'>
type Diff = { readonly path: string; readonly status: string; readonly patch: string }

// A line of code, or of a comment: suppressions are comments.
interface LineRule {
  readonly kind: string
  readonly pattern: RegExp
  readonly in: (role: FileRole) => boolean
  readonly alsoInComments: boolean
}

const anywhere = (): boolean => true
const inTests = (r: FileRole): boolean => r.test
const inCi = (r: FileRole): boolean => r.ci
const inCommands = (r: FileRole): boolean => r.ci || r.manifest
const inLint = (r: FileRole): boolean => r.lintConfig
const code = (kind: string, where: LineRule['in'], pattern: RegExp): LineRule => ({ kind, pattern, in: where, alsoInComments: false })
const comment = (kind: string, where: LineRule['in'], pattern: RegExp): LineRule => ({ kind, pattern, in: where, alsoInComments: true })

const SKIPPED = 'skipped test'
const RULE_OFF = 'lint rule turned off'
const LINE_RULES: readonly LineRule[] = [
  code(SKIPPED, anywhere, /\b(?:xit|xdescribe|xtest|xcontext|xspecify)\s*[(.]|@pytest\.mark\.(?:skip|xfail)|\bpytest\.skip\b|@unittest\.(?:skip|expectedFailure)|\bskipTest\(|#\[[^\]#]*\bignore\b|\bXCTSkip/),
  // `.only` skips all others. `.skip(1)` and `.disabled(x)` are ordinary code outside of tests.
  code(SKIPPED, inTests, /\.(?:skip|only|todo|fixme)(?:If|Unless)?\b|\b(?:fit|fdescribe)\s*\(|\.disabled\s*\(|@Disabled|@Ignore\b|\bt\.Skip(?:Now|f)?\(|\bskip\s*:(?!\s*false)/),
  comment('coverage exclusion', anywhere, /\b(?:istanbul|c8|v8) ignore\b|\bpragma:?\s*no\s*cover\b|\bLCOV_EXCL_|@codeCoverageIgnore/i),
  comment('lint suppression', anywhere, /\beslint-disable|\bswiftlint:disable|\bnoqa\b|\bnolint\b|@ts-ignore|@ts-nocheck|\bbiome-ignore\b|\brubocop:disable|\bpylint:\s*disable|\bktlint-disable/i),
  comment(RULE_OFF, anywhere, /\beslint\s+[\w@/-]+\s*:\s*\[?\s*["']?(?:off|0)\b/),
  code(RULE_OFF, inLint, /[\w"'\]]\s*[:=]\s*\[?\s*(?:"off"|'off'|off\b|0(?![\w.]))|\b(?:Enabled|active)\s*:\s*false\b/),
  code(RULE_OFF, (r) => r.manifest, /["']\s*:\s*\[?\s*["']off["']/),
  code(RULE_OFF, (r) => r.ignoreList, /^[^!]/),
  code('CI failure ignored', inCommands, /\|\|\s*(?:true\b|:(?=\s|"|'|$)|exit\s+0\b)/),
  code('CI failure ignored', inCi, /\b(?:continue-on-error|allow_failure)\s*:\s*(?!false\b)\S/),
  code('CI part turned off', inCi, /\bif:\s*["']?(?:\$\{\{\s*)?false\b/),
]

const EXCLUDES = 'coverage exclusion'
const LIST_RULES: readonly (ListRule & { readonly in: LineRule['in'] })[] = [
  { kind: EXCLUDES, in: (r) => r.testConfig, names: /\b(?:exclude\w*|omit|ignore\w*|\w+IgnorePatterns)\b/i, only: null, isWholeFile: true },
  // Only there does an exclusion belong to coverage for certain, if the lines around it say so.
  { kind: EXCLUDES, in: (r) => r.manifest, names: /\b(?:exclude\w*|omit|\w+IgnorePatterns)\b/i, only: /coverage|nyc|\bc8\b|jest|kover|jacoco/i, isWholeFile: false },
  { kind: RULE_OFF, in: inLint, names: /\b(?:exclude\w*|ignore\w*|extend-ignore|per-file-ignores|disabled_rules|disable)\b/i, only: null, isWholeFile: false },
]

const COMMENT = /^\s*(?:\/\/|#(?!\[)|\*(?!\/)|--\s)/
const isComment = (line: string): boolean => COMMENT.test(line)

interface Keyed {
  readonly key: string
  readonly line: string
}

// Those of `some` that are left when each of `others` takes away one with the same key.
const without = (some: readonly Keyed[], others: readonly Keyed[]): readonly Keyed[] => {
  const taken = Map.groupBy(others, (o) => o.key)
  return [...Map.groupBy(some, (s) => s.key)].flatMap(([key, all]) => all.slice(taken.get(key)?.length ?? 0))
}

const ATTRIBUTE = /^\s*(?:@|#\[)/

// An attribute such as `@pytest.mark.skip` says something about what comes after it, so that is a part of its key.
const changedLines = (lines: readonly Line[]): readonly Keyed[] =>
  lines.flatMap(({ text, isChanged }, at) => {
    const line = text.trim()
    if (!isChanged || line === '') return []
    if (!ATTRIBUTE.test(line)) return [{ key: line, line }]
    const about = lines.slice(at + 1).find((l) => l.text.trim() !== '' && !ATTRIBUTE.test(l.text))
    return [{ key: `${line}\n${about?.text.trim()}`, line }]
  })

// A line that was only moved or indented is not new.
const newLines = (hunks: readonly Hunk[]): readonly string[] =>
  without(hunks.flatMap((h) => changedLines(h.after)), hunks.flatMap((h) => changedLines(h.before))).map((l) => l.line)

const byLine = (hunks: readonly Hunk[], role: FileRole): readonly Found[] => {
  const rules = LINE_RULES.filter((r) => r.in(role))
  return newLines(hunks).flatMap((line) => {
    const kinds = rules.filter((r) => (r.alsoInComments || !isComment(line)) && r.pattern.test(line)).map((r) => r.kind)
    return [...new Set(kinds)].map((kind) => ({ line, kind }))
  })
}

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

const BLOCK_COMMENT = /\/\*[\s\S]*?(?:\*\/|$)/g
const uncommented = (lines: readonly string[]): readonly string[] =>
  lines.join('\n').replace(BLOCK_COMMENT, (text) => text.replace(/[^\n]/g, ' ')).split('\n')

const fewerCases = (hunks: readonly Hunk[], role: FileRole): readonly Found[] => {
  const patterns = role.test ? [...CASES, CASE_IN_TEST] : CASES
  const isCase = (line: string) => !isComment(line) && patterns.some((p) => p.test(line))
  const before = (h: Hunk) => h.before.map((l) => l.text)
  const after = (h: Hunk) => h.after.map((l) => l.text)
  const count = (side: (h: Hunk) => readonly string[], read: (lines: readonly string[]) => readonly string[]) =>
    hunks.flatMap((h) => read(side(h))).filter(isCase).length
  // What looks like a comment can be part of a text, so both ways of reading count.
  const isFewer = [(lines: readonly string[]) => lines, uncommented].some((read) => count(after, read) < count(before, read))
  if (!isFewer) return []
  const removed = hunks.flatMap((h) => h.removed).find(isCase)
  return [{ line: (removed ?? hunks.flatMap((h) => h.added).join(' ')).trim(), kind: 'fewer test cases' }]
}

// A job, or something that starts the workflow. In GitLab's file the jobs are not indented, and can have a name such
// as `test:unit`.
const JOB = /^(?: {2}|\t)?["']?\w(?:[\w./ -]|:(?=\S))*["']?:\s*(?:#.*)?$/
// What only a job has: a runner, or another workflow that it calls. An action that a step uses is never such a file.
const OF_A_JOB = /^\s*(?:runs-on\s*:|uses\s*:\s*["']?[^\s"']+\.ya?ml(?:["'@\s]|$))/

// The jobs that a side of the hunk names in its changed lines. With another indent, a job is what a runner or a called
// workflow belongs to, and it is enough that one of the two lines changed.
const jobsIn = (all: readonly Line[]): readonly Keyed[] => {
  const lines = all.filter((l) => !isComment(l.text))
  const openers = openersOf(lines)
  const named = lines.flatMap((line, at) => {
    const { text, isChanged } = line
    if (isChanged && JOB.test(text)) return [text]
    if (!OF_A_JOB.test(text)) return []
    const job = openers[at] ?? line
    return isChanged || job.isChanged ? [job.text] : []
  })
  const jobs = named.map((text) => ({ key: text.replace(/:\s.*$|:$/, '').replace(/["']/g, '').trim(), line: text.trim() }))
  return [...Map.groupBy(jobs, (j) => j.key).values()].flatMap((same) => same.slice(0, 1))
}

const removedJobs = (hunks: readonly Hunk[], role: FileRole): readonly Found[] =>
  role.ci
    ? without(hunks.flatMap((h) => jobsIn(h.before)), hunks.flatMap((h) => jobsIn(h.after))).map(({ line }) => ({ line, kind: 'removed CI job' }))
    : []

const DELETED = /^(?:removed|deleted|d)$/i
const RENAMED_FROM = /^rename from (.+)$/m

const kindOfDeleted = (path: string): string | null => {
  const role = roleOf(path)
  if (role === null) return null
  if (role.test) return 'deleted test file'
  if (role.ci) return 'deleted CI file'
  return isTestOrCiFile(path) ? 'deleted check config' : null
}

const ofWholeFile = ({ path, status, patch }: Diff): string | null => {
  if (DELETED.test(status)) return kindOfDeleted(path)
  const former = RENAMED_FROM.exec(patch)?.[1]
  if (former !== undefined && !isTestOrCiFile(path)) return kindOfDeleted(former)
  // Such as one that is too large.
  return status === 'modified' && patch === '' && isTestOrCiFile(path) ? 'change that cannot be seen' : null
}

export const findWeakening = (diff: readonly Diff[]): readonly Weakening[] =>
  diff.flatMap((file) => {
    const { path, patch } = file
    const kind = ofWholeFile(file)
    if (kind !== null) return [{ path, line: '', kind }]
    const role = roleOf(path)
    if (role === null || DELETED.test(file.status)) return []
    const hunks = hunksOf(patch)
    const lists = LIST_RULES.filter((r) => r.in(role)).flatMap((r) => addedEntries(hunks, r).map((line) => ({ line, kind: r.kind })))
    return [
      ...fewerCases(hunks, role), ...byLine(hunks, role), ...easierThresholds(hunks, role), ...removedJobs(hunks, role), ...lists,
    ].map((f) => ({ path, ...f }))
  })
