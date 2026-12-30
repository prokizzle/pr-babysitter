// The command line for one job. Why it is as it is, and what each flag was seen to do: docs/experiments/2026-12-sandbox.md
import { isAbsolute } from 'node:path'
import type { AgentRun } from '../../protocol/agent.js'

const MODELS: Readonly<Record<AgentRun['tier'], string>> = { cheap: 'haiku', mid: 'sonnet', strong: 'opus' }
const READ_TOOLS = ['Read', 'Grep', 'Glob'] as const
const WRITE_TOOLS = ['Bash', 'Edit', 'Write'] as const
// They have a meaning in a rule. One that means another path would leave this one open without a word.
const PATTERN_CHARACTERS = /[*?[\](){}!\\\p{Cc}]/u

const rulesFor = (tool: 'Read' | 'Edit', path: string): readonly string[] => {
  if (!isAbsolute(path) || PATTERN_CHARACTERS.test(path))
    throw new Error(`the path ${JSON.stringify(path)} cannot be closed to an agent: it is not absolute, or has a character with a special meaning`)
  // With one slash, the path would be relative to the settings.
  return [`${tool}(/${path})`, `${tool}(/${path}/**)`]
}

const settingsFor = ({ writable, sandbox, denyRead, denyWrite, extraWritable }: AgentRun) => ({
  disableAllHooks: true,
  permissions: {
    allow: writable ? ['Bash'] : [],
    // For the tools that are no shell. A rule for Edit counts for Write too.
    deny: [...denyRead.flatMap((path) => rulesFor('Read', path)), ...denyWrite.flatMap((path) => rulesFor('Edit', path))],
  },
  sandbox: {
    // A job that only reads never needs to be without it.
    enabled: sandbox || !writable,
    failIfUnavailable: true,
    allowUnsandboxedCommands: false,
    // Without `denyWrite`, commands in a linked worktree can write in the git folder of the clone.
    filesystem: { denyRead, allowWrite: extraWritable, denyWrite },
    network: { allowedDomains: ['*'], allowLocalBinding: true },
  },
})

// The program knows an older draft only. Told of a newer one, it does not start.
const withoutDraft = (schema: object): object => Object.fromEntries(Object.entries(schema).filter(([key]) => key !== '$schema'))

// Without the prompt, which goes through standard input.
export const buildClaudeArgs = (run: AgentRun): readonly string[] => [
  '-p', '--output-format', 'json', '--json-schema', JSON.stringify(withoutDraft(run.schema)),
  '--model', run.model ?? MODELS[run.tier], '--max-budget-usd', String(run.limitUsd),
  '--no-session-persistence', '--strict-mcp-config', '--setting-sources', '', '--settings', JSON.stringify(settingsFor(run)),
  '--tools', [...READ_TOOLS, ...(run.writable ? WRITE_TOOLS : [])].join(','),
  ...(run.writable ? ['--permission-mode', 'acceptEdits'] : []),
]
