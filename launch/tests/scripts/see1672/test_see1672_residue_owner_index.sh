#!/usr/bin/env bash
# SEE-1672 owner-index regression for reap-stale-leases.sh's residue pass.
#
# Root cause (fingerprint 80827dd41523, second owner-view incident on this
# kill path): --root was a scalar (last occurrence won) and the residue pass
# judged "is this port owned" ONLY under that one root. A live editor serving
# a worktree whose lease sat under a different root looked unowned and was
# killed; both automatic callers (configure N roots, evict single root) run
# LIVE and drop stdout, so the kill left no trace.
#
# Cases (§SPEC-001/002/003), all in the stub-powershell fake world:
#   C1 single-root narrowing: --root A, live lease in B (under the default
#      full root) claims port P with editor X listening → X must survive in
#      LIVE and in --dry-run, and no audit record may name X.
#   C2 multi-root order independence: --root A --root B and the reverse, live
#      leases in both → neither editor killed.
#   C3 scan scope still converges: --root A --root B --dry-run reports STALE
#      for stale leases under A and B but not C (outside the passed roots);
#      single --root A does not scan B (existing single-root behavior kept).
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

# Port/pid fixtures: real numbers inside the tracked range, but no socket is
# ever bound — listeners exist only in the stub world.
P1=6553; P2=6554
X1=864101; X2=864102

# ---------------------------------------------------------------- C1
echo "===== C1: single --root A must not kill the editor leased under B ====="
A1="$SEE1672_WS_ROOT/slotA1/workdir"
B1="$SEE1672_WS_ROOT/slotB1/workdir"
mkdir -p "$A1" "$B1"
# B is a LIVE neighbor runtime: active lease claiming P1, editor pidfile → X1.
see1672_write_lease "$B1" "$P1" live "Bachi-aaa00001" "$X1"
see1672_stub_editor "$X1" "$P1"

see1672_run_reaper "$SEE1672_BASE/c1-live.out" --root "$A1"
see1672_assert_no_kill "$X1" "C1 LIVE"
see1672_assert_no_audit "$X1" \
    "C1 LIVE: audit file recorded a kill/would-kill for pid=$X1" \
    "C1 LIVE: no audit record for pid=$X1"

see1672_run_reaper "$SEE1672_BASE/c1-dry.out" --root "$A1" --dry-run
see1672_assert_no_kill "$X1" "C1 dry-run"
see1672_assert_no_audit "$X1" \
    "C1 dry-run: audit file recorded a would-kill for pid=$X1" \
    "C1 dry-run: no audit record for pid=$X1"

# ---------------------------------------------------------------- C2
echo "===== C2: --root A --root B covers both roots, either order ====="
A2="$SEE1672_WS_ROOT/slotA2/workdir"
B2="$SEE1672_WS_ROOT/slotB2/workdir"
mkdir -p "$A2" "$B2"
see1672_write_lease "$A2" "$P1" live "Bachi-aaa00002" "$X1"
see1672_stub_editor "$X1" "$P1"
see1672_write_lease "$B2" "$P2" live "Archi-bbb00002" "$X2"
see1672_stub_editor "$X2" "$P2"

see1672_run_reaper "$SEE1672_BASE/c2-ab.out" --root "$A2" --root "$B2"
see1672_assert_no_kill "$X1" "C2 A-then-B"
see1672_assert_no_kill "$X2" "C2 A-then-B"

see1672_run_reaper "$SEE1672_BASE/c2-ba.out" --root "$B2" --root "$A2"
see1672_assert_no_kill "$X1" "C2 B-then-A"
see1672_assert_no_kill "$X2" "C2 B-then-A"

# ---------------------------------------------------------------- C3
echo "===== C3: scan scope converges to the passed roots (dry-run) ====="
A3="$SEE1672_WS_ROOT/slotA3/workdir"
B3="$SEE1672_WS_ROOT/slotB3/workdir"
C3="$SEE1672_WS_ROOT/slotC3/workdir"
mkdir -p "$A3" "$B3" "$C3"
see1672_write_lease "$A3" 6559 stale "Bachi-aaa00003"
see1672_write_lease "$B3" 6560 stale "Archi-bbb00003"
see1672_write_lease "$C3" 6561 stale "Revy-ccc00003"

see1672_run_reaper "$SEE1672_BASE/c3-multi.out" --root "$A3" --root "$B3" --dry-run
if grep -F "$A3/.godot/mcp-lease.json" "$SEE1672_BASE/c3-multi.out" | grep -q "STALE"; then
    ok "C3 multi-root: stale lease under A reported"
else
    bad "C3 multi-root: stale lease under A NOT reported (last-one-wins regression?)"
fi
if grep -F "$B3/.godot/mcp-lease.json" "$SEE1672_BASE/c3-multi.out" | grep -q "STALE"; then
    ok "C3 multi-root: stale lease under B reported"
else
    bad "C3 multi-root: stale lease under B NOT reported"
fi
if grep -F "$C3/.godot/mcp-lease.json" "$SEE1672_BASE/c3-multi.out" | grep -q "STALE"; then
    bad "C3 multi-root: lease under unpassed C was scanned (scope widened)"
else
    ok "C3 multi-root: unpassed C not scanned"
fi

see1672_run_reaper "$SEE1672_BASE/c3-single.out" --root "$A3" --dry-run
if grep -F "$A3/.godot/mcp-lease.json" "$SEE1672_BASE/c3-single.out" | grep -q "STALE"; then
    ok "C3 single-root: stale lease under A reported (unchanged behavior)"
else
    bad "C3 single-root: stale lease under A NOT reported"
fi
if grep -F "$B3/.godot/mcp-lease.json" "$SEE1672_BASE/c3-single.out" | grep -q "STALE"; then
    bad "C3 single-root: B was scanned on a single --root A (existing behavior changed)"
else
    ok "C3 single-root: B not scanned (existing single-root behavior kept)"
fi

# §SPEC-009 kill matrix (Harti hardener): multi-root convergence must also hold
# through the --root=<path> parser branch. A scalar regression confined to that
# branch (ROOTS+= → ROOTS=) keeps only the LAST --root= root and A3's stale
# lease goes unreported. The A3/B3 leases are still on disk — every earlier C3
# pass was --dry-run, which reports without releasing.
see1672_run_reaper "$SEE1672_BASE/c3-eqform.out" "--root=$A3" "--root=$B3" --dry-run
if grep -F "$A3/.godot/mcp-lease.json" "$SEE1672_BASE/c3-eqform.out" | grep -q "STALE"; then
    ok "C3 eq-form: stale lease under A reported (--root= accumulates)"
else
    bad "C3 eq-form: stale lease under A NOT reported (--root= branch regressed to scalar?)"
fi
if grep -F "$B3/.godot/mcp-lease.json" "$SEE1672_BASE/c3-eqform.out" | grep -q "STALE"; then
    ok "C3 eq-form: stale lease under B reported"
else
    bad "C3 eq-form: stale lease under B NOT reported"
fi

# ---------------------------------------------------------------- C4 (bonus
# guard, same contract): a residue listener WITHOUT the lease flag is never a
# residue target, and an owner-claimed port is skipped even when the lease
# sits outside the scan scope — already covered by C1; here we assert the
# positive control: with NO lease anywhere, the residue pass DOES fire.
echo "===== C4: positive control — unowned flagged listener is reaped ====="
A4="$SEE1672_WS_ROOT/slotA4/workdir"
B4="$SEE1672_WS_ROOT/slotB4/workdir"
mkdir -p "$A4" "$B4"
X4=864104
see1672_stub_editor "$X4" 6555
see1672_run_reaper "$SEE1672_BASE/c4.out" --root "$A4"
see1672_kill_log | grep -qx "$X4" \
    && ok "C4: unowned flagged listener killed (residue pass still fires)" \
    || bad "C4: residue pass did not fire on a genuinely unowned port"
if see1672_audit_grep '(r) => r.pid === '"$X4" | grep -q "MATCH"; then
    ok "C4: kill recorded in the audit file"
else
    bad "C4: kill missing from the audit file"
fi

# ---------------------------------------------------------------- C5
# §SPEC-015 decision-time freshness: a lease published MID-SWEEP (after the
# owner-index snapshot was built) must still protect its editor. The stub's
# one-shot trigger fires on the FIRST listen query — strictly after the
# snapshot — writing a live lease into passed root B5 and staging editor X5 on
# port P5. Tri-state oracle: red on 14f8545 (snapshot-only verdict killed X5),
# green on d104f20 (per-port re-find saw the lease in time) and on the fixed
# code (fresh re-check before the kill). This is why the case asserts only the
# kill/audit absence — not the "spared" log line, whose wording is fix-specific.
echo "===== C5: lease published mid-sweep still protects its editor ====="
A5="$SEE1672_WS_ROOT/slotA5/workdir"
B5="$SEE1672_WS_ROOT/slotB5/workdir"
mkdir -p "$A5" "$B5"
# Port must be unclaimed by every EARLIER fixture in this script — C1/C2's
# leases already claim 6553/6554 under the default root, and the C5 snapshot
# (built at section start, covering the default root) would skip a claimed
# port before the trigger ever fired, making the case green everywhere.
P5=6575
X5=864105
cat > "$SEE1672_BASE/c5-trigger.sh" <<EOF
#!/usr/bin/env bash
stub="\$1"
mkdir -p "\$stub/alive" "\$stub/lease-flag" "\$stub/listen/$P5"
echo "godot" > "\$stub/alive/$X5"
: > "\$stub/lease-flag/$X5"
: > "\$stub/listen/$P5/$X5"
mkdir -p "$B5/.godot"
printf '{"schema_version":2,"runtime_id":"Revy-eee00005","task_id":"","port":$P5,"agent":"Revy","label":"revy","state":"active","lease_id":"22222222-3333-4444-8555-666666666666","worktree":"$B5","configured_at":"2026-01-01T00:00:00.000Z","configured_by_pid":999999001,"released_at":null,"notes":"SEE-1672 C5 mid-sweep publish"}\n' > "$B5/.godot/mcp-lease.json"
EOF
chmod +x "$SEE1672_BASE/c5-trigger.sh"
export SEE1672_STUB_TRIGGER="$SEE1672_BASE/c5-trigger.sh"

see1672_run_reaper "$SEE1672_BASE/c5-live.out" --root "$A5" --root "$B5"
if [[ -f "$SEE1672_STUB_DIR/.trigger-fired" && -f "$B5/.godot/mcp-lease.json" ]]; then
    ok "C5 LIVE: trigger fired mid-sweep, lease published into passed root B5"
else
    ko "C5 LIVE: trigger did not fire or lease missing — case proves nothing"
fi
see1672_assert_no_kill "$X5" "C5 LIVE"
see1672_assert_no_audit "$X5" \
    "C5 LIVE: audit recorded a kill/would-kill for the mid-sweep-protected pid=$X5" \
    "C5 LIVE: no audit record for pid=$X5"

# Same window, dry-run: re-arm the trigger and retract the lease so the
# snapshot is again empty when the sweep starts.
rm -f "$SEE1672_STUB_DIR/.trigger-fired" "$B5/.godot/mcp-lease.json"
see1672_run_reaper "$SEE1672_BASE/c5-dry.out" --root "$A5" --root "$B5" --dry-run
see1672_assert_no_kill "$X5" "C5 dry-run"
see1672_assert_no_audit "$X5" \
    "C5 dry-run: audit recorded an action for pid=$X5" \
    "C5 dry-run: no audit record for pid=$X5"
unset SEE1672_STUB_TRIGGER

echo
echo "===== summary: pass=$PASS fail=$FAIL ====="
if (( FAIL > 0 )); then
    for out in "$SEE1672_BASE"/c*.out; do
        echo "--- $out ---"; cat "$out"
    done
    exit 1
fi
exit 0
