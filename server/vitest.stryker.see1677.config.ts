import { defineConfig } from 'vitest/config';

// SEE-1677 S0 hardener — scoped killer face for the per-batch Stryker run
// (stryker.see1677.json, §SPEC-008): only the connection-domain suites that
// exercise the S0-touched websocket.ts segments (gate battery, contention,
// diagnostics arms, D6 initialize-connection wiring). Deliberately standalone
// (no merge with the base config) so the per-mutant cycle stays seconds-fast;
// same shape as the SEE-1356 launch face (launch/vitest.see1356.config.ts).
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
