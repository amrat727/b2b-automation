import type { Page } from '@playwright/test';
import { test, expect } from '../_helpers/fixtures';
import { blockWrites, openCheckout, pageText } from '../_helpers/helpers';

/*
 * CHECKOUT FIELDS: what the ERP (Content Studio > Checkout Fields, portal default) says must be what the agent sees.
 * READ ONLY: opens the checkout, never pays (all saves are blocked).
 * Fails since 29 Dec 2026: Country, City and Address of the lead contact are missing again (PB2B-65 came back).
 * The expected lists are the DMC settings of 16 Dec 2026; change them when the settings change.
 */
type Fields = { shown: string[]; hidden: string[]; required: string[] };
const LEAD: Fields = { shown: ['Email', 'Dial code', 'Mobile', 'Country', 'City', 'Address', 'Your reference'], hidden: ['Country code', 'City code', 'Address line 2'], required: ['Email', 'Mobile'] };
const HOTEL: Fields = { shown: ['Title', 'First name', 'Last name', 'Estimated arrival', 'Bed preference', 'Special requests'], hidden: ['Smoking room'], required: ['Title', 'First name', 'Last name'] };
const ACTIVITY: Fields = { shown: ['Title', 'First name', 'Last name', 'Pickup point / hotel', 'Preferred language', 'Special requests'], hidden: ['Date of birth', 'Mobile on the day'], required: ['Title', 'First name', 'Last name'] };
// Pickup date is also in the ERP list, but B2B takes it from the search and only shows it, so it is not a field here. ERP rule for transfers: lead only.
const TRANSFER: Fields = {
  shown: ['Title', 'First name', 'Last name', 'Mobile on the day', 'Pickup from', 'Drop at', 'Pickup time', 'Flight / train no.', 'Pieces of luggage', 'Child seat needed', 'Special requests'],
  hidden: [], required: ['Title', 'First name', 'Last name', 'Mobile on the day', 'Pickup from', 'Drop at', 'Pickup time'],
};

/** Every short text on screen that can be a field name (dropdowns have no real <label>, so all small elements are read). */
const texts = (page: Page) => page.locator('body *').evaluateAll(els => [...new Set(els
  .filter(e => e.childElementCount <= 4 && (e as HTMLElement).offsetParent && (e.textContent || '').length < 60)
  .map(e => (e.textContent || '').replace(/[\s⁠​]+/g, ' ').trim()).filter(Boolean))]);
const bare = (l: string) => l.replace(/\*/g, '').trim().toLowerCase();

async function compare(page: Page, product: Fields, name: string) {
  await expect.poll(() => pageText(page), { timeout: 60_000 }).toMatch(/Pay now (?:\d+ services? )?AED [\d,.]+/i);
  await page.waitForTimeout(3000);
  await page.screenshot({ path: `test-results/${name}-checkout.png`, fullPage: true });
  const all = await texts(page);
  // the per-booking fields (arrival, pickup, requests) are behind "Service details"
  await page.getByRole('button', { name: /Service details/ }).click();
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `test-results/${name}-service-details.png` });
  all.push(...await texts(page));
  const seen = new Set(all.map(bare));
  for (const g of [LEAD, product]) {
    for (const f of g.shown) expect.soft(seen.has(f.toLowerCase()), `"${f}" is Optional/Required in the ERP, so it must be shown`).toBe(true);
    for (const f of g.hidden) expect.soft(seen.has(f.toLowerCase()), `"${f}" is Hidden in the ERP, so it must not be shown`).toBe(false);
    for (const f of g.required) expect.soft(all.some(l => bare(l) === f.toLowerCase() && l.includes('*')), `"${f}" must be marked required`).toBe(true);
  }
}

test('CF-01: hotel checkout shows exactly the fields of the ERP setting', async ({ page }) => {
  test.setTimeout(240_000);
  await blockWrites(page);
  await openCheckout(page, 'Creekside Heritage Hotel', new Date(2027, 1, 10), new Date(2027, 1, 13));
  await compare(page, HOTEL, 'hotel');
});

/** "Book" on an activity or transfer puts it in the agent's cart first: allow only that call; the returned function takes the item out again. */
async function allowCart(page: Page) {
  await blockWrites(page, /search|details|availability|autocomplete|suggest|lookup|preview|terms|render|auth|refresh|cart\/items/i);
  let added: { url: string; auth: string; id: string } | undefined;
  page.on('request', r => {
    if (r.method() === 'POST' && /\/cart\/items$/.test(r.url())) added = { url: r.url(), auth: r.headers().authorization ?? '', id: r.postDataJSON()?.itemId };
  });
  return async () => {
    if (!added) return;
    const r = await page.request.delete(`${added.url}/${encodeURIComponent(added.id)}`, { headers: { authorization: added.auth } });
    expect.soft(r.status(), 'the service is removed from the cart again').toBe(200);
  };
}

test('CF-02: activity checkout shows exactly the fields of the ERP setting', async ({ page }) => {
  test.setTimeout(240_000);
  const emptyCart = await allowCart(page);
  await page.goto('/search/activity');
  const city = page.getByPlaceholder('Enter destination');
  await city.click();
  await city.pressSequentially('Dubai', { delay: 80 });
  await page.getByRole('option').first().click();
  await page.getByRole('button', { name: /^Search Activities$/i }).click();
  const card = page.locator('div').filter({ hasText: /Dubai City Tour/ }).filter({ has: page.getByRole('button', { name: /See \d+ Option/i }) }).last();
  await card.getByRole('button', { name: /See \d+ Option/i }).click({ timeout: 90_000 });
  try {
    await page.getByRole('button', { name: /^Book$/i }).filter({ visible: true }).first().click({ timeout: 60_000 });
    await page.waitForURL(/\/checkout/, { timeout: 60_000 });
    await compare(page, ACTIVITY, 'activity');
  } finally { await emptyCart(); }
});

test('CF-03: transfer checkout shows exactly the fields of the ERP setting', async ({ page }) => {
  test.setTimeout(240_000);
  const emptyCart = await allowCart(page);
  await page.goto('/search/transfers');
  const city = page.getByPlaceholder('Search city');
  await city.click();
  await city.pressSequentially('Dubai', { delay: 80 });
  await page.getByRole('option').first().click();
  const landmark = page.getByPlaceholder('Choose a landmark');
  await landmark.nth(0).click();
  await page.getByRole('option', { name: 'Dubai International Airport (DXB)' }).click();
  await landmark.nth(1).click();
  await page.getByRole('option', { name: 'Dubai Marina' }).click();
  await page.getByPlaceholder('DD MMM YYYY').click();
  const day = page.locator(`[role=gridcell][data-timestamp="${new Date(2027, 1, 18).getTime()}"]`);
  for (let i = 0; i < 14 && !(await day.isVisible()); i++) await page.getByRole('button', { name: /next month/i }).click();
  await day.click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^Search Transfers$/i }).click();
  const card = page.locator('div').filter({ hasText: 'DXB Airport to Dubai Hotel - Private Sedan' }).filter({ has: page.getByRole('button', { name: /^Book$/ }) }).last();
  try {
    await card.getByRole('button', { name: /^Book$/ }).first().click({ timeout: 90_000 });
    await page.waitForURL(/\/checkout/, { timeout: 60_000 });
    await compare(page, TRANSFER, 'transfer');
  } finally { await emptyCart(); }
});
