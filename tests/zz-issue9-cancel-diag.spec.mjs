// TEMPORARY diagnostic for Issue #9 (to be removed before merge).
// Replays the OLD cancel-test procedure (poll for mid-flight, then locator.click()) and records, on the
// page clock, when zeta_done was received and when the click event was actually dispatched.
// It only logs; it asserts nothing about cancellation.
import { test, expect } from '@playwright/test';

async function boot(page) {
    await page.addInitScript(() => {
        window.__log = [];
        const note = (what, extra = {}) => window.__log.push({ what, t: performance.now(), ...extra });
        const Orig = window.Worker;
        window.Worker = class extends Orig {
            postMessage(m, ...r) {
                if (m && (m.type === 'zeta' || m.type === 'zeta_cancel')) note(`post:${m.type}`, { reqId: m.reqId, N: m.N });
                return super.postMessage(m, ...r);
            }
            set onmessage(fn) {
                super.onmessage = (e) => {
                    const m = e.data;
                    if (m && (m.type === 'zeta_partial' || m.type === 'zeta_done')) {
                        note(`recv:${m.type}`, { reqId: m.reqId, N: m.N, doneK: m.doneK });
                    }
                    fn.call(this, e);
                };
            }
        };
        document.addEventListener('click', (e) => {
            const group = e.target.closest?.('[id^="group-"]')?.id;
            note('click', { group, computing: window.__APP_STATE__?.zetaComputing });
        }, true);
    });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect.poll(async () => page.locator('#boot-stage').textContent(), { timeout: 45_000 }).toBe('Ready');
}

for (const group of ['group-zeta-toggle', 'group-explicit-toggle']) {
    test(`issue9 diag: old click procedure timing (${group})`, async ({ page }) => {
        test.setTimeout(180_000);
        await boot(page);
        await page.locator('#group-zeta-toggle .toggle-row').click();
        await page.locator('#zeta-n-slider').evaluate((el) => {
            el.value = '1000';
            el.dispatchEvent(new Event('input', { bubbles: true }));
        });

        let pollSeenAt = null;
        await expect.poll(async () => {
            pollSeenAt = await page.evaluate(() => {
                const s = window.__APP_STATE__;
                return s.zetaComputing && s.zetaComputedN >= 20 ? performance.now() : null;
            });
            return pollSeenAt !== null;
        }, { timeout: 20_000, intervals: [100] }).toBe(true);
        await expect(page.locator('#zeta-progress-wrap')).toBeVisible();

        const clickCallAt = await page.evaluate(() => performance.now());
        await page.locator(`#${group} .toggle-row`).click();
        await page.waitForTimeout(1500);

        const log = await page.evaluate(() => window.__log);
        const req = log.findLast(e => e.what === 'post:zeta' && e.N === 1000);
        const done = log.find(e => e.what === 'recv:zeta_done' && e.reqId === req?.reqId);
        const click = log.findLast(e => e.what === 'click' && e.group === group);
        const cancel = log.find(e => e.what === 'post:zeta_cancel' && click && e.t >= click.t);
        const rel = (t) => (t === undefined || t === null ? null : Math.round(t - req.t));
        console.log(`ISSUE9-DIAG ${group} ${JSON.stringify({
            msSinceRequest: {
                pollSawMidFlight: rel(pollSeenAt),
                beforeLocatorClick: rel(clickCallAt),
                zetaDoneReceived: rel(done?.t),
                clickDispatched: rel(click?.t),
            },
            zetaDoneBeforeClick: Boolean(done && click && done.t < click.t),
            computingAtClick: click?.computing ?? null,
            cancelPostedAfterClick: Boolean(cancel),
        })}`);
    });
}
