/**
 * Paymob online payments, end to end through the REAL services (PaymobPaymentsService,
 * DepositReceiptsService, OrderCreditService) on a scratch MongoDB. Shopify, Paymob, the vault and
 * expenses are fakes with the real behaviour that matters (idempotent receipt keys, segment balances,
 * Paymob allowed below zero).
 *
 * Run with: TEST_MONGODB_URI=mongodb://127.0.0.1:27018/soulia_test_deposit_receipts_paymob?replicaSet=souliaDev npx jest paymob-payments
 */
import { BadRequestException } from '@nestjs/common';
import mongoose, { Connection, Model } from 'mongoose';

export {};

jest.mock('../../src/employee-performance/employee-scoring.service', () => ({ EmployeeScoringService: class {} }));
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
const { ExpenseSchema } = require('../../src/expenses/schemas/expense.schema');
const { PaymobPaymentSchema, PaymobPayoutSchema, PaymobFeeDaySchema } = require('../../src/paymob/schemas/paymob-payment.schema');
const { DepositReceiptsService } = require('../../src/shopify/deposit-receipts.service');
const { OrderCreditService } = require('../../src/transactions/order-credit.service');
const { PaymobPaymentsService, PAYMOB_FEE_CATEGORY } = require('../../src/paymob/paymob-payments.service');
const { paymobConfirmBlock } = require('../../src/paymob/paymob.util');
const { resolveVaultSegmentFromPaymentMethod, segmentAllowsNegative } = require('../../src/vault/vault-segment.util');
/* eslint-enable @typescript-eslint/no-var-requires */

const URI = process.env.TEST_MONGODB_URI || `mongodb://localhost:27017/soulia_test_deposit_receipts_paymob_${process.pid}_${Date.now()}`;
const scratchDb = URI.match(/\/([^/?]+)(?:\?|$)/)?.[1] || '';
if (!/^soulia_test_deposit_receipts(?:_[a-zA-Z0-9_-]+)?$/.test(scratchDb)) throw new Error('Refusing to drop any database outside the soulia_test_deposit_receipts prefix');

const STORE = 'tscxpn-ze';
const r2 = (n: number) => Math.round(n * 100) / 100;
let conn: Connection;
const M: Record<string, Model<any>> = {};

/** Vault fake: segment balances, receipt keys idempotent like VaultService.addReceiptEntry, Paymob may go negative. */
function makeVault() {
  const bal: Record<string, number> = { cash: 0, vodafone: 0, instapay: 0, bank: 0, paymob: 0 };
  const entries: any[] = [];
  const keys = new Map<string, any>();
  return {
    bal, entries,
    addSystemEntry: jest.fn(async (amount: number, method: string, desc: string, date: string, source = '', ref = '', _c?: any, _e?: string, meta?: any) => {
      const seg = resolveVaultSegmentFromPaymentMethod(method);
      const key = meta?.receiptId ? `receipt:${meta.receiptId}:${amount > 0 ? 'approve' : 'refund'}` : '';
      if (key && keys.has(key)) {
        const e = keys.get(key);
        if (e.amount !== amount) throw new BadRequestException('تم تسجيل عملية لهذا الإيصال ببيانات مختلفة');
        return e;
      }
      if (amount < 0 && !segmentAllowsNegative(seg) && bal[seg] + amount < 0) throw new BadRequestException(`رصيد ${seg} غير كافٍ`);
      bal[seg] = r2(bal[seg] + amount);
      const e = { _id: new mongoose.Types.ObjectId(), txNo: `V-${entries.length + 1}`, amount, method, seg, desc, source, ref, date };
      entries.push(e);
      if (key) keys.set(key, e);
      return e;
    }),
    receiptOperationStarted: jest.fn(async (rid: string, op: string) => keys.has(`receipt:${rid}:${op}`)),
    receiptOperationApplied: jest.fn(async (rid: string, op: string) => keys.has(`receipt:${rid}:${op}`)),
    removeSystemEntryById: jest.fn(async (id: string) => {
      const i = entries.findIndex((e) => String(e._id) === String(id));
      if (i < 0) return false;
      bal[entries[i].seg] = r2(bal[entries[i].seg] - entries[i].amount);
      entries.splice(i, 1);
      return true;
    }),
  };
}

const shopTx = (paymentId: string, amount: number, o: Record<string, any> = {}) => ({
  id: Math.floor(Math.random() * 1e12), kind: 'sale', status: 'success', gateway: 'Paymob', amount: amount.toFixed(2), currency: 'EGP',
  test: false, processed_at: '2026-12-03T20:26:54+02:00', receipt: { payment_id: paymentId }, ...o,
});
const payTx = (id: number, paymentId: string, amount: number, o: Record<string, any> = {}) => ({
  id, pending: false, amount_cents: Math.round(amount * 100), success: true, is_voided: false, is_refunded: false, error_occured: false,
  is_live: true, currency: 'EGP', fees: r2(amount * 0.0275 * 1.14 + 3.42), accept_fees_cents_int: 0, vat_cents_int: 0, refunded_amount_cents: 0,
  created_at: '2026-12-03T20:27:06.97', paid_at: '2026-12-03T20:28:16.26', value_date: '2026-12-06T00:00:00', is_settled: false,
  source_data: { type: 'wallet', sub_type: 'wallet', pan: '201008835575' },
  order: { id: id + 1, merchant_order_id: paymentId, currency: 'EGP', data: { store_url: `${STORE}.myshopify.com` } }, ...o,
});

function setup() {
  const vault = makeVault();
  const shopTxs = new Map<string, any[]>();
  const paymob = new Map<string, any>(); // by merchant_order_id
  const cred = { apiKey: 'k'.repeat(60), hmacSecret: '', source: 'settings' as string };
  const api = {
    isConfigured: async () => !!cred.apiKey,
    forget: jest.fn(),
    ping: jest.fn(async (candidate?: string) => (candidate && candidate.startsWith('bad') ? { ok: false, message: 'Paymob رفضت مفتاح API' } : { ok: true, message: '' })),
    byMerchantOrderId: jest.fn(async (mo: string) => paymob.get(mo) || null),
    byTransactionId: jest.fn(async (id: string) => [...paymob.values()].find((t) => String(t.id) === String(id)) || null),
  };
  const shopifyAdmin = { getShopHosts: jest.fn(async () => ['soulia-2.myshopify.com', `${STORE}.myshopify.com`, 'soulia.store']), getOrderTransactions: jest.fn(async (sid: string) => ({ success: true, transactions: shopTxs.get(String(sid)) || [] })) };
  const flags = { paymobEnabled: true };
  const settings = {
    getSettings: jest.fn(async () => ({ ...flags, r2ReceiptsMax: 2000 })),
    getPaymobCredentials: jest.fn(async () => ({ ...cred })),
    savePaymobCredentials: jest.fn(async (i: any) => { if (typeof i.apiKey === 'string') { cred.apiKey = i.apiKey; cred.source = i.apiKey ? 'settings' : ''; } if (typeof i.hmacSecret === 'string') cred.hmacSecret = i.hmacSecret; }),
    getShopifyConfig: jest.fn(async () => ({ storeName: STORE })),
    getR2Config: jest.fn(async () => null),
    setPaymobEnabled: jest.fn(async (v: boolean) => { flags.paymobEnabled = v; }),
  };
  const presence = { emitEvent: jest.fn() };
  const receipts = new DepositReceiptsService(M.order, M.tx, vault, settings, {}, { scoreDepositDetection: jest.fn(async () => undefined) }, presence, M.manual);
  receipts.logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const expenses = {
    createApproved: jest.fn(async (dto: any, by: string) => {
      const e = await M.expense.create({ ...dto, status: 'معتمد', approvedBy: by });
      await vault.addSystemEntry(-dto.amount, dto.account, `مصروف: ${dto.desc}`, dto.date, 'مصروف', String(e._id));
      return e;
    }),
  };
  const credit = new OrderCreditService(M.tx, vault, presence);
  const notices: any[] = [];
  const mentions = { createMany: jest.fn(async (rows: any[]) => { notices.push(...rows); return rows; }) };
  const users = { findAdmins: jest.fn(async () => [{ _id: 'a1', username: 'Admin', name: 'Admin' }, { _id: 'a2', username: 'mona', name: 'Mona' }]) };
  const svc = new PaymobPaymentsService(M.payment, M.payout, M.feeDay, M.order, M.tx, M.expense, api, shopifyAdmin, receipts, vault, settings, expenses, credit, presence, mentions, users);
  svc.logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { svc, vault, shopTxs, paymob, api, receipts, expenses, cred, flags, settings, notices };
}

const paymobConfirmBlockFor = (o: any) => require('../../src/paymob/paymob.util').paymobConfirmBlock(o)?.code || null;
let seq = 0;
async function newOrder(total = 430, over: Record<string, unknown> = {}) {
  seq += 1;
  const shopifyId = `pm-${seq}-${Date.now()}`;
  const o = await M.order.create({
    shopifyId, ref: String(3400 + seq), client: 'Mohamed Fares', total, itemsTotal: total, shipCost: 0, status: 'pending',
    items: [{ productId: 'p1', code: 'C1', name: 'سجادة', qty: 1, price: total, total }],
    rawData: { payment_gateway_names: ['Paymob'], financial_status: 'paid' }, ...over,
  });
  return { order: o, id: String(o._id), shopifyId };
}
/** Registers a live Paymob payment on an order (Shopify side + Paymob side). */
function pay(env: ReturnType<typeof setup>, shopifyId: string, txId: number, amount: number, opts: { shop?: any; paymob?: any } = {}) {
  const paymentId = `pid${txId}`;
  env.shopTxs.set(shopifyId, [...(env.shopTxs.get(shopifyId) || []), shopTx(paymentId, amount, opts.shop)]);
  env.paymob.set(paymentId, payTx(txId, paymentId, amount, opts.paymob));
  return paymentId;
}
const fresh = (id: string) => M.order.findById(id).lean().exec() as Promise<any>;
const payment = (id: number) => M.payment.findById(String(id)).lean().exec() as Promise<any>;
const receipt = async (orderId: string, txId: number) => (await fresh(orderId)).depositReceipts.find((r: any) => r.id === `dr_pm_${txId}`);

beforeAll(async () => {
  conn = await mongoose.createConnection(URI).asPromise();
  M.order = conn.model('ShopifyOrder', ShopifyOrderSchema);
  M.tx = conn.model('Transaction', TransactionSchema);
  M.manual = conn.model('ManualDepositReceipt', ManualDepositReceiptSchema);
  M.expense = conn.model('Expense', ExpenseSchema);
  M.payment = conn.model('PaymobPayment', PaymobPaymentSchema);
  M.payout = conn.model('PaymobPayout', PaymobPayoutSchema);
  M.feeDay = conn.model('PaymobFeeDay', PaymobFeeDaySchema);
  await M.payment.syncIndexes();
});
afterAll(async () => { await conn?.dropDatabase(); await conn?.close(); });

describe('booking', () => {
  it('a live payment confirmed by Paymob becomes an approved Paymob deposit; COD falls to 0', async () => {
    const env = setup();
    const { id, shopifyId } = await newOrder(430);
    pay(env, shopifyId, 900001, 430);
    expect(paymobConfirmBlock(await fresh(id))?.code).toBe('PAYMOB_UNBOOKED');
    const res: any = await env.svc.syncOrder(id, { by: 'test' });
    expect(res.status).toBe('booked');
    const r = await receipt(id, 900001);
    expect(r).toEqual(expect.objectContaining({ status: 'معتمد', method: 'Paymob', amount: 430, source: 'paymob' }));
    expect(r.paymob).toEqual(expect.objectContaining({ transactionId: '900001', masked: '010•••••575' }));
    expect(env.vault.bal.paymob).toBe(430);
    const o = await fresh(id);
    expect(o.depositAmount).toBe(430);
    expect(paymobConfirmBlock(o)).toBeNull();
  });

  it('books once however many times and however concurrently it is synced', async () => {
    const env = setup();
    const { id, shopifyId } = await newOrder(800);
    pay(env, shopifyId, 900002, 800);
    await Promise.all([env.svc.syncOrder(id), env.svc.syncOrder(id), env.svc.syncOrder(id)]);
    await env.svc.syncOrder(id);
    const o = await fresh(id);
    expect(o.depositReceipts.filter((x: any) => x.source === 'paymob')).toHaveLength(1);
    expect(env.vault.entries.filter((e) => e.seg === 'paymob')).toHaveLength(1);
    expect(env.vault.bal.paymob).toBe(800);
  });

  it('a second worker (another process) books it once too — the receipt id is the Paymob transaction', async () => {
    const env1 = setup(); const env2 = setup();
    const { id, shopifyId } = await newOrder(500);
    pay(env1, shopifyId, 900003, 500); pay(env2, shopifyId, 900003, 500);
    env2.vault.addSystemEntry = env1.vault.addSystemEntry; env2.vault.receiptOperationStarted = env1.vault.receiptOperationStarted;
    await Promise.all([env1.svc.syncOrder(id), env2.svc.syncOrder(id)]);
    expect((await fresh(id)).depositReceipts.filter((x: any) => x.source === 'paymob')).toHaveLength(1);
    expect(env1.vault.bal.paymob).toBe(500);
  });

  it('two bookings of the same Paymob transaction at the same instant leave ONE receipt and ONE vault entry', async () => {
    const env = setup();
    const { id } = await newOrder(600);
    const input = { receiptId: 'dr_pm_900005', amount: 600, transactionId: '900005', paymentId: 'pid900005', paymobOrderId: '1',
      feeTotal: 10, sourceType: 'wallet', masked: '010•••••575', paidAt: '2026-12-03T20:00:00', valueDate: '2026-12-06' };
    await Promise.allSettled([1, 2, 3, 4].map(() => env.receipts.bookPaymobReceipt(id, input)));
    await env.receipts.bookPaymobReceipt(id, input); // whichever lost the race is finished by the next sync
    const o = await fresh(id);
    expect(o.depositReceipts.filter((x: any) => x.id === 'dr_pm_900005')).toHaveLength(1);
    expect(o.depositReceipts[0].status).toBe('معتمد');
    expect(env.vault.entries.filter((e) => e.seg === 'paymob')).toHaveLength(1);
    expect(env.vault.bal.paymob).toBe(600);
  });

  it('test-mode payment: nothing booked, confirming is allowed', async () => {
    const env = setup();
    const { id, shopifyId } = await newOrder(2180);
    env.shopTxs.set(shopifyId, [shopTx('t1', 2180, { test: true })]);
    const res: any = await env.svc.syncOrder(id);
    expect(res.status).toBe('test');
    expect((await fresh(id)).depositReceipts).toHaveLength(0);
    expect(paymobConfirmBlock(await fresh(id))).toBeNull();
  });

  it('failed attempts only (customer then chose cash on delivery): none, allowed', async () => {
    const env = setup();
    const { id, shopifyId } = await newOrder(740, { rawData: { payment_gateway_names: ['Paymob - Native Checkout', 'Cash on Delivery (COD)'], financial_status: 'pending' } });
    env.shopTxs.set(shopifyId, [shopTx('f1', 740, { status: 'error', gateway: 'Paymob - Native Checkout' }), shopTx('', 740, { gateway: 'Cash on Delivery (COD)', status: 'pending' })]);
    const res: any = await env.svc.syncOrder(id);
    expect(res.status).toBe('none');
    expect(paymobConfirmBlock(await fresh(id))).toBeNull();
  });

  it('Paymob does not show it yet → pending (confirm stays blocked), then books when it appears', async () => {
    const env = setup();
    const { id, shopifyId } = await newOrder(430);
    env.shopTxs.set(shopifyId, [shopTx('late1', 430)]);
    expect(((await env.svc.syncOrder(id)) as any).status).toBe('pending');
    expect(paymobConfirmBlock(await fresh(id))?.code).toBe('PAYMOB_UNBOOKED');
    env.paymob.set('late1', payTx(900004, 'late1', 430));
    expect(((await env.svc.syncOrder(id)) as any).status).toBe('booked');
  });

  it.each([
    ['amount differs from Shopify', { paymob: { amount_cents: 42000 } }, 'amount-mismatch'],
    ['Paymob says test', { paymob: { is_live: false } }, 'not-live'],
    ['another store', { paymob: { order: { id: 1, merchant_order_id: 'x', data: { store_url: 'evil.myshopify.com' } } } }, 'link-mismatch'],
  ])('%s → review, nothing booked, confirm blocked', async (_l, opts, code) => {
    const env = setup();
    const { id, shopifyId } = await newOrder(430);
    pay(env, shopifyId, 901000 + seq, 430, opts as any);
    const res: any = await env.svc.syncOrder(id);
    expect(res.status).toBe('review');
    expect(res.payments[0].code).toBe(code);
    expect((await fresh(id)).depositReceipts).toHaveLength(0);
    expect(paymobConfirmBlock(await fresh(id))?.code).toBe('PAYMOB_REVIEW');
    expect(env.vault.bal.paymob).toBe(0);
  });

  it('paid more than the order (edited down before booking) → review; a partial Paymob refund then books the net', async () => {
    const env = setup();
    const { id, shopifyId } = await newOrder(380);
    pay(env, shopifyId, 900020, 430);
    const first: any = await env.svc.syncOrder(id);
    expect(first.payments[0].code).toBe('exceeds-order');
    env.paymob.get('pid900020').refunded_amount_cents = 5000;
    const second: any = await env.svc.syncOrder(id);
    expect(second.status).toBe('booked');
    expect((await receipt(id, 900020)).amount).toBe(380);
    expect(env.vault.bal.paymob).toBe(380);
  });

  it('the same Paymob payment appearing on a second order is never booked twice — review «other-order»', async () => {
    const env = setup();
    const a = await newOrder(430); const b = await newOrder(430);
    pay(env, a.shopifyId, 900025, 430);
    env.shopTxs.set(b.shopifyId, env.shopTxs.get(a.shopifyId)!);
    await env.svc.syncOrder(a.id);
    const res: any = await env.svc.syncOrder(b.id);
    expect(res.payments[0].code).toBe('other-order');
    expect((await fresh(b.id)).depositReceipts).toHaveLength(0);
    expect(env.vault.bal.paymob).toBe(430);
  });

  it('staff cannot edit, withdraw or reject a Paymob deposit', async () => {
    const env = setup();
    const { id, shopifyId } = await newOrder(430);
    pay(env, shopifyId, 900030, 430);
    await env.svc.syncOrder(id);
    const staff = { id: 's', username: 's', name: 's', isAdmin: false };
    await expect(env.receipts.withdraw(id, 'dr_pm_900030', staff)).rejects.toThrow(/Paymob/);
    await expect(env.receipts.reject(id, 'dr_pm_900030', { ...staff, isAdmin: true })).rejects.toThrow();
  });
});

describe('refunds — pending order', () => {
  it('a partial refund at Paymob lowers the deposit once (crash-safe), the vault pays it from Paymob', async () => {
    const env = setup();
    const { id, shopifyId } = await newOrder(430);
    pay(env, shopifyId, 900040, 430);
    await env.svc.syncOrder(id);
    env.paymob.get('pid900040').refunded_amount_cents = 10000;
    await env.svc.refreshPayment('900040');
    await env.svc.refreshPayment('900040');
    expect((await receipt(id, 900040)).amount).toBe(330);
    expect(env.vault.bal.paymob).toBe(330);
    expect((await payment(900040)).refundState).toBe('matched');
  });

  it('a reduction left half-done by a crash is finished with its own amount, never twice', async () => {
    const env = setup();
    const { id, shopifyId } = await newOrder(430);
    pay(env, shopifyId, 900041, 430);
    await env.svc.syncOrder(id);
    // simulate: intent recorded + vault written, then the process died before the amount changed
    await M.order.updateOne({ _id: id, 'depositReceipts.id': 'dr_pm_900041' }, { $push: { 'depositReceipts.$.paymobReductions': { key: 'c10000', amount: 100, state: 'booking', at: '', vaultTxNo: '' } } });
    await env.vault.addSystemEntry(-100, 'Paymob', 'x', '', 'إلغاء', '', {}, '', { receiptId: 'dr_pm_900041~c10000' });
    env.paymob.get('pid900041').refunded_amount_cents = 10000;
    expect(paymobConfirmBlock(await fresh(id))?.code).toBe('PAYMOB_BUSY');
    await env.svc.refreshPayment('900041');
    expect((await receipt(id, 900041)).amount).toBe(330);
    expect(env.vault.bal.paymob).toBe(330);
    expect(env.vault.entries.filter((e) => e.seg === 'paymob' && e.amount === -100)).toHaveLength(1);
  });

  it('a restore / live sync that drops the booked payment from the order: detected, never trusted, booked again', async () => {
    const env = setup();
    const { id, shopifyId } = await newOrder(430);
    pay(env, shopifyId, 900091, 430);
    await env.svc.syncOrder(id);
    expect((await receipt(id, 900091)).status).toBe('معتمد');
    // The order and its vault entries come back from a copy that never had the payment.
    await M.order.updateOne({ _id: id }, { $set: { depositReceipts: [] } });
    await M.payment.updateOne({ _id: '900091' }, { $set: { nextCheckAt: new Date(0).toISOString() } });
    await env.svc.refreshPayment('900091');
    expect((await payment(900091)).state).toBe('booking');
    expect((await fresh(id)).paymob.status).toBe('pending');           // the confirm guard holds the order meanwhile
    expect(paymobConfirmBlockFor(await fresh(id))).toBe('PAYMOB_UNBOOKED');
    await env.svc.syncOrder(id);
    expect((await receipt(id, 900091)).status).toBe('معتمد');
    expect((await payment(900091)).state).toBe('booked');
    expect((await fresh(id)).paymob.status).toBe('booked');
  });

  it('«سجل الدفعة»: every step in order — paid, verified, booked, refunded here, due at Paymob (once), refunded by Paymob', async () => {
    const env = setup();
    const { id, shopifyId } = await newOrder(430);
    pay(env, shopifyId, 900095, 430);
    await env.svc.syncOrder(id);
    await env.receipts.settleOnCancel(id, 'admin', 'طلب وهمي / بيانات غير صحيحة');
    for (let i = 0; i < 3; i++) { await M.payment.updateOne({ _id: '900095' }, { $set: { nextCheckAt: new Date(0).toISOString() } }); await env.svc.refreshPayment('900095'); }
    env.paymob.get('pid900095').refunded_amount_cents = 43000;
    await env.svc.refreshPayment('900095');
    const log = await env.svc.paymentLog({ orderId: id });
    const kinds = log.events.map((e: any) => e.kind);
    expect(kinds[0]).toBe('paid');
    for (const k of ['verified', 'booked', 'refunded-books', 'refund-due', 'paymob-refunded']) expect(kinds).toContain(k);
    expect(kinds.filter((k: string) => k === 'refund-due')).toHaveLength(1);           // not once per hourly check
    expect(kinds.indexOf('booked')).toBeLessThan(kinds.indexOf('refunded-books'));
    expect(log.events.find((e: any) => e.kind === 'refunded-books')).toEqual(expect.objectContaining({ amount: 430, by: 'admin', note: 'طلب وهمي / بيانات غير صحيحة' }));
    expect(log.events.find((e: any) => e.kind === 'paymob-refunded').amount).toBe(430);
    const sorted = [...log.events].sort((a: any, b: any) => a.at.localeCompare(b.at));
    expect(log.events).toEqual(sorted);
  });

  it('a full refund at Paymob refunds the receipt (status مُسترد)', async () => {
    const env = setup();
    const { id, shopifyId } = await newOrder(430);
    pay(env, shopifyId, 900042, 430);
    await env.svc.syncOrder(id);
    env.paymob.get('pid900042').refunded_amount_cents = 43000;
    await env.svc.refreshPayment('900042');
    expect((await receipt(id, 900042)).status).toBe('مُسترد');
    expect(env.vault.bal.paymob).toBe(0);
    expect((await payment(900042)).refundState).toBe('matched');
    // A refund made in the Paymob dashboard shows in the system: every admin is told, once.
    expect(env.notices).toHaveLength(2);
    expect(env.notices[0]).toEqual(expect.objectContaining({ fromName: 'نظام Paymob', txId: 'paymob:900042', commentId: 0 }));
    expect(env.notices[0].commentText).toContain('استردّت Paymob 430.00 ج للعميل');
    expect(env.notices[0].commentText).toContain('سُجّل الاسترداد في الحسابات تلقائيًا');
    await env.svc.refreshPayment('900042');
    await Promise.all([env.svc.refreshPayment('900042'), env.svc.refreshPayment('900042')]);
    expect(env.notices).toHaveLength(2);
  });

  it('cancelling here refunds the deposit now and shows «due at Paymob» until Paymob actually refunds', async () => {
    const env = setup();
    const { id, shopifyId } = await newOrder(430);
    pay(env, shopifyId, 900043, 430);
    await env.svc.syncOrder(id);
    await env.receipts.settleOnCancel(id, 'admin', 'العميل ألغى');
    await env.svc.refreshPayment('900043');
    expect(await payment(900043)).toEqual(expect.objectContaining({ refundState: 'due-at-paymob', systemRefunded: 430 }));
    expect(env.vault.bal.paymob).toBe(0);
    expect(env.notices).toHaveLength(0);
    env.paymob.get('pid900043').refunded_amount_cents = 43000;
    await env.svc.refreshPayment('900043');
    expect((await payment(900043)).refundState).toBe('matched');
    expect(env.vault.bal.paymob).toBe(0);
    expect(env.notices.map((n) => n.commentText)).toEqual(Array(2).fill(expect.stringContaining('مطابق لما سُجّل في الحسابات')));
  });
});

describe('confirmed orders', () => {
  async function confirmed(env: ReturnType<typeof setup>, total: number, paid: number, txId: number, over: Record<string, unknown> = {}) {
    const { id, shopifyId } = await newOrder(total);
    pay(env, shopifyId, txId, paid);
    await env.svc.syncOrder(id);
    const rid = `dr_pm_${txId}`;
    await M.order.updateOne({ _id: id }, { $set: { status: 'approved' } });
    const tx = await M.tx.create({
      date: '2026-12-03', type: 'مبيعات', ref: (await fresh(id)).ref, client: 'Mohamed Fares', items: [{ code: 'C1', name: 'سجادة', qty: 1, price: total, total }],
      total, employee: 'x', deposit: paid, remaining: Math.max(0, total - paid), depMethod: 'Paymob', shopifyOrderId: shopifyId,
      deposits: [{ id: rid, amount: paid, method: 'Paymob', source: 'deposit-receipt', receiptId: rid }], ...over,
    });
    return { id, shopifyId, txId: String(tx._id) };
  }

  it('edited down after confirming: Paymob refunds the excess → booked as an overpayment refund via Paymob, once', async () => {
    const env = setup();
    const c = await confirmed(env, 430, 430, 900050);
    await M.tx.updateOne({ _id: c.txId }, { $set: { total: 380 } });
    env.paymob.get('pid900050').refunded_amount_cents = 5000;
    await env.svc.refreshPayment('900050');
    await env.svc.refreshPayment('900050');
    const tx: any = await M.tx.findById(c.txId).lean();
    const moves = tx.creditMoves.filter((m: any) => m.kind === 'refund' && m.status === 'completed' && m.method === 'Paymob');
    expect(moves).toHaveLength(1);
    expect(moves[0].amount).toBe(50);
    expect(env.vault.bal.paymob).toBe(380);
    expect((await payment(900050)).refundState).toBe('matched');
  });

  it('a return refunded in the Paymob dashboard and booked «Paymob» on the after-sales case matches — no review', async () => {
    const env = setup();
    const c = await confirmed(env, 430, 430, 900082);
    await M.tx.db.collection('returnrequests').insertOne({ originalTransactionId: c.txId, workflow: { refund: { method: 'Paymob', amount: 430, reference: 'RF-1' } } });
    env.paymob.get('pid900082').refunded_amount_cents = 43000;
    await env.svc.refreshPayment('900082');
    const p = await payment(900082);
    expect(p).toEqual(expect.objectContaining({ refundState: 'matched', systemRefunded: 430, review: null }));
    expect(env.notices[0].commentText).toContain('مطابق لما سُجّل في الحسابات');
    // A case refunded from another vault is not Paymob money: Paymob's refund would still need a person.
    const d = await confirmed(env, 430, 430, 900083);
    await M.tx.db.collection('returnrequests').insertOne({ originalTransactionId: d.txId, workflow: { refund: { method: 'كاش', amount: 430, reference: 'RF-2' } } });
    env.paymob.get('pid900083').refunded_amount_cents = 43000;
    await env.svc.refreshPayment('900083');
    expect((await payment(900083)).review?.code).toBe('refund-unbooked');
  });

  it('a refund larger than the overpayment is never guessed — it becomes a review item', async () => {
    const env = setup();
    await confirmed(env, 430, 430, 900051);
    env.paymob.get('pid900051').refunded_amount_cents = 43000;
    await env.svc.refreshPayment('900051');
    const p = await payment(900051);
    expect(p.refundState).toBe('unbooked');
    expect(p.review.code).toBe('refund-unbooked');
    expect(env.vault.bal.paymob).toBe(430);
    expect(env.notices).toHaveLength(2);
    expect(env.notices[0].commentText).toContain('ولم يُسجَّل في الحسابات بعد');
  });

  it('a cancelled sale counts its deposit line as refunded (less shipping kept in Paymob after a failed delivery)', async () => {
    const env = setup();
    await confirmed(env, 430, 430, 900052, { cancelled: true, failedDelivery: { shipRetained: 60 } });
    await env.svc.refreshPayment('900052');
    expect(await payment(900052)).toEqual(expect.objectContaining({ systemRefunded: 370, refundState: 'due-at-paymob' }));
    env.paymob.get('pid900052').refunded_amount_cents = 37000;
    await env.svc.refreshPayment('900052');
    expect((await payment(900052)).refundState).toBe('matched');
  });

  it('confirmed before the payment was booked → review; «سجّلها على الفاتورة» adds it as a deposit and lowers the remaining', async () => {
    const env = setup();
    const { id, shopifyId } = await newOrder(430, { status: 'approved' });
    const tx = await M.tx.create({ date: '2026-12-03', type: 'مبيعات', ref: (await fresh(id)).ref, client: 'x', total: 430, employee: 'x',
      items: [{ code: 'C1', name: 'سجادة', qty: 1, price: 430, total: 430 }], deposit: 0, remaining: 430, shopifyOrderId: shopifyId, deposits: [] });
    pay(env, shopifyId, 900053, 430);
    const res: any = await env.svc.syncOrder(id);
    expect(res.payments[0].code).toBe('confirmed-unbooked');
    await env.svc.bookOnInvoice('900053', 'المدير');
    const t: any = await M.tx.findById(tx._id).lean();
    expect(t.deposit).toBe(430);
    expect(t.remaining).toBe(0);
    expect(env.vault.bal.paymob).toBe(430);
    await env.svc.bookOnInvoice('900053', 'المدير').catch(() => undefined);
    expect(env.vault.bal.paymob).toBe(430);
  });

  it('refuses to book on an invoice whose Bosta shipment already carries the COD', async () => {
    const env = setup();
    const { id, shopifyId } = await newOrder(430, { status: 'approved' });
    await M.tx.create({ date: '2026-12-03', type: 'مبيعات', ref: (await fresh(id)).ref, client: 'x', total: 430, employee: 'x',
      items: [{ code: 'C1', name: 'سجادة', qty: 1, price: 430, total: 430 }], deposit: 0, remaining: 430, shopifyOrderId: shopifyId, deposits: [],
      bostaOrderId: 'B1', bostaStatus: 'CREATED' });
    pay(env, shopifyId, 900054, 430);
    await env.svc.syncOrder(id);
    await expect(env.svc.bookOnInvoice('900054', 'المدير')).rejects.toThrow(/بوسطة/);
    expect(env.vault.bal.paymob).toBe(0);
  });

  it('order cancelled before booking → review; closes once Paymob refunds in full', async () => {
    const env = setup();
    const { id, shopifyId } = await newOrder(430, { cancelled: true });
    pay(env, shopifyId, 900055, 430);
    const res: any = await env.svc.syncOrder(id);
    expect(res.payments[0].code).toBe('order-cancelled');
    env.paymob.get('pid900055').refunded_amount_cents = 43000;
    await env.svc.refreshPayment('900055');
    expect((await payment(900055)).state).toBe('closed');
    expect(env.vault.bal.paymob).toBe(0);
  });
});

describe('fees and payouts', () => {
  it('one expense per finished day, one line per payment; never twice; a late payment gets its own row', async () => {
    const env = setup();
    await M.payment.deleteMany({});
    await M.payment.create([
      { _id: '1', paymentId: 'a', amount: 430, feeTotal: 16.91, feeBase: 14.83, feeVat: 2.08, day: '2026-12-01', ref: '1', state: 'booked' },
      { _id: '2', paymentId: 'b', amount: 1000, feeTotal: 34.77, feeBase: 30.5, feeVat: 4.27, day: '2026-12-01', ref: '2', state: 'booked' },
      { _id: '3', paymentId: 'c', amount: 200, feeTotal: 9.69, feeBase: 8.5, feeVat: 1.19, day: '2026-12-02', ref: '3', state: 'booked' },
    ]);
    const a = await env.svc.bookFees('2026-12-03');
    expect(a).toEqual({ days: 2, total: 61.37 });
    const rows: any[] = await M.expense.find({ category: PAYMOB_FEE_CATEGORY }).lean();
    expect(rows).toHaveLength(2);
    const d1 = rows.find((r) => r.date === '2026-12-01');
    expect(d1.amount).toBe(51.68);
    expect(d1.descItems).toHaveLength(2);
    expect(d1.account).toBe('Paymob');
    expect((await env.svc.bookFees('2026-12-03')).days).toBe(0);
    await M.payment.create({ _id: '4', paymentId: 'd', amount: 100, feeTotal: 6.55, day: '2026-12-01', ref: '4', state: 'booked' });
    await env.svc.bookFees('2026-12-03');
    expect(await M.expense.countDocuments({ category: PAYMOB_FEE_CATEGORY, date: '2026-12-01' })).toBe(2);
    expect(env.vault.bal.paymob).toBe(r2(-(51.68 + 9.69 + 6.55)));
  });

  it('a payout moves money from Paymob to the bank, ties its payments, refuses them twice, and can be reversed', async () => {
    const env = setup();
    await M.payment.deleteMany({}); await M.payout.deleteMany({});
    await M.payment.create([
      { _id: '11', paymentId: 'p1', amount: 430, feeTotal: 16.91, paymobRefunded: 0, valueDate: '2026-12-06', state: 'booked' },
      { _id: '12', paymentId: 'p2', amount: 1000, feeTotal: 34.77, paymobRefunded: 100, valueDate: '2026-12-06', state: 'booked' },
      { _id: '13', paymentId: 'p3', amount: 500, feeTotal: 20, paymobRefunded: 0, valueDate: '2026-12-09', state: 'booked' },
    ]);
    const pv = await env.svc.payoutPreview('2026-12-06');
    expect(pv.payments).toHaveLength(2);
    expect(pv.expected).toBe(1278.32);
    const po: any = await env.svc.postPayout({ date: '2026-12-06', amount: 1270, reference: 'BNK-1', bookDifference: true }, 'المدير');
    expect(po).toEqual(expect.objectContaining({ _id: 'PMO-0001', expected: 1278.32, difference: 8.32, status: 'posted' }));
    expect(env.vault.bal.bank).toBe(1270);
    expect(await M.payment.countDocuments({ payoutId: 'PMO-0001' })).toBe(2);
    expect((await env.svc.payoutPreview('2026-12-06')).payments).toHaveLength(0);
    await expect(env.svc.postPayout({ date: '2026-12-06', amount: 10, paymentIds: ['11'] }, 'x')).rejects.toThrow();
    await expect(env.svc.reversePayout('PMO-0001', 'x')).rejects.toThrow(/فرق/);
    const po2: any = await env.svc.postPayout({ date: '2026-12-09', amount: 480, paymentIds: ['13'] }, 'x');
    await env.svc.reversePayout(po2._id, 'x');
    expect((await M.payment.findById('13').lean() as any).payoutId).toBe('');
  });
});

describe('keys from Settings ← Integrations ← Paymob', () => {
  it('a key Paymob refuses is never saved; a good one is saved, the old token dropped, and never returned', async () => {
    const env = setup();
    await expect(env.svc.saveCredentials({ apiKey: 'bad' + 'x'.repeat(60) }, 'admin')).rejects.toThrow(/رفضت/);
    expect(env.settings.savePaymobCredentials).not.toHaveBeenCalled();
    await expect(env.svc.saveCredentials({ apiKey: 'short' }, 'admin')).rejects.toThrow(/غير مكتمل/);
    const st: any = await env.svc.saveCredentials({ apiKey: 'g'.repeat(272), hmacSecret: 'h'.repeat(32) }, 'admin');
    expect(env.api.forget).toHaveBeenCalled();
    expect(st).toEqual(expect.objectContaining({ configured: true, source: 'settings', hmacSet: true }));
    expect(JSON.stringify(st)).not.toContain('g'.repeat(40));
  });

  it('clearing the key with none left on the server switches automatic booking off', async () => {
    const env = setup();
    env.flags.paymobEnabled = true;
    await env.svc.saveCredentials({ apiKey: '' }, 'admin');
    expect(env.flags.paymobEnabled).toBe(false);
    expect((await env.svc.config()).configured).toBe(false);
    await expect(env.svc.setEnabled(true, 'admin')).rejects.toThrow(/مفتاح/);
  });

  it('settings status is about the connection only — no money', async () => {
    const env = setup();
    const st: any = await env.svc.settingsStatus();
    expect(Object.keys(st).sort()).toEqual(['configured', 'enabled', 'hmacSet', 'lastCheckedAt', 'source']);
  });
});
function round2x(n: number) { return Math.round(n * 100) / 100; }
