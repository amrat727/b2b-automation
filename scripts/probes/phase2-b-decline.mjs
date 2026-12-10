// Phase 2 B (10 Dec): the agent declines the ERP quote on AMD-<id> of booking 467 (frees the service for the next request).
import { chromium } from '@playwright/test';
const [ID, SHOTS] = process.argv.slice(2);
const browser = await chromium.launch();
const ctx = await browser.newContext({ storageState: 'playwright/.auth/b2b.json', viewport: { width: 1500, height: 950 } });
const page = await ctx.newPage(); page.setDefaultTimeout(30000);
await page.addLocatorHandler(page.getByRole('dialog').filter({ hasText: 'Work as Another Agent' }), async d => { await d.getByRole('button', { name: /^Skip$/i }).click(); });
page.on('response', async r => { const q = r.request(); if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(q.method()) && /amend/.test(r.url())) console.log('CALL', r.status(), q.method(), new URL(r.url()).pathname, (q.postData() || '').slice(0, 200), '=>', (await r.text().catch(() => '')).slice(0, 200)); });
try {
  await page.goto('https://b2b.nexgenpilot.com/bookings/467'); await page.waitForTimeout(7000);
  await page.getByRole('button', { name: /^History/ }).first().click(); await page.waitForTimeout(3000);
  const d = page.locator('[role=dialog]:visible').last();
  await d.getByRole('button', { name: /^Decline$/ }).first().click(); await page.waitForTimeout(2500);
  const c = page.locator('[role=dialog]:visible').last();
  console.log('confirm dialog:', (await c.innerText()).replace(/\s+/g, ' ').slice(0, 600));
  const note = c.locator('textarea:visible').first(); if (await note.count()) await note.fill('The guests prefer to keep the Palm View room.');
  const btn = c.getByRole('button', { name: /^(Decline|Decline quote|Confirm|Yes)/ }).last(); if (await btn.isVisible().catch(() => false)) { await btn.click(); await page.waitForTimeout(4000); }
  await page.screenshot({ path: `${SHOTS}/B-decline-${ID}.png`, fullPage: true });
  console.log('after:', (await page.locator('[role=dialog]:visible').last().innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 700));
} finally { await browser.close(); }
