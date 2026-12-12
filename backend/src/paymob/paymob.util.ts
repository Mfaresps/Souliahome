/**
 * Paymob online payments — the pure rules (no I/O). Every decision the Paymob service takes is made
 * here so it can be tested without Shopify, Paymob or Mongo.
 *
 * How a payment is linked (verified on a live order, #3354, Dec 3, 2026):
 *   Shopify order → its payment transaction (gateway «Paymob», status success, test false)
 *     → `receipt.payment_id`  (e.g. rI9ewSJqyHxRl4YMOdXQJ73Gg)
 *   Paymob order  → `merchant_order_id` = the same value → Paymob transaction 587541800.
 * Shopify never stores the Paymob transaction id itself (`authorization` is null).
 *
 * ⚠ Neither `payment_gateway_names` nor `financial_status` proves a payment:
 *   - gateway names list every method the customer TRIED (a failed Paymob attempt, then Instapay);
 *   - `paid` also appears on cash-on-delivery orders once the courier app marks them paid.
 *   Only a successful, non-test Shopify transaction confirmed by Paymob counts.
 */

export const PAYMOB_TOLERANCE = 0.01;
export const round2 = (n: number) => Math.round((Number(n) || 0) * 100 + Number.EPSILON) / 100;
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);

export const isPaymobGateway = (gateway: unknown): boolean => /paymob/i.test(String(gateway || ''));

/** One Paymob payment as Shopify recorded it. */
export interface ShopifyPaymobPayment {
  paymentId: string;
  shopifyTxId: string;
  amount: number;
  currency: string;
  at: string;
  gateway: string;
  test: boolean;
  status: string;
  kind: string;
}

export interface ShopifyPaymobSummary {
  /** Successful, live payments — the only ones that can become a deposit. */
  live: ShopifyPaymobPayment[];
  /** Successful payments in Paymob's test mode — never money. */
  tests: ShopifyPaymobPayment[];
  /** Still waiting for the customer / the gateway (wallet confirmation). */
  pending: ShopifyPaymobPayment[];
  /** Failed / declined attempts — not a payment. */
  failedAttempts: number;
  /** Refunds Shopify recorded through the Paymob gateway (information only — Paymob is the truth). */
  refunds: ShopifyPaymobPayment[];
}

/** Classifies an order's Shopify transactions. */
export function shopifyPaymobPayments(transactions: any[]): ShopifyPaymobSummary {
  const out: ShopifyPaymobSummary = { live: [], tests: [], pending: [], failedAttempts: 0, refunds: [] };
  for (const t of Array.isArray(transactions) ? transactions : []) {
    if (!t || !isPaymobGateway(t.gateway)) continue;
    const kind = String(t.kind || '').toLowerCase();
    const status = String(t.status || '').toLowerCase();
    const p: ShopifyPaymobPayment = {
      paymentId: String(t.receipt?.payment_id || t.payment_id || '').trim(),
      shopifyTxId: String(t.id || ''),
      amount: round2(num(t.amount)),
      currency: String(t.currency || 'EGP').toUpperCase(),
      at: String(t.processed_at || t.created_at || ''),
      gateway: String(t.gateway || ''),
      test: t.test === true,
      status,
      kind,
    };
    if (kind === 'refund' || kind === 'void') { if (status === 'success') out.refunds.push(p); continue; }
    if (!['sale', 'capture', 'authorization'].includes(kind)) continue;
    if (status === 'success') (p.test ? out.tests : out.live).push(p);
    else if (status === 'pending') out.pending.push(p);
    else out.failedAttempts++;
  }
  // An authorization later captured appears twice — keep one per payment id.
  const seen = new Set<string>();
  out.live = out.live.filter((p) => (p.paymentId ? !seen.has(p.paymentId) && !!seen.add(p.paymentId) : true));
  return out;
}

/** What Paymob says about one transaction (from the transaction inquiry). */
export interface PaymobFacts {
  transactionId: string;
  paymobOrderId: string;
  merchantOrderId: string;
  amount: number;
  currency: string;
  success: boolean;
  pending: boolean;
  isLive: boolean;
  isVoided: boolean;
  isRefunded: boolean;
  errorOccured: boolean;
  /** Total Paymob kept back: fee + VAT on the fee. */
  feeTotal: number;
  feeBase: number;
  feeVat: number;
  /** Money Paymob has returned to the customer for this payment (void = all of it). */
  refunded: number;
  sourceType: string;
  sourceSubType: string;
  /** Card «•••• 1234» or wallet «010•••••575». Never the full number. */
  masked: string;
  /** Paymob's own local time (Cairo), no offset. */
  paidAt: string;
  valueDate: string;
  isSettled: boolean;
  storeUrl: string;
  integrationId: string;
  /** «Other References» in the Paymob dashboard — the wallet / bank reference of the payment. */
  otherReference: string;
  /** Card brand (Mastercard / Visa…) for a card payment; '' for a wallet. */
  cardBrand: string;
  /** The card's issuing bank when Paymob knows it. */
  issuerBank: string;
  /** Name the customer gave at Paymob's checkout (billing data). */
  payerName: string;
}

export function maskPaymobSource(type: string, pan: unknown): string {
  const digits = String(pan || '').replace(/\D/g, '');
  if (!digits) return '';
  if (/wallet/i.test(type)) {
    const local = digits.startsWith('20') && digits.length === 12 ? '0' + digits.slice(2) : digits;
    return local.length >= 7 ? `${local.slice(0, 3)}•••••${local.slice(-3)}` : '•••' + local.slice(-3);
  }
  return '•••• ' + digits.slice(-4);
}

/** Paymob writes «-» or «NA» for an empty field. */
const clean = (v: unknown): string => { const s = String(v ?? '').trim(); return /^(-|na|n\/a|null|undefined)$/i.test(s) ? '' : s; };

export function paymobFacts(tx: any): PaymobFacts {
  const amount = round2(num(tx?.amount_cents ?? tx?.amount_cents_int) / 100);
  const feeBase = round2(num(tx?.accept_fees_cents_int) / 100);
  const feeVat = round2(num(tx?.vat_cents_int) / 100);
  const fees = Number.isFinite(Number(tx?.fees)) && tx?.fees !== null ? round2(num(tx.fees)) : round2(feeBase + feeVat);
  const isVoided = tx?.is_voided === true;
  const refunded = isVoided ? amount : round2(num(tx?.refunded_amount_cents ?? tx?.refunded_amount_cents_int) / 100);
  const sourceType = String(tx?.source_data?.type || '');
  return {
    transactionId: String(tx?.id ?? ''),
    paymobOrderId: String(tx?.order?.id ?? tx?.order ?? ''),
    merchantOrderId: String(tx?.order?.merchant_order_id ?? tx?.merchant_order_id ?? ''),
    amount,
    currency: String(tx?.currency || tx?.order?.currency || '').toUpperCase(),
    success: tx?.success === true,
    pending: tx?.pending === true,
    isLive: tx?.is_live === true,
    isVoided,
    isRefunded: tx?.is_refunded === true || refunded > 0,
    errorOccured: tx?.error_occured === true,
    feeTotal: fees,
    feeBase,
    feeVat,
    refunded,
    sourceType,
    sourceSubType: String(tx?.source_data?.sub_type || ''),
    masked: maskPaymobSource(sourceType, tx?.source_data?.pan || tx?.source_data?.phone_number),
    paidAt: String(tx?.paid_at || tx?.created_at || ''),
    valueDate: String(tx?.value_date || '').slice(0, 10),
    isSettled: tx?.is_settled === true,
    storeUrl: String(tx?.order?.data?.store_url || ''),
    integrationId: String(tx?.integration_id ?? ''),
    otherReference: clean(tx?.other_endpoint_reference),
    cardBrand: /card/i.test(sourceType) ? clean(tx?.source_data?.sub_type) : '',
    issuerBank: clean(tx?.card_holder_bank),
    payerName: clean([tx?.billing_data?.first_name, tx?.billing_data?.last_name].filter((x) => clean(x)).join(' ')),
  };
}

export type PaymobVerifyCode =
  | 'not-found' | 'pending' | 'not-success' | 'error' | 'not-live' | 'currency'
  | 'amount-mismatch' | 'link-mismatch' | 'other-store';

/** One flat shape (ts-jest does not narrow `ok` unions the way the build does). */
export interface PaymobVerdict { ok: boolean; code?: PaymobVerifyCode; retry?: boolean; message?: string }

/**
 * Is this Shopify payment real money that Paymob holds for THIS store? `retry` = the answer may change
 * by itself (Paymob still processing / not visible yet), so the sweep asks again before flagging it.
 */
export function verifyPaymobPayment(shop: ShopifyPaymobPayment, f: PaymobFacts | null, storeHosts: string[] | string = []): PaymobVerdict {
  // ⚠ A store has several hosts (configured handle «soulia-2», permanent «tscxpn-ze.myshopify.com», public
  //   «soulia.store»); Paymob records the permanent one. Empty list = unknown → the check is skipped.
  const hosts = (Array.isArray(storeHosts) ? storeHosts : storeHosts ? [`${storeHosts}.myshopify.com`] : [])
    .map((h) => String(h || '').toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')).filter(Boolean);
  if (!f) return { ok: false, code: 'not-found', retry: true, message: 'لم تُعثر Paymob على هذه الدفعة بعد' };
  if (f.merchantOrderId && shop.paymentId && f.merchantOrderId !== shop.paymentId) {
    return { ok: false, code: 'link-mismatch', retry: false, message: 'رقم الربط في Paymob لا يطابق دفعة Shopify' };
  }
  const paidHost = f.storeUrl.toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (hosts.length && paidHost && !hosts.includes(paidHost)) {
    return { ok: false, code: 'other-store', retry: false, message: 'الدفعة تخص متجرًا آخر في Paymob' };
  }
  if (f.pending) return { ok: false, code: 'pending', retry: true, message: 'الدفعة ما زالت قيد المعالجة في Paymob' };
  if (f.errorOccured) return { ok: false, code: 'error', retry: false, message: 'Paymob سجّلت خطأ في هذه العملية' };
  if (!f.success) return { ok: false, code: 'not-success', retry: false, message: 'Paymob لا تؤكد نجاح هذه الدفعة' };
  if (!f.isLive) return { ok: false, code: 'not-live', retry: false, message: 'الدفعة تجريبية في Paymob (ليست حقيقية)' };
  if (f.currency && f.currency !== 'EGP') return { ok: false, code: 'currency', retry: false, message: `عملة الدفعة ${f.currency} وليست الجنيه المصري` };
  if (Math.abs(f.amount - shop.amount) > PAYMOB_TOLERANCE) {
    return { ok: false, code: 'amount-mismatch', retry: false, message: `المبلغ في Paymob (${f.amount}) يختلف عن Shopify (${shop.amount})` };
  }
  return { ok: true };
}

/** The money a payment still leaves with us: paid − refunded by Paymob. */
export const paymobNetPaid = (f: Pick<PaymobFacts, 'amount' | 'refunded'>): number => round2(Math.max(0, f.amount - f.refunded));

/**
 * Paymob writes its own local (Cairo) time without an offset. A value with an offset is converted.
 * → 'YYYY-MM-DD' Cairo day, used to group a day's fees into one expense.
 */
export function cairoDayOf(at: string): string {
  const s = String(at || '');
  if (!s) return '';
  if (!/[zZ]|[+-]\d\d:?\d\d$/.test(s)) return s.slice(0, 10);
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s.slice(0, 10);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

/**
 * Refund reconciliation for one payment.
 *   paymob   = what Paymob has actually returned to the customer.
 *   system   = what our books show as refunded (cancellation, overpayment refund, partial refund).
 * matched     — equal.
 * due-at-paymob — we booked a refund the customer has not received yet: someone must refund it in
 *                 the Paymob dashboard (the vault already shows the money as gone).
 * unbooked    — Paymob returned money our books do not show yet.
 */
export type RefundState = 'none' | 'matched' | 'due-at-paymob' | 'unbooked';
export function refundState(paymob: number, system: number): { state: RefundState; diff: number } {
  const diff = round2(paymob - system);
  if (paymob <= PAYMOB_TOLERANCE && system <= PAYMOB_TOLERANCE) return { state: 'none', diff: 0 };
  if (Math.abs(diff) <= PAYMOB_TOLERANCE) return { state: 'matched', diff: 0 };
  return { state: diff > 0 ? 'unbooked' : 'due-at-paymob', diff };
}

/** The order-level Paymob state kept on the Shopify order (`order.paymob`). */
export type OrderPaymobStatus = 'none' | 'test' | 'pending' | 'review' | 'booked' | 'dismissed';

/**
 * Should confirming this pending order be refused? A Paymob payment that is not booked yet would
 * leave the deposit at 0, so Bosta would collect the full amount from a customer who already paid.
 * Booked payments are ordinary approved receipts (approveOrder already counts them).
 */
export function paymobConfirmBlock(order: any): { code: string; message: string } | null {
  // A partial Paymob refund being written: the receipt still shows the old amount for a moment.
  if ((order?.depositReceipts || []).some((r: any) => (r?.paymobReductions || []).some((x: any) => x?.state === 'booking'))) {
    return { code: 'PAYMOB_BUSY', message: 'يجري تسجيل استرداد Paymob على هذا الطلب الآن — أعد المحاولة بعد لحظات' };
  }
  const st: OrderPaymobStatus | '' = order?.paymob?.status || '';
  if (st === 'booked' || st === 'test' || st === 'none' || st === 'dismissed') return null;
  if (st === 'review') {
    return { code: 'PAYMOB_REVIEW', message: `دفعة Paymob على هذا الطلب تحتاج مراجعة: ${order.paymob.message || 'راجع تفاصيلها'} — لا يمكن التأكيد قبل حلّها` };
  }
  if (st === 'pending') {
    return { code: 'PAYMOB_UNBOOKED', message: 'هذا الطلب مدفوع عبر Paymob ولم تُسجَّل دفعته بعد — اضغط «مزامنة Paymob» أو انتظر دقائق' };
  }
  // Never checked yet: decide from Shopify's own fields. Only a paid / authorized order whose
  // gateway list names Paymob can hold a Paymob payment (a failed attempt leaves it «pending»).
  const raw = order?.rawData || {};
  const names: string[] = Array.isArray(raw.payment_gateway_names) ? raw.payment_gateway_names : [];
  const fs = String(raw.financial_status || order?.financialStatus || '').toLowerCase();
  if (names.some(isPaymobGateway) && ['paid', 'partially_paid', 'authorized', 'partially_refunded'].includes(fs)) {
    return { code: 'PAYMOB_UNBOOKED', message: 'هذا الطلب مدفوع عبر Paymob ولم تُسجَّل دفعته بعد — اضغط «مزامنة Paymob» أو انتظر دقائق' };
  }
  return null;
}

/** Does this Shopify order mention Paymob at all (worth asking Shopify for its transactions)? */
export function orderMentionsPaymob(rawOrder: any): boolean {
  const names: string[] = Array.isArray(rawOrder?.payment_gateway_names) ? rawOrder.payment_gateway_names : [];
  return names.some(isPaymobGateway) || isPaymobGateway(rawOrder?.gateway);
}

/** The deterministic receipt id of a Paymob deposit — one Paymob transaction = one receipt, ever. */
export const paymobReceiptId = (paymobTxId: string) => `dr_pm_${String(paymobTxId).replace(/[^0-9A-Za-z]/g, '')}`;

/** Next time a booked payment is asked again (refunds, settlement). Stops when nothing can change. */
export function nextPaymobCheck(paidAt: string, now: Date, done: boolean): string | null {
  const paid = Date.parse(String(paidAt || '').replace(' ', 'T'));
  const ageH = Number.isFinite(paid) ? (now.getTime() - paid) / 3_600_000 : 0;
  // A refund made in the Paymob dashboard must reach the system (owner, Dec 3, 2026): hourly for the first week,
  // every 3 h to 60 days, daily to 180 days. A settled payment is still asked — refunds come after settlement.
  void done;
  if (ageH > 24 * 180) return null;
  const stepH = ageH < 24 * 7 ? 1 : ageH < 24 * 60 ? 3 : 24;
  return new Date(now.getTime() + stepH * 3_600_000).toISOString();
}

/** Gateways that are never an online payment: cash on delivery, InstaPay / bank transfer, a manual «mark as paid». */
const OFFLINE_GATEWAY = /cash\s*on\s*delivery|\bcod\b|الدفع عند الاستلام|الدفع عند التسليم|insta\s*pay|انستا\s*باي|إنستا\s*باي|bank\s*(deposit|transfer)|تحويل بنكي|^manual$/i;

/**
 * A new order paid online at checkout (owner, Dec 12, 2026: any online gateway, not only Paymob): Shopify says it
 * is paid in full AND at least one gateway on it is an online one, or a Paymob payment is already booked on
 * it. Only for the new-order notices («الدفع: مدفوع أونلاين», push title «Paid online») — booking itself is verified
 * with Paymob. ⚠ `financial_status:'paid'` alone is not enough (COD orders become «paid» after delivery, a draft can
 * be marked paid by hand), and the gateway list alone is not either (it lists every method TRIED, failed card
 * attempts included).
 */
export function orderPaidOnlineAtCheckout(order: any): boolean {
  if ((order?.depositReceipts || []).some((r: any) => r?.source === 'paymob' && r.status === 'معتمد')) return true;
  const raw = order?.rawData || {};
  // Paid in full only — the badge's tooltip says «nothing to collect».
  if (String(raw.financial_status || '').toLowerCase() !== 'paid') return false;
  return (raw.payment_gateway_names || []).some((g: unknown) => {
    const name = String(g || '').trim();
    return !!name && !OFFLINE_GATEWAY.test(name);
  });
}

/**
 * The admins' notice when Paymob reports a refund (owner, Dec 3, 2026: a refund made in the Paymob dashboard
 * must show in the system). `amount` = the newly refunded part; `outcome`:
 *   booked  — the system booked it now (receipt refunded / lowered, or an overpayment refund)
 *   matched — our books already had it (cancelled here first); Paymob has now carried it out
 *   review  — not booked: a person must decide (`reason`).
 */
export function refundNoticeText(n: { ref?: string; amount: number; outcome: 'booked' | 'matched' | 'review'; reason?: string }): string {
  const head = `استردّت Paymob ${round2(n.amount).toFixed(2)} ج للعميل — ${n.ref ? 'الطلب #' + n.ref : 'دفعة بدون طلب'}`;
  if (n.outcome === 'matched') return `${head}. الاسترداد مطابق لما سُجّل في الحسابات.`;
  if (n.outcome === 'booked') return `${head}. سُجّل الاسترداد في الحسابات تلقائيًا.`;
  return `${head}، ولم يُسجَّل في الحسابات بعد${n.reason ? ': ' + n.reason : ''}. راجعه من الخزنة ← Paymob.`;
}

/** One fee line under a day's fee expense: «#3354 — 430.00 ج — رسوم 14.83 + ضريبة 2.08 = 16.91». */
export function feeLine(p: { ref?: string; amount: number; feeBase: number; feeVat: number; feeTotal: number; transactionId: string }): string {
  const parts = p.feeBase || p.feeVat ? `رسوم ${p.feeBase.toFixed(2)} + ضريبة ${p.feeVat.toFixed(2)} = ${p.feeTotal.toFixed(2)}` : `رسوم ${p.feeTotal.toFixed(2)}`;
  return `${p.ref ? '#' + p.ref : 'بدون طلب'} — ${p.amount.toFixed(2)} ج — ${parts} — عملية ${p.transactionId}`;
}

const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
export function arDayLabel(day: string): string {
  const [y, m, d] = String(day).split('-').map(Number);
  return y && m && d ? `${d} ${AR_MONTHS[m - 1]} ${y}` : day;
}

/** Expected payout for a set of payments: what Paymob keeps for us after fees and refunds. */
export function expectedPayout(payments: Array<{ amount: number; paymobRefunded: number; feeTotal: number }>): number {
  return round2(payments.reduce((s, p) => s + num(p.amount) - num(p.paymobRefunded) - num(p.feeTotal), 0));
}
