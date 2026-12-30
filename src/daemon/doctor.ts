// Looks at everything that the program needs, and says how to repair what is wrong. It changes nothing. It runs beside
// the background program, or without it, and starts plugins of its own.
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { CheckReport, Clone, Forge } from '../core/ports.js'
import { parseRepoConfig } from '../core/repo-config.js'
import { resolveSettings } from '../core/settings.js'
import type { RepoConfig } from '../core/settings-schema.js'
import type { RepoProblem, RepoStatus, StatusView } from '../core/status.js'
import type { ServiceState } from '../service/launchd.js'
import { AGENT_PROGRAMS, isOnPath, NEEDED_PROGRAMS } from '../shared/find-program.js'
import { NODE_MAJOR } from '../shared/node-version.js'
import type { Paths } from '../shared/paths.js'
import { agentsInUse, startAgent, type AgentTarget } from './agents.js'
import { startGitHub } from './built-in.js'
import { parseConfig, readTexts, type Config } from './config-files.js'
import { unknownEvents } from './config-store.js'
import { reasonOf } from './context.js'
import { LOG_FILE } from './log-file.js'
import { DESKTOP, startNotifier, targetsOf, type StartNotifier } from './notifiers.js'
import { logSafe } from './plugin-calls.js'
import { agentClient, forgeClient, notifierClient } from './plugin-clients.js'
import { PluginError, type Log, type PluginHandle } from './plugin-host.js'
import { REPO_FILE } from './repo-file.js'
import { agentLimits, withoutSandbox } from './sandbox-limits.js'

export interface Check {
  // note: good to know, but nothing is broken.
  readonly status: 'ok' | 'note' | 'failed'
  readonly what: string
  readonly fix: string | null
}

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

const ok = (what: string): Check => ({ status: 'ok', what, fix: null })
const note = (what: string, fix: string | null = null): Check => ({ status: 'note', what, fix })
const failed = (what: string, fix: string): Check => ({ status: 'failed', what, fix })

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

// What a plugin prints goes nowhere, because it can be what a login command said.
const unheard: Log = () => {}

interface Asked {
  readonly checks: readonly Check[]
  // null: it did not get so far.
  readonly version: string | null
}

// The words of the host say why a plugin does not run. Those of the plugin itself can hold what a login command printed.
const failedToAsk = (name: string, error: unknown): Check =>
  error instanceof PluginError && (error.code === 'down' || error.code === 'refused')
    ? failed(error.message, 'Correct its command in config.toml, or update it')
    : failed(`${name}: its plugin could not check it`, `Try again. If that does not help, update babysit and ${name}`)

const askPlugin = async (
  { name, isGood, prefix = `${name}: ` }: { readonly name: string; readonly isGood: string; readonly prefix?: string },
  handle: PluginHandle,
  check: () => Promise<CheckReport>,
): Promise<Asked> => {
  try {
    const report = await check()
    const version = `${handle.hello?.name ?? name} ${handle.hello?.version ?? '(of an unknown version)'}`
    if (report.ok) return { checks: [ok(isGood)], version }
    const problems = report.problems.map(({ what, fix }) => failed(`${prefix}${what}`, fix))
    return { checks: problems.length > 0 ? problems : [failed(`${name} does not work, and does not say why`, `Update ${name}`)], version }
  } catch (error) {
    return { checks: [failedToAsk(name, error)], version: null }
  }
}

const during = async <T>(handle: PluginHandle, use: () => Promise<T>): Promise<T> => {
  try {
    return await use()
  } finally {
    await handle.stop()
  }
}

const agentChecks = ({ startAgent: start }: Starters, { owner: { global } }: Config): readonly Promise<Asked>[] =>
  agentsInUse(global).map((target) => {
    const handle = start(target, unheard)
    return during(handle, () => askPlugin({ name: target.name, isGood: `${target.name} works, and has a login` }, handle, () => agentClient(handle).check({})))
  })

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

const serviceChecks = async (deps: DoctorDeps, programs: readonly string[]): Promise<readonly Check[]> => {
  const state = await deps.service()
  return [...installedChecks(state, programs), ...(await nodeOfService(deps, state))]
}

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

const runningChecks = async ({ status, paths, now }: DoctorDeps): Promise<readonly Check[]> => {
  try {
    return [ok('The background program answers'), ...(await status()).repos.map((r) => lastCheck(r, now, paths))]
  } catch (error) {
    return [failed(reasonOf(error), `Run: babysit install. If that does not help, look at the end of ${join(paths.logs, LOG_FILE)}. If the log says nothing, run \`babysit daemon\` in a terminal to see why it does not start`)]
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

/** Never rejects because of something that it finds. */
export const examine = async (deps: DoctorDeps): Promise<readonly Check[]> => {
  const starters = deps.starters ?? REAL
  const { config, checks } = readConfig(deps.paths.config)
  const used = config === null ? [] : agentsInUse(config.owner.global).map(({ name }) => name)
  const programs = [...NEEDED_PROGRAMS, ...AGENT_PROGRAMS.filter((name) => used.includes(name))]
  const handle = starters.startForge(unheard)
  const forge = forgeClient(handle)
  const [[github, repos], others, running, service] = await Promise.all([
    during(handle, async () => {
      const asked = await askPlugin({ name: 'GitHub', isGood: 'gh, git and jq work, and GitHub accepts the login', prefix: '' }, handle, () => forge.check({}))
      const isUsable = asked.checks.every((c) => c.status === 'ok')
      if (config === null) return [asked, []] as const
      return [asked, isUsable ? await repoChecks(forge, config) : [note('The repos were not checked, because GitHub cannot be asked')]] as const
    }),
    Promise.all(config === null ? [] : [...agentChecks(starters, config), ...notifierChecks(starters, config)]),
    runningChecks(deps),
    serviceChecks(deps, programs),
  ])
  const plugins = [github, ...others]
  const versions = plugins.flatMap(({ version }) => (version === null ? [] : [version]))
  return [
    nodeCheck(deps.nodeVersion), ...plugins.flatMap((p) => p.checks), ...(versions.length === 0 ? [] : [ok(`Plugins: ${versions.join(', ')}`)]),
    ...checks, ...repos, ...service, ...running,
    ...(config === null ? [] : agentLimits(config.owner.global).map((limit) => note(limit))),
  ].map(safe)
}
