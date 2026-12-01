// SEE-1677 S1 hardener — StrykerJS killer face for the batch-touched
// launch/proxy/worktree.mjs segment (stryker.see1677-s1.json mutate list,
// §SPEC-008): isGodotWorktree's tightened criterion ("project.godot AND
// addons/godot_mcp/plugin.cfg, both regular files") must have every
// non-equivalent mutant killed HERE, in-process, by behavior assertions on
// real fs fixtures — same sandbox discipline as see1370-hardener.test.mjs.
// The shell twin (_has_launch_toolchain) is judged cell-identically by the
// truth-table harness in the fast tier; this face pins the node side.
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const LAUNCH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MOD = (rel) => pathToFileURL(path.join(LAUNCH, rel)).href;

// config.mjs import-time contract: HOME/GODOT_MCP_HOME must resolve into a
// sandbox so importing the proxy module graph never touches the real home.
const SB = mkdtempSync(path.join(tmpdir(), 'see1677-worktree-'));
process.env.HOME = SB;
process.env.GODOT_MCP_HOME = path.join(SB, '.multica');

const { isGodotWorktree } = await import(MOD('proxy/worktree.mjs'));

afterAll(() => {
    rmSync(SB, { recursive: true, force: true });
});

describe('SEE-1677 S1: isGodotWorktree criterion (project.godot + addon plugin.cfg)', () => {
    let root;

    beforeEach(() => {
        root = mkdtempSync(path.join(tmpdir(), 'see1677-wt-fixture-'));
    });

    afterEach(() => {
        rmSync(root, { recursive: true, force: true });
    });

    // Create a fixture file (and its parent directories) under the sandbox root.
    function write(rel, content = 'fixture\n') {
        const target = path.join(root, rel);
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, content);
    }

    // Create a fixture DIRECTORY under the sandbox root.
    function makeDir(rel) {
        mkdirSync(path.join(root, rel), { recursive: true });
    }

    test('materialized current layout: project.godot + addons/godot_mcp/plugin.cfg files → true', async () => {
        write('project.godot', 'config_version=5\n');
        write('addons/godot_mcp/plugin.cfg', '[plugin]\nname="godot-mcp"\nversion="4.1.0"\n');
        await expect(isGodotWorktree(root)).resolves.toBe(true);
    });

    test('addon-only layout: project.godot + plugin.cfg without launch/ → true', async () => {
        write('project.godot', 'config_version=5\n');
        write('addons/godot_mcp/plugin.cfg', '[plugin]\n');
        await expect(isGodotWorktree(root)).resolves.toBe(true);
    });

    test('plugin.cfg without project.godot → false', async () => {
        write('addons/godot_mcp/plugin.cfg', '[plugin]\n');
        await expect(isGodotWorktree(root)).resolves.toBe(false);
    });

    test('project.godot with unmaterialized empty addon dir → false', async () => {
        write('project.godot', 'config_version=5\n');
        makeDir('addons/godot_mcp');
        await expect(isGodotWorktree(root)).resolves.toBe(false);
    });

    test('bare directory → false', async () => {
        await expect(isGodotWorktree(root)).resolves.toBe(false);
    });

    test('repo-root launch/ standalone layout (retired marker a) → false', async () => {
        write('project.godot', 'config_version=5\n');
        makeDir('launch');
        await expect(isGodotWorktree(root)).resolves.toBe(false);
    });

    test('legacy .dev/godot-mcp/launch layout (retired marker b) → false', async () => {
        write('project.godot', 'config_version=5\n');
        makeDir('.dev/godot-mcp/launch');
        await expect(isGodotWorktree(root)).resolves.toBe(false);
    });

    test('directory named project.godot (not a regular file) with valid plugin.cfg → false', async () => {
        makeDir('project.godot');
        write('addons/godot_mcp/plugin.cfg', '[plugin]\n');
        await expect(isGodotWorktree(root)).resolves.toBe(false);
    });

    test('directory named plugin.cfg (not a regular file) with valid project.godot → false', async () => {
        write('project.godot', 'config_version=5\n');
        makeDir('addons/godot_mcp/plugin.cfg');
        await expect(isGodotWorktree(root)).resolves.toBe(false);
    });

    test('nonexistent directory → false (catch path returns strict false)', async () => {
        const missing = path.join(root, 'does-not-exist');
        await expect(isGodotWorktree(missing)).resolves.toBe(false);
    });
});
