/**
 * «السماح بفتح الشحنة» (Dec 13, 2026) — the customer may open the parcel before accepting it.
 *
 * Bosta: `allowToOpenPackage: true` on POST /deliveries, and then `deliveryImages` with an
 * ALLOW_TO_OPEN_THE_PACKAGE entry holding 1–10 public photo URLs is REQUIRED (error 2150 without).
 * Bosta charges 7 EGP + 14% VAT = 7.98 for it, inside `wallet.cashCycle.bosta_fees`
 * (`opening_package_fees`), so the automatic settlement already deducts it.
 *
 * Owner's rules:
 *  - the customer pays a fixed fee (settings `openPackageFee`, default 10) — its own invoice line,
 *    inside `total` and `remaining`, so Bosta collects it with the COD (same as «رسوم إعادة التوصيل»);
 *  - an order already fully paid (nothing left to collect) is still opened, but WE bear the fee:
 *    nothing is added to the invoice («absorbed»);
 *  - the product photos are sent automatically (line snapshot, else the product's photo);
 *  - admins and the manager role may allow it; other staff only through `pickup-orders-bosta-open`.
 */

export const OPEN_PACKAGE_PERM = 'pickup-orders-bosta-open';
export const OPEN_PACKAGE_DEFAULT_FEE = 10;
/** What Bosta takes (7 + 14% VAT) — display only; the settlement reads the real figure. */
export const OPEN_PACKAGE_BOSTA_COST = 7.98;
export const OPEN_PACKAGE_MAX_IMAGES = 10;

const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

export function canAllowOpenPackage(user: { role?: string; perms?: string[] } | undefined): boolean {
  if (user?.role === 'admin') return true;
  return (user?.perms || []).includes(OPEN_PACKAGE_PERM);
}

export interface OpenPackagePlan {
  allowed: boolean;
  /** What the customer pays for opening on this order (0 when absorbed or not allowed). */
  fee: number;
  /** Opened, but the order was fully paid — Soulia bears Bosta's fee. */
  absorbed: boolean;
  /** remaining WITHOUT any opening fee charged before (a resend must not charge twice). */
  baseRemaining: number;
  /** What Bosta collects. */
  cod: number;
  /** total − old fee + new fee. */
  total: number;
}

/**
 * The money of one send. `tx.openPackageFee` is what an earlier send already put on the invoice:
 * it is taken out first, so a resend (after a deletion) never charges twice and a resend WITHOUT
 * opening gives it back.
 */
export function planOpenPackage(tx: { total?: number; remaining?: number; openPackageFee?: number },
  allow: boolean, configuredFee: number): OpenPackagePlan {
  const previous = Math.max(0, Number(tx?.openPackageFee) || 0);
  const baseRemaining = r2(Math.max(0, (Number(tx?.remaining) || 0) - previous));
  const baseTotal = r2(Math.max(0, (Number(tx?.total) || 0) - previous));
  const unit = Math.max(0, r2(Number.isFinite(Number(configuredFee)) ? Number(configuredFee) : OPEN_PACKAGE_DEFAULT_FEE));
  const absorbed = allow && baseRemaining <= 0;
  const fee = allow && !absorbed ? unit : 0;
  return { allowed: !!allow, fee, absorbed, baseRemaining, cod: r2(baseRemaining + fee), total: r2(baseTotal + fee) };
}

/** Public http(s) photo URLs for the parcel: each line's own snapshot, else its product's photo. */
export function openPackageImages(items: any[], productImage: (item: any) => string): string[] {
  const out: string[] = [];
  const ok = (u: unknown) => typeof u === 'string' && /^https?:\/\/[^\s]+$/i.test(u.trim());
  for (const it of items || []) {
    const own = String(it?.imageUrl || '').trim();
    const url = ok(own) ? own : String(productImage(it) || '').trim();
    if (ok(url) && !out.includes(url)) out.push(url);
    if (out.length >= OPEN_PACKAGE_MAX_IMAGES) break;
  }
  return out;
}

/** Bosta refused a photo link (2151 invalid url · 2152 mixed sources) rather than the shipment itself. */
export function isBostaImageRefusal(error: any): boolean {
  if ([2151, 2152].includes(Number(error?.bostaErrorCode))) return true;
  const text = `${error?.message || ''} ${typeof error?.details === 'string' ? error.details : JSON.stringify(error?.details || '')}`;
  return /delivery ?image|image url|deliveryImages/i.test(text);
}

/** «رسوم فتح الشحنة» on a sale — its own invoice line, inside total and remaining. */
export function openPackageFeeOf(tx: { openPackageFee?: number } | null | undefined): number {
  return Math.max(0, Number(tx?.openPackageFee) || 0);
}
