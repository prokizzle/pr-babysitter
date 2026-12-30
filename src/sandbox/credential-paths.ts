import { homedir } from 'node:os'
import { join } from 'node:path'

export const CLOSED_IN_HOME = [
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
  '.config/git/credentials',
  // Clouds and servers.
  '.config/gcloud',
  '.azure',
  '.kube/config',
  '.terraform.d',
  '.terraformrc',
  '.config/doctl',
  'Library/Application Support/doctl',
  '.vault-token',
  '.pgpass',
  // Hosting.
  'Library/Application Support/com.vercel.cli',
  '.config/configstore/firebase-tools.json',
  '.supabase/access-token',
  '.netlify',
  'Library/Preferences/netlify',
  '.wrangler',
  'Library/Preferences/.wrangler',
  '.fly/config.yml',
  '.railway/config.json',
  '.config/glab-cli',
  'Library/Application Support/glab-cli',
  // Where packages are published.
  '.pypirc',
  '.cargo/credentials',
  '.cargo/credentials.toml',
  '.yarnrc.yml',
  '.gem/credentials',
  '.local/share/gem/credentials',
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

export const credentialPathsIn = (home: string): readonly string[] => CLOSED_IN_HOME.map((path) => join(home, path))

// Where logins and keys are kept. No command that runs PR code may read these.
export const CREDENTIAL_PATHS: readonly string[] = credentialPathsIn(homedir())
