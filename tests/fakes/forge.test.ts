import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach } from 'vitest'
import { forgeContract, type ForgeWorld } from '../contract/forge.contract.js'
import { testClock } from './clock.js'
import { NOW } from './facts.js'
import { asPlugin, fakeForge, type FakeForge } from './forge.js'

const REF = { repo: 'octo/app', path: '/clones/octo/app', pr: 7 }
let folder: string
let fake: FakeForge

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'babysit-forge-'))
  fake = fakeForge(testClock(NOW).clock)
  fake.addRepo(REF.repo)
  fake.addPr(REF.repo)
})
afterEach(() => rmSync(folder, { recursive: true }))

forgeContract(
  () => asPlugin(fake.forge),
  (): ForgeWorld => ({
    ref: REF,
    folder: join(folder, 'worktrees'),
    headSha: () => fake.factsOf(REF.repo, REF.pr).headSha,
    moveHead: () => fake.moveHead(REF.repo, REF.pr),
  }),
)
