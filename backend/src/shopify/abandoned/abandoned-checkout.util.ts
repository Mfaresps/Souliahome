/**
 * Shopify abandoned checkouts («السلات المتروكة») — pure rules, no I/O.
 *
 * A checkout is a customer who reached Shopify's checkout and typed their details but did not pay.
 * The ERP keeps its own record of each one (abandoned-checkouts.service.ts) so staff can follow it
 * up: send the recovery link, record what the customer said, or — when the customer agrees on the
 * phone — turn it into a real Shopify order (a completed draft order, payment pending = COD).
 *
 * ⚠ `state` and outcome `code`s are stored values. Never rename one; add a new code instead.
 */

export type AbandonedState = 'open' | 'converting' | 'recovered' | 'converted' | 'closed';

/** Outcomes recorded before the follow-up module carried the contact work (Dec 4, 2026, first version).
 *  Used once to write them into the new follow-up's trail. */
export const LEGACY_OUTCOME_LABELS: Record<string, string> = {
  'no-answer': 'لم يرد', 'call-later': 'طلب التواصل لاحقًا', 'link-sent': 'أُرسل رابط الاستكمال',
  'will-complete': 'سيكمل الطلب بنفسه', 'not-interested': 'غير مهتم', 'wrong-number': 'رقم خاطئ',
  'duplicate': 'مكرر — له طلب بالفعل', 'other': 'أخرى', 'reopened': 'أُعيد فتحها', 'converted': 'حُوّلت إلى طلب',
};

/** How long a «converting» claim may sit before another click may retake it (a crashed request). */
export const CONVERT_STALE_MS = 5 * 60_000;
/** A Shopify draft total this far from the checkout total needs the employee's acknowledgement. */
export const CONVERT_TOTAL_TOLERANCE = 1;

export function money(value: unknown): number {
  if (value === null || value === undefined || value === '') return 0;
  const n = parseFloat(String(value).replace(/,/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : value === null || value === undefined ? '' : String(value).trim();
}

function nameOf(contact: any): string {
  if (!contact) return '';
  const parts = [contact.first_name, contact.last_name].map(str).filter(Boolean);
  return parts.join(' ') || str(contact.name);
}

/** Customer name / phone / email from the checkout, in Shopify's own order of preference. */
export function checkoutContact(raw: any): { name: string; phone: string; email: string } {
  const name = nameOf(raw?.customer) || nameOf(raw?.shipping_address) || nameOf(raw?.billing_address);
  const phone = [raw?.phone, raw?.sms_marketing_phone, raw?.customer?.phone, raw?.shipping_address?.phone, raw?.billing_address?.phone]
    .map(str).find(Boolean) || '';
  const email = [raw?.email, raw?.customer?.email].map(str).find(Boolean) || '';
  return { name, phone: localPhone(phone), email };
}

/**
 * An Egyptian mobile written one short way — 01XXXXXXXXX — whatever the customer typed (+20…, 0020…,
 * 1XXXXXXXXX, Arabic digits). Anything else (a foreign number) is kept as typed.
 */
export function localPhone(phone: unknown): string {
  const raw = str(phone);
  let d = raw.replace(/[٠-٩]/g, c => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c))).replace(/[۰-۹]/g, c => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(c))).replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 12 && d.startsWith('20')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^1[0125]\d{8}$/.test(d) ? '0' + d : raw;
}

/** The short number staff use for a checkout: C + our own sequence (Shopify's is 14 digits). */
export function cartRef(doc: { cartNo?: unknown; name?: unknown; _id?: unknown }): string {
  const n = Number(doc?.cartNo);
  return Number.isFinite(n) && n > 0 ? `C${n}` : 'C' + str(doc?.name || doc?._id).replace(/^#+/, '');
}

/** The last 10 digits — how the system matches the same customer across orders (Arabic digits read too). */
export function phoneKey(phone: unknown): string {
  const latin = str(phone).replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
  const digits = latin.replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : '';
}

/**
 * Listed only once the customer typed a way to be reached and has not paid. A checkout with no
 * phone and no email is a visitor who opened the checkout page — nobody can follow it up.
 */
export function isFollowable(raw: any): boolean {
  if (!raw || raw.completed_at) return false;
  const c = checkoutContact(raw);
  return !!(c.phone || c.email);
}

export interface AbandonedLine {
  title: string; variantTitle: string; sku: string; qty: number; price: number; lineTotal: number;
  variantId: string; productId: string; imageUrl?: string; localProductId?: string;
}

export function checkoutLines(raw: any): AbandonedLine[] {
  return (Array.isArray(raw?.line_items) ? raw.line_items : [])
    .map((li: any) => {
      const qty = Math.max(0, Math.floor(Number(li?.quantity) || 0));
      const price = money(li?.price ?? li?.variant_price);
      return {
        title: str(li?.title) || str(li?.presentment_title) || 'منتج',
        variantTitle: str(li?.variant_title) || str(li?.presentment_variant_title),
        sku: str(li?.sku),
        qty,
        price,
        lineTotal: money(li?.line_price) || Math.round(price * qty * 100) / 100,
        variantId: li?.variant_id != null ? String(li.variant_id) : '',
        productId: li?.product_id != null ? String(li.product_id) : '',
      };
    })
    .filter((l: AbandonedLine) => l.qty > 0);
}

export function checkoutMoney(raw: any) {
  const lines = checkoutLines(raw);
  const itemsTotal = money(raw?.total_line_items_price) || Math.round(lines.reduce((s, l) => s + l.lineTotal, 0) * 100) / 100;
  const shipping = money(raw?.shipping_lines?.[0]?.price);
  const discounts = money(raw?.total_discounts);
  const total = money(raw?.total_price) || Math.max(0, Math.round((itemsTotal + shipping - discounts) * 100) / 100);
  return {
    itemsTotal, shipping, discounts, total,
    currency: str(raw?.presentment_currency) || str(raw?.currency) || 'EGP',
    discountCodes: (Array.isArray(raw?.discount_codes) ? raw.discount_codes : []).map((d: any) => str(d?.code)).filter(Boolean),
    shippingTitle: str(raw?.shipping_lines?.[0]?.title),
  };
}

export function checkoutAddress(raw: any) {
  const a = raw?.shipping_address || raw?.billing_address || null;
  if (!a) return { line: '', city: '', province: '' };
  return {
    line: [a.address1, a.address2].map(str).filter(Boolean).join('، '),
    city: str(a.city),
    province: str(a.province),
  };
}

/** One record id per checkout: Shopify's numeric id when present, else its token. */
export function checkoutKey(raw: any): string {
  if (raw?.id !== null && raw?.id !== undefined && str(raw.id)) return 'ac_' + str(raw.id);
  const token = str(raw?.token);
  return token ? 'ac_t_' + token : '';
}

/** Whether a Shopify order came from this checkout (Shopify copies the checkout's id and token onto it). */
export function orderMatchesCheckout(order: any, doc: { shopifyCheckoutId?: string; token?: string; orderShopifyId?: string }): boolean {
  if (!order) return false;
  if (doc.orderShopifyId && str(order.id) === doc.orderShopifyId) return true;
  if (doc.shopifyCheckoutId && str(order.checkout_id) === doc.shopifyCheckoutId) return true;
  if (doc.token && (str(order.checkout_token) === doc.token)) return true;
  return false;
}

function cleanAddress(a: any) {
  if (!a) return undefined;
  const keep = ['first_name', 'last_name', 'company', 'address1', 'address2', 'city', 'province', 'province_code', 'country', 'country_code', 'zip', 'phone'];
  const out: Record<string, string> = {};
  for (const k of keep) if (str(a[k])) out[k] = str(a[k]);
  return Object.keys(out).length ? out : undefined;
}

/**
 * The Shopify draft order that recreates the checkout. Variant lines use Shopify's own variant
 * (stock, product link); a line whose variant no longer exists is kept as a custom line at the
 * checkout price. The checkout's discount is one fixed amount, its shipping one custom line, so
 * the draft total equals the checkout total unless a variant's price changed since — which the
 * service checks before completing.
 */
export function draftOrderPayload(raw: any, meta: { by: string; ref: string }) {
  const lines = checkoutLines(raw);
  const m = checkoutMoney(raw);
  const contact = checkoutContact(raw);
  const shipping = cleanAddress(raw?.shipping_address);
  const billing = cleanAddress(raw?.billing_address) || shipping;
  const customerId = raw?.customer?.id != null ? Number(raw.customer.id) : null;
  const draft: any = {
    line_items: lines.map(l => (l.variantId
      ? { variant_id: Number(l.variantId), quantity: l.qty }
      : { title: l.variantTitle ? `${l.title} — ${l.variantTitle}` : l.title, price: l.price.toFixed(2), quantity: l.qty, requires_shipping: true })),
    note: `استعادة سلة متروكة ${meta.ref} — بواسطة ${meta.by}`,
    tags: 'soulia-abandoned-recovery',
    note_attributes: [{ name: 'abandoned_checkout', value: meta.ref }],
    use_customer_default_address: false,
  };
  if (customerId && Number.isFinite(customerId)) draft.customer = { id: customerId };
  if (contact.email) draft.email = contact.email;
  if (shipping) draft.shipping_address = shipping;
  if (billing) draft.billing_address = billing;
  if (m.shipping > 0 || m.shippingTitle) draft.shipping_line = { title: m.shippingTitle || 'Shipping', price: m.shipping.toFixed(2), custom: true };
  if (m.discounts > 0) {
    draft.applied_discount = {
      title: m.discountCodes[0] || 'Checkout discount',
      description: m.discountCodes.join(', ') || 'Checkout discount',
      value_type: 'fixed_amount',
      value: m.discounts.toFixed(2),
      amount: m.discounts.toFixed(2),
    };
  }
  return { draft_order: draft };
}

/** Same Cairo calendar day — «له طلب اليوم». */
export function cairoDay(iso: unknown): string {
  const t = Date.parse(str(iso));
  if (!Number.isFinite(t)) return '';
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date(t));
}
