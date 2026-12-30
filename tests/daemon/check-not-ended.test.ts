// What happens to the folder of a check if something of the check may still run.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, test, vi } from 'vitest'
import { runCheck } from '../../src/daemon/check-command.js'
import { endJob, JobNotEnded } from '../../src/sandbox/end-job.js'
import { unlockFolder } from '../../src/sandbox/unlock-folder.js'
import { aTemporaryHome } from '../fakes/worktree.js'

vi.mock(import('../../src/sandbox/end-job.js'), async (original) => ({ ...(await original()), endJob: vi.fn() }))
vi.mock(import('../../src/sandbox/unlock-folder.js'), () => ({ unlockFolder: vi.fn(async () => {}) }))
beforeEach(() => void vi.clearAllMocks())

const check = () => {
  const cwd = join(aTemporaryHome().root, 'tree')
  mkdirSync(cwd)
  return runCheck({ command: 'true', cwd, sandbox: true, extraWritable: [], limitMs: 20_000 })
}

// It could put a link in the place of a folder, and one of the owner's would be unlocked.
test('nothing is unlocked while a process of the check may still run, and the caller is told', async () => {
  const error = new JobNotEnded('one is left')
  vi.mocked(endJob).mockRejectedValue(error)
  await expect(check()).rejects.toBe(error)
  expect(unlockFolder).not.toHaveBeenCalled()
})
test.each([['a good end', null], ['another error', new Error('other')]])('after %s, it is unlocked', async (_, error) => {
  if (error === null) vi.mocked(endJob).mockResolvedValue(0)
  else vi.mocked(endJob).mockRejectedValue(error)
  await check().catch(() => {})
  expect(unlockFolder).toHaveBeenCalledOnce()
})
