import { test, expect, skipWorkAs } from '../_helpers/fixtures';
import type { Page } from '@playwright/test';
import { erpBookingPath, erpDispose, erpGet, liveReservationsOf } from '../_helpers/erp-api';
import { cancelBooking, cancelLeftover, creditLineButton, dubaiToday, fillCheckout, newGuests, openCheckout, pageText } from '../_helpers/helpers';
import { contractPrice, searchHotelRooms } from '../_helpers/pricing';

/*
 * Gap G10 of reports/Test-Cases/Booking-Flow-Scenario-Gaps.md (erp-automation repo): the last room.
 *   LR-01  double click on Pay (both checkout steps) -> ONE booking, the allotment goes down by one, credit taken once
 *   LR-02  two agents pay for the LAST room at the same moment -> only one is confirmed, the allotment never goes below 0
 *   LR-03  with the allotment used up the room is no longer offered as instant
 *   LR-04  all bookings cancelled (free window) -> the allotment is back to where it started
 *
 * REAL BOOKINGS (2, at most 3 if the race lets both through): Creekside Heritage Hotel, Royal Majlis Suite (room 114),
 * 1 night in April 2027 - free cancellation until 21 days before arrival, so every booking is cancelled free in LR-04
 * (afterAll repeats it if a test stopped). The suite has an allotment of 2 a night (allotment 47), so two bookings make
 * "the last room" without touching any setting.
 *
 * The expected price is worked out from the ERP contract and promotions (contractPrice), never read from the portal.
 *
 * Settings: B2B_LR_NIGHT (default 2027-04-20; the suite must have its full balance of 2 that night).
 */
const HOTEL = 'Creekside Heritage Hotel', SUPPLIER = 408;
const ROOM = /Royal Majlis Suite/;
const PRODUCT = 114;
const ALLOTMENT = 47;
const AGENT = Number(process.env.B2B_AGENT_ID || 761);
const NIGHT = process.env.B2B_LR_NIGHT || '2027-04-20';
const OUT = new Date(Date.parse(NIGHT + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10);
const local = (d: string) => new Date(d + 'T00:00:00');

const balance = async (): Promise<number> => {
  const a = await erpGet(`/suppliers/services/allotments/${ALLOTMENT}`);
  return a.days.find((d: any) => d.supplierProductId === PRODUCT && String(d.allotmentDate).startsWith(NIGHT)).balance;
};
const creditUsed = async (): Promise<number> => (await erpGet(`/agent/agents/${AGENT}/credit`)).used;

/** live (not cancelled) suite lines on the night in ERP reservations of this lead guest */
async function liveBookings(leadName: string): Promise<number[]> {
  const ids: number[] = [];
  for (const r of await liveReservationsOf(leadName)) {
    const it = await erpGet(`/reservations/${r.id}/itinerary`);
    const lines = (Array.isArray(it) ? it : it.items ?? []).filter((l: any) => !l.isCharge && String(l.serviceDate).startsWith(NIGHT) && !/cancel/i.test(l.status?.name ?? ''));
    if (lines.length) ids.push(r.id);
  }
  return ids;
}

/** what a checkout page ended with after paying: a confirmation number, or the message it showed */
async function outcome(page: Page): Promise<{ conf: string; text: string }> {
  await expect.poll(async () => /Booking confirmed|not available|no longer|sold out|could not|couldn't|failed|unable|try again|on request/i.test(await pageText(page)), { timeout: 120_000 }).toBe(true);
  const text = await pageText(page);
  return { conf: /Booking confirmed/.test(text) ? (text.match(/PH\d{6}-[A-Z0-9]{6}/)?.[0] ?? '') : '', text: text.slice(0, 600) };
}

test.describe.configure({ mode: 'serial' });

let start = 0, PRICE = 0;
const tried: string[] = [];      // lead names that pressed the credit-line button (for the clean-up)
const made: { lead: string; conf: string }[] = [];
const urls: string[] = [];
let cleaned = false;

test.beforeAll(async () => {
  start = await balance();
  PRICE = (await contractPrice(SUPPLIER, PRODUCT, NIGHT, OUT, dubaiToday())).total;
  console.log(`suite allotment ${start}, contract price ${PRICE}`);
  test.skip(start !== 2, `the suite needs its full balance of 2 on ${NIGHT} (now ${start}) - pick another night with B2B_LR_NIGHT`);
});
test.afterAll(async ({ browser }) => {
  test.setTimeout(600_000);
  if (!cleaned) for (const lead of tried) {      // a test stopped before LR-04: cancel what was booked (free window)
    const page = await browser.newPage(); await skipWorkAs(page);
    await cancelLeftover(page, lead);
    await page.close();
  }
  await erpDispose();
});

test('LR-01: double click on Pay -> one booking, allotment down by one, credit taken once', async ({ page }) => {
  test.setTimeout(400_000);
  const g = await newGuests();
  const price = await openCheckout(page, HOTEL, local(NIGHT), local(OUT), ROOM);
  expect(price, 'checkout = the contract price').toBe(PRICE);
  const used0 = await creditUsed();
  await fillCheckout(page, g, `${g.last} - ${HOTEL}`);
  await page.getByRole('button', { name: /^Pay AED/i }).dblclick();
  const fromCredit = await creditLineButton(page);
  tried.push(g.leadName);
  await fromCredit.dblclick();
  const r = await outcome(page);
  expect(r.conf, `confirmed - page said: ${r.text}`).not.toBe('');
  made.push({ lead: g.leadName, conf: r.conf });
  await page.waitForTimeout(20_000);            // a second booking from the second click would land by now
  const ids = await liveBookings(g.leadName);
  test.info().annotations.push({ type: 'booking', description: `${g.leadName} ${r.conf}, ERP reservations ${ids.join(', ')}, price ${price}` });
  expect(ids.length, 'one ERP reservation for the double click').toBe(1);
  expect(await balance(), 'the suite allotment went down by one').toBe(start - 1);
  // other sessions may book with the same agent at the same time - so only a soft check on the credit
  expect.soft(await creditUsed() - used0, 'credit taken once').toBeCloseTo(price, 2);
});

test('LR-02: two agents pay for the LAST suite at the same moment -> only one is confirmed', async ({ browser }) => {
  test.setTimeout(600_000);
  expect(await balance(), 'one suite left').toBe(1);
  const pages = await Promise.all([0, 1].map(async () => (await browser.newContext({ storageState: 'playwright/.auth/b2b.json' })).newPage()));
  await Promise.all(pages.map(skipWorkAs));
  const guests = [await newGuests(), await newGuests()];
  if (guests[1].last === guests[0].last) guests[1] = { ...guests[1], last: guests[0].last === 'Novak' ? 'Costa' : 'Novak', leadName: `${guests[1].lead} ${guests[0].last === 'Novak' ? 'Costa' : 'Novak'}` };
  // both get to the checkout while the suite is still free...
  for (const [i, p] of pages.entries()) { expect(await openCheckout(p, HOTEL, local(NIGHT), local(OUT), ROOM), 'checkout = the contract price').toBe(PRICE); await fillCheckout(p, guests[i], `${guests[i].last} - ${HOTEL}`); }
  // ...and pay at the same moment (step 1 holds the room with the supplier, step 2 takes the credit)
  await Promise.all(pages.map(p => p.getByRole('button', { name: /^Pay AED/i }).click()));
  // both wait for the payment step (each shows 'Held with the supplier'), then both press 'from credit line' together
  const held = await Promise.all(pages.map(p => creditLineButton(p, 90_000).catch(() => null)));
  const heldTexts = await Promise.all(pages.map(async p => /Held with the supplier/i.test(await pageText(p))));
  console.log('HOLDS', `payment step reached: ${held.map(h => !!h).join(', ')}; held with the supplier: ${heldTexts.join(', ')}`);
  test.info().annotations.push({ type: 'holds', description: `payment step reached: ${held.map(h => !!h).join(', ')}; held with the supplier: ${heldTexts.join(', ')}` });
  held.forEach((b, i) => { if (b) tried.push(guests[i].leadName); });
  await Promise.all(held.map(b => b?.click()));
  const results = await Promise.all(pages.map(p => outcome(p).catch(async () => ({ conf: '', text: (await pageText(p)).slice(0, 600) }))));
  results.forEach((r, i) => { if (r.conf) made.push({ lead: guests[i].leadName, conf: r.conf }); });
  const raceLine = results.map((r, i) => `${guests[i].leadName}: ${r.conf || 'NOT booked - ' + r.text}`).join(' | ');
  console.log('RACE', raceLine);
  test.info().annotations.push({ type: 'race', description: raceLine });
  await Promise.all(pages.map(p => p.context().close()));
  expect(results.filter(r => r.conf).length, 'exactly one of the two agents got the last suite').toBe(1);
  expect(await balance(), 'allotment used up, never below 0').toBe(0);
});

test('LR-03: with the allotment used up the suite is not offered as an instant room', async () => {
  const suites = (await searchHotelRooms(HOTEL, NIGHT, OUT, 2)).filter(r => Number(r.roomCode) === PRODUCT);
  test.info().annotations.push({ type: 'search', description: JSON.stringify(suites.map(r => ({ board: r.board, price: r.totalPrice, onRequest: r.onRequest }))) });
  expect(suites.filter(r => !r.onRequest), 'no instant suite left').toEqual([]);
});

test('LR-04: every booking cancelled free -> the allotment is back to the start', async ({ page }) => {
  test.setTimeout(600_000);
  for (const m of made) {
    const url = await erpBookingPath(m.lead, m.conf);
    urls.push(url);
    const r = await cancelBooking(page, url);
    expect(r.charge, `${m.lead} cancelled free`).toBe(0);
  }
  cleaned = true;
  await expect.poll(balance, { timeout: 120_000, message: 'allotment back to the start' }).toBe(start);
});
