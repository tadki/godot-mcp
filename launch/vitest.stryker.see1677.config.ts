import { defineConfig } from 'vitest/config';

// SEE-1677 S1 hardener — scoped killer face for the per-batch Stryker run
// (stryker.see1677-s1.json, §SPEC-008): only the worktree criterion face.
// Deliberately NOT importing launch/vitest.config.ts (its D1 gate builds
// server/dist at load time — unpayable inside a Stryker sandbox), mirroring
// launch/vitest.see1356.config.ts.
export default defineConfig({
    test: {
        root: new URL('.', import.meta.url).pathname,
        include: ['tests/unit/see1677-worktree.test.mjs'],
        reporters: [['default', { summary: false }]],
        fileParallelism: false,
        testTimeout: 30000,
        hookTimeout: 15000,
    },
});
