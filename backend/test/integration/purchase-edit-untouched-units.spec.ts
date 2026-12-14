import { Types } from 'mongoose';
import { trackingMongo } from '../helpers/tracking-mongo';
import { normalizePurchaseEdit, voidUntouchedPurchaseUnits } from '../../src/inventory-units/purchase-edit-integrity';

/* #900030 (Dec 14, 2026): «Sandora Beige Medium» — 10 identities made at receipt, labels never printed, never used.
   Removing the line was refused («المنتج له هويات قطع مسجلة»). Untouched records now leave with their line;
   a printed, pre-printed, assigned or packed piece still blocks the edit. */
describe('purchase edit — identities never printed and never used', () => {
  let mongo: Awaited<ReturnType<typeof trackingMongo>>;
  const raw = (name: string) => mongo.connection.collection(name);
  const invoiceId = new Types.ObjectId(), keepId = new Types.ObjectId(), dropId = new Types.ObjectId();
  const invoice = () => ({ _id: invoiceId, type: 'مشتريات', items: [
    { lineId: 'L-keep', code: 'KEEP', name: 'Keep', qty: 2 },
    { lineId: 'L-drop', code: 'Code 20', name: 'Sandora Beige Medium', qty: 10 } ] });
  const unit = (productId: Types.ObjectId, lineId: string, extra: any = {}) => ({ _id: new Types.ObjectId(), productId: String(productId), status: 'available',
    assignment: null, packId: null, warehouseCode: 'MAIN', createdAt: new Date(),
    origin: { kind: 'purchase', purchaseTransactionId: String(invoiceId), purchaseLineId: lineId, reconciliationRef: 'receipt:' + invoiceId }, ...extra });
  const event = (u: any, action = 'registered') => ({ unitId: String(u._id), action, sequence: 1 });

  beforeAll(async () => { mongo = await trackingMongo(); }, 60000);
  afterAll(async () => { await mongo?.close(); });
  beforeEach(async () => {
    for (const name of ['products', 'inventoryunits', 'inventoryunitevents', 'inventoryunitprelabels']) await raw(name).deleteMany({});
    await raw('products').insertMany([{ _id: keepId, code: 'KEEP' }, { _id: dropId, code: 'Code 20' }]);
  });
  async function seed(dropExtra: (i: number) => any = () => ({}), dropEvent: (u: any, i: number) => string = () => 'registered') {
    const keep = [unit(keepId, 'L-keep'), unit(keepId, 'L-keep')];
    const drop = Array.from({ length: 10 }, (_, i) => unit(dropId, 'L-drop', dropExtra(i)));
    await raw('inventoryunits').insertMany([...keep, ...drop]);
    await raw('inventoryunitevents').insertMany([...keep.map(u => event(u)), ...drop.map((u, i) => event(u)),
      ...drop.map((u, i) => dropEvent(u, i)).map((action, i) => action === 'registered' ? null : event(drop[i], action)).filter(Boolean) as any[]]);
    return { keep, drop };
  }
  const without = () => [{ lineId: 'L-keep', code: 'KEEP', name: 'Keep', qty: 2 }];

  it('removes the line and its 10 unprinted, unused identities (and their events)', async () => {
    const { keep, drop } = await seed();
    const { items, voidUnitIds } = await normalizePurchaseEdit(mongo.connection.db, invoice(), without());
    expect(items).toHaveLength(1);
    expect(voidUnitIds.sort()).toEqual(drop.map(u => String(u._id)).sort());
    expect(await voidUntouchedPurchaseUnits(mongo.connection, String(invoiceId), voidUnitIds)).toBe(10);
    expect(await raw('inventoryunits').countDocuments({ productId: String(dropId) })).toBe(0);
    expect(await raw('inventoryunitevents').countDocuments({ unitId: { $in: voidUnitIds } })).toBe(0);
    expect(await raw('inventoryunits').countDocuments({ _id: { $in: keep.map(u => u._id) } })).toBe(2);
  }, 30000);

  it('lowers a line: drops only as many untouched identities as the cut', async () => {
    await seed();
    const { voidUnitIds } = await normalizePurchaseEdit(mongo.connection.db, invoice(),
      [...without(), { lineId: 'L-drop', code: 'Code 20', name: 'Sandora Beige Medium', qty: 7 }]);
    expect(voidUnitIds).toHaveLength(3);
  });

  it('refuses when a label of that line was printed', async () => {
    await seed(() => ({}), (_u, i) => i === 0 ? 'label-print-requested' : 'registered');
    await expect(normalizePurchaseEdit(mongo.connection.db, invoice(), without())).rejects.toMatchObject({ response: { code: 'PURCHASE_CODED_REDUCTION', usedUnits: 1 } });
  });

  it('refuses for pre-printed supplier labels, assigned or packed pieces', async () => {
    for (const extra of [{ 'origin.reconciliationRef': 'prelabel:x' }, { status: 'reserved', assignment: { transactionId: 'x', lineId: 'y' } }, { packId: String(new Types.ObjectId()) }]) {
      await raw('inventoryunits').deleteMany({}); await raw('inventoryunitevents').deleteMany({});
      const { drop } = await seed();
      const [path, value] = Object.entries(extra)[0];
      await raw('inventoryunits').updateOne({ _id: drop[4]._id }, { $set: path === 'status' ? extra : { [path]: value } });
      await expect(normalizePurchaseEdit(mongo.connection.db, invoice(), without())).rejects.toMatchObject({ response: { code: 'PURCHASE_CODED_REDUCTION' } });
    }
  });

  it('cut to 9 when one piece was used: the 9 untouched may still be dropped down to the used one', async () => {
    await seed(() => ({}), (_u, i) => i === 0 ? 'label-print-requested' : 'registered');
    const { voidUnitIds } = await normalizePurchaseEdit(mongo.connection.db, invoice(),
      [...without(), { lineId: 'L-drop', code: 'Code 20', name: 'Sandora Beige Medium', qty: 1 }]);
    expect(voidUnitIds).toHaveLength(9);
  });

  it('a piece used after the check refuses the whole removal and deletes nothing', async () => {
    const { drop } = await seed();
    const { voidUnitIds } = await normalizePurchaseEdit(mongo.connection.db, invoice(), without());
    await raw('inventoryunitevents').insertOne(event(drop[3], 'label-print-requested'));
    await expect(voidUntouchedPurchaseUnits(mongo.connection, String(invoiceId), voidUnitIds)).rejects.toMatchObject({ response: { code: 'PURCHASE_CODED_REDUCTION' } });
    expect(await raw('inventoryunits').countDocuments({ productId: String(dropId) })).toBe(10);
  }, 30000);
});
