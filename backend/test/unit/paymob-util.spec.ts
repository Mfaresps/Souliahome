/**
 * Paymob rules (src/paymob/paymob.util.ts) + the Paymob vault segment (src/vault/vault-segment.util.ts).
 * Fixtures are the real shapes read on Dec 3, 2026 (order #3354 · Paymob 587541800, test orders #3135/#3317).
 */
import {
  cairoDayOf, expectedPayout, feeLine, maskPaymobSource, nextPaymobCheck, paymobConfirmBlock, paymobFacts, paymobNetPaid,
  orderPaidOnlineAtCheckout, paymobReceiptId, refundNoticeText, refundState, shopifyPaymobPayments, verifyPaymobPayment,
} from '../../src/paymob/paymob.util';
import {
  VAULT_SEGMENT_FIELD, resolveVaultSegmentFromPaymentMethod, segmentAllowsNegative, vaultSegmentsTotal,
} from '../../src/vault/vault-segment.util';

export {};

const shopTx = (o: Record<string, any> = {}) => ({
  id: 8927750652205, kind: 'sale', status: 'success', gateway: 'Paymob', amount: '430.00', currency: 'EGP', test: false,
  processed_at: '2026-12-03T20:26:54+02:00', receipt: { payment_id: 'rI9ewSJqyHxRl4YMOdXQJ73Gg' }, ...o,
});

const paymobTx = (o: Record<string, any> = {}) => ({
  id: 587541800, pending: false, amount_cents: 43000, success: true, is_voided: false, is_refunded: false, error_occured: false,
  is_live: true, currency: 'EGP', fees: 16.91, accept_fees_cents_int: 1483, vat_cents_int: 208, refunded_amount_cents: 0,
  created_at: '2026-12-03T20:27:06.974156', paid_at: '2026-12-03T20:28:16.260785', value_date: '2026-12-06T00:00:00', is_settled: false,
  integration_id: 6061403, source_data: { type: 'wallet', sub_type: 'wallet', pan: '201008835575' }, other_endpoint_reference: '026474282923', card_holder_bank: '-',
  billing_data: { first_name: 'Mohamed', last_name: 'Fares', email: 'x@mail.com' },
  order: { id: 669465151, merchant_order_id: 'rI9ewSJqyHxRl4YMOdXQJ73Gg', currency: 'EGP', data: { store_url: 'tscxpn-ze.myshopify.com' } },
  ...o,
});

describe('Shopify transactions → Paymob payments', () => {
  it('counts only successful live sales; failed card attempts and other gateways are not payments (#3317)', () => {
    const s = shopifyPaymobPayments([
      shopTx({ gateway: 'Paymob - Native Checkout for Debit/Credit Cards', status: 'error', receipt: { payment_id: 'a' } }),
      shopTx({ gateway: 'Paymob - Native Checkout for Debit/Credit Cards', status: 'error', receipt: { payment_id: 'b' } }),
      shopTx({ gateway: 'Cash on Delivery (COD)', status: 'success', receipt: {} }),
    ]);
    expect(s.live).toHaveLength(0);
    expect(s.failedAttempts).toBe(2);
  });

  it('a test-mode success is never a live payment (#3135)', () => {
    const s = shopifyPaymobPayments([shopTx({ test: true })]);
    expect(s.live).toHaveLength(0);
    expect(s.tests).toHaveLength(1);
  });

  it('reads the link id from receipt.payment_id (#3354)', () => {
    const s = shopifyPaymobPayments([shopTx()]);
    expect(s.live).toEqual([expect.objectContaining({ paymentId: 'rI9ewSJqyHxRl4YMOdXQJ73Gg', amount: 430, test: false })]);
  });

  it('keeps a wallet payment still waiting for the customer as pending', () => {
    expect(shopifyPaymobPayments([shopTx({ status: 'pending' })]).pending).toHaveLength(1);
  });
});

describe('Paymob transaction facts', () => {
  it('fee = fee + VAT, masked wallet, Cairo paid time, payout date (#3354)', () => {
    const f = paymobFacts(paymobTx());
    expect(f).toEqual(expect.objectContaining({
      transactionId: '587541800', paymobOrderId: '669465151', merchantOrderId: 'rI9ewSJqyHxRl4YMOdXQJ73Gg', amount: 430,
      feeTotal: 16.91, feeBase: 14.83, feeVat: 2.08, refunded: 0, masked: '010•••••575', valueDate: '2026-12-06', isLive: true,
      otherReference: '026474282923', payerName: 'Mohamed Fares', integrationId: '6061403', cardBrand: '', issuerBank: '',
    }));
  });
  it('a void counts as a full refund', () => {
    expect(paymobFacts(paymobTx({ is_voided: true })).refunded).toBe(430);
  });
  it('card source is masked to the last four digits', () => {
    expect(maskPaymobSource('card', '2346')).toBe('•••• 2346');
  });
});

describe('verifyPaymobPayment', () => {
  const p = shopifyPaymobPayments([shopTx()]).live[0];
  it('accepts the real #3354 payment', () => expect(verifyPaymobPayment(p, paymobFacts(paymobTx()), 'tscxpn-ze')).toEqual({ ok: true }));
  it('the same store under another name is the same store (#3354: settings «soulia-2», Paymob «tscxpn-ze.myshopify.com»)', () => {
    expect(verifyPaymobPayment(p, paymobFacts(paymobTx()), ['soulia-2.myshopify.com', 'tscxpn-ze.myshopify.com', 'soulia.store'])).toEqual({ ok: true });
    expect(verifyPaymobPayment(p, paymobFacts(paymobTx()), ['soulia-2.myshopify.com']).code).toBe('other-store');
  });
  it('unknown store hosts (Shopify unreachable) skip the store check, never refuse a real payment', () => {
    expect(verifyPaymobPayment(p, paymobFacts(paymobTx()), [])).toEqual({ ok: true });
  });
  it.each([
    ['not found (retry)', null, 'not-found', true],
    ['still pending (retry)', paymobTx({ pending: true }), 'pending', true],
    ['not successful', paymobTx({ success: false }), 'not-success', false],
    ['test mode at Paymob', paymobTx({ is_live: false }), 'not-live', false],
    ['different amount', paymobTx({ amount_cents: 42000 }), 'amount-mismatch', false],
    ['different link id', paymobTx({ order: { id: 1, merchant_order_id: 'other', data: {} } }), 'link-mismatch', false],
    ['another store', paymobTx({ order: { id: 1, merchant_order_id: 'rI9ewSJqyHxRl4YMOdXQJ73Gg', data: { store_url: 'evil.myshopify.com' } } }), 'other-store', false],
    ['other currency', paymobTx({ currency: 'USD' }), 'currency', false],
  ])('%s', (_l, raw, code, retry) => {
    const v = verifyPaymobPayment(p, raw ? paymobFacts(raw) : null, 'tscxpn-ze');
    expect(v).toEqual(expect.objectContaining({ ok: false, code, retry }));
  });
});

describe('refund reconciliation', () => {
  it('matched / due at Paymob / unbooked', () => {
    expect(refundState(0, 0).state).toBe('none');
    expect(refundState(100, 100).state).toBe('matched');
    expect(refundState(0, 430)).toEqual({ state: 'due-at-paymob', diff: -430 });
    expect(refundState(100, 0)).toEqual({ state: 'unbooked', diff: 100 });
  });
  it('net paid never goes below zero', () => expect(paymobNetPaid({ amount: 430, refunded: 500 })).toBe(0));
});

describe('confirm guard', () => {
  const paidRaw = { payment_gateway_names: ['Paymob'], financial_status: 'paid' };
  it('blocks a paid Paymob order never checked', () => expect(paymobConfirmBlock({ rawData: paidRaw })?.code).toBe('PAYMOB_UNBOOKED'));
  it('blocks pending and review states', () => {
    expect(paymobConfirmBlock({ paymob: { status: 'pending' } })?.code).toBe('PAYMOB_UNBOOKED');
    expect(paymobConfirmBlock({ paymob: { status: 'review', message: 'x' } })?.code).toBe('PAYMOB_REVIEW');
  });
  it('allows booked, test, none and dismissed', () => {
    for (const status of ['booked', 'test', 'none', 'dismissed']) expect(paymobConfirmBlock({ rawData: paidRaw, paymob: { status } })).toBeNull();
  });
  it('a failed attempt then cash on delivery is not blocked (financial_status pending)', () => {
    expect(paymobConfirmBlock({ rawData: { payment_gateway_names: ['Paymob - Native Checkout', 'Cash on Delivery (COD)'], financial_status: 'pending' } })).toBeNull();
  });
  it('blocks while a partial Paymob refund is being written', () => {
    expect(paymobConfirmBlock({ paymob: { status: 'booked' }, depositReceipts: [{ paymobReductions: [{ state: 'booking' }] }] })?.code).toBe('PAYMOB_BUSY');
  });
});

describe('helpers', () => {
  it('Cairo day from Paymob local time and from an offset time', () => {
    expect(cairoDayOf('2026-12-03T23:50:00.1')).toBe('2026-12-03');
    expect(cairoDayOf('2026-12-03T22:30:00Z')).toBe('2026-12-04');
  });
  it('receipt id is deterministic and safe', () => expect(paymobReceiptId('587541800')).toBe('dr_pm_587541800'));
  it('fee line reads as one sentence', () => {
    expect(feeLine({ ref: '3354', amount: 430, feeBase: 14.83, feeVat: 2.08, feeTotal: 16.91, transactionId: '587541800' }))
      .toBe('#3354 — 430.00 ج — رسوم 14.83 + ضريبة 2.08 = 16.91 — عملية 587541800');
  });
  it('expected payout = paid − refunds − fees', () => {
    expect(expectedPayout([{ amount: 430, paymobRefunded: 0, feeTotal: 16.91 }, { amount: 1000, paymobRefunded: 100, feeTotal: 30.5 }])).toBe(1282.59);
  });
  it('refresh cadence: hourly for a week, 3-hourly to 60 days, daily to 180 days — settled payments included', () => {
    const now = new Date('2026-12-03T20:00:00Z');
    const step = (paidAt: string, done = false) => (Date.parse(nextPaymobCheck(paidAt, now, done)!) - now.getTime()) / 3_600_000;
    expect(step('2026-12-03T19:00:00')).toBe(1);
    expect(step('2026-11-28T10:00:00', true)).toBe(1);
    expect(step('2026-11-01T10:00:00', true)).toBe(3);
    expect(step('2026-09-01T10:00:00', true)).toBe(24);
    expect(nextPaymobCheck('2026-05-01T10:00:00', now, true)).toBeNull();
  });
  it('a new order is «paid online» only when Shopify says paid AND an online gateway took it (or a Paymob payment is booked)', () => {
    expect(orderPaidOnlineAtCheckout({ rawData: { financial_status: 'paid', payment_gateway_names: ['Paymob'] } })).toBe(true);
    // Any online gateway counts, not only Paymob (owner, Dec 12, 2026).
    expect(orderPaidOnlineAtCheckout({ rawData: { financial_status: 'paid', payment_gateway_names: ['shopify_payments'] } })).toBe(true);
    expect(orderPaidOnlineAtCheckout({ rawData: { financial_status: 'paid', payment_gateway_names: ['Valu'] } })).toBe(true);
    expect(orderPaidOnlineAtCheckout({ rawData: { financial_status: 'partially_paid', payment_gateway_names: ['Valu'] } })).toBe(false);
    // Offline methods never do, even when the order reads «paid» (a COD order after delivery, a draft marked paid).
    expect(orderPaidOnlineAtCheckout({ rawData: { financial_status: 'paid', payment_gateway_names: ['manual'] } })).toBe(false);
    expect(orderPaidOnlineAtCheckout({ rawData: { financial_status: 'paid', payment_gateway_names: ['InstaPay'] } })).toBe(false);
    expect(orderPaidOnlineAtCheckout({ rawData: { financial_status: 'pending', payment_gateway_names: ['Paymob - Native Checkout', 'Cash on Delivery (COD)'] } })).toBe(false);
    expect(orderPaidOnlineAtCheckout({ rawData: { financial_status: 'paid', payment_gateway_names: ['Cash on Delivery (COD)'] } })).toBe(false);
    expect(orderPaidOnlineAtCheckout({ depositReceipts: [{ source: 'paymob', status: 'معتمد', amount: 430 }] })).toBe(true);
    expect(orderPaidOnlineAtCheckout({})).toBe(false);
  });
  it('refund notice says what happened in the books', () => {
    expect(refundNoticeText({ ref: '3354', amount: 430, outcome: 'booked' })).toBe('استردّت Paymob 430.00 ج للعميل — الطلب #3354. سُجّل الاسترداد في الحسابات تلقائيًا.');
    expect(refundNoticeText({ ref: '3354', amount: 430, outcome: 'matched' })).toContain('مطابق لما سُجّل');
    expect(refundNoticeText({ ref: '3354', amount: 100, outcome: 'review', reason: 'الطلب ملغي' })).toBe('استردّت Paymob 100.00 ج للعميل — الطلب #3354، ولم يُسجَّل في الحسابات بعد: الطلب ملغي. راجعه من الخزنة ← Paymob.');
  });
});

describe('Paymob vault segment', () => {
  it('resolves «Paymob» to its own segment, never to cash', () => {
    expect(resolveVaultSegmentFromPaymentMethod('Paymob')).toBe('paymob');
    expect(resolveVaultSegmentFromPaymentMethod('paymob')).toBe('paymob');
    expect(resolveVaultSegmentFromPaymentMethod('كاش')).toBe('cash');
    expect(VAULT_SEGMENT_FIELD.paymob).toBe('vaultPaymob');
  });
  it('only the Paymob clearing segment may go below zero', () => {
    expect(segmentAllowsNegative('paymob')).toBe(true);
    for (const s of ['cash', 'vodafone', 'instapay', 'bank']) expect(segmentAllowsNegative(s)).toBe(false);
  });
  it('the vault total includes Paymob', () => {
    expect(vaultSegmentsTotal({ vaultCash: 100, vaultVodafone: 1, vaultInstapay: 2, vaultBank: 3, vaultPaymob: 413.09 })).toBeCloseTo(519.09);
  });
});
