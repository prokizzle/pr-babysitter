// Gives one job at a time to `codex`, with the owner's own login. The program runs this file as a process of its own.
import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AgentReport, AgentResult, AgentRun } from '../../protocol/agent.js'
import { errorOf, servePlugin } from '../../protocol/serve.js'
import { endProgramsWithPlugin, runAgentProgram, type Ended, type RunFolders } from '../../shared/agent-program.js'
import { pathsFor } from '../../shared/paths.js'
import { createCatalog } from './catalog.js'
import { buildCodexArgs } from './command-line.js'
import { markOf, problem, readLogin } from './login.js'
import { chooseModels, modelsFor, priceOf, PRICES } from './models.js'
import { readResult, saysNoModel } from './result.js'

const VERSION = '0.1.0'
const PROGRAM = 'codex'
// Together less than what the program waits for a check.
const CHECK_LIMIT_MS = 30_000
const CATALOG_LIMIT_MS = 10_000
const [SCHEMA, ANSWER] = ['schema.json', 'answer.json']
const LOGIN_FILE = join(homedir(), '.codex', 'auth.json')

// Without a job. It gets the same environment as one.
const askCodex = (args: readonly string[], limitMs: number, signal: AbortSignal): Promise<Ended> =>
  runAgentProgram({ command: [PROGRAM, ...args], cwd: null, input: '', limitMs }, signal)

// Its folder is there once babysit has run, and is closed to every job.
const catalog = createCatalog({
  ask: (signal) => askCodex(['debug', 'models'], CATALOG_LIMIT_MS, signal),
  file: join(pathsFor(homedir()).state, 'codex-models.json'),
  now: Date.now,
})

const checkLogin = async (signal: AbortSignal): Promise<AgentReport> => {
  try {
    const status = await askCodex(['login', 'status'], CHECK_LIMIT_MS, signal)
    const report = readLogin(status)
    catalog.loginIs(report.ok ? markOf(status, LOGIN_FILE) : null)
    return report
  } catch (error) {
    return problem(errorOf(error).message, 'Install Codex, and check that PATH has its folder')
  }
}

const check = async (signal: AbortSignal): Promise<AgentReport> => {
  const report = await checkLogin(signal)
  if (report.ok) return { ...report, models: { defaults: chooseModels(await catalog.offered(signal)), prices: PRICES } }
  // The next login can be another one.
  catalog.forget()
  return report
}

const start = (run: AgentRun, signal: AbortSignal): Promise<Ended> => {
  // Codex refuses a folder that is reached through a link.
  const cwd = existsSync(run.cwd) ? realpathSync(run.cwd) : run.cwd
  const command = ({ files, temporary }: RunFolders) =>
    [PROGRAM, ...buildCodexArgs({ ...run, cwd }, { schema: join(files, SCHEMA), answer: join(files, ANSWER), temporary })]
  return runAgentProgram({ command, files: { [SCHEMA]: JSON.stringify(run.schema) }, answerFile: ANSWER, cwd, input: run.prompt, limitMs: run.limitMs }, signal)
}

const runWith = async (run: AgentRun, signal: AbortSignal): Promise<AgentResult> =>
  ({ ...readResult(await start(run, signal)), price: priceOf(run.model) })

const run = async (asked: AgentRun, signal: AbortSignal): Promise<AgentResult> => {
  if (asked.model !== null) return runWith(asked, signal)
  const models = modelsFor(asked.tier, await catalog.offered(signal))
  const began = Date.now()
  const inTimeLeft = (model: string | null): AgentRun => ({ ...asked, model, limitMs: Math.max(1, asked.limitMs - (Date.now() - began)) })
  for (const model of models) {
    const ended = await start(inTimeLeft(model), signal)
    if (!saysNoModel(ended)) return { ...readResult(ended), price: priceOf(model) }
    // The catalog was wrong, and that is no fault of the job. Nothing has run yet.
    catalog.refuse(model)
  }
  return runWith(inTimeLeft(null), signal)
}

endProgramsWithPlugin()
servePlugin('agent', 'codex', VERSION, { check: (_, signal) => check(signal), run })
