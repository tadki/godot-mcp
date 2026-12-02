# Architecture

How godot-mcp's three processes fit together, and the design decisions behind them.

## The big picture

```mermaid
flowchart LR
    Client["MCP client<br/>(Claude Code, Claude Desktop,<br/>Copilot, ...)"]
    Server["godot-mcp server<br/>(Node.js)"]
    Addon["Bridge addon<br/>(Godot editor)"]
    Game["MCPGameBridge autoload<br/>(running game)"]

    Client <-->|"stdio (JSON-RPC)"| Server
    Server <-->|"WebSocket :6550"| Addon
    Addon <-->|"EngineDebugger wire"| Game
```

Three processes, three links:

1. **MCP client ↔ server.** Standard MCP over stdio. The server (`server/src/`) defines the 21 tools (and no MCP resources — everything is a tool, including the scene tree via `godot_node_read get_scene_tree`), validates arguments with Zod schemas, and translates tool calls into bridge commands.
2. **Server ↔ editor addon.** A WebSocket on `127.0.0.1:6550` by default. The *addon* is the listener; the *server* is the client that connects to it. The addon's source files live at this repository's root and are installed at `addons/godot_mcp/` in a host project. The addon routes each command through `command_router.gd` to a handler module per domain (scene, node, animation, input, ...).
3. **Editor addon ↔ running game.** No second socket. The addon registers `MCPGameBridge` as an autoload in your project and talks to it over Godot's own debugger protocol — the editor side sends `godot_mcp:`-prefixed debugger messages via an `EditorDebuggerPlugin` (`core/mcp_debugger_plugin.gd`), and the game-side bridge (`game_bridge/mcp_game_bridge.gd`) picks them up with `EngineDebugger.register_message_capture()`. Because it rides the debug wire, the running game needs no extra ports, no network permissions, and no per-project setup.

## Connection lifecycle

The server connects eagerly and assumes the editor may not be there yet:

- **Reconnection** uses exponential backoff: 1s, 2s, 4s, 8s, 16s, then every 30s. You can start the server and the editor in either order.
- **Heartbeats** go out every 30 seconds so the addon can tell a quiet-but-alive client from a dead one.

### One client at a time

The editor bridge serves a single client. When a second client connects while one is active:

- The newcomer is rejected with WebSocket close code `4001` ("another client is already connected") instead of displacing the incumbent — a subagent that inherited your MCP config can't hijack your session mid-edit.
- Rejected clients retry with backoff and connect automatically once the slot frees up.
- If the incumbent goes silent for **45 seconds** (no messages, no heartbeats) or its TCP connection drops, it's considered stale and the next client takes over. A crashed session never permanently wedges the bridge.

This logic lives in `websocket_server.gd` at the repository root.

### Version gate: the addon's major must be supported

Every connection opens with an `mcp_handshake` in which the addon reports its `plugin.cfg` version. Before the server treats the connection as ready, it checks that version's **major** against `SUPPORTED_ADDON_MAJOR_VERSIONS` in `server/src/connection/addon-version.ts`:

| Addon reports | Result |
|---|---|
| A supported major (minor and patch may differ) | Ready as usual. A minor/patch difference only raises the `version_mismatch` advisory. |
| An unsupported major, no version at all, or a version that doesn't start with `<digits>.` | **Named failure**: `GodotAddonIncompatibleError` with reason `unsupported_major`, `missing`, or `unparseable`. The connection never becomes ready, and the server keeps retrying on the backoff ladder above (capped at 30s, rate-limited in the log). |

What the caller sees depends on the path, and both name the gate:

- **Straight to the server**, a tool call fails with the named diagnostic `Addon version incompatible with this server`; its `Details:` line carries the reason, both versions, and the supported majors.
- **Through the launch control plane's proxy** (`launch/godot-mcp-proxy.mjs`), the call fails right away with `addon version gate refused: addon <version> is not supported by server <version> (build <sha>) — supported addon major versions: …`, and the error's `data` carries the same facts as fields (`reason`, `addonVersion`, `serverVersion`, `serverBuildSha`, `supportedMajors`). The proxy recognises the refusal from the server's gate log lines, so a refused handshake is never treated as a slow editor: held and newly arriving calls get that error without waiting for a warmup window, and while the refusal stands the proxy does not enter RECOVERING — it neither restarts the server process nor stops or restarts the editor, since a restart cannot change the verdict. Once the server reports `Connected to Godot` (the addon or the server is back on a supported pair), the next call is forwarded normally; the only wait is the server's reconnect backoff, and nothing needs a restart.

One gap remains: if the proxy entered RECOVERING for some other reason before the refusal appears, that recovery's self-heal steps are not held back by the refusal.

The gate is one-sided on purpose — the addon is never changed — so a newer server can protect itself against an addon it cannot drive. What it cannot catch is two addon builds that share a version number but behave differently.

Once the addon is back on a supported major, the next retry connects normally; nothing needs a restart.

## Deterministic game time

`godot_editor_edit run frozen=true` boots the game with the clock frozen from frame 0, and `godot_game_time` owns the clock from there:

- **freeze / thaw** pause and resume under agent control, layered correctly over the game's *own* pause state — freezing over an open pause menu and thawing back to it preserves the game's intent.
- **step** advances a bounded slice of game time (or an exact frame count), then re-freezes.
- **step_until** re-evaluates a GDScript predicate every frame and stops the frame it holds, with a safety cap so it can't hang.
- Input timelines ride *inside* the step window, so `is_action_just_pressed` edges land on real frames.

The point: between any two tool calls, the game is exactly where the agent left it. Screenshots, state digests, and node queries all work while frozen, so observation never races gameplay.

## WSL support

The standard cross-boundary setup is Godot on Windows with the MCP server inside WSL2:

- **Detection** (`server/src/utils/wsl-detection.ts`): the server checks `WSL_DISTRO_NAME` / `WSL_INTEROP` and falls back to scanning `/proc/version`.
- **Host discovery** (`server/src/utils/host-ip-resolver.ts`): on WSL2 the Windows host IP comes from the nameserver in `/etc/resolv.conf`; on WSL1 it's the default gateway from `/proc/net/route`. `GODOT_HOST` overrides everything.
- **Bind modes** (MCP panel in the editor): the addon defaults to `127.0.0.1`, which WSL traffic can't reach — switch to **WSL** mode to listen on the `vEthernet (WSL)` interface, or **Custom** for any specific IP. Panel settings persist to `project.godot`.

## Security posture

- The addon binds to **localhost by default**; the WebSocket is unencrypted (`ws://`). The other bind modes exist for WSL and trusted-LAN setups — don't point them at interfaces you don't trust.
- `godot_exec` runs GDScript inside the running game behind a static denylist (process spawning, file writes, settings persistence). That denylist is an **accident guard, not a security boundary** — it keeps an agent from absent-mindedly writing to disk, not a sandboxed adversary from escaping.

## Versioning and releases

The server and addon are versioned together and share one version number, but they do not reach KOL through the same delivery channel:

- [release-please](https://github.com/googleapis/release-please) drives versioning from conventional commits; the release workflow syncs the version into the addon's `plugin.cfg` and regenerates docs.
- The npm package bundles the addon, which is what `npx @tadki/godot-mcp --install-addon <path>` copies into your project. Each GitHub release also attaches the addon as a zip.
- The MCP panel shows both versions and warns on mismatch.

Two rules travel with that shared version number:

- **A major bump must clear the version gate.** Before the version commit is merged, make sure `SUPPORTED_ADDON_MAJOR_VERSIONS` still lists every addon major that is in service where the server will run — a project's installed addon does not update itself when the server does. Widen or confirm the set in the same change that bumps the major, never after.
- **`server/dist` carries a build stamp.** `npm run build` records the commit it was built from in `server/dist/build-info.json` (`{"sha": "<commit>"}`; `unknown` when the tree has no commit, such as a source export). The stamp is echoed as `serverBuildSha` in the `Handshake complete` log line and in the version-gate failure details. Compare it with `git rev-parse HEAD` of the checkout that is running: equal means the build matches the source; different means the source moved on and `dist` is stale. Nothing rebuilds a stale `dist` on its own — rebuild with `cd server && npm run build`, from a clean checkout (the stamp names the commit, not whether the tree was dirty).

### KOL's vendored addon channel

KOL consumes the addon as tracked files, not as a submodule. The distribution contract has one source for the slice and one generated record of what KOL consumed:

- **Slice:** the repository-root `addon.slice.json` is the only machine-readable definition. Its 13 `parts` select the addon's top-level files and directories, `excluded_child_dirs` drops first-level `test` directories, and `addon_dir_name` fixes the host destination as `addons/godot_mcp`. The selected set currently contains exactly 82 files. Both `server/scripts/copy-addon.ts` and KOL's vendor tooling read this file; neither keeps a second file list.
- **Vendoring:** KOL's `.dev/scripts/vendor_godot_mcp.py sync --commit <sha>` reads the slice definition from that upstream commit, materializes the slice at `addons/godot_mcp/`, and generates `addons/godot_mcp.vendor.json`. The manifest records the upstream URL, the 40-character commit, and per-file SHA-256 hashes for all 82 files. Only the script generates the manifest.
- **Checks:** `check` compares KOL's exact file set and contents with the manifest offline. `verify` also obtains the upstream slice, requires the selected commit to be an ancestor or the head of upstream `main`, and compares every vendored file byte for byte with that slice. Missing upstream evidence fails verification; CI runs both `check` and `verify`.
- **Updates:** merge the addon change into godot-mcp `main` first, then run `sync` in KOL and review the resulting vendor PR containing the regenerated slice and manifest. Do not hand-edit the vendored files or the manifest.

Never run `npx @tadki/godot-mcp --install-addon <path>` in KOL. That installer remains the installation path for a generic Godot project; in KOL it would copy the npm-bundled addon over the vendored tree without selecting the manifest's upstream commit or regenerating the manifest. That bypasses the reviewed provenance and leaves the tree failing `check` or `verify`. Use the vendor script's `sync` mode instead.

Control-plane rollout is a separate channel: `launch/` and `server/` changes follow `docs/release-runbook.md` through `release` into `~/tools/godot-mcp`. That rollout neither syncs KOL's addon nor updates its manifest. Conversely, a KOL vendor PR does not advance `release` or rebuild `server/dist`. If one upstream commit changes both the control plane and the addon, both delivery steps are required.

## Repo layout

Addon source files live at the repository root; consumers materialize them at `addons/godot_mcp/`.

```text
server/src/tools/         MCP tool definitions (one file per domain)
server/src/connection/    WebSocket client to the editor addon
server/src/installer/     --install-addon implementation
addon.slice.json          Machine-readable addon slice definition shared with consumers
plugin.cfg                Addon manifest and version
plugin.gd                 EditorPlugin entry point; registers the autoload
websocket_server.gd       WebSocket listener + single-client policy
command_router.gd         Routes commands to handlers
commands/                 GDScript command handlers (one file per domain)
core/                     Debugger plugin, logger, shared utilities
game_bridge/              Runs inside the game: bridge, state sampler, profiler, exec guard
ui/                       The MCP bottom panel
```

Docs under `docs/tools/` and `docs/README.md` are generated from the tool definitions by `npm run generate-docs` — edit the tool schemas, not those files.
