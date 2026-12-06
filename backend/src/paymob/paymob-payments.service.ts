import { BadRequestException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, Optional, forwardRef } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import { Model } from 'mongoose';
import * as crypto from 'crypto';
import { ShopifyOrder, ShopifyOrderDocument } from '../shopify/schemas/shopify-order.schema';
import { Transaction, TransactionDocument } from '../transactions/schemas/transaction.schema';
import { Expense, ExpenseDocument } from '../expenses/schemas/expense.schema';
import { ShopifyAdminService } from '../shopify/shopify-admin.service';
import { DepositReceiptsService } from '../shopify/deposit-receipts.service';
import { DEPOSIT_VAULT_METHODS } from '../shopify/deposit-receipts.util';
import { VaultService } from '../vault/vault.service';
import { SettingsService } from '../settings/settings.service';
import { ExpensesService } from '../expenses/expenses.service';
import { OrderCreditService } from '../transactions/order-credit.service';
import { PresenceGateway } from '../auth/presence.gateway';
import { MentionsService } from '../mentions/mentions.service';
import { UsersService } from '../users/users.service';
import { reconcile } from '../shared/payment-reconciliation.util';
import { PAYMOB_METHOD, resolveVaultSegmentFromPaymentMethod } from '../vault/vault-segment.util';
import { PaymobApiError, PaymobApiService } from './paymob-api.service';
import {
  PaymobFeeDay, PaymobFeeDayDocument, PaymobPayment, PaymobPaymentDocument, PaymobPayout, PaymobPayoutDocument,
} from './schemas/paymob-payment.schema';
import {
  PAYMOB_TOLERANCE, PaymobFacts, ShopifyPaymobPayment, arDayLabel, cairoDayOf, expectedPayout, feeLine,
  nextPaymobCheck, orderMentionsPaymob, paymobFacts, paymobNetPaid, paymobReceiptId, refundNoticeText, refundState, round2,
  shopifyPaymobPayments, verifyPaymobPayment,
} from './paymob.util';

/** Paymob's local timestamps («2026-12-03T20:28:16.26», Cairo, no zone) → an ISO instant. */
function cairoLocalIso(s: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/.exec(String(s || ''));
  if (!m) return '';
  if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(String(s))) return new Date(s).toISOString();
  const asUtc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Cairo', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new Date(asUtc)).reduce((o: any, p) => (o[p.type] = p.value, o), {});
  const cairoAsUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second);
  return new Date(asUtc - (cairoAsUtc - asUtc)).toISOString();
}

/** The expense category of every Paymob fee (and payout difference). ⚠ Stored value — never rename. */
export const PAYMOB_FEE_CATEGORY = 'رسوم الدفع الإلكتروني';
const PAYOUT_SOURCE = 'تحويل Paymob';
const SYSTEM = 'Paymob';
/** A payment Paymob does not show yet is retried for this long before it becomes a review item. */
const NOT_FOUND_GRACE_MS = 6 * 3_600_000;

const nowIso = () => new Date().toISOString();
const cairoToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

type Outcome = { state: 'booked' | 'closed' | 'pending' | 'review'; code?: string; message?: string };

/**
 * Paymob online payments → ordinary deposits, refunds, fees and payouts. See CLAUDE.md
 * «Paymob — Online Payments as Deposits» for every scenario this handles.
 *
 * The rules this service never breaks:
 *  1. Money is booked only after Paymob itself confirms it (success, live, same amount, same link,
 *     this store). Shopify's own flags are only the trigger.
 *  2. Each Paymob transaction is ONE record (`_id` = its id) and ONE receipt (`dr_pm_<id>`); every
 *     write is conditional or keyed, so syncs, retries, the webhook and the sweep can overlap.
 *  3. A refund is booked from what Paymob reports (cumulative), compared with what our books already
 *     show (cancellation, overpayment refund, partial refund) — never twice, never guessed.
 *  4. Nothing here edits an order's value, cancels an order or refunds a customer at Paymob.
 */
@Injectable()
export class PaymobPaymentsService {
  private readonly logger = new Logger(PaymobPaymentsService.name);
  private readonly locks = new Map<string, Promise<unknown>>();
  private sweepRunning = false;

  constructor(
    @InjectModel(PaymobPayment.name) private readonly paymentModel: Model<PaymobPaymentDocument>,
    @InjectModel(PaymobPayout.name) private readonly payoutModel: Model<PaymobPayoutDocument>,
    @InjectModel(PaymobFeeDay.name) private readonly feeDayModel: Model<PaymobFeeDayDocument>,
    @InjectModel(ShopifyOrder.name) private readonly orderModel: Model<ShopifyOrderDocument>,
    @InjectModel(Transaction.name) private readonly txModel: Model<TransactionDocument>,
    @InjectModel(Expense.name) private readonly expenseModel: Model<ExpenseDocument>,
    private readonly api: PaymobApiService,
    private readonly shopifyAdmin: ShopifyAdminService,
    private readonly receipts: DepositReceiptsService,
    private readonly vault: VaultService,
    private readonly settings: SettingsService,
    private readonly expenses: ExpensesService,
    @Inject(forwardRef(() => OrderCreditService)) private readonly credit: OrderCreditService,
    @Optional() private readonly presence?: PresenceGateway,
    @Optional() private readonly mentions?: MentionsService,
    @Optional() private readonly users?: UsersService,
  ) {}

  // ── configuration ────────────────────────────────────────────────────────────────────────────
  async config() {
    const [s, cred]: any[] = await Promise.all([this.settings.getSettings(), this.settings.getPaymobCredentials()]);
    return {
      configured: !!cred.apiKey, source: cred.source, hmacSet: !!cred.hmacSecret,
      enabled: s?.paymobEnabled === true, balance: round2(Number(s?.vaultPaymob) || 0),
    };
  }

  /**
   * Settings ← Integrations ← Paymob: the CONNECTION only — the switch, where the key comes from, the last
   * check. ⚠ No money here (owner, Dec 3, 2026): amounts, fees and payouts live in Vault ← Paymob.
   */
  async settingsStatus(): Promise<any> {
    const [s, cred]: any[] = await Promise.all([this.settings.getSettings(), this.settings.getPaymobCredentials()]);
    const lastChecked: any = await this.paymentModel.findOne({ checkedAt: { $ne: '' } }).sort({ checkedAt: -1 }).select('checkedAt').lean().exec();
    return {
      configured: !!cred.apiKey, source: cred.source, hmacSet: !!cred.hmacSecret,
      enabled: s?.paymobEnabled === true, lastCheckedAt: lastChecked?.checkedAt || '',
    };
  }

  /**
   * Saves keys typed in Settings. The API key is tested with Paymob BEFORE it is stored, so a wrong or
   * half-copied key is never saved. '' clears a key (then the server environment is used, if any);
   * with no key left the automatic booking is switched off.
   */
  async saveCredentials(input: { apiKey?: string; hmacSecret?: string }, by: string) {
    const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : undefined;
    const hmacSecret = typeof input.hmacSecret === 'string' ? input.hmacSecret.trim() : undefined;
    if (apiKey === undefined && hmacSecret === undefined) throw new BadRequestException('لا يوجد ما يُحفظ');
    if (apiKey) {
      if (apiKey.length < 40 || /\s/.test(apiKey)) throw new BadRequestException('مفتاح API غير مكتمل — انسخه كاملًا من لوحة Paymob ← الإعدادات ← مفاتيح API');
      const ping = await this.api.ping(apiKey);
      if (!ping.ok) throw new BadRequestException(ping.message);
    }
    if (hmacSecret && (hmacSecret.length < 16 || /\s/.test(hmacSecret))) throw new BadRequestException('مفتاح HMAC غير مكتمل');
    await this.settings.savePaymobCredentials({ apiKey, hmacSecret });
    this.api.forget();
    if (apiKey === '' && !(await this.api.isConfigured())) await this.settings.setPaymobEnabled(false);
    this.logger.log(`Paymob keys ${apiKey === '' ? 'cleared' : 'saved'} by ${by}`);
    return this.settingsStatus();
  }

  async enabled(): Promise<boolean> {
    if (!(await this.api.isConfigured())) return false;
    const s: any = await this.settings.getSettings();
    return s?.paymobEnabled === true;
  }

  async setEnabled(enabled: boolean, by: string) {
    if (enabled && !(await this.api.isConfigured())) throw new BadRequestException('أضف مفتاح Paymob أولًا من الإعدادات ← التكاملات ← Paymob');
    if (enabled) {
      const ping = await this.api.ping();
      if (!ping.ok) throw new BadRequestException(ping.message);
    }
    await this.settings.setPaymobEnabled(!!enabled);
    this.logger.log(`Paymob integration ${enabled ? 'enabled' : 'disabled'} by ${by}`);
    return this.config();
  }

  async testConnection(candidate?: string) {
    if (candidate) return this.api.ping(candidate);
    if (!(await this.api.isConfigured())) return { ok: false, message: 'مفتاح Paymob غير مضبوط' };
    return this.api.ping();
  }

  /** Every host the Shopify store answers to (see ShopifyAdminService.getShopHosts); [] = unknown. */
  private async storeHosts(): Promise<string[]> {
    try { return await this.shopifyAdmin.getShopHosts(); } catch { return []; }
  }

  private emit(orderId: string) {
    try { this.presence?.emitEvent('paymob:changed', { orderId }); } catch { /* live refresh only */ }
  }

  /** One sync per order at a time in this process (the DB writes are safe anyway; this saves API calls). */
  private async locked<T>(key: string, fn: () => Promise<T>): Promise<T> {
    while (this.locks.has(key)) { try { await this.locks.get(key); } catch { /* the other run's error is its own */ } }
    const run = fn();
    this.locks.set(key, run);
    try { return await run; } finally { this.locks.delete(key); }
  }

  // ── detection + booking ──────────────────────────────────────────────────────────────────────
  /** Webhook trigger: never throws, never blocks the webhook. */
  queueFromWebhook(rawOrder: any): void {
    if (!rawOrder?.id || !orderMentionsPaymob(rawOrder)) return;
    setTimeout(() => {
      this.enabled().then((on) => (on ? this.syncByShopifyId(String(rawOrder.id), 'webhook') : null))
        .catch((e) => this.logger.warn(`Paymob webhook sync ${rawOrder.id}: ${(e as Error).message}`));
    }, 3000);
  }

  async syncByShopifyId(shopifyId: string, by: string) {
    const order = await this.orderModel.findOne({ shopifyId: String(shopifyId) }).select('_id').lean().exec();
    if (!order) return null;
    return this.syncOrder(String(order._id), { by });
  }

  /**
   * Reads the order's payments from Shopify, confirms each with Paymob and books the live ones.
   * Writes `order.paymob` (the state the confirm guard reads). Returns that state.
   */
  async syncOrder(orderId: string, opts: { by?: string; force?: boolean } = {}) {
    if (!(await this.api.isConfigured())) throw new BadRequestException('مفتاح Paymob غير مضبوط — أضفه من الإعدادات ← التكاملات ← Paymob');
    if (!opts.force && !(await this.enabled())) return { skipped: true, reason: 'disabled' };
    return this.locked(`order:${orderId}`, () => this.syncOrderNow(orderId, opts.by || SYSTEM));
  }

  private async syncOrderNow(orderId: string, by: string) {
    const order = await this.orderModel.findById(orderId).lean().exec();
    if (!order) throw new NotFoundException('الأوردر غير موجود');
    if (!order.shopifyId) return { status: 'none' };
    const prev: any = (order as any).paymob || {};
    const read = await this.shopifyAdmin.getOrderTransactions(String(order.shopifyId));
    if (!read.success) {
      // Shopify unreachable: keep what we knew; a never-checked paid order stays guarded by the raw signal.
      await this.setOrderState(order, { ...prev, lastError: read.error || 'تعذّر قراءة Shopify', checkedAt: nowIso() });
      return { status: prev.status || '', error: read.error };
    }
    const sum = shopifyPaymobPayments(read.transactions || []);
    const base = { failedAttempts: sum.failedAttempts, tests: sum.tests.length, checkedAt: nowIso(), lastError: '' };

    if (!sum.live.length) {
      const status = prev.status === 'dismissed' ? 'dismissed' : sum.pending.length ? 'pending' : sum.tests.length ? 'test' : 'none';
      const message = status === 'test' ? 'دفعة تجريبية في وضع الاختبار — ليست مالًا حقيقيًا'
        : status === 'pending' ? 'دفعة Paymob ما زالت قيد التأكيد من العميل' : status === 'none' ? (sum.failedAttempts ? 'محاولات دفع لم تكتمل — لا توجد دفعة' : '') : prev.message || '';
      if (status === 'pending' && !prev.pendingSince) (base as any).pendingSince = nowIso();
      await this.setOrderState(order, { ...prev, ...base, status, message, payments: [] });
      return { status, message };
    }

    const results: Array<Outcome & { paymentId: string; amount: number }> = [];
    for (const p of sum.live) {
      let r: Outcome;
      try { r = await this.processPayment(order, p, prev, by); }
      catch (e) {
        const msg = e instanceof PaymobApiError ? e.message : (e as Error)?.message || 'خطأ غير متوقع';
        this.logger.warn(`Paymob payment ${p.paymentId} on #${order.ref}: ${msg}`);
        r = { state: 'pending', code: 'retry', message: msg };
      }
      results.push({ ...r, paymentId: p.paymentId, amount: p.amount });
    }
    const review = results.find((r) => r.state === 'review');
    const pending = results.find((r) => r.state === 'pending');
    const status = review ? 'review' : pending ? 'pending' : 'booked';
    const message = review?.message || pending?.message || (results.some((r) => r.state === 'booked') ? 'مدفوع عبر Paymob — سُجّلت الدفعة' : 'استُردّت الدفعة بالكامل');
    const pendingSince = status === 'pending' ? prev.pendingSince || nowIso() : '';
    await this.setOrderState(order, {
      ...base, status, message, code: review?.code || pending?.code || '', pendingSince,
      payments: results.map((r) => ({ paymentId: r.paymentId, amount: r.amount, state: r.state, code: r.code || '' })),
    });
    return { status, message, payments: results };
  }

  private async setOrderState(order: any, state: Record<string, any>) {
    await this.orderModel.updateOne({ _id: order._id }, { $set: { paymob: state } }).exec();
    this.emit(String(order._id));
  }

  private async processPayment(order: any, p: ShopifyPaymobPayment, prev: any, by: string): Promise<Outcome> {
    if (!p.paymentId) return { state: 'review', code: 'no-link', message: 'دفعة Shopify بلا رقم ربط مع Paymob' };
    let existing: any = await this.paymentModel.findOne({ paymentId: p.paymentId }).lean().exec();
    if (existing && existing.shopifyOrderId && existing.shopifyOrderId !== String(order._id)) {
      return { state: 'review', code: 'other-order', message: `الدفعة نفسها مسجّلة على طلب آخر (#${existing.ref})` };
    }
    // ⚠ «booked» here but the order no longer holds the payment: a backup restore / live sync replaced the order (and
    // the vault entries) while this record survived. Trusting the record would let the order be confirmed with the full
    // amount still to collect — Bosta would charge a customer who already paid. Book it again (pending order) or send
    // it to review (confirmed order) through the normal path below.
    if (existing && existing.state === 'booked' && await this.receiptMissing(existing, order)) {
      existing = await this.paymentModel.findOneAndUpdate({ _id: existing._id, state: 'booked' }, {
        $set: { state: 'booking', bookedAmount: 0, systemRefunded: 0, refundState: 'none', review: null },
        $push: { history: { at: nowIso(), action: 'receipt-missing', note: 'الدفعة غير موجودة على الطلب (استرجاع نسخة؟) — يُعاد تسجيلها' } },
      }, { new: true }).lean().exec() || existing;
    }
    if (existing && (existing.state === 'booked' || existing.state === 'closed')) {
      // Already booked — make sure the refund side is current (cheap: only when due).
      if (!existing.nextCheckAt || Date.parse(existing.nextCheckAt) <= Date.now()) await this.refreshPayment(existing._id).catch(() => undefined);
      const fresh = await this.paymentModel.findById(existing._id).lean().exec();
      if (fresh?.review) return { state: 'review', code: fresh.review.code, message: fresh.review.message };
      return { state: existing.state as Outcome['state'] };
    }

    const raw = existing ? await this.api.byTransactionId(existing._id) : await this.api.byMerchantOrderId(p.paymentId);
    const f = raw ? paymobFacts(raw) : null;
    const verdict = verifyPaymobPayment(p, f, await this.storeHosts());
    if (!verdict.ok) {
      const since = Date.parse(prev.pendingSince || '') || Date.now();
      const overdue = Date.now() - since > NOT_FOUND_GRACE_MS;
      const code = verdict.code || 'not-success';
      const message = verdict.message || 'Paymob لا تؤكد هذه الدفعة';
      if (verdict.retry && !overdue) return { state: 'pending', code, message };
      if (f) await this.upsertPayment(order, p, f, 'review', { code, message, at: nowIso() });
      return { state: 'review', code, message };
    }
    const facts = f as PaymobFacts;
    const doc = await this.upsertPayment(order, p, facts, existing?.state === 'review' ? 'booking' : (existing?.state || 'booking'), null);
    return this.bookPayment(order, doc, facts, by);
  }

  private async upsertPayment(order: any, p: ShopifyPaymobPayment, f: PaymobFacts, state: string, review: any) {
    const set: Record<string, any> = {
      paymentId: p.paymentId, paymobOrderId: f.paymobOrderId, shopifyOrderId: String(order._id), shopifyId: String(order.shopifyId || ''),
      ref: String(order.ref || '').replace(/^#+/, ''), client: order.client || '', amount: f.amount, currency: f.currency || 'EGP',
      feeTotal: f.feeTotal, feeBase: f.feeBase, feeVat: f.feeVat, sourceType: f.sourceType, masked: f.masked,
      paidAt: f.paidAt, day: cairoDayOf(f.paidAt), valueDate: f.valueDate, isSettled: f.isSettled,
      paymobRefunded: f.refunded, checkedAt: nowIso(), state, review,
      integrationId: f.integrationId, otherReference: f.otherReference, payerName: f.payerName, cardBrand: f.cardBrand, issuerBank: f.issuerBank,
    };
    try {
      return await this.paymentModel.findOneAndUpdate(
        { _id: f.transactionId, state: { $nin: ['booked', 'closed'] } },
        { $set: set, $setOnInsert: { _id: f.transactionId }, $push: { history: { at: nowIso(), action: review ? 'review' : 'verified', note: review?.message || '' } } },
        { upsert: true, new: true },
      ).lean().exec() as any;
    } catch (e: any) {
      if (e?.code !== 11000) throw e;
      return this.paymentModel.findById(f.transactionId).lean().exec() as any;
    }
  }

  /** The order (pending: its receipt; confirmed: its sale's deposit line) no longer carries this booked payment. */
  private async receiptMissing(p: any, order: any): Promise<boolean> {
    const rid = p.receiptId || paymobReceiptId(p._id);
    if (!order || order.cancelled) return false;
    if (order.status === 'pending') return !(order.depositReceipts || []).some((r: any) => r.id === rid);
    if (!order.shopifyId) return false;
    const tx: any = await this.txModel.findOne({ shopifyOrderId: String(order.shopifyId), type: 'مبيعات' }).select('_id cancelled deposits.receiptId').lean().exec();
    return !!tx && !tx.cancelled && !(tx.deposits || []).some((d: any) => d.receiptId === rid);
  }

  private async bookPayment(order: any, doc: any, f: PaymobFacts, by: string): Promise<Outcome> {
    if (!doc || doc.state === 'booked' || doc.state === 'closed') return { state: (doc?.state || 'booked') as any };
    const net = paymobNetPaid(f);
    if (net <= PAYMOB_TOLERANCE) {
      await this.finishPayment(doc._id, { state: 'closed', review: null, refundState: 'matched', systemRefunded: f.refunded }, 'refunded-before-booking', 'استُردّت بالكامل في Paymob قبل تسجيلها');
      return { state: 'closed' };
    }
    const fresh = await this.orderModel.findById(order._id).lean().exec();
    if (!fresh) throw new NotFoundException('الأوردر غير موجود');
    if (fresh.cancelled) {
      const review = { code: 'order-cancelled', message: `الطلب ملغي والعميل دفع ${net} ج عبر Paymob — رُدّ المبلغ من لوحة Paymob`, at: nowIso() };
      await this.finishPayment(doc._id, { state: 'review', review }, 'review', review.message);
      return { state: 'review', code: review.code, message: review.message };
    }
    if (fresh.status !== 'pending') {
      // Confirmed before the payment was booked: the sale exists without this deposit.
      const receiptOnTx = await this.txModel.exists({ shopifyOrderId: String(fresh.shopifyId), 'deposits.receiptId': paymobReceiptId(doc._id) });
      if (receiptOnTx) {
        await this.finishPayment(doc._id, { state: 'booked', receiptId: paymobReceiptId(doc._id), bookedAmount: net, review: null }, 'booked', 'مسجّلة على الفاتورة');
        return { state: 'booked' };
      }
      const review = { code: 'confirmed-unbooked', message: `الطلب أُكِّد قبل تسجيل دفعة Paymob (${net} ج) — سجّلها على الفاتورة`, at: nowIso() };
      await this.finishPayment(doc._id, { state: 'review', review }, 'review', review.message);
      return { state: 'review', code: review.code, message: review.message };
    }
    const receiptId = paymobReceiptId(doc._id);
    const booked = await this.receipts.bookPaymobReceipt(String(fresh._id), {
      receiptId, amount: net, transactionId: doc._id, paymentId: doc.paymentId, paymobOrderId: f.paymobOrderId,
      feeTotal: f.feeTotal, sourceType: f.sourceType, masked: f.masked, paidAt: f.paidAt, valueDate: f.valueDate,
      integrationId: f.integrationId, otherReference: f.otherReference, payerName: f.payerName, cardBrand: f.cardBrand, issuerBank: f.issuerBank,
    });
    if (!booked) {
      const re = await this.orderModel.findById(order._id).lean().exec();
      const approvedOthers = (re?.depositReceipts || []).filter((r: any) => ['معلق', 'معتمد'].includes(r.status) && r.id !== receiptId)
        .reduce((s: number, r: any) => s + (Number(r.amount) || 0), 0);
      const room = round2((Number(re?.total) || 0) - approvedOthers);
      const review = re && re.status === 'pending' && !re.cancelled
        ? { code: 'exceeds-order', message: `المبلغ المدفوع عبر Paymob (${net} ج) أكبر من المتبقي على الطلب (${Math.max(0, room)} ج) — رُدّ الفرق من Paymob أو صحّح الطلب`, at: nowIso() }
        : { code: 'order-changed', message: 'تغيّرت حالة الطلب أثناء التسجيل — ستُعاد المحاولة', at: nowIso() };
      await this.finishPayment(doc._id, { state: 'review', review }, 'review', review.message);
      return { state: review.code === 'order-changed' ? 'pending' : 'review', code: review.code, message: review.message };
    }
    await this.finishPayment(doc._id, {
      state: 'booked', receiptId, bookedAmount: booked.amount, vaultTxNo: booked.vaultTxNo, review: null,
      systemRefunded: 0, refundState: f.refunded > PAYMOB_TOLERANCE ? 'matched' : 'none',
      nextCheckAt: nextPaymobCheck(f.paidAt, new Date(), false),
    }, 'booked', `سُجّلت ${booked.amount} ج — قيد ${booked.vaultTxNo} (بواسطة ${by})`);
    // A refund that happened before booking was already subtracted from the deposit.
    if (f.refunded > PAYMOB_TOLERANCE) await this.paymentModel.updateOne({ _id: doc._id }, { $set: { systemRefunded: f.refunded } }).exec();
    return { state: 'booked' };
  }

  private async finishPayment(id: string, set: Record<string, any>, action: string, note = '') {
    await this.paymentModel.updateOne({ _id: id }, { $set: { ...set, checkedAt: nowIso() }, $push: { history: { at: nowIso(), action, note } } }).exec();
  }

  // ── refunds (Paymob ⇄ our books) ─────────────────────────────────────────────────────────────
  /**
   * What our books show as refunded for one payment:
   *  - pending order: the receipt refunded in full (cancel / manager refund) + its partial reductions;
   *  - confirmed order: reductions made before confirming + the cancellation's refund of this deposit
   *    line (less shipping kept on a failed delivery when it stayed in the Paymob segment) + overpayment
   *    refunds completed through Paymob.
   */
  private async bookSide(p: any): Promise<{ system: number; order: any; tx: any; receipt: any; line: any }> {
    const order = p.shopifyOrderId ? await this.orderModel.findById(p.shopifyOrderId).lean().exec() : null;
    const receipt = (order?.depositReceipts || []).find((r: any) => r.id === p.receiptId) || null;
    const reductions = (receipt?.paymobReductions || []).filter((x: any) => x.state !== 'booking').reduce((s: number, x: any) => s + (Number(x.amount) || 0), 0);
    let system = round2(reductions);
    let tx: any = null; let line: any = null;
    if (order && order.status !== 'pending' && order.shopifyId) {
      tx = await this.txModel.findOne({ shopifyOrderId: String(order.shopifyId), type: 'مبيعات' }).lean().exec();
      line = (tx?.deposits || []).find((d: any) => d.receiptId === p.receiptId) || null;
      if (tx && line) {
        if (tx.cancelled) {
          const keptHere = resolveVaultSegmentFromPaymentMethod(tx.depMethod || tx.payment) === 'paymob' ? Number(tx.failedDelivery?.shipRetained) || 0 : 0;
          system = round2(system + Math.max(0, (Number(line.amount) || 0) - keptHere));
        }
        const paymobMoves = (tx.creditMoves || []).filter((m: any) => m.kind === 'refund' && m.status === 'completed' && m.method === PAYMOB_METHOD
          && (!m.reference || m.reference === p._id));
        system = round2(system + paymobMoves.reduce((s: number, m: any) => s + (Number(m.amount) || 0), 0));
        // Return / exchange refunds booked «Paymob» on this sale's after-sales cases (refunded in the Paymob dashboard).
        const cases = await this.txModel.db.collection('returnrequests').find(
          { originalTransactionId: { $in: [String(tx._id), tx._id] }, 'workflow.refund.method': PAYMOB_METHOD },
          { projection: { 'workflow.refund.amount': 1 } },
        ).toArray().catch(() => [] as any[]);
        system = round2(system + (cases as any[]).reduce((s: number, c: any) => s + (Number(c.workflow?.refund?.amount) || 0), 0));
      }
    } else if (receipt && receipt.status === 'مُسترد') {
      system = round2(system + (Number(receipt.amount) || 0));
    }
    return { system, order, tx, receipt, line };
  }

  /**
   * Tells every active admin (mention «نظام Paymob» → Vault ← Paymob) about Paymob's NEW refunded amount. The claim on
   * `refundNoticed` makes each refund announced once, also when two checks run together. Never throws.
   */
  private async announceRefund(p: any, outcome: 'booked' | 'matched' | 'review', reason = ''): Promise<void> {
    try {
      const refunded = round2(Number(p.paymobRefunded) || 0);
      const before = round2(Number(p.refundNoticed) || 0);
      if (!this.mentions || !this.users || refunded <= before + PAYMOB_TOLERANCE) return;
      const claim = await this.paymentModel.updateOne(
        { _id: p._id, $or: [{ refundNoticed: { $exists: false } }, { refundNoticed: { $lt: refunded - PAYMOB_TOLERANCE } }] },
        { $set: { refundNoticed: refunded } },
      ).exec();
      if (!claim.modifiedCount) return;
      // The payment log («سجل الدفعة») shows when Paymob's refund was seen and how much.
      await this.paymentModel.updateOne({ _id: p._id }, { $push: { history: { at: nowIso(), action: 'paymob-refunded', note: String(round2(refunded - before)) } } }).exec();
      const text = refundNoticeText({ ref: p.ref, amount: round2(refunded - before), outcome, reason });
      const admins: any[] = await this.users.findAdmins();
      await this.mentions.createMany(admins.map((a) => ({
        // ⚠ txId is required by the mention schema; the page routes `paymob:<transaction id>` to Vault ← Paymob.
        targetUserId: String(a._id), targetUsername: String(a.username || '').toLowerCase(), targetName: a.name,
        fromUserId: 'system', fromName: 'نظام Paymob', txId: 'paymob:' + String(p._id), txRef: String(p.ref || ''), commentId: 0,
        commentText: text, read: false,
      } as any)));
    } catch (e) {
      this.logger.warn(`Paymob refund notice ${p?._id}: ${(e as Error).message}`);
    }
  }

  /** Asks Paymob again about a booked payment and settles any refund difference. */
  async refreshPayment(paymentTxId: string): Promise<any> {
    return this.locked(`pay:${paymentTxId}`, async () => {
      const p: any = await this.paymentModel.findById(paymentTxId).lean().exec();
      if (!p) throw new NotFoundException('دفعة Paymob غير موجودة');
      const raw = await this.api.byTransactionId(p._id);
      if (!raw) return this.reconcilePayment(p, null);
      const f = paymobFacts(raw);
      await this.paymentModel.updateOne({ _id: p._id }, { $set: {
        paymobRefunded: f.refunded, isSettled: f.isSettled, valueDate: f.valueDate || p.valueDate,
        feeTotal: f.feeTotal || p.feeTotal, feeBase: f.feeBase || p.feeBase, feeVat: f.feeVat || p.feeVat,
        integrationId: f.integrationId, otherReference: f.otherReference, payerName: f.payerName, cardBrand: f.cardBrand, issuerBank: f.issuerBank,
      } }).exec();
      // Display-only Paymob fields on the order's receipt (payments booked before they were read get them here).
      if (p.shopifyOrderId && p.receiptId) {
        await this.orderModel.updateOne({ _id: p.shopifyOrderId, 'depositReceipts.id': p.receiptId }, { $set: {
          'depositReceipts.$.paymob.integrationId': f.integrationId, 'depositReceipts.$.paymob.otherReference': f.otherReference,
          'depositReceipts.$.paymob.payerName': f.payerName, 'depositReceipts.$.paymob.cardBrand': f.cardBrand,
          'depositReceipts.$.paymob.issuerBank': f.issuerBank, 'depositReceipts.$.paymob.feeTotal': f.feeTotal,
          'depositReceipts.$.paymob.paymobOrderId': f.paymobOrderId,
        } }).exec().catch(() => undefined);
      }
      return this.reconcilePayment({ ...p, paymobRefunded: f.refunded, isSettled: f.isSettled }, f);
    });
  }

  private async reconcilePayment(p: any, f: PaymobFacts | null): Promise<any> {
    // A state that did not change (e.g. «refund due» on every hourly check) is not written again — the log shows it once.
    const lastHist = (p.history || [])[(p.history || []).length - 1];
    const repeat = (action: string, note: string) => !!lastHist && lastHist.action === action && lastHist.note === note;
    const done = (extra: Record<string, any> = {}, action = 'checked', note = '') => this.paymentModel.updateOne({ _id: p._id }, {
      $set: { checkedAt: nowIso(), ...extra },
      ...(action !== 'checked' && !repeat(action, note) ? { $push: { history: { at: nowIso(), action, note } } } : {}),
    }).exec();

    // A payment never booked (order cancelled before booking, review): only Paymob's side matters.
    if (p.state !== 'booked') {
      if (p.state === 'review' && p.review?.code === 'order-cancelled' && p.paymobRefunded >= p.amount - PAYMOB_TOLERANCE) {
        await done({ state: 'closed', review: null, refundState: 'matched', nextCheckAt: null }, 'closed', 'استُردّت للعميل في Paymob');
        await this.announceRefund(p, 'matched');
      } else {
        await done({ nextCheckAt: nextPaymobCheck(p.paidAt, new Date(), false) });
        if ((Number(p.paymobRefunded) || 0) > PAYMOB_TOLERANCE) await this.announceRefund(p, 'review', 'الدفعة لم تُسجَّل على الطلب');
      }
      return this.paymentModel.findById(p._id).lean().exec();
    }

    // The order lost the booked payment (restore / live sync): hand it back to the order sync, which books it again.
    {
      const ord: any = p.shopifyOrderId ? await this.orderModel.findById(p.shopifyOrderId).select('status cancelled shopifyId depositReceipts.id').lean().exec() : null;
      if (ord && await this.receiptMissing(p, ord)) {
        await this.paymentModel.updateOne({ _id: p._id, state: 'booked' }, {
          $set: { state: 'booking', bookedAmount: 0, systemRefunded: 0, refundState: 'none', review: null, checkedAt: nowIso() },
          $push: { history: { at: nowIso(), action: 'receipt-missing', note: 'الدفعة غير موجودة على الطلب (استرجاع نسخة؟) — يُعاد تسجيلها' } },
        }).exec();
        await this.orderModel.updateOne({ _id: ord._id }, { $set: { 'paymob.status': 'pending', 'paymob.message': 'الدفعة غير موجودة على الطلب — يُعاد تسجيلها', 'paymob.pendingSince': nowIso() } }).exec();
        this.emit(String(ord._id));
        return this.paymentModel.findById(p._id).lean().exec();
      }
    }
    let side = await this.bookSide(p);
    // Finish a partial refund a crash left half-done before comparing.
    if (side.receipt && (side.receipt.paymobReductions || []).some((x: any) => x.state === 'booking') && side.order?.status === 'pending') {
      await this.receipts.reducePaymobReceipt(String(side.order._id), p.receiptId, 0, '').catch((e) => this.logger.warn(`Paymob reduction resume ${p._id}: ${e.message}`));
      side = await this.bookSide(p);
    }
    let { state, diff } = refundState(Number(p.paymobRefunded) || 0, side.system);
    let review: any = null;
    let autoBooked = false;

    if (state === 'unbooked') {
      const auto = await this.bookRefund(p, side, diff).catch((e) => ({ ok: false, message: (e as Error).message }));
      if (auto.ok) {
        autoBooked = true;
        side = await this.bookSide(p);
        ({ state, diff } = refundState(Number(p.paymobRefunded) || 0, side.system));
      } else {
        review = { code: 'refund-unbooked', message: `Paymob ردّت ${diff} ج للعميل ولم يُسجَّل ذلك في الحسابات — ${auto.message}`, at: nowIso() };
      }
    }
    const settledAll = state === 'matched' || state === 'none';
    await done({
      systemRefunded: side.system, refundState: state, review,
      ...(side.tx ? { transactionId: String(side.tx._id) } : {}),
      nextCheckAt: nextPaymobCheck(p.paidAt, new Date(), settledAll && !!p.isSettled),
    }, review ? 'review' : state === 'due-at-paymob' ? 'refund-due' : 'checked', review?.message || (state === 'due-at-paymob' ? `مستحق ردّه في Paymob: ${-diff} ج` : ''));
    // The order banner needs to tell «refunded in our books» from «Paymob actually refunded» (display only).
    if (side.order) await this.orderModel.updateOne({ _id: side.order._id }, { $set: { 'paymob.refundState': state, 'paymob.paymobRefunded': round2(Number(p.paymobRefunded) || 0) } }).exec().catch(() => undefined);
    // A refund made in the Paymob dashboard is announced to the admins once, with what the books did about it.
    await this.announceRefund(p, review ? 'review' : autoBooked ? 'booked' : 'matched', review ? review.message.split(' — ').slice(1).join(' — ') : '');
    if (side.order) this.emit(String(side.order._id));
    return this.paymentModel.findById(p._id).lean().exec();
  }

  /**
   * Books a refund Paymob already paid to the customer, where our books can say exactly what it is:
   *  - pending order → the receipt is refunded in full, or its amount lowered by the partial refund;
   *  - confirmed, active order with an overpayment that covers it → an overpayment refund via Paymob
   *    (a pending «Paymob» refund of the same amount is completed instead of creating another).
   * Anything else (refund larger than the overpayment, cancelled order kept money) is left to a person.
   */
  private async bookRefund(p: any, side: Awaited<ReturnType<PaymobPaymentsService['bookSide']>>, diff: number): Promise<{ ok: boolean; message: string }> {
    const key = 'c' + Math.round((Number(p.paymobRefunded) || 0) * 100);
    const admin = { id: '', username: 'paymob', name: SYSTEM, isAdmin: true };
    if (side.order && side.order.status === 'pending' && side.receipt) {
      if (side.order.cancelled || side.receipt.status !== 'معتمد') return { ok: false, message: 'الطلب ملغي أو الدفعة ليست معتمدة' };
      if (diff >= (Number(side.receipt.amount) || 0) - PAYMOB_TOLERANCE) {
        await this.receipts.refundApproved(String(side.order._id), p.receiptId, admin, 'استرداد Paymob للعميل');
      } else {
        const r = await this.receipts.reducePaymobReceipt(String(side.order._id), p.receiptId, diff, key);
        if (!r) return { ok: false, message: 'تعذّر تخفيض الدفعة (تغيّر الطلب أثناء العملية)' };
      }
      return { ok: true, message: '' };
    }
    if (side.tx && side.line && !side.tx.cancelled) {
      const actor = { name: SYSTEM, role: 'admin' };
      const pendingMove = (side.tx.creditMoves || []).find((m: any) => m.kind === 'refund' && m.status === 'pending' && Math.abs((Number(m.amount) || 0) - diff) <= PAYMOB_TOLERANCE);
      let moveId = pendingMove?.id || '';
      if (!moveId) {
        const rec = reconcile(side.tx);
        if (rec.available + PAYMOB_TOLERANCE < diff) {
          return { ok: false, message: `زيادة الدفع المتاحة على الفاتورة ${rec.available} ج فقط — راجع الطلب (إلغاء أو تعديل) ثم سجّل الاسترداد` };
        }
        const requestKey = `paymob:${p._id}:${key}`;
        const res: any = await this.credit.requestRefund(String(side.tx._id), { amount: diff, method: PAYMOB_METHOD, reason: 'استرداد Paymob للعميل', requestKey }, actor);
        moveId = (res.creditMoves || []).find((m: any) => m.requestKey === requestKey)?.id || '';
      }
      if (!moveId) return { ok: false, message: 'تعذّر إنشاء طلب الاسترداد' };
      await this.credit.completeRefund(String(side.tx._id), moveId, { method: PAYMOB_METHOD, reference: p._id }, actor);
      return { ok: true, message: '' };
    }
    return { ok: false, message: side.tx?.cancelled ? 'الطلب ملغي ورُدّ المدفوع بمبلغ مختلف' : 'لا توجد فاتورة أو دفعة مرتبطة' };
  }

  // ── admin actions ───────────────────────────────────────────────────────────────────────────
  /** The order holds no Paymob money (e.g. Paymob cannot be reached and the admin checked the dashboard). */
  async dismissOrder(orderId: string, reason: string, by: string) {
    const why = String(reason || '').trim();
    if (why.length < 5) throw new BadRequestException('اكتب سبب الاستبعاد (5 أحرف على الأقل)');
    const live = await this.paymentModel.exists({ shopifyOrderId: orderId, state: { $in: ['booked', 'booking'] } });
    if (live) throw new BadRequestException('على هذا الطلب دفعة Paymob مؤكدة ومسجّلة — لا يمكن استبعادها');
    const order = await this.orderModel.findById(orderId).lean().exec();
    if (!order) throw new NotFoundException('الأوردر غير موجود');
    await this.setOrderState(order, { ...((order as any).paymob || {}), status: 'dismissed', message: `استبعدها ${by}: ${why}`, dismissedBy: by, dismissedAt: nowIso(), dismissReason: why.slice(0, 300) });
    return { success: true };
  }

  /**
   * «سجّلها على الفاتورة»: the order was confirmed before its Paymob payment was booked. Adds the
   * payment to the sale as a deposit through the sale-deposit path (vault «ديبوزت مبيعات», deposits
   * log, remaining / COD follow). Refused when the invoice cannot take it (delivered, carrier
   * settlement, nothing left to pay) — that case needs a person (overpayment refund).
   */
  async bookOnInvoice(paymentTxId: string, by: string): Promise<any> {
    const p: any = await this.paymentModel.findById(paymentTxId).lean().exec();
    if (!p) throw new NotFoundException('دفعة Paymob غير موجودة');
    if (p.state !== 'review' || p.review?.code !== 'confirmed-unbooked') throw new BadRequestException('هذه الدفعة ليست بانتظار التسجيل على الفاتورة');
    const order = await this.orderModel.findById(p.shopifyOrderId).lean().exec();
    const tx: any = order?.shopifyId ? await this.txModel.findOne({ shopifyOrderId: String(order.shopifyId), type: 'مبيعات' }).lean().exec() : null;
    if (!tx) throw new BadRequestException('لا توجد فاتورة لهذا الطلب');
    if (tx.cancelled) throw new BadRequestException('الفاتورة ملغاة — رُدّ المبلغ للعميل من Paymob');
    const receiptId = paymobReceiptId(p._id);
    if ((tx.deposits || []).some((d: any) => d.receiptId === receiptId)) {
      await this.finishPayment(p._id, { state: 'booked', receiptId, review: null }, 'booked', 'كانت مسجّلة على الفاتورة');
      return this.paymentModel.findById(p._id).lean().exec();
    }
    const amount = round2(paymobNetPaid({ amount: p.amount, refunded: p.paymobRefunded }));
    const rec = reconcile(tx);
    if (amount > rec.remaining + PAYMOB_TOLERANCE) {
      throw new BadRequestException(`المتبقي على الفاتورة ${rec.remaining} ج أقل من دفعة Paymob (${amount} ج) — العميل دفع مرتين: سجّل الفرق كزيادة دفع ورُدّه من Paymob`);
    }
    const res = await this.receipts.bookPaymobOnSale(String(tx._id), {
      receiptId, amount, transactionId: p._id, paymentId: p.paymentId, paymobOrderId: p.paymobOrderId,
      feeTotal: p.feeTotal, sourceType: p.sourceType, masked: p.masked, paidAt: p.paidAt, valueDate: p.valueDate,
      integrationId: p.integrationId, otherReference: p.otherReference, payerName: p.payerName, cardBrand: p.cardBrand, issuerBank: p.issuerBank,
    }, by);
    await this.finishPayment(p._id, {
      state: 'booked', receiptId, bookedAmount: amount, vaultTxNo: res.vaultTxNo, review: null, transactionId: String(tx._id),
      nextCheckAt: nextPaymobCheck(p.paidAt, new Date(), false),
    }, 'booked', `سُجّلت على الفاتورة #${tx.ref} بواسطة ${by}`);
    if (order) await this.syncOrder(String(order._id), { by, force: true }).catch(() => undefined);
    return this.paymentModel.findById(p._id).lean().exec();
  }

  // ── fees: one expense per Cairo day ──────────────────────────────────────────────────────────
  /** Books every finished day's Paymob fees as ONE approved expense per day (items = one line per payment). */
  async bookFees(before = cairoToday()): Promise<{ days: number; total: number }> {
    const rows: any[] = await this.paymentModel.find({ feeExpenseId: '', feeTotal: { $gt: 0 }, day: { $ne: '', $lt: before } })
      .sort({ day: 1, paidAt: 1 }).lean().exec();
    const byDay = new Map<string, any[]>();
    for (const r of rows) byDay.set(r.day, [...(byDay.get(r.day) || []), r]);
    let days = 0; let total = 0;
    for (const [day, list] of byDay) {
      const ids = list.map((x) => String(x._id)).sort();
      const hash = crypto.createHash('sha1').update(ids.join(',')).digest('hex').slice(0, 8);
      const claimId = `${day}:${hash}`;
      const expenseNo = `PMF-${day.replace(/-/g, '')}-${hash}`;
      const amount = round2(list.reduce((s, x) => s + (Number(x.feeTotal) || 0), 0));
      let claim: any = await this.feeDayModel.findById(claimId).lean().exec();
      if (claim?.status === 'done') continue;
      if (!claim) {
        try { claim = (await this.feeDayModel.create({ _id: claimId, day, paymentIds: ids, total: amount, status: 'booking' })).toObject(); }
        catch (e: any) { if (e?.code === 11000) continue; throw e; }
      }
      let expenseId = claim.expenseId || '';
      if (!expenseId) {
        const already: any = await this.expenseModel.findOne({ expenseNo }).select('_id').lean().exec();
        if (already) expenseId = String(already._id);
        else {
          const exp: any = await this.expenses.createApproved({
            expenseNo, date: day, category: PAYMOB_FEE_CATEGORY, amount, account: PAYMOB_METHOD, employee: 'النظام',
            desc: `رسوم الدفع الإلكتروني — Paymob · ${arDayLabel(day)} (${list.length} ${list.length === 1 ? 'عملية' : 'عمليات'})`,
            descItems: list.map((x) => feeLine({ ref: x.ref, amount: x.amount, feeBase: x.feeBase, feeVat: x.feeVat, feeTotal: x.feeTotal, transactionId: x._id })),
            notes: 'تُسجَّل تلقائيًا من Paymob: رسوم العمليات + ضريبة القيمة المضافة على الرسوم.',
          } as any, 'النظام');
          expenseId = String(exp._id);
        }
        await this.feeDayModel.updateOne({ _id: claimId }, { $set: { expenseId } }).exec();
      }
      await this.paymentModel.updateMany({ _id: { $in: ids }, feeExpenseId: '' }, { $set: { feeExpenseId: expenseId } }).exec();
      await this.feeDayModel.updateOne({ _id: claimId }, { $set: { status: 'done' } }).exec();
      days++; total = round2(total + amount);
    }
    return { days, total };
  }

  // ── payouts to the bank ──────────────────────────────────────────────────────────────────────
  async payoutPreview(date: string) {
    const until = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : cairoToday();
    const list: any[] = await this.paymentModel.find({ payoutId: '', state: { $in: ['booked', 'closed', 'review'] }, valueDate: { $ne: '', $lte: until } })
      .sort({ valueDate: 1, paidAt: 1 }).lean().exec();
    return {
      date: until,
      payments: list.map((p) => ({ _id: p._id, ref: p.ref, client: p.client, amount: p.amount, feeTotal: p.feeTotal, paymobRefunded: p.paymobRefunded, valueDate: p.valueDate, net: round2(p.amount - p.paymobRefunded - p.feeTotal) })),
      expected: expectedPayout(list),
    };
  }

  private async nextPayoutNo(): Promise<string> {
    const last: any = await this.payoutModel.findOne({}).sort({ _id: -1 }).select('_id').lean().exec();
    const n = last ? Number(String(last._id).replace(/\D/g, '')) || 0 : 0;
    return `PMO-${String(n + 1).padStart(4, '0')}`;
  }

  /**
   * Records a Paymob payout: −amount from the Paymob segment, +amount into the chosen bank vault (an
   * internal transfer, not income). The payments it covers are tied to it. A difference from the
   * expected amount is shown; booked only when asked (as a fee expense, or money back into Paymob).
   */
  async postPayout(body: { date: string; amount: number; reference?: string; toMethod?: string; paymentIds?: string[]; bookDifference?: boolean; note?: string }, by: string): Promise<any> {
    const amount = round2(Number(body.amount));
    if (!(amount > 0)) throw new BadRequestException('أدخل المبلغ الذي وصل إلى البنك');
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(body.date || '')) ? String(body.date) : '';
    if (!date) throw new BadRequestException('أدخل تاريخ التحويل');
    const toMethod = String(body.toMethod || 'تحويل بنكي');
    if (!(DEPOSIT_VAULT_METHODS as readonly string[]).includes(toMethod)) throw new BadRequestException('اختر الخزنة التي وصل إليها المبلغ');
    const preview = await this.payoutPreview(date);
    const wanted = Array.isArray(body.paymentIds) && body.paymentIds.length ? new Set(body.paymentIds.map(String)) : null;
    const chosen = preview.payments.filter((p) => !wanted || wanted.has(String(p._id)));
    if (wanted && chosen.length !== wanted.size) throw new BadRequestException('بعض العمليات المختارة سُجّلت في تحويل آخر أو لم يحن موعدها — حدّث الصفحة');
    const expected = expectedPayout(chosen.map((p) => ({ amount: p.amount, paymobRefunded: p.paymobRefunded, feeTotal: p.feeTotal })));
    const difference = round2(expected - amount);
    let id = '';
    for (let i = 0; i < 5 && !id; i++) {
      const candidate = await this.nextPayoutNo();
      try {
        await this.payoutModel.create({ _id: candidate, date, amount, expected, difference, reference: String(body.reference || '').slice(0, 80), toMethod, paymentIds: chosen.map((p) => String(p._id)), note: String(body.note || '').slice(0, 300), by, status: 'posting' });
        id = candidate;
      } catch (e: any) { if (e?.code !== 11000) throw e; }
    }
    if (!id) throw new BadRequestException('تعذّر حجز رقم التحويل — أعد المحاولة');
    const ids = chosen.map((p) => String(p._id));
    const tied = await this.paymentModel.updateMany({ _id: { $in: ids }, payoutId: '' }, { $set: { payoutId: id } }).exec();
    if (tied.modifiedCount !== ids.length) {
      await this.paymentModel.updateMany({ _id: { $in: ids }, payoutId: id }, { $set: { payoutId: '' } }).exec();
      await this.payoutModel.deleteOne({ _id: id }).exec();
      throw new BadRequestException('سُجّلت بعض هذه العمليات في تحويل آخر الآن — حدّث الصفحة');
    }
    const label = `تحويل Paymob ${id} إلى ${toMethod}${body.reference ? ` — مرجع ${String(body.reference).slice(0, 40)}` : ''}`;
    let out: any; let inn: any;
    try {
      out = await this.vault.addSystemEntry(-amount, PAYMOB_METHOD, label, date, PAYOUT_SOURCE, id, {}, by);
      inn = await this.vault.addSystemEntry(amount, toMethod, label, date, PAYOUT_SOURCE, id, {}, by);
    } catch (e) {
      if (out?._id && !inn) await this.vault.removeSystemEntryById(String(out._id)).catch(() => undefined);
      await this.paymentModel.updateMany({ _id: { $in: ids }, payoutId: id }, { $set: { payoutId: '' } }).exec();
      await this.payoutModel.deleteOne({ _id: id }).exec();
      throw e;
    }
    let diffExpenseId = '';
    if (body.bookDifference && Math.abs(difference) > PAYMOB_TOLERANCE) {
      if (difference > 0) {
        const exp: any = await this.expenses.createApproved({
          expenseNo: `PMD-${id}`, date, category: PAYMOB_FEE_CATEGORY, amount: difference, account: PAYMOB_METHOD, employee: by,
          desc: `فرق تسوية Paymob ${id}`, notes: `المتوقع ${expected} ج · وصل ${amount} ج (رسوم استرداد أو خصومات من Paymob)`, descItems: [],
        } as any, by);
        diffExpenseId = String(exp._id);
      } else {
        const e: any = await this.vault.addSystemEntry(-difference, PAYMOB_METHOD, `فرق تسوية Paymob ${id} — وصل أكثر من المتوقع`, date, 'تحصيل', id, {}, by);
        diffExpenseId = `vault:${e?._id || ''}`;
      }
    }
    await this.payoutModel.updateOne({ _id: id }, { $set: { status: 'posted', outEntryId: String(out?._id || ''), inEntryId: String(inn?._id || ''), outTxNo: out?.txNo || '', diffExpenseId } }).exec();
    return this.payoutModel.findById(id).lean().exec();
  }

  async reversePayout(id: string, by: string) {
    const p: any = await this.payoutModel.findOneAndUpdate({ _id: id, status: 'posted' }, { $set: { status: 'reversing' } }, { new: true }).lean().exec();
    if (!p) throw new BadRequestException('التحويل غير موجود أو أُلغي بالفعل');
    if (p.diffExpenseId) {
      await this.payoutModel.updateOne({ _id: id }, { $set: { status: 'posted' } }).exec();
      throw new BadRequestException('سُجّل فرق لهذا التحويل — ألغِ الفرق يدويًا أولًا');
    }
    if (p.inEntryId) await this.vault.removeSystemEntryById(p.inEntryId);
    if (p.outEntryId) await this.vault.removeSystemEntryById(p.outEntryId);
    await this.paymentModel.updateMany({ payoutId: id }, { $set: { payoutId: '' } }).exec();
    await this.payoutModel.updateOne({ _id: id }, { $set: { status: 'reversed', reversedBy: by, reversedAt: nowIso() } }).exec();
    return { success: true };
  }

  // ── reads ────────────────────────────────────────────────────────────────────────────────────
  private present(p: any) {
    return {
      _id: p._id, paymentId: p.paymentId, ref: p.ref, client: p.client, shopifyOrderId: p.shopifyOrderId, transactionId: p.transactionId,
      amount: p.amount, feeTotal: p.feeTotal, feeBase: p.feeBase, feeVat: p.feeVat, net: round2(p.amount - p.paymobRefunded - p.feeTotal),
      sourceType: p.sourceType, cardBrand: p.cardBrand, masked: p.masked, paidAt: p.paidAt, day: p.day, valueDate: p.valueDate, isSettled: p.isSettled,
      state: p.state, review: p.review, receiptId: p.receiptId, bookedAmount: p.bookedAmount, vaultTxNo: p.vaultTxNo,
      paymobRefunded: p.paymobRefunded, systemRefunded: p.systemRefunded, refundState: p.refundState,
      feeExpenseId: p.feeExpenseId, payoutId: p.payoutId, history: (p.history || []).slice(-12), checkedAt: p.checkedAt,
    };
  }

  /**
   * «سجل دفعة Paymob» — every step of an order's Paymob payment, oldest first, merged from: Paymob's side (the payment
   * record's history: verified, booked, review, refund due, Paymob refunded, missing from the order …), our books (the
   * receipt's refund / partial reductions with their vault entries, the sale's cancellation, after-sales refunds booked
   * «Paymob»), the day's fee expense and the payout. Read-only; by Shopify order id or by sale id.
   */
  async paymentLog(q: { orderId?: string; txId?: string }): Promise<{ ref: string; events: any[] }> {
    let order: any = null; let tx: any = null;
    if (q.txId) {
      tx = await this.txModel.findById(q.txId).select('ref shopifyOrderId cancelled cancelledAt cancelledBy cancelReason depositReceipts deposits').lean().exec().catch(() => null);
      if (tx?.shopifyOrderId) order = await this.orderModel.findOne({ shopifyId: String(tx.shopifyOrderId) }).select('ref depositReceipts shopifyId').lean().exec();
    } else if (q.orderId) {
      order = await this.orderModel.findById(q.orderId).select('ref depositReceipts shopifyId status').lean().exec().catch(() => null);
      if (order?.shopifyId && order.status !== 'pending') tx = await this.txModel.findOne({ shopifyOrderId: String(order.shopifyId), type: 'مبيعات' }).select('ref shopifyOrderId cancelled cancelledAt cancelledBy cancelReason depositReceipts deposits').lean().exec();
    }
    if (!order && !tx) throw new NotFoundException('الأوردر غير موجود');
    const payments: any[] = order ? await this.paymentModel.find({ shopifyOrderId: String(order._id) }).lean().exec() : [];
    const events: any[] = [];
    const add = (at: any, kind: string, extra: Record<string, any> = {}) => { const t = Date.parse(String(at || '')); if (Number.isFinite(t)) events.push({ at: new Date(t).toISOString(), kind, ...extra }); };
    for (const p of payments) {
      add(cairoLocalIso(p.paidAt), 'paid', { amount: p.amount, sourceType: p.sourceType, cardBrand: p.cardBrand, masked: p.masked, transactionId: p._id });
      for (const h of p.history || []) {
        if (h.action === 'paymob-refunded') add(h.at, 'paymob-refunded', { amount: Number(h.note) || 0 });
        else add(h.at, h.action, { note: h.note || '' });
      }
      if (p.feeExpenseId) {
        const e: any = await this.expenseModel.findById(p.feeExpenseId).select('createdAt expenseNo date').lean().exec().catch(() => null);
        if (e) add(e.createdAt, 'fee', { amount: p.feeTotal, ref: e.expenseNo || '', day: e.date || p.day });
      }
      if (p.payoutId) {
        const po: any = await this.payoutModel.findById(p.payoutId).select('createdAt date status').lean().exec().catch(() => null);
        if (po && po.status !== 'reversed') add(po.createdAt, 'payout', { ref: String(p.payoutId), day: po.date });
      }
    }
    // Our books: the receipt on the order (pending) or its copy on the sale.
    const receipts = [...(order?.depositReceipts || []), ...(tx?.depositReceipts || [])].filter((r: any) => r?.source === 'paymob' || /paymob/i.test(String(r?.method || '')));
    const seen = new Set<string>();
    for (const r of receipts) {
      if (r.refundedAt && !seen.has(r.id + ':refund')) { seen.add(r.id + ':refund'); add(r.refundedAt, 'refunded-books', { amount: r.amount, by: r.refundedBy || '', note: r.refundReason || '', ref: r.refundVaultTxNo || '' }); }
      for (const x of r.paymobReductions || []) if (x.state !== 'booking' && !seen.has(r.id + ':' + x.key)) { seen.add(r.id + ':' + x.key); add(x.at, 'reduced', { amount: x.amount, ref: x.vaultTxNo || '' }); }
    }
    if (tx?.cancelled && tx.cancelledAt) add(tx.cancelledAt, 'sale-cancelled', { by: tx.cancelledBy || '', note: tx.cancelReason || '' });
    if (tx?._id) {
      const cases: any[] = await this.txModel.db.collection('returnrequests').find({ originalTransactionId: { $in: [String(tx._id), tx._id] }, 'workflow.refund.method': PAYMOB_METHOD })
        .project({ 'workflow.refund': 1, 'workflow.ref': 1 }).toArray().catch(() => []);
      for (const c of cases) add(c.workflow?.refund?.at, 'case-refund', { amount: c.workflow?.refund?.amount, by: c.workflow?.refund?.by || '', ref: c.workflow?.ref || '' });
    }
    events.sort((a, b) => a.at.localeCompare(b.at));
    return { ref: String(order?.ref || tx?.ref || ''), events };
  }

  async orderStatus(orderId: string): Promise<any> {
    const order = await this.orderModel.findById(orderId).select('paymob ref rawData.payment_gateway_names rawData.financial_status status').lean().exec();
    if (!order) throw new NotFoundException('الأوردر غير موجود');
    const payments = await this.paymentModel.find({ shopifyOrderId: orderId }).lean().exec();
    return { paymob: (order as any).paymob || null, mentions: orderMentionsPaymob((order as any).rawData), payments: payments.map((p) => this.present(p)) };
  }

  async overview(q: { from?: string; to?: string }): Promise<any> {
    const from = /^\d{4}-\d{2}-\d{2}$/.test(String(q.from || '')) ? String(q.from) : '';
    const to = /^\d{4}-\d{2}-\d{2}$/.test(String(q.to || '')) ? String(q.to) : '';
    const filter: Record<string, any> = {};
    if (from || to) filter.day = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
    const [list, attention, payouts, cfg] = await Promise.all([
      this.paymentModel.find(filter).sort({ paidAt: -1 }).limit(500).lean().exec(),
      this.paymentModel.find({ $or: [{ state: 'review' }, { refundState: { $in: ['due-at-paymob', 'unbooked'] } }] }).sort({ paidAt: -1 }).limit(200).lean().exec(),
      this.payoutModel.find({}).sort({ _id: -1 }).limit(50).lean().exec(),
      this.config(),
    ]);
    const orders = await this.orderModel.find({ 'paymob.status': { $in: ['review', 'pending'] }, status: 'pending', cancelled: { $ne: true } })
      .select('ref client total paymob').limit(100).lean().exec();
    const sum = (fn: (p: any) => number) => round2(list.reduce((s, p) => s + fn(p), 0));
    const unpaid: any[] = await this.paymentModel.find({ payoutId: '', state: { $in: ['booked', 'closed', 'review'] } }).lean().exec();
    return {
      config: cfg,
      totals: {
        count: list.length, gross: sum((p) => p.amount), fees: sum((p) => p.feeTotal), refunded: sum((p) => p.paymobRefunded),
        net: sum((p) => p.amount - p.paymobRefunded - p.feeTotal),
        awaitingPayout: expectedPayout(unpaid), awaitingCount: unpaid.length,
        dueNow: expectedPayout(unpaid.filter((p) => p.valueDate && p.valueDate <= cairoToday())),
      },
      payments: list.map((p) => this.present(p)),
      attention: attention.map((p) => this.present(p)),
      orders: orders.map((o: any) => ({ _id: String(o._id), ref: o.ref, client: o.client, total: o.total, status: o.paymob?.status, message: o.paymob?.message || '' })),
      payouts,
    };
  }

  // ── schedules ────────────────────────────────────────────────────────────────────────────────
  /** Every 10 minutes: unchecked / unresolved Paymob orders + booked payments due for a refund check. */
  @Cron('0 */10 * * * *', { name: 'paymob-sweep' })
  async sweep() {
    if (this.sweepRunning) return;
    if (!(await this.enabled().catch(() => false))) return;
    this.sweepRunning = true;
    try {
      const since = new Date(Date.now() - 10 * 86_400_000).toISOString();
      const orders: any[] = await this.orderModel.find({
        status: 'pending', cancelled: { $ne: true }, createdAt: { $gte: since },
        'rawData.payment_gateway_names': { $elemMatch: { $regex: 'paymob', $options: 'i' } },
        $or: [{ paymob: null }, { 'paymob.status': { $in: ['pending', 'review'] } }],
      }).select('_id').limit(40).lean().exec();
      for (const o of orders) await this.syncOrder(String(o._id), { by: 'sweep' }).catch((e) => this.logger.warn(`Paymob sweep order ${o._id}: ${e.message}`));
      const due: any[] = await this.paymentModel.find({ nextCheckAt: { $ne: null, $lte: nowIso() } }).select('_id').sort({ nextCheckAt: 1 }).limit(40).lean().exec();
      for (const p of due) await this.refreshPayment(String(p._id)).catch((e) => this.logger.warn(`Paymob refresh ${p._id}: ${e.message}`));
    } finally { this.sweepRunning = false; }
  }

  /** 01:15 Cairo: yesterday's (and any older unbooked) fees become one expense per day. */
  @Cron('0 15 1 * * *', { name: 'paymob-fees', timeZone: 'Africa/Cairo' })
  async dailyFees() {
    if (!(await this.enabled().catch(() => false))) return;
    try { await this.bookFees(); } catch (e) { this.logger.error(`Paymob fees: ${(e as Error).message}`); }
  }

  /** Who may run admin actions — the routes check too; this guards internal misuse. */
  assertAdmin(role: string) {
    if (role !== 'admin') throw new ForbiddenException('للمدير فقط');
  }
}
