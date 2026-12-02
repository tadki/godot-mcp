// SEE-1677 §SPEC-008 (rework-2 hardener) — StrykerJS killer face for the new
// gate-refusal state fields (stryker.see1677-r2.json mutate list): the proxy
// must boot with the refusal flag DOWN and no refusal details. These initial
// values are the baseline every downstream gate decision reads; a flipped
// initializer would gate every call from the first tick (the control scenario
// of test_see1677_gate_refusal_proxy.mjs would go red downstream). Vitest
// isolates the module registry per file, so this import sees pristine state.
import { describe, expect, test } from 'vitest';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const LAUNCH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const { S } = await import(pathToFileURL(path.join(LAUNCH, 'proxy', 'state.mjs')).href);

describe('SEE-1677 §SPEC-032: proxy boots with the gate-refusal state clear', () => {
    test('addonGateRefused starts false — no call may be gated before any CLI stderr', () => {
        expect(S.addonGateRefused).toBe(false);
    });

    test('addonGateDetails starts null — no refusal details exist before a gate line', () => {
        expect(S.addonGateDetails).toBeNull();
    });
});
