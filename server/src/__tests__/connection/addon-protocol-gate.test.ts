import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket as WsSocket } from 'ws';
import { GodotConnection } from '../../connection/websocket.js';
import {
  SUPPORTED_ADDON_PROTOCOL_VERSIONS,
  describeAddonProtocolGateFailure,
  evaluateAddonProtocolGate,
} from '../../connection/addon-version.js';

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
async function startFakeBridge(handshakeResult: Record<string, unknown>): Promise<{ wss: WebSocketServer; port: number }> {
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

describe('evaluateAddonProtocolGate (SEE-1694 §SPEC-102 协议号兼容判定)', () => {
  it('support set starts at exactly [1]', () => {
    expect([...SUPPORTED_ADDON_PROTOCOL_VERSIONS]).toEqual([1]);
  });

  it('a missing field is treated as protocol 1 — in-service addons stay compatible', () => {
    expect(evaluateAddonProtocolGate(undefined)).toEqual({ compatible: true, protocol: 1 });
    expect(evaluateAddonProtocolGate(null)).toEqual({ compatible: true, protocol: 1 });
  });

  it('protocol 1 is compatible', () => {
    expect(evaluateAddonProtocolGate(1)).toEqual({ compatible: true, protocol: 1 });
  });

  it('a protocol outside the set fails named unsupported_protocol, carrying the value', () => {
    expect(evaluateAddonProtocolGate(2)).toEqual({
      compatible: false,
      reason: 'unsupported_protocol',
      protocol: 2,
    });
    expect(evaluateAddonProtocolGate(0)).toEqual({
      compatible: false,
      reason: 'unsupported_protocol',
      protocol: 0,
    });
  });

  it('a non-integer value fails named unparseable_protocol', () => {
    for (const v of [1.5, '1', 'one', true, {}]) {
      expect(evaluateAddonProtocolGate(v)).toEqual({
        compatible: false,
        reason: 'unparseable_protocol',
        protocol: null,
      });
    }
  });
});

describe('describeAddonProtocolGateFailure (具名失败文案)', () => {
  const base = { serverVersion: '4.1.0', serverBuildSha: 'abc1234' };

  it('each named reason renders the offending value, supported set and server build', () => {
    const unsupported = describeAddonProtocolGateFailure(evaluateAddonProtocolGate(2) as never, {
      ...base,
      protocol: 2,
    });
    expect(unsupported).toBe(
      'Addon handshake protocol 2 is not supported by this server (server 4.1.0, build abc1234) — supported handshake protocol versions: 1'
    );

    const unparseable = describeAddonProtocolGateFailure(evaluateAddonProtocolGate('one') as never, {
      ...base,
      protocol: 'one',
    });
    expect(unparseable).toBe(
      'Addon reported an unparseable protocol value "one" in the mcp_handshake response — server 4.1.0 (build abc1234) supports handshake protocol versions: 1'
    );
  });
});

describe('GodotConnection handshake protocol gate (SEE-1694 §SPEC-102)', () => {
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

  it('handshake result without protocol field: ready — in-service addon zero breakage', async () => {
    const bridge = await startFakeBridge({ addon_version: '4.1.0' });
    wss = bridge.wss;
    connection = new GodotConnection({ host: '127.0.0.1', port: bridge.port, autoReconnect: false });
    await connection.connect();
    expect(connection.isConnected).toBe(true);
    expect(connection.getDiagnostics().currentState).toBe('connected');
  });

  it('protocol 1: ready', async () => {
    const bridge = await startFakeBridge({ addon_version: '4.1.0', protocol: 1 });
    wss = bridge.wss;
    connection = new GodotConnection({ host: '127.0.0.1', port: bridge.port, autoReconnect: false });
    await connection.connect();
    expect(connection.isConnected).toBe(true);
    expect(connection.getDiagnostics().currentState).toBe('connected');
  });

  it('protocol 2: named failure, never ready, error carries addon version and build sha', async () => {
    const bridge = await startFakeBridge({ addon_version: '4.1.0', protocol: 2 });
    wss = bridge.wss;
    connection = new GodotConnection({ host: '127.0.0.1', port: bridge.port, autoReconnect: false });
    const error = await connection.connect().then(
      () => null,
      (e: Error) => e
    );
    expect(error).toMatchObject({ name: 'GodotAddonIncompatibleError', reason: 'unsupported_protocol', addonVersion: '4.1.0' });
    expect((error as Error).message).toContain(connection!.getDiagnostics().serverBuildSha);
    expect(connection.isConnected).toBe(false);
    expect(connection.getDiagnostics().currentState).not.toBe('connected');
  });

  it('unparseable protocol: named failure, never ready, error carries addon version and build sha', async () => {
    const bridge = await startFakeBridge({ addon_version: '4.1.0', protocol: 'one' });
    wss = bridge.wss;
    connection = new GodotConnection({ host: '127.0.0.1', port: bridge.port, autoReconnect: false });
    const error = await connection.connect().then(
      () => null,
      (e: Error) => e
    );
    expect(error).toMatchObject({ name: 'GodotAddonIncompatibleError', reason: 'unparseable_protocol', addonVersion: '4.1.0' });
    expect((error as Error).message).toContain(connection!.getDiagnostics().serverBuildSha);
    expect(connection.isConnected).toBe(false);
    expect(connection.getDiagnostics().currentState).not.toBe('connected');
  });
});
