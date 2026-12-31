// Finds out whether the forge as a whole is the problem, such as a login that expired. That is one problem of the
// program, and not one of each repo.
import type { Forge } from '../core/ports.js'
import { reasonOf } from './context.js'
import type { Problems } from './problems.js'

const KEY = 'forge'

export interface ForgeTrouble {
  // After a check failed. true: the forge is the problem, and it is reported.
  explains(): Promise<boolean>
  // After a check went well. One repo that can be read does not prove that all is well.
  mayBeOver(): Promise<void>
}

const troubleOf = async (forge: Forge): Promise<string | null> => {
  try {
    const { ok, problems } = await forge.check({})
    return ok ? null : problems.map(({ what, fix }) => `${what}. ${fix}`).join(' ')
  } catch (error) {
    return `Nothing can be asked of the forge: ${reasonOf(error)}`
  }
}

export const createForgeTrouble = (forge: Forge, problems: Problems): ForgeTrouble => {
  const explains = async (): Promise<boolean> => {
    const trouble = await troubleOf(forge)
    if (trouble === null) problems.isOver(KEY)
    else problems.report(KEY, null, trouble)
    return trouble !== null
  }
  return {
    explains,
    mayBeOver: async () => {
      if (problems.isOpen(KEY)) await explains()
    },
  }
}
