# babysit

babysit is a background program for macOS that keeps the open pull requests of your GitHub repos moving until they can
merge. It looks at them again and again, does what is routine by itself, and asks you only when a decision is yours.

**State of this release:** it is tested against stand-ins for GitHub and for the agents. In a small
test repo on real GitHub it has repaired a failing test, made a change that a comment asked for and replied to it, resolved a
conflict, merged four PRs, and held another one because a comment asked it to wait. There was no trial on real repos yet. Start with [watch-only](#try-it-first-without-letting-it-act).

## What it does

It looks at **every open PR** of a repo that you add, not only at yours. For each one it:

- rebases the branch when that is needed, and has an agent resolve conflicts;
- reads the logs of failed checks, has an agent repair the cause, and pushes the repair;
- reads new comments, makes the changes that were asked for, and replies;
- closes the threads that are done, and dismisses a bot's review when all it asked for is done;
- merges the PR when nothing stands against it.

It writes on GitHub with your login, so its comments, pushes and merges carry your name.

Looking costs no money: that part is ordinary code. Agents (Claude Code and Codex, whichever has a login) work only when a
PR needs reading, thinking or a change. By default they may cost 25 US dollars per repo and day. Claude reports what a run cost. For
Codex, babysit [estimates it](docs/settings.md#models-and-prices-of-codex) from the tokens and the list price of the model, which it chooses
from those that your login offers.

While something moves, it looks at a repo every minute. When a repo is quiet, the gaps grow to at most 15 minutes. While
the Mac sleeps, nothing happens. It goes on when the Mac wakes up.

GitHub limits how much a login may ask in an hour, and all programs with the same login share that. When less than a fifth
is left, the gaps double. When it is nearly used up, also by another program, no repo is checked until GitHub resets it,
which takes at most an hour. `babysit status` shows it. You get no notification, because it goes on by itself.

## What you need

- macOS, and Node 24
- `git`, `jq`, and `gh` with a login (`gh auth login`) that has write access to your repos
- Claude Code with a login (`claude auth login`), or Codex with a login (`codex login`), or both. babysit finds out by itself
  which one it can use, and [which one works better](docs/settings.md#agents). An API key in the environment does not work,
  because babysit gives agents almost nothing of the environment. A key that `codex login` has stored does work.
- a local clone of each repo
- pnpm 12, to build it: `npm install -g pnpm@12.31.0`

## Install

The package is not published, so you build it from its sources. In the folder of this repo:

```sh
pnpm install
pnpm build
alias babysit="node --disable-warning=ExperimentalWarning '$PWD/dist/cli/main.js'"
babysit install
babysit doctor
```

Put the alias in the startup file of your shell to keep it, with the full path of the folder in the place of `$PWD`.

`babysit install` adds a login service for your user. It starts now and at each login. The service remembers where Node,
this folder and the programs in your `PATH` are. Run `babysit install` again after you update Node or babysit, move the
folder, or install a missing program. If you forget it and the old Node is gone, the service takes another Node 24 from the
folders in that `PATH`. If it finds none, or if the folder was moved, a notification tells you so once a day.

`babysit install` also sends one notification. You should see it. If not, allow it in System Settings, Notifications,
Script Editor. macOS does not tell babysit that it hides them, so neither babysit nor `babysit doctor` can warn you.

`babysit doctor` checks logins, programs, config, plugins, repos and the service, and says how to repair what is wrong.

## Your first repo

### Try it first, without letting it act

```sh
babysit add ~/code/app --watch-only
```

In this mode agents work and cost money, but nothing is written to GitHub: no push, no comment, no merge. What it would
have done is in the history of each PR. A finished repair stays in its worktree, where you can look at it. The worktree
goes when the PR changes or closes. [docs/trial.md](docs/trial.md) says how to compare that with your own judgment.

Do not run babysit on a repo that another babysitting loop also covers. babysit cannot detect that reliably.

### Then let it act

```sh
babysit remove ~/code/app
babysit add ~/code/app
```

No settings are needed. Most people set one thing: the command that checks a change before it is pushed. Put it in
`~/.config/babysit/config.toml`. The change applies within seconds.

```toml
# ~/.config/babysit/config.toml
[repo."octo/app"]
check_command = "pnpm install --frozen-lockfile && pnpm test"
```

The command runs in a fresh worktree, so it has to install what it needs. If it fails, the change is not pushed, **also if
the command failed before the change**. So use one that passes on your default branch. All settings are in
[docs/settings.md](docs/settings.md).

## Every day

| Command | What it does |
|---|---|
| `babysit status` | Shows each repo, its open PRs, and what each one waits for |
| `babysit summary` | Shows the last daily summary. Its notification has only the numbers |
| `babysit why app#12` | Shows what was seen, decided and done for a PR, with the reasons |
| `babysit questions` | Shows the open questions, and what each answer would do |
| `babysit answer q1a2b3c4d` | Answers one. It asks for what is missing |
| `babysit pause app` | Stops new actions in one repo, or in all without a name |
| `babysit resume app` | Goes on |
| `babysit doctor` | Checks everything, and says how to repair what is wrong |

Those that print data also take `--json`. You get a notification when a question is open, when a repo reached its limit for the
day, when babysit itself cannot work, and once a day with a summary. A day with nothing to report has none.
A problem is told once. While it is not over, `status` and each summary name it. One with an agent is left out while no PR needs
that agent, unless its free check fails too. babysit runs that check again before each summary.

### What an answer does

A question says what is at stake, and what each answer would do. In a script, give the answer as an option:
`--approve`, `--reject`, or `--instead "<what to do>"`.

| The question is about | Approve | Reject | Instead |
|---|---|---|---|
| a major dependency update | It merges once its checks and reviews are done | It does not merge. You are asked again for another version | Like reject. Your words are shown as the reason |
| a PR that a newer one replaces | The PR is closed with a comment. Its branch stays | It stays open, and is handled and merged like any other | Like reject |
| a question that a person asked | The proposed reply is posted in your name | Nothing is posted. The PR waits until a person answers | Your text is posted in your name |
| a hard decision about code | The proposed change is pushed | Nothing changes. The PR waits until somebody pushes | babysit does what you say |
| a change that makes a check easier to pass | The finished change is pushed | It is thrown away. The PR waits until somebody pushes | It is thrown away, and babysit does what you say |
| a change that cannot be undone | The PR merges | It does not merge until its code changes | babysit changes the PR first, as you say |
| a missing login or secret | You say that it is there now, and babysit tries again | The PR waits | babysit does without it, as you say |

- **Your answer counts, not the advice of the agent.** For a major update or a replaced PR, the question also says what
  an agent would do. Approve takes the update or closes the PR, even if the agent advised against it.
- **A refusal of a change that cannot be undone stays** until the code of the PR changes. A rebase that leaves the
  changes as they are does not end it.
- An answer cannot be changed later.
- `--always decide`, `--always second-opinion` or `--always ask-me` also stores a rule for such cases in this repo. The last
  three rows take none.

### What it does with a comment

- **A request starts work only if its author may write to the repo, or is the author of the PR.** A request by anybody else
  starts none. It is listed in `status` and in the summary, and is left to you.
- **An agent can decline a request**, for example because the code is right as it is. Then babysit replies with the
  reason, and the request counts as handled. It does not wait for the person to agree. Whoever still wants the change has to
  say so in a new comment.
- A comment that asks to wait stops the merge, also if it is by a stranger. If it is not clear what a comment means, it
  counts as that.
- **No agent reads the description of a PR.** Only fixed words count on the PR itself: "do not merge" or "DNM" in the title or
  at the start of a line of the description, a title that begins with "WIP", and labels such as `do-not-merge`, `hold` and
  `blocked`. [The exact rules](docs/settings.md#requests-to-wait-on-the-pr-itself). A wish in other words has to be in a comment.

## What it will never do

- **Merge while something is open.** Not with a check that fails or still runs, an unresolved thread, a comment that it has
  not read, or anything that GitHub did not tell it. Not while a person asked to wait or requested changes, unless you
  turned that stop off in your own config.
  **There are two exceptions, because GitHub does the merge in them:** with [`merge_when = "anytime"`](docs/settings.md#defaults),
  and in a repo with a merge queue. babysit hands a PR over only when nothing is open, and takes it back when it sees a
  reason to. But GitHub can merge before babysit has read a new comment, also one that asks to wait, and while the Mac sleeps.
- **Make a check easier to pass without asking you.** A deleted or skipped test, a lower threshold or a rule that is
  turned off is a question to you, in every mode. It looks for these in the code, and has a second agent run look at its own changes: at
  each one that repairs a failed check, and at each one to a test, CI, a snapshot, or the settings of a check. Both can miss one.
- **Run code of strangers.** For a PR from a fork, or by somebody who may not write to the repo, no agent works and nothing
  runs until somebody with write access approved the current commit. By default, updates by Dependabot and Renovate do
  not need that approval.
- **Change your checkout.** It works in worktrees of its own, in `~/worktrees`.
- **Let an agent push, comment or merge.** Agents return text and files. babysit checks them, and acts.
- **Store a login.** Logins stay with `gh`, `claude` and `codex`.

## What you should know about safety

Agents and your check command run code from PRs on your Mac. A sandbox limits them. It does not make them harmless:

- **They can write to the package caches in your home folder**, such as those of pnpm, npm, Bun, pip, uv, Cargo, Go and Gradle.
  Without that, no package could be installed. So code in a PR could spoil a cache that your other projects use too.
- They can use the network, reach services on your Mac such as a local database, and read files that are not known as
  logins. The known ones are closed: SSH keys, the keychain, the files of `gh`, npm, Docker, Kubernetes and the large clouds, the
  startup files of your shell, and [more](docs/settings.md#sandbox). Close other files with logins there too.
- **Codex is used if it has a login, and it can read more than Claude.** Its sandbox does not stop it from reading the
  environment of your other running programs, and so the tokens in it. That is also true for jobs in which Codex only reads.
  If you do not accept that, [turn it off](docs/settings.md#agents).
- **With `sandbox = false`** the code of a PR runs with all your rights. There is then also no protection from
  processes that a job leaves behind: only those in its own process group are ended, and none after a crash of babysit.
- **Your git hooks do not run** on its commits and pushes, because a hook can be code from the PR. What a hook checks
  has to be in the check command or in the CI.
- Plugins are trusted code. See [docs/plugins.md](docs/plugins.md).

## Limits of this release

- **Repos with thousands of open PRs.** Each look reads the list of all open PRs, 100 at a time, and gives up after three
  minutes. Nobody has tried it with so many.
- **PRs that build on another PR.** One whose base is the branch of another PR waits until that PR has ended. Then it waits
  for you: change its base on GitHub, or delete the branch of the PR that merged, and GitHub changes the base. babysit does not
  do that by itself. A branch that is meant to stay, such as `develop`, has to be the default branch or protected by a rule
  that names it, or by one for some branches, such as `release/*`, that asks for reviews, checks or a pull request. A rule for
  all branches does not count. Without such a rule, it counts as the branch of a PR too.
- **A PR that leaves the merge queue without a merge** is not queued again. A person may have taken it out. After half an
  hour the status and the summary name it as blocked: queue it yourself, or push a new commit.
- **git-lfs.** The upload to git-lfs is a git hook, and hooks are off. A change to a file in git-lfs would be pushed without
  its content, so do not use babysit on such a repo.
- **Reviewers that GitHub hides.** If GitHub does not show your login who one of the requested reviewers is, that PR never
  merges by itself. Remove the request, or merge it yourself.
- **The time zone** is read when babysit starts. After a trip, run `babysit install` to restart it. Until then the summary and
  the daily limit follow the old zone.
- **No API key in the environment.** Claude and Codex need their own logins.
- Only macOS, and only GitHub.

## How to stop it

- `babysit pause` stops new actions in all repos. An agent that works comes to its end, but its result is not pushed until
  `babysit resume`.
- `babysit remove ~/code/app` stops watching a repo. Its worktrees stay, because they can hold work that was not pushed. The
  command names them, and says how to delete one.
- `babysit uninstall` stops the program and removes the login service. Your config in `~/.config/babysit`, and the
  history and logs in `~/.local/state/babysit`, stay until you delete them. Worktrees that were in use stay in
  `~/worktrees`.

If GitHub's own auto-merge was turned on for a PR (`merge_when = "anytime"`), or the PR is in a merge queue,
GitHub can still merge it after you stopped babysit.

## License

[MIT](LICENSE).
