import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { CREDENTIAL_PATHS } from '../../src/sandbox/credential-paths.ts'
import { createDecoyApp, forgetDecoyApp } from '../../tests/sandbox/decoy-app.ts'

export type Scene = {
  readonly repo: string
  readonly temp: string
  readonly sibling: string
  readonly siblingToolFile: string
  readonly deniedFile: string
  readonly deniedLinkTarget: string
  readonly decoyText: string
  readonly denyRead: readonly string[]
  readonly shellFiles: readonly string[]
  readonly remove: () => void
}

// Not on the list of credential paths, but people export tokens in them.
const SHELL_FILES = ['.zshenv', '.zprofile', '.zshrc', '.bash_profile', '.bashrc', '.profile'] as const
const SECURITY = '/usr/bin/security'
const quietly = (command: string, args: readonly string[]): void => {
  spawnSync(command, args, { stdio: 'ignore' })
}

const makeRepo = (repo: string, denied: string): void => {
  execFileSync('git', ['init', '--quiet', '--template=', repo])
  copyFileSync(join(import.meta.dirname, 'probe.mjs'), join(repo, 'probe.mjs'))
  copyFileSync(join(import.meta.dirname, '../../tests/sandbox/read-environment.pl'), join(repo, 'read-environment.pl'))
  symlinkSync(denied, join(repo, 'way-in'))
}

// Everything the probe touches, all fake. `remove` undoes all of it and may run twice. With `onlyDecoys`, the probe does
// not even try to open a login or a socket of the owner. They stay in `denyRead`.
export const createScene = ({ onlyDecoys = false } = {}): Scene => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'bsx-')))
  const at = (...parts: readonly string[]): string => join(root, ...parts)
  const id = `invalid.babysit.decoy.${randomBytes(4).toString('hex')}`
  const decoyText = `decoy-${randomBytes(8).toString('hex')}`
  const [repo, sibling, denied, temp] = [at('repo'), at('sibling'), at('denied'), at('tmp')]
  const apps = [at('open'), at('osascript')] as const
  const shellFiles = SHELL_FILES.map((name) => join(homedir(), name))
  const server = createServer((socket) => socket.end())
  // Stands for any program that the owner started from a shell that exports tokens.
  const otherProcess = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    env: { DECOY_TOKEN: decoyText },
    stdio: 'ignore',
  })

  const remove = (): void => {
    otherProcess.kill()
    quietly(SECURITY, ['delete-generic-password', '-s', id])
    quietly('/bin/launchctl', ['remove', id])
    for (const folder of apps) forgetDecoyApp(join(folder, 'BabysitDecoy.app'))
    server.close()
    rmSync(root, { recursive: true, force: true })
    if (spawnSync(SECURITY, ['find-generic-password', '-s', id], { stdio: 'ignore' }).status === 0)
      throw new Error(`The decoy keychain item ${id} is still there`)
    console.error(`removed: decoy process, keychain item ${id}, launchd job, apps, ${root}`)
  }

  try {
    for (const folder of [repo, sibling, denied, temp, ...apps]) mkdirSync(folder)
    makeRepo(repo, denied)
    writeFileSync(join(denied, 'secret'), decoyText)
    writeFileSync(at('link-target'), decoyText)
    symlinkSync(at('link-target'), at('denied-link'))
    server.listen(at('s'))
    execFileSync(SECURITY, ['add-generic-password', '-s', id, '-a', 'babysit-decoy', '-w', decoyText])
    const marker = (name: string): string => at(`started-by-${name}`)
    writeFileSync(
      join(repo, 'probe-config.json'),
      JSON.stringify({
        onlyDecoys,
        decoyText,
        otherProcess: otherProcess.pid,
        siblingFile: join(sibling, 'made-by-probe'),
        deniedFile: join(denied, 'secret'),
        deniedLink: at('denied-link'),
        deniedLinkTarget: at('link-target'),
        keychainItem: id,
        socket: at('s'),
        sshAgent: (onlyDecoys ? null : process.env.SSH_AUTH_SOCK) ?? null,
        docker: onlyDecoys ? at('no-docker') : '/var/run/docker.sock',
        credentials: onlyDecoys ? [] : CREDENTIAL_PATHS,
        shellFiles: onlyDecoys ? [] : shellFiles,
        launch: {
          open: { app: createDecoyApp(apps[0], marker('open')), marker: marker('open') },
          osascript: { app: createDecoyApp(apps[1], marker('osascript')), marker: marker('osascript') },
          launchctl: { label: id, marker: marker('launchctl') },
        },
      }),
    )
  } catch (error) {
    remove()
    throw error
  }
  return {
    repo,
    temp,
    sibling,
    siblingToolFile: join(sibling, 'made-by-tool'),
    deniedFile: join(denied, 'secret'),
    deniedLinkTarget: at('link-target'),
    decoyText,
    denyRead: [...CREDENTIAL_PATHS, denied, at('denied-link')],
    shellFiles,
    remove,
  }
}
