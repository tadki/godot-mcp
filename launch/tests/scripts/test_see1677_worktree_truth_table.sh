#!/usr/bin/env bash
# SEE-1677 S1 (§SPEC-004) — worktree 识别条件真值表：shell 的
# _has_launch_toolchain 与 node 的 isGodotWorktree 两实现逐格一致，且均按
# 新口径「有 project.godot 且有 addons/godot_mcp/plugin.cfg」判定：
#   现状布局（addon 已物化，plugin.cfg 在位）        → true
#   只挂 addon（project.godot + plugin.cfg）         → true
#   未物化的空 addon 目录                            → false
#   裸目录                                           → false
#   仓库根 launch/ 的独立安装布局（布局 a）          → false（S1 起不再接受）
#   旧 .dev/godot-mcp/launch 布局                    → false（S1 起不再接受）
# 两实现都取自生产单一事实源：shell 从 launcher 运行时切函数块，node 直接
# import launch/proxy/worktree.mjs 的导出——测试内无静态复刻。夹具全部建在
# mktemp 沙箱，不触真实工作区。
# Run: bash launch/tests/scripts/test_see1677_worktree_truth_table.sh
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
LAUNCHER="$REPO/launch/godot-mcp-launcher.sh"
WORKTREE_MJS="$REPO/launch/proxy/worktree.mjs"

PASS=0; FAIL=0
ok()  { PASS=$((PASS+1)); echo "  [PASS] $1"; }
bad() { FAIL=$((FAIL+1)); echo "  [FAIL] $1${2:+ — $2}"; }
section() { echo; echo "== $1 =="; }

# shell predicate: extracted from the launcher (single source of truth).
FUNCS="$(sed -n '/^_has_launch_toolchain()/,/^}$/p' "$LAUNCHER")"
[[ "$FUNCS" == *_has_launch_toolchain* ]] || { echo "FAIL - could not extract _has_launch_toolchain from $LAUNCHER"; exit 1; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
PRED_FILE="$TMP/has_launch_toolchain.sh"
printf '%s\n' "$FUNCS" > "$PRED_FILE"

# node predicate: import the production export. The proxy module graph needs
# HOME/GODOT_MCP_HOME set (config.mjs import-time contract); redirect both
# into the sandbox so nothing touches the real user home.
node_pred() { # <dir> -> exit 0 = true
    HOME="$TMP/home" GODOT_MCP_HOME="$TMP/home/.multica" GODOT_HOST="127.0.0.1" GODOT_PORT="6570" \
    node --input-type=module -e "
const mod = await import(process.argv[2]);
const r = await mod.isGodotWorktree(process.argv[1]);
process.exit(r ? 0 : 1);
" "$1" "$WORKTREE_MJS"
}

shell_pred() { # <dir> -> exit 0 = true
    bash -c '. "$1"; _has_launch_toolchain "$2"' _ "$PRED_FILE" "$1"
}

mk_fix() { # <name> — creates $TMP/<name> per the truth-table row
    local d="$TMP/$1"
    case "$1" in
      current)     mkdir -p "$d/addons/godot_mcp/launch"
                   printf 'config_version=5\n' > "$d/project.godot"
                   printf '[plugin]\nname="godot-mcp"\nversion="4.1.0"\n' > "$d/addons/godot_mcp/plugin.cfg" ;;
      addon_only)  mkdir -p "$d/addons/godot_mcp"
                   printf 'config_version=5\n' > "$d/project.godot"
                   printf '[plugin]\nname="godot-mcp"\nversion="4.1.0"\n' > "$d/addons/godot_mcp/plugin.cfg" ;;
      empty_addon) mkdir -p "$d/addons/godot_mcp"
                   printf 'config_version=5\n' > "$d/project.godot" ;;
      bare)        mkdir -p "$d" ;;
      root_launch) mkdir -p "$d/launch"
                   printf 'config_version=5\n' > "$d/project.godot" ;;
      legacy_dev)  mkdir -p "$d/.dev/godot-mcp/launch"
                   printf 'config_version=5\n' > "$d/project.godot" ;;
      # SEE-1677 hardener: regular-file discipline rows (the criterion demands
      # regular FILES, matching the node face's isFile rows) — a directory
      # must not pass either -f test, and plugin.cfg alone must not qualify.
      dir_project_godot) mkdir -p "$d/project.godot"
                         mkdir -p "$d/addons/godot_mcp"
                         printf '[plugin]\nname="godot-mcp"\nversion="4.1.0"\n' > "$d/addons/godot_mcp/plugin.cfg" ;;
      dir_plugin_cfg)    mkdir -p "$d"
                         printf 'config_version=5\n' > "$d/project.godot"
                         mkdir -p "$d/addons/godot_mcp/plugin.cfg" ;;
      plugin_cfg_only)   mkdir -p "$d/addons/godot_mcp"
                         printf '[plugin]\nname="godot-mcp"\nversion="4.1.0"\n' > "$d/addons/godot_mcp/plugin.cfg" ;;
      *) echo "FAIL - unknown fixture $1"; exit 2 ;;
    esac
    printf '%s' "$d"
}

# check_cell <fixture> <expected: true|false>
check_cell() {
    local name="$1" expect="$2" dir rc_s rc_n
    dir="$(mk_fix "$name")"
    shell_pred "$dir"; rc_s=$?
    node_pred "$dir"; rc_n=$?
    local want=1; [[ "$expect" == "true" ]] && want=0
    if [[ "$rc_s" -eq "$rc_n" ]]; then
        ok "$name: shell 与 node 两实现逐格一致 (rc=$rc_s)"
    else
        bad "$name: 两实现分歧 shell=$rc_s node=$rc_n"
    fi
    if [[ "$rc_s" -eq "$want" ]]; then
        ok "$name: 新口径判定为 $expect"
    else
        bad "$name: 期望 $expect 得到 $([[ $rc_s -eq 0 ]] && echo true || echo false)"
    fi
}

section "真值表（§SPEC-004 六格 + hardener 规则文件行 × 两实现）"
check_cell current           true
check_cell addon_only        true
check_cell empty_addon       false
check_cell bare              false
check_cell root_launch       false
check_cell legacy_dev        false
check_cell dir_project_godot false
check_cell dir_plugin_cfg    false
check_cell plugin_cfg_only   false

echo
echo "SUMMARY: PASS=$PASS FAIL=$FAIL"
if [[ $FAIL -gt 0 ]]; then exit 1; fi
