import { defineConfig } from 'vitest/config'
import { defineVitestProject } from '@nuxt/test-utils/config'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  test: {
    testTimeout: 30_000,
    hookTimeout: 300_000,
    projects: [
      {
        test: { name: 'unit', include: ['test/*.test.ts'], exclude: ['test/*.nuxt.test.ts'], environment: 'node', testTimeout: 30_000, hookTimeout: 300_000, fileParallelism: false },
      },
      await defineVitestProject({
        test: {
          name: 'nuxt',
          include: ['test/*.nuxt.test.ts'],
          environment: 'nuxt',
          testTimeout: 30_000,
          environmentOptions: {
            nuxt: { rootDir: fileURLToPath(new URL('./test/fixtures/app', import.meta.url)), domEnvironment: 'happy-dom' },
          },
        },
      }),
    ],
  },
})
