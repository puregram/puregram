/* eslint-disable import/no-default-export, import/no-unresolved -- vitest needs a default export */
import { resolve } from 'node:path'

import { defineConfig } from 'vitest/config'

const core = resolve(__dirname, '../packages/puregram/src')

export default defineConfig({
  resolve: {
    alias: [
      { find: /^puregram\/(.+)$/, replacement: `${core}/$1` },
      { find: /^puregram$/, replacement: `${core}/index.ts` }
    ]
  },
  test: {
    include: ['live/tests/**/*.live.ts'],
    globalSetup: ['live/global-setup.ts'],
    environment: 'node',
    globals: false,
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000
  }
})
