import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveBuildSha, writeBuildInfo } from '../build-info.js';

const SERVER_DIR = join(__dirname, '..', '..');
const REPO_ROOT = join(SERVER_DIR, '..');

describe('resolveBuildSha (§SPEC-030)', () => {
  it('reports the checkout HEAD inside a git checkout', () => {
    const sha = resolveBuildSha(REPO_ROOT);
    expect(sha).toMatch(/^[0-9a-f]{40}$/);
  });

  it("reports 'unknown' instead of failing where no .git exists", () => {
    // 临时目录不是 git 检出：git rev-parse 必然失败——契约要求取不到提交号
    // 报 'unknown'，构建照常成功（恢复 launcher 的 SEE-1288 构建回退链）。
    const sha = resolveBuildSha(join(SERVER_DIR, '__tests__'));
    expect(sha).toBe('unknown');
  });
});

describe('writeBuildInfo (§SPEC-002)', () => {
  it('writes {sha} into <serverDir>/dist/build-info.json and returns its path', () => {
    const serverDir = mkdtempSync(join(tmpdir(), 'build-info-test-'));
    try {
      const infoPath = writeBuildInfo(serverDir, 'deadbeefcafebabe');
      expect(infoPath).toBe(join(serverDir, 'dist', 'build-info.json'));
      const parsed = JSON.parse(readFileSync(infoPath, 'utf-8')) as { sha?: string };
      expect(parsed.sha).toBe('deadbeefcafebabe');
    } finally {
      rmSync(serverDir, { recursive: true, force: true });
    }
  });

  it('overwrites a previous stamp on the next call', () => {
    const serverDir = mkdtempSync(join(tmpdir(), 'build-info-test-'));
    try {
      writeBuildInfo(serverDir, 'first');
      writeBuildInfo(serverDir, 'second');
      const parsed = JSON.parse(
        readFileSync(join(serverDir, 'dist', 'build-info.json'), 'utf-8')
      ) as { sha?: string };
      expect(parsed.sha).toBe('second');
    } finally {
      rmSync(serverDir, { recursive: true, force: true });
    }
  });
});
