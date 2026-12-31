// What the owner's commands do in the background program.
import { execFile } from 'node:child_process'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { promisify } from 'node:util'
import type { Forge } from '../core/ports.js'
import { resolveSettings } from '../core/settings.js'
import type { Journal } from '../journal/journal.js'
import type { Added, Commands, Timeline } from '../protocol/commands.js'
import { answer, question, questions } from './answers.js'
import type { Clock } from './clock.js'
import type { Config, ConfigStore, WatchedRepo } from './config-store.js'
import { reasonOf } from './context.js'
import { lastSummary } from './daily-summary.js'
import type { Engine } from './engine.js'
import { agentLimits, withoutSandbox } from './sandbox-limits.js'
import { pluginEnvironment } from './state.js'

const OTHER_LOOPS =
  'Do not run it on a repo that another babysitting loop also covers. babysit cannot detect that reliably.'

export interface CommandDeps {
  readonly engine: Pick<Engine, 'status' | 'wake'>
  readonly config: ConfigStore
  readonly journal: Journal
  readonly forge: Pick<Forge, 'identify'>
  readonly clock: Clock
  readonly zone: string
}

const isSame = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()
const shortName = (repo: string): string => repo.split('/')[1] ?? repo

const named = (repos: readonly WatchedRepo[], name: string): readonly WatchedRepo[] =>
  repos.filter(({ repo }) => isSame(name.includes('/') ? repo : shortName(repo), name))

const oneNamed = (repos: readonly WatchedRepo[], name: string): WatchedRepo => {
  const [found, ...others] = named(repos, name)
  if (found === undefined) throw new Error(`${name} is not watched`)
  if (others.length > 0)
    throw new Error(`${name} can be ${[found, ...others].map((r) => r.repo).join(' or ')}. Give the full name.`)
  return found
}

const isFolder = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false
// A link to a folder is the same clone. One that is gone has only its written path.
const realPath = (path: string): string => (isFolder(path) ? realpathSync(path) : path)

const GIT_TIMEOUT_MS = 10_000

// The top folder of the clone that the folder is in. Worktrees are made from there, and `remove` looks for it.
const topOf = async (path: string): Promise<string> => {
  const options = { cwd: path, env: pluginEnvironment(process.env), timeout: GIT_TIMEOUT_MS }
  try {
    const { stdout } = await promisify(execFile)('git', ['rev-parse', '--show-toplevel'], options)
    return stdout.replace(/\n$/, '')
  } catch (error) {
    throw new Error(`${path} is not a clone of a GitHub repo: ${reasonOf(error)}`, { cause: error })
  }
}

const repoOf = async (forge: CommandDeps['forge'], path: string): Promise<string> => {
  try {
    return (await forge.identify({ path })).repo
  } catch (error) {
    throw new Error(`${path} is not a clone of a GitHub repo, or GitHub did not answer: ${reasonOf(error)}`, { cause: error })
  }
}

// The repo's own file is not read here. It can only turn the sandbox on.
const limitsFor = ({ owner, rules }: Config, repo: string): readonly string[] =>
  [...agentLimits(owner.global), ...(resolveSettings(owner, rules, null, repo).settings.sandbox ? [] : [withoutSandbox(repo)])]

// Nothing is changed for a repo that is there already. The owner may have paused it.
const alreadyThere = (config: Config, found: WatchedRepo, path: string, mode: WatchedRepo['mode']): Added => {
  if (found.path === path && found.mode === mode) return { repo: found, isNew: false, warning: OTHER_LOOPS, limits: limitsFor(config, found.repo) }
  throw new Error(
    `${found.repo} is already watched at ${found.path} in the mode ${found.mode}, and nothing was changed. To change that, first run: babysit remove ${found.path}`,
  )
}

const add = ({ config, forge }: CommandDeps): Commands['add'] => async ({ path: given, watchOnly }) => {
  if (!isFolder(given)) throw new Error(`${given} is not a folder`)
  const path = await topOf(realpathSync(given))
  const mode = watchOnly ? 'watch-only' : 'act'
  const repo = await repoOf(forge, path)
  // Read after the wait: another command can have changed the list meanwhile.
  const { repos } = config.current()
  const found = repos.find((r) => isSame(r.repo, repo))
  if (found !== undefined) return alreadyThere(config.current(), found, path, mode)
  const added = { repo, path, mode, paused: false } as const
  config.saveRepos([...repos, added])
  return { repo: added, isNew: true, warning: OTHER_LOOPS, limits: limitsFor(config.current(), repo) }
}

// One whose history is damaged is left out: nobody can read where its worktree is.
const worktreesOf = (journal: Journal, repo: string): readonly string[] =>
  journal.unsettledPrs(repo).flatMap((pr) => {
    try {
      const path = journal.history(repo, pr).workspace?.path
      return path !== undefined && existsSync(path) ? [path] : []
    } catch {
      return []
    }
  })

const remove = ({ config, forge, journal }: CommandDeps): Commands['remove'] => async ({ path }) => {
  const at = (repos: readonly WatchedRepo[]) => repos.find((r) => r.path === path || r.path === realPath(path))
  // Such as a folder inside the clone.
  const repo = at(config.current().repos)?.repo ?? (isFolder(path) ? await repoOf(forge, path) : null)
  const { repos } = config.current()
  const found = repos.find((r) => repo !== null && isSame(r.repo, repo))
  if (found === undefined) throw new Error(`${path} is not watched`)
  config.saveRepos(repos.filter((r) => r !== found))
  return { repo: found, worktrees: worktreesOf(journal, found.repo) }
}

const why = ({ config, journal }: CommandDeps): Commands['why'] => async ({ repo, pr }) => {
  const watched = named(config.current().repos, repo).map((r) => r.repo)
  // The journal also knows repos that are no longer watched.
  const names = watched.length === 0 && repo.includes('/') ? [repo] : watched
  if (names.length === 0) throw new Error(`${repo} is not watched. For a former repo, give its full name.`)
  const prs = names.map((name): Timeline => ({ repo: name, pr, events: journal.timeline(name, pr) }))
  if (prs.every(({ events }) => events.length === 0)) throw new Error(`Nothing is known of ${repo}#${pr}`)
  return { prs }
}

const setPaused = ({ config }: CommandDeps, paused: boolean): Commands['pause'] => async ({ repo }) => {
  const { repos } = config.current()
  if (repos.length === 0) throw new Error('No repo is watched')
  const chosen = repo === null ? repos : [oneNamed(repos, repo)]
  config.saveRepos(repos.map((r) => (chosen.includes(r) ? { ...r, paused } : r)))
  return { repos: chosen.map((r) => ({ ...r, paused })) }
}

export const createCommands = (deps: CommandDeps): Commands => ({
  add: add(deps),
  remove: remove(deps),
  status: async () => ({ ...deps.engine.status(), problem: deps.config.problem() }),
  summary: async () => ({ summary: lastSummary(deps.journal) }),
  why: why(deps),
  pause: setPaused(deps, true),
  resume: setPaused(deps, false),
  questions: questions(deps),
  question: question(deps),
  answer: answer(deps),
})
