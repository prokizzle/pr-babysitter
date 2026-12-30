// Which files decide whether a PR passes: tests, CI, and the settings of coverage and lint tools.

const TESTS: readonly RegExp[] = [
  /(?:^|\/)(?:tests?|__tests__|specs?|e2e|cypress|[\w.]*Tests?)\//,
  // Also a file that has only this name. A file with the name `cy` is a translation.
  /(?:(?:^|[/._-])(?:tests?|spec|e2e)|[._-]cy)\.\w+$/i,
  /(?:^|\/)test_[^/]*\.py$/,
  /(?:Tests?|Spec|TestCase|[a-z0-9]IT)\.(?:java|kts?|swift|cs|php|scala|groovy|mm?)$/,
  /(?:^|\/)conftest\.py$/,
]

const CI: readonly RegExp[] = [
  // In the folder of the host, whichever it is.
  /(?:^|\/)\.[a-z]+\/(?:workflows|actions)\//,
  /(?:^|\/)\.(?:circleci|buildkite)\//,
  /(?:^|\/)(?:\.gitlab-ci|\.travis|azure-pipelines|bitbucket-pipelines|\.?appveyor)\.ya?ml$/,
  /(?:^|\/)Jenkinsfile$/,
]

const TEST_CONFIG =
  /(?:^|\/)(?:(?:vitest|vite|jest|karma|playwright|cypress)\.(?:[\w-]+\.)*\w+|\.(?:nycrc|c8rc|mocharc)[\w.]*|\.coveragerc|\.simplecov|\.slather\.yml|\.?codecov\.ya?ml|pytest\.ini|tox\.ini|phpunit\.xml[\w.]*|sonar-project\.properties)$/
const COVERAGE_TARGETS = /(?:^|\/)\.?codecov\.ya?ml$/
const LINT_CONFIG =
  /(?:^|\/)(?:\.eslintrc[\w.]*|eslint\.config\.\w+|\.?oxlint(?:rc)?\.\w+|biome\.jsonc?|\.stylelintrc[\w.]*|stylelint\.config\.\w+|\.swiftlint\.ya?ml|\.golangci\.\w+|\.?ruff\.toml|\.flake8|\.?pylintrc|\.rubocop[\w-]*\.yml|detekt[\w-]*\.ya?ml|tslint\.json|\.(?:eslint|stylelint)ignore)$/
// They hold the settings of many tools, and the commands that CI runs.
const MANIFEST = /(?:^|\/)(?:package\.json|pyproject\.toml|setup\.cfg|build\.gradle(?:\.kts)?|Makefile|justfile)$/

// Files that name packages with their versions. Most are manifests, but not all.
const PACKAGES = /(?:^|\/)(?:package\.json|pyproject\.toml|setup\.cfg|build\.gradle(?:\.kts)?|requirements[\w.-]*\.txt|tox\.ini)$/

const IGNORE_LIST = /(?:^|\/)\.(?:eslint|stylelint)ignore$/

const PROSE = /\.(?:md|mdx|markdown|rst|adoc)$/i

const isIn = (places: readonly RegExp[], path: string): boolean => places.some((place) => place.test(path))

export interface FileRole {
  readonly test: boolean
  readonly ci: boolean
  readonly testConfig: boolean
  // It calls its thresholds targets.
  readonly coverageTargets: boolean
  readonly lintConfig: boolean
  readonly manifest: boolean
  // It names packages with their versions.
  readonly packages: boolean
  // Each line of it takes files away from a lint tool.
  readonly ignoreList: boolean
}

// null: a text for people.
export const roleOf = (path: string): FileRole | null =>
  PROSE.test(path)
    ? null
    : {
        test: isIn(TESTS, path),
        ci: isIn(CI, path),
        testConfig: TEST_CONFIG.test(path),
        coverageTargets: COVERAGE_TARGETS.test(path),
        lintConfig: LINT_CONFIG.test(path),
        manifest: MANIFEST.test(path),
        packages: PACKAGES.test(path),
        ignoreList: IGNORE_LIST.test(path),
      }

export const isTestOrCiFile = (path: string): boolean => {
  const role = roleOf(path)
  return role !== null && (role.test || role.ci || role.testConfig || role.lintConfig)
}

// null: it is no loss for the checks when this file goes.
export const kindOfDeleted = (path: string): string | null => {
  const role = roleOf(path)
  if (role === null) return null
  if (role.test) return 'deleted test file'
  if (role.ci) return 'deleted CI file'
  return isTestOrCiFile(path) ? 'deleted check config' : null
}
