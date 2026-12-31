// Tells whether the time of a function grows with the number of lines, and not with its square.
//
// For 16 times the lines, linear code takes about 16 times as long and quadratic code about 256 times. Only the time
// that this thread was really at work counts, not the time that it waited for a busy machine. What is left of the noise
// can only make a round slower, so one good round is enough. Slow code has none.
const FEW = 1000
const TIMES = 16
const LIMIT = TIMES * 4
const ROUNDS = 8

const work = (run: () => unknown): number => {
  const before = process.threadCpuUsage()
  run()
  const { user, system } = process.threadCpuUsage(before)
  return user + system
}

export const isLinear = (run: (text: string) => unknown, textOf: (lines: number) => string): boolean => {
  const [few, many] = [textOf(FEW), textOf(FEW * TIMES)]
  return Array.from({ length: ROUNDS }).some(() => {
    const most = LIMIT * Math.min(...Array.from({ length: 5 }, () => work(() => run(few))))
    return work(() => run(many)) < most
  })
}
