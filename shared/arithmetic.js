// Number-theoretic and arithmetic functions

export function padicValuation(n, p) {
    if (n === 0) return Infinity;
    if (p <= 1) return 0; // guard against infinite loops
    let v = 0;
    while (n % p === 0) {
        n = (n / p) | 0;
        v++;
    }
    return v;
}

export function padicNorm(n, p) {
    const v = padicValuation(n, p);
    return v === Infinity ? 0 : Math.pow(p, -v);
}

export function mobius(n, spf) {
    if (n === 1) return 1;
    let k = n, factors = 0;
    while (k > 1) {
        const p = spf[k];
        if (p <= 1) break; // safety check
        k = (k / p) | 0;
        if (k % p === 0) return 0;
        factors++;
    }
    return factors % 2 === 0 ? 1 : -1;
}

// Bulk NTL tables computation using sieving techniques
export function computeNtlTables(MAX, spf, progress) {
    const defaultProgress = () => {};
    const reportProgress = progress || defaultProgress;

    // ---- d(n), sigma(n) via divisor sieve ----
    reportProgress('ntl_d_sigma', 0);
    const sigmaSum = new Float64Array(MAX + 1);
    const divCount = new Uint16Array(MAX + 1);
    for (let d = 1; d <= MAX; d++) {
        for (let m = d; m <= MAX; m += d) {
            divCount[m]++;
            sigmaSum[m] += d;
        }
        if ((d & 0x3FFF) === 0) {
            reportProgress('ntl_d_sigma', (d / MAX) * 100);
        }
    }
    
    const ntl_d = new Uint16Array(MAX + 1);
    const ntl_sigma = new Float32Array(MAX + 1);
    for (let n = 1; n <= MAX; n++) {
        ntl_d[n] = divCount[n];
        ntl_sigma[n] = sigmaSum[n] / n;
    }
    reportProgress('ntl_d_sigma', 100);

    // ---- omega(n) and Mobius mu(n) via smallest-prime-factor sieve ----
    reportProgress('ntl_omega_mu', 0);
    const ntl_omega = new Uint8Array(MAX + 1);
    const ntl_mu = new Int8Array(MAX + 1);
    ntl_mu[1] = 1;
    
    for (let n = 2; n <= MAX; n++) {
        let m = n, squareFree = true, cnt = 0;
        while (m > 1) {
            const p = spf[m];
            if (p <= 1) break; // safety check
            let exp = 0;
            while (m % p === 0) {
                m = (m / p) | 0;
                exp++;
            }
            cnt++;
            if (exp > 1) squareFree = false;
        }
        ntl_omega[n] = cnt;
        ntl_mu[n] = squareFree ? (cnt % 2 === 0 ? 1 : -1) : 0;
        if ((n & 0x7FFF) === 0) {
            reportProgress('ntl_omega_mu', (n / MAX) * 100);
        }
    }
    reportProgress('ntl_omega_mu', 100);

    // ---- Euler totient ----
    reportProgress('ntl_phi', 0);
    const ntl_phi = new Uint32Array(MAX + 1);
    for (let n = 0; n <= MAX; n++) {
        ntl_phi[n] = n;
    }
    for (let p = 2; p <= MAX; p++) {
        if (ntl_phi[p] === p) {
            for (let m = p; m <= MAX; m += p) {
                ntl_phi[m] -= (ntl_phi[m] / p) | 0;
            }
        }
    }
    ntl_phi[1] = 1;
    reportProgress('ntl_phi', 100);

    return { ntl_d, ntl_sigma, ntl_omega, ntl_mu, ntl_phi };
}

// --- Coprimality / visible lattice points (Issue #42) ---

// Greatest common divisor of two integers (Euclid). gcd(0, 0) = 0.
export function gcd(a, b) {
    a = Math.abs(a); b = Math.abs(b);
    while (b) { const t = a % b; a = b; b = t; }
    return a;
}

// ζ(2) = π²/6 (Euler). ζ(3) = Apéry's constant: proven irrational (Apéry, 1978);
// whether it is transcendental is an open problem.
export const ZETA_2 = Math.PI * Math.PI / 6;
export const ZETA_3 = 1.2020569031595942;

// Limiting density of lattice points in [1, M]^dim with gcd = 1, as M → ∞: 1/ζ(dim).
//   dim 2: 6/π²  (transcendental, since π is — Lindemann 1882)
//   dim 3: 1/ζ(3) (transcendence unknown)
export function coprimeDensityLimit(dim) {
    if (dim === 2) return 1 / ZETA_2;
    if (dim === 3) return 1 / ZETA_3;
    throw new RangeError(`coprimeDensityLimit: unsupported dim ${dim}`);
}

// Euler partial product Π_{p ≤ P, p prime} (1 − p^{−k}), which tends to 1/ζ(k) as P → ∞.
// `isPrime` is an array-like indexed by n (truthy for primes), e.g. the app's isPrimeArray.
export function eulerPartialProduct(k, P, isPrime) {
    let prod = 1;
    for (let p = 2; p <= P; p++) {
        if (isPrime[p]) prod *= 1 - Math.pow(p, -k);
    }
    return prod;
}

// Exact count of points in [1, M]^dim (dim 2 or 3) whose coordinates have gcd 1.
export function countCoprimeLattice(M, dim) {
    let count = 0;
    if (dim === 2) {
        for (let a = 1; a <= M; a++) for (let b = 1; b <= M; b++) if (gcd(a, b) === 1) count++;
        return { count, total: M * M };
    }
    if (dim === 3) {
        for (let a = 1; a <= M; a++) for (let b = 1; b <= M; b++) {
            const g = gcd(a, b);
            if (g === 1) { count += M; continue; }   // gcd(1, c) = 1 for every c
            for (let c = 1; c <= M; c++) if (gcd(g, c) === 1) count++;
        }
        return { count, total: M * M * M };
    }
    throw new RangeError(`countCoprimeLattice: unsupported dim ${dim}`);
}
