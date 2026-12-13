import { test, expect } from '../_helpers/fixtures';
import { erpDispose, erpGet, erpSend } from '../_helpers/erp-api';
import { cancelBooking, creditAvailable, fillCheckout, openBooking, openCheckout, pageText, realisticGuests } from '../_helpers/helpers';

/*
 * Gap G7 of reports/Test-Cases/Booking-Flow-Scenario-Gaps.md (erp-automation repo): credit limit edges.
 *   CR-01  price ONE dirham above the available credit -> refused, nothing booked, nothing taken
 *   CR-02  price EXACTLY equal to the available credit -> allowed, available becomes 0
 *   CR-03  the booking of CR-02 is cancelled (free window) and the credit is back
 *
 * CHANGES A SETTING + ONE REAL BOOKING: for the run the agent's credit limit in the ERP is lowered to
 * "used + price - 1" and then "used + price" (so the edges cost one cheap booking, not AED 144,000), and is ALWAYS
 * put back to the original limit (afterAll). While it runs, other bookings of this agent would be refused - run it
 * alone. One realistic booking (Creekside Heritage Deluxe, 1 night, free cancellation) is made and cancelled free.
 *
 * Settings: B2B_AGENT_ID (ERP id of the QA agent, default 761), B2B_CR_IN (default 2027-03-08, 1 night).
 */
const AGENT = Number(process.env.B2B_AGENT_ID || 761);
const IN = process.env.B2B_CR_IN || '2027-03-08';
const OUT = new Date(Date.parse(IN + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10);
const HOTEL = 'Creekside Heritage Hotel';
const ROOM = /Heritage Deluxe Room/;
const G = realisticGuests();
const local = (d: string) => new Date(d + 'T00:00:00');

type Credit = { limit: number; used: number; available: number; allowed: boolean };
const credit = (): Promise<Credit> => erpGet(`/agent/agents/${AGENT}/credit`);
const setLimit = (limit: number, why: string) =>
  erpSend('PUT', `/agent/agents/${AGENT}/credit`, { allowed: true, limit, note: `Automated test G7 (credit limit edges): ${why}` });

test.describe.configure({ mode: 'serial' });

let original: Credit;
let price = 0;
let bookingUrl = '';
let cancelled = false;

test.beforeAll(async () => { original = await credit(); expect(original.allowed, 'the agent has a credit line').toBe(true); });
test.afterAll(async ({ browser }) => {
  test.setTimeout(300_000);
  await setLimit(original.limit, `put back to ${original.limit}`).catch(e => console.log('RESTORE FAILED', e));
  const now = await credit();
  console.log(`credit limit back to ${now.limit} (was ${original.limit}), available ${now.available}`);
  if (bookingUrl && !cancelled) {           // CR-03 did not get to it: cancel the run's booking (free window)
    const page = await browser.newPage();
    await cancelBooking(page, bookingUrl).then(r => console.log('cleanup cancel', r)).catch(e => console.log('CLEANUP CANCEL FAILED - cancel', bookingUrl, 'by hand', e));
    await page.close();
  }
  await erpDispose();
  expect(now.limit, 'the credit limit is back to the original').toBe(original.limit);
});

test('CR-01: price one dirham above the available credit -> refused, nothing booked', async ({ page }) => {
  test.setTimeout(400_000);
  price = await openCheckout(page, HOTEL, local(IN), local(OUT), ROOM);
  const before = await credit();
  await setLimit(before.used + price - 1, `available ${price - 1} for a ${price} booking`);
  await page.reload();
  await expect.poll(() => pageText(page), { timeout: 60_000 }).toMatch(/Pay now (?:\d+ services? )?AED [\d,.]+/);
  await fillCheckout(page, G, `${G.last} - ${HOTEL}`);
  await page.getByRole('button', { name: /^Pay AED/i }).click();
  const fromCredit = page.getByRole('button', { name: /from credit line/i });
  // either the credit-line option is not offered / disabled, or choosing it is refused with a reason
  if (await fromCredit.isEnabled({ timeout: 30_000 }).catch(() => false)) await fromCredit.click();
  await expect.poll(() => pageText(page), { timeout: 60_000 }).toMatch(/not enough|insufficient|exceed|credit limit|available credit/i);
  await expect(page.getByText('Booking confirmed')).toHaveCount(0);
  const after = await credit();
  expect(after.used, 'nothing was taken from the credit line').toBe(before.used);
});

test('CR-02: price exactly equal to the available credit -> booked, available becomes 0', async ({ page }) => {
  test.setTimeout(400_000);
  const before = await credit();
  await setLimit(before.used + price, `available exactly ${price}`);
  expect(await openCheckout(page, HOTEL, local(IN), local(OUT), ROOM)).toBe(price);
  await fillCheckout(page, G, `${G.last} - ${HOTEL}`);
  await page.getByRole('button', { name: /^Pay AED/i }).click();
  await page.getByRole('button', { name: /from credit line/i }).click({ timeout: 60_000 });
  await expect(page.getByText('Booking confirmed')).toBeVisible({ timeout: 90_000 });
  bookingUrl = await openBooking(page, G.leadName);
  const after = await credit();
  expect(after.available, 'available credit after the booking').toBeCloseTo(0, 2);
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
  await setLimit(original.limit, `put back to ${original.limit}`);
  expect(await creditAvailable(page)).toBeCloseTo((await credit()).available, 2);
});
