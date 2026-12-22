// PrimeCrystal compute worker
// Handles long-running number theory computations off the main thread:
//   - Sieve of Eratosthenes (primes + gaps)
//   - Number Theoretic tables (d, sigma, omega, mu, phi)
//   - Riemann zeta wave offsets

// Riemann zeta zeros and number-theory primitives are shared with the main
// thread and sub-apps via shared/ — single source of truth, no drift.
import { ZETA_ZEROS_1000 as ZETA_ZEROS } from './shared/zeta-zeros-1000.js';
import { buildSieve } from './shared/sieve.js';
import { computeNtlTables } from './shared/arithmetic.js';
import {
    buildZetaDenom, buildLnSqrtCaches, accumulateZeroSumPsi,
    maxAbs as maxAbsOf, zetaNormScale, scaleInto,
    buildPsiTables, computeExplicitBase, computeExplicitRecon, logSpacedSamples,
} from './shared/explicit-formula.js';

const ZETA_CHUNK_K = 20;
const ZETA_PARTIAL_MIN_MS = 350;       // D3 lower bound (350-450ms)
const ZETA_PARTIAL_TARGET_MS = 390;    // Target interval inside D3 [350, 450]
const ZETA_PARTIAL_MAX_SLICE_MS = 160; // Cap sub-steps so CPU jitter does not exceed 450ms

const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

let MAX = 0;
let _lnCache = null;
let _sqrtCache = null;
let _zetaDenom = null;
// Cache of the unnormalized zero sum:
//   N:      exact number of zeros accumulated into S (k = 0..N-1)
//   S:      Float64Array(MAX), positive partial sum (raw = -2S)
//   raw:    Float32Array(MAX) | null (materialized lazily when emitting results)
//   maxAbs: max |raw[i]| (valid when raw !== null)
// Valid for the current MAX and cached N only; amplitude/spacing never invalidate it.
let _zetaCache = null;
// Sparse checkpoints of the same sum: k -> copy of S over zeros 0..k-1, k a multiple of
// ZETA_CHECKPOINT_K (at most 5 x 8 bytes x MAX). Read-only once stored; always copy before use.
// Shrinking N restarts from one of these instead of subtracting, so results stay bit-exact.
const ZETA_CHECKPOINT_K = 200;
const _zetaCheckpoints = new Map();
// Active chunked zeta job (at most one): { reqId, startK, curK, targetN, amplitude, spacing, S, timerId, lastPartialAt }.
let _zetaJob = null;
let _spf = null;       // smallest-prime-factor table kept for the explicit-formula mode
let _psiTables = null; // buildPsiTables(MAX, _spf), built lazily
let _explicitXs = null; // samples of the latest explicit_base request (xMax, M, xs)

function progress(stage, pct) {
    self.postMessage({ type: 'progress', stage, pct });
}

function cancelZetaJob() {
    if (_zetaJob) {
        if (_zetaJob.timerId !== null) clearTimeout(_zetaJob.timerId);
        _zetaJob = null;
    }
}

function buildSieves(maxPoints) {
    cancelZetaJob();
    MAX = maxPoints;
    
    // ---- Sieve of Eratosthenes ----
    progress('primes', 0);
    const { isPrime, gaps, spf } = buildSieve(MAX);
    progress('primes', 100);
    _spf = spf;
    _psiTables = null;

    // ---- d(n), sigma(n), omega(n), mu(n), phi(n) via shared arithmetic ----
    const { ntl_d, ntl_sigma, ntl_omega, ntl_mu, ntl_phi } = computeNtlTables(MAX, spf, progress);

    // ---- Math caches for zeta ----
    const caches = buildLnSqrtCaches(MAX);
    _lnCache = caches.ln;
    _sqrtCache = caches.sq;
    _zetaDenom = buildZetaDenom(ZETA_ZEROS);
    _zetaCache = null;
    _zetaCheckpoints.clear();

    return {
        isPrime, gaps, ntl_d, ntl_sigma, ntl_omega, ntl_mu, ntl_phi,
    };
}

// Materialize the Float32 raw array and maxAbs from the cached Float64 partial sum S if needed.
function ensureZetaRaw() {
    if (_zetaCache.raw) return;
    const S = _zetaCache.S;
    const rawF32 = new Float32Array(MAX);
    for (let i = 0; i < MAX; i++) rawF32[i] = -2.0 * S[i];
    // Legacy normalization: scale from the Float32-rounded raw values, as before.
    _zetaCache.raw = rawF32;
    _zetaCache.maxAbs = maxAbsOf(rawF32);
}

// Build fresh transferable (normalized, raw) Float32Array copies from _zetaCache without detaching the cache.
function buildZetaTransferBuffers(amplitude, spacing) {
    ensureZetaRaw();
    const raw = new Float32Array(_zetaCache.raw); // copy: the cache must survive the transfer
    const normalized = new Float32Array(MAX);
    scaleInto(normalized, raw, zetaNormScale(_zetaCache.maxAbs, spacing, amplitude));
    return { normalized, raw };
}

// Emit zeta_done from the current _zetaCache (preserving the cache by copying raw before transfer).
// startK = number of zeros reused for this request; recomputed = any zero was added on top of them.
function emitZetaDone(reqId, amplitude, spacing, startK) {
    const { normalized, raw } = buildZetaTransferBuffers(amplitude, spacing);
    // offsets = normalized (backward compatible); rawOffsets = unnormalized sum
    const recomputed = startK < _zetaCache.N;
    self.postMessage(
        { type: 'zeta_done', reqId, N: _zetaCache.N, offsets: normalized, rawOffsets: raw, recomputed, startK },
        [normalized.buffer, raw.buffer]
    );
}

// Emit intermediate zeta_partial snapshot with both offsets and rawOffsets (D3) so main-thread buffers stay consistent.
// Returns { postedAt, buildMs } so the chunk loop can measure actual postMessage intervals and snapshot cost.
function emitZetaPartial(reqId, doneK, targetN, amplitude, spacing) {
    const t0 = nowMs();
    const { normalized, raw } = buildZetaTransferBuffers(amplitude, spacing);
    const postedAt = nowMs();
    self.postMessage(
        { type: 'zeta_partial', reqId, doneK, targetN, offsets: normalized, rawOffsets: raw },
        [normalized.buffer, raw.buffer]
    );
    return { postedAt, buildMs: Math.max(0, postedAt - t0) };
}

// Emit per-request work-relative progress (D4: (doneK - startK) / (targetN - startK) in 0..100).
function emitZetaProgress(reqId, startK, doneK, targetN) {
    const span = targetN - startK;
    const pct = span > 0 ? Math.max(0, Math.min(100, ((doneK - startK) / span) * 100)) : 100;
    self.postMessage({
        type: 'progress',
        stage: 'zeta',
        reqId,
        pct,
        doneK,
        startK,
        targetN,
    });
}

// Add zeros [from, to) to S in ascending order, saving a checkpoint at each multiple of ZETA_CHECKPOINT_K.
function advanceZetaSum(S, from, to) {
    for (let k = from; k < to;) {
        const next = Math.min(to, (Math.floor(k / ZETA_CHECKPOINT_K) + 1) * ZETA_CHECKPOINT_K);
        accumulateZeroSumPsi(S, _lnCache, _sqrtCache, ZETA_ZEROS, _zetaDenom, k, next);
        if (next % ZETA_CHECKPOINT_K === 0 && !_zetaCheckpoints.has(next)) {
            _zetaCheckpoints.set(next, S.slice());
        }
        k = next;
    }
}

// Put the largest restart point <= N (live cache or checkpoint) into _zetaCache and return its zero count.
// The live cache wins a tie: it needs no copy and may already hold raw.
function selectZetaStart(N) {
    const liveK = _zetaCache && _zetaCache.N <= N ? _zetaCache.N : 0;
    let ck = Math.floor(N / ZETA_CHECKPOINT_K) * ZETA_CHECKPOINT_K;
    while (ck > liveK && !_zetaCheckpoints.has(ck)) ck -= ZETA_CHECKPOINT_K;
    if (ck > liveK) {
        _zetaCache = { N: ck, S: _zetaCheckpoints.get(ck).slice(), raw: null, maxAbs: 0 };
    } else if (liveK === 0) {
        _zetaCache = { N: 0, S: new Float64Array(MAX), raw: null, maxAbs: 0 };
    }
    return _zetaCache.N;
}

// Computes zeta offsets for N zeros:
//   raw        = -sum_{k<=N} 2Re(x^rho_k/rho_k) at x = i+1 (unnormalized, Float32Array; fresh copy each call
//                because it is transferred to the main thread)
//   normalized = raw scaled so max|.| = spacing*8*amplitude (the legacy visual offsets)
//   recomputed = whether this request added any zero to the sum; false when only normalization was redone.
//   startK     = number of zeros reused from the cache or a checkpoint.
// The zero sum is cached: amplitude/spacing changes only redo the normalization. Otherwise the sum restarts
// from the largest point <= N among the cached partial sum (including one committed before a cancellation)
// and the checkpoints. N=0 discards both.
// Large increments run in chunks of ZETA_CHUNK_K via setTimeout(0) so zeta_cancel, newer zeta requests,
// and explicit_* requests can preempt promptly.
function startZetaComputation(reqId, rawN, amplitude, spacing) {
    cancelZetaJob();
    const N = Math.max(0, Math.min(Math.floor(rawN) || 0, _zetaDenom ? _zetaDenom.length : 0));

    if (N === 0) {
        _zetaCache = null;
        _zetaCheckpoints.clear();
        const normalized = new Float32Array(MAX);
        const raw = new Float32Array(MAX);
        self.postMessage(
            { type: 'zeta_done', reqId, N: 0, offsets: normalized, rawOffsets: raw, recomputed: false, startK: 0 },
            [normalized.buffer, raw.buffer]
        );
        return;
    }

    const startK = selectZetaStart(N);
    if (startK === N) {
        emitZetaDone(reqId, amplitude, spacing, startK);
        return;
    }
    const S = _zetaCache.S;

    // Fast path: single chunk completes synchronously without emitting progress (D4).
    if (N - startK <= ZETA_CHUNK_K) {
        advanceZetaSum(S, startK, N);
        _zetaCache = { N, S, raw: null, maxAbs: 0 };
        emitZetaDone(reqId, amplitude, spacing, startK);
        return;
    }

    // Chunked async path: preserve completed chunks in _zetaCache after each step.
    const job = {
        reqId,
        startK,
        curK: startK,
        targetN: N,
        amplitude,
        spacing,
        S,
        timerId: null,
        lastPartialAt: null,
        msPerZero: 0,
        emitCostMs: 0,
    };
    _zetaJob = job;

    // Emit initial 0% progress immediately so the UI shows feedback without waiting for chunk 1.
    emitZetaProgress(reqId, startK, startK, N);
    if (_zetaJob !== job) return;

    const shouldEmitPartial = (now) => (
        job.lastPartialAt === null || (now - job.lastPartialAt) >= ZETA_PARTIAL_MIN_MS
    );

    const pickSubStep = (chunkRem) => {
        // First chunk runs full ZETA_CHUNK_K (D3: emit first chunk immediately) and calibrates msPerZero.
        if (job.lastPartialAt === null || job.msPerZero <= 0) return chunkRem;
        const elapsed = nowMs() - job.lastPartialAt;
        const decisionTarget = Math.max(ZETA_PARTIAL_MIN_MS + 5, ZETA_PARTIAL_TARGET_MS - job.emitCostMs);
        const remMs = decisionTarget - elapsed;
        if (remMs <= job.msPerZero * 1.5) return 1;
        const sliceBudgetMs = Math.min(ZETA_PARTIAL_MAX_SLICE_MS, remMs * 0.7);
        const fitK = Math.floor(sliceBudgetMs / job.msPerZero);
        return Math.max(1, Math.min(chunkRem, fitK));
    };

    const recordPartial = ({ postedAt, buildMs }) => {
        job.lastPartialAt = postedAt;
        job.emitCostMs = job.emitCostMs > 0 ? (job.emitCostMs * 0.5 + buildMs * 0.5) : buildMs;
    };

    const runChunk = () => {
        if (_zetaJob !== job) return;
        job.timerId = null;

        const chunkEnd = Math.min(job.curK + ZETA_CHUNK_K, job.targetN);
        while (job.curK < chunkEnd) {
            const subK = pickSubStep(chunkEnd - job.curK);
            const kNext = job.curK + subK;
            const t0 = nowMs();
            advanceZetaSum(job.S, job.curK, kNext);
            const dt = nowMs() - t0;
            job.curK = kNext;

            // Commit intermediate state immediately (raw: null prevents reusing stale Float32 buffers).
            _zetaCache = { N: kNext, S: job.S, raw: null, maxAbs: 0 };

            if (dt > 0) {
                const sample = dt / subK;
                job.msPerZero = job.msPerZero > 0 ? (job.msPerZero * 0.6 + sample * 0.4) : sample;
            }

            if (job.curK >= job.targetN) {
                _zetaJob = null;
                emitZetaDone(job.reqId, job.amplitude, job.spacing, job.startK);
                return;
            }

            // Check mid-chunk so real postMessage intervals stay within D3's 350-450ms window.
            if (job.lastPartialAt !== null && shouldEmitPartial(nowMs())) {
                emitZetaProgress(job.reqId, job.startK, job.curK, job.targetN);
                if (_zetaJob !== job) return;
                recordPartial(emitZetaPartial(job.reqId, job.curK, job.targetN, job.amplitude, job.spacing));
                if (_zetaJob !== job) return;
                job.timerId = setTimeout(runChunk, 0);
                return;
            }
        }

        emitZetaProgress(job.reqId, job.startK, job.curK, job.targetN);
        if (_zetaJob !== job) return;
        if (shouldEmitPartial(nowMs())) {
            recordPartial(emitZetaPartial(job.reqId, job.curK, job.targetN, job.amplitude, job.spacing));
            if (_zetaJob !== job) return;
        }
        job.timerId = setTimeout(runChunk, 0);
    };

    job.timerId = setTimeout(runChunk, 0);
}

self.onmessage = (e) => {
    const msg = e.data;
    if (msg.type === 'init') {
        const tables = buildSieves(msg.maxPoints);
        self.postMessage({
            type: 'init_done',
            isPrime:   tables.isPrime,
            gaps:      tables.gaps,
            ntl_d:     tables.ntl_d,
            ntl_sigma: tables.ntl_sigma,
            ntl_omega: tables.ntl_omega,
            ntl_mu:    tables.ntl_mu,
            ntl_phi:   tables.ntl_phi,
        }, [
            tables.isPrime.buffer, tables.gaps.buffer,
            tables.ntl_d.buffer, tables.ntl_sigma.buffer,
            tables.ntl_omega.buffer, tables.ntl_mu.buffer,
            tables.ntl_phi.buffer,
        ]);
    } else if (msg.type === 'explicit_base') {
        // Measured fluctuation (psi1 or psi) and RH-assumed bound at M log-spaced samples in [2, xMax].
        if (!_psiTables) _psiTables = buildPsiTables(MAX, _spf);
        const xMax = Math.min(msg.xMax, MAX);
        const formulaKind = msg.formulaKind === 'psi' ? 'psi' : 'psi1';
        const base = computeExplicitBase(xMax, msg.M, _psiTables, formulaKind);
        _explicitXs = { xMax, M: msg.M, xs: base.xs };
        // xs stays cached for explicit_recon, so transfer a copy (a transferred buffer would be detached here).
        const out = { ...base, xs: new Float64Array(base.xs) };
        self.postMessage({ type: 'explicit_done', kind: 'base', reqId: msg.reqId, ...out },
            [out.xs.buffer, out.meas.buffer, out.bound.buffer]);
    } else if (msg.type === 'explicit_recon') {
        const xMax = Math.min(msg.xMax, MAX);
        const formulaKind = msg.formulaKind === 'psi' ? 'psi' : 'psi1';
        const xs = _explicitXs && _explicitXs.xMax === xMax && _explicitXs.M === msg.M
            ? _explicitXs.xs : logSpacedSamples(2, xMax, msg.M);
        const recon = computeExplicitRecon(xs, msg.N, ZETA_ZEROS, formulaKind, _zetaDenom);
        self.postMessage({ type: 'explicit_done', kind: 'recon', reqId: msg.reqId, recon }, [recon.buffer]);
    } else if (msg.type === 'zeta_cancel') {
        cancelZetaJob();
    } else if (msg.type === 'zeta') {
        startZetaComputation(msg.reqId, msg.N, msg.amplitude, msg.spacing);
    }
};
