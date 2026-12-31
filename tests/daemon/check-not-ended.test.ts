// What happens to the folder of a check if something of the check may still run.
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, test, vi } from 'vitest'
import { endLostCheck, runCheck } from '../../src/daemon/check-command.js'
import { endJob, JobNotEnded } from '../../src/sandbox/end-job.js'
import { unlockFolder } from '../../src/sandbox/unlock-folder.js'
import { aTemporaryHome } from '../fakes/worktree.js'

vi.mock(import('../../src/sandbox/end-job.js'), async (original) => ({ ...(await original()), endJob: vi.fn() }))
vi.mock(import('../../src/sandbox/unlock-folder.js'), () => ({ unlockFolder: vi.fn(async () => {}) }))
beforeEach(() => void vi.clearAllMocks())

const check = (onFolder: (folder: string) => void = () => {}) => {
  const cwd = join(aTemporaryHome().root, 'tree')
  mkdirSync(cwd)
  return runCheck({ command: 'true', cwd, sandbox: true, extraWritable: [], limitMs: 20_000, onFolder })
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

test('what may still run is looked for again by its folder, also if somebody removed that', async () => {
  const error = new JobNotEnded('one is left')
  vi.mocked(endJob).mockRejectedValue(error)
  let own = ''
  await expect(check((folder) => { own = folder })).rejects.toBe(error)
  expect(existsSync(join(own, 'm', 'closed'))).toBe(true)
  await expect(endLostCheck(own)).rejects.toBe(error)
  rmSync(own, { recursive: true })
  await expect(endLostCheck(own)).rejects.toBe(error)
  expect(unlockFolder).not.toHaveBeenCalled()
  vi.mocked(endJob).mockResolvedValue(0)
  await endLostCheck(own)
  expect(vi.mocked(endJob).mock.lastCall?.[0]).toEqual({ open: join(own, 'm', 'open'), closed: join(own, 'm', 'closed') })
  expect(existsSync(own)).toBe(false)
})
