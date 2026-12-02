import { defineConfig } from 'vitest/config';

// SEE-1677 rework-2 hardener — scoped killer face for the per-batch Stryker
// run (stryker.see1677-r2.json, §SPEC-008): the in-process face for the new
// state.mjs gate-refusal fields. Deliberately NOT importing
// launch/vitest.config.ts (its D1 gate builds server/dist at load time —
// unpayable inside a Stryker sandbox), mirroring
// launch/vitest.stryker.see1677.config.ts.
export default defineConfig({
    test: {
        root: new URL('.', import.meta.url).pathname,
        include: ['tests/unit/see1677-gate-state.test.mjs'],
        reporters: [['default', { summary: false }]],
        fileParallelism: false,
        testTimeout: 30000,
        hookTimeout: 15000,
    },
});
