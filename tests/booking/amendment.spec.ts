import { Page } from '@playwright/test';
import { test, expect, skipWorkAs } from '../_helpers/fixtures';
import { erpBookingPath, erpDispose, erpGet } from '../_helpers/erp-api';
import { amount, amountRe, cancelBooking, cancelLeftover, creditAvailable, dubaiToday, isoDay, newGuests, openCheckout, pageText, payFromCredit } from '../_helpers/helpers';
import { contractPrice } from '../_helpers/pricing';

/*
 * END-TO-END booking CHANGES (amendments) on the portal - one REAL booking on the credit line, cancelled at the end.
 *   book Bastakiya Courtyard Hotel 60 days ahead (3 nights)
 *   -> Modify Booking > Change Dates (INSTANT): one night longer -> pay the difference from credit -> 4 nights
 *   -> Modify Booking > Special Request (goes to the team): AMD "Waiting for a quote", service locked, Cancel Booking off
 *   -> History > Withdraw -> Cancel Booking (free) -> everything paid comes back, credit back to the start
 * All prices are worked out from the ERP contract and promotions (contractPrice), never read from the portal.
 * Texts follow the portal build of 30 Dec 2026 ("Change Stay" in 5 steps with one date-range box).
 * Nobody else may use this agent's credit line while the file runs (the credit is compared to the cent).
 */
const HOTEL = 'Bastakiya Courtyard Hotel', SUPPLIER = 547;
const ROOM = 'Courtyard Room', PRODUCT = 223;
const day = (n: number) => new Date(Date.now() + n * 864e5);
const IN = day(60), OUT = day(63), NEW_OUT = day(64);

const short = (d: Date) => `${d.getDate()} ${d.toLocaleString('en-US', { month: 'short' })}`;
/** "28 Feb – 3 Mar 2027", "5 – 8 Feb 2027" (same month) */
const stay = (a: Date, b: Date) => `${a.getMonth() === b.getMonth() ? a.getDate() : short(a) + (a.getFullYear() === b.getFullYear() ? '' : ` ${a.getFullYear()}`)} – ${short(b)} ${b.getFullYear()}`;
const long = (d: Date) => `${short(d)} ${d.getFullYear()}`;

test.describe.configure({ mode: 'serial' });
test.describe('Booking changes - instant date change, special request, withdraw', () => {
  let page: Page;
  let G: Awaited<ReturnType<typeof newGuests>>;
  let PRICE = 0, NEW_PRICE = 0, DIFF = 0;      // from the contract
  let freeUntil = 0;                          // last day before arrival with a charge band (contract)
  let creditBefore = 0;
  let paid = false, cancelled = false;
  let bookingUrl = '';
  const dlg = () => page.locator('[role=dialog]:visible').last();
  // innerText keeps the spaces between elements (toContainText on the dialog does not)
  const seen = (re: RegExp | string, timeout = 60_000) => expect.poll(() => pageText(page), { timeout }).toMatch(re);
  // by its text: the accessible name of several buttons in the dialog is their tooltip
  const btn = (name: string) => dlg().locator('button', { hasText: new RegExp(`^${name}$`) });
  const AED = (n: number) => `AED\\W*${amountRe(n)}`;
  const openModify = async () => {
    await page.goto(bookingUrl);
    await page.getByRole('button', { name: /^Modify Booking$/i }).first().click({ timeout: 60_000 });
    await expect(dlg()).toContainText(/Modify booking/i);
  };
  const openHistory = async () => {
    await page.goto(bookingUrl);
    await page.getByRole('button', { name: /^History/ }).first().click({ timeout: 60_000 });
  };

  test.beforeAll(async ({ browser }) => {
    G = await newGuests();
    const three = await contractPrice(SUPPLIER, PRODUCT, isoDay(IN), isoDay(OUT), dubaiToday());
    const four = await contractPrice(SUPPLIER, PRODUCT, isoDay(IN), isoDay(NEW_OUT), dubaiToday());
    PRICE = three.total; NEW_PRICE = four.total; DIFF = Math.round((NEW_PRICE - PRICE) * 100) / 100;
    freeUntil = Math.max(...four.bands.filter((b: any) => !b.isNoShow).map((b: any) => b.daysTo));
    console.log(`expected: 3 nights ${PRICE}, 4 nights ${NEW_PRICE}, difference ${DIFF} - ${four.why}`);
    page = await browser.newPage(); await skipWorkAs(page);
  });
  test.afterAll(async () => {
    test.setTimeout(400_000);
    if (paid && !cancelled) {
      // an open request blocks the cancellation: withdraw it first
      if (bookingUrl) {
        await openHistory();
        const w = dlg().getByRole('button', { name: /^Withdraw$/ });
        if (await w.waitFor({ timeout: 8_000 }).then(() => true, () => false)) { await w.click(); await dlg().getByRole('button', { name: /^Withdraw$/ }).click(); await page.waitForTimeout(5_000); }
      }
      await cancelLeftover(page, G.leadName, '', bookingUrl);
    }
    await page?.close();
    await erpDispose();
  });

  test('TC-AMD-01: book the hotel on the credit line (3 nights, contract price)', async () => {
    test.setTimeout(400_000);
    creditBefore = await creditAvailable(page);
    expect(await openCheckout(page, HOTEL, IN, OUT, new RegExp(`^${ROOM}$`)), 'Pay now = the contract price').toBe(PRICE);
    paid = true;
    const conf = await payFromCredit(page, G, `${G.last} - ${HOTEL}`);
    bookingUrl = await erpBookingPath(G.leadName, conf);
    await page.goto(bookingUrl);
    await expect.poll(() => pageText(page), { timeout: 60_000 }).toMatch(new RegExp(`${G.leadName} Confirmed.*3 nights · 2 adults Confirmed Conf\\. ${conf} ${AED(PRICE)}`));
  });

  test('TC-AMD-02: Modify Booking offers the instant change and the team requests', async () => {
    await openModify();
    // build of 2 Jan 2027: "Change Now" (was "Change Dates, Guests or Room") and "Request Several Changes" (was "Send One Request")
    for (const b of ['Change Now', 'Special Request', 'Correct Details', 'Remove', 'Add Traveller', 'Request Several Changes'])
      await expect(btn(b).first(), b).toBeVisible();
    await expect(dlg().locator('button', { hasText: /^Cancel$/ }).first()).toBeVisible();   // its accessible name is the tooltip
    // new services (flight, hotel, activity, transfer) are added from the booking page now, not from this dialog
    await expect(page.locator('button', { hasText: /^Add Service$/ }).first()).toBeAttached();
  });

  test('TC-AMD-03: instant change - one night longer is quoted at the contract price with the new cancellation terms', async () => {
    test.setTimeout(240_000);
    await btn('Change Now').click();
    const range = dlg().getByLabel(/Check-in/).first();
    await range.click();
    for (const d of [IN, NEW_OUT]) {
      const cell = page.locator(`[role=gridcell][data-timestamp="${new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()}"]`).filter({ visible: true }).first();
      for (let i = 0; i < 3 && !(await cell.isVisible()); i++) await page.getByRole('button', { name: /next month/i }).click();
      await cell.click();
      await page.waitForTimeout(400);
    }
    await seen('4 nights — then choose the room');
    await dlg().getByRole('button', { name: /^Show Rooms$/i }).click();
    await seen(new RegExp(`${ROOM} · Room only Your current room Amended in place Free cancellation until \\d+ \\w+ ${AED(NEW_PRICE)} \\+${AED(DIFF)}`));
    await dlg().getByText('Your current room').first().click();
    await dlg().getByRole('button', { name: /^Review$/i }).click();
    await seen(new RegExp(`You pay ${AED(DIFF)}`));
    const t = await pageText(page);
    expect(t).toContain(`Dates ${stay(IN, OUT)} · 3 nights ${stay(IN, NEW_OUT)} · 4 nights`);
    expect(t).toMatch(new RegExp(`Paid for the current booking ${AED(PRICE)} New price ${AED(NEW_PRICE)} You pay ${AED(DIFF)}`));
    // cancellation terms of the new stay = the contract bands (21-14 days: one night, 13-7: 50 %, 6-0: 100 %)
    const before = (n: number) => long(new Date(IN.getTime() - n * 864e5));
    expect(freeUntil, 'contract: first band starts 21 days before arrival').toBe(21);
    expect(t).toMatch(new RegExp(`Booking ${before(22)} No charge ${before(21)} ${before(14)} ${AED(NEW_PRICE / 4)} ${before(13)} ${before(7)} 50% \\(${AED(NEW_PRICE / 2)}\\) ${before(6)} ${before(0)} 100% \\(${AED(NEW_PRICE)}\\)`));
  });

  test('TC-AMD-04: pay the difference from the credit line -> "Booking changed", 4 nights, credit down by the difference', async () => {
    test.setTimeout(300_000);
    await dlg().getByRole('button', { name: /^Next$/i }).click();
    await seen(new RegExp(`Pay the difference of ${AED(DIFF)}`));
    await dlg().getByText('Credit line', { exact: true }).first().click();
    await dlg().getByRole('button', { name: /^Next$/i }).click();
    await seen(new RegExp(`I accept the new price and pay ${AED(DIFF)}\\.`));
    await expect(dlg().getByRole('button', { name: /^Change Booking$/i })).toBeDisabled();       // consent first
    await dlg().getByRole('checkbox').first().check();
    await dlg().getByRole('button', { name: /^Change Booking$/i }).click();
    await seen('Booking changed', 90_000);
    await seen(new RegExp(`${AED(DIFF)} paid from your credit line\\.`));
    await page.goto(bookingUrl);
    await expect.poll(() => pageText(page), { timeout: 60_000 }).toMatch(new RegExp(`4 nights · 2 adults Confirmed Conf\\. PH\\d{6}-[A-Z0-9]{6} ${AED(NEW_PRICE)}`));
    expect(await creditAvailable(page)).toBeCloseTo(creditBefore - NEW_PRICE, 2);
    // the ERP reservation follows: same reservation, new end date and price
    const it = await erpGet(`/reservations/${bookingUrl.split('/').pop()}/itinerary`);
    const line = (Array.isArray(it) ? it : it.items).find((l: any) => !l.isCharge && !/cancel/i.test(l.status?.name ?? ''));
    expect(line.amount, 'ERP line amount').toBeCloseTo(NEW_PRICE, 2);
    expect(String(line.serviceEndDate).slice(0, 10), 'ERP check-out').toBe(isoDay(NEW_OUT));
  });

  test('TC-AMD-05: History lists the instant change as Done', async () => {
    await openHistory();
    await seen(new RegExp(`AMD-\\d+ Done Changed online by .*${long(IN)} – ${long(OUT)}.*→.*${long(IN)} – ${long(NEW_OUT)}`));
  });

  test('TC-AMD-06: special request goes to the team - "Waiting for a quote", the service is locked and Cancel Booking is off', async () => {
    test.setTimeout(240_000);
    await openModify();
    await btn('Special Request').click();
    await dlg().getByLabel('What do you need?').fill('Late check-out until 14:00');
    await dlg().getByLabel('Anything else we should know?').fill('Evening flight at 18:30 - a late check-out would help.');
    await dlg().getByRole('button', { name: /^Review$/i }).click();
    await seen(/You're asking us to: Request for .*: Late check-out until 14:00/);
    const [res] = await Promise.all([
      page.waitForResponse(r => /\/bookings\/\d+\/amendments$/.test(r.url()) && r.request().method() === 'POST', { timeout: 60_000 }),
      dlg().getByRole('button', { name: /^Send Request$/i }).click(),
    ]);
    expect(res.status()).toBe(200);
    expect((await res.json()).status).toBe('Requested');
    await openModify();
    await seen(/Modify Booking · #\d+ 1 open request/);          // build of 2 Jan 2027 (was "1 change request is already open on this booking")
    await seen("Can't be changed here");
    await expect(btn('Change Now')).toHaveCount(0);
    await page.goto(bookingUrl);
    await expect(page.getByText(`Mr ${G.leadName}`).first()).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole('button', { name: /^Cancel booking$/i })).toBeDisabled();
    await page.getByRole('button', { name: /^History/ }).first().click();
    await seen(/AMD-\d+ Waiting for a quote/);
  });

  test('TC-AMD-07: History times are in the company time zone (request and timeline)', async () => {
    // PB2B-39 (Complete): the request time was UTC while other times were local. The zone now stands behind each time.
    const zone = Object.values<any>(await erpGet('/system/configurations')).find((x: any) => x?.key === 'general.timeZone')?.value;
    expect(zone, 'ERP company time zone').toBeTruthy();
    const part = (d: Date, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { timeZone: zone, ...o }).formatToParts(d);
    const label = part(new Date(), { timeZoneName: 'shortOffset' }).find(p => p.type === 'timeZoneName')!.value;     // "GMT+5:30"
    const t = await pageText(page);
    const asked = t.match(/Requested by [^·]+· (\d+ \w+ \d{4}), (\d{2}):(\d{2}) (GMT\S*)/);
    expect(asked, 'time of the request').not.toBeNull();
    expect(asked![4], 'zone of the request time').toBe(label);
    const now = new Date(new Date().toLocaleString('en-US', { timeZone: zone }));
    const late = (now.getTime() - new Date(`${asked![1]} ${asked![2]}:${asked![3]}`).getTime()) / 60_000;
    expect(late, `asked ${asked![0]}, minutes ago in the company time zone`).toBeGreaterThanOrEqual(-1);
    expect(late).toBeLessThan(30);
    // build of 2 Jan 2027: the "Emails sent" lines are gone; each request has a Timeline with its zone in the day heading
    await dlg().getByRole('button', { name: /^Timeline/ }).first().click();
    await seen(/Hide Timeline \d+ \w+ \d{4} · GMT/);
    const zones = [...(await pageText(page)).matchAll(/Hide Timeline \d+ \w+ \d{4} · (GMT\S*)/g)].map(m => m[1]);
    expect(new Set(zones), 'timeline times use the same zone').toEqual(new Set([label]));
  });

  test('TC-AMD-08: withdraw the request -> Withdrawn, and the booking can be cancelled again', async () => {
    await dlg().getByRole('button', { name: /^Withdraw$/ }).click();
    await expect(dlg()).toContainText('Withdraw this request?');
    const [res] = await Promise.all([
      page.waitForResponse(r => /\/amendments\/\d+\/withdraw$/.test(r.url()) && r.request().method() === 'POST', { timeout: 60_000 }),
      dlg().getByRole('button', { name: /^Withdraw$/ }).click(),
    ]);
    expect(res.status()).toBe(200);
    expect((await res.json()).status).toBe('Withdrawn');
    await openHistory();
    await seen(/AMD-\d+ Withdrawn/);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: /^Cancel booking$/i })).toBeEnabled({ timeout: 30_000 });
  });

  test('TC-AMD-09: cancel the changed booking (free) -> full refund and the credit is back to the start', async () => {
    test.setTimeout(300_000);
    const { charge, refund } = await cancelBooking(page, bookingUrl);
    cancelled = true;
    expect(charge, 'cancellation charge in the free window').toBe(0);
    expect(refund, 'the first price and the difference come back').toBe(NEW_PRICE);
    await seen(new RegExp(`no cancellation charge; ${AED(NEW_PRICE)} is back in your account`));
    expect(await creditAvailable(page)).toBeCloseTo(creditBefore, 2);
  });

  test('TC-AMD-10: the whole refund is shown on the booking page and in Accounts (first price + difference)', async () => {
    // 30 Dec 2026: the credit line gets everything back, but the page and Accounts show only the refund of the first payment
    const no = `#${bookingUrl.split('/').pop()!.padStart(6, '0')}`;
    await page.goto('/finance');
    await seen(new RegExp(`Mr ${G.leadName} Credit line · Refund ${no}`));
    const refunds = [...(await pageText(page)).matchAll(new RegExp(`Credit line · Refund ${no} \\+AED\\W*([\\d,.]+)`, 'g'))].map(m => Number(m[1].replace(/,/g, '')));
    expect.soft(refunds.reduce((a, b) => a + b, 0), `Accounts: refunds of ${no} (${refunds.join(' + ')})`).toBeCloseTo(NEW_PRICE, 2);
    await page.goto(bookingUrl);
    await seen(/refunded to your credit line/);
    expect((await pageText(page)).match(/AED\W*([\d,.]+) ?refunded to your credit line/)?.[1], 'booking page: refunded').toBe(amount(NEW_PRICE));
  });
});
