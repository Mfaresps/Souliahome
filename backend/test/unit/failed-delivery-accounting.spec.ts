import {
  failedDeliveryEvents,
  faultOfOutcome,
  isDeliveredToCustomer,
  redeliveryCharge,
  summarizeFailedDeliveries,
} from '../../src/shared/failed-delivery-accounting.util';

export {};

/**
 * The owner's worked example (Dec 6, 2026): the customer paid 120 shipping on the invoice; Bosta charged
 * 150 for the waybill that failed (forward + return) and 120 for the one that delivered.
 */
const sale = (extra: any = {}) => ({ _id: 't1', ref: '3400', client: 'Ali', type: 'مبيعات', shipCost: 120, ...extra });
const attempt = (extra: any = {}) => ({ attemptNo: 1, bostaOrderId: 'B1', endedAt: '2026-12-06T10:00:00.000Z', ...extra });

describe('failed delivery accounting', () => {
  it('courier fault + reship: Soulia carries the failed waybill', () => {
    const r = summarizeFailedDeliveries([sale({ shipmentAttempts: [attempt({ fault: 'courier', carrierFee: 150, customerCharge: 0 })] })]);
    expect(r.totals).toMatchObject({ carrierFees: 150, redeliveryFees: 0, net: 150 });
    expect(r.byFault.courier.net).toBe(150);
    expect(r.byFault.customer.net).toBe(0);
  });

  it('a compensation Bosta accepted recovers the loss — claimed or rejected ones do not', () => {
    const tx = sale({
      shipmentAttempts: [attempt({ fault: 'courier', carrierFee: 150 })],
      carrierCompensations: [
        { status: 'approved', approvedAmount: 150, approvedAt: '2026-12-08T09:00:00.000Z', channel: 'wallet' },
        { status: 'claimed', claimedAmount: 999 },
        { status: 'rejected', approvedAmount: 50 },
      ],
    });
    const r = summarizeFailedDeliveries([tx]);
    expect(r.totals).toMatchObject({ carrierFees: 150, compensation: 150, net: 0 });
    expect(r.byFault.courier.net).toBe(0);
  });

  it('customer fault + reship: the redelivery fee offsets the failed waybill (120 − 150 = loss 30)', () => {
    const r = summarizeFailedDeliveries([sale({ shipmentAttempts: [attempt({ fault: 'customer', carrierFee: 150, customerCharge: 120 })] })]);
    expect(r.totals).toMatchObject({ carrierFees: 150, redeliveryFees: 120, net: 30 });
    expect(r.byFault.customer.net).toBe(30);
  });

  it('a courier fault never charges the customer, whatever was typed', () => {
    expect(redeliveryCharge('courier', 200)).toBe(0);
    expect(redeliveryCharge('customer', 99.999)).toBe(100);
    expect(redeliveryCharge('customer', -5)).toBe(0);
  });

  it('closed without reship: carrier fee minus shipping kept from the deposit', () => {
    const tx = sale({ cancelled: true, failedDelivery: { outcome: 'refused', fault: 'customer', returnShipCost: 90, shipRetained: 50, closedAt: '2026-12-06T12:00:00.000Z' } });
    const r = summarizeFailedDeliveries([tx]);
    expect(r.totals).toMatchObject({ carrierFees: 90, retainedShipping: 50, net: 40 });
    expect(r.rows[0]).toMatchObject({ ref: '3400', fault: 'customer', outcome: 'refused', net: 40 });
  });

  it('lost parcel: shipping + goods cost, then compensation', () => {
    const tx = sale({
      cancelled: true,
      failedDelivery: { outcome: 'lost', fault: 'courier', returnShipCost: 90, goodsLossCost: 300, closedAt: '2026-12-06T12:00:00.000Z' },
      carrierCompensations: [{ status: 'received', approvedAmount: 390, approvedAt: '2026-12-10T09:00:00.000Z', channel: 'direct' }],
    });
    const r = summarizeFailedDeliveries([tx]);
    expect(r.totals).toMatchObject({ carrierFees: 90, goodsLoss: 300, compensation: 390, net: 0 });
  });

  it('records written before the new rules (no fault) are never counted', () => {
    const legacy = sale({
      shipLoss: 120,
      shipmentAttempts: [attempt({ shipCost: 120, chargedToCustomer: false })],
      failedDelivery: { outcome: 'refused', returnShipCost: 80, closedAt: '2026-11-01T00:00:00.000Z' },
    });
    expect(failedDeliveryEvents(legacy)).toEqual([]);
    expect(summarizeFailedDeliveries([legacy]).orders).toBe(0);
  });

  it('each event counts on its own day inside the period', () => {
    const tx = sale({
      shipmentAttempts: [attempt({ fault: 'courier', carrierFee: 150, endedAt: '2026-12-06T23:30:00.000Z' })],
      carrierCompensations: [{ status: 'approved', approvedAmount: 100, approvedAt: '2027-01-03T08:00:00.000Z' }],
    });
    expect(summarizeFailedDeliveries([tx], '2026-12-01', '2026-12-31').totals.net).toBe(150);
    expect(summarizeFailedDeliveries([tx], '2027-01-01', '2027-01-31').totals.net).toBe(-100);
    expect(summarizeFailedDeliveries([tx], '2026-11-01', '2026-11-30').orders).toBe(0);
  });

  it('only sales are read', () => {
    const r = summarizeFailedDeliveries([sale({ type: 'مشتريات', shipmentAttempts: [attempt({ fault: 'courier', carrierFee: 150 })] })]);
    expect(r.orders).toBe(0);
  });

  it('who carries the cost follows the closing reason', () => {
    expect(['refused', 'unreachable', 'bad-address'].map(faultOfOutcome)).toEqual(['customer', 'customer', 'customer']);
    expect(['courier-error', 'lost'].map(faultOfOutcome)).toEqual(['courier', 'courier']);
    expect(faultOfOutcome('something')).toBe('');
  });

  it('«delivered» is one rule for both paths: any of the three signals', () => {
    expect(isDeliveredToCustomer({ deliveredAt: '2026-12-01' })).toBe(true);
    expect(isDeliveredToCustomer({ bostaStatus: 'DELIVERED' })).toBe(true);
    expect(isDeliveredToCustomer({ pickupStatus: 'Delivered' })).toBe(true);
    expect(isDeliveredToCustomer({ bostaStatus: 'RETURNED', pickupStatus: 'Shipped' })).toBe(false);
    expect(isDeliveredToCustomer(null)).toBe(false);
  });
});
