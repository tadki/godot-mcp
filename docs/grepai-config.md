# grepai 索引配置（`.grepai/config.yaml`）

> 适用范围：fork `tadki/godot-mcp` 仓内跟踪的 `.grepai/config.yaml`——grepai 语义检索索引本仓时读取的项目配置（SEE-1675 拆库一期 S1）。
> 口径：以 gqt 仓（`tadki/godot-qa-toolkit`）的 `.grepai/config.yaml` 为模板；与模板的每一处差异都要有理由，写在对应行的注释里。文件里不放任何凭据。

## 1. 文件管什么

只管「索引这个目录时用什么口径」：embedder（ollama 的 nomic-embed-text，768 维）、分块大小与重叠、参与 trace 的语言、测试与文档类路径的检索降权、忽略的目录。

不管的两件事，都不在本仓：

| 不管什么 | 在哪定 |
|---|---|
| 哪个检出被登记成 grepai 的项目 | grepai workspace 的运行时配置；登记与同步是共享运行时变更，须经 Owner 授权 |
| MCP 服务端与向量库 | workspace 一侧的服务拓扑 |

## 2. 与模板的差异

| # | 位置 | 模板（gqt） | 本仓 | 理由 |
|---|---|---|---|---|
| 1 | `chunking.custom_extensions` | 无 | `.gd` | addon 侧的生产源码是 GDScript（`command_router.gd` 等），要进切分与索引。`.gd` 本就在 `trace.enabled_languages` 里，那一处模板无需改 |
| 2 | `framework_processing.frameworks.vue.enabled` | `true` | `false` | 本仓没有 Vue 前端 |
| 3 | `ignore` | — | 多 `launch/tests/.vitest-gen`、`.stryker-tmp` | vitest 生成的 wrapper 与 Stryker 的临时目录都是 gitignored 派生物 |

## 3. 改这个文件时

- 先对照模板，新增差异必须在文件里就地写明理由（上面三处都写在对应行上方）；模板变了而本仓不跟，同样写明。
- 不放 dsn、token、密钥：文件里只有 endpoint，没有任何凭据。
- 改完自检：

  ```bash
  python3 -c "import yaml; yaml.safe_load(open('.grepai/config.yaml'))"                 # 可解析，exit 0
  git diff --no-index <gqt 检出>/.grepai/config.yaml .grepai/config.yaml                 # 差异只有 §2 列出的几处
  git grep -n -i -E 'dsn|token|secret|password|api[_-]?key' -- .grepai/config.yaml      # 无输出
  ```

## 4. 现状与边界

本仓目前还没有独立的 grepai 项目：语义检索只能经宿主工程子模块里的那份快照命中本仓代码，版本随宿主的 pin，不随本仓 `main`。独立登记、以及在宿主工程的配置里把 `addons/godot_mcp` 排除以免双重索引，是拆库一期收口步骤（S8）的动作，届时以该批文档为准。
