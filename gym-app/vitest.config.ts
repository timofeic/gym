import { defineConfig } from 'vitest/config'
import path from 'node:path'

export default defineConfig({
  test: { environment: 'node', include: ['lib/**/*.test.ts'], testTimeout: 30000 },
  esbuild: { jsx: 'automatic' }, // so a test can render a page
  resolve: { alias: { '@': path.resolve(__dirname) } },
})
