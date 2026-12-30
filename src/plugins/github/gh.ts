// The way to GitHub: the owner's `gh`, which keeps the login. Every answer is checked here before use.
import { z } from 'zod'
import type { Read } from '../../protocol/forge.js'
import { run, type Environment, type Ran, type RunOptions } from './process.js'

const LONGEST_ERROR = 500
const LONGEST_PROBLEM = 1000

export class GhError extends Error {
  // null: not an HTTP error, or an unknown one.
  readonly status: number | null
  constructor(message: string) {
    super(message.trim().slice(0, LONGEST_ERROR) || 'gh failed without a reason')
    const status = /\bHTTP (\d{3})\b/.exec(message)?.[1]
    this.status = status === undefined ? null : Number(status)
  }
}

export interface Page<T> {
  readonly pageInfo: { readonly hasNextPage: boolean; readonly endCursor: string | null }
  readonly nodes: readonly T[]
}
export const pageOf = <T extends z.ZodType>(node: T) =>
  z.object({
    pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
    nodes: z.array(node),
  })

// Asks for one page after the other. A page that fails, fails all.
export const allPages = async <T>(ask: (after: string | null) => Promise<Page<T>>): Promise<readonly T[]> => {
  let nodes: readonly T[] = []
  let after: string | null = null
  for (;;) {
    const page: Page<T> = await ask(after)
    nodes = [...nodes, ...page.nodes]
    const { hasNextPage, endCursor } = page.pageInfo
    if (!hasNextPage) return nodes
    if (endCursor === null || endCursor === after) throw new GhError('GitHub did not say where the next page is')
    after = endCursor
  }
}

const graphqlError = z.object({ type: z.string().optional(), path: z.array(z.unknown()).optional(), message: z.string() })
export type GraphqlError = z.output<typeof graphqlError>

const environment = (env: Environment): Environment => ({
  ...env,
  NO_COLOR: '1',
  CLICOLOR_FORCE: '0',
  GH_PROMPT_DISABLED: '1',
  GH_NO_UPDATE_NOTIFIER: '1',
})

const parse = <T>(text: string, shape: z.ZodType<T>, what: string): T => {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new GhError(`${what}: the answer is not JSON`)
  }
  const checked = shape.safeParse(json)
  if (checked.success) return checked.data
  throw new GhError(`${what}: unexpected answer: ${z.prettifyError(checked.error).slice(0, LONGEST_PROBLEM)}`)
}

export interface Answer<T> {
  readonly value: T
  readonly headers: ReadonlyMap<string, string>
}

// `gh api --include` prints the status line, the headers, an empty line and the body.
const splitHeaders = (output: string): { readonly headers: ReadonlyMap<string, string>; readonly body: string } => {
  const end = /\r?\n\r?\n/.exec(output)
  if (end === null) return { headers: new Map(), body: output }
  const lines = output.slice(0, end.index).split(/\r?\n/).slice(1)
  const headers = lines.map((line) => {
    const colon = line.indexOf(':')
    return [line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim()] as const
  })
  return { headers: new Map(headers), body: output.slice(end.index + end[0].length) }
}

export type Gh = ReturnType<typeof createGh>

export const createGh = (env: Environment, signal: AbortSignal) => {
  const start = (args: readonly string[], options: Partial<RunOptions> = {}): Promise<Ran> =>
    run('gh', args, { ...options, env: environment(env), signal })
  const command = async (args: readonly string[], options: Partial<RunOptions> = {}): Promise<string> => {
    const { code, stdout, stderr } = await start(args, options)
    if (code !== 0) throw new GhError(stderr)
    return stdout
  }
  return {
    // Gives the output. A failure is an error.
    command,
    // `isHarmless`: errors for which GitHub's answer is used all the same, with null in that place.
    graphql: async <T>(
      query: string,
      variables: Readonly<Record<string, unknown>>,
      shape: z.ZodType<T>,
      isHarmless: (error: GraphqlError) => boolean = () => false,
    ): Promise<T> => {
      const input = JSON.stringify({ query, variables })
      const { code, stdout, stderr } = await start(['api', 'graphql', '--input', '-'], { input })
      const errors = stdout.trim().startsWith('{')
        ? (parse(stdout, z.object({ errors: z.array(graphqlError).optional() }), 'GitHub').errors ?? [])
        : []
      const bad = errors.find((error) => !isHarmless(error))
      if (bad !== undefined) throw new GhError(bad.message)
      if (code !== 0 && errors.length === 0) throw new GhError(stderr)
      return parse(stdout, z.object({ data: shape }), 'GitHub').data
    },
    get: async <T>(path: string, shape: z.ZodType<T>): Promise<Answer<T>> => {
      const { headers, body } = splitHeaders(await command(['api', '--include', path]))
      return { headers, value: parse(body, shape, path) }
    },
    // Every page. If one fails, `gh` ends with an error, whatever it has printed by then.
    list: async <T>(path: string, item: z.ZodType<T>): Promise<readonly T[]> =>
      parse(await command(['api', '--paginate', '--slurp', path]), z.array(z.array(item)), path).flat(),
    diff: (path: string): Promise<string> =>
      command(['api', '--header', 'Accept: application/vnd.github.diff', path]),
    // The body goes through standard input, so no text of a comment is ever on a command line.
    send: (method: 'POST' | 'PUT' | 'PATCH', path: string, body: Readonly<Record<string, unknown>>): Promise<string> =>
      command(['api', '--method', method, path, '--input', '-'], { input: JSON.stringify(body) }),
  }
}

export const splitRepo = (repo: string): { readonly owner: string; readonly name: string } => {
  const [owner = '', name = ''] = repo.split('/')
  return { owner, name }
}

export const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

// For facts that may be missing: the failure becomes part of the answer.
export const attempt = async <T>(work: Promise<T> | (() => Promise<T>)): Promise<Read<T>> => {
  try {
    return { ok: true, value: await (typeof work === 'function' ? work() : work) }
  } catch (error) {
    return { ok: false, reason: reasonOf(error) }
  }
}
