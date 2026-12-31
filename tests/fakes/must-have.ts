// For what a test cannot do without, such as the path of a worktree that it changes or deletes.
export const mustHave = <T>(value: T | null | undefined, what: string): T => {
  if (value === null || value === undefined || value === '') throw new Error(`${what} is missing`)
  return value
}
