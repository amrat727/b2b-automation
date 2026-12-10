import fs from 'fs';
import { SESSION } from '../../env';
import { erpGet } from './erp-api';

/*
 * Price checks: B2B search (agent portal API, read only) against a price worked out by hand from the ERP contract.
 * Rules used (product owner, 10 Dec 2026):
 *   - the child / infant / adult AGE BANDS come from the PRODUCT (room); the PRICES come from the CONTRACT
 *   - guests aged 2 or more count toward the room's occupancy (Double -> Triple); babies under 2 do not
 *   - a child in the room gets the occupancy rate AND the contract's child price (family rate + child supplement)
 *   - contract priority: of the approved contracts that price the room on that date, the HIGHER number wins
 *   - VAT (contract taxPercentage) is added on top when the rates exclude tax
 */

const B2B_API = (process.env.B2B_API || 'https://apiproxy.sahilprojects6856.workers.dev').replace(/\/$/, '');

/** the agent's token from the saved session (setup project) */
function token(): string {
  const s = JSON.parse(fs.readFileSync(SESSION, 'utf8'));
  const ls = Object.fromEntries((s.origins?.[0]?.localStorage ?? []).map((x: any) => [x.name, x.value]));
  if (!ls['pb.token']) throw new Error(`no agent token in ${SESSION} - run the setup project`);
  return ls['pb.token'];
}

/** call the agent portal API as the signed-in QA agent */
export async function b2bApi(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const r = await fetch(B2B_API + path, {
    method, body: body ? JSON.stringify(body) : undefined,
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token(), origin: 'https://b2b.nexgenpilot.com' },
  });
  const t = await r.text(); let j: any; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
}

export type Room = { name: string; roomCode: string; board: string; totalPrice: number; taxes: number; adults: number; childAges: number[]; onRequest: boolean };

/** B2B hotel search for one room; returns the rooms offered by the hotel (empty if the hotel is not returned) */
export async function searchHotelRooms(hotel: string, checkIn: string, checkOut: string, adults: number, childAges: number[] = [], city = 'DXB'): Promise<Room[]> {
  const r = await b2bApi('POST', '/business/hotel/search', { cityCode: city, checkIn, checkOut, guestNationality: 'AE', rooms: [{ adults, children: childAges.length, childrenAges: childAges }] });
  if (r.status !== 200) throw new Error(`hotel search ${checkIn}..${checkOut} ${adults}A ${childAges} -> HTTP ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
  return (r.body?.hotels ?? []).find((h: any) => h.name === hotel)?.rooms ?? [];
}

export const nightsOf = (inD: string, outD: string) => {
  const out: string[] = [];
  for (let d = new Date(inD + 'T00:00:00Z'); d < new Date(outD + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
  return out;
};

export type AgePolicy = { infantFrom: number; infantTo: number; childFrom: number; childTo: number; adultFrom: number };
export const productAges = async (productId: number): Promise<AgePolicy> => (await erpGet(`/suppliers/products/${productId}`)).agePolicy;
export const contract = (id: number) => erpGet(`/suppliers/services/contracts/${id}`);

const OCCUPANCY: Record<number, string> = { 1: 'Single', 2: 'Double', 3: 'Triple' };

/**
 * Expected total for one room on the contract's own meal plan, worked out from the contract and the product age bands.
 * Returns NaN when the contract has no rate for that room / occupancy / night.
 */
export function expectedRoomTotal(c: any, productId: number, ages: AgePolicy, inD: string, outD: string, adults: number, childAges: number[]): { total: number; why: string } {
  const asAdult = childAges.filter(a => a >= ages.adultFrom).length;
  const children = childAges.filter(a => a >= ages.childFrom && a <= ages.childTo).sort((a, b) => a - b);
  const counting = adults + childAges.filter(a => a >= 2).length;          // owner: 2+ counts toward occupancy
  const occ = OCCUPANCY[counting];
  let net = 0; const why: string[] = [];
  for (const n of nightsOf(inD, outD)) {
    const rate = c.rates.find((r: any) => r.supplierProductId === productId && r.occupancyCode === occ && r.fromDate <= n && r.toDate >= n);
    if (!rate) return { total: NaN, why: `no ${occ} rate on ${n}` };
    let night = rate.costPrice;
    children.forEach((age, i) => {
      const p = c.childPolicies.find((x: any) => age >= x.ageFrom && age <= x.ageTo && x.fromDate <= n && x.toDate >= n);
      night += !p || p.isFree ? 0 : i === 0 ? p.child1Price : p.child2Price;
    });
    net += night; why.push(`${n} ${occ} ${rate.costPrice}${night !== rate.costPrice ? ` + child ${night - rate.costPrice}` : ''}`);
  }
  const vat = c.ratesIncludeTax ? 0 : (c.taxPercentage ?? 0);
  return { total: Math.round(net * (1 + vat / 100) * 100) / 100, why: `${adults}A${asAdult ? ` (+${asAdult} aged as adult)` : ''} ${childAges.length ? 'ages ' + childAges.join('/') : ''}: ${why.join(', ')}${vat ? ` + ${vat}% VAT` : ''}` };
}

/** Of the given contracts, the one that should price the room on the date: approved, has a rate for the room, HIGHEST priority number. */
export function winningContract(contracts: any[], productId: number, date: string) {
  return contracts
    .filter(c => c.status === 2 && c.isActive !== false && c.validFrom <= date && c.validTo >= date && c.rates.some((r: any) => r.supplierProductId === productId && r.fromDate <= date && r.toDate >= date))
    .sort((a, b) => b.priority - a.priority)[0];
}
