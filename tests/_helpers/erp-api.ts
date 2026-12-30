import { request, APIRequestContext } from '@playwright/test';
import dotenv from 'dotenv';
import fs from 'fs';

/*
 * READ-ONLY access to the ERP API, so a B2B test can check that the ERP shows the same booking.
 * Credentials come from ../erp-automation/.env (ERP_COMPANY_CODE / ERP_USERNAME / ERP_PASSWORD, optional API_BASE).
 * erpGet is read only. erpSend (writes) is ONLY for the steps the product owner approved for a test, each named
 * at its call: the team quoting / completing a change request (G8) and the agent credit limit for a run (G7).
 */
if (fs.existsSync('../erp-automation/.env')) dotenv.config({ path: '../erp-automation/.env' });
const API_BASE = (process.env.API_BASE || 'https://apiproxy.sahilprojects6856.workers.dev/pilot').replace(/\/$/, '');

let ctx: APIRequestContext | null = null;

async function context(): Promise<APIRequestContext> {
  if (ctx) return ctx;
  const anon = await request.newContext({ baseURL: API_BASE + '/' });
  const res = await anon.post('auth/login', { data: { companyCode: process.env.ERP_COMPANY_CODE, userName: process.env.ERP_USERNAME, password: process.env.ERP_PASSWORD } });
  const body = await res.json().catch(() => ({}));
  await anon.dispose();
  if (!body.token) throw new Error(`ERP API login failed: HTTP ${res.status()} (are ERP_* set in ../erp-automation/.env?)`);
  ctx = await request.newContext({ baseURL: API_BASE + '/', extraHTTPHeaders: { Authorization: `Bearer ${body.token}` } });
  return ctx;
}

/** GET an ERP API path (e.g. "/reservations/466") and return the JSON body. Throws on a non-200 answer. */
export async function erpGet<T = any>(path: string): Promise<T> {
  const res = await (await context()).get(path.replace(/^\//, ''));
  if (res.status() !== 200) throw new Error(`ERP GET ${path} -> HTTP ${res.status()}`);
  return res.json();
}

/** POST / PUT to the ERP API (see the note at the top: approved test steps only). Throws on a non-2xx answer. */
export async function erpSend<T = any>(method: 'POST' | 'PUT', path: string, data: unknown): Promise<T> {
  const c = await context();
  const url = path.replace(/^\//, '');
  const res = await (method === 'POST' ? c.post(url, { data }) : c.put(url, { data }));
  const text = await res.text();
  if (!res.ok()) throw new Error(`ERP ${method} ${path} -> HTTP ${res.status()}: ${text.slice(0, 300)}`);
  try { return JSON.parse(text); } catch { return text as any; }
}

export async function erpDispose() { await ctx?.dispose(); ctx = null; }

const list = (b: any): any[] => Array.isArray(b) ? b : (b?.items ?? b?.data ?? b?.results ?? []);

/**
 * The ERP reservation made by a B2B booking: searched by the lead guest's name, then matched on the
 * B2B confirmation number (the itinerary line's confirmationCode). Returns null if it is not there (yet).
 */
export async function erpReservationByConfirmation(leadName: string, confirmation: string) {
  // 10 Dec 2026: Search does not filter (the newest reservations come back) -> rows named after the lead guest first
  const found = list(await erpGet(`/reservations?Page=1&PageSize=20&Search=${encodeURIComponent(leadName)}`));
  found.sort((a: any, b: any) => Number(String(b.name).includes(leadName)) - Number(String(a.name).includes(leadName)));
  for (const r of found) {
    const lines = list(await erpGet(`/reservations/${r.id}/itinerary`));
    const line = lines.find((l: any) => l.confirmationCode === confirmation);
    if (line) return { reservation: await erpGet(`/reservations/${r.id}`), lines, line };
  }
  return null;
}

/** The ERP supplier id of a hotel, found by its exact name */
export async function erpSupplierId(name: string): Promise<number> {
  const hit = list(await erpGet(`/suppliers?Page=1&PageSize=20&Search=${encodeURIComponent(name)}`)).find((s: any) => s.name === name);
  if (!hit) throw new Error(`ERP supplier "${name}" not found`);
  return hit.id;
}

/** Allotment balance of every room (supplier product) of a hotel on the given dates: { [productId]: { "2026-12-18": balance } } */
export async function erpAllotmentBalance(supplierId: number, dates: string[]): Promise<Record<number, Record<string, number>>> {
  const out: Record<number, Record<string, number>> = {};
  for (const a of list(await erpGet(`/suppliers/${supplierId}/service-types/68/allotments?activeOnly=true`))) {
    const full = await erpGet(`/suppliers/services/allotments/${a.id}`);
    for (const d of full.days ?? []) if (dates.includes(d.allotmentDate)) (out[d.supplierProductId] ??= {})[d.allotmentDate] = d.balance;
  }
  return out;
}

/**
 * The cancellation charge the ERP kept for a cancelled line: a number inside the line's "cancellation", or a separate
 * charge line (isCharge) of the reservation. Returns every candidate amount, so a test can say what it found.
 */
export function erpChargeAmounts(line: any, lines: any[]): number[] {
  const inside = JSON.stringify(line?.cancellation ?? {}).match(/-?\d+(\.\d+)?/g)?.map(Number) ?? [];
  const chargeLines = lines.filter(l => l.isCharge && l.status?.name !== 'Cancelled').map(l => Number(l.amount));
  return [...inside, ...chargeLines];
}

/** A contract's cancellation bands, as the ERP stores them ("daysFrom-daysTo days before arrival"). */
export type Band = { daysFrom: number; daysTo: number; chargeType: number; chargeValue: number; isNoShow: boolean };
export const CHARGE = { PERCENT: 0, AMOUNT: 1, NIGHTS: 2 } as const;

/**
 * What cancelling costs today, worked out from the contract (not from the B2B screen):
 * the band whose "days before arrival" range holds today's distance to arrival. No band = free.
 */
export function expectedCharge(bands: Band[], daysBefore: number, total: number, nights: number): number {
  const band = bands.filter(b => !b.isNoShow).find(b => daysBefore >= b.daysFrom && daysBefore <= b.daysTo);
  if (!band) return 0;
  const c = band.chargeType === CHARGE.PERCENT ? total * band.chargeValue / 100
    : band.chargeType === CHARGE.NIGHTS ? total / nights * band.chargeValue   // equal nights assumed (1-night stays in the tests)
    : band.chargeValue;
  return Math.round(Math.min(c, total) * 100) / 100;
}

/** B2B booking page path of a new booking (/bookings/<ERP reservation id>), found through the ERP by lead name +
 *  confirmation - the B2B bookings list can take minutes to show a new booking. Waits up to 3 minutes. */
export async function erpBookingPath(leadName: string, confirmation: string): Promise<string> {
  for (let i = 0; i < 18; i++) {
    const r = await erpReservationByConfirmation(leadName, confirmation);
    if (r) return `/bookings/${r.reservation.id}`;
    await new Promise(res => setTimeout(res, 10_000));
  }
  throw new Error(`no ERP reservation for ${leadName} / ${confirmation} after 3 minutes`);
}

/** ERP reservations (newest 100) named after this lead guest that are not cancelled: [{ id, name }] */
export async function liveReservationsOf(leadName: string): Promise<{ id: number; name: string }[]> {
  return list(await erpGet(`/reservations?Page=1&PageSize=100&Search=${encodeURIComponent(leadName)}`))
    .filter((r: any) => String(r.name).includes(leadName) && !/cancel/i.test(r.status?.name ?? ''));
}
