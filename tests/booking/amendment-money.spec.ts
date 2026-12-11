import { Page } from '@playwright/test';
import { test, expect } from '../_helpers/fixtures';
import { Band, erpDispose, erpGet, erpReservationByConfirmation, erpSend, expectedCharge } from '../_helpers/erp-api';
import { cancelBooking, creditAvailable, dubaiToday, daysBetween, money, openCheckout, pageText, payFromCredit, realisticGuests } from '../_helpers/helpers';

/*
 * Gap G8 of reports/Test-Cases/Booking-Flow-Scenario-Gaps.md (erp-automation repo): booking changes that move money.
 * REAL BOOKINGS on the agent's credit line (realistic guests, DMC hotels), cancelled at the end.
 *
 * A. Creekside Heritage Deluxe, 3 nights in the free-cancellation window (contract 193)
 *   AMM-01 book 3 nights (one night = the checkout price / 3; March 2027 has the 10 % early-bird: 472.50)
 *   AMM-02 instant change: one night shorter                -> new price 2 nights, one night comes back
 *   AMM-03 instant change: same length, dates moved a week  -> no money moves, ERP dates and allotment follow
 *   AMM-04 special request -> the team quotes AED 157.50 in the ERP -> the agent accepts and pays from credit
 *   AMM-05 cancel (free) -> everything paid comes back
 * B. Rove Downtown, 2 nights inside a penalty band (contract 182 bands)
 *   PEN-AMM-01 book, then one night shorter -> the removed night is charged at the band, the rest comes back
 *   PEN-AMM-02 cancel the rest -> charged at the band
 *
 * ERP writes (approved for this gap): AMM-04 sends the team's quote and completes the request through the ERP API,
 * as the reservations team would in Amendment Requests.
 * Settings: B2B_AMM_IN (default 2027-03-15), B2B_AMM_PEN_DAYS (default 8 days ahead for B), B2B_AMM_SKIP_PENALTY=1,
 * B2B_AMM_QUOTE=1 (run AMM-04, off while KAN-248 is open), B2B_AMM_PEN_RESUME=<booking no.> (carry on a stopped B run).
 */
const A_IN = process.env.B2B_AMM_IN || '2027-03-15';
const plus = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const local = (d: string) => new Date(d + 'T00:00:00');
const list = (b: any): any[] => Array.isArray(b) ? b : (b?.items ?? []);

/* ------------------------------------------------------------------ UI steps shared by A and B */
const dlg = (page: Page) => page.locator('[role=dialog]:visible').last();
const seen = (page: Page, re: RegExp | string, timeout = 60_000) => expect.poll(() => pageText(page), { timeout }).toMatch(re);

/** Modify Booking > Change dates: new dates, keep the current room, Review. Returns the review numbers. */
async function quoteDateChange(page: Page, bookingUrl: string, newIn: string, newOut: string) {
  await page.goto(bookingUrl);
  await page.getByRole('button', { name: /^Modify Booking$/i }).first().click({ timeout: 60_000 });
  await dlg(page).getByRole('button', { name: 'Change dates, guests or room', exact: true }).click();
  const dates = dlg(page).locator('input[type=date]');
  await dates.nth(0).fill(newIn);
  await dates.nth(1).fill(newOut);
  await seen(page, `${daysBetween(newIn, newOut)} night`);
  await dlg(page).getByRole('button', { name: /^Show Rooms$/i }).click();
  await seen(page, /Your current room/);
  await dlg(page).getByText('Your current room').first().click();
  await dlg(page).getByRole('button', { name: /^Review$/i }).click();
  await seen(page, /New price AED [\d,.]+/);
  const t = await pageText(page);
  console.log('REVIEW:', (await dlg(page).innerText({ timeout: 5_000 }).catch(() => '')).replace(/\s+/g, ' ').slice(0, 1200));
  const paid = money(t.match(/Paid for the current booking AED ([\d,.]+)/)?.[1] ?? 'NaN');
  const now = money(t.match(/New price AED ([\d,.]+)/)![1]);
  const pay = t.match(/You pay AED ([\d,.]+)/)?.[1];
  const back = t.match(/(?:refund|back|credited|returned)[^A]{0,40}AED ([\d,.]+)/i)?.[1];
  const charge = t.match(/(?:charge|penalty|fee)[^A]{0,40}AED ([\d,.]+)/i)?.[1];
  return { text: t.slice(t.indexOf('Review') >= 0 ? t.indexOf('Review') : 0).slice(0, 900), paid, now, pay: pay ? money(pay) : 0, back: back ? money(back) : 0, charge: charge ? money(charge) : 0 };
}

/** go through the rest of the change dialog: Next (credit line if a payment is asked), consent, Change Booking */
async function confirmChange(page: Page) {
  const log = async (tag: string) => console.log(tag, (await dlg(page).innerText({ timeout: 5_000 }).catch(() => '')).replace(/\s+/g, ' ').slice(0, 900),
    '| BUTTONS:', (await dlg(page).getByRole('button').allInnerTexts().catch(() => [])).join(' | '));
  for (let i = 0; i < 4; i++) {
    const next = dlg(page).getByRole('button', { name: /^Next$/i });
    if (!(await next.isVisible({ timeout: 3_000 }).catch(() => false))) break;
    // a step may ask where the money goes / comes from: pick the credit line
    const credit = dlg(page).getByText(/^(To |From |Back to |Pay from )?(your )?credit line$/i).first();
    if (await credit.isVisible({ timeout: 2_000 }).catch(() => false)) await credit.click();
    const consent = dlg(page).getByRole('checkbox').first();
    if (await consent.isVisible({ timeout: 1_000 }).catch(() => false)) await consent.check();
    await log(`STEP ${i}:`);
    if (!(await next.isEnabled().catch(() => false))) break;
    await next.click({ timeout: 15_000 });
  }
  const consent = dlg(page).getByRole('checkbox').first();
  if (await consent.isVisible({ timeout: 3_000 }).catch(() => false)) await consent.check();
  const text = (await dlg(page).innerText({ timeout: 5_000 }).catch(() => '')).replace(/\s+/g, ' ');
  console.log('CHANGE DIALOG:', text.slice(0, 1200));
  const buttons = await dlg(page).getByRole('button').allInnerTexts().catch(() => []);
  console.log('BUTTONS:', buttons.join(' | '));
  await dlg(page).getByRole('button', { name: /^(Change Booking|Confirm( Change)?|Apply( Change)?|Save Changes?|Refund|Accept( and Pay)?)$/i }).last().click({ timeout: 30_000 });
  await seen(page, /Booking changed|Change done|Changed/i, 90_000);
}

/** the booking page of a new booking, found through the ERP (the B2B bookings list can take minutes to show it) */
async function bookingPage(g: ReturnType<typeof realisticGuests>, conf: string): Promise<string> {
  let id = 0;
  await expect.poll(async () => {
    const r = await erpReservationByConfirmation(g.leadName, conf);
    id = r?.reservation.id ?? 0;
    return id > 0;
  }, { timeout: 180_000, intervals: [10_000] }).toBe(true);
  return `/bookings/${id}`;
}

/**
 * The ERP reservation behind a B2B booking page (/bookings/480 = ERP reservation 480) and its live service line.
 * Not by confirmation number: 10 Dec 2026 an instant change gave the line a NEW confirmation (7HUMYV -> QK98YP).
 */
const erpLine = async (bookingUrl: string) => {
  const id = bookingUrl.match(/bookings\/(\d+)/)![1];
  const reservation = await erpGet(`/reservations/${id}`);
  const lines = list(await erpGet(`/reservations/${id}/itinerary`));
  const line = lines.find((l: any) => !l.isCharge && l.status?.name !== 'Cancelled') ?? lines.find((l: any) => !l.isCharge);
  expect(line, `ERP reservation ${id} has a service line`).toBeTruthy();
  return { reservation, lines, line };
};

test.afterAll(async () => { await erpDispose(); });

/* ============================================================================ A */
test.describe('G8-A: shorter stay, date shift, team quote paid by the agent', () => {
  test.describe.configure({ mode: 'serial' });
  const G = realisticGuests();
  const HOTEL = 'Creekside Heritage Hotel';
  let page: Page;
  let bookingUrl = '', confirmation = '', creditStart = 0, paidTotal = 0, cancelled = false, NIGHT = 0;

  test.beforeAll(async ({ browser }) => { page = await browser.newPage(); });
  test.afterAll(async () => {
    test.setTimeout(300_000);
    if (bookingUrl && !cancelled) await cancelBooking(page, bookingUrl).then(r => console.log('cleanup cancel', r)).catch(e => console.log('CLEANUP FAILED - cancel', bookingUrl, 'by hand', e));
    await page.close();
  });

  test('AMM-01: book Heritage Deluxe 3 nights -> credit down by the price', async () => {
    test.setTimeout(400_000);
    creditStart = await creditAvailable(page);
    const price = await openCheckout(page, HOTEL, local(A_IN), local(plus(A_IN, 3)), /Heritage Deluxe Room/);
    NIGHT = Math.round(price / 3 * 100) / 100;
    expect(NIGHT * 3, 'the 3 nights cost the same each').toBeCloseTo(price, 2);
    confirmation = await payFromCredit(page, G, `${G.last} - ${HOTEL}`);
    bookingUrl = await bookingPage(G, confirmation);
    paidTotal = price;
    expect(await creditAvailable(page)).toBeCloseTo(creditStart - paidTotal, 2);
  });

  test('AMM-02: one night shorter -> new price 2 nights, one night comes back to the credit line', async () => {
    test.setTimeout(480_000);
    const before = await creditAvailable(page);   // read BEFORE the change dialog: it opens the Accounts page
    const q = await quoteDateChange(page, bookingUrl, A_IN, plus(A_IN, 2));
    test.info().annotations.push({ type: 'review', description: q.text });
    expect(q.paid).toBeCloseTo(3 * NIGHT, 2);
    expect(q.now).toBeCloseTo(2 * NIGHT, 2);
    expect(q.pay, 'nothing to pay').toBe(0);
    await confirmChange(page);
    paidTotal = 2 * NIGHT;
    expect(await creditAvailable(page), 'the difference is refunded').toBeCloseTo(before + NIGHT, 2);
    const erp = await erpLine(bookingUrl);
    expect(erp.line.amount).toBeCloseTo(2 * NIGHT, 2);
    expect(String(erp.line.serviceEndDate).slice(0, 10)).toBe(plus(A_IN, 2));
  });

  test('AMM-03: same 2 nights a week later -> no money moves, the ERP dates follow', async () => {
    test.setTimeout(480_000);
    const newIn = plus(A_IN, 7);
    const before = await creditAvailable(page);   // read BEFORE the change dialog: it opens the Accounts page
    const q = await quoteDateChange(page, bookingUrl, newIn, plus(newIn, 2));
    test.info().annotations.push({ type: 'review', description: q.text });
    expect(q.now).toBeCloseTo(2 * NIGHT, 2);
    expect(q.pay).toBe(0);
    await confirmChange(page);
    expect(await creditAvailable(page)).toBeCloseTo(before, 2);
    const erp = await erpLine(bookingUrl);
    expect(String(erp.line.serviceDate).slice(0, 10)).toBe(newIn);
    expect(erp.line.amount).toBeCloseTo(2 * NIGHT, 2);
  });

  test('AMM-04: special request -> team quotes AED 157.50 in the ERP -> agent accepts and pays from credit', async () => {
    test.setTimeout(400_000);
    // KAN-248: the ERP cannot Complete an accepted, paid request, and until then the booking cannot be cancelled -
    // so by default the run skips this step instead of leaving a locked booking behind. B2B_AMM_QUOTE=1 runs it.
    test.skip(process.env.B2B_AMM_QUOTE !== '1', 'KAN-248: Complete fails, the booking would stay locked (set B2B_AMM_QUOTE=1 to run)');
    const newIn = plus(A_IN, 7);
    // agent asks
    await page.goto(bookingUrl);
    await page.getByRole('button', { name: /^Modify Booking$/i }).first().click({ timeout: 60_000 });
    await dlg(page).getByRole('button', { name: 'Special Request', exact: true }).click();
    await dlg(page).locator('input[type=text]:visible').first().fill('Early check-in from 08:00');
    await dlg(page).locator('textarea:visible').first().fill(`Guests land at 06:30 on ${newIn}. Please arrange early check-in from 08:00 and send the price.`);
    await dlg(page).getByRole('button', { name: /^Review$/i }).click();
    const [res] = await Promise.all([
      page.waitForResponse(r => /\/business\/bookings\/\d+\/amendments$/.test(r.url()) && r.request().method() === 'POST', { timeout: 60_000 }),
      dlg(page).getByRole('button', { name: /^Send Request$/i }).click(),
    ]);
    expect(res.status()).toBe(200);
    // team quotes in the ERP
    const erp = await erpLine(bookingUrl);
    const amd = list(await erpGet('/reservation-amendments?PageSize=20')).find((a: any) => a.reservationId === erp.reservation.id && a.status === 'Requested');
    expect(amd, 'the request reached the ERP Amendment Requests').toBeTruthy();
    await erpSend('POST', `/reservation-amendments/${amd.id}/quote`, {
      direction: 'Charge', amount: 157.5, supplierAmount: 150, currency: 'AED',
      note: `Early check-in from 08:00 on ${newIn} confirmed by the hotel: AED 157.50 incl. VAT.`,
      expiresAt: new Date(Date.now() + 2 * 864e5).toISOString(),
    });
    // agent accepts and pays
    const before = await creditAvailable(page);
    await page.goto(bookingUrl);
    await page.getByRole('button', { name: /^History/ }).first().click({ timeout: 60_000 });
    await seen(page, /Charge:? AED 157\.50/);
    // "Accept & Pay AED 157.50" opens a menu (Pay From Wallet / Pay From Credit Line), then a confirm dialog
    await page.getByRole('button', { name: /^Accept & Pay AED 157\.50$/ }).first().click();
    await page.getByRole('menuitem', { name: /Pay From Credit Line/i }).click();
    const confirm = page.locator('[role=dialog]:visible').filter({ hasText: 'from your credit line?' });
    await expect(confirm).toContainText(`AED 157.50 is charged to your credit line now and change ${amd.reference} goes ahead.`);
    const [acc] = await Promise.all([
      page.waitForResponse(r => /\/amendments\/\d+\/accept$/.test(r.url()) && r.request().method() === 'POST', { timeout: 60_000 }),
      confirm.getByRole('button', { name: /^Pay AED 157\.50$/ }).click(),
    ]);
    expect(acc.status()).toBe(200);
    expect((await acc.json()).status).toBe('Accepted');
    await seen(page, /Accepted — in progress.*Paid from your credit line/);
    paidTotal += 157.5;
    await expect.poll(() => creditAvailable(page), { timeout: 60_000 }).toBeCloseTo(before - 157.5, 2);
    // the team completes it in the ERP (10 Dec 2026: answered 400 "The agent portal isn't answering back-office
    // requests" for minutes, and until it is completed the agent cannot cancel the booking)
    await expect.poll(async () => {
      const s = (await erpGet(`/reservation-amendments/${amd.id}`)).status;
      if (s !== 'Completed') await erpSend('POST', `/reservation-amendments/${amd.id}/complete`, { note: 'Early check-in from 08:00 arranged with the hotel.', serviceUpdates: [] }).catch(e => console.log(String(e).slice(0, 200)));
      return (await erpGet(`/reservation-amendments/${amd.id}`)).status;
    }, { timeout: 180_000, intervals: [20_000] }).toBe('Completed');
  });

  test('AMM-05: cancel (free) -> everything paid comes back', async () => {
    test.setTimeout(300_000);
    const { charge, refund } = await cancelBooking(page, bookingUrl);
    cancelled = true;
    expect(charge).toBe(0);
    expect(refund).toBeCloseTo(paidTotal, 2);
    expect(await creditAvailable(page)).toBeCloseTo(creditStart, 2);
  });
});

/* ============================================================================ B */
test.describe('G8-B: change inside a penalty band', () => {
  test.describe.configure({ mode: 'serial' });
  test.skip(process.env.B2B_AMM_SKIP_PENALTY === '1', 'B2B_AMM_SKIP_PENALTY=1');
  const G = realisticGuests();
  const HOTEL = 'Rove Downtown';
  const IN_DEFAULT = plus(dubaiToday(), Number(process.env.B2B_AMM_PEN_DAYS || 8));
  const RESUME = process.env.B2B_AMM_PEN_RESUME;   // B2B booking number of a run that stopped after booking
  let inDate = IN_DEFAULT;
  let page: Page;
  let bookingUrl = '', confirmation = '', price = 0, bands: Band[] = [], cancelled = false, shortened = false;

  test.beforeAll(async ({ browser }) => { page = await browser.newPage(); });
  test.afterAll(async () => {
    test.setTimeout(300_000);
    if (bookingUrl && !cancelled) await cancelBooking(page, bookingUrl).then(r => console.log('cleanup cancel', r)).catch(e => console.log('CLEANUP FAILED - cancel', bookingUrl, 'by hand', e));
    await page.close();
  });

  test('PEN-AMM-01: 2 nights, then one night shorter -> the removed night is charged at the band, the rest comes back', async () => {
    test.setTimeout(500_000);
    // 10 Dec 2026: the Review offers the whole removed night back ("You get back AED 441.00" instead of 220.50)
    test.fail(true, 'PB2B-54: shortening inside a penalty band refunds the removed night in full');
    let IN = IN_DEFAULT;
    if (RESUME) {            // a run that booked but stopped: carry on with that booking (no second booking)
      bookingUrl = `/bookings/${RESUME}`;
      const l = (await erpLine(bookingUrl)).line;
      price = l.amount; IN = l.serviceDate.slice(0, 10);
    } else {
      price = await openCheckout(page, HOTEL, local(IN), local(plus(IN, 2)));
      confirmation = await payFromCredit(page, G, `${G.last} - ${HOTEL}`);
      bookingUrl = await bookingPage(G, confirmation);
    }
    inDate = IN;
    const erp = await erpLine(bookingUrl);
    bands = (await erpGet(`/suppliers/services/contracts/${erp.line.serviceContractId}`)).cancellationPolicies;
    const daysBefore = daysBetween(dubaiToday(), inDate);
    const removed = price / 2;
    const expected = expectedCharge(bands, daysBefore, removed, 1);
    expect(expected, `a penalty band applies ${daysBefore} days before arrival`).toBeGreaterThan(0);

    const before = await creditAvailable(page);   // read BEFORE the change dialog: it opens the Accounts page
    const q = await quoteDateChange(page, bookingUrl, inDate, plus(inDate, 1));
    test.info().annotations.push({ type: 'review', description: `${q.text}\nexpected charge ${expected} on the removed night ${removed}` });
    expect(q.now, 'new price = 1 night').toBeCloseTo(removed, 2);
    expect(q.charge, 'charge for the removed night').toBeCloseTo(expected, 2);
    await confirmChange(page);
    shortened = true;
    expect(await creditAvailable(page), 'refund = removed night - charge').toBeCloseTo(before + removed - expected, 2);
  });

  test('PEN-AMM-02: cancel what is left -> charged at the band', async () => {
    test.setTimeout(300_000);
    test.skip(!bookingUrl, 'no booking');
    // while PB2B-54 is open PEN-AMM-01 stops before the change: then the whole 2-night stay is cancelled
    const left = shortened ? price / 2 : price;
    const night = left;
    const expected = expectedCharge(bands, daysBetween(dubaiToday(), inDate), left, shortened ? 1 : 2);
    const { charge, refund } = await cancelBooking(page, bookingUrl);
    cancelled = true;
    expect(charge).toBeCloseTo(expected, 2);
    expect(refund).toBeCloseTo(night - expected, 2);
  });
});
