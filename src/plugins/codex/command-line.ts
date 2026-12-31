// The command line for one job. Why it is as it is, and what each flag was seen to do: docs/experiments/2026-12-sandbox.md
//
// Codex has a shell in every job, also in one that only reads, and no flag takes it away. So in such a job, what is in
// the PR can still make it run commands, send what it may read over the network, and read the environment of the
// owner's other programs, which no setting of Codex closes. The profile then lets it write nowhere at all. Codex's own
// files, the schema and the answer, are read and written outside of the sandbox.
import { isAbsolute, relative } from 'node:path'
import type { AgentRun } from '../../protocol/agent.js'

const PROFILE = 'babysit'
const NETWORK = '{enabled=true,allow_local_binding=true,domains={"*"="allow"}}'
// `--ignore-user-config` leaves these on.
const EXTRAS_OFF = ['apps', 'plugins', 'hooks', 'browser_use', 'computer_use', 'image_generation'] as const
// In a path, the first ones make it a pattern: what it names would be closed, and the path itself would stay open.
const UNUSABLE = /[*?[\]\p{Cc}]/u

export interface CodexFiles {
  readonly schema: string
  readonly answer: string
  // The temporary folder of this run.
  readonly temporary: string
}

const setting = (key: string, value: string): readonly string[] => ['-c', `${key}=${value}`]

const checkPath = (path: string): void => {
  if (!isAbsolute(path) || UNUSABLE.test(path))
    throw new Error(`the path ${JSON.stringify(path)} cannot be opened or closed to an agent: it is not absolute, or has a character with a special meaning`)
}

const isInside = (path: string, folder: string): boolean => !/^\.\.(?:\/|$)/.test(relative(folder, path))

const filesystemFor = ({ cwd, writable, denyRead, denyWrite, extraWritable }: AgentRun, temporary: string): string => {
  const closed = [...new Set(denyRead)]
  const open = writable ? [...new Set([temporary, ...extraWritable])] : []
  for (const path of [...closed, ...denyWrite, temporary, ...extraWritable]) checkPath(path)
  // Then a rule of the owner that allows a command would also take it out of the sandbox.
  if (closed.length === 0) throw new Error('a job in the sandbox needs at least one path that it may not read')
  // The more exact path wins.
  const reopened = [cwd, ...open].find((path) => closed.some((folder) => isInside(path, folder)))
  if (reopened !== undefined) throw new Error(`the folder ${reopened} cannot be opened to an agent: it is inside a closed one`)
  // Nothing can be written but what is opened here.
  const changeable = writable ? [cwd, ...open].find((path) => denyWrite.some((kept) => isInside(path, kept) || isInside(kept, path))) : undefined
  if (changeable !== undefined) throw new Error(`the folder ${changeable} cannot be opened to an agent: it has, or is in, one that must not be changed: ${denyWrite.join(', ')}`)
  // A JSON string is also a TOML string.
  const entries = [...closed.map((path) => `${JSON.stringify(path)}="deny"`), ...open.map((path) => `${JSON.stringify(path)}="write"`)]
  return `{":root"="read",":workspace_roots"={"."="${writable ? 'write' : 'read'}"},${entries.join(',')}}`
}

// Either the profile or `--sandbox`. With both, Codex ignores what may not be read, without a warning.
const limitsFor = (run: AgentRun, temporary: string): readonly string[] =>
  // A job that only reads never needs to be without it.
  run.writable && !run.sandbox
    ? ['--sandbox', 'danger-full-access']
    : [
        ...setting('default_permissions', `"${PROFILE}"`),
        ...setting(`permissions.${PROFILE}.filesystem`, filesystemFor(run, temporary)),
        // Through its proxy. The direct network would open every unix socket too.
        ...setting('features.network_proxy', 'true'),
        ...setting(`permissions.${PROFILE}.network`, NETWORK),
      ]

// Without the prompt, which goes through standard input. `cwd` has to be a real path. Codex has no limit in dollars.
export const buildCodexArgs = (run: AgentRun, { schema, answer, temporary }: CodexFiles): readonly string[] => [
  'exec', '--json', '--ephemeral', '--ignore-user-config', '--output-schema', schema, '-o', answer, '-C', run.cwd,
  ...limitsFor(run, temporary),
  ...setting('skills.include_instructions', 'false'),
  // Codex can keep variables with KEY in their name from its commands, and git fails if one of `GIT_CONFIG_KEY_0` and its
  // count is missing. No variable that Codex gets here is a secret.
  ...setting('shell_environment_policy.ignore_default_excludes', 'true'),
  ...EXTRAS_OFF.flatMap((feature) => ['--disable', feature]),
  // Without one, Codex takes its own default, and does not say which one that is.
  ...(run.model === null ? [] : ['-m', run.model]),
]
