// Takes away what stops the removal of a folder: missing permissions, access rules, and the mark that a file must not
// change. PR code can leave each of them, also by accident.
import { spawn } from 'node:child_process'
import { access, chmod, constants, lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'

const OWN = 0o700

// Whatever is still in the way shows when the folder is removed, with a better reason than one of these gives.
const attempt = (program: string, ...args: readonly string[]): Promise<void> =>
  new Promise((resolve) => {
    spawn(program, args, { stdio: 'ignore' }).once('error', () => resolve()).once('exit', () => resolve())
  })

const unlockOne = async (folder: string): Promise<void> => {
  await attempt('/usr/bin/chflags', 'nouchg,nouappnd', folder)
  await attempt('/bin/chmod', '-N', folder)
  await chmod(folder, OWN).catch(() => {})
}

const foldersIn = async (folder: string): Promise<readonly string[]> =>
  (await readdir(folder, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => join(folder, e.name))

// Only the folders. A file needs no permission to be deleted, and can be one with a file outside, such as one in the
// store of a package manager. A folder is opened before anything in it is looked at. `access` also knows the access
// rules, except for one against reading what the folder is.
const unlockFolders = async (folder: string): Promise<void> => {
  await lstat(folder).then(() => access(folder, constants.R_OK | constants.W_OK | constants.X_OK)).catch(() => unlockOne(folder))
  const below = await foldersIn(folder).catch(() => [])
  for (const f of below) await unlockFolders(f)
}

// Links are not followed. No process may be changing the folder.
export const unlockFolder = async (folder: string): Promise<void> => {
  if (!(await lstat(folder).catch(() => null))?.isDirectory()) return
  await unlockFolders(folder)
  await attempt('/usr/bin/chflags', '-R', '-P', 'nouchg,nouappnd', folder)
  await attempt('/bin/chmod', '-R', '-P', '-N', folder)
}
