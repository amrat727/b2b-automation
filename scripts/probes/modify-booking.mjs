// 7 Dec 2026 (READ-ONLY, every save blocked): the "Modify Booking" / amendment flow on a QA booking of the portal.
// Opens the booking detail, clicks Modify Booking and walks through what the dialog / page offers, logging the text
// and the calls it would send.   node scripts/probes/modify-booking.mjs 9
import { chromium } from '@playwright/test';
import fs from 'fs';
const B2B = (process.env.B2B_URL || 'https://b2b.nexgenpilot.com').replace(/\/$/, '');
const id = process.argv[2] ?? '9';
const browser = await chromium.launch();
const ctx = await browser.newContext({ storageState: 'playwright/.auth/b2b.json', viewport: { width: 1500, height: 950 } });
const blocked = [];
await ctx.route('**/*', r => { const q = r.request(); if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(q.method()) && !/search|quote$|preview|auth|refresh/i.test(new URL(q.url()).pathname)) { blocked.push(`${q.method()} ${new URL(q.url()).pathname} ${(q.postData() || '').slice(0, 400)}`); return r.abort(); } return r.continue(); });
const page = await ctx.newPage();
await page.addLocatorHandler(page.getByRole('dialog').filter({ hasText: 'Work as Another Agent' }), async d => { await d.getByRole('button', { name: /^Skip$/i }).click(); });
const calls = []; page.on('request', q => { if (/\/api\/|\/pilot\//.test(q.url()) && /amend|modif|change/i.test(q.url())) calls.push(`${q.method()} ${new URL(q.url()).pathname}`); });
fs.mkdirSync('screenshots/amend', { recursive: true });
const log = (k, v) => console.log(`## ${k}: ${typeof v === 'string' ? v.replace(/[\s​]+/g, ' ').slice(0, 2000) : JSON.stringify(v)}`);
await page.goto(`${B2B}/bookings/${id}`); await page.waitForTimeout(6000);
const mod = page.getByRole('button', { name: /^Modify Booking$/i }).first();
log('Modify enabled', await mod.isEnabled().catch(() => null));
await mod.click({ timeout: 15000 }).catch(e => log('click failed', String(e).split('\n')[0]));
await page.waitForTimeout(4000);
log('url', page.url());
const dlg = page.locator('[role=dialog]:visible, .MuiDrawer-paper:visible').last();
const scope = (await dlg.count()) ? dlg : page.locator('body');
log('modify view', await scope.innerText().catch(() => ''));
await page.screenshot({ path: `screenshots/amend/modify-${id}.png`, fullPage: true });
const btns = [...new Set((await scope.locator('button:visible, [role=tab]:visible, [role=radio]:visible, label:visible').allInnerTexts()).map(s => s.replace(/\s+/g, ' ').trim()).filter(s => s && s.length < 60))];
log('controls', btns);
// try each option-like control once (radios / cards), log what changes
for (const label of btns.filter(b => /date|guest|traveller|room|name|request|cancel|change|add|remove|special/i.test(b)).slice(0, 8)) {
  const c = scope.getByText(label, { exact: true }).first();
  if (!(await c.isVisible().catch(() => false))) continue;
  await c.click().catch(() => {}); await page.waitForTimeout(1500);
  log(`after "${label}"`, await scope.innerText().catch(() => ''));
  await page.screenshot({ path: `screenshots/amend/modify-${id}-${label.replace(/\W+/g, '_').slice(0, 30)}.png`, fullPage: true });
}
log('amend calls seen', [...new Set(calls)]); log('blocked writes', [...new Set(blocked)]);
await browser.close();
