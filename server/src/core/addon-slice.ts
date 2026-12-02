import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';

// SEE-1694 §SPEC-101: the addon slice rules live in the repo-root
// addon.slice.json — the machine-readable single source of truth. The
// KOL-side vendor tooling materializes the slice from an upstream commit by
// reading this same file there, so copy-addon must derive its copy set from
// it rather than keeping a second list in code (SEE-1677 D3 precedent:
// behavior in src/, script stays a thin shell).
export interface AddonSliceManifest {
  slice_schema: number;
  addon_dir_name: string;
  parts: string[];
  excluded_child_dirs?: string[];
}

export function loadSliceManifest(repoRoot: string): AddonSliceManifest {
  const manifestPath = resolve(repoRoot, 'addon.slice.json');
  return JSON.parse(readFileSync(manifestPath, 'utf8')) as AddonSliceManifest;
}

// Copies the slice into destRoot (the addon body root — the release build's
// server/addon). The git-tracked .gdignore lives INSIDE dest (SEE-1328), so it
// is preserved across the wipe; without it the Godot editor would scan the
// build copy of the addon as project content.
export function copyAddonSlice(repoRoot: string, destRoot: string): AddonSliceManifest {
  const manifest = loadSliceManifest(repoRoot);
  const dest = resolve(destRoot);
  const gdignorePath = resolve(dest, '.gdignore');
  const gdignoreBackup = existsSync(gdignorePath) ? readFileSync(gdignorePath) : null;

  rmSync(dest, { recursive: true, force: true });
  for (const part of manifest.parts) {
    const source = resolve(repoRoot, part);
    cpSync(source, resolve(dest, part), {
      recursive: true,
      filter: (candidate) => {
        const rel = relative(source, candidate);
        return rel === '' || !manifest.excluded_child_dirs?.includes(rel.split(sep)[0]);
      },
    });
  }
  if (gdignoreBackup !== null) {
    writeFileSync(gdignorePath, gdignoreBackup);
  }
  return manifest;
}
