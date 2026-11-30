# _see1672_helpers.sh — shared fake-world plumbing for the SEE-1672 reaper
# suites (§SPEC-001~005). Sourced by the three test_see1672_*.sh harnesses;
# defines functions only, never asserts by itself.
#
# The fake world (SEE-1672 高风险通道 boundary, made executable): an isolated
# HOME + GODOT_MCP_HOME per harness run plus a stub powershell.exe FIRST on
# PATH. The reaper's only Windows-branch primitives are served by the stub —
# Stop-Process (append to a kill log, no real kill), Get-Process (liveness),
# Get-NetTCPConnection/Get-CimInstance (listener + sweep listings) — so a LIVE
# reaper pass never kills a real process, never binds 6550-6609 and never
# reads this machine's real listeners. Stub world state lives under
# $SEE1672_STUB_DIR:
#   alive/<pid>            file exists → pid alive; content = process name
#   listen/<port>/<pid>    file exists → pid holds a LISTEN socket on port
#   lease-flag/<pid>       file exists → pid cmdline carries --kol-mcp-lease
#   kills.log              appended "<epoch> Stop-Process <pid>" per kill

SEE1672_HELPERS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# see1672_setup: mktemp sandbox + isolated HOME/GODOT_MCP_HOME/registry seam.
see1672_setup() {
    SEE1672_BASE="$(mktemp -d "${TMPDIR:-/tmp}/see1672-XXXXXX")"
    SEE1672_HOME="$SEE1672_BASE/home"
    SEE1672_GMHOME="$SEE1672_BASE/gmhome"
    SEE1672_WS_ROOT="$SEE1672_HOME/multica_workspaces"
    SEE1672_TMP="$SEE1672_BASE/tmp"
    mkdir -p "$SEE1672_HOME" "$SEE1672_GMHOME" "$SEE1672_WS_ROOT" "$SEE1672_TMP"
    export SEE1672_BASE SEE1672_WS_ROOT
    export HOME="$SEE1672_HOME"
    export TMPDIR="$SEE1672_TMP"
    export GODOT_MCP_HOME="$SEE1672_GMHOME"
    export KOL_PORT_REGISTRY_PATH_OVERRIDE="$SEE1672_GMHOME/godot-port-registry.json"
    # Production seam (resident-reaper.sh): a resident run is unattended by
    # definition — skips the LIVE-mode 3s Ctrl-C abort window in tests.
    export KOL_REAP_RESIDENT=1
}

# see1672_install_stub_pwsh: build the stub powershell.exe + world state dir.
see1672_install_stub_pwsh() {
    SEE1672_STUB_DIR="$SEE1672_BASE/stub-world"
    SEE1672_BIN="$SEE1672_BASE/bin"
    # Exported: the stub runs as a reaper CHILD and reads the world state dir
    # from its environment.
    export SEE1672_STUB_DIR
    mkdir -p "$SEE1672_STUB_DIR/alive" "$SEE1672_STUB_DIR/lease-flag" "$SEE1672_STUB_DIR/listen" "$SEE1672_BIN"
    cat > "$SEE1672_BIN/powershell.exe" <<'STUB'
#!/usr/bin/env bash
# SEE-1672 stub powershell.exe — hermetic fake-world twin. Serves only the
# commandlet shapes reap-stale-leases.sh emits; the world it answers from is
# $SEE1672_STUB_DIR (see _see1672_helpers.sh header).
cmd="${3:-}"
stub="${SEE1672_STUB_DIR:?SEE1672_STUB_DIR unset}"
if [[ "$cmd" == *"Stop-Process"* ]]; then
    if [[ "$cmd" =~ Stop-Process\ -Id\ ([0-9]+) ]]; then
        echo "$(date -u +%s) Stop-Process ${BASH_REMATCH[1]}" >> "$stub/kills.log"
    fi
    exit 0
fi
if [[ "$cmd" == *"Get-Process -Id "* ]]; then
    [[ "$cmd" =~ Get-Process\ -Id\ ([0-9]+) ]] || exit 0
    pid="${BASH_REMATCH[1]}"
    if [[ -f "$stub/alive/$pid" ]]; then
        echo "1 $(cat "$stub/alive/$pid")"
    else
        echo "0 "
    fi
    exit 0
fi
if [[ "$cmd" == *"Get-NetTCPConnection"* && "$cmd" =~ LocalPort\ ([0-9]+) ]]; then
    # SEE-1672 §SPEC-015 one-shot trigger: fires on the FIRST listen query —
    # strictly AFTER the reaper built its owner-index snapshot — so a test can
    # publish a lease mid-sweep. Opt-in via SEE1672_STUB_TRIGGER; inert when
    # unset.
    if [[ -n "${SEE1672_STUB_TRIGGER:-}" && -x "$SEE1672_STUB_TRIGGER" && ! -f "$stub/.trigger-fired" ]]; then
        : > "$stub/.trigger-fired"
        "$SEE1672_STUB_TRIGGER" "$stub"
    fi
    port="${BASH_REMATCH[1]}"
    if [[ -d "$stub/listen/$port" ]]; then
        for f in "$stub/listen/$port"/*; do
            [[ -e "$f" ]] || continue
            lpid="$(basename "$f")"
            # The lease-flag gate (cmdline --kol-mcp-lease / --kol-mcp-runtime)
            # is what makes a listener a godot-mcp editor at all; a plain
            # listener is invisible to the residue pass.
            [[ -f "$stub/lease-flag/$lpid" ]] && echo "$lpid"
        done
    fi
    exit 0
fi
# Everything else (CIM "Name like" sweeps for headless/GUI orphans,
# GlobalPort-less Get-NetTCPConnection listener maps) returns an empty world.
exit 0
STUB
    chmod +x "$SEE1672_BIN/powershell.exe"
    export PATH="$SEE1672_BIN:$PATH"
    : > "$SEE1672_STUB_DIR/kills.log"
}

# see1672_stub_editor <pid> <port>: stage a lease-flagged live editor listener.
see1672_stub_editor() {
    local pid="$1" port="$2"
    echo "godot" > "$SEE1672_STUB_DIR/alive/$pid"
    : > "$SEE1672_STUB_DIR/lease-flag/$pid"
    mkdir -p "$SEE1672_STUB_DIR/listen/$port"
    : > "$SEE1672_STUB_DIR/listen/$port/$pid"
}

# see1672_write_lease <worktree-dir> <port> <live|stale> <runtime_id> [editor_pid]
# live  → active lease whose liveness anchors (directory-form editor pidfile)
#         point at a stub-alive editor: the per-lease loop keeps it (this is
#         the "another runtime is being served right now" fixture).
# stale → active lease whose owner PIDs are all dead and grace expired: the
#         per-lease loop reaps/reports it. editor_pid unwritten (absent).
see1672_write_lease() {
    local wt="$1" port="$2" kind="$3" rtid="$4" edpid="${5:-}"
    local agent="${rtid%%-*}" label agent_pid
    label="$(echo "$agent" | tr '[:upper:]' '[:lower:]')"
    agent_pid=999999001   # guaranteed-dead stand-in for the configure shell
    mkdir -p "$wt/.godot"
    SEE1672_W="$wt" SEE1672_P="$port" SEE1672_R="$rtid" SEE1672_A="$agent" \
    SEE1672_PID="$agent_pid" SEE1672_KIND="$kind" SEE1672_ED="$edpid" \
    node -e '
        const fs = require("fs");
        const e = process.env;
        const live = e.SEE1672_KIND === "live";
        const doc = {
            schema_version: 2,
            runtime_id: e.SEE1672_R,
            task_id: "",
            port: Number(e.SEE1672_P),
            agent: e.SEE1672_A,
            label: e.SEE1672_A.toLowerCase(),
            state: "active",
            lease_id: "11111111-2222-4333-8444-555555555555",
            worktree: e.SEE1672_W,
            // An hour old: past the 120s fresh-lease grace, so the per-lease
            // verdict falls through to the PID evidence below.
            configured_at: new Date(Date.now() - 3600 * 1000).toISOString(),
            configured_by_pid: Number(e.SEE1672_PID),
            released_at: null,
            notes: "SEE-1672 fixture",
        };
        if (live && e.SEE1672_ED) doc.editor_pid = Number(e.SEE1672_ED);
        fs.writeFileSync(`${e.SEE1672_W}/.godot/mcp-lease.json`, JSON.stringify(doc, null, 2) + "\n");
        if (live && e.SEE1672_ED) {
            fs.mkdirSync(`${e.GODOT_MCP_HOME}/godot-editor`, { recursive: true });
            fs.writeFileSync(`${e.GODOT_MCP_HOME}/godot-editor/${e.SEE1672_R}.pid`, `${e.SEE1672_ED}\n`);
        }
    '
}

# see1672_run_reaper <outfile> [reaper args...]: run the reaper under test.
# SEE1672_REAPER_UNDER_TEST overrides the target (A/B baseline swap); default
# resolves to this suite tree's own repo checkout.
see1672_run_reaper() {
    local out="$1"; shift
    local reaper
    if [[ -n "${SEE1672_REAPER_UNDER_TEST:-}" ]]; then
        reaper="$SEE1672_REAPER_UNDER_TEST"
    else
        reaper="${SEE1672_HELPERS_DIR}/../../../reap-stale-leases.sh"
    fi
    timeout 120 bash "$reaper" "$@" >"$out" 2>&1
}

# see1672_kill_log: echo recorded Stop-Process targets (one pid per line).
see1672_kill_log() {
    [[ -f "$SEE1672_STUB_DIR/kills.log" ]] && awk '{print $3}' "$SEE1672_STUB_DIR/kills.log"
    return 0
}

# see1672_assert_no_kill <pid> <label> — ok/ko come from the sourcing harness.
see1672_assert_no_kill() {
    local pid="$1" label="$2"
    if see1672_kill_log | grep -qx "$pid"; then
        ko "$label: stub Stop-Process targeted pid=$pid (must stay alive)"
    else
        ok "$label: pid=$pid not killed"
    fi
}

# see1672_assert_no_audit <pid> <fail-msg> <ok-msg> — no audit record may name
# <pid>. Shared negative-polarity twin of the C4/A5 positive controls, which
# keep the inline if-form (presence asserts read clearer explicit). Messages
# are passed verbatim so every harness's ok/FAIL lines stay byte-identical to
# the pre-helper shape; ok/ko come from the sourcing harness.
see1672_assert_no_audit() {
    local pid="$1" failmsg="$2" okmsg="$3"
    if see1672_audit_grep '(r) => r.pid === '"$pid" | grep -q "MATCH"; then
        ko "$failmsg"
    else
        ok "$okmsg"
    fi
}

# see1672_audit_grep <node-expr> — evaluate a JS predicate over every audit
# record; prints "MATCH" if any record satisfies it. The audit file may not
# exist (nothing was ever killed/would-killed) — that yields no match.
see1672_audit_grep() {
    local predicate="$1"
    [[ -f "$SEE1672_GMHOME/reap-residue-audit.jsonl" ]] || return 1
    SEE1672_AUDIT="$SEE1672_GMHOME/reap-residue-audit.jsonl" \
    node -e '
        const fs = require("fs");
        const pred = process.argv[1];
        const fn = eval("(" + pred + ")");
        const lines = fs.readFileSync(process.env.SEE1672_AUDIT, "utf8").split("\n").filter(Boolean);
        for (const line of lines) {
            let rec;
            try { rec = JSON.parse(line); } catch { process.stdout.write("UNPARSEABLE\n"); process.exit(0); }
            if (fn(rec)) { process.stdout.write("MATCH\n"); process.exit(0); }
        }
    ' "$predicate"
}
