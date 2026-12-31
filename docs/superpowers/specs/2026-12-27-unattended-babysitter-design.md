# Release 1: the unattended babysitter

Date: 2026-12-27. Status: approved by the owner on 2026-12-30.

Labels used below:

- **[Owner]**: the owner decided this.
- **[Shown]**: proposed to the owner in conversation, who raised no objection.
- **[Call]**: decided while writing this document. The owner has not seen it before.

"The workflow" means the existing `babysit-prs` skill: `SKILL.md` and `references/` in
`~/.claude/plugins/cache/prokizzle-skills/agent-workflows/1.0.0/skills/babysit-prs/`. It is the
specification for PR handling wherever this document does not say otherwise. Copy it into the new
repository as a reference document at the start, because the plugin cache can change.

## Why

The owner already babysits PRs with agents, through Claude's `/loop`, Codex heartbeats and Hermes
cron. In the owner's words, it is "too interactive, requires too much manual handling and decisions".

Two causes stand out:

1. Fixed rules (what changed, may this merge, how many retries) are written as prompt text, so an
   agent must be woken to apply them, even when nothing has changed.
2. The workflow stops at every hard call and leaves it for the owner.

Success is measured by **how rarely the program needs the owner**, without a merge the owner would
have stopped.

## The whole product

[Shown] Four releases, each designed separately. This document covers only the first.

| Release | Contents |
|---|---|
| **1. Unattended babysitter** | Background program, the workflow, CI repair, autonomy settings, notifications |
| 2. Live terminal UI | Watch, steer, answer, take over |
| 3. Local review loop | Review and fix a branch before its PR exists, or only the program's own fixes: a setting [Owner] |
| 4. Public plugins | Stable plugin kit, install command, then marketplace |

## Goals

- Keep every open PR in the added repos moving to merge, with no one starting it or watching it.
- Resolve hard calls the way the owner configured, per repo and per situation.
- Spend no agent tokens on a repo where nothing has changed.
- Make every autonomous decision easy to find and understand afterwards.
- Put GitHub, agents and notifications behind one plugin boundary from the start.

## Non-goals

- A live UI, the local review loop, a marketplace or plugin install command.
- Operating systems other than macOS. Avoid needless macOS ties outside the service installer and the
  desktop notifier.
- Forges other than GitHub.
- Repairing a red default branch. The program reports it, as the workflow does.
- Running on a server, or for several users.

## Anti-goals

The release has failed, even if it works technically, if:

- it trades prompts for a stream of notifications;
- a PR, a comment or a CI log can talk it into more freedom than the owner's config gives it;
- it merges over a person who asked to wait;
- the owner must read source code or a database to learn why it did something;
- settings are needed before it is useful. Defaults must work.

## What the owner sees

`babysit` is a working name. [Call]

| Command | Does |
|---|---|
| `babysit install` / `uninstall` | Sets up or removes the login service. Uninstall keeps config and history. |
| `babysit add <path>` / `remove <path>` | Starts or stops watching the GitHub repo of a local clone |
| `babysit status` | Shows the view below |
| `babysit why <repo>#<pr>` | Shows the PR's timeline: what was seen, decided and done, with reasons |
| `babysit questions` / `answer <id>` | Lists open questions; answers one, once or always |
| `babysit pause [repo]` / `resume [repo]` | Stops new actions. A running agent job finishes, but its result is not pushed until resume. |
| `babysit doctor` | Checks logins, tools, config, plugins and the service, and says how to fix each problem |

```
$ babysit status
goodparts     3 open   1 working   0 need you
  #812  fixing CI: snapshot test, attempt 1 of 2
  #809  green, waiting on Copilot review
  #805  waits for #812
photo-tools   quiet since 09:14
Today: 4 merged, 2 hard calls decided, 0 questions
```

[Call] Every command that prints data also accepts `--json`. The commands talk to the background
program over a local socket that only the owner's user can open. Release 2's terminal UI will be
another client of that socket, so the program must offer a subscription to its event stream.

### Notifications

[Shown] It notifies the owner only when:

- a question needs an answer;
- a repo reaches its spending limit, once per day;
- the program itself cannot work, for example because a login expired, once per problem;
- the daily summary is ready.

The summary lists merges, hard calls with their reasons, refactors that widened a PR's scope, PRs
still blocked or waiting on a person, a red default branch, and spending.

[Call] The summary is sent at 09:00 local time, or at the first wake after that. A day with nothing to
report sends none.

[Call] Release 1 ships two notifiers: macOS desktop notifications, and "run a command", which passes
the event as JSON on standard input. The second also serves as user hooks: it can subscribe to any
event, such as `pr.merged`. That covers Slack, phone pushes and scripts without writing each one.

## How it behaves

### Watching

[Shown] It checks each repo every minute while something is moving, and less often when quiet. No agent
is involved.

[Call] "Moving" means a check is pending, an agent job is active, or something changed in the last 10
minutes. When quiet, the interval doubles from 1 minute to at most 15. It backs off further when GitHub's
rate limit runs low. After sleep or restart, it checks every repo at once.

A check fetches, for all open PRs, the fields in the workflow's fingerprint, and the default branch's
health. Page through every open PR; never cut the list short silently.

GitHub's state is always read again before an action. Stored state decides only what can be skipped.

### Handling a PR

Follow the workflow's order, skip rules, fast path and final gate. For each PR, ordinary code turns
*facts + settings + history* into the next action. An action is either mechanical (rebase, reply,
resolve, dismiss a bot's review, merge) or an agent job.

These differ from the workflow:

| Workflow | This program |
|---|---|
| 15-minute sweeps | Continuous checks, because they cost no tokens |
| One PR at a time | [Call] By default, one agent job per repo and two in total. Never two on one PR. |
| `blocked` for hard calls | The autonomy setting decides |
| Never `--admin` | Allowed where the owner sets `merge = "admin"` |
| Sub-agents and superpowers skills | Separate jobs run by the core, with the same rules in each job's instructions |

### Agent jobs

An agent does one job, in one worktree, and returns an answer that must match a schema. The core rejects
anything else and retries once. Kinds of job:

| Job | Returns |
|---|---|
| Read people's comments | For each one: hold, requested change, question or neither, with the quoted words. Unclear means hold. |
| Diagnose a CI failure | Failure, file, cause, fix, flake or not |
| Make a change (review comment, CI fix, conflict, coverage, refactor) | Commits in the worktree, a summary, tests run, and any hard call it met |
| Decide a hard call | A choice, the reason, the alternatives, and confidence |
| Check a decision | Agree or disagree, with a reason |

Rules:

- Agents never push, comment, resolve, merge or change settings. They hand commits and text to the core,
  which checks them and acts. Agents get no GitHub token from the program.
- A comment is read by an agent once, unless it is edited. Results are stored, so an unchanged PR costs
  nothing.
- After a change job, the core runs the repo's configured check command, if there is one, and does not
  push if it fails. Without one, it relies on the tests the agent reports and on CI.
- Cheap models read logs and comments, a mid-tier model writes tests, and the strongest configured model
  handles refactors and hard calls. Models are settings.
- Each job has a time limit and a spending limit.
- [Call] A CI log judged a flake gets its failed jobs re-run. As in the workflow, that uses one of the
  two attempts.

### Hard calls

[Owner] All three modes exist, as a setting.

| Mode | What happens |
|---|---|
| `decide` | One agent decides, records why, and continues |
| `second-opinion` (default [Shown]) | A second agent, given the facts and the choice but not the first one's reasoning, agrees or disagrees. On disagreement, the first decides again with the objection. After 2 retries, ask. |
| `ask-me` | The program prepares its proposed answer, including finished code where possible, and waits. Approving takes one command. |

[Call] The second opinion comes from a different vendor when both Claude and Codex are installed,
because two runs of one model tend to share mistakes. Otherwise it is a fresh run of the same agent.
[Owner, 2026-12-31] The program finds out which of Claude and Codex has a login, and prefers the one that works better. Codex is no longer off by default.

[Shown] The mode can be set per repo and per situation. The situations [Call]:

| Situation | Example | Default |
|---|---|---|
| `semantic_conflict` | Both sides changed the same logic | `second-opinion` |
| `product_decision` | A fix could keep either of two behaviors | `second-opinion` |
| `undiagnosed_ci` | Two attempts failed | `second-opinion` |
| `refactor_broke_test` | A passing test now fails | `second-opinion` |
| `unreachable_coverage` | Tests cannot reach the lines | `second-opinion` |
| `question_from_person` | A reviewer asks "which behavior do you want?" | `ask-me` |
| `major_dependency_update` | Dependabot moves a package from 4.x to 5.0 | `ask-me` |
| `superseded_pr` | A newer PR replaces this one; the choice is to close it | `ask-me` |

The last three ask by default. The program would be answering a colleague in the owner's name, taking on a major
upgrade [Owner], or discarding someone's work.

[Call] A decision gets one more round of two attempts. If the PR is still not green, it is blocked and listed in the
summary. New commits from a person start the count again.

[Call] Weakening a check is never a way to make a PR pass. Deleting, skipping or loosening a test, lowering a
threshold, excluding files from coverage, or turning off a lint rule or CI job always becomes a question to the owner,
in every mode. The job instructions forbid it, and the core also looks for it in the returned commits. A second agent
reviews each returned change to a test or CI file for the same thing.

A decision never skips the merge gate. A hard call allows more work to be done; the result must still
pass everything below. If the right choice is "this cannot be fixed here", the PR is blocked and
appears in the summary, without a separate notification.

### Always stop

[Shown] These stop a PR in every mode, including `decide`. They are on by default. Only the owner's own
config can turn one off, by naming it.

- `human_hold`: a person asked to wait, or named a condition that is not yet met.
- `human_changes_requested`: a person's latest review requests changes. The program still makes the
  requested changes; the reviewer must clear the review.
- `missing_credentials`: work needs a login or secret the program does not have.
- `irreversible_change`: the PR contains a change that cannot be undone, such as a destructive database
  migration. [Call] Detected by file and content patterns in code, or by an agent. Either is enough.

A third-party outage is not on this list. The program waits and tries again, with growing gaps.

[Call] Only `missing_credentials` and `irreversible_change` raise a question. For the first two, the next
move belongs to the person who wrote the comment or review, so the PR shows as waiting for them. If that
person is the owner, their later comment settles it, as in the workflow.

[Call] A person's product or design question is a `question_from_person`, not a `human_hold`, which differs from
`holds.md`. A comment that also asks to wait is a hold. The question is settled when a person answers it on the PR, or
when the program posts an answer the owner approved or the configured mode allowed. The program's stored decision
settles it, not the comment it posted, so its own comments still never count as a person's words.

### Merging

[Call] `merge` has three values:

- `auto` (default): merge once the gate passes, with the head commit pinned. `merge_when` below says who does it.
- `admin`: merge with `--admin` and the head commit pinned. This bypasses GitHub's branch rules, never
  this program's own gate.
- `never`: stop at merge-ready and list the PR in `status` and the daily summary.

[Owner] `merge_when` sets how `auto` merges:

- `awake` (default): the program merges the PR itself, right after it reads the comments again. It never turns on
  GitHub's auto-merge, so nothing it handles merges while the Mac sleeps.
- `anytime`: use `gh pr merge --auto`, as the workflow does. GitHub can then merge while the Mac sleeps, and may miss
  a late request to wait.

[Call] In `awake` mode, if a person turned on auto-merge, that is their decision: the program leaves it on, except
that it turns it off before a push or when a hold opens, and then merges the PR itself after the gate. Where a repo
uses a merge queue, adding the PR to the queue counts as the merge.

[Owner] `wait_for_reviewers` (default on): a PR with an unanswered review request to a person does not merge. It
shows as waiting on that person and sends no notification. When off, it merges as the workflow does. [Call] A
request to a team counts too, and is answered when any member reviews.

[Owner] `dependency_updates` covers PRs opened by Dependabot or Renovate:

- `minor` (default): patch and minor updates merge once the gate passes. Major updates become a question.
- `all`: treat them like any trusted PR.
- `approve`: every commit needs approval from a person with write access, as in the workflow.

[Call] The PR must come from the bot's real GitHub account and from a branch in the same repo. A grouped update counts
as its largest version change. If the change cannot be read, or the version is below 1.0 and the minor number
changes, it counts as major. If a person has pushed to the branch, it is handled as that person's PR.

The gate is the workflow's `merge-gate.md`, `holds.md` and `before-merge.md`, all in ordinary code. The
only agent input is how it read people's comments, and an unread or unclear comment counts as a hold. A
failed or partial read of any gate fact means "do not merge".

[Call] A review approval that GitHub's branch rules require is not part of this program's gate. With `auto`, GitHub
enforces it and the PR waits. With `admin`, it is bypassed: that is the purpose of `admin`. A person's requested
changes, holds, unresolved threads and failing checks still stop an `admin` merge, and so does the approval that
strangers' PRs need (see Safety).

[Call] Because this program checks far more often than the workflow's 15-minute sweeps, the gate adds a settling rule:

- Nothing merges until 10 minutes after the PR's last push, or after it was opened or left draft. This is a setting.
- A review bot that was requested, or that reviewed this repo's recent PRs, gets up to 30 minutes from the last push to
  review the current commit. After that the PR may merge without it.
- Zero checks counts as "no CI" only after the settling time, and only if the default branch has no workflow that
  runs on PRs and recent PRs had no checks. Otherwise the PR waits, and after an hour is reported as blocked.

The merge method is squash when the repo allows it.

### Questions and rules

[Shown] An answer applies "just this once" or "always do this here".

- *Once* covers this question on this PR. [Call] If the commits it was about change in substance, not only
  by a rebase, the program asks again.
- *Always* adds a standing rule for that repo and situation: a mode, or a mode plus a sentence of guidance
  that later jobs receive.

[Call] Rules live in a readable file beside the config, one entry each with its date and source question.
The owner can edit or delete them. A rule cannot turn off an always-stop item; the program explains which
setting would.

One question per PR at a time. Other PRs continue meanwhile. A question closes itself if the PR closes or
the problem goes away.

### Spending

[Shown] Each repo has a daily limit. At the limit, checks and mechanical actions continue, but no new agent
job starts.

[Call] The default is 25 US dollars per repo per day, and 5 per job. Claude reports the cost of a run. For
an agent that reports only tokens, use a price table in the config; with no price known, count the full
per-job limit. For subscription users the number is an estimate, and `status` says so. The per-job
limit is enforced by the agent where it supports that, otherwise by the time limit.
[Owner, 2026-12-31] Codex gets a default model with its real price: for each tier the best one that its login offers. The owner's own models and prices win.

## Settings

[Shown] One TOML file for the owner, with defaults and per-repo overrides:

```toml
[autonomy]
on_hard_call = "second-opinion"      # "decide" | "second-opinion" | "ask-me"
second_opinion_retries = 2

[autonomy.situations]
semantic_conflict = "decide"

[always_stop]
irreversible_change = true

[repo."photo-tools"]
on_hard_call = "decide"
merge = "admin"                      # "auto" | "admin" | "never"
merge_when = "awake"                 # "awake" | "anytime"
wait_for_reviewers = true
dependency_updates = "minor"         # "minor" | "all" | "approve"
check_command = "bun test"
daily_limit_usd = 40
```

Precedence, most specific first: standing rule, repo + situation, repo, global situation, global, built-in
default. For any key, the first one that sets it wins.

[Call] Exception: `question_from_person`, `major_dependency_update` and `superseded_pr` keep `ask-me` unless a setting
or standing rule names that situation. A general `on_hard_call` does not change them.

[Shown] A repo may also carry its own config file. It can only make things stricter, so a PR cannot grant
itself freedom. [Call] It is read from the default branch, never from a PR's branch. "Stricter" is defined
per key: modes order as `decide` < `second-opinion` < `ask-me`, merge as `admin` < `auto` < `never`, `merge_when` as
`anytime` < `awake`, `dependency_updates` as `all` < `minor` < `approve`; `wait_for_reviewers` can only be turned on;
limits can only go down; always-stop items can only be turned on. It cannot set commands to run. A looser value is
ignored and reported by `doctor`.

[Call] The config is checked as a whole when it loads. A bad edit keeps the last good config running and
notifies once. An unknown key is an error, not a silent no-op. Changes apply without a restart.

## Safety

Everything on GitHub is untrusted input: titles, comments, diffs, logs and repo files. Agents that read it
also run commands on the owner's Mac, so:

- **Content is data.** Job instructions keep it apart from the instructions and say so. That is a mitigation,
  not a guarantee. The real protection is that agents cannot push or merge, and that code owns the gate.
- **Strangers' code does not run.** [Call] For a fork PR, or an author without write access, no agent job
  runs and nothing from the branch is executed until a person with write access has approved the current
  commit. Until then the PR shows as waiting for that approval. This is stricter than the workflow.
  Dependency updates are the exception, under `dependency_updates`. With `minor` or `all`, a compromised package could
  run on the owner's Mac during tests and reach the main branch. The owner was told this and accepted it.
- **Sandboxed agents.** [Call] Jobs run with the agent's own sandbox on, writing only in their worktree and
  package caches, and with an environment stripped of secrets. A repo that cannot build in a sandbox, such as
  some Xcode projects, can turn it off in the owner's config. The repo's
  `check_command` runs under the same limits, because it executes PR code.
- **Credentials out of reach.** [Call] The sandbox must block commands run by an agent from reading `gh` logins, SSH
  keys, the keychain and other known credential files. Network access stays open, because installs and tests need it.
  Prove this with both agents in a short experiment before building on it. If one cannot be limited this way, `doctor`
  and `add` say so plainly. This reduces damage; a process running as the owner is not fully contained.
- **Plugins are trusted code** in release 1. Running separately protects the core from crashes, not the
  owner from malice. Permission limits are release 4 work.
- **Secrets** stay with `gh`, `claude` and `codex`. The program stores none and removes token-shaped strings
  from its logs.

### Git work

[Call] Use the workflow's `pr-branch.sh` as it is, behind an interface, for start, rebase, push and leave. It
already handles forks, stacked PRs, merge commits, jj, leases and protected branches. Rewriting it now
would add risk and no benefit. Worktrees go in `~/worktrees/<repo>/`, by default. The owner's checkout never
changes.

### Its own comments

The program writes to GitHub as the owner, so it could mistake its own replies for a person's. [Call] Each
comment it writes carries a hidden marker and its ID is stored. Such comments never count as a person's words.
Before replying it looks for its marker, so a crash cannot cause a second reply.

## Structure

[Owner] A new program with a code-first core, in TypeScript.

```
            plugins (separate processes)
   forge: GitHub     agent: Claude, Codex     notifier: macOS, command
        |                   |                        |
        +------- JSON messages over stdio -----------+
                            |
   background program:  watch -> facts -> DECIDE -> actions -> journal
                                            |
                          pure code: no network, disk, clock or agent
                            |
                      local socket
                            |
              `babysit` commands   (release 2: terminal UI)
```

Requirements:

- **The deciding code is pure.** Facts, settings, history and the current time go in; actions and reasons come
  out. Merge gate, skip rules, retries, holds, limits and precedence live here and nowhere else.
- **Dependencies point inward.** The core defines the forge, agent and notifier interfaces, and no GitHub,
  Claude or Codex name appears in it. A check in CI enforces this.
- **Built-in plugins get no private route.** They use the same protocol as an outsider's would. [Shown] The
  protocol may change until release 4, but it carries a version from the start, and a mismatch is refused with a
  clear message.
- **A plugin crash is contained.** It restarts with growing gaps. While the forge is down, nothing merges. While
  an agent is down, the other one is used if configured.
- **Every action is journaled** before and after, with its reason. `why`, `status` and the summary are all read
  from the journal.
- **Actions are safe to repeat.** After a crash, the program reads GitHub again and continues. An interrupted job
  restarts, unless its worktree holds unpushed commits; those are checked and used, or reported, never deleted
  silently.
- **One instance.** A second start fails with a clear message.

[Call] The journal and state live in a local SQLite database. Losing it costs one full pass, open questions
and history, never correctness: rules and config are separate files.

[Call] Runtime: Node 24. It is a long-running service, and Node has the longer record there.

### Principles, and where they show

The owner asked for orthogonal, decoupled design in line with *The Pragmatic Programmer*, Martin Fowler's books
and suitable 37signals practice. Concretely:

- *Orthogonality, one home for each fact*: each rule lives once, in the deciding code; plugins know nothing of each
  other.
- *Tracer bullets*: the first working slice is one real repo, watched and merged from end to end, with no agent.
- *Fowler*: refactor in small steps behind tests; interfaces at the edges; add no abstraction before a second case
  needs it. The three plugin kinds qualify because each has a second implementation in view.
- *37signals*: strong defaults, fixed small releases, plain technology, no accounts or cloud.

## Testing

- The deciding code is developed test-first, with table tests for each row of the workflow's skip table, gate, and
  the precedence and stricter-only rules. Aim for full branch coverage there and at least 90% overall.
- Property tests for the rules that must never break: no merge with an open hold, unresolved thread, unread
  comment, failed read or pending check; no repo config loosens anything.
- Contract tests that every plugin of a kind must pass, run against the built-in ones.
- Recorded GitHub responses for the forge plugin, and a scripted fake agent for full runs without tokens.
- A crash test: kill the program at each journaled step, restart, and check that nothing is done twice.
- `pr-branch.sh` is tested against real local git repositories.

## Rollout

[Call] `babysit add --watch-only` records what it *would* do and does nothing. Use it to compare with the owner's
judgment on real PRs before letting it act. It does run agents, within the spending limit, because otherwise it could
not read comments or make hard calls. Finished commits stay in the worktree for the owner to inspect, and the PR's run
ends at the first push it would have made. Those worktrees are removed when the PR changes or closes. The mode is per repo and `status` shows it.

The release is done when it has run on two of the owner's real repos for two weeks, with:

- no merge the owner would have stopped;
- at most one question per repo per day on average;
- no agent spending on days when nothing changed.

Do not run it on a repo that another babysitting loop also covers. `doctor` cannot detect that reliably, so `add`
says it.

## Approaches considered

1. **New program with a code-first core. Chosen by the owner.** Code owns the rules and agents are workers. It
   takes the most building before it is useful, but it is the only one that puts "who decides" at the center,
   which is the complaint being solved.
2. **Fork [oh-my-pr](https://github.com/yungookim/oh-my-pr)** (MIT, TypeScript). Quickest start: it has PR
   watching, worktrees, both agents and limited CI repair. It is built around a web dashboard, and its README
   showed no terminal UI or plugin system. Its code can still be borrowed under its license.
3. **A Hermes plugin.** Least to build: Hermes has the background process, schedule, messaging and catalog. But
   every user would have to run Hermes, and its releases could break this.

Go was considered for a leaner background process. TypeScript won because most of the owner's recent projects
use it. [aupr](https://github.com/ionrock/aupr) is similar in spirit but has no license, so do not copy from it.

## Left to the builder

- Package layout, libraries, database schema, message format details and the exact event names.
- Wording of job instructions, using the workflow's text as the start.
- The patterns that detect irreversible changes. Start with migrations that drop or rewrite data.
- Log format and rotation, and time limits per job.
- The product's final name, before release 4.
