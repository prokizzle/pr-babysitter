// Asks another Node on this computer which version it is.
import { execFile } from 'node:child_process'

// The one that babysit needs. package.json says it too.
export const NODE_MAJOR = '24'
const LIMIT_MS = 10_000

const reasonFor = ({ code, killed }: { readonly code?: string | number | null; readonly killed?: boolean }): string => {
  if (killed === true) return 'it did not answer'
  return typeof code === 'number' ? `it ended with code ${code}` : `it could not be run: ${code ?? 'unknown'}`
}

/** Such as 24.13.0. Rejects with a reason in plain words. It gets no environment, so that nothing there can change it. */
export const versionOfNode = (node: string, limitMs = LIMIT_MS): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(node, ['--version'], { env: {}, timeout: limitMs, killSignal: 'SIGKILL' }, (error, stdout) => {
      if (error !== null) return reject(new Error(reasonFor(error)))
      const version = /^v(\d+\.\d+\.\d+\S*)\s*$/.exec(stdout)?.[1]
      if (version === undefined) return reject(new Error('it is no Node'))
      resolve(version)
    })
  })
