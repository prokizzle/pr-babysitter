// The settings that a repo has in its own file. A file that is wrong is never taken for one that is missing:
// its stricter settings would be lost.
import { z } from 'zod'
import { parseRepoConfig } from '../core/repo-config.js'
import type { Parsed, RepoConfig } from '../core/settings-schema.js'
import type { Clone, Forge } from '../core/ports.js'
import type { Journal } from '../journal/journal.js'
import type { Clock } from './clock.js'
import { asked } from './context.js'
import type { Problems } from './problems.js'

export const REPO_FILE = '.babysit.toml'
const EVENT = 'repo.config'
// While nobody knows the head of the default branch, and no PR needs a pass.
const READ_AGAIN_AFTER = 60 * 60_000
const stored = z.object({ text: z.string().nullable() })

interface Valid {
  // null: there is no such file.
  readonly text: string | null
  readonly config: RepoConfig | null
}

const parse = (text: string | null): Parsed<RepoConfig | null> =>
  text === null ? { ok: true, value: null } : parseRepoConfig(text)

interface Deps {
  readonly forge: Forge
  readonly journal: Journal
  readonly clock: Clock
}

export class RepoFile {
  readonly #deps: Deps
  readonly #clone: Clone
  readonly #problems: Problems
  // The head of the default branch at the last read, and the time of that read.
  #read: { readonly sha: string | null; readonly at: number } | null = null
  // The last valid version. null: there was none yet, so nobody knows how strict the repo wants it.
  #valid: Valid | null = null
  #problem: string | null = null

  constructor(deps: Deps, clone: Clone, problems: Problems) {
    this.#deps = deps
    this.#clone = clone
    this.#problems = problems
  }

  get valid(): Valid | null {
    return this.#valid
  }

  get problem(): string | null {
    return this.#problem
  }

  // Finds the last valid version after a restart. Until then nothing merges.
  restore(): void {
    this.#valid ??= this.#lastValid()
  }

  // `sha` is the head of the default branch. null: not known. `isNeeded`: a PR is about to get a pass.
  async refresh(sha: string | null, isNeeded: boolean): Promise<void> {
    if (this.#isFresh(sha, isNeeded)) return
    const { text } = await asked(this.#deps.forge.readFile({ ...this.#clone, file: REPO_FILE }))
    const parsed = parse(text)
    if (parsed.ok) this.#use({ text, config: parsed.value })
    else this.#refuse(parsed.errors.join('\n'))
    this.#read = { sha, at: this.#deps.clock.now() }
  }

  #isFresh(sha: string | null, isNeeded: boolean): boolean {
    if (this.#read === null) return false
    if (sha !== null) return sha === this.#read.sha
    return !isNeeded && this.#deps.clock.now() - this.#read.at < READ_AGAIN_AFTER
  }

  #use(next: Valid): void {
    this.#problem = null
    this.#problems.isOver(REPO_FILE)
    if (this.#valid?.text === next.text) return
    this.#valid = next
    this.#deps.journal.append({
      at: this.#deps.clock.now(),
      repo: this.#clone.repo,
      pr: null,
      type: EVENT,
      actionId: null,
      reason: next.text === null ? `the repo has no ${REPO_FILE}` : `the repo has a new ${REPO_FILE}`,
      data: { text: next.text },
    })
  }

  #refuse(errors: string): void {
    const effect = this.#valid === null ? 'Nothing merges until it is valid.' : 'Its last valid version stays in force.'
    this.#problem = `${REPO_FILE} is wrong. ${effect} ${errors}`
    this.#problems.report(REPO_FILE, null, this.#problem)
  }

  #lastValid(): Valid | null {
    const event = this.#deps.journal.since(0, [EVENT]).findLast((e) => e.repo === this.#clone.repo)
    const data = stored.safeParse(event?.data)
    if (!data.success) return null
    const parsed = parse(data.data.text)
    return parsed.ok ? { text: data.data.text, config: parsed.value } : null
  }
}
