// What a forge plugin is asked, and what its answers must look like. The rules are loose only where a
// stranger chooses the text, such as a title or a branch name: one odd PR must not stop all others.
import { z } from 'zod'
import type { Forge, ForgeAction } from '../core/ports.js'
import { CHECK, type MethodsOf } from './messages.js'

export { isRiskyPlace } from '../core/irreversible.js'
export type * from '../core/facts.js'
export type {
  ActResult,
  Checkable,
  CheckReport,
  Clone,
  Forge,
  ForgeAction,
  Nothing,
  Overview,
  PrRef,
  WorkspaceRequest,
  WorkspaceResult,
} from '../core/ports.js'

const text = z.string()
const id = z.string().min(1)
const flag = z.boolean()
const time = z.int().nonnegative()
const count = z.int().nonnegative()
const prNumber = z.int().positive()
const sha = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, 'expected a full commit SHA')
const repo = z.string().regex(/^[^/\s]+\/[^/\s]+$/, 'expected owner/name')
const url = z.url({ protocol: /^https?$/ })
const mergeMethod = z.enum(['squash', 'rebase', 'merge'])

// A failed read must say so. An empty list in its place would look like "nothing there".
const readOf = <T extends z.ZodType>(value: T) =>
  z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), value }),
    z.object({ ok: z.literal(false), reason: text }),
  ])

const actor = z.object({ login: id, kind: z.enum(['person', 'bot']), canWrite: flag })

const prSummary = z.object({
  number: prNumber,
  title: text,
  url,
  headSha: sha,
  headBranch: id,
  baseBranch: id,
  draft: flag,
  fromFork: flag,
  mergeable: z.enum(['yes', 'no', 'unknown']),
  reviewDecision: z.enum(['approved', 'changes_requested', 'required', 'none']),
  armed: flag,
  failed: count,
  pending: count,
  total: count,
  labels: readOf(z.array(text)),
  updatedAt: z.iso.datetime({ offset: true }),
})

const check = z.object({
  name: text,
  state: z.enum(['passed', 'failed', 'pending']),
  runId: id.nullable(),
  attempt: count.nullable(),
  link: text.nullable(),
})

const review = z.object({
  id,
  author: actor,
  vote: z.enum(['approved', 'changes_requested', 'commented']),
  // Empty if the commit is gone. It then never equals the head.
  sha: text,
  at: time,
})

const thread = z.object({
  id,
  resolved: flag,
  path: text.nullable(),
  line: count.nullable(),
  comments: z.array(id),
})

const comment = z.object({
  id,
  author: actor,
  body: text,
  at: time,
  version: id,
  threadId: id.nullable(),
  markerId: id.nullable(),
})

const reviewRequest = z.object({
  name: id,
  kind: z.enum(['person', 'team', 'bot']),
  members: z.array(id),
  at: time,
})

const changedFile = z.object({ path: id, status: text, patch: text.nullable() })
const dependencyChange = z.object({ name: id, from: text.nullable(), to: text.nullable() })

const prFacts = z.object({
  ...prSummary.shape,
  state: z.enum(['open', 'merged', 'closed']),
  author: actor,
  body: text,
  baseSha: sha,
  basePr: z.object({ number: prNumber, isOpen: flag }).nullable(),
  behindBase: flag,
  mustBeCurrent: flag,
  canPush: flag,
  patchId: id.nullable(),
  lastPushAt: time.nullable(),
  readySince: time,
  autoMerge: z.object({ at: time, by: actor }).nullable(),
  pushes: readOf(z.array(z.object({ by: actor, sha }))),
  checks: readOf(z.array(check)),
  reviews: readOf(z.array(review)),
  threads: readOf(z.array(thread)),
  comments: readOf(z.array(comment)),
  requested: readOf(z.array(reviewRequest)),
  files: readOf(z.array(changedFile)),
  supersededBy: prNumber.nullable(),
  dependencyUpdate: readOf(z.object({ changes: z.array(dependencyChange) }).nullable()),
})

const repoProfile = z.object({
  viewer: id,
  methods: z.array(mergeMethod),
  reviewBots: z.array(id),
  runsChecksOnPrs: flag,
  recentPrsHadChecks: flag,
  mergeQueue: flag,
})

const overview = z.object({
  prs: z
    .array(prSummary)
    .refine((prs) => new Set(prs.map((p) => p.number)).size === prs.length, 'a PR is listed twice'),
  health: z
    .object({ branch: id, sha, red: z.array(z.object({ workflow: text, url })), pending: flag, completed: flag })
    .nullable(),
  rate: z.object({ remaining: count, limit: count, resetsAt: time }),
})

const forgeAction: z.ZodType<ForgeAction> = z.discriminatedUnion('type', [
  z.object({ type: z.literal('reply'), commentId: id, text, resolve: flag }),
  z.object({ type: z.literal('resolve'), threadId: id }),
  z.object({ type: z.literal('dismiss_bot_review'), reviewId: id, sha }),
  z.object({ type: z.literal('rerun_failed'), runId: id, attempt: count }),
  z.object({
    type: z.literal('merge'),
    how: z.enum(['now', 'admin', 'when_allowed']),
    method: mergeMethod,
    sha,
  }),
  z.object({ type: z.literal('disarm') }),
  z.object({ type: z.literal('close'), text }),
  z.object({ type: z.literal('note_scope'), text }),
])

const clone = z.object({ repo, path: id })
const prRef = clone.extend({ pr: prNumber })

export const FORGE_METHODS: MethodsOf<Forge> = {
  check: CHECK,
  identify: {
    params: z.object({ path: id }),
    result: z.object({ repo, defaultBranch: id }),
  },
  profile: { params: clone, result: repoProfile },
  overview: { params: clone, result: overview },
  facts: { params: prRef, result: prFacts },
  merged: { params: clone.extend({ prs: z.array(prNumber) }), result: z.array(prNumber) },
  readFile: { params: clone.extend({ file: id }), result: z.object({ text: text.nullable() }) },
  saveLog: {
    params: clone.extend({ runId: id, dest: id }),
    result: z.object({ bytes: count }),
  },
  act: {
    params: prRef.extend({ actionId: id, action: forgeAction }),
    result: z.object({ done: flag, detail: text, armedAt: time.nullable() }),
  },
  workspace: {
    params: prRef.extend({
      folder: id,
      op: z.enum(['start', 'rebase', 'push', 'leave', 'discard']),
      expectSha: sha,
    }),
    result: z.object({
      status: z.enum(['ok', 'not_rebased', 'conflicts', 'stopped']),
      path: id.nullable(),
      headSha: sha.nullable(),
      detail: text,
    }),
  },
}
