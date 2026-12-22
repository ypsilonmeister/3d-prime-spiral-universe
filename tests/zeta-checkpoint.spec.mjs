// Tests for Issue #22: shrinking N restarts from sparse checkpoints of the zero sum.
// Runs in Node (no browser): worker.js is executed in a child Node process with a stubbed `self`.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HARNESS = fileURLToPath(new URL('./helpers/worker-zeta-checkpoint-harness.mjs', import.meta.url));
const MAX = 4001;
const MAX2 = 2001;

test.describe('worker zeta checkpoints', () => {
    let out;
    test.beforeAll(() => {
        out = JSON.parse(execFileSync(process.execPath, ['--no-warnings', HARNESS, String(MAX), String(MAX2)],
            { encoding: 'utf8', maxBuffer: 1 << 24 }));
    });

    const expectExact = (results) => {
        for (const r of results) {
            expect(r.rawBitEqual, `raw N=${r.N}`).toBe(true);
            expect(r.offsetsBitEqual, `offsets N=${r.N}`).toBe(true);
        }
    };

    test('shrinking N restarts from the largest checkpoint and stays bit-exact', () => {
        // 1000 -> 600 -> 650 -> 600 -> 350 -> 1000 -> 900 -> 150
        expect(out.shrink.map(r => r.startK)).toEqual([0, 600, 600, 600, 200, 1000, 800, 0]);
        expect(out.shrink.map(r => r.recomputed)).toEqual([true, false, true, false, true, false, true, true]);
        expectExact(out.shrink);
    });

    test('a short increment from a checkpoint stays on the synchronous path', () => {
        expect(out.fastPath).toMatchObject({ N: 410, startK: 400, recomputed: true, progressCount: 0 });
        expectExact([out.fastPath]);
    });

    test('a checkpoint crossed on the synchronous path is saved', () => {
        // 190 -> 205 -> 195 -> 200
        expect(out.boundary.map(r => r.startK)).toEqual([0, 190, 0, 200]);
        expect(out.boundary.map(r => r.recomputed)).toEqual([true, true, true, false]);
        expectExact(out.boundary);
    });

    test('checkpoints passed before a cancel or supersede remain usable', () => {
        expect(out.cancel.stray).toBe(0);
        expect(out.cancel.after.map(r => r.startK)).toEqual([400, 200]);
        expectExact(out.cancel.after);
        expect(out.supersede.stray).toBe(0);
        expect(out.supersede.result).toMatchObject({ N: 250, startK: 200 });
        expectExact([out.supersede.result]);
    });

    test('amplitude/spacing changes after a checkpoint restore only renormalize', () => {
        expect(out.renormalized.map(r => r.startK)).toEqual([600, 600, 600]);
        expect(out.renormalized.map(r => r.recomputed)).toEqual([false, false, false]);
        expectExact(out.renormalized);
    });

    test('mutating returned arrays does not corrupt the cache or checkpoints', () => {
        expectExact(out.poisoned);
    });

    test('init discards checkpoints', () => {
        expect(out.reinit).toMatchObject({ N: 300, startK: 0, recomputed: true, len: MAX2 });
        expectExact([out.reinit]);
    });
});
