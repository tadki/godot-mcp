#!/usr/bin/env bash
# SEE-1672 residue-pass audit regression (§SPEC-004).
#
# Contract 3: every residue kill (LIVE) and would-kill (--dry-run) must leave
# one parseable JSONL record under $GODOT_MCP_HOME carrying pid, port, the
# verdict basis, the owner-scan root set and a timestamp — stdout alone is not
# a record (both automatic callers discard it). A port spared because an
# active lease (anywhere in the owner index) claims it must leave NO kill
# record.
#
# Exit 0 = pass, 1 = fail.

set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=see1672/_see1672_helpers.sh
source "$HERE/_see1672_helpers.sh"

PASS=0; FAIL=0
ok()  { PASS=$((PASS+1)); echo "ok   - $*"; }
bad() { FAIL=$((FAIL+1)); echo "FAIL - $*"; }
ko()  { bad "$*"; }

see1672_setup
trap 'rm -rf "$SEE1672_BASE"' EXIT
see1672_install_stub_pwsh

AUDIT="$SEE1672_GMHOME/reap-residue-audit.jsonl"

# ------------------------------------------------------------- A1: LIVE kill
echo "===== A1: LIVE residue kill lands in the audit file ====="
A="$SEE1672_WS_ROOT/slotA/workdir"
B="$SEE1672_WS_ROOT/slotB/workdir"
mkdir -p "$A" "$B"
X=864201
see1672_stub_editor "$X" 6556   # flagged listener, NO lease anywhere claims 6556

see1672_run_reaper "$SEE1672_BASE/a1.out" --root "$A"
see1672_kill_log | grep -qx "$X" \
    && ok "A1: residue pass killed the unowned editor (positive control)" \
    || bad "A1: residue pass did not kill the unowned editor"

if [[ -f "$AUDIT" ]]; then
    ok "A1: audit file exists at \$GODOT_MCP_HOME/reap-residue-audit.jsonl"
else
    ko "A1: audit file missing after a LIVE residue kill"
fi

# Field contract, checked on the record for X specifically. Node does both the
# JSON.parse (parseability of EVERY line) and the field assertions.
AUDIT="$AUDIT" EXPECT_PID="$X" EXPECT_PORT=6556 EXPECT_ROOT_A="$A" \
EXPECT_ROOT_DEFAULT="$SEE1672_WS_ROOT" \
node -e '
    const fs = require("fs");
    const lines = fs.readFileSync(process.env.AUDIT, "utf8").split("\n").filter(Boolean);
    let parseFail = 0, hit = null;
    for (const line of lines) {
        try {
            const r = JSON.parse(line);
            if (r.pid === Number(process.env.EXPECT_PID) && r.port === Number(process.env.EXPECT_PORT)) hit = r;
        } catch { parseFail++; }
    }
    const fail = (m) => { process.stderr.write("A1-FAIL " + m + "\n"); process.exit(1); };
    if (parseFail) fail(parseFail + " unparseable audit line(s)");
    if (!hit) fail("no audit record for pid " + process.env.EXPECT_PID);
    if (hit.action !== "kill") fail("action=" + hit.action + " want kill");
    if (hit.section !== "residue") fail("section=" + hit.section + " want residue");
    if (hit.reason !== "residue_no_active_lease") fail("reason missing/wrong: " + hit.reason);
    if (hit.dry_run !== false) fail("dry_run=" + hit.dry_run + " want false on LIVE");
    if (!(Number.isFinite(Date.parse(hit.ts)))) fail("ts not ISO-parseable: " + hit.ts);
    const roots = hit.owner_scan_roots || [];
    if (!roots.includes(process.env.EXPECT_ROOT_A)) fail("owner_scan_roots missing passed --root");
    if (!roots.includes(process.env.EXPECT_ROOT_DEFAULT)) fail("owner_scan_roots missing default full root");
    if (roots.length !== 2) fail("owner_scan_roots=" + JSON.stringify(roots) + " want exactly [default, A]");
    process.exit(0);
'
rc=$?
(( rc == 0 )) && ok "A1: audit record fields (pid/port/action/reason/roots/ts) all correct" \
              || ko "A1: audit record field contract violated (see A1-FAIL lines above)"

# --------------------------------------------------- A2: dry-run would-kill
echo "===== A2: dry-run would-kill lands in the audit file ====="
Y=864202
see1672_stub_editor "$Y" 6557
see1672_run_reaper "$SEE1672_BASE/a2.out" --root "$A" --dry-run
see1672_kill_log | grep -qx "$Y" \
    && ko "A2: dry-run recorded a real Stop-Process" \
    || ok "A2: dry-run performed no real kill"

AUDIT="$AUDIT" EXPECT_PID="$Y" EXPECT_PORT=6557 EXPECT_ROOT_A="$A" \
EXPECT_ROOT_DEFAULT="$SEE1672_WS_ROOT" \
node -e '
    const fs = require("fs");
    const lines = fs.readFileSync(process.env.AUDIT, "utf8").split("\n").filter(Boolean);
    let hit = null;
    for (const line of lines) {
        const r = JSON.parse(line);
        if (r.pid === Number(process.env.EXPECT_PID) && r.port === Number(process.env.EXPECT_PORT)) hit = r;
    }
    const fail = (m) => { process.stderr.write("A2-FAIL " + m + "\n"); process.exit(1); };
    if (!hit) fail("no audit record for pid " + process.env.EXPECT_PID);
    if (hit.action !== "would-kill") fail("action=" + hit.action + " want would-kill");
    if (hit.dry_run !== true) fail("dry_run=" + hit.dry_run + " want true");
    if (!(Number.isFinite(Date.parse(hit.ts)))) fail("ts not ISO-parseable");
    const roots = hit.owner_scan_roots || [];
    if (!roots.includes(process.env.EXPECT_ROOT_A) || !roots.includes(process.env.EXPECT_ROOT_DEFAULT))
        fail("owner_scan_roots incomplete: " + JSON.stringify(roots));
    process.exit(0);
'
rc=$?
(( rc == 0 )) && ok "A2: would-kill record fields correct (action/dry_run/roots/ts)" \
              || ko "A2: would-kill record contract violated (see A2-FAIL lines above)"

# ------------------------------------------------------- A3: spared ≠ killed
echo "===== A3: an owner-claimed port leaves NO kill record ====="
Z=864203
see1672_write_lease "$B" 6558 live "Bachi-aaa00009" "$Z"
see1672_stub_editor "$Z" 6558
see1672_run_reaper "$SEE1672_BASE/a3.out" --root "$A"   # B outside the scan scope
see1672_assert_no_kill "$Z" "A3"
if see1672_audit_grep '(r) => r.pid === '"$Z" | grep -q "MATCH"; then
    ko "A3: audit file recorded an action for the spared pid=$Z"
else
    ok "A3: no audit record for the spared pid=$Z"
fi

# --------------------------------------- A4 (§SPEC-016): no candidates, no disk
echo "===== A4: dry-run with no candidates leaves a nonexistent GODOT_MCP_HOME nonexistent ====="
# Reset to an empty world and a nonexistent GODOT_MCP_HOME: whatever earlier
# cases created must not leak into this verdict.
rm -rf "$SEE1672_STUB_DIR/alive" "$SEE1672_STUB_DIR/lease-flag" "$SEE1672_STUB_DIR/listen"
mkdir -p "$SEE1672_STUB_DIR/alive" "$SEE1672_STUB_DIR/lease-flag" "$SEE1672_STUB_DIR/listen"
rm -rf "$SEE1672_GMHOME"
see1672_run_reaper "$SEE1672_BASE/a4.out" --root "$A" --dry-run
if [[ ! -e "$SEE1672_GMHOME" ]]; then
    ok "A4: GODOT_MCP_HOME still absent after a candidate-free dry-run"
else
    ko "A4: dry-run created $SEE1672_GMHOME without any candidate (unconditional mkdir?)"
fi

# ------------------------------- A5 (§SPEC-016 positive control): audit writes
echo "===== A5: LIVE kill in a nonexistent-GODOT_MCP_HOME sandbox still lands the audit record ====="
W=864204
see1672_stub_editor "$W" 6556
see1672_run_reaper "$SEE1672_BASE/a5.out" --root "$A"
see1672_kill_log | grep -qx "$W" \
    && ok "A5: residue pass killed the unowned editor" \
    || bad "A5: residue pass did not kill the unowned editor"
if [[ -d "$SEE1672_GMHOME" && -f "$SEE1672_GMHOME/reap-residue-audit.jsonl" ]]; then
    ok "A5: audit write created GODOT_MCP_HOME and the audit file"
else
    ko "A5: audit file missing after a LIVE kill (lazy mkdir broke the audit path?)"
fi
if see1672_audit_grep '(r) => r.pid === '"$W" | grep -q "MATCH"; then
    ok "A5: audit record present for pid=$W"
else
    bad "A5: audit record missing for pid=$W"
fi

echo
echo "===== summary: pass=$PASS fail=$FAIL ====="
if (( FAIL > 0 )); then
    for out in "$SEE1672_BASE"/a*.out; do
        echo "--- $out ---"; cat "$out"
    done
    [[ -f "$AUDIT" ]] && { echo "--- audit ---"; cat "$AUDIT"; }
    exit 1
fi
exit 0
