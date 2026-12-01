import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

let cachedVersion: string | undefined;

export function getServerVersion(): string {
  if (cachedVersion !== undefined) return cachedVersion;

  try {
    const __dirname = fileURLToPath(new URL('.', import.meta.url));
    const pkgPath = join(__dirname, '..', 'package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as { version?: string };
    cachedVersion = pkg.version ?? '0.0.0';
    return cachedVersion;
  } catch {
    cachedVersion = '0.0.0';
    return cachedVersion;
  }
}

let cachedBuildSha: string | undefined;

// Build stamp (SEE-1677 S0 / 裁决 4 折中): the build writes dist/build-info.json
// carrying the commit SHA it was built from; the handshake surfaces it so a
// dist that lagged the source is visible in the field. An unbuilt layout
// (src/tests without a build) reports 'unknown' — the stamp contract only
// exists after a build, so this fallback is the documented unbuilt state.
export function getBuildSha(): string {
  if (cachedBuildSha !== undefined) return cachedBuildSha;

  try {
    const __dirname = fileURLToPath(new URL('.', import.meta.url));
    const infoPath = join(__dirname, '..', 'dist', 'build-info.json');
    const info = JSON.parse(readFileSync(infoPath, 'utf-8')) as { sha?: string };
    cachedBuildSha = info.sha ?? 'unknown';
  } catch {
    cachedBuildSha = 'unknown';
  }
  return cachedBuildSha;
}
