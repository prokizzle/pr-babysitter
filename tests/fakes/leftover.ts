// Ends a process that a test left behind, by the number that it wrote down.
import { execFileSync } from 'node:child_process'

const commandOf = (pid: number): string => {
  try {
    return execFileSync('/bin/ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' })
  } catch {
    // There is none with this number.
    return ''
  }
}

// `mark`: a text that only this test's process has in its command, because a number can be used again.
export const endLeftover = (pid: number, mark: string): void => {
  if (pid > 1 && commandOf(pid).includes(mark)) process.kill(pid, 'SIGKILL')
}
