/**
 * Customer segments (owner, Dec 4, 2026) — the customers page opens on these instead of one long list.
 * Every segment is a written rule over the profile `buildClientProfiles` already computes; nothing is stored and
 * no score is hidden. ⚠ The frontend states each rule in words (clients-profile.js `SEGMENT_TEXT`) — keep in step.
 *
 *   value     top-value       top 20% of customers by DELIVERED spend (spend > 0)
 *             high-aov        average delivered order ≥ 1.5 × the store's average delivered order
 *   frequency frequent        3 or more delivered orders
 *             new             first order within the last 30 days
 *             lapsed          2+ orders and none in the last 90 days
 *   chance    cart-open       a cart still in follow-up
 *             cart-only       carts, never an order
 *   care      returns         at least one return or exchange
 *             failed          a delivery that failed (refused, unreachable, wrong address, courier…)
 *   ⚠ No «amount due» segment: on the local data 612 of 613 delivered orders with a remaining amount were Bosta COD —
 *     the customer paid the courier; the remainder only waits for the carrier settlement (Vault ← تسويات بوسطة).
 *             caution         the delivery assessment says confirm / deposit first (or invalid details recorded)
 * Location = the governorate of the customer's latest address (any spelling → one name, `normalizeCity`).
 */
import { normalizeCity } from '../shared/normalize-city.util';

export const SEGMENT_KEYS = ['top-value', 'high-aov', 'frequent', 'new', 'lapsed', 'cart-open', 'cart-only', 'returns', 'failed', 'caution'] as const;
export type SegmentKey = typeof SEGMENT_KEYS[number];
export const SEGMENT_GROUPS: Record<string, SegmentKey[]> = {
  value: ['top-value', 'high-aov'],
  frequency: ['frequent', 'new', 'lapsed'],
  chance: ['cart-open', 'cart-only'],
  care: ['returns', 'failed', 'caution'],
};
/** The badge a row shows: the first segment it belongs to in this order (care first — it changes what to do). */
const BADGE_ORDER: SegmentKey[] = ['caution', 'cart-open', 'top-value', 'lapsed', 'new', 'frequent', 'failed', 'returns', 'high-aov', 'cart-only'];
export const SEGMENT_RULES = { topShare: 0.2, aovFactor: 1.5, frequentOrders: 3, newDays: 30, lapsedDays: 90, lapsedOrders: 2 };

const DAY = 86_400_000;
const time = (v: unknown) => { const t = Date.parse(String(v || '')); return Number.isFinite(t) ? t : NaN; };
const round = (n: number) => Math.round(n * 100) / 100;

export function deliveredSpend(p: any): { spend: number; orders: number } {
  const rows = (p.history || []).filter((r: any) => !r.excluded && r.outcome === 'delivered');
  return { spend: round(rows.reduce((n: number, r: any) => n + (Number(r.total) || 0), 0)), orders: rows.length };
}
/** Shopify's Egyptian province codes (stored carts keep the code — «C», «GZ», «DK»…) → a name normalizeCity knows. */
const PROVINCE_CODES: Record<string, string> = {
  C: 'Cairo', GZ: 'Giza', SU: '6th of October', HU: 'Helwan', ALX: 'Alexandria', DK: 'Dakahlia', SHR: 'Al Sharqia', KB: 'Qalyubia',
  GH: 'Gharbia', MNF: 'Monufia', BH: 'Beheira', KFS: 'Kafr el-Sheikh', DT: 'Damietta', IS: 'Ismailia', PTS: 'Port Said', SUZ: 'Suez',
  FYM: 'Faiyum', BNS: 'Beni Suef', MN: 'Minya', AST: 'Asyut', SHG: 'Sohag', KN: 'Qena', LX: 'Luxor', ASN: 'Aswan', BA: 'Red Sea',
  SIN: 'North Sinai', JS: 'South Sinai', MT: 'Matrouh', WAD: 'New Valley',
};
const placeName = (v: unknown) => { const t = String(v || '').trim(); return normalizeCity(PROVINCE_CODES[t.toUpperCase()] || t); };
export function governorateOf(p: any): string {
  for (const a of p.addresses || []) {
    const gov = placeName(a.gov) || placeName(a.city);
    if (gov) return gov;
  }
  return '';
}

export interface SegmentContext { topThreshold: number; storeAov: number; now: number }
export function segmentContext(profiles: any[], now = Date.now()): SegmentContext {
  const spends = profiles.map(p => deliveredSpend(p)).filter(s => s.spend > 0);
  const sorted = spends.map(s => s.spend).sort((a, b) => b - a);
  const topThreshold = sorted.length ? sorted[Math.max(0, Math.ceil(sorted.length * SEGMENT_RULES.topShare) - 1)] : Infinity;
  const total = spends.reduce((n, s) => n + s.spend, 0), orders = spends.reduce((n, s) => n + s.orders, 0);
  return { topThreshold, storeAov: orders ? total / orders : 0, now };
}

export function segmentsFor(p: any, ctx: SegmentContext): SegmentKey[] {
  const s = p.stats || {}, out: SegmentKey[] = [];
  const { spend, orders: delivered } = deliveredSpend(p);
  const orders = Number(s.orders) || 0;
  if (spend > 0 && spend >= ctx.topThreshold) out.push('top-value');
  if (delivered && ctx.storeAov > 0 && spend / delivered >= ctx.storeAov * SEGMENT_RULES.aovFactor) out.push('high-aov');
  if (delivered >= SEGMENT_RULES.frequentOrders) out.push('frequent');
  const first = time(p.firstOrder), last = time(p.lastOrder);
  if (orders >= 1 && first >= ctx.now - SEGMENT_RULES.newDays * DAY) out.push('new');
  if (orders >= SEGMENT_RULES.lapsedOrders && last < ctx.now - SEGMENT_RULES.lapsedDays * DAY) out.push('lapsed');
  if ((Number(s.abandonedOpen) || 0) > 0) out.push('cart-open');
  if (!orders && (Number(s.abandoned) || 0) > 0) out.push('cart-only');
  if ((Number(s.returns) || 0) + (Number(s.exchanges) || 0) > 0) out.push('returns');
  if ((Number(s.failed) || 0) > 0) out.push('failed');
  if (['confirmFirst', 'depositRecommended', 'documentedFake'].includes(p.assessment)) out.push('caution');
  return out;
}
export const badgeOf = (keys: SegmentKey[]) => BADGE_ORDER.find(k => keys.includes(k)) || '';

/** What a segment's tile states as its value: open carts' value for the cart segments, else invoice total. */
export function segmentValue(p: any, key: string): number {
  if (key === 'cart-open') return round((p.abandoned || []).filter((c: any) => c.state === 'open' || c.state === 'converting').reduce((n: number, c: any) => n + (Number(c.total) || 0), 0));
  if (key === 'cart-only') return round((p.abandoned || []).reduce((n: number, c: any) => n + (Number(c.total) || 0), 0));
  if (key === 'top-value' || key === 'high-aov' || key === 'frequent') return deliveredSpend(p).spend;
  return Number(p.money?.total) || 0;
}

/** The order of a segment's list — the most useful customer first. */
export function segmentSort(key: string): (a: any, b: any) => number {
  const n = (v: unknown) => Number(v) || 0, t = (v: unknown) => time(v) || 0;
  const lastCart = (p: any) => Math.max(0, ...(p.abandoned || []).map((c: any) => t(c.date)));
  switch (key) {
    case 'top-value': case 'high-aov': return (a, b) => deliveredSpend(b).spend - deliveredSpend(a).spend;
    case 'frequent': return (a, b) => deliveredSpend(b).orders - deliveredSpend(a).orders;
    case 'new': return (a, b) => t(b.firstOrder) - t(a.firstOrder);
    case 'lapsed': return (a, b) => n(b.money?.total) - n(a.money?.total);
    case 'cart-open': case 'cart-only': return (a, b) => lastCart(b) - lastCart(a);
    case 'failed': return (a, b) => n(b.stats?.failed) - n(a.stats?.failed);
    case 'returns': return (a, b) => (n(b.stats?.returns) + n(b.stats?.exchanges)) - (n(a.stats?.returns) + n(a.stats?.exchanges));
    default: return (a, b) => n(b.stats?.orders) - n(a.stats?.orders);
  }
}
