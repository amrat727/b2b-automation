import { test, expect } from '../_helpers/fixtures';
import { erpDispose, erpGet, erpSend } from '../_helpers/erp-api';
import { fillCheckout, money, openCheckout, pageText, realisticGuests } from '../_helpers/helpers';

/*
 * Gap G11 of reports/Test-Cases/Booking-Flow-Scenario-Gaps.md (erp-automation repo): the price changes between the
 * search and the payment -> the agent must see (and pay) the NEW price, never the old one.
 *
 * How: open the checkout for Creekside Heritage Deluxe, 3 nights in March 2027, while the early-booking promotion
 * CHH-EB10 (id 43, 10 %) is on: AED 1,417.50. Then switch the promotion OFF in the ERP (the price becomes 1,575.00)
 * and carry on with the checkout.
 *
 * CHANGES A SETTING, NO BOOKING: promotion 43 is off for about a minute and is ALWAYS switched back on (afterAll).
 * The test never clicks "from credit line", so nothing is paid or booked. Other runs that price Creekside in March
 * at the same time would see the full price - run it alone.
 */
const PROMO = 43;
const HOTEL = 'Creekside Heritage Hotel';
const IN = '2027-03-15', OUT = '2027-03-18';
const local = (d: string) => new Date(d + 'T00:00:00');
const G = realisticGuests();

test.describe.configure({ mode: 'serial' });
let wasActive = true;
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

test('PC-01: promotion switched off after the checkout opened -> Pay shows the new price (1,575.00), not 1,417.50', async ({ page }) => {
  test.setTimeout(400_000);
  const old = await openCheckout(page, HOTEL, local(IN), local(OUT), /Heritage Deluxe Room/);
  expect(old, 'checkout opened with the early-booking price').toBeCloseTo(1417.5, 2);
  await erpSend('POST', `/suppliers/services/promotions/${PROMO}/deactivate`, {});
  await fillCheckout(page, G, `${G.last} - ${HOTEL}`);
  await page.getByRole('button', { name: /^Pay AED/i }).click();
  // the "Secure payment" step re-checks the price with the supplier: it must show the new price or stop with a message
  await expect.poll(async () => {
    const t = await pageText(page);
    return /price (has )?changed|new price|price.*(updated|different)/i.test(t) || /AED 1,575\.00/.test(t) || /from credit line/i.test(t);
  }, { timeout: 90_000 }).toBe(true);
  const t = await pageText(page);
  test.info().annotations.push({ type: 'pay step', description: t.slice(t.indexOf('Checkout'), t.indexOf('Checkout') + 900) });
  const shown = [...t.matchAll(/AED ([\d,]+\.\d\d)/g)].map(m => money(m[1]));
  expect(shown, 'the old price is not offered for payment').not.toContain(1417.5);
  expect(shown, 'the new price is shown').toContain(1575);
});

test('PC-02: the checkout opened again shows the new price', async ({ page }) => {
  test.setTimeout(300_000);
  expect(await openCheckout(page, HOTEL, local(IN), local(OUT), /Heritage Deluxe Room/)).toBeCloseTo(1575, 2);
});
