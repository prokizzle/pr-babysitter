// Which changes of an agent a second agent has to look at.
import { describe, expect, test } from 'vitest'
import { ciProblem, commentsProblem, conflictProblem } from '../../src/core/problem.js'
import { needsSecondLook } from '../../src/core/second-look.js'

const COMMENTS = commentsProblem(['c1'])
const diff = (path: string, ...lines: readonly string[]) => ({ path, former: null, patch: ['@@ -1,3 +1,3 @@', ...lines].join('\n') })
const looks = (path: string, ...lines: readonly string[]) => needsSecondLook(COMMENTS, [diff(path, ...lines)])

test('all that is done about a failed check, whatever the file', () => {
  for (const path of ['src/a.ts', 'scripts/ci.sh', 'package.json', 'README.md']) {
    expect(needsSecondLook(ciProblem('test', 'expected 1'), [diff(path, '+x')])).toBe(true)
    expect(needsSecondLook(conflictProblem('sha'), [diff(path, '+    "a": "^1.2.3"')])).toBe(false)
  }
  expect(needsSecondLook(ciProblem('test', 'expected 1'), [])).toBe(false)
})

describe('for other work', () => {
  test.each([
    'src/a.test.ts', 'eslint.config.js', 'src/__snapshots__/Button.test.tsx.snap', 'src/Button.snap', 'src/__snapshots__/a.txt', 'Tests/__Snapshots__/a.png', 'tsconfig.json',
    'packages/a/tsconfig.build.json', 'mypy.ini', '.mypy.ini', 'pyrightconfig.json', '.pre-commit-config.yaml', '.pre-commit-config.yml',
  ])('a change to %s', (path) => expect(looks(path, '+x')).toBe(true))
  test.each(['src/a.ts', 'src/snapshot.ts', 'docs/tsconfig.md', 'requirements.txt', 'src/tsconfig.ts'])('no change to %s', (path) => expect(looks(path, '+x')).toBe(false))
  test('a check that got another name', () =>
    expect(needsSecondLook(COMMENTS, [{ ...diff('src/a.txt', '+x'), former: 'src/a.snap' }])).toBe(true))
})

describe('a manifest', () => {
  test.each<[string, string, readonly string[]]>([
    ['a script', 'package.json', ['   "scripts": {', '-    "test": "vitest run"', '+    "test": "vitest run --exclude src/pay.test.ts"']],
    ['a script whose list is not shown', 'package.json', ['+    "test": "echo ok"']],
    ['a script that looks like a version', 'package.json', ['   "scripts": {', '+    "test": "1.2.3"']],
    ['a script that is gone', 'package.json', ['   "scripts": {', '-    "lint": "eslint ."']],
    ['a script next to a new package', 'package.json', ['   "scripts": {', '+    "test": "true",', '   },', '   "dependencies": {', '+    "a": "^1.0.0"']],
    ['a setting for a tool', 'pyproject.toml', [' [tool.pytest.ini_options]', '+addopts = "--deselect tests/test_pay.py"']],
    ['a command in a Makefile', 'Makefile', [' test:', '+\tpytest --ignore=tests/test_pay.py']],
    ['a setting that names a version', 'pyproject.toml', [' [tool.mypy]', '+python_version = "3.9"']],
    ['a change that nobody can see', 'package.json', []],
  ])('is looked at for %s', (_, path, lines) =>
    expect(needsSecondLook(COMMENTS, [lines.length === 0 ? { path, former: null, patch: '' } : diff(path, ...lines)])).toBe(true))
  test.each<[string, string, readonly string[]]>([
    ['a new version', 'package.json', ['   "devDependencies": {', '-    "vitest": "^4.0.0",', '+    "vitest": "^5.1.0",']],
    ['a new version whose list is not shown', 'package.json', ['     "tsx": "4.0.0",', '-    "@types/node": "~23.1",', '+    "@types/node": "~24.0"']],
    ['a new list', 'package.json', ['+  "peerDependencies": {', '+    "react": "*"', '+  },', '+']],
    ['a new entry', 'pyproject.toml', [' dependencies = [', '+  "requests[socks]>=2.31",', ' ]']],
    ['a new entry in a table', 'pyproject.toml', [' [tool.poetry.dependencies]', '+requests = "^2.31"']],
    ['a new library of an app', 'app/build.gradle.kts', [' dependencies {', '+    implementation("com.squareup.okio:okio:3.9.0")', ' }']],
  ])('is not looked at for %s', (_, path, lines) => expect(looks(path, ...lines)).toBe(false))
})
