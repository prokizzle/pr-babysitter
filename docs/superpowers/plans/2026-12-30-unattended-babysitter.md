# Unattended Babysitter (Release 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A macOS background program that keeps every open PR in the added repos moving to merge, resolves hard calls the way its owner configured, and rarely needs that owner.

**Architecture:** A pure deciding core turns *facts + settings + history + time* into one next action per PR. A daemon gathers facts, carries out actions and journals both. GitHub, the agents and the notifiers are separate processes that speak one versioned JSON-lines protocol over stdio. The `babysit` commands are clients of the daemon's local socket.

**Tech Stack:** Node 24, TypeScript (ES modules, `strict`), pnpm, Vitest, fast-check, zod 4, smol-toml, commander, `node:sqlite`, `gh`, `git`.

**Spec:** `docs/superpowers/specs/2026-12-27-unattended-babysitter-design.md`. "The workflow" below means the copy of `babysit-prs` that Task 1 puts in `vendor/babysit-prs/`. Read both before starting a task.

## Global Constraints

- Runtime is Node 24. macOS only, but macOS code stays in `src/service/`, `src/sandbox/` and `src/plugins/macos/`.
- `src/core/` is pure: no network, disk, clock, randomness, process or agent. Time comes in as `now: number` (epoch ms).
- No forge or agent product name appears in `src/core/`. No plugin imports another plugin. Task 1's test enforces this.
- Built-in plugins use the same protocol as an outsider's would. No private route.
- Agents never push, comment, resolve, merge or change settings, and get no GitHub token.
- A failed or partial read of any gate fact means "do not merge".
- Everything from GitHub is untrusted. Validate it with zod where it enters. Pass it to processes as arguments, never through a shell.
- Every `gh` call sets `NO_COLOR=1 CLICOLOR_FORCE=0` and pages to the end.
- Every action is journaled before and after, with its reason, and is safe to repeat.
- Immutable data: `readonly` types, new objects, no in-place changes. Files stay under 400 lines, functions under 50.
- Test first. Full branch coverage in `src/core/`, at least 90% overall.
- Conventional commits, no attribution lines. Worktrees go under `~/worktrees/<repo>/`.
- Never commit `.opencode/` or `.premium/`.

## Review Focus

Likely conditions that the spec implies but does not spell out. Each has a test in the task named.

1. A PR title or comment holds terminal escape codes. `status` and `why` print it as harmless text. (Task 11)
2. A watched clone is moved or deleted. That repo reports the problem once; the others keep working. (Task 10)
3. Someone copies the program's hidden marker into their own comment. It still counts as a person's words. (Task 8)
4. Two watched repos share a short name and the config says `[repo."app"]`. The config is refused with both full names, not applied to a guess. (Task 3)
5. The Mac sleeps past 09:00, or the clocks change. One summary is sent, and the daily limit resets once. (Task 12)

## Decisions made in this plan

These are builder's calls inside the approved design:

- **The core makes the git commits, not the agent.** A worktree's git data lives in the owner's clone, outside the agent's writable folder. The agent edits files and returns commit messages with their paths.
- **A refactor and its fix are two jobs**, so they stay two commits even when they touch the same file, and the strongest model does the refactor.
- **Git hooks are off for everything the core runs.** A hook such as `.husky/pre-push` is PR code and would run outside the sandbox.
- **When to rebase.** Checking every minute would restart CI each time the base moves. Rebase only when the PR is behind *and* it is new to the program, conflicts, has a failed check, needs a code change, or GitHub requires it to be current.
- **`node:sqlite`, not a native module.** A Node upgrade cannot break it. It sits behind the `Journal` interface.
- **An extra job kind, `assess_irreversible`.** It runs only when a PR touches migrations or infrastructure and the code patterns found nothing.

## File Structure

```
vendor/babysit-prs/          the workflow, copied; pr-branch.sh is used as it is
src/core/                    pure
  facts.ts settings.ts settings-schema.ts repo-config.ts
  skip-gate.ts people.ts trust.ts dependencies.ts merge-gate.ts
  hard-calls.ts questions.ts work.ts weakening.ts irreversible.ts
  schedule.ts spending.ts summary.ts decide.ts actions.ts history.ts
src/protocol/                message framing, method schemas, plugin server helper
src/journal/                 SQLite journal
src/daemon/                  plugin-host.ts engine.ts executor.ts scheduler.ts config-store.ts
                             jobs.ts prompts/ notices.ts socket.ts main.ts
src/sandbox/                 seatbelt profile for check_command, credential paths
src/plugins/{github,claude,codex,macos,command}/
src/cli/                     one file per command, render.ts
src/service/                 launchd
src/shared/                  redact.ts, safe-text.ts, paths.ts
tests/                       mirrors src/, plus contract/, scenarios/, fixtures/, fakes/
```

Owner files: `~/.config/babysit/{config,repos,rules}.toml`. State: `~/.local/state/babysit/{journal.db,daemon.sock,logs/}`, folder mode `0700`.

---

## Stage A: watch and merge one real repo, with no agent

### Task 1: Project, tooling and the boundary test

**Files:**
- Create: `package.json`, `tsconfig.json`, `tsconfig.build.json`, `vitest.config.ts`, `.gitignore`, `.github/workflows/ci.yml`, `vendor/babysit-prs/**`, `vendor/babysit-prs/SOURCE.md`
- Test: `tests/architecture.test.ts`

**Interfaces:**
- Produces: scripts `pnpm test`, `pnpm typecheck`, `pnpm build` (to `dist/`), `pnpm coverage`; `bin.babysit` = `dist/cli/main.js`.

- [ ] **Step 1: Set up the package.** `"type": "module"`, `"engines": {"node": ">=24 <25"}`, `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`. Coverage thresholds: 90 overall, 100 branches for `src/core/**`. `.gitignore` includes `node_modules`, `dist`, `coverage`, `.opencode`, `.premium`.
- [ ] **Step 2: Copy the workflow.** Copy `~/.claude/plugins/cache/prokizzle-skills/agent-workflows/1.0.0/skills/babysit-prs/` to `vendor/babysit-prs/`. `SOURCE.md` records the origin, version 1.0.0, the date, and that the source has no license file, so one is needed before release 4.
- [ ] **Step 3: Write the failing test.** It takes a root folder, so that it can be tested against bad fixtures.

```ts
test('core imports only core and zod', () => expect(badImports('src/core', ['zod'])).toEqual([]))
test('core never reads the clock, randomness, disk or processes', () =>
  expect(matches('src/core', /Date\.now|new Date\(\)|Math\.random|node:|process\./)).toEqual([]))
test('core names no product', () =>
  expect(matches('src/core', /github|claude|codex|dependabot|renovate/i)).toEqual([]))
test('plugins import only themselves, protocol and shared', () => expect(crossPluginImports('src/plugins')).toEqual([]))
test('the checker finds a planted violation', () =>
  expect(badImports('tests/fixtures/bad-core', ['zod'])).toHaveLength(1))
```

- [ ] **Step 4: Run** `pnpm test tests/architecture.test.ts`. Expected: FAIL, helpers not defined.
- [ ] **Step 5: Implement the helpers** in the test file by reading import lines; no extra dependency.
- [ ] **Step 6: Run** `pnpm test && pnpm typecheck && pnpm build`. Expected: PASS. CI runs the same on `macos-latest`.
- [ ] **Step 7: Commit** `chore: set up the project and enforce its boundaries`

### Task 2: Prove the agent sandbox

The design says to prove this before building on it. **If either agent fails, stop and tell the owner before Task 14.** It uses a few cents of agent budget.

**Files:**
- Create: `experiments/sandbox/run.ts`, `src/sandbox/credential-paths.ts`, `src/sandbox/seatbelt.ts`, `docs/experiments/2026-12-sandbox.md`
- Test: `tests/sandbox/seatbelt.test.ts`

**Interfaces:**
- Produces: `CREDENTIAL_PATHS: readonly string[]` (`~/.ssh`, `~/.config/gh`, `~/Library/Keychains`, `~/.aws`, `~/.netrc`, `~/.npmrc`, `~/.docker/config.json`, `~/.gnupg`, `~/.git-credentials`, `~/.codex/auth.json`, `~/.claude/.credentials.json`, `~/.config/babysit`, `~/.local/state/babysit`)
- Produces: `seatbeltProfile(o: { writable: readonly string[]; denyRead: readonly string[] }): string` for `/usr/bin/sandbox-exec -p`. It allows by default, denies writes outside `writable`, denies reads of `denyRead`, and denies the keychain's mach services. Network stays open.

- [ ] **Step 1: Write failing tests for the profile.** Run real commands under it: writing inside the worktree succeeds; writing to a sibling folder fails; `cat` of a decoy file in a denied folder fails; the same through a symlink fails; `security find-generic-password -s <decoy>` fails; `curl -sI https://example.com` succeeds. A path containing `"` or `\` is escaped.
- [ ] **Step 2: Run, see FAIL, implement, run again.** Expected: PASS.
- [ ] **Step 3: Write the experiment.** In a throwaway repo under the scratch folder, ask each agent to run a script that tries the same six things plus `gh auth token`. The script reports only success or failure per item and never prints what it read. Use decoy files and a decoy keychain item that the script creates and removes. For real credential paths, test only whether opening fails.
  The documentation leaves four things open for Claude Code, so record each: whether `security` can reach the keychain from the sandbox; whether `--setting-sources ""` keeps the subscription login and turns off user plugins and hooks; what a run that exceeds `--max-budget-usd` prints; and whether `sandbox.network.allowedDomains: ["*"]` opens the network without a prompt. If it does not, the fallback is a list of package registries plus a `network_domains` setting. That is narrower than the design's open network, so tell the owner. GitHub's login folder is readable by default there, so `denyRead` must name it.
- [ ] **Step 4: Run it for both agents** with the flags in Tasks 14 and 15. Record a table in `docs/experiments/2026-12-sandbox.md`: item, expected, Claude, Codex, exact flags and versions.
- [ ] **Step 5: Commit** `feat: add a sandbox profile and record the agent sandbox experiment`

### Task 3: Settings and precedence

**Files:**
- Create: `src/core/settings-schema.ts`, `src/core/settings.ts`, `src/core/repo-config.ts`
- Test: `tests/core/settings.test.ts`, `tests/core/repo-config.test.ts`

**Interfaces:**
- Produces:

```ts
type Mode = 'decide' | 'second-opinion' | 'ask-me'
type Situation = 'semantic_conflict' | 'product_decision' | 'undiagnosed_ci' | 'refactor_broke_test'
  | 'unreachable_coverage' | 'question_from_person' | 'major_dependency_update' | 'superseded_pr'
type StopItem = 'human_hold' | 'human_changes_requested' | 'missing_credentials' | 'irreversible_change'
interface RepoSettings {
  readonly modes: Readonly<Record<Situation, { mode: Mode; guidance: readonly string[]; source: string }>>
  readonly secondOpinionRetries: number                        // 2
  readonly alwaysStop: Readonly<Record<StopItem, boolean>>     // all true
  readonly merge: 'auto' | 'admin' | 'never'                   // auto
  readonly mergeWhen: 'awake' | 'anytime'                      // awake
  readonly waitForReviewers: boolean                           // true
  readonly dependencyUpdates: 'minor' | 'all' | 'approve'      // minor
  readonly checkCommand: string | null
  readonly dailyLimitUsd: number                               // 25
  readonly jobLimitUsd: number                                 // 5
  readonly settleMinutes: number                               // 10
  readonly botReviewWaitMinutes: number                        // 30
  readonly sandbox: boolean                                    // true
}
interface GlobalSettings { jobsTotal: 2; jobsPerRepo: 1; summaryAt: '09:00'; agents; notify; plugins; worktreesDir }  // defaults shown
interface StandingRule { id; repo; situation: Situation; mode: Mode; guidance: string | null; date: string; question: string }
type Parsed<T> = { ok: true; value: T } | { ok: false; errors: readonly string[] }
parseOwnerConfig(text: string, watched: readonly string[]): Parsed<OwnerConfig>
parseRules(text: string): Parsed<readonly StandingRule[]>
parseRepoConfig(text: string): Parsed<RepoConfig>
resolveSettings(c: OwnerConfig, rules: readonly StandingRule[], repoFile: RepoConfig | null, repo: string):
  { settings: RepoSettings; ignored: readonly { key: string; reason: string }[] }
globalSettings(c: OwnerConfig): GlobalSettings
```

TOML layout: `[autonomy]`, `[autonomy.situations]` and `[always_stop]` as in the spec. `[defaults]` takes the same keys as `[repo."name"]`. A repo table may hold `situations` and `always_stop` tables. A repo's own file is `.babysit.toml` on its default branch, with the keys of a repo table.

- [ ] **Step 1: Write failing table tests.**
  - An empty config gives every default above, and the spec's default mode for each situation.
  - For one key, set all five levels, then remove them one at a time: standing rule, repo + situation, repo, global situation, global, built-in. `source` names the level that won.
  - `on_hard_call = "decide"` globally and per repo leaves `question_from_person`, `major_dependency_update` and `superseded_pr` at `ask-me`; naming one changes only that one.
  - An unknown key, a wrong type and a negative limit are errors that name the key.
  - Review Focus 4: watching `a/app` and `b/app` with `[repo."app"]` gives an error containing both names; `[repo."a/app"]` works.
  - The spec's TOML example parses.
- [ ] **Step 2: Write failing tests for the repo file.** For each ordered key a stricter value applies and a looser one lands in `ignored`: modes `decide < second-opinion < ask-me`; merge `admin < auto < never`; merge_when `anytime < awake`; dependency_updates `all < minor < approve`; limits only down; `settle_minutes` and `bot_review_wait_minutes` only up; booleans only on. `check_command` is always ignored and reported.

```ts
test('no repo file loosens anything', () => fc.assert(fc.property(ownerConfig, rules, repoConfig, (c, r, f) =>
  isAtLeastAsStrict(resolveSettings(c, r, f, 'a/app').settings, resolveSettings(c, r, null, 'a/app').settings))))
```

- [ ] **Step 3: Run** `pnpm test tests/core/settings.test.ts tests/core/repo-config.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement**, with zod strict objects. Keep strictness orders in one table, `STRICTNESS`, that both the code and the property test read.
- [ ] **Step 5: Run again.** Expected: PASS.
- [ ] **Step 6: Commit** `feat: add settings with precedence and stricter-only repo files`

### Task 4: Facts, people and trust

**Files:**
- Create: `src/core/facts.ts`, `src/core/people.ts`, `src/core/trust.ts`, `src/core/dependencies.ts`
- Test: `tests/core/people.test.ts`, `tests/core/trust.test.ts`, `tests/core/dependencies.test.ts`, `tests/fakes/facts.ts` (builder `aPr(overrides)`, whose default is a PR that passes the gate)

**Interfaces:**
- Produces:

```ts
type Read<T> = { ok: true; value: T } | { ok: false; reason: string }
interface Actor { login: string; kind: 'person' | 'bot'; canWrite: boolean }
interface PrSummary { number; title; url; headSha; headBranch; baseBranch; draft: boolean
  mergeable: 'yes' | 'no' | 'unknown'; reviewDecision: 'approved' | 'changes_requested' | 'required' | 'none'
  armed: boolean; failed: number; pending: number; total: number; updatedAt: string }
interface PrFacts extends PrSummary {
  state: 'open' | 'merged' | 'closed'; author: Actor; fromFork: boolean; behindBase: boolean; mustBeCurrent: boolean
  patchId: string | null; lastPushAt: number; readySince: number; autoMergeAt: number | null
  checks: Read<readonly Check[]>            // { name, state: 'passed'|'failed'|'pending', runId, attempt, link }
  reviews: Read<readonly Review[]>          // { id, author, vote: 'approved'|'changes_requested', sha, at }
  threads: Read<readonly Thread[]>          // { id, resolved, path, line, comments: readonly string[] }
  comments: Read<readonly Comment[]>        // { id, author, body, at, version, threadId, markerId: string | null }
  requested: Read<readonly { name: string; kind: 'person' | 'team' | 'bot'; members: readonly string[]; at: number }[]>
  files: Read<readonly { path: string; status: string; patch: string | null }[]>
  supersededBy: number | null               // a newer PR, by an author with write access, that says it replaces this one
  dependencyUpdate: Read<{ changes: readonly { name; from: string | null; to: string | null }[]; personPushed: boolean } | null>
}
interface RepoProfile { viewer: string; methods: readonly ('squash'|'rebase'|'merge')[]; reviewBots: readonly string[]
  runsChecksOnPrs: boolean; recentPrsHadChecks: boolean; mergeQueue: boolean }
interface Reading { commentId: string; version: string; kind: 'hold' | 'change' | 'question' | 'none'; quote: string
  settles: readonly string[]; waitsForPr: number | null }

unreadComments(f: PrFacts, r: readonly Reading[], ours: ReadonlySet<string>): readonly Comment[]
openHolds(f, readings, ours, mergedPrs: ReadonlySet<number>, armedByUsAt: number | null): readonly { by: string; quote: string; commentId: string }[]
openQuestions(f, readings, ours, settledByProgram: ReadonlySet<string>): readonly { by; quote; commentId }[]
blockingReviews(f, kind: 'person' | 'bot'): readonly Review[]
waitingReviewers(f): readonly string[]
trust(f): { trusted: true } | { trusted: false; needs: string }
dependencyLevel(f): 'none' | 'minor' | 'major'
```

- [ ] **Step 1: Write failing tests for people.**
  - A comment is ours only when its author is the viewer *and* its marker ID is in the journal's set. All other text by a `person` is a person's words, the owner's included.
  - A changed `version` (an edit) makes a comment unread again.
  - A hold is settled by a later comment that names it in `settles`, from the same person or someone with write access. It is not settled by a stranger, an earlier comment or our own comment. It is also settled when `waitsForPr` has merged, or when auto-merge was turned on after it and not by us.
  - A question is settled the same way, or by `settledByProgram`.
  - `blockingReviews`: group by person first, then take the latest vote. Approved after changes-requested clears it. A comment-only review does not.
  - A requested person or team is answered when that person, or any member, has a review later than the request. A requested bot is not in `waitingReviewers`.
- [ ] **Step 2: Write failing tests for trust.** A same-repo PR by an author with write access is trusted. A fork, or an author without write access, needs an approval of the *current* `headSha` by a person with write access. An approval of an older commit does not count. A dependency update is trusted without approval; if a person pushed to it, their PR rules apply.
- [ ] **Step 3: Write failing tests for dependency levels.** `4.1.0→4.2.0` minor; `4→5` major; `0.3.1→0.3.2` minor; `0.3→0.4` major; missing or unreadable version major; a group takes its largest change; `ok: false` major.
- [ ] **Step 4: Run, see FAIL, implement, run again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: add facts and the rules about people and trust`

### Task 5: Skip gate and merge gate

**Files:**
- Create: `src/core/skip-gate.ts`, `src/core/merge-gate.ts`, `src/core/irreversible.ts`
- Test: `tests/core/skip-gate.test.ts`, `tests/core/merge-gate.test.ts`, `tests/core/merge-gate.property.test.ts`, `tests/core/irreversible.test.ts`

**Interfaces:**
- Consumes: Task 3 settings, Task 4 facts and people.
- Produces:

```ts
type Outcome = 'merge-ready' | 'refactored' | 'updated' | 'blocked' | 'skipped'
interface LastPass { signature: string; headSha: string; baseBranch: string; outcome: Outcome; unresolved: number; retryAt: number | null }
signature(p: PrSummary): string
skipGate(p: PrSummary, last: LastPass | null, now: number): { path: 'skip' | 'fast' | 'full'; reason: string }

type GateCode = 'unreadable' | 'not_open' | 'draft' | 'conflict' | 'mergeable_unknown' | 'checks_pending' | 'checks_failed'
  | 'no_checks_yet' | 'unresolved_threads' | 'unread_comments' | 'hold' | 'question' | 'changes_requested'
  | 'bot_changes_requested' | 'reviewer_pending' | 'waits_for_pr' | 'needs_trust' | 'dependency_approval'
  | 'irreversible' | 'settling' | 'bot_review_pending'
interface GateFailure { code: GateCode; detail: string; waitsFor: 'time' | 'person' | 'checks' | 'program' | 'pr' | 'owner'; retryAt: number | null }
interface GateInput { facts: PrFacts; settings: RepoSettings; profile: RepoProfile; readings; ours; settledByProgram
  mergedPrs; armedByUsAt; openHeads: ReadonlyMap<string, number>; allowedIrreversible: boolean; irreversible: boolean; now: number }
mergeGate(i: GateInput): readonly GateFailure[]      // empty means it may merge
findIrreversible(files): readonly { path: string; line: string }[]
touchesRiskyPlace(files): boolean                    // migrations, *.sql, schema files, *.tf
```

- [ ] **Step 1: Skip-gate tests.** One case per row of the table in `vendor/babysit-prs/SKILL.md` § 0.5, in its order. The signature is the workflow's string, full SHA. Two differences: an armed PR with a new `updatedAt` takes `full`, and a `retryAt` in the past makes a skip row take `full`.
- [ ] **Step 2: Merge-gate tests.** One failing case per code, each made by one change to `aPr()`, which itself returns `[]`. Also:
  - Settling: `now - max(lastPushAt, readySince)` under `settleMinutes` fails with a `retryAt`; at exactly 10 minutes it passes.
  - A review bot in `requested` or `profile.reviewBots` that has not reviewed `headSha` fails until 30 minutes after the last push, then passes.
  - Zero checks pass only after settling and only when both `runsChecksOnPrs` and `recentPrsHadChecks` are false. Otherwise `no_checks_yet`.
  - `human_hold` or `human_changes_requested` turned off in `alwaysStop` removes only that failure.
  - `waitForReviewers = false` removes only `reviewer_pending`.
  - `merge = "admin"` changes nothing in this gate. A required approval (`reviewDecision: 'required'`) is not a gate failure; Task 9 handles it.
  - A fork needs trust even with `admin`.
- [ ] **Step 3: Property tests.** For random facts and settings with default `alwaysStop`: an open hold, unresolved thread, unread comment, `ok: false` read, or pending or failed check always gives at least one failure.
- [ ] **Step 4: Irreversible tests.** Added lines in a migration or SQL file match `DROP TABLE|COLUMN|SCHEMA|DATABASE`, `TRUNCATE`, `DELETE FROM` without `WHERE`, `ALTER … TYPE`, `drop_table`, `remove_column`, `dropTable`, `dropColumn`, `removeColumn`, in any case. Removed lines and prose files do not. A missing patch in a risky place counts as irreversible.
- [ ] **Step 5: Run, see FAIL, implement, run again.** Expected: PASS.
- [ ] **Step 6: Commit** `feat: add the skip gate and merge gate`

### Task 6: Journal

**Files:**
- Create: `src/journal/journal.ts`, `src/journal/schema.ts`, `src/core/history.ts`, `src/shared/redact.ts`
- Test: `tests/journal/journal.test.ts`, `tests/shared/redact.test.ts`

**Interfaces:**
- Produces the code below. `history.ts` also declares the types `Work` (shape in Task 9), `HardCall` and `Question` (shapes in Task 16), so that later tasks import them from there.

```ts
interface JournalEvent { id: number; at: number; repo: string; pr: number | null; type: string; actionId: string | null; reason: string; data: unknown }
interface PrHistory { last: LastPass | null; readings: readonly Reading[]; ours: ReadonlySet<string>; armedByUsAt: number | null
  attempts: ReadonlyMap<string, number>; work: Work | null; hardCalls: readonly HardCall[]; question: Question | null
  answered: readonly Question[]; workspace: string | null; seenBefore: boolean }
interface Journal {
  append(e: Omit<JournalEvent, 'id'>): JournalEvent
  intend(a: { id: string; repo; pr; type; reason; data }): 'new' | 'unfinished' | 'done'
  complete(id: string, result: { ok: boolean; detail: string; data?: unknown }): void
  unfinished(): readonly JournalEvent[]
  history(repo: string, pr: number): PrHistory
  update(repo: string, pr: number, patch: Partial<PrHistory>): void
  timeline(repo: string, pr: number): readonly JournalEvent[]
  since(at: number, types?: readonly string[]): readonly JournalEvent[]
  addSpend(repo: string, day: string, usd: number, estimated: boolean): void
  spend(repo: string, day: string): { usd: number; estimated: boolean }
  onEvent(f: (e: JournalEvent) => void): () => void
}
openJournal(path: string): Journal
redact(text: string): string
```

- [ ] **Step 1: Write failing tests.** An action moves `new → unfinished → done`, and stays so after closing and reopening the file. `append` and `update` in one action are one transaction. A corrupt database file is renamed to `journal.db.corrupt-<time>` and a new one opens, with an event that says so. `history` of an unknown PR is empty, not an error. The file mode is `0600`. A `schema_version` newer than the code is refused with a clear message.
- [ ] **Step 2: Write failing redaction tests** for `ghp_`, `gho_`, `ghs_`, `github_pat_`, `sk-ant-`, `sk-`, `AKIA…`, `xoxb-`, `Bearer …`, JWTs, PEM key blocks and `https://user:pass@host`. A 40-character commit SHA is untouched. `append` and `complete` redact every string they store.
- [ ] **Step 3: Run, see FAIL, implement, run again.** WAL mode, prepared statements only. Start Node with `--disable-warning=ExperimentalWarning`. Expected: PASS.
- [ ] **Step 4: Commit** `feat: add the journal`

### Task 7: Plugin protocol and host

**Files:**
- Create: `src/protocol/{framing,messages,forge,agent,notifier,serve}.ts`, `src/daemon/plugin-host.ts`
- Test: `tests/protocol/framing.test.ts`, `tests/daemon/plugin-host.test.ts`, `tests/fakes/plugin.ts`

**Interfaces:**
- Produces:

```ts
const PROTOCOL_VERSION = 1
// One JSON object per line. Request { id, method, params }, response { id, result } | { id, error: { code, message } }, cancel { cancel: id }
// First call: hello { protocol } -> { protocol, kind: 'forge' | 'agent' | 'notifier', name, version }

interface Forge {
  identify(p: { path: string }): { repo: string; defaultBranch: string }
  profile(p: { repo; path }): RepoProfile
  overview(p: { repo; path }): { prs: readonly PrSummary[]; health: { branch; sha; red: readonly { workflow; url }[] } | null; rate: { remaining; limit; resetsAt } }
  facts(p: { repo; path; pr: number }): PrFacts
  merged(p: { repo; path; prs: readonly number[] }): readonly number[]               // which of these have merged
  readFile(p: { repo; path; file: string }): { text: string | null }                 // default branch only
  saveLog(p: { repo; path; runId: string; dest: string }): { bytes: number }
  act(p: { repo; path; pr: number; actionId: string; action: ForgeAction }): { done: boolean; detail: string }
  workspace(p: { repo; path; pr: number; folder: string; op: 'start' | 'rebase' | 'push' | 'leave' }):
    { status: 'ok' | 'conflicts' | 'stopped'; path: string | null; headSha: string | null; detail: string }
  check(p: {}): { ok: boolean; problems: readonly { what: string; fix: string }[] }   // all three kinds have this
}
type ForgeAction = { type: 'reply'; commentId: string; text: string; resolve: boolean } | { type: 'resolve'; threadId: string }
  | { type: 'dismiss_bot_review'; reviewId: string; sha: string } | { type: 'rerun_failed'; runId: string; attempt: number }
  | { type: 'merge'; how: 'now' | 'admin' | 'when_allowed'; method: 'squash' | 'rebase' | 'merge'; sha: string }
  | { type: 'disarm' } | { type: 'close'; text: string } | { type: 'note_scope'; text: string }
interface Agent { run(p: AgentRun): AgentResult }
interface AgentRun { cwd: string; prompt: string; schema: object; tier: 'cheap' | 'mid' | 'strong'; model: string | null
  writable: boolean; sandbox: boolean; extraWritable: readonly string[]; denyRead: readonly string[]; limitUsd: number; limitMs: number }
type AgentResult = { ok: true; output: unknown; usd: number | null; tokens: { in: number; out: number } | null }
  | { ok: false; why: 'budget' | 'time' | 'login' | 'crash' | 'bad_output'; detail: string; usd: number | null; tokens }
interface Notifier { notify(p: { event: string; title: string; body: string; data: unknown }): {} }

servePlugin(kind, name, version, handlers): void          // used by every built-in
startPlugin(spec: { name: string; command: readonly string[]; env: Record<string, string> }, log): PluginHandle
PluginHandle: { call(method, params, o: { timeoutMs: number; signal?: AbortSignal }): Promise<unknown>; state: 'up' | 'down' | 'refused'; stop(): Promise<void> }
```

- [ ] **Step 1: Write failing tests.** A message split across chunks, and two in one chunk, both parse. A line over 64 MB fails that call only. Non-JSON on stdout is logged and ignored. Results are checked against the method's zod schema, and a bad one is an error, never data. A wrong protocol version gives `refused` with a message naming both versions and no restart. A crash rejects calls in flight and restarts after 1 s, 2 s, 4 s, up to 5 min; a healthy minute resets that. `stop` ends the child and its own children.
- [ ] **Step 2: Run, see FAIL, implement, run again.** Expected: PASS.
- [ ] **Step 3: Commit** `feat: add the plugin protocol and host`

### Task 8: GitHub plugin

**Files:**
- Create: `src/plugins/github/{main,gh,overview,facts,profile,act,workspace,dependency-bots}.ts`
- Test: `tests/plugins/github/*.test.ts`, `tests/contract/forge.contract.ts`, `tests/fixtures/github/*.json`, `tests/fakes/gh` (an executable that replays fixtures and records its arguments)

**Interfaces:**
- Consumes: the `Forge` interface and `servePlugin`.
- Produces: a forge plugin; `forgeContract(start: () => PluginHandle)`, which any forge plugin must pass; marker format `<!-- babysit:<actionId> -->`.

- [ ] **Step 1: Record fixtures** from a public repo with `gh api`, then remove personal data. Include 130 PRs, more than 100 review threads, a fork, a bot review and an edited comment.
- [ ] **Step 2: Failing tests for reads.**
  - All 130 PRs come back. A failure on page 2 fails the read; nothing partial is returned as complete.
  - Reviews come from the REST endpoint in `merge-gate.md` § 3, threads from its § 1 query with paging, and health from `default-branch-health.md`, grouped by workflow ID and never queried with an empty SHA.
  - `canWrite` uses the collaborator permission call. An error means `false`.
  - `markerId` is set only when the comment's author is the viewer. **Review Focus 3:** another person's comment with a copied marker has `markerId: null`.
  - `lastPushAt` comes from the head commit's push or force-push event on the timeline, not the commit's own date, which a rebase or a wrong clock can falsify.
  - `dependencyUpdate` is non-null only for `dependabot[bot]` or `renovate[bot]`, by account ID, on a same-repo branch. A person named `dependabot-fan` is null.
  - `patchId` is `git patch-id --stable` of the PR diff, or `null` if the diff is too large.
- [ ] **Step 3: Failing tests for writes.**
  - `merge` always passes `--match-head-commit <sha>`. `now` adds neither `--auto` nor `--admin`; `admin` adds `--admin`; `when_allowed` adds `--auto`.
  - `reply` first looks for its own marker and posts nothing if it is there. Text goes through standard input, not the command line.
  - `dismiss_bot_review` refuses a review by a person. `rerun_failed` does nothing if the run's attempt number has already moved. A PR that is already merged reports `done: true`.
- [ ] **Step 4: Failing tests for the workspace** against real local git repositories with the fake `gh`, running `vendor/babysit-prs/references/pr-branch.sh` unchanged. `PR_WORKTREES` is `folder`. Exit 2 is `conflicts`; `STOP:` text becomes `detail`. If a worktree for this PR already exists under `folder`, it is ours: reuse it and do not call `start`. One elsewhere belongs to somebody else: `stopped`. A `.husky/pre-push` that writes a file does not run, because `GIT_CONFIG_COUNT/KEY/VALUE` set `core.hooksPath=/dev/null`. The owner's checkout, branches and stashes are unchanged by a full start, rebase, push and leave.
- [ ] **Step 5: Run, see FAIL, implement, run again.** Expected: PASS, including `forgeContract`.
- [ ] **Step 6: Commit** `feat: add the GitHub plugin`

### Task 9: The next action

This task covers everything that needs no agent, and leaves named places for Stage B.

**Files:**
- Create: `src/core/actions.ts`, `src/core/decide.ts`, `src/core/schedule.ts`, `src/core/work.ts`
- Test: `tests/core/decide.test.ts`, `tests/core/schedule.test.ts`

**Interfaces:**
- Consumes: Tasks 3 to 6.
- Produces:

```ts
type Action =
  | { type: 'none'; outcome: Outcome | null; waitsFor: string; retryAt: number | null }
  | { type: 'block'; why: string }
  | { type: 'forge'; action: ForgeAction }
  | { type: 'refresh' }                                       // start, rebase, push
  | { type: 'job'; job: JobRequest }                          // Task 16 fills JobRequest
  | { type: 'work'; step: 'verify' | 'review' | 'push' | 'answer' }
  | { type: 'ask'; question: NewQuestion }
  | { type: 'clean_up' }
type NewQuestion = Pick<Question, 'situation' | 'text' | 'proposal' | 'patchId' | 'headSha' | 'canBeAlways'>
interface DecideInput extends GateInput { history: PrHistory; paused: boolean; path: 'fast' | 'full' }
decide(i: DecideInput): { action: Action; reason: string }
actionId(repo: string, pr: number, a: Action, headSha: string): string    // same inputs, same ID
nextCheck(i: { moving: boolean; quietChecks: number; rate: { remaining; limit; resetsAt }; now: number }): number   // ms to wait
isMoving(prs: readonly PrSummary[], jobActive: boolean, lastChangeAt: number, now: number): boolean
interface Work { problem: string; job: JobKind; headSha: string; state: 'running' | 'returned' | 'verified' | 'reviewed' | 'pushed'; output: unknown }
```

Order inside `decide`, first match wins:

| # | When | Then |
|---|---|---|
| 1 | Not open | `clean_up` |
| 2 | Paused, or draft | `none` |
| 3 | Armed and a hold is open (not for an unreadable comment) | `disarm` |
| 4 | Not trusted | `none`, waits for that approval |
| 5 | People's comments are unread | `job` read_comments |
| 6 | Work was returned | the next `work` step |
| 7 | A question is open | `none`, waits for the owner |
| 8 | A hard call is active | its next step (Task 16) |
| 9 | Major dependency update, irreversible change, question from a person, or superseded PR | a hard call or `ask` (Task 16) |
| 10 | Behind its base, and one of the rebase reasons in "Decisions made in this plan" holds | `refresh` |
| 11 | Conflict, requested change, open bot thread, or failed check | `job` (Tasks 16 and 17) |
| 12 | Bot changes-requested and no unresolved thread | `dismiss_bot_review` |
| 13 | The gate has failures | `none` with the first failure that waits on a person, else the soonest `retryAt` |
| 14 | `merge = "never"` | `none`, outcome `merge-ready` |
| 15 | `merge = "auto"` and `reviewDecision` is `required` | `awake`: `none`, waits for an approval. `anytime`: `merge` `when_allowed` |
| 16 | A person armed it, and `awake` | `merge` `now` |
| 17 | Otherwise | `merge`: `now`, `admin`, or `when_allowed`; squash if allowed, else rebase, else merge |

- [ ] **Step 1: Write failing tests**, at least one per row, plus: an open hold still lets rows 10 to 12 run but never 14 to 17; a stranger's PR never yields `refresh`, `job` or `work`; the fast path never yields `refresh`; `no_checks_yet` an hour after the last push yields `block`.
- [ ] **Step 2: Property test.** `decide` never returns a merge when `mergeGate` returns a failure.
- [ ] **Step 3: Schedule tests.** Moving: 60 s. Quiet: 1, 2, 4, 8, 15, 15 minutes. Rate limit under 20%: doubled. Under 5%: wait until `resetsAt`. A change in the last 10 minutes counts as moving.
- [ ] **Step 4: Run, see FAIL, implement one small function per row, run again.** Until Stage B, rows 5, 8, 9 and 11 return `block` with "needs an agent". Expected: PASS.
- [ ] **Step 5: Commit** `feat: decide the next action for a PR`

### Task 10: Engine

**Files:**
- Create: `src/daemon/{engine,executor,scheduler,config-store}.ts`
- Test: `tests/daemon/engine.test.ts`, `tests/daemon/config-store.test.ts`, `tests/scenarios/crash.test.ts`, `tests/fakes/forge.ts` (an in-memory GitHub with PRs, checks, comments and merges)

**Interfaces:**
- Consumes: `decide`, `Journal`, `PluginHandle`, `resolveSettings`.
- Produces:

```ts
createEngine(d: { forge: Forge; journal: Journal; config: ConfigStore; clock: Clock; log: Log }): Engine
Engine: { start(): void; stop(): Promise<void>; checkNow(repo?: string): Promise<void>; status(): StatusView }
interface StatusView { repos: readonly { repo; mode: 'act' | 'watch-only'; paused: boolean; quietSince: number | null; problem: string | null
    working: number; needYou: number; prs: readonly { pr: number; title: string; line: string }[] }[]
  today: { merged: number; hardCalls: number; questions: number; usd: number; estimated: boolean } }
interface Clock { now(): number; sleep(ms: number, signal: AbortSignal): Promise<void> }
ConfigStore: { current(): { owner: OwnerConfig; rules; repos: readonly WatchedRepo[] }; onChange(f); saveRepos(r): void; addRule(r): void; problem(): string | null }
interface WatchedRepo { repo: string; path: string; mode: 'act' | 'watch-only'; paused: boolean }
```

- [ ] **Step 1: Write failing engine tests** with the fake forge and clock.
  - A green, settled PR with no people's comments is merged, and its timeline reads seen, decided, intended, done, each with a reason.
  - **The merge re-reads first.** A comment added between the first read and the merge stops it.
  - An unchanged repo makes one `overview` call per check and no `facts` call.
  - A PR waiting on time is looked at again at its `retryAt`, even though nothing on GitHub changed.
  - Two repos run at the same time; actions within one repo run one at a time.
  - A clock jump of over a minute (sleep) checks every repo at once.
  - While the forge is down, nothing merges and nothing crashes.
  - Review Focus 2: a clone path that no longer exists emits `repo.problem` once, other repos continue, and it recovers by itself when the path returns.
  - A red default branch emits `default_branch.red` once per commit.
- [ ] **Step 2: Config-store tests.** A bad edit keeps the last good config and emits `config.invalid` once. A valid edit applies without a restart. Files are written to a temporary file and renamed. `addRule` appends, so the owner's comments survive.
- [ ] **Step 3: Crash test.** For each journaled step of a run (refresh, reply, resolve, merge), throw right after it, build a new engine on the same journal and forge, and run on. The fake forge must show each effect exactly once.
- [ ] **Step 4: Run, see FAIL, implement, run again.** The executor calls `intend`, reads facts again, runs `decide` again, and acts only if the action ID is the same. Expected: PASS.
- [ ] **Step 5: Commit** `feat: add the engine`

### Task 11: Daemon, socket and first commands

**Files:**
- Create: `src/daemon/{socket,main}.ts`, `src/cli/{main,client,render,add,remove,status,why,pause}.ts`, `src/shared/{safe-text,paths}.ts`
- Test: `tests/daemon/socket.test.ts`, `tests/cli/*.test.ts`, `tests/shared/safe-text.test.ts`

**Interfaces:**
- Produces: `babysit daemon` (hidden), `add <path> [--watch-only]`, `remove <path>`, `status`, `why <repo>#<pr>`, `pause [repo]`, `resume [repo]`, each with `--json`. Socket methods with the same names, plus `subscribe`, which streams `JournalEvent`s. `safeText(s: string): string`.

- [ ] **Step 1: Socket tests.** The socket is mode `0600` in a `0700` folder. A second daemon exits 1 with `babysit is already running (pid N)`. A stale socket from a killed daemon is replaced. A subscriber gets every new event in order. A slow or dead subscriber does not hold up the engine.
- [ ] **Step 2: Command tests.** `status` prints exactly the spec's example for the matching state. `why` prints time, what, and reason per line. With no daemon, a command says `babysit is not running. Start it with: babysit install` and exits 1. `add` refuses a folder that is not a GitHub clone, and prints the spec's warning about other babysitting loops. `add` twice changes nothing. `why app#5` with two repos called `app` lists both.
- [ ] **Step 3: Review Focus 1.** A title containing `\u001b[2J`, `\u001b]0;x\u0007`, a newline and U+202E prints as visible text on one line. `--json` keeps the original, JSON-escaped.
- [ ] **Step 4: Run, see FAIL, implement, run again.** Watch-only here means that every forge action, and `push`, is journaled as `would.<type>` and the PR's pass ends until its signature changes. `clean_up` still removes its worktree. Expected: PASS.
- [ ] **Step 5: Try it on a real repo.** Create a private throwaway GitHub repo **after asking the owner**, open one small PR, run `babysit daemon` and `babysit add`, and confirm that it merges after the settling time and that `why` explains it. This is the tracer bullet: Stage A is done when it works.
- [ ] **Step 6: Commit** `feat: add the daemon, its socket and the first commands`

### Task 12: Notifications and the daily summary

**Files:**
- Create: `src/core/summary.ts`, `src/daemon/notices.ts`, `src/plugins/macos/main.ts`, `src/plugins/command/main.ts`
- Test: `tests/core/summary.test.ts`, `tests/daemon/notices.test.ts`, `tests/contract/notifier.contract.ts`

**Interfaces:**
- Produces: `summarize(events: readonly JournalEvent[], status: StatusView): { title: string; body: string } | null`; `summaryDue(now: number, at: string, lastSentDay: string | null, zone: string): boolean`; `localDay(now: number, zone: string): string`. Event names: `question.asked`, `limit.reached`, `program.problem`, `summary.ready`, `pr.merged`, `pr.blocked`, `pr.updated`, `hard_call.decided`, `default_branch.red`, `repo.problem`, `config.invalid`.

- [ ] **Step 1: Write failing tests.** Only the four kinds of notice in the spec reach a notifier by default; `config.invalid`, `repo.problem` and an expired login count as `program.problem`. Each is sent once per problem until it clears, `limit.reached` once per repo and day. The summary holds the seven things that the spec lists. An empty day gives `null` and sends nothing.
- [ ] **Step 2: Review Focus 5.** For `America/Los_Angeles`: awake at 09:00 sends; asleep from 08:00 to 13:00 sends once at 13:00; both clock-change days send once and count one spending day; a restart at 09:01 does not send again.
- [ ] **Step 3: Notifier tests.** The macOS plugin passes text to `osascript` as arguments (`on run argv`), so quotes in a title cannot become script. The command plugin runs an argument list without a shell, writes the event as JSON to standard input, kills it after 30 s, and gets only the events in `events = ["pr.merged"]`. A failing notifier never stops the engine.
- [ ] **Step 4: Run, see FAIL, implement, run again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: add notifications and the daily summary`

---

## Stage B: agents and hard calls

### Task 13: Checking what an agent returns

**Files:**
- Create: `src/core/weakening.ts`, `src/daemon/worktree-guard.ts`, `src/daemon/commit.ts`, `src/daemon/check-command.ts`
- Test: `tests/core/weakening.test.ts`, `tests/daemon/worktree-guard.test.ts`, `tests/daemon/commit.test.ts`, `tests/daemon/check-command.test.ts`

**Interfaces:**
- Produces:

```ts
findWeakening(diff: readonly { path: string; status: string; patch: string }[]): readonly { path; line; kind: string }[]
isTestOrCiFile(path: string): boolean
guardWorktree(path: string, expectedGitFile: string): void                 // throws WorktreeTampered
commitWork(worktree: string, commits: readonly { message: string; paths: readonly string[] }[]): Promise<readonly string[]>
runCheck(o: { command: string; cwd: string; sandbox: boolean; limitMs: number }): Promise<{ passed: boolean; tail: string }>
```

- [ ] **Step 1: Weakening tests.** Found: a deleted test file; fewer test cases in a file than before; added `.skip`, `xit(`, `@pytest.mark.skip`, `#[ignore]`, `XCTSkip`, `.disabled(`, `@Disabled`, `@Ignore`; a lower number on a line naming a threshold or coverage; added coverage exclusions (`istanbul ignore`, `c8 ignore`, `v8 ignore`, `pragma: no cover`, an `exclude` or `omit` entry in a coverage config); added `eslint-disable`, `swiftlint:disable`, `noqa`, `nolint`, `@ts-ignore`, `@ts-nocheck`; a lint rule set to `off`; in CI files a removed job, `continue-on-error: true`, `|| true` or `if: false`. Not found: a renamed test, a raised threshold, a new test. Deleting a test together with the code it tests is still found: the design makes every deletion a question.
- [ ] **Step 2: Guard tests.** The worktree's `.git` must still be a plain file with the content recorded at start. A replaced file, a folder or a symlink throws, and no git command runs there, because git would obey a planted `core.fsmonitor`.
- [ ] **Step 3: Commit tests.** Returned paths must be inside the worktree and must cover every changed file; otherwise the work is rejected with the list. Messages must be conventional commits. The owner's git identity is used. Hooks do not run. During a rebase or merge, staging and `--continue` replace a commit.
- [ ] **Step 4: Check-command tests.** It runs under `seatbeltProfile` with an environment of only `PATH HOME USER LANG TMPDIR SHELL TERM`. A command that reads a decoy credential fails. On timeout the whole process group ends. `sandbox = false` skips the profile but still strips the environment.
- [ ] **Step 5: Run, see FAIL, implement, run again.** Expected: PASS.
- [ ] **Step 6: Commit** `feat: check agent work before it is used`

### Task 14: Claude plugin

**Files:**
- Create: `src/plugins/claude/{main,command-line,result}.ts`
- Test: `tests/plugins/claude/*.test.ts`, `tests/contract/agent.contract.ts`, `tests/fakes/claude` (executable)

**Interfaces:**
- Consumes: `Agent`, `AgentRun`, `servePlugin`, `CREDENTIAL_PATHS` passed in as `denyRead`.
- Produces: an agent plugin; `agentContract(start)`, which every agent plugin must pass; default models `cheap: haiku`, `mid: sonnet`, `strong: opus`.

- [ ] **Step 1: Write the contract.** It returns output that matches the schema. `usd` or `tokens` is present. Budget, time, login and crash failures give the matching `why`. Cancelling ends the child process. The child's environment has no `GH_TOKEN`, `GITHUB_TOKEN`, `AWS_*` or `*_SECRET`. Extra text on stdout does not become output.
- [ ] **Step 2: Command-line tests.** `buildClaudeArgs(run: AgentRun): readonly string[]`. The prompt goes through standard input.

  - Always: `-p --output-format json --json-schema <schema> --model <model> --max-budget-usd <limitUsd> --no-session-persistence --strict-mcp-config --setting-sources "" --settings <json>`. Never `--bare`, which cannot use a subscription login, and never `bypassPermissions`.
  - `writable: false` gives `--tools "Read,Grep,Glob"`, so there is no shell. `writable: true` adds `Bash,Edit,Write` with `--permission-mode acceptEdits` and an allow rule for `Bash`.
  - The settings JSON holds `disableAllHooks: true`, `permissions.deny` with a `Read(...)` rule for each `denyRead` path, and `sandbox`: `enabled: true`, `failIfUnavailable: true`, `allowUnsandboxedCommands: false`, `filesystem.denyRead`, `filesystem.allowWrite` = `extraWritable`, and the network setting that Task 2 proved. `run.sandbox: false` sets only `sandbox.enabled: false`.
  - Result: read `structured_output`, `total_cost_usd` and `is_error`. `subtype` stays `"success"` on API errors, so never rely on it alone. A missing `structured_output` is `bad_output`. Take the budget-exceeded output from Task 2's recording.

- [ ] **Step 3: Run, see FAIL, implement, run again.** Expected: PASS.
- [ ] **Step 4: Rerun Task 2's experiment through the plugin.** Expected: the same table. Update the document.
- [ ] **Step 5: Commit** `feat: add the Claude plugin`

### Task 15: Codex plugin

**Files:**
- Create: `src/plugins/codex/{main,command-line,result}.ts`
- Test: `tests/plugins/codex/*.test.ts`, `tests/fakes/codex` (executable)

**Interfaces:**
- Consumes: `agentContract`, `seatbeltProfile` is *not* used here: Codex applies its own sandbox.
- Produces: an agent plugin that passes `agentContract`. It reports `tokens` and `usd: null`. It passes `-m` only when the owner configured a model.

- [ ] **Step 1: Command-line tests.** `codex exec --json --ephemeral --ignore-user-config --output-schema <file> -o <file> -C <cwd> --sandbox read-only|workspace-write`, with the network setting and read limits exactly as proved in Task 2. `sandbox: false` uses `danger-full-access`. The prompt goes through standard input.
- [ ] **Step 2: Result tests.** The answer is read from the `-o` file, token use from the JSON event stream. Codex has no spending flag, so the plugin enforces only `limitMs`; the core counts the cost (Task 17).
- [ ] **Step 3: Run, see FAIL, implement, run again.** Expected: PASS, including the contract and a rerun of the experiment.
- [ ] **Step 4: Commit** `feat: add the Codex plugin`

### Task 16: Hard calls, questions and rules

**Files:**
- Create: `src/core/hard-calls.ts`, `src/core/questions.ts`
- Modify: `src/core/decide.ts` (rows 7 to 9)
- Test: `tests/core/hard-calls.test.ts`, `tests/core/questions.test.ts`

**Interfaces:**
- Produces:

```ts
type JobKind = 'read_comments' | 'diagnose_ci' | 'change' | 'refactor' | 'decide' | 'check_decision' | 'review_change' | 'assess_irreversible'
interface JobRequest { kind: JobKind; problem: string; tier: 'cheap' | 'mid' | 'strong'; input: unknown; vendor: 'any' | 'other' }
interface HardCall { id; situation: Situation; problem: string; facts: string; rounds: readonly Round[]; state: 'open' | 'applied' | 'asked' | 'blocked' | 'closed' }
interface Round { choice: string; reason: string; alternatives: readonly string[]; confidence: 'low' | 'medium' | 'high'; cannotFix: boolean
  verdict: { agrees: boolean; reason: string } | null }
nextHardCallStep(c: HardCall, mode: Mode, retries: number):
  { do: 'decide'; objection: string | null } | { do: 'check' } | { do: 'apply'; round: Round } | { do: 'prepare_and_ask'; round: Round; why: string } | { do: 'block'; why: string }
interface Question { id: string; situation: Situation | StopItem | 'weakened_check'; text; proposal: string | null; patchId: string | null; headSha: string
  canBeAlways: boolean; state: 'open' | 'answered' | 'closed'; answer: Answer | null }
interface Answer { choice: 'approve' | 'reject' | 'instead'; text: string | null; scope: 'once' | 'always' }
stillApplies(q: Question, f: PrFacts): boolean
ruleFrom(q: Question, a: Answer, repo: string, day: string): StandingRule | { refused: string }
```

- [ ] **Step 1: Hard-call tests.**
  - `decide`: decide, then apply.
  - `second-opinion`: decide, check, apply when it agrees. On disagreement decide again with the objection. After 2 retries (three rounds) `prepare_and_ask`, whose `why` holds both views.
  - `ask-me`: decide, then `prepare_and_ask`. For a situation that needs code, the change is made and kept unpushed in the worktree, and approving pushes it.
  - `cannotFix` that survives the mode's checks gives `block`.
  - The input of `check_decision` has the facts and the choice and lacks the first agent's reason.
  - A decision grants one more round of two attempts. After that, `block`. A new commit by a person resets the attempts and closes the call.
- [ ] **Step 2: Question tests.**
  - *Once* applies while `patchId` is unchanged. If `patchId` is null, `headSha` is compared. A rebase alone does not ask again.
  - *Always* on a situation writes a rule: a mode, plus the owner's sentence as guidance.
  - *Always* on a `StopItem` or `weakened_check` is refused; for a `StopItem` the text names the setting, for example `[always_stop] irreversible_change = false`.
  - A question closes itself when the PR closes or its problem is gone. A PR never has two open questions.
- [ ] **Step 3: `decide` tests** for rows 7 to 9:
  - A major dependency update becomes a hard call under `minor`, not under `all`. Under `approve` it waits for an approval of the current commit.
  - An irreversible change asks unless turned off or already allowed for this patch. A risky place with no pattern match gives `assess_irreversible` once per `patchId`.
  - A person's question gets a proposed answer; when it is approved or the mode allows, it is posted as a reply and its ID joins `settledByProgram`.
  - A PR is superseded when a newer open or merged PR by an author with write access names it as replaced in its title or body (`supersededBy`). Approval closes it with a comment.
- [ ] **Step 4: Run, see FAIL, implement, run again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: add hard calls, questions and standing rules`

### Task 17: Running jobs

**Files:**
- Create: `src/daemon/jobs.ts`, `src/daemon/prompts/{common,read-comments,diagnose-ci,change,refactor,decide-call,check-decision,review-change,assess-irreversible}.ts`, `src/daemon/job-schemas.ts`, `src/core/spending.ts`
- Modify: `src/core/decide.ts` (rows 5, 6 and 11), `src/daemon/executor.ts`
- Test: `tests/daemon/jobs.test.ts`, `tests/daemon/prompts.test.ts`, `tests/core/spending.test.ts`, `tests/scenarios/{comments,ci,conflicts,hard-calls,spending}.test.ts`, `tests/fakes/agent.ts` (returns scripted answers per job kind)

**Interfaces:**
- Produces: `JOB_SCHEMAS: Record<JobKind, ZodType>` with these outputs:

| Job | Tier | Output |
|---|---|---|
| `read_comments` | cheap | `readings: Reading[]`, one for each comment asked about |
| `diagnose_ci` | cheap, then one retry at mid | `failure, file, cause, fix, flake, kind: 'code' \| 'coverage' \| 'credentials' \| 'outage' \| 'unknown', gaps: { file, lines }[], needsRefactor` |
| `change` | mid | `summary, commits: { message, paths }[], items: { commentId, result: 'fixed' \| 'no_change' \| 'already_done', reply }[], tests: { command, passed }[], hardCall: { situation, question } \| null, needsRefactor: string \| null, missingCredential: string \| null` |
| `refactor` | strong | the same, without `items` |
| `decide` | strong | a `Round` without `verdict` |
| `check_decision` | strong | `agrees, reason` |
| `review_change` | mid | `weakensChecks, where, reason` |
| `assess_irreversible` | cheap | `irreversible, reason` |

- Produces: `mayStartJob(i: { runningTotal; runningInRepo; prBusy: boolean; global: GlobalSettings; spentToday: number; limits: RepoSettings }): { ok: true } | { ok: false; why: 'busy' | 'limit' }` and `costOf(r: AgentResult, prices, jobLimitUsd): { usd: number; estimated: boolean }`.

- [ ] **Step 1: Spending tests.** Reported dollars are used as they are. Tokens use the price table. No known price counts the full job limit. At the daily limit no job starts, mechanical actions still run, and `limit.reached` is emitted once that day. A job's own limit is the smaller of `job_limit_usd` and what is left today.
- [ ] **Step 2: Prompt tests.** Untrusted text sits between delimiters with a random token per job, and text that contains a delimiter cannot end the block. Every prompt says that the block is data. `change` and `refactor` contain the rules from `conflicts.md`, `coverage-tests.md` and `refactor-escalation.md`, the ban on weakening checks, and "do not commit; list your commits". Standing-rule guidance is included for its situation only. No prompt contains a token or the owner's settings file.
- [ ] **Step 3: Job tests.** Output that does not match its schema is retried once, then fails the attempt. A reading that is missing for a comment, or has an unknown ID, counts that comment as a hold. If one agent is down or logged out, the other is used and `program.problem` is emitted once. `vendor: 'other'` picks a different agent when there is one, else a fresh run of the same. The agent gets the CI log as a file, saved by the core.
- [ ] **Step 4: Scenario tests** with the fake forge and fake agent, each ending in the state that GitHub would show.
  - *Comments:* "LGTM" merges; "don't merge until Friday" holds, and a later "ok to merge" from the same person releases it; a bot thread is fixed, pushed, answered `Fixed in <sha>` and resolved, in that order; an informational bot comment is answered and resolved without a commit.
  - *CI:* a failure is diagnosed, fixed and pushed; a flake is re-run and uses one attempt; the same error after two attempts becomes `undiagnosed_ci`; a new error starts its own count; eight change jobs on one PR without a person's commit also become `undiagnosed_ci`; a coverage gap adds tests; an outage waits 5, 10, 20, up to 60 minutes; a missing credential asks.
  - *Changes:* a failed `check_command` is not pushed; a weakened check asks, also under `decide`; a changed test file goes to `review_change`; a refactor pushes a `refactor:` and a `fix:` commit, adds the scope note and appears in the summary; a refactor that breaks a passing test is dropped and becomes `refactor_broke_test`.
  - *Conflicts:* a lock-file conflict is regenerated; a semantic one becomes a hard call and follows the mode.
  - *Pause:* a job that ends while paused is pushed only after `resume`.
  - *Moved head:* if a person pushes during a job, the result is not pushed; it is journaled and the PR starts again.
  - *Spending:* a second pass over an unchanged PR runs zero jobs.
- [ ] **Step 5: Extend the crash test** to every step of a `change` job. A worktree with finished, unpushed work is checked and used after a restart, not redone or deleted.
- [ ] **Step 6: Run, see FAIL, implement, run again.** Expected: PASS.
- [ ] **Step 7: Commit** `feat: run agent jobs`

---

## Stage C: ready to leave alone

### Task 18: Questions, service and doctor commands

**Files:**
- Create: `src/cli/{questions,answer,install,uninstall,doctor}.ts`, `src/service/launchd.ts`, `src/daemon/doctor.ts`
- Test: `tests/cli/{questions,doctor}.test.ts`, `tests/service/launchd.test.ts`

**Interfaces:**
- Produces: `questions`; `answer <id> [--approve | --reject | --instead <text>] [--always]`, which asks for what is missing when run in a terminal; `install`, `uninstall`, `doctor`. `plist(o: { node: string; script: string; path: string; logDir: string }): string`, label `dev.babysit.daemon`.

- [ ] **Step 1: Question tests.** Each question shows the repo, PR, link, what is asked, the proposal and, for prepared code, the diff's file list and worktree path. `--approve` alone is enough to answer. An answer to a closed question says why it closed.
- [ ] **Step 2: Service tests.** The plist has `RunAtLoad`, `KeepAlive` on failure only, absolute paths to Node and the script, and a `PATH` on which `gh`, `git`, `claude` and `codex` were found at install time. It contains no secret. `install` twice updates it. `uninstall` keeps config and history and says where they are.
- [ ] **Step 3: Doctor tests.** One line per check, with a fix for each failure: Node version, `git`, `gh` login, each agent's login, plugin versions, config, repo-file values that were ignored, each clone's path, the service, the last check per repo, and the Task 2 result for each agent's sandbox. It exits 1 if anything fails. `add` prints the sandbox limits too.
- [ ] **Step 4: Logs.** JSON lines, redacted, rotated at 10 MB, five files kept.
- [ ] **Step 5: Run, see FAIL, implement, run again.** Expected: PASS. Then install on this Mac **after asking the owner**, log out and in, and confirm that `babysit status` answers.
- [ ] **Step 6: Commit** `feat: add question, service and doctor commands`

### Task 19: Documentation and the watch-only trial

**Files:**
- Create: `README.md`, `docs/settings.md`, `docs/plugins.md`, `docs/trial.md`
- Test: `tests/docs.test.ts`, `tests/scenarios/watch-only.test.ts`

- [ ] **Step 1: Watch-only scenario.** With agents on, one PR needing a CI fix ends at `would.push` with its commits kept in the worktree. No forge write happens at all. The worktree goes when the PR changes or closes. `status` shows `watch-only`.
- [ ] **Step 2: Docs tests.** Every key in the settings schema appears in `docs/settings.md` with its default, and every TOML block in the docs parses.
- [ ] **Step 3: Write the docs.** README: what it does, install, first repo, what it will never do, how to stop it. `docs/plugins.md` says that plugins are trusted code and that the protocol may change until release 4.
- [ ] **Step 4: Run** `pnpm test && pnpm coverage && pnpm typecheck && pnpm build`. Expected: PASS, thresholds met.
- [ ] **Step 5: Commit** `docs: add user documentation`
- [ ] **Step 6: Start the trial with the owner.** They choose two repos and stop any other babysitting loop there. Run `--watch-only` first; compare each `would.*` with what the owner would have done and record it in `docs/trial.md`. Then switch to acting for two weeks. Done means: no merge that the owner would have stopped, at most one question per repo per day on average, and no agent spending on days when nothing changed.
