import type { Command } from 'commander'
import { uninstallService } from '../service/launchd.js'
import { pathsFor } from '../shared/paths.js'
import type { Io } from './context.js'

export const uninstallCommand = (program: Command, io: Io): void => {
  program
    .command('uninstall')
    .description('Stop babysit, and do not start it at login any more. Config and history stay')
    .action(async () => {
      const { config, state } = pathsFor(io.home)
      const { wasThere } = await uninstallService({ home: io.home, ...io.machine })
      io.out(`${wasThere ? 'The service is removed.' : 'There was no service.'}\nYour config stays in ${config}\nThe history and the logs stay in ${state}\n`)
    })
}
