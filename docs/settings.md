# Settings

babysit works without any settings. Everything here is a change to a default.

You edit two files in `~/.config/babysit`, and babysit writes the third one:

| File | What is in it |
|---|---|
| `config.toml` | Your settings, for all repos and for single ones |
| `rules.toml` | [Rules](#rules) from answers that you gave with `--always`. You can edit and delete them |
| `repos.toml` | The repos that are watched. Use `babysit add`, `remove`, `pause` and `resume` instead of editing it |

A change applies by itself within seconds. The files are checked as a whole. If one is wrong, all of the last good config stays in
force, and you get a notification. A key that does not exist is an error, so a typo is never ignored in silence. `babysit doctor` names
each problem.

```toml
# ~/.config/babysit/config.toml
[autonomy]
on_hard_call = "second-opinion"

[autonomy.situations]
semantic_conflict = "ask-me"

[defaults]
daily_limit_usd = 10

[repo."octo/app"]
check_command = "pnpm install --frozen-lockfile && pnpm test"
merge = "never"

[repo."octo/site"]
on_hard_call = "decide"
situations = { product_decision = "ask-me" }
always_stop = { irreversible_change = false }
```

## Hard calls

A hard call is a decision that the rules do not make: two sides changed the same logic, or two attempts to repair a check failed.
There are three modes:

| Mode | What happens |
|---|---|
| `"decide"` | One agent decides, writes down why, and goes on |
| `"second-opinion"` | Another agent run looks at the decision, without the reasons of the first one. If it disagrees, the first one decides again. After the retries, you are asked |
| `"ask-me"` | babysit prepares a proposal, if possible with finished code, and waits for you |

If two agents may work, the second opinion comes from the one that did not decide. Otherwise, or if that one has `use = "auto"` and failed at it, it is a new run of the same one.

No mode skips the checks before a merge. Making a check easier to pass is a question to you in every mode, and no setting changes that.

### `[autonomy]`

| Key | Values | Default | Meaning |
|---|---|---|---|
| `on_hard_call` | `"decide"`, `"second-opinion"` or `"ask-me"` | `"second-opinion"` | The mode for all situations that have none of their own. It does not change the last three of the next table: only naming them does |
| `second_opinion_retries` | a whole number from 0 | `2` | How often the first agent may decide again after an objection, before you are asked |

### `[autonomy.situations]`

| Key | Values | Default | When |
|---|---|---|---|
| `semantic_conflict` | a mode | `"second-opinion"` | The PR and its base branch changed the same logic |
| `product_decision` | a mode | `"second-opinion"` | The product would behave differently, depending on the repair |
| `undiagnosed_ci` | a mode | `"second-opinion"` | Two attempts to repair a check failed |
| `refactor_broke_test` | a mode | `"second-opinion"` | A test that passed before a refactor now fails |
| `unreachable_coverage` | a mode | `"second-opinion"` | More coverage is needed, but tests cannot reach the lines |
| `question_from_person` | a mode | `"ask-me"` | Somebody asked what you want. In the other modes, an agent answers in your name |
| `major_dependency_update` | a mode | `"ask-me"` | Dependabot or Renovate offers an update that may break things. One that cannot be read counts as that |
| `superseded_pr` | a mode | `"ask-me"` | A newer PR says that it replaces this one. The question is whether to close this one |

For the last two, your answer counts, not the advice of the agent: approve takes the update or closes the PR also if the agent
advised against it. [What each answer does](../README.md#what-an-answer-does).

## Always stop

These stop a PR in every mode, also with `"decide"`. Only your own `config.toml` can turn one off, by naming it. A rule cannot.
Without the stop for a missing login, the PR still waits, but there is no question.

### `[always_stop]`

| Key | Values | Default | What stops the PR |
|---|---|---|---|
| `human_hold` | `true` or `false` | `true` | A person asked to wait, in a comment or [on the PR itself](#requests-to-wait-on-the-pr-itself). A comment whose meaning is not clear counts as that. With `false`, a request to wait in a review thread still stops the PR until somebody resolves the thread |
| `human_changes_requested` | `true` or `false` | `true` | The latest review by a person requests changes. babysit makes them, but the reviewer has to clear the review |
| `missing_credentials` | `true` or `false` | `true` | Work needs a login or secret that babysit does not have. You are asked. With `false` you are not: the PR is blocked, and `status` and the summary say what is missing. Add it, and then run the failed check again or push a commit |
| `irreversible_change` | `true` or `false` | `true` | The PR has a change that cannot be undone, such as a migration that deletes data, or one that is too long to be judged. You are asked, last of all. A refusal lasts until the code of the PR changes, also if you turn this off later |

### Requests to wait on the PR itself

babysit finds these without an agent. They count as a person who asked to wait, and they stop the merge until they are gone:

- **The title** has "do not merge", "don't merge" or "DNM" in it, or begins with "WIP". Upper and lower case are the same. So the
  title "fix: do not merge empty rows" waits too, until you change it.
- **A label** is one of [`hold_labels`](#defaults). `Do Not Merge` and `do_not_merge` are the same as `do-not-merge`.
- **A line of the description** begins with "do not merge", "don't merge" or "DNM". What stands in an HTML comment does not count.
  In a list of tasks, `- [x] Do not merge` asks to wait, and `- [ ] Do not merge` does not. The description of a dependency
  update is not looked at, because it has the release notes of others. Use the title or a label there.

**The rest of the description is not read.** "Merge only after the migration on Friday" stops nothing there. Say it in a comment, or
add a label. GitHub's auto-merge is turned off for such a PR, also if somebody else turned it on.

## Settings of a repo

`[defaults]` is for all repos, and `[repo."owner/name"]` for one. Both take the keys of this table, and also those of
`[autonomy]`: `on_hard_call`, `second_opinion_retries`, and the tables `situations` and `always_stop`.

The short name `[repo."app"]` works too, unless you watch two repos with that name. Do not set the same key in
`[defaults]` and in `[autonomy]` or `[always_stop]`: that is an error.

### `[defaults]`

| Key | Values | Default | Meaning |
|---|---|---|---|
| `merge` | `"auto"`, `"admin"` or `"never"` | `"auto"` | `"auto"` merges when nothing is open. `"admin"` does the same with `gh pr merge --admin`: it goes past the branch rules of GitHub, such as a required approval, but not past babysit's own checks. `"never"` leaves the merge to you |
| `merge_when` | `"awake"` or `"anytime"` | `"awake"` | For `merge = "auto"`. `"awake"`: babysit merges by itself, right after it read the comments again. `"anytime"`: it uses GitHub's auto-merge, so a PR can merge while the Mac sleeps, and a late request to wait can be missed. In a repo with a merge queue, that is so with both values |
| `wait_for_reviewers` | `true` or `false` | `true` | Whether a PR waits for each person and team that was asked for a review |
| `hold_labels` | a list of labels | `["do-not-merge", "dnm", "wip", "work-in-progress", "hold", "on-hold", "blocked"]` | A PR with one of these labels does not merge. Your list takes the place of the default one. The file of a repo can only add labels to it |
| `dependency_updates` | `"minor"`, `"all"` or `"approve"` | `"minor"` | For PRs by Dependabot and Renovate. `"minor"`: small updates merge, and major ones are a question. `"all"`: major ones merge too. `"approve"`: each commit needs an approval by somebody with write access |
| `check_command` | a command for the shell | none | Runs before a change by an agent is pushed. See [below](#the-check-command) |
| `daily_limit_usd` | a number from 0 | `25` | What agents may cost in this repo on one day. At the limit no new agent job starts. Everything without an agent goes on |
| `job_limit_usd` | a number from 0 | `5` | What one job may cost. A job that only reads and used all of it is not repeated: the PR is blocked until it or your settings change. After another failure that cost money, that is so the second time |
| `settle_minutes` | a number from 0 | `10` | No merge until so long after the last push, or after the PR was opened or left draft |
| `bot_review_wait_minutes` | a number from 0 | `30` | How long after a push the PR waits for the review of a bot that usually reviews here |
| `sandbox` | `true` or `false` | `true` | Whether jobs that change code, and the check command, run in a sandbox. See [below](#without-a-sandbox) |

With `"minor"` and `"all"`, the new version of a package runs on your Mac in tests, before any person has looked at it.

### The check command

- It runs in the worktree of the PR, which has only what git has. So it also has to install what it needs.
- **If it fails, the change is not pushed, also if the command failed before the change.** babysit does not compare the two. The one
  exception is a refactor that prepares a repair: it may go on if the command failed before it, but the repair after it has to pass.
- It may take an hour. After that it is ended, and counts as failed.
- **It must not change the git data of the worktree**, such as with `git commit` or `git switch`. The change is then thrown away,
  and the try counts as failed. A new one starts in a new worktree. After the last one, the PR is blocked, and the reason names the command.
- It runs with your user, in a sandbox, and with almost no environment. It cannot read logins, so a private registry does not work.
- **It can write to the [package caches](#sandbox) in your home folder.** So the code of a PR could spoil a cache that your other projects use.
- It does not run for a rebase without conflicts. The CI looks at that.
- Your git hooks do not run on the commits and pushes of babysit. If a hook checks something that matters, put it in here.

### Without a sandbox

Some projects cannot be built in a sandbox, such as some Xcode projects. With `sandbox = false`, jobs that change code, and
the check command, run with all your rights. They can read your logins. **There is then no protection from leftover processes**:
babysit ends only what is in the process group of the job, and after a crash of babysit nothing. Use it only for repos whose
authors you trust like yourself.

## All repos together

### `[jobs]`

| Key | Values | Default | Meaning |
|---|---|---|---|
| `total` | a whole number from 1 | `2` | How many agent jobs may run at the same time |
| `per_repo` | a whole number from 1 | `1` | How many of them in one repo. There is never more than one for a PR |

### `[summary]`

| Key | Values | Default | Meaning |
|---|---|---|---|
| `at` | `"HH:MM"` | `"09:00"` | When the daily summary comes, or as soon as the Mac is awake after that. The time zone is the one in which babysit was started. After a trip, run `babysit install` |

### `[sandbox]`

What code of a PR may touch, besides what babysit knows. Only your own config can say this, never a file in a repo. It is for
jobs that run in the sandbox and for the check command, and an edit is in force for the next one.

| Key | Values | Default | Meaning |
|---|---|---|---|
| `caches` | a list of folders | none | More package caches that jobs which change code, and the check command, may write to |
| `closed` | a list of files and folders | none | More files with logins that no job and no check command may read |

```toml
# ~/.config/babysit/config.toml
[sandbox]
caches = ["~/Library/Caches/deno"]
closed = ["~/.gradle/gradle.properties", "~/.config/acme"]
```

A path begins with `~/` or `/`, and has no `..` and none of `* ? [ ] ( ) { } ! \`.

**A cache that installs need and that is not open makes the check command fail**, and then good changes are thrown away. These are
always open if they exist:
`~/Library/pnpm/store`, `~/Library/Caches/pnpm`, `~/.npm/_cacache`, `~/Library/Caches/Yarn`, `~/Library/Caches/pip`,
`~/.cargo/registry`, `~/.cargo/git`, `~/go/pkg/mod`, `~/Library/Caches/go-build`, `~/.gradle/caches`,
`~/Library/Caches/org.swift.swiftpm`, `~/Library/Caches/CocoaPods`, `~/.bun/install/cache`, `~/.cache/uv`,
`~/.yarn/berry/cache`.
Yours is left out, without a message, if it does not exist, or if it has a closed file in it or is in a closed folder.

**Always closed** are the keychain and these files and folders:
`~/.ssh`, `~/.config/gh`, `~/Library/Keychains`, `~/.aws`, `~/.netrc`, `~/.npmrc`, `~/.docker/config.json`, `~/.gnupg`,
`~/.git-credentials`, `~/.codex/auth.json`, `~/.claude/.credentials.json`, `~/.config/git/credentials`, `~/.config/gcloud`,
`~/.azure`, `~/.kube/config`, `~/.terraform.d`, `~/.terraformrc`, `~/.config/doctl`, `~/Library/Application Support/doctl`,
`~/.vault-token`, `~/.pgpass`, `~/Library/Application Support/com.vercel.cli`, `~/.config/configstore/firebase-tools.json`,
`~/.supabase/access-token`, `~/.netlify`, `~/Library/Preferences/netlify`, `~/.wrangler`, `~/Library/Preferences/.wrangler`,
`~/.fly/config.yml`, `~/.railway/config.json`, `~/.config/glab-cli`, `~/Library/Application Support/glab-cli`, `~/.pypirc`, `~/.cargo/credentials`,
`~/.cargo/credentials.toml`, `~/.yarnrc.yml`, `~/.gem/credentials`, `~/.local/share/gem/credentials`, `~/.config/babysit`,
`~/.local/state/babysit`, `~/.zshenv`, `~/.zprofile`, `~/.zshrc`, `~/.zlogin`, `~/.bash_profile`, `~/.bash_login`,
`~/.bashrc`, `~/.profile`, `~/.config/fish`.
Everything else in your home folder can be read, such as the settings of Maven, Gradle and pip, which can have a password in
them. Close them here if yours do. A tool then cannot read them either.

### `[worktrees]`

| Key | Values | Default | Meaning |
|---|---|---|---|
| `dir` | a folder | `"~/worktrees"` | Where worktrees go. Each repo has a folder of its own in it |

## Agents

You need no entry here. babysit finds out by itself which of Claude and Codex is installed and logged in:

- **One can be used:** it does all jobs, and gives the second opinions too. You hear nothing of the other one. Only a
  refusal of its service during a job, such as a usage limit, is told.
- **Both can be used:** one does the work, and the other one gives the second opinions. The other one also takes over a job for which the
  first one has no login or no service, and one at which the first one failed.
  If an agent fails at a second opinion, a new run of the one that did the work gives it.
- **None can be used:** the PRs that need an agent wait. You are told once, with the command for each login.

**Which one does the work:** Claude, unless it fails clearly more often than Codex. babysit looks at the last 6 runs of each agent in the last 24
hours. A run counts as failed if the login or the service refused it, if the agent crashed, gave no usable answer or took too long. An
agent with at least 2 failed runs more than the best one comes after it. It gets its place back when its failed runs are
older than a day, or when newer ones went well. `babysit doctor` and `babysit status --json` say who does the work, and why. `babysit status` says it
only if it is not the usual one.

To choose yourself, add an entry. An agent with an entry takes the defaults for what the entry does not say.

```toml
# ~/.config/babysit/config.toml
[[agent]]
name = "claude"
models = { cheap = "haiku", mid = "sonnet", strong = "opus" }

[[agent]]
name = "codex"
models = { strong = "gpt-6.2-sol" }
prices = { strong = { in = 2, out = 10 } }
```

What `use` means:

- `"auto"`: babysit chooses, as above.
- `"off"`: the agent never runs.
- `"second-opinion"`: it only looks at the work of another agent. It says whether it agrees with a decision, and whether a change makes a
  check easier to pass. It never changes files.
- `"everything"`: it may do all jobs. It comes before each agent with `"auto"`, however its runs end, and you are told when it cannot
  be used. If two agents have it, the first one in the file does the work.

**What Codex can read:** when it was tested, nothing in its settings stopped it from reading the environment of your other running
programs. Tokens are often there. Codex has a shell in every job, so that is also true for jobs that only read, and so for
`"second-opinion"` too. The code or the text of a PR could make it do that, and send the tokens away. With Claude, this was closed in the
same test. If you do not accept this, turn Codex off, also if Claude is the one that works:

```toml
# ~/.config/babysit/config.toml
[[agent]]
name = "codex"
use = "off"
```

### `[[agent]]`

| Key | Values | Default | Meaning |
|---|---|---|---|
| `name` | `"claude"`, `"codex"`, or the name of a `[[plugin]]` | must be set | Which agent this is about |
| `use` | `"auto"`, `"off"`, `"second-opinion"` or `"everything"` | `"auto"` for claude, `"auto"` for codex, must be set for a plugin | What it may do |
| `models.cheap` | the name of a model | `"haiku"` for claude, [by login](#models-and-prices-of-codex) for codex, none for others | For reading comments, and for the first look at a log |
| `models.mid` | the name of a model | `"sonnet"` for claude, [by login](#models-and-prices-of-codex) for codex, none for others | For most changes, for the second look at a log, and for the review of a change to a test or CI file |
| `models.strong` | the name of a model | `"opus"` for claude, [by login](#models-and-prices-of-codex) for codex, none for others | For refactors, hard calls, and the second opinion on a hard call |
| `prices.cheap` | `{ in = 1, out = 2 }` | [known for some models](#models-and-prices-of-codex) for codex, none for others | US dollars for a million tokens in and out |
| `prices.mid` | the same | [known for some models](#models-and-prices-of-codex) for codex, none for others | The same |
| `prices.strong` | the same | [known for some models](#models-and-prices-of-codex) for codex, none for others | The same |

Without a model, an agent of a `[[plugin]]` takes its own default.

Prices are for an agent that reports tokens and no dollars, such as Codex. Without a price, each of its runs counts with the full
limit of the job. In both cases babysit calls the sum an estimate.

Codex has no limit in dollars of its own, so only the time limit stops a run: 15 minutes for a job that reads, and 60 for one that
changes code.

### Models and prices of Codex

Which models Codex has depends on your login. babysit asks Codex for the list, and takes for each tier the first of these that is on it:

- `strong`: astra, sol, luna
- `mid`: sol, luna
- `cheap`: luna

Of each of these kinds it takes the first one of this table. The prices are US dollars for a million tokens in and out:

| Model | In | Out |
|---|---|---|
| `gpt-6.3-astra` | 8 | 40 |
| `gpt-6.2-astra` | 8 | 40 |
| `gpt-6-astra` | 10 | 50 |
| `gpt-6.2-sol` | 2 | 10 |
| `gpt-6.1-sol` | 2 | 10 |
| `gpt-6-sol` | 2 | 10 |
| `gpt-5.6-sol` | 5 | 30 |
| `gpt-6-luna` | 0.1 | 0.5 |
| `gpt-5.6-luna` | 0.2 | 1.2 |

They are those of the [price page of OpenAI](https://developers.openai.com/api/docs/pricing) on 2026-12-31, for requests of up to
272,000 tokens. Longer ones cost more, and tokens from the cache cost less. babysit looks at neither, so its sum can be too low or too
high. With a plan of ChatGPT you do not pay these prices, but the sum still counts for the daily limit.

`babysit doctor` and `babysit install` name the model of each tier. They also say if babysit knows only a luna model for
`strong` among those of your login: then the hard decisions and the second opinions of Codex can be weaker. Your login can still have
larger ones, because babysit leaves out some, such as the terra models.

Your own `models` and `prices` win. If you name a model of the table, you need no price. **If you name another model, set its price too.**
If babysit cannot read the list, or knows no model on it, Codex takes its own default and does not say which one that is. Without a price
of yours, each of its runs then counts with the full limit of the job. About 5 runs use up the default limit of a repo and day, and then
all PRs of the repo that need an agent wait until the next day. `babysit doctor` and `babysit install` name the tiers without a price.

babysit keeps the list for up to 6 hours in `~/.local/state/babysit`. It asks again after another login, and after Codex
refused a model that babysit chose. That job then goes on with the next model for its tier, and with the default of Codex only if none
is left. babysit does not choose a refused model again for up to 6 hours, or until the login changes.

Claude needs its login: `claude auth login`. Codex needs its own: `codex login`, which can also store an API key. A key in the environment
is not passed on.

## Notifications

Without any `[[notify]]`, you get desktop notifications. With one or more, only those are used. So name `macos` too if you
want to keep it.

```toml
# ~/.config/babysit/config.toml
[[notify]]
plugin = "macos"

[[notify]]
plugin = "command"
command = ["/opt/scripts/on-merge.sh"]
events = ["pr.merged"]
```

### `[[notify]]`

| Key | Values | Default | Meaning |
|---|---|---|---|
| `plugin` | `"macos"`, `"command"`, or the name of a `[[plugin]]` | must be set; without any `[[notify]]`, `"macos"` | Who tells you |
| `command` | a list: the program and its arguments | none | Only for the plugin `command`, which needs it. No shell reads it |
| `events` | a list of events | `"question.asked"`, `"limit.reached"`, `"program.problem"`, `"summary.ready"` | What it is told of |

The command gets one JSON object on its standard input, and has 30 seconds. It gets only `PATH`, `HOME`, `USER`, `LANG`, `TMPDIR` and
`SSH_AUTH_SOCK` of the environment.

```json
{"event":"pr.merged","title":"octo/app#12: pr.merged","body":"It is merged.","data":{"at":1798632000000,"repo":"octo/app","pr":12,"type":"pr.merged","reason":"It is merged","data":null}}
```

## The events

These are the ones that are of use for a notifier. A name that does not exist is reported, and never comes.

| Event | When |
|---|---|
| `question.asked` | A question waits for you |
| `question.answered` | You answered one |
| `question.closed` | A question is no longer needed |
| `limit.reached` | A repo reached its limit for the day. Once a day |
| `program.problem` | babysit cannot work, for example because a login expired. This one also stands for `repo.problem` and `config.invalid` |
| `repo.problem` | One repo cannot be checked or handled |
| `config.invalid` | A file of the config is wrong |
| `problem.over` | A problem is gone |
| `summary.ready` | The daily summary. The plugin `macos` shows its title only. The whole text goes to `command`, and to `babysit summary` |
| `pr.seen` | A new PR |
| `pr.merged` | A PR is merged |
| `pr.closed` | A PR is closed without a merge |
| `pr.blocked` | babysit cannot go on with a PR |
| `hard_call.decided` | An agent made a hard call |
| `request.noted` | Somebody whose requests start no work asked for a change |
| `default_branch.red` | The CI of the default branch fails |
| `default_branch.green` | It passes again |
| `merge.failed` | A merge did not work. It is tried again |
| `would.push` | Only watched: a finished change would be pushed |
| `would.merge` | Only watched: the PR would be merged |

Each action has its name, and the name with `.done` and `.failed`: `reply`, `resolve`, `dismiss_bot_review`, `rerun_failed`, `merge`,
`disarm`, `close`, `note_scope`, `refresh`, `job`, `work`, `ask` and `clean_up`.

## Plugins

See [plugins.md](plugins.md). Plugins are trusted code.

### `[[plugin]]`

| Key | Values | Default | Meaning |
|---|---|---|---|
| `name` | a name | must be set | How `[[agent]]` and `[[notify]]` call it |
| `command` | a list: the program and its arguments | must be set | How it is started |

## Rules

An answer with `--always` stores a rule in `rules.toml`: how to handle such cases in this repo from now on. If two rules are about the
same, the later one counts.

```toml
# ~/.config/babysit/rules.toml
[[rule]]
id = "rule-q1a2b3c4d"
repo = "octo/app"
situation = "semantic_conflict"
mode = "decide"
guidance = "Keep the behavior of the base branch."
date = "2026-12-30"
question = "q1a2b3c4d"
```

### `[[rule]]`

| Key | Values | Default | Meaning |
|---|---|---|---|
| `id` | a text | must be set | Its name. Each one only once |
| `repo` | `"owner/name"` | must be set | Where it counts |
| `situation` | one of `[autonomy.situations]` | must be set | For which hard calls |
| `mode` | a mode | must be set | What to do then |
| `guidance` | a text | none | A sentence that the agents get for such cases. From an answer with `--instead` |
| `date` | `"YYYY-MM-DD"` | must be set | When you answered |
| `question` | a text | must be set | The ID of the question that you answered |

A rule cannot turn off a stop of `[always_stop]`, and there is none for a change that makes a check easier to pass.

## Which one counts

For the mode of a hard call, from the first to the last: a rule, the situation in the table of the repo, `on_hard_call` in the table of the repo, the
situation in `[autonomy.situations]`, `on_hard_call` in `[autonomy]`, the default. For everything else: the table of the repo, `[defaults]`, the default.

## The file in the repo

A repo can have a file `.babysit.toml` with the keys of `[defaults]`. It can only make things **stricter** than your own config.
A looser value is ignored, and `babysit doctor` names it. babysit reads the file from the default branch, never from a PR.

```toml
# .babysit.toml
merge = "never"
settle_minutes = 60
always_stop = { human_hold = true }
```

- From loose to strict: `"decide"`, `"second-opinion"`, `"ask-me"`. `"admin"`, `"auto"`, `"never"`. `"anytime"`, `"awake"`. `"all"`, `"minor"`, `"approve"`.
- `true` is stricter than `false`. Limits and retries can only go down, and the two waiting times only up.
- `check_command` is always ignored there, because a repo must not say what runs on your Mac.
- If the file is wrong, its last valid version stays in force. If there was none yet, nothing merges until it is valid.
