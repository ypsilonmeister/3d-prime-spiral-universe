// Issue #42: Coprime Lattice Mode — gcd = 1 density vs 1/ζ(3) (3D) and 6/π² (2D).
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// shared/ is browser-side ESM in a package without "type": "module"; load it as an ES module
// from source so the test runner does not treat it as CommonJS.
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(join(root, 'shared/arithmetic.js'), 'utf8');
const {
  gcd, ZETA_2, ZETA_3, coprimeDensityLimit, eulerPartialProduct, countCoprimeLattice,
} = await import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`);

function primeTable(n) {
  const ip = new Uint8Array(n + 1).fill(1);
  ip[0] = ip[1] = 0;
  for (let p = 2; p * p <= n; p++) if (ip[p]) for (let m = p * p; m <= n; m += p) ip[m] = 0;
  return ip;
}

test.describe('coprime arithmetic (shared/arithmetic.js)', () => {
  test('gcd on known pairs', () => {
    expect(gcd(12, 18)).toBe(6);
    expect(gcd(17, 5)).toBe(1);
    expect(gcd(0, 7)).toBe(7);
    expect(gcd(-8, 12)).toBe(4);
    expect(gcd(gcd(6, 10), 15)).toBe(1); // pairwise not coprime, but the triple is
  });

  test('constants and limits', () => {
    expect(ZETA_2).toBeCloseTo(1.6449340668482264, 15);
    expect(ZETA_3).toBeCloseTo(1.2020569031595942, 15);
    expect(coprimeDensityLimit(2)).toBeCloseTo(6 / Math.PI ** 2, 15);
    expect(coprimeDensityLimit(3)).toBeCloseTo(0.8319073725807075, 15);
    expect(() => coprimeDensityLimit(4)).toThrow(RangeError);
  });

  test('exact counts match brute force', () => {
    expect(countCoprimeLattice(2, 2)).toEqual({ count: 3, total: 4 });
    expect(countCoprimeLattice(2, 3)).toEqual({ count: 7, total: 8 });
    for (const M of [5, 9]) {
      let c2 = 0, c3 = 0;
      for (let a = 1; a <= M; a++) for (let b = 1; b <= M; b++) {
        if (gcd(a, b) === 1) c2++;
        for (let c = 1; c <= M; c++) if (gcd(gcd(a, b), c) === 1) c3++;
      }
      expect(countCoprimeLattice(M, 2).count).toBe(c2);
      expect(countCoprimeLattice(M, 3).count).toBe(c3);
    }
  });

  test('Euler partial products converge to 1/ζ(k)', () => {
    const ip = primeTable(1000);
    expect(eulerPartialProduct(2, 1, ip)).toBe(1);
    expect(eulerPartialProduct(2, 3, ip)).toBeCloseTo((1 - 1 / 4) * (1 - 1 / 9), 15);
    expect(Math.abs(eulerPartialProduct(2, 1000, ip) - 6 / Math.PI ** 2)).toBeLessThan(1e-3);
    expect(Math.abs(eulerPartialProduct(3, 1000, ip) - 1 / ZETA_3)).toBeLessThan(1e-5);
  });
});

async function boot(page) {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => {
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource:')) errors.push(m.text());
  });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect.poll(async () => page.locator('#boot-stage').textContent(), { timeout: 45_000 }).toBe('Ready');
  await expect(page.locator('#boot-overlay')).toBeHidden({ timeout: 5_000 });
  return errors;
}

const info = page => page.evaluate(() => {
  const i = window.__APP_STATE__.coprimeInfo;
  return i && { ...i };
});

test.describe('coprime lattice mode (UI)', () => {
  test('3D / 2D densities, Euler slider, exclusivity and exit', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = await boot(page);

    await page.locator('#group-coprime-toggle .toggle-row').click();
    await expect(page.locator('#sw-coprime')).toHaveClass(/on/);
    await expect(page.locator('#coprime-controls')).toBeVisible();

    // 3D: [1, 68]^3, exact count from the shared function, close to 1/ζ(3)
    const i3 = await info(page);
    expect(i3.dim).toBe(3);
    expect(i3.M).toBe(68);
    expect(i3.total).toBe(68 ** 3);
    expect(i3.count).toBe(countCoprimeLattice(68, 3).count);
    expect(Math.abs(i3.density - 1 / ZETA_3)).toBeLessThan(0.01);
    await expect(page.locator('#coprime-hud')).toContainText('1/ζ(3)');
    await expect(page.locator('#coprime-hud')).toContainText('未解決');
    await expect(page.locator('#coprime-hud')).not.toContainText('ζ(3) は超越数');

    // Lattice points are not integers n: no point may reach the digit-label threshold (size ≥ 50).
    const maxSize = await page.evaluate(() => {
      const a = window.__APP_STATE__.geometry.attributes.size.array;
      let m = 0; for (let i = 0; i < a.length; i++) if (a[i] > m) m = a[i];
      return m;
    });
    expect(maxSize).toBeGreaterThan(0);
    expect(maxSize).toBeLessThan(50);

    // Other position owners and the NTL / Zeta overlays are locked while active.
    await expect(page.locator('#group-padic-toggle')).toHaveClass(/ui-section-disabled/);
    await expect(page.locator('#group-primedim-toggle')).toHaveClass(/ui-section-disabled/);
    await expect(page.locator('#group-ntl-toggle')).toHaveClass(/ui-section-disabled/);
    await expect(page.locator('#group-zeta-toggle')).toHaveClass(/ui-section-disabled/);

    // Euler partial product slider
    await page.locator('#coprime-p-slider').evaluate((el) => {
      el.value = '1000';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(page.locator('#coprime-p-val')).toHaveText('1000');
    const iP = await info(page);
    expect(iP.eulerP).toBe(1000);
    expect(Math.abs(iP.euler - 1 / ZETA_3)).toBeLessThan(1e-5);

    // 2D slice: [1, 256]^2, close to 6/π²
    await page.locator('#coprime-dim-2').click();
    await expect(page.locator('#coprime-dim-2')).toHaveAttribute('aria-pressed', 'true');
    const i2 = await info(page);
    expect(i2.dim).toBe(2);
    expect(i2.M).toBe(256);
    expect(i2.count).toBe(countCoprimeLattice(256, 2).count);
    expect(Math.abs(i2.density - 6 / Math.PI ** 2)).toBeLessThan(0.005);
    expect(Math.abs(i2.euler - 6 / Math.PI ** 2)).toBeLessThan(1e-3);
    await expect(page.locator('#coprime-hud')).toContainText('6/π²');
    await expect(page.locator('#coprime-hud')).toContainText('超越数');

    // Fewer points → smaller cube
    await page.locator('#coprime-dim-3').click();
    await page.locator('#count-slider').evaluate((el) => {
      el.value = '100000';
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await expect.poll(async () => (await info(page)).M, { timeout: 10_000 }).toBe(46); // 46^3 = 97,336 ≤ 100,000 < 47^3

    // Exit
    await page.locator('#group-coprime-toggle .toggle-row').click();
    await expect(page.locator('#sw-coprime')).not.toHaveClass(/on/);
    expect(await info(page)).toBeNull();
    await expect(page.locator('#group-padic-toggle')).not.toHaveClass(/ui-section-disabled/);

    expect(errors).toEqual([]);
  });
});
