import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket as WsSocket } from 'ws';
import { GodotConnection } from '../../connection/websocket.js';
import {
  SUPPORTED_ADDON_MAJOR_VERSIONS,
  describeAddonVersionGateFailure,
  evaluateAddonVersionGate,
} from '../../connection/addon-version.js';
import { GodotAddonIncompatibleError } from '../../utils/errors.js';
import { getServerVersion } from '../../version.js';

// Keep diagnostics hermetic (no WSL detection / no child processes) and quiet.
vi.mock('../../utils/connection-strategy.js', () => ({
  getTargetHost: () => '127.0.0.1',
  getConnectionStrategy: (port: number) => ({
    environment: 'native' as const,
    targetHost: '127.0.0.1',
    wsUrl: `ws://127.0.0.1:${port}`,
  }),
}));

vi.mock('../../utils/logger.js', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    notice: vi.fn(),
    warning: vi.fn(),
    warningRateLimited: vi.fn(),
    error: vi.fn(),
    critical: vi.fn(),
  },
}));

/** Stand up a throwaway WebSocket server playing the Godot bridge role. */
async function startFakeBridge(
  handshakeResult: Record<string, string>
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
        socket.send(JSON.stringify({ id: msg.id, status: 'success', result: handshakeResult }));
      }
    });
  });
  const port = (wss.address() as AddressInfo).port;
  return { wss, port };
}

/** Resolve when `event` fires on `emitter`, reject if it doesn't within `ms`. */
function waitForEvent(emitter: GodotConnection, event: string, ms = 3000): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      emitter.off(event, handler);
      reject(new Error(`Timed out waiting for "${event}" event`));
    }, ms);
    const handler = () => {
      clearTimeout(timer);
      resolve();
    };
    emitter.once(event, handler);
  });
}

describe('evaluateAddonVersionGate (SEE-1677 S0 主版本支持集合)', () => {
  it('accepts the in-service addon major (support set covers plugin.cfg 4.x)', () => {
    expect([...SUPPORTED_ADDON_MAJOR_VERSIONS]).toEqual([4]);
  });

  it('same major with different minor/patch is compatible', () => {
    expect(evaluateAddonVersionGate('4.9.9')).toEqual({ compatible: true, addonMajor: 4 });
    expect(evaluateAddonVersionGate('4.1.0')).toEqual({ compatible: true, addonMajor: 4 });
    expect(evaluateAddonVersionGate('4.0.0-rc.1')).toEqual({ compatible: true, addonMajor: 4 });
  });

  it('a major outside the set fails named unsupported_major, carrying the parsed major', () => {
    expect(evaluateAddonVersionGate('5.0.0')).toEqual({
      compatible: false,
      reason: 'unsupported_major',
      addonMajor: 5,
    });
    expect(evaluateAddonVersionGate('10.2.3')).toEqual({
      compatible: false,
      reason: 'unsupported_major',
      addonMajor: 10,
    });
    expect(evaluateAddonVersionGate('3.9.1')).toEqual({
      compatible: false,
      reason: 'unsupported_major',
      addonMajor: 3,
    });
  });

  it('an absent version fails named missing', () => {
    expect(evaluateAddonVersionGate(undefined)).toEqual({
      compatible: false,
      reason: 'missing',
      addonMajor: null,
    });
    expect(evaluateAddonVersionGate(null)).toEqual({
      compatible: false,
      reason: 'missing',
      addonMajor: null,
    });
    expect(evaluateAddonVersionGate('')).toEqual({
      compatible: false,
      reason: 'missing',
      addonMajor: null,
    });
    expect(evaluateAddonVersionGate('   ')).toEqual({
      compatible: false,
      reason: 'missing',
      addonMajor: null,
    });
  });

  it('a version without a decodable integer major fails named unparseable', () => {
    for (const v of ['unknown', 'garbage', 'v4.1.0', 'four.point.oh']) {
      expect(evaluateAddonVersionGate(v)).toEqual({
        compatible: false,
        reason: 'unparseable',
        addonMajor: null,
      });
    }
  });
});

describe('describeAddonVersionGateFailure (具名失败文案)', () => {
  const context = { serverVersion: '4.1.0', serverBuildSha: 'abc1234', addonVersion: null as string | null };

  it('each named reason renders the supported set, server version and build sha', () => {
    const unsupported = describeAddonVersionGateFailure(evaluateAddonVersionGate('5.0.0') as never, {
      ...context,
      addonVersion: '5.0.0',
    });
    expect(unsupported).toContain('5');
    expect(unsupported).toContain('5.0.0');
    expect(unsupported).toContain('4');
    expect(unsupported).toContain('4.1.0');
    expect(unsupported).toContain('abc1234');

    const missing = describeAddonVersionGateFailure(evaluateAddonVersionGate(undefined) as never, context);
    expect(missing).toContain('4');
    expect(missing).toContain('abc1234');

    const unparseable = describeAddonVersionGateFailure(evaluateAddonVersionGate('garbage') as never, {
      ...context,
      addonVersion: 'garbage',
    });
    expect(unparseable).toContain('garbage');
    expect(unparseable).toContain('abc1234');
  });
});

describe('GodotConnection handshake gate (SEE-1677 S0)', () => {
  let connection: GodotConnection | null = null;
  let wss: WebSocketServer | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(async () => {
    connection?.disconnect();
    connection = null;
    if (wss) {
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => wss!.close(() => resolve()));
      wss = null;
    }
  });

  it('same major, minor/patch different: ready as usual, minor drift still warns via version_mismatch', async () => {
    const bridge = await startFakeBridge({ addon_version: '4.9.9' });
    wss = bridge.wss;
    connection = new GodotConnection({ host: '127.0.0.1', port: bridge.port, autoReconnect: false });
    const mismatch = waitForEvent(connection, 'version_mismatch');

    await connection.connect();
    expect(connection.isConnected).toBe(true);
    expect(connection.getDiagnostics().currentState).toBe('connected');
    expect(connection.addonVersion).toBe('4.9.9');
    await expect(mismatch).resolves.toBeUndefined();
  });

  it('exact same version: ready, no version_mismatch', async () => {
    const bridge = await startFakeBridge({ addon_version: getServerVersion() });
    wss = bridge.wss;
    connection = new GodotConnection({ host: '127.0.0.1', port: bridge.port, autoReconnect: false });
    const events: string[] = [];
    connection.on('version_mismatch', () => events.push('version_mismatch'));

    await connection.connect();
    expect(connection.isConnected).toBe(true);
    expect(events).toEqual([]);
  });

  it('major unsupported: named failure, never ready, addon_incompatible emitted, reconnect scheduled', async () => {
    const bridge = await startFakeBridge({ addon_version: '5.0.0', project_path: '/proj' });
    wss = bridge.wss;
    connection = new GodotConnection({ host: '127.0.0.1', port: bridge.port, autoReconnect: true });
    let connectedEmitted = false;
    connection.on('connected', () => {
      connectedEmitted = true;
    });
    const incompatiblePayload = new Promise<Record<string, unknown>>((resolve) => {
      connection!.once('addon_incompatible', (payload) => resolve(payload as Record<string, unknown>));
    });
    const reconnecting = waitForEvent(connection, 'reconnecting');

    const rejection = await connection.connect().then(
      () => 'resolved' as const,
      (error: Error) => error
    );

    expect(rejection).toBeInstanceOf(GodotAddonIncompatibleError);
    const gateError = rejection as GodotAddonIncompatibleError;
    expect(gateError.name).toBe('GodotAddonIncompatibleError');
    expect(gateError.reason).toBe('unsupported_major');
    expect(gateError.addonVersion).toBe('5.0.0');
    expect(connectedEmitted).toBe(false);

    const payload = await incompatiblePayload;
    expect(payload.reason).toBe('unsupported_major');
    expect(payload.addonVersion).toBe('5.0.0');
    expect(payload.projectPath).toBe('/proj');
    expect(payload.serverVersion).toBe(getServerVersion());
    expect(payload.supportedMajors).toEqual([4]);
    expect(typeof payload.serverBuildSha).toBe('string');

    const diag = connection.getDiagnostics();
    expect(diag.lastDisconnectReason).toBe('addon_incompatible');
    expect(diag.currentState).not.toBe('connected');
    expect(typeof diag.serverBuildSha).toBe('string');
    expect(connection.getDiagnosticMessage()).toContain('Status: Addon version incompatible with this server');

    // 重连与退避不变：close → 既有 scheduleReconnect 机制照常排程。
    await expect(reconnecting).resolves.toBeUndefined();
  });

  it('missing version: named failure with reason missing', async () => {
    const bridge = await startFakeBridge({ godot_version: '4.6.2' });
    wss = bridge.wss;
    connection = new GodotConnection({ host: '127.0.0.1', port: bridge.port, autoReconnect: false });

    const rejection = await connection.connect().then(
      () => 'resolved' as const,
      (error: Error) => error
    );
    expect(rejection).toBeInstanceOf(GodotAddonIncompatibleError);
    expect((rejection as GodotAddonIncompatibleError).reason).toBe('missing');
    expect(connection.getDiagnostics().currentState).not.toBe('connected');
  });

  it('unparseable version: named failure with reason unparseable', async () => {
    const bridge = await startFakeBridge({ addon_version: 'not-a-version' });
    wss = bridge.wss;
    connection = new GodotConnection({ host: '127.0.0.1', port: bridge.port, autoReconnect: false });

    const rejection = await connection.connect().then(
      () => 'resolved' as const,
      (error: Error) => error
    );
    expect(rejection).toBeInstanceOf(GodotAddonIncompatibleError);
    expect((rejection as GodotAddonIncompatibleError).reason).toBe('unparseable');
    expect((rejection as GodotAddonIncompatibleError).addonVersion).toBe('not-a-version');
  });

  it('commands while gated surface the named diagnostic, not a silent tool path', async () => {
    const bridge = await startFakeBridge({ addon_version: '5.0.0' });
    wss = bridge.wss;
    connection = new GodotConnection({ host: '127.0.0.1', port: bridge.port, autoReconnect: false });
    await connection.connect().catch(() => {});

    await expect(connection.sendCommand('get_runtime_state')).rejects.toThrow(
      /Addon version incompatible/
    );
  });
});
