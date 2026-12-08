import { Page, expect } from '@playwright/test';

/** Blocks every save (POST/PUT/PATCH/DELETE) except reads that use POST (searches, previews). Returns the list of blocked calls. */
export async function blockWrites(page: Page, allow: RegExp = /search|details|availability|autocomplete|suggest|lookup|preview|terms|render|auth|refresh/i): Promise<string[]> {
  const blocked: string[] = [];
  await page.route('**/*', r => {
    const q = r.request();
    const p = new URL(q.url()).pathname;
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(q.method()) && !allow.test(p)) { blocked.push(`${q.method()} ${p} ${(q.postData() ?? '').slice(0, 300)}`); return r.abort(); }
    return r.continue();
  });
  return blocked;
}

export const clean = (s: string | null | undefined) => (s ?? '').replace(/[\s​]+/g, ' ').trim();
/** visible text of the page body */
export const pageText = async (page: Page) => clean(await page.locator('body').innerText());
/** "AED 2,203.20" -> 2203.2 */
export const money = (s: string) => Number(s.replace(/[^\d.-]/g, ''));

/** Credit line "Available AED ..." on Wallet & credit */
export async function creditAvailable(page: Page): Promise<number> {
  await page.goto('/finance');
  // 27 Nov build: "Credit line [Higher Limit] AED <available> Used AED <used> Limit AED <limit>" (older builds: "Available AED ...")
  const re = /(?:Available AED|Credit line(?: Higher Limit)? AED) ([\d,.]+)/;
  const t = await expect.poll(async () => (await pageText(page)).match(re)?.[1] ?? '', { timeout: 60_000 }).not.toBe('').then(async () => pageText(page));
  return money(t.match(re)![1]);
}

/** Opens the hotel search, picks Dubai and the given dates in the date picker and searches. */
export async function searchHotels(page: Page, checkIn: Date, checkOut: Date, city = 'Dubai') {
  const month = (d: Date) => d.toLocaleString('en-US', { month: 'long', year: 'numeric' });
  await page.goto('/search/hotel');
  const box = page.getByPlaceholder('Search city');
  await box.waitFor({ timeout: 60_000 });
  await box.pressSequentially(city, { delay: 60 });
  await page.getByRole('option', { name: new RegExp(`^${city}\\b`) }).first().click();   // 27 Nov: options read 'Dubai, United Arab Emirates'
  await page.getByPlaceholder('Check-in – Check-out').click();
  for (const d of [checkIn, checkOut]) {
    // 27 Nov build: each day cell carries data-timestamp (local midnight) and the grid also shows days of the
    // neighbouring months, so pick the day by its timestamp instead of by its number
    const day = page.locator(`[role=gridcell][data-timestamp="${new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()}"]`);
    for (let i = 0; i < 12 && !(await day.isVisible().catch(() => false)); i++) await page.getByRole('button', { name: /next month/i }).click();
    if (!(await day.isVisible().catch(() => false))) {   // older builds: no data-timestamp
      for (let i = 0; i < 8 && !(await page.getByText(month(d), { exact: true }).first().isVisible().catch(() => false)); i++) await page.getByRole('button', { name: /next month/i }).click();
      await page.getByRole('gridcell', { name: String(d.getDate()), exact: true }).first().click();
    } else await day.click();
    await page.waitForTimeout(300);
  }
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^Search hotels$/i }).click();
}

/** random letters only (names lose digits on some screens) */
export const stamp = (n = 6) => Array.from({ length: n }, () => 'KLMNPQRSTVWX'[Math.floor(Math.random() * 12)]).join('');
