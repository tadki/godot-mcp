// Step definitions for the SEE-1677 S0 handshake-gate scenarios.
// The bridge is a throwaway WS stub answering mcp_handshake with a scripted
// result; every step binds a deterministic assertion (gqt rule: no
// observe-only steps; --strict makes pending fail).
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { After, Given, Then, When } from '@cucumber/cucumber';
import { register } from 'tsx/esm/api';
import { WebSocketServer, type WebSocket as WsSocket } from 'ws';

// cucumber v12 loads step TS via Node strip-types, which does NOT remap the
// NodeNext .js specifiers inside server/src — register tsx's loader for the
// one import that needs it, then unregister immediately (the registration is
// needed only while this module graph loads).
const unregisterTsx = register();
const websocketModule = (await import('../../src/connection/websocket.ts')) as typeof import('../../src/connection/websocket.ts');
const { GodotConnection } = websocketModule;
unregisterTsx();

const RECONNECT_BUDGET_MS = 5_000;

interface World {
    bridgePort?: number;
    wss?: WebSocketServer;
    connection?: GodotConnection;
    connectOutcome?: 'resolved' | Error;
    connectedEmitted?: boolean;
}

// The bridge stub MUST be tracked on the world: an unclosed WebSocketServer
// keeps the event loop alive past the cucumber summary.
async function startBridge(w: World, handshakeResult: Record<string, string>): Promise<void> {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await once(wss, 'listening');
    w.wss = wss;
    wss.on('connection', (socket: WsSocket) => {
        socket.on('message', (raw) => {
            let msg: { id: string; command: string } | undefined;
            try {
                msg = JSON.parse(raw.toString());
            } catch {
                return;
            }
            if (msg && msg.command === 'mcp_handshake') {
                socket.send(JSON.stringify({ id: msg.id, status: 'success', result: handshakeResult }));
            }
        });
    });
    w.bridgePort = (wss.address() as AddressInfo).port;
}

After(async function () {
    const w = this as World;
    w.connection?.disconnect();
    w.connection = undefined;
    if (w.wss) {
        for (const client of w.wss.clients) client.terminate();
        await new Promise<void>((resolve) => w.wss!.close(() => resolve()));
        w.wss = undefined;
    }
});

Given('a fake godot bridge answering addon_version {string}', async function (version: string) {
    await startBridge(this as World, { addon_version: version });
});

Given('a fake godot bridge answering addon_version {string} and protocol {int}', async function (version: string, protocol: number) {
    await startBridge(this as World, { addon_version: version, protocol });
});

Given('a fake godot bridge answering addon_version {string} and protocol {string}', async function (version: string, protocol: string) {
    await startBridge(this as World, { addon_version: version, protocol });
});

Given('a fake godot bridge answering without addon_version', async function () {
    await startBridge(this as World, { godot_version: '4.6.2' });
});

When('the server connects', async function () {
    const w = this as World;
    w.connectedEmitted = false;
    w.connection = new GodotConnection({ host: '127.0.0.1', port: w.bridgePort!, autoReconnect: true });
    w.connection.on('connected', () => {
        w.connectedEmitted = true;
    });
    w.connectOutcome = await w.connection.connect().then(
        () => 'resolved' as const,
        (error: Error) => error
    );
});

Then('the connection is ready', function () {
    const w = this as World;
    assert.equal(w.connectOutcome, 'resolved');
    assert.equal(w.connection!.isConnected, true);
    assert.equal(w.connection!.getDiagnostics().currentState, 'connected');
});

Then('a {string} event was emitted', function (event: string) {
    assert.equal(event, 'connected');
    assert.equal((this as World).connectedEmitted, true);
});

Then('the connect attempt fails named {string} with reason {string}', function (name: string, reason: string) {
    const outcome = (this as World).connectOutcome;
    assert.ok(outcome instanceof Error, `connect resolved instead of failing named ${name}`);
    const error = outcome as Error & { name?: string; reason?: string };
    assert.equal(error.name, name);
    assert.equal(error.reason, reason);
});

Then('the connection never became ready', function () {
    const w = this as World;
    assert.notEqual(w.connectedEmitted, true);
    assert.notEqual(w.connection!.getDiagnostics().currentState, 'connected');
});

Then('the connection schedules a reconnect with the existing backoff', async function () {
    const connection = (this as World).connection!;
    await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
            connection.off('reconnecting', handler);
            reject(new Error('no reconnecting event within budget'));
        }, RECONNECT_BUDGET_MS);
        const handler = () => {
            clearTimeout(timer);
            resolve();
        };
        connection.once('reconnecting', handler);
    });
});

Then('the connection diagnostics carry a non-empty server build sha', function () {
    const sha = (this as World).connection!.getDiagnostics().serverBuildSha;
    assert.equal(typeof sha, 'string');
    assert.ok(sha.length > 0, 'serverBuildSha must be a non-empty string');
});
