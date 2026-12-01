// SEE-1677 S0 (裁决 4 折中): stamp dist with the exact commit it was built
// from. The handshake and connection diagnostics read this back, so a dist
// that lagged the source is visible in the field (V-38). Builds happen in a
// git checkout (dist is gitignored; npm-publishing is not a distribution
// channel here), so a missing git repo fails the build loudly instead of
// writing a wrong stamp.
import { execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const serverDir = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const repoRoot = join(serverDir, '..');
const sha = execSync('git rev-parse HEAD', { cwd: repoRoot, encoding: 'utf-8' }).trim();

const distDir = join(serverDir, 'dist');
mkdirSync(distDir, { recursive: true });
writeFileSync(join(distDir, 'build-info.json'), `${JSON.stringify({ sha })}\n`);
console.log(`[write-build-info] build_sha=${sha}`);
