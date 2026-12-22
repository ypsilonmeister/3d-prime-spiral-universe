// Runs worker.js in plain Node with a stubbed `self` to test zeta checkpoints (Issue #22):
//   - shrinking N restarts from the largest checkpoint (every 200 zeros) or the live cache
//   - rawOffsets / offsets are bit-equal with a from-zero computation
//   - N=0 and init discard the checkpoints; cancel / supersede keep the ones already passed
// Usage: node worker-zeta-checkpoint-harness.mjs <maxPoints> <secondMaxPoints>
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const MAX = +process.argv[2] || 4001;
const MAX2 = +process.argv[3] || 2001;
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const { ZETA_ZEROS_1000 } = await import(join(root, 'shared/zeta-zeros-1000.js'));
const { buildLnSqrtCaches, buildZetaDenom, accumulateZeroSumPsi, maxAbs, zetaNormScale, scaleInto } =
    await import(join(root, 'shared/explicit-formula.js'));

let onPost = null;  // listener of the current request
let watch = null;   // observes every message, independent of onPost
globalThis.self = {
    postMessage: (m) => {
        if (watch) watch(m);
        if (onPost) onPost(m);
    },
};

await import(join(root, 'worker.js'));
const init = (maxPoints) => self.onmessage({ data: { type: 'init', maxPoints } });
init(MAX);

const AMP = 1.5;
const SPACING = 4.0;

// From-zero reference partial sums, memoized per (max, N).
const sums = new Map();
function referenceResult(max, N, amplitude, spacing) {
    const key = `${max}:${N}`;
    if (!sums.has(key)) {
        const { ln, sq } = buildLnSqrtCaches(max);
        const S = new Float64Array(max);
        accumulateZeroSumPsi(S, ln, sq, ZETA_ZEROS_1000, buildZetaDenom(ZETA_ZEROS_1000), 0, N);
        sums.set(key, S);
    }
    const S = sums.get(key);
    const raw = new Float32Array(max);
    for (let i = 0; i < max; i++) raw[i] = -2.0 * S[i];
    const offsets = new Float32Array(max);
    scaleInto(offsets, raw, zetaNormScale(maxAbs(raw), spacing, amplitude));
    return { raw, offsets };
}

function arraysBitEqual(a, b) {
    if (a.length !== b.length) return false;
    const va = new Uint32Array(a.buffer, a.byteOffset, a.length);
    const vb = new Uint32Array(b.buffer, b.byteOffset, b.length);
    for (let i = 0; i < va.length; i++) if (va[i] !== vb[i]) return false;
    return true;
}

let nextReqId = 1;

// Sends one zeta request and resolves with a summary of its zeta_done. `poison` overwrites the
// returned arrays afterwards, so a later request fails if the worker still shares them.
function request(N, { amplitude = AMP, spacing = SPACING, max = MAX, poison = false } = {}) {
    const reqId = nextReqId++;
    return new Promise((resolve) => {
        let progressCount = 0;
        onPost = (m) => {
            if (m.reqId !== reqId) return;
            if (m.type === 'progress') progressCount++;
            if (m.type !== 'zeta_done') return;
            onPost = null;
            const ref = referenceResult(max, m.N, amplitude, spacing);
            const res = {
                N: m.N,
                startK: m.startK,
                recomputed: m.recomputed,
                progressCount,
                len: m.rawOffsets.length,
                rawBitEqual: arraysBitEqual(m.rawOffsets, ref.raw),
                offsetsBitEqual: arraysBitEqual(m.offsets, ref.offsets),
            };
            if (poison) {
                m.rawOffsets.fill(NaN);
                m.offsets.fill(NaN);
            }
            resolve(res);
        };
        self.onmessage({ data: { type: 'zeta', reqId, N, amplitude, spacing } });
    });
}

// Starts 0 -> 1000 and runs `interrupt` at the first progress with doneK >= 420.
// Returns the number of messages the old request posted after that.
async function interruptAt420(interrupt) {
    await request(0);
    const reqId = nextReqId++;
    let stray = 0;
    const result = await new Promise((resolve) => {
        let interrupted = false;
        watch = (m) => {
            if (m.reqId !== reqId) return;
            if (interrupted) {
                stray++;
            } else if (m.type === 'progress' && m.doneK >= 420) {
                interrupted = true;
                resolve(interrupt());
            }
        };
        self.onmessage({ data: { type: 'zeta', reqId, N: 1000, amplitude: AMP, spacing: SPACING } });
    });
    await new Promise((r) => setTimeout(r, 80));
    watch = null;
    return { stray, result };
}

async function sequence(Ns) {
    const out = [];
    for (const N of Ns) out.push(await request(N));
    return out;
}

const shrink = await sequence([0, 1000, 600, 650, 600, 350, 1000, 900, 150]);
shrink.shift();
const fastPath = await request(410);
await request(0);
const boundary = await sequence([190, 205, 195, 200]);

const cancelled = await interruptAt420(() => {
    self.onmessage({ data: { type: 'zeta_cancel' } });
});
const afterCancel = await sequence([410, 250]);

const superseded = await interruptAt420(() => request(250));

await request(0);
await request(1000);
const renormalized = [
    await request(600),                                   // restored from a checkpoint (raw not built yet)
    await request(600, { amplitude: 2.5 }),
    await request(600, { amplitude: 0.7, spacing: 6.0 }), // raw already materialized
];

const poisoned = [];
for (const N of [600, 600, 650, 600, 1000]) poisoned.push(await request(N, { poison: true }));

init(MAX2);
const reinit = await request(300, { max: MAX2 });

console.log(JSON.stringify({
    shrink,
    fastPath,
    boundary,
    cancel: { stray: cancelled.stray, after: afterCancel },
    supersede: superseded,
    renormalized,
    poisoned,
    reinit,
}));
