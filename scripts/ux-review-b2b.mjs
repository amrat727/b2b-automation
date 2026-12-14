// 15 Dec 2026 (READ-ONLY): "real user" UX review of the B2B agent portal. Opens every page at phone (390x844), laptop (1366x768) and
// desktop (1920x1080), takes a screenshot, and records: horizontal scroll, text cut off, elements covering each other, how much of the first
// screen the search box takes, "undefined"/"null"/NaN on screen, console errors and failed API calls.
// Any POST/PUT/DELETE except search calls is BLOCKED. Output: reports/UX-Review/b2b-crawl.json + shots.
import fs from 'fs';
import { chromium } from '@playwright/test';
const BASE = (process.env.B2B_URL || 'https://b2b.nexgenpilot.com').replace(/\/$/, '');
const OUT = 'reports/UX-Review'; fs.mkdirSync(OUT + '/shots', { recursive: true });
const pages = ['/', '/search/hotel', '/search/flight', '/search/activity', '/search/transfers', '/packages', '/trip', '/quotations', '/quotes', '/bookings',
  '/finance', '/finance/reports', '/business/markup', '/business/users', '/business/subagents', '/business/earnings', '/savings', '/disruptions', '/assistant', '/profile'];
const browser = await chromium.launch();
const ctx = await browser.newContext({ storageState: 'playwright/.auth/b2b.json' });
const blocked = [];
await ctx.route('**/*', r => {
  const q = r.request();
  if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(q.method()) && !/search|auth|login|refresh|negotiate|availability|track|analytics|log/i.test(q.url())) { blocked.push(`${q.method()} ${q.url()}`); return r.abort(); }
  return r.continue();
});
const page = await ctx.newPage();
const errors = [], failed = [];
page.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
page.on('response', r => { if (r.status() >= 400 && r.request().resourceType() === 'fetch') failed.push(`${r.status()} ${r.request().method()} ${r.url().replace(/^https:\/\/[^/]+/, '').slice(0, 120)}`); });
const slug = s => (s.replace(/\//g, '-').replace(/^-|-$/g, '') || 'home');

const inspect = () => page.evaluate(() => {
  const vw = innerWidth, vh = innerHeight, out = { cut: [], outside: [], overlap: [], words: [] };
  const vis = el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && +s.opacity > 0; };
  const leaves = [...document.querySelectorAll('body *')].filter(el => vis(el) && el.childElementCount === 0 && el.textContent.trim());
  for (const el of leaves) {
    const s = getComputedStyle(el), r = el.getBoundingClientRect(), t = el.textContent.trim().slice(0, 50);
    if (el.scrollWidth > el.clientWidth + 2 && s.overflow !== 'visible' && s.textOverflow !== 'ellipsis') out.cut.push(t);
    if ((r.right > vw + 2 || r.left < -2) && s.position !== 'fixed' && !el.closest('[class*=overflow-x], [class*=scroll], [class*=carousel], [class*=slider], [class*=swiper], [class*=marquee]')) out.outside.push(t);
  }
  const ctl = [...document.querySelectorAll('button, input, select, a, [role=combobox]')].filter(vis).slice(0, 300);
  for (let i = 0; i < ctl.length; i++) for (let j = i + 1; j < ctl.length; j++) {
    if (ctl[i].contains(ctl[j]) || ctl[j].contains(ctl[i])) continue;
    const a = ctl[i].getBoundingClientRect(), b = ctl[j].getBoundingClientRect();
    const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    if (w > 0 && h > 0 && w * h > 0.4 * Math.min(a.width * a.height, b.width * b.height)) out.overlap.push(`${(ctl[i].innerText || ctl[i].placeholder || ctl[i].ariaLabel || ctl[i].tagName).trim().slice(0, 30)} / ${(ctl[j].innerText || ctl[j].placeholder || ctl[j].ariaLabel || ctl[j].tagName).trim().slice(0, 30)}`);
  }
  const txt = document.body.innerText;
  for (const w of ['undefined', 'null', 'NaN', 'Invalid Date', '[object Object]', 'lorem', 'TODO']) if (new RegExp(`\\b${w.replace(/[[\]]/g, '\\$&')}\\b`, 'i').test(txt)) out.words.push(w);
  // the search form: the biggest form / element holding a "Search" button
  const forms = [...document.querySelectorAll('form, [class*=search i]')].filter(vis).map(f => f.getBoundingClientRect()).filter(r => r.height > 80);
  const big = forms.sort((a, b) => b.width * b.height - a.width * a.height)[0];
  return {
    title: (document.querySelector('h1, h2')?.innerText || document.title).trim().slice(0, 80),
    pageHScroll: document.documentElement.scrollWidth > vw + 2 ? `${document.documentElement.scrollWidth}>${vw}` : '',
    pageHeight: document.documentElement.scrollHeight, vw, vh,
    searchBox: big ? { top: Math.round(big.top), height: Math.round(big.height), pctOfFirstScreen: Math.round(100 * Math.min(big.height, vh - Math.max(0, big.top)) / vh) } : null,
    ...out, cut: [...new Set(out.cut)].slice(0, 12), outside: [...new Set(out.outside)].slice(0, 12), overlap: [...new Set(out.overlap)].slice(0, 12),
  };
});

const result = {};
for (const p of pages) {
  result[p] = {};
  for (const [label, w, h] of [['phone', 390, 844], ['laptop', 1366, 768], ['desktop', 1920, 1080]]) {
    errors.length = 0; failed.length = 0;
    try {
      await page.setViewportSize({ width: w, height: h });
      await page.goto(BASE + p); await page.waitForTimeout(7000);
      if (/\/login/.test(page.url())) { result[p].error = 'session expired / login page'; break; }
      // "Work as Another Agent" picker (known, reported by the user): note whether it came back, then Skip it
      const skip = page.getByRole('button', { name: /^Skip$/ });
      result[p][label + 'Picker'] = await skip.isVisible().catch(() => false);
      if (result[p][label + 'Picker']) { await skip.click(); await page.waitForTimeout(1500); }
      const r = await inspect(); r.finalUrl = page.url().replace(BASE, '');
      r.shot = `shots/b2b-${slug(p)}-${label}.png`; await page.screenshot({ path: `${OUT}/${r.shot}`, fullPage: true });
      r.consoleErrors = [...new Set(errors)].slice(0, 6); r.failedApi = [...new Set(failed)].slice(0, 6);
      result[p][label] = r;
    } catch (e) { result[p][label] = { error: String(e).slice(0, 200) }; }
  }
  fs.writeFileSync(OUT + '/b2b-crawl.json', JSON.stringify(result, null, 1));
  const L = result[p].laptop || {}, P = result[p].phone || {};
  console.log(`${p}: ${result[p].error || ''} laptop hscroll=${L.pageHScroll || '-'} cut=${(L.cut || []).length} overlap=${(L.overlap || []).length} search=${L.searchBox?.pctOfFirstScreen ?? '-'}% | phone hscroll=${P.pageHScroll || '-'} outside=${(P.outside || []).length} | api=${(L.failedApi || []).length}`);
}
fs.writeFileSync(OUT + '/b2b-blocked.log', blocked.join('\n'));
await browser.close();
