// READ-ONLY: how the hotel search date picker labels its days (build of 27 Nov 2026)
import { chromium } from '@playwright/test';
const browser = await chromium.launch();
const ctx = await browser.newContext({ storageState: 'playwright/.auth/b2b.json', viewport: { width: 1500, height: 950 } });
const page = await ctx.newPage();
await page.addLocatorHandler(page.getByRole('dialog').filter({ hasText: 'Work as Another Agent' }), async d => { await d.getByRole('button', { name: /^Skip$/i }).click(); });
await page.goto('https://b2b.nexgenpilot.com/search/hotel'); await page.waitForTimeout(5000);
await page.getByPlaceholder('Check-in – Check-out').click(); await page.waitForTimeout(1500);
const cells = await page.getByRole('gridcell').evaluateAll(es => es.slice(0, 8).map(e => `${e.textContent}|aria=${e.getAttribute('aria-label')}|data=${e.getAttribute('data-timestamp') || e.getAttribute('data-day') || ''}|btn=${e.querySelector('button')?.getAttribute('aria-label') || ''}`));
console.log('cells:', JSON.stringify(cells));
console.log('grids:', await page.getByRole('grid').count(), JSON.stringify(await page.getByRole('grid').evaluateAll(es => es.map(e => e.getAttribute('aria-labelledby') && document.getElementById(e.getAttribute('aria-labelledby'))?.textContent))));
console.log('month labels:', JSON.stringify(await page.locator('[role=presentation], .MuiPickersCalendarHeader-label, [class*=monthLabel], [class*=CalendarHeader]').allInnerTexts()));
await browser.close();
