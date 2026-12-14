import { ConflictException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Types } from 'mongoose';
import { resolvePurchaseLine } from './purchase-line-membership';

/** A piece identity the edit may drop with its line: created by the system at receipt («إنشاء باركود»), label never
 *  printed, never touched since (only its `registered` event), still in stock, not in a pack, not assigned, not a
 *  pre-printed supplier label (a physical label exists on that piece). Nothing outside this record knows it. */
function untouched(unit: any, touched: Set<string>, preprinted: Set<string>) {
  const id = String(unit._id);
  return ['available', 'inspection-required'].includes(unit.status) && !unit.assignment && !unit.packId
    && !touched.has(id) && !preprinted.has(id) && !String(unit.origin?.reconciliationRef || '').startsWith('prelabel:');
}

/** Preserve receipt lineage. A posted physical piece is removed through a return,
 * never by deleting its purchase line or reusing its identity for another SKU.
 * Exception (owner, Dec 14, 2026): identities that were never printed and never used are only records — a line
 * entered by mistake may be removed or lowered, and those records go with it (`voidUnitIds`). */
export async function normalizePurchaseEdit(db: any, invoice: any, submitted: any[]) {
  const original: any[] = invoice.items || [], sku = (row: any) => String(row.code || '').trim();
  const units = await db.collection('inventoryunits').find({ 'origin.purchaseTransactionId': String(invoice._id) },
    { projection: { productId: 1, origin: 1, status: 1, assignment: 1, packId: 1, createdAt: 1 } }).toArray();
  const products = await db.collection('products').find({}, { projection: { code: 1 } }).toArray();
  const productSku = new Map(products.map((p: any) => [String(p._id), sku(p)]));
  const unitIds = units.map((u: any) => String(u._id));
  const touched = new Set<string>(unitIds.length ? (await db.collection('inventoryunitevents').distinct('unitId',
    { unitId: { $in: unitIds }, action: { $ne: 'registered' } })).map(String) : []);
  const preprinted = new Set<string>(units.length ? (await db.collection('inventoryunitprelabels').find({ _id: { $in: units.map((u: any) => u._id) } },
    { projection: { _id: 1 } }).toArray()).map((row: any) => String(row._id)) : []);
  const voidIds = new Set<string>();
  /** Drop `count` untouched records from `pool` (newest first); false when there are not that many. */
  const voidFrom = (pool: any[], count: number) => {
    const free = pool.filter(unit => !voidIds.has(String(unit._id)) && untouched(unit, touched, preprinted))
      .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
    if (free.length < count) return false;
    free.slice(0, count).forEach(unit => voidIds.add(String(unit._id)));
    return true;
  };
  const ids = new Set<string>();
  const items = submitted.map(row => {
    const exact = row.lineId ? original.find(old => old.lineId === row.lineId) : null;
    const matching = original.filter(old => sku(old) === sku(row));
    const source = exact || (matching.length === 1 && submitted.filter(next => sku(next) === sku(row)).length === 1 ? matching[0] : null);
    const lineId = source?.lineId || randomUUID();
    if (ids.has(lineId)) throw new ConflictException({ code: 'PURCHASE_LINE_AMBIGUOUS', message: 'تكررت هوية سطر الشراء؛ حدّث الفاتورة وراجع المنتجات' });
    ids.add(lineId);
    return { ...row, lineId };
  });
  for (const old of original) {
    const sameSku = original.filter(row => sku(row) === sku(old));
    const linked = units.filter((unit: any) => resolvePurchaseLine(original, unit.origin.purchaseLineId, String(productSku.get(String(unit.productId)) || '')) === old ||
      !unit.origin.purchaseLineId && productSku.get(String(unit.productId)) === sku(old));
    if (!linked.length) continue;
    const next = old.lineId ? items.find(row => row.lineId === old.lineId) : items.find(row => sku(row) === sku(old));
    const legacyAmbiguous = sameSku.length > 1 && linked.some((unit: any) => !unit.origin.purchaseLineId);
    if (legacyAmbiguous && JSON.stringify(original.filter(row => sku(row) === sku(old)).map(row => row.qty)) !== JSON.stringify(items.filter(row => sku(row) === sku(old)).map(row => row.qty))) {
      throw new ConflictException({ code: 'PURCHASE_LINE_AMBIGUOUS', message: 'بنود متكررة لها أكواد قديمة غير موزعة؛ راجع ربط القطع أولًا' });
    }
    if (legacyAmbiguous) continue;
    const keep = next && sku(next) === sku(old) ? Number(next.qty) : 0;
    const excess = linked.length - keep;
    if (excess > 0 && !voidFrom(linked, excess)) {
      const used = linked.filter((unit: any) => !untouched(unit, touched, preprinted)).length;
      throw new ConflictException({ code: 'PURCHASE_CODED_REDUCTION',
        message: `لا يمكن حذف ${old.name || sku(old)} أو تقليل كميته عن ${used} قطعة: أكوادها طُبعت أو استُخدمت. للقطع المرتجعة استخدم مرتجع المورد وحدد أكوادها`,
        sku: sku(old), registeredUnits: linked.length, usedUnits: used });
    }
  }
  // Previously orphaned records must not be hidden by another edit.
  const totals = new Map<string, number>();
  for (const row of items) totals.set(sku(row), (totals.get(sku(row)) || 0) + Number(row.qty));
  const counts = new Map<string, any[]>();
  for (const unit of units) {
    if (voidIds.has(String(unit._id))) continue;
    const code = String(productSku.get(String(unit.productId)) || '');
    counts.set(code, [...(counts.get(code) || []), unit]);
  }
  for (const [code, rows] of counts) {
    const excess = rows.length - (totals.get(code) || 0);
    if (excess > 0 && !voidFrom(rows, excess)) throw new ConflictException({ code: 'PURCHASE_CODED_REDUCTION',
      message: `الصنف ${code} له ${rows.length} هوية مسجلة. راجع الفاتورة والقطع قبل تقليل الكمية أو حذف المنتج`, sku: code, registeredUnits: rows.length });
  }
  return { items, voidUnitIds: [...voidIds] };
}

/** Removes the untouched identities chosen above — in one transaction, and only if every one is STILL untouched
 *  (a piece scanned or printed meanwhile refuses the whole edit). Run before the invoice write: if that write then
 *  fails, the line is merely left with uncoded pieces — never with more identities than pieces. */
export async function voidUntouchedPurchaseUnits(db: any, invoiceId: string, unitIds: string[]) {
  if (!unitIds.length) return 0;
  // ids may be stored as ObjectId or (after an old restore) as text — match both
  const oids: any[] = [...unitIds.map(id => new Types.ObjectId(id)), ...unitIds];
  const session = await db.startSession();
  try {
    let removed = 0;
    await session.withTransaction(async () => {
      const used = await db.collection('inventoryunitevents').countDocuments({ unitId: { $in: unitIds }, action: { $ne: 'registered' } }, { session });
      const products = await db.collection('inventoryunits').distinct('productId', { _id: { $in: oids } }, { session });
      const result = await db.collection('inventoryunits').deleteMany({ _id: { $in: oids }, 'origin.purchaseTransactionId': String(invoiceId),
        status: { $in: ['available', 'inspection-required'] }, assignment: null, packId: null }, { session });
      if (used || result.deletedCount !== unitIds.length) throw new ConflictException({ code: 'PURCHASE_CODED_REDUCTION',
        message: 'استُخدمت إحدى قطع هذا الصنف أثناء التعديل؛ حدّث الفاتورة وأعد المحاولة' });
      await db.collection('inventoryunitevents').deleteMany({ unitId: { $in: unitIds } }, { session });
      for (const productId of products) await db.collection('products').updateOne({ _id: new Types.ObjectId(String(productId)) }, { $inc: { unitTrackingRevision: 1 } }, { session });
      removed = result.deletedCount;
    });
    return removed;
  } finally { await session.endSession(); }
}
