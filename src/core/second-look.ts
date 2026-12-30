// Which work of an agent another one has to look at before it is pushed, because it can make a check easier to pass in a
// way that no rule finds. To look too often costs a small job.
import { isTestOrCiFile, roleOf } from './check-files.js'
import { openersOf } from './openers.js'
import { hunksOf, type Line } from './patch.js'
import { isAboutCheck } from './problem.js'

export interface Changed {
  readonly path: string
  // What it was called before. null: the same.
  readonly former: string | null
  readonly patch: string
}

// They decide what a check accepts, but are no test and belong to no test runner.
const EXPECTED_OUTPUT = /(?:^|\/)__snapshots__\/|\.snap$/i
const TYPE_CHECK_CONFIG = /(?:^|\/)(?:tsconfig[\w.-]*\.json|\.?mypy\.ini|pyrightconfig\.json|\.pre-commit-config\.ya?ml)$/

/** Whether a check depends on this file, whatever changes in it. */
export const decidesACheck = (path: string): boolean => isTestOrCiFile(path) || EXPECTED_OUTPUT.test(path) || TYPE_CHECK_CONFIG.test(path)

// `dependencies`, `devDependencies`, `optional-dependencies` or `[tool.poetry.dependencies]`.
const PACKAGE_LIST = /dependencies["']?\s*(?:[:={[\]]|$)|^\s*\[?dependency-groups\b/i
// `"vitest": "^5.1.0"`
const PACKAGE = /^\s*"[@\w./-]+"\s*:\s*"[~^<>= v]*\d+\.[\w.+-]*"\s*,?\s*$/
const TABLE = /^\s*\[[^\]]+\]\s*$/
const ONLY_BRACKETS = /^[\s\])},;]*$/

// In TOML, the lines of a table are not indented more than its name.
const ownersOf = (lines: readonly Line[]): readonly (Line | undefined)[] => {
  const openers = openersOf(lines)
  let table: Line | undefined
  return lines.map((line, at) => {
    if (TABLE.test(line.text)) table = line
    return openers[at] ?? (table === line ? undefined : table)
  })
}

const isAboutPackages = (line: string, owner: Line | undefined): boolean =>
  ONLY_BRACKETS.test(line) || PACKAGE_LIST.test(line) || (owner === undefined ? PACKAGE.test(line) : PACKAGE_LIST.test(owner.text))

const changesMoreThanPackages = (patch: string): boolean => {
  const hunks = hunksOf(patch)
  return hunks.length === 0 || hunks.flatMap((h) => [h.before, h.after]).some((side) => {
    const owners = ownersOf(side)
    return side.some(({ text, isChanged }, at) => isChanged && !isAboutPackages(text, owners[at]))
  })
}

const isToBeSeen = ({ path, former, patch }: Changed): boolean =>
  decidesACheck(path) || (former !== null && decidesACheck(former)) || (roleOf(path)?.manifest === true && changesMoreThanPackages(patch))

/** What repairs a check is always looked at: whoever wants it to pass can do so in any file. */
export const needsSecondLook = (problem: string, changed: readonly Changed[]): boolean =>
  changed.length > 0 && (isAboutCheck(problem) || changed.some(isToBeSeen))
