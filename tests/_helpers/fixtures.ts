import { test as base, expect } from '@playwright/test';

/**
 * Build of 27 Nov 2026: on every page load the portal may open "Work as Another Agent" (Myself / other agencies,
 * Skip / Continue). It covers the page, so the tests always press "Skip" (= keep working as Myself).
 */
/** Press Skip on the "Work as Another Agent" dialog whenever it opens (for pages the test opens itself) */
export async function skipWorkAs(page: import('@playwright/test').Page) {
  await page.addLocatorHandler(page.getByRole('dialog').filter({ hasText: 'Work as Another Agent' }), async d => {
    await d.getByRole('button', { name: /^Skip$/i }).click();
  });
}

export const test = base.extend({
  page: async ({ page }, use) => {
    await page.addLocatorHandler(page.getByRole('dialog').filter({ hasText: 'Work as Another Agent' }), async d => {
      await d.getByRole('button', { name: /^Skip$/i }).click();
    });
    await use(page);
  },
});
export { expect };
