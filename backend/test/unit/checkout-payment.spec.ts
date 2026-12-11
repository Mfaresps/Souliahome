import {
  checkoutPayKind, checkoutPaymentFromNames, checkoutPaymentFromTransactions,
  checkoutPaymentNeedsTransactions, sameCheckoutPayment,
} from '../../src/shopify/checkout-payment.util';

const PAYMOB = 'Paymob - Native Checkout for Debit/Credit Cards';
const COD = 'Cash on Delivery (COD)';
const INSTA = 'Pay INSTAPAY → Get 50% OFF Free Shipping';
const tx = (created_at: string, status: string, gateway: string, extra: any = {}) => ({ kind: 'sale', created_at, status, gateway, ...extra });
const card = (brand: string, last4: string) => ({ payment_details: { credit_card_company: brand, credit_card_number: `•••• •••• •••• ${last4}` } });

describe('checkout payment — the method the customer chose at Shopify checkout', () => {
  it('names the method from Shopify\'s own gateway text', () => {
    expect(checkoutPayKind(COD)).toBe('cod');
    expect(checkoutPayKind(INSTA)).toBe('instapay');
    expect(checkoutPayKind('VodafoneCach')).toBe('wallet');
    expect(checkoutPayKind(PAYMOB)).toBe('card');
    expect(checkoutPayKind('manual')).toBe('manual');
    expect(checkoutPayKind('Something else')).toBe('other');
  });

  it('#3345 (live): two failed card attempts, then COD — COD is the choice, the card is an attempt', () => {
    const raw = { payment_gateway_names: [PAYMOB, COD] };
    const cp = checkoutPaymentFromTransactions([
      tx('2026-12-02T15:48:22+02:00', 'error', PAYMOB, { test: true, ...card('Mastercard', '4357') }),
      tx('2026-12-02T15:48:53+02:00', 'error', PAYMOB, { test: true, ...card('Mastercard', '4357') }),
      tx('2026-12-02T15:49:08+02:00', 'pending', COD),
      tx('2026-12-02T16:05:25+02:00', 'success', COD),
    ], raw)!;
    expect(cp).toMatchObject({ gateway: COD, kind: 'cod', source: 'transactions', status: 'pending', card: null });
    expect(cp.tried).toEqual([{ gateway: PAYMOB, kind: 'card', attempts: 2, test: true }]);
  });

  it('a later «marked paid» or manual transaction never replaces the method chosen at checkout', () => {
    const cp = checkoutPaymentFromTransactions([
      tx('2026-12-03T16:45:54+02:00', 'pending', INSTA),
      tx('2026-12-07T01:06:15+02:00', 'success', 'manual'),
    ], { payment_gateway_names: [INSTA, 'manual'] })!;
    expect(cp.gateway).toBe(INSTA);
    expect(cp.tried).toEqual([]);
  });

  it('a card that went through carries its brand and last digits', () => {
    const cp = checkoutPaymentFromTransactions([tx('2026-12-03T10:00:00Z', 'success', 'Paymob', card('Visa', '0250'))],
      { payment_gateway_names: ['Paymob'] })!;
    expect(cp).toMatchObject({ kind: 'card', status: 'success', card: { brand: 'Visa', last4: '0250' } });
  });

  it('ignores refunds and orders by time, not by array position', () => {
    const cp = checkoutPaymentFromTransactions([
      { kind: 'refund', status: 'success', gateway: COD, created_at: '2026-12-01T09:00:00Z' },
      tx('2026-12-01T08:00:00Z', 'pending', INSTA),
      tx('2026-12-01T07:00:00Z', 'failure', PAYMOB),
    ], { payment_gateway_names: [PAYMOB, INSTA] })!;
    expect(cp.gateway).toBe(INSTA);
    expect(cp.tried.map(t => t.gateway)).toEqual([PAYMOB]);
  });

  it('no payment transaction stood → null (the caller keeps the name list\'s answer)', () => {
    expect(checkoutPaymentFromTransactions([tx('2026-12-01T07:00:00Z', 'error', PAYMOB)], {})).toBeNull();
    expect(checkoutPaymentFromTransactions([], {})).toBeNull();
  });

  it('from the name list alone: the last name stood, the earlier ones were tried', () => {
    const cp = checkoutPaymentFromNames({ payment_gateway_names: [PAYMOB, INSTA] })!;
    expect(cp).toMatchObject({ gateway: INSTA, kind: 'instapay', source: 'gateway-names' });
    expect(cp.tried).toEqual([{ gateway: PAYMOB, kind: 'card', attempts: 0, test: false }]);
    expect(checkoutPaymentFromNames({ payment_gateway_names: [COD] })!.tried).toEqual([]);
    expect(checkoutPaymentFromNames({})).toBeNull();
  });

  it('asks Shopify for transactions only when the list cannot say it alone', () => {
    expect(checkoutPaymentNeedsTransactions({ payment_gateway_names: [COD] })).toBe(false);
    expect(checkoutPaymentNeedsTransactions({ payment_gateway_names: [INSTA] })).toBe(false);
    expect(checkoutPaymentNeedsTransactions({ payment_gateway_names: [PAYMOB, COD] })).toBe(true);
    expect(checkoutPaymentNeedsTransactions({ payment_gateway_names: ['Paymob'] })).toBe(true);
  });

  it('a new read time alone is not a change', () => {
    const a = checkoutPaymentFromNames({ payment_gateway_names: [COD] }, new Date('2026-12-01'));
    const b = checkoutPaymentFromNames({ payment_gateway_names: [COD] }, new Date('2026-12-09'));
    expect(sameCheckoutPayment(a, b)).toBe(true);
    expect(sameCheckoutPayment(a, checkoutPaymentFromNames({ payment_gateway_names: [INSTA] }))).toBe(false);
  });
});
