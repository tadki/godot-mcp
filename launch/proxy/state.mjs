// proxy/state.mjs — the proxy's single mutable state object (extracted from
// godot-mcp-proxy.mjs module-level lets/const-collections, SEE-1334 Phase 0a).
// Every module mutates through S so the split stays behavior-identical to the
// monolith (one shared heap of state, same init values). Const collections
// (Maps/Sets/arrays) live here too: uniform S.x access, same identity.
import { STAGE_ENUM } from '../warmup-stage-parser.mjs';

export const S = {
    startedAt: Date.now(),
    warm: false,
    warmupTimedOut: false, // terminal FAILED_EXIT only (set at T4, just before exit)
    recovering: false,
    recoveringEnteredAt: 0,
    recoveringCliUnconnectedSince: 0,
    pendingCalls: [],
    lastProgressAt: 0,
    renderStable: false,
    npx: null,
    npxRunning: false,
    shutdownRequested: false,
    warmupTimeoutMs: null,
    coldNpxRestarts: 0,
    hotNpxRestarts: 0,
    warmAt: 0,
    npxStdinReady: false,
    npxWriteBuffer: [],
    pendingHandshake: new Map(),
    screenshotCallIds: new Set(),
    screenshotContract: new Map(),
    uiInspectCallIds: new Set(),
    execCallIds: new Set(),
    toolsCallIds: new Set(),
    toolsCallLines: new Map(),
    spawnTriggered: false,
    spawnInFlight: null,
    spawnAttempts: 0,
    spawnFailedBucket: null,
    spawnFailedStreak: 0,
    spawnBackoffUntil: 0,
    forceRestartCount: 0,
    spawnStartedAt: 0,
    spawnTerminal: false,
    giveUpCount: 0,
    giveUpArmedAt: 0,
    giveUpBackoffMs: 0,
    giveUpLastReason: '',
    graceRaceGuardFired: false,
    bindEvidenceHoldActive: false,
    bindEvidenceHoldUsed: false,
    graceRaceRespawn: false,
    firstProbeOkAt: 0,
    spawnLastFailed: false,
    spawnLastError: null,
    lastSpawnReused: false,
    firstCallProgressToken: null,
    stage: 'LAUNCHER_EXEC',
    stageTimestamps: {},
    tcpReceivedCount: 0,
    wsBindOkDelayMs: null,
    leaseInode: null,
    logTailAvailable: false,
    logTailUnavailableSince: 0,
    leaseExitDetected: false,
    warmupJustCompleted: false,
    coldMode: false,
    warmEditorDead: false,
    warmRespawnInFlight: false,
    restartHold: null,
    npxTransportReady: false,
    npxCliConnected: false,
    // SEE-1677 §SPEC-032: the CLI's handshake gate refused the addon's
    // self-reported major. Parsed from the CLI's stderr gate log lines; held
    // calls get the named error immediately and the RECOVERING self-heal
    // machinery is bypassed (restarting the CLI/editor cannot heal it).
    // Cleared when the CLI reports 'Connected to Godot'.
    addonGateRefused: false,
    addonGateDetails: null,
    npxReadyDropped: false,
    lastMutationAtMs: 0,
    lastFrameAdvanceAtMs: 0,
    internalExecWaiters: new Map(),
    internalExecTimers: new Map(),
    pendingAutoStepCalls: new Map(),
    toolsCacheRefreshInFlight: false,
    toolsCacheRefreshedForSpawn: false,
    toolsCacheWaiters: new Map(),
    takeoverFailStreak: 0,
    takeoverSelfHealInFlight: false,
    staleTakeoverInFlight: false,
    staleProxyTakeovers: 0,
    takeover: null,
    renderStableTimer: null,
    leaseTimer: null,
    leaseOffset: 0,
    hasPrunedBareRepo: false,
    lastBareRepoPruneDiag: null,
    stageNotified: '',
    resolvedGodotMcpCmd: null,
    lastRegistryRefreshMs: 0,
    lastEditorPidBackfillMs: 0,   // SEE-1348 WP4: heartbeat editor_pid backfill throttle
    lastStateHeartbeatMs: 0,      // SEE-1370 #4: .state heartbeat refresh throttle
    proxyPidRegistered: false,
    warmProbeFailures: 0,
    recoveryRound: 0,
    recoveryWindowStart: null,
    // SEE-1356 L2/L5: workdir snapshot triple + proxy-state snapshot bookkeeping.
    workdirSnapshot: null,        // {runtime_id, worktree, workdir_hash, hash_source}
    lastTransitions: [],          // capped 10 — see proxy-state.mjs
    recentProxyCalls: [],         // capped 10 held/rejected call summaries
    lastProxyStatePersistMs: 0,
    getInfoCallIds: new Set(),    // godot_project action=get_info — response echo
};
for (const s of STAGE_ENUM) S.stageTimestamps[s] = null;
S.stageTimestamps.LAUNCHER_EXEC = S.startedAt; // t0 = proxy start (per §2.1)
