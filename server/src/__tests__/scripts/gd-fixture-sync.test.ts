import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { resolve, relative } from 'node:path';

const repoRoot = resolve(__dirname, '..', '..', '..', '..');
const fixtureRoot = resolve(repoRoot, 'tests', 'gd');

// SEE-1694 §SPEC-106: gqt mutation resolves its targets against the tests/gd
// GUT fixture project, so every .gd the fixture mirrors from production must
// stay byte-identical to its source — a drifted copy makes the fixture
// describe code the production tree does not contain. The mirror set is
// enumerated from the tree instead of a hand-kept list: a fixture .gd is a
// mirror when a production file exists at the same relative path, so a newly
// added mirror is guarded without editing this file. Non-mirrors (the vendored
// GUT addon, the fixture-local GUT suites) have no production counterpart and
// are skipped. Failures name the drifted files.
function collectGdFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...collectGdFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.gd')) {
      found.push(full);
    }
  }
  return found;
}

describe('tests/gd fixture mirrors (production-source drift guard)', () => {
  it('every fixture mirror is byte-identical to its production source', () => {
    const mirrors = collectGdFiles(fixtureRoot)
      .map((fixture) => {
        const rel = relative(fixtureRoot, fixture);
        return { rel, fixture, production: resolve(repoRoot, rel) };
      })
      .filter(({ production }) => existsSync(production));

    // A broken enumeration must not make the guard pass vacuously.
    expect(mirrors.length).toBeGreaterThan(0);

    const drifted = mirrors
      .filter(({ fixture, production }) => !readFileSync(fixture).equals(readFileSync(production)))
      .map(({ rel }) => `tests/gd/${rel} != ${rel}`);

    expect(drifted).toEqual([]);
  });
});
