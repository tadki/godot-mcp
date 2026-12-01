import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket as WsSocket } from 'ws';
import type { GodotConnection } from '../../connection/websocket.js';
import { getServerVersion } from '../../version.js';

// SEE-1677 hardener D6 / §SPEC-008 killer face: initializeConnection and its
// addon_incompatible listener had zero vitest coverage (QA D6) — the
// user-facing refusal output was unguarded — and the first Stryker pass over
// the S0-touched segments left 13 non-equivalent survivors. These tests drive
// the REAL wiring (env port → getGodotConnection singleton → connect →
// handshake → gate) and pin the exact user-facing output: channel keys,
// message wording, payload fields, the handshake-record fallbacks, the
// §SPEC-028 backoff ladder, and the gate branch's timeout hygiene.
const loggerMocks = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  notice: vi.fn(),
  warning: vi.fn(),
  warningRateLimited: vi.fn(),
  error: vi.fn(),
  critical: vi.fn(),
}));

vi.mock('../../utils/logger.js', () => ({ logger: loggerMocks }));

vi.mock('../../utils/connection-strategy.js', () => ({
  getTargetHost: () => '127.0.0.1',
  getConnectionStrategy: (port: number) => ({
    environment: 'native' as const,
    targetHost: '127.0.0.1',
    wsUrl: `ws://127.0.0.1:${port}`,
  }),
}));

/** Fake bridge that answers mcp_handshake with the supplied result payload. */
async function startFakeBridge(
  handshakeResult: Record<string, unknown>,
  opts: { duplicate?: boolean } = {}
): Promise<{ wss: WebSocketServer; port: number }> {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(wss, 'listening');
  wss.on('connection', (socket: WsSocket) => {
    socket.on('message', (raw) => {
      let msg: { id: string; command: string } | undefined;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!msg) return;
      if (msg.command === 'mcp_handshake') {
        const reply = JSON.stringify({ id: msg.id, status: 'success', result: handshakeResult });
        // duplicate: a second response with the same request id is already
        // queued before the client processes the first one — the client's
        // message events fire in order, ahead of any close event.
        socket.send(reply);
        if (opts.duplicate) socket.send(reply);
      }
    });
  });
  const port = (wss.address() as AddressInfo).port;
  return { wss, port };
}

/** Rate-limited channel calls, filtered by the logger channel key. */
function channelCalls(key: string): unknown[][] {
  return loggerMocks.warningRateLimited.mock.calls.filter((call) => call[0] === key);
}

/** Bounded wait (fake-timer safe): poll until cond holds.
 * Each poll advances the fake clock a step (firing due timers, e.g. the
 * reconnect backoff) and then yields one REAL event-loop turn via
 * setImmediate (kept real by the toFake lists below) so socket I/O and the
 * close event can settle between timer fires. */
async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 2000; i++) {
    if (cond()) return;
    await vi.advanceTimersByTimeAsync(25);
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe('initializeConnection wiring (SEE-1677 D6: user-facing refusal output)', () => {
  // Fresh module graph per test: websocket.ts keeps the globalConnection
  // singleton at module level, so each test re-imports after resetModules.
  // errors.js comes from the same fresh graph — instanceof must compare
  // against the class instance the production module actually constructed.
  let mod: typeof import('../../connection/websocket.js');
  let errors: typeof import('../../utils/errors.js');
  let activeConnections: GodotConnection[] = [];
  let wss: WebSocketServer | null = null;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.resetModules();
    mod = await import('../../connection/websocket.js');
    errors = await import('../../utils/errors.js');
    activeConnections = [];
  });

  afterEach(async () => {
    for (const c of activeConnections) c.disconnect();
    delete process.env.GODOT_PORT;
    if (wss) {
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => wss!.close(() => resolve()));
      wss = null;
    }
  });

  it('gate refusal reaches the addon_incompatible listener: exact channel, message and payload', async () => {
    const bridge = await startFakeBridge({ addon_version: '5.0.0', project_path: '/proj' });
    wss = bridge.wss;
    process.env.GODOT_PORT = String(bridge.port);

    await expect(mod.initializeConnection()).resolves.toBeUndefined();

    // Both refusal surfaces are rate-limited warnings with exact wording:
    // the connection-layer gate log and the initializeConnection listener.
    expect(channelCalls('addon-gate-refusal')).toEqual([
      [
        'addon-gate-refusal',
        'Addon version gate failed — refusing readiness',
        expect.objectContaining({
          reason: 'unsupported_major',
          addonVersion: '5.0.0',
          error: expect.stringContaining('not supported by this server'),
          serverBuildSha: expect.any(String),
        }),
      ],
    ]);
    expect(channelCalls('addon-incompatible')).toEqual([
      [
        'addon-incompatible',
        'Addon incompatible — refusing readiness',
        expect.objectContaining({
          reason: 'unsupported_major',
          addonVersion: '5.0.0',
          serverVersion: getServerVersion(),
          serverBuildSha: expect.any(String),
          supportedMajors: [4],
          suggestion: 'Close Godot and run: npx @tadki/godot-mcp --install-addon <project-path>',
        }),
      ],
    ]);
    expect(loggerMocks.warning).toHaveBeenCalledWith(
      'Initial connection failed, will retry',
      expect.objectContaining({ error: expect.stringContaining('Addon major version 5') })
    );
    // Refusals never surface on the error channel (§SPEC-028 log discipline).
    expect(loggerMocks.error).not.toHaveBeenCalled();

    const connection = mod.getGodotConnection();
    activeConnections.push(connection);
    expect(connection.isConnected).toBe(false);
    expect(connection.getDiagnostics().lastDisconnectReason).toBe('addon_incompatible');
  });

  it('missing addon_version is a named refusal with the same user-facing channel', async () => {
    const bridge = await startFakeBridge({ godot_version: '4.6.2' });
    wss = bridge.wss;
    process.env.GODOT_PORT = String(bridge.port);

    await expect(mod.initializeConnection()).resolves.toBeUndefined();

    expect(channelCalls('addon-incompatible')).toEqual([
      [
        'addon-incompatible',
        'Addon incompatible — refusing readiness',
        expect.objectContaining({ reason: 'missing', addonVersion: null }),
      ],
    ]);
    // The refused handshake is still recorded with the 'unknown' fallback so
    // diagnostics keep the self-report readable: this assert runs in the same
    // task chain as the rejection — the close-frame round trip (and with it
    // the cleanup that nulls the record) cannot have completed yet.
    const connection = mod.getGodotConnection();
    activeConnections.push(connection);
    expect(connection.addonVersion).toBe('unknown');
  });

  it('non-string addon_version self-report is a clean missing refusal, not a crash', async () => {
    // A malformed (non-string) version travels the same fail-closed path as
    // an absent one: named refusal with reason 'missing', never a thrown
    // TypeError out of the message handler.
    const bridge = await startFakeBridge({ addon_version: 42 });
    wss = bridge.wss;
    process.env.GODOT_PORT = String(bridge.port);

    await expect(mod.initializeConnection()).resolves.toBeUndefined();

    expect(channelCalls('addon-incompatible')).toEqual([
      [
        'addon-incompatible',
        'Addon incompatible — refusing readiness',
        expect.objectContaining({ reason: 'missing', addonVersion: null }),
      ],
    ]);
    activeConnections.push(mod.getGodotConnection());
  });

  it('compatible handshake reaches ready: record fallbacks and completion log pinned', async () => {
    // Payload deliberately omits godot_version / project_path / project_name:
    // the handshake record's fallback literals become externally observable
    // through the accessors (and stay stable — a compatible handshake never
    // closes the socket, so no cleanup race).
    const bridge = await startFakeBridge({ addon_version: getServerVersion() });
    wss = bridge.wss;
    process.env.GODOT_PORT = String(bridge.port);

    await expect(mod.initializeConnection()).resolves.toBeUndefined();

    expect(channelCalls('addon-incompatible')).toEqual([]);
    expect(loggerMocks.warning).not.toHaveBeenCalledWith(
      'Initial connection failed, will retry',
      expect.anything()
    );
    expect(loggerMocks.info).toHaveBeenCalledWith(
      'Handshake complete',
      expect.objectContaining({
        serverVersion: getServerVersion(),
        addonVersion: getServerVersion(),
        serverBuildSha: expect.any(String),
        versionsMatch: true,
      })
    );

    const connection = mod.getGodotConnection();
    activeConnections.push(connection);
    expect(connection.isConnected).toBe(true);
    expect(connection.addonVersion).toBe(getServerVersion());
    expect(connection.godotVersion).toBe('unknown');
    expect(connection.projectPath).toBe('');
    expect(connection.projectName).toBe('');
  });

  it('TCP-level initial failure is logged for the user without any refusal channel traffic', async () => {
    // Known-closed port: bind then release, so ECONNREFUSED is deterministic.
    const dead = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await once(dead, 'listening');
    const deadPort = (dead.address() as AddressInfo).port;
    await new Promise<void>((resolve) => dead.close(() => resolve()));

    process.env.GODOT_PORT = String(deadPort);
    await expect(mod.initializeConnection()).resolves.toBeUndefined();

    expect(loggerMocks.warning).toHaveBeenCalledWith(
      'Initial connection failed, will retry',
      expect.objectContaining({ error: expect.any(String) })
    );
    // A TCP-level failure carries no addon verdict — the refusal channel
    // must stay silent.
    expect(channelCalls('addon-incompatible')).toEqual([]);

    activeConnections.push(mod.getGodotConnection());
  });

  it('diagnostics render the addon_incompatible arm: Status, Details and Suggestion lines', async () => {
    const bridge = await startFakeBridge({ addon_version: '5.0.0', project_path: '/proj' });
    wss = bridge.wss;
    const connection = new mod.GodotConnection({
      host: '127.0.0.1',
      port: bridge.port,
      autoReconnect: false,
    });
    activeConnections.push(connection);

    const error = await connection.connect().then(
      () => null,
      (e: Error) => e
    );
    expect(error).toBeInstanceOf(errors.GodotAddonIncompatibleError);
    // The named failure carries the offending version and the server identity
    // (gate-context fields assembled into describeAddonVersionGateFailure).
    expect(error?.message).toContain('Addon major version 5 is not supported by this server');
    expect(error?.message).toContain('addon "5.0.0", server ');

    const msg = connection.getDiagnosticMessage();
    expect(msg).toContain('Status: Addon version incompatible with this server');
    expect(msg).toContain('Details: Addon major version 5 is not supported by this server');
    expect(msg).toContain(
      'Suggestion: Close Godot and update the addon: npx @tadki/godot-mcp --install-addon <project-path>'
    );
  });

  it('minor-drift compatible handshake emits version_mismatch with the full payload', async () => {
    const bridge = await startFakeBridge({ addon_version: '4.9.9', project_path: '/proj-drift' });
    wss = bridge.wss;
    process.env.GODOT_PORT = String(bridge.port);

    // Register on the singleton BEFORE initializeConnection wires its own
    // listeners, so the drift payload is captured on the real emit path.
    const connection = mod.getGodotConnection();
    activeConnections.push(connection);
    const mismatchPromise = once(connection, 'version_mismatch').then(
      ([payload]) => payload as Record<string, unknown>
    );

    await expect(mod.initializeConnection()).resolves.toBeUndefined();
    expect(connection.isConnected).toBe(true);
    expect(await mismatchPromise).toEqual({
      serverVersion: getServerVersion(),
      addonVersion: '4.9.9',
      projectPath: '/proj-drift',
    });
  });
});

describe('S0 gate-segment behavior pins (SEE-1677 §SPEC-008 killers)', () => {
  let mod: typeof import('../../connection/websocket.js');
  let errors: typeof import('../../utils/errors.js');
  let activeConnections: GodotConnection[] = [];
  let wss: WebSocketServer | null = null;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.resetModules();
    mod = await import('../../connection/websocket.js');
    errors = await import('../../utils/errors.js');
    activeConnections = [];
  });

  afterEach(async () => {
    vi.useRealTimers();
    for (const c of activeConnections) c.disconnect();
    delete process.env.GODOT_PORT;
    if (wss) {
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => wss!.close(() => resolve()));
      wss = null;
    }
  });

  it('§SPEC-028: persistent refusal walks the RECONNECT_DELAYS ladder and caps at the last slot', async () => {
    const bridge = await startFakeBridge({ addon_version: '5.0.0' });
    wss = bridge.wss;
    const EXPECTED_LADDER = [1000, 2000, 4000, 8000, 16000, 30000, 30000];

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const connection = new mod.GodotConnection({ host: '127.0.0.1', port: bridge.port });
    activeConnections.push(connection);
    const delays: unknown[] = [];
    connection.on('reconnecting', ({ delay }) => delays.push(delay));
    void connection.connect().catch(() => {});

    for (let i = 1; i <= EXPECTED_LADDER.length; i++) {
      // Each refusal's close event arms the next faked reconnect timer; the
      // polling advances the fake clock so it fires and drives the next
      // cycle, and yields real turns for the socket round trip.
      await until(() => channelCalls('addon-gate-refusal').length >= i, `refusal ${i}`);
    }
    // The final schedule lands on the close event after the last refusal.
    await until(() => delays.length >= EXPECTED_LADDER.length, 'final backoff slot');

    expect(delays).toEqual(EXPECTED_LADDER);
    // The escalation counter itself is capped at the last ladder slot: after
    // seven refusals the walked-and-scheduled attempts equal the ladder
    // length (a cap one past the end would drift this counter upward while
    // the re-clamped consumer still shows the same delays).
    expect(connection.getDiagnostics().reconnectAttempts).toBe(6);
  });

  it('gate branch clears the armed handshake timeout (no late record rewrite)', async () => {
    const bridge = await startFakeBridge({ addon_version: '5.0.0' });
    wss = bridge.wss;

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const connection = new mod.GodotConnection({
      host: '127.0.0.1',
      port: bridge.port,
      autoReconnect: false,
    });
    activeConnections.push(connection);
    const rejection = connection.connect().then(
      () => 'ready',
      (e: Error) => e
    );

    await until(() => channelCalls('addon-gate-refusal').length >= 1, 'gate refusal');
    await once(connection, 'disconnected');
    expect(await rejection).toBeInstanceOf(errors.GodotAddonIncompatibleError);
    // The refused handshake record is dropped by the close cleanup and must
    // stay dropped: the gate branch cleared its timeout, so nothing rewrites
    // the record into the timeout shape afterwards.
    expect(connection.addonVersion).toBeNull();
    await vi.advanceTimersByTimeAsync(6_000); // > HANDSHAKE_TIMEOUT_MS (5s)
    expect(connection.addonVersion).toBeNull();
  });

  it('a duplicate handshake response is not reprocessed after the gate refusal', async () => {
    const bridge = await startFakeBridge({ addon_version: '5.0.0' }, { duplicate: true });
    wss = bridge.wss;
    const connection = new mod.GodotConnection({
      host: '127.0.0.1',
      port: bridge.port,
      autoReconnect: false,
    });
    activeConnections.push(connection);
    const rejection = connection.connect().then(
      () => 'ready',
      (e: Error) => e
    );

    await once(connection, 'disconnected');
    expect(await rejection).toBeInstanceOf(errors.GodotAddonIncompatibleError);
    // Both queued responses arrived before any close event; the second one
    // must land on an emptied pending-request registry (exactly one refusal).
    expect(channelCalls('addon-gate-refusal')).toHaveLength(1);
  });
});
