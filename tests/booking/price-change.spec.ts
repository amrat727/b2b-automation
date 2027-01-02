import { test, expect } from '../_helpers/fixtures';
import { erpDispose, erpGet, erpSend } from '../_helpers/erp-api';
import { contractPrice, searchHotelRooms } from '../_helpers/pricing';
import { creditLineButton, dubaiToday, fillCheckout, money, openCheckout, pageText, realisticGuests } from '../_helpers/helpers';

/*
 * Gap G11 of reports/Test-Cases/Booking-Flow-Scenario-Gaps.md (erp-automation repo): the price changes between the
 * search and the payment -> the agent must see (and pay) the NEW price, never the old one.
 *
 * How: open the checkout for Creekside Heritage Deluxe, 3 nights in March 2027, while the early-booking promotion
 * CHH-EB10 (id 43, 10 %) is on (contract price less 10 %). Then switch the promotion OFF in the ERP (the price becomes
 * the plain contract price)
 * and carry on with the checkout.
 *
 * Both prices are worked out from the ERP contract 193 and the promotion (contractPrice) and compared with the search.
 *
 * CHANGES A SETTING, NO BOOKING: promotion 43 is off for about a minute and is ALWAYS switched back on (afterAll).
 * The test never clicks "from credit line", so nothing is paid or booked. Other runs that price Creekside in March
 * at the same time would see the full price - run it alone.
 */
const PROMO = 43;
const HOTEL = 'Creekside Heritage Hotel', SUPPLIER = 408, PRODUCT = 113;
const IN = '2027-03-15', OUT = '2027-03-18';
const local = (d: string) => new Date(d + 'T00:00:00');
const G = realisticGuests();

test.describe.configure({ mode: 'serial' });
let wasActive = true;
let withPromo = 0, without = 0, summary = 0;
const fmt = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
test.beforeAll(async () => { wasActive = (await erpGet(`/suppliers/services/promotions/${PROMO}`)).isActive; expect(wasActive, 'promotion 43 is on before the test').toBe(true); });
test.afterAll(async () => {
  if (wasActive && !(await erpGet(`/suppliers/services/promotions/${PROMO}`)).isActive) await erpSend('POST', `/suppliers/services/promotions/${PROMO}/activate`, {});
  // if switching it back on dropped the approval, approve it again (status 2 = Approved, as before the test)
  if ((await erpGet(`/suppliers/services/promotions/${PROMO}`)).status !== 2) await erpSend('PUT', `/suppliers/services/promotions/${PROMO}/status`, { status: 2 });
  const now = await erpGet(`/suppliers/services/promotions/${PROMO}`);
  await erpDispose();
  expect(now.isActive, 'promotion 43 is back on').toBe(true);
  expect(now.status, 'promotion 43 still approved').toBe(2);
});

test('PC-01: promotion switched off after the checkout opened -> Pay shows the new price, not the promotion price', async ({ page }) => {
  test.setTimeout(400_000);
  const room = (await searchHotelRooms(HOTEL, IN, OUT, 2)).find((r: any) => /Heritage Deluxe Room/.test(r.name) && r.promotions?.length) as any;
  expect(room, 'Deluxe offered with the early booking').toBeTruthy();
  const e = await contractPrice(SUPPLIER, PRODUCT, IN, OUT, dubaiToday());
  withPromo = e.total; without = e.base;
  expect(withPromo, 'the promotion lowers the price').toBeLessThan(without);
  expect([room.totalPrice, room.originalPrice], 'search: price with the promotion, price before it = the contract').toEqual([withPromo, without]);
  test.info().annotations.push({ type: 'prices', description: `with the promotion ${withPromo}, without ${without}` });
  const old = await openCheckout(page, HOTEL, local(IN), local(OUT), /Heritage Deluxe Room/);
  expect(old, 'checkout opened with the early-booking price').toBeCloseTo(withPromo, 2);
  await erpSend('POST', `/suppliers/services/promotions/${PROMO}/deactivate`, {});
  await fillCheckout(page, G, `${G.last} - ${HOTEL}`);
  await page.getByRole('button', { name: /^Pay AED/i }).click();
  // the price is checked again when Pay is pressed: 11 Dec 2026 the checkout stops with
  // "The price of this room has changed to AED 1,732.50 - review it and check out again" (the right behaviour)
  const changed = new RegExp(`price of this room has changed to AED ${fmt(without).replace('.', '\\.')}`, 'i');
  const payStep = page.getByRole('button', { name: /from credit line/i }).or(page.getByText(/^Credit line$/i)).filter({ visible: true }).first();
  await expect.poll(async () => changed.test(await pageText(page)) || await payStep.isVisible(), { timeout: 90_000 }).toBe(true);
  const t = await pageText(page);
  test.info().annotations.push({ type: 'pay step', description: t.slice(t.indexOf('Checkout'), t.indexOf('Checkout') + 400) });
  expect(t, 'the agent is told the new price').toMatch(changed);
  // the money: Pay again opens the payment step - the credit-line button must ask for the NEW price
  await page.getByRole('button', { name: /^Pay AED/i }).click();
  const fromCredit = await creditLineButton(page);
  const btn = await fromCredit.innerText();
  test.info().annotations.push({ type: 'second Pay', description: btn });
  // build of 2 Jan 2027: the button says only "Pay from Credit Line" - the amount is checked there only if it is written on it
  const onButton = btn.match(/AED\W*([\d,]+\.\d\d)/);
  if (onButton) expect(money(onButton[1]), 'the credit line is charged the new price').toBeCloseTo(without, 2);
  summary = money((await pageText(page)).match(/Pay now (?:\d+ services? )?AED\W*([\d,.]+)/i)![1]);   // the Payment box (PC-02)
  expect(summary, 'the payment step asks for the new price').toBeCloseTo(without, 2);
  console.log(`PB2B-55: promotion price ${withPromo}, new price ${without}, Pay button ${btn}, Payment box ${summary}`);
  // the test never presses the credit-line button: nothing is paid, the supplier hold runs out by itself
});

test('PC-02: after the price change the Payment box shows the new price too', async () => {
  expect(summary, 'Payment box Pay now').toBeCloseTo(without, 2);
});

test('PC-03: the checkout opened again shows the new price', async ({ page }) => {
  test.setTimeout(300_000);
  expect(await openCheckout(page, HOTEL, local(IN), local(OUT), /Heritage Deluxe Room/)).toBeCloseTo(without, 2);
});
