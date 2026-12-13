import { Page } from '@playwright/test';
import { test, expect, skipWorkAs } from '../_helpers/fixtures';
import { creditAvailable, pageText, searchHotels, stamp } from '../_helpers/helpers';

/*
 * END-TO-END booking CHANGES (amendments) on the portal - REAL QA booking on the credit line, cancelled at the end.
 *   book Marina Bay 60 days ahead (3 nights, AED 2,203.20)
 *   -> Modify Booking > Change dates (INSTANT): one night longer -> quote +AED 734.40 -> pay from credit -> 4 nights AED 2,937.60
 *   -> Modify Booking > Special Request (goes to the team): AMD "Waiting for a quote", service locked, Cancel Booking off
 *   -> History > Withdraw -> Cancel Booking (free) -> refund 2,937.60, credit back to the start
 * The ERP side (Amendment Requests > Quote / Reject) is KAN-234 (both answer 400) - see erp-automation res7dec-amdquote.mjs.
 */
const S = stamp();
const IN = new Date(Date.now() + 60 * 864e5);
const OUT = new Date(IN.getTime() + 3 * 864e5);
const PRICE = 2203.2, NIGHT = 734.4, NEW_PRICE = 2937.6;
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

test.describe.configure({ mode: 'serial' });
test.describe('Booking changes - instant date change, special request, withdraw', () => {
  let page: Page;
  let creditBefore = 0;
  let bookingUrl = '';
  const dlg = () => page.locator('[role=dialog]:visible').last();
  // innerText keeps the spaces between elements (toContainText on the dialog does not)
  const seen = (re: RegExp | string, timeout = 60_000) => expect.poll(() => pageText(page), { timeout }).toMatch(re);
  const openModify = async () => {
    await page.goto(bookingUrl);
    await page.getByRole('button', { name: /^Modify Booking$/i }).first().click({ timeout: 60_000 });
    await expect(dlg()).toContainText('Modify booking');
  };

  test.beforeAll(async ({ browser }) => { page = await browser.newPage(); await skipWorkAs(page); });
  test.afterAll(async () => {
    test.setTimeout(400_000);
    // cleanup: withdraw an open request, then cancel the booking of this run (found by its QA guest name if needed)
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        if (!bookingUrl) {
          await page.goto('/bookings');
          const mine = page.getByText(`Mr QA Lead Auto ${S}`).first();
          for (let i = 0; i < 12 && !(await mine.isVisible({ timeout: 5_000 }).catch(() => false)); i++) await page.reload();
          if (!(await mine.isVisible().catch(() => false))) break;
          await mine.click(); await page.waitForURL(/\/bookings\/\d+/); bookingUrl = page.url();
        }
        await page.goto(bookingUrl);
        await page.getByRole('button', { name: /^History/ }).first().click({ timeout: 30_000 });
        const w = dlg().getByRole('button', { name: /^Withdraw$/ });
        if (await w.isVisible({ timeout: 3_000 }).catch(() => false)) { await w.click(); await dlg().getByRole('button', { name: /^Withdraw$/ }).click(); await page.waitForTimeout(4_000); }
        await page.goto(bookingUrl);
        const cancel = page.getByRole('button', { name: /^Cancel booking$/i });
        if (await cancel.isEnabled({ timeout: 30_000 }).catch(() => false)) {
          await cancel.click();
          const d = page.locator('[role=dialog]').last();
          await d.getByRole('checkbox', { name: /I accept cancellation charges/i }).check();
          const [res] = await Promise.all([
            page.waitForResponse(r => /\/cancellations\/\d+\/confirm/.test(r.url()) && r.request().method() === 'POST', { timeout: 60_000 }),
            d.getByRole('button', { name: /^Accept charges and cancel$/i }).click(),
          ]);
          console.log(`cleanup: booking of run ${S} cancel confirm ${res.status()}`);
        }
        break;
      } catch (e) { console.log(`cleanup attempt ${attempt} failed: ${String(e).split('\n')[0]}`); await page.waitForTimeout(15_000); }
    }
    await page.close();
  });

  test('TC-AMD-01: book a QA hotel on the credit line (3 nights, AED 2,203.20)', async () => {
    test.setTimeout(400_000);
    creditBefore = await creditAvailable(page);
    await searchHotels(page, IN, OUT);
    const card = page.locator('div').filter({ hasText: 'Marina Bay Hotel' }).filter({ has: page.getByRole('button', { name: /See \d+ rooms/i }) }).last();
    await card.getByRole('button', { name: /See \d+ rooms/i }).click({ timeout: 90_000 });
    await page.getByRole('button', { name: /^Book$/i }).first().click();
    await page.waitForURL(/\/checkout/, { timeout: 60_000 });
    await expect.poll(() => pageText(page), { timeout: 60_000 }).toMatch(/Pay now (?:\d+ services? )?AED 2,203\.20/);
    const f = (l: string) => page.getByLabel(new RegExp(`^${l}`)).first();
    await f('Email').fill(`qa.auto.b2b.${S.toLowerCase()}@example.com`);
    await f('Mobile').fill('501234567');
    await f('Your reference').fill(`QA Auto ${S}`);
    const titles = page.getByRole('combobox', { name: /^Title/i });
    for (let i = 0; i < await titles.count(); i++) { await titles.nth(i).click(); await page.getByRole('option', { name: 'Mr', exact: true }).click(); }
    const firsts = page.getByLabel(/^First name/), lasts = page.getByLabel(/^Last name/);
    for (let i = 0; i < await firsts.count(); i++) { await firsts.nth(i).fill(`QA ${['Lead', 'Guest'][i] ?? 'Extra'}`); await lasts.nth(i).fill(`Auto ${S}`); }
    await page.getByRole('checkbox', { name: 'I accept the booking terms' }).filter({ visible: true }).first().check();
    await page.getByRole('button', { name: /^Pay AED/i }).click();
    await page.getByRole('button', { name: /from credit line/i }).click({ timeout: 60_000 });
    await expect(page.getByText('Booking confirmed')).toBeVisible({ timeout: 90_000 });
    await page.goto('/bookings');
    const name = page.getByText(`Mr QA Lead Auto ${S}`).first();
    for (let i = 0; i < 36 && !(await name.isVisible({ timeout: 5_000 }).catch(() => false)); i++) await page.reload().catch(() => {});   // B2B-019
    await name.click();
    await page.waitForURL(/\/bookings\/\d+/, { timeout: 60_000 });
    bookingUrl = page.url();
    await expect.poll(() => pageText(page)).toMatch(/3 nights · 2 adults/);
  });

  test('TC-AMD-02: Modify Booking offers the instant change and the team requests', async () => {
    await openModify();
    const t = await pageText(page);
    expect(t).toContain('Changes marked Instant are made now, new price first');
    for (const b of ['Change dates, guests or room', 'Special Request', 'Correct Details', 'Remove', 'Add Traveller', 'Flight', 'Hotel', 'Activity', 'Transfer', 'Several Changes in One Request'])
      await expect(dlg().getByRole('button', { name: b, exact: true }).first()).toBeVisible();
  });

  test('TC-AMD-03: instant change - one night longer is quoted at +AED 734.40 (new price AED 2,937.60) with the new cancellation terms', async () => {
    await dlg().getByRole('button', { name: 'Change dates, guests or room', exact: true }).click();
    const out = dlg().locator('input[type=date]').nth(1);
    await expect(out).toHaveValue(iso(OUT));
    await out.fill(iso(new Date(OUT.getTime() + 864e5)));
    await seen('4 nights — then choose the room');
    await dlg().getByRole('button', { name: /^Show Rooms$/i }).click();
    await seen(/Your current room Amended in place/);
    expect(await pageText(page)).toMatch(/Deluxe Room Marina View · Breakfast Your current room Amended in place Free cancellation until \d+ \w+ AED 2,937\.60 \+AED 734\.40/);
    await dlg().getByText('Your current room').first().click();
    await dlg().getByRole('button', { name: /^Review$/i }).click();
    await seen('You pay AED 734.40');
    const t = await pageText(page);
    expect(t).toMatch(/Dates 5 – 8 Feb 2027 · 3 nights 5 – 9 Feb 2027 · 4 nights|Dates \d+ – \d+ \w+ \d{4} · 3 nights \d+ – \d+ \w+ \d{4} · 4 nights/);
    expect(t).toMatch(/Paid for the current booking AED 2,203\.20 New price AED 2,937\.60 You pay AED 734\.40/);
    expect(t).toContain('100% (AED 2,937.60)');
  });

  test('TC-AMD-04: pay the difference from the credit line -> "Booking changed", 4 nights, AED 2,937.60, credit down by 734.40', async () => {
    test.setTimeout(300_000);
    await dlg().getByRole('button', { name: /^Next$/i }).click();
    await seen('Pay the difference of AED 734.40');
    await dlg().getByText('Credit line', { exact: true }).first().click();
    await dlg().getByRole('button', { name: /^Next$/i }).click();
    await seen('I accept the new price and pay AED 734.40.');
    await expect(dlg().getByRole('button', { name: /^Change Booking$/i })).toBeDisabled();       // consent first
    await dlg().getByRole('checkbox').first().check();
    await dlg().getByRole('button', { name: /^Change Booking$/i }).click();
    await seen('Booking changed', 90_000);
    await seen('AED 734.40 paid from your credit line.');
    await page.goto(bookingUrl);
    await expect.poll(() => pageText(page), { timeout: 60_000 }).toMatch(/4 nights · 2 adults Confirmed Confirmation PH\d{6}-[A-Z0-9]{6} AED 2,937\.60/);
    expect(await creditAvailable(page)).toBeCloseTo(creditBefore - NEW_PRICE, 2);
  });

  test('TC-AMD-05: History lists the instant change as Done', async () => {
    await page.goto(bookingUrl);
    await page.getByRole('button', { name: /^History/ }).first().click({ timeout: 60_000 });
    await seen(/AMD-\d+ Done Changed by you/);
    await expect(dlg()).toContainText('5 Feb 2027 – 9 Feb 2027');
  });

  test('TC-AMD-06: special request goes to the team - "Waiting for a quote", the service is locked and Cancel Booking is off', async () => {
    await openModify();
    await dlg().getByRole('button', { name: 'Special Request', exact: true }).click();
    await dlg().locator('input[type=text]:visible').first().fill(`QA Auto ${S}: late check-out 14:00 (automation test request - please ignore)`);
    await dlg().locator('textarea:visible').first().fill(`QA Auto ${S} automation test - no real change needed.`);
    await dlg().getByRole('button', { name: /^Review$/i }).click();
    await seen("You're asking us to:");
    const [res] = await Promise.all([
      page.waitForResponse(r => /\/business\/bookings\/\d+\/amendments$/.test(r.url()) && r.request().method() === 'POST', { timeout: 60_000 }),
      dlg().getByRole('button', { name: /^Send Request$/i }).click(),
    ]);
    expect(res.status()).toBe(200);
    expect((await res.json()).status).toBe('Requested');
    await openModify();
    await expect(dlg()).toContainText('1 change request is already open on this booking');
    await expect(dlg()).toContainText("There's already an open request about this service.");
    await expect(dlg().getByRole('button', { name: 'Change dates, guests or room', exact: true })).toHaveCount(0);
    await page.goto(bookingUrl);
    await page.getByRole('button', { name: /^History/ }).first().click({ timeout: 60_000 });
    await seen(/AMD-\d+ Waiting for a quote/);
  });

  test('TC-AMD-07: History times are in the company time zone (same as "Emails sent")', async () => {
    test.fail(true, 'PB2B-39 (B2B-023): History shows the request time in UTC ("Asked 7 Dec 2026, 05:06") while e-mails show local time');
    const t = await pageText(page);
    const asked = t.match(/Asked \d+ \w+ \d{4}, (\d{2}):(\d{2})/);
    const now = new Date();
    expect(asked, 'Asked time').not.toBeNull();
    expect(Math.abs(Number(asked![1]) * 60 + Number(asked![2]) - (now.getHours() * 60 + now.getMinutes()))).toBeLessThan(30);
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
    await page.goto(bookingUrl);
    await page.getByRole('button', { name: /^History/ }).first().click({ timeout: 60_000 });
    await seen(/AMD-\d+ Withdrawn/);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: /^Cancel booking$/i })).toBeEnabled({ timeout: 30_000 });
  });

  test('TC-AMD-09: cancel the changed booking (free) -> refund AED 2,937.60 and the credit is back to the start', async () => {
    test.setTimeout(300_000);
    await page.goto(bookingUrl);
    await page.getByRole('button', { name: /^Cancel booking$/i }).click({ timeout: 60_000 });
    const d = page.locator('[role=dialog]').last();
    await expect(d).toContainText(/Charge\W{0,3}AED\W{0,3}0\.00\W{0,4}refund\W{0,3}AED\W{0,3}2,937\.60/);
    await d.getByRole('checkbox', { name: /I accept cancellation charges of AED 0\.00/i }).check();
    const [res] = await Promise.all([
      page.waitForResponse(r => /\/cancellations\/\d+\/confirm/.test(r.url()) && r.request().method() === 'POST', { timeout: 60_000 }),
      d.getByRole('button', { name: /^Accept charges and cancel$/i }).click(),
    ]);
    expect(res.ok()).toBeTruthy();
    expect(await creditAvailable(page)).toBeCloseTo(creditBefore, 2);
    void PRICE; void NIGHT;
  });
});
