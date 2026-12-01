// SEE-1677 S0 (裁决 4 折中): stamp dist with the exact commit it was built
// from; the handshake and connection diagnostics read this back, so a dist
// that lagged the source is visible in the field (V-38). Behavior lives in
// src/build-info.ts (unit-tested); this is the build-entry shell.
// SEE-1677 §SPEC-030: where no commit is resolvable (no .git), the stamp is
// 'unknown' and the build still succeeds.
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveBuildSha, writeBuildInfo } from '../src/build-info.js';

const serverDir = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const sha = resolveBuildSha(join(serverDir, '..'));
const infoPath = writeBuildInfo(serverDir, sha);
console.log(`[write-build-info] build_sha=${sha} (${infoPath})`);
