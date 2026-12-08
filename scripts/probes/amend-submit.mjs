// 7 Dec 2026: ONE REAL QA booking, then a REAL amendment: special request (to the team) + instant one-night-longer change; cancelled at the end unless --keep.
// "Modify Booking" and "Add Service" on the LIVE booking (every save blocked while looking), then the booking is CANCELLED.
// Guests "QA Lead/Guest Auto <LETTERS>", e-mail example.com.   node scripts/probes/book-modify.mjs
import { chromium } from '@playwright/test';
import fs from 'fs';
const B2B = (process.env.B2B_URL || 'https://b2b.nexgenpilot.com').replace(/\/$/, '');
const IN = new Date(Date.now() + 60 * 864e5), OUT = new Date(IN.getTime() + 3 * 864e5);
let S_KEEP = false; const S = Array.from({ length: 6 }, () => 'KLMNPQRSTVWX'[Math.floor(Math.random() * 12)]).join('');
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
  blocking = false;   // this probe makes REAL changes on the QA booking
  const openModify = async () => { await page.goto(bookingUrl); await page.waitForTimeout(5000); await page.getByRole('button', { name: /^Modify Booking$/i }).first().click({ timeout: 30000 }); await page.waitForTimeout(2500); };
  const dlgText = async () => text(visibleDialog());
  const clickIn = async (rx, label) => { const b = visibleDialog().getByRole('button', { name: rx }).last(); if (!(await b.isVisible().catch(() => false)) || !(await b.isEnabled().catch(() => false))) { log(`${label}: no enabled button ${rx}`, await dlgText()); return false; } log(`${label}: click`, await b.innerText()); await b.click(); await page.waitForTimeout(5000); log(`${label}: view`, await dlgText()); await shot(label.replace(/\W+/g, '-')); return true; };
  // ---- A) Special request -> goes to the team as an amendment request
  if (!process.argv.includes('--no-request')) {
    await openModify();
    await visibleDialog().getByRole('button', { name: 'Special Request', exact: true }).click(); await page.waitForTimeout(2500);
    const what = visibleDialog().locator('input[type=text]:visible').first();
    await what.fill(`QA Auto ${S}: late check-out 14:00 (automation test request - please ignore)`);
    await visibleDialog().locator('textarea:visible').first().fill(`QA Auto ${S} automation test - no real change needed.`);
    log('special request filled', await dlgText()); await shot('special-filled');
    if (await clickIn(/^Review$/i, 'special review')) await clickIn(/^(Send|Submit|Request|Confirm)/i, 'special send');
  }
  // ---- B) Instant change: one night longer
  if (!process.argv.includes('--no-change')) {
    await openModify();
    await visibleDialog().getByRole('button', { name: 'Change dates, guests or room', exact: true }).click(); await page.waitForTimeout(3000);
    const newOut = new Date(OUT.getTime() + 864e5); const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    await visibleDialog().locator('input[type=date]').nth(1).fill(iso(newOut)); await page.waitForTimeout(1000);
    log('dates filled', await dlgText());
    if (await clickIn(/^Show Rooms$/i, 'change show rooms')) {
      await page.waitForTimeout(5000); log('rooms', await dlgText()); await shot('change-rooms');
      const pickRoom = visibleDialog().getByText('Your current room').first();
      if (await pickRoom.isVisible().catch(() => false)) { await pickRoom.click(); await page.waitForTimeout(5000); log('after room', await dlgText()); await shot('change-after-room'); }
      for (let i = 0; i < 5; i++) { if (!(await clickIn(/^(Review|Continue|Next|Pay|Confirm|Charge|Use credit|Pay from credit|Pay AED|Confirm change)/i, `change step ${i}`))) break; }
    }
  }
  // ---- after: detail + History
  await page.goto(bookingUrl); await page.waitForTimeout(6000); log('detail after', (await text()).split('Keep open')[1] ?? ''); await shot('detail-after');
  await page.getByRole('button', { name: /^History/ }).first().click().catch(() => {}); await page.waitForTimeout(3000); log('history', await dlgText()); await shot('history');
  await page.keyboard.press('Escape').catch(() => {});
  if (process.argv.includes('--keep')) { log('KEEP', 'booking left open for the ERP side - cancel it later'); bookingUrl = ''; S_KEEP = true; }
  blocking = false;
} catch (e) { log('ERROR', String(e).split('\n')[0]); await shot('error'); }
finally {
  blocking = false;
  // ---- cancel (free window)
  try {
    if (!S_KEEP && !bookingUrl) { await page.goto(`${B2B}/bookings`); const nm = page.getByText(`Mr QA Lead Auto ${S}`).first(); for (let i = 0; i < 24 && !(await nm.isVisible({ timeout: 5000 }).catch(() => false)); i++) await page.reload().catch(() => {}); if (await nm.isVisible().catch(() => false)) { await nm.click(); await page.waitForURL(/\/bookings\/\d+/); bookingUrl = page.url(); } }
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
