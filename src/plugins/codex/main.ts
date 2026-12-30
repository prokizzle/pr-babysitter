// Gives one job at a time to `codex`, with the owner's own login. The program runs this file as a process of its own.
import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentRun, CheckReport } from '../../protocol/agent.js'
import { errorOf, servePlugin } from '../../protocol/serve.js'
import { endProgramsWithPlugin, runAgentProgram, type Ended } from '../../shared/agent-program.js'
import { buildCodexArgs } from './command-line.js'
import { readResult } from './result.js'

const VERSION = '0.1.0'
const PROGRAM = 'codex'
const CHECK_LIMIT_MS = 30_000
const NO_LOGIN = /^not logged in\b/im
const [SCHEMA, ANSWER] = ['schema.json', 'answer.json']

const problem = (what: string, fix: string): CheckReport => ({ ok: false, problems: [{ what, fix }] })

const check = async (signal: AbortSignal): Promise<CheckReport> => {
  try {
    const { code, stdout, stderr } = await runAgentProgram({ command: [PROGRAM, 'login', 'status'], cwd: null, input: '', limitMs: CHECK_LIMIT_MS }, signal)
    if (code === 0) return { ok: true, problems: [] }
    // What it says can hold a part of a key. That goes nowhere.
    if (NO_LOGIN.test(`${stdout}\n${stderr}`)) return problem(`${PROGRAM} is not logged in`, `Run: ${PROGRAM} login`)
    return problem(`${PROGRAM} does not say whether it is logged in`, 'Update Codex')
  } catch (error) {
    return problem(errorOf(error).message, 'Install Codex, and check that PATH has its folder')
  }
}

const start = (run: AgentRun, signal: AbortSignal): Promise<Ended> => {
  // Codex refuses a folder that is reached through a link.
  const cwd = existsSync(run.cwd) ? realpathSync(run.cwd) : run.cwd
  const command = (folder: string) => [PROGRAM, ...buildCodexArgs({ ...run, cwd }, { schema: join(folder, SCHEMA), answer: join(folder, ANSWER) })]
  return runAgentProgram({ command, files: { [SCHEMA]: JSON.stringify(run.schema) }, answerFile: ANSWER, cwd, input: run.prompt, limitMs: run.limitMs }, signal)
}

endProgramsWithPlugin()
servePlugin('agent', 'codex', VERSION, {
  check: (_, signal) => check(signal),
  run: async (run, signal) => readResult(await start(run, signal)),
})
