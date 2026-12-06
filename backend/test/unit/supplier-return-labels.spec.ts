import { purchaseDayOf, returnLabelItems, returnLabelPurchaseIds, returnLabelsAllowed } from '../../src/supplier-returns/supplier-return-labels.util';

describe('supplier return labels', () => {
  const purchases = new Map([['own', { ref: '900017', date: '2026-10-26' }], ['old', { ref: '92395', date: '2026-05-02' }]]);

  it("uses the piece's own purchase invoice, not the one its cost was charged to (SR-2026-0005)", () => {
    const r = { items: [{ code: 'A', name: 'Ribbon', qty: 1, units: [{ unitId: 'u1', manualCode: 'U-1' }], allocations: [{ qty: 1, sourceTransactionId: 'old' }] }] };
    expect(returnLabelItems(r, new Map([['u1', 'own']]), purchases)[0].pieces)
      .toEqual([{ key: '0:0', manualCode: 'U-1', purchaseDate: '2026-10-26', purchaseRef: '900017' }]);
  });

  it('a piece with no known invoice takes what is left of the cost allocation', () => {
    const r = { items: [{ code: 'A', name: 'Basket', qty: 3, units: [{ unitId: 'u1' }, { unitId: 'legacy' }, { unitId: 'x' }],
      allocations: [{ qty: 1, sourceTransactionId: 'own' }, { qty: 1, sourceTransactionId: 'old' }] }] };
    const unit = new Map([['u1', 'own'], ['legacy', '']]);
    expect(returnLabelItems(r, unit, purchases)[0].pieces.map((p: any) => p.purchaseDate)).toEqual(['2026-10-26', '2026-05-02', '']);
    expect(returnLabelPurchaseIds(r, unit).sort()).toEqual(['old', 'own']);
  });

  it('an older return without identities still gets one label per returned piece', () => {
    const r = { originalTransactionId: 'old', items: [{ code: 'A', name: 'X', qty: 2 }, { code: 'B', name: 'Y', qty: 1 }] };
    const items = returnLabelItems(r, new Map(), purchases);
    expect(items.map((i: any) => i.pieces.length)).toEqual([2, 1]);
    expect(new Set(items.flatMap((i: any) => i.pieces.map((p: any) => p.key))).size).toBe(3);
    expect(items[0].pieces[1].purchaseDate).toBe('2026-05-02');
  });

  it('reads the invoice day in Cairo, and the chosen day first', () => {
    expect(purchaseDayOf({ transactionDate: '2026-11-13', date: '2026-11-12T22:30:00.000Z' })).toBe('2026-11-13');
    expect(purchaseDayOf({ date: '2026-11-12T22:30:00.000Z' })).toBe('2026-11-13');
    expect(purchaseDayOf({ date: '2026-11-12' })).toBe('2026-11-12');
    expect(purchaseDayOf({ date: 'x' })).toBe('');
    expect(purchaseDayOf(undefined)).toBe('');
  });

  it('refused, cancelled and undone returns get no labels', () => {
    expect(['مسودة', 'معلق', 'معتمد', 'مكتمل', 'مرفوض', 'ملغي'].map((status) => returnLabelsAllowed({ status }))).toEqual([true, true, true, true, false, false]);
    expect(returnLabelsAllowed({ status: 'مكتمل', reversal: { reversedAt: 'x' } })).toBe(false);
  });
});
