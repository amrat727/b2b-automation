import { Page } from '@playwright/test';
import { test, expect, skipWorkAs } from '../_helpers/fixtures';
import { erpBookingPath, erpDispose } from '../_helpers/erp-api';
import { amount, amountRe, cancelBooking, cancelLeftover, creditAvailable, creditLineButton, dubaiToday, fillCheckout, isoDay, newGuests, openCheckout, pageText } from '../_helpers/helpers';
import { contractPrice } from '../_helpers/pricing';

/*
 * END-TO-END hotel booking on the CREDIT LINE - one REAL booking, cancelled at the end (free-cancellation window).
 *   search Bastakiya Courtyard Hotel 60 days ahead -> Book -> checkout -> pay from credit line -> confirmation
 *   -> booking in the list -> credit used + transaction -> cancel (charge 0) -> credit restored + refund -> status Cancelled
 * The expected price is worked out from the ERP contract and promotions (contractPrice), never read from the portal.
 * Realistic guests, e-mail example.com. afterAll cancels the booking if a step failed.
 * Nobody else may use this agent's credit line while the file runs (the credit is compared to the cent).
 */
const HOTEL = 'Bastakiya Courtyard Hotel', SUPPLIER = 547;
const ROOM = 'Courtyard Room', PRODUCT = 223;
const IN = new Date(Date.now() + 60 * 864e5);
const OUT = new Date(IN.getTime() + 3 * 864e5);

test.describe.configure({ mode: 'serial' });
test.describe('Booking journey - hotel on credit line', () => {
  let page: Page;
  let G: Awaited<ReturnType<typeof newGuests>>;
  let PRICE = 0;            // from the contract
  let creditBefore = 0;
  let paid = false;         // the credit-line button was pressed: there may be a booking to clean up
  let cancelled = false;
  let bookingNo = '';       // "#000893"
  let confirmation = '';    // "PH2612..-XXXXXX"
  let bookingUrl = '';
  let shownInPlace = false;
  let listReloads = -1, statusReloads = -1;   // reloads needed before the list / the status was up to date (PB2B-35 / PB2B-36)

  test.beforeAll(async ({ browser }) => {
    G = await newGuests();
    const e = await contractPrice(SUPPLIER, PRODUCT, isoDay(IN), isoDay(OUT), dubaiToday());
    PRICE = e.total;
    console.log(`expected price AED ${amount(PRICE)} - ${e.why}`);
    page = await browser.newPage(); await skipWorkAs(page);
  });
  test.afterAll(async () => {
    test.setTimeout(400_000);
    if (paid && !cancelled) await cancelLeftover(page, G.leadName, confirmation, bookingUrl);
    await page?.close();
    await erpDispose();
  });

  test('TC-BOOK-01: credit available is read before booking', async () => {
    creditBefore = await creditAvailable(page);
    expect(creditBefore).toBeGreaterThan(PRICE);
  });

  test('TC-BOOK-02: search -> Book opens checkout with the hotel and the contract price', async () => {
    test.setTimeout(240_000);
    expect(await openCheckout(page, HOTEL, IN, OUT, new RegExp(`^${ROOM}$`)), 'Pay now = the contract price').toBe(PRICE);
    expect(await pageText(page)).toMatch(new RegExp(`${HOTEL}.*${ROOM}`));
  });

  test('TC-BOOK-03: checkout - fill contact, reference and guests, accept terms', async () => {
    await fillCheckout(page, G, `${G.last} - ${HOTEL}`);
    await expect(page.getByRole('button', { name: new RegExp(`^Pay AED\\W*${amountRe(PRICE)}$`, 'i') })).toBeEnabled();
  });

  test('TC-BOOK-04: pay from the credit line -> "Booking confirmed" with a confirmation number', async () => {
    test.setTimeout(240_000);
    await page.getByRole('button', { name: /^Pay AED/i }).click();
    const fromCredit = await creditLineButton(page);          // second step "Secure payment" (room held with the supplier)
    expect(await pageText(page)).toMatch(/Held with the supplier/i);
    // build of 2 Jan 2027: the button says only "Pay from Credit Line", the amount stands next to it as "Pay now"
    expect(await pageText(page), 'the payment step asks for the contract price').toMatch(new RegExp(`Pay now (?:\\d+ services? )?AED\\W*${amountRe(PRICE)}`, 'i'));
    paid = true;
    await fromCredit.click();
    await expect(page.getByText('Booking confirmed')).toBeVisible({ timeout: 90_000 });
    confirmation = (await pageText(page)).match(/PH\d{6}-[A-Z0-9]{6}/)?.[0] ?? '';
    expect(confirmation, 'confirmation number').not.toBe('');
  });

  test('TC-BOOK-05: the booking is listed (Confirmed, contract price, on credit line) and opens', async () => {
    test.setTimeout(400_000);
    await page.goto('/bookings');
    const name = page.getByText(new RegExp(`Mr ${G.leadName}`)).filter({ visible: true }).first();
    const t0 = Date.now(); let reloads = 0;
    const shown = () => name.waitFor({ timeout: 15_000 }).then(() => true, () => false);
    while (!(await shown()) && Date.now() - t0 < 180_000) { await page.reload().catch(() => page.waitForTimeout(10_000)); reloads++; }
    listReloads = reloads;
    test.info().annotations.push({ type: 'list delay', description: `booking listed after ${reloads} reload(s), ${Math.round((Date.now() - t0) / 1000)} s` });
    await expect(name).toBeVisible({ timeout: 10_000 });
    // list row: "#000893 Booked 29 Dec Tomas Bergstrom Mr Tomas Bergstrom · 2 adults 24 – 26 Feb 2027 2 nights Hotel Confirmed AED 756.00 On credit line"
    const rowText = (await pageText(page)).match(new RegExp(`#\\d{6} Booked [^#]*?Mr ${G.leadName}[^#]*`))?.[0] ?? '';
    bookingNo = rowText.match(/#\d{6}/)?.[0] ?? '';
    expect(bookingNo, 'booking number in the list').not.toBe('');
    expect(rowText).toMatch(new RegExp(`2 adults.*3 nights.*Confirmed AED\\W*${amountRe(PRICE)} On credit line`));
    await name.click();
    await page.waitForURL(/\/bookings\/\d+/, { timeout: 60_000 });
    bookingUrl = page.url();
    await expect.poll(() => pageText(page)).toContain(confirmation);
    expect(new URL(bookingUrl).pathname, 'the ERP has this confirmation on the same reservation').toBe(await erpBookingPath(G.leadName, confirmation));
  });

  test('TC-BOOK-05b: the new booking is in the list straight away (no reload needed)', async () => {
    // product owner (Q-12, 22 Nov 2026): a new booking must show immediately (PB2B-35, fixed 28 Nov)
    expect(listReloads, 'reloads needed before the booking was listed').toBe(0);
  });

  test('TC-BOOK-06: credit available went down by the price and a charge transaction is listed', async () => {
    const after = await creditAvailable(page);
    expect(after).toBeCloseTo(creditBefore - PRICE, 2);
    // the transaction list loads after the balances: "DEC 29 #000893 Tomas Bergstrom · Mr Tomas Bergstrom Credit line #000893 AED 756.00"
    await expect.poll(() => pageText(page), { timeout: 60_000 }).toMatch(new RegExp(`Mr ${G.leadName} Credit line #\\d{6} AED\\W*${amountRe(PRICE)}`));
  });

  test('TC-BOOK-07: the charge transaction names the booking (number / confirmation)', async () => {
    // PB2B-20 (fixed 28 Nov): the row showed "Booking chk_<n>" instead of the booking number
    await expect.poll(() => pageText(page), { timeout: 60_000 }).toMatch(new RegExp(`${bookingNo} ${G.leadName}\\W+Mr ${G.leadName} Credit line ${bookingNo} AED\\W*${amountRe(PRICE)}`));
    expect(await pageText(page), 'no internal codes').not.toMatch(/\b(chk|ldg|rf)_\w+/);
  });

  test('TC-BOOK-08: cancel inside the free window - charge 0, full refund, status Cancelled', async () => {
    test.setTimeout(400_000);
    const { charge, refund } = await cancelBooking(page, bookingUrl);
    expect(charge, 'cancellation charge in the free window').toBe(0);
    expect(refund, 'everything paid comes back').toBe(PRICE);
    cancelled = true;
    await expect.poll(() => pageText(page), { timeout: 60_000 }).toMatch(new RegExp(`no cancellation charge; AED\\W*${amountRe(PRICE)} is back in your account`));
    // PB2B-36: first without leaving the page (Done closes the dialog), then after opening the page again
    await page.getByRole('button', { name: /^Done$/i }).click();
    shownInPlace = await expect.poll(() => pageText(page), { timeout: 20_000 }).toMatch(new RegExp(`${G.leadName} Cancelled`)).then(() => true, () => false);
    // the booking page kept showing "Confirmed" for a while after the cancellation -> count the reloads
    const t0 = Date.now(); let reloads = 0;
    await page.goto(bookingUrl);
    const shows = async () => { await page.getByText(bookingNo).first().waitFor({ timeout: 30_000 }).catch(() => {}); await page.waitForTimeout(3_000); return new RegExp(`${G.leadName} Cancelled`).test(await pageText(page)); };
    while (!(await shows()) && Date.now() - t0 < 240_000) { await page.waitForTimeout(5_000); await page.reload({ waitUntil: 'load' }).catch(() => {}); reloads++; }
    statusReloads = reloads;
    test.info().annotations.push({ type: 'status delay', description: `"Cancelled" shown after ${reloads} reload(s), ${Math.round((Date.now() - t0) / 1000)} s` });
    await expect.poll(() => pageText(page), { timeout: 30_000 }).toMatch(new RegExp(`${G.leadName} Cancelled`));
    await expect(page.getByRole('button', { name: /^Cancel booking$/i })).toBeDisabled();
  });

  test('TC-BOOK-08b: the booking shows "Cancelled" straight after the cancellation (no reload needed)', async () => {
    // product owner (Q-12, 22 Nov 2026): a cancellation must show immediately (PB2B-36, Complete)
    expect(shownInPlace, '"Cancelled" on the page itself, right after Done').toBe(true);
    expect(statusReloads, 'reloads needed before "Cancelled" was shown').toBe(0);
  });

  test('TC-BOOK-09: credit is restored and a refund transaction names the booking', async () => {
    const after = await creditAvailable(page);
    expect(after).toBeCloseTo(creditBefore, 2);
    await expect.poll(() => pageText(page), { timeout: 60_000 }).toMatch(new RegExp(`Mr ${G.leadName} Credit line · Refund ${bookingNo} \\+AED\\W*${amountRe(PRICE)}`));
  });

  test('TC-BOOK-10: Payments & Summary of the cancelled booking lists the payment AND the refund', async () => {
    // PB2B-27 (fixed 28 Nov): only the refund was listed. Totals are after the refund (0.00).
    await page.goto(bookingUrl);
    await page.getByRole('button', { name: /^Breakdown$/i }).click({ timeout: 60_000 });
    const dlg = page.locator('[role=dialog]:visible').last();
    await expect(dlg).toContainText('Payments & Summary');
    await expect.poll(() => pageText(page)).toMatch(new RegExp(`Charged to credit line \\d+ \\w+ \\d{4} · ${bookingNo} AED\\W*${amountRe(PRICE)} Refund · Credit line \\d+ \\w+ \\d{4} · ${bookingNo} −\\W*AED\\W*${amountRe(PRICE)}`));
    expect(await pageText(page), 'paid less refunded').toMatch(/TOTAL AED\W*0\.00 PAID AED\W*0\.00/i);
  });

  test('TC-BOOK-11: a cancelled booking still offers the invoice and the voucher', async () => {
    // product owner (Q-09, 22 Nov 2026): invoice and voucher stay available for a cancelled booking (PB2B-28 withdrawn)
    await page.goto(bookingUrl);
    await page.getByRole('button', { name: /^Documents$/i }).click({ timeout: 60_000 });
    const dlg = page.locator('[role=dialog]:visible').last();
    for (const d of ['Service voucher', 'Customer invoice', 'Agent invoice']) {
      const item = dlg.getByRole('button', { name: d, exact: true });
      await expect(item).toBeEnabled();
      if ((await item.getAttribute('aria-pressed')) === 'false') await item.click();
    }
    for (const a of ['Download', 'View']) await expect(dlg.getByRole('button', { name: a, exact: true })).toBeEnabled();
  });
});
