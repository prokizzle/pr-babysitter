import { homedir } from 'node:os'
import { join } from 'node:path'

const IN_HOME = [
  '.ssh',
  '.config/gh',
  'Library/Keychains',
  '.aws',
  '.netrc',
  '.npmrc',
  '.docker/config.json',
  '.gnupg',
  '.git-credentials',
  '.codex/auth.json',
  '.claude/.credentials.json',
  '.config/babysit',
  '.local/state/babysit',
  // What a shell runs when it starts. People export tokens there.
  '.zshenv',
  '.zprofile',
  '.zshrc',
  '.zlogin',
  '.bash_profile',
  '.bash_login',
  '.bashrc',
  '.profile',
  '.config/fish',
] as const

export const credentialPathsIn = (home: string): readonly string[] => IN_HOME.map((path) => join(home, path))

// Where logins and keys are kept. No command that runs PR code may read these.
export const CREDENTIAL_PATHS: readonly string[] = credentialPathsIn(homedir())
