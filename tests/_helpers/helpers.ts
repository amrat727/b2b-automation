import { Page, expect, type Locator } from '@playwright/test';
import { erpBookingPath, erpGet, liveReservationsOf } from './erp-api';
import { b2bApi } from './pricing';

/** Blocks every save (POST/PUT/PATCH/DELETE) except reads that use POST (searches, previews). Returns the list of blocked calls. */
export async function blockWrites(page: Page, allow: RegExp = /search|details|availability|autocomplete|suggest|lookup|preview|terms|render|auth|refresh/i): Promise<string[]> {
  const blocked: string[] = [];
  await page.route('**/*', r => {
    const q = r.request();
    const p = new URL(q.url()).pathname;
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(q.method()) && !allow.test(p)) { blocked.push(`${q.method()} ${p} ${(q.postData() ?? '').slice(0, 300)}`); return r.abort(); }
    return r.continue();
  });
  return blocked;
}

export const clean = (s: string | null | undefined) => (s ?? '').replace(/[\s\u2060\ufeff​]+/g, ' ').trim();
/** visible text of the page body */
export const pageText = async (page: Page) => clean(await page.locator('body').innerText());
/** "AED 2,203.20" -> 2203.2 */
export const money = (s: string) => Number(s.replace(/[^\d.-]/g, ''));

/** Credit line "Available AED ..." on Wallet & credit */
export async function creditAvailable(page: Page): Promise<number> {
  await page.goto('/finance');
  // 27 Nov build: "Credit line [Higher Limit] AED <available> Used AED <used> Limit AED <limit>" (older builds: "Available AED ...")
  const re = /(?:Available AED|Credit line(?: Higher Limit)? AED) ([\d,.]+)/;
  const t = await expect.poll(async () => (await pageText(page)).match(re)?.[1] ?? '', { timeout: 60_000 }).not.toBe('').then(async () => pageText(page));
  return money(t.match(re)![1]);
}

/** Opens the hotel search, picks Dubai and the given dates in the date picker and searches. */
export async function searchHotels(page: Page, checkIn: Date, checkOut: Date, city = 'Dubai') {
  const month = (d: Date) => d.toLocaleString('en-US', { month: 'long', year: 'numeric' });
  await page.goto('/search/hotel');
  const box = page.getByPlaceholder('Search city');
  await box.waitFor({ timeout: 60_000 });
  await box.pressSequentially(city, { delay: 60 });
  await page.getByRole('option', { name: new RegExp(`^${city}\\b`) }).first().click();   // 27 Nov: options read 'Dubai, United Arab Emirates'
  await page.getByPlaceholder('Check-in – Check-out').click();
  for (const d of [checkIn, checkOut]) {
    // 27 Nov build: each day cell carries data-timestamp (local midnight) and the grid also shows days of the
    // neighbouring months, so pick the day by its timestamp instead of by its number
    const day = page.locator(`[role=gridcell][data-timestamp="${new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()}"]`);
    for (let i = 0; i < 12 && !(await day.isVisible().catch(() => false)); i++) await page.getByRole('button', { name: /next month/i }).click();
    if (!(await day.isVisible().catch(() => false))) {   // older builds: no data-timestamp
      for (let i = 0; i < 8 && !(await page.getByText(month(d), { exact: true }).first().isVisible().catch(() => false)); i++) await page.getByRole('button', { name: /next month/i }).click();
      await page.getByRole('gridcell', { name: String(d.getDate()), exact: true }).first().click();
    } else await day.click();
    await page.waitForTimeout(300);
  }
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^Search hotels$/i }).click();
}

/** random letters only (names lose digits on some screens) */
export const stamp = (n = 6) => Array.from({ length: n }, () => 'KLMNPQRSTVWX'[Math.floor(Math.random() * 12)]).join('');

/* ------------------------------------------------------------------ booking helpers (DMC: realistic data only) */

/** "2026-12-18" for a date picked in the search (local calendar day) */
export const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
/** today's date in Dubai (the company time zone), "2026-12-10" */
export const dubaiToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dubai' });
/** whole days from one "yyyy-mm-dd" to another */
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 864e5);

/**
 * A realistic guest couple for a booking on DMC (no "QA Auto" names there). Different on every run, so the
 * ERP reservation can be found by the lead name; the B2B confirmation number then picks the right one.
 */
export function realisticGuests() {
  const pick = <T>(a: T[]) => a[Math.floor(Math.random() * a.length)];
  const last = pick(['Kapoor', 'Haddad', 'Rahman', 'Menon', 'Okafor', 'Novak', 'Lindqvist', 'Moreau', 'Tanaka', 'Costa', 'Iyer', 'Farouk', 'Brennan', 'Petrov']);
  const lead = pick(['Arjun', 'Omar', 'Lucas', 'Daniel', 'Karan', 'Mateo', 'Samuel', 'Yusuf', 'Adrian', 'Vikram']);
  const partner = pick(['Ananya', 'Layla', 'Sofia', 'Emma', 'Meera', 'Clara', 'Nadia', 'Hana', 'Elena', 'Priya']);
  return { lead, partner, last, leadName: `${lead} ${last}`, email: `${lead}.${last}@example.com`.toLowerCase() };
}

/** Search the hotel for the dates, open its rooms and press Book on the first room whose block matches `room` (default: the first room). Ends on the checkout. */
export async function openCheckout(page: Page, hotel: string, checkIn: Date, checkOut: Date, room?: RegExp) {
  await searchHotels(page, checkIn, checkOut);
  const card = page.locator('div').filter({ hasText: hotel }).filter({ has: page.getByRole('button', { name: /See \d+ rooms/i }) }).last();
  await card.getByRole('button', { name: /See \d+ rooms/i }).click({ timeout: 90_000 });
  let book = page.getByRole('button', { name: /^Book$/i }).first();
  // the first Book button AFTER the room's name (a div filter picked the page's first room - 10 Dec: Classic booked instead of Deluxe)
  if (room) book = page.getByText(room).filter({ visible: true }).first().locator('xpath=following::button[normalize-space(.)="Book"][1]');
  await book.click({ timeout: 60_000 });
  await page.waitForURL(/\/checkout/, { timeout: 60_000 });
  // checkout loads after the URL changes; 13 Dec build: "Pay now 1 service AED 840.00" (was "Pay now AED 840.00")
  await expect.poll(() => pageText(page), { timeout: 60_000 }).toMatch(/Pay now (?:\d+ services? )?AED [\d,.]+/i);   // 29 Dec 2026 build: the label is in capitals
  return money((await pageText(page)).match(/Pay now (?:\d+ services? )?AED ([\d,.]+)/i)![1]);
}

/** Fill the checkout (lead Mr, partner Mrs, realistic contact) and accept the booking terms - does not pay. */
export async function fillCheckout(page: Page, g: ReturnType<typeof realisticGuests>, reference: string) {
  const f =(l: string) => page.getByLabel(new RegExp(`^${l}`)).first();
  await f('Email').fill(g.email);
  await f('Mobile').fill('501234567');
  await f('Your reference').fill(reference);
  const titles = page.getByRole('combobox', { name: /^Title/i });
  // the open list hides the rest of the page from getByRole: wait until it is closed and the title is in the box (30 Dec 2026: a list stayed open)
  for (let i = 0, n = await titles.count(); i < n; i++) {
    const title = ['Mr', 'Mrs'][i] ?? 'Mr';
    await expect(async () => {
      if (!(await page.getByRole('listbox').isVisible())) await titles.nth(i).click({ timeout: 5_000 });
      await page.getByRole('option', { name: title, exact: true }).click({ timeout: 5_000 });
      await expect(page.getByRole('listbox')).toBeHidden({ timeout: 5_000 });
      await expect(titles.nth(i)).toHaveText(title, { timeout: 5_000 });
    }).toPass({ timeout: 60_000 });
  }
  const firsts = page.getByLabel(/^First name/), lasts = page.getByLabel(/^Last name/);
  for (let i = 0; i < await firsts.count(); i++) { await firsts.nth(i).fill([g.lead, g.partner][i] ?? g.partner); await lasts.nth(i).fill(g.last); }
  await page.getByRole('checkbox', { name: 'I accept the booking terms' }).filter({ visible: true }).first().check();
}

/**
 * Step 2 "Secure payment" (the room is held with the supplier): returns the button "Pay AED .. from Credit Line", not pressed yet.
 * 29 Dec 2026 build: "Credit line" must be chosen first; older builds showed the button at once.
 */
export async function creditLineButton(page: Page, timeout = 60_000): Promise<Locator> {
  const button = page.getByRole('button', { name: /from credit line/i }).filter({ visible: true }).last();
  const option = page.getByText(/^Credit line$/i).filter({ visible: true }).first();
  await expect(button.or(option).first()).toBeVisible({ timeout });
  if (!(await button.isVisible())) await option.click({ timeout: 10_000 });
  await expect(button).toBeVisible();
  return button;
}

/** Fill the checkout, pay from the credit line; returns the B2B confirmation number. */
export async function payFromCredit(page: Page, g: ReturnType<typeof realisticGuests>, reference: string): Promise<string> {
  await fillCheckout(page, g, reference);
  await page.getByRole('button', { name: /^Pay AED/i }).click();
  const fromCredit = await creditLineButton(page);
  await fromCredit.click();
  await expect(page.getByText('Booking confirmed')).toBeVisible({ timeout: 90_000 });
  const conf = (await pageText(page)).match(/PH\d{6}-[A-Z0-9]{6}/)?.[0] ?? '';
  expect(conf, 'confirmation number').not.toBe('');
  return conf;
}

/** Open the booking of the lead guest from Bookings (reloads: a new booking shows late, PB2B-35); returns its page URL. */
export async function openBooking(page: Page, leadName: string): Promise<string> {
  await page.goto('/bookings');
  // visible only: the first text match can be a hidden copy (10 Dec run: the row was on screen but .first() was hidden)
  const name = page.getByText(new RegExp(`Mr ${leadName}`)).filter({ visible: true }).first();
  const t0 = Date.now();
  while (!(await name.isVisible({ timeout: 5_000 }).catch(() => false)) && Date.now() - t0 < 180_000) { await page.waitForTimeout(5_000); await page.reload().catch(() => {}); }
  await name.click();
  await page.waitForURL(/\/bookings\/\d+/, { timeout: 60_000 });
  return page.url();
}

/**
 * Cancel the booking and accept whatever charge the dialog shows. Returns the charge and refund the dialog quoted
 * BEFORE confirming, so the test can compare them with the contract.
 */
export async function cancelBooking(page: Page, bookingUrl: string): Promise<{ charge: number; refund: number }> {
  await page.goto(bookingUrl);
  await page.getByRole('button', { name: /^Cancel booking$/i }).click({ timeout: 60_000 });
  const dlg = page.locator('[role=dialog]:visible').last();
  // non-breaking spaces and a middle dot between the amounts -> any separator
  // 30 Dec 2026 build: "Cancellation charge None Refund AED 1,134.00" (13 Dec: "Cancellation charges AED 420.00 Refund AED 0.00")
  const re = /Charges?\W{0,3}(None|AED\W{0,3}[\d,.]+)\W{0,4}refund\W{0,3}(None|AED\W{0,3}[\d,.]+)/i;
  await expect.poll(async () => clean(await dlg.innerText()), { timeout: 60_000 }).toMatch(re);
  const m = clean(await dlg.innerText()).match(re)!;
  // "I want to cancel — there's no charge" (30 Dec 2026), before that "I accept cancellation charges of AED .." / "I accept AED .. in charges"
  await dlg.getByRole('checkbox', { name: /I want to cancel|I accept (cancellation charges|AED\W+[\d,.]+ in charges)/i }).check();
  const [res] = await Promise.all([
    page.waitForResponse(r => /\/cancellations\/\d+\/confirm/.test(r.url()) && r.request().method() === 'POST', { timeout: 90_000 }),
    dlg.getByRole('button', { name: /^(Accept charges and cancel|Cancel booking)$/i }).click(),
  ]);
  expect(res.ok(), `cancel confirm answered ${res.status()}`).toBe(true);
  const value = (s: string) => /none/i.test(s) ? 0 : money(s);
  return { charge: value(m[1]), refund: value(m[2]) };
}

/** 1134 -> "1,134.00" */
export const amount = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** the same, ready to put inside a RegExp: "1,134\.00" */
export const amountRe = (n: number) => amount(n).replace(/\./g, '\\.');

/** A realistic couple whose name is on none of the agent's bookings yet, so a row with this name can only be this run's. */
export async function newGuests() {
  const r = await b2bApi('GET', '/business/bookings');
  if (r.status !== 200) throw new Error(`bookings list -> HTTP ${r.status} (session expired? run the setup project)`);
  const taken = (r.body?.items ?? r.body).map((b: any) => String(b.leadTraveller));
  for (let i = 0; i < 200; i++) { const g = realisticGuests(); if (!taken.some((t: string) => t.includes(g.leadName))) return g; }
  throw new Error('every guest name is used already - add names to realisticGuests()');
}

/**
 * Clean-up after a stopped run: cancels this run's booking if it is still live and checks in the ERP that it is Cancelled.
 * Found by its page address (after a change the confirmation number is new), the confirmation number, or by the lead name (unique, see newGuests) when the run stopped before reading it.
 */
export async function cancelLeftover(page: Page, leadName: string, confirmation = '', bookingUrl = '') {
  const ids = bookingUrl ? [Number(bookingUrl.split('/').pop())] : confirmation ? [Number((await erpBookingPath(leadName, confirmation)).split('/').pop())] : (await liveReservationsOf(leadName)).map(r => r.id);
  for (const id of ids) {
    const status = async () => String((await erpGet(`/reservations/${id}`)).status?.name);
    if (!/cancel/i.test(await status())) console.log(`clean-up: cancelled ${id}`, await cancelBooking(page, `/bookings/${id}`));
    await expect.poll(status, { timeout: 120_000, message: `ERP reservation ${id} (${leadName}) is cancelled` }).toMatch(/cancel/i);
  }
}
