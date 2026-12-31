// Whether each agent can be used: its free check, a login that ended during a run, and what the owner hears of it.
// An agent that the owner named is told of at once. One that is chosen automatically matters only if no other can be used.
import type { AgentState } from '../core/agent-order.js'
import { usesFor } from '../core/agent-use.js'
import type { GlobalSettings } from '../core/settings-schema.js'
import { withName } from '../core/text.js'
import type { Journal } from '../journal/journal.js'
import { canCheckSee, keyOfAgent, keyOfLogin, keyOfService, LAST_FOR_MS, NONE_USABLE, noteCheck } from './agent-problems.js'
import type { AgentRuns } from './agent-runs.js'
import { agentsInUse, type AgentTarget } from './agents.js'
import type { Clock } from './clock.js'
import { reasonOf } from './context.js'
import { logSafe } from './plugin-calls.js'
import { agentClient } from './plugin-clients.js'
import type { PluginHandle } from './plugin-host.js'
import { keyOf, openEvents, type Problems } from './problems.js'

export interface CheckDeps {
  readonly journal: Journal
  readonly problems: Problems
  readonly clock: Clock
  readonly runs: AgentRuns
  global(): GlobalSettings
}

export interface AgentChecks {
  // Whether it is up and logged in.
  isReady(target: AgentTarget, handle: PluginHandle): Promise<boolean>
  // The same check, but not before a run: it also ends the problem of a login if the check had seen that too.
  checkAgain(target: AgentTarget, handle: PluginHandle): Promise<void>
  // Those to ask again: with a problem that their free check can end, or automatic ones that were never asked.
  toCheck(): readonly AgentTarget[]
  // A run said that the login ended.
  loggedOut(target: AgentTarget, detail: string): void
  hasWorked(target: AgentTarget): void
  // Tells the owner once about the automatic ones, because none was left to do a job.
  noneFound(): void
  // Why it cannot be used now, in words that have its name.
  problemOf(target: AgentTarget): Pick<AgentState, 'problem' | 'isFromRun'>
}

interface Finding {
  // login: a run said so. The check can pass all the same.
  readonly by: 'check' | 'login'
  readonly at: number
  readonly what: string
  // null: the words of `what` are all there is.
  readonly fix: string | null
}

const isAuto = ({ use }: AgentTarget): boolean => use === 'auto'
const endedLogin = (name: string): string => `the login of ${name} ended during a job`
const sentence = (words: string): string => `${words.replace(/[.\s]+$/, '')}.`

export const cannotBeUsed = ({ name }: AgentTarget, why: string): string => `the agent ${name} cannot be used: ${why}`

const ask = async (target: AgentTarget, handle: PluginHandle): Promise<Pick<Finding, 'what' | 'fix'> | null> => {
  try {
    const { ok, problems } = await agentClient(handle).check({})
    if (ok) return null
    const [first, ...more] = problems
    const fixes = first === undefined ? '' : [first.fix, ...more.map((p) => `${p.what}. ${p.fix}`)].join(' ')
    return { what: first?.what ?? `${target.name} does not work, and does not say why`, fix: fixes }
  } catch (error) {
    return { what: reasonOf(error), fix: null }
  }
}

// Of the agents that the owner named.
const createToldChecks = ({ journal, problems, clock }: CheckDeps) => {
  const openLogin = (name: string) => openEvents(journal, (repo) => repo === '').find((e) => keyOf(e) === keyOfLogin(name))
  return {
    seen: ({ name }: AgentTarget, found: Pick<Finding, 'what' | 'fix'> | null) => {
      const problem = problems.isOpen(keyOfLogin(name)) ? openLogin(name) : undefined
      if (problem !== undefined) noteCheck(journal, clock, name, problem, found === null)
      if (found === null) problems.isOver(keyOfAgent(name))
    },
    tell: (target: AgentTarget, { what, fix }: Pick<Finding, 'what' | 'fix'>) => {
      // The owner knows already if a run said it before the check did.
      if (!problems.isOpen(keyOfLogin(target.name))) problems.report(keyOfAgent(target.name), null, cannotBeUsed(target, fix === null ? what : `${what}. ${fix}`))
    },
    passedAgain: ({ name }: AgentTarget) => {
      const problem = openLogin(name)
      if (problem !== undefined && canCheckSee(journal, name, problem)) problems.isOver(keyOfLogin(name))
    },
  }
}

// What is known of each agent. null: it can be used. Only in memory: the first check after a start finds it out again.
const createFindings = (runs: AgentRuns) => {
  let findings: ReadonlyMap<string, Finding | null> = new Map()
  return {
    get: (name: string) => findings.get(name),
    note: (name: string, finding: Finding | null) => { findings = new Map([...findings, [name, finding]]) },
    // A check that passes says nothing about a login that ended during a run, unless a check has failed since.
    afterPass: (name: string): Finding | null => {
      const last = findings.get(name)
      if (last !== undefined) return last?.by === 'login' ? last : null
      const at = runs.loginEndedAt(name)
      return at === null ? null : { by: 'login', at, what: endedLogin(name), fix: null }
    },
  }
}

export const createAgentChecks = (deps: CheckDeps): AgentChecks => {
  const { problems, clock, runs, global } = deps
  const told = createToldChecks(deps)
  const findings = createFindings(runs)
  // As long as its service refuses, a check that passes does not mean that there is an agent again.
  const canWork = (target: AgentTarget) =>
    usesFor(target.use) === 'everything' && findings.get(target.name) === null && !problems.isOpen(keyOfLogin(target.name)) && !problems.isOpen(keyOfService(target.name))

  const isReady = async (target: AgentTarget, handle: PluginHandle): Promise<boolean> => {
    const found = await ask(target, handle)
    findings.note(target.name, found === null ? findings.afterPass(target.name) : { by: 'check', at: clock.now(), ...found })
    told.seen(target, found)
    if (found !== null && !isAuto(target)) told.tell(target, found)
    if (canWork(target)) problems.isOver(NONE_USABLE)
    return found === null
  }
  return {
    isReady,
    checkAgain: async (target, handle) => {
      if (await isReady(target, handle)) told.passedAgain(target)
    },
    toCheck: () => agentsInUse(global()).filter((a) =>
      problems.isOpen(keyOfAgent(a.name)) || problems.isOpen(keyOfLogin(a.name)) || (isAuto(a) && (findings.get(a.name) !== null || problems.isOpen(NONE_USABLE)))),
    loggedOut: (target, detail) => {
      findings.note(target.name, { by: 'login', at: clock.now(), what: detail, fix: null })
      if (!isAuto(target)) problems.report(keyOfLogin(target.name), null, cannotBeUsed(target, detail))
    },
    hasWorked: ({ name }) => {
      findings.note(name, null)
      problems.isOver(keyOfLogin(name))
      problems.isOver(keyOfService(name))
      problems.isOver(NONE_USABLE)
    },
    noneFound: () => {
      const words = agentsInUse(global()).filter(isAuto).flatMap(({ name }) => {
        const found = findings.get(name)
        return found == null ? [] : [`${sentence(withName(name, found.what))}${found.fix === null ? '' : ` ${sentence(found.fix)}`}`]
      })
      if (words.length > 0) problems.report(NONE_USABLE, null, `no agent can be used now. ${words.join(' ').replace(/\.$/, '')}`)
    },
    problemOf: (target) => {
      const found = findings.get(target.name) ?? null
      // It is tried again by then, because the owner may have logged in.
      if (found !== null && (found.by === 'check' || clock.now() - found.at < LAST_FOR_MS)) return { problem: logSafe(withName(target.name, found.what)), isFromRun: found.by === 'login' }
      const isLoggedOut = problems.isOpen(keyOfLogin(target.name))
      return { problem: isLoggedOut ? endedLogin(target.name) : null, isFromRun: isLoggedOut }
    },
  }
}
