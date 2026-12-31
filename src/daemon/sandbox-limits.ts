// What a sandbox does not keep from the code of a PR, in words for the owner. The facts are from the experiment in
// docs/experiments/2026-12-sandbox.md.
import type { GlobalSettings } from '../core/settings-schema.js'
import type { AgentsNow } from '../core/agent-order.js'
import { agentsInUse } from './agents.js'

const CLAUDE = 'claude'
const CODEX = 'codex'

const CLAUDE_LIMITS =
  'Claude: its sandbox kept commands away from the known login files, the keychain and the environment of other programs. Tested with Claude Code 2.1.358.'
const CODEX_LIMITS =
  'Codex: its sandbox kept commands away from the known login files and the keychain, tested with codex-cli 0.166.0. But also in a job that only reads, Codex can read the environment, and so the tokens, of your other running programs. The settings that babysit gives Codex do not close that.'
const CODEX_IS_OFF = 'Codex is off, so no job can do this now.'
const CODEX_IS_ON = 'Codex is on in your config.toml. To end this, set use = "off" for the agent codex there.'
const TURN_OFF = 'To turn it off, add an [[agent]] with name = "codex" and use = "off" to config.toml.'
const CODEX_IS_AUTO = `Codex is used if it is installed and logged in. ${TURN_OFF}`
const FOR_ALL =
  'In every sandbox, a command can use the network, reach services on this Mac such as a local database, read files that are not known as logins, and write to the package caches that your own projects use too.'

/** For all agents. Codex is named also while it is off, because the owner decides about it. */
export const agentLimits = (global: GlobalSettings): readonly string[] => {
  const agents = agentsInUse(global)
  const names = agents.map(({ name }) => name)
  const codex = agents.find(({ name }) => name === CODEX)
  const codexNow = codex === undefined ? CODEX_IS_OFF : codex.use === 'auto' ? CODEX_IS_AUTO : CODEX_IS_ON
  return [
    ...(names.includes(CLAUDE) ? [CLAUDE_LIMITS] : []),
    `${CODEX_LIMITS} ${codexNow}`,
    ...names.filter((name) => name !== CLAUDE && name !== CODEX).map((name) => `${name}: nobody has tested its sandbox.`),
    FOR_ALL,
  ]
}

/** One line for an install. Nothing if Codex does no job. */
export const codexInShort = ({ agents }: AgentsNow): readonly string[] =>
  agents.some(({ name, problem }) => name === CODEX && problem === null)
    ? [`Codex can read the environment, and so the tokens, of your other running programs. ${TURN_OFF}`]
    : []

export const withoutSandbox = (repo: string): string =>
  `${repo} has sandbox = false, so jobs that change code and its check command run with all your rights. A process that such a job leaves behind cannot be found: only the processes in its group are ended, and after a crash of babysit none.`
