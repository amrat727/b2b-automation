// ONE realistic portal booking for the logged-in agent (b2b.json), paid from the credit line - for ERP checks (KAN-233).
//   HOTEL / CHECKIN / CHECKOUT / GUESTS="Mr|Karan|Kapoor;Mrs|Neha|Kapoor" / EMAIL / REFTXT env; cancel it afterwards with cancel-booking.mjs (GUARD=<surname>).
//   node scripts/probes/phase2-b-book.mjs book <shots>        |  node scripts/probes/phase2-b-book.mjs request <shots> "<subject>" "<details>"
//   node scripts/probes/phase2-b-book.mjs look <shots>
import { chromium } from '@playwright/test';
import fs from 'fs';
const [STEP = 'look', SHOTS = 'screenshots/phase2', SUBJ = '', DETAILS = ''] = process.argv.slice(2);
const B2B = (process.env.B2B_URL || 'https://b2b.nexgenpilot.com').replace(/\/$/, '');
const HOTEL = process.env.HOTEL || 'Creekside Heritage Hotel', IN = new Date((process.env.CHECKIN || '2027-02-08') + 'T12:00:00'), OUT = new Date((process.env.CHECKOUT || '2027-02-11') + 'T12:00:00'), REFTXT = process.env.REFTXT || 'Kapoor - Creekside February';
const GUESTS = (process.env.GUESTS || 'Mr|Karan|Kapoor;Mrs|Neha|Kapoor').split(';').map(g => g.split('|'));
const SURNAME = GUESTS[0][2];
fs.mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch();
const ctx = await browser.newContext({ storageState: 'playwright/.auth/b2b.json', viewport: { width: 1500, height: 950 } });
const page = await ctx.newPage();
page.setDefaultTimeout(30000);
await page.addLocatorHandler(page.getByRole('dialog').filter({ hasText: 'Work as Another Agent' }), async d => { await d.getByRole('button', { name: /^Skip$/i }).click(); });
const calls = [];
page.on('response', async r => { const q = r.request(); if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(q.method()) && !/auth|refresh|signalr|negotiate/.test(r.url()))
  calls.push(`${r.status()} ${q.method()} ${new URL(r.url()).pathname} ${(q.postData() || '').slice(0, 200)} => ${(await r.text().catch(() => '')).slice(0, 300)}`); });
let n = 0; const shot = name => page.screenshot({ path: `${SHOTS}/B-${String(++n).padStart(2, '0')}-${name}.png`, fullPage: true });
const text = async () => (await page.locator('body').innerText()).replace(/[\s​]+/g, ' ');
const after = t => t.split('Keep open')[1] ?? t;
const log = (k, v) => console.log(`## ${k}: ${typeof v === 'string' ? v.slice(0, 2500) : JSON.stringify(v)}`);
const months = d => d.toLocaleString('en-US', { month: 'long', year: 'numeric' });
const openBooking = async () => {
  await page.goto(`${B2B}/bookings`); await page.waitForTimeout(6000);
  await page.getByText(new RegExp(SURNAME)).first().click(); await page.waitForTimeout(6000);
  return page.url();
};

try {
  if (STEP === 'book') {
    await page.goto(`${B2B}/finance`); await page.waitForTimeout(6000); log('finance before', after(await text()).slice(0, 600));
    await page.goto(`${B2B}/search/hotel`);
    await page.getByPlaceholder('Search city').waitFor({ timeout: 60000 });
    await page.getByPlaceholder('Search city').pressSequentially('Dubai', { delay: 80 });
    await page.getByRole('option', { name: 'Dubai', exact: true }).click();
    await page.getByPlaceholder('Check-in – Check-out').click();
    const pick = async d => {
      for (let i = 0; i < 8 && !(await page.getByText(months(d), { exact: true }).isVisible().catch(() => false)); i++) await page.getByRole('button', { name: /next month/i }).click();
      await page.getByRole('gridcell', { name: String(d.getDate()), exact: true }).first().click();
    };
    await pick(IN); await page.waitForTimeout(400); await pick(OUT); await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /^Search hotels$/i }).click();
    await page.getByText(HOTEL).first().waitFor({ timeout: 90000 }); await page.waitForTimeout(2000);
    const card = page.locator('div').filter({ hasText: HOTEL }).filter({ has: page.getByRole('button', { name: /See \d+ rooms/i }) }).last();
    await card.getByRole('button', { name: /See \d+ rooms/i }).click(); await page.waitForTimeout(4000);
    await shot('rooms');
    log('rooms', after(await text()).slice(after(await text()).indexOf(HOTEL), after(await text()).indexOf(HOTEL) + 900));
    // never a non-refundable rate (it could not be cancelled for free afterwards): first Book button of a room block that says "Free cancellation"
    const free = page.locator('div').filter({ hasText: /Free cancellation until/ }).filter({ hasNotText: /Non-refundable/ }).filter({ has: page.getByRole('button', { name: /^Book$/i }) }).last();
    if (!(await free.count())) throw new Error('no free-cancellation room offered - not booked');
    log('room chosen', (await free.innerText()).replace(/\s+/g, ' ').slice(0, 300));
    await free.getByRole('button', { name: /^Book$/i }).first().click();
    await page.waitForURL(/\/checkout/, { timeout: 60000 }); await page.waitForTimeout(3000);
    const field = l => page.getByLabel(new RegExp(`^${l}`)).first();
    await field('Email').fill(process.env.EMAIL || 'karan.kapoor@example.com');
    await field('Mobile').fill('501234567');
    await field('Your reference').fill(REFTXT);
    const titles = page.getByRole('combobox', { name: /^Title/ });
    for (let i = 0; i < await titles.count(); i++) { await titles.nth(i).click(); await page.getByRole('option', { name: (GUESTS[i] ?? GUESTS[0])[0], exact: true }).click(); }
    const firsts = page.getByLabel(/^First name/), lasts = page.getByLabel(/^Last name/);
    for (let i = 0; i < await firsts.count(); i++) { await firsts.nth(i).fill((GUESTS[i] ?? GUESTS[0])[1]); await lasts.nth(i).fill((GUESTS[i] ?? GUESTS[0])[2]); }
    await page.getByRole('checkbox', { name: 'I accept the booking terms' }).filter({ visible: true }).first().check();
    await shot('checkout');
    log('checkout', after(await text()).slice(0, 1500));
    await page.getByRole('button', { name: /^Pay /i }).click();
    await page.getByRole('button', { name: /from credit line/i }).click({ timeout: 60000 });
    await page.waitForTimeout(15000);
    await shot('booked');
    log('after pay', page.url() + ' | ' + after(await text()).slice(0, 1500));
  }
  if (STEP === 'request') {
    await openBooking();
    await page.getByRole('button', { name: /^Modify Booking$/i }).first().click({ timeout: 60000 });
    const dlg = page.locator('[role=dialog]:visible').last();
    await dlg.getByRole('button', { name: 'Special Request', exact: true }).click();
    await dlg.locator('input[type=text]:visible').first().fill(SUBJ);
    await dlg.locator('textarea:visible').first().fill(DETAILS);
    await dlg.getByRole('button', { name: /^Review$/i }).click(); await page.waitForTimeout(2000);
    await dlg.getByRole('button', { name: /^Send Request$/i }).click(); await page.waitForTimeout(6000);
    await shot('request-sent');
  }
  // always: what the agent sees (PB2B-21 dates)
  const url = await openBooking();
  await shot('detail');
  log('detail ' + url, after(await text()).slice(0, 2500));
  await page.getByRole('button', { name: /^History/ }).first().click().catch(() => {}); await page.waitForTimeout(3000);
  log('history', (await page.locator('[role=dialog]:visible').last().innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 1500));
  await shot('history'); await page.keyboard.press('Escape');
  await page.goto(`${B2B}/bookings`); await page.waitForTimeout(6000); log('bookings', after(await text()).slice(0, 1200)); await shot('bookings');
  await page.goto(`${B2B}/finance`); await page.waitForTimeout(6000); log('finance', after(await text()).slice(0, 1500)); await shot('finance');
} catch (e) { console.log('ERROR', String(e).split('\n')[0]); await shot('error').catch(() => {}); }
console.log('calls:\n  ' + calls.join('\n  '));
await browser.close();
