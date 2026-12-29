import { test, expect } from '../_helpers/fixtures';
import { blockWrites, money, pageText, searchHotels } from '../_helpers/helpers';
import { b2bApi } from '../_helpers/pricing';

/*
 * Gap G4 of reports/Test-Cases/Booking-Flow-Scenario-Gaps.md (erp-automation repo): the agent's own markup
 * (B2B > Business > Markup, "My Customers") -> the "Sell" price the agent quotes its customer.
 *   - the agent still PAYS the net price (search price, checkout "Pay now"); the markup only adds a Sell price
 *   - % markup: Sell = net x (1 + %);  Fixed markup: Sell = net + amount;  per product type (hotel markup does not
 *     touch activities and the other way round)
 *
 * 29 Dec 2026: the server now refuses a markup of 0 ("A markup must be above 0"), so these tests stop at setMarkup and change nothing.
 * The agent's own markup IS 0, so the restore in afterAll would be refused too: solve that before making setMarkup pass.
 *
 * CHANGES A SETTING: sets the QA agent's markup for the run and ALWAYS puts the original back (afterAll).
 * Nothing is booked: every save on the page is blocked. Approved by the product owner on 10 Dec 2026.
 * A second agent ("different agents see different sell prices") is not covered: the QA agent has no sub-agent.
 *
 * Data: Creekside Heritage Hotel (DMC), 10-13 Feb 2027, 2 adults - 3 rooms x 3 boards = 9 prices.
 */
const IN = new Date('2027-02-10T00:00:00');
const OUT = new Date('2027-02-13T00:00:00');
const HOTEL = 'Creekside Heritage Hotel';

type Rule = { product: string; type: 'Percentage' | 'Fixed'; value: number; isActive: boolean };
const setMarkup = async (hotel: Partial<Rule>, activity: Partial<Rule> = {}) => {
  const rules = [{ product: 'hotel', type: 'Percentage', value: 0, isActive: true, ...hotel }, { product: 'activity', type: 'Fixed', value: 0, isActive: true, ...activity }];
  const r = await b2bApi('PUT', '/business/markup', { audience: 'Customer', subAgentId: null, rules });
  expect(r.status, JSON.stringify(r.body).slice(0, 300)).toBe(200);
};

/** Rooms tab of the hotel: every option as { option, net, sell } (sell is null when no Sell price is shown) */
async function roomOptions(page: import('@playwright/test').Page) {
  await searchHotels(page, IN, OUT);
  const card = page.locator('div').filter({ hasText: HOTEL }).filter({ has: page.getByRole('button', { name: /See \d+ rooms/i }) }).last();
  await card.getByRole('button', { name: /See \d+ rooms/i }).click({ timeout: 90_000 });
  await expect.poll(() => pageText(page), { timeout: 30_000 }).toMatch(/Royal Majlis Suite.*Full board/);
  const t = await pageText(page);
  const block = t.slice(t.indexOf('Hide Rooms'), t.indexOf('Royal Majlis Suite') + 1500);
  const ROOMS = ['Heritage Classic Room', 'Heritage Deluxe Room', 'Royal Majlis Suite'];
  const at = ROOMS.map(r => block.indexOf(r));
  const out: { option: string; net: number; sell: number | null }[] = [];
  ROOMS.forEach((room, i) => {
    for (const m of block.slice(at[i], at[i + 1] ?? undefined).matchAll(/(Breakfast|Half board|Full board)(?: Policy)? AED ([\d,.]+)(?: Sell AED ([\d,.]+))?/g))
      out.push({ option: `${room} ${m[1]}`, net: money(m[2]), sell: m[3] ? money(m[3]) : null });
  });
  expect(out.length, `9 options (3 rooms x 3 boards) on the Rooms tab:\n${block.slice(0, 600)}`).toBe(9);
  return out;
}
const round2 = (n: number) => Math.round(n * 100) / 100;

test.describe.configure({ mode: 'serial' });

let original: any;
test.beforeAll(async () => {
  const r = await b2bApi('GET', '/business/markup');
  expect(r.status).toBe(200);
  original = r.body.find((a: any) => a.audience === 'Customer' && a.subAgentId === null);
});
test.afterAll(async () => {
  if (original) await b2bApi('PUT', '/business/markup', original);
  const now = (await b2bApi('GET', '/business/markup')).body.find((a: any) => a.audience === 'Customer' && a.subAgentId === null);
  expect(now.rules, 'markup is back to what it was before the run').toEqual(original.rules);
});
test.beforeEach(async ({ page }) => { await blockWrites(page); });

test('MK-01: hotel markup 10 % - Markup page preview, Sell = net x 1.10 on every room, agent still pays net', async ({ page }) => {
  await setMarkup({ type: 'Percentage', value: 10 });
  await page.goto('/business/markup');
  await expect.poll(() => pageText(page), { timeout: 30_000 }).toMatch(/Hotels\b.*?AED 10,000\.00 → AED 11,000\.00 \(\+AED 1,000\.00\)/);

  const rooms = await roomOptions(page);
  for (const r of rooms) expect(r.sell, `${r.option}: net ${r.net}`).toBe(round2(r.net * 1.1));

  const classic = rooms.find(r => r.option === 'Heritage Classic Room Breakfast');
  expect(classic, JSON.stringify(rooms)).toBeTruthy();
  await page.locator('div').filter({ hasText: /Heritage Classic Room/ }).filter({ has: page.getByRole('button', { name: /^Book$/i }) }).last()
    .getByRole('button', { name: /^Book$/i }).first().click();
  await page.waitForURL(/\/checkout/, { timeout: 60_000 });
  await expect.poll(() => pageText(page), { timeout: 60_000 }).toMatch(/Pay now (?:\d+ services? )?AED [\d,.]+/i);
  expect(money((await pageText(page)).match(/Pay now (?:\d+ services? )?AED ([\d,.]+)/i)![1]), 'the agent pays the net price, not the sell price').toBe(classic!.net);
});

test('MK-02: hotel markup fixed AED 100 - Sell = net + 100 on every room', async ({ page }) => {
  await setMarkup({ type: 'Fixed', value: 100 });
  for (const r of await roomOptions(page)) expect(r.sell, `${r.option}: net ${r.net}`).toBe(round2(r.net + 100));
});

test('MK-03: per product type - an activity markup does not change hotel prices', async ({ page }) => {
  await setMarkup({ type: 'Percentage', value: 0 }, { type: 'Fixed', value: 25 });
  await page.goto('/business/markup');
  await expect.poll(() => pageText(page), { timeout: 30_000 }).toMatch(/Activities\b.*?AED 10,000\.00 → AED 10,025\.00/);
  for (const r of await roomOptions(page)) expect(r.sell ?? r.net, `${r.option}: no hotel markup`).toBe(r.net);
});

test('MK-04: hotel markup switched off - no Sell price even with a value', async ({ page }) => {
  await setMarkup({ type: 'Percentage', value: 10, isActive: false });
  for (const r of await roomOptions(page)) expect(r.sell ?? r.net, `${r.option}: markup is off`).toBe(r.net);
});
