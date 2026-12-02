// SEE-1694 §SPEC-101: thin build-entry shell (SEE-1677 D3 precedent —
// behavior lives in src/core/addon-slice.ts, unit-tested). The copy set is
// the repo-root addon.slice.json manifest, the machine-readable single
// source of truth shared with the KOL-side vendor tooling.
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyAddonSlice } from '../src/core/addon-slice.js';

const serverDir = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const repoRoot = join(serverDir, '..');
const dest = join(serverDir, 'addon');

const manifest = copyAddonSlice(repoRoot, dest);
console.log(`addon copied: ${repoRoot} (${manifest.parts.length} parts per addon.slice.json) → ${dest}`);
