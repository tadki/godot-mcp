import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { copyAddonSlice, loadSliceManifest } from '../../core/addon-slice.js';

const repoRoot = resolve(__dirname, '..', '..', '..', '..');

// SEE-1694 §SPEC-101: the addon slice is exactly 82 tracked files. The
// manifest is the machine-readable single source of truth; copy-addon and the
// KOL-side vendor tooling must both derive their slice from it.
const EXPECTED_PARTS = [
  'command_router.gd',
  'command_router.gd.uid',
  'commands',
  'core',
  'game_bridge',
  'ui',
  'lease_controller.gd',
  'lease_controller.gd.uid',
  'plugin.cfg',
  'plugin.gd',
  'plugin.gd.uid',
  'websocket_server.gd',
  'websocket_server.gd.uid',
].sort();

const EXPECTED_FILE_COUNT = 82;

function listFilesRecursive(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else out.push(full);
    }
  };
  walk(root);
  return out;
}

/** Tracked files under the manifest parts, from git's view of the repo. */
function trackedSliceFiles(manifest: ReturnType<typeof loadSliceManifest>): string[] {
  const out = execFileSync('git', ['ls-files', '--', ...manifest.parts], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  return out.split('\n').filter((line) => line.length > 0);
}

describe('addon.slice.json (SEE-1694 §SPEC-101 切片清单真源)', () => {
  it('names the fixed addon dir and the full part set incl. lease_controller.gd.uid', () => {
    const manifest = loadSliceManifest(repoRoot);
    expect(manifest.slice_schema).toBe(1);
    expect(manifest.addon_dir_name).toBe('addons/godot_mcp');
    expect([...manifest.parts].sort()).toEqual(EXPECTED_PARTS);
  });

  it('every manifest part exists in the repo', () => {
    const manifest = loadSliceManifest(repoRoot);
    for (const part of manifest.parts) {
      const stat = statSync(resolve(repoRoot, part));
      expect(stat.isDirectory() || stat.isFile()).toBe(true);
    }
  });

  it('tracked files inside the slice are exactly the 82-file addon boundary', () => {
    const manifest = loadSliceManifest(repoRoot);
    const tracked = trackedSliceFiles(manifest);
    expect(tracked).toHaveLength(EXPECTED_FILE_COUNT);
    expect(tracked).toContain('lease_controller.gd.uid');
    const excluded = new Set(manifest.excluded_child_dirs ?? []);
    const insideExcludedDir = tracked.filter((path) =>
      path.split('/').some((segment) => excluded.has(segment))
    );
    expect(insideExcludedDir).toEqual([]);
  });
});

describe('copyAddonSlice (SEE-1694 §SPEC-101 复制集判据)', () => {
  it('copies exactly the 82 tracked boundary files and nothing else', () => {
    const manifest = loadSliceManifest(repoRoot);
    const dest = mkdtempSync(join(tmpdir(), 'copy-addon-slice-'));
    try {
      copyAddonSlice(repoRoot, dest);
      const copied = listFilesRecursive(dest)
        .map((full) => full.slice(dest.length + 1))
        .filter((rel) => rel !== '.gdignore')
        .sort();
      const tracked = trackedSliceFiles(manifest).sort();
      expect(copied).toEqual(tracked);
      expect(copied).toHaveLength(EXPECTED_FILE_COUNT);
      expect(copied).toContain('lease_controller.gd.uid');
    } finally {
      rmSync(dest, { recursive: true, force: true });
    }
  });

  it('preserves a pre-existing .gdignore across the wipe (SEE-1328 contract)', () => {
    const dest = mkdtempSync(join(tmpdir(), 'copy-addon-gdi-'));
    try {
      writeFileSync(join(dest, '.gdignore'), 'gdignore-content\n');
      copyAddonSlice(repoRoot, dest);
      expect(readFileSync(join(dest, '.gdignore'), 'utf8')).toBe('gdignore-content\n');
    } finally {
      rmSync(dest, { recursive: true, force: true });
    }
  });
});
