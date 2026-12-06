/**
 * A deposit receipt that matches one already recorded (Dec 5, 2026):
 *   1. withdrawing the mistaken pending receipt frees its image / transfer reference, so the right
 *      order takes it the normal way;
 *   2. «إرسال للمراجعة رغم التطابق» — submitted with a reason it stays pending for a manager, and
 *      approval refuses it while the same money would be counted twice.
 *
 * Real MongoDB scratch database (the identity lock and the approval claim are atomic Mongo writes).
 * Run with: TEST_MONGODB_URI=mongodb://127.0.0.1:27018/soulia_test_deposit_receipts_duprev?replicaSet=souliaDev npx jest deposit-duplicate-review
 */
import mongoose, { Connection, Model } from 'mongoose';

export {};

jest.mock('../../src/employee-performance/employee-scoring.service', () => ({
  EmployeeScoringService: class {},
}));
jest.mock('../../src/shared/r2-uploader.util', () => ({
  r2PutObject: jest.fn(async () => ({ ok: true, message: '' })),
  r2DeleteObject: jest.fn(async () => ({ ok: true, message: '' })),
  r2GetObjectBuffer: jest.fn(async () => ({ ok: false, message: 'NoSuchKey', body: Buffer.alloc(0), status: 404 })),
  r2ListObjects: jest.fn(async () => ({ ok: true, message: '', objects: [] })),
}));

/* eslint-disable @typescript-eslint/no-var-requires */
const { ShopifyOrderSchema } = require('../../src/shopify/schemas/shopify-order.schema');
const { TransactionSchema } = require('../../src/transactions/schemas/transaction.schema');
const { ManualDepositReceiptSchema } = require('../../src/shopify/schemas/manual-deposit-receipt.schema');
const { DepositReceiptsService } = require('../../src/shopify/deposit-receipts.service');
/* eslint-enable @typescript-eslint/no-var-requires */

const URI = process.env.TEST_MONGODB_URI || `mongodb://localhost:27017/soulia_test_deposit_receipts_duprev_${process.pid}_${Date.now()}`;
const scratchDb = URI.match(/\/([^/?]+)(?:\?|$)/)?.[1] || '';
if (!/^soulia_test_deposit_receipts(?:_[a-zA-Z0-9_-]+)?$/.test(scratchDb)) {
  throw new Error('Refusing to drop any database outside the soulia_test_deposit_receipts prefix');
}

const W = 'فودافون كاش';
const STAFF = { id: 'u-staff', username: 'staff', name: 'أحمد علي', isAdmin: false };
const ADMIN = { id: 'u-admin', username: 'admin', name: 'محمد أشرف', isAdmin: true };

let conn: Connection;
let orderModel: Model<any>;
let txModel: Model<any>;
let manualModel: Model<any>;

function setup() {
  const entries: Array<{ amount: number; method: string }> = [];
  const vault = {
    entries,
    addSystemEntry: jest.fn(async (amount: number, method: string) => {
      entries.push({ amount, method });
      return { _id: new mongoose.Types.ObjectId(), txNo: `SAL-${entries.length}` };
    }),
  };
  const settings = {
    getR2Config: jest.fn(async () => ({ accountId: 'a', accessKeyId: 'k', secretAccessKey: 's', bucket: 'b' })),
    getSettings: jest.fn(async () => ({ r2ReceiptsMax: 2000 })),
  };
  const receipts = new DepositReceiptsService(orderModel, txModel, vault, settings, {}, { scoreDepositDetection: jest.fn(async () => undefined) }, { emitEvent: jest.fn() }, manualModel);
  receipts.logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { receipts, vault };
}

let seq = 0;
async function newOrder(total = 1500) {
  seq += 1;
  return orderModel.create({
    shopifyId: `duprev-${seq}-${Date.now()}`, ref: String(3360 + seq), client: 'Nano Saeid', total,
    itemsTotal: total - 50, shipCost: 50, status: 'pending',
    items: [{ productId: 'p1', code: 'C1', name: 'سجادة', qty: 1, price: total - 50, total: total - 50 }],
  });
}
const fresh = (id: string) => orderModel.findById(id).lean().exec() as Promise<any>;
const receiptOf = async (orderId: string, rid: string) => (await fresh(orderId)).depositReceipts.find((r: any) => r.id === rid);

/** A draft as uploadDraft leaves it (image stored, OCR read), without R2 / OCR / sharp. */
async function draft(orderId: string, sha: string, reference: string, ocrAmount: number | null = null) {
  seq += 1;
  const id = `dr_t${seq}${Date.now().toString(36)}`;
  await orderModel.updateOne({ _id: orderId }, { $push: { depositReceipts: {
    id, status: 'مسودة', imageKey: `k/${id}.jpg`, imageSha256: sha, rawSha256: `raw-${sha}`, imageBytes: 1000, imageDeleted: false,
    amount: 0, method: '', ocr: { amount: ocrAmount, method: W, pattern: 'instapay', reference, dateText: '', confident: true, ran: true, ms: 1 },
    needsReview: true, warnings: [], uploadedAt: new Date().toISOString(), submittedBy: STAFF.name, submittedById: STAFF.id, submittedAt: '',
  } } }).exec();
  return id;
}
const entry = (amount: number, extra: Record<string, unknown> = {}) => ({ amount, method: W, acknowledgeImageWarning: true, ...extra });
const codeOf = async (p: Promise<unknown>) => { try { await p; return 'ok'; } catch (e: any) { return e?.getResponse?.()?.code || e?.message; } };

beforeAll(async () => {
  conn = await mongoose.createConnection(URI).asPromise();
  orderModel = conn.model('ShopifyOrder', ShopifyOrderSchema);
  txModel = conn.model('Transaction', TransactionSchema);
  manualModel = conn.model('ManualDepositReceipt', ManualDepositReceiptSchema);
});
afterAll(async () => {
  await conn?.dropDatabase();
  await conn?.close();
});

describe('receipt uploaded on the wrong order', () => {
  it('withdrawing the mistaken pending receipt frees it for the right order (normal path)', async () => {
    const { receipts, vault } = setup();
    const wrong = await newOrder(); const right = await newOrder();
    const sha = 'sha-wrong-1', ref = 'IPN-0001';
    const a = await draft(String(wrong._id), sha, ref);
    await receipts.submit(String(wrong._id), a, entry(300), STAFF);
    const b = await draft(String(right._id), sha, ref);
    expect(await codeOf(receipts.submit(String(right._id), b, entry(300), STAFF))).toBe('DEPOSIT_RECEIPT_DUPLICATE');
    await expect((receipts as any).assertUploadNotCommitted(sha, `raw-${sha}`)).rejects.toBeTruthy();

    await receipts.withdraw(String(wrong._id), a, STAFF);
    await expect((receipts as any).assertUploadNotCommitted(sha, `raw-${sha}`)).resolves.toBeUndefined();
    await receipts.submit(String(right._id), b, entry(300), STAFF);
    expect((await receiptOf(String(right._id), b)).duplicateReview).toBeUndefined();
    await receipts.approve(String(right._id), b, ADMIN);
    expect(vault.entries.map((e) => e.amount)).toEqual([300]);
  });

  it('review path: pending with the reason, refused at approval until the other receipt is gone', async () => {
    const { receipts, vault } = setup();
    const wrong = await newOrder(); const right = await newOrder();
    const sha = 'sha-wrong-2', ref = 'IPN-0002';
    const a = await draft(String(wrong._id), sha, ref);
    await receipts.submit(String(wrong._id), a, entry(300), STAFF);

    const b = await draft(String(right._id), sha, ref);
    await receipts.submit(String(right._id), b, entry(300, { duplicateReviewReason: 'wrong-order', duplicateReviewNote: 'العميل أرسله على الطلب الخطأ' }), STAFF);
    const pending = await receiptOf(String(right._id), b);
    expect(pending).toMatchObject({ status: 'معلق', needsReview: true });
    expect(pending.duplicateReview).toMatchObject({ reason: 'wrong-order', note: 'العميل أرسله على الطلب الخطأ', by: STAFF.name });
    expect(pending.duplicateReview.matches.map((m: any) => m.ref)).toContain(String(wrong.ref));

    expect(await codeOf(receipts.approve(String(right._id), b, ADMIN))).toBe('DEPOSIT_DUPLICATE_STILL_LIVE');
    expect((await receiptOf(String(right._id), b)).status).toBe('معلق');
    expect(vault.entries).toHaveLength(0);

    await receipts.reject(String(wrong._id), a, ADMIN, 'على الطلب الخطأ');
    await receipts.approve(String(right._id), b, ADMIN);
    expect(vault.entries.map((e) => e.amount)).toEqual([300]);
  });

  it('refused while the other receipt is already approved (money booked once)', async () => {
    const { receipts, vault } = setup();
    const wrong = await newOrder(); const right = await newOrder();
    const sha = 'sha-wrong-3', ref = 'IPN-0003';
    const a = await draft(String(wrong._id), sha, ref);
    await receipts.submit(String(wrong._id), a, entry(300), STAFF);
    await receipts.approve(String(wrong._id), a, ADMIN);
    const b = await draft(String(right._id), sha, ref);
    await receipts.submit(String(right._id), b, entry(300, { duplicateReviewReason: 'other', duplicateReviewNote: 'تحقق من الإيصال' }), STAFF);
    expect(await codeOf(receipts.approve(String(right._id), b, ADMIN))).toBe('DEPOSIT_DUPLICATE_STILL_LIVE');
    expect(vault.entries.map((e) => e.amount)).toEqual([300]);
  });
});

describe('one transfer covering two orders', () => {
  it('approves up to the transfer amount and refuses beyond it', async () => {
    const { receipts, vault } = setup();
    const o1 = await newOrder(); const o2 = await newOrder(); const o3 = await newOrder();
    const sha = 'sha-shared', ref = 'IPN-0100';
    const a = await draft(String(o1._id), sha, ref, 500);
    await receipts.submit(String(o1._id), a, entry(300), STAFF);
    await receipts.approve(String(o1._id), a, ADMIN);

    const b = await draft(String(o2._id), sha, ref, 500);
    await receipts.submit(String(o2._id), b, entry(200, { duplicateReviewReason: 'shared-transfer' }), STAFF);
    expect((await receiptOf(String(o2._id), b)).duplicateReview.transferTotal).toBe(500);
    await receipts.approve(String(o2._id), b, ADMIN);

    const c = await draft(String(o3._id), sha, ref, 500);
    await receipts.submit(String(o3._id), c, entry(100, { duplicateReviewReason: 'shared-transfer' }), STAFF);
    expect(await codeOf(receipts.approve(String(o3._id), c, ADMIN))).toBe('DEPOSIT_TRANSFER_OVERUSED');
    expect(vault.entries.map((e) => e.amount)).toEqual([300, 200]);
  });

  it('needs the transfer amount when the image gives none, and checks the amount against it', async () => {
    const { receipts } = setup();
    const o1 = await newOrder(); const o2 = await newOrder();
    const sha = 'sha-shared-2', ref = 'IPN-0101';
    const a = await draft(String(o1._id), sha, ref);
    await receipts.submit(String(o1._id), a, entry(300), STAFF);
    const b = await draft(String(o2._id), sha, ref);
    await expect(receipts.submit(String(o2._id), b, entry(200, { duplicateReviewReason: 'shared-transfer' }), STAFF)).rejects.toThrow(/إجمالي مبلغ التحويل/);
    await expect(receipts.submit(String(o2._id), b, entry(200, { duplicateReviewReason: 'shared-transfer', duplicateReviewTransferTotal: 150 }), STAFF)).rejects.toThrow(/أكبر من إجمالي التحويل/);
    await receipts.submit(String(o2._id), b, entry(200, { duplicateReviewReason: 'shared-transfer', duplicateReviewTransferTotal: 500 }), STAFF);
    expect((await receiptOf(String(o2._id), b)).duplicateReview.transferTotal).toBe(500);
  });
});

describe('review input', () => {
  it('«سبب آخر» needs a note; an unknown reason is refused; no conflict = normal receipt', async () => {
    const { receipts } = setup();
    const o1 = await newOrder(); const o2 = await newOrder();
    const sha = 'sha-input', ref = 'IPN-0200';
    const a = await draft(String(o1._id), sha, ref);
    await receipts.submit(String(o1._id), a, entry(300), STAFF);
    const b = await draft(String(o2._id), sha, ref);
    await expect(receipts.submit(String(o2._id), b, entry(100, { duplicateReviewReason: 'other' }), STAFF)).rejects.toThrow(/اكتب سبب/);
    await expect(receipts.submit(String(o2._id), b, entry(100, { duplicateReviewReason: 'whatever' }), STAFF)).rejects.toThrow(/غير معروف/);

    // A receipt that matches nothing ignores the review reason: it takes its lock as usual.
    const c = await draft(String(o2._id), 'sha-unique', 'IPN-0201');
    await receipts.submit(String(o2._id), c, entry(100, { duplicateReviewReason: 'wrong-order' }), STAFF);
    expect((await receiptOf(String(o2._id), c)).duplicateReview).toBeUndefined();
    const lock = await conn.collection('depositreceiptidentities').findOne({ _id: 'image:sha-unique' as any });
    expect(lock).toMatchObject({ receiptId: c, phase: 'committed' });
  });
});
