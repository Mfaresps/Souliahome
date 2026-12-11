/**
 * The payment method the customer CHOSE at Shopify checkout («طريقة الدفع التي اختارها العميل») — display only.
 *
 * ⚠ `payment_gateway_names` lists every method the customer TRIED, failed card attempts included
 *   («Paymob…», «Cash on Delivery (COD)» = tried a card, then chose COD). Shopify's order transactions say
 *   which one stood: one `sale`/`authorization` per attempt, failed ones `status: error|failure`, the chosen
 *   one `pending` (COD, InstaPay — paid later) or `success` (a card). Checked on the live store, Dec 10, 2026
 *   (#3345, #3352, #3320 …): the name list is in the same order, so its LAST name is the chosen one.
 *
 * Nothing here moves money or decides a deposit: Paymob booking stays with paymob/, and the sale's own
 * `payment` field (the vault) is untouched.
 */

export type CheckoutPayKind = 'cod' | 'instapay' | 'wallet' | 'card' | 'manual' | 'other';

export interface CheckoutPaymentTry { gateway: string; kind: CheckoutPayKind; attempts: number; test: boolean }

export interface CheckoutPayment {
  /** Shopify's own name for the method, exactly as the store shows it. */
  gateway: string;
  kind: CheckoutPayKind;
  /** 'transactions' = read from the order's transactions (certain); 'gateway-names' = the last name in the list. */
  source: 'transactions' | 'gateway-names';
  /** The chosen method's first transaction status (transactions only): pending = to be paid later. */
  status: string;
  card: { brand: string; last4: string } | null;
  test: boolean;
  /** Methods tried and abandoned before it (attempts 0 = count unknown, from the name list). */
  tried: CheckoutPaymentTry[];
  /** The name list it was derived from — a change means Shopify knows something new. */
  namesKey: string;
  readAt: string;
}

const FAILED = new Set(['error', 'failure']);
const PAYMENT_KINDS = new Set(['sale', 'authorization']);

export function checkoutPayKind(gateway: unknown): CheckoutPayKind {
  const g = String(gateway || '');
  if (/cash\s*on\s*delivery|\bcod\b|الدفع عند الاستلام|الدفع عند التسليم/i.test(g)) return 'cod';
  if (/insta\s*pay|انستا\s*باي|إنستا\s*باي/i.test(g)) return 'instapay';
  if (/vodafone|فودافون|wallet|محفظ/i.test(g)) return 'wallet';
  if (/paymob|card|visa|master|credit|debit|bogus|بطاق/i.test(g)) return 'card';
  if (/^manual$/i.test(g.trim())) return 'manual';
  return 'other';
}

export function gatewayNamesOf(raw: any): string[] {
  const names = Array.isArray(raw?.payment_gateway_names) ? raw.payment_gateway_names : [];
  return names.map((n: unknown) => String(n || '').trim()).filter(Boolean);
}

export const gatewayNamesKey = (raw: any) => gatewayNamesOf(raw).join('|');

/**
 * Worth asking Shopify for the transactions: several methods were tried (the list alone cannot prove which
 * stood), or a card was used (the transactions carry its brand and last digits).
 */
export function checkoutPaymentNeedsTransactions(raw: any): boolean {
  const names = gatewayNamesOf(raw);
  return names.length > 1 || names.some(n => checkoutPayKind(n) === 'card');
}

/** From the name list alone: the last name is the method that stood, the others were tried before it. */
export function checkoutPaymentFromNames(raw: any, now = new Date()): CheckoutPayment | null {
  const names = gatewayNamesOf(raw);
  if (!names.length) return null;
  const gateway = names[names.length - 1];
  return {
    gateway, kind: checkoutPayKind(gateway), source: 'gateway-names', status: '', card: null, test: false,
    tried: names.slice(0, -1).filter(n => n !== gateway).map(n => ({ gateway: n, kind: checkoutPayKind(n), attempts: 0, test: false })),
    namesKey: names.join('|'), readAt: now.toISOString(),
  };
}

function cardOf(t: any): { brand: string; last4: string } | null {
  const d = t?.payment_details || {};
  const brand = String(d.credit_card_company || '').trim();
  const last4 = (String(d.credit_card_number || '').match(/(\d{4})\D*$/) || [])[1] || '';
  return brand || last4 ? { brand, last4 } : null;
}

/**
 * From the order's transactions: the first payment transaction that did not fail is the method the customer
 * chose; failed ones before it are the attempts. Null when no payment transaction stood (use the name list).
 */
export function checkoutPaymentFromTransactions(transactions: any[], raw: any, now = new Date()): CheckoutPayment | null {
  const rows = (Array.isArray(transactions) ? transactions : [])
    .filter(t => PAYMENT_KINDS.has(String(t?.kind || '').toLowerCase()) && t?.gateway)
    .map((t, i) => ({ t, i, at: Date.parse(String(t.created_at || t.processed_at || '')) }))
    .sort((a, b) => (Number.isFinite(a.at) && Number.isFinite(b.at) && a.at !== b.at ? a.at - b.at : a.i - b.i))
    .map(r => r.t);
  const chosen = rows.find(t => !FAILED.has(String(t.status || '').toLowerCase()));
  if (!chosen) return null;
  const gateway = String(chosen.gateway).trim();
  const tried = new Map<string, CheckoutPaymentTry>();
  for (const t of rows) {
    if (t === chosen) break;
    const g = String(t.gateway).trim();
    if (g === gateway) continue;
    const row = tried.get(g) || { gateway: g, kind: checkoutPayKind(g), attempts: 0, test: false };
    row.attempts += 1; row.test = row.test || !!t.test;
    tried.set(g, row);
  }
  return {
    gateway, kind: checkoutPayKind(gateway), source: 'transactions', status: String(chosen.status || '').toLowerCase(),
    card: cardOf(chosen), test: !!chosen.test, tried: [...tried.values()],
    namesKey: gatewayNamesKey(raw), readAt: now.toISOString(),
  };
}

/** Same method, same certainty, same attempts — nothing worth writing. */
export function sameCheckoutPayment(a: CheckoutPayment | null | undefined, b: CheckoutPayment | null | undefined): boolean {
  const key = (p: any) => p ? JSON.stringify([p.gateway, p.source, p.status, p.card, p.test, p.tried, p.namesKey]) : '';
  return key(a) === key(b);
}
