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

  it('persistent gate refusals escalate the reconnect delay along RECONNECT_DELAYS (§SPEC-028)', async () => {
    const bridge = await startFakeBridge({ addon_version: '5.0.0' });
    wss = bridge.wss;
    connection = new GodotConnection({ host: '127.0.0.1', port: bridge.port, autoReconnect: true });
    const delays: number[] = [];
    connection.on('reconnecting', ({ delay }: { delay: number }) => delays.push(delay));

    await connection.connect().catch(() => {});
    // 真实时钟等待前三个重连排程：1s + 2s + 4s —— 旧实现恒停第一档（三次都
    // 是 1000），修复后沿既有退避序列递增。
    await waitForEvent(connection, 'reconnecting', 4000);
    await waitForEvent(connection, 'reconnecting', 6000);
    await waitForEvent(connection, 'reconnecting', 10000);
    expect(delays).toEqual([1000, 2000, 4000]);
  }, 25_000);

  it('recovered addon becomes ready and a later refusal restarts the escalation', async () => {
    let answer = '5.0.0';
    const holder: { socket: WsSocket | null } = { socket: null };
    const bridge = await startFakeBridge({ addon_version: '5.0.0' });
    // 让桥的握手应答可变、并可在就绪后主动断开以触发下一轮重连。
    bridge.wss.removeAllListeners('connection');
    bridge.wss.on('connection', (socket: WsSocket) => {
      holder.socket = socket;
      socket.on('message', (raw) => {
        let msg: { id: string; command: string } | undefined;
        try {
          msg = JSON.parse(raw.toString());
        } catch {
          return;
        }
        if (msg && msg.command === 'mcp_handshake') {
          socket.send(JSON.stringify({ id: msg.id, status: 'success', result: { addon_version: answer } }));
        }
      });
    });
    wss = bridge.wss;
    connection = new GodotConnection({ host: '127.0.0.1', port: bridge.port, autoReconnect: true });

    await connection.connect().catch(() => {});
    await waitForEvent(connection, 'reconnecting', 4000);

    answer = '4.9.9';
    await waitForEvent(connection, 'connected', 5000);
    expect(connection.isConnected).toBe(true);
    expect(connection.getDiagnostics().currentState).toBe('connected');

    // 再次变回不兼容并由桥断开触发重连：门禁拒绝计数已因恢复兼容清零——
    // 第一轮门禁拒绝仍落第一档（若不清零会从累计档位继续），随后递增。
    answer = '5.0.0';
    const delaysAfterRecovery: number[] = [];
    connection.on('reconnecting', ({ delay }: { delay: number }) => delaysAfterRecovery.push(delay));
    holder.socket?.close();
    await waitForEvent(connection, 'reconnecting', 4000);
    await waitForEvent(connection, 'reconnecting', 5000);
    await waitForEvent(connection, 'reconnecting', 6000);
    expect(delaysAfterRecovery).toEqual([1000, 1000, 2000]);
  }, 30_000);

  it('gate-failure logs ride the rate-limited channel, not per-reconnect error lines', async () => {
    const { logger } = await import('../../utils/logger.js');
    const bridge = await startFakeBridge({ addon_version: '5.0.0' });
    wss = bridge.wss;
    connection = new GodotConnection({ host: '127.0.0.1', port: bridge.port, autoReconnect: true });

    await connection.connect().catch(() => {});
    await waitForEvent(connection, 'reconnecting', 4000);
    await waitForEvent(connection, 'reconnecting', 6000);
    await waitForEvent(connection, 'reconnecting', 10000);

    const rateLimitedCalls = vi.mocked(logger.warningRateLimited).mock.calls;
    const gateRefusals = rateLimitedCalls.filter((c) => c[0] === 'addon-gate-refusal');
    // 三次拒绝都走限流通道；限流器（logger.ts 既有机制）保证实际 stderr 行数
    // 有上界，不随重连次数线性增长。
    expect(gateRefusals.length).toBe(3);
    const plainGateErrors = vi.mocked(logger.error).mock.calls.filter(
      (c) => typeof c[0] === 'string' && c[0].includes('Addon version gate')
    );
    expect(plainGateErrors.length).toBe(0);
  }, 25_000);
});
