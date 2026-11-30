#!/usr/bin/env bash
# SEE-1672 caller-form regression (§SPEC-005): the residue pass must not kill
# a live editor whose lease sits under a root the caller did not narrow to —
# driven through BOTH real automatic callers:
#   Form 1: real configure-mcp-port.sh (KOL_CONFIGURE_SYNC_REAPER=1) passing
#           one --root per registry worktree (A, B).
#   Form 2: real evictStaleHolder (launch/proxy/spawn.mjs export) passing the
#           single holder worktree root (A).
#
# Each form stages a LIVE neighbor runtime (active lease + stub-alive flagged
# editor) under a root OUTSIDE the caller's last/only passed root, plus an
# unowned flagged listener control: the control MUST be reaped (proves the
# caller's reaper pass actually ran — no false green), the neighbor MUST NOT
# be. Every kill goes through the stub powershell.exe; nothing real is killed,
# no port is bound.
#
# Exit 0 = pass, 1 = fail.

set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../../../.." && pwd)"
LAUNCH="$REPO/launch"
# shellcheck source=see1672/_see1672_helpers.sh
source "$HERE/_see1672_helpers.sh"

PASS=0; FAIL=0
ok()  { PASS=$((PASS+1)); echo "ok   - $*"; }
bad() { FAIL=$((FAIL+1)); echo "FAIL - $*"; }
ko()  { bad "$*"; }

see1672_setup
trap 'rm -rf "$SEE1672_BASE"' EXIT
see1672_install_stub_pwsh

A="$SEE1672_WS_ROOT/callerA/workdir"
B="$SEE1672_WS_ROOT/callerB/workdir"
Z="$SEE1672_WS_ROOT/callerZ/workdir"
mkdir -p "$A" "$B" "$Z/.godot"
printf 'config_version=5\n\n[godot_mcp]\n\nbind_mode=1\n' > "$Z/project.godot"

# ------------------------------------------------------------ Form 1: configure
echo "===== Form 1: real configure-mcp-port.sh (sync reaper, registry roots A+B) ====="
FAKE_LAUNCH="$SEE1672_BASE/launch"
mkdir -p "$FAKE_LAUNCH"
for f in agent-ports.json agent-ports.lib.sh mcp-sidecar.lib.sh runtime.lib.sh mcp-marker-section.lib.sh port-arbiter.lib.sh port-registry.lib.sh; do
    ln -s "$LAUNCH/$f" "$FAKE_LAUNCH/$f"
done
cp "$LAUNCH/configure-mcp-port.sh" "$FAKE_LAUNCH/configure-mcp-port.sh"
chmod +x "$FAKE_LAUNCH/configure-mcp-port.sh"
cp "${SEE1672_REAPER_UNDER_TEST:-$LAUNCH/reap-stale-leases.sh}" "$FAKE_LAUNCH/reap-stale-leases.sh"
chmod +x "$FAKE_LAUNCH/reap-stale-leases.sh"

V=864301   # live neighbor editor, protected by the lease under A
W1=864302  # unowned flagged control — must be reaped to prove the pass ran
see1672_write_lease "$A" 6571 live "Bachi-aaa00071" "$V"
see1672_stub_editor "$V" 6571
see1672_stub_editor "$W1" 6572

node -e '
    const fs = require("fs");
    // ridA inserted first → configure emits --root A --root B in this order;
    // the pre-SEE-1672 scalar parser kept only B.
    fs.writeFileSync(process.env.SEE1672_BASE + "/registry.json", JSON.stringify({
        entries: {
            "ridA": { worktree: process.env.SEE1672_WS_ROOT + "/callerA/workdir" },
            "ridB": { worktree: process.env.SEE1672_WS_ROOT + "/callerB/workdir" },
        },
    }, null, 2) + "\n");
'
cp "$SEE1672_BASE/registry.json" "$SEE1672_GMHOME/godot-port-registry.json"

( cd "$Z" && KOL_CONFIGURE_SYNC_REAPER=1 \
    bash "$FAKE_LAUNCH/configure-mcp-port.sh" --port 6570 --project-godot "$Z/project.godot" \
    >"$SEE1672_BASE/f1.out" 2>"$SEE1672_BASE/f1.err" )
F1_RC=$?
(( F1_RC == 0 )) && ok "F1: configure rc=0" || ko "F1: configure rc=$F1_RC"
if grep -q '"state": "active"' "$Z/.godot/mcp-lease.json" 2>/dev/null; then
    ok "F1: configure wrote its own lease (reached the post-reaper path)"
else
    ko "F1: configure did not write its lease"
fi
if grep -q "REAPER_SYNC_BEGIN" "$SEE1672_BASE/f1.err" && grep -q "REAPER_SYNC_END" "$SEE1672_BASE/f1.err"; then
    ok "F1: sync reaper invoked (stage markers present)"
else
    ko "F1: sync reaper never invoked (stage markers missing)"
fi
see1672_kill_log | grep -qx "$W1" \
    && ok "F1: control W1 reaped — the caller's reaper pass demonstrably ran" \
    || ko "F1: control W1 NOT reaped — reaper pass did not execute; sparing of V proves nothing"
see1672_assert_no_kill "$V" "F1"
if see1672_audit_grep '(r) => r.pid === '"$V" | grep -q "MATCH"; then
    ko "F1: audit recorded an action for the spared pid=$V"
else
    ok "F1: no audit record for the spared pid=$V"
fi

# ------------------------------------------------------------ Form 2: evict
echo "===== Form 2: real evictStaleHolder (spawn.mjs export, holder root A) ====="
U=864303   # live neighbor editor, protected by the lease under B (≠ holder root)
W2=864304  # unowned flagged control
see1672_write_lease "$B" 6573 live "Archi-bbb00073" "$U"
see1672_stub_editor "$U" 6573
see1672_stub_editor "$W2" 6574

STOP_LOG="$SEE1672_BASE/stop.invocations"
cat > "$SEE1672_BASE/stub-stop.sh" <<EOF
#!/usr/bin/env bash
echo "stop \$*" >> "$STOP_LOG"
exit 0
EOF
chmod +x "$SEE1672_BASE/stub-stop.sh"

SEE1672_SPAWN_MJS="$LAUNCH/proxy/spawn.mjs" \
SEE1672_HOLDER_WT="$A" \
GODOT_PORT=6570 \
GODOT_MCP_STOP_SH="$SEE1672_BASE/stub-stop.sh" \
GODOT_MCP_REAP_SH="${SEE1672_REAPER_UNDER_TEST:-$LAUNCH/reap-stale-leases.sh}" \
KOL_STAGE_LOG=on \
node -e '
    const { pathToFileURL } = require("url");
    import(pathToFileURL(process.env.SEE1672_SPAWN_MJS).href)
        .then(async (m) => { await m.evictStaleHolder(process.env.SEE1672_HOLDER_WT); })
        .then(() => process.exit(0))
        .catch((err) => { process.stderr.write("EVICT-ERROR " + (err && err.stack || err) + "\n"); process.exit(1); });
' 2>"$SEE1672_BASE/f2.err"
F2_RC=$?
(( F2_RC == 0 )) && ok "F2: evictStaleHolder completed rc=0" || ko "F2: evictStaleHolder rc=$F2_RC: $(tail -3 "$SEE1672_BASE/f2.err")"
if grep -q "EVICT_REAP_SH" "$SEE1672_BASE/f2.err"; then
    ok "F2: evict invoked the reaper (EVICT_REAP_SH stage marker)"
else
    ko "F2: reaper stage marker missing — evict never reached the reap step"
fi
if [[ -s "$STOP_LOG" ]]; then
    ok "F2: stop helper invoked (eviction chain entered)"
else
    ko "F2: stop helper never invoked"
fi
see1672_kill_log | grep -qx "$W2" \
    && ok "F2: control W2 reaped — the evict reaper pass demonstrably ran" \
    || ko "F2: control W2 NOT reaped — reaper pass did not execute; sparing of U proves nothing"
see1672_assert_no_kill "$U" "F2"
if see1672_audit_grep '(r) => r.pid === '"$U" | grep -q "MATCH"; then
    ko "F2: audit recorded an action for the spared pid=$U"
else
    ok "F2: no audit record for the spared pid=$U"
fi

echo
echo "===== summary: pass=$PASS fail=$FAIL ====="
if (( FAIL > 0 )); then
    for out in "$SEE1672_BASE"/f1.out "$SEE1672_BASE"/f1.err "$SEE1672_BASE"/f2.err; do
        echo "--- $out ---"; tail -20 "$out" 2>/dev/null
    done
    exit 1
fi
exit 0
