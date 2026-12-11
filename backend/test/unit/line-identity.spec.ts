import { carryLineIds } from '../../src/shared/line-identity.util';
import { diffOrderLines } from '../../src/inventory-units/picking-edit-reconcile';

// Dec 11, 2026: a Shopify sale edit dropped every lineId, so the prep window said every product was
// removed and added again, and scanned pieces were released. The server keeps the stored ids.
describe('carryLineIds', () => {
  const stored = [
    { lineId: 'L1', code: 'NEST-ORG-BE', qty: 1 },
    { lineId: 'L2', code: 'RIVA-TISSUE', qty: 1 },
  ];

  it('keeps the stored ids when the edit sent none (the reported case: Riva 1 → 3)', () => {
    const out = carryLineIds(stored, [{ code: 'NEST-ORG-BE', qty: 1 }, { code: 'RIVA-TISSUE', qty: 3 }])!;
    expect(out.map(r => r.lineId)).toEqual(['L1', 'L2']);
  });

  it('keeps a valid incoming id and refuses one the order does not have', () => {
    const out = carryLineIds(stored, [{ lineId: 'L1', code: 'NEST-ORG-BE', qty: 1 }, { lineId: 'FORGED', code: 'NEW-1', qty: 1 }])!;
    expect(out[0].lineId).toBe('L1');
    expect(out[1].lineId).toBeUndefined();
  });

  it('never moves an id onto another product, nor gives one id to two lines', () => {
    const out = carryLineIds(stored, [{ lineId: 'L1', code: 'RIVA-TISSUE', qty: 1 }, { lineId: 'L2', code: 'RIVA-TISSUE', qty: 1 }, { lineId: 'L2', code: 'RIVA-TISSUE', qty: 2 }])!;
    expect(out.map(r => r.lineId)).toEqual([undefined, undefined, undefined]);
  });

  it('a new product gets no id; an ambiguous pairing by code is left alone', () => {
    const two = [{ lineId: 'A', code: 'X', qty: 1 }, { lineId: 'B', code: 'X', qty: 1 }];
    expect(carryLineIds(two, [{ code: 'X', qty: 1 }, { code: 'X', qty: 2 }])!.map(r => r.lineId)).toEqual([undefined, undefined]);
    expect(carryLineIds(stored, [{ code: 'NEW', qty: 1 }])![0].lineId).toBeUndefined();
  });

  it('the prep-edit notice then reads one change, not two removals and two additions', () => {
    const before = [{ lineId: 'L1', code: 'NEST-ORG-BE', name: 'NEST Organizer', qty: 1 }, { lineId: 'L2', code: 'RIVA-TISSUE', name: 'Riva Tissue', qty: 1 }];
    const edited = [{ code: 'NEST-ORG-BE', name: 'NEST Organizer', qty: 1 }, { code: 'RIVA-TISSUE', name: 'Riva Tissue', qty: 3 }];
    const diff = diffOrderLines(before, carryLineIds(before, edited)!);
    expect(diff.removed).toEqual([]);
    expect(diff.added).toEqual([]);
    expect(diff.changed).toEqual([{ code: 'RIVA-TISSUE', name: 'Riva Tissue', from: 1, to: 3 }]);
  });
});
