import { Page } from '@playwright/test';
import { test, expect, skipWorkAs } from '../_helpers/fixtures';
import { cancelBooking, creditAvailable, daysBetween, dubaiToday, isoDay, openBooking, openCheckout, pageText, payFromCredit, realisticGuests } from '../_helpers/helpers';
import { Band, CHARGE, erpAllotmentBalance, erpDispose, erpChargeAmounts, erpGet, erpReservationByConfirmation, erpSupplierId, expectedCharge } from '../_helpers/erp-api';

/*
 * Gaps G1 / G2 / G3 of reports/Test-Cases/Booking-Flow-Scenario-Gaps.md (erp-automation repo):
 *   G1  cancel INSIDE a charge period -> the charge the agent pays = the contract's cancellation band
 *   G2  non-refundable rate -> cancel charges everything, refunds nothing
 *   G3  a B2B booking is checked in the ERP: reservation, guests, line, price, contract, cancellation bands, allotment
 *
 * REAL BOOKINGS ON DMC (real company data):
 *   - realistic guests (random couple, e-mail @example.com), never "QA Auto" names
 *   - the cancellation COSTS the agent credit for real (that is what G1 / G2 test) - run only with the owner's OK
 *   - expected money comes from the ERP contract, never from the B2B screen
 *
 * Settings (all optional):
 *   B2B_PEN_HOTEL   hotel for G1          default "Rove Downtown" (only hotel with rooms inside 21 days on 10 Dec 2026)
 *   B2B_PEN_IN      check-in yyyy-mm-dd   default today + 8 days (7-13 days before arrival = 50 % band)
 *   B2B_PEN_NIGHTS  nights                default 1
 *   B2B_PEN_RESUME  "<confirmation>:<lead first> <last>" - continue a booking a failed run made (no new booking)
 *   B2B_NR_HOTEL    hotel with a NON-REFUNDABLE rate   default "Creekside Heritage Hotel"
 *   B2B_NR_ROOM     its non-refundable room           default "Heritage Classic Room" (contract 196)
 *   B2B_NR_IN       check-in for G2       default today + 60 days
 */
const day = (iso: string) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
const plus = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const today = new Date();

test.describe.configure({ mode: 'serial' });
test.afterAll(async () => { await erpDispose(); });

/* ===================================================================================== G1 + G3 */
test.describe('G1 + G3: booking inside a charge period, checked in the ERP, then cancelled with a charge', () => {
  const HOTEL = process.env.B2B_PEN_HOTEL || 'Rove Downtown';
  const NIGHTS = Number(process.env.B2B_PEN_NIGHTS || 1);
  const IN = process.env.B2B_PEN_IN ? day(process.env.B2B_PEN_IN) : plus(today, 8);
  const OUT = plus(IN, NIGHTS);
  const nightsIso = Array.from({ length: NIGHTS }, (_, i) => isoDay(plus(IN, i)));
  // B2B_PEN_RESUME="<confirmation>:<lead first> <last>" continues a booking a failed run already made (no second booking,
  // no second charge). The "before" values are then worked back: credit + price, allotment + 1.
  const RESUME = process.env.B2B_PEN_RESUME ? process.env.B2B_PEN_RESUME.split(':') : null;
  const G = realisticGuests();
  if (RESUME) { const [lead, last] = RESUME[1].trim().split(' '); Object.assign(G, { lead, last, leadName: `${lead} ${last}`, partner: '?' }); }

  let page: Page;
  let creditBefore = 0, price = 0, confirmation = RESUME?.[0] ?? '', bookingUrl = '', cancelled = false;
  let supplierId = 0, allotBefore: Record<number, Record<string, number>> = {};
  let erp: Awaited<ReturnType<typeof erpReservationByConfirmation>> = null;
  let contract: any, expected = 0;

  test.beforeAll(async ({ browser }) => { page = await browser.newPage(); await skipWorkAs(page); });
  test.afterAll(async () => {
    test.setTimeout(300_000);
    // a booking left confirmed by a failed step is cancelled (the charge period applies - that is the point of this test)
    if (bookingUrl && !cancelled) await cancelBooking(page, bookingUrl).then(r => console.log(`cleanup: ${G.leadName} cancelled, charge ${r.charge}`)).catch(e => console.log(`cleanup failed: ${String(e).split('\n')[0]} - cancel ${confirmation} by hand`));
    else if (confirmation && !bookingUrl) console.log(`cleanup: booking ${confirmation} (${G.leadName}) was made but not opened - cancel it by hand`);
    await page.close();
  });

  test('PEN-01: credit and the ERP allotment are read before booking', async () => {
    creditBefore = await creditAvailable(page);
    supplierId = await erpSupplierId(HOTEL);
    allotBefore = await erpAllotmentBalance(supplierId, nightsIso);
    expect(Object.keys(allotBefore).length, `${HOTEL} has an allotment on ${nightsIso.join(', ')}`).toBeGreaterThan(0);
    if (RESUME) {
      const found = await erpReservationByConfirmation(G.leadName, confirmation);
      expect(found, `ERP reservation of ${confirmation}`).not.toBeNull();
      expect(found!.line.status?.name, 'the resumed booking is still live').toBe('Confirmed');
      price = found!.line.amount;
      creditBefore += price;
      const room = Number(found!.line.payload?.booked?.details?.room?.roomCode);
      for (const n of nightsIso) allotBefore[room][n] += 1;
      G.partner = (found!.reservation.configurations ?? []).flatMap((c: any) => c.travelers ?? []).find((p: any) => !p.isLead)?.firstName ?? '?';
      test.info().annotations.push({ type: 'resumed', description: `${confirmation} ${G.leadName}, price ${price}, credit before ${creditBefore}` });
    }
  });

  test('PEN-02: search -> Book opens the checkout with a price', async () => {
    test.skip(!!RESUME, 'resumed run: the booking already exists');
    price = await openCheckout(page, HOTEL, IN, OUT);
    expect(price).toBeGreaterThan(0);
    expect(creditBefore, 'enough credit for the booking').toBeGreaterThan(price);
  });

  test('PEN-03: pay from the credit line -> "Booking confirmed"', async () => {
    test.setTimeout(360_000);
    if (!RESUME) confirmation = await payFromCredit(page, G, `${G.last} - ${HOTEL} ${IN.toLocaleString('en-US', { month: 'long' })}`);
    bookingUrl = await openBooking(page, G.leadName);
    await expect.poll(() => pageText(page)).toContain(confirmation);
  });

  test('PEN-04 (G3): the ERP has the reservation - agent, dates, status, currency, both guests', async () => {
    test.setTimeout(240_000);
    await expect.poll(async () => (erp = await erpReservationByConfirmation(G.leadName, confirmation)) !== null,
      { timeout: 180_000, intervals: [5_000, 10_000, 20_000] }).toBe(true);
    const r = erp!.reservation;
    expect(await pageText(page), 'agent of the ERP reservation is the B2B agent').toContain(r.agentName);
    expect(r.arrivalDate).toBe(isoDay(IN));
    expect(r.departureDate).toBe(isoDay(OUT));
    expect(r.status?.name).toBe('Confirmed');
    expect(r.currencyCode).toBe('AED');
    const people = (r.configurations ?? []).flatMap((c: any) => c.travelers ?? []);
    expect(people.map((p: any) => `${p.title} ${p.firstName} ${p.lastName}`).sort()).toEqual([`Mr ${G.lead} ${G.last}`, `Mrs ${G.partner} ${G.last}`].sort());
    test.info().annotations.push({ type: 'ERP reservation', description: `${r.ref} (id ${r.id}) for ${G.leadName}, ${confirmation}` });
  });

  test('PEN-05 (G3): the ERP line - hotel, nights, 2 adults, sell = B2B price, cost from a contract of this hotel', async () => {
    const l = erp!.line;
    expect(erp!.lines.filter((x: any) => x.status?.name !== 'Cancelled'), 'one live line').toHaveLength(1);
    expect(l.description).toContain(HOTEL);
    expect(l.serviceDate).toBe(isoDay(IN));
    expect(l.serviceEndDate).toBe(isoDay(OUT));
    expect(l.adultCount).toBe(2);
    expect(l.amount).toBeCloseTo(price, 2);
    expect(l.cost, 'cost is set').toBeGreaterThan(0);
    expect(l.cost, 'cost never above sell').toBeLessThanOrEqual(l.amount);
    expect(l.serviceContractId, 'the line names its contract').toBeTruthy();
    contract = await erpGet(`/suppliers/services/contracts/${l.serviceContractId}`);
    expect(contract.supplierId, 'contract belongs to the booked hotel').toBe(supplierId);
  });

  test('PEN-06 (G3): the cancellation bands of the booking are the contract bands', async () => {
    const arrival = isoDay(IN);
    const got = (erp!.line.payload?.booked?.cancellationPolicies ?? []) as { fromDate: string; chargeType: string; charge: number }[];
    for (const b of (contract.cancellationPolicies as Band[]).filter(x => !x.isNoShow)) {
      const from = isoDay(plus(IN, -b.daysTo));
      const p = got.find(x => x.fromDate.slice(0, 10) === from);
      expect(p, `band ${b.daysFrom}-${b.daysTo} days before ${arrival} -> from ${from}`).toBeTruthy();
      if (b.chargeType === CHARGE.PERCENT) expect([p!.chargeType, p!.charge]).toEqual(['Percentage', b.chargeValue]);
      else expect([p!.chargeType, Math.round(p!.charge * 100) / 100]).toEqual(['Amount', Math.round((b.chargeType === CHARGE.NIGHTS ? price / NIGHTS * b.chargeValue : b.chargeValue) * 100) / 100]);
    }
    const daysBefore = daysBetween(dubaiToday(), arrival);
    expected = expectedCharge(contract.cancellationPolicies, daysBefore, price, NIGHTS);
    test.info().annotations.push({ type: 'expected charge', description: `${daysBefore} days before arrival -> AED ${expected} of ${price}` });
    expect(expected, `today (${daysBefore} days before arrival) must be inside a charge band - pick B2B_PEN_IN closer to today`).toBeGreaterThan(0);
  });

  test('PEN-07 (G3): the ERP allotment went down by one room on every night', async () => {
    const room = Number(erp!.line.payload?.booked?.details?.room?.roomCode);
    const after = await erpAllotmentBalance(supplierId, nightsIso);
    for (const n of nightsIso) expect(after[room]?.[n], `room ${room} on ${n}`).toBe((allotBefore[room]?.[n] ?? NaN) - 1);
  });

  test('PEN-08: the agent credit went down by the price', async () => {
    expect(await creditAvailable(page)).toBeCloseTo(creditBefore - price, 2);
  });

  test('PEN-09 (G1): the cancel dialog quotes the contract charge and refunds the rest', async () => {
    test.setTimeout(300_000);
    const quoted = await cancelBooking(page, bookingUrl);
    cancelled = true;
    expect(quoted.charge, 'charge = contract band').toBeCloseTo(expected, 2);
    expect(quoted.refund, 'refund = price - charge').toBeCloseTo(price - expected, 2);
  });

  test('PEN-10 (G1): the agent credit is back except the charge', async () => {
    await expect.poll(() => creditAvailable(page), { timeout: 120_000 }).toBeCloseTo(creditBefore - expected, 2);
  });

  test('PEN-11 (G1 + G3): the ERP shows the reservation Cancelled with the same charge, and the room is back in the allotment', async () => {
    test.setTimeout(240_000);
    const id = erp!.reservation.id;
    await expect.poll(async () => (await erpGet(`/reservations/${id}`)).status?.name, { timeout: 180_000, intervals: [5_000, 10_000, 20_000] }).toBe('Cancelled');
    const lines = (await erpGet(`/reservations/${id}/itinerary`)) as any[];
    const line = lines.find(x => x.id === erp!.line.id);
    expect(line.status?.name).toBe('Cancelled');
    // the charge kept by the ERP: inside the line's "cancellation" or as a separate charge line
    expect(erpChargeAmounts(line, lines), `cancellation charge ${expected} in the ERP: ${JSON.stringify(line.cancellation)} / ${JSON.stringify(lines.filter(l => l.isCharge).map(l => [l.description, l.amount, l.status?.name]))}`).toContain(expected);
    const room = Number(erp!.line.payload?.booked?.details?.room?.roomCode);
    const after = await erpAllotmentBalance(supplierId, nightsIso);
    for (const n of nightsIso) expect(after[room]?.[n], `room ${room} on ${n} back (KAN-174)`).toBe(allotBefore[room]?.[n]);
  });
});

/* ===================================================================================== G2 */
test.describe('G2: non-refundable rate - cancelling charges everything', () => {
  // DMC data made for this test (10 Dec 2026): Creekside Heritage Hotel > "Heritage Classic Room" (product 116), contract 196
  // "Creekside Heritage 2027 Non-refundable Saver" (100 % from booking, 6 Jan - 30 Apr 2027), allotment 48 (5 rooms a night)
  const HOTEL = process.env.B2B_NR_HOTEL || 'Creekside Heritage Hotel';
  const ROOM = new RegExp(process.env.B2B_NR_ROOM || 'Heritage Classic Room');
  const IN = process.env.B2B_NR_IN ? day(process.env.B2B_NR_IN) : plus(today, 60);
  const OUT = plus(IN, 1);
  const G = realisticGuests();

  let page: Page;
  let creditBefore = 0, price = 0, confirmation = '', bookingUrl = '', cancelled = false;
  let erp: Awaited<ReturnType<typeof erpReservationByConfirmation>> = null;

  test.beforeAll(async ({ browser }) => { page = await browser.newPage(); await skipWorkAs(page); });
  test.afterAll(async () => {
    test.setTimeout(300_000);
    if (bookingUrl && !cancelled) await cancelBooking(page, bookingUrl).catch(e => console.log(`cleanup failed: ${String(e).split('\n')[0]} - cancel ${confirmation} by hand`));
    await page.close();
  });

  test('NR-01: the non-refundable room is booked from the credit line; checkout says it is non-refundable', async () => {
    test.setTimeout(300_000);
    creditBefore = await creditAvailable(page);
    price = await openCheckout(page, HOTEL, IN, OUT, ROOM);
    // the checkout shows the policy in "Terms & details" (dialog "Cancellation & details > Cancellation policy Non-refundable")
    await page.getByRole('button', { name: /^(Terms|Cancellation) & details$/i }).first().click({ timeout: 30_000 });
    const terms = page.locator('[role=dialog]').last();
    await expect(terms).toContainText(/Cancellation policy\W*Non[- ]refundable/i);
    await terms.getByRole('button', { name: /^Close$/i }).last().click();   // the X icon and the text button are both "Close"
    await expect(terms).toBeHidden();
    confirmation = await payFromCredit(page, G, `${G.last} - ${HOTEL}`);
    bookingUrl = await openBooking(page, G.leadName);
  });

  test('NR-02 (G3): the ERP booking is marked non-refundable with a 100 % band from the booking day', async () => {
    test.setTimeout(240_000);
    await expect.poll(async () => (erp = await erpReservationByConfirmation(G.leadName, confirmation)) !== null, { timeout: 180_000 }).toBe(true);
    const booked = erp!.line.payload?.booked;
    expect(booked?.refundable).toBe(false);
    const first = [...(booked?.cancellationPolicies ?? [])].sort((a: any, b: any) => a.fromDate.localeCompare(b.fromDate))[0];
    expect(first.fromDate.slice(0, 10) <= dubaiToday(), 'charge starts on or before today').toBe(true);
    expect(first.chargeType === 'Percentage' ? first.charge : Math.round(first.charge / price * 100)).toBe(100);
  });

  test('NR-03 (G2): cancel -> charge = the whole price, refund 0; credit stays down; ERP line Cancelled with the full charge', async () => {
    test.setTimeout(300_000);
    const q = await cancelBooking(page, bookingUrl);
    cancelled = true;
    expect(q.charge).toBeCloseTo(price, 2);
    expect(q.refund).toBe(0);
    await expect.poll(() => creditAvailable(page), { timeout: 120_000 }).toBeCloseTo(creditBefore - price, 2);
    const id = erp!.reservation.id;
    await expect.poll(async () => (await erpGet(`/reservations/${id}`)).status?.name, { timeout: 180_000 }).toBe('Cancelled');
    const lines = (await erpGet(`/reservations/${id}/itinerary`)) as any[];
    expect(erpChargeAmounts(lines.find(x => x.id === erp!.line.id), lines)).toContain(price);
  });
});
