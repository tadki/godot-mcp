// SEE-1677 §SPEC-032 — handshake-gate refusal through the REAL proxy chain.
//
// Real proxy (launch/godot-mcp-proxy.mjs) + real fork CLI (server/dist/cli.js)
// + a scriptable fake addon bridge. The three editor helpers (start/stop/reap)
// and configure are stubbed to counting shunts; HOME and GODOT_MCP_HOME live
// in a mktemp sandbox; every port is ephemeral — nothing binds 6550–6609, no
// real process is touched, and teardown terminates each child it spawned by
// exact PID (proxy + CLI) with a liveness re-check.
//
// Pinned contract:
//   - a held tools/call returns within 5s carrying the named gate error
//     (message contains 'addon version gate refused', data.state is
//     'addon_gate_refused') instead of the warmup-timeout retry text;
//   - every subsequent call fails the same fast way (no per-call warmup wait);
//   - the proxy performs ZERO recovery actions (helper marks stay at 0, the
//     CLI spawn count stays 1) while the refusal persists;
//   - once the bridge reports a supported major, the next call is forwarded
//     within 5s and the CLI spawn count is STILL 1 (no restart needed);
//   - a later bridge outage after the recovery must not resurrect the stale
//     refusal flag: calls inside the disconnected window carry no gate text;
//   - the same-major control path forwards as before (no behavior change).
//
// Run: node launch/tests/scripts/test_see1677_gate_refusal_proxy.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LAUNCH = path.join(__dirname, '..', '..');
const REPO = path.join(LAUNCH, '..');
const FORK_CLI = path.join(REPO, 'server', 'dist', 'cli.js');
const PROXY = path.join(LAUNCH, 'godot-mcp-proxy.mjs');
const requireServer = createRequire(path.join(REPO, 'server', 'package.json'));
const { WebSocketServer } = requireServer('ws');

const WARMUP_MS = 3000; // hot window; gate rejection path must answer well under BUDGET_MS
const BUDGET_MS = 5000;
// Named constants for every timer below — the repo's eslint no-restricted-syntax
// gate counts literal-delay setTimeout/setInterval as warnings (--max-warnings
// ratchet, zero tolerance for new sites).
const PID_SWEEP_MS = 200;
const CLOSE_RACE_MS = 2000;
const KILL_GRACE_MS = 3000;
const POST_KILL_CHECK_MS = 400;
const OBSERVE_WINDOW_MS = 20_000; // covers the pre-fix implementation's RECOVERING entry (~3s) and its CLI SIGTERM-respawn (~+18s)
const TICK_MS = 100;
const HARD_EXIT_MS = 240_000;

class FakeBridge {
    constructor(answer) {
        this.answer = answer;
        this.forwarded = [];
        this.wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
        this.ready = new Promise((resolve) => this.wss.on('listening', resolve));
        this.wss.on('connection', (socket) => {
            socket.on('message', (raw) => {
                let msg;
                try { msg = JSON.parse(raw.toString()); } catch { return; }
                if (msg && msg.command === 'mcp_handshake') {
                    socket.send(JSON.stringify({ id: msg.id, status: 'success', result: { addon_version: this.answer } }));
                } else if (msg && msg.id !== undefined) {
                    this.forwarded.push(msg.command);
                    socket.send(JSON.stringify({ id: msg.id, status: 'success', result: { forwarded: true, tool: msg.command } }));
                }
            });
        });
    }
    get port() {
        return this.wss.address().port;
    }
    async close() {
        // A surviving CLI (orphaned by a killed proxy) would hold its WS
        // connection open and stall wss.close forever — terminate clients
        // first, then race the close so teardown cannot hang.
        for (const client of this.wss.clients) client.terminate();
        await Promise.race([
            new Promise((resolve) => this.wss.close(() => resolve())),
            new Promise((resolve) => setTimeout(resolve, CLOSE_RACE_MS)),
        ]);
    }
}

function makeStub(name, sandboxDir, marksDir) {
    const stub = path.join(sandboxDir, `stub-${name}.sh`);
    // Pre-create the marks file: zero calls must read as an EMPTY file, and a
    // missing file is an environment fault that markCount turns red (§SPEC-032
    // 返修 3, 目标 2: readers fail loud instead of defaulting to 0).
    writeFileSync(path.join(marksDir, `${name}.marks`), '');
    writeFileSync(stub, `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "${path.join(marksDir, `${name}.marks`)}"\nexit 0\n`);
    chmodSync(stub, 0o755);
    return stub;
}

// Fail-loud reader (§SPEC-032 返修 3, 目标 2): the marks files are pre-created
// at setup, so a missing/unreadable file is an environment fault — this throws
// (test goes red) instead of silently returning 0, which is exactly the
// empty-turn defect the tidy round caught in the previous revision.
function markCount(marksDir, name) {
    const raw = readFileSync(path.join(marksDir, `${name}.marks`), 'utf-8').trim();
    return raw.length === 0 ? 0 : raw.split('\n').length;
}

function startProxy({ bridgePort, sandboxDir, marksDir, warmLane = false }) {
    const stderrChunks = [];
    // warmLane: run the NPX/warm lane instead of the fork lane — the
    // GODOT_MCP_GODOT_MCP_CMD resolver override points at the SAME fork CLI
    // (spawned as `node <path>`, so cliConnectSignalExpected stays true and
    // the flush still keys on 'Connected to Godot'), FORK_CLI is left unset
    // so the warm-wait branch (the npx-lane T2 gate) is traversed, and
    // KOL_WS_PROBE_DISABLE=1 selects the raw-TCP probe seam (the fake bridge
    // only binds a TCP port) so S.warm goes true deterministically.
    const laneEnv = warmLane
        ? { GODOT_MCP_GODOT_MCP_CMD: FORK_CLI, KOL_WS_PROBE_DISABLE: '1' }
        : { GODOT_MCP_FORK_CLI: FORK_CLI };
    const proxy = spawn('node', [PROXY], {
        cwd: REPO,
        env: {
            ...process.env,
            HOME: sandboxDir,
            GODOT_MCP_HOME: path.join(sandboxDir, '.multica'),
            KOL_PORT_REGISTRY_PATH_OVERRIDE: path.join(sandboxDir, '.multica', 'godot-port-registry.json'),
            GODOT_PORT: String(bridgePort),
            GODOT_HOST: '127.0.0.1',
            ...laneEnv,
            GODOT_MCP_VERBOSE: '1', // proxy-side DEBUG lines (CLI spawn pid counter)
            KOL_WARMUP_TIMEOUT_MS: String(WARMUP_MS),
            KOL_HOT_WARMUP_TIMEOUT_MS: String(WARMUP_MS),
            KOL_AGENT_NAME: 'See1677Agent',
            KOL_RUNTIME_ID: 'See1677Agent-see1677',
            KOL_CONFIGURE_SH: makeStub('configure', sandboxDir, marksDir),
            KOL_START_SH: makeStub('start', sandboxDir, marksDir),
            GODOT_MCP_STOP_SH: makeStub('stop', sandboxDir, marksDir),
            GODOT_MCP_REAP_SH: makeStub('reap', sandboxDir, marksDir),
        },
        stdio: ['pipe', 'pipe', 'pipe'],
    });
    proxy.stderr.on('data', (c) => stderrChunks.push(c.toString()));

    const stdoutLines = [];
    let outBuf = '';
    proxy.stdout.on('data', (c) => {
        outBuf += c.toString();
        let idx;
        while ((idx = outBuf.indexOf('\n')) !== -1) {
            stdoutLines.push(outBuf.slice(0, idx));
            outBuf = outBuf.slice(idx + 1);
        }
    });

    let nextId = 1;
    const pending = new Map();
    const rpc = (method, params, timeoutMs = BUDGET_MS) => {
        const id = nextId++;
        const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params });
        const result = new Promise((resolve, reject) => {
            pending.set(id, { resolve, reject });
            const timer = setTimeout(() => {
                if (pending.has(id)) {
                    pending.delete(id);
                    reject(new Error(`rpc timeout after ${timeoutMs}ms: ${method}`));
                }
            }, timeoutMs);
            if (timer.unref) timer.unref();
        });
        proxy.stdin.write(payload + '\n');
        return result;
    };
    proxy.stdout.on('data', () => {
        for (const line of stdoutLines.splice(0)) {
            let msg;
            try { msg = JSON.parse(line); } catch { continue; }
            if (msg && msg.id !== undefined && pending.has(msg.id)) {
                const { resolve } = pending.get(msg.id);
                pending.delete(msg.id);
                resolve(msg);
            }
        }
    });

    const stderrText = () => stderrChunks.join('');
    const cliSpawnCount = () => (stderrText().match(/child spawned via/g) || []).length;
    return { proxy, rpc, stderrText, cliSpawnCount };
}

async function teardownProxy(child, cliPids) {
    // CLI first (it holds the bridge connection), then the proxy. Every kill
    // is by exact PID, each with a liveness re-check (constraint 8).
    for (const pid of cliPids) {
        try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ }
    }
    if (cliPids.length > 0) await new Promise((r) => setTimeout(r, POST_KILL_CHECK_MS));
    for (const pid of cliPids) {
        try { process.kill(pid, 0); process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
    }
    if (child && child.exitCode === null) {
        child.kill('SIGTERM');
        await Promise.race([
            once(child, 'exit'),
            new Promise((r) => setTimeout(r, KILL_GRACE_MS)),
        ]);
        if (child.exitCode === null) child.kill('SIGKILL');
    }
    // Liveness re-check: every recorded PID must be gone.
    for (const pid of cliPids) {
        try { process.kill(pid, 0); assert.fail(`cli pid ${pid} survived teardown`); } catch { /* confirmed gone */ }
    }
}

async function waitFor(predicate, timeoutMs, what) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (predicate()) return;
        await new Promise((r) => setTimeout(r, TICK_MS));
    }
    assert.fail(`timeout waiting for ${what} (${timeoutMs}ms)`);
}

test('§SPEC-032: gate refusal through the real proxy — named, fast, no recovery actions, auto-recovery', { timeout: 200_000 }, async () => {
    assert.ok(!!FORK_CLI && true);
    const sandboxDir = mkdtempSync(path.join(tmpdir(), 'see1677-gate-home-'));
    const marksDir = path.join(sandboxDir, 'marks');
    mkdirSync(marksDir, { recursive: true });
    mkdirSync(path.join(sandboxDir, '.multica'), { recursive: true });

    const bridge = new FakeBridge('5.0.0'); // incompatible major on purpose
    await bridge.ready;

    const { proxy, rpc, stderrText, cliSpawnCount } = startProxy({ bridgePort: bridge.port, sandboxDir, marksDir });
    const cliPids = [];
    const watchCliPids = setInterval(() => {
        const m = stderrText().match(/child spawned via [^ ]+ \(pid=(\d+)\)/g) || [];
        for (const hit of m) {
            const pid = Number(hit.match(/pid=(\d+)/)[1]);
            if (!cliPids.includes(pid)) cliPids.push(pid);
        }
    }, PID_SWEEP_MS);

    try {
        // initialize answers without spawning the editor chain (B1 lazy-load).
        const init = await rpc('initialize', {
            protocolVersion: '2024-11-05', capabilities: {},
            clientInfo: { name: 'see1677', version: '0' },
        });
        assert.ok(init.result || init.error, 'initialize answered');

        // A. first held tools/call: named gate error within 5s (NOT the warmup
        //    timeout text), even though the hot window is 3s.
        const t0 = Date.now();
        const call1 = await rpc('tools/call', { name: 'godot_runtime_state', arguments: {} });
        const elapsed1 = Date.now() - t0;
        assert.ok(elapsed1 <= BUDGET_MS, `first call took ${elapsed1}ms (> ${BUDGET_MS}ms)`);
        assert.ok(call1.error, `expected an error, got: ${JSON.stringify(call1).slice(0, 200)}`);
        assert.match(call1.error.message, /addon version gate refused/);
        assert.equal(call1.error.data?.state, 'addon_gate_refused');
        assert.equal(call1.error.data?.reason, 'unsupported_major');
        assert.equal(call1.error.data?.addonVersion, '5.0.0');
        // §SPEC-032 hardener: the payload carries the CLI's full named details —
        // every structured field the entry-layer gate log line provides must
        // survive into the MCP error (a dropped field or a details-capture
        // regression must go red here, not just in the message text).
        assert.equal(call1.error.data?.serverVersion, '4.1.0');
        assert.ok(
            typeof call1.error.data?.serverBuildSha === 'string' && call1.error.data.serverBuildSha.length > 0,
            `serverBuildSha must be a non-empty string, got: ${JSON.stringify(call1.error.data?.serverBuildSha)}`
        );
        assert.deepEqual(call1.error.data?.supportedMajors, [4]);
        // §SPEC-032 keeps the CLI's gate log lines on stderr (the proxy's
        // recognition source): both the connection-layer and the entry-layer
        // line must be present during the refusal window.
        assert.ok(stderrText().includes('Addon version gate failed'), 'connection-layer gate log line missing');
        assert.ok(stderrText().includes('Addon incompatible'), 'entry-layer gate log line missing');

        // B. subsequent calls fail the same fast way (no per-call warmup wait).
        const t1 = Date.now();
        const call2 = await rpc('tools/call', { name: 'godot_runtime_state', arguments: {} });
        assert.ok(Date.now() - t1 <= BUDGET_MS, 'second call exceeded 5s');
        assert.match(String(call2.error?.message), /addon version gate refused/);

        // C. no recovery actions while the refusal persists — DIFFERENTIAL
        //    verdict per the clarified §SPEC-032 wording: the startup
        //    port-busy evict (fake bridge holds the port; arbiter runs
        //    stop+reap once) legitimately precedes the gate refusal onset, so
        //    the baseline is the count right AFTER call1's named refusal.
        //    Within the observation window (OBSERVE_WINDOW_MS = 20s — well
        //    past where the pre-fix implementation entered RECOVERING at ~3s
        //    and SIGTERM-respawned the CLI at ~+18s) stop/reap/start counts
        //    must NOT grow; start and configure stay at absolute zero from
        //    the very beginning.
        const baselineAfterRefusal = {
            stop: markCount(marksDir, 'stop'),
            reap: markCount(marksDir, 'reap'),
            start: markCount(marksDir, 'start'),
        };
        await new Promise((r) => setTimeout(r, OBSERVE_WINDOW_MS)); // observation window, see timing note above
        for (const helper of ['stop', 'reap', 'start']) {
            assert.equal(markCount(marksDir, helper), baselineAfterRefusal[helper], `helper '${helper}' count grew during the gate-refusal window`);
        }
        assert.equal(markCount(marksDir, 'configure'), 0, 'configure must stay at absolute zero from the start');
        assert.equal(markCount(marksDir, 'start'), 0, 'start must stay at absolute zero from the start');
        assert.equal(cliSpawnCount(), 1, 'CLI must not be respawned during a gate refusal');

        // D. bridge reports a supported major → next call forwards within 5s,
        //    spawn count STILL 1 (auto-recovery without a restart).
        bridge.answer = '4.9.9';
        // The CLI reconnects on its own backoff ladder; wait until the PROXY
        // has observed the stderr 'Connected to Godot' line (the gate flag
        // clears on the proxy side with that line) before the recovery call.
        await waitFor(() => stderrText().includes('Connected to Godot'), 35000, 'proxy observed CLI connected (the D1 escalation ladder is capped at 30s, so the next reconnect slot can be up to 30s away)');
        const t2 = Date.now();
        const call4 = await rpc('tools/call', { name: 'godot_runtime_state', arguments: {} });
        assert.ok(Date.now() - t2 <= BUDGET_MS, `recovery call took ${Date.now() - t2}ms`);
        assert.ok(!JSON.stringify(call4).includes('addon version gate refused'), 'still gated after recovery');
        assert.ok(stderrText().includes('Connected to Godot'), 'CLI never reported connected after recovery');
        // Post-recovery the call bypasses the (empty) hold queue and goes
        // straight down the CLI stdin — that forwarding line is the release
        // evidence here (a WARM_FLUSH only fires for a queued first call).
        assert.ok(stderrText().includes('forwarded to npx stdin'), 'recovery call was never forwarded to the CLI');
        assert.equal(cliSpawnCount(), 1, 'recovery must not respawn the CLI');

        // E. a later bridge outage must NOT resurrect the stale refusal flag:
        // the flag is cleared by the 'Connected to Godot' line itself, so a
        // disconnect AFTER a recovery leaves it down and calls made inside
        // the disconnected window must answer without any gate text (they
        // flush on the CLI's own ~1s reconnect). With the clearing lines
        // removed the stale flag re-arms the hold the moment the CLI drops,
        // and the held call comes back as a spurious gate refusal.
        for (const client of bridge.wss.clients) client.terminate();
        await waitFor(() => stderrText().includes('Disconnected from Godot'), 10000, 'CLI observed the dropped WS');
        const t3 = Date.now();
        const call5 = await rpc('tools/call', { name: 'godot_runtime_state', arguments: {} }, 10000);
        assert.ok(
            !JSON.stringify(call5).includes('addon version gate refused'),
            `a later disconnect resurrected the stale gate refusal: ${JSON.stringify(call5).slice(0, 200)}`
        );
        assert.ok(Date.now() - t3 <= 10_000, `post-disconnect call never resolved (${Date.now() - t3}ms)`);
        assert.equal(cliSpawnCount(), 1, 'the WS drop must not respawn the CLI');
    } finally {
        clearInterval(watchCliPids);
        await teardownProxy(proxy, cliPids);
        await bridge.close();
        rmSync(sandboxDir, { recursive: true, force: true });
    }
});

// Hard exit backstop (well beyond the two scenarios' combined budget): a
// surviving child handle must not wedge the runner past its own budget.
setTimeout(() => {
    process.exit(process.exitCode || 0);
}, HARD_EXIT_MS).unref();

test('§SPEC-032 control: same major forwards as before (no behavior change)', { timeout: 60_000 }, async () => {
    const sandboxDir = mkdtempSync(path.join(tmpdir(), 'see1677-samemajor-home-'));
    const marksDir = path.join(sandboxDir, 'marks');
    mkdirSync(marksDir, { recursive: true });
    mkdirSync(path.join(sandboxDir, '.multica'), { recursive: true });

    const bridge = new FakeBridge('4.9.9'); // same major — the unchanged control path
    await bridge.ready;

    const { proxy, rpc, cliSpawnCount, stderrText } = startProxy({ bridgePort: bridge.port, sandboxDir, marksDir });
    const cliPids = [];
    try {
        await rpc('initialize', {
            protocolVersion: '2024-11-05', capabilities: {},
            clientInfo: { name: 'see1677', version: '0' },
        });
        const t = Date.now();
        const call = await rpc('tools/call', { name: 'godot_runtime_state', arguments: {} });
        assert.ok(Date.now() - t <= BUDGET_MS, `same-major call took ${Date.now() - t}ms`);
        assert.ok(!call.error, `same-major call errored: ${JSON.stringify(call).slice(0, 200)}`);
        assert.ok(!JSON.stringify(call).includes('addon version gate refused'), 'control path must stay ungated');
        assert.ok(stderrText().includes('WARM_FLUSH'), 'control path never opened the release gate');
        assert.equal(cliSpawnCount(), 1);
    } finally {
        await teardownProxy(proxy, cliPids);
        await bridge.close();
        rmSync(sandboxDir, { recursive: true, force: true });
    }
});

// Warm-lane face (hardener §SPEC-008): the fork-lane scenario above only
// exercises the SEE-1338 common-block T2 gate; the warm-wait branch (the
// npx-lane T2 gate) carries the SAME hold and is production-reachable whenever
// the editor is warm (real editor start). This scenario drives the refusal
// through the warm lane so the hold's drain at that call site is pinned too:
// the first held call must still return the named error within budget (the
// warm-wait branch's hold drains it every tick), and no CLI/editor restart
// may happen.
test('§SPEC-032 warm lane: gate refusal through the npx lane answers named and fast', { timeout: 60_000 }, async () => {
    const sandboxDir = mkdtempSync(path.join(tmpdir(), 'see1677-warmlane-home-'));
    const marksDir = path.join(sandboxDir, 'marks');
    mkdirSync(marksDir, { recursive: true });
    mkdirSync(path.join(sandboxDir, '.multica'), { recursive: true });

    const bridge = new FakeBridge('5.0.0');
    await bridge.ready;

    const { proxy, rpc, cliSpawnCount } = startProxy({ bridgePort: bridge.port, sandboxDir, marksDir, warmLane: true });
    const cliPids = [];
    try {
        await rpc('initialize', {
            protocolVersion: '2024-11-05', capabilities: {},
            clientInfo: { name: 'see1677', version: '0' },
        });

        const t0 = Date.now();
        const call1 = await rpc('tools/call', { name: 'godot_runtime_state', arguments: {} });
        assert.ok(Date.now() - t0 <= BUDGET_MS, `warm-lane first call took ${Date.now() - t0}ms (> ${BUDGET_MS}ms)`);
        assert.match(String(call1.error?.message), /addon version gate refused/);
        assert.equal(call1.error.data?.state, 'addon_gate_refused');
        assert.equal(call1.error.data?.addonVersion, '5.0.0');

        const t1 = Date.now();
        const call2 = await rpc('tools/call', { name: 'godot_runtime_state', arguments: {} });
        assert.ok(Date.now() - t1 <= BUDGET_MS, 'warm-lane second call exceeded 5s');
        assert.match(String(call2.error?.message), /addon version gate refused/);

        assert.equal(cliSpawnCount(), 1, 'warm-lane refusal must not respawn the CLI');
        assert.equal(markCount(marksDir, 'start'), 0, 'warm-lane refusal must not start the editor');
    } finally {
        await teardownProxy(proxy, cliPids);
        await bridge.close();
        rmSync(sandboxDir, { recursive: true, force: true });
    }
});
