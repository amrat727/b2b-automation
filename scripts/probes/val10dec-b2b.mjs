// READ-ONLY (10 Dec 2026 validation, DMC agent portal). Every POST/PUT/PATCH/DELETE except sign-in is aborted.
//  PB2B-23: button / menu / tab labels in Title Case     PB2B-21: booking dates (Bookings vs Wallet vs History)
//  KAN-205: which product menus the agent sees           node scripts/probes/val10dec-b2b.mjs [shots folder]
import { chromium } from '@playwright/test';
import fs from 'fs';
const B2B = (process.env.B2B_URL || 'https://b2b.nexgenpilot.com').replace(/\/$/, '');
const SHOTS = process.argv[2] || 'screenshots/val10dec'; fs.mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch();
const ctx = await browser.newContext({ storageState: 'playwright/.auth/b2b.json', viewport: { width: 1500, height: 950 } });
const blocked = [];
await ctx.route('**/*', r => { const q = r.request();
  if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(q.method()) && !/auth|refresh|search|signalr|negotiate/i.test(new URL(q.url()).pathname)) { blocked.push(`${q.method()} ${new URL(q.url()).pathname}`); return r.abort(); }
  return r.continue(); });
const page = await ctx.newPage();
page.setDefaultTimeout(30000);
await page.addLocatorHandler(page.getByRole('dialog').filter({ hasText: 'Work as Another Agent' }), async d => { await d.getByRole('button', { name: /^Skip$/i }).click(); });
const clean = s => (s || '').replace(/[\s​]+/g, ' ').trim();
const shot = n => page.screenshot({ path: `${SHOTS}/${n}.png`, fullPage: true });
// a label is NOT Title Case when a word of 4+ letters (or any word other than small joiners) starts lower-case
const SMALL = new Set(['a', 'an', 'and', 'or', 'the', 'of', 'to', 'in', 'on', 'for', 'by', 'at', 'with', 'per', 'vs', 'via', 'from', 'as']);
const notTitle = s => s.split(/\s+/).slice(1).some(w => /^[a-z]/.test(w) && !SMALL.has(w.replace(/[^a-z]/g, '')));
const labels = async () => [...new Set((await page.locator('button:visible, [role=tab]:visible, [role=menuitem]:visible, nav a:visible, h1:visible, h2:visible, [role=dialog] h2:visible').allInnerTexts()).map(clean).filter(t => t && t.length < 40 && /[a-z]/.test(t) && t.includes(' ')))];

const bad = {};
for (const p of ['/', '/search/hotel', '/bookings', '/finance', '/business/users', '/quotes', '/business/markup', '/business/subagents', '/trip-builder']) {
  try {
    await page.goto(B2B + p); await page.waitForTimeout(6000);
    const ls = await labels(); const b = ls.filter(notTitle);
    if (b.length) bad[p] = b;
    console.log(`${p}: ${ls.length} labels, not Title Case: ${JSON.stringify(b)}`);
    if (p === '/') { console.log('NAV:', JSON.stringify((await page.locator('nav a:visible, header a:visible, header button:visible').allInnerTexts()).map(clean).filter(Boolean))); await shot('b2b-home'); }
    if (p === '/business/users') {
      const add = page.getByRole('button', { name: /^Add User$/i }).first();
      if (await add.count()) { await add.click(); await page.waitForTimeout(1500); console.log('Add User dialog title:', clean(await page.locator('[role=dialog]:visible h2, [role=dialog]:visible h6').first().innerText().catch(() => '?'))); await shot('b2b-add-user'); await page.keyboard.press('Escape'); }
    }
  } catch (e) { console.log(`${p} ERROR ${String(e).split('\n')[0]}`); }
}

// PB2B-21: dates on a booking
try {
  await page.goto(B2B + '/bookings'); await page.waitForTimeout(8000);
  const rows = [clean(await page.locator('body').innerText())];
  console.log('BOOKINGS:', rows[0].slice(0, 1500));
  await shot('b2b-bookings');
  await page.goto(B2B + '/finance'); await page.waitForTimeout(8000);
  const tx = [clean(await page.locator('body').innerText())];
  console.log('WALLET TX:', tx[0].slice(0, 1800));
  await shot('b2b-wallet');
} catch (e) { console.log('PB2B-21 ERROR', String(e).split('\n')[0]); }

console.log('\nblocked writes:', JSON.stringify(blocked));
await browser.close();
