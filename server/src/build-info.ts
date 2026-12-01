import { execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// SEE-1677 §SPEC-030 (QA 缺陷 D3): 取不到提交号（无 .git 的副本）时报
// 'unknown'，构建照常成功——launcher 的 SEE-1288 构建回退链在该形态下仍能
// 接上 fork CLI；有 .git 时戳即构建所在检出的 HEAD（V-38）。
export function resolveBuildSha(repoRoot: string): string {
  try {
    const out = execSync('git rev-parse HEAD', {
      cwd: repoRoot,
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const sha = out.trim();
    return sha.length > 0 ? sha : 'unknown';
  } catch {
    return 'unknown';
  }
}

export function writeBuildInfo(serverDir: string, sha: string): string {
  const distDir = join(serverDir, 'dist');
  mkdirSync(distDir, { recursive: true });
  const infoPath = join(distDir, 'build-info.json');
  writeFileSync(infoPath, `${JSON.stringify({ sha })}\n`);
  return infoPath;
}
