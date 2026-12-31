// What git is told through the environment, for programs that run git themselves: an agent, and the check command.
type Environment = Readonly<Record<string, string>>

const COUNT = 'GIT_CONFIG_COUNT'

// The file watcher of git would go on after the job, and writes in the git data of the worktree. git obeys the last
// entry, so this one comes after any that are there.
export const withoutFileWatcher = (env: Environment): Environment => {
  const given = env[COUNT] ?? ''
  const count = /^\d+$/.test(given) ? Number(given) : 0
  return { ...env, [COUNT]: String(count + 1), [`GIT_CONFIG_KEY_${count}`]: 'core.fsmonitor', [`GIT_CONFIG_VALUE_${count}`]: 'false' }
}
