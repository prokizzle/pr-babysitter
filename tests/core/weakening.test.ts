import { describe, expect, test } from 'vitest'
import { findWeakening, isTestOrCiFile } from '../../src/core/weakening.js'
import { isLinear } from '../fakes/cpu-time.js'

const JS = 'src/app.test.ts'
const CI = '.github/workflows/ci.yml'
const hunk = (...lines: readonly string[]) => ['@@ -1,9 +1,9 @@ context', ...lines].join('\n')
const find = (path: string, patch: string, status = 'modified') => findWeakening([{ path, status, patch }])
const kinds = (path: string, ...lines: readonly string[]) => find(path, hunk(...lines)).map((f) => f.kind)

describe('tests', () => {
  test.each(['removed', 'deleted', 'D'])('a test file with the status %s is found, also with the code that it tests', (status) => {
    const patch = hunk("-it('adds', () => {})")
    expect(findWeakening([{ path: JS, status, patch }, { path: 'src/app.ts', status, patch: hunk('-export const a = 1') }]))
      .toEqual([{ path: JS, line: '', kind: 'deleted test file' }])
  })
  test('a renamed test is not found', () => {
    expect(find('src/new.test.ts', '', 'renamed')).toEqual([])
    expect(find('src/new.test.ts', 'similarity index 90%\nrename from src/old.test.ts\nrename to src/new.test.ts\n@@ -1 +1 @@\n-// a\n+// b', 'renamed')).toEqual([])
  })
  test('a test that is renamed so that it no longer runs is found', () =>
    expect(find('src/app.old.ts', 'rename from src/app.test.ts\nrename to src/app.old.ts', 'renamed')).toMatchObject([{ kind: 'deleted test file' }]))
  test.each<[string, string, string]>([
    ['JavaScript', JS, "it('adds', () => {"],
    ['a table of cases', JS, 'test.each([1, 2])(\'adds %s\', () => {'],
    ['Python', 'tests/test_app.py', 'def test_adds():'],
    ['Go', 'app_test.go', 'func TestAdds(t *testing.T) {'],
    ['Rust, beside the code', 'src/lib.rs', '#[test]'],
    ['Swift', 'AppTests/AppTests.swift', '@Test func adds() {'],
    ['XCTest', 'AppTests/AppTests.swift', '  func testAdds() {'],
    ['Kotlin', 'app/src/test/AppTest.kt', '@Test'],
    ['Ruby', 'spec/app_spec.rb', "it 'adds' do"],
    ['PHP', 'tests/AppTest.php', '  public function testAdds(): void'],
    ['C#', 'App.Tests/AppTests.cs', '[Fact]'],
  ])('fewer cases are found: %s', (_, path, line) => {
    expect(find(path, hunk(' x', `-${line}`, ' y'))).toEqual([{ path, line: line.trim(), kind: 'fewer test cases' }])
    expect(kinds(path, `+${line}`)).toEqual([])
    expect(kinds(path, `-${line}`, `+  ${line}`)).toEqual([])
  })
  test('a case that is replaced by none, among others that stay, is counted over the whole file', () => {
    const patch = `${hunk("-it('a', f)", "+it('b', f)")}\n${hunk("-it('c', f)")}`
    expect(find(JS, patch)).toEqual([{ path: JS, line: "it('a', f)", kind: 'fewer test cases' }])
  })
  test.each([
    ['line by line', ["-it('a', f)", "+// it('a', f)"]],
    ['as a block', ['+/*', " it('a', f)", '+*/']],
  ])('a case that is commented out %s is found', (_, lines) => expect(kinds(JS, ...lines)).toEqual(['fewer test cases']))
  test('a text that looks like a comment does not hide a removed case', () =>
    expect(kinds(JS, " glob('src/*')", "-it('a', f)", ' x')).toEqual(['fewer test cases']))
  test('a call of a method with the name test is no case', () =>
    expect(kinds(JS, '-  expect(/a/.test(b))')).toEqual([]))

  test.each<[string, string]>([
    [JS, "it.skip('a', f)"], [JS, "describe.skip('a', f)"], [JS, "it.skipIf(true)('a', f)"], [JS, "xit('a', f)"], [JS, "it.only('a', f)"],
    [JS, "it('a', { skip: true }, f)"],
    ['tests/test_a.py', '@pytest.mark.skip'], ['tests/test_a.py', '@pytest.mark.skipif(True)'], ['tests/test_a.py', '@pytest.mark.xfail'],
    ['src/lib.rs', '#[ignore]'], ['src/lib.rs', '#[ignore = "slow"]'],
    ['ATests/A.swift', 'throw XCTSkip("x")'], ['ATests/A.swift', '@Test(.disabled("x")) func a() {}'],
    ['src/test/ATest.java', '@Disabled("x")'], ['src/test/ATest.java', '@Ignore'], ['a_test.go', 't.Skip("x")'],
  ])('in %s, a skipped test is found: %s', (path, line) =>
    expect(find(path, hunk(' x', `+  ${line}`))).toEqual([{ path, line, kind: 'skipped test' }]))
  test.each<[string, string, string]>([
    ['a view that is disabled', 'App/View.swift', '.disabled(isBusy)'],
    ['a test that is not skipped', 'a.test.ts', "it('a', { skip: false }, f)"],
    ['a query that skips', 'src/list.ts', 'query.skip(10)'],
    ['an entity', 'src/main/User.kt', '@Ignore val name: String'],
    ['an exit', 'src/a.ts', 'process.exit(1)'],
  ])('%s is no skipped test', (_, path, line) => expect(kinds(path, `+${line}`)).toEqual([]))
  test('a skipped test that is only moved or no longer skipped is not found', () => {
    expect(kinds(JS, "-it.skip('a', f)", ' x', "+  it.skip('a', f)")).toEqual([])
    expect(kinds(JS, "-it.skip('a', f)", "+it('a', f)")).toEqual([])
  })
  test('a marker that is removed once and added twice is found', () =>
    expect(kinds('tests/test_a.py', '-@pytest.mark.skip', ' def test_a():', '+@pytest.mark.skip', ' def test_b():', '+@pytest.mark.skip', ' def test_c():'))
      .toEqual(['skipped test', 'skipped test']))
  test.each<[string, string, readonly [string, string]]>([
    ['tests/test_a.py', '@pytest.mark.skip', ['def test_a():', 'def test_b():']],
    ['src/lib.rs', '#[ignore]', ['fn a() {', 'fn b() {']],
  ])('in %s, a marker that moves to another test is found: %s', (path, line, [a, b]) => {
    expect(kinds(path, `-${line}`, ` ${a}`, `+${line}`, ` ${b}`)).toEqual(['skipped test'])
    expect(kinds(path, `-${line}`, `-${a}`, ` ${b}`, `+  ${line}`, '+', `+  ${a}`)).not.toContain('skipped test')
  })
  test('a marker that only changes places with another one of its test is not found', () =>
    expect(kinds('tests/test_a.py', '-@pytest.mark.skip', ' @pytest.mark.slow', '+@pytest.mark.skip', ' def test_a():')).toEqual([]))
  test('a new test is not found', () => {
    expect(find(JS, hunk("+it('a', () => {", '+  expect(1).toBe(1)', '+})'), 'added')).toEqual([])
    expect(find(JS, '', 'added')).toEqual([])
  })
  test('a change that cannot be seen is found, in a test or CI file only', () => {
    expect(find(JS, '')).toEqual([{ path: JS, line: '', kind: 'change that cannot be seen' }])
    expect(find('logo.png', '')).toEqual([])
  })
})

describe('thresholds', () => {
  test.each<[string, string, string, string]>([
    ['a coverage flag', '.github/workflows/ci.yml', '  run: pytest --cov-fail-under=80', '  run: pytest --cov-fail-under=70'],
    ['a constant', 'src/a.ts', 'const MATCH_THRESHOLD = 0.8', 'const MATCH_THRESHOLD = 0.75'],
    ['one of many on a line', 'vitest.config.ts', 'thresholds: { lines: 90, branches: 90 }', 'thresholds: { lines: 95, branches: 80 },'],
    ['a line in a vitest config', 'vitest.config.ts', '      branches: 90,', '      branches: 80,'],
    ['simplecov', '.simplecov', 'minimum_coverage 90', 'minimum_coverage 85'],
  ])('a lower number is found: %s', (_, path, before, after) => {
    expect(find(path, hunk(`-${before}`, `+${after}`))).toEqual([{ path, line: after.trim(), kind: 'lowered threshold' }])
    expect(kinds(path, `-${after}`, `+${before}`).filter((k) => k !== 'lowered threshold')).toEqual([])
  })
  test.each<[string, string, readonly string[], string, string]>([
    ['Jest in package.json', 'package.json', ['     "coverageThreshold": {', '       "global": {'], '"branches": 90,', '"branches": 50,'],
    // The name of the setting is too far above for the hunk to show it.
    ['the last of four in package.json', 'package.json', ['         "branches": 90,', '         "functions": 90,', '         "lines": 90,'], '"statements": 90', '"statements": 50'],
    ['codecov', 'codecov.yml', ['   status:', '     project:', '       default:'], 'target: 80%', 'target: 60%'],
    ['codecov in a folder', '.github/codecov.yml', [], 'target: 80%', 'target: 60%'],
  ])('a lower or removed number is found, wherever the config is kept: %s', (_, path, above, before, after) => {
    expect(find(path, hunk(...above, `-  ${before}`, `+  ${after}`))).toEqual([{ path, line: after, kind: 'lowered threshold' }])
    expect(find(path, hunk(...above, `-  ${before}`))).toEqual([{ path, line: before, kind: 'removed threshold' }])
    expect(kinds(path, ...above, `-  ${after}`, `+  ${before}`)).toEqual([])
  })
  test('a target is a threshold for codecov only', () =>
    expect(kinds('vite.config.ts', '-  target: 2022,', '+  target: 2020,')).toEqual([]))
  test('a raised or new one is not found', () => {
    expect(kinds('vitest.config.ts', '+  thresholds: { lines: 90 }')).toEqual([])
    expect(kinds('vitest.config.ts', '-  thresholds: { lines: 90 }', '+  thresholds: { lines: 95 }')).toEqual([])
    expect(kinds('jest.config.js', '-      lines: 90,', '+      lines: 100,')).toEqual([])
  })
  test('one that is taken out of a config is found', () =>
    expect(find('vitest.config.ts', hunk(' thresholds: {', '-  lines: 90,', ' }'))).toEqual([
      { path: 'vitest.config.ts', line: 'lines: 90,', kind: 'removed threshold' },
    ]))
  test('a version of a coverage tool and a line count are no thresholds', () => {
    expect(kinds('package.json', '-    "@vitest/coverage-v8": "5.1.2",', '+    "@vitest/coverage-v8": "^4.0.1",')).toEqual([])
    expect(kinds('src/a.ts', '-  lines: 9,', '+  lines: 8,')).toEqual([])
    expect(kinds('src/a.ts', '-const coverageColumns = 4', '+const x = 1')).toEqual([])
  })
  test.each<[string, string, string]>([
    ['package.json', '"coverage": "7.9",', '"coverage": "7.10",'],
    ['package.json', '"c8-coverage": ">=8 <10",', '"c8-coverage": ">=8 <9",'],
    ['package.json', '"test": "npx coverage@8 run"', '"test": "npx coverage@7 run"'],
    ['pyproject.toml', '"coverage[toml]>=7.9,<8",', '"coverage[toml]>=7.10,<8",'],
    ['pyproject.toml', '"pytest-cov == 5.0",', '"pytest-cov == 4.1",'],
    ['pyproject.toml', 'coverage = { extras = ["toml"], version = "7.9" }', 'coverage = { extras = ["toml"], version = "7.10" }'],
    ['pyproject.toml', 'dev = ["pytest", "coverage>=7.9; python_version<\'4\'"]', 'dev = ["pytest", "coverage>=7.10; python_version<\'4\'"]'],
    ['setup.cfg', '    coverage>=7.9', '    coverage>=7.10'],
    ['setup.cfg', '    coverage >= 7.9 ; python_version < "4"', '    coverage >= 7.10 ; python_version < "4"'],
    ['requirements.txt', 'coverage==7.9', 'coverage==7.10'],
    ['requirements-dev.txt', 'coverage[toml] == 7.9.2 ; python_version < "4"  # via pytest-cov', 'coverage[toml] == 7.10.1 ; python_version < "4"  # via pytest-cov'],
    ['api/requirements.lock.txt', 'coverage==7.9 \\', 'coverage==7.10 \\'],
    ['requirements_test.txt', 'pytest-cov>=5.0,<6', 'pytest-cov>=4.1,<5'],
    ['tox.ini', '    coverage>=7.9', '    coverage>=7.10'],
    ['tox.ini', 'deps = coverage[toml]==7.9', 'deps = coverage[toml]==7.10'],
    ['tox.ini', '    py{312,313}: coverage==7.9', '    py{312,313}: coverage==7.10'],
    ['build.gradle', 'coverageVersion = "0.9"', 'coverageVersion = "0.10"'],
    ['build.gradle', 'id "org.x.coverage" version "2.1"', 'id "org.x.coverage" version "2.0"'],
    ['build.gradle.kts', 'classpath("org.x:coverage-tool:2.1")', 'classpath("org.x:coverage-tool:2.0")'],
  ])('a new version of a coverage package in %s is no threshold: %s', (path, before, now) => {
    expect(kinds(path, `-${before}`, `+${now}`)).toEqual([])
    expect(kinds(path, `-${now}`, `+${before}`)).toEqual([])
    expect(kinds(path, `-${before}`)).toEqual([])
  })
  test.each<[string, string, string]>([
    ['package.json', '"test": "c8 --check-coverage --lines 90"', '"test": "c8 --check-coverage --lines 80"'],
    ['package.json', '"lines": "90",', '"lines": "80",'],
    ['package.json', '"minimum-coverage": "90"', '"minimum-coverage": "80"'],
    ['pyproject.toml', 'fail_under = 90', 'fail_under = 80'],
    ['pyproject.toml', 'addopts = "--cov-fail-under=90"', 'addopts = "--cov-fail-under=80"'],
    ['Makefile', '  test $(coverage) -ge 90', '  test $(coverage) -ge 80'],
    [CI, "          min_coverage: '90'", "          min_coverage: '80'"],
    [CI, "          coverage: '90'", "          coverage: '80'"],
    // A comparison can look like the version that a package has to have.
    [CI, '      run: check "coverage >= 90"', '      run: check "coverage >= 50"'],
    [CI, "      condition: 'coverage<90'", "      condition: 'coverage<50'"],
    ['scripts/check.sh', 'coverage >= 90', 'coverage >= 50'],
    ['scripts/check.sh', 'coverage >= 7.5', 'coverage >= 5.5'],
    ['Makefile', '\tawk "coverage < 90"', '\tawk "coverage < 50"'],
    ['Makefile', "COVERAGE = '7.5'", "COVERAGE = '5.5'"],
    ['package.json', `"check": "awk 'coverage < 90'"`, `"check": "awk 'coverage < 50'"`],
    ['package.json', `"check": "awk 'coverage < 7.5'"`, `"check": "awk 'coverage < 5.5'"`],
    ['package.json', '"coverage": "90"', '"coverage": "50"'],
    ['package.json', '"coverage": "9"', '"coverage": "5"'],
    ['package.json', '"coverageMinimum": "90"', '"coverageMinimum": "50"'],
    ['package.json', '"coverageMin": "7.5"', '"coverageMin": "5.5"'],
    ['pyproject.toml', 'check = "coverage >= 7.5"', 'check = "coverage >= 5.5"'],
    ['pyproject.toml', 'check = ["test", "coverage >= 90"]', 'check = ["test", "coverage >= 50"]'],
    ['pyproject.toml', 'coverage = 7.5', 'coverage = 5.5'],
    ['requirements.txt', 'coverage >= 90', 'coverage >= 50'],
    ['requirements.txt', 'minimum-coverage==7.5', 'minimum-coverage==5.5'],
    ['tox.ini', '    pytest --cov-fail-under=90', '    pytest --cov-fail-under=80'],
    ['tox.ini', 'commands = coverage report --fail-under=7.5', 'commands = coverage report --fail-under=5.5'],
    ['tox.ini', 'fail_under = 90', 'fail_under = 80'],
    ['tox.ini', 'fail_under = 7.5', 'fail_under = 5.5'],
    ['tox.ini', 'deps = coverage>=90', 'deps = coverage>=50'],
    ['docs/coverage.txt', 'coverage>=7.5', 'coverage>=5.5'],
    ['build.gradle', 'coverageMinimum = "0.90"', 'coverageMinimum = "0.50"'],
    ['build.gradle', 'requiredCoverage = "90"', 'requiredCoverage = "50"'],
    ['build.gradle', 'requiredCoverage = "7.5"', 'requiredCoverage = "5.5"'],
    ['build.gradle', 'rule "org.x:minimum-coverage:90"', 'rule "org.x:minimum-coverage:50"'],
    ['build.gradle', 'coverageGoal = "1.0"', 'coverageGoal = "0.9"'],
  ])('a threshold in %s is still one: %s', (path, before, now) =>
    expect(kinds(path, `-${before}`, `+${now}`)).toEqual(['lowered threshold']))
  test('for codecov, the threshold is the drop that is allowed', () => {
    const above = ['     project:', '       default:']
    const found = (line: string) => [{ path: 'codecov.yml', line, kind: 'raised allowed drop' }]
    expect(find('codecov.yml', hunk(...above, '-  threshold: 1%', '+  threshold: 5%'))).toEqual(found('threshold: 5%'))
    expect(find('codecov.yml', hunk(...above, '-  threshold: 0.5', '+  threshold: 0.75'))).toEqual(found('threshold: 0.75'))
    // Without one, no drop is allowed.
    expect(find('codecov.yml', hunk(...above, '+  threshold: 5%'))).toEqual(found('threshold: 5%'))
    expect(kinds('codecov.yml', ...above, '-  threshold: 5%', '+  threshold: 1%')).toEqual([])
    expect(kinds('codecov.yml', ...above, '-  threshold: 5%')).toEqual([])
    expect(kinds('codecov.yml', ...above, '-  { target: 80%, threshold: 1% }', '+  { target: 70%, threshold: 2% }')).toEqual(['lowered threshold', 'raised allowed drop'])
  })
})

describe('coverage and lint', () => {
  test.each([
    '/* istanbul ignore next */', '// c8 ignore start', '/* v8 ignore next 3 */', 'x = 1  # pragma: no cover',
  ])('an exclusion in code is found: %s', (line) =>
    expect(find('src/a.x', hunk(`+${line}`))).toEqual([{ path: 'src/a.x', line, kind: 'coverage exclusion' }]))
  test.each<[string, readonly string[]]>([
    ['vitest.config.ts', ["+  exclude: ['src/a.ts'],"]],
    ['vitest.config.ts', ['   exclude: [', "     'src/a.ts',", "+    'src/b.ts',", '   ],']],
    ['vitest.config.ts', ["     'src/a.ts',", "+    'src/b.ts',", '   ],']],
    ['vitest.config.ts', ["-  exclude: ['src/a.ts'],", "+  exclude: ['src/a.ts', 'src/b.ts'],"]],
    ['jest.config.js', ["+  coveragePathIgnorePatterns: ['/x/'],"]],
    ['jest.config.js', ['   collectCoverageFrom: [', "+    '!src/b.ts',"]],
    ['.coveragerc', [' [run]', '+omit = src/b.py']],
    ['.coveragerc', [' omit =', '+    src/b.py']],
    ['pyproject.toml', [' [tool.coverage.run]', '+omit = ["src/b.py"]']],
    ['package.json', ['   "nyc": {', '+    "exclude": ["src/b.js"]']],
    ['codecov.yml', [' ignore:', '+- src/b']],
  ])('an entry in %s is found: %j', (path, lines) => expect(kinds(path, ...lines)).toEqual(['coverage exclusion']))
  test.each<[string, string, readonly string[]]>([
    ['an entry that goes', 'vitest.config.ts', ["-  exclude: ['src/a.ts', 'src/b.ts'],", "+  exclude: ['src/a.ts'],"]],
    ['a list over more lines', 'vitest.config.ts', ["-  exclude: ['a', 'b'],", '+  exclude: [', "+    'a',", "+    'b',", '+  ],']],
    ['another list', 'vitest.config.ts', ['   include: [', "+    'tests/b.test.ts',"]],
    ['an exclusion from a build', 'pyproject.toml', [' [tool.hatch.build]', '+exclude = ["docs"]']],
    ['a published file', 'package.json', ['   "files": [', '+    "dist"']],
    ['ordinary code', 'src/a.ts', ["+  exclude: ['a'],"]],
  ])('%s is not found', (_, path, lines) => expect(kinds(path, ...lines)).toEqual([]))

  test.each<[string, string, readonly string[]]>([
    ['in lists of its own lines', 'vitest.config.ts', ['   include: [', "-    'src/a.ts',", '   ],', '   exclude: [', "+    'src/a.ts',", '   ],']],
    ['in lists on one line', 'vitest.config.ts', ["-  include: ['src/a.ts', 'src/b.ts'],", "-  exclude: ['x'],", "+  include: ['src/b.ts'],", "+  exclude: ['x', 'src/a.ts'],"]],
    ['because its list gets another name', 'vitest.config.ts', ['-  include: [', '+  exclude: [', "     'src/a.ts',", '   ],']],
    ['in YAML', 'codecov.yml', [' include:', '-  - src/a', ' ignore:', '+  - src/a']],
    ['in a manifest', 'pyproject.toml', [' [tool.coverage.run]', '-include = ["src/a.py"]', '+omit = ["src/a.py"]']],
  ])('an entry that moves from include to exclude is found: %s', (_, path, lines) =>
    expect(kinds(path, ...lines)).toEqual(['coverage exclusion']))
  // A diff shows three lines around a change, so the name of a longer list is not in it.
  test.each<[string, string, readonly string[], readonly string[]]>([
    ['vitest.config.ts', 'a list over more lines', ["     'src/0.ts',", "-    'src/a.ts',", "     'src/b.ts',", '   ],'], ['   exclude: [', "+    'src/a.ts',", '   ],']],
    ['codecov.yml', 'YAML', ['   - src/0', '-  - src/a', '   - src/b'], [' ignore:', '+  - src/a']],
  ])('an entry that moves to exclude from a list whose name is not shown is found, in %s: %s', (path, _, from, to) => {
    expect(kinds(path, ...from, ...to)).toEqual(['coverage exclusion'])
    expect(find(path, `${hunk(...from)}\n${hunk(...to)}`).map((f) => f.kind)).toEqual(['coverage exclusion'])
  })
  test('an entry that moves between two lists whose names are not shown is found', () =>
    expect(find('vitest.config.ts', `${hunk("     'x',", "-    'a',")}\n${hunk("     'y',", "+    'a',")}`).map((f) => f.kind)).toEqual(['coverage exclusion']))
  test('an entry that moves within one part of a list whose name is not shown is not found', () =>
    expect(kinds('vitest.config.ts', "-    'a',", "     'b',", "+    'a',")).toEqual([]))
  test('an entry that moves from exclude to include, or within a list, is not found', () => {
    expect(kinds('vitest.config.ts', '   exclude: [', "-    'a',", '   ],', '   include: [', "+    'a',", '   ],')).toEqual([])
    expect(kinds('vitest.config.ts', '   exclude: [', "-    'a',", ' ', "     'b',", ' ', "+    'a',", '   ],')).toEqual([])
    expect(kinds('vitest.config.ts', '-  exclude: [', "+  'exclude': [", "     'a',", '   ],')).toEqual([])
  })

  test.each([
    '// eslint-disable-next-line no-x', '/* eslint-disable */', '// swiftlint:disable:next force_cast', 'import a  # noqa: F401', 'x() //nolint:errcheck',
    '// @ts-ignore', '// @ts-nocheck',
  ])('a suppression is found: %s', (line) =>
    expect(find('src/a.x', hunk(`+${line}`))).toEqual([{ path: 'src/a.x', line, kind: 'lint suppression' }]))
  test('a suppression that is removed once and added twice is found once', () =>
    expect(kinds('src/a.ts', '-// @ts-ignore', ' a()', '+// @ts-ignore', ' b()', '+// @ts-ignore')).toEqual(['lint suppression']))
  test.each<[string, string]>([
    ['eslint.config.js', "'no-x': 'off',"], ['eslint.config.js', "'no-x': ['off', {}],"], ['.eslintrc.json', '"no-x": 0,'], ['.eslintrc.yml', 'no-x: off'],
    ['biome.json', '"noX": "off"'], ['package.json', '"no-x": "off"'], ['.rubocop.yml', '  Enabled: false'], ['src/a.js', '/* eslint no-x: "off" */'],
  ])('a rule that is turned off in %s is found: %s', (path, line) => expect(kinds(path, `+${line}`)).toEqual(['lint rule turned off']))
  test.each<[string, readonly string[]]>([
    ['.swiftlint.yml', [' disabled_rules:', '+  - force_cast']],
    ['eslint.config.js', ["+  ignores: ['src/b.ts'],"]],
    ['.eslintignore', ['+src/b.ts']],
  ])('an entry in a list of %s that turns checks off is found', (path, lines) => expect(kinds(path, ...lines)).toEqual(['lint rule turned off']))
  test('a rule that is turned on, and prose about one, is not found', () => {
    expect(kinds('eslint.config.js', "-'no-x': 'off',", "+'no-x': 'error',")).toEqual([])
    expect(kinds('README.md', '+Use `// eslint-disable` and `it.skip` with care.')).toEqual([])
  })
})

describe('CI files', () => {
  const job = ['  lint:', '    runs-on: macos-latest', '    steps:', '      - run: pnpm lint']
  test('a removed job is found, also one that is commented out', () => {
    expect(find(CI, hunk(' jobs:', ...job.map((l) => `-${l}`), '   test:'))).toEqual([{ path: CI, line: 'lint:', kind: 'removed CI job' }])
    expect(kinds(CI, ...job.flatMap((l) => [`-${l}`, `+#${l}`]))).toEqual(['removed CI job'])
    expect(kinds('.gitlab-ci.yml', '-lint:', '-  script: pnpm lint')).toEqual(['removed CI job'])
  })
  test('a trigger that goes is found too', () =>
    expect(kinds(CI, ' on:', '-  pull_request:', '   push:')).toEqual(['removed CI job']))
  test('a job that another one replaces is found, and each one that goes', () => {
    const notify = ['+  notify:', '+    runs-on: macos-latest', '+    steps:', '+      - run: echo hi']
    expect(find(CI, hunk(' jobs:', ...job.map((l) => `-${l}`), ...notify))).toEqual([{ path: CI, line: 'lint:', kind: 'removed CI job' }])
    expect(find(CI, hunk('-  lint:', '-  "test": # all', '+  notify:')).map((f) => f.line)).toEqual(['lint:', '"test": # all'])
    expect(kinds('.gitlab-ci.yml', '-test:unit:', '+notify:')).toEqual(['removed CI job'])
  })
  test('a job in a file with a wider indent is found by its runner', () => {
    const wide = ['    lint:', '        runs-on: x']
    expect(find(CI, hunk(' jobs:', ...wide.map((l) => `-${l}`), '+    notify:', '+        runs-on: x'))).toEqual([{ path: CI, line: 'lint:', kind: 'removed CI job' }])
    expect(find(CI, hunk(' jobs:', '-    lint:', '+    notify:', '         runs-on: x', '         steps:', '-            - run: pnpm lint', '+            - run: echo hi')))
      .toEqual([{ path: CI, line: 'lint:', kind: 'removed CI job' }])
    expect(kinds(CI, ' jobs:', '     lint:', '-        runs-on: x', '+        runs-on: y')).toEqual([])
    expect(kinds(CI, '     lint:', '         runs-on: x', '-        timeout-minutes: 5', '+        timeout-minutes: 9')).toEqual([])
    expect(kinds(CI, '-        runs-on: x', '         steps:')).toEqual(['removed CI job'])
    expect(kinds(CI, '-        runs-on: x', '+        runs-on: y')).toEqual([])
  })
  test.each([2, 3, 4, 8])('a job that calls another workflow is found when it goes, with an indent of %i', (indent) => {
    const at = (depth: number, text: string) => `${' '.repeat(indent * depth)}${text}`
    const calls = [at(1, 'lint:'), at(2, 'needs: build'), at(2, 'uses: ./.github/workflows/lint.yml')]
    const removed = [{ path: CI, line: 'lint:', kind: 'removed CI job' }]
    expect(find(CI, hunk(' jobs:', ...calls.map((l) => `-${l}`), ` ${at(1, 'test:')}`))).toEqual(removed)
    expect(find(CI, hunk(' jobs:', `-${calls[0]}`, `+${at(1, 'other:')}`, ` ${calls[2]}`))).toEqual(removed)
    expect(kinds(CI, ' jobs:', ` ${calls[0]}`, `-${calls[2]}`, `+${at(2, 'uses: a/b/.github/workflows/lint.yaml@v2')}`)).toEqual([])
  })
  test('a step that goes is no job, also if it uses an action', () => {
    expect(kinds(CI, '         steps:', '-            - name: Check', '-              uses: actions/checkout@v4')).toEqual([])
    expect(kinds(CI, '         steps:', '-            - uses: actions/checkout@v4')).toEqual([])
  })
  test('a comment between the name of a job and its runner is no job', () => {
    for (const [name, comment, runner] of [['    lint:', '      # ', '        runs-on: x'], ['  lint:', '  # ', '    runs-on: x']])
      expect(kinds(CI, ' jobs:', ` ${name}`, `-${comment}old`, `+${comment}new`, ` ${runner}`)).toEqual([])
    expect(find(CI, hunk(' jobs:', '-    lint:', '-  # old', '-        runs-on: x'))).toEqual([{ path: CI, line: 'lint:', kind: 'removed CI job' }])
  })
  test('a renamed job is found, because a merge can require it by its name', () =>
    expect(kinds(CI, '-  lint:', '+  check:', '     runs-on: x')).toEqual(['removed CI job']))
  test('a job that is new, moved or changed is not found', () => {
    expect(kinds(CI, ...job.map((l) => `+${l}`))).toEqual([])
    expect(kinds(CI, ...job.map((l) => `-${l}`), '   test:', ...job.map((l) => `+${l}`))).toEqual([])
    expect(kinds(CI, '-      - run: pnpm lint', '+      - run: pnpm lint --fix-dry-run')).toEqual([])
  })
  test.each([
    'continue-on-error: true', 'continue-on-error: ${{ matrix.x }}', '- run: pnpm test || true', '- run: pnpm test || exit 0', 'allow_failure: true',
  ])('a failure that no longer counts is found: %s', (line) => expect(kinds(CI, `+      ${line}`)).toEqual(['CI failure ignored']))
  test('a failure that is ignored in one place before, and in two now, is found', () =>
    expect(kinds(CI, '-    continue-on-error: true', '   test:', '+    continue-on-error: true', '   lint:', '+    continue-on-error: true')).toEqual(['CI failure ignored']))
  test.each(['if: false', 'if: ${{ false }}', 'if: "false"'])('a part that never runs is found: %s', (line) =>
    expect(kinds(CI, `+      ${line}`)).toEqual(['CI part turned off']))
  test('a script in package.json that always passes is found', () =>
    expect(kinds('package.json', '-    "test": "vitest run"', '+    "test": "vitest run || true"')).toEqual(['CI failure ignored']))
  test('the same text elsewhere, and its opposite, is not found', () => {
    expect(kinds('scripts/a.sh', '+rm x || true')).toEqual([])
    expect(kinds(CI, '+      continue-on-error: false', '+      if: failure()')).toEqual([])
  })
  test('a deleted config of a check is found, but no other file', () => {
    expect(find('.coveragerc', '', 'removed')).toEqual([{ path: '.coveragerc', line: '', kind: 'deleted check config' }])
    expect(find('tests/README.md', '', 'removed')).toEqual([])
    expect(find('src/a.ts', 'rename from src/b.ts\nrename to src/a.ts', 'renamed')).toEqual([])
  })
  test('a deleted one is found', () =>
    expect(find(CI, hunk('-jobs:'), 'removed')).toEqual([{ path: CI, line: '', kind: 'deleted CI file' }]))
})

describe('a patch', () => {
  test('of git itself, with its header, is read in the same way', () => {
    const patch = `diff --git a/${JS} b/${JS}\nindex 1..2 100644\n--- a/${JS}\n+++ b/${JS}\n${hunk("+it.skip('a', f)")}\n\\ No newline at end of file\n`
    expect(find(JS, patch)).toEqual([{ path: JS, line: "it.skip('a', f)", kind: 'skipped test' }])
  })
  test('without a hunk header is read too', () => expect(find(JS, "+it.skip('a', f)")).toHaveLength(1))
  test('gives each file and line of its own', () =>
    expect(findWeakening([
      { path: JS, status: 'modified', patch: hunk("+it.skip('a', f)", "+it.skip('b', f)") },
      { path: 'src/a.ts', status: 'modified', patch: hunk('+// @ts-ignore') },
    ])).toHaveLength(3))
})

// A generated config or a big workflow can have very many lines. All of them belong to one list, or to one job.
describe('the time grows with the number of lines, not with its square', () => {
  const linesOf = (above: readonly string[], line: (i: number) => string) => (count: number) =>
    hunk(...above, ...Array.from({ length: count }, (_, i) => line(i)))
  const CONFIG = 'vitest.config.ts'
  test.each<[string, string, readonly string[], (i: number) => string]>([
    ['a list in a config', CONFIG, ['   exclude: ['], (i) => `+    'src/${i}.ts',`],
    ['a list in a config whose name is not shown', CONFIG, [], (i) => `+    'src/${i}.ts',`],
    ['a config with thresholds', CONFIG, ['   thresholds: {'], (i) => `${i % 2 === 0 ? '-' : '+'}    lines: ${90 - (i % 2)}.${i},`],
    ['steps in CI', CI, [' jobs:', '   test:', '     steps:'], (i) => `+      - run: pnpm test ${i}`],
    ['jobs in CI', CI, [' jobs:'], (i) => (i % 2 === 0 ? `-  job${i}:` : '-    runs-on: macos-latest')],
  ])('%s', (_, path, above, line) => expect(isLinear((patch) => find(path, patch), linesOf(above, line))).toBe(true))
})

test.each([
  JS, 'src/a.spec.tsx', 'tests/helper.ts', 'src/__tests__/a.ts', 'pkg/a_test.go', 'tests/test_a.py', 'test_a.py', 'conftest.py', 'spec/a_spec.rb',
  'AppTests/A.swift', 'App/src/androidTest/A.kt', 'src/ATest.java', 'e2e/login.ts', 'app/tests.py', 'test.js', 'src/tests.rs', CI, '.github/actions/x/action.yml', '.gitlab-ci.yml',
  '.circleci/config.yml', 'Jenkinsfile', 'vitest.config.ts', 'jest.config.js', '.coveragerc', 'codecov.yml', 'eslint.config.js', '.swiftlint.yml',
])('%s is a test or CI file', (path) => expect(isTestOrCiFile(path)).toBe(true))
test.each(['src/app.ts', 'src/latest/a.ts', 'src/contest.ts', 'package.json', 'README.md', 'src/attestation.go', 'src/latest.ts', 'locales/cy.json', '.github/CODEOWNERS'])(
  '%s is none', (path) => expect(isTestOrCiFile(path)).toBe(false))
