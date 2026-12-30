// The login service of macOS. launchd starts the background program at login, and again after a failure.
import { execFile } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { findSecrets, redact } from '../shared/redact.js'

export const LABEL = 'dev.babysit.daemon'

export interface ServiceProgram {
  readonly node: string
  readonly script: string
  // The PATH of the service. launchd gives almost none, and does not read the owner's shell files.
  readonly path: string
  readonly logDir: string
}

// Runs launchctl with these arguments. `error` is what it printed as an error.
export type Launchctl = (args: readonly string[]) => Promise<{ readonly code: number; readonly error: string }>

export interface ServiceHost {
  readonly home: string
  // Of the owner, because each user has services of their own.
  readonly uid: number
  readonly launchctl: Launchctl
  wait(ms: number): Promise<void>
}

const NODE_FLAG = '--disable-warning=ExperimentalWarning'
const OWNER_ONLY = 0o600
// The program first ends the action that runs. After this, launchd kills it.
const EXIT_TIMEOUT_S = 30
const LOOK_EVERY_MS = 250
const LONGEST_END_MS = (EXIT_TIMEOUT_S + 15) * 1000
const LONGEST_ERROR = 500

const CONTROL = /\p{Cc}/u
const isUsable = (path: string): boolean => isAbsolute(path) && !CONTROL.test(path) && findSecrets(path).length === 0

/** Leaves out each folder that is there twice, is not absolute, or has something in its name that looks like a secret. */
export const servicePath = (path: string): string => [...new Set(path.split(delimiter))].filter(isUsable).join(delimiter)

const ESCAPES = [['&', '&amp;'], ['<', '&lt;'], ['>', '&gt;'], ['"', '&quot;'], ["'", '&apos;']] as const
const escaped = (text: string): string => ESCAPES.reduce((all, [plain, code]) => all.replaceAll(plain, code), text)
const unescaped = (text: string): string => ESCAPES.toReversed().reduce((all, [plain, code]) => all.replaceAll(code, plain), text)

const mustBeUsable = (what: string, path: string): void => {
  if (!isUsable(path)) throw new Error(`The path of ${what} cannot be used for the service. It must be absolute, without control characters and without anything that looks like a secret.`)
}

// KeepAlive: only after a failure, so that a program that was told to stop stays ended. Its output goes nowhere, because
// nothing would take secrets out of it. The program writes its own log.
export const plist = ({ node, script, path, logDir }: ServiceProgram): string => {
  mustBeUsable('Node', node)
  mustBeUsable('the program', script)
  mustBeUsable('the logs', logDir)
  const args = [node, NODE_FLAG, script, 'daemon', '--log-dir', logDir]
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((arg) => `    <string>${escaped(arg)}</string>`).join('\n')}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${escaped(servicePath(path))}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ExitTimeOut</key>
  <integer>${EXIT_TIMEOUT_S}</integer>
  <key>StandardOutPath</key>
  <string>/dev/null</string>
  <key>StandardErrorPath</key>
  <string>/dev/null</string>
</dict>
</plist>
`
}

// Only of a text that `plist` made. null: it is another one.
const readPlist = (text: string): ServiceProgram | null => {
  const [, list = ''] = /<array>([\s\S]*?)<\/array>/.exec(text) ?? []
  const [node, , script, , , logDir] = Array.from(list.matchAll(/<string>([^<]*)<\/string>/g), (m) => unescaped(m[1] ?? ''))
  const path = /<key>PATH<\/key>\s*<string>([^<]*)<\/string>/.exec(text)?.[1]
  if (node === undefined || script === undefined || logDir === undefined || path === undefined) return null
  return { node, script, logDir, path: unescaped(path) }
}

const fileOf = ({ home }: ServiceHost): string => join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`)
const domainOf = ({ uid }: ServiceHost): string => `gui/${uid}`
const targetOf = (host: ServiceHost): string => `${domainOf(host)}/${LABEL}`
const isLoaded = async (host: ServiceHost): Promise<boolean> => (await host.launchctl(['print', targetOf(host)])).code === 0

const saidBy = ({ code, error }: Awaited<ReturnType<Launchctl>>): string =>
  `launchctl ended with code ${code}. ${redact(error).trim().slice(0, LONGEST_ERROR)}`.trim()

// launchctl answers before the program has ended, and a new one cannot be loaded until then.
const end = async (host: ServiceHost): Promise<boolean> => {
  if (!(await isLoaded(host))) return false
  const answer = await host.launchctl(['bootout', targetOf(host)])
  for (let waited = 0; waited <= LONGEST_END_MS; waited += LOOK_EVERY_MS) {
    if (!(await isLoaded(host))) return true
    await host.wait(LOOK_EVERY_MS)
  }
  throw new Error(`The service that runs did not end: ${saidBy(answer)}. Try again, or log out and in.`)
}

// Renamed into place, so that launchd never reads half a file.
const write = (file: string, text: string): void => {
  mkdirSync(join(file, '..'), { recursive: true })
  const temporary = `${file}.${process.pid}.tmp`
  try {
    writeFileSync(temporary, text, { mode: OWNER_ONLY })
    chmodSync(temporary, OWNER_ONLY)
    renameSync(temporary, file)
  } catch (error) {
    rmSync(temporary, { force: true })
    throw error
  }
}

/** Installs the service, or updates the one that is there, and starts it. */
export const installService = async (host: ServiceHost, program: ServiceProgram): Promise<{ readonly isNew: boolean }> => {
  const file = fileOf(host)
  const isNew = !existsSync(file)
  write(file, plist(program))
  await end(host)
  const answer = await host.launchctl(['bootstrap', domainOf(host), file])
  if (answer.code !== 0)
    throw new Error(`The service is written, but could not be started: ${saidBy(answer)}. Log in to the desktop of this Mac, and run again: babysit install`)
  return { isNew }
}

export const uninstallService = async (host: ServiceHost): Promise<{ readonly wasThere: boolean }> => {
  const file = fileOf(host)
  const wasLoaded = await end(host)
  const wasThere = existsSync(file)
  rmSync(file, { force: true })
  return { wasThere: wasThere || wasLoaded }
}

export interface ServiceState {
  readonly installed: ServiceProgram | 'no' | 'unreadable'
  // null: launchctl could not say it, because of `trouble`.
  readonly isLoaded: boolean | null
  readonly trouble: string | null
}

const installedIn = (file: string): ServiceState['installed'] => {
  try {
    return readPlist(readFileSync(file, 'utf8')) ?? 'unreadable'
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT' ? 'no' : 'unreadable'
  }
}

/** Never rejects. What the file says is there also without launchctl. */
export const serviceState = async (host: ServiceHost): Promise<ServiceState> => {
  const installed = installedIn(fileOf(host))
  try {
    return { installed, isLoaded: await isLoaded(host), trouble: null }
  } catch (error) {
    return { installed, isLoaded: null, trouble: error instanceof Error ? error.message : String(error) }
  }
}

const LAUNCHCTL_LIMIT_MS = 60_000

/** `program` is where launchctl is. It rejects only if that could not be run to its end. */
export const launchctlAt = (program: string): Launchctl => (args) =>
  new Promise((resolve, reject) => {
    execFile(program, [...args], { timeout: LAUNCHCTL_LIMIT_MS }, (error, _, stderr) => {
      if (error === null) return resolve({ code: 0, error: stderr })
      if (typeof error.code === 'number') return resolve({ code: error.code, error: stderr })
      reject(new Error(`${program} could not be run: ${error.code ?? error.signal ?? 'unknown'}`))
    })
  })
