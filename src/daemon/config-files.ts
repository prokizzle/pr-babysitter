// The owner's three files as text: reading them, checking them together, and writing one safely.
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { stringify } from 'smol-toml'
import { z } from 'zod'
import { parseOwnerConfig, parseRules } from '../core/settings.js'
import { agentErrors } from './agents.js'
import { notifierErrors } from './notifiers.js'
import {
  failed,
  parseToml,
  type OwnerConfig,
  type Parsed,
  type StandingRule,
} from '../core/settings-schema.js'

export const FILES = ['config', 'repos', 'rules'] as const
export type FileName = (typeof FILES)[number]
export type Texts = Readonly<Record<FileName, string>>

export interface WatchedRepo {
  readonly repo: string
  readonly path: string
  readonly mode: 'act' | 'watch-only'
  readonly paused: boolean
}

export interface Config {
  readonly owner: OwnerConfig
  readonly rules: readonly StandingRule[]
  readonly repos: readonly WatchedRepo[]
}

const reposFile = z.strictObject({
  repo: z
    .array(
      z.strictObject({
        repo: z.string().regex(/^[^/\s]+\/[^/\s]+$/, 'expected owner/name'),
        path: z.string().refine(isAbsolute, 'expected an absolute path'),
        mode: z.enum(['act', 'watch-only']).default('act'),
        paused: z.boolean().default(false),
      }),
    )
    .default([]),
})

const parseRepos = (text: string): Parsed<readonly WatchedRepo[]> => {
  const file = parseToml(text, reposFile)
  if (!file.ok) return file
  const names = file.value.repo.map((r) => r.repo.toLowerCase())
  const twice = names.filter((name, i) => names.indexOf(name) !== i)
  if (twice.length > 0) return failed(twice.map((name) => `${name} is in the list twice`))
  return { ok: true, value: file.value.repo }
}

const errorsIn = (name: FileName, parsed: Parsed<unknown>): readonly string[] =>
  parsed.ok ? [] : parsed.errors.map((e) => `${name}.toml: ${e}`)

// The three belong together: the names in one are checked against the list in another.
export const parseConfig = (texts: Texts): Parsed<Config> => {
  const repos = parseRepos(texts.repos)
  const rules = parseRules(texts.rules)
  if (!repos.ok || !rules.ok) return failed([...errorsIn('repos', repos), ...errorsIn('rules', rules)])
  const owner = parseOwnerConfig(texts.config, repos.value.map((r) => r.repo))
  if (!owner.ok) return failed(errorsIn('config', owner))
  const wrong = [...agentErrors(owner.value.global), ...notifierErrors(owner.value.global)]
  if (wrong.length > 0) return failed(errorsIn('config', failed(wrong)))
  return { ok: true, value: { owner: owner.value, rules: rules.value, repos: repos.value } }
}

const codeOf = (error: unknown): string =>
  error instanceof Error && 'code' in error ? String(error.code) : String(error)

const readText = (path: string): string => {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    // A file that is not there says nothing. One that cannot be read could say something.
    if (codeOf(error) === 'ENOENT') return ''
    throw error
  }
}

export const readTexts = (folder: string): Parsed<Texts> => {
  const read = FILES.map((name): Parsed<readonly [FileName, string]> => {
    try {
      return { ok: true, value: [name, readText(join(folder, `${name}.toml`))] }
    } catch (error) {
      return failed([`${name}.toml: cannot be read (${codeOf(error)})`])
    }
  })
  const errors = read.flatMap((r) => (r.ok ? [] : r.errors))
  if (errors.length > 0) return failed(errors)
  return { ok: true, value: Object.fromEntries(read.flatMap((r) => (r.ok ? [r.value] : []))) as unknown as Texts }
}

// The file can be a link to one that the owner keeps elsewhere, which must stay a link.
const targetOf = (path: string): string => {
  try {
    return realpathSync(path)
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return path
    throw error
  }
}

// Renamed into place, so that a crash never leaves half a file.
export const writeText = (folder: string, name: FileName, text: string): void => {
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const target = targetOf(join(folder, `${name}.toml`))
  const temporary = `${target}.${process.pid}.tmp`
  try {
    writeFileSync(temporary, text, { mode: 0o600, flush: true })
    renameSync(temporary, target)
  } catch (error) {
    rmSync(temporary, { force: true })
    throw error
  }
}

export const reposText = (repos: readonly WatchedRepo[]): string =>
  `# Written by babysit add, remove, pause and resume.\n\n${stringify({ repo: repos.map((r) => ({ ...r })) })}\n`

export const withRule = (text: string, { guidance, ...rule }: StandingRule): string => {
  const table = stringify({ rule: [{ ...rule, ...(guidance === null ? {} : { guidance }) }] })
  const before = text === '' || text.endsWith('\n') ? text : `${text}\n`
  return `${before}${before === '' ? '' : '\n'}${table}\n`
}
