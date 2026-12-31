// Which agents can be used, for `doctor` and `install`. An automatic one with a problem is no failure while another one
// does the work.
import { chooseAgents, type AgentsNow, type AgentState } from '../core/agent-order.js'
import { AGENT_PROGRAMS, isOnPath } from '../shared/find-program.js'
import { note, type AskedAgent, type Check } from './plugin-checks.js'

export interface Survey {
  readonly now: AgentsNow
  // Of each agent, and then who does the work.
  readonly checks: readonly Check[]
}

const problemIn = ({ checks }: AskedAgent): Check | undefined => checks.find((c) => c.status === 'failed')

/** `servicePath` null: nobody knows it. `known`: what the background program says, which also knows the last runs. */
export const surveyAgents = (asked: readonly AskedAgent[], servicePath: string | null, known: AgentsNow | null): Survey => {
  const isHidden = (name: string): boolean =>
    servicePath !== null && AGENT_PROGRAMS.some((program) => program === name) && !isOnPath(name, servicePath)
  const states = asked.map((a): AgentState => {
    const { name, use } = a.target
    const { runs = 0, faults = 0, isBehind = false, problem = null, isFromRun = false } = known?.agents.find((k) => k.name === name) ?? {}
    const found = problemIn(a)?.what ?? (isHidden(name) ? `the service cannot find ${name} in its PATH` : null)
    // What a job found out. A problem that a free check found can be over by now.
    const ofRun = found === null && isFromRun ? problem : null
    return { name, use, runs, faults, isBehind, problem: found ?? ofRun, isFromRun: ofRun !== null }
  })
  const now = chooseAgents(states)
  const soften = (use: AgentState['use'], check: Check): Check =>
    use !== 'auto' || check.status !== 'failed' || now.work === null
      ? check
      : note(`${check.what}. That is no problem, because ${now.work} works. To use it too: ${check.fix}`)
  return { now, checks: [...asked.flatMap((a) => a.checks.map((c) => soften(a.target.use, c))), note(now.why)] }
}

/** For the owner who installs the program. */
export const inShort = ({ now }: Survey, asked: readonly AskedAgent[]): string => {
  if (now.work !== null || asked.length === 0) return `${now.why}.`
  const repairs = asked.flatMap((a) => problemIn(a) ?? []).map(({ what, fix }) => `${what}. ${fix}.`)
  return `No agent can be used yet, so PRs that need one wait. ${repairs.join(' ')}`
}
