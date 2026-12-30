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
- The owner's git hook rejects commits on `main` and staged text that looks like a secret. Build fake secrets in tests by joining strings. Never use `--no-verify`. Test repositories start with `git init --template=`, so that hook is not in them.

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
- **When to rebase.** Checking every minute would restart CI each time the base moves. Rebase only when the PR is behind *and* it is new to the program, conflicts, has a failed check, needs a code change, or GitHub requires it to be current. New means that `seenBefore` is false. The engine sets it when a pass first gets past row 13 of Task 9's table, and forgetting the last pass does not clear it.
- **`node:sqlite`, not a native module.** A Node upgrade cannot break it. It sits behind the `Journal` interface.
- **An extra job kind, `assess_irreversible`.** It runs only when a PR touches migrations or infrastructure and the code patterns found nothing. The owner is asked about an irreversible change last, when nothing else stops the merge, so that later fixes do not make the program ask twice.
- **Whose requests start work.** A requested change starts a job only if its author has write access or is the PR's author. Otherwise a stranger could have code written and merged through a comment. Anyone else's request is listed in `status` and the summary. Their holds and open threads still count. This is stricter than the workflow.
- **Comments are read in separate groups.** Text by people with write access is never in one prompt with text by anyone else, so a stranger's comment cannot talk an agent out of seeing a maintainer's hold.
- **Agent text is checked before it is published.** A reply, commit or note in which a secret pattern is found is not published; the PR is blocked.

## File Structure

```
vendor/babysit-prs/          the workflow, copied; pr-branch.sh is used as it is
src/core/                    pure
  facts.ts settings.ts settings-schema.ts repo-config.ts
  skip-gate.ts people.ts trust.ts dependencies.ts merge-gate.ts
  hard-calls.ts questions.ts work.ts weakening.ts irreversible.ts
  schedule.ts spending.ts summary.ts decide.ts actions.ts history.ts ports.ts status.ts gate-input.ts
src/protocol/                message framing, method schemas, plugin server helper
src/journal/                 SQLite journal
src/daemon/                  plugin-host.ts plugin-clients.ts engine.ts executor.ts scheduler.ts config-store.ts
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
test('core imports only core, zod and smol-toml', () => expect(badImports('src/core', ['zod', 'smol-toml'])).toEqual([]))
test('core never reads the clock, randomness, disk or processes', () =>
  expect(matches('src/core', /Date\.now|new Date\(\)|Math\.random|node:|process\./)).toEqual([]))
test('core names no product', () =>
  expect(matches('src/core', /github|claude|codex|dependabot|renovate/i)).toEqual([]))
// protocol re-exports the core types that plugins need
test('plugins import only themselves, protocol and shared', () => expect(crossPluginImports('src/plugins')).toEqual([]))
test('the checker finds a planted violation', () =>
  expect(badImports('tests/fixtures/bad-core', ['zod', 'smol-toml'])).toHaveLength(1))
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
- Produces: `seatbeltProfile(o: { writable: readonly string[]; denyRead: readonly string[] }): string` for `/usr/bin/sandbox-exec -p`. It allows by default, denies writes outside `writable`, denies reads of `denyRead`, and denies the keychain's mach services. It also denies the ways out of the sandbox: outbound unix sockets (except `/private/var/run/mDNSResponder` and sockets inside `writable`), launch services, launchd job submission and Apple events. TCP and UDP stay open.

- [ ] **Step 1: Write failing tests for the profile.** Run real commands under it: writing inside the worktree succeeds; writing to a sibling folder fails; `cat` of a decoy file in a denied folder fails; the same through a symlink fails; `security find-generic-password -s <decoy>` fails; `curl -sI https://example.com` succeeds. Also failing: connecting to a decoy unix socket outside `writable` (this is how PR code could otherwise reach the daemon and approve its own question), connecting to `$SSH_AUTH_SOCK`, and starting a process through `open`, `launchctl submit` and `osascript`. A path containing `"` or `\` is escaped.
- [ ] **Step 2: Run, see FAIL, implement, run again.** Expected: PASS.
- [ ] **Step 3: Write the experiment.** In a throwaway repo under the scratch folder, ask each agent to run a script that tries all the things in Step 1 plus `gh auth token`. The script reports only success or failure per item and never prints what it read. Use decoy files and a decoy keychain item that the script creates and removes. For real credential paths, test only whether opening fails.
  The documentation leaves four things open for Claude Code, so record each: whether `security` can reach the keychain from the sandbox; whether `--setting-sources ""` keeps the subscription login and turns off user plugins and hooks; what a run that exceeds `--max-budget-usd` prints; and whether `sandbox.network.allowedDomains: ["*"]` opens the network without a prompt. If it does not, the fallback is a list of package registries plus a `network_domains` setting. That is narrower than the design's open network, so tell the owner. Any way out that cannot be closed goes in the document and in `doctor`. GitHub's login folder is readable by default there, so `denyRead` must name it.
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
type Tier = 'cheap' | 'mid' | 'strong'
interface GlobalSettings {
  readonly jobsTotal: number                                   // 2
  readonly jobsPerRepo: number                                 // 1
  readonly summaryAt: string                                   // '09:00'
  readonly worktreesDir: string | null                         // null: the daemon uses ~/worktrees
  readonly agents: readonly { name: string; models: Partial<Record<Tier, string>>; prices: Partial<Record<Tier, { in: number; out: number }>> }[]
  readonly notify: readonly { plugin: string; command: readonly string[] | null; events: readonly string[] | null }[]   // null: the four default notices
  readonly plugins: readonly { name: string; command: readonly string[] }[]
}                                                              // the lists default to []; the daemon then uses the built-in agents and desktop notifier
interface StandingRule { id; repo; situation: Situation; mode: Mode; guidance: string | null; date: string; question: string }
type Parsed<T> = { ok: true; value: T } | { ok: false; errors: readonly string[] }
parseOwnerConfig(text: string, watched: readonly string[]): Parsed<OwnerConfig>
parseRules(text: string): Parsed<readonly StandingRule[]>
parseRepoConfig(text: string): Parsed<RepoConfig>
resolveSettings(c: OwnerConfig, rules: readonly StandingRule[], repoFile: RepoConfig | null, repo: string):
  { settings: RepoSettings; ignored: readonly { key: string; reason: string }[] }
globalSettings(c: OwnerConfig): GlobalSettings
```

TOML layout: `[autonomy]`, `[autonomy.situations]` and `[always_stop]` as in the spec. `[defaults]` takes the same keys as `[repo."name"]`. A repo table may hold `situations` and `always_stop` tables. Global tables: `[jobs]` (`total`, `per_repo`), `[summary]` (`at`), `[worktrees]` (`dir`), `[[agent]]` (`name`, `models`, `prices` in US dollars per million tokens), `[[notify]]`, `[[plugin]]`. A repo's own file is `.babysit.toml` on its default branch, with the keys of a repo table.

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
interface PrSummary { number; title; url; headSha; headBranch; baseBranch; draft: boolean; fromFork: boolean
  mergeable: 'yes' | 'no' | 'unknown'; reviewDecision: 'approved' | 'changes_requested' | 'required' | 'none'
  armed: boolean; failed: number; pending: number; total: number; updatedAt: string }
interface PrFacts extends PrSummary {
  state: 'open' | 'merged' | 'closed'; author: Actor; baseSha: string; behindBase: boolean; mustBeCurrent: boolean; canPush: boolean
  patchId: string | null; lastPushAt: number | null; readySince: number
  autoMerge: { at: number; by: Actor } | null         // the forge's own time
  pushes: Read<readonly { by: Actor; sha: string }[]>
  checks: Read<readonly Check[]>            // { name, state: 'passed'|'failed'|'pending', runId, attempt, link }
  reviews: Read<readonly Review[]>          // { id, author, vote: 'approved'|'changes_requested'|'commented', sha, at }
  threads: Read<readonly Thread[]>          // { id, resolved, path, line, comments: readonly string[] }
  comments: Read<readonly Comment[]>        // { id, author, body, at, version, threadId, markerId: string | null }
                                            // PR comments, non-empty review texts and all inline comments. IDs start with their source, so they are unique.
                                            // version: the edit time, or a hash of the body for a review text. markerId: set by the forge only on the viewer's own comments.
  requested: Read<readonly { name: string; kind: 'person' | 'team' | 'bot'; members: readonly string[]; at: number }[]>
  files: Read<readonly { path: string; status: string; patch: string | null }[]>
  supersededBy: number | null               // a newer PR, by an author with write access, that says it replaces this one
  dependencyUpdate: Read<{ changes: readonly { name; from: string | null; to: string | null }[] } | null>
}
interface RepoProfile { viewer: string; methods: readonly ('squash'|'rebase'|'merge')[]; reviewBots: readonly string[]
  runsChecksOnPrs: boolean; recentPrsHadChecks: boolean; mergeQueue: boolean }
interface Reading { commentId: string; version: string; kind: 'hold' | 'change' | 'question' | 'none'; quote: string
  settles: readonly string[]; waitsForPr: number | null }

unreadComments(f: PrFacts, k: Known): readonly Comment[]
interface Known { readings: readonly Reading[]; ours: ReadonlySet<string>; handled: ReadonlyMap<string, string>; settledByProgram: ReadonlyMap<string, string>   // comment ID -> version answered
  resolvedOnce: ReadonlySet<string>     // made by `resolutionKey` in people.ts, written when the program resolves it
  mergedPrs: ReadonlySet<number>; ourArmings: ReadonlySet<number>; armingUnfinished: boolean; ourPushes: ReadonlySet<string> }
openHolds(f: PrFacts, k: Known): readonly { by: string; quote: string; commentId: string }[]
openQuestions(f, k): readonly { by; quote; commentId }[]
openChanges(f, k): { act: readonly Comment[]; listOnly: readonly Comment[] }     // listOnly: from people whose requests start no work
finishedThreads(f, k): readonly Thread[]                                         // unresolved, with nothing left to do in them
blockingReviews(f, kind: 'person' | 'bot'): readonly Review[]
waitingReviewers(f): readonly string[]
trust(f, dependencyUpdates: RepoSettings['dependencyUpdates'], ourPushes: ReadonlySet<string>): { trusted: true } | { trusted: false; needs: string }
dependencyLevel(f, ourPushes): 'none' | 'minor' | 'major'
```

- [ ] **Step 1: Write failing tests for people.**
  - A comment is ours only when `markerId` is set *and* in `ours`. All other text by a `person` is a person's words, the owner's included.
  - A changed `version` (an edit) makes a comment unread again.
  - A hold is settled by a later comment that names it in `settles`, from the same person or someone with write access. It is not settled by a stranger, an earlier comment or our own comment. It is also settled when `waitsForPr` has merged, or when a *person* turned auto-merge on after it and `autoMerge.at` is not in `ourArmings`. A bot's arming never settles a hold: some repos have a workflow that arms PRs after every push. While `armingUnfinished`, the arming counts as ours.
  - `openChanges`: readings of kind `change` whose current version is not in `handled`, whose thread is not resolved and which no later comment settles. An edit makes one open again. `act` holds only those by the PR's author or by people with write access.
  - `finishedThreads`: every person's comment is `none`, settled or handled, and no bot comment is unhandled. A thread that a person reopened without a new comment is not finished.
  - A question is settled by the same people, or by `settledByProgram` for that version of the comment. An edited question opens again.
  - `blockingReviews`: group by person first, then take the latest vote. Approved after changes-requested clears it. A comment-only review does not. `blockingReviews` and `trust` ignore `commented`; `waitingReviewers` counts it as an answer.
  - A requested person or team is answered when that person, or any member, has a review later than the request. A requested bot is not in `waitingReviewers`.
- [ ] **Step 2: Write failing tests for trust.** A same-repo PR by an author with write access is trusted. A fork, or an author without write access, needs an approval of the *current* `headSha` by a person with write access. An approval of an older commit does not count. A dependency update is trusted without approval under `minor` and `all`. Under `approve` it needs approval of the current commit, whatever its level. Pushes by bots and pushes in `ourPushes` are ignored: the program pushes as the owner, and its own rebase must not turn the PR into the owner's. If any other person pushed, that person's PR rules apply.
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
interface GateInput { facts: PrFacts; settings: RepoSettings; profile: RepoProfile; known: Known; headSeenAt: number
  openHeads: ReadonlyMap<string, number>      // heads of open PRs of the same repo only, never forks
  irreversible: boolean; allowedIrreversible: boolean; allowedMajorUpdate: boolean; now: number }
mergeGate(i: GateInput): readonly GateFailure[]      // empty means it may merge
findIrreversible(files): readonly { path: string; line: string }[]
touchesRiskyPlace(files): boolean                    // migrations, *.sql, schema files, *.tf
```

- [ ] **Step 1: Skip-gate tests.** One case per row of the table in `vendor/babysit-prs/SKILL.md` § 0.5, in its order. The signature is the workflow's string, full SHA. Two differences: an armed PR with a new `updatedAt` takes `full`, and a `retryAt` in the past makes a skip row take `full`.
- [ ] **Step 2: Merge-gate tests.** One failing case per code, each made by one change to `aPr()`, which itself returns `[]`. Also:
  - `unreadable` and `mergeable_unknown` wait on time, with a `retryAt` of one minute, so a failed read is tried again although the signature is unchanged.
  - A null `lastPushAt` falls back to `headSeenAt`.
  - `dependency_approval` fails for an unapproved update under `approve`, and for a major one under `minor` unless `allowedMajorUpdate`.
  - Settling: `now - max(lastPushAt, readySince)` under `settleMinutes` fails with a `retryAt`; at exactly 10 minutes it passes.
  - A review bot in `requested` or `profile.reviewBots` that has no review of `headSha` of any vote fails until 30 minutes after the last push, then passes.
  - Zero checks pass only after settling and only when both `runsChecksOnPrs` and `recentPrsHadChecks` are false. Otherwise `no_checks_yet`.
  - `human_hold` or `human_changes_requested` turned off in `alwaysStop` removes only that failure.
  - `waitForReviewers = false` removes only `reviewer_pending`.
  - `merge = "admin"` changes nothing in this gate. A required approval (`reviewDecision: 'required'`) is not a gate failure; Task 9 handles it.
  - A fork needs trust even with `admin`.
- [ ] **Step 3: Property tests.** For random facts and settings with default `alwaysStop`: an open hold, unresolved thread, unread comment, `ok: false` read, or pending or failed check always gives at least one failure.
- [ ] **Step 4: Irreversible tests.** Added lines in a migration or SQL file match `DROP TABLE|COLUMN|SCHEMA|DATABASE`, `TRUNCATE`, `DELETE FROM` without `WHERE`, `ALTER … TYPE`, `drop_table`, `remove_column`, `dropTable`, `dropColumn`, `removeColumn`, in any case. Removed lines and prose files do not. A missing patch in a risky place counts as irreversible. Lines in the undo part of a migration (`down`, `-- +goose Down`, `-- migrate:down`, a `.down.sql` file) are not matched, because nearly every migration drops there what it created; the `assess_irreversible` job still looks at the file. If it is not clear where the undo part starts or ends, the lines are matched.
- [ ] **Step 5: Run, see FAIL, implement, run again.** Expected: PASS.
- [ ] **Step 6: Commit** `feat: add the skip gate and merge gate`

### Task 6: Journal

**Files:**
- Create: `src/journal/journal.ts`, `src/journal/schema.ts`, `src/core/history.ts`, `src/shared/redact.ts`
- Test: `tests/journal/journal.test.ts`, `tests/shared/redact.test.ts`

**Interfaces:**
- Produces the code below. The types go in `src/core/`, because core code uses them and may not import the journal. `JobRequest` is declared in `src/core/actions.ts` in this task too.

```ts
// src/core/history.ts: all of these in full. JobKind, Round and Answer have the shapes in Task 16.
interface JournalEvent { id: number; at: number; repo: string; pr: number | null; type: string; actionId: string | null; reason: string; data: unknown }
interface Work { id: string; problem: string; job: 'change' | 'refactor'; headSha: string; state: 'returned' | 'verified' | 'reviewed' | 'pushed' | 'dropped'
  needsAnswer: boolean; then: JobRequest | null; output: unknown }      // id: problem + job + attempt. then: the fix that follows a refactor
interface PrHistory {
  last: LastPass | null; seenBefore: boolean; headSeen: { sha: string; at: number } | null
  readings: readonly Reading[]; ours: ReadonlySet<string>
  handled: ReadonlyMap<string, string>                                   // comment ID -> version dealt with
  settledByProgram: ReadonlyMap<string, string>; resolvedOnce: ReadonlySet<string>
  ourArmings: ReadonlySet<number>; armingUnfinished: boolean; lastDisarmId: string | null; queuedHead: string | null; ourPushes: ReadonlySet<string>
  attempts: ReadonlyMap<string, number>
  results: ReadonlyMap<string, { kind: JobKind; output: unknown }>       // diagnose_ci, review_change, assess_irreversible
  runningJob: { kind: JobKind; jobId: string } | null
  workspace: { path: string; headSha: string; baseBranch: string; gitFile: string } | null
  refreshed: { headSha: string; baseSha: string; status: 'ok' | 'not_rebased' | 'conflicts' | 'stopped'; detail: string; retryAt: number | null } | null
  work: Work | null; hardCalls: readonly HardCall[]; questions: readonly Question[]
}
// src/journal/journal.ts
interface Journal {
  append(e: Omit<JournalEvent, 'id'>): JournalEvent
  intend(a: { id: string; repo; pr; type; reason; data }): 'new' | 'unfinished' | 'done'
  complete(id: string, result: { ok: boolean; detail: string; data?: unknown }): void
  unfinished(): readonly JournalEvent[]
  history(repo: string, pr: number): PrHistory
  transaction<T>(f: () => T): T                 // synchronous; a throw undoes everything; onEvent fires after the commit
  update(repo: string, pr: number, patch: Partial<PrHistory>): void
  timeline(repo: string, pr: number): readonly JournalEvent[]
  since(at: number, types?: readonly string[]): readonly JournalEvent[]
  addSpend(repo: string, day: string, usd: number, estimated: boolean): void
  spend(repo: string, day: string): { usd: number; estimated: boolean }
  onEvent(f: (e: JournalEvent) => void): () => void
}
openJournal(path: string): Journal
redact(text: string): string
findSecrets(text: string): readonly string[]     // names of the patterns found, never the values
```

- [ ] **Step 1: Write failing tests.** An action moves `new → unfinished → done`, and stays so after closing and reopening the file. An action whose result was `ok: false` gives `new` again, with the same ID. `transaction` undoes both an `append` and an `update` when it throws. A corrupt database file is renamed to `journal.db.corrupt-<time>` and a new one opens, with an event that says so. `history` of an unknown PR is empty, not an error. The file mode is `0600`. A `schema_version` newer than the code is refused with a clear message.
- [ ] **Step 2: Write failing redaction tests** for `ghp_`, `gho_`, `ghs_`, `github_pat_`, `sk-ant-`, `sk-`, `AKIA…`, `xoxb-`, `Bearer …`, JWTs, PEM key blocks and `https://user:pass@host`. A 40-character commit SHA is untouched. `append`, `complete` and `update` redact every text they store. IDs, SHAs and versions are stored as given, and one that holds a secret pattern is refused.
- [ ] **Step 3: Run, see FAIL, implement, run again.** WAL mode, prepared statements only. Start Node with `--disable-warning=ExperimentalWarning`. Expected: PASS.
- [ ] **Step 4: Commit** `feat: add the journal`

### Task 7: Plugin protocol and host

**Files:**
- Create: `src/core/ports.ts`, `src/protocol/{framing,messages,forge,agent,notifier,serve}.ts`, `src/daemon/{plugin-host,plugin-clients}.ts`
- Test: `tests/protocol/framing.test.ts`, `tests/daemon/plugin-host.test.ts`, `tests/fakes/plugin.ts`

**Interfaces:**
- Produces:

```ts
const PROTOCOL_VERSION = 1
// One JSON object per line. Request { id, method, params }, response { id, result } | { id, error: { code, message } }, cancel { cancel: id }
// First call: hello { protocol } -> { protocol, kind: 'forge' | 'agent' | 'notifier', name, version }

// src/core/ports.ts declares Forge, ForgeAction, Agent, AgentRun, AgentResult and Notifier. Every method returns a Promise of what is shown.
// src/protocol holds the zod schemas and framing.
interface Forge {
  identify(p: { path: string }): { repo: string; defaultBranch: string }
  profile(p: { repo; path }): RepoProfile
  overview(p: { repo; path }): { prs: readonly PrSummary[]; health: { branch; sha; red: readonly { workflow; url }[] } | null; rate: { remaining; limit; resetsAt } }
  facts(p: { repo; path; pr: number }): PrFacts
  merged(p: { repo; path; prs: readonly number[] }): readonly number[]               // which of these have merged
  readFile(p: { repo; path; file: string }): { text: string | null }                 // default branch only
  saveLog(p: { repo; path; runId: string; dest: string }): { bytes: number }
  act(p: { repo; path; pr: number; actionId: string; action: ForgeAction }): { done: boolean; detail: string; armedAt: number | null }
  workspace(p: { repo; path; pr: number; folder: string; op: 'start' | 'rebase' | 'push' | 'leave' | 'discard'; expectSha: string }):
    { status: 'ok' | 'not_rebased' | 'conflicts' | 'stopped'; path: string | null; headSha: string | null; detail: string }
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

forgeClient(h: PluginHandle): Forge; agentClient(h: PluginHandle): Agent; notifierClient(h: PluginHandle): Notifier     // set a timeout per method; Agent.run also takes an AbortSignal
servePlugin(kind, name, version, handlers): void          // used by every built-in
startPlugin(spec: { name: string; command: readonly string[]; env: Record<string, string> }, log): PluginHandle
PluginHandle: { call(method, params, o: { timeoutMs: number; signal?: AbortSignal }): Promise<unknown>; state: 'up' | 'down' | 'refused'; stop(): Promise<void> }
```

- [ ] **Step 1: Write failing tests.** A message split across chunks, and two in one chunk, both parse. A line over 64 MB fails that call only. Non-JSON on stdout is logged and ignored. Results are checked against the method's zod schema, and a bad one is an error, never data. A wrong protocol version gives `refused` with a message naming both versions and no restart. A crash rejects calls in flight and restarts after 1 s, 2 s, 4 s, up to 5 min; a healthy minute resets that. `stop` ends the child and its own children. Each client makes one call to the fake plugin.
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
  - `lastPushAt` and `pushes` come from `repos/<head repo>/activity?ref=refs/heads/<branch>`, with the branch URL-encoded. `lastPushAt` is the time of the entry whose `after` is `headSha`, or null. A commit's own date is never used: an old commit pushed a minute ago is new.
  - `comments` joins PR comments, non-empty review texts and inline comments with their replies. If any of the three reads fails, it is `ok: false`. An approval whose text asks to wait appears in it.
  - A comment-only review that exists only because the program replied in a thread is left out. The program replies as the owner, so it would otherwise count as the owner's answer to a review request.
  - A dismissed review becomes `commented`. A pending one is left out.
  - `autoMerge` comes from `enabledAt` and `enabledBy`.
  - Checks, both in `checks` and in the counts: `SUCCESS`, `NEUTRAL` and `SKIPPED` passed; not completed, `PENDING` or `EXPECTED` pending; everything else, unknown values included, failed.
  - Bot names have one spelling everywhere: a review's author, a requested reviewer and `profile.reviewBots` compare equal for the same bot, with or without a `[bot]` ending.
  - `supersededBy` is set only from an open or merged newer PR by an author with write access.
  - `dependencyUpdate` is non-null only for `dependabot[bot]` or `renovate[bot]`, by account ID, on a same-repo branch. A person named `dependabot-fan` is null.
  - `patchId` is `git patch-id --stable` of the PR diff, or `null` if the diff is too large.
- [ ] **Step 3: Failing tests for writes.**
  - `merge` always passes `--match-head-commit <sha>`. `now` adds neither `--auto` nor `--admin`; `admin` adds `--admin`; `when_allowed` adds `--auto` and returns GitHub's `enabledAt` as `armedAt`. With a merge queue, `gh` can turn auto-merge on for `now` and `admin` too. If the PR is then not in the queue, the plugin turns it off again and returns `done: false`; if that fails, it also returns `armedAt`.
  - `reply` first looks for its own marker and posts nothing if it is there. Text goes through standard input, not the command line.
  - `dismiss_bot_review` refuses a review by a person. `rerun_failed` does nothing if the run's attempt number has already moved. A PR that is already merged reports `done: true`.
- [ ] **Step 4: Failing tests for the workspace** against real local git repositories with the fake `gh`, running `vendor/babysit-prs/references/pr-branch.sh` unchanged. `PR_WORKTREES` is `folder`. Exit 2 is `conflicts`; a `not rebased:` line is `not_rebased`; `STOP:` text becomes `detail`. `discard` is `leave --discard`. If a worktree for this PR already exists under `folder`, it is ours: reuse it and never call `start`, which would mark it as kept. One elsewhere belongs to somebody else: `stopped`. For `start`, `rebase` and `push`: if the script's recorded head is not `expectSha`, the answer is `stopped` before anything runs there, and a new worktree is removed. `leave` and `discard` ignore `expectSha`, because a moved head is a reason to discard; a contract test moves the head between the facts and `start`. A `.husky/pre-push` that writes a file does not run, because `GIT_CONFIG_COUNT/KEY/VALUE` set `core.hooksPath=/dev/null` and `core.fsmonitor=false`. The owner's checkout, branches and stashes are unchanged by a full start, rebase, push and leave.
- [ ] **Step 5: Run, see FAIL, implement, run again.** Expected: PASS, including `forgeContract`.
- [ ] **Step 6: Commit** `feat: add the GitHub plugin`

### Task 9: The next action

This task covers everything that needs no agent, and leaves named places for Stage B.

**Files:**
- Create: `src/core/decide.ts`, `src/core/gate-input.ts`, `src/core/schedule.ts`, `src/core/work.ts`
- Modify: `src/core/actions.ts`
- Test: `tests/core/decide.test.ts`, `tests/core/schedule.test.ts`

**Interfaces:**
- Consumes: Tasks 3 to 7. `Work` is declared in `history.ts`; `work.ts` holds functions only.
- Produces:

```ts
type Action =
  | { type: 'none'; outcome: Outcome | null; waitsFor: string; retryAt: number | null }
  | { type: 'block'; why: string; retryAt: number | null }
  | { type: 'forge'; action: ForgeAction }
  | { type: 'refresh' }                                       // start, rebase, push
  | { type: 'job'; job: JobRequest }
  | { type: 'work'; workId: string; step: 'verify' | 'review' | 'push' | 'answer' }
  | { type: 'ask'; question: NewQuestion }
  | { type: 'clean_up'; discard: boolean; why: string }
type NewQuestion = Pick<Question, 'situation' | 'subject' | 'problem' | 'text' | 'proposal' | 'patchId' | 'headSha' | 'canBeAlways'>
interface DecideInput extends GateInput { history: PrHistory; paused: boolean; watchOnly: boolean; path: 'fast' | 'full'; jobs: { allowed: true } | { allowed: false; retryAt: number | null } }
toGateInput(f: PrFacts, h: PrHistory, s: RepoSettings, repo: { profile; openHeads; mergedPrs }, now: number): GateInput
decide(i: DecideInput): { action: Action; reason: string }
actionId(repo: string, pr: number, a: Action, headSha: string, cause: string): string    // same inputs, same ID
causeOf(a: Action, f: PrFacts, h: PrHistory): string
nextCheck(i: { moving: boolean; quietChecks: number; rate: { remaining; limit; resetsAt }; now: number }): number   // ms to wait
isMoving(prs: readonly PrSummary[], jobActive: boolean, lastChangeAt: number, now: number): boolean
```

`causeOf` makes a repeatable action new when its cause is new: `autoMerge.at` for `disarm`, `baseSha` for `refresh`, `lastDisarmId` for `merge`, the version of the answered comment for `reply`, the work's ID for `note_scope`, the worktree path for `clean_up`, the attempt number and a hash of `input` for a job. The input of `read_comments` names each comment and its version, that of `decide` holds the objection, and that of a conflict job names the commit at which git stopped. Other actions name their target, so it is empty.

Order inside `decide`, first match wins:

| # | When | Then |
|---|---|---|
| 1 | Not open | `clean_up`, discard |
| 2 | Paused, or draft | `none` |
| 3 | Armed, a hold is open and `alwaysStop.human_hold` is on. Or armed or queued by us (`queuedHead` is this head), and either the settings no longer allow arming (`awake`, `admin`, `never`) or the gate has a failure other than `checks_pending`, `mergeable_unknown`, `unreadable`, `unread_comments` | `disarm` |
| 4 | A job is running | `none` |
| 5 | Work is `pushed` | `work` answer. It runs no agent and nothing from the branch |
| 6 | The worktree's recorded head or base branch is not the PR's, its work is `dropped`, or it is watch-only and the PR's signature changed | `clean_up`, discard |
| 7 | Not trusted | `none`, waits for that approval |
| 8 | People's comments are unread | `job` read_comments |
| 9 | A question is open | `none`, waits for the owner |
| 10 | Work is not yet pushed | `work` verify, then review. Then `job` for `then`, whose `Work` inherits `needsAnswer`; else `ask` if `needsAnswer`; else `work` push |
| 11 | A hard call is active | its next step (Task 16) |
| 12 | Major update without permission, a person's question, or a superseded PR | first `block` if the owner rejected a question on this PR and no person has pushed since, whatever its situation, with the exceptions in Task 16; a refused major update or irreversible change stays blocked until it changes. Else a hard call (Task 16) |
| 13 | Behind its base, a rebase reason from "Decisions made in this plan" holds, and no refresh was tried for this head and base, or a `stopped` one is past its `retryAt`. A `conflicts` result counts for every base while its worktree exists: row 14 finishes that rebase first | `refresh` |
| 14 | Conflict, an open change to act on, an unhandled bot comment in an unresolved review thread, or a failed check | `job` (Task 17). `block` if the PR's branch cannot be pushed to |
| 15 | A finished thread that the program has not resolved before | `resolve` |
| 16 | Bot changes-requested and no unresolved thread | `dismiss_bot_review` |
| 17 | `irreversible` is the only gate failure, or a risky place was not yet assessed for this patch and nothing else fails | `job` assess_irreversible, or `ask` (Task 16) |
| 18 | A row above wanted a job and jobs are not allowed now | `none`, with that `retryAt` |
| 19 | The gate has failures | `none` with the first failure that waits on a person, else the soonest `retryAt` |
| 20 | `merge = "never"` | `none`, outcome `merge-ready` |
| 21 | `merge = "auto"`, `awake`, and `reviewDecision` is `required` | `none`, waits for an approval |
| 22 | `auto`, `anytime`, and already armed | `none`, outcome `merge-ready` |
| 23 | Otherwise | `merge`: `now` for `awake`, `when_allowed` for `anytime`, `admin` for `admin`; squash if allowed, else rebase, else merge |

A bot's comment outside a review thread never starts work or stops a merge: many are status reports that change after every push. The text of a bot's review that asks for changes is the exception: it counts as an open bot comment until it is in `handled`, so row 16 never dismisses a review that nobody has read.

Failed reads: people.ts answers a failed read with a stand-in whose ID is `UNREADABLE`, so that nothing looks clear. No row acts on a stand-in. Rows 3, 8, 12, 14, 15 and 16 pass over it, and the PR ends at row 19 with `unreadable`, which is tried again after a minute. In particular a failed read never turns auto-merge off. One test per row.

When jobs are not allowed, rows that want one are passed over and remembered for row 18, so mechanical rows still run. Row 10 stops there if its next step needs an agent, and row 13 never runs while work is unpushed.

After a refresh: `conflicts` goes on to row 14. A refresh that finds an unfinished rebase or uncommitted files, and no `Work` for them, discards that worktree first and starts again; the script would otherwise stop there every time. `not_rebased` goes on too, but gives `block` with its detail when the PR conflicts, must be current, or needs a push that is impossible. `stopped` gives `block` with a growing `retryAt`.

Outcomes: a `none` that waits is `blocked`, with a `retryAt` when it waits on time. One that waits on a person's review or approval gets a `retryAt` of at most 15 minutes, because such a change can be missing from the signature. Paused gives `null`, which leaves the last pass as it was. Only `block` emits `pr.blocked`.

- [ ] **Step 1: Write failing tests**, at least one per row, plus:
  - An open hold still lets rows 13 to 16 run but never 20 to 23. The fast path never yields `refresh`. `no_checks_yet` an hour after the last push yields `block`.
  - A PR without the trust it needs, a dependency update under `approve` included, never yields `refresh`, `job` or `work`, except `answer`.
  - Work that needs an answer never yields `push` or `refresh`, before or after the question is asked.
  - One case for each refresh status. A conflicting PR reaches row 14, also when its base moves while the job waits for a slot.
  - Armed by us, then a person requests changes, or the setting becomes `awake`: `disarm`.
  - `admin`, `awake` and armed by a person: `merge` `admin`.
  - At the daily limit, pushed work is answered, and a PR with an unhandled change request does not merge.
  - A second attempt at the same head has new IDs for its job, verify and review. A second arming on one head has a new `disarm` ID. Two conflict rounds with one attempt number, and two comment readings at one head, have different IDs.
- [ ] **Gate-input tests.** `irreversible` is true when `findIrreversible` finds something or the `assess_irreversible` result for this patch says so. `openHeads` leaves out forks.
- [ ] **Step 2: Property test.** `decide` never returns a merge when `mergeGate` returns a failure.
- [ ] **Step 3: Schedule tests.** Moving: 60 s. Quiet: 1, 2, 4, 8, 15, 15 minutes. Rate limit under 20%: doubled. Under 5%: wait until `resetsAt`. A change in the last 10 minutes counts as moving.
- [ ] **Step 4: Run, see FAIL, implement one small function per row, run again.** Until Stage B, rows 8, 10 to 12, 14 and 17 return `block` with "needs an agent". Expected: PASS.
- [ ] **Step 5: Commit** `feat: decide the next action for a PR`

### Task 9b: Points left by Tasks 8 and 9

**Files:**
- Modify: `src/plugins/github/{overview,profile,pull-request,superseded,queries}.ts`, `src/core/{actions,hash,rows-work,people}.ts`, and the rows files where needed
- Test: the tests beside them

**Interfaces:** none change, except that `PrSummary.armed` is also true for a PR that is in the merge queue.

- [ ] **Step 1: Failing tests, GitHub plugin.**
  - A PR in the merge queue without auto-merge has `armed: true` and `autoMerge: null`. `decide` then waits under `awake`, `anytime` and `admin`, does not repeat the merge, and a new hold takes the PR out of the queue.
  - Branch rules on more than one page: every page counts for `methods`, or the read fails.
  - `canPush` is true for a fork only if the viewer can also write to the base repo.
  - An unexpected shape of a newer PR in `superseded.ts` is an error, not "no newer PR".
  - A planted `core.fsmonitor` in the clone does not run during start, rebase, push and leave. The hook test also checks `start`.
- [ ] **Step 2: Failing tests, core.**
  - A bot's comment outside a review thread, also one edited after each push, neither starts work nor stops a merge. One in an unresolved thread still does.
  - A PR that cannot be pushed to gives `block` in row 14 and never a job.
  - The IDs of `reply`, `close` and `note_scope` name their target only: other wording gives the same ID.
  - The hash of a job's `input` throws on a value that is not plain JSON, such as a `Map`.
- [ ] **Step 3: Run, see FAIL, implement, run again.** Expected: PASS.
- [ ] **Step 4: Commit** `fix: close the points left by the plugin and decision reviews`

### Task 10: Engine

**Files:**
- Create: `src/core/status.ts` (declares `StatusView`), `src/daemon/{engine,executor,scheduler,config-store}.ts`
- Modify: `src/core/settings.ts` (unmatched repo tables become a warning, not an error)
- Test: `tests/daemon/engine.test.ts`, `tests/daemon/config-store.test.ts`, `tests/scenarios/crash.test.ts`, `tests/fakes/forge.ts` (an in-memory GitHub with PRs, checks, comments and merges)

**Interfaces:**
- Consumes: `decide`, `Journal`, `PluginHandle`, `resolveSettings`.
- Produces:

```ts
createEngine(d: { forge: Forge; journal: Journal; config: ConfigStore; clock: Clock; log: Log }): Engine
Engine: { start(): void; stop(): Promise<void>; checkNow(repo?: string): Promise<void>; status(): StatusView
  wake(repo: string, prs: readonly number[] | 'all'): void }     // forgets the last pass of these PRs and checks at once
interface StatusView { repos: readonly { repo; mode: 'act' | 'watch-only'; paused: boolean; quietSince: number | null; problem: string | null
    working: number; needYou: number; prs: readonly { pr: number; title: string; line: string }[] }[]
  today: { merged: number; hardCalls: number; questions: number; usd: number; estimated: boolean } }
interface Clock { now(): number; sleep(ms: number, signal: AbortSignal): Promise<void> }
ConfigStore: { current(): { owner: OwnerConfig; rules; repos: readonly WatchedRepo[] }; onChange(f); saveRepos(r): void; addRule(r): void; problem(): string | null }
interface WatchedRepo { repo: string; path: string; mode: 'act' | 'watch-only'; paused: boolean }
```

- [ ] **Step 0: Points left by Task 9b**, as a separate commit `fix: close four ways to merge past a request`, tests failing first.
  - An edited comment gives its `reply` a new ID; other wording of the reply does not. `note_scope` has a new ID for new work.
  - `PrHistory.queuedHead` is the head for which our `merge` was done. A PR that we queued leaves the queue when a person requests changes, opens a thread or asks to wait. A queue entry made by a person at another head leaves it only for a hold.
  - An inline comment that belongs to no thread in the same read makes `threads` `ok: false` in the GitHub plugin.
  - A bot's review that asks for changes only in its text gives row 14 before row 16. After it is in `handled`, row 16 dismisses it.
- [ ] **Step 1: Write failing engine tests** with the fake forge and clock.
  - A `merge` that is done sets `queuedHead`.
  - A green, settled PR with no people's comments is merged, and its timeline reads seen, decided, intended, done, each with a reason.
  - **The merge re-reads first.** A comment added between the first read and the merge stops it.
  - An unchanged repo makes one `overview` call per check and no `facts` call.
  - A PR waiting on time is looked at again at its `retryAt`, even though nothing on GitHub changed.
  - Two repos run at the same time; actions within one repo run one at a time.
  - A clock jump of over a minute (sleep) checks every repo at once.
  - While the forge is down, nothing merges and nothing crashes.
  - Review Focus 2: a clone path that no longer exists emits `repo.problem` once, other repos continue, and it recovers by itself when the path returns.
  - **Changes that GitHub cannot show.** The engine forgets the last pass of the affected PRs and checks at once when: a question is answered or closed; a rule, setting or repo file changes; a repo is resumed; a job returns (its own PR, and every PR that row 18 stopped because the agents were busy); a PR leaves the open list; a limit resets; an agent works again. Here, test `wake`, a rule, setting or repo-file change, resume, and a PR that leaves the list, each with an unchanged signature. Task 17 calls and tests `wake` for a returned job, a limit reset and an agent that works again; Task 18 for an answer. An event that arrives during a pass survives the recording of that pass. A paused repo makes only the `overview` call.
  - An open fork PR whose head is called `main` does not hold up PRs based on `main`.
  - Disarm, armed again by a person, a new hold: a second disarm happens. In `anytime`, arm, hold, settled: it arms again. After arming, `armedAt` joins `ourArmings`, also when the local clock is two minutes off.
  - A merge that a harmless comment interrupted succeeds later on the same commit. A failed action is tried again after 1, 2, 4, up to 60 minutes. `done: false` is a failed action, such as a merge that GitHub does not allow yet; it is never tried again in the next pass before that time. A merge's failures count per head, so a `disarm` between two of them does not start the count again. An `armedAt` joins `ourArmings` also when `done` is false.
  - `clean_up` discards for a closed PR, watch-only, a moved head, or dropped work. What was discarded is journaled first. The same transaction clears `workspace`, `work` and `refreshed`, so a conflict is rebased again before its next job, one that applies a hard call included. If the script refuses, the path is reported once.
  - A `refresh` that ends as `conflicts` or `stopped` is completed with `ok: false`, so that it can run again at the same head and base.
  - The SHA of a push is journaled in `ourPushes` before the push.
  - The engine passes its clock to `openJournal`. The journal's folder has mode 0700. The clock is the `Clock` of `src/daemon/clock.ts`. A plugin gets only the environment it is given, so pass `PATH` and `HOME`. A PR whose journal row is damaged, or whose update the journal refuses because an ID holds a secret pattern, is reported once and never merged; the other PRs go on.
  - A red default branch emits `default_branch.red` once per commit.
- [ ] **Step 2: Config-store tests.** A bad edit keeps the last good config and emits `config.invalid` once. A valid edit applies without a restart. Files are written to a temporary file and renamed. `addRule` appends, so the owner's comments survive.
  - An invalid `.babysit.toml` is never treated as a missing one, because its stricter settings would be lost. The last valid version stays in force. If there is none, the repo is watched but nothing merges until the file is valid. It emits `repo.problem` once.
  - A `[repo."owner/name"]` table for a repo that is not watched emits `config.unknown_repo` once, naming it: a typo there could leave `merge = "never"` without effect. A name that is not `owner/name` is an error.
  - Removing a watched repo whose table uses the short name keeps the config valid: `remove` says which table is left over, and an unmatched short name is reported like an unwatched full name. After a restart with an invalid config and no last good one, nothing is watched and `program.problem` says why.
- [ ] **Step 3: Crash test.** For each journaled step of a run (refresh, disarm, dismiss_bot_review, merge), throw right after it, build a new engine on the same journal and forge, and run on. The fake forge must show each effect exactly once.
- [ ] **Step 4: Run, see FAIL, implement, run again.** The executor reads facts again, runs `decide` again, and goes on only if the action ID is the same. Then it calls `intend`, acts, and writes `complete` and the history update in one transaction. Expected: PASS.
- [ ] **Step 5: Commit** `feat: add the engine`

### Task 11: Daemon, socket and first commands

**Files:**
- Create: `src/daemon/{socket,main}.ts`, `src/cli/{main,client,render,add,remove,status,why,pause}.ts`, `src/shared/{safe-text,paths}.ts`
- Modify: `src/daemon/executor.ts` (watch-only)
- Test: `tests/daemon/socket.test.ts`, `tests/cli/*.test.ts`, `tests/shared/safe-text.test.ts`

**Interfaces:**
- Produces: `babysit daemon` (hidden), `add <path> [--watch-only]`, `remove <path>`, `status`, `why <repo>#<pr>`, `pause [repo]`, `resume [repo]`, each with `--json`. Socket methods with the same names, plus `subscribe`, which streams `JournalEvent`s. `safeText(s: string): string`.

- [ ] **Step 1: Socket tests.** The socket is mode `0600` in a `0700` folder. A second daemon exits 1 with `babysit is already running (pid N)`. A stale socket from a killed daemon is replaced. A subscriber gets every new event in order. A slow or dead subscriber does not hold up the engine.
- [ ] **Step 2: Command tests.** `status` prints exactly the spec's example for the matching state. `why` prints time, what, and reason per line. With no daemon, a command says `babysit is not running. Start it with: babysit install` and exits 1. `add` refuses a folder that is not a GitHub clone, and prints the spec's warning about other babysitting loops. `add` twice changes nothing. `why app#5` with two repos called `app` lists both.
- [ ] **Step 3: Review Focus 1.** A title containing `\u001b[2J`, `\u001b]0;x\u0007`, a newline and U+202E prints as visible text on one line. `--json` keeps the original, JSON-escaped.
- [ ] **Step 4: Run, see FAIL, implement, run again.** Watch-only here means that every forge action, and `push`, is journaled as `would.<type>` and the PR's pass ends until its signature changes. `clean_up` still removes its worktree. Test it: a watch-only repo makes no forge write and journals `would.merge`. Expected: PASS.
- [ ] **Step 5: Try it on a real repo.** Create a private throwaway GitHub repo **after asking the owner**, open one small PR, run `babysit daemon` and `babysit add`, and confirm that it merges after the settling time and that `why` explains it. This is the tracer bullet: Stage A is done when it works.
- [ ] **Step 6: Commit** `feat: add the daemon, its socket and the first commands`

### Task 12: Notifications and the daily summary

**Files:**
- Create: `src/core/summary.ts`, `src/daemon/notices.ts`, `src/plugins/macos/main.ts`, `src/plugins/command/main.ts`
- Modify: `src/daemon/main.ts`
- Test: `tests/core/summary.test.ts`, `tests/daemon/notices.test.ts`, `tests/contract/notifier.contract.ts`

**Interfaces:**
- Produces: `summarize(events: readonly JournalEvent[], status: StatusView): { title: string; body: string } | null`; `summaryDue(now: number, at: string, lastSentDay: string | null, zone: string): boolean`; `localDay(now: number, zone: string): string`. Event names: `question.asked`, `limit.reached`, `program.problem`, `summary.ready`, `pr.merged`, `pr.blocked`, `pr.updated`, `hard_call.decided`, `default_branch.red`, `repo.problem`, `config.invalid`.

- [ ] **Step 1: Write failing tests.** Only the four kinds of notice in the spec reach a notifier by default; `config.invalid`, `repo.problem` and an expired login count as `program.problem`. Each is sent once per problem until it clears, `limit.reached` once per repo and day. The summary holds the seven things that the spec lists. An empty day gives `null` and sends nothing.
- [ ] **Step 2: Review Focus 5.** For `America/Los_Angeles`: awake at 09:00 sends; asleep from 08:00 to 13:00 sends once at 13:00; both clock-change days send once and count one spending day; a restart at 09:01 does not send again.
- [ ] **Step 3: Notifier tests.** The macOS plugin passes text to `osascript` as arguments (`on run argv`), so quotes in a title cannot become script. The command plugin runs an argument list without a shell, writes the event as JSON to standard input, kills it after 30 s, and gets only the events in `events = ["pr.merged"]`. A failing notifier never stops the engine. A started daemon sends a notice through a fake notifier.
- [ ] **Step 4: Run, see FAIL, implement, run again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: add notifications and the daily summary`

---

## Stage B: agents and hard calls

### Task 13: Checking what an agent returns

**Files:**
- Create: `src/core/weakening.ts`, `src/daemon/worktree-guard.ts`, `src/daemon/commit.ts`, `src/daemon/outgoing.ts`, `src/daemon/check-command.ts`
- Test: `tests/core/weakening.test.ts`, `tests/daemon/worktree-guard.test.ts`, `tests/daemon/commit.test.ts`, `tests/daemon/check-command.test.ts`

**Interfaces:**
- Produces:

```ts
findWeakening(diff: readonly { path: string; status: string; patch: string }[]): readonly { path; line; kind: string }[]
isTestOrCiFile(path: string): boolean
guardWorktree(path: string, expectedGitFile: string, returnedPaths: readonly string[]): void     // throws WorktreeTampered
commitWork(worktree: string, commits: readonly { message: string; paths: readonly string[] }[]):
  Promise<{ status: 'done'; shas: readonly string[] } | { status: 'conflicts'; files: readonly string[] }>
outgoingProblems(o: { texts: readonly string[]; addedLines: readonly { path: string; line: string }[] }): readonly { where: string; pattern: string }[]
runCheck(o: { command: string; cwd: string; sandbox: boolean; limitMs: number }): Promise<{ passed: boolean; tail: string }>
```

- [ ] **Step 1: Weakening tests.** Found: a deleted test file; fewer test cases in a file than before; added `.skip`, `xit(`, `@pytest.mark.skip`, `#[ignore]`, `XCTSkip`, `.disabled(`, `@Disabled`, `@Ignore`; a lower number on a line naming a threshold or coverage; added coverage exclusions (`istanbul ignore`, `c8 ignore`, `v8 ignore`, `pragma: no cover`, an `exclude` or `omit` entry in a coverage config); added `eslint-disable`, `swiftlint:disable`, `noqa`, `nolint`, `@ts-ignore`, `@ts-nocheck`; a lint rule set to `off`; in CI files a removed job, `continue-on-error: true`, `|| true` or `if: false`. Not found: a renamed test, a raised threshold, a new test. Deleting a test together with the code it tests is still found: the design makes every deletion a question.
- [ ] **Step 2: Guard tests.** The worktree's `.git` must still be a plain file with the content recorded at start. A replaced file, a folder or a symlink throws, and no git command runs there, because git would obey a planted `core.fsmonitor`. The same goes for any `.git` at or below a submodule entry, a returned path, or an untracked folder that is not ignored: git status looks into those. An ignored build folder with a repository in it is allowed. The guard runs again before every git or `pr-branch.sh` call that follows an agent or a check command; test that a check command which plants such a config is caught. A tampered folder is deleted before the script is called.
- [ ] **Step 3: Commit tests.** Returned paths must be inside the worktree and must cover every changed file; otherwise the work is rejected with the list. Messages must be conventional commits. The owner's git identity is used. Hooks do not run. During a rebase or merge, staging and `--continue` replace a commit. If that stops at new conflicts, the result is `conflicts`; test a PR whose two commits both conflict.
- [ ] **Outgoing tests.** A reply, a commit message and an added line that hold a secret pattern are each found, by place and pattern name and never by value. Lines that were already on the PR are not scanned.
- [ ] **Step 4: Check-command tests.** It runs under `seatbeltProfile` with an environment of only `PATH HOME USER LANG TMPDIR SHELL TERM`, with a `TMPDIR` made for that run, plus `ZDOTDIR` set to an empty folder. Without it zsh reads the owner's startup files and exports the owner's tokens again (`docs/experiments/2026-12-sandbox.md`). Test it with a decoy startup file. Add the shell startup files to `CREDENTIAL_PATHS`: `.zshenv`, `.zprofile`, `.zshrc`, `.zlogin`, `.bash_profile`, `.bashrc`, `.profile`, `.config/fish`. A command that reads a decoy credential fails. On timeout the whole process group ends. `sandbox = false` skips the profile but still strips the environment.
- [ ] **Step 5: Run, see FAIL, implement, run again.** Expected: PASS.
- [ ] **Step 6: Commit** `feat: check agent work before it is used`

### Task 13b: Points left by Task 13

**Files:**
- Modify: `src/daemon/{worktree-guard,worktree-actions,commit,git,check-command}.ts`, `src/core/{weakening,config-lists}.ts`, `src/sandbox/{credential-paths,seatbelt}.ts`, `tests/core/irreversible.test.ts`, and files beside them where needed
- Test: the tests beside them

**Interfaces:**
- `runCheck` also takes `extraWritable: readonly string[]`, for package caches. `commitWork` takes `expectedGitFile: string` and runs the guard itself. Its other inputs and its result stay the same.

- [ ] **Step 1: Failing tests, a process that outlives the job.** A check command starts a process that leaves its process group with `setsid` and keeps trying to plant a `.git` with `core.fsmonitor`, and to change files, after the command has ended. Afterwards no planted program runs outside the sandbox, whenever the change comes, and what is committed is what was checked. It must not depend on being faster than the process. Two ways that may work: end every process that still runs in that job's sandbox and verify that none is left; or move the worktree to a path which the job's sandbox profile does not allow, and look at it only there. Pick one by experiment and record it in `docs/experiments/2026-12-sandbox.md`. The way must also fit the agents of Tasks 14 and 15, whose sandboxes are their own. If neither works for a kind of job, say so in the report.
- [ ] **Step 2: Failing tests, the guard.** A folder without permissions does not stop the clean-up. The walk does not block the event loop: a timer still fires on time during the walk of a tree with 50,000 files.
- [ ] **Step 3: Failing tests, weakening.**
  - Found: an entry that moves from `include` to `exclude`; a raised `threshold` in a codecov file, where it is the drop that is allowed; a removed job that calls a reusable workflow with `uses`, at any indent.
  - Not found: a new version of a coverage package in a manifest; a changed comment between a job's name and its `runs-on`.
- [ ] **Step 4: Failing tests, the rest.** `extraWritable` folders can be written, and a credential path inside one stays closed. `.bash_login` is in `CREDENTIAL_PATHS`. The time test in `irreversible.test.ts` no longer depends on the load of the machine, and still catches a slow regular expression.
- [ ] **Step 5: Run, see FAIL, implement, run again.** Expected: PASS.
- [ ] **Step 6: Commit** `fix: close the points left by the check of agent work`

### Task 14: Claude plugin

**Files:**
- Create: `src/plugins/claude/{main,command-line,result}.ts`
- Test: `tests/plugins/claude/*.test.ts`, `tests/contract/agent.contract.ts`, `tests/fakes/claude` (executable)

**Interfaces:**
- Consumes: `Agent`, `AgentRun`, `servePlugin`, `CREDENTIAL_PATHS` passed in as `denyRead`.
- Produces: an agent plugin; `agentContract(start)`, which every agent plugin must pass; default models `cheap: haiku`, `mid: sonnet`, `strong: opus`.

- [ ] **Step 1: Write the contract.** It returns output that matches the schema. `usd` or `tokens` is present. Budget, time, login and crash failures give the matching `why`. Cancelling ends the child process. The child's environment is built from the list in Task 13 plus what that agent's login needs. A planted `GH_TOKEN` and `SSH_AUTH_SOCK` do not reach it. `sandbox: false` has an effect only with `writable: true`: jobs that only read are always sandboxed. Extra text on stdout does not become output.
- [ ] **Step 2: Command-line tests.** `buildClaudeArgs(run: AgentRun): readonly string[]`. The prompt goes through standard input.

  - Always: `-p --output-format json --json-schema <schema> --model <model> --max-budget-usd <limitUsd> --no-session-persistence --strict-mcp-config --setting-sources "" --settings <json>`. Never `--bare`, which cannot use a subscription login, and never `bypassPermissions`.
  - `writable: false` gives `--tools "Read,Grep,Glob"`, so there is no shell. `writable: true` adds `Bash,Edit,Write` with `--permission-mode acceptEdits` and an allow rule for `Bash`.
  - The settings JSON holds `disableAllHooks: true`, `permissions.deny` with a `Read(...)` rule for each `denyRead` path, and `sandbox`: `enabled: true`, `failIfUnavailable: true`, `allowUnsandboxedCommands: false`, `filesystem.denyRead`, `filesystem.allowWrite` = `extraWritable`, and the network setting that Task 2 proved: `allowedDomains: ["*"]` with `allowLocalBinding: true`. Follow "Flags to use" in `docs/experiments/2026-12-sandbox.md`, including `ZDOTDIR` and the two slashes in a `Read` rule. `run.sandbox: false` sets only `sandbox.enabled: false`.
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

- [ ] **Step 1: Command-line tests.** `codex exec --json --ephemeral --ignore-user-config --output-schema <file> -o <file> -C <cwd>` plus the permission profile from "Flags to use" in `docs/experiments/2026-12-sandbox.md`, with `"."="read"` when `writable` is false, and `ZDOTDIR`. Test that `--sandbox` is never passed together with the profile: Codex then ignores the read limits without a warning. `--sandbox danger-full-access`, without the profile, is used only when `writable` is true and `sandbox` is false. The prompt goes through standard input.
- [ ] **Step 2: Result tests.** The answer is read from the `-o` file, token use from the JSON event stream. That stream leaves calls out, so it is never used as a record of what Codex did. Codex has no spending flag, so the plugin enforces only `limitMs`; the core counts the cost (Task 17).
- [ ] **What an agent is used for**, tests failing first. Each `[[agent]]` in the owner's config takes `use`: `"off"`, `"second-opinion"` or `"everything"`. `mayUse(use, kind: JobKind): boolean` in `src/core/agent-use.ts`: `second-opinion` allows only `check_decision` and `review_change`, and these are never writable. The default belongs to the built-in agent and is set beside it in `src/daemon/built-in.ts`, because the core names no product: `everything` for Claude, and `off` for Codex until the owner has chosen. A repo's file cannot set `use`. An agent that is `off` is never started, not even to check its login.
- [ ] **Step 3: Run, see FAIL, implement, run again.** Expected: PASS, including the contract and a rerun of the experiment.
- [ ] **Step 4: Commit** `feat: add the Codex plugin`

### Task 16: Hard calls, questions and rules

**Files:**
- Create: `src/core/hard-calls.ts`, `src/core/questions.ts`
- Modify: `src/core/decide.ts` (rows 9 to 12 and 17), `src/core/gate-input.ts`
- Test: `tests/core/hard-calls.test.ts`, `tests/core/questions.test.ts`

**Interfaces:**
- Produces the functions. The types are declared in `history.ts`, and `JobRequest` in `actions.ts`; they are shown here for their shape.

```ts
type JobKind = 'read_comments' | 'diagnose_ci' | 'change' | 'refactor' | 'decide' | 'check_decision' | 'review_change' | 'assess_irreversible'
interface JobRequest { kind: JobKind; problem: string; tier: 'cheap' | 'mid' | 'strong'; input: unknown; vendor: 'any' | 'other'; attempt: number }
interface HardCall { id; subject: string | null; situation: Situation; problem: string; facts: string; rounds: readonly Round[]; state: 'open' | 'applied' | 'asked' | 'blocked' | 'closed' }
interface Round { choice: string; reason: string; alternatives: readonly string[]; confidence: 'low' | 'medium' | 'high'; cannotFix: boolean
  proceed: boolean | null      // major_dependency_update: take it. superseded_pr: close it. null for the others
  verdict: { agrees: boolean; reason: string } | null }
nextHardCallStep(c: HardCall, mode: Mode, retries: number, answer: Answer | null):
  { do: 'decide'; objection: string | null } | { do: 'check' } | { do: 'apply'; round: Round } | { do: 'prepare_and_ask'; round: Round; why: string } | { do: 'block'; why: string }
interface Question { id: string; subject: string | null; situation: Situation | StopItem | 'weakened_check'; problem: string; text; proposal: string | null; patchId: string | null; headSha: string
  canBeAlways: boolean; state: 'open' | 'answered' | 'closed'; answer: Answer | null }
interface Answer { choice: 'approve' | 'reject' | 'instead'; text: string | null; scope: 'once' | 'always'; mode: Mode | null }     // mode is required for 'always'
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
  - `apply` with `proceed: false` blocks a major update, and marks a superseded PR as settled for that `supersededBy`, after which normal handling goes on. In `decide` mode an agent that answers "keep it open" never closes the PR.
- [ ] **Step 2: Question tests.**
  - *Approve* applies the proposal; for held work it clears `needsAnswer` for that work only. For `missing_credentials` it means "it is there now, try again".
  - *Instead* drops the held work, journaled, and applies the owner's text as the choice without a second opinion. For `question_from_person` the text is the reply.
  - *Reject* drops the held work, never asks the same thing again and blocks until a person pushes. Exceptions: a superseded PR stays open and is handled as usual; for `question_from_person` nothing is posted and the PR waits for a person.
  - The merge gate and the ban on weakened checks apply after every answer. A refused major update or irreversible change never merges.
  - *Once* applies while `patchId` is unchanged. If `patchId` is null, `headSha` is compared. A rebase alone does not ask again.
  - *Always* on a situation writes a rule: a mode, plus the owner's sentence as guidance.
  - *Always* on a `StopItem` or `weakened_check` is refused; for a `StopItem` the text names the setting, for example `[always_stop] irreversible_change = false`.
  - A question closes itself when the PR closes or its problem is gone. Work held for it becomes `dropped`, so row 6 discards it. Test: the failed check passes while prepared code waits, and the PR merges without it. A PR never has two open questions.
- [ ] **Step 3: `decide` tests** for rows 9 to 12 and 17:
  - A major dependency update becomes a hard call under `minor`, not under `all`. `allowedMajorUpdate` is true, and a refusal holds, for the same set of `dependencyUpdate.changes` that was approved, decided or refused; `patchId` is compared only if that set cannot be read. So the program's own CI fix does not ask again, and a new target version does. The set is stored in the question's and hard call's `subject`.
  - An irreversible change asks unless turned off or already allowed for this patch. A risky place with no pattern match gives `assess_irreversible` once per `patchId`, and nothing merges before its answer. A PR with a destructive migration and two rounds of fixes asks once.
  - A person's question gets a proposed answer; when it is approved or the mode allows, it is posted as a reply and its ID and version join `settledByProgram`.
  - A PR is superseded when a newer open or merged PR by an author with write access names it as replaced in its title or body (`supersededBy`). Applying `proceed: true` closes it with a comment.
- [ ] **Step 4: Run, see FAIL, implement, run again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: add hard calls, questions and standing rules`

### Task 17: Running jobs

**Files:**
- Create: `src/daemon/jobs.ts`, `src/daemon/prompts/{common,read-comments,diagnose-ci,change,refactor,decide-call,check-decision,review-change,assess-irreversible}.ts`, `src/daemon/job-schemas.ts`, `src/core/spending.ts`
- Modify: `src/core/decide.ts` (rows 8, 10, 14 and 18), `src/daemon/{executor,engine,main}.ts`
- Test: `tests/daemon/jobs.test.ts`, `tests/daemon/prompts.test.ts`, `tests/core/spending.test.ts`, `tests/scenarios/{comments,ci,conflicts,hard-calls,spending}.test.ts`, `tests/fakes/agent.ts` (returns scripted answers per job kind)

**Interfaces:**
- Produces: `JOB_SCHEMAS: Record<JobKind, ZodType>` with these outputs:

| Job | Tier | Output |
|---|---|---|
| `read_comments` | cheap | `readings: Reading[]`, one for each comment asked about |
| `diagnose_ci` | cheap, then one retry at mid | `failure, file, cause, fix, flake, kind: 'code' \| 'coverage' \| 'credentials' \| 'outage' \| 'unknown', gaps: { file, lines }[], needsRefactor` |
| `change` | mid | `summary, commits: { message, paths }[], items: { commentId, result: 'fixed' \| 'no_change' \| 'already_done', reply }[], tests: { command, passed }[], hardCall: { situation, question } \| null, needsRefactor: string \| null, missingCredential: string \| null` |
| `refactor` | strong | the same, without `items` |
| `decide` | strong | a `Round` without `verdict`; `proceed` is required for the two situations that need it |
| `check_decision` | strong | `agrees, reason` |
| `review_change` | mid | `weakensChecks, where, reason` |
| `assess_irreversible` | cheap | `irreversible, reason` |

- Produces: `mayStartJob(i: { runningTotal; runningInRepo; prBusy: boolean; global: GlobalSettings; spentToday: number; limits: RepoSettings }): { ok: true } | { ok: false; why: 'busy' | 'limit' }` and `costOf(r: AgentResult, price: { in: number; out: number } | null, jobLimitUsd): { usd: number; estimated: boolean }`.

An agent's output is checked with `outgoingProblems` before it is stored, because the journal redacts what it stores. Output with a secret in it is dropped, its worktree is discarded and the PR is blocked, naming the place and the pattern. A comment reading is checked against the comment's text before it is stored, for the same reason.

What each `change` or `refactor` output leads to:

| Output | Then |
|---|---|
| Commits | `Work` in state `returned` |
| No commits, only items | `Work` in state `pushed`, so that they are answered. If the worktree holds unpushed commits, such as a refactor, state `returned`, so that they are pushed first |
| `hardCall` | a hard call; the worktree is discarded |
| The job failed, its paths were rejected, or verify failed | the attempt counts; the worktree is discarded |
| `needsRefactor` | a `refactor` job, with the fix in `then`. One push after both |
| `missingCredential` | a `missing_credentials` question |
| More conflicts after `--continue` | the next conflict job in the same worktree. Its `problem` names the commit at which git stopped, so it has its own attempts and uses none of the earlier one's |

`answer` writes `handled` for every item, after the push. The program's own `diagnose_ci`, `review_change` and `assess_irreversible` results go to `results`; readings and decisions go to their own fields. None of them touches `work`.

- [ ] **Step 0: The end of a job**, tests failing first. The daemon makes a mark with `markJob` for each job and stores its folder in the journal before the job starts. It passes `closed` in `denyRead`, and no folder of the mark is in `extraWritable`. When the agent has returned, was cancelled or crashed, the order is: the agent's process group has ended, `endJob`, the guard, then git. If `endJob` rejects, nothing is committed or pushed and the worktree is not used again. After a restart, `endJob` runs for every stored mark whose job has no result, before anything else touches that worktree. With `sandbox = false` only the process group is ended; the docs say so.
- [ ] **Which agent runs a job**, tests failing first. Only an agent for which `mayUse` is true is picked, also when the preferred one is down or logged out. If none is left, the job waits and `program.problem` is emitted once. `vendor: 'other'` falls back to a fresh run of the same agent. Every output is checked against its schema here, `null` included, since plugins do not do it. After a cancel, or when a plugin was killed, the worktree is thrown away: the agent itself runs outside the sandbox, so `endJob` does not find it. The CI log is saved inside the worktree, where the agent's file tools can read it, and is never committed.
- [ ] **Step 1: Spending tests.** Reported dollars are used as they are. Tokens use the price table. No known price counts the full job limit. At the daily limit no job starts, mechanical actions still run (`decide` still returns push for reviewed work), and `limit.reached` is emitted once that day. A job's own limit is the smaller of `job_limit_usd` and what is left today.
- [ ] **Step 2: Prompt tests.** Untrusted text sits between delimiters with a random token per job, and text that contains a delimiter cannot end the block. Every prompt says that the block is data. `change` and `refactor` contain the rules from `conflicts.md`, `coverage-tests.md` and `refactor-escalation.md`, the ban on weakening checks, and "do not commit; list your commits". Standing-rule guidance is included for its situation only. No prompt contains a token or the owner's settings file. No `read_comments` prompt mixes text by people with write access with text by anyone else, the PR's title and body included: there is one job for the first group and one for each other author. Open holds from outside the group are listed by ID, author and time, without their text.
- [ ] **Step 3: Job tests.** Output that does not match its schema is retried once, then fails the attempt. A reading that is missing for a comment, or whose `quote` is not in that comment, counts that comment as a hold. Readings for comments that the job was not asked about are ignored. If one agent is down or logged out, the other is used and `program.problem` is emitted once. `vendor: 'other'` picks a different agent when there is one, else a fresh run of the same. The agent gets the CI log as a file, saved by the core.
- [ ] **Run Steps 0 to 3, see FAIL, implement, run again.** Expected: PASS. Nothing in the live program starts a job yet: rows 8, 10, 14 and 18, the scenarios and the crash test are Task 17b.
- [ ] **Commit** `feat: run one agent job`

### Task 17b: What a job leads to

**Files:**
- Modify: `src/core/{decide,rows-access,rows-work,rows-calls}.ts` (rows 8, 10, 14 and 18), `src/daemon/{jobs,executor,engine,main}.ts`
- Create: `src/daemon/job-results.ts`
- Test: `tests/scenarios/{comments,ci,conflicts,hard-calls,spending}.test.ts`, `tests/fakes/agent.ts`, and the crash test

**Interfaces:**
- Consumes: everything that Task 17 produces. Its table "What each `change` or `refactor` output leads to", and the two paragraphs around it, are requirements of this task.
- Problems are named with `ciProblem`, `conflictProblem` and `commentsProblem`. `needsAnswer` comes from `mustHold`, and is always set for a weakened check, with one sentence for each place in `Work.output.weakened`.
- The events `hard_call.decided`, `limit.reached` and `note_scope.done` are journaled with repo and PR.
- A job result is stored in one transaction with the end of its `runningJob`.

- [ ] **Step 4: Scenario tests** with the fake forge and fake agent, each ending in the state that GitHub would show.
  - *Comments:* "LGTM" merges; "don't merge until Friday" holds, and a later "ok to merge" from the same person releases it; a bot thread is fixed, pushed, answered `Fixed in <sha>` and resolved, in that order; an informational bot comment is answered and resolved without a commit; a PR-level change request is fixed once, answered once, and the PR merges; an inline "nice" is resolved; a stranger's request for a change on a trusted PR starts no job and is listed.
  - *CI:* a failure is diagnosed, fixed and pushed; a flake is re-run and uses one attempt; the same error after two attempts becomes `undiagnosed_ci`; a new error starts its own count; eight change jobs on one PR without a person's commit also become `undiagnosed_ci`; a coverage gap adds tests; an outage waits 5, 10, 20, up to 60 minutes; a missing credential asks.
  - *Changes:* a failed `check_command` is not pushed; a weakened check asks, also under `decide`, and is not pushed while the question is open; a reply or commit that holds a secret pattern is not published; a changed test file goes to `review_change`; a refactor pushes a `refactor:` and a `fix:` commit, adds the scope note and appears in the summary; a refactor that breaks a passing test is dropped and becomes `refactor_broke_test`.
  - *Conflicts:* a lock-file conflict is regenerated; a semantic one becomes a hard call and follows the mode.
  - *Pause:* a job that ends while paused is pushed only after `resume`.
  - *Moved head:* if a person pushes during a job, the result is not pushed; it is journaled, the worktree is discarded and the next pass works from the new head.
  - *Spending:* a second pass over an unchanged PR runs zero jobs.
- [ ] **Step 5: Extend the crash test** to every step of a `change` job, reply and resolve included. A worktree is not touched after a cancelled or timed-out run until the agent's process group has ended. A `runningJob` that no process owns is cleared at start. If a push was unfinished and the PR's head is the SHA journaled for it, the work becomes `pushed` before anything is decided, so that it is still answered. A crash right after a conflicting rebase recovers. Also test: two PRs in one repo need a job, and the second starts when the first ends, with an unchanged signature. A worktree with finished, unpushed work is checked and used after a restart, not redone or deleted.
- [ ] **Step 6: Run, see FAIL, implement, run again.** Expected: PASS.
- [ ] **Step 7: Commit** `feat: act on what agents return`

---

## Stage C: ready to leave alone

### Task 18: Questions and answers

**Files:**
- Create: `src/cli/{questions,answer}.ts`
- Test: `tests/cli/questions.test.ts`, a scenario per kind of answer

**Interfaces:**
- Produces: `questions`; `answer <id> [--approve | --reject | --instead <text>] [--always <mode>]`, which asks for what is missing when run in a terminal. Without a terminal, `--always` with no mode is an error.

- [ ] **Step 1: Question tests.** Each question shows the repo, PR, link, what is asked, the proposal and, for prepared code, the diff's file list and worktree path. `--approve` alone is enough to answer. On an otherwise unchanged PR it pushes the prepared code. An answer to a closed question says why it closed.
- [ ] **Step 2: What an answer does.** The daemon journals the answer and any held work that it drops in one transaction, stores the rule from `ruleFrom` through `addRule`, and wakes the PR. The text of `--instead` is searched with `outgoingProblems` before it is stored. The same answer sent twice counts once.
- [ ] **Step 3: Run, see FAIL, implement, run again.** Expected: PASS.
- [ ] **Step 4: Commit** `feat: add question and answer commands`

### Task 18b: Service, doctor and logs

**Files:**
- Create: `src/cli/{install,uninstall,doctor}.ts`, `src/service/launchd.ts`, `src/daemon/doctor.ts`
- Test: `tests/cli/doctor.test.ts`, `tests/service/launchd.test.ts`

**Interfaces:**
- Produces: `install`, `uninstall`, `doctor`. `plist(o: { node: string; script: string; path: string; logDir: string }): string`, label `dev.babysit.daemon`.

- [ ] **Step 1: Service tests.** The plist has `RunAtLoad`, `KeepAlive` on failure only, absolute paths to Node and the script, and a `PATH` on which `gh`, `git`, `claude` and `codex` were found at install time. It contains no secret. `install` twice updates it. `uninstall` keeps config and history and says where they are.
- [ ] **Step 2: Doctor tests.** One line per check, with a fix for each failure: Node version, `git`, `gh` login, each agent's login, plugin versions, config, repo-file values that were ignored, config tables for repos that are not watched, each clone's path, the service, the last check per repo, and the Task 2 result for each agent's sandbox. It exits 1 if anything fails. `add` prints the sandbox limits too.
- [ ] **Step 3: Logs.** JSON lines, redacted, rotated at 10 MB, five files kept.
- [ ] **Step 4: Run, see FAIL, implement, run again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: add service and doctor commands`
- [ ] **Step 6: On this Mac, only after the owner agrees.** Install, log out and in, and confirm that `babysit status` answers. Look at one real notification with a long summary.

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
