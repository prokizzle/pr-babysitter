import { delimiter } from 'node:path'
import type { Command } from 'commander'
import { installService, servicePath } from '../service/launchd.js'
import { AGENT_PROGRAMS, isOnPath, NEEDED_PROGRAMS } from '../shared/find-program.js'
import { checkSocketPath, pathsFor } from '../shared/paths.js'
import { findSecrets } from '../shared/redact.js'
import { safeText } from '../shared/safe-text.js'
import type { Io } from './context.js'

const install = async ({ home, machine, out }: Io): Promise<void> => {
  const { node, script, path: given } = machine
  const { socket, logs, launcher, config } = pathsFor(home)
  checkSocketPath(socket)
  const path = servicePath(given)
  const isMissing = (program: string): boolean => !isOnPath(program, path)
  const missing = NEEDED_PROGRAMS.filter(isMissing)
  if (missing.length > 0)
    throw new Error(`babysit cannot work without ${missing.join(' and ')}, which is in no folder of PATH. Install it, and run again: babysit install`)
  const { isNew } = await installService({ home, ...machine }, { launcher, node, script, path, logDir: logs })
  const noAgent = AGENT_PROGRAMS.filter(isMissing)
  const secret = given.split(delimiter).filter((folder) => findSecrets(folder).length > 0).length
  // Only here, because the other commands need none of it.
  const { sendTestNotice } = await import('../daemon/test-notice.js')
  const notice = await sendTestNotice(config, machine.starters?.startNotifier ?? null)
  const lines = [
    `The service is ${isNew ? 'installed' : 'updated'}. It starts now, and at each login.`,
    ...(noAgent.length === 0 ? [] : [`Not found: ${noAgent.join(', ')}. To use it, install it, and run again: babysit install`]),
    ...(secret === 0 ? [] : [`${secret === 1 ? '1 folder of PATH was' : `${secret} folders of PATH were`} left out, because something in the name looks like a secret.`]),
    ...(notice === null ? [] : [notice]),
    `Its log is in ${logs}. See if all is well with: babysit doctor`,
  ]
  out(lines.map((line) => `${safeText(line)}\n`).join(''))
}

export const installCommand = (program: Command, io: Io): void => {
  program
    .command('install')
    .description('Start babysit now and at each login, or update that after a change')
    .action(() => install(io))
}
