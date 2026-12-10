// READ ONLY: hotel search N days ahead (default 10, 2 nights) -> which hotels are offered, then for one hotel open
// rooms -> Book -> checkout "Cancellation & details" text. Every save is blocked (only search / details / terms pass).
//   node scripts/probes/penalty-search.mjs [days=10] [hotel="Address Downtown"]
import { chromium } from '@playwright/test';
const B2B = (process.env.B2B_URL || 'https://b2b.nexgenpilot.com').replace(/\/$/, '');
const DAYS = +(process.argv[2] || 10), HOTEL = process.argv[3] || 'Address Downtown';
const NIGHTS = +(process.argv[4] || 2); const IN = new Date(Date.now() + DAYS * 864e5), OUT = new Date(IN.getTime() + NIGHTS * 864e5);
const browser = await chromium.launch();
const ctx = await browser.newContext({ storageState: 'playwright/.auth/b2b.json', viewport: { width: 1500, height: 950 } });
const page = await ctx.newPage();
const blocked = [];
await page.route('**/*', r => { const q = r.request(); const p = new URL(q.url()).pathname;
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(q.method()) && !/search|details|availability|autocomplete|suggest|lookup|preview|terms|render|auth|refresh/i.test(p)) { blocked.push(q.method() + ' ' + p); return r.abort(); }
  return r.continue(); });
await page.addLocatorHandler(page.getByRole('dialog').filter({ hasText: 'Work as Another Agent' }), d => d.getByRole('button', { name: /^Skip$/i }).click());
const text = async () => (await page.locator('body').innerText()).replace(/[\s​]+/g, ' ');
await page.goto(`${B2B}/search/hotel`);
const box = page.getByPlaceholder('Search city'); await box.waitFor({ timeout: 60000 });
await box.pressSequentially('Dubai', { delay: 60 }); await page.getByRole('option', { name: /^Dubai\b/ }).first().click();
await page.getByPlaceholder('Check-in – Check-out').click();
for (const d of [IN, OUT]) {
  const day = page.locator(`[role=gridcell][data-timestamp="${new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()}"]`);
  for (let i = 0; i < 12 && !(await day.isVisible().catch(() => false)); i++) await page.getByRole('button', { name: /next month/i }).click();
  await day.click(); await page.waitForTimeout(300);
}
await page.keyboard.press('Escape');
await page.getByRole('button', { name: /^Search hotels$/i }).click();
await page.waitForTimeout(15000);
const t = await text();
console.log('dates', IN.toDateString(), '->', OUT.toDateString());
console.log('url', page.url()); console.log('page:', t.slice(0, 900));
for (const h of ['Address Downtown', 'Atlantis The Palm', 'Rove Downtown', 'Creekside Heritage Hotel']) console.log(' ', h, t.includes(h) ? 'OFFERED' : 'not offered');
console.log('non-refundable anywhere:', /non[- ]?refundable/i.test(t));
const card = page.locator('div').filter({ hasText: HOTEL }).filter({ has: page.getByRole('button', { name: /See \d+ rooms/i }) }).last();
if (await card.isVisible().catch(() => false)) {
  await card.getByRole('button', { name: /See \d+ rooms/i }).click(); await page.waitForTimeout(5000);
  const rt = await text();
  console.log('rooms text:', rt.slice(rt.indexOf(HOTEL), rt.indexOf(HOTEL) + 1500));
  await page.getByRole('button', { name: /^Book$/i }).first().click();
  await page.waitForURL(/\/checkout/, { timeout: 60000 }); await page.waitForTimeout(6000);
  console.log('pay now:', (await text()).match(/Pay now AED [\d,.]+/)?.[0]);
  await page.getByRole('button', { name: /^(Cancellation|Terms) & details$/i }).first().click({ timeout: 30000 }).catch(e => console.log('no details button', String(e).split('\n')[0]));
  await page.waitForTimeout(2000);
  console.log('details:', (await page.locator('[role=dialog]').last().innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 1500));
}
console.log('blocked writes:', blocked);
await browser.close();
