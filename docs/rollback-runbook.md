# godot-mcp 一期回滚手册（Runbook）

> 适用范围：SEE-1675 拆库一期——控制面搬到规范检出 `~/tools/godot-mcp`、平台条目切换、dev-forge 的四次部署（D1–D4）——上线后出问题时怎么退回。放行本身见 `docs/release-runbook.md`；退回某一次放行的内容也在那里（§4）。
> 第一原则：**先恢复生产，再退部署，最后才拆新落点**。一期全程不删任何旧路径，所以出问题时第一步永远是「用旧的平台条目换回去」。
> 执行者：回滚是生产动作，每一步都要 Owner 授权；由 Owner 本人或 Owner 授权的 Atlas 执行。

## 1. 退到哪一层

| 情况 | 退到哪一层 | 入口 |
|---|---|---|
| 生产切换（S6）之前就发现问题 | 生产入口没动过，不用换条目：直接退回 D3、D2、D1 的部署，再回退各 PR | §3 → §4 |
| 新控制面（规范检出里的 launch 或 server）有问题，旧的子模块副本可用 | 只换回平台条目；dev-forge 侧不动 | §2。多数情况到此为止 |
| 钩子解析、日检或登记本身有问题，或要整体退回一期之前 | 换回平台条目 → 退回 D3、D2、D1 的部署 → 回退各 PR | §2 → §3 → §4 |
| 只是某一次放行的内容有问题 | 不走本手册：回退 PR 合入 `main` 后再次放行 | `docs/release-runbook.md` §4 |

只做到 §2 时是一个过渡状态：D3 已部署的话，钩子仍从规范检出解析 launch 脚本，宿主工程的 `.mcp.json` 也仍指向规范检出，而会话的 launcher 已换回宿主检出里的旧副本——同一个环境里有两份控制面在用。要么接着做 §3 退回 D3，要么修好后重新切换；不要长期停在这里。

## 2. 第一步：平台条目反向替换（回退 S6）

旧路径一直保留在宿主服务检出里，换回条目后新会话立即回到旧控制面，不用重启任何服务。

1. 取旧条目：S6 切换包里保存的旧条目 JSON（与切换前的 `godot-mcp` 条目逐字段一致）。只能用它：平台不回显已存的条目（`multica workspace mcp list` 只列名称与传输方式），不要凭记忆手写。
2. 原位替换。agent 的分配挂在 server id 上，替换后保留：

   ```bash
   multica workspace mcp list                                        # 查 godot-mcp 的 server id
   multica workspace mcp update <server-id> --server-config-file <旧条目.json>
   ```

3. 核对。MCP 注册在会话启动时注入，所以要开一个新会话来验：
   - `f=$(ls -dt /tmp/multica-mcp-*/mcp-config.json | head -1); jq -c '.mcpServers["godot-mcp"]' "$f"`：参数指回宿主服务检出里的子模块 launcher；
   - `multica agent mcp list <agent-id> --output json`：各 agent 的分配与启用状态不变；
   - `multica daemon status --output json`：daemon 的 PID 与启动时间与回滚前一致；
   - 一次受控的真实只读工具调用成功。

## 3. 第二步：dev-forge 的部署按 D3 → D2 → D1 退回

顺序不能反。每个部署的回滚点是生产检出 `~/tools/dev-forge` 在那次部署之前的 HEAD（部署时记在 SEE-1677 的工作台账里）：D3 的回滚点是 D2 部署后的提交，D2 的回滚点是 D1 部署后的提交。退回一个部署，就是把生产检出挪回它的回滚点；每一步退回后先做该步的核对，再做下一步。

```bash
git -C ~/tools/dev-forge status --porcelain --untracked-files=no    # 必须为空，否则先停下查清
git -C ~/tools/dev-forge reset --hard <回滚点>
```

生产钩子每次触发都从生产检出读脚本，文件换了就生效。不需要、也不要为此重启 `toolchain-start-all.service`——它的 MainPID 是 multica daemon，重启会打断全部在途 run。

| 序 | 退回什么 | 做什么 | 核对 |
|---|---|---|---|
| 1 | D3（S4：钩子只认规范检出） | 生产检出退回 D3 的回滚点 | 新会话里钩子解析结果指回宿主服务检出的子模块；日检无红线 |
| 2 | D2（S3：机检与日检项） | 生产检出退回 D2 的回滚点 | 日检输出不再含新增的机检项 |
| 3 | D1（S2：登记与规范检出的同步进程） | 先停 godot-mcp 的 repo-sync 进程，再把生产检出退回 D1 的回滚点 | 进程不在；`repo-sync/repos.d/godot-mcp.json` 不在生产检出里；multica daemon 的 PID 与启动时间不变 |

D4 已部署时排在最前：先退回 D4，再按 D3 → D2 → D1。

停 D1 拉起的同步进程时，只停 godot-mcp 自己的那一个，不碰 multica daemon，也不重启 unit：

```bash
pid="$(cat /tmp/godot-mcp-sync-daemon.pid)"
ps -p "$pid" -o args= | grep -q 'repo_sync_daemon.py --config .*godot-mcp.json'    # 对不上就停：pid 文件是陈旧的
kill -TERM "$pid"
```

它收到 SIGTERM 后结束当前循环，并自己删掉 pid 文件。

## 4. 最后才拆新落点，再回退 PR

D1 退回并核对之后，才可以删规范检出目录 `~/tools/godot-mcp`。先于这一步删，钩子解析会全部失败（S4 之后的解析库不保留子模块回退）。

- 远端的 `release` 分支不删。它只前进，留着不影响任何在役路径。
- 同步日志与状态文件（`~/.local/state/godot-mcp/repo-sync/`）可留作事后核对，不急删。
- 各 PR 按需回退，都走 revert PR，不改写历史：S5（宿主工程的 `.mcp.json`，Owner 终批）、S4 与 S3 的 dev-forge PR、PR-d1 的登记。

部署已退回、revert PR 还没合入 `main` 之前，不要做 dev-forge 的部署——会把刚退回的改动重新带上线。

## 5. 不要做的事

- 不要先删规范检出或登记：钩子解析会全部返回 1。
- 不要 force-push `release`，也不要在规范检出里手工 `reset`：同步进程的一个周期就会把它拉回 `release` 头。要退内容，走回退 PR 加再次放行。
- 不要重启 multica daemon 或 `toolchain-start-all.service`。
- 不要动宿主服务检出里的子模块：一期对它零改动，回滚也零改动。
