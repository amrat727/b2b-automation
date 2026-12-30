import { test, expect, skipWorkAs } from '../_helpers/fixtures';
import { erpBookingPath, erpDispose, erpGet, erpSend } from '../_helpers/erp-api';
import { cancelBooking, cancelLeftover, creditAvailable, creditLineButton, dubaiToday, fillCheckout, money, newGuests, openCheckout, pageText } from '../_helpers/helpers';
import { contractPrice } from '../_helpers/pricing';

/*
 * Gap G7 of reports/Test-Cases/Booking-Flow-Scenario-Gaps.md (erp-automation repo): credit limit edges.
 *   CR-01  price ONE dirham above the available credit -> refused, nothing booked, nothing taken
 *   CR-02  price EXACTLY equal to the available credit -> allowed, available becomes 0
 *   CR-03  the booking of CR-02 is cancelled (free window) and the credit is back
 *   CR-04  portal and ERP show the same available credit (on its own, so a difference does not stop CR-01..03)
 * "Available" is the ERP's limit minus used. The expected price comes from the ERP contract and promotions.
 *
 * CHANGES A SETTING + ONE REAL BOOKING: for the run the agent's credit limit in the ERP is lowered to
 * "used + price - 1" and then "used + price" (so the edges cost one cheap booking, not AED 144,000), and is ALWAYS
 * put back to the original limit (afterAll). While it runs, other bookings of this agent would be refused - run it
 * alone. One realistic booking (Creekside Heritage Deluxe, 1 night, free cancellation) is made and cancelled free.
 *
 * Settings: B2B_AGENT_ID (ERP id of the QA agent, default 761), B2B_CR_IN (default 2027-03-08, 1 night),
 * B2B_CR_GAP (default 0): while the portal shows less available credit than the ERP (CR-04), give the difference here to
 * test the edge on the portal's own figure, e.g. B2B_CR_GAP=360.02. Leave it out for the real check.
 */
const AGENT = Number(process.env.B2B_AGENT_ID || 761);
const IN = process.env.B2B_CR_IN || '2027-03-08';
const OUT = new Date(Date.parse(IN + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10);
const GAP = Number(process.env.B2B_CR_GAP || 0);
const HOTEL = 'Creekside Heritage Hotel', SUPPLIER = 408;
const ROOM = /Heritage Deluxe Room/, PRODUCT = 113;
const local = (d: string) => new Date(d + 'T00:00:00');

type Credit = { limit: number; used: number; available: number; allowed: boolean };
const credit = (): Promise<Credit> => erpGet(`/agent/agents/${AGENT}/credit`);
const setLimit = (limit: number, why: string) =>
  erpSend('PUT', `/agent/agents/${AGENT}/credit`, { allowed: true, limit, note: `Credit limit check with the agent portal: ${why}` });

test.describe('Credit limit edges', () => {
test.describe.configure({ mode: 'serial' });

let original: Credit;
let G: Awaited<ReturnType<typeof newGuests>>;
let price = 0;                 // from the contract
let bookingUrl = '', confirmation = '';
let paid = false, cancelled = false;

test.beforeAll(async () => {
  original = await credit();
  expect(original.allowed, 'the agent has a credit line').toBe(true);
  console.log(`BEFORE: limit ${original.limit}, used ${original.used}, available ${original.available}`);
  G = await newGuests();
  price = (await contractPrice(SUPPLIER, PRODUCT, IN, OUT, dubaiToday())).total;
});
test.afterAll(async ({ browser }) => {
  test.setTimeout(300_000);
  await setLimit(original.limit, `put back to ${original.limit}`).catch(e => console.log('RESTORE FAILED', e));
  const now = await credit();
  console.log(`credit limit back to ${now.limit} (was ${original.limit}), available ${now.available}`);
  if (paid && !cancelled) {                 // CR-03 did not get to it: cancel the run's booking (free window)
    const page = await browser.newPage(); await skipWorkAs(page);
    await cancelLeftover(page, G.leadName, confirmation, bookingUrl);
    await page.close();
  }
  await erpDispose();
  expect(now.limit, 'the credit limit is back to the original').toBe(original.limit);
});

test('CR-01: price one dirham above the available credit -> refused, nothing booked', async ({ page }) => {
  test.setTimeout(400_000);
  expect(await openCheckout(page, HOTEL, local(IN), local(OUT), ROOM), 'checkout = the contract price').toBe(price);
  const before = await credit();
  await setLimit(before.used + price + GAP - 1, `available ${price - 1} for a ${price} booking`);
  await page.reload();
  await expect.poll(() => pageText(page), { timeout: 60_000 }).toMatch(/Pay now (?:\d+ services? )?AED [\d,.]+/i);
  await fillCheckout(page, G, `${G.last} - ${HOTEL}`);
  await page.getByRole('button', { name: /^Pay AED/i }).click();
  // either the credit-line option is not offered / disabled, or choosing it is refused with a reason
  const fromCredit = await creditLineButton(page, 30_000).catch(() => null);
  console.log('CR-01 page:', (await pageText(page)).match(/Payment method.{0,500}|Secure payment.{0,500}/i)?.[0]);
  if (await fromCredit?.isEnabled()) { paid = true; await fromCredit!.click(); }   // paid: clean up if it is booked after all
  // 30 Dec 2026 build: 'Credit line Available AED 471.50 AED .. used of AED .. Short by AED 1.00 — request a higher limit from Wallet & credit.'
  const refusal = /Credit line Available AED\W*([\d,.]+) .{0,80}Short by AED\W*([\d,.]+) — request a higher limit/;
  await expect.poll(() => pageText(page), { timeout: 60_000 }).toMatch(refusal);
  const m = (await pageText(page)).match(refusal)!;
  expect(money(m[2]), 'short by = price less the available credit shown (CR-04 compares that figure with the ERP)').toBeCloseTo(price - money(m[1]), 2);
  if (await fromCredit?.isVisible()) await expect(fromCredit!, 'cannot pay from the credit line').toBeDisabled();
  await expect(page.getByText('Booking confirmed')).toHaveCount(0);
  const after = await credit();
  expect(after.used, 'nothing was taken from the credit line').toBe(before.used);
});

test('CR-02: price exactly equal to the available credit -> booked, available becomes 0', async ({ page }) => {
  test.setTimeout(400_000);
  const before = await credit();
  await setLimit(before.used + price + GAP, `available exactly ${price}`);
  expect(await openCheckout(page, HOTEL, local(IN), local(OUT), ROOM)).toBe(price);
  await fillCheckout(page, G, `${G.last} - ${HOTEL}`);
  await page.getByRole('button', { name: /^Pay AED/i }).click();
  await expect(page.getByText(/^Credit line$/i).or(page.getByRole('button', { name: /from credit line/i })).filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 });
  expect(await pageText(page), 'enough credit: nothing is short').not.toMatch(/Credit line Available.{0,140}Short by AED/);
  const fromCredit = await creditLineButton(page);
  await expect(fromCredit, `Pay from credit line with exactly ${price} available - page: ${(await pageText(page)).match(/Credit line.{0,160}/i)?.[0]}`).toBeEnabled();
  paid = true;
  await fromCredit.click();
  await expect(page.getByText('Booking confirmed')).toBeVisible({ timeout: 90_000 });
  confirmation = (await pageText(page)).match(/PH\d{6}-[A-Z0-9]{6}/)?.[0] ?? '';
  expect(confirmation, 'confirmation number').not.toBe('');
  bookingUrl = await erpBookingPath(G.leadName, confirmation);     // by confirmation, never by name alone
  const after = await credit();
  expect(after.available, 'available credit after the booking').toBeCloseTo(GAP, 2);
  expect(after.used).toBeCloseTo(before.used + price, 2);
});

test('CR-03: cancel the booking (free) -> the credit is back', async ({ page }) => {
  test.setTimeout(300_000);
  test.skip(!bookingUrl, 'no booking was made');
  const before = await credit();
  const { charge, refund } = await cancelBooking(page, bookingUrl);
  cancelled = true;
  expect(charge).toBe(0);
  expect(refund).toBe(price);
  await expect.poll(async () => (await credit()).used, { timeout: 60_000 }).toBeCloseTo(before.used - price, 2);
});
});

test('CR-04: the portal shows the same available credit as the ERP (limit minus used)', async ({ page }) => {
  const portal = await creditAvailable(page);
  const erp = await credit();                    // read within seconds of each other
  await erpDispose();
  expect(portal, `portal available, ERP: limit ${erp.limit} - used ${erp.used}`).toBeCloseTo(erp.available, 2);
});
