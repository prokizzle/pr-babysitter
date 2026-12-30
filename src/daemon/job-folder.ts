// The folder that a job has for itself: the mark of its sandbox, the CI log, and an empty place to work in. It is not
// among the program's own files, because agents may not read those.
import { randomBytes } from 'node:crypto'
import { constants, mkdtempSync, realpathSync } from 'node:fs'
import { copyFile, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { markJob, type JobMark } from '../sandbox/end-job.js'
import { unlockFolder } from '../sandbox/unlock-folder.js'
import { git } from './git.js'

const PREFIX = 'bsj-'

export const makeJobFolder = (): string => realpathSync(mkdtempSync(join(tmpdir(), PREFIX)))

export const markIn = (folder: string): JobMark => markJob(join(folder, 'mark'))

export const logIn = (folder: string): string => join(folder, 'ci.log')

// An empty repository, because some agents only work in one.
export const emptyPlaceIn = async (folder: string): Promise<string> => {
  const place = join(folder, 'work')
  await mkdir(place)
  await git(place, ['init', '-q', '--template='])
  return place
}

// The file tools of an agent see only the folder that it works in. With a random name, so that no file or link of the
// PR can be in its place. Gives the name.
export const placeLog = async (log: string, cwd: string): Promise<string> => {
  const name = `babysit-ci-${randomBytes(8).toString('hex')}.log`
  await copyFile(log, join(cwd, name), constants.COPYFILE_EXCL)
  return name
}

// Only when nothing of the job runs any more: a process could put a link to a folder of the owner in its place.
export const removeFolder = async (path: string): Promise<void> => {
  await unlockFolder(path)
  await rm(path, { recursive: true, force: true })
}

// The path can come from the journal, so it must at least look like one of these.
export const removeJobFolder = async (folder: string): Promise<void> => {
  if (basename(folder).startsWith(PREFIX)) await removeFolder(folder)
}
