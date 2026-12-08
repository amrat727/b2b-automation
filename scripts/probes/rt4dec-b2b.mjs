// Retest 4 Dec 2026 (READ-ONLY): PB2B-21 (dates in Wallet & Credit vs Bookings, two time zones) and PB2B-23 (Title Case labels)
import { chromium } from '@playwright/test';
const B2B = (process.env.B2B_URL || 'https://b2b.nexgenpilot.com').replace(/\/$/, '');
const browser = await chromium.launch();
const clean = s => (s || '').replace(/\s+/g, ' ').trim();
const SMALL = new Set(['a','an','and','as','at','by','for','from','in','of','on','or','the','to','vs','via','per']);
const tc = t => t.split(/\s+/).filter(Boolean).every((w, i) => !/^[a-z]/.test(w) || (i > 0 && SMALL.has(w)));
const skip = async p => p.addLocatorHandler(p.getByRole('dialog').filter({ hasText: 'Work as Another Agent' }), async d => { await d.getByRole('button', { name: /^Skip$/i }).click(); });
for (const tz of ['Asia/Kolkata', 'Pacific/Kiritimati']) {
  const ctx = await browser.newContext({ storageState: 'playwright/.auth/b2b.json', timezoneId: tz, viewport: { width: 1500, height: 950 } });
  const page = await ctx.newPage(); await skip(page);
  await ctx.route('**/*', r => ['POST','PUT','DELETE','PATCH'].includes(r.request().method()) && !/search|negotiate|auth|login|refresh/i.test(r.request().url()) ? r.abort() : r.continue());
  await page.goto(B2B + '/finance'); await page.waitForTimeout(9000);
  await page.getByRole('tab', { name: /Transactions/ }).or(page.getByText('Transactions', { exact: true })).first().click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(4000);
  const t = clean(await page.locator('body').innerText());
  console.log(`[${tz}] FINANCE dates:`, JSON.stringify((t.match(/\b\d{1,2} [A-Z][a-z]{2}( \d{4})?(,? \d{2}:\d{2})?/g) || []).slice(0, 14)));
  if (tz === 'Asia/Kolkata') await page.screenshot({ path: '../erp-automation/screenshots/rt4dec/PB2B-21-wallet-transactions.png' });
  await page.goto(B2B + '/bookings'); await page.waitForTimeout(8000);
  const b = clean(await page.locator('body').innerText());
  console.log(`[${tz}] BOOKINGS:`, JSON.stringify((b.match(/#\d{6} Booked \d{1,2} [A-Z][a-z]{2}( \d{4})?/g) || []).slice(0, 5)));
  if (tz === 'Asia/Kolkata') {
    // PB2B-23: labels on the main pages
    const bad = new Set();
    for (const p of ['/', '/bookings', '/finance', '/business/markup', '/business/users', '/business/sub-agents']) {
      await page.goto(B2B + p).catch(() => {}); await page.waitForTimeout(4500);
      const labels = (await page.locator('button:visible, a:visible, [role=tab]:visible, [role=menuitem]:visible').allInnerTexts()).map(clean).filter(x => x && x.length < 40 && /[A-Za-z]/.test(x) && !/^[#\d]/.test(x));
      for (const l of labels) if (!tc(l)) bad.add(`${p}: ${l}`);
    }
    console.log('NOT TITLE CASE:', JSON.stringify([...bad]));
  }
  await ctx.close();
}
await browser.close();
