// 7 Dec 2026: ONE REAL QA booking on the credit line (60 days ahead, free cancellation), then a READ-ONLY look at
// "Modify Booking" and "Add Service" on the LIVE booking (every save blocked while looking), then the booking is CANCELLED.
// Guests "QA Lead/Guest Auto <LETTERS>", e-mail example.com.   node scripts/probes/book-modify.mjs
import { chromium } from '@playwright/test';
import fs from 'fs';
const B2B = (process.env.B2B_URL || 'https://b2b.nexgenpilot.com').replace(/\/$/, '');
const IN = new Date(Date.now() + 60 * 864e5), OUT = new Date(IN.getTime() + 3 * 864e5);
const S = Array.from({ length: 6 }, () => 'KLMNPQRSTVWX'[Math.floor(Math.random() * 12)]).join('');
const browser = await chromium.launch();
const ctx = await browser.newContext({ storageState: 'playwright/.auth/b2b.json', viewport: { width: 1500, height: 950 } });
let blocking = false; const blocked = [], calls = [];
await ctx.route('**/*', r => { const q = r.request(); const w = ['POST', 'PUT', 'DELETE', 'PATCH'].includes(q.method());
  if (blocking && w && !/search|quote|preview|price|availability|options|auth|refresh/i.test(new URL(q.url()).pathname)) { blocked.push(`${q.method()} ${new URL(q.url()).pathname} ${(q.postData() || '').slice(0, 500)}`); return r.abort(); }
  return r.continue(); });
const page = await ctx.newPage();
await page.addLocatorHandler(page.getByRole('dialog').filter({ hasText: 'Work as Another Agent' }), async d => { await d.getByRole('button', { name: /^Skip$/i }).click(); });
page.on('response', async r => { const q = r.request(); if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(q.method()) && !/auth|refresh/.test(r.url())) calls.push(`${r.status()} ${q.method()} ${new URL(r.url()).pathname} ${(q.postData() || '').slice(0, 300)} => ${(await r.text().catch(() => '')).slice(0, 300)}`); });
fs.mkdirSync('screenshots/amend', { recursive: true });
let n = 0; const shot = name => page.screenshot({ path: `screenshots/amend/${String(++n).padStart(2, '0')}-${name}.png`, fullPage: true });
const text = async (loc = page.locator('body')) => (await loc.innerText().catch(() => '')).replace(/[\s​]+/g, ' ');
const log = (k, v) => console.log(`## ${k}: ${typeof v === 'string' ? v.slice(0, 2500) : JSON.stringify(v)}`);
const visibleDialog = () => page.locator('[role=dialog]:visible, .MuiDrawer-paper:visible').last();
let bookingUrl = '', bookingNo = '';
try {
  // ---- search + book (same steps as tests/booking/hotel-booking.spec.ts)
  await page.goto(`${B2B}/search/hotel`);
  const box = page.getByPlaceholder('Search city'); await box.waitFor({ timeout: 60000 });
  await box.pressSequentially('Dubai', { delay: 60 }); await page.getByRole('option', { name: /^Dubai\b/ }).first().click();
  await page.getByPlaceholder('Check-in – Check-out').click();
  for (const d of [IN, OUT]) {
    const day = page.locator(`[role=gridcell][data-timestamp="${new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()}"]`);
    for (let i = 0; i < 12 && !(await day.isVisible().catch(() => false)); i++) await page.getByRole('button', { name: /next month/i }).click();
    await day.click(); await page.waitForTimeout(300);
  }
  await page.keyboard.press('Escape'); await page.getByRole('button', { name: /^Search hotels$/i }).click();
  const card = page.locator('div').filter({ hasText: 'Marina Bay Hotel' }).filter({ has: page.getByRole('button', { name: /See \d+ rooms/i }) }).last();
  await card.getByRole('button', { name: /See \d+ rooms/i }).click({ timeout: 90000 });
  await page.getByRole('button', { name: /^Book$/i }).first().click(); await page.waitForURL(/\/checkout/, { timeout: 60000 });
  await page.getByLabel(/^Email/).first().waitFor({ timeout: 60000 }); await page.waitForTimeout(2000);
  await page.getByLabel(/^Email/).first().fill(`qa.auto.b2b.${S.toLowerCase()}@example.com`);
  await page.getByLabel(/^Mobile/).first().fill('501234567');
  await page.getByLabel(/^Your reference/).first().fill(`QA Auto ${S}`);
  const titles = page.getByRole('combobox', { name: /^Title/i });
  for (let i = 0; i < await titles.count(); i++) { await titles.nth(i).click(); await page.getByRole('option', { name: 'Mr', exact: true }).click(); }
  const firsts = page.getByLabel(/^First name/), lasts = page.getByLabel(/^Last name/);
  for (let i = 0; i < await firsts.count(); i++) { await firsts.nth(i).fill(`QA ${['Lead', 'Guest'][i] ?? 'Extra'}`); await lasts.nth(i).fill(`Auto ${S}`); }
  await page.getByRole('checkbox', { name: 'I accept the booking terms' }).filter({ visible: true }).first().check();
  await page.getByRole('button', { name: /^Pay AED/i }).click();
  await page.getByRole('button', { name: /from credit line/i }).click({ timeout: 60000 });
  await page.getByText('Booking confirmed').waitFor({ timeout: 90000 });
  log('confirmation', (await text()).match(/PH\d{6}-[A-Z0-9]{6}/)?.[0]);
  // ---- find it in the list (B2B-019: needs reloads)
  await page.goto(`${B2B}/bookings`);
  const name = page.getByText(`Mr QA Lead Auto ${S}`).first();
  for (let i = 0; i < 36 && !(await name.isVisible({ timeout: 5000 }).catch(() => false)); i++) await page.reload().catch(() => {});
  bookingNo = (await text()).match(new RegExp(`(#\\d{6}) Booked [^#]*?Mr QA Lead Auto ${S}`))?.[1] ?? '';
  await name.click(); await page.waitForURL(/\/bookings\/\d+/, { timeout: 60000 }); bookingUrl = page.url();
  log('booking', `${bookingNo} ${bookingUrl}`);
  await page.waitForTimeout(4000); await shot('detail-live');
  // ---- READ-ONLY look at Modify Booking + Add Service
  blocking = true;
  const opts = ['Change dates, guests or room', 'Special Request', 'Correct Details', 'Remove', 'Add Traveller', 'Several Changes in One Request', 'Flight', 'Hotel', 'Activity', 'Transfer', 'Cancel'];
  for (const o of opts) {
    await page.goto(bookingUrl); await page.waitForTimeout(5000);
    await page.getByRole('button', { name: /^Modify Booking$/i }).first().click({ timeout: 30000 }); await page.waitForTimeout(2500);
    const dlg = visibleDialog();
    const c = dlg.getByRole('button', { name: o, exact: true }).first();
    if (!(await c.isVisible().catch(() => false))) { log(o, 'NOT SHOWN'); continue; }
    await c.click(); await page.waitForTimeout(3500);
    log(`[${o}] url`, page.url());
    const sc = (await visibleDialog().count()) ? visibleDialog() : page.locator('main, body').first();
    log(`[${o}] view`, await text(sc)); await shot(o.replace(/\W+/g, '-').slice(0, 30));
    log(`[${o}] fields`, await sc.locator('input:visible, textarea:visible, [role=combobox]:visible, button:visible').evaluateAll(els => els.map(e => `${e.tagName}:${e.getAttribute('type') || e.getAttribute('role') || ''}:${(e.getAttribute('aria-label') || e.getAttribute('placeholder') || e.innerText || e.getAttribute('name') || '').replace(/\s+/g, ' ').trim().slice(0, 40)}=${(e.value ?? '').slice(0, 30)}`)));
    if (o === 'Change dates, guests or room') {
      // one night longer -> Show Rooms -> first room -> on to Review (writes blocked before the confirm)
      const co = sc.getByLabel(/^Check-out/).first();
      log('check-out field', await co.inputValue().catch(e => String(e).split(String.fromCharCode(10))[0]));
      await co.click().catch(() => {}); await page.waitForTimeout(1200);
      const d = new Date(OUT.getTime() + 864e5);
      const cell = page.locator(`[role=gridcell][data-timestamp="${new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()}"]`);
      for (let i = 0; i < 4 && !(await cell.isVisible().catch(() => false)); i++) await page.getByRole('button', { name: /next month/i }).last().click().catch(() => {});
      await cell.click().catch(e => log('cell', String(e).split(String.fromCharCode(10))[0])); await page.waitForTimeout(1000);
      await page.keyboard.press('Escape').catch(() => {});
      log('after date pick', await text(visibleDialog()));
      await visibleDialog().getByRole('button', { name: /^Show Rooms$/i }).click().catch(e => log('show rooms', String(e).split(String.fromCharCode(10))[0]));
      await page.waitForTimeout(8000); log('rooms step', await text(visibleDialog())); await shot('change-rooms');
      for (const step of [/^(Choose|Select|Pick)/i, /^(Continue|Next|Review)/i, /^(Continue|Next|Review|Pay)/i]) {
        const nb = visibleDialog().getByRole('button', { name: step }).first();
        if (!(await nb.isVisible().catch(() => false))) continue;
        log('click', await nb.innerText()); await nb.click().catch(() => {}); await page.waitForTimeout(5000);
        log('step view', await text(visibleDialog())); await shot('change-step');
      }
    }
    await page.keyboard.press('Escape').catch(() => {});
  }
  blocking = false;
} catch (e) { log('ERROR', String(e).split('\n')[0]); await shot('error'); }
finally {
  blocking = false;
  // ---- cancel (free window)
  try {
    if (!bookingUrl) { await page.goto(`${B2B}/bookings`); const nm = page.getByText(`Mr QA Lead Auto ${S}`).first(); for (let i = 0; i < 24 && !(await nm.isVisible({ timeout: 5000 }).catch(() => false)); i++) await page.reload().catch(() => {}); if (await nm.isVisible().catch(() => false)) { await nm.click(); await page.waitForURL(/\/bookings\/\d+/); bookingUrl = page.url(); } }
    if (bookingUrl) {
      await page.goto(bookingUrl);
      const cancel = page.getByRole('button', { name: /^Cancel booking$/i });
      if (await cancel.isEnabled({ timeout: 30000 }).catch(() => false)) {
        await cancel.click(); const dlg = page.locator('[role=dialog]').last();
        await dlg.getByRole('checkbox', { name: /I accept cancellation charges/i }).check();
        const [res] = await Promise.all([page.waitForResponse(r => /\/cancellations\/\d+\/confirm/.test(r.url()) && r.request().method() === 'POST', { timeout: 60000 }), dlg.getByRole('button', { name: /^Accept charges and cancel$/i }).click()]);
        log('cancel confirm', res.status());
      } else log('cancel', 'button not enabled');
    } else log('cancel', `no booking found for ${S}`);
  } catch (e) { log('CANCEL ERROR', String(e).split('\n')[0]); }
  log('STAMP', S); log('blocked writes', [...new Set(blocked)]);
  console.log('calls:\n  ' + calls.join('\n  '));
  await browser.close();
}
