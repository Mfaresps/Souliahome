import { afterSalesBostaFacts } from '../../src/after-sales/after-sales-bosta.util';

describe('afterSalesBostaFacts — what the case window prefills from Bosta', () => {
  const shipment = { trackingNumber: 'T-1', carrierStatus: 'DELIVERED' };
  it('takes the fee Bosta deducted from the wallet once known', () => {
    const raw = { data: { state: { code: 45, deliveryTime: '2026-12-04T10:00:00Z' }, wallet: { cashCycle: { bosta_fees: '114.00', cod: '200' } } } };
    const facts = afterSalesBostaFacts(raw, shipment);
    expect(facts).toMatchObject({ available: true, trackingNumber: 'T-1', cost: 114, costSource: 'wallet', delivered: true });
  });
  it('falls back to the shipment log price and says so', () => {
    const raw = { data: { state: { code: 41 }, log: [{ action: 'updated', actionsList: { pricing: { after: { priceAfterVat: 108.3 } } } }] } };
    const facts = afterSalesBostaFacts(raw, { trackingNumber: 'T-2', carrierStatus: 'IN_TRANSIT' });
    expect(facts).toMatchObject({ cost: 108.3, costSource: 'log' });
    expect(facts.delivered).toBe(false);
  });
  it('a payload with no price leaves the cost unknown — never 0', () => {
    expect(afterSalesBostaFacts({ data: {} }, shipment).cost).toBeNull();
  });
});

import { exchangeHandedOverAt } from '../../src/after-sales/after-sales-bosta.util';
import { feeCorrection } from '../../src/after-sales/after-sales-fee-correction.util';

describe('exchangeHandedOverAt — a Bosta exchange that succeeded also ends «Returned to business»', () => {
  // #3095 as Bosta returns it: type 30, state 46, a succeeded delivery attempt then the old piece back.
  const succeeded = { data: { type: { code: 30, value: 'Exchange' }, state: { code: 46, value: 'Returned to business' },
    attempts: [{ type: 'return', attemptDate: '2026-12-02T11:31:11.013Z', succeededAt: '2026-12-02T16:57:50.000Z' },
      { type: 'delivery', attemptDate: '2026-11-30T09:39:29.445Z', succeededAt: '2026-11-30T09:39:29.445Z' }] } };
  it('takes the succeeded delivery attempt', () => expect(exchangeHandedOverAt(succeeded)).toBe('2026-11-30T09:39:29.445Z'));
  it('a refused exchange (no succeeded delivery) is not handed over', () => {
    expect(exchangeHandedOverAt({ data: { ...succeeded.data, attempts: [{ type: 'delivery', attemptDate: '2026-11-30T09:39:29Z' }] } })).toBe('');
  });
  it('only an exchange: a normal delivery is never read as one', () => {
    expect(exchangeHandedOverAt({ data: { ...succeeded.data, type: { code: 10, value: 'Send' } } })).toBe('');
  });
});

describe('feeCorrection — #3095: the amount still due was typed as the fee', () => {
  const quote = { credit: 590, replacement: 2462, customerFee: 1102, collectDue: 2974, refundDue: 0, creditApplied: 590 };
  it('fee 0: the difference is 1,872 and the customer paid 500 + 2,474 → 1,102 to refund', () => {
    const fix = feeCorrection({ kind: 'exchange', reason: 'customer-choice', quote, newFee: 0, paidOnDifference: 500, waybillCod: 2474 });
    expect(fix.quote).toMatchObject({ customerFee: 0, collectDue: 1872 });
    expect(fix.overpayment).toBe(1102);
  });
  it('before shipping only the deposits count; nothing to refund when they are below the difference', () => {
    expect(feeCorrection({ kind: 'exchange', reason: 'customer-choice', quote, newFee: 0, paidOnDifference: 500, waybillCod: null }).overpayment).toBe(0);
  });
  it('a company error keeps the no-fee rule', () => {
    expect(() => feeCorrection({ kind: 'exchange', reason: 'defect', quote, newFee: 50, paidOnDifference: 0, waybillCod: null })).toThrow();
  });
});
