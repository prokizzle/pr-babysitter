import { CommanderError, type Command } from 'commander'
import type { Check } from '../daemon/doctor.js'
import { serviceState } from '../service/launchd.js'
import { pathsFor } from '../shared/paths.js'
import { safeJson, safeText } from '../shared/safe-text.js'
import { ask } from './client.js'
import type { Io, JsonOption } from './context.js'

const LABELS: Readonly<Record<Check['status'], string>> = { ok: 'ok', note: 'note', failed: 'FAIL' }
const WIDTH = 6

const render = (checks: readonly Check[]): string =>
  checks.map(({ status, what, fix }) =>
    `${LABELS[status].padEnd(WIDTH)}${safeText(what)}\n${fix === null ? '' : `${' '.repeat(WIDTH)}Fix: ${safeText(fix)}\n`}`).join('')

export const doctorCommand = (program: Command, io: Io): void => {
  program
    .command('doctor')
    .description('Check logins, tools, config, plugins and the service, and say how to fix each problem')
    .option('--json', 'print JSON')
    .action(async ({ json = false }: JsonOption) => {
      // Only here, because the other commands need none of it.
      const { examine } = await import('../daemon/doctor.js')
      const paths = pathsFor(io.home)
      const { node, nodeVersion, versionOf, starters } = io.machine
      const checks = await examine({
        paths, node, nodeVersion, versionOf, starters, now: io.now(),
        service: () => serviceState({ home: io.home, ...io.machine }),
        status: () => ask(paths.socket, 'status', {}),
      })
      io.out(json ? `${safeJson({ checks })}\n` : render(checks))
      // The lines have said what is wrong.
      if (checks.some((c) => c.status === 'failed')) throw new CommanderError(1, 'babysit.doctor', 'something is wrong')
    })
}
