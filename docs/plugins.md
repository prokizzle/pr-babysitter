# Plugins

babysit talks to GitHub, to agents and to you through plugins. Each one is a program of its own. The built-in ones are
`github`, `claude`, `codex`, `macos` and `command`. You can add **agents** and **notifiers** of your own. In this release, GitHub
is the only forge, and there is no setting for another one.

**Plugins are trusted code.** A plugin runs as you, with all your rights and outside of every sandbox. That it is a
program of its own protects babysit from a crash of the plugin. It does not protect you from a plugin that means harm. Install only
what you would also run in your terminal.

**The protocol may change until release 4.** It has version 1 now. babysit refuses a plugin that speaks another version,
and says which of the two to update.

Often you need no plugin: the notifier `command` runs any program for any event. See
[docs/settings.md](settings.md#notifications).

## Add one

```toml
# ~/.config/babysit/config.toml
[[plugin]]
name = "chat"
command = ["node", "/opt/chat-notifier/main.js"]

[[notify]]
plugin = "chat"
events = ["question.asked", "pr.merged"]
```

An agent also needs an entry that says what it may do. Without `use`, the config is refused. With `use = "auto"`,
babysit chooses between it, Claude and Codex, as it is [described for them](settings.md#agents).

```toml
# ~/.config/babysit/config.toml
[[plugin]]
name = "other-agent"
command = ["/opt/other-agent/bin/babysit-plugin"]

[[agent]]
name = "other-agent"
use = "second-opinion"
```

babysit starts the command as a list of arguments, without a shell. The plugin gets only these variables: `PATH`, `HOME`,
`USER`, `LANG`, `TMPDIR` and `SSH_AUTH_SOCK`. `babysit doctor` starts each plugin that is in use, and shows its version and its problems.

## The protocol

babysit writes to the standard input of the plugin, and reads its standard output. Each message is one JSON object on one
line, of at most 64 MiB.

babysit sends requests, and cancels them:

```json
{"id":1,"method":"hello","params":{"protocol":1}}
{"id":2,"method":"notify","params":{"event":"pr.merged","title":"octo/app#12: pr.merged","body":"It is merged.","data":null}}
{"cancel":2}
```

The plugin answers each request with its `id`, with a result or an error:

```json
{"id":1,"result":{"protocol":1,"kind":"notifier","name":"chat","version":"1.0.0"}}
{"id":2,"result":{}}
{"id":2,"error":{"code":"failed","message":"The server did not answer"}}
```

Rules:

- **`id` comes first in an answer.** An answer that is too long is not read as a whole. babysit finds the request it
  belongs to by the start of the line, and only then can that request fail at once.
- **When its standard input ends, the plugin stops its work and exits.** That is how it learns that babysit has ended or
  was killed. A plugin that stays would go on alone. When babysit itself stops a plugin, it ends the plugin and all in its process
  group: first with SIGTERM, and after 5 seconds with SIGKILL.
- The first request is always `hello`. Answer it within 30 seconds, with the version that you speak. After a request that
  got no answer in time, `hello` comes again. If that gets none either, babysit ends the plugin and starts it again. So
  keep reading while you work.
- Several requests can be open at once. Answers may come in any order.
- A cancelled request needs no answer. End what you started for it.
- Other lines on standard output are ignored. They and standard error go to the log, where
  known kinds of secrets are taken out. Do not rely on that: print no secrets.
- An error can have `resetsAt`, in milliseconds since 1970, if a limit of the service is used up until then. For the answer to
  `overview`, babysit then waits until that time and does not count a failure.
- If the plugin crashes, babysit starts it again, after 1 second at first, and with gaps that grow to 5 minutes.

## What each kind has to do

Every kind has the method `check`. Its `params` are empty. It says whether the plugin can work, and how to repair what is wrong:

```json
{"id":3,"result":{"ok":false,"problems":[{"what":"There is no login","fix":"Run: chat login"}]}}
```

### Notifier

`notify` gets `event`, `title`, `body` and `data`, and answers with an empty object. `data` depends on the event.

### Agent

`run` does one job, and answers when it has ended.

| Field of `params` | Meaning |
|---|---|
| `cwd` | The folder to work in |
| `prompt` | What to do |
| `schema` | The JSON schema of the output |
| `tier` | `cheap`, `mid` or `strong`: how good the model has to be |
| `model` | The model that the owner set for this tier, or `null` |
| `writable` | Whether the job may change files in `cwd` |
| `sandbox` | Whether commands must run in a sandbox |
| `extraWritable` | More folders that the job may write to: the package caches |
| `denyRead` | Files and folders that the job must not read: logins and keys |
| `denyWrite` | Folders in which the job must not change anything, also if a folder above is open: the `.git` folder of the clone. A worktree has its git data there, and git runs what it says |
| `limitUsd`, `limitMs` | What the job may cost, and how long it may take |

If `model` is `null`, the plugin chooses the model.

The answer has the output, and what it cost. `usd` and `tokens` can be `null` if you do not know them. If you know tokens and no dollars,
you can add `price`: what the model that ran costs, in US dollars for a million tokens. A price of the owner wins over it:

```json
{"id":4,"result":{"ok":true,"output":{},"usd":0.12,"tokens":{"in":1200,"out":300}}}
{"id":6,"result":{"ok":true,"output":{},"usd":null,"tokens":{"in":1200,"out":300},"price":{"in":2,"out":10}}}
{"id":5,"result":{"ok":false,"why":"login","detail":"The login has expired","usd":0,"tokens":null}}
```

`why` is `budget`, `time`, `login`, `unavailable`, `crash` or `bad_output`. Use `unavailable` if the service of the agent takes no work now,
such as at a usage limit or when it is overloaded: then another agent gets the job, or the job waits, and no attempt is used up. Every one of these but `budget` counts against an
agent with `use = "auto"`: if it fails clearly more often than another one, the other one comes first. Give
`usd` as 0 only if you know that no model answered. A run whose cost nobody knows counts with the full limit of the job.

It is the plugin that has to keep to `writable`, `sandbox`, `denyRead`, `denyWrite` and the limits. babysit cannot see whether it does. Nobody
has tested the sandbox of an agent that you add. `doctor` says so.

The answer to `check` can also have `models`: which model each tier gets if the owner names none, whether that is a small one, and the prices
that the plugin knows. `doctor` and `install` use it only for Codex now:

```json
{"id":1,"result":{"ok":true,"problems":[],"models":{"defaults":{"cheap":{"model":"tiny","isSmall":true}},"prices":{"tiny":{"in":0.1,"out":0.5}}}}}
```

## In TypeScript

`src/protocol/serve.ts` has the plugin's side of all this. The built-in plugins use it too. It is not published as a package yet.
`src/plugins/command/main.ts` is a short example.
