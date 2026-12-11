import { test, expect } from '../_helpers/fixtures';
import { erpDispose } from '../_helpers/erp-api';
import { dubaiToday } from '../_helpers/helpers';
import { contract, expectedWithPromotions, hotelPromotions, productAges, searchHotelRooms } from '../_helpers/pricing';

/*
 * Gap G12 of reports/Test-Cases/Booking-Flow-Scenario-Gaps.md (erp-automation repo): hotel promotions.
 * READ ONLY: B2B searches through the agent API and ERP reads. The expected price is worked out in the test from the
 * live ERP contract and promotions (_helpers/pricing.ts expectedWithPromotions), so it follows any change to them.
 *
 * Data (DMC, Creekside Heritage Hotel, supplier 408, Heritage Deluxe Room 113, contracts 193 / 194):
 *   CHH-EB10  Early Booking 10 %, stays 1-31 Mar 2027, booked 30+ days ahead, combinable with CHH-LS5
 *   CHH-LS5   Stay 4 Nights Save 5 %, stays 1-31 Mar 2027, min 4 nights, combinable with CHH-EB10
 *   CHH-SP43  Spring Stay 4 Pay 3, stays April 2027, NOT combinable        (PROMO-05/06 skip while it does not exist)
 *   CHH-SPR8  Spring Early Booking 8 %, April 2027, 30+ days, NOT combinable
 */
const HOTEL = 'Creekside Heritage Hotel';
const SUPPLIER = 408;
const ROOM = 113;
const CONTRACTS = [193, 194];

let promos: any[] = [];
let contracts: any[] = [];
test.beforeAll(async () => {
  promos = await hotelPromotions(SUPPLIER);
  contracts = await Promise.all(CONTRACTS.map(id => contract(id)));
});
test.afterAll(async () => { await erpDispose(); });

/** B2B price of the Deluxe Room (contract meal plan) vs the expected price; returns what was applied */
async function check(inD: string, outD: string) {
  const ages = await productAges(ROOM);
  const room = (await searchHotelRooms(HOTEL, inD, outD, 2)).find(r => Number(r.roomCode) === ROOM && r.board === contracts[0].mealPlanCode) as any;
  expect(room, `Heritage Deluxe Room offered ${inD}..${outD}`).toBeTruthy();
  // the contract in use: the one whose price (with promotions) matches; KAN-238 makes B2B take priority 1
  const options = contracts.map(c => ({ c, e: expectedWithPromotions(c, ROOM, ages, inD, outD, 2, [], promos, dubaiToday()) }));
  const hit = options.find(o => Math.abs(o.e.total - room.totalPrice) < 0.01) ?? options[0];
  test.info().annotations.push({ type: 'expected', description: `${hit.c.contractName}: ${hit.e.why} = ${hit.e.total}; B2B ${room.totalPrice} (${(room.promotions ?? []).map((p: any) => `${p.name} -${p.amount}`).join(', ') || 'no promotion'})` });
  expect(room.totalPrice, hit.e.why).toBeCloseTo(hit.e.total, 2);
  expect((room.promotions ?? []).map((p: any) => p.name).sort(), 'the promotions named on the room').toEqual([...hit.e.applied].sort());
  return { room, expected: hit.e };
}

test('PROMO-01: 3 nights in March, booked 30+ days ahead -> early booking 10 % only (the 4-night promotion needs 4 nights)', async () => {
  const { expected } = await check('2027-03-15', '2027-03-18');
  expect(expected.applied).toEqual(['Early Booking 10% - book 30 days ahead']);
});

test('PROMO-02: 4 nights in March -> early booking AND stay-4 (combinable), each taken off the original price', async () => {
  const { expected } = await check('2027-03-15', '2027-03-19');
  expect(expected.applied.length).toBe(2);
});

test('PROMO-03: stay across the promotion start (26 Feb - 2 Mar) -> only the March night is discounted', async () => {
  const { room, expected } = await check('2027-02-26', '2027-03-02');
  expect(expected.total).toBeLessThan(expected.base);
  expect(room.totalPrice, 'only one of the four nights is in March').toBeGreaterThan(expected.base * 0.9);
});

test('PROMO-04: 4 nights in April with no promotion for those dates -> full price', async () => {
  test.skip(promos.some(p => ['CHH-SP43', 'CHH-SPR8'].includes(p.promotionCode)), 'April promotions exist - PROMO-05/06 cover April');
  const { expected } = await check('2027-04-12', '2027-04-16');
  expect(expected.applied).toEqual([]);
});

test('PROMO-05: stay 4 pay 3 in April -> one of the four nights is free', async () => {
  test.skip(!promos.some(p => p.promotionCode === 'CHH-SP43' && p.isActive), 'promotion CHH-SP43 (Spring Stay 4 Pay 3) not set up');
  // booked less than 30 days... is not possible for April from Dec: the 8 % early booking also qualifies, and the two
  // are NOT combinable -> only the better one (stay-pay: 25 %) may apply
  const { expected } = await check('2027-04-12', '2027-04-16');
  expect(expected.applied).toEqual(['Spring Stay 4 Pay 3']);
});

test('PROMO-06: two promotions that are NOT combinable (3 nights in April: only the 8 % qualifies, stay-pay needs 4)', async () => {
  test.skip(!promos.some(p => p.promotionCode === 'CHH-SPR8' && p.isActive), 'promotion CHH-SPR8 (Spring Early Booking 8 %) not set up');
  const { expected } = await check('2027-04-12', '2027-04-15');
  expect(expected.applied).toEqual(['Spring Early Booking 8%']);
});
