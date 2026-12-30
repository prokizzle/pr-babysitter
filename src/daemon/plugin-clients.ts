// The forge, the agents and the notifiers as the program sees them. Each answer is checked here.
import { z } from 'zod'
import type { Agent, Forge, Notifier } from '../core/ports.js'
import { AGENT_METHODS } from '../protocol/agent.js'
import { FORGE_METHODS } from '../protocol/forge.js'
import type { PluginKind } from '../protocol/messages.js'
import { NOTIFIER_METHODS } from '../protocol/notifier.js'
import { PluginError, type PluginHandle } from './plugin-host.js'

const SECOND = 1000
const MINUTE = 60 * SECOND
const SHORT = 30 * SECOND
// For reads that take many pages.
const PAGED = 3 * MINUTE
const LOG = 5 * MINUTE
// A rebase or push of a big repo.
const GIT = 15 * MINUTE
// The agent plugin keeps the job's own limit. This is for ending the job and reporting it.
const AFTER_JOB = MINUTE

const LONGEST_PROBLEM = 2000

interface Method<P, R> {
  readonly params: z.ZodType<P>
  readonly result: z.ZodType<R>
}

const badAnswer = (h: PluginHandle, method: string, why: string): PluginError =>
  new PluginError('bad_answer', `${h.name}: ${method}: ${why.slice(0, LONGEST_PROBLEM)}`)

const checkKind = (h: PluginHandle, kind: PluginKind, method: string): void => {
  if (h.hello !== null && h.hello.kind !== kind)
    throw badAnswer(h, method, `it is a plugin of the kind ${h.hello.kind}, not ${kind}`)
}

const caller = (h: PluginHandle, kind: PluginKind) =>
  async <P, R>(
    name: string,
    method: Method<P, R>,
    params: P,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<R> => {
    checkKind(h, kind, name)
    const answer = await h.call(name, params, { timeoutMs, signal })
    // Again, because a plugin that was still starting had no hello. One that goes down right after its
    // answer has none either, but its kind cannot have changed.
    checkKind(h, kind, name)
    const checked = method.result.safeParse(answer)
    if (!checked.success) throw badAnswer(h, name, z.prettifyError(checked.error))
    return checked.data
  }

export const forgeClient = (h: PluginHandle): Forge => {
  const call = caller(h, 'forge')
  const m = FORGE_METHODS
  return {
    check: (p) => call('check', m.check, p, SHORT),
    identify: (p) => call('identify', m.identify, p, SHORT),
    profile: (p) => call('profile', m.profile, p, PAGED),
    overview: (p) => call('overview', m.overview, p, PAGED),
    facts: async (p) => {
      const facts = await call('facts', m.facts, p, PAGED)
      if (facts.number !== p.pr)
        throw badAnswer(h, 'facts', `it is about #${facts.number}, not #${p.pr}`)
      return facts
    },
    merged: async (p) => {
      const merged = await call('merged', m.merged, p, PAGED)
      const other = merged.find((pr) => !p.prs.includes(pr))
      if (other !== undefined) throw badAnswer(h, 'merged', `it names #${other}, which was not asked about`)
      return merged
    },
    readFile: (p) => call('readFile', m.readFile, p, MINUTE),
    saveLog: (p) => call('saveLog', m.saveLog, p, LOG),
    act: (p) => call('act', m.act, p, PAGED),
    workspace: (p) => call('workspace', m.workspace, p, GIT),
  }
}

export const agentClient = (h: PluginHandle): Agent => {
  const call = caller(h, 'agent')
  return {
    check: (p) => call('check', AGENT_METHODS.check, p, MINUTE),
    run: (p, signal) => call('run', AGENT_METHODS.run, p, p.limitMs + AFTER_JOB, signal),
  }
}

export const notifierClient = (h: PluginHandle): Notifier => {
  const call = caller(h, 'notifier')
  return {
    check: (p) => call('check', NOTIFIER_METHODS.check, p, SHORT),
    notify: (p) => call('notify', NOTIFIER_METHODS.notify, p, MINUTE),
  }
}
