import { test, expect } from '../_helpers/fixtures';
import { erpDispose, erpGet } from '../_helpers/erp-api';
import { b2bApi, contract, expectedRoomTotal, productAges, searchHotelRooms, winningContract } from '../_helpers/pricing';

/*
 * Gaps G5 / G6 of reports/Test-Cases/Booking-Flow-Scenario-Gaps.md (erp-automation repo). READ ONLY: B2B searches
 * through the agent API and ERP reads; nothing is booked or saved.
 *   G6  contract priority: two approved contracts price the same room on the same dates -> the HIGHER number wins
 *   G5  child pricing follows each ROOM's own age bands (product) and the contract's child prices
 * Every expected price is worked out from the live ERP contract (see _helpers/pricing.ts for the owner's rules).
 *
 * Data (DMC, realistic, made 10 Dec 2026): Creekside Heritage Hotel (supplier 408): Heritage Deluxe Room 113 and
 * Royal Majlis Suite 114 in contracts 193 (priority 1) and 194 (priority 2); Heritage Classic Room 116 only in
 * contract 196 (priority 3). Rove Downtown (403): Rover Room 93, contract 182. Age bands: Creekside infant 0-3,
 * child 4-12, adult 13+; Rove infant 0-1, child 2-11, adult 12+.
 *
 * Settings: B2B_PRICE_IN / B2B_PRICE_OUT (default 2027-02-10 / 2027-02-13, inside every contract and allotment above).
 * The agent's own markup must be 0 (checked first); a DMC price rule set at the same time would also move the prices.
 */
const IN = process.env.B2B_PRICE_IN || '2027-02-10';
const OUT = process.env.B2B_PRICE_OUT || '2027-02-13';
const CREEKSIDE = { name: 'Creekside Heritage Hotel', supplier: 408 };
const ROVE = { name: 'Rove Downtown', supplier: 403 };

const hotelContracts = async (supplier: number) => {
  const list = await erpGet(`/suppliers/${supplier}/service-types/68/contracts?activeOnly=false`);
  return Promise.all((Array.isArray(list) ? list : list.items ?? []).map((c: any) => contract(c.id)));
};
/** the room on the contract's own meal plan (BB at Creekside, RO at Rove) */
const pick = (rooms: any[], productId: number, board: string) => rooms.find(r => Number(r.roomCode) === productId && r.board === board);

test.afterAll(async () => { await erpDispose(); });

test('PRICE-00: the agent has no markup of its own (else every price below is off by it)', async () => {
  const m = await b2bApi('GET', '/business/markup');
  expect(m.status).toBe(200);
  const active = (m.body ?? []).flatMap((a: any) => a.rules ?? []).filter((r: any) => r.isActive && Number(r.value) !== 0);
  expect(active, 'agent markup rules that are not 0').toEqual([]);
});

/* ============================================================================ G6 */
test.describe('G6: contract priority - the higher number wins, room by room', () => {
  let contracts: any[] = [];
  test.beforeAll(async () => { contracts = await hotelContracts(CREEKSIDE.supplier); });

  for (const [productId, room] of [[113, 'Heritage Deluxe Room'], [114, 'Royal Majlis Suite']] as const) {
    test(`PRIO-${productId}: ${room} (in priority 1 and 2) is priced from the priority-2 contract`, async () => {
      test.fail(true, 'KAN-238: B2B takes the LOWER priority (1) contract');
      const win = winningContract(contracts, productId, IN);
      expect(win?.priority, 'a higher-priority contract exists for this room').toBeGreaterThan(1);
      const exp = expectedRoomTotal(win, productId, await productAges(productId), IN, OUT, 2, []);
      const got = pick(await searchHotelRooms(CREEKSIDE.name, IN, OUT, 2), productId, win.mealPlanCode);
      test.info().annotations.push({ type: 'expected', description: `${win.contractName} (priority ${win.priority}): ${exp.why} = ${exp.total}; B2B ${got?.totalPrice}` });
      expect(got?.totalPrice, `${room} 2 adults ${IN}..${OUT}`).toBeCloseTo(exp.total, 2);
    });
  }

  test('PRIO-116: Heritage Classic Room (only in the priority-3 contract) is offered and priced from it', async () => {
    const win = winningContract(contracts, 116, IN);
    expect(win?.contractCode).toBe('CHH-2027-NRS');
    const exp = expectedRoomTotal(win, 116, await productAges(116), IN, OUT, 2, []);
    const got = pick(await searchHotelRooms(CREEKSIDE.name, IN, OUT, 2), 116, win.mealPlanCode);
    expect(got, 'the room is offered').toBeTruthy();
    expect(got!.totalPrice, exp.why).toBeCloseTo(exp.total, 2);
  });
});

/* ============================================================================ G5 */
test.describe('G5: child pricing by the room\'s own age bands', () => {
  /*
   * Each case: one room, 2 adults + one guest of the given age. The contract IN USE is the one whose 2-adult price
   * matches B2B (so a priority bug, G6, does not make these fail); the child price must come from that same contract.
   */
  const cases: [typeof CREEKSIDE, number, string, number, string][] = [
    [CREEKSIDE, 113, 'Heritage Deluxe Room', 1, 'baby under 2: not counted, Double rate, free'],
    [CREEKSIDE, 113, 'Heritage Deluxe Room', 3, 'infant band (0-3) but 2+: Triple rate, infant free'],
    [CREEKSIDE, 113, 'Heritage Deluxe Room', 4, 'first child age: Triple rate + child price'],
    [CREEKSIDE, 113, 'Heritage Deluxe Room', 12, 'last child age: Triple rate + child price'],
    [CREEKSIDE, 113, 'Heritage Deluxe Room', 13, 'adult from 13: Triple rate, no child price'],
    [ROVE, 93, 'Rover Room', 1, 'last infant age: Double rate, free'],
    [ROVE, 93, 'Rover Room', 2, 'first child age: Triple rate + child price (free on this contract)'],
    [ROVE, 93, 'Rover Room', 11, 'last child age: Triple rate + child price (free on this contract)'],
    [ROVE, 93, 'Rover Room', 12, 'adult from 12 at Rove (still a child at Creekside): Triple rate, no child price'],
  ];
  const inUse: Record<number, any> = {};

  for (const [hotel, productId, room, age, rule] of cases) {
    test(`AGE-${hotel.name.split(' ')[0]}-${age}: ${room}, 2 adults + age ${age} - ${rule}`, async () => {
      // 10 Dec 2026: a baby under 2 is still counted as a third guest (Rove: Triple 1,653.75 instead of Double 1,323;
      // Creekside: 2,094.75 instead of 1,575). Same rule broken in the ERP Rate Check (KAN-242).
      test.fail(age < 2, 'PB2B-41 / KAN-242: a baby under 2 is counted toward the room occupancy');
      if (!inUse[productId]) {
        const all = await hotelContracts(hotel.supplier);
        const base = await searchHotelRooms(hotel.name, IN, OUT, 2);
        const ages = await productAges(productId);
        inUse[productId] = all.find(c => c.status === 2 && pick(base, productId, c.mealPlanCode)
          && Math.abs(pick(base, productId, c.mealPlanCode).totalPrice - expectedRoomTotal(c, productId, ages, IN, OUT, 2, []).total) < 0.01);
        expect(inUse[productId], `a contract whose 2-adult price matches B2B for ${room}`).toBeTruthy();
      }
      const c = inUse[productId];
      const exp = expectedRoomTotal(c, productId, await productAges(productId), IN, OUT, 2, [age]);
      const got = pick(await searchHotelRooms(hotel.name, IN, OUT, 2, [age]), productId, c.mealPlanCode);
      test.info().annotations.push({ type: 'expected', description: `${c.contractName}: ${exp.why} = ${exp.total}; B2B ${got?.totalPrice}` });
      expect(got, `${room} offered for 2 adults + age ${age}`).toBeTruthy();
      expect(got!.totalPrice, exp.why).toBeCloseTo(exp.total, 2);
    });
  }

  test('AGE-NEG: a child age below 0 is refused, not priced', async () => {
    test.fail(true, 'PB2B-44: child age -1 is accepted and priced');
    const r = await b2bApi('POST', '/business/hotel/search', { cityCode: 'DXB', checkIn: IN, checkOut: OUT, guestNationality: 'AE', rooms: [{ adults: 2, children: 1, childrenAges: [-1] }] });
    expect(r.status).toBe(400);
  });
});
