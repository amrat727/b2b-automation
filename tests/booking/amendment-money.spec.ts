import { Page } from '@playwright/test';
import { test, expect } from '../_helpers/fixtures';
import { Band, erpDispose, erpGet, erpReservationByConfirmation, erpSend, expectedCharge } from '../_helpers/erp-api';
import { cancelBooking, creditAvailable, dubaiToday, daysBetween, isoDay, money, openBooking, openCheckout, pageText, payFromCredit, realisticGuests } from '../_helpers/helpers';

/*
 * Gap G8 of reports/Test-Cases/Booking-Flow-Scenario-Gaps.md (erp-automation repo): booking changes that move money.
 * REAL BOOKINGS on the agent's credit line (realistic guests, DMC hotels), cancelled at the end.
 *
 * A. Creekside Heritage Deluxe, 3 nights in the free-cancellation window (contract 193: Double 500 + 5 % VAT = 525/night)
 *   AMM-01 book 3 nights                                    -> credit down by 3 x 525
 *   AMM-02 instant change: one night shorter                -> new price 2 x 525, the difference (525) comes back
 *   AMM-03 instant change: same length, dates moved a week  -> no money moves, ERP dates and allotment follow
 *   AMM-04 special request -> the team quotes AED 157.50 in the ERP -> the agent accepts and pays from credit
 *   AMM-05 cancel (free) -> everything paid comes back
 * B. Rove Downtown, 2 nights inside a penalty band (contract 182 bands)
 *   PEN-AMM-01 book, then one night shorter -> the removed night is charged at the band, the rest comes back
 *   PEN-AMM-02 cancel the rest -> charged at the band
 *
 * ERP writes (approved for this gap): AMM-04 sends the team's quote and completes the request through the ERP API,
 * as the reservations team would in Amendment Requests.
 * Settings: B2B_AMM_IN (default 2027-03-15), B2B_AMM_PEN_DAYS (default 8 days ahead for B), B2B_AMM_SKIP_PENALTY=1.
 */
const A_IN = process.env.B2B_AMM_IN || '2027-03-15';
const NIGHT = 525;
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
  const paid = money(t.match(/Paid for the current booking AED ([\d,.]+)/)?.[1] ?? 'NaN');
  const now = money(t.match(/New price AED ([\d,.]+)/)![1]);
  const pay = t.match(/You pay AED ([\d,.]+)/)?.[1];
  const back = t.match(/(?:refund|back|credited|returned)[^A]{0,40}AED ([\d,.]+)/i)?.[1];
  const charge = t.match(/(?:charge|penalty|fee)[^A]{0,40}AED ([\d,.]+)/i)?.[1];
  return { text: t.slice(t.indexOf('Review') >= 0 ? t.indexOf('Review') : 0).slice(0, 900), paid, now, pay: pay ? money(pay) : 0, back: back ? money(back) : 0, charge: charge ? money(charge) : 0 };
}

/** go through the rest of the change dialog: Next (credit line if a payment is asked), consent, Change Booking */
async function confirmChange(page: Page) {
  for (let i = 0; i < 3; i++) {
    const next = dlg(page).getByRole('button', { name: /^Next$/i });
    if (!(await next.isVisible({ timeout: 3_000 }).catch(() => false))) break;
    await next.click();
    const credit = dlg(page).getByText('Credit line', { exact: true }).first();
    if (await credit.isVisible({ timeout: 2_000 }).catch(() => false)) await credit.click();
  }
  const consent = dlg(page).getByRole('checkbox').first();
  if (await consent.isVisible({ timeout: 3_000 }).catch(() => false)) await consent.check();
  await dlg(page).getByRole('button', { name: /^Change Booking$/i }).click();
  await seen(page, 'Booking changed', 90_000);
}

const erpLine = async (g: ReturnType<typeof realisticGuests>, conf: string) => {
  const r = await erpReservationByConfirmation(g.leadName, conf);
  expect(r, `ERP reservation for ${conf}`).not.toBeNull();
  return r!;
};

test.afterAll(async () => { await erpDispose(); });

/* ============================================================================ A */
test.describe('G8-A: shorter stay, date shift, team quote paid by the agent', () => {
  test.describe.configure({ mode: 'serial' });
  const G = realisticGuests();
  const HOTEL = 'Creekside Heritage Hotel';
  let page: Page;
  let bookingUrl = '', confirmation = '', creditStart = 0, paidTotal = 0, cancelled = false;

  test.beforeAll(async ({ browser }) => { page = await browser.newPage(); });
  test.afterAll(async () => {
    test.setTimeout(300_000);
    if (bookingUrl && !cancelled) await cancelBooking(page, bookingUrl).then(r => console.log('cleanup cancel', r)).catch(e => console.log('CLEANUP FAILED - cancel', bookingUrl, 'by hand', e));
    await page.close();
  });

  test('AMM-01: book Heritage Deluxe 3 nights -> credit down by 3 x 525', async () => {
    test.setTimeout(400_000);
    creditStart = await creditAvailable(page);
    const price = await openCheckout(page, HOTEL, local(A_IN), local(plus(A_IN, 3)), /Heritage Deluxe Room/);
    expect(price).toBe(3 * NIGHT);
    confirmation = await payFromCredit(page, G, `${G.last} - ${HOTEL}`);
    bookingUrl = await openBooking(page, G.leadName);
    paidTotal = price;
    expect(await creditAvailable(page)).toBeCloseTo(creditStart - paidTotal, 2);
  });

  test('AMM-02: one night shorter -> new price 2 x 525, AED 525 comes back to the credit line', async () => {
    test.setTimeout(300_000);
    const q = await quoteDateChange(page, bookingUrl, A_IN, plus(A_IN, 2));
    test.info().annotations.push({ type: 'review', description: q.text });
    expect(q.paid).toBe(3 * NIGHT);
    expect(q.now).toBe(2 * NIGHT);
    expect(q.pay, 'nothing to pay').toBe(0);
    const before = await creditAvailable(page);
    await confirmChange(page);
    paidTotal = 2 * NIGHT;
    expect(await creditAvailable(page), 'the difference is refunded').toBeCloseTo(before + NIGHT, 2);
    const erp = await erpLine(G, confirmation);
    expect(erp.line.amount).toBe(2 * NIGHT);
    expect(String(erp.line.serviceEndDate).slice(0, 10)).toBe(plus(A_IN, 2));
  });

  test('AMM-03: same 2 nights a week later -> no money moves, the ERP dates follow', async () => {
    test.setTimeout(300_000);
    const newIn = plus(A_IN, 7);
    const q = await quoteDateChange(page, bookingUrl, newIn, plus(newIn, 2));
    test.info().annotations.push({ type: 'review', description: q.text });
    expect(q.now).toBe(2 * NIGHT);
    expect(q.pay).toBe(0);
    const before = await creditAvailable(page);
    await confirmChange(page);
    expect(await creditAvailable(page)).toBeCloseTo(before, 2);
    const erp = await erpLine(G, confirmation);
    expect(String(erp.line.serviceDate).slice(0, 10)).toBe(newIn);
    expect(erp.line.amount).toBe(2 * NIGHT);
  });

  test('AMM-04: special request -> team quotes AED 157.50 in the ERP -> agent accepts and pays from credit', async () => {
    test.setTimeout(400_000);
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
    const erp = await erpLine(G, confirmation);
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
    await dlg(page).getByRole('button', { name: /^Accept/i }).first().click();
    await confirmChange(page).catch(async () => {   // the accept dialog may use its own final button
      await dlg(page).getByRole('button', { name: /^(Accept|Pay|Confirm)/i }).last().click();
    });
    paidTotal += 157.5;
    await expect.poll(() => creditAvailable(page), { timeout: 60_000 }).toBeCloseTo(before - 157.5, 2);
    // team completes it
    const after = await erpGet(`/reservation-amendments/${amd.id}`);
    test.info().annotations.push({ type: 'erp status after payment', description: after.status });
    if (after.status !== 'Completed') await erpSend('POST', `/reservation-amendments/${amd.id}/complete`, { note: 'Early check-in arranged with the hotel.', serviceUpdates: [] });
    expect((await erpGet(`/reservation-amendments/${amd.id}`)).status).toBe('Completed');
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
  const IN = plus(dubaiToday(), Number(process.env.B2B_AMM_PEN_DAYS || 8));
  let page: Page;
  let bookingUrl = '', confirmation = '', price = 0, bands: Band[] = [], cancelled = false;

  test.beforeAll(async ({ browser }) => { page = await browser.newPage(); });
  test.afterAll(async () => {
    test.setTimeout(300_000);
    if (bookingUrl && !cancelled) await cancelBooking(page, bookingUrl).then(r => console.log('cleanup cancel', r)).catch(e => console.log('CLEANUP FAILED - cancel', bookingUrl, 'by hand', e));
    await page.close();
  });

  test('PEN-AMM-01: 2 nights, then one night shorter -> the removed night is charged at the band, the rest comes back', async () => {
    test.setTimeout(500_000);
    price = await openCheckout(page, HOTEL, local(IN), local(plus(IN, 2)));
    confirmation = await payFromCredit(page, G, `${G.last} - ${HOTEL}`);
    bookingUrl = await openBooking(page, G.leadName);
    const erp = await erpLine(G, confirmation);
    bands = (await erpGet(`/suppliers/services/contracts/${erp.line.serviceContractId}`)).cancellationPolicies;
    const daysBefore = daysBetween(dubaiToday(), IN);
    const removed = price / 2;
    const expected = expectedCharge(bands, daysBefore, removed, 1);
    expect(expected, `a penalty band applies ${daysBefore} days before arrival`).toBeGreaterThan(0);

    const q = await quoteDateChange(page, bookingUrl, IN, plus(IN, 1));
    test.info().annotations.push({ type: 'review', description: `${q.text}\nexpected charge ${expected} on the removed night ${removed}` });
    expect(q.now, 'new price = 1 night').toBeCloseTo(removed, 2);
    expect(q.charge, 'charge for the removed night').toBeCloseTo(expected, 2);
    const before = await creditAvailable(page);
    await confirmChange(page);
    expect(await creditAvailable(page), 'refund = removed night - charge').toBeCloseTo(before + removed - expected, 2);
  });

  test('PEN-AMM-02: cancel the remaining night -> charged at the band', async () => {
    test.setTimeout(300_000);
    const night = price / 2;
    const expected = expectedCharge(bands, daysBetween(dubaiToday(), IN), night, 1);
    const { charge, refund } = await cancelBooking(page, bookingUrl);
    cancelled = true;
    expect(charge).toBeCloseTo(expected, 2);
    expect(refund).toBeCloseTo(night - expected, 2);
    void isoDay;
  });
});
