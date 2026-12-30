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

const FILE = '.babysit.toml'
const EVENT = 'repo.config'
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
  #readAt: string | null = null
  // The last valid version. null: there was none yet, so nobody knows how strict the repo wants it.
  #valid: Valid | null
  #problem: string | null = null

  constructor(deps: Deps, clone: Clone, problems: Problems) {
    this.#deps = deps
    this.#clone = clone
    this.#problems = problems
    this.#valid = this.#lastValid()
  }

  get valid(): Valid | null {
    return this.#valid
  }

  get problem(): string | null {
    return this.#problem
  }

  // `sha` is the head of the default branch. null: not known.
  async refresh(sha: string | null): Promise<void> {
    if (sha !== null && sha === this.#readAt) return
    const { text } = await asked(this.#deps.forge.readFile({ ...this.#clone, file: FILE }))
    const parsed = parse(text)
    if (parsed.ok) this.#use({ text, config: parsed.value })
    else this.#refuse(parsed.errors.join('\n'))
    this.#readAt = sha
  }

  #use(next: Valid): void {
    this.#problem = null
    this.#problems.isOver(FILE)
    if (this.#valid?.text === next.text) return
    this.#valid = next
    this.#deps.journal.append({
      at: this.#deps.clock.now(),
      repo: this.#clone.repo,
      pr: null,
      type: EVENT,
      actionId: null,
      reason: next.text === null ? `the repo has no ${FILE}` : `the repo has a new ${FILE}`,
      data: { text: next.text },
    })
  }

  #refuse(errors: string): void {
    const effect = this.#valid === null ? 'Nothing merges until it is valid.' : 'Its last valid version stays in force.'
    this.#problem = `${FILE} is wrong. ${effect} ${errors}`
    this.#problems.report(FILE, null, this.#problem)
  }

  // Also after a restart.
  #lastValid(): Valid | null {
    const event = this.#deps.journal.since(0, [EVENT]).findLast((e) => e.repo === this.#clone.repo)
    const data = stored.safeParse(event?.data)
    if (!data.success) return null
    const parsed = parse(data.data.text)
    return parsed.ok ? { text: data.data.text, config: parsed.value } : null
  }
}
