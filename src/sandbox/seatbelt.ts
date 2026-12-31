import { dirname } from 'node:path'
import { realPath, withLinkTargets } from './links.js'

export type SandboxLimits = {
  readonly writable: readonly string[]
  readonly denyRead: readonly string[]
}

// The devices that ordinary programs write to. Other terminals are not here.
const DEVICES = ['/dev/null', '/dev/zero', '/dev/tty', '/dev/dtracehelper'] as const
const DNS_SOCKET = '/private/var/run/mDNSResponder'
const KEYCHAIN_SERVICES = [
  'com.apple.SecurityServer',
  'com.apple.securityd',
  'com.apple.securityd.xpc',
  'com.apple.securityd.general',
  'com.apple.secd',
] as const
// Launch services and Apple events: both make another process act for the caller.
const LAUNCH_SERVICES = [
  'com.apple.coreservices.launchservicesd',
  'com.apple.lsd.open',
  'com.apple.coreservices.appleevents',
] as const

const quote = (text: string): string => `"${text.replace(/[\\"]/g, '\\$&')}"`
const filters = (kind: string, values: readonly string[]): string =>
  values.map((value) => `(${kind} ${quote(value)})`).join(' ')
const rule = (action: string, kind: string, values: readonly string[]): readonly string[] =>
  values.length === 0 ? [] : [`(${action} ${filters(kind, values)})`]
const socketRule = (action: string, kind: string, paths: readonly string[]): readonly string[] =>
  paths.map((path) => `(${action} network-outbound (remote unix-socket ${filters(kind, [path])}))`)

const ancestors = (path: string): readonly string[] =>
  dirname(path) === path ? [] : [dirname(path), ...ancestors(dirname(path))]

/**
 * A profile for `/usr/bin/sandbox-exec -p`. In a profile the last matching rule
 * wins, so the order below matters.
 */
export const seatbeltProfile = ({ writable, denyRead }: SandboxLimits): string => {
  const open = writable.map(realPath)
  const closed = withLinkTargets(denyRead, open)
  return [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    ...rule('allow file-write*', 'literal', DEVICES),
    ...rule('allow file-write*', 'subpath', open),
    ...rule('deny file-read* file-write* file-link', 'subpath', closed),
    // Moving a parent folder would move a closed path out from under its rule.
    ...rule('deny file-write-unlink', 'literal', [...new Set(closed.flatMap(ancestors))]),
    '(deny network-outbound (remote unix-socket))',
    ...socketRule('allow', 'literal', [DNS_SOCKET]),
    ...socketRule('allow', 'subpath', open),
    ...socketRule('deny', 'subpath', closed),
    ...rule('deny mach-lookup', 'global-name', [...KEYCHAIN_SERVICES, ...LAUNCH_SERVICES]),
    // The environment of the owner's other programs, with the tokens in it. macOS
    // allows this read if either rule allows it, so neither works without the other.
    '(deny sysctl-read (sysctl-name-prefix "kern.procargs"))',
    '(deny process-info-pidinfo)',
    '(allow process-info-pidinfo (target same-sandbox))',
    '(deny lsopen)',
    '(deny appleevent-send)',
    '(deny job-creation)',
  ].join('\n')
}
