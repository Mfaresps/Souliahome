import { Types } from 'mongoose';
import { trackingMongo } from '../helpers/tracking-mongo';
import { DraftsService, afterSalesDraftId, AFTER_SALES_DRAFT_DAYS } from '../../src/drafts/drafts.service';
import { DraftSchema } from '../../src/drafts/schemas/draft.schema';

/** A return / exchange request left before «تسجيل» is kept as a draft (owner, Dec 6, 2026). */
describe('after-sales request drafts', () => {
  let mongo: Awaited<ReturnType<typeof trackingMongo>>;
  let svc: DraftsService, Draft: any;
  const rana = String(new Types.ObjectId()), omar = String(new Types.ObjectId());
  const inv1 = String(new Types.ObjectId()), inv2 = String(new Types.ObjectId());
  const snap = (extra: any = {}) => ({ ref: '3401', client: 'Salma', kind: 'exchange', items: [{ lineIndex: 0, qty: 2 }], exchangeItems: [{ productId: 'p', qty: 1 }], ...extra });

  beforeAll(async () => {
    mongo = await trackingMongo(false);
    Draft = mongo.connection.model('Draft', DraftSchema);
    await Draft.syncIndexes();
    svc = new DraftsService(Draft);
  }, 60000);
  afterAll(async () => { await mongo?.close(); });
  beforeEach(async () => { await Draft.deleteMany({}); });

  it('one draft per employee per invoice: a second save replaces it, the id is built by the server', async () => {
    const a = await svc.saveAfterSales(rana, 'Rana', 'rana', inv1, snap());
    const b = await svc.saveAfterSales(rana, 'Rana', 'rana', inv1, snap({ note: 'later', invoiceId: 'forged' }));
    expect(a.draftId).toBe(afterSalesDraftId(rana, inv1));
    expect(b.draftId).toBe(a.draftId);
    expect(await Draft.countDocuments()).toBe(1);
    const [row] = await svc.listAfterSales(rana, false);
    expect(row).toMatchObject({ invoiceId: inv1, ref: '3401', kind: 'exchange', pieces: 2, replacements: 1, mine: true, by: 'Rana' });
    expect(row.snap).toMatchObject({ note: 'later', invoiceId: inv1 });
  });

  it('each employee sees only their own drafts; a manager sees all and may delete any', async () => {
    await svc.saveAfterSales(rana, 'Rana', 'rana', inv1, snap());
    await svc.saveAfterSales(omar, 'Omar', 'omar', inv1, snap({ kind: 'return' }));
    await svc.saveAfterSales(omar, 'Omar', 'omar', inv2, snap());
    expect((await svc.listAfterSales(rana, false)).map(d => d.by)).toEqual(['Rana']);
    expect((await svc.listAfterSales(omar, false))).toHaveLength(2);
    const all = await svc.listAfterSales(rana, true);
    expect(all).toHaveLength(3);
    expect(all.filter(d => d.mine)).toHaveLength(1);
    await expect(svc.deleteAfterSales(afterSalesDraftId(omar, inv1), rana, false)).rejects.toThrow('موظف آخر');
    await svc.deleteAfterSales(afterSalesDraftId(omar, inv1), rana, true);
    await svc.deleteAfterSales(afterSalesDraftId(rana, inv1), rana, false);
    expect(await Draft.countDocuments()).toBe(1);
  });

  it('refuses a bad invoice id or an oversized draft, and never mixes with the transaction drafts drawer', async () => {
    await expect(svc.saveAfterSales(rana, 'Rana', 'rana', 'not-an-id', snap())).rejects.toThrow('غير صالح');
    await expect(svc.saveAfterSales(rana, 'Rana', 'rana', inv1, snap({ note: 'x'.repeat(70_000) }))).rejects.toThrow('أكبر');
    await svc.saveAfterSales(rana, 'Rana', 'rana', inv1, snap());
    await svc.upsert('tx-draft-1', { type: 'مبيعات' }, 'Rana', 'rana', Date.now(), true);
    expect((await svc.findAll()).map((d: any) => d.draftId)).toEqual(['tx-draft-1']);
    await svc.deleteAll(true);
    expect((await svc.listAfterSales(rana, false))).toHaveLength(1);
  });

  it(`drafts untouched for ${AFTER_SALES_DRAFT_DAYS} days are removed when the list is read`, async () => {
    await svc.saveAfterSales(rana, 'Rana', 'rana', inv1, snap());
    await svc.saveAfterSales(rana, 'Rana', 'rana', inv2, snap());
    await Draft.updateOne({ draftId: afterSalesDraftId(rana, inv1) }, { $set: { updatedAt: Date.now() - (AFTER_SALES_DRAFT_DAYS + 1) * 86_400_000 } }, { timestamps: false });
    const rows = await svc.listAfterSales(rana, false);
    expect(rows.map(d => d.invoiceId)).toEqual([inv2]);
    expect(await Draft.countDocuments()).toBe(1);
  });
});
