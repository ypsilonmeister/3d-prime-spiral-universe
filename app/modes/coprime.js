// Coprime Lattice Mode plugin (Issue #42)
//
// Lays the particles out as the integer cube [1, M]^3 (or the square [1, M]^2 in the 2D slice view)
// and lights up the points whose coordinates have gcd 1 — the lattice points visible from the origin.
// Their density tends to 1/ζ(3) in 3D and to 6/π² in 2D. 6/π² is transcendental (π is);
// ζ(3) is only known to be irrational (Apéry, 1978) — its transcendence is an open problem.
//
// In this mode particle i is a lattice point, not the integer i + 1, so every size stays below the
// shader's label threshold (50) and no digit label is drawn.

import * as THREE from 'three';
import { state } from '../state.js';
import { clearAboveActive } from '../render/particles.js';
import { cancelPendingZetaRequests } from '../worker-client.js';
import { getElement } from '../ui/panels.js';
import { gcd, coprimeDensityLimit, eulerPartialProduct } from '../../shared/arithmetic.js';

const MAX_SIDE_3D = 68;   // 68^3 = 314,432 ≤ 320,000
const MAX_SIDE_2D = 256;  // 256^2 = 65,536 — keeps the plane readable

// 3D is dense (~83% of 314k points lit) and blended additively, so it stays small and dim to avoid
// washing out to white; the 2D plane can afford bigger, brighter points.
const SIZE_COPRIME_3D = 12.0;
const SIZE_OTHER_3D = 6.0;
const SIZE_COPRIME_2D = 24.0;
const SIZE_OTHER_2D = 12.0;

function sideFor(count, dim) {
    const root = dim === 3 ? Math.cbrt(count) : Math.sqrt(count);
    let M = Math.max(1, Math.floor(root));
    while ((M + 1) ** dim <= count) M++;
    while (M > 1 && M ** dim > count) M--;
    return Math.min(M, dim === 3 ? MAX_SIDE_3D : MAX_SIDE_2D);
}

// Coordinates (1-based) of particle i in [1, M]^dim.
function coordsOf(i, M) {
    const a = (i % M) + 1;
    const b = (Math.floor(i / M) % M) + 1;
    const c = Math.floor(i / (M * M)) + 1;
    return [a, b, c];
}

export function applyCoprimeLayout() {
    const dim = state.coprimeDim;
    const M = sideFor(state.activePointCount, dim);
    const used = M ** dim;
    // Keep the overall extent about the same in 2D and 3D.
    const s = state.currentSpacing * MAX_SIDE_3D / M;
    const half = (M + 1) / 2;

    const cols = state.geometry.attributes.customColor.array;
    const sizes = state.geometry.attributes.size.array;
    const color = new THREE.Color();
    const on = new THREE.Color().setHSL(0.5, 1.0, dim === 3 ? 0.32 : 0.55);
    const off = new THREE.Color().setHSL(0.85, 0.6, dim === 3 ? 0.28 : 0.38);
    const sizeOn = dim === 3 ? SIZE_COPRIME_3D : SIZE_COPRIME_2D;
    const sizeOff = dim === 3 ? SIZE_OTHER_3D : SIZE_OTHER_2D;

    let count = 0;
    for (let i = 0; i < used; i++) {
        const [a, b, c] = coordsOf(i, M);
        const g = dim === 3 ? gcd(gcd(a, b), c) : gcd(a, b);
        const isCoprime = g === 1;
        if (isCoprime) count++;

        state.baseTargetPositions[i * 3]     = (a - half) * s;
        state.baseTargetPositions[i * 3 + 1] = (b - half) * s;
        state.baseTargetPositions[i * 3 + 2] = dim === 3 ? (c - half) * s : 0;

        color.copy(isCoprime ? on : off);
        cols[i * 3] = color.r; cols[i * 3 + 1] = color.g; cols[i * 3 + 2] = color.b;
        sizes[i] = isCoprime ? sizeOn : sizeOff;
    }

    const lim = Math.max(state.activePointCount, state._maxRenderedCount);
    for (let i = used; i < lim; i++) {
        state.baseTargetPositions[i * 3] = 0;
        state.baseTargetPositions[i * 3 + 1] = 0;
        state.baseTargetPositions[i * 3 + 2] = 0;
        sizes[i] = 0.0;
    }
    for (let i = 0; i < lim * 3; i++) state.targetPositions[i] = state.baseTargetPositions[i];
    state.lerpActive = true;

    clearAboveActive();
    state.geometry.attributes.customColor.needsUpdate = true;
    state.geometry.attributes.size.needsUpdate = true;

    state.coprimeInfo = {
        dim, M, total: used, count,
        density: count / used,
        limit: coprimeDensityLimit(dim),
        eulerP: state.coprimeEulerP,
        euler: eulerPartialProduct(dim, state.coprimeEulerP, state.isPrimeArray),
    };
    renderCoprimeHUD();
}

export function updateCoprimeEuler() {
    const info = state.coprimeInfo;
    if (!info) return;
    info.eulerP = state.coprimeEulerP;
    info.euler = eulerPartialProduct(info.dim, state.coprimeEulerP, state.isPrimeArray);
    renderCoprimeHUD();
}

function signed(x, digits) {
    return (x >= 0 ? '+' : '−') + Math.abs(x).toFixed(digits);
}

function row(label, value, cls = '') {
    return `<div class="explicit-hud-row ${cls}"><span>${label}</span><span class="explicit-hud-val">${value}</span></div>`;
}

export function renderCoprimeHUD() {
    const hud = getElement('coprime-hud');
    const info = state.coprimeInfo;
    if (!hud) return;
    if (!info) { hud.innerHTML = ''; return; }
    const is3 = info.dim === 3;
    const box = is3 ? `[1, ${info.M}]³` : `[1, ${info.M}]²`;
    const theory = is3 ? '1/ζ(3)' : '6/π²';
    const cond = is3 ? 'gcd(a, b, c) = 1' : 'gcd(a, b) = 1';
    const note = is3
        ? 'ζ(3) は無理数（Apéry, 1978）。超越数かどうかは未解決。'
        : 'π は超越数（Lindemann, 1882）なので 6/π² も超越数。';
    hud.innerHTML =
        `<div class="explicit-hud-head">${box} — ${info.total.toLocaleString()} 点</div>` +
        row(`実測密度（${cond}）`, info.density.toFixed(6), 'primary') +
        row(`理論値 ${theory}`, info.limit.toFixed(6)) +
        row('差（実測 − 理論）', signed(info.density - info.limit, 6)) +
        `<div class="explicit-hud-sample">` +
        row(`オイラー部分積 Π<sub>p≤${info.eulerP}</sub>(1 − p<sup>−${info.dim}</sup>)`, info.euler.toFixed(6)) +
        row('差（部分積 − 理論）', signed(info.euler - info.limit, 6)) +
        `</div>` +
        `<div style="opacity:.7;margin-top:4px;">${note}</div>`;
}

export const coprimeMode = {
    id: 'coprime',
    kind: 'owner',
    incompatibleOverlays: ['zeta', 'ntl'],
    enter() {
        state.coprimeModeActive = true;
        cancelPendingZetaRequests();
        applyCoprimeLayout();
    },
    exit() {
        state.coprimeModeActive = false;
        state.coprimeInfo = null;
        renderCoprimeHUD();
    },
    onCountChange() {
        if (state.coprimeModeActive) applyCoprimeLayout();
    }
};
