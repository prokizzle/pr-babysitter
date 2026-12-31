// The forge that the program talks to, made of GitHub.
import type { Forge } from '../../protocol/forge.js'
import type { Handlers } from '../../protocol/serve.js'
import { act } from './act.js'
import { readFacts } from './facts.js'
import { createGh } from './gh.js'
import { createOverview } from './overview.js'
import type { Environment } from './process.js'
import { readProfile } from './profile.js'
import { identify, readMerged, readRepoFile, saveLog } from './repo-files.js'
import { checkSetup } from './setup.js'
import { runWorkspace } from './workspace.js'

export const createForge = (env: Environment): Handlers<Forge> => {
  const readOverview = createOverview()
  return {
    check: (_, signal) => checkSetup(env, signal),
    identify: ({ path }, signal) => identify(createGh(env, signal), path),
    profile: (p, signal) => readProfile(createGh(env, signal), p),
    overview: (p, signal) => readOverview(createGh(env, signal), p),
    facts: (p, signal) => readFacts(env, p, signal),
    merged: ({ prs, ...clone }, signal) => readMerged(createGh(env, signal), clone, prs),
    readFile: ({ file, ...clone }, signal) => readRepoFile(createGh(env, signal), clone, file),
    saveLog: ({ runId, dest, ...clone }, signal) => saveLog(createGh(env, signal), clone, runId, dest),
    act: (p, signal) => act(createGh(env, signal), p),
    workspace: (p, signal) => runWorkspace(env, p, signal),
  }
}
