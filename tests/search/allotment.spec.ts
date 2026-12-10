import { test, expect } from '../_helpers/fixtures';
import { erpDispose, erpGet } from '../_helpers/erp-api';
import { dubaiToday } from '../_helpers/helpers';
import { searchHotelRooms } from '../_helpers/pricing';

/*
 * Gap G9 of reports/Test-Cases/Booking-Flow-Scenario-Gaps.md (erp-automation repo): the ERP allotment decides what
 * the B2B portal offers. READ ONLY: ERP reads + B2B searches through the agent API, nothing is booked or saved.
 *   - release period: a night whose release date has passed (released back to the hotel) is not sold any more
 *   - a night before its release date with rooms left is sold
 *   - stop sale (blocked day) hides that room, the other rooms of the hotel stay on sale
 *   - an "on request" day is offered as On Request (not hidden)            -> KAN-240, marked
 * Every night is picked from the live allotment, so the test keeps working as the dates move on.
 *
 * Data (DMC, realistic): Rove Downtown allotment 46 (Rover Room 93, release 7 days), Creekside Heritage Hotel
 * allotment 47 (Heritage Deluxe Room 113: 20 Feb 2027 on request, 21 Feb 2027 stop sale; Royal Majlis Suite 114 open).
 */
type Day = { allotmentDate: string; supplierProductId: number; balance: number; releaseDate: string; isReleased: boolean; isOnRequest: boolean; isBlocked: boolean };
const ROVE = { hotel: 'Rove Downtown', allotment: 46, room: 93, name: 'Rover Room' };
const CREEK = { hotel: 'Creekside Heritage Hotel', allotment: 47, room: 113, name: 'Heritage Deluxe Room', other: 114, otherName: 'Royal Majlis Suite' };

const nextDay = (d: string) => new Date(Date.parse(d + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10);
const days = async (allotment: number): Promise<Day[]> => (await erpGet(`/suppliers/services/allotments/${allotment}`)).days;
/** names of the rooms the hotel offers for 2 adults, one night */
const offered = async (hotel: string, night: string) => [...new Set((await searchHotelRooms(hotel, night, nextDay(night), 2)).map(r => r.name))];
const open = (d: Day) => !d.isBlocked && !d.isOnRequest && !d.isReleased && d.balance > 0;

test.afterAll(async () => { await erpDispose(); });

test('ALT-01: release period - a night already released back to the hotel is not sold', async () => {
  const today = dubaiToday();
  const d = (await days(ROVE.allotment)).find(d => d.supplierProductId === ROVE.room && d.allotmentDate > today && d.isReleased && !d.isBlocked);
  test.skip(!d, 'no released night ahead in allotment 46');
  test.info().annotations.push({ type: 'night', description: `${d!.allotmentDate}: release date ${d!.releaseDate}, balance ${d!.balance}` });
  expect(await offered(ROVE.hotel, d!.allotmentDate), `${ROVE.name} on ${d!.allotmentDate}`).not.toContain(ROVE.name);
});

test('ALT-02: release period - the first night still before its release date (rooms left) is sold', async () => {
  const today = dubaiToday();
  const d = (await days(ROVE.allotment)).find(d => d.supplierProductId === ROVE.room && d.allotmentDate > today && d.releaseDate > today && open(d));
  expect(d, 'an open night before its release date in allotment 46').toBeTruthy();
  test.info().annotations.push({ type: 'night', description: `${d!.allotmentDate}: release date ${d!.releaseDate}, balance ${d!.balance}` });
  expect(await offered(ROVE.hotel, d!.allotmentDate), `${ROVE.name} on ${d!.allotmentDate}`).toContain(ROVE.name);
});

test('ALT-03: stop sale hides that room; the hotel\'s other room on the same night stays on sale', async () => {
  const all = await days(CREEK.allotment);
  const d = all.find(d => d.supplierProductId === CREEK.room && d.isBlocked && d.allotmentDate > dubaiToday());
  expect(d, 'a stop-sale night for the Heritage Deluxe Room in allotment 47').toBeTruthy();
  const other = all.find(o => o.supplierProductId === CREEK.other && o.allotmentDate === d!.allotmentDate)!;
  expect(open(other), `${CREEK.otherName} is open on ${d!.allotmentDate}`).toBe(true);
  const rooms = await offered(CREEK.hotel, d!.allotmentDate);
  expect(rooms, `stop sale ${d!.allotmentDate}`).not.toContain(CREEK.name);
  expect(rooms, `same night, other room`).toContain(CREEK.otherName);
});

test('ALT-04: the night before the stop sale, the same room is on sale', async () => {
  const all = await days(CREEK.allotment);
  const stop = all.find(d => d.supplierProductId === CREEK.room && d.isBlocked && d.allotmentDate > dubaiToday())!;
  const before = all.filter(d => d.supplierProductId === CREEK.room && d.allotmentDate < stop.allotmentDate && open(d)).pop();
  expect(before, 'an open night before the stop sale').toBeTruthy();
  expect(await offered(CREEK.hotel, before!.allotmentDate), `${CREEK.name} on ${before!.allotmentDate}`).toContain(CREEK.name);
});

test('ALT-05: an "on request" night is offered as On Request, not hidden', async () => {
  test.fail(true, 'KAN-240: an on-request day is treated as sold out and the room is hidden');
  const d = (await days(CREEK.allotment)).find(d => d.supplierProductId === CREEK.room && d.isOnRequest && d.allotmentDate > dubaiToday());
  expect(d, 'an on-request night for the Heritage Deluxe Room in allotment 47').toBeTruthy();
  const rooms = (await searchHotelRooms(CREEK.hotel, d!.allotmentDate, nextDay(d!.allotmentDate), 2)).filter(r => r.name === CREEK.name);
  expect(rooms.length, `${CREEK.name} offered on ${d!.allotmentDate}`).toBeGreaterThan(0);
  expect(rooms.every(r => r.onRequest), 'every option is marked On Request').toBe(true);
});
