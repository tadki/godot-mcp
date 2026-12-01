# launch 层 worktree 识别条件

> 适用范围：fork `tadki/godot-mcp` 的 launch 层如何判定「一个目录算不算宿主工程的 worktree」。实现有两处，必须逐格一致：shell 的 `_has_launch_toolchain`（`launch/godot-mcp-launcher.sh`）与 node 的 `isGodotWorktree`（`launch/proxy/worktree.mjs`）。
> 口径（SEE-1675 拆库一期 S1，裁决 3 选 A）：**有 `project.godot` 且有 `addons/godot_mcp/plugin.cfg`，两者都是普通文件**。只挂 addon、没有 launch 目录的 worktree 也算；两种旧布局不再接受。

## 1. 为什么改

旧口径要求 worktree 里有 launch 目录（三种布局任选其一），launch 层因此必须位于宿主的目录树内。拆库一期把控制面（`launch/`、`server/`）搬到独立检出之后，宿主 worktree 里只有 addon、没有 launch 目录，按旧口径会被判成「不是宿主 worktree」，launcher 与 proxy 就解析不到它。新口径只看 addon 的落点，不再依赖 launch 目录在宿主树里的位置；对现状布局（addon 已物化）的判定结果不变。

它只解除对 launch 目录的依赖，不修复子模块未物化：worktree 里 addon 没物化时仍判 false，godot 工具首调会失败。

## 2. 真值表

两份实现逐格一致，由 `launch/tests/scripts/test_see1677_worktree_truth_table.sh` 固化：夹具建在 mktemp 沙箱里，shell 谓词在运行时从 launcher 切出函数块，node 谓词直接 import 生产导出，测试里没有静态复刻。

| 夹具 | 目录里有什么 | 判定 |
|---|---|---|
| 现状布局 | `project.godot` + 已物化的 addon（`plugin.cfg` 与 `launch/` 都在） | true |
| 只挂 addon | `project.godot` + `addons/godot_mcp/plugin.cfg`，没有 `launch/` | true |
| 未物化的空 addon 目录 | `project.godot` + 空的 `addons/godot_mcp/` | false |
| 裸目录 | 什么都没有 | false |
| 仓库根 `launch/`（独立安装布局，旧布局 a） | `project.godot` + `launch/`，没有 addon | false |
| 旧 `.dev/godot-mcp/launch`（旧布局 b） | `project.godot` + `.dev/godot-mcp/launch/`，没有 addon | false |
| `project.godot` 是目录 | 同名目录占了 `project.godot` 的位置，`plugin.cfg` 在位 | false |
| `plugin.cfg` 是目录 | `project.godot` 在位，同名目录占了 `plugin.cfg` 的位置 | false |
| 只有 `plugin.cfg` | 没有 `project.godot` | false |

## 3. 用在哪

- **launcher**：`_has_launch_toolchain` 是候选 worktree 的有效性过滤器，用在两处——按 runtime registry 解析候选时逐个过滤；从会话当前目录向上找不到 `project.godot` 时，向下一层找有 addon 的子目录。
- **proxy**：`isGodotWorktree` 用在 spawn 前的 worktree 解析（`resolveWorktreeForSpawn`）。有 `KOL_PROJECT_GODOT` 或 `KOL_WORKTREE` 锚点时直接用锚点，不过滤；两者都没有时才做文件系统发现——当前目录向下一层、再从脚本目录向上，逐个候选用它过滤。

显式锚点始终优先。识别条件只在「没有锚点、靠目录形态推断」时起作用。

## 4. 改动时要守的约定

- 两处实现同改：判定只看这两个路径是否存在且是普通文件。改了任何一处都要跑真值表，期望 `PASS=18 FAIL=0`：

  ```bash
  bash launch/tests/scripts/test_see1677_worktree_truth_table.sh
  ```

- node 侧另有进程内的行为断言 `launch/tests/unit/see1677-worktree.test.mjs`（Stryker 批次 `stryker.see1677-s1.json` 的杀手面）。
- 真值表 harness 登记在快速层的串行桶里（`launch/vitest.config.ts` 的 `FAST_SERIAL`），改动桶内容时同步计数断言。
- 要新增或恢复一种布局，是口径变更：先改方案裁决，再同时改两处实现、真值表与 node 单测，不单独给某一处加分支。

## 5. 被判成 false 时

launcher 解析不到 worktree 时不会回退到共享检出：等待 `KOL_WORKTREE_WAIT_S`（默认 120 秒）后以 `could not resolve a private Godot worktree` 退出。按顺序查：

1. worktree 里 `project.godot` 在不在；
2. `addons/godot_mcp/plugin.cfg` 在不在——子模块没物化时只有空目录，重新物化即可；
3. 是不是还在用两种旧布局之一——迁到 `addons/godot_mcp`，或显式传 `KOL_WORKTREE` / `KOL_PROJECT_GODOT`。
