import { defineConfig } from 'vitest/config';

// SEE-1694 §SPEC-104 — scoped killer face for the per-batch Stryker run
// (stryker.see1694.json): the connection-domain suites exercising the
// protocol-gate settlement segments in websocket.ts and the protocol gate
// battery in addon-version.ts. Same standalone shape as the SEE-1677 face
// (vitest.stryker.see1677.config.ts) so the per-mutant cycle stays
// seconds-fast.
export default defineConfig({
  test: {
    root: new URL('.', import.meta.url).pathname,
    include: ['src/__tests__/connection/**/*.test.ts'],
    reporters: [['default', { summary: false }]],
    fileParallelism: false,
    testTimeout: 15000,
    hookTimeout: 15000,
  },
});
