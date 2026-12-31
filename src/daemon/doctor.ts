// Looks at everything that the program needs, and says how to repair what is wrong. It changes nothing. It runs beside
// the background program, or without it, and starts plugins of its own.
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentsNow } from '../core/agent-order.js'
import type { Clone, Forge } from '../core/ports.js'
import { parseRepoConfig } from '../core/repo-config.js'
import { resolveSettings } from '../core/settings.js'
import type { RepoConfig } from '../core/settings-schema.js'
import type { RepoProblem, RepoStatus, StatusView } from '../core/status.js'
import type { ServiceState } from '../service/launchd.js'
import { AGENT_PROGRAMS, isOnPath, NEEDED_PROGRAMS } from '../shared/find-program.js'
import { NODE_MAJOR } from '../shared/node-version.js'
import type { Paths } from '../shared/paths.js'
import { withoutPrice } from './agent-prices.js'
import { surveyAgents } from './agent-survey.js'
import { startAgent, type AgentTarget } from './agents.js'
import { startGitHub } from './built-in.js'
import { parseConfig, readTexts, type Config } from './config-files.js'
import { unknownEvents } from './config-store.js'
import { reasonOf } from './context.js'
import { LOG_FILE } from './log-file.js'
import { DESKTOP, startNotifier, targetsOf, type StartNotifier } from './notifiers.js'
import { logSafe } from './plugin-calls.js'
import { askAgents, askPlugin, during, failed, note, ok, unheard, type Asked, type AskedAgent, type Check } from './plugin-checks.js'
import { forgeClient, notifierClient } from './plugin-clients.js'
import { type Log, type PluginHandle } from './plugin-host.js'
import { REPO_FILE } from './repo-file.js'
import { agentLimits, withoutSandbox } from './sandbox-limits.js'

export type { Check } from './plugin-checks.js'

export interface Starters {
  readonly startForge: (log: Log) => PluginHandle
  readonly startAgent: (target: AgentTarget, log: Log) => PluginHandle
  readonly startNotifier: StartNotifier
}

export interface DoctorDeps {
  readonly paths: Paths
  // The Node that runs doctor.
  readonly node: string
  readonly nodeVersion: string
  // The version of another Node. Rejects if it cannot say it.
  readonly versionOf: (node: string) => Promise<string>
  readonly now: number
  // null: the real plugins.
  readonly starters: Starters | null
  // Never rejects.
  readonly service: () => Promise<ServiceState>
  // Asks the background program. Rejects if it does not run.
  readonly status: () => Promise<StatusView>
}

const MINUTE = 60_000
// The longest gap between two checks is half of it.
const OVERDUE_MS = 60 * MINUTE
const INSTALL = 'Run: babysit install'
// An install puts a new file in the place of the old one, whoever owns that. For this it needs only the folder.
const REPLACE = `${INSTALL}. If it cannot write the file, first run: sudo chown "$USER" ~/Library/LaunchAgents && chmod u+rwx ~/Library/LaunchAgents`

const isGoodNode = (version: string): boolean => version.split('.')[0] === NODE_MAJOR
const OTHER_NODE = `Install Node ${NODE_MAJOR}. Then run with it: babysit install`

const nodeCheck = (version: string): Check =>
  isGoodNode(version) ? ok(`Node ${version}`) : failed(`Node ${version} is not the version that babysit needs`, OTHER_NODE)

// Nothing if it is the one that runs doctor, or if it is gone. Both have a line of their own.
const nodeOfService = async ({ node, versionOf }: DoctorDeps, { installed }: ServiceState): Promise<readonly Check[]> => {
  if (typeof installed === 'string' || installed.node === node || !existsSync(installed.node)) return []
  try {
    const version = await versionOf(installed.node)
    if (isGoodNode(version)) return [ok(`The service starts Node ${version}`)]
    return [failed(`The service starts ${installed.node}, which is Node ${version}, and not the version that babysit needs`, OTHER_NODE)]
  } catch (error) {
    return [failed(`The service starts ${installed.node}, which does not say its version: ${reasonOf(error)}`, OTHER_NODE)]
  }
}

// Its check cannot see whether macOS shows a notification.
const DESKTOP_IS_GOOD = 'osascript runs. Whether macOS shows its notifications can only be seen on the screen.'

const notifierChecks = ({ startNotifier: start }: Starters, { owner: { global } }: Config): readonly Promise<Asked>[] =>
  targetsOf(global).map((target) => {
    const { plugin } = target
    const handle = start(target, unheard)
    return during(handle, () => askPlugin({ name: plugin, isGood: plugin === DESKTOP ? DESKTOP_IS_GOOD : `The notifier ${plugin} works` }, handle, () => notifierClient(handle).check({})))
  })

const configChecks = (config: Config): readonly Check[] => {
  const tables = config.owner.unwatched.map((name) =>
    failed(`config.toml has a table for ${name}, which is not watched, so it does nothing`, 'Correct the name, remove the table, or watch the repo: babysit add <path of its clone>'))
  const events = unknownEvents(config).map((name) =>
    failed(`config.toml has a notifier for the event ${name}, which does not exist, so it never comes`, 'Correct the name in config.toml'))
  return [ok('The config is valid'), ...tables, ...events]
}

const isFolder = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false

const cloneCheck = async (forge: Forge, { repo, path }: Clone): Promise<Check> => {
  try {
    if (!isFolder(path)) return failed(`${repo}: its clone ${path} is not there`, `Put it back. Or run: babysit remove ${path}, and then: babysit add <its new path>`)
  } catch (error) {
    return failed(`${repo}: its clone ${path} cannot be looked at: ${reasonOf(error)}`, 'Give yourself access to the folder and to those above it')
  }
  try {
    const found = (await forge.identify({ path })).repo
    if (found.toLowerCase() === repo.toLowerCase()) return ok(`${repo}: its clone is at ${path}`)
    return failed(`${repo}: its clone ${path} is of ${found}`, `Run: babysit remove ${path}, and then: babysit add ${path}`)
  } catch (error) {
    return failed(`${repo}: ${path} is no clone of a GitHub repo, or GitHub did not answer: ${reasonOf(error)}`, 'Look at it with: git remote -v')
  }
}

interface FileFound {
  readonly checks: readonly Check[]
  readonly file: RepoConfig | null
}

const DO_IGNORED: Readonly<Record<string, string>> = { check_command: 'Set it in config.toml instead' }
const HOW_TO_LOOSEN = 'Remove it from the file. If you want the looser value yourself, set it in config.toml'

const fileCheck = async (forge: Forge, clone: Clone, { owner, rules }: Config): Promise<FileFound> => {
  const name = `${clone.repo}: ${REPO_FILE}`
  let text: string | null
  try {
    text = (await forge.readFile({ ...clone, file: REPO_FILE })).text
  } catch (error) {
    return { checks: [failed(`${name} could not be read: ${reasonOf(error)}`, 'Try again later')], file: null }
  }
  if (text === null) return { checks: [ok(`${name}: there is none`)], file: null }
  const parsed = parseRepoConfig(text)
  if (!parsed.ok) return { checks: [failed(`${name} is wrong: ${parsed.errors.join('; ')}`, 'Correct it on the default branch of the repo')], file: null }
  const { ignored } = resolveSettings(owner, rules, parsed.value, clone.repo)
  const notes = ignored.map(({ key, reason }) => note(`${name}: ${key} is ignored: ${reason}`, DO_IGNORED[key] ?? HOW_TO_LOOSEN))
  return { checks: [ok(`${name} is valid`), ...notes], file: parsed.value }
}

const repoChecks = async (forge: Forge, config: Config): Promise<readonly Check[]> => {
  if (config.repos.length === 0) return [note('No repo is watched', 'Add one: babysit add <path of its clone>')]
  const all = await Promise.all(config.repos.map(async ({ repo, path }) => {
    const [clone, { checks, file }] = await Promise.all([cloneCheck(forge, { repo, path }), fileCheck(forge, { repo, path }, config)])
    const { sandbox } = resolveSettings(config.owner, config.rules, file, repo).settings
    return [clone, ...checks, ...(sandbox ? [] : [note(withoutSandbox(repo), 'Remove sandbox = false from config.toml if the repo can be built in a sandbox')])]
  }))
  return all.flat()
}

const loadedCheck = ({ isLoaded, trouble }: ServiceState): Check => {
  if (isLoaded === null) return failed(`Nobody knows whether the service is loaded: ${trouble}`, 'Try again. If that does not help, restart the Mac')
  return isLoaded ? ok('The service is installed and loaded') : failed('The service is installed, but not loaded', INSTALL)
}

const installedChecks = (state: ServiceState, programs: readonly string[]): readonly Check[] => {
  const { installed } = state
  if (installed === 'no') return [failed('The service is not installed, so babysit does not start at login', INSTALL)]
  if (installed === 'unreadable') return [failed('The file of the service cannot be read', REPLACE)]
  const gone = [installed.launcher, installed.node, installed.script].filter((file) => !existsSync(file))
    .map((file) => failed(`The service starts ${file}, which is not there`, INSTALL))
  const missing = programs.filter((program) => !isOnPath(program, installed.path))
    .map((program) => failed(`The service cannot find ${program} in its PATH`, `Install ${program}. Then run: babysit install`))
  return [loadedCheck(state), ...gone, ...missing]
}

const pathOf = ({ installed }: ServiceState): string | null => (typeof installed === 'string' ? null : installed.path)

const repairOf = (kind: RepoProblem['kind'] | null, repo: string, { logs, state }: Paths): string => {
  const log = join(logs, LOG_FILE)
  switch (kind) {
    case 'forge':
      return `It is tried again by itself. If the lines about GitHub are ok, check the network, and whether you can still read the repo: gh repo view ${repo}`
    case 'clone':
      return 'Put the folder back. Or run babysit remove with its path, and then: babysit add <its new path>'
    case 'rate_limit':
      return 'It goes on by itself when GitHub resets the limit, within an hour. Other programs with the same login use the same limit'
    case 'repo_file':
      return 'Correct the file on the default branch of the repo'
    case 'program':
    case null:
      return `Check that there is space on the disk, and that you can write to ${state}. Then run: babysit install. If it stays, look at the end of ${log}`
  }
}

const lastCheck = ({ repo, paused, problem, problemKind, checkedAt }: RepoStatus, now: number, paths: Paths): Check => {
  if (paused) return note(`${repo} is paused, so it is not checked`, `Run: babysit resume ${repo}`)
  if (problem !== null) return failed(`${repo}: ${problem}`, repairOf(problemKind, repo, paths))
  if (checkedAt === null) return note(`${repo}: its check has not ended yet`, 'Try again in a few minutes')
  const what = `${repo}: last checked ${Math.max(0, Math.floor((now - checkedAt) / MINUTE))} min ago`
  return now - checkedAt > OVERDUE_MS ? failed(what, 'If the Mac did not sleep until now, run: babysit install') : ok(what)
}

interface Running {
  readonly checks: readonly Check[]
  readonly agents: AgentsNow | null
}

const askRunning = async ({ status, paths, now }: DoctorDeps): Promise<Running> => {
  try {
    const { repos, agents } = await status()
    return { checks: [ok('The background program answers'), ...repos.map((r) => lastCheck(r, now, paths))], agents }
  } catch (error) {
    const isDown = failed(reasonOf(error), `Run: babysit install. If that does not help, look at the end of ${join(paths.logs, LOG_FILE)}. If the log says nothing, run \`babysit daemon\` in a terminal to see why it does not start`)
    return { checks: [isDown], agents: null }
  }
}

const readConfig = (folder: string): { readonly config: Config | null; readonly checks: readonly Check[] } => {
  const texts = readTexts(folder)
  const parsed = texts.ok ? parseConfig(texts.value) : texts
  if (parsed.ok) return { config: parsed.value, checks: configChecks(parsed.value) }
  const fix = 'Correct the file. Until then the last good config stays in force, or nothing is watched after a start'
  return { config: null, checks: [...parsed.errors.map((e) => failed(e, fix)), note('The agents, the notifiers and the repos were not checked, because the config is wrong')] }
}

const safe = ({ status, what, fix }: Check): Check => ({ status, what: logSafe(what), fix: fix === null ? null : logSafe(fix) })

const REAL: Starters = { startForge: startGitHub, startAgent, startNotifier }

const forgeChecks = async (start: Starters['startForge'], config: Config | null) => {
  const handle = start(unheard)
  const forge = forgeClient(handle)
  return during(handle, async () => {
    const asked = await askPlugin({ name: 'GitHub', isGood: 'gh, git and jq work, and GitHub accepts the login', inWords: (what) => what }, handle, () => forge.check({}))
    if (config === null) return { asked, repos: [] }
    const isUsable = asked.checks.every((c) => c.status === 'ok')
    return { asked, repos: isUsable ? await repoChecks(forge, config) : [note('The repos were not checked, because GitHub cannot be asked')] }
  })
}

// An automatic agent only if nobody can do the work. Otherwise the line about who does it says enough. One that is not
// installed has a line of its own.
const programsFor = (agents: readonly AskedAgent[], work: string | null): readonly string[] => {
  const needed = agents.filter((a) => a.target.use !== 'auto' || (work === null && a.checks.every((c) => c.status === 'ok')))
  return [...NEEDED_PROGRAMS, ...AGENT_PROGRAMS.filter((name) => needed.some((a) => a.target.name === name))]
}

/** Never rejects because of something that it finds. */
export const examine = async (deps: DoctorDeps): Promise<readonly Check[]> => {
  const starters = deps.starters ?? REAL
  const { config, checks } = readConfig(deps.paths.config)
  const [github, agents, notifiers, running, [service, nodes]] = await Promise.all([
    forgeChecks(starters.startForge, config),
    config === null ? [] : askAgents(starters.startAgent, config.owner.global),
    Promise.all(config === null ? [] : notifierChecks(starters, config)),
    askRunning(deps),
    deps.service().then(async (state) => [state, await nodeOfService(deps, state)] as const),
  ])
  const survey = surveyAgents(agents, pathOf(service), running.agents)
  const versions = [github.asked, ...agents, ...notifiers].flatMap(({ version }) => (version === null ? [] : [version]))
  return [
    nodeCheck(deps.nodeVersion), ...github.asked.checks, ...(config === null ? [] : [...survey.checks, ...withoutPrice(survey.now, config.owner.global).map((what) => note(what))]),
    ...notifiers.flatMap((n) => n.checks), ...(versions.length === 0 ? [] : [ok(`Plugins: ${versions.join(', ')}`)]),
    ...checks, ...github.repos, ...installedChecks(service, programsFor(agents, survey.now.work)), ...nodes, ...running.checks,
    ...(config === null ? [] : agentLimits(config.owner.global).map((limit) => note(limit))),
  ].map(safe)
}
