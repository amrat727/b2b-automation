// 15 Dec 2026 (READ-ONLY): a real agent's hotel journey on B2B - search Dubai 8-11 Feb 2027, look at results, filters, sort,
// open a hotel's rooms, open checkout (no booking: every write except search is blocked). Screens at laptop and phone size.
// Output: reports/UX-Review/journey/*.png + journey.json
import fs from 'fs';
import { chromium } from '@playwright/test';
const BASE = 'https://b2b.nexgenpilot.com', OUT = 'reports/UX-Review/journey'; fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const res = {};
for (const [label, w, h] of [['laptop', 1366, 768], ['phone', 390, 844]]) {
  const ctx = await browser.newContext({ storageState: 'playwright/.auth/b2b.json', viewport: { width: w, height: h }, ...(label === 'phone' ? { isMobile: true, hasTouch: true } : {}) });
  const blocked = [];
  await ctx.route('**/*', r => { const q = r.request(); if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(q.method()) && !/search|auth|login|refresh|negotiate|availability|rates|price|quote-price/i.test(q.url())) { blocked.push(q.method() + ' ' + q.url()); return r.abort(); } return r.continue(); });
  const page = await ctx.newPage(); const errs = []; page.on('console', m => m.type() === 'error' && errs.push(m.text().slice(0, 150)));
  const shot = async n => page.screenshot({ path: `${OUT}/${label}-${n}.png`, fullPage: true });
  const r = res[label] = { steps: [] }; const step = (s) => { r.steps.push(s); console.log(label, s); };
  try {
    await page.goto(BASE + '/search/hotel'); await page.waitForTimeout(6000);
    const skip = page.getByRole('button', { name: /^Skip$/ }); if (await skip.isVisible().catch(() => false)) await skip.click();
    const box = page.getByPlaceholder('Search city'); await box.waitFor({ timeout: 60000 });
    await box.click(); await box.pressSequentially('Dubai', { delay: 60 });
    await page.getByRole('option', { name: /^Dubai\b/ }).first().click();
    await page.getByPlaceholder('Check-in – Check-out').click();
    for (const d of [new Date(2027, 1, 8), new Date(2027, 1, 11)]) {
      const day = page.locator(`[role=gridcell][data-timestamp="${d.getTime()}"]`);
      for (let i = 0; i < 14 && !(await day.isVisible().catch(() => false)); i++) await page.getByRole('button', { name: /next month/i }).click();
      await day.click(); await page.waitForTimeout(300);
    }
    await page.keyboard.press('Escape'); await shot('1-form');
    const t0 = Date.now();
    await page.getByRole('button', { name: /^Search hotels$/i }).click();
    await page.getByRole('button', { name: /See \d+ rooms?/i }).first().waitFor({ timeout: 90000 }).catch(() => {});
    step(`results after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    await page.waitForTimeout(2000); await shot('2-results');
    const body = await page.locator('body').innerText();
    r.resultsText = body.slice(0, 3000);
    r.hotels = await page.getByRole('button', { name: /See \d+ rooms?/i }).count();
    step(`hotels with "See rooms": ${r.hotels}`);
    r.hScroll = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 2 ? `${document.documentElement.scrollWidth}>${innerWidth}` : '');
    // filters / sort controls visible?
    r.controls = await page.evaluate(() => [...document.querySelectorAll('button, [role=combobox], select, input[type=checkbox], [role=checkbox], [role=slider]')].filter(e => e.offsetParent).map(e => (e.innerText || e.ariaLabel || e.placeholder || e.name || '').replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 80));
    // open first hotel rooms
    const see = page.getByRole('button', { name: /See \d+ rooms?/i }).first();
    if (await see.count()) {
      await see.click(); await page.waitForTimeout(5000); await shot('3-rooms');
      r.roomsText = (await page.locator('body').innerText()).slice(0, 3000);
      const book = page.getByRole('button', { name: /^Book$/i }).first();
      if (await book.count()) { await book.click(); await page.waitForTimeout(8000); await shot('4-checkout'); r.checkoutText = (await page.locator('body').innerText()).slice(0, 3000); step('checkout opened ' + page.url().replace(BASE, '')); }
    }
  } catch (e) { r.error = String(e).slice(0, 300); console.log(label, 'ERROR', r.error); await shot('error'); }
  r.consoleErrors = [...new Set(errs)].slice(0, 10); r.blocked = blocked;
  await ctx.close();
}
fs.writeFileSync(OUT + '/journey.json', JSON.stringify(res, null, 1));
await browser.close();
