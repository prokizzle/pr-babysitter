# The trial

**The trial has not started. The tables below are empty on purpose.** Until now, babysit has run against stand-ins for
GitHub and the agents, and twice in a throwaway repo on GitHub, with five small PRs in all.

The trial answers one question: can babysit look after your PRs without doing something that you would have stopped?

## Before you start

1. Choose two repos in which PRs come and go every week.
2. **Stop every other babysitting loop there.** Two of them would work against each other, and babysit cannot detect that reliably.
3. Build and install babysit as in the [README](../README.md#install). `babysit doctor` has to end without a line that begins with `FAIL`.
   It also says which agent does the work, and why. If that is Codex, or if Codex gives the second opinions, read what it [can
   read on your Mac](settings.md#agents) before you go on.
4. Read [what you should know about safety](../README.md#what-you-should-know-about-safety), and the
   [limits](../README.md#limits-of-this-release). A repo that uses git-lfs is no candidate.
5. Set a daily limit that you would not miss. Watch-only costs money too, because the agents work.

```toml
# ~/.config/babysit/config.toml
[defaults]
daily_limit_usd = 10

[repo."octo/app"]
check_command = "pnpm install --frozen-lockfile && pnpm test"
```

## Part 1: watch only

```sh
babysit add ~/code/app --watch-only
babysit add ~/code/site --watch-only
babysit status
```

`status` shows `watch-only` for both. Nothing is written to GitHub.

**A PR stops at the first thing that others would see.** If babysit would rebase a PR first, you see `would.refresh`, and no repair of
its checks after that. The PR goes on when it changes. So this part shows the first step for each state of a PR, and not its whole way.

Once a day, for each PR that has a new `would.` line:

1. Run `babysit why app#12`, and look for the lines that begin with `would.`:

   | Line | babysit would have |
   |---|---|
   | `would.refresh` | rebased the branch |
   | `would.push` | pushed a finished change |
   | `would.reply`, `would.answer` | replied to a comment |
   | `would.resolve` | closed a thread |
   | `would.dismiss_bot_review` | dismissed the review of a bot |
   | `would.rerun_failed` | run the failed checks again |
   | `would.ask` | asked you |
   | `would.merge` | merged the PR |
   | `would.close` | closed the PR |
   | `would.disarm` | turned GitHub's auto-merge off |
   | `would.note_scope` | noted on the PR that a refactor made it larger |

2. For `would.push`, look at the commits. They are in a worktree in `~/worktrees/app`, until the PR changes or closes.
3. Say what you would have done, before you read the reason. Then write a line in the record.

What to compare:

- **`would.merge`: would you have merged at that moment?** This counts most. One merge that you would have stopped is reason enough to end the trial, and to find out why.
- Is the repair of the cause, or does it only hide the error?
- Did it read each comment as it was meant? Look for a request to wait that it missed.
- Would the question have been worth your time?

Go on with part 2 when there was no merge that you would have stopped, and you have seen enough PRs to trust that.

### Record of part 1

| Date | PR | babysit would have | You would have | Same? | Remark |
|---|---|---|---|---|---|
| | | | | | |

## Part 2: let it act, for two weeks

```sh
babysit remove ~/code/app
babysit add ~/code/app
```

If you want to begin with less, set `merge = "never"` for the first days. Then babysit does everything but the merge.

Once a day, look at `babysit summary` and at `babysit status`, and write a line for each day. `status` shows the questions and the money of today.

### Record of part 2

| Date | Repo | Merges | Merges that you would have stopped | Questions | Agents, in dollars | Did anything change that day? | Remark |
|---|---|---|---|---|---|---|---|
| | | | | | | | |

## When it is done

The trial went well if, over the two weeks:

- there was no merge that you would have stopped;
- there was at most one question for each repo and day, on average;
- agents cost nothing on days on which nothing changed.

| | Result |
|---|---|
| From, to | |
| Merges that you would have stopped | |
| Questions for each repo and day | |
| Days without a change, and what agents cost on them | |
| Decision | |

## To stop at any time

`babysit pause` stops new actions at once. `babysit uninstall` removes the program from the login. See
[how to stop it](../README.md#how-to-stop-it).
