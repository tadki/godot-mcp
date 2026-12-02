# godot-mcp 放行手册（Runbook）

> 适用范围：fork `tadki/godot-mcp` 控制面（`launch/`、`server/`）的放行——把 `release` 分支快进到指定提交、在规范检出重建 `server/dist`、记录提交 SHA（SEE-1675 拆库一期：裁决 2 选 A「合并与生效分开」，裁决 4 折中「放行时重建 dist」）。上线后出问题的退回见 `docs/rollback-runbook.md`；launch 层的日常运维见 `docs/godot-mcp-runbook.md`。
> 第一原则：**合并不等于生效**。合入 `main` 的改动要等放行才进入规范检出；`release` 与规范检出只前进、不后退。
> 执行者：Owner 下达放行并指定提交；操作由 Owner 本人或 Owner 授权的 Atlas 执行。放行是生产动作，每次单独授权。

## 1. 术语

| 术语 | 含义 |
|---|---|
| 规范检出 | 本机 `~/tools/godot-mcp`，godot-mcp 仓的独立检出；所有会话从它执行同一份控制面。它跟踪 `release`，由 repo-sync 同步（登记在 dev-forge 仓的 `repo-sync/repos.d/godot-mcp.json`） |
| `release` | 放行分支。规范检出跟踪它，所以它是主干改动进入生产的唯一通道 |
| 放行 | 把 `release` 快进到 `main` 上的某个提交。只能按 `main` 的历史前缀整段放行，不能跳过中间的提交 |
| 构建戳 | `server/dist/build-info.json` 的 `sha`：这份 dist 构建时所在检出的 HEAD |
| 在役 addon | KOL 树内 `addons/godot_mcp/` 的 vendored 切片（版本见其 `plugin.cfg`，上游提交与逐文件哈希见 `addons/godot_mcp.vendor.json`）。握手门禁要求 server 的支持集合覆盖它的主版本 |

## 2. 放行前检查

`<target>` 是 Owner 指定的提交，用 `main` 上的完整 SHA。下文的 git 命令都写在规范检出里执行，换成本仓任一已 fetch 的检出均可。

| # | 检查 | 命令 | 通过条件 |
|---|---|---|---|
| 1 | 目标在 `main` 上 | `git -C ~/tools/godot-mcp fetch origin && git -C ~/tools/godot-mcp merge-base --is-ancestor <target> origin/main` | exit 0 |
| 2 | 能快进 | `git -C ~/tools/godot-mcp rev-parse -q --verify origin/release` 非零（首次放行，`release` 还不存在），或 `git -C ~/tools/godot-mcp merge-base --is-ancestor origin/release <target>` 为 exit 0 | 不满足就停：`release` 已被别人推进，或目标不是要放的那一段。不得 force-push |
| 3 | 支持集合覆盖在役 addon | §2.1 | 在役 addon 的主版本在 `<target>` 的支持集合里 |
| 4 | 规范检出没有已跟踪文件的改动 | `git -C ~/tools/godot-mcp status --porcelain --untracked-files=no` | 输出为空 |

首次放行（拆库一期的 S2）时 `release` 尚不存在，§3.1 这一步同时创建它。按方案，首次放行的目标提交必须是已经带上握手门禁（S0）的 `main` 提交。

### 2.1 支持集合核对（每次放行必做）

握手门禁按 addon 自报的主版本把关，规则见 `docs/architecture.md` 的 Version gate。server 与 addon 各走各的通道：server 随放行进入生产，addon 由 KOL 的 vendor PR 更新，两边可能不同步。所以放行前确认「要放行的 server」认得「在役的 addon」：

```bash
target=<target>
host=<宿主服务检出>                       # 宿主工程的服务检出
sed -n 's/^version="\([0-9]*\)\..*/\1/p' "$host/addons/godot_mcp/plugin.cfg"   # 在役 addon 的主版本
git -C ~/tools/godot-mcp show "${target}:server/src/connection/addon-version.ts" | grep 'export const SUPPORTED_ADDON_MAJOR_VERSIONS'
```

`sed` 那一行输出的数字（在役 addon 的主版本）要落在最后一行命令列出的集合里，才继续。不在就停，二选一：先让宿主通过 `.dev/scripts/vendor_godot_mcp.py sync --commit <sha>` 生成并合入 addon vendor PR，把在役 addon 更新到受支持的主版本；或先合入一个扩大支持集合的 PR，再放行。扩大支持集合是兼容性声明，须先对那个主版本的 addon 验过。

升级主版本时这一步不能省：`release` 快进的区间里只要有版本号或支持集合的变动，支持集合就必须在版本提交进入 `release` 之前已覆盖在役 addon 的主版本。看区间里有没有这类变动（首次放行没有上一放行点，做上面的核对即可）：

```bash
git -C ~/tools/godot-mcp diff --stat origin/release <target> -- plugin.cfg server/package.json server/src/connection/addon-version.ts
```

## 3. 放行步骤

### 3.1 快进 `release`

```bash
git -C ~/tools/godot-mcp push origin <target>:refs/heads/release
```

只做快进推送：`release` 不存在时创建它，存在时必须能快进，否则 git 会拒绝。被拒就回到 §2 第 2 项重新核对，不要加 `--force`。宿主工程不需要随这次放行动作；addon 仍由 KOL 树内的 vendored 切片与 `addons/godot_mcp.vendor.json` 钉住。首次放行时规范检出要到 §3.2 才建立，这一步在任一已 fetch 的检出里执行。

### 3.2 等规范检出同步到 `release` 头

首次放行时规范检出还不存在，这一步就是建它（拆库一期的 S2）：

```bash
git clone --branch release https://github.com/tadki/godot-mcp.git ~/tools/godot-mcp
```

之后的放行由 godot-mcp 的 repo-sync 进程自动同步：轮询间隔 5 秒，每个周期 `git pull --ff-only`。等它到位时用带上限的轮询，不要凭估算等待：

```bash
want=<target> timeout 60 bash -c 'until [ "$(git -C ~/tools/godot-mcp rev-parse HEAD)" = "$want" ]; do sleep 2; done; echo synced'
```

超时说明同步进程不在（已停，或登记它的 D1 还没部署）。这时手工跑一个同步周期，不要自己 `git pull`——它和同步进程走同一条代码路径（分支守卫、ff-only）：

```bash
python3 ~/tools/dev-forge/repo-sync/repo_sync.py --config ~/tools/dev-forge/repo-sync/repos.d/godot-mcp.json
```

| 对象 | 命令 | 通过条件 |
|---|---|---|
| 规范检出 HEAD | `git -C ~/tools/godot-mcp rev-parse HEAD` | 等于 `<target>` |
| 同步状态文件 | `jq -c '{state, success, message}' ~/.local/state/godot-mcp/repo-sync/repo-sync-state.json` | `"state":"synced"` 且 `"success":true` |
| 同步进程 | `pgrep -af 'repo_sync_daemon.py --config .*godot-mcp.json'` | 恰有一个；首次放行时为零（登记它的 D1 尚未部署），刚手工跑过同步周期时也允许为零 |

### 3.3 重建 `server/dist`

```bash
cd ~/tools/godot-mcp/server && npm ci --no-audit --no-fund && npm run build && chmod +x dist/cli.js
```

- 与 launcher 的构建回退（SEE-1288）是同一条命令序列；`npm run build` 的第一步把当前 HEAD 写进 `dist/build-info.json`。
- `chmod +x` 不能省：tsc 产出的 `cli.js` 不可执行，而 launcher 只在它可执行时才接上这份 CLI。
- `npm ci` 会先删掉 `server/node_modules` 再重装，`tsc` 会就地覆盖 `server/dist`。重建窗口内（估计 1–2 分钟；2026-12-01 本机空载实测 11 秒）恰好新拉起的 server 进程可能起不来，放行安排在没有新会话启动的时段。
- `server/dist/` 与 `server/node_modules/` 都在 `.gitignore` 里，重建不会弄脏规范检出。

### 3.4 核对

| # | 对象 | 命令 | 通过条件 |
|---|---|---|---|
| 1 | 构建戳等于 HEAD | `jq -r .sha ~/tools/godot-mcp/server/dist/build-info.json`，对 `git -C ~/tools/godot-mcp rev-parse HEAD` | 两个 SHA 相同，且等于 `<target>` |
| 2 | dist 可执行 | `test -x ~/tools/godot-mcp/server/dist/cli.js` | exit 0 |
| 3 | 规范检出没有被弄脏 | `git -C ~/tools/godot-mcp status --porcelain --untracked-files=no` | 输出为空 |
| 4 | server 起得来 | `node ~/tools/godot-mcp/server/dist/cli.js --version` | 打印的版本号等于 `<target>` 里 `server/package.json` 的 `version` |
| 5 | 线上生效 | 下一次会话的握手日志：`grep 'Handshake complete' $GODOT_MCP_HOME/godot-editor/*.proxy.log \| tail -1` | 其中的 `serverBuildSha` 等于 `<target>` |

### 3.5 记录

放行记录写进放行所依据的 issue 的工作台账，一次放行一行：

```
YYYY-MM-DD HH:mm +08:00｜<执行者>：放行 release → <SHA 前 7 位>；规范检出 HEAD=<同上>；dist 构建戳=<同上>（一致）；在役 addon 主版本=<n>，支持集合=[…]
```

记录里的 SHA 是日后核对「生产跑的是哪次放行」的依据：拿它与规范检出的 HEAD、握手日志里的 `serverBuildSha` 比，三者应当一致。

## 4. 放行之后

- **生效方式**：平台注册在会话启动时注入，在役的 proxy 进程继续跑旧代码直到自然退出，新会话用新代码。放行不需要重启任何服务。
- **addon 不随放行走**：addon（`.gd` 等切片文件）的修复先合入 godot-mcp，再由 KOL 的 `.dev/scripts/vendor_godot_mcp.py sync --commit <sha>` 重新生成切片与 `addons/godot_mcp.vendor.json`，经 KOL vendor PR 的 `check`、`verify` 与审批进入宿主。放行只管控制面；vendor PR 也不推进 `release`。
- **放行的内容有问题**：回退 PR 合入 `main`、Owner 终批后再次放行。`release` 不回退：不 force-push，也不在规范检出里手工 `reset`——同步进程的一个周期就会把它拉回 `release` 头。等不及回退 PR 时，用旧的平台条目换回去（`docs/rollback-runbook.md` §2），代价是整段控制面退回拆库之前。
