import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    execArgv: ['--disable-warning=ExperimentalWarning'],
    // Tests start real processes and simulate days, which is slow on a busy machine or CI runner.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      thresholds: {
        statements: 90,
        branches: 90,
        functions: 90,
        lines: 90,
        'src/core/**': { branches: 100 },
      },
    },
  },
})
