import { setCommentReaction } from '../shared/comment-reactions';
import { randomUUID } from 'node:crypto';
import { cachedRead } from '../shared/read-cache.util';
import { SHIP_ISSUE_ACTIVE_STATES, nextShipIssueState } from '../shared/ship-issue-state.util';
import { faultOfOutcome, isDeliveredToCustomer, redeliveryCharge, summarizeFailedDeliveries, FAILED_DELIVERY_ACCOUNTING_KEY } from '../shared/failed-delivery-accounting.util';
import { reconcile, hasLiveShipment, RECON_TOLERANCE, round2 as reconRound } from '../shared/payment-reconciliation.util';
import { buildMovementsPage, MovementsState } from './movements-page.util';
import { maskTransactionsForRole } from './purchase-mask.util';
import { notifyApproval } from '../notifications/admin-events';
import { pickingExceptions } from '../inventory-units/picking-exceptions';
import { resetPickupPreparation } from '../inventory-units/pickup-preparation-reset';
import { reconcilePickingAfterEdit } from '../inventory-units/picking-edit-reconcile';
import { carryLineIds } from '../shared/line-identity.util';
import { BostaService } from '../bosta/bosta.service';
import { shipmentEditPayload, shipmentLocallyEditable } from '../shared/bosta-shipment-edit.util';
import { checkReturnedIdentities, finishFailedDeliveryIdentities, identityCondition, ReturnedIdentity } from '../inventory-units/failed-delivery-identities';
import { normalizePurchaseEdit, voidUntouchedPurchaseUnits } from '../inventory-units/purchase-edit-integrity';
import { normalizeInvoiceEdit } from '../shopify/order-edit.util';
import { carryLineCosts, freezeLineCost, frozenUnitCost, lineUnitCost, stampMissingSaleLineCosts, stampSaleLineCosts, lineCostSourceKey, LINE_COST_SOURCE_KEYS } from '../shared/line-cost.util';
import { NotificationsService } from '../notifications/notifications.service';
import { Optional as PushOptional, Inject as PushInject } from '@nestjs/common';
import { OnModuleInit as ClassificationInit } from '@nestjs/common';
import {
  Injectable,
  Inject,
  forwardRef,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, isValidObjectId, ClientSession, Types } from 'mongoose';
import { DatabaseWriteContext, sessionQuery } from '../shared/database-write-context';
import { bostaCashoutDueAt } from '../shared/bosta-cashout.util';
import {
  Transaction,
  TransactionDocument,
} from './schemas/transaction.schema';
import {
  ReturnRequest,
  ReturnRequestDocument,
} from '../returns/schemas/return-request.schema';
import {
  SupplierReturnOrder,
  SupplierReturnOrderDocument,
} from '../supplier-returns/schemas/supplier-return.schema';
import {
  ShopifyOrder,
  ShopifyOrderDocument,
} from '../shopify/schemas/shopify-order.schema';
import {
  CarrierImport,
  CarrierImportDocument,
} from './schemas/carrier-import.schema';
import {
  CreateTransactionDto,
  UpdateTransactionDto,
  CancelTransactionDto,
  CollectTransactionDto,
} from './dto/transaction.dto';
import { ProductsService } from '../products/products.service';
import { VaultService } from '../vault/vault.service';
import { resolveVaultSegmentFromPaymentMethod } from '../vault/vault-segment.util';
import { PresenceGateway } from '../auth/presence.gateway';
import { MentionsService } from '../mentions/mentions.service';
import { DiscountOtpService } from '../discount-otp/discount-otp.service';
import { SettingsService } from '../settings/settings.service';
import { ShopifyAdminService } from '../shopify/shopify-admin.service';
import { DepositReceiptsService, ReceiptActor } from '../shopify/deposit-receipts.service';
import { ShopifyDepositMetafieldsService } from '../shopify/sync/deposit-metafields.service';
import { SupplierLedgerService } from '../supplier-ledger/supplier-ledger.service';
import { SuppliersService } from '../suppliers/suppliers.service';
import { ProductSuppliersService } from '../suppliers/product-suppliers.service';
import { ProductCostService } from '../products/product-cost.service';
import { currentUnitCost, knownUnitCost } from '../shared/avg-cost.util';
import { invoiceDiscount, invoiceDiscountRatio, invoiceItemsTotal, invoiceNetSales, invoiceShippingSubsidyRatio } from '../shared/sale-discount.util';
import { shippingBreakdown, shippingClassificationStatus, ensureClassificationEffectiveDate } from './shipping-breakdown.util';
import { applyApprovedShippingCorrection, applyCorrectionPlan, buildCorrectionPlan, loadCorrectionInputs, rollbackCorrection } from './shipping-discount-correction';
import { APPROVED_SHIPPING_CORRECTIONS } from './shipping-discount-approved';
import { carryShopifyLineFields } from '../shared/shopify-line.util';
import { BundleGuardError, bundleGuard, hasBundleLines, nonBundleSubtotal } from '../shared/bundle-guard.util';
import { PromotionAuditService } from '../promotions/promotion-audit.service';
import { carryLinePrices, lineMarkdown, OfferRemovalError, settleOfferRemovals, stampSaleLinePrices } from '../shared/price-offer.util';
import { deriveAppliedBundles } from '../shared/smart-bundle.util';
import {
  InventoryMovementsService,
  RecordMovementEntry,
} from '../inventory-movements/inventory-movements.service';
import { InventoryMovementType } from '../inventory-movements/schemas/inventory-movement.schema';
import { FollowUpsService } from '../followups/followups.service';
import {
  CancelStage,
  cancelReasonDef,
  cancelReasonSummary,
  CANCEL_REASON_GROUPS,
  LEGACY_CANCEL_REASON_AR,
  LEGACY_CANCEL_REASON_CODE,
  SHOPIFY_CANCELLED_CODE,
} from '../shared/cancellation.constants';
import { inDateWindow, dateWindowQuery, normalizeDateOnly, dateOnly } from '../shared/date-window.util';
import { buildCancelledProducts } from './cancellation-products';
import { buildOrderArrivalTrend } from './order-arrival-trend';
import { buildSalesOverview, cairoToday, mongoCairoDay, salesOverviewMonth } from './sales-overview';
import { mongoShopifyConfirmed } from '../shopify/shopify-confirmation.util';
import { normalizeCity } from '../shared/normalize-city.util';
import {
  ShipZone,
  carrierDef,
  carrierLabel,
  carrierCodeFromName,
  carrierSeedPrice,
  isValidCarrier,
  resolveCarrierForRead,
  carrierCodeFromLooseName,
  LEGACY_CARRIER_CODE,
} from '../shared/carriers.constants';

/** Tariff snapshot frozen onto a transaction — see Transaction.shipTariff. */
type TxShipTariff = {
  zone: string;
  price: number;
  source: 'settings' | 'manual' | 'shopify';
  at: string;
};

import { MAIN_WAREHOUSE, requireWarehouse, warehouseCode, legacyReceiptLocations } from '../warehouses/warehouse-storage';
import { loadInventoryBreakdown } from './inventory-breakdown';
import { readyMergeBlock, readyMergeBlockMessage } from '../shared/ready-merge.util';
import {
  PurchaseLike,
  openingPurchaseDeposit,
  purchaseCancellationLedgerDelta,
  purchaseCancellationRefunds,
  purchaseOwedAfterEdit,
  returnOffsetAmountOf,
  writeOffAmountOf,
} from '../shared/purchase-settlement.util';

export interface InventoryItem {
  warehouseBalances: Record<string, number>;
  _id: string;
  code: string;
  name: string;
  imageUrl: string;
  sellPrice: number;
  buyPrice: number;
  /** متوسط التكلفة (خطوة 3) — null = لسه ماتحسبش، والتكلفة = buyPrice (`currentUnitCost`). */
  avgCost: number | null;
  minStock: number;
  openingBalance: number;
  purchases: number;
  returnsToStock: number;
  returnRefs: string;
  returnDates: string;
  sales: number;
  /** Net of admin manual stock corrections (تسوية مخزون). Signed: negative when stock was written down. */
  adjustments: number;
  current: number;
  status: 'ok' | 'low' | 'zero';
  isActive: boolean;
}

export interface DashboardData {
  totalProducts: number;
  lowStockCount: number;
  totalSales: number;
  /** Net of settled supplier returns. `grossPurchases - supplierReturnsTotal`. */
  totalPurchases: number;
  grossPurchases: number;
  supplierReturnsTotal: number;
  /** Customer receivables + supplier payables (the latter from the ledger, not tx.remaining). */
  totalRemaining: number;
  customerReceivables: number;
  supplierPayables: number;
  totalExpenses: number;
  grossProfit: number;
  netProfit: number;
  totalShipping: number;
  totalShipLoss: number;
  /** Carrier took less than the invoice tariff (automatic Bosta settlement only). */
  totalShipSaving?: number;
  productRevenue?: number;
  productDiscounts?: number;
  shippingCollected?: number;
  shippingSubsidy?: number;
  shippingSubsidyOrders?: number;
  actualCarrierCost?: { amount: number; known: number; of: number; returnLegFees: number };
  shippingClassification?: any;
  /** «خسائر فشل التوصيل» — subtracted from grossProfit (shared/failed-delivery-accounting.util.ts). */
  failedDeliveries?: any;
  returnCount: number;
  totalReturns: number;
  totalDiscounts: number;
  totalDeposit: number;
  lowStockItems: InventoryItem[];
  recentTransactions: TransactionDocument[];
  topSellers: { name: string; qty: number }[];
  lowSellers: { name: string; qty: number }[];
}

/** Plain MSA lines describing how a sale's lines changed (matched by lineId, else code) — for the Shopify-difference notice. */
export function describeSaleLineChanges(before: any[], after: any[]): string[] {
  const key = (l: any) => String(l?.lineId || '') || 'c:' + String(l?.code || l?.name || '');
  const name = (l: any) => String(l?.name || l?.code || 'صنف');
  const a = new Map((after || []).map((l) => [key(l), l]));
  const b = new Map((before || []).map((l) => [key(l), l]));
  const out: string[] = [];
  for (const [k, o] of b) {
    const n = a.get(k);
    if (!n) { out.push(`حُذف صنف: ${name(o)} (كمية ${Number(o.qty) || 0})`); continue; }
    if ((Number(n.qty) || 0) !== (Number(o.qty) || 0)) out.push(`كمية ${name(o)}: ${Number(o.qty) || 0} ← ${Number(n.qty) || 0}`);
    if (Math.abs((Number(n.price) || 0) - (Number(o.price) || 0)) > 0.005) out.push(`سعر ${name(o)}: ${Number(o.price) || 0} ← ${Number(n.price) || 0}`);
  }
  for (const [k, n] of a) if (!b.has(k)) out.push(`أُضيف صنف: ${name(n)} (كمية ${Number(n.qty) || 0})`);
  return out;
}
import { COURIER_HAS_PARCEL_STATUSES, afterSalesCollectedAt, cairoDay, collectedDateCorrection, courierHasParcel, courierCollectedButOnBoard, courierCollectedUpdate } from '../shared/courier-collected.util';

@Injectable()
export class TransactionsService implements ClassificationInit {
  /**
   * Records once, on the first start of a build that classifies shipping discounts, the moment the
   * new classification began (shipping-breakdown.util.ts). Never changed afterwards; reports show it.
   * A failure here must not stop the API — it is retried on the next start.
   */
  async onModuleInit(): Promise<void> {
    try { await ensureClassificationEffectiveDate(this.transactionModel.db, String(process.env.BUILD_NUMBER || process.env.APP_VERSION || '')); }
    catch (e) { console.warn('[classification] effective date not recorded:', (e as Error).message); }
    // «خسائر فشل التوصيل» applies from the first start of this build (owner, Dec 6, 2026) — the date
    // the report states. The rule itself counts only records carrying `fault`, which older ones lack.
    try {
      await this.transactionModel.db.collection('classificationchanges').updateOne(
        { key: FAILED_DELIVERY_ACCOUNTING_KEY },
        { $setOnInsert: { key: FAILED_DELIVERY_ACCOUNTING_KEY, effectiveAt: new Date().toISOString(),
          build: String(process.env.BUILD_NUMBER || process.env.APP_VERSION || 'dev') } },
        { upsert: true },
      );
    } catch (e) { console.warn('[failed-delivery] effective date not recorded:', (e as Error).message); }
    // The owner-approved historical correction (257 invoices) — applied once, in the background, only to
    // the approved ids that are still unchanged. Never blocks or fails startup (shipping-discount-correction.ts).
    (async () => {
      for (const approval of APPROVED_SHIPPING_CORRECTIONS) {
        try {
          const r: any = await applyApprovedShippingCorrection(this.transactionModel.db, approval);
          if (!r.skipped) console.log(`[shipping-discount] ${approval.runId}: ${r.written} invoices, ${r.ordersWritten} order records, changed ${r.skippedChanged.length}, missing ${r.missingFromPlan.length}`);
        } catch (e) { console.warn(`[shipping-discount] ${approval.runId} failed:`, (e as Error).message); }
      }
    })();
  }

  @PushOptional() @PushInject(NotificationsService) private readonly notifications?: NotificationsService;
  // Promotions audit log (global module) — records an offer taken off an invoice line.
  @PushOptional() @PushInject(PromotionAuditService) private readonly promoAudit?: PromotionAuditService;
  @PushOptional() @PushInject(ShopifyDepositMetafieldsService) private readonly depositMetafields?: ShopifyDepositMetafieldsService;
  // Editing an order whose Bosta shipment is not picked up yet updates the delivery (shared/bosta-shipment-edit.util.ts).
  @PushOptional() @PushInject(forwardRef(() => BostaService)) private readonly bostaShipments?: BostaService;
  /** أسعار الموردين (خطوة 4) — فاتورة الشراء بتحدّثها. سعر عرض، مش تكلفة ربح. */
  @PushOptional() @PushInject(ProductSuppliersService) private readonly productSuppliers?: ProductSuppliersService;
  /** متوسط التكلفة (خطوة 3) — فواتير الشراء بس بتغيّره. */
  @PushOptional() @PushInject(ProductCostService) private readonly productCost?: ProductCostService;

  /**
   * يوم البيع (القاهرة) اللي العرض بيتحدد عليه. ⚠ فورم البيع بيحفظ `date` = لحظة الحفظ بتوقيت UTC
   * و`transactionDate` = اليوم المختار؛ قراءة أول 10 حروف من UTC بين 12 و2 بالليل بتطلع امبارح.
   */
  private saleDayOf(tx: { transactionDate?: string; date?: string }): string {
    const chosen = String(tx?.transactionDate || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(chosen)) return chosen;
    const d = tx?.date ? new Date(tx.date) : null;
    return d && !isNaN(d.getTime()) ? cairoToday(d) : cairoToday();
  }

  /** أسعار وعروض المنتجات لسطور فاتورة بيع (بالكود). قراءة صغيرة: الحقول المطلوبة بس. */
  /**
   * shared/price-offer.util.ts → settleOfferRemovals, with the perm rule and HTTP errors.
   * `callerPerms === undefined` = an internal caller copying lines it already holds (after-sales),
   * which is allowed — every HTTP entry passes the caller's perms.
   */
  /**
   * «الباقات الذكية» a sale used — decided here, never from the client. Used by create, update
   * (only for invoices already tracked) and Shopify approveOrder. Never throws: attribution is a
   * report field and must not block a sale.
   */
  async smartBundlesFor(sale: { items?: any[]; discountCodeId?: string; discount?: number; shippingDiscount?: number; shipCost?: number; itemsTotal?: number; total?: number }, session?: any): Promise<any[]> {
    try {
      const settings: any = session ? await this.settingsService.getSettings(session) : await this.settingsService.getSettings();
      return deriveAppliedBundles(sale.items, sale.discountCodeId, settings?.discountBundles || [], settings?.discountCodes || [],
        invoiceDiscount(sale as any));
    } catch {
      return [];
    }
  }

  settleOfferRemovalsOrThrow(items: any[] | undefined, stored: any[] | undefined, actor: string, callerRole: string | undefined,
    callerPerms: string[] | undefined, productOf: (line: any) => any) {
    const allowed = callerPerms === undefined || callerRole === 'admin' || callerPerms.includes('promotions-offers');
    try {
      return settleOfferRemovals(items, stored, { actor: actor || 'غير معروف', allowed, productOf });
    } catch (e) {
      if (e instanceof OfferRemovalError) throw e.kind === 'forbidden' ? new ForbiddenException(e.message) : new BadRequestException(e.message);
      throw e;
    }
  }

  /** After the write succeeded: one audit line per offer taken off an invoice line. */
  logOfferRemovals(actor: string, txRef: string, added: Array<{ code: string; name: string; offerName: string; reason: string }>) {
    for (const a of added) void this.promoAudit?.recordManage({ name: actor }, { kind: 'offer', action: 'removed-from-invoice',
      label: a.offerName, ref: a.code, txRef, reason: `${a.name}: ${a.reason}` });
  }

  private async productsForPricing(items: any[] | undefined): Promise<Map<string, any>> {
    const codes = [...new Set((items || []).map((i) => String(i?.code || '').trim()).filter(Boolean))];
    if (!codes.length) return new Map();
    const rows: any[] = await this.transactionModel.db.collection('products')
      .find({ code: { $in: codes } }, { projection: { code: 1, sellPrice: 1, priceOffers: 1 } }).toArray();
    const m = new Map<string, any>();
    for (const r of rows) if (!m.has(String(r.code).trim())) m.set(String(r.code).trim(), r);
    return m;
  }

  /** المخزون الإجمالي الحالي لكل كود (كل المخازن) — للمتوسط. */
  private async stockOfFn(session?: ClientSession): Promise<(code: string) => number> {
    const inv = session ? await this.getInventory(session) : await this.getInventory();
    return this.stockOfFromInventory(inv);
  }
  private stockOfFromInventory(inv: InventoryItem[]): (code: string) => number {
    const map = new Map(inv.map((r) => [String(r.code || '').trim(), Number(r.current) || 0]));
    return (code: string) => map.get(String(code || '').trim()) ?? 0;
  }

  async reactToComment(id: string, commentId: string, userId: string, userName: string, reaction: unknown) {
    const result = await setCommentReaction(this.transactionModel, id, commentId, false, userId, userName, reaction, async event => {
      const recipientId = await this.notifications?.notifyCommentReaction('transaction', event);
      if (recipientId) try { this.presence?.emitToUser(recipientId, 'notification:new', { source: 'reaction' }); } catch { /* best effort */ }
    });
    try { this.presence?.emitEvent('comment:reaction', { kind: 'transaction', id, ...result }); } catch { /* best effort */ }
    return result;
  }

  private readonly logger = new Logger(TransactionsService.name);

  constructor(
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    @InjectModel(ReturnRequest.name)
    private readonly returnRequestModel: Model<ReturnRequestDocument>,
    @InjectModel(SupplierReturnOrder.name)
    private readonly supplierReturnModel: Model<SupplierReturnOrderDocument>,
    // Read-only, for the cancellations report — orders cancelled on the Shopify page never become
    // a transaction, so they are invisible to every other query in this service.
    @InjectModel(ShopifyOrder.name)
    private readonly shopifyOrderModel: Model<ShopifyOrderDocument>,
    // Schema-only, same pattern and reason as ShopifyOrder above: fee-only carrier deductions
    // never become a transaction, so they are invisible to every other query in this service.
    @InjectModel(CarrierImport.name)
    private readonly carrierImportModel: Model<CarrierImportDocument>,
    private readonly productsService: ProductsService,
    private readonly vaultService: VaultService,
    private readonly presence: PresenceGateway,
    private readonly mentionsService: MentionsService,
    private readonly discountOtpService: DiscountOtpService,
    private readonly settingsService: SettingsService,
    private readonly shopifyAdmin: ShopifyAdminService,
    private readonly supplierLedgerService: SupplierLedgerService,
    private readonly suppliersService: SuppliersService,
    @Inject(forwardRef(() => InventoryMovementsService))
    private readonly inventoryMovementsService: InventoryMovementsService,
    // Closing a failed delivery must also close its follow-up ticket, or the
    // order says "done" while the ticket keeps escalating on somebody's screen.
    @Inject(forwardRef(() => FollowUpsService))
    private readonly followUpsService: FollowUpsService,
    private readonly depositReceiptsService: DepositReceiptsService,
  ) {}

  /**
   * Queues the Shopify deposit metafields of a linked sale after its deposit may have changed
   * (edit, cancellation, undo, restore). Called after the save; never throws, never calls Shopify.
   */
  private async queueDepositMetafields(tx: any, reason: string): Promise<void> {
    if (!tx?.shopifyOrderId || tx.type !== 'مبيعات' || !this.depositMetafields) return;
    try {
      const hasDeposits = Array.isArray(tx.deposits) && tx.deposits.length > 0;
      if (hasDeposits) await this.depositMetafields.requestSync(tx.shopifyOrderId, reason);
      else await this.depositMetafields.requestSyncIfTracked(tx.shopifyOrderId, reason);
    } catch { /* the queue logs its own failures */ }
  }

  // ── Concurrent edit lock: txId → { user, since } ──
  private readonly _editLocks = new Map<string, { user: string; since: number }>();
  private readonly _LOCK_TTL_MS = 5 * 60 * 1000; // 5 minutes auto-expire

  tryAcquireEditLock(txId: string, user: string, userId?: string): { ok: boolean; lockedBy?: string } {
    const existing = this._editLocks.get(txId);
    if (existing && Date.now() - existing.since < this._LOCK_TTL_MS && existing.user !== user) {
      return { ok: false, lockedBy: existing.user };
    }
    this._editLocks.set(txId, { user, since: Date.now() });
    const initials = user.trim().split(/\s+/).slice(0, 2).map(w => w[0] || '').join('');
    this.emit('tx:editing', { txId, user, initials, userId });
    return { ok: true };
  }

  acquireEditLock(txId: string, user: string, userId?: string): void {
    this._editLocks.set(txId, { user, since: Date.now() });
    const initials = user.trim().split(/\s+/).slice(0, 2).map(w => w[0] || '').join('');
    this.emit('tx:editing', { txId, user, initials, userId });
  }

  releaseEditLock(txId: string): void {
    this._editLocks.delete(txId);
    this.emit('tx:editing-done', { txId });
  }

  getEditLockStatus(txId: string): { locked: boolean; user?: string } {
    const existing = this._editLocks.get(txId);
    if (!existing || Date.now() - existing.since >= this._LOCK_TTL_MS) {
      if (existing) this._editLocks.delete(txId);
      return { locked: false };
    }
    return { locked: true, user: existing.user };
  }

  // ── Duplicate submission guard: fingerprint → timestamp ──
  private readonly _recentSubmissions = new Map<string, number>();
  private readonly _SUBMIT_DEDUP_MS = 15000; // 15 seconds

  private assertNotDuplicateSubmission(type: string, ref: string, clientName: string, total: number, user: string): void {
    const key = `${user}|${type}|${ref}|${clientName}|${total}`;
    const lastAt = this._recentSubmissions.get(key);
    if (lastAt && Date.now() - lastAt < this._SUBMIT_DEDUP_MS) {
      throw new BadRequestException(
        'تم رصد إرسال مكرر — تم تسجيل نفس المعاملة للتو. انتظر لحظة قبل إعادة المحاولة'
      );
    }
    this._recentSubmissions.set(key, Date.now());
    // Prune old entries to prevent unbounded growth
    if (this._recentSubmissions.size > 500) {
      const cutoff = Date.now() - this._SUBMIT_DEDUP_MS * 2;
      this._recentSubmissions.forEach((ts, k) => { if (ts < cutoff) this._recentSubmissions.delete(k); });
    }
  }

  private emit(event: string, payload: unknown): void {
    try { this.presence?.emitEvent(event, payload); } catch { /* swallow */ }
  }

  notifyUnitIdentitiesChanged(transactionId?: string, unitId?: string): void {
    this.emit('inventory:unit-identities-changed', { transactionId, unitId });
  }
  notifyAfterSalesChanged(id: string, originalTransactionId: string): void {
    this.emit('after-sales:updated', { id, originalTransactionId });
  }
  notifyAfterSalesTransactionChanged(id: string): void {
    this.emit('tx:updated', { _id: id });
  }

  /**
   * Notes written when a pending return/exchange request is approved (ReturnsService).
   * If a row was wrongly stored as مشتريات, inventory and purchase totals still treat it as إرجاع للمخزن.
   */
  private isApprovedReturnInboundNotes(notes: string | undefined): boolean {
    const n = String(notes || '');
    return (
      n.includes('مرتجع معتمد (طلب كان معلقاً)') ||
      n.startsWith('استبدال — مرتجع:')
    );
  }

  private isCustomerReturnToStockType(type: string): boolean {
    return type === 'مرتجع مبيعات' || type === 'مرتجع';
  }

  /** Inbound qty for المخزن from عميل — not شراء من مورد. */
  private transactionAddsReturnToStock(tx: TransactionDocument): boolean {
    if (this.isCustomerReturnToStockType(tx.type)) {
      return true;
    }
    const ref = String(tx.ref || '').trim();
    if (
      tx.type === 'مشتريات' &&
      (/-RET$/i.test(ref) || this.isApprovedReturnInboundNotes(tx.notes))
    ) {
      return true;
    }
    return false;
  }

  /**
   * Quantity a returned line contributes to sellable stock.
   *
   * A unit returned as تالف is refunded to the customer but never becomes sellable again, so it
   * contributes 0. Before this, `تلف الشحنة` returns went straight back into available stock — the
   * warehouse showed damaged goods as on-hand and the loss was never recognised anywhere.
   *
   * Both derived-inventory loops (`getAvailableQtyByProductCode` and `getInventory`) must go
   * through this. They are the only two places stock is computed, and if they disagree the
   * oversell guard and the inventory screen show different numbers for the same product.
   */
  private returnedItemQtyForStock(item: { qty?: number; condition?: string }): number {
    if (String(item.condition || '').trim() === 'تالف') {
      return 0;
    }
    return Number(item.qty) || 0;
  }

  /**
   * Profit given up by approved customer returns — subtracted from gross profit.
   *
   * A سليم unit costs us the margin only: we refund the price but the goods come back, so the cost
   * is recovered as inventory. A تالف unit costs us the **whole price** — it is refunded and never
   * re-enters stock (`returnedItemQtyForStock` returns 0 for it), so the cost is lost too. Valuing
   * both at the margin would understate the loss on damaged goods by exactly their cost.
   *
   * Shared by getDashboard() and getReports(), which carried byte-identical copies of this loop.
   */
  private computeReturnedProfitLoss(
    approvedReturns: ReturnRequestDocument[],
    products: { code: string; buyPrice: number }[],
  ): number {
    let lost = 0;
    for (const ret of approvedReturns) {
      let linePrices = 0;
      for (const item of (ret.items || []) as {
        code?: string;
        price?: number;
        qty?: number;
        condition?: string;
      }[]) {
        const product = products.find((p) => p.code === item.code);
        const cost = lineUnitCost(item, product ? product.buyPrice : 0);
        const qty = Number(item.qty) || 0;
        const damaged = String(item.condition || '').trim() === 'تالف';
        linePrices += (Number(item.price) || 0) * qty;
        // A sound piece comes back into stock, so its cost returns; a damaged one does not.
        if (!damaged) lost -= cost * qty;
      }
      // ⚠ The revenue reversed is the refund (`total`) — the same figure net sales subtract — not
      // the original line price, which is before the invoice discount. Using the line price made the
      // profit side and the sales side reverse different amounts for one return.
      lost += Number(ret.total) > 0 ? Number(ret.total) : linePrices;   // old rows without a total
    }
    return lost;
  }

  /** A customer return created by approving a ReturnRequest — not a supplier return. */
  private isCustomerReturnTransaction(tx: TransactionDocument): boolean {
    if (this.isCustomerReturnToStockType(tx.type)) {
      return true;
    }
    return (
      tx.type === 'مشتريات' && /-RET(-\d+)?$/i.test(String(tx.ref || '').trim())
    );
  }

  /**
   * Flags the ReturnRequest behind a cancelled return transaction as reversed.
   *
   * Matches on the stored link first, then on the ref, because `returnTxId` is written in a second
   * save after the transaction is created and may be absent on rows written before that field
   * existed. Never throws: a cancellation whose money has already moved must not fail because the
   * back-reference could not be updated.
   */
  private async markReturnRequestReversed(
    tx: TransactionDocument,
    reason: string,
    cancelledBy: string,
  ): Promise<void> {
    const ref = String(tx.ref || '').trim();
    const or: Record<string, unknown>[] = [{ returnTxId: String(tx._id) }];
    if (ref) {
      or.push({ returnTxRef: ref });
    }
    try {
      const updated = await this.returnRequestModel
        .findOneAndUpdate(
          { status: 'معتمد', reversedAt: null, $or: or },
          {
            $set: {
              reversedAt: new Date().toISOString(),
              reversedBy: cancelledBy,
              reversalReason: reason || 'إلغاء معاملة المرتجع',
            },
          },
        )
        .exec();
      if (!updated) {
        this.logger.warn(
          `[performCancellation] RETURN_REQUEST_NOT_LINKED tx=${ref || String(tx._id)} — لم يُعثر على طلب استرجاع معتمد مرتبط؛ راجع التقارير يدوياً`,
        );
      }
    } catch (e) {
      this.logger.error(
        `[performCancellation] RETURN_REVERSAL_FLAG_FAILED tx=${ref || String(tx._id)}: ${(e as Error).message}`,
      );
    }
  }

  /** True only for supplier purchases (رقم مرجعي أرقام فقط في الواجهة؛ لا يشمل إرجاع العميل). */
  private transactionAddsSupplierPurchases(tx: TransactionDocument): boolean {
    if (tx.type !== 'مشتريات') {
      return false;
    }
    const ref = String(tx.ref || '').trim();
    if (/-RET$/i.test(ref) || this.isApprovedReturnInboundNotes(tx.notes)) {
      return false;
    }
    return true;
  }

  /**
   * Total value of settled supplier returns in a date window — the amount to subtract from gross
   * purchases so the KPI reports what was actually bought and kept.
   *
   * Read from SupplierReturnOrder, NOT from the 'مرتجع مشتريات' transactions, deliberately: that
   * transaction is created with `total: refundAmount` (see SupplierReturnsService.complete) — only
   * the CASH-refund slice. A return settled as debt-offset or supplier credit produces a
   * transaction with total 0, so netting from the transaction stream would subtract nothing for
   * exactly the returns that matter most. `r.total` on the order is the full economic value.
   *
   * Only 'مكتمل' returns count, and reversed ones are excluded — a reversal undoes the inventory,
   * vault and ledger effects, so its value must not stay deducted. NOTE: a reversed return KEEPS
   * status 'مكتمل' (the `reversal` field is what marks it), so the status check alone is not enough.
   */
  private async getSettledSupplierReturns(
    from?: string,
    to?: string,
  ): Promise<SupplierReturnOrderDocument[]> {
    const query: Record<string, unknown> = {
      status: 'مكتمل',
      $or: [{ reversal: null }, { reversal: { $exists: false } }],
    };
    // Day-window bounds — see date-window.util.ts for why `$lte` is widened rather than exact.
    const window = dateWindowQuery(from, to);
    if (window) query.returnDate = window;
    return this.supplierReturnModel.find(query).exec();
  }

  /** Convenience sum over the above — the figure subtracted from gross purchases. */
  private async getSettledSupplierReturnsTotal(
    from?: string,
    to?: string,
  ): Promise<number> {
    const rows = await this.getSettledSupplierReturns(from, to);
    return rows.reduce((sum, r) => sum + (Number(r.total) || 0), 0);
  }

  /**
   * What we currently owe all suppliers, per the supplier ledger — the authoritative payable.
   * Suppliers in credit (negative balance) contribute 0 rather than offsetting someone else's
   * debt: a prepayment with supplier A is not a reduction of what we owe supplier B.
   * Falls back to 0 if the ledger is unreachable, so a dashboard never fails to render.
   */
  private async getTotalSupplierDebt(): Promise<number> {
    try {
      const balances = await this.supplierLedgerService.getAllBalances();
      return Object.values(balances).reduce(
        (sum, b) => sum + Math.max(0, Number(b.debt) || 0),
        0,
      );
    } catch {
      return 0;
    }
  }

  /**
   * Classifies a transaction's inventory-movement type + sign for the Inventory Movement Log.
   * `sign` is the direction stock moves when this transaction is CREATED (+1 = stock in, -1 = stock out);
   * callers reversing an effect (cancellation) flip the sign themselves.
   * Returns null for transaction types that never affect stock.
   */
  private classifyInventoryMovement(
    tx: TransactionDocument,
  ): { type: InventoryMovementType; sign: 1 | -1 } | null {
    if (this.transactionAddsSupplierPurchases(tx)) return { type: 'مشتريات', sign: 1 };
    if (this.transactionAddsReturnToStock(tx)) return { type: 'مرتجع مبيعات', sign: 1 };
    if (tx.type === 'مبيعات') return { type: 'مبيعات', sign: -1 };
    if (tx.type === 'مرتجع مشتريات') return { type: 'مرتجع مشتريات', sign: -1 };
    return null;
  }

  /** Resolves a supplierId for ledger posting — prefers an explicit id, falls back to name matching. Never throws. */
  private async resolveSupplierIdForLedger(
    explicitSupplierId: string | undefined,
    clientName: string,
  ): Promise<string> {
    if (explicitSupplierId) return explicitSupplierId;
    if (!clientName) return '';
    try {
      const suppliers = await this.suppliersService.findAll();
      const match = suppliers.find(
        (s) => s.name.trim().toLowerCase() === clientName.trim().toLowerCase(),
      );
      return match ? String(match._id) : '';
    } catch {
      return '';
    }
  }

  /**
   * A purchase edited onto another supplier. Allowed only while no money has moved on it (no
   * deposit, no live payment, no credit applied, no write-off, no settled supplier return): then
   * its open debt moves from the old supplier's ledger to the new one. Once money moved, the cash
   * belongs to the old supplier's account — the invoice must be cancelled and re-entered instead.
   * The new supplier must exist in the suppliers list (its id is what the ledger is keyed on).
   */
  private async planPurchaseSupplierMove(
    existing: TransactionDocument,
    dto: UpdateTransactionDto,
  ): Promise<{ fromId: string; toId: string; toName: string } | null> {
    if (existing.type !== 'مشتريات' || existing.cancelled || dto.client === undefined) return null;
    const norm = (v: unknown) => String(v || '').trim().replace(/\s+/g, ' ').toLowerCase();
    if (norm(dto.client) === norm(existing.client)) return null;
    if (!this.transactionAddsSupplierPurchases(existing)) return null;
    const live = ((existing.payments || []) as any[]).some((p) => !p?.reversed && (Number(p?.amount) || 0) > 0);
    const moved = (Number(existing.deposit) || 0) > 0 || live
      || (Number((existing as any).creditApplied) || 0) > 0
      || writeOffAmountOf(existing as unknown as PurchaseLike) > 0
      || returnOffsetAmountOf(existing as unknown as PurchaseLike) > 0;
    const txIdStr = String(existing._id);
    const returned = await this.supplierReturnModel
      .exists({
        $or: [{ originalTransactionId: txIdStr }, { 'linkedInvoices.transactionId': txIdStr }],
        status: 'مكتمل',
        reversal: null,
      })
      .exec()
      .catch(() => null);
    if (moved || returned) {
      throw new BadRequestException(
        'لا يمكن تغيير مورد فاتورة سُدِّد عليها مبلغ أو استُخدم فيها رصيد أو أُقفل متبقيها أو عليها مرتجع — ألغِ الفاتورة وأعد إدخالها باسم المورد الصحيح',
      );
    }
    const fromId = await this.resolveSupplierIdForLedger(existing.supplierId, existing.client || '');
    const all = await this.suppliersService.findAll();
    const to = all.find((sp) => norm(sp.name) === norm(dto.client));
    if (!to) throw new BadRequestException('المورد الجديد غير موجود في قائمة الموردين — اختره من القائمة');
    if (fromId && String(to._id) === String(fromId)) return null;
    return { fromId, toId: String(to._id), toName: to.name };
  }

  private async applyPurchaseSupplierMove(
    tx: TransactionDocument,
    move: { fromId: string; toId: string; toName: string },
    by: string,
  ): Promise<TransactionDocument> {
    const txRef = tx.ref || String(tx._id);
    const open = Math.round((Number(tx.remaining) || 0) * 100) / 100;
    await this.transactionModel.updateOne({ _id: tx._id }, { $set: { supplierId: move.toId } }).exec();
    if (open > 0 && this.transactionAddsSupplierPurchases(tx)) {
      const day = new Date().toISOString().split('T')[0];
      try {
        if (move.fromId) {
          await this.supplierLedgerService.postManualAdjustment({
            supplierId: move.fromId,
            supplierName: tx.client || '',
            date: day,
            amount: -open,
            reason: `نقل فاتورة مشتريات #${txRef} إلى المورد ${move.toName}`,
            employee: by,
          });
        }
        await this.supplierLedgerService.postManualAdjustment({
          supplierId: move.toId,
          supplierName: move.toName,
          date: day,
          amount: open,
          reason: `فاتورة مشتريات #${txRef} منقولة من مورد آخر`,
          employee: by,
        });
      } catch (err) {
        this.logger.error(
          `CRITICAL: purchase #${txRef} moved to supplier ${move.toId} but the ledger move failed — both supplier balances need a manual adjustment.`,
          err instanceof Error ? err.stack : String(err),
        );
      }
    }
    const fresh = await this.transactionModel.findById(tx._id).exec();
    return fresh || tx;
  }

  /**
   * Posts a correcting supplier-ledger entry when a purchase invoice's PAYABLE changes outside the
   * payment flow — i.e. on edit and on cancellation.
   *
   * Why this exists: `create()` posts a purchase-debt entry of (total - deposit) and `collect()`
   * posts payments, but `update()` and `cancel()` historically posted NOTHING. So editing an
   * invoice's total, or cancelling it outright, left the original debt standing in the ledger
   * forever while the invoice itself said something different. Every such divergence had to be
   * found by reconciling against a supplier statement and patched by hand — which is exactly the
   * incident that motivated this method.
   *
   * `delta` is the change in what we owe: negative reduces the payable (a discount, a
   * cancellation), positive increases it (an invoice corrected upward). Zero is a no-op.
   *
   * Posted as a 'manual-adjustment' with `sourceType:'transaction'` and the transaction's id, so
   * the entry is traceable back to the invoice that caused it and reads clearly in the ledger.
   * Never throws — the vault and the invoice are already committed by the time this runs, and a
   * ledger failure must not roll those back. It is logged as CRITICAL for manual correction.
   */
  private async adjustSupplierLedgerForPayableChange(
    tx: TransactionDocument,
    delta: number,
    by: string,
    reason: string,
  ): Promise<void> {
    if (tx.type !== 'مشتريات') return;
    const amount = Number(delta) || 0;
    if (!amount) return;
    // Stock-return transactions (ref ending -RET) are inventory bookkeeping, not supplier trade —
    // they never post a purchase-debt entry, so they must not post a correction either.
    if (!this.transactionAddsSupplierPurchases(tx)) return;
    const txRef = tx.ref || String(tx._id);
    try {
      const supplierId = await this.resolveSupplierIdForLedger(
        tx.supplierId,
        tx.client || '',
      );
      if (!supplierId) {
        this.logger.warn(
          `adjustSupplierLedgerForPayableChange: no supplierId resolvable for #${txRef} — ledger left untouched (delta ${amount})`,
        );
        return;
      }
      await this.supplierLedgerService.postManualAdjustment({
        supplierId,
        supplierName: tx.client || '',
        date: new Date().toISOString().split('T')[0],
        amount,
        reason,
        employee: by,
      });
    } catch (err) {
      this.logger.error(
        `CRITICAL: purchase #${txRef} changed by ${amount} ج but the supplier-ledger correction failed — the supplier balance is now out of sync and needs a manual adjustment.`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }

  /**
   * Closes the unpaid remainder of a purchase invoice the supplier has waived — a credit memo.
   *
   * The invoice's `total` and `items` are deliberately LEFT UNTOUCHED: it is a document exchanged
   * with the supplier, and rewriting its value makes our copy disagree with theirs while burying
   * the reason inside a changed number. Instead `remaining` goes to 0, the status becomes مكتمل,
   * and a matching 'invoice-write-off' entry cancels the payable in the ledger. Both sides move
   * together, so the invoice list and the supplier balance can never disagree afterwards.
   *
   * Unlike the fire-and-forget ledger corrections elsewhere in this service, the ledger entry is
   * posted FIRST and its failure aborts the whole operation: closing the invoice without cancelling
   * the debt would leave the supplier balance overstated with no invoice left to explain it — the
   * precise failure this feature exists to prevent.
   */
  async writeOffRemaining(
    id: string,
    reason: string,
    by: string,
  ): Promise<TransactionDocument> {
    const tx = await this.transactionModel.findById(id).exec();
    if (!tx) throw new NotFoundException('المعاملة غير موجودة');
    if (tx.type !== 'مشتريات') {
      throw new BadRequestException('إقفال المتبقي متاح لفواتير المشتريات فقط');
    }
    if (tx.cancelled) {
      throw new BadRequestException('لا يمكن إقفال متبقي معاملة ملغاة');
    }
    if (!reason || !reason.trim()) {
      throw new BadRequestException('يجب إدخال سبب إقفال المتبقي');
    }
    const remaining = Number(tx.remaining) || 0;
    if (remaining <= 0) {
      throw new BadRequestException('لا يوجد متبقٍ على هذه الفاتورة');
    }
    if (!this.transactionAddsSupplierPurchases(tx)) {
      throw new BadRequestException('هذه المعاملة ليست فاتورة مشتريات من مورد');
    }

    const supplierId = await this.resolveSupplierIdForLedger(
      tx.supplierId,
      tx.client || '',
    );
    if (!supplierId) {
      throw new BadRequestException(
        'تعذّر تحديد المورد لهذه الفاتورة — لا يمكن إقفال المتبقي دون تسجيله في سجل المديونية',
      );
    }

    // Ledger first: if this throws, the invoice is untouched and nothing is inconsistent.
    await this.supplierLedgerService.postInvoiceWriteOff({
      supplierId,
      supplierName: tx.client || '',
      transactionId: String(tx._id),
      transactionRef: tx.ref || String(tx._id),
      date: new Date().toISOString().split('T')[0],
      amount: remaining,
      reason: reason.trim(),
      employee: by,
    });

    tx.remaining = 0;
    tx.payStatus = 'مكتمل';
    // A second waiver (after an undone payment reopened the invoice) ADDS to the first: the
    // invoice's waived total is what edit/cancel read, and overwriting it lost the first waiver.
    const prevWriteOff = (tx as unknown as { writeOff?: any }).writeOff || null;
    const prevAmount = writeOffAmountOf(tx as unknown as PurchaseLike);
    const history = Array.isArray(prevWriteOff?.history)
      ? prevWriteOff.history
      : prevAmount > 0
        ? [{ amount: prevAmount, reason: prevWriteOff?.reason || '', by: prevWriteOff?.by || '', at: prevWriteOff?.at || '' }]
        : [];
    const now = new Date().toISOString();
    (tx as unknown as { writeOff?: unknown }).writeOff = {
      amount: Math.round((prevAmount + remaining) * 100) / 100,
      reason: reason.trim(),
      by,
      at: now,
      history: [...history, { amount: remaining, reason: reason.trim(), by, at: now }],
    };
    tx.markModified('writeOff');
    const saved = await tx.save();
    this.emit('tx:updated', { tx: saved, action: 'write-off-remaining' });
    return saved;
  }

  /**
   * Reverses the supplier-ledger 'payment' entry that `collect()` posted for a purchase payment.
   *
   * Every path that undoes a purchase payment MUST call this. The vault side was always reversed,
   * but the ledger side was not — so an undone payment stayed deducted from the supplier balance
   * forever, understating what we owe. That is exactly how the Talla Home balance drifted: three
   * payments were undone in the vault, their ledger entries survived, and the balance had to be
   * patched by hand with two manual adjustments.
   *
   * Matched on (sourceType:'transaction', sourceId, entryType:'payment', reversed:false) and always
   * takes the NEWEST such entry, mirroring the LIFO order in which payments are undone. Never
   * throws: a reversal that fails must not roll back an already-committed vault reversal, so the
   * failure is logged loudly for manual correction instead.
   */
  private async reverseSupplierPaymentLedgerEntry(
    tx: TransactionDocument,
    by: string,
    reason: string,
    which: { paymentId?: string; amount?: number } = {},
  ): Promise<void> {
    if (tx.type !== 'مشتريات') return;
    const txRef = tx.ref || String(tx._id);
    try {
      const supplierId = await this.resolveSupplierIdForLedger(
        tx.supplierId,
        tx.client || '',
      );
      if (!supplierId) {
        this.logger.warn(
          `reverseSupplierPaymentLedgerEntry: no supplierId resolvable for #${txRef} — ledger left untouched`,
        );
        return;
      }
      const entries = await this.supplierLedgerService.findBySupplier(supplierId);
      const open = entries.filter(
        (e) =>
          e.sourceType === 'transaction' &&
          String(e.sourceId) === String(tx._id) &&
          e.entryType === 'payment' &&
          !e.reversed,
      );
      // Exactly the undone payment's row when it carries the payment id. Older rows have no id:
      // take the newest of those with the same amount, then the newest of those at all. A row that
      // belongs to ANOTHER payment (it carries a different id) is never taken — undoing 300 used to
      // reverse the newest row, the 200, leaving the balance 100 low.
      const idOf = (e: any) => String((e?.meta as any)?.paymentId || '');
      const legacy = open.filter((e) => !idOf(e));
      const amt = Math.round((Number(which.amount) || 0) * 100) / 100;
      const target =
        (which.paymentId ? open.filter((e) => idOf(e) === String(which.paymentId)).pop() : undefined) ||
        (amt > 0 ? legacy.filter((e) => Math.abs(Math.abs(Number(e.amount) || 0) - amt) < 0.01).pop() : undefined) ||
        (which.paymentId || amt > 0 ? legacy.pop() : open.pop());
      if (!target) {
        this.logger.warn(
          `reverseSupplierPaymentLedgerEntry: no open payment entry for #${txRef} — nothing to reverse`,
        );
        return;
      }
      await this.supplierLedgerService.reverseEntry(String(target._id), by, reason);
    } catch (err) {
      this.logger.error(
        `CRITICAL: vault reversal for purchase #${txRef} succeeded but the supplier-ledger reversal failed — the supplier balance is now understated and needs a manual adjustment.`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }

  /** Non-cancelled مشتريات transactions for a supplier that contain the given product code, oldest-first. Used by supplier-return allocation (FIFO/average). */
  async findPurchasesBySupplierForCode(
    supplierId: string,
    supplierName: string,
    code: string,
  ): Promise<TransactionDocument[]> {
    const orConds: Record<string, unknown>[] = [];
    if (supplierId) orConds.push({ supplierId });
    if (supplierName) orConds.push({ client: supplierName });
    if (!orConds.length) return [];
    return this.transactionModel
      .find({
        type: 'مشتريات',
        cancelled: { $ne: true },
        $or: orConds,
        'items.code': code,
      })
      .sort({ date: 1 })
      .exec();
  }

  /** All (any type, including cancelled — caller filters) transactions matching a supplier by id or name. Used by the supplier-ledger backfill. */
  async findAllBySupplierName(
    supplierName: string,
  ): Promise<TransactionDocument[]> {
    if (!supplierName) return [];
    return this.transactionModel
      .find({ client: supplierName })
      .sort({ date: 1 })
      .exec();
  }

  /**
   * الحقول التقيلة اللي **بتتشال من قوائم** المعاملات.
   *
   * ⚠ `bostaRawResponse` كان **٧.٢٦ ميجا من أصل ٩.٤٥ ميجا (٧٧٪)** في `GET /transactions`
   *   على ٥٨٧ صف — ردّ خام من API شركة الشحن بيتخزن كامل لكل شحنة. بيتقرا في **شاشة
   *   واحدة بس** (مسار الطلب في `renderInvoiceViewPage`)، والقايمة عمرها ما لمسته،
   *   فكل مستخدم كان بيحمّله بالكامل في كل فتح للتطبيق.
   *
   * ⚠ ده استبعاد من **القراءات القائمية فقط**. `findById` بيرجع الدوكيومنت كامل،
   *   وصفحة الفاتورة بتجيب السجل الكامل عند الفتح (`_ivHydrateFull`). أي شاشة
   *   محتاجة الحقول دي لازم تعدّي على `GET /transactions/:id` — **متشيلهاش من هنا**.
   *
   * ⚠ متضيفش حقل جديد تقيل (raw/debug/log) للقوائم من غير ما تقيس نصيبه من الحمولة.
   */
  private static readonly LIST_EXCLUDED_FIELDS = {
    bostaRawResponse: 0,
    bostaStatusIgnoredEvents: 0,
    bostaTrackingEvents: 0,
    bostaAwbBase64: 0,
    bostaAwbType: 0,
  } as const;

  // The Pick-Up workspace groups every sale but reads financial and shipment
  // history only from the existing full transaction detail endpoint on demand.
  private static readonly PICKUP_WORKSPACE_EXCLUDED_FIELDS = {
    ...TransactionsService.LIST_EXCLUDED_FIELDS,
    editHistory: 0,
    carrierSettlement: 0,
    pickupHistory: 0,
    payments: 0,
    deposits: 0,
    deliveryAuditLog: 0,
    afterSalesEvents: 0,
    pickingExceptions: 0,
    bostaShippedAddress: 0,
  } as const;

  // The browser's list and dashboard never need the cached PDF or full audit trails.
  // Keep this projection independent of the legacy list contract below.
  private static readonly SUMMARY_FIELDS = [
    '_id', 'type', 'ref', 'date', 'transactionDate', 'createdAt', 'updatedAt',
    'client', 'phone', 'notes', 'employee', 'total', 'itemsTotal', 'deposit',
    'initialDeposit', 'remaining', 'discount', 'discountCode', 'discountCodeId',
    'discountCodeType', 'shopifyDiscountCodes', 'checkoutPayment', 'manualDiscount', 'manualDiscountType', 'shipCost',
    'actualShipCost', 'shipLoss', 'shipSaving', 'depMethod', 'collectMethod',
    // «شحن مجاني» in the list's shipping cell (`_freeShipOf`): the waived amount and Shopify's shipping discount.
    'freeShipping', 'shippingDiscount', 'shippingDiscountSource', 'shippingDiscountCodes',
    // «رسوم إعادة التوصيل» — shipping inside `total`; without it the list counts it as product sales.
    'redeliveryFee',
    // «رسوم فتح الشحنة» (Dec 13, 2026) — shipping inside `total`, same reason as redeliveryFee.
    'openPackageFee', 'openPackage',
    'payment', 'payStatus', 'cancelled', 'cancelReason', 'cancelRequest', 'tags',
    'items', 'supplier', 'supplierId', 'warehouseCode', 'bostaOrderId',
    'bostaTrackingNumber', 'bostaStatus', 'bostaStatusLabel', 'bostaLastSync',
    'bostaAwbPrints', 'pickupStatus', 'pickupRef', 'pickupDate', 'shippingAddress',
    'shippingCity', 'shippingGov', 'shippingBostaCity', 'shipCo', 'shipZone',
    'carrierCode', 'carrierSettlement', 'afterSales', 'afterSalesBundle', 'shipmentAttempts',
    'shippedAt', 'deliveredAt', 'deliverySource', 'bostaDeliveryException',
    'shopifyOrderId', 'creditApplied', 'writeOff', 'supplierReturnOffsets', 'deposits', 'payments',
    'depositReceipts', 'invoiceImageUrl', 'invoiceImages', 'failedDelivery',
    'externalFulfillment', 'codCollectionStatus', 'collectedAt', 'collectNote',
    'addressChangeConflict', 'shopifyCancelConflict', 'shipIssueState',
    'bostaIsDelayed', 'shipWithoutDeposit', 'prepChecked', 'depositDecision',
    'bostaShippingStatus', 'codCollectedAmount', 'codCollectionMethod',
    'comments', 'editHistory', 'shipTariff', 'prepShipCo', 'prepNote',
  ].join(' ');

  private static readonly OVERVIEW_FIELDS = [
    '_id', 'type', 'ref', 'date', 'createdAt', 'client', 'phone', 'deposit',
    'remaining', 'payStatus', 'cancelled', 'cancelRequest', 'carrierSettlement',
    'bostaOrderId', 'bostaTrackingNumber', 'bostaStatus', 'bostaLastSync',
    'bostaDeliveryException', 'pickupStatus', 'pickupDate', 'shippedAt',
    'deliveredAt', 'deliverySource', 'shipmentAttempts', 'shopifyOrderId',
    'shipIssueState', 'failedDelivery', 'shipCo', 'bostaIsDelayed',
  ].join(' ');

  // Keep every existing overview row and scalar used by Dashboard and the
  // Follow-ups order search. Only the large carrier audit object is narrowed.
  private static readonly DASHBOARD_OVERVIEW_FIELDS =
    TransactionsService.OVERVIEW_FIELDS.replace('carrierSettlement', [
      'carrierSettlement.status', 'carrierSettlement.reason',
      'carrierSettlement.variance', 'carrierSettlement.readAt',
      'carrierSettlement.remaining', 'carrierSettlement.deliveredAt',
      'carrierSettlement.fees.sizeName',
    ].join(' '));

  private summarySnapshots = new Map<string, { at: number; signature: string; rows: Record<string, any>[] }>();

  async findSummaryPage(options: {
    page?: number; limit?: number; search?: string; type?: string;
    status?: string; from?: string; to?: string; sort?: string; snapshot?: string;
  }, canSeePurchases: boolean): Promise<{ rows: Record<string, any>[]; total: number; page: number; pageSize: number; snapshot?: string }> {
    const page = Number.isSafeInteger(options.page) && options.page! > 0 ? options.page! : 1;
    const pageSize = Number.isSafeInteger(options.limit) && options.limit! > 0
      ? Math.min(options.limit!, 200) : 50;
    const filter: Record<string, any> = { archived: { $ne: true } };
    if (!canSeePurchases) filter.type = { $nin: ['مشتريات', 'مرتجع مشتريات'] };
    if (options.type) {
      filter.type = canSeePurchases ? options.type : { $eq: options.type, $nin: ['مشتريات', 'مرتجع مشتريات'] };
    }
    if (options.status) filter.payStatus = options.status;
    const and: Record<string, any>[] = [];
    if (options.from || options.to) {
      const window: Record<string, string> = {};
      if (options.from && /^\d{4}-\d{2}-\d{2}$/.test(options.from)) window.$gte = options.from;
      if (options.to && /^\d{4}-\d{2}-\d{2}$/.test(options.to)) window.$lte = options.to + '\uffff';
      if (Object.keys(window).length) and.push({ $or: [
        { transactionDate: window },
        { transactionDate: { $in: ['', null] }, date: window },
      ] });
    }
    if (options.search) {
      const term = String(options.search).trim().slice(0, 100).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (term) and.push({ $or: ['ref', 'client', 'phone', 'notes', 'bostaTrackingNumber']
        .map(field => ({ [field]: { $regex: term, $options: 'i' } })) });
    }
    if (and.length) filter.$and = and;
    const sorts: Record<string, Record<string, 1 | -1>> = {
      newest: { createdAt: -1, _id: -1 }, oldest: { createdAt: 1, _id: 1 },
      'date-desc': { date: -1, _id: -1 }, 'date-asc': { date: 1, _id: 1 },
      'amount-desc': { total: -1, _id: -1 }, 'amount-asc': { total: 1, _id: 1 },
    };
    const sort = sorts[options.sort || 'newest'] || sorts.newest;
    if (options.snapshot) {
      // A browser loading the complete index must page through one immutable list.
      // Live inserts/archives must not shift offsets or change totals between pages.
      this.summarySnapshots ||= new Map();
      const signature = JSON.stringify([canSeePurchases, filter, sort]);
      const now = Date.now();
      for (const [key, value] of this.summarySnapshots)
        if (now - value.at > 120000) this.summarySnapshots.delete(key);
      let key = options.snapshot;
      if (key === 'new') {
        const snapshot = await cachedRead(`transaction-summary:${signature}`, 3000, async () => {
          const data = await this.transactionModel.find(filter).select(TransactionsService.SUMMARY_FIELDS)
            .slice('editHistory', 1).sort(sort).lean().exec();
          return { key: randomUUID(), at: Date.now(), signature, rows: data.map(({ editHistory, ...row }) => ({
            ...row, hasEditHistory: Array.isArray(editHistory) && editHistory.length > 0,
          })) };
        });
        key = snapshot.key;
        this.summarySnapshots.set(key, snapshot);
        while (this.summarySnapshots.size > 16) this.summarySnapshots.delete(this.summarySnapshots.keys().next().value!);
      }
      const snapshot = this.summarySnapshots.get(key);
      if (!snapshot || snapshot.signature !== signature)
        throw new ConflictException('Transaction summary snapshot expired');
      return { rows: snapshot.rows.slice((page - 1) * pageSize, page * pageSize), total: snapshot.rows.length,
        page, pageSize, snapshot: key };
    }
    const [rows, total] = await Promise.all([
      this.transactionModel.find(filter).select(TransactionsService.SUMMARY_FIELDS)
        .slice('editHistory', 1).sort(sort).skip((page - 1) * pageSize).limit(pageSize).lean().exec(),
      this.transactionModel.countDocuments(filter).exec(),
    ]);
    return { rows: rows.map(({ editHistory, ...row }) => ({
      ...row, hasEditHistory: Array.isArray(editHistory) && editHistory.length > 0,
    })), total, page, pageSize };
  }

  async findStartupOverview(canSeePurchases: boolean): Promise<{ rows: Record<string, any>[]; activeCount: number }> {
    const visibility = canSeePurchases ? {} : { type: { $nin: ['مشتريات', 'مرتجع مشتريات'] } };
    const [rows, activeCount] = await cachedRead(`startup-overview:${canSeePurchases}`, 3000, () => Promise.all([
      this.transactionModel.find({ archived: { $ne: true }, ...visibility, $or: [
        { type: 'مبيعات' }, { 'cancelRequest.status': 'معلق' },
        { 'carrierSettlement.status': 'review' },
      ] }).select(TransactionsService.OVERVIEW_FIELDS).lean().exec(),
      this.transactionModel.countDocuments({ archived: { $ne: true }, cancelled: { $ne: true }, ...visibility }).exec(),
    ]));
    return { rows, activeCount };
  }

  /** Same visibility, rows, and active count as startup-overview, with only
   * Dashboard-needed carrier settlement fields. The original endpoint stays
   * available to existing consumers. */
  async findDashboardOverview(canSeePurchases: boolean): Promise<{ rows: Record<string, any>[]; activeCount: number }> {
    const visibility = canSeePurchases ? {} : { type: { $nin: ['مشتريات', 'مرتجع مشتريات'] } };
    const [rows, activeCount] = await cachedRead(`dashboard-overview:${canSeePurchases}`, 3000, () => Promise.all([
      this.transactionModel.find({ archived: { $ne: true }, ...visibility, $or: [
        { type: 'مبيعات' }, { 'cancelRequest.status': 'معلق' },
        { 'carrierSettlement.status': 'review' },
      ] }).select(TransactionsService.DASHBOARD_OVERVIEW_FIELDS).lean().exec(),
      this.transactionModel.countDocuments({ archived: { $ne: true }, cancelled: { $ne: true }, ...visibility }).exec(),
    ]));
    return { rows, activeCount };
  }

  async findMovementsPage(state: MovementsState, role: string | undefined, canSeePurchases: boolean) {
    const visibility = canSeePurchases ? {} : { type: { $nin: ['مشتريات', 'مرتجع مشتريات'] } };
    // Cache source rows, never a user's filters, exclusions or role masking.
    const [rows, returns, supplierReturns] = await cachedRead(`movements-sources:${canSeePurchases}`, 3000, () => Promise.all([
      this.transactionModel.find({ archived: { $ne: true }, ...visibility })
        .select(TransactionsService.SUMMARY_FIELDS).slice('editHistory', 1)
        .sort({ createdAt: -1, _id: -1 }).lean().exec(),
      this.returnRequestModel.find().lean().exec(),
      this.supplierReturnModel.find().select('status reversal returnDate createdAt total').lean().exec(),
    ]));
    const summaries = maskTransactionsForRole(rows.map(({ editHistory, ...row }) => ({
      ...row, hasEditHistory: Array.isArray(editHistory) && editHistory.length > 0,
    })), role);
    return buildMovementsPage(summaries, returns, supplierReturns, state);
  }

  async findMovementCustomerHistory(id: string, role: string | undefined) {
    const current = await this.transactionModel.findById(id).select('_id type phone client').lean().exec();
    if (!current || current.type !== 'مبيعات') return [];
    const rows = await this.transactionModel.find({ type: 'مبيعات', archived: { $ne: true } })
      .select('_id type phone client ref date transactionDate createdAt total').lean().exec();
    const key = (tx: { phone?: string; client?: string }) => {
      const digits = String(tx.phone || '').replace(/\D/g, '');
      return digits.length >= 10 ? digits.slice(-10) : String(tx.client || '').trim().toLowerCase();
    };
    const currentKey = key(current);
    if (!currentKey) return [];
    const history = rows.filter(row => String(row._id) !== String(current._id) && key(row) === currentKey)
      .sort((a, b) => new Date(b.transactionDate || b.date || (b as any).createdAt || 0).getTime()
        - new Date(a.transactionDate || a.date || (a as any).createdAt || 0).getTime());
    return maskTransactionsForRole(history, role);
  }

  async findAll(page?: number, limit?: number, canSeePurchases = true): Promise<Record<string, any>[]> {
    const query = this.transactionModel
      .find({ archived: { $ne: true }, ...(canSeePurchases ? {} : { type: { $nin: ['مشتريات', 'مرتجع مشتريات'] } }) })
      .select(TransactionsService.LIST_EXCLUDED_FIELDS)
      .sort({ createdAt: -1, _id: -1 });
    if (limit && limit > 0) {
      const skip = ((page || 1) - 1) * limit;
      query.skip(skip).limit(limit);
    }
    // The list is serialized immediately by the controller. Avoid hydrating
    // every row only to turn each document back into a plain object there.
    return query.lean().exec();
  }

  async findArchived(): Promise<TransactionDocument[]> {
    return this.transactionModel
      .find({ archived: true })
      .select(TransactionsService.LIST_EXCLUDED_FIELDS)
      .sort({ archivedAt: -1 })
      .exec();
  }

  async hardDelete(id: string, deletedBy: string): Promise<void> {
    const tx = await this.transactionModel.findById(id).exec();
    if (!tx) {
      throw new NotFoundException('المعاملة غير موجودة');
    }
    this.assertNotExchangePendingCollect(tx);
    if (!tx.archived) {
      throw new BadRequestException('يمكن حذف المعاملات المجمدة فقط');
    }
    await this.transactionModel.findByIdAndDelete(id).exec();
    this.emit('tx:deleted', { id, deletedBy, type: tx.type, date: tx.date });
  }

  async findById(id: string): Promise<TransactionDocument> {
    if (!isValidObjectId(id)) {
      throw new BadRequestException('معرّف المعاملة غير صالح');
    }
    const tx = await this.transactionModel.findById(id).exec();
    if (!tx) {
      throw new NotFoundException('المعاملة غير موجودة');
    }
    return tx;
  }

  async undoAfterSalesPreparation(id: string, caseId: string, by: string, actorId: string, context: DatabaseWriteContext) {
    const tx = await this.transactionModel.findById(id).session(context.session).lean();
    if (!tx || tx.cancelled || tx.archived || tx.afterSales?.caseId !== caseId || tx.afterSales?.role !== 'replacement' ||
      tx.afterSales.shipmentPending || tx.bostaOrderId || tx.shippedAt || tx.deliveredAt ||
      (tx.bostaStatus && !['CREATED', 'VALIDATION_ERROR'].includes(tx.bostaStatus))) throw new ConflictException('لا يمكن إلغاء تجهيز بديل دخل الشحن');
    const changed = await resetPickupPreparation(this.transactionModel, [id], by, actorId, undefined, context);
    if (!changed.includes(id)) throw new ConflictException('تغيرت حالة تجهيز البديل؛ حدّث الطلب');
    context.afterCommit.push(() => { this.emit('tx:updated', { txId: id, by }); this.notifyUnitIdentitiesChanged(id); });
  }

  async cancelAfterSalesReplacement(id: string, caseId: string, reason: string, by: string, context: DatabaseWriteContext) {
    const tx = await this.transactionModel.findById(id).session(context.session);
    if (!tx || tx.cancelled || tx.afterSales?.caseId !== caseId || tx.afterSales?.role !== 'replacement' || tx.afterSales.shipmentPending) throw new BadRequestException('لا يمكن إلغاء البديل في حالته الحالية');
    const inventory = await this.getInventory(context.session);
    const entries: RecordMovementEntry[] = [];
    for (const line of tx.items) {
      const item = inventory.find(i => i.code === line.code);
      if (!item) throw new BadRequestException('الصنف غير موجود');
      const before = Number(item.warehouseBalances?.[warehouseCode(tx.warehouseCode)] || 0);
      entries.push({ productId: item._id, productCode: line.code, productName: line.name,
        type: 'مرتجع مبيعات', qtyDelta: line.qty, qtyBefore: before, qtyAfter: before + line.qty,
        sourceTransactionId: id, sourceTransactionRef: tx.ref, sourceType: 'transaction-cancel', by,
        warehouseCode: tx.warehouseCode, afterSalesId: caseId, afterSalesRef: tx.afterSales.caseRef || '',
        originalInvoiceRef: tx.afterSales.originalRef || '', lifecycle: 'replacement-cancelled', reason });
      if (item.warehouseBalances) item.warehouseBalances[warehouseCode(tx.warehouseCode)] = before + line.qty;
    }
    // A deposit paid on the exchange difference («عربون على فرق الاستبدال») is real cash: it goes back from
    // the vault it entered. A request still waiting for a manager must be decided first.
    if (((tx as any).depositRequests || []).some((r: any) => ['معلق', 'قيد التسجيل'].includes(String(r?.status || '')))) {
      throw new ConflictException('عربون على فرق الاستبدال بانتظار البتّ فيه؛ اعتمده أو ارفضه قبل الإلغاء');
    }
    const now = new Date().toISOString(), refunds: any[] = [];
    for (const d of ((tx as any).deposits || []) as any[]) {
      if (d?.source !== 'deposit-receipt' || d.reversed || !(Number(d.amount) > 0)) continue;
      const entry = await this.vaultService.addSystemEntry(-Number(d.amount), d.method,
        `إلغاء بديل الاستبدال #${tx.ref} — رد عربون فرق الاستبدال ${d.method} — ${tx.client || ''} (بواسطة: ${by})`,
        now.slice(0, 10), 'إلغاء', tx.ref || id, { customer: tx.client || '' }, by, { afterSalesId: caseId, transactionId: id }, context);
      d.reversed = true; d.reversedAt = now; d.reversedBy = by;
      refunds.push({ method: d.method, amount: Number(d.amount), vaultEntryId: String(entry?._id || ''), at: now });
    }
    if (refunds.length) {
      (tx as any).cancellationDepositRefunds = [...((tx as any).cancellationDepositRefunds || []), ...refunds];
      tx.markModified('deposits');
    }
    tx.cancelled = true; tx.cancelReason = reason; tx.cancelledBy = by; tx.cancelledAt = now;
    await tx.save({ session: context.session });
    await this.inventoryMovementsService.record(entries, context);
    context.afterCommit.push(() => { this.emit('tx:cancelled', { txId: id, tx, by }); this.emit('inventory:changed', { reason: 'after-sales-cancel', txId: id }); });
  }

  async recordAfterSalesDelivery(id: string, by: string, context: DatabaseWriteContext) {
    const tx = await this.transactionModel.findById(id).session(context.session);
    if (!tx?.afterSales?.caseId) throw new BadRequestException('البديل غير مرتبط بطلب استبدال');
    const inventory = await this.getInventory(context.session);
    const units = await this.transactionModel.db.collection('inventoryunits').find({ 'assignment.transactionId': id }, { session: context.session }).toArray();
    const entries: RecordMovementEntry[] = tx.items.map(line => {
      const item = inventory.find(i => i.code === line.code);
      if (!item) throw new BadRequestException('الصنف غير موجود');
      const balance = Number(item.warehouseBalances?.[warehouseCode(tx.warehouseCode)] || 0);
      return { productId: item._id, productCode: line.code, productName: line.name, type: 'مبيعات',
        qtyDelta: 0, qtyBefore: balance, qtyAfter: balance, physicalQty: -Number(line.qty),
        sourceTransactionId: id, sourceTransactionRef: tx.ref, sourceType: 'transaction-update', by,
        warehouseCode: tx.warehouseCode, afterSalesId: tx.afterSales!.caseId, afterSalesRef: tx.afterSales!.caseRef || '',
        originalInvoiceRef: tx.afterSales!.originalRef || '', lifecycle: 'replacement-delivered',
        unitIds: units.filter(u => u.productId === String(item._id)).map(u => String(u._id)),
        reason: 'تأكيد خروج وتسليم البديل؛ الرصيد مخصوم سابقًا عند الحجز' };
    });
    await this.inventoryMovementsService.record(entries, context);
    context.afterCommit.push(() => this.emit('inventory:changed', { reason: 'after-sales-delivery', txId: id }));
  }

  async findByRef(ref: string, type?: string): Promise<TransactionDocument> {
    const query: Record<string, unknown> = { ref: Number(ref) || ref };
    if (type) query.type = type;
    const tx = await this.transactionModel.findOne(query).exec();
    if (!tx) throw new NotFoundException('الفاتورة غير موجودة');
    return tx;
  }

  /**
   * Resolves the carrier for a transaction being written and freezes its tariff.
   *
   * This is the ONLY place a carrier code is validated and a tariff snapshot is built. Every write
   * path — manual create, edit, and Shopify's approveOrder — goes through it, so the three cannot
   * drift the way they did when each hand-assembled its own shipping fields.
   *
   * Rules:
   *   - Only sales carry a carrier. A purchase or a return has no outbound shipment, and writing
   *     one would put supplier invoices into the shipping report.
   *   - The code is validated against the backend's own carrier list, never trusted from the
   *     client, and an unknown code is REJECTED rather than silently dropped: a rejected save
   *     leaves the operator on screen to fix it, whereas dropping it files the shipment under
   *     «غير محدد» with nobody aware.
   *   - A caller that sends only a legacy `shipCo` name still works — the name is resolved to a
   *     code where possible. This is what keeps the change additive.
   *   - `shipCo` is DERIVED from the code so the many consumers that render it verbatim keep
   *     working untouched.
   *   - `source` records where the price came from, so a manual override is visible in reports
   *     instead of being indistinguishable from the configured tariff.
   */
  private async resolveCarrierForWrite(input: {
    type?: string;
    carrierCode?: string;
    shipCo?: string;
    shipZone?: string;
    shipCost?: number;
    /**
     * Forces `shipTariff.source`, bypassing the on/off-tariff comparison.
     *
     * Set to 'shopify' for an order whose shipping amount came from the storefront: that figure
     * is what the CUSTOMER paid, it is not derived from any carrier tariff, and measuring it
     * against one would misreport every such order as a manual override.
     */
    priceOrigin?: TxShipTariff['source'];
  }, session?: ClientSession): Promise<{ carrierCode: string; shipCo: string; shipTariff: TxShipTariff | null }> {
    const rawCode = String(input.carrierCode || '').trim();
    const rawName = String(input.shipCo || '').trim();

    // Non-sales never carry a carrier.
    if (input.type && input.type !== 'مبيعات') {
      return { carrierCode: '', shipCo: rawName, shipTariff: null };
    }

    if (rawCode && !isValidCarrier(rawCode)) {
      throw new BadRequestException('شركة الشحن غير معروفة');
    }

    // Fall back to resolving the legacy free-text name; '' when it matches nothing.
    const code = rawCode || carrierCodeFromName(rawName);

    if (!code) {
      // No carrier identified — keep whatever name was sent (possibly '') and record no tariff.
      // Reports bucket this under LEGACY_CARRIER_CODE rather than dropping the row.
      return { carrierCode: '', shipCo: rawName, shipTariff: null };
    }

    const zone: ShipZone = input.shipZone === 'cairo' ? 'cairo' : 'gov';
    const price = Number(input.shipCost);
    const hasPrice = Number.isFinite(price);

    // Configured tariff wins as the reference point; the seed value only covers a carrier that was
    // never given a price in Settings. `??` not `||` — a genuinely free (0) shipment is a real
    // tariff, and treating it as missing is the falsy bug this registry exists to avoid.
    const configured = await this.carrierTariffFromSettings(code, zone, session);
    const reference = configured ?? carrierSeedPrice(code, zone);

    const source: TxShipTariff['source'] =
      input.priceOrigin ??
      (hasPrice && reference !== undefined && Math.round(price) !== Math.round(reference)
        ? 'manual'
        : 'settings');

    return {
      carrierCode: code,
      shipCo: this.carrierDisplayName(code),
      shipTariff: {
        zone,
        price: hasPrice ? price : (reference ?? 0),
        source,
        at: new Date().toISOString(),
      },
    };
  }

  /**
   * The carrier's configured price for a zone, or undefined when Settings holds none.
   *
   * ⚠ Matches on `code` first and only then on the display name — a settings row written before
   * the registry existed has no code until SettingsService backfills it.
   */
  private async carrierTariffFromSettings(code: string, zone: ShipZone, session?: ClientSession): Promise<number | undefined> {
    try {
      const settings = session ? await this.settingsService.getSettings(session) : await this.settingsService.getSettings();
      const cos: any[] = Array.isArray((settings as any).shipCos) ? (settings as any).shipCos : [];
      const row = cos.find((c) => (c?.code || carrierCodeFromName(c?.name || '')) === code);
      if (!row) return undefined;
      const v = zone === 'cairo' ? row.cairo : row.gov;
      return Number.isFinite(Number(v)) ? Number(v) : undefined;
    } catch {
      // Settings being unreadable must not fail a sale — fall back to the seed tariff.
      return undefined;
    }
  }

  /** Display name for a carrier: the Settings name if the operator renamed it, else the registry label. */
  private carrierDisplayName(code: string): string {
    return carrierDef(code)?.en || carrierLabel(code, 'ar');
  }

  async create(dto: CreateTransactionDto, callerRole?: string,
    receiptUpload?: { draftId: string; actor: ReceiptActor }, notificationActor?: string,
    context?: DatabaseWriteContext, scannedSale = false, afterSalesInternal = false,
    /** Perms of the person behind an HTTP request. Omitted by internal callers (after-sales copies). */
    callerPerms?: string[]): Promise<TransactionDocument> {
    if (afterSalesInternal && (!context || !['مبيعات', 'مرتجع'].includes(dto.type))) throw new BadRequestException('After-sales documents require an atomic workflow');
    if (context && !afterSalesInternal && !(scannedSale && dto.type === 'مبيعات') && (!['مشتريات', 'مرتجع مشتريات'].includes(dto.type) || receiptUpload)) throw new BadRequestException('سياق المخزون الذري مخصص لمشتريات المورد أو مرتجعاته');
    if (context && dto.type === 'مشتريات' && !this.transactionAddsSupplierPurchases(dto as unknown as TransactionDocument)) throw new BadRequestException('تحويل الاستلام يتطلب مشتريات مورد فعلية، وليس سجلاً قديماً لمرتجع عميل');
    if (dto.manualDepositReceiptId && !receiptUpload) throw new BadRequestException('أكّد فحص الإيصال قبل حفظ المعاملة');
    const employee = (dto as unknown as { employee?: string }).employee || '';
    // High-value discount OTP enforcement (admin is exempt; skip entirely when otpEnabled=false)
    const discountAmt = Number((dto as unknown as { discount?: number }).discount) || 0;
    if (discountAmt > 0 && callerRole !== 'admin') {
      const settings = context ? await this.settingsService.getSettings(context.session) : await this.settingsService.getSettings();
      const otpEnabled = settings.otpEnabled !== false; // default true
      if (otpEnabled) {
        const limit = Number(settings.highValueDiscountLimit ?? 200);
        if (discountAmt > limit) {
          const otpId = (dto as unknown as { highValueDiscountOtpId?: string }).highValueDiscountOtpId || '';
          await this.discountOtpService.assertOtpForTransaction(otpId, discountAmt);
        }
      }
    }
    if (!context) this.assertNotDuplicateSubmission(
      dto.type,
      String(dto.ref ?? ''),
      String((dto as unknown as { client?: string }).client ?? ''),
      Number((dto as unknown as { total?: number }).total) || 0,
      employee,
    );
    await this.assertRetailRefForPersist(dto.type, dto.ref, undefined, context?.session);
    const destinationWarehouse = await requireWarehouse(this.transactionModel.db, dto.warehouseCode, context?.session);
    await this.assertWarehouseChange(null, { ...dto, warehouseCode: destinationWarehouse }, context?.session);
    await this.assertOutboundWithinAvailableStock(dto.type, dto.items);
    // Purchase OTP enforcement (staff only, when purchaseOtpEnabled=true)
    if (dto.type === 'مشتريات' && callerRole !== 'admin') {
      const purchaseSettings = context ? await this.settingsService.getSettings(context.session) : await this.settingsService.getSettings();
      if (purchaseSettings.purchaseOtpEnabled) {
        await this.discountOtpService.assertPurchaseOtp(dto.purchaseOtpId || '');
      }
    }
    // For purchases: check vault balance covers the deposit/upfront payment
    if (dto.type === 'مشتريات') {
      const depositPaid = (dto as unknown as { deposit?: number }).deposit || 0;
      if (depositPaid > 0) {
        const method = (dto as unknown as { depMethod?: string }).depMethod || 'كاش';
        if (context) await this.vaultService.assertSufficientBalance(method, depositPaid, context);
        else await this.vaultService.assertSufficientBalance(method, depositPaid);
      }
      // Applying standing supplier credit: verify it's actually available right before acting —
      // matches this codebase's existing check-then-act posture for stock/vault checks above,
      // no locking infra introduced.
      const creditApplied = Number((dto as unknown as { creditApplied?: number }).creditApplied) || 0;
      if (creditApplied > 0) {
        const supplierId = await this.resolveSupplierIdForLedger(
          dto.supplierId,
          (dto as unknown as { client?: string }).client || '',
        );
        if (!supplierId) {
          throw new BadRequestException('لا يمكن تطبيق رصيد آجل بدون تحديد المورد');
        }
        const { credit } = context ? await this.supplierLedgerService.getBalanceSummary(supplierId, context) : await this.supplierLedgerService.getBalanceSummary(supplierId);
        if (creditApplied > credit) {
          throw new BadRequestException(
            `الرصيد الآجل المتاح (${credit} ج) أقل من المبلغ المطلوب تطبيقه (${creditApplied} ج)`,
          );
        }
      }
    }
    // Pre-creation stock snapshot for the Inventory Movement Log — taken BEFORE the transaction
    // exists so this transaction's own items don't pollute their own "before" balance.
    const _invSnapshotBefore = context ? await this.getInventory(context.session) : await this.getInventory();

    const carrier = await this.resolveCarrierForWrite({
      type: dto.type,
      carrierCode: (dto as unknown as { carrierCode?: string }).carrierCode,
      shipCo: (dto as unknown as { shipCo?: string }).shipCo,
      shipZone: (dto as unknown as { shipZone?: string }).shipZone,
      shipCost: (dto as unknown as { shipCost?: number }).shipCost,
    }, context?.session);

    // ⚠ `date` is normalised to YYYY-MM-DD rather than stored as the client sent it. Sending a
    //   full ISO timestamp is what produced 326 of 521 rows in the mixed state that made the
    //   last day of every report period drop those rows (see date-window.util.ts). The window
    //   helpers tolerate both formats; this stops new rows joining them.
    // عروض الأسعار: السطر بيسجّل السعر الأساسي ومصدر سعره (عرض / أساسي / يدوي) حسب يوم البيع،
    // و«شيل العرض من السطر» بيتثبّت هنا — قبل أي أثر جانبي (حجز إيصال العربون)، فالرفض مايسيبش حاجة.
    const priceOf = dto.type === 'مبيعات' ? await this.productsForPricing(dto.items as any[]) : new Map();
    const saleDay = this.saleDayOf(dto as any);
    let pricedSaleItems: any[] | undefined;
    let offerRemovalsAdded: Array<{ code: string; name: string; offerName: string; reason: string }> = [];
    if (dto.type === 'مبيعات') {
      const stamped = stampSaleLinePrices(dto.items as any[], (code) => priceOf.get(code) ?? null, saleDay);
      const settled = this.settleOfferRemovalsOrThrow(stamped, [], notificationActor || employee, callerRole, callerPerms,
        (line) => priceOf.get(String(line?.code || '').trim()) ?? null);
      pricedSaleItems = settled.items;
      offerRemovalsAdded = settled.added;
    }
    const receipt = receiptUpload
      ? await this.depositReceiptsService.claimManualReceipt(receiptUpload.draftId, dto, receiptUpload.actor, context?.session)
      : undefined;
    let tx: TransactionDocument;
    try {
      // خطوة 2: سطر البيع ياخد تكلفته لحظة الإنشاء، من نفس لقطة المخزون اللي فوق
      // (فيها سعر تكلفة كل منتج). أي تكلفة جاية مع الطلب بتتشال. shared/line-cost.util.ts
      const costAt = new Date().toISOString();
      // خطوة 3: التكلفة = متوسط التكلفة لو اتحسب، وإلا سعر الكارت (currentUnitCost).
      const costByCode = new Map(_invSnapshotBefore.map((row) => [String(row.code || '').trim(), knownUnitCost(row)]));
      const saleItems = dto.type === 'مبيعات' ? stampSaleLineCosts(pricedSaleItems as any[], (code) => costByCode.get(code) ?? null, costAt) : undefined;
      const data = {
        ...dto,
        ...(dto.type === 'مبيعات' ? { items: saleItems } : {}),
        // Every sale saved from now on carries the field (empty when no bundle applied) — that is what "tracked" means.
        ...(dto.type === 'مبيعات' ? { appliedBundles: await this.smartBundlesFor({ ...(dto as any), items: saleItems }, context?.session) } : {}),
        warehouseCode: destinationWarehouse,
        ...carrier,
        ...(receipt ? { depositReceipts: [receipt] } : {}),
        ...(dto.date ? { date: normalizeDateOnly(dto.date) } : {}),
      };
      tx = context ? (await this.transactionModel.create([data], { session: context.session }))[0] : await this.transactionModel.create(data);
    } catch (error) {
      if (receipt) await this.depositReceiptsService.releaseManualReceipt(receipt.id, context?.session);
      throw error;
    }
    if (receipt) await this.depositReceiptsService.consumeManualReceipt(receipt.id, String(tx._id), context?.session);
    if (offerRemovalsAdded.length) this.logOfferRemovals(notificationActor || employee, tx.ref || '', offerRemovalsAdded);

    // Link discount OTP to created transaction (audit trail)
    const otpIdForLink = (dto as unknown as { highValueDiscountOtpId?: string }).highValueDiscountOtpId || '';
    if (otpIdForLink && discountAmt > 0) {
      try {
        const attach = () => this.discountOtpService.attachToTransaction(otpIdForLink, String(tx._id), tx.ref || '').catch(() => {});
        if (context) context.afterCommit.push(attach); else await attach();
      } catch {
        // non-fatal
      }
    }
    // Link purchase OTP to created transaction (audit trail)
    if (dto.purchaseOtpId && dto.type === 'مشتريات') {
      try {
        const attach = () => this.discountOtpService.attachToTransaction(dto.purchaseOtpId!, String(tx._id), tx.ref || '').catch(() => {});
        if (context) context.afterCommit.push(attach); else await attach();
      } catch {
        // non-fatal
      }
    }

    // Record initial deposit if paid
    const deposit = (dto as unknown as { deposit?: number }).deposit || 0;
    const depMethod = (dto as unknown as { depMethod?: string }).depMethod || 'كاش';

    if (deposit > 0 && !afterSalesInternal) {
      if (!tx.deposits) tx.deposits = [];
      tx.deposits.push({
        id: receipt?.id || this.genPaymentId(),
        ...(receipt ? { source: 'deposit-receipt', receiptId: receipt.id } : {}),
        amount: deposit,
        method: depMethod,
        note: 'عربون أول - عند إنشاء المعاملة',
        date: new Date().toISOString(),
        by: employee,
      });
      if (context) await tx.save({ session: context.session }); else await tx.save();
    }

    if (!afterSalesInternal) {
      if (context) await this.recordVaultForTransaction(tx, receipt?.id, context);
      else await this.recordVaultForTransaction(tx, receipt?.id);
    }

    // التدقيق المحاسبي: مرتجع للمورد بيطلّع القطع بتكلفتها الفعلية ويعيد حساب المتوسط
    // (applySupplierReturn) — بالمخزون اللي قبل المرتجع، وبعد الـcommit لو فيه transaction.
    if (tx.type === 'مرتجع مشتريات' && this.productCost) {
      const stockBeforeReturn = this.stockOfFromInventory(_invSnapshotBefore);
      const applyReturn = () => this.productCost?.applySupplierReturn(tx.toObject ? tx.toObject() : tx, stockBeforeReturn, notificationActor || employee || 'النظام');
      if (context) context.afterCommit.push(() => { void applyReturn(); });
      else await applyReturn();
    }

    if (tx.type === 'مشتريات' && this.transactionAddsSupplierPurchases(tx)) {
      // خطوة 3: الفاتورة تحدّث متوسط تكلفة كل صنف فيها، بالمخزون اللي كان قبلها (نفس لقطة
      // حركة المخزون). بعد الـcommit لو فيه transaction. applyPurchase مابترميش استثناء.
      const stockBefore = this.stockOfFromInventory(_invSnapshotBefore);
      const applyAvg = () => this.productCost?.applyPurchase(tx.toObject ? tx.toObject() : tx, stockBefore, notificationActor || employee || 'النظام');
      if (context) context.afterCommit.push(() => { void applyAvg(); });
      else await applyAvg();
      const supplierId = await this.resolveSupplierIdForLedger(
        tx.supplierId,
        tx.client || '',
      );
      const creditApplied = Number((dto as unknown as { creditApplied?: number }).creditApplied) || 0;
      if (supplierId) {
        // فاتورة الشراء كانت بتتحفظ بالاسم بس (34 من 39) — نثبّت المورد اللي اتطابق.
        if (!tx.supplierId) {
          await this.transactionModel.updateOne({ _id: tx._id }, { $set: { supplierId } }, context ? { session: context.session } : {});
          tx.supplierId = supplierId;
        }
        // خطوة 4: أسعار الموردين. بعد الـcommit لو فيه transaction، عشان فاتورة اتلغت
        // ماتسيبش سعر بيشاور عليها. recordPurchase مابترميش استثناء.
        const recordPrices = () => this.productSuppliers?.recordPurchase(
          tx.toObject ? tx.toObject() : tx, supplierId, tx.client || '', notificationActor || employee || 'النظام');
        if (context) context.afterCommit.push(() => { void recordPrices(); });
        else await recordPrices();
        const debt = {
          supplierId,
          supplierName: tx.client || '',
          transactionId: String(tx._id),
          transactionRef: tx.ref || String(tx._id),
          date: this.formatTxDateForVault(tx),
          total: Number(tx.total) || 0,
          // Both cash paid now AND credit applied reduce the NEW debt this purchase posts —
          // credit itself is separately consumed via postCreditUsed below.
          upfrontDeposit: (Number(tx.deposit) || 0) + creditApplied,
          employee,
        };
        if (context) await this.supplierLedgerService.postPurchaseDebt(debt, context);
        else await this.supplierLedgerService.postPurchaseDebt(debt);
        if (creditApplied > 0) {
          const creditEntry = {
            supplierId,
            supplierName: tx.client || '',
            transactionId: String(tx._id),
            transactionRef: tx.ref || String(tx._id),
            date: this.formatTxDateForVault(tx),
            amount: creditApplied,
            employee,
          };
          if (context) await this.supplierLedgerService.postCreditUsed(creditEntry, context);
          else await this.supplierLedgerService.postCreditUsed(creditEntry);
        }
      }
    }
    try {
      const movementInfo = this.classifyInventoryMovement(tx);
      if (movementInfo) {
        const byCodeBefore = new Map(_invSnapshotBefore.map((r) => [String(r.code).trim(), r]));
        const movementEntries: RecordMovementEntry[] = [];
        for (const item of tx.items || []) {
          const code = String(item.code || '').trim();
          const invRow = byCodeBefore.get(code);
          if (!invRow) continue;
          const qtyBefore = Number(invRow.warehouseBalances?.[warehouseCode(tx.warehouseCode)] || 0);
          const qtyDelta = movementInfo.sign * (tx.type === 'مرتجع' ? this.returnedItemQtyForStock(item) : (Number(item.qty) || 0));
          const afterSales = tx.afterSales;
          const damagedReceipt = afterSalesInternal && tx.type === 'مرتجع' && item.condition === 'تالف';
          if (!qtyDelta && !damagedReceipt) continue;
          movementEntries.push({
            productId: invRow._id,
            productCode: code,
            productName: item.name || invRow.name,
            type: movementInfo.type,
            qtyDelta,
            qtyBefore,
            qtyAfter: qtyBefore + qtyDelta,
            sourceTransactionId: String(tx._id),
            sourceTransactionRef: tx.ref || String(tx._id),
            sourceType: 'transaction-create',
            by: employee || 'مستخدم',
            ...(afterSales?.caseId ? { afterSalesId: afterSales.caseId, afterSalesRef: afterSales.caseRef || '',
              originalInvoiceRef: afterSales.originalRef || '', warehouseCode: tx.warehouseCode,
              lifecycle: tx.type === 'مرتجع' ? damagedReceipt ? 'returned-damaged' : 'returned-sound' : 'replacement-reserved',
              physicalQty: tx.type === 'مرتجع' ? Number(item.qty) : 0, quarantinedQty: damagedReceipt ? Number(item.qty) : 0,
              unitIds: (item as any).unitIds || [], reason: tx.type === 'مرتجع' ? damagedReceipt ? 'استلام مرتجع تالف — عزل دون زيادة المتاح للبيع' : 'استلام وفحص مرتجع سليم — إضافة للمتاح للبيع' : 'حجز كمية فاتورة البديل — لم يتم التسليم بعد',
              notes: `${afterSales.caseRef || ''} — الفاتورة الأصلية #${afterSales.originalRef || ''}` } : {}),
          });
          if (invRow.warehouseBalances) invRow.warehouseBalances[warehouseCode(tx.warehouseCode)] = qtyBefore + qtyDelta;
        }
        if (context) await this.inventoryMovementsService.record(movementEntries, context);
        else await this.inventoryMovementsService.record(movementEntries);
      }
    } catch (err) {
      if (context) throw err;
      this.logger.error(
        `[create] inventory movement logging failed for tx ${tx._id}: ${(err as Error).message}`,
        (err as Error).stack,
      );
    }
    if (tx.type === 'مبيعات' && !tx.shopifyOrderId && !afterSalesInternal) {
      const notifySale = async () => {
      const itemCount = (tx.items || []).reduce((sum, item) => sum + item.qty, 0);
      await this.notifications?.enqueue('order', 'order:tx:' + tx._id, tx.ref, 'tx:' + tx._id, undefined, undefined, { orderTotal: tx.total, itemCount });
      for (const d of tx.deposits || []) await this.notifications?.enqueue('deposit', 'deposit:' + (d.receiptId || String(tx._id) + ':' + d.id), tx.ref, 'tx:' + tx._id, undefined, undefined,
        { actorName: receipt?.submittedBy || notificationActor || d.by, amount: d.amount, vaultName: d.method, receiptId: d.receiptId, depositId: d.id });
      };
      if (context) context.afterCommit.push(notifySale); else await notifySale();
    }
    const emit = () => { this.emit('tx:created', { tx, by: employee });
    this.emit('inventory:changed', {
      reason: 'tx:created',
      txId: String(tx._id),
      txType: tx.type,
      items: (tx.items || []).map((it) => ({ name: it.name, qty: it.qty })),
    });
    };
    if (context) context.afterCommit.push(emit); else emit();
    // vault:changed is already emitted by vaultService.addSystemEntry with full payload (amount, seg, balances)
    return tx;
  }

  /**
   * For مبيعات / مشتريات: ref must be digits-only when set; unique among non-cancelled txs.
   */
  private async assertRetailRefForPersist(
    type: string,
    refRaw: string | undefined,
    excludeId?: string,
    session?: ClientSession,
  ): Promise<void> {
    if (type !== 'مبيعات' && type !== 'مشتريات') {
      return;
    }
    const ref = String(refRaw ?? '').trim();
    if (!ref) {
      if (type === 'مبيعات') {
        throw new BadRequestException('الرقم المرجعي مطلوب');
      }
      if (type === 'مشتريات') {
        throw new BadRequestException('رقم الفاتورة مطلوب للمشتريات');
      }
      return;
    }
    if (!/^\d+$/.test(ref)) {
      throw new BadRequestException('الرقم المرجعي يقبل أرقاماً فقط');
    }
    const conflictQuery: Record<string, unknown> = {
      ref,
      cancelled: { $ne: true },
    };
    if (excludeId) {
      conflictQuery._id = { $ne: excludeId };
    }
    const exists = await sessionQuery(this.transactionModel.findOne(conflictQuery), session).exec();
    if (exists) {
      throw new BadRequestException(
        'هذا الرقم المرجعي مسجّل مسبقاً في معاملة أخرى',
      );
    }
  }

  private doesTransactionTypeConsumeStock(type: string): boolean {
    return type === 'مبيعات' || type === 'مرتجع مشتريات';
  }

  private aggregateOutboundQtyByCode(
    items: { code: string; qty: number }[],
  ): Map<string, number> {
    const map = new Map<string, number>();
    for (const it of items || []) {
      const codeNorm = String(it.code || '').trim();
      const qty = Number(it.qty) || 0;
      if (!codeNorm || qty <= 0) {
        continue;
      }
      map.set(codeNorm, (map.get(codeNorm) || 0) + qty);
    }
    return map;
  }

  private async getAvailableQtyByProductCode(
    excludeTransactionId?: string,
  ): Promise<Map<string, number>> {
    const products = await this.productsService.findAll();
    const transactions = await this.transactionModel
      .find({ cancelled: { $ne: true }, archived: { $ne: true } })
      .exec();
    const txs = excludeTransactionId
      ? transactions.filter((t) => String(t._id) !== excludeTransactionId)
      : transactions;
    // Must mirror getInventory() exactly — this map is the oversell guard, and stock the admin
    // wrote down manually is stock that cannot be sold.
    const adjustmentsByCode =
      await this.inventoryMovementsService.getManualAdjustmentQtyByProductCode();
    const result = new Map<string, number>();
    for (const product of products) {
      const productCodeNorm = String(product.code || '').trim();
      if (!productCodeNorm) {
        continue;
      }
      let purchases = 0;
      let sales = 0;
      let returnsToStock = 0;
      txs.forEach((tx) => {
        (tx.items || []).forEach((item) => {
          if (String(item.code || '').trim() !== productCodeNorm) {
            return;
          }
          if (this.transactionAddsSupplierPurchases(tx)) {
            purchases += Number(item.qty) || 0;
          } else if (this.transactionAddsReturnToStock(tx)) {
            returnsToStock += this.returnedItemQtyForStock(item);
          } else if (tx.type === 'مبيعات' || tx.type === 'مرتجع مشتريات') {
            sales += Number(item.qty) || 0;
          }
        });
      });
      const openingBal = Math.max(
        0,
        Math.floor(Number(product.openingBalance) || 0),
      );
      result.set(
        productCodeNorm,
        openingBal +
          purchases +
          returnsToStock -
          sales +
          (adjustmentsByCode.get(productCodeNorm) || 0),
      );
    }
    return result;
  }

  private async assertOutboundWithinAvailableStock(
    type: string,
    items: { code: string; qty: number }[],
    excludeTransactionId?: string,
  ): Promise<void> {
    if (!this.doesTransactionTypeConsumeStock(type)) {
      return;
    }
    const needed = this.aggregateOutboundQtyByCode(items);
    if (needed.size === 0) {
      throw new BadRequestException(
        'لا توجد كميات صالحة في الأصناف لهذه المعاملة',
      );
    }
    const available = await this.getAvailableQtyByProductCode(
      excludeTransactionId,
    );
    const shortages: string[] = [];
    needed.forEach((qty, code) => {
      const have = available.get(code);
      if (have === undefined) {
        shortages.push(`${code} (غير مسجل كصنف)`);
        return;
      }
      if (qty > have) {
        shortages.push(`${code}: المطلوب ${qty} — المتاح في المخزن ${have}`);
      }
    });
    if (shortages.length > 0) {
      throw new BadRequestException(
        'لا يُسمح ببيع أو خصم كمية أكبر من المخزون — ' +
          shortages.join('؛ '),
      );
    }
  }

  /**
   * A «مرتجع مشتريات» transaction is the automatic entry SupplierReturnsService.complete writes
   * for a supplier return (SR-…): its items took the pieces out of stock, while the debt offset,
   * the invoice offsets, the cost event and the returned units live on the return and the ledger.
   * Editing or cancelling this copy alone moves stock / cash and leaves all of those behind, so
   * both are refused here; the correction is the return's own «عكس المرتجع» (which cancels this
   * entry with `supplierReturnReversal`) followed by a new return.
   */
  private assertNotSupplierReturnEntry(tx: TransactionDocument, action: 'edit' | 'cancel'): void {
    if (tx.type !== 'مرتجع مشتريات') return;
    throw new BadRequestException({
      code: 'SUPPLIER_RETURN_ENTRY_LOCKED',
      message: action === 'edit'
        ? 'هذه المعاملة قيد آلي لمرتجع مورد ولا تُعدَّل مباشرة — افتح المرتجع من ملف المورد واعكسه، ثم سجّل مرتجعًا جديدًا'
        : 'هذه المعاملة قيد آلي لمرتجع مورد ولا تُلغى مباشرة — استخدم «عكس المرتجع» من ملف المورد ليُعكس الرصيد والفواتير معها',
    });
  }

  /**
   * Blocks edit/cancel/delete for exchange replacement sales that still owe the company.
   */
  private assertNotExchangePendingCollect(tx: TransactionDocument, editing = false): void {
    // A sale bundled into an exchange waybill: its delivery and collection belong to that case.
    // It may still be edited until the waybill exists (the COD is read at shipping); never cancelled
    // or removed while bundled — detach it from the case first.
    const bundle = (tx as any).afterSalesBundle;
    if (bundle?.caseId && (bundle.shipmentPending || !editing)) {
      throw new BadRequestException(bundle.shipmentPending
        ? `الطلب يُشحن مع استبدال ${bundle.caseRef || ''}؛ بعد إنشاء البوليصة تُدار تسويته من ملف الاستبدال`
        : `الطلب مضموم لشحنة الاستبدال ${bundle.caseRef || ''}؛ افصله من ملف الاستبدال أولًا`);
    }
    if (tx.afterSales?.hasCases) throw new BadRequestException('الفاتورة لها طلب استرجاع أو استبدال مرتبط؛ لا يمكن تغيير مستندها الأصلي');
    if (tx.afterSales?.caseId) throw new BadRequestException('هذه المعاملة مرتبطة بخدمة ما بعد البيع؛ استخدم ملف الاسترجاع أو الاستبدال لتسويتها');
    const ref = String(tx.ref || '');
    const remaining = tx.remaining || 0;
    const isLocked =
      tx.type === 'مبيعات' &&
      /-EXC$/i.test(ref) &&
      tx.payStatus === 'معلق' &&
      remaining > 0 &&
      !tx.cancelled;
    if (isLocked) {
      throw new BadRequestException(
        'معاملة استبدال عليها متبقي لصالح الشركة — لا يُسمح بالتعديل أو الإلغاء أو الحذف قبل تحصيل المبلغ من العميل',
      );
    }
  }

  /**
   * The edit lock is a FULFILLMENT rule, not a payment one.
   *
   * `payStatus === 'مكتمل'` only says the money settled. For a prepaid/Instapay
   * order that is true from the first minute, while the goods may sit in the
   * warehouse for days — so gating edits on it locked precisely the orders most
   * likely to still need a correction. It also contradicted this service, whose
   * update() already handles a completed sale by posting `totalDelta` to the vault.
   *
   * Mirrors `txFulfillmentStage()` / `txEditGate()` in the frontend —
   * ⚠ keep the two in sync; the client gate is UX, this one is the authority.
   *
   * 'Picked-Up' means handed to OUR pickup courier — the goods are gone, so it is
   * terminal. Bosta's PICKED_UP is the opposite (they collected it from us and it
   * is now moving), hence it lands in the non-terminal branch. Don't merge them.
   */
  private assertEditableByFulfillment(
    tx: TransactionDocument,
    callerRole = '',
  ): void {
    if (tx.type !== 'مبيعات') return;
    const bosta = String(tx.bostaStatus || '')
      .trim()
      .toUpperCase();
    const pickup = String(tx.pickupStatus || '').trim();

    // سُلّمت للعميل أو خرجت مع مندوب البيك أب → الأوردر منتهٍ. حتى المدير لا يعدّل؛
    // التصحيح الوحيد المقبول محاسبياً هو مرتجع.
    if (
      bosta === 'DELIVERED' ||
      pickup === 'Delivered' ||
      pickup === 'Picked-Up'
    ) {
      throw new BadRequestException(
        'الأوردر تم تسليمه — لا يمكن تعديله. لأي تصحيح استخدم مرتجعاً',
      );
    }

    const inTransit =
      ['PICKED_UP', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'CUSTOMER_POSTPONED'].includes(bosta) ||
      pickup === 'Shipped' ||
      tx.deliverySource === 'MANUAL';
    if (inTransit && callerRole !== 'admin') {
      throw new BadRequestException(
        'الأوردر في الطريق مع المندوب — التعديل متاح للمدير فقط',
      );
    }
  }

  /**
   * Payment reconciliation gates for editing a SALE (shared/payment-reconciliation.util.ts).
   * - A cancelled sale's value is never edited — corrections go through their own workflow.
   * - The paid amount is never lowered by an invoice edit: lowering `deposit` here used to book
   *   a vault outflow («خصم تحصيل مبيعات») — an automatic refund nobody executed. An excess is now
   *   an overpayment, resolved explicitly (credit / refund / transfer / left open).
   * - A live Bosta shipment carries a fixed COD that Bosta cannot edit; changing the order's value
   *   behind it is admin-only and needs an explicit confirmation, recorded in the audit.
   */
  private assertSaleFinancialEditAllowed(existing: TransactionDocument, dto: UpdateTransactionDto, callerRole: string, shipmentEditable = false): void {
    if (existing.type !== 'مبيعات') return;
    const differs = (a: unknown, b: unknown) => a !== undefined && Math.abs((Number(a) || 0) - (Number(b) || 0)) > RECON_TOLERANCE;
    const totalChanges = differs(dto.total, existing.total) || differs(dto.shipCost, existing.shipCost) || differs(dto.discount, existing.discount);
    const depositChanges = differs(dto.deposit, existing.deposit);
    if (existing.cancelled && (totalChanges || depositChanges || dto.items !== undefined)) {
      throw new BadRequestException('الطلب ملغي — لا يمكن تعديل أصنافه أو قيمته. أي تصحيح مالي يتم من مساره المخصّص');
    }
    if (dto.deposit !== undefined && (Number(dto.deposit) || 0) < (Number(existing.deposit) || 0) - RECON_TOLERANCE) {
      throw new BadRequestException('لا يمكن تخفيض المبلغ المدفوع من تعديل الفاتورة — المدفوعات الفعلية لا تتغير، والزيادة تُعالَج كرصيد للعميل أو استرداد أو تحويل');
    }
    // Not picked up yet and Bosta still accepts edits: the new COD is sent to Bosta after the save.
    if (totalChanges && hasLiveShipment(existing) && !shipmentEditable) {
      // Coded, with the tracking number, so the edit window can link to the order on Bosta's dashboard.
      const trackingNumber = String((existing as any).bostaTrackingNumber || '');
      if (callerRole !== 'admin') {
        throw new BadRequestException({ code: 'BOSTA_SHIPMENT_LOCKED', trackingNumber,
          message: 'الشحنة لم تعد قابلة للتعديل من هنا — عدّل الطلب من لوحة بوسطة نفسها، ثم عدّل قيمته هنا (للمدير فقط)، أو استخدم المرتجعات بعد التسليم' });
      }
      if (!dto.shipmentChangeConfirmed) {
        throw new BadRequestException({ code: 'BOSTA_SHIPMENT_LOCKED', trackingNumber,
          message: 'SHIPMENT_CHANGE_CONFIRM_REQUIRED: الشحنة لم تعد قابلة للتعديل من هنا — عدّل مبلغ التحصيل من لوحة بوسطة نفسها' });
      }
    }
  }

  /**
   * Editing a confirmed sale follows the same rules as the Shopify edit window (ShopifyService.prepareOrderEdit):
   *  1) raising the discount above the lines outside intact bundles needs 'shopify-bundle-discount-override'
   *     (admin passes) and a written reason (≥5) → BUNDLE_DISCOUNT_BLOCKED;
   *  2) a Shopify sale whose total moves away from what Shopify charged needs an explicit acknowledgement
   *     → SHOPIFY_DIVERGENCE_ACK_REQUIRED (with the change lines).
   * Returns the fields to write (bundleDiscountOverride / shopifyDivergence). Writes nothing itself.
   */
  async saleEditGuards(existing: any, finalItems: any[], o: { oldDiscount: number; newDiscount: number; oldTotal: number; newTotal: number;
    discountSent: boolean; reason?: string; acknowledged: boolean; actor: string; role: string; perms: string[] }): Promise<Record<string, any>> {
    const out: Record<string, any> = {};
    if (o.discountSent && hasBundleLines(finalItems)) {
      const base = nonBundleSubtotal(finalItems);
      const productDiscount = Math.round((o.newDiscount - (Number(existing.shippingDiscount) || 0)) * 100) / 100;
      if (o.newDiscount > o.oldDiscount + 0.005 && productDiscount > base + 0.005) {
        const reason = String(o.reason || '').trim();
        const allowed = o.role === 'admin' || (o.perms || []).includes('shopify-bundle-discount-override');
        if (!reason || reason.length < 5 || !allowed) {
          throw new BadRequestException({ code: 'BUNDLE_DISCOUNT_BLOCKED', base, amount: productDiscount, allowed,
            message: allowed ? 'الخصم يتجاوز الأصناف خارج الباقة — اكتب سبب استثناء الباقة (5 أحرف على الأقل)'
              : `الخصم الإضافي يُطبَّق على الأصناف خارج الباقة فقط (${base}) — تطبيقه على الباقة يحتاج صلاحية خاصة` });
        }
        out.bundleDiscountOverride = { reason, by: o.actor, at: new Date().toISOString(), amount: productDiscount, base };
      }
    }
    if (existing.shopifyOrderId && Math.abs(o.newTotal - o.oldTotal) > 0.005) {
      let shopifyTotal = Number(existing.shopifyDivergence?.shopifyTotal);
      if (!Number.isFinite(shopifyTotal) && existing.shopifyOrderId) {
        const so: any = await this.shopifyOrderModel.findOne({ shopifyId: String(existing.shopifyOrderId) }).select('rawData.current_total_price').lean().exec();
        shopifyTotal = parseFloat(String(so?.rawData?.current_total_price ?? ''));
      }
      if (Number.isFinite(shopifyTotal)) {
        // Fees the system adds AFTER confirmation (opening, redelivery) were never Shopify's — leave them out.
        const addedHere = Math.max(0, Number(existing.openPackageFee) || 0) + Math.max(0, Number(existing.redeliveryFee) || 0);
        const diff = Math.round((o.newTotal - addedHere - shopifyTotal) * 100) / 100;
        const changes = [...describeSaleLineChanges(existing.items || [], finalItems),
          ...(Math.abs(o.newDiscount - o.oldDiscount) > 0.005 ? [`الخصم: ${o.oldDiscount} ← ${o.newDiscount}`] : []),
          `الإجمالي: ${o.oldTotal} ← ${o.newTotal}`].slice(0, 10);
        const divergence = Math.abs(diff) > 0.5 ? { shopifyTotal, erpTotal: o.newTotal, diff, by: o.actor, at: new Date().toISOString(), changes } : null;
        if (divergence && !o.acknowledged) {
          throw new BadRequestException({ code: 'SHOPIFY_DIVERGENCE_ACK_REQUIRED', divergence,
            message: `إجمالي الفاتورة بعد التعديل ${o.newTotal} يختلف عن Shopify ${shopifyTotal} (فرق ${diff}) — راجع الفرق وأكِّد قبل الحفظ` });
        }
        out.shopifyDivergence = divergence ? { ...divergence, acknowledgedBy: o.actor, acknowledgedAt: divergence.at } : null;
      }
    }
    return out;
  }

  /**
   * The same checks BEFORE an edit request on a confirmed Shopify sale is stored (ShopifyService.submitConfirmedOrderEdit),
   * so the person editing answers them now — not the approver later. `patch` = the normalized request patch.
   */
  async preflightSaleEdit(existing: any, patch: any, actor: { name: string; role: string; perms: string[] }): Promise<void> {
    if (existing?.type !== 'مبيعات' || existing.cancelled) return;
    let items: any[] = patch.items !== undefined ? (carryShopifyLineFields(existing.items || [], patch.items) as any[]) : (existing.items || []);
    if (patch.items !== undefined && hasBundleLines(existing.items || [])) {
      const products = await this.productsService.findAll();
      const day = /^\d{4}-\d{2}-\d{2}/.test(String(existing.shopifyCreatedAt || ''))
        ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(existing.shopifyCreatedAt))
        : this.saleDayOf(existing);
      const delivered = existing.bostaStatus === 'DELIVERED' || String(existing.pickupStatus || '') === 'Delivered'
        || ['تم التسليم', 'delivered', 'Delivered'].includes(String(existing.deliveryStatus || ''));
      try {
        items = bundleGuard({ stored: existing.items, incoming: items, day, delivered, confirmBreak: patch.confirmBundleBreak === true,
          titleOf: (g) => existing.bundleSnapshot?.groups?.find((x: any) => String(x.groupId) === g)?.title || '',
          productOf: (line) => products.find((p: any) => String(p.code).trim() === String(line?.code || '').trim()) || null }).items as any[];
      } catch (e) {
        if (e instanceof BundleGuardError) throw new BadRequestException({ code: e.code, message: e.message, preview: e.preview || null });
        throw e;
      }
    }
    const oldTotal = Number(existing.total) || 0, oldDiscount = Number(existing.discount) || 0;
    await this.saleEditGuards(existing, items, {
      oldDiscount, newDiscount: patch.discount !== undefined ? Number(patch.discount) || 0 : oldDiscount,
      oldTotal, newTotal: patch.total !== undefined ? Number(patch.total) || 0 : oldTotal,
      discountSent: patch.discount !== undefined, reason: patch.bundleDiscountOverrideReason,
      acknowledged: patch.acknowledgeDivergence === true, actor: actor.name, role: actor.role, perms: actor.perms });
  }

  async update(
    id: string,
    dto: UpdateTransactionDto,
    editedBy = '',
    approvedBy = '',
    callerRole = '',
    notificationActor?: string,
    callerPerms: string[] = [],
    actorUserId = '',
  ): Promise<TransactionDocument> {
    const existing = await this.transactionModel.findById(id).exec();
    if (!existing) {
      throw new NotFoundException('المعاملة غير موجودة');
    }
    this.assertNotSupplierReturnEntry(existing, 'edit');
    let offerRemovalsAdded: Array<{ code: string; name: string; offerName: string; reason: string }> = [];
    const purchaseEdit = existing.type === 'مشتريات' && dto.items !== undefined;
    // Identities never printed and never used may leave with their line (removed just before the invoice write).
    let voidUnitIds: string[] = [];
    if (purchaseEdit) {
      const normalized = await normalizePurchaseEdit(this.transactionModel.db, existing, dto.items!);
      dto = { ...dto, items: normalized.items };
      voidUnitIds = normalized.voidUnitIds;
    }
    const purchaseFilter = purchaseEdit ? { items: existing.items, $or: [
      { unitTrackingRevision: existing.unitTrackingRevision || 0 },
      ...(!existing.unitTrackingRevision ? [{ unitTrackingRevision: { $exists: false } }] : []),
    ] } : {};
    const purchaseRevision = purchaseEdit ? { $inc: { unitTrackingRevision: 1 } } : {};
    const legacyLocation = (await legacyReceiptLocations(this.transactionModel.db, [existing])).get(String(existing._id));
    const existingLocation = legacyLocation || warehouseCode(existing.warehouseCode);
    if (dto.warehouseCode !== undefined && warehouseCode(dto.warehouseCode) !== existingLocation) throw new BadRequestException('استخدم نقل المخزون لتغيير مخزن فاتورة محفوظة');
    if (dto.items !== undefined) {
      await requireWarehouse(this.transactionModel.db, existingLocation);
      await this.assertWarehouseChange(existing, { ...existing.toObject(), ...dto });
      if (legacyLocation) dto = { ...dto, warehouseCode: legacyLocation };
    }
    if (existing.shopifyOrderId && existing.type === 'مبيعات') dto = { ...dto, ...normalizeInvoiceEdit(existing, dto) };
    if (existing.shopifyOrderId && callerRole !== 'admin') {
      if (!callerPerms.includes('shopify-edit-direct')) throw new ForbiddenException('تعديل طلب Shopify يحتاج موافقة المدير؛ أرسل طلب تعديل');
      if (dto.discount !== undefined && dto.discount !== existing.discount) {
        const settings = await this.settingsService.getSettings();
        if (settings.otpEnabled !== false && dto.discount > Number(settings.highValueDiscountLimit ?? 200)) {
          await this.discountOtpService.assertOtpForTransaction(dto.highValueDiscountOtpId || '', dto.discount);
        }
      }
    }
    if ((existing as any).carrierSettlement?.payoutId) {
      throw new BadRequestException('الطلب مرتبط بدفعة بوسطة؛ يلزم مراجعة تسوية الدفعة قبل تعديل قيم الطلب');
    }
    this.assertNotExchangePendingCollect(existing, true);
    this.assertEditableByFulfillment(existing, existing.shopifyOrderId && callerPerms.includes('shopify-edit-direct') ? 'admin' : callerRole);
    // Changing the supplier of a purchase used to rename the invoice only: its debt, payments and
    // every later ledger correction stayed on the OLD supplier (resolved by supplierId).
    const supplierMove = await this.planPurchaseSupplierMove(existing, dto);
    // A Bosta shipment the courier has not collected yet is edited at Bosta too (after the save).
    let bostaEditBefore: any = null;
    if (existing.type === 'مبيعات' && !existing.cancelled && this.bostaShipments && shipmentLocallyEditable(existing)) {
      const plain = existing.toObject();
      const moneyMoves = ['total', 'shipCost', 'discount', 'deposit'].some(k => (dto as any)[k] !== undefined
        && Math.abs((Number((dto as any)[k]) || 0) - (Number((plain as any)[k]) || 0)) > RECON_TOLERANCE);
      if (moneyMoves || shipmentEditPayload(plain, { ...plain, ...dto, remaining: plain.remaining })) {
        const live = await this.bostaShipments.shipmentEditableNow(plain);
        if (live.editable) bostaEditBefore = plain;
      }
    }
    this.assertSaleFinancialEditAllowed(existing, dto, callerRole, !!bostaEditBefore);
    if (dto.ref !== undefined) {
      await this.assertRetailRefForPersist(
        existing.type,
        dto.ref,
        String(existing._id),
      );
    }
    if (dto.items !== undefined) {
      await this.assertOutboundWithinAvailableStock(
        existing.type,
        dto.items,
        String(existing._id),
      );
    }

    const oldDeposit = existing.deposit || 0;
    const receiptDeposits = (existing.deposits || []).filter((d: any) => d.source === 'deposit-receipt' && !d.reversed);
    const vaultCorrections = this.planDepositVaultCorrections(existing, dto);
    if (receiptDeposits.length && dto.deposit !== undefined && Number(dto.deposit) !== oldDeposit) {
      throw new BadRequestException('مبالغ الإيصالات المعتمدة ثابتة — استخدم إجراءات العربون لتسجيل دفعة أو استرداد');
    }
    if (receiptDeposits.length && dto.depMethod !== undefined && dto.depMethod !== existing.depMethod) {
      throw new BadRequestException('صحّح خزنة كل دفعة على حدة، بدل نقل إجمالي العربون إلى خزنة واحدة');
    }
    if (vaultCorrections.length && dto.total !== undefined && Number(dto.total) !== Number(existing.total)) {
      throw new BadRequestException('احفظ تعديل إجمالي الفاتورة أولًا، ثم صحّح خزن الدفعات');
    }
    const oldTotal = existing.total || 0;
    // Captured BEFORE any mutation — the supplier-ledger correction below is computed against it.
    const previousRemaining = existing.remaining || 0;
    const oldDiscount = existing.discount || 0;
    const oldShipCost = existing.shipCost || 0;
    const oldTransactionDate = (existing as unknown as { transactionDate?: string }).transactionDate || '';

    // 📊 حساب الفروقات
    const newTotal = dto.total !== undefined ? (Number(dto.total) || 0) : oldTotal;
    const newDeposit = dto.deposit !== undefined ? (Number(dto.deposit) || 0) : oldDeposit;
    const newDiscount = dto.discount !== undefined ? (Number(dto.discount) || 0) : oldDiscount;
    const newShipCost = dto.shipCost !== undefined ? (Number(dto.shipCost) || 0) : oldShipCost;
    const newTransactionDate = (dto as unknown as { transactionDate?: string }).transactionDate ?? oldTransactionDate;

    const totalDelta = newTotal - oldTotal;
    const depositDelta = newDeposit - oldDeposit;
    const discountDelta = newDiscount - oldDiscount;
    const shipCostDelta = newShipCost - oldShipCost;

    // خزنة العربون: القيمة القديمة والجديدة. `payment` احتياطي فقط لأن قيد الخزنة
    // الأصلي كُتب من `depMethod || 'كاش'` (recordVaultForTransaction) — فالمقارنة يجب
    // أن تتم على نفس الأساس، وإلا اعتُبرت معاملة قديمة بلا depMethod تغييراً وهمياً.
    const oldDepMethod = String(existing.depMethod || '').trim();
    const newDepMethod =
      (dto as unknown as { depMethod?: string }).depMethod !== undefined
        ? String((dto as unknown as { depMethod?: string }).depMethod || '').trim()
        : oldDepMethod;
    // تحويل خزنة حقيقي فقط عند وجود عربون مدفوع وتغيّر فعلي في الخزنة.
    // يُقاس على العربون **القديم** لأنه المبلغ المُقيَّد فعلاً في الخزنة القديمة؛
    // فرق المبلغ (depositDelta) يُعالَج بشكل منفصل أدناه على الخزنة الجديدة.
    const depMethodChanged =
      !!oldDepMethod &&
      !!newDepMethod &&
      oldDepMethod !== newDepMethod &&
      oldDeposit > 0 &&
      !existing.cancelled;

    // 📝 بناء رسالة التعديل
    const changes = [];
    if (totalDelta !== 0) changes.push(`الإجمالي: ${oldTotal} ← ${newTotal}`);
    if (depositDelta !== 0) changes.push(`العربون: ${oldDeposit} ← ${newDeposit}`);
    if (depMethodChanged) changes.push(`خزنة العربون: ${oldDepMethod} ← ${newDepMethod}`);
    for (const c of vaultCorrections) changes.push(`خزنة الدفعة ${c.id} (${c.amount}): ${c.from} ← ${c.to}`);
    if (discountDelta !== 0) changes.push(`الخصم: ${oldDiscount} ← ${newDiscount}`);
    if (shipCostDelta !== 0) changes.push(`الشحن: ${oldShipCost} ← ${newShipCost}`);
    if (newTransactionDate && newTransactionDate !== oldTransactionDate)
      changes.push(`تاريخ المعاملة: ${oldTransactionDate || '—'} ← ${newTransactionDate}`);
    if (voidUnitIds.length) changes.push(`حُذفت ${voidUnitIds.length} هوية قطعة لم تُطبع ولم تُستخدم مع الأصناف المحذوفة أو المخفّضة`);

    const historyEntry = {
      editedAt: new Date().toISOString(),
      editedBy,
      approvedBy,
      action: 'تعديل شامل',
      before: {
        client: existing.client,
        phone: existing.phone,
        ref: existing.ref,
        deposit: existing.deposit,
        remaining: existing.remaining,
        notes: existing.notes,
        items: existing.items,
        total: existing.total,
        itemsTotal: existing.itemsTotal,
        discount: existing.discount,
        shipCost: existing.shipCost,
        shipCo: existing.shipCo,
        shipZone: existing.shipZone,
        payment: existing.payment,
        payStatus: existing.payStatus,
        transactionDate: oldTransactionDate,
        depMethod: oldDepMethod,
      },
      after: {
        total: newTotal,
        deposit: newDeposit,
        discount: newDiscount,
        shipCost: newShipCost,
        items: dto.items || existing.items,
        transactionDate: newTransactionDate,
        depMethod: newDepMethod,
      },
      changes,
      totalDelta,
      depositDelta,
      discountDelta,
      shipCostDelta,
    };

    const editHistory = [...(existing.editHistory || []), historyEntry];

    // Re-freeze the tariff on edit: changing the carrier, the zone or the amount all change what
    // this shipment costs and why, so a stale snapshot would describe the pre-edit invoice. Fields
    // absent from the DTO fall back to the stored values so an unrelated edit (e.g. the client
    // name) leaves the shipping record exactly as it was.
    const editCarrier = await this.resolveCarrierForWrite({
      type: existing.type,
      carrierCode:
        (dto as unknown as { carrierCode?: string }).carrierCode ?? (existing as any).carrierCode,
      shipCo: (dto as unknown as { shipCo?: string }).shipCo ?? existing.shipCo,
      shipZone: (dto as unknown as { shipZone?: string }).shipZone ?? existing.shipZone,
      shipCost: newShipCost,
      // ⚠ A Shopify order's shipping amount is what the customer paid at checkout — it is not
      // drawn from any carrier tariff, so comparing it against one is meaningless. Without this,
      // editing an unrelated field (the client's name) on such an order re-ran the tariff check,
      // found the Shopify figure differed from the configured price, and relabelled it 'manual'
      // — fabricating an operator override that never happened and corrupting the one signal the
      // reports use to spot genuine off-tariff pricing.
      priceOrigin: (existing as any).source === 'shopify' ? 'shopify' : undefined,
    });

    // ⚠ التكلفة المثبّتة على سطور البيع (`unitCost`) مش في الـDTO، فالتعديل كان هيمسحها.
    // بتتنقل من السطور المخزّنة — ومابتتاخدش أبدًا من الطلب. انظر shared/line-cost.util.ts
    if (dto.items !== undefined && existing.type !== 'مشتريات') {
      // Shopify line id + bundle fields: carried from the stored lines (the DTO drops them) — shared/shopify-line.util.ts.
      // lineId: kept from the stored line (scans, skips and the prep-edit notice are keyed by it) — shared/line-identity.util.ts.
      let items = carryLineCosts(existing.items as any[], carryLineIds(existing.items as any[], carryShopifyLineFields(existing.items as any[], dto.items as any[]) as any[]) as any[]);
      // خطوة 2: سطر جديد (مالقاش تكلفة يتنقل منها) ياخد التكلفة الحالية.
      if (existing.type === 'مبيعات') {
        const products = await this.productsService.findAll();
        // Bundle protection (Phase 3, shared/bundle-guard.util.ts) — same rule as the Shopify edit window.
        // ⚠ After delivery the composition cannot change; a break is priced on the ORDER's day.
        const bundleDay = /^\d{4}-\d{2}-\d{2}/.test(String((existing as any).shopifyCreatedAt || ''))
          ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date((existing as any).shopifyCreatedAt))
          : this.saleDayOf(existing as any);
        if (hasBundleLines(existing.items as any[])) {
          const delivered = existing.bostaStatus === 'DELIVERED' || String((existing as any).pickupStatus || '') === 'Delivered'
            || ['تم التسليم', 'delivered', 'Delivered'].includes(String((existing as any).deliveryStatus || ''));
          try {
            items = bundleGuard({ stored: existing.items as any[], incoming: items as any[], day: bundleDay, delivered,
              confirmBreak: (dto as any).confirmBundleBreak === true,
              titleOf: (g) => (existing as any).bundleSnapshot?.groups?.find((x: any) => String(x.groupId) === g)?.title || '',
              productOf: (line) => products.find((p: any) => String(p.code).trim() === String(line?.code || '').trim()) || null }).items as any;
          } catch (e) {
            if (e instanceof BundleGuardError) throw new BadRequestException({ code: e.code, message: e.message, preview: e.preview || null });
            throw e;
          }
        }
        const costByCode = new Map<string, { cost: number; basis: string } | null>();
        for (const p of products) if (!costByCode.has(p.code)) costByCode.set(p.code, knownUnitCost(p as any));
        items = stampMissingSaleLineCosts(items, (code) => costByCode.get(code) ?? null, new Date().toISOString());
        // عروض الأسعار: السطور القديمة تحتفظ بمصدر سعرها (لو السعر ماتغيّرش)، والجديدة تتصنّف.
        items = carryLinePrices(existing.items as any[], items);
        const byCode = new Map<string, any>();
        for (const p of products) if (!byCode.has(p.code)) byCode.set(p.code, p);
        const day = this.saleDayOf({ transactionDate: (dto as any).transactionDate ?? (existing as any).transactionDate, date: (dto as any).date ?? existing.date });
        items = (items || []).map((it: any) => it.listPrice !== undefined ? it : stampSaleLinePrices([it], (code) => byCode.get(code) ?? null, day)![0]);
        // A part repriced by a bundle break is a list / offer price of the order's day — not a manual price.
        items = (items || []).map((it: any) => (it.brokenFrom && it.priceBasis === 'regular'
          ? stampSaleLinePrices([it], (code) => byCode.get(code) ?? null, bundleDay)![0] : it));
        // شيل عرض من سطر: شيل متسجل قبل كده بيعدّي، وشيل جديد محتاج promotions-offers.
        const settled = this.settleOfferRemovalsOrThrow(items as any[], existing.items as any[], editedBy || notificationActor || '', callerRole, callerPerms,
          (line) => byCode.get(String(line?.code || '').trim()) ?? null);
        items = settled.items as any;
        offerRemovalsAdded = settled.added;
      }
      dto = { ...dto, items: items as any };
    }
    // خطوة 3: تعديل فاتورة شراء دخلت المتوسط — المخزون قبل الحفظ (شامل كميتها القديمة).
    const avgEditStock = existing.type === 'مشتريات' && (dto.items !== undefined || (dto as any).discount !== undefined)
      && this.productCost && await this.productCost.purchaseIsInAverage(String(existing._id))
      ? await this.stockOfFn() : null;
    const { depositVaultCorrections: _corrections, confirmBundleBreak: _confirmBreak,
      bundleDiscountOverrideReason: _bundleReason, acknowledgeDivergence: _ackDivergence, ...writeDto } = dto as any;
    // Same rules as the Shopify edit window (prepareOrderEdit / approveOrder) — see saleEditGuards.
    if (existing.type === 'مبيعات' && !existing.cancelled) {
      Object.assign(writeDto, await this.saleEditGuards(existing, ((writeDto as any).items ?? existing.items ?? []) as any[],
        { oldDiscount, newDiscount, oldTotal, newTotal, discountSent: dto.discount !== undefined,
          reason: _bundleReason, acknowledged: _ackDivergence === true, actor: editedBy || notificationActor || '', role: callerRole, perms: callerPerms }));
    }
    // «الباقات الذكية»: re-decided on edit, but only on an invoice tracked since the field existed.
    if (existing.type === 'مبيعات' && Array.isArray((existing as any).appliedBundles)
      && ((writeDto as any).items !== undefined || dto.discount !== undefined || (dto as any).discountCodeId !== undefined)) {
      (writeDto as any).appliedBundles = await this.smartBundlesFor({
        items: (writeDto as any).items ?? existing.items,
        discountCodeId: (dto as any).discountCodeId ?? (existing as any).discountCodeId,
        discount: dto.discount ?? existing.discount,
        shippingDiscount: (writeDto as any).shippingDiscount ?? (existing as any).shippingDiscount,
        shipCost: newShipCost, itemsTotal: (dto as any).itemsTotal ?? (existing as any).itemsTotal, total: newTotal,
      });
    }
    // خصم الشحن مش في الـDTO فبيفضل زي ما هو — بس لازم يفضل ≤ الشحن والخصم الجديدين لو التعديل نزّلهم.
    // ⚠ مابيأثرش على الإجمالي ولا الخزنة (shared/sale-discount.util.ts).
    const storedShipDisc = Number((existing as any).shippingDiscount) || 0;
    if (storedShipDisc > 0) {
      const clamped = Math.round(Math.max(0, Math.min(storedShipDisc, newShipCost, newDiscount)) * 100) / 100;
      if (clamped !== storedShipDisc) (writeDto as any).shippingDiscount = clamped;
    }
    // ── Payment reconciliation (sales) ─────────────────────────────────────────────────────
    // The browser's remaining/payStatus are never trusted: they are derived from the money logs
    // and the new total. An excess paid is kept as an overpayment, never refunded by the edit.
    delete (writeDto as any).overpaymentResolution;
    delete (writeDto as any).shipmentChangeConfirmed;
    let salesGuard: Record<string, any> = {};
    if (existing.type === 'مبيعات' && !existing.cancelled) {
      const plainExisting = typeof (existing as any).toObject === 'function' ? existing.toObject() : { ...(existing as any) };
      const reconBefore = reconcile(plainExisting);
      const topUp = reconRound(newDeposit - oldDeposit);
      const after = reconcile({
        ...plainExisting,
        deposit: newDeposit,
        deposits: [...(existing.deposits || []), ...(topUp > 0 ? [{ amount: topUp }] : [])],
      }, newTotal);
      const mode = after.overpayment > RECON_TOLERANCE
        ? (dto.overpaymentResolution || (existing as any).overpaymentMode || '')
        : '';
      (writeDto as any).remaining = after.remaining;
      (writeDto as any).payStatus = after.remaining <= RECON_TOLERANCE ? 'مكتمل' : 'معلق';
      (writeDto as any).overpaymentMode = mode;
      const moved = Math.abs(reconBefore.total - after.total) > RECON_TOLERANCE
        || Math.abs(reconBefore.overpayment - after.overpayment) > RECON_TOLERANCE
        || Math.abs(reconBefore.remaining - after.remaining) > RECON_TOLERANCE;
      if (moved) {
        const entry = {
          at: historyEntry.editedAt, by: editedBy || notificationActor || '', kind: 'edit',
          ref: existing.ref || '', previousTotal: reconBefore.total, newTotal: after.total,
          totalPaid: after.netPaid, previousRemaining: reconBefore.remaining, newRemaining: after.remaining,
          previousOverpayment: reconBefore.overpayment, overpayment: after.overpayment,
          resolution: after.overpayment > RECON_TOLERANCE ? (mode || 'pending') : '',
          ...(dto.shipmentChangeConfirmed && hasLiveShipment(existing) ? { shipmentChangeConfirmed: true, bostaTrackingNumber: (existing as any).bostaTrackingNumber || '' } : {}),
        };
        (writeDto as any).reconciliationLog = [...(((existing as any).reconciliationLog) || []), entry];
        Object.assign(historyEntry.after, { remaining: after.remaining, overpayment: after.overpayment });
      }
      // ⚠ Conditional on the money not having moved since the read: a payment, deposit or credit
      // move landing mid-edit would otherwise be overwritten by a remaining computed without it.
      salesGuard = { $expr: { $and: [
        { $eq: [{ $ifNull: ['$deposit', 0] }, Number(existing.deposit) || 0] },
        { $eq: [{ $size: { $ifNull: ['$payments', []] } }, (existing.payments || []).length] },
        { $eq: [{ $size: { $ifNull: ['$deposits', []] } }, (existing.deposits || []).length] },
        { $eq: [{ $ifNull: ['$overpayRevision', 0] }, Number((existing as any).overpayRevision) || 0] },
      ] } };
    }
    let tx: TransactionDocument | null;
    if (voidUnitIds.length) {
      Object.assign(historyEntry, { voidedUnitIds: voidUnitIds });
      await voidUntouchedPurchaseUnits(this.transactionModel.db, String(existing._id), voidUnitIds);
    }
    if (vaultCorrections.length) {
      const moved: typeof vaultCorrections = [];
      try {
        for (const c of vaultCorrections) {
          await this.transferDepositVaultSegment(existing,c.from,c.to,c.amount,this.formatTxDateForVault(existing),existing.ref || id,editedBy);
          moved.push(c);
        }
        const methods = new Map(vaultCorrections.map(c=>[c.id,c.to]));
        const deposits = (existing.deposits || []).map((d: any)=>methods.has(d.id)
          ? {...d,method:methods.get(d.id),note:`${d.note || ''} | تصحيح الخزنة: ${d.method} ← ${methods.get(d.id)}`} : d);
        const depositReceipts = (existing.depositReceipts || []).map((r: any)=>methods.has(r.id) ? {...r,method:methods.get(r.id)} : r);
        const primary = [...deposits].filter((d: any)=>!d.reversed && Number(d.amount)>0).sort((a: any,b: any)=>Number(b.amount)-Number(a.amount))[0];
        Object.assign(historyEntry.before, {depositVaults: vaultCorrections.map(c=>({id:c.id,amount:c.amount,method:c.from}))});
        Object.assign(historyEntry.after, {depMethod:primary?.method || existing.depMethod,depositVaults:vaultCorrections.map(c=>({id:c.id,amount:c.amount,method:c.to}))});
        tx = await this.transactionModel.findOneAndUpdate(
          {_id:id,...purchaseFilter,cancelled:{$ne:true},deposits:existing.deposits,depositReceipts:existing.depositReceipts,deposit:oldDeposit},
          {...writeDto,...editCarrier,editHistory,...purchaseRevision,deposits,depositReceipts,depMethod:primary?.method || existing.depMethod},
          {new:true},
        ).exec();
        if (!tx) throw new BadRequestException('تغيّرت الفاتورة أثناء تصحيح الخزن — أعد تحميلها');
      } catch(error) {
        for (const c of moved.reverse()) {
          await this.transferDepositVaultSegment(existing,c.to,c.from,c.amount,this.formatTxDateForVault(existing),existing.ref || id,editedBy);
        }
        throw error;
      }
    } else {
      tx = await this.transactionModel.findOneAndUpdate({_id:id,...purchaseFilter,...salesGuard}, {...writeDto,...editCarrier,editHistory,...purchaseRevision}, {new:true}).exec();
      if (!tx) throw new BadRequestException(existing.type === 'مبيعات'
        ? 'سُجّلت دفعة أو حركة رصيد على الطلب أثناء التعديل — حدّث الفاتورة وأعد المحاولة'
        : 'تغيرت الفاتورة أو أكواد القطع أثناء التعديل؛ حدّث البيانات وأعد المحاولة');
    }

    if (avgEditStock && tx) {
      await this.productCost?.correctPurchase(String(tx._id), tx.toObject(), avgEditStock, editedBy || 'النظام',
        String((tx as any).updatedAt?.toISOString?.() || Date.now()));
    }
    // سعر المورد محسوب من الفواتير: تعديل فاتورة شراء (سعر، كمية، أصناف، أو المورد نفسه) يعيد حسابه.
    if (tx && tx.type === 'مشتريات') {
      await this.productSuppliers?.recomputeForPurchase(existing.toObject(), tx.toObject(), editedBy || 'النظام');
    }

    // يُرفع عند أي تعديل على `deposits`، ليقرر الحفظ الختامي أسفل الدالة.
    let depositsTouched = false;

    // 📋 سجل المدفوعات يتبع الخزنة المصححة: تركه على الخزنة القديمة يجعل «سجل
    // المدفوعات» يناقض قيد الخزنة الذي صُحِّح للتو على نفس الشاشة.
    if (depMethodChanged && tx && Array.isArray(tx.deposits)) {
      for (const d of tx.deposits) {
        const dep = d as unknown as { method?: string; note?: string };
        if (String(dep.method || '').trim() === oldDepMethod) {
          dep.method = newDepMethod;
          dep.note = `${dep.note || ''} | تصحيح الخزنة: ${oldDepMethod} ← ${newDepMethod}`.trim();
          depositsTouched = true;
        }
      }
      if (depositsTouched && typeof tx.markModified === 'function') {
        tx.markModified('deposits');
      }
    }

    // 📋 Record additional deposit if deposit increased during edit
    if (depositDelta > 0 && tx) {
      depositsTouched = true;
      // الخزنة المصححة، لا القديمة — الفرق يدخل حيث ذهب المال فعلاً.
      const depMethod = (depMethodChanged ? newDepMethod : oldDepMethod) || 'كاش';
      if (!tx.deposits) tx.deposits = [];
      tx.deposits.push({
        id: this.genPaymentId(),
        amount: depositDelta,
        method: depMethod,
        note: `عربون إضافي - من تعديل المعاملة (${oldDeposit} → ${newDeposit})`,
        date: new Date().toISOString(),
        by: editedBy || 'مجهول',
      });
    }

    // 💰 Vault adjustment: synchronize vault with monetary changes on save
    if (!existing.cancelled && tx) {
      const txDate = this.formatTxDateForVault(existing);
      const txRef = existing.ref || String(existing._id);
      // ⚠ تصحيح خزنة العربون يسبق قيود الفروقات عمداً: بعده تُنشر أي فروقات مبلغ
      // على الخزنة **الجديدة**، وهو السلوك الصحيح لأن العربون كله انتقل إليها.
      if (depMethodChanged) {
        await this.transferDepositVaultSegment(
          existing,
          oldDepMethod,
          newDepMethod,
          // A purchase's `deposit` also holds every later payment, each paid from its own vault;
          // only the opening deposit came from `depMethod`, so only that moves.
          existing.type === 'مشتريات' ? openingPurchaseDeposit(existing as unknown as PurchaseLike) : oldDeposit,
          txDate,
          txRef,
          editedBy,
        );
      }
      /**
       * خزنة القيد. الترتيب مقصود:
       *  1) بعد التحويل صار العربون كله في الخزنة الجديدة، فالفروقات تُنشر عليها.
       *  2) `newDepMethod` قبل `existing`: معاملة بلا خزنة سابقة يُضاف لها عربون الآن
       *     تحمل خزنتها في الـDTO وحده — والقراءة من `existing` كانت تُرجع '' فيسقط
       *     القيد بالكامل عند فحص `&& depMethod`، فيدخل المال المخزن بلا أثر في الخزنة.
       *  3) `payment` احتياطي أخير (طريقة دفع المتبقي) كما كان.
       */
      const depMethod =
        (depMethodChanged ? newDepMethod : '') ||
        newDepMethod ||
        String(existing.depMethod || existing.payment || '').trim();
      /**
       * ⚠ «مكتملة» تُقاس بالمال الذي تحرَّك فعلاً (`deposit`)، لا بـ `payStatus`.
       *
       * `payStatus` مُشتَقّ من `remaining <= 0`، و`remaining = max(0, total - deposit)`.
       * لذلك فاتورة إجماليها **صفر** تُحفَظ «مكتمل» بينما `deposit = 0` — لا لأن أحداً
       * دفع، بل لأنه لا يوجد مبلغ أصلاً. القراءة القديمة (`payStatus === 'مكتمل'`) لم
       * تكن تفرّق بين «سُدِّدت بالكامل» و«لا مبلغ لها»، فكان تعديل الإجمالي لاحقاً
       * (0 ← 7,940) يُقيَّد على الخزنة كأن الفرق نقدٌ خرج/دخل فعلاً.
       *
       * الحادثة: مشتريات #900001 — أُنشئت بإجمالي 0 (فحُفظت «مكتمل» و`deposit = 0`)،
       * ثم عُدِّل إجماليها إلى 7,940 فخُصمت 7,940 من الخزنة مقابل دفعة لم تحدث،
       * بينما ظلّت الفاتورة نفسها تقول `deposit = 0` و`remaining = 7,940` أي دَيْن كامل.
       *
       * القاعدة المحاسبية: **لا يتحرك مال في الخزنة إلا بمقدار ما تحرَّك فعلاً.**
       * القيد على فرق الإجمالي مشروط بوجود سداد سابق حقيقي (`oldDeposit > 0`)؛
       * وعندها تُقيَّد الحصة النقدية فقط — انظر `cashSettledDelta` أدناه.
       */
      const oldCashSettled = oldDeposit > 0;
      const isCompleted = oldCashSettled && oldTotal > 0 && previousRemaining <= 0;

      /**
       * الحصة النقدية من التعديل — القيمة الوحيدة المسموح بتقييدها على الخزنة.
       *
       * الثابت المحاسبي: الخزنة تعكس ما دُفع فعلاً (`deposit`)، لا ما هو مستحق (`total`).
       * الفاتورة المكتملة السداد حالة خاصة فقط لأن `deposit` يلاحق `total` فيها ضمنياً:
       * لو ارتفع الإجمالي على فاتورة مسدَّدة بالكامل ولم يُسجَّل سداد جديد، فالفرق
       * **دَيْن جديد** لا نقدٌ تحرَّك — يُقيَّد في سجل المديونية أدناه، لا في الخزنة.
       *
       * لذلك يُقاس القيد دائماً على `newDeposit - oldDeposit`، مع سقف على الفاتورة
       * المكتملة: لا يتجاوز السداد إجماليها الجديد (لا يُدفع أكثر من قيمة الفاتورة).
       */
      const effOldDeposit = isCompleted ? Math.min(oldDeposit, oldTotal) : oldDeposit;
      const effNewDeposit = isCompleted
        ? Math.min(Math.max(newDeposit, 0), Math.max(newTotal, 0))
        : newDeposit;
      // تقريب لقرشين: يمنع فرقاً عائماً مثل 1e-13 من فتح قيد خزنة بصفر فعلي.
      const cashSettledDelta =
        Math.round((effNewDeposit - effOldDeposit) * 100) / 100;

      if (existing.type === 'مبيعات') {
        // يدخل الخزنة ما حصَّلناه فعلاً من العميل — دفعة جديدة مسجّلة في التعديل فقط.
        // ⚠ لا يخرج شيء من الخزنة بتعديل فاتورة بيع: الإجمالي لو نزل تحت المدفوع يصبح «زيادة
        // دفع» تُعالَج صراحةً (رصيد / استرداد / تحويل) — shared/payment-reconciliation.util.ts.
        // (المسار القديم كان يقص المدفوع على الإجمالي الجديد فيُخرج الفرق كاسترداد لم يحدث.)
        const saleCashIn = Math.max(0, Math.round((newDeposit - oldDeposit) * 100) / 100);
        if (saleCashIn > 0 && depMethod) {
          const direction = 'إضافة تحصيل مبيعات';
          const vaultNote = `${direction} فاتورة #${txRef} — ${existing.client || ''} | المحصَّل قبل: ${oldDeposit} ج — بعد: ${newDeposit} ج | ${changes.join(' | ')} | بواسطة: ${editedBy}`;
          await this.vaultService.addSystemEntry(
            saleCashIn,
            depMethod,
            vaultNote,
            txDate,
            'تعديل مبيعات',
            txRef,
          );
        }
      } else if (
        existing.type === 'مشتريات' &&
        this.transactionAddsSupplierPurchases(existing)
      ) {
        // يخرج من الخزنة ما سدَّدناه فعلاً للمورد — بموجب فرق السداد لا فرق الإجمالي.
        if (cashSettledDelta !== 0 && depMethod) {
          const direction =
            cashSettledDelta > 0 ? 'زيادة سداد مشتريات' : 'تخفيض سداد مشتريات';
          const vaultNote = `${direction} #${txRef} — ${existing.client || ''} | المسدَّد قبل: ${effOldDeposit} ج — بعد: ${effNewDeposit} ج | ${changes.join(' | ')} | بواسطة: ${editedBy}`;
          await this.vaultService.addSystemEntry(
            -cashSettledDelta, // مشتريات: زيادة السداد = خصم من الخزنة
            depMethod,
            vaultNote,
            txDate,
            'تعديل مشتريات',
            txRef,
          );
        }

        // إعادة حساب المتبقي وحالة الدفع.
        // ⚠ الرصيد الآجل المطبَّق (`creditApplied`) سدادٌ حقيقي للفاتورة، ولا يُرسله العميل
        // في التعديل — فهو يُقرأ من الفاتورة المحفوظة. نسيانه هنا كان يحوّل فاتورة سُدِّد منها
        // 7,000 من الرصيد إلى دَيْن كامل عند أي تعديل (#900021)، ويُضيف 7,000 دَيْناً وهمياً
        // في سجل المديونية. لا يتجاوز الرصيد المطبَّق ما بقي بعد العربون: إن نزل الإجمالي
        // تحته، يرجع الفائض لرصيد المورد عبر فرق السجل أدناه (المحسوب على المبلغ غير المقصوص).
        const creditBefore = Math.max(0, Number((existing as unknown as { creditApplied?: number }).creditApplied) || 0);
        const creditKept = Math.min(creditBefore, Math.max(0, newTotal - newDeposit));
        // ⚠ The supplier's waiver («إقفال المتبقي», `writeOff`) also settled part of the invoice.
        // Ignoring it here turned the waived amount back into debt on ANY edit (even a note) and
        // posted it to the ledger a second time (+W on top of the −W write-off row).
        // Supplier returns settled against this invoice («خصم من المديونية») are real value, like
        // credit; the waiver only covers what is still open and never pushes the invoice into credit.
        const writeOffBefore = writeOffAmountOf(existing as unknown as PurchaseLike);
        const returnOffsetBefore = returnOffsetAmountOf(existing as unknown as PurchaseLike);
        const { owed: owedRaw, remaining: newRemaining } = purchaseOwedAfterEdit({
          newTotal, newDeposit, credit: creditBefore, returnOffset: returnOffsetBefore, writeOff: writeOffBefore,
        });
        if (tx) {
          tx.remaining = newRemaining;
          tx.payStatus = newRemaining <= 0 ? 'مكتمل' : 'معلق';
          if (creditKept !== creditBefore) (tx as unknown as { creditApplied: number }).creditApplied = creditKept;
          await tx.save();
        }

        // The payable moved, so the ledger must move with it. Measured on `remaining` (what we
        // still owe), NOT on `total`: a total change absorbed entirely by the deposit — the money
        // already left the vault — changes nothing about the outstanding debt. Without this, a
        // discount like #012's (20,880 → 19,488) silently left 1,392 of phantom debt in the ledger.
        // owedRaw (not the clamped newRemaining): a total pushed below deposit + credit leaves the
        // supplier owing us the difference, i.e. that slice of credit returns to the balance.
        // Without credit this is exactly the old rule (newRemaining).
        const remainingDelta = Math.round(((creditBefore > 0 || returnOffsetBefore > 0 ? owedRaw : newRemaining) - previousRemaining) * 100) / 100;
        if (remainingDelta !== 0) {
          await this.adjustSupplierLedgerForPayableChange(
            tx || existing,
            remainingDelta,
            editedBy,
            `تعديل فاتورة مشتريات #${txRef} — ${changes.join(' | ') || `الإجمالي: ${oldTotal} ← ${newTotal}`}`,
          );
        }
      }
    }

    if (dto.items !== undefined && tx) {
      try {
        const movementInfo = this.classifyInventoryMovement(existing);
        if (movementInfo) {
          const beforeByCode = new Map<string, number>();
          (existing.items || []).forEach((it) => {
            const code = String(it.code || '').trim();
            beforeByCode.set(code, (beforeByCode.get(code) || 0) + (Number(it.qty) || 0));
          });
          const afterByCode = new Map<string, number>();
          (dto.items || []).forEach((it) => {
            const code = String(it.code || '').trim();
            afterByCode.set(code, (afterByCode.get(code) || 0) + (Number(it.qty) || 0));
          });
          const allCodes = new Set([...beforeByCode.keys(), ...afterByCode.keys()]);
          const invSnapshot = await this.getInventory();
          const invByCode = new Map(invSnapshot.map((r) => [String(r.code).trim(), r]));
          const movementEntries: RecordMovementEntry[] = [];
          for (const code of allCodes) {
            const beforeQty = beforeByCode.get(code) || 0;
            const afterQty = afterByCode.get(code) || 0;
            const lineDelta = afterQty - beforeQty;
            if (lineDelta === 0) continue;
            const invRow = invByCode.get(code);
            if (!invRow) continue;
            const qtyDelta = movementInfo.sign * lineDelta;
            const currentStock = Number(invRow.warehouseBalances?.[warehouseCode(tx.warehouseCode)] || 0);
            movementEntries.push({
              productId: invRow._id,
              productCode: code,
              productName: invRow.name,
              /**
               * ⚠ 'تسوية مخزون' — NOT `movementInfo.type`.
               *
               * `movementInfo.type` names the transaction ('مبيعات'), and on create() that is
               * right: the row IS the sale. Here the row is a CORRECTION to a sale already
               * logged, and half of these corrections move stock the opposite way — removing a
               * line puts goods BACK. Stamping those 'مبيعات' produced rows reading
               * «بيع +1» on invoice #33223: a sale that increased stock, which cannot happen.
               *
               * That also broke the log's own filter — filtering by «مبيعات» returned rows that
               * were not sales, and no filter could isolate edit corrections at all, even
               * though 'تسوية مخزون' existed in the enum for exactly this.
               *
               * `qtyDelta` was always correct; only the label contradicted it. Don't "fix" a
               * future +/- oddity here by flipping the sign — check the type first.
               */
              type: 'تسوية مخزون',
              qtyDelta,
              qtyBefore: currentStock - qtyDelta,
              qtyAfter: currentStock,
              sourceTransactionId: String(tx._id),
              sourceTransactionRef: tx.ref || String(tx._id),
              sourceType: 'transaction-update',
              by: editedBy || 'مستخدم',
              // ⚠ الأرقام هنا مُعزولة بـ <bdi> عند العرض، لا مُبدَّلة في المصدر. النص المخزَّن
              // يبقى «القديم ← الجديد» منطقياً؛ بدون العزل تُرتَّب الأرقام اللاتينية LTR داخل
              // الفقرة العربية فيظهر «0 ← 1» لبند نزل من 1 إلى 0. نفس قاعدة حوار الإقفال:
              // تُصلَح بالعزل عند العرض، ولا تُصلَح أبداً بقلب البيانات المخزَّنة.
              notes: `تعديل بنود المعاملة: ${beforeQty} ← ${afterQty}`,
            });
          }
          await this.inventoryMovementsService.record(movementEntries);
        }
      } catch (err) {
        this.logger.error(
          `[update] inventory movement logging failed for tx ${id}: ${(err as Error).message}`,
          (err as Error).stack,
        );
      }
    }

    // ⚠ حفظ ختامي لتغييرات `deposits` (تصحيح الخزنة + قيد الديبوزت الإضافي).
    // فرع «مشتريات» وحده كان يستدعي `tx.save()`، فكان دفع `deposits` على فاتورة
    // **مبيعات** يُكتب في الذاكرة ثم يُهمَل — `findByIdAndUpdate` أعلاه لا يشمله.
    // يُحفَظ فقط عند تعديل فعلي على `deposits` تجنباً لأي كتابة زائدة.
    if (depositsTouched && tx && typeof tx.save === 'function') {
      await tx.save();
    }

    if (depositDelta > 0 && tx?.type === 'مبيعات') {
      const d = tx.deposits[tx.deposits.length - 1];
      await this.notifications?.enqueue('deposit', 'deposit:' + tx._id + ':' + d.id, tx.ref, 'tx:' + tx._id, undefined, undefined,
        { actorName: notificationActor || d.by, amount: d.amount, vaultName: d.method, receiptId: d.receiptId, depositId: d.id });
    }
    if (changes.length) await notifyApproval(this.notifications, 'approval:tx:' + id + ':' + historyEntry.editedAt, tx!.ref, 'tx:' + id, { actorName: editedBy || notificationActor, actionKey: 'edit-tx', status: 'modified' });
    await this.queueDepositMetafields(tx, 'tx-edit');
    if (offerRemovalsAdded.length) this.logOfferRemovals(editedBy || notificationActor || '', tx?.ref || '', offerRemovalsAdded);
    // An order edited while it is being prepared: put back pieces it no longer needs and tell
    // the picker what changed (see picking-edit-reconcile.ts).
    if (tx && tx.type === 'مبيعات' && dto.items !== undefined) {
      try {
        const notice = await reconcilePickingAfterEdit(this.transactionModel.db, String(tx._id),
          JSON.parse(JSON.stringify(existing.items || [])), editedBy || notificationActor || '', actorUserId);
        if (notice) {
          const fresh = await this.transactionModel.findById(tx._id).exec();
          if (fresh) tx = fresh;
          if (notice.released.length) this.notifyUnitIdentitiesChanged(String(tx._id));
        }
      } catch (err) {
        this.logger.error(`[update] preparation reconcile failed for tx ${id}: ${(err as Error).message}`);
      }
      // Other screens (the picker's) learn about the edit; they re-read the row with their own permissions.
      this.emit('tx:updated', { _id: String(tx._id), action: 'edit' });
    }
    if (supplierMove && tx) {
      tx = await this.applyPurchaseSupplierMove(tx, supplierMove, editedBy || notificationActor || '');
    }
    if (bostaEditBefore && tx && this.bostaShipments) {
      const sync = await this.bostaShipments.updateShipmentAfterEdit(String(tx._id), bostaEditBefore, editedBy || notificationActor || '');
      if (sync.status !== 'none') {
        const fresh = await this.transactionModel.findById(tx._id).exec();
        if (fresh) tx = fresh;
      }
    }
    return tx!;
  }

  /**
   * Resolves a cancellation reason from either shape into the structured triple the rest of the
   * system stores.
   *
   * Both shapes stay valid on purpose. A caller that sends `cancelReasonCode` gets the countable
   * record; a caller that only sends free text (an older client, or an internal call like the
   * failed-delivery close-out below) still works and simply lands with an empty code, which the
   * reports bucket under «غير محدد». That is what makes this additive rather than a migration.
   *
   * @throws BadRequestException when neither a code nor free text was supplied, or when the code
   *   is `other` and no note explains it — an "other" with no detail is exactly the unusable row
   *   this system exists to stop.
   */
  private resolveCancelReason(
    input: { code?: string; note?: string; text?: string },
    stage: CancelStage,
  ): { code: string; note: string; summary: string } {
    const code = String(input.code || '').trim();
    const note = String(input.note || '').trim();
    const text = String(input.text || '').trim();

    if (!code) {
      if (!text) throw new BadRequestException('يجب اختيار سبب الإلغاء');
      // Free-text-only caller: keep the text, leave the code empty.
      return { code: '', note: '', summary: text };
    }
    const def = cancelReasonDef(code);
    if (!def) throw new BadRequestException('سبب الإلغاء غير معروف');
    if (def.requiresDetail) throw new BadRequestException('حدد السبب الفعلي لطلب العميل الإلغاء: المعاينة أو العربون أو تغيير الرأي أو السعر أو سبب آخر موضح');
    if (!def.stages.includes(stage)) {
      throw new BadRequestException(
        `سبب الإلغاء «${def.ar}» غير متاح لهذا النوع من الإلغاء`,
      );
    }
    if (def.requiresNote && !note) {
      throw new BadRequestException('يجب كتابة تفاصيل السبب عند اختيار «سبب آخر»');
    }
    if (def.minNoteLength && note.replace(/\s+/g, ' ').length < def.minNoteLength) {
      throw new BadRequestException(`وضّح السبب الذي ذكره العميل في ${def.minNoteLength} أحرف على الأقل`);
    }
    return { code, note, summary: cancelReasonSummary(code, note) };
  }

  async cancel(
    id: string,
    dto: CancelTransactionDto,
    opts: { supplierReturnReversal?: boolean } = {},
  ): Promise<TransactionDocument> {
    const tx = await this.transactionModel.findById(id).exec();
    if (!tx) {
      throw new NotFoundException('المعاملة غير موجودة');
    }
    if (tx.cancelled) {
      throw new BadRequestException('المعاملة ملغية بالفعل');
    }
    // Only SupplierReturnsService.reverseReturn may cancel a supplier-return entry — it reverses
    // the ledger and the invoice offsets first. A direct cancel would undo stock and cash alone.
    if (!opts.supplierReturnReversal) this.assertNotSupplierReturnEntry(tx, 'cancel');
    this.assertNotExchangePendingCollect(tx);
    const resolved = this.resolveCancelReason(
      {
        code: dto.cancelReasonCode,
        note: dto.cancelReasonNote,
        text: dto.cancelReason,
      },
      'transaction',
    );
    return this.performCancellation(tx, resolved.summary, dto.cancelledBy, {
      code: resolved.code,
      note: resolved.note,
      stage: 'transaction',
    });
  }

  /**
   * How a cancelled sale's deposit goes back, per vault: each approved transfer receipt to the
   * segment it came into, whatever they do not explain through `depMethod`. Receipts adding up to
   * MORE than the deposit (edited down after confirmation) no longer describe it → one refund.
   */
  private saleDepositRefundsByMethod(tx: any, deposit: number, vaultMethod: string): Map<string, number> {
    const receiptLines = (tx.deposits || []).filter((d: any) => d?.source === 'deposit-receipt' && !d.reversed);
    const byMethod = new Map<string, number>();
    for (const d of receiptLines) byMethod.set(d.method || vaultMethod, (byMethod.get(d.method || vaultMethod) || 0) + (Number(d.amount) || 0));
    const receiptSum = Array.from(byMethod.values()).reduce((s, v) => s + v, 0);
    if (receiptSum > deposit + 0.005) byMethod.clear();
    const fromReceipts = byMethod.size ? receiptSum : 0;
    const rest = Math.round((deposit - fromReceipts) * 100) / 100;
    if (rest > 0.005) byMethod.set(vaultMethod, (byMethod.get(vaultMethod) || 0) + rest);
    return byMethod;
  }

  private async performCancellation(
    tx: TransactionDocument,
    reason: string,
    cancelledBy: string,
    structured?: { code?: string; note?: string; stage?: CancelStage },
  ): Promise<TransactionDocument> {
    const legacyLocation = (await legacyReceiptLocations(this.transactionModel.db, [tx])).get(String(tx._id));
    if (legacyLocation) tx.warehouseCode = legacyLocation;
    if (this.classifyInventoryMovement(tx)) await requireWarehouse(this.transactionModel.db, tx.warehouseCode);
    await this.assertWarehouseChange(tx, null);
    if ((tx as any).carrierSettlement?.payoutId) {
      throw new BadRequestException('الطلب مرتبط بتحويل بوسطة مجمع — يلزم تسوية الدفعة قبل إلغاء الطلب');
    }
    // Every path (direct, approved request, bulk) ends here: a bundled sale is detached first.
    if ((tx as any).afterSalesBundle?.caseId) {
      throw new BadRequestException(`الطلب مضموم لشحنة الاستبدال ${(tx as any).afterSalesBundle.caseRef || ''}؛ افصله من ملف الاستبدال قبل إلغائه`);
    }
    // ⚠ Cancellation refunds the whole deposit from the vault. If part of the money already left
    // as an overpayment refund or moved to / came from another order, that refund would pay it
    // twice (or pay out credit that was never cash on this order). Those moves are resolved first.
    if (((tx as any).creditMoves || []).some((m: any) => m && m.status !== 'cancelled')) {
      throw new BadRequestException('على الطلب استرداد أو تحويل رصيد مسجّل — راجعه من «زيادة الدفع» قبل الإلغاء');
    }
    // خطوة 3: المخزون قبل الإلغاء (شامل كمية الفاتورة) — لتصحيح المتوسط بعد الإلغاء.
    // A supplier return settled against this invoice reduced its remaining. Cancelling the invoice
    // would net the ledger on that reduced remaining while the return's own offset row stays —
    // reverse the return first, then cancel.
    if (tx.type === 'مشتريات' && returnOffsetAmountOf(tx as unknown as PurchaseLike) > 0) {
      throw new BadRequestException('على هذه الفاتورة مرتجع مورد مُسوّى خصماً من المديونية — اعكس المرتجع أولاً ثم ألغِ الفاتورة');
    }
    const avgCancelStock = tx.type === 'مشتريات' && this.productCost && await this.productCost.purchaseIsInAverage(String(tx._id))
      ? await this.stockOfFn() : null;
    // عكس مرتجع مورد (إلغاء معاملته): القطع بترجع المخزن بنفس تكلفتها.
    const avgReturnStock = tx.type === 'مرتجع مشتريات' && this.productCost ? await this.stockOfFn() : null;
    // An automatic Bosta settlement is undone FIRST and the document reloaded. Left in place, the
    // COD reversal below would subtract the full COD (510) where the settlement booked the net
    // (396), and the shipping outflow of a prepaid order would never come back.
    if ((tx as any).carrierSettlement?.status === 'settled') {
      await this.reverseCarrierSettlement(String(tx._id), cancelledBy, 'cancel');
      const fresh = await this.transactionModel.findById(tx._id).exec();
      if (fresh) tx = fresh;
    }
    const previousDeposit = tx.deposit || 0;
    const previousTotal = tx.total || 0;
    const previousRemaining = tx.remaining || 0;
    const previousPayStatus = tx.payStatus;
    const previousCollectMethod = tx.collectMethod;
    // Taken BEFORE anything below rewrites the document: the refunds are computed from it.
    const purchaseBeforeCancel: PurchaseLike | null = tx.type === 'مشتريات'
      ? {
        total: Number(tx.total) || 0,
        deposit: Number(tx.deposit) || 0,
        remaining: Number(tx.remaining) || 0,
        depMethod: tx.depMethod || '',
        payment: tx.payment || '',
        collectMethod: tx.collectMethod || '',
        creditApplied: Number((tx as any).creditApplied) || 0,
        writeOff: (tx as any).writeOff ? { amount: Number((tx as any).writeOff.amount) || 0 } : null,
        payments: ((tx.payments || []) as any[]).map((p) => ({
          amount: Number(p?.amount) || 0, method: String(p?.method || ''), reversed: !!p?.reversed,
        })),
        supplierReturnOffsets: (tx as any).supplierReturnOffsets || [],
      }
      : null;

    // ⚠ The cancellation below is saved BEFORE the deposit is refunded. A refund the vault refuses
    // (segment balance too low) used to leave the order cancelled with nothing refunded. Each refund
    // is checked against its own segment first, so a refusal leaves the order exactly as it was.
    if (tx.type !== 'مشتريات' && tx.type !== 'مرتجع مشتريات' && previousDeposit > 0) {
      const plan = this.saleDepositRefundsByMethod(tx, previousDeposit, tx.depMethod || tx.payment || 'كاش');
      for (const [method, amount] of plan) {
        const already = ((tx as any).cancellationDepositRefunds || [])
          .filter((r: any) => r.method === method).reduce((s: number, r: any) => s + (Number(r.amount) || 0), 0);
        const due = Math.round((amount - already) * 100) / 100;
        if (due > 0.005) await this.vaultService.assertSufficientBalance(method, due);
      }
    }

    tx.cancelled = true;
    tx.cancelReason = reason;
    // Structured fields are additive: an internal caller that passes only free text (the
    // failed-delivery close-out, for instance) leaves them empty and the reports count that row
    // under «غير محدد» rather than losing it.
    tx.cancelReasonCode = structured?.code || '';
    tx.cancelReasonNote = structured?.note || '';
    tx.cancelStage = structured?.stage || 'transaction';
    tx.cancelledBy = cancelledBy;
    tx.cancelledAt = new Date().toISOString();

    // عند الإلغاء: إرجاع حالة الحركة إلى ما كانت عليه أصلاً
    // لا نضع "ملغي" مباشرة، بل نرجع الحالة الأصلية
    // (معلق للحركات المعلقة، مكتملة للحركات المكتملة، إلخ)
    // الحركة الملغاة تُعتبر نهائية
    tx.payStatus = 'ملغي';

    // استرجاع الرصيد المحجوز إلى القيمة الأصلية عند الإلغاء الكامل
    tx.remaining = previousTotal;

    // Receipt deposits can span several vaults. Keep the sale live until every refund succeeds,
    // and persist each completed segment so a retry never refunds that segment twice.
    const deferReceiptCancellation = tx.type === 'مبيعات' &&
      (tx.deposits || []).some((d: any) => d.source === 'deposit-receipt');
    const saved = deferReceiptCancellation ? tx : await tx.save();
    if (deferReceiptCancellation) {
      tx.cancelled = false;
      tx.payStatus = previousPayStatus;
      tx.remaining = previousRemaining;
    }

    // ── COD reversal: if COD was already collected, reverse the vault entry ──
    // This covers both admin-direct cancel and approve-cancel flows.
    const codCollectionStatus = (tx as any).codCollectionStatus || '';
    if (
      tx.type === 'مبيعات' &&
      codCollectionStatus === 'Collected' &&
      !(tx as any).codReversalVaultEntryId // not already reversed
    ) {
      const codAmount =
        ((tx as any).bostaOriginalCod && (tx as any).bostaOriginalCod > 0)
          ? (tx as any).bostaOriginalCod
          : ((tx as any).codCollectedAmount || 0);
      const codMethod = (tx as any).codCollectionMethod || 'كاش';
      const bostaRef  = (tx as any).bostaTrackingNumber || (tx as any).bostaOrderId || '';
      if (codAmount > 0) {
        try {
          const reversalEntry = await this.vaultService.addSystemEntry(
            -codAmount,
            codMethod,
            `عكس تحصيل COD — إلغاء طلب #${tx.ref || String(tx._id)}${bostaRef ? ` | Bosta: ${bostaRef}` : ''} — ${reason}`,
            new Date().toISOString().split('T')[0],
            'إلغاء',
            tx.ref || String(tx._id),
            { customer: tx.client || '' },
            cancelledBy,
            { linkedTransactionId: String(tx._id), bostaRef, reversalOf: (tx as any).codVaultEntryId },
          );
          await this.transactionModel.findByIdAndUpdate(tx._id, {
            $set: {
              codCollectionStatus: 'ReversedCollection',
              codReversalVaultEntryId: String(reversalEntry._id),
              codReversedAt: new Date().toISOString(),
              codReversedBy: cancelledBy,
            },
            $push: {
              codCollectionHistory: {
                action: 'reversed',
                by: cancelledBy,
                at: new Date().toISOString(),
                amount: -codAmount,
                method: codMethod,
                note: `إلغاء المعاملة — ${reason}`,
                vaultEntryId: String(reversalEntry._id),
                bostaRef,
              },
            },
          });
        } catch (err: any) {
          // Log but don't block cancellation — reversal failure should be flagged manually
          this.logger.error(
            `[performCancellation] COD_REVERSAL_FAILED tx=${tx.ref || tx._id} codAmount=${codAmount}: ${err.message}`,
          );
        }
      }
    }

    // A cancelled customer-return transaction has already had its stock and vault effects undone
    // (stock is derived from non-cancelled transactions; the vault reversal happens below). What was
    // NOT undone was the ReturnRequest behind it: it stayed 'معتمد', so both report queries kept
    // subtracting its value from net sales forever. Marked reversed here so those queries skip it —
    // the same guard the supplier-return side has carried all along.
    if (this.isCustomerReturnTransaction(tx)) {
      await this.markReturnRequestReversed(tx, reason, cancelledBy);
    }

    const vaultMethod = tx.depMethod || tx.payment || 'كاش';
    if (tx.type === 'مشتريات' && purchaseBeforeCancel) {
      // Cash goes back to the vault it actually left from, and ONLY cash: `deposit` already holds
      // every collected payment, while supplier credit applied and a write-off never left a vault.
      // The old rule refunded `(total − remaining) − deposit` — i.e. exactly credit + write-off —
      // as cash, and put every payment back into the deposit's vault.
      const day = new Date().toISOString().split('T')[0];
      for (const refund of purchaseCancellationRefunds(purchaseBeforeCancel)) {
        await this.vaultService.addSystemEntry(
          refund.amount,
          refund.method,
          refund.kind === 'opening-deposit'
            ? `إلغاء مشتريات — رد العربون #${tx.ref || tx._id} — ${tx.client || ''} (بواسطة: ${cancelledBy})`
            : `إلغاء مشتريات — رد المسدد #${tx.ref || tx._id} — ${tx.client || ''} (بواسطة: ${cancelledBy})`,
          day,
          'إلغاء',
          tx.ref || String(tx._id),
        );
      }
      // A cancelled invoice is not owed. The refunds above undo the CASH side; this undoes the
      // DEBT side: what was still outstanding AND the supplier credit the invoice consumed (its
      // `credit-used` row), or that credit would be lost for good.
      const ledgerDelta = purchaseCancellationLedgerDelta(purchaseBeforeCancel);
      if (ledgerDelta !== 0) {
        await this.adjustSupplierLedgerForPayableChange(
          tx,
          ledgerDelta,
          cancelledBy,
          `إلغاء فاتورة مشتريات #${tx.ref || tx._id}${reason ? ` — ${reason}` : ''}`,
        );
      }
    } else if (tx.type === 'مرتجع مشتريات') {
      // Reverses the positive vault entry recordVaultForTransaction posted at completion time
      // (cash received back from the supplier) — this transaction always has deposit:0 (set by
      // SupplierReturnsService.complete()), so it would otherwise fall through both branches above
      // and silently leave the refunded cash unreclaimed.
      if (previousTotal > 0) {
        await this.vaultService.addSystemEntry(
          -previousTotal,
          vaultMethod,
          `عكس مرتجع مشتريات — استرجاع الرد النقدي #${tx.ref || tx._id} — ${tx.client || ''} (بواسطة: ${cancelledBy})`,
          new Date().toISOString().split('T')[0],
          'إلغاء',
          tx.ref || String(tx._id),
        );
      }
    } else if (previousDeposit > 0) {
      // مبيعات / مرتجع: refund deposit to client — deduct from vault.
      //
      // ⚠ A Shopify sale's deposit can be several approved transfer receipts landing in DIFFERENT
      //   segments (500 Instapay + 300 cash). Each receipt is refunded from the segment it came
      //   into; refunding the whole deposit from `depMethod` would overdraw one segment and leave
      //   another holding money that is no longer ours. Whatever the receipts do not explain
      //   (an older single deposit) still goes back through `depMethod`, as before.
      //   If the receipts add up to MORE than the deposit (it was edited down after confirmation),
      //   they no longer describe it and the old single refund is used.
      const byMethod = this.saleDepositRefundsByMethod(saved, previousDeposit, vaultMethod);
      const today = new Date().toISOString().split('T')[0];
      const ref = tx.ref || String(tx._id);
      for (const [method, amount] of byMethod) {
        if (amount <= 0) continue;
        const already = deferReceiptCancellation
          ? (tx.cancellationDepositRefunds || []).filter(r => r.method === method).reduce((s,r)=>s+r.amount,0)
          : 0;
        const due = Math.round((amount - already) * 100) / 100;
        if (due <= 0.005) continue;
        const entry = await this.vaultService.addSystemEntry(
          -due,
          method,
          `إلغاء معاملة #${ref} — رد عربون ${method} — ${tx.client || ''} (بواسطة: ${cancelledBy})`,
          today,
          'إلغاء',
          ref,
        );
        if (deferReceiptCancellation) {
          tx.cancellationDepositRefunds = [...(tx.cancellationDepositRefunds || []),
            {method,amount:due,vaultEntryId:String(entry?._id || ''),at:new Date().toISOString()}];
          tx.cancelled = false;
          tx.payStatus = previousPayStatus;
          tx.remaining = previousRemaining;
          await tx.save();
        }
      }
    }
    if (deferReceiptCancellation) {
      tx.cancelled = true;
      tx.payStatus = 'ملغي';
      tx.remaining = previousTotal;
      await tx.save();
    }
    try {
      const movementInfo = this.classifyInventoryMovement(saved);
      if (movementInfo) {
        const invSnapshot = await this.getInventory();
        const invByCode = new Map(invSnapshot.map((r) => [String(r.code).trim(), r]));
        const movementEntries: RecordMovementEntry[] = [];
        // ⚠ The movement TYPE has to describe the effect on stock, not the type of
        // the transaction being undone. `classifyInventoryMovement` answers "what
        // is this transaction?" — for a sale it returns 'مبيعات', and cancelling
        // only flips the sign. The log then read «مبيعات +1»: a sale that ADDED
        // stock, which is a contradiction on its face and makes the log
        // un-filterable (filtering "مبيعات" returns rows that are really returns).
        // A cancelled sale puts goods back, so it is 'مرتجع مبيعات'; a cancelled
        // purchase takes them out, so it is 'مرتجع مشتريات'.
        const reversalType: InventoryMovementType =
          movementInfo.sign === -1 ? 'مرتجع مبيعات' : 'مرتجع مشتريات';
        for (const item of saved.items || []) {
          const code = String(item.code || '').trim();
          const invRow = invByCode.get(code);
          if (!invRow) continue;
          const qtyDelta = -movementInfo.sign * (Number(item.qty) || 0); // reverse of the original effect
          const currentStock = Number(invRow.warehouseBalances?.[warehouseCode(saved.warehouseCode)] || 0);
          movementEntries.push({
            productId: invRow._id,
            productCode: code,
            productName: item.name || invRow.name,
            type: reversalType,
            qtyDelta,
            qtyBefore: currentStock - qtyDelta,
            qtyAfter: currentStock,
            sourceTransactionId: String(saved._id),
            sourceTransactionRef: saved.ref || String(saved._id),
            sourceType: 'transaction-cancel',
            by: cancelledBy || 'مستخدم',
            reason,
          });
        }
        await this.inventoryMovementsService.record(movementEntries);
      }
    } catch (err) {
      this.logger.error(
        `[performCancellation] inventory movement logging failed for tx ${saved._id}: ${(err as Error).message}`,
        (err as Error).stack,
      );
    }
    this.emit('tx:cancelled', { tx: saved, by: cancelledBy });
    if (saved.type === 'مبيعات') {
      await this.followUpsService?.closeForOrder({ transactionId: String(saved._id),
        shopifyOrderIds: [String((saved as any).shopifyOrderId || '')], orderRef: saved.ref }, 'cancelled', reason, cancelledBy);
    }

    // ── إلغاء الطلب في شوبيفاي تلقائياً ──────────────────────────────────────
    const shopifyOrderId = (saved as any).shopifyOrderId || '';
    if (shopifyOrderId && saved.type === 'مبيعات') {
      this.shopifyAdmin.cancelOrder(shopifyOrderId, 'other', false)
        .then(r => {
          if (r.success) {
            this.logger.log(`Shopify order ${shopifyOrderId} cancelled (tx cancel)`);
          } else {
            this.logger.warn(`Shopify cancel skipped for ${shopifyOrderId}: ${r.error}`);
          }
        })
        .catch(e => this.logger.error(`Shopify cancel error for ${shopifyOrderId}: ${e.message}`));
    }

    this.emit('inventory:changed', {
      reason: 'tx:cancelled',
      txId: String(saved._id),
      txType: saved.type,
      items: (saved.items || []).map((it) => ({ name: it.name, qty: it.qty })),
    });
    this.emit('vault:changed', { reason: 'tx:cancelled', txId: String(saved._id) });
    await this.queueDepositMetafields(saved, 'tx-cancelled');
    // خطوة 3: فاتورة شراء دخلت متوسط التكلفة واتلغت — مساهمتها تطلع منه.
    if (avgCancelStock) await this.productCost?.correctPurchase(String(saved._id), null, avgCancelStock, cancelledBy, 'cancel');
    // فاتورة شراء اتلغت: سعر المورد يرجع لآخر فاتورة سارية منه (أو السعر اليدوي لو أحدث).
    if (saved.type === 'مشتريات') await this.productSuppliers?.recomputeForPurchase((saved as any).toObject?.() || saved, null, cancelledBy);
    if (avgReturnStock) await this.productCost?.reverseSupplierReturn(String(saved._id), avgReturnStock, cancelledBy);
    return saved;
  }

  // ══════════════════════════════════════════════════════════════════════════
  //  FAILED DELIVERY — the closing decision
  // ══════════════════════════════════════════════════════════════════════════

  /**
   * Blocks operations that contradict an unresolved delivery failure.
   *
   * The courier has returned the shipment and nobody has recorded what happened
   * yet, so the transaction is NOT cancelled — which means every guard written
   * as `if (tx.cancelled)` still lets the operation through. Two of them cause
   * real damage:
   *
   *  • **Collection** would post a vault entry for money the customer never
   *    paid, on goods that are coming back to the shelf.
   *  • **Manual delivery confirmation** writes `deliveredAt`, and
   *    `closeFailedDelivery` refuses any order carrying it (an order that
   *    reached the customer is a customer return, not a failed delivery). One
   *    mis-click therefore strands the order in a state with no exit: it can
   *    neither be closed here nor routed to the returns module, on goods that
   *    were never delivered to anyone.
   *
   * The UI disables both buttons, but both functions are global and reachable
   * from the console — hiding a control is never the guard.
   */
  /**
   * A failed delivery ATTEMPT ('attempt') is not a return: the courier still holds the parcel
   * and will try again. Receiving it at the warehouse, «not arrived yet» and shipping it again on
   * a new waybill all describe goods coming back, so they wait until the courier reports RETURNED.
   */
  private assertNotStillWithCourier(tx: TransactionDocument): void {
    if ((tx as any).shipIssueState !== 'attempt') return;
    throw new BadRequestException(
      'الشحنة ما زالت لدى شركة الشحن وستُعاد محاولة توصيلها — لا يمكن معالجتها كمرتجع قبل أن تبلّغ شركة الشحن بإرجاعها',
    );
  }

  private assertNoOpenShipIssue(tx: TransactionDocument, action: string): void {
    const state = (tx as any).shipIssueState || '';
    if (state !== 'open' && state !== 'awaiting') return;
    throw new BadRequestException(
      `${action} غير متاح: شركة الشحن رجّعت هذا الطلب ولم تُنهَ معالجته بعد — افتح الفاتورة وأكّد استلام الشحنة أولاً`,
    );
  }

  /** Arabic label per outcome — used in the cancel reason, the ticket and the UI. */
  private static readonly FAILED_DELIVERY_OUTCOMES: Record<string, string> = {
    refused:       'رفض الاستلام',
    unreachable:   'تعذّر الوصول للعميل',
    'bad-address': 'عنوان أو بيانات غلط',
    'courier-error': 'خطأ شركة الشحن',
    lost:          'الشحنة ضاعت عند شركة الشحن',
  };

  /**
   * Closes a failed delivery. This is the end of the line the whole feature exists for.
   *
   * What it does, and the reasoning behind each part:
   *
   * • **The sale is cancelled, not returned.** The customer never received the
   *   goods, so nothing was sold. Recording this as a customer return would
   *   inflate both gross sales (a sale that collected nothing stays counted) and
   *   returns (goods the customer never saw), leaving net correct by coincidence
   *   and the "most returned products" report a lie. `performCancellation` also
   *   brings the stock back on its own — stock is derived from non-cancelled
   *   transactions — and writes the reversing rows into the movement log. Writing
   *   an InventoryMovement by hand would log a return the balance never made.
   *
   * • **`returnShipCost` never touches the vault.** The courier nets return fees
   *   out of other orders' payouts, so the vault already falls by that amount
   *   when the smaller transfer lands. Posting it here too would take the same
   *   pound twice. It is recorded on the order (`shipLoss`) so reports can cost
   *   the failure; the cash side is already handled by arithmetic nobody has to
   *   perform.
   *
   * • **Held money is refunded minus the shipping the company ate.**
   *   `performCancellation` refunds the full deposit, so the retained shipping is
   *   posted back as a separate positive entry. Two lines that each explain
   *   themselves beat one netted line that explains nothing.
   *
   * • **`lost` cancels too, then writes every piece off as lost (Dec 6, 2026).** It used
   *   to close without cancelling, which left a sale nobody received in revenue with an
   *   amount to collect. Cancelling brings the stock back; the write-off takes it out
   *   again with the reason, so stock is unchanged and the goods' cost is the loss
   *   (`goodsLossCost`). A compensation claim can recover it.
   */
  async failedDeliveryIdentities(id: string) {
    const sale = await this.transactionModel.findById(id).select('type').lean();
    if (!sale || sale.type !== 'مبيعات') throw new NotFoundException('فاتورة المبيعات غير موجودة');
    const units = await this.transactionModel.db.collection('inventoryunits').find({ 'assignment.transactionId': id },
      { projection: { _id: 1, barcode: 1, manualCode: 1, status: 1 } }).toArray();
    return { receiptIdentities: units.map(unit => ({ unitId: String(unit._id), barcode: unit.barcode, manualCode: unit.manualCode, status: unit.status })) };
  }

  /**
   * Cancelling the sale put the whole quantity back in stock. A piece that came back damaged, or
   * that the carrier lost, must not stay there as sellable: one write-off per product and
   * condition, naming the pieces (claimed once in `inventorywriteoffs`). The request key makes a
   * retry return the same movement. Never throws — the order is already closed; a failure is
   * logged with what to adjust by hand.
   */
  private async writeOffFailedDeliveryPieces(tx: any, labels: ReturnedIdentity[], by: string, actorId?: string): Promise<void> {
    const out = labels.filter(l => identityCondition(l) !== 'sound');
    if (!out.length) return;
    const units = await this.transactionModel.db.collection('inventoryunits')
      .find({ _id: { $in: out.map(l => new Types.ObjectId(l.unitId)) } }, { projection: { productId: 1, warehouseCode: 1 } }).toArray();
    const groups = new Map<string, { productId: string; condition: string; warehouseCode: string; unitIds: string[] }>();
    for (const u of units as any[]) {
      const condition = identityCondition(out.find(l => l.unitId === String(u._id)));
      const key = String(u.productId) + ':' + condition;
      const g = groups.get(key) || { productId: String(u.productId), condition, warehouseCode: u.warehouseCode || tx.warehouseCode, unitIds: [] as string[] };
      g.unitIds.push(String(u._id));
      groups.set(key, g);
    }
    for (const g of groups.values()) {
      try {
        await this.inventoryMovementsService.adjustStock({
          productId: g.productId, warehouseCode: g.warehouseCode, qtyDelta: -g.unitIds.length, unitIds: g.unitIds,
          reason: g.condition === 'lost'
            ? `فشل توصيل طلب #${tx.ref || tx._id} — قطع فقدتها شركة الشحن ولم ترجع`
            : `فشل توصيل طلب #${tx.ref || tx._id} — قطع رجعت تالفة`,
          by, byUserId: actorId, requestKey: `fdwo:${tx._id}:${g.productId}:${g.condition}`,
        });
      } catch (err) {
        this.logger.error(`[closeFailedDelivery] WRITE_OFF_FAILED tx=${tx.ref || tx._id} product=${g.productId} ${g.condition} x${g.unitIds.length}: ${(err as Error).message}`);
      }
    }
  }

  /** Per product on this sale: the quantity sold and the sale line's cost (frozen when sold). */
  private async failedDeliveryLines(tx: any): Promise<Map<string, { qty: number; unitCost: number; tracked: number }>> {
    const db = this.transactionModel.db;
    const items: any[] = tx.items || [];
    const ids = items.map((it) => String(it.productId || '')).filter((v) => isValidObjectId(v));
    const codes = items.map((it) => String(it.code || '')).filter(Boolean);
    const products: any[] = await db.collection('products').find(
      { $or: [{ _id: { $in: ids.map((v) => new Types.ObjectId(v)) } }, { code: { $in: codes } }] },
      { projection: { code: 1, buyPrice: 1, avgCost: 1 } },
    ).toArray();
    const byId = new Map(products.map((p) => [String(p._id), p]));
    const byCode = new Map(products.map((p) => [String(p.code), p]));
    const out = new Map<string, { qty: number; unitCost: number; tracked: number }>();
    for (const it of items) {
      const p = byId.get(String(it.productId || '')) || byCode.get(String(it.code || ''));
      if (!p) continue;
      const key = String(p._id);
      const row = out.get(key) || { qty: 0, unitCost: lineUnitCost(it, currentUnitCost(p) ?? Number(p.buyPrice) ?? 0), tracked: 0 };
      row.qty += Number(it.qty) || 0;
      out.set(key, row);
    }
    const units: any[] = await db.collection('inventoryunits')
      .find({ 'assignment.transactionId': String(tx._id) }, { projection: { productId: 1 } }).toArray();
    for (const u of units) {
      const row = out.get(String(u.productId));
      if (row) row.tracked += 1;
    }
    return out;
  }

  /**
   * Cost of the goods a failed delivery did not bring back: every piece marked lost or damaged, plus —
   * when the whole parcel was lost — the pieces that carry no identity. Valued at the sale line's
   * frozen cost, i.e. what the stock was worth when it left.
   */
  private async failedDeliveryGoodsLossCost(tx: any, identities: ReturnedIdentity[], parcelLost: boolean): Promise<number> {
    const lines = await this.failedDeliveryLines(tx);
    const bad = identities.filter((l) => identityCondition(l) !== 'sound');
    let cost = 0;
    if (bad.length) {
      const units: any[] = await this.transactionModel.db.collection('inventoryunits')
        .find({ _id: { $in: bad.map((l) => new Types.ObjectId(l.unitId)) } }, { projection: { productId: 1 } }).toArray();
      for (const u of units) cost += lines.get(String(u.productId))?.unitCost || 0;
    }
    if (parcelLost) {
      for (const row of lines.values()) cost += Math.max(0, row.qty - row.tracked) * row.unitCost;
    }
    return Math.round(cost * 100) / 100;
  }

  /**
   * «الشحنة ضاعت»: cancelling the sale put every piece back in stock. Pieces with an identity are written
   * off by writeOffFailedDeliveryPieces; this writes off the rest (stock bought before identities), one
   * movement per product, keyed so a retry writes nothing twice. Never throws — the order is closed.
   */
  private async writeOffUntrackedLostPieces(tx: any, by: string, actorId?: string): Promise<void> {
    const lines = await this.failedDeliveryLines(tx);
    for (const [productId, row] of lines) {
      const qty = Math.max(0, row.qty - row.tracked);
      if (!qty) continue;
      try {
        await this.inventoryMovementsService.adjustStock({
          productId, warehouseCode: tx.warehouseCode, qtyDelta: -qty,
          reason: `فشل توصيل طلب #${tx.ref || tx._id} — شحنة فقدتها شركة الشحن ولم ترجع`,
          by, byUserId: actorId, requestKey: `fdlost:${tx._id}:${productId}`,
          unidentifiedConfirmed: true, unidentifiedNote: 'قطع بدون هوية في شحنة فقدتها شركة الشحن',
        });
      } catch (err) {
        this.logger.error(`[closeFailedDelivery] LOST_WRITE_OFF_FAILED tx=${tx.ref || tx._id} product=${productId} x${qty}: ${(err as Error).message}`);
      }
    }
  }

  async closeFailedDelivery(
    id: string,
    dto: {
      outcome: string;
      returnShipCost?: number;
      refundAmount?: number;
      otherCharges?: number;
      otherChargesNote?: string;
      note?: string;
      identities?: ReturnedIdentity[];
    },
    by: string,
    actorId?: string,
  ): Promise<TransactionDocument> {
    const tx = await this.transactionModel.findById(id).exec();
    if (!tx) throw new NotFoundException('المعاملة غير موجودة');

    const outcome = String(dto.outcome || '');
    const outcomeLabel = TransactionsService.FAILED_DELIVERY_OUTCOMES[outcome];
    if (!outcomeLabel) throw new BadRequestException('سبب إنهاء المعالجة غير معروف');

    if ((tx as any).failedDelivery) {
      throw new BadRequestException('تم إنهاء معالجة هذا الطلب بالفعل');
    }
    if (tx.type !== 'مبيعات') {
      throw new BadRequestException('معالجة فشل التوصيل تخص حركات المبيعات فقط');
    }
    this.assertNotStillWithCourier(tx);
    // Same guard `cancel()` applies — this path reaches performCancellation
    // directly, so skipping it would let the one case cancellation forbids
    // through a side door.
    this.assertNotExchangePendingCollect(tx);
    // A shipment that reached the customer is a customer return, and refunding it
    // has rules this path does not implement (ceiling, approval, condition).
    // ⚠ The same rule the returns path uses (isDeliveredToCustomer), so an order is never eligible
    //   for both paths or for neither. «خطأ شركة الشحن» stays open after delivery: it is how an order
    //   Bosta marked delivered by mistake gets closed.
    if (isDeliveredToCustomer(tx) && outcome !== 'courier-error') {
      throw new BadRequestException(
        'هذا الطلب تم تسليمه للعميل — رجوعه بعد التسليم يمشي على مسار مرتجعات العملاء وليس فشل التوصيل',
      );
    }

    const goodsBack = outcome !== 'lost';
    const fault = faultOfOutcome(outcome);
    const returnShipCost = Math.max(0, Math.round((Number(dto.returnShipCost) || 0) * 100) / 100);
    // «الشحنة ضاعت» (Dec 6, 2026): the sale is cancelled like every other close — it was never
    // delivered, so it must not stay as revenue with an amount to collect — and every piece is then
    // written off as lost. Net stock change: zero; the loss is the goods' cost (goodsLossCost).
    const identities: ReturnedIdentity[] = goodsBack
      ? (dto.identities || [])
      : (await this.transactionModel.db.collection('inventoryunits')
        .find({ 'assignment.transactionId': id }, { projection: { _id: 1 } }).toArray())
        .map((u: any) => ({ unitId: String(u._id), labelState: '', labelAttached: false, condition: 'lost' }));
    const goodsLossCost = await this.failedDeliveryGoodsLossCost(tx, identities, !goodsBack);

    // Money the company is holding for this order: a prepaid/deposit amount, or
    // a COD that was collected before the shipment came back.
    const heldByUs = Math.max(0, Number(tx.deposit) || 0);
    // Who caused it decides the refund (owner, Dec 6, 2026):
    //   customer → the carrier fee and other costs (packaging…) are deducted from what they paid;
    //   courier  → the customer gets everything back — Soulia carries it and claims compensation.
    const otherCharges = fault === 'customer' ? Math.max(0, Math.round((Number(dto.otherCharges) || 0) * 100) / 100) : 0;
    const defaultRefund = fault === 'customer'
      ? Math.max(0, Math.round((heldByUs - returnShipCost - otherCharges) * 100) / 100)
      : heldByUs;
    const requestedRefund = fault === 'courier'
      ? heldByUs
      : dto.refundAmount === undefined ? defaultRefund : Math.max(0, Number(dto.refundAmount) || 0);
    if (requestedRefund > heldByUs) {
      throw new BadRequestException(
        `المبلغ المطلوب رده (${requestedRefund}) أكبر من المحصّل فعلاً من العميل (${heldByUs})`,
      );
    }
    const refundAmount = heldByUs > 0 ? requestedRefund : 0;
    const shipRetained = Math.max(0, heldByUs - refundAmount);

    const now = new Date().toISOString();
    let retainedVaultEntryId = '';

    {
      const units = await checkReturnedIdentities(this.transactionModel, id, identities, undefined, actorId);
      if (units.length && !/^[a-f\d]{24}$/i.test(actorId || '')) throw new BadRequestException('Authenticated actor required');
      if (units.length) {
        const actor = await this.transactionModel.db.collection('users').findOne({ _id: new Types.ObjectId(actorId) });
        if (!actor || actor.active === false || actor.isActive === false) throw new BadRequestException('Actor is inactive');
      }
      // Cancels, refunds the full deposit to the vault, reverses a collected COD,
      // returns the stock and writes the movement rows.
      await this.performCancellation(tx, `فشل توصيل — ${outcomeLabel}`, by);

      // performCancellation gave the customer back everything they paid. Whatever
      // the shop keeps against the shipping it ate comes back as its own entry,
      // so the ledger reads "refunded 1000, kept 120" rather than a bare 880.
      if (shipRetained > 0) {
        try {
          const entry = await this.vaultService.addSystemEntry(
            shipRetained,
            (tx as any).depMethod || tx.payment || 'كاش',
            otherCharges > 0
              ? `محتجز من العميل مقابل الشحن والمصاريف — فشل توصيل طلب #${tx.ref || String(tx._id)} (${outcomeLabel})`
              : `شحن غير مسترد — فشل توصيل طلب #${tx.ref || String(tx._id)} (${outcomeLabel})`,
            now.split('T')[0],
            // ⚠ Must be one of the values the vault log's type filter offers, or
            // the entry becomes invisible to every filter on that page.
            'تحصيل',
            tx.ref || String(tx._id),
            { customer: tx.client || '' },
            by,
            { linkedTransactionId: String(tx._id) },
          );
          retainedVaultEntryId = String(entry._id);
        } catch (err) {
          // The refund already went out. A failure to re-book the retained
          // shipping leaves the customer correctly paid and the shop short by
          // that amount — wrong, but recoverable by hand, and far better than
          // failing the close and leaving the refund half-applied.
          this.logger.error(
            `[closeFailedDelivery] SHIP_RETENTION_FAILED tx=${tx.ref || tx._id} amount=${shipRetained}: ${(err as Error).message}`,
          );
        }
      }
    }

    const finalize = (session?: any) => this.transactionModel
      .findByIdAndUpdate(
        id,
        {
          $set: {
            shipIssueState: 'closed',
            // ⚠ The carrier fee and the goods' cost are costs on the order — never a vault entry
            //   (Bosta takes its fee out of the transfer). From Dec 6, 2026 they are counted by
            //   «خسائر فشل التوصيل» (shared/failed-delivery-accounting.util.ts), so shipLoss is no
            //   longer written here: the sale is cancelled and every sales report skips it anyway.
            failedDelivery: {
              outcome,
              goodsBack,
              fault,
              returnShipCost,
              goodsLossCost,
              // What the customer was charged besides the carrier fee — part of what was kept, not a new cost.
              otherCharges,
              otherChargesNote: String(dto.otherChargesNote || '').trim().slice(0, 200),
              refundAmount,
              shipRetained,
              retainedVaultEntryId,
              note: String(dto.note || ''),
              closedAt: now,
              closedBy: by,
            },
          },
        },
        { new: true, ...(session ? { session } : {}) },
      )
      .exec();

    const finalTx = await finishFailedDeliveryIdentities(this.transactionModel, id, 'stock', identities, by, actorId, finalize);
    await this.writeOffFailedDeliveryPieces(tx, identities, by, actorId);
    if (!goodsBack) await this.writeOffUntrackedLostPieces(tx, by, actorId);

    await this.followUpsService.closeShippingIssueFollowUp(String(id), outcomeLabel, by);

    this.emit('tx:updated', { _id: String(id) });
    this.emit('inventory:changed', { reason: 'failed-delivery:closed', txId: String(id) });
    this.logger.log(
      `Failed delivery closed — tx=${tx.ref || id} outcome=${outcome} goodsBack=${goodsBack} ` +
      `refund=${refundAmount} retained=${shipRetained} returnShip=${returnShipCost} by=${by}`,
    );
    return finalTx as TransactionDocument;
  }

  /**
   * Marks the goods as still on their way back, without closing anything.
   * The courier reports RETURNED days before the shipment physically arrives, so
   * "yes I have it" and "the courier says it's coming" are different answers and
   * only the first may release the order from the card.
   */
  async markFailedDeliveryAwaiting(id: string, by: string): Promise<TransactionDocument> {
    const tx = await this.transactionModel.findById(id).exec();
    if (!tx) throw new NotFoundException('المعاملة غير موجودة');
    if ((tx as any).failedDelivery) throw new BadRequestException('تم إنهاء معالجة هذا الطلب بالفعل');
    this.assertNotStillWithCourier(tx);

    const updated = await this.transactionModel
      .findByIdAndUpdate(id, { $set: { shipIssueState: 'awaiting' } }, { new: true })
      .exec();
    this.emit('tx:updated', { _id: String(id) });
    this.logger.log(`Failed delivery marked awaiting return — tx=${tx.ref || id} by=${by}`);
    return updated as TransactionDocument;
  }

  /**
   * Sends the order out again on a NEW waybill.
   *
   * ⚠ It does not create a second transaction. The courier needs a new waybill —
   * a returned one cannot be reused — but the sale is the same sale: the same
   * customer owes the same money for the same goods. A duplicate transaction
   * would collide on the reference (sales refs are unique and digits-only) and
   * would count the revenue and the stock deduction twice, which is only
   * survivable by cancelling the original — and cancelling it would push the
   * customer's already-paid money back through the vault and in again, two
   * entries for cash that never moved.
   *
   * The previous waybill is pushed onto `shipmentAttempts` first, because
   * `bostaOrderId` / `bostaTrackingNumber` are single fields and creating the new
   * shipment overwrites them, erasing the attempt that failed.
   */
  async reshipFailedDelivery(
    id: string,
    dto: { fault?: string; carrierFee?: number; carrierFeeSource?: string; customerCharge?: number; note?: string },
    by: string,
    actorId?: string,
  ): Promise<TransactionDocument> {
    const tx = await this.transactionModel.findById(id).exec();
    if (!tx) throw new NotFoundException('المعاملة غير موجودة');
    if (tx.cancelled) throw new BadRequestException('المعاملة ملغاة');
    if ((tx as any).failedDelivery) throw new BadRequestException('تم إنهاء معالجة هذا الطلب بالفعل');
    this.assertNotStillWithCourier(tx);
    // A reship sends the parcel to the customer again — only for a parcel that never reached them.
    if (isDeliveredToCustomer(tx)) {
      throw new BadRequestException('هذا الطلب تم تسليمه للعميل — رجوعه بعد التسليم يمشي على مسار مرتجعات العملاء');
    }
    // Already prepared for a new waybill that was not sent yet — a second click must not record a
    // second failed attempt (and charge the customer twice).
    if ((tx as any).shipIssueState === 'reshipped' && !(tx as any).bostaOrderId) {
      throw new ConflictException('الطلب جاهز لإعادة الشحن بالفعل — أرسله إلى شركة الشحن');
    }

    // Who caused the failure decides who pays (shared/failed-delivery-accounting.util.ts):
    //   courier  → Soulia carries the failed waybill, the customer pays nothing more;
    //   customer → the redelivery fee the employee typed goes on the invoice as its own line.
    // ⚠ Never into shipCost: the carrier settlement compares Bosta's fee for the NEW waybill with
    //   shipCost, and a larger shipCost read as a «saving» equal to the fee (Dec 6, 2026).
    // ⚠ The failed waybill's fee is a cost on the order, NEVER a vault entry — Bosta already took it
    //   out of its transfer, so posting it would lose the same pound twice.
    const fault = dto.fault === 'courier' ? 'courier' : dto.fault === 'customer' ? 'customer' : '';
    if (!fault) throw new BadRequestException('حدد سبب فشل التوصيل: خطأ شركة الشحن أو من العميل');
    const carrierFee = Math.max(0, Math.round((Number(dto.carrierFee) || 0) * 100) / 100);
    const customerCharge = redeliveryCharge(fault, dto.customerCharge);
    const attempts = ((tx as any).shipmentAttempts || []) as any[];
    const now = new Date().toISOString();

    const set: Record<string, unknown> = {
      shipIssueState: 'reshipped',
      // Cleared so the new journey starts from scratch; the old codes live on in
      // the attempt entry pushed below.
      bostaStatus: '',
      bostaStatusLabel: '',
      bostaShippingStatus: '',
      bostaOrderId: '',
      bostaTrackingNumber: '',
      // ⚠ NOT 'Ready'. `_dashShipStatus` reads pickupStatus === 'Ready' as the
      // CREATED stage, so the order appeared in «قيد الشحن» as a live shipment
      // the moment reship was pressed — before anyone sent anything to the
      // courier and with no waybill to track. 'Preparing' is the truthful state:
      // it is being made ready to go out again, and the card ignores it until a
      // real Bosta order exists.
      pickupStatus: 'Preparing',
      shippedAt: null,
    };

    if (customerCharge > 0) {
      // The order grows and so does what is still owed on it — which is what the courier collects.
      const r = (n: number) => Math.round(n * 100) / 100;
      set.redeliveryFee = r((Number((tx as any).redeliveryFee) || 0) + customerCharge);
      set.total = r((Number(tx.total) || 0) + customerCharge);
      set.remaining = r((Number(tx.remaining) || 0) + customerCharge);
      set.payStatus = 'معلق';
    }

    const finalize = (session?: any) => this.transactionModel
      .findOneAndUpdate(
        // Conditional on the waybill still being the one we read, so two reship clicks record one attempt.
        { _id: id, bostaOrderId: (tx as any).bostaOrderId || { $in: ['', null] }, failedDelivery: null,
          shipIssueState: (tx as any).shipIssueState || { $in: ['', null] } },
        {
          $set: set,
          $push: {
            shipmentAttempts: {
              attemptNo: attempts.length + 1,
              bostaOrderId: (tx as any).bostaOrderId || '',
              bostaTrackingNumber: (tx as any).bostaTrackingNumber || '',
              finalStatus: (tx as any).bostaStatus || '',
              shipCost: Number(tx.shipCost) || 0,
              chargedToCustomer: customerCharge > 0,
              startedAt: (tx as any).shippedAt || '',
              endedAt: now,
              by,
              fault,
              carrierFee,
              carrierFeeSource: dto.carrierFeeSource === 'bosta' ? 'bosta' : 'manual',
              customerCharge,
              ...(dto.note ? { note: String(dto.note).slice(0, 300) } : {}),
            },
          },
        },
        { new: true, ...(session ? { session } : {}) },
      )
      .exec()
      .then((doc) => {
        if (!doc) throw new ConflictException('تغيّرت حالة الشحنة أثناء الحفظ — أعد فتح الفاتورة وحاول مرة أخرى');
        return doc;
      });

    const updated = await finishFailedDeliveryIdentities(this.transactionModel, id, 'reship', [], by, actorId, finalize);

    await this.followUpsService.closeShippingIssueFollowUp(
      String(id),
      `إعادة شحن — محاولة رقم ${attempts.length + 2}`,
      by,
    );

    this.emit('tx:updated', { _id: String(id) });
    this.logger.log(
      `Reship prepared — tx=${tx.ref || id} attempt=${attempts.length + 2} fault=${fault} carrierFee=${carrierFee} customerCharge=${customerCharge} by=${by}`,
    );
    return updated as TransactionDocument;
  }

  /**
   * Backfills `shipIssueState` on orders that came back before this feature
   * existed. Without it those orders sit in the card with no way to answer the
   * receipt question — the card only offers it on rows carrying the state.
   *
   * Only ever opens an issue on an order that is not cancelled, was never
   * delivered, and has no closing decision — so running it twice is harmless.
   * `dryRun` defaults to true, matching the Shopify movement backfill.
   */
  async backfillShipIssueState(refs: string[] | undefined, dryRun: boolean): Promise<{
    scanned: number;
    updated: number;
    dryRun: boolean;
    rows: Array<{ ref: string; client: string; bostaStatus: string; action: string }>;
  }> {
    const query: Record<string, unknown> = {
      type: 'مبيعات',
      cancelled: { $ne: true },
      bostaStatus: { $in: ['RETURNED', 'FAILED_ATTEMPT'] },
    };
    if (refs?.length) query.ref = { $in: refs.map((r) => String(r).replace(/^#+/, '').trim()) };

    const candidates = await this.transactionModel.find(query).exec();
    const rows: Array<{ ref: string; client: string; bostaStatus: string; action: string }> = [];
    let updated = 0;

    for (const tx of candidates) {
      const ref = tx.ref || String(tx._id);
      if ((tx as any).failedDelivery) {
        rows.push({ ref, client: tx.client || '', bostaStatus: (tx as any).bostaStatus || '', action: 'تم إنهاؤه سابقاً — تُخُطّي' });
        continue;
      }
      if ((tx as any).deliveredAt) {
        rows.push({ ref, client: tx.client || '', bostaStatus: (tx as any).bostaStatus || '', action: 'تم تسليمه — مرتجع عميل وليس فشل توصيل' });
        continue;
      }
      if ((tx as any).shipIssueState) {
        rows.push({ ref, client: tx.client || '', bostaStatus: (tx as any).bostaStatus || '', action: 'مفتوح بالفعل — تُخُطّي' });
        continue;
      }
      rows.push({ ref, client: tx.client || '', bostaStatus: (tx as any).bostaStatus || '', action: 'سيُفتح للمعالجة' });
      if (!dryRun) {
        await this.transactionModel.updateOne(
          { _id: tx._id },
          {
            $set: {
              shipIssueState: nextShipIssueState('', '', (tx as any).bostaStatus || 'RETURNED'),
              shipIssueTrigger: (tx as any).bostaStatus || 'RETURNED',
              shipIssueOpenedAt: (tx as any).bostaLastSync || tx.date || new Date().toISOString(),
            },
          },
        ).exec();
        updated++;
      }
    }

    if (updated > 0) this.emit('tx:updated', { _id: '' });
    this.logger.log(`backfillShipIssueState — scanned=${candidates.length} updated=${updated} dryRun=${dryRun}`);
    return { scanned: candidates.length, updated, dryRun, rows };
  }

  /**
   * Closes shipping issues the courier already resolved.
   *
   * The mirror of the backfill above, and it exists for the same reason: the
   * webhook only ever *opened* `shipIssueState`, so an order Bosta reported as
   * a problem and then delivered kept its issue open forever — a green
   * `Delivered` badge sitting next to a red "معالجة الطلب" button on one row,
   * with `assertNoOpenShipIssue` still blocking actions on a finished order.
   *
   * `bosta.service.ts` now closes these as the status arrives; this catches the
   * orders that were already stuck when that shipped.
   *
   * Only touches 'open'/'awaiting' — 'reshipped' and 'closed' are human
   * decisions. Idempotent: a second run finds nothing left to close.
   * `dryRun` defaults to true, matching every other backfill in this file.
   */
  async backfillResolvedShipIssues(refs: string[] | undefined, dryRun: boolean): Promise<{
    scanned: number;
    updated: number;
    dryRun: boolean;
    rows: Array<{ ref: string; client: string; bostaStatus: string; action: string }>;
  }> {
    const query: Record<string, unknown> = {
      type: 'مبيعات',
      cancelled: { $ne: true },
      shipIssueState: { $in: SHIP_ISSUE_ACTIVE_STATES },
    };
    if (refs?.length) query.ref = { $in: refs.map((r) => String(r).replace(/^#+/, '').trim()) };

    const candidates = await this.transactionModel.find(query).exec();
    const rows: Array<{ ref: string; client: string; bostaStatus: string; action: string }> = [];
    const RESOLVING = ['DELIVERED'];
    let updated = 0;

    for (const tx of candidates) {
      const ref = tx.ref || String(tx._id);
      const bostaStatus = (tx as any).bostaStatus || '';
      const client = tx.client || '';
      const delivered = !!(tx as any).deliveredAt || bostaStatus === 'DELIVERED';

      // Not resolved: the courier still reports a problem and nobody has acted.
      // These are genuinely open and must stay on the card.
      if (!delivered && !RESOLVING.includes(bostaStatus)) {
        rows.push({ ref, client, bostaStatus, action: 'مشكلة قائمة فعلاً — تُترك مفتوحة' });
        continue;
      }

      rows.push({
        ref, client, bostaStatus,
        action: delivered ? 'تم تسليمه — ستُغلق المعالجة' : `عاد للطريق (${bostaStatus}) — ستُغلق المعالجة`,
      });
      if (!dryRun) {
        const trigger = (tx as any).shipIssueTrigger || 'RETURNED';
        // A failed attempt that ended in delivery is a successful order, not a failed delivery.
        const wasAttempt = (tx as any).shipIssueState === 'attempt';
        await this.transactionModel.updateOne(
          { _id: tx._id },
          wasAttempt ? { $set: { shipIssueState: 'closed' } } : {
            $set: {
              shipIssueState: 'closed',
              // The trail is kept on purpose — see the same block in
              // bosta.service.ts. `shipIssueTrigger`/`shipIssueOpenedAt` are
              // left as written so the failed attempt stays visible.
              failedDelivery: {
                outcome: delivered ? 'delivered-after-issue' : 'back-in-transit',
                goodsBack: false,
                returnShipCost: 0,
                refundAmount: 0,
                shipRetained: 0,
                note: delivered
                  ? `أبلغت شركة الشحن عن مشكلة (${trigger}) ثم سلّمت الطلب — أُغلقت المعالجة بأثر رجعي`
                  : `أبلغت شركة الشحن عن مشكلة (${trigger}) ثم عادت الشحنة للطريق (${bostaStatus}) — أُغلقت المعالجة بأثر رجعي`,
                closedAt: new Date().toISOString(),
                closedBy: 'system:backfill',
              },
            },
          },
        ).exec();
        await this.followUpsService?.closeShippingIssueFollowUp?.(
          String(tx._id), delivered ? 'تم تسليم الطلب للعميل' : `استؤنفت حركة الشحنة: ${bostaStatus}`, 'system:backfill',
        );
        updated++;
      }
    }

    if (updated > 0) this.emit('tx:updated', { _id: '' });
    this.logger.log(`backfillResolvedShipIssues — scanned=${candidates.length} updated=${updated} dryRun=${dryRun}`);
    return { scanned: candidates.length, updated, dryRun, rows };
  }

  async requestCancel(
    id: string,
    reason: string,
    requestedBy: string,
    requestedById?: string,
    requestedByUsername?: string,
    reasonCode?: string,
    reasonNote?: string,
  ): Promise<TransactionDocument> {
    const tx = await this.transactionModel.findById(id).exec();
    if (!tx) throw new NotFoundException('المعاملة غير موجودة');
    if (tx.cancelled) throw new BadRequestException('المعاملة ملغية بالفعل');
    if (tx.archived) throw new BadRequestException('المعاملة مجمدة');
    this.assertNotSupplierReturnEntry(tx, 'cancel');
    if (tx.payStatus !== 'معلق') {
      throw new BadRequestException(
        'طلب الإلغاء مسموح فقط للمعاملات المعلقة — المعاملة المكتملة لا يمكن إلغاؤها',
      );
    }
    if (tx.cancelRequest && tx.cancelRequest.status === 'معلق') {
      throw new BadRequestException('يوجد طلب إلغاء معلق بالفعل لهذه المعاملة');
    }
    this.assertNotExchangePendingCollect(tx);
    // Validated here, at submission, rather than at approval: a request that carries an invalid
    // or note-less reason must be rejected while the requester is still on screen to fix it.
    const resolved = this.resolveCancelReason(
      { code: reasonCode, note: reasonNote, text: reason },
      'transaction',
    );
    const updated = await this.transactionModel
      .findByIdAndUpdate(
        id,
        {
          cancelRequest: {
            requestedBy,
            requestedById: requestedById || '',
            requestedByUsername: requestedByUsername || '',
            reason: resolved.summary,
            cancelReasonCode: resolved.code,
            cancelReasonNote: resolved.note,
            requestedAt: new Date().toISOString(),
            status: 'معلق',
          },
        },
        { new: true },
      )
      .exec();
    await notifyApproval(this.notifications, 'approval:cancel:' + id + ':' + updated!.cancelRequest?.requestedAt + ':pending', updated!.ref, 'tx:' + id, { actorName: requestedBy, actionKey: 'cancel', status: 'pending' });
    return updated!;
  }

  async approveCancel(
    id: string,
    reviewedBy: string,
    vaultAccount?: string,
  ): Promise<TransactionDocument> {
    const tx = await this.transactionModel.findById(id).exec();
    if (!tx) throw new NotFoundException('المعاملة غير موجودة');
    if (!tx.cancelRequest || tx.cancelRequest.status !== 'معلق') {
      throw new BadRequestException('لا يوجد طلب إلغاء معلق لهذه المعاملة');
    }
    if (tx.cancelled) throw new BadRequestException('المعاملة ملغية بالفعل');
    this.assertNotSupplierReturnEntry(tx, 'cancel');
    // Override deposit method with admin-selected vault account (refund/deduction account)
    const chosenVault = (vaultAccount || '').trim();
    if (chosenVault) {
      tx.depMethod = chosenVault;
      await tx.save();
    }
    // Capture requester info before mutating cancelRequest
    const requester = tx.cancelRequest as unknown as {
      requestedBy?: string;
      requestedById?: string;
      requestedByUsername?: string;
      reason?: string;
      cancelReasonCode?: string;
      cancelReasonNote?: string;
    };
    const reqId = requester.requestedById || '';
    const reqUsername = requester.requestedByUsername || '';
    const reqName = requester.requestedBy || '';
    // Mark cancel request as approved
    await this.transactionModel
      .findByIdAndUpdate(id, {
        'cancelRequest.status': 'معتمد',
        'cancelRequest.reviewedBy': reviewedBy,
        'cancelRequest.reviewedAt': new Date().toISOString(),
      })
      .exec();
    // Perform actual cancellation + vault debit
    const reason = requester.reason || 'موافقة المدير';
    const requestedBy = reqName || reviewedBy;
    // The requester's reason is the cancellation's reason — the approver decides whether it
    // happens, not why. Carrying the code through is what keeps request→approve cancellations
    // countable alongside direct ones instead of all landing in «غير محدد».
    const result = await this.performCancellation(tx, reason, requestedBy, {
      code: requester.cancelReasonCode || '',
      note: requester.cancelReasonNote || '',
      stage: 'transaction',
    });
    // Notify requester (if known)
    if (reqId || reqUsername) {
      try {
        await this.mentionsService.create({
          targetUserId: reqId || '',
          targetUsername: (reqUsername || '').toLowerCase(),
          targetName: reqName,
          fromUserId: 'system',
          fromName: reviewedBy || 'مدير',
          txId: String(tx._id),
          txRef: tx.ref || '',
          commentId: 0,
          commentText: `تمت الموافقة على طلب إلغاء معاملة #${tx.ref || tx._id}${chosenVault ? (tx.type === 'مشتريات' ? ` — تم الرد إلى خزنة ${chosenVault}` : ` — تم الخصم من خزنة ${chosenVault}`) : ''}`,
        });
        this.emit('mentions:changed', { targetUserId: reqId, targetUsername: reqUsername });
      } catch { /* swallow */ }
    }
    await notifyApproval(this.notifications, 'approval:cancel:' + id + ':' + tx.cancelRequest?.requestedAt + ':approved', tx.ref, 'tx:' + id, { actorName: reqName, actionKey: 'cancel', status: 'approved' });
    return result;
  }

  async rejectCancel(
    id: string,
    reviewedBy: string,
    rejectedReason?: string,
  ): Promise<TransactionDocument> {
    const tx = await this.transactionModel.findById(id).exec();
    if (!tx) throw new NotFoundException('المعاملة غير موجودة');
    if (!tx.cancelRequest || tx.cancelRequest.status !== 'معلق') {
      throw new BadRequestException('لا يوجد طلب إلغاء معلق لهذه المعاملة');
    }
    const requester = tx.cancelRequest as unknown as {
      requestedBy?: string;
      requestedById?: string;
      requestedByUsername?: string;
    };
    const reqId = requester.requestedById || '';
    const reqUsername = requester.requestedByUsername || '';
    const reqName = requester.requestedBy || '';
    // Mark as rejected — preserve the record for history, transaction stays unchanged
    const updated = await this.transactionModel
      .findByIdAndUpdate(
        id,
        {
          'cancelRequest.status': 'مرفوض',
          'cancelRequest.reviewedBy': reviewedBy || 'مدير',
          'cancelRequest.reviewedAt': new Date().toISOString(),
          ...(rejectedReason ? { 'cancelRequest.rejectedReason': rejectedReason } : {}),
        },
        { new: true },
      )
      .exec();
    // Notify requester
    if (reqId || reqUsername) {
      try {
        await this.mentionsService.create({
          targetUserId: reqId || '',
          targetUsername: (reqUsername || '').toLowerCase(),
          targetName: reqName,
          fromUserId: 'system',
          fromName: reviewedBy || 'مدير',
          txId: String(tx._id),
          txRef: tx.ref || '',
          commentId: 0,
          commentText: `تم رفض طلب إلغاء معاملة #${tx.ref || tx._id}${rejectedReason ? ` — السبب: ${rejectedReason}` : ''}`,
        });
        this.emit('mentions:changed', { targetUserId: reqId, targetUsername: reqUsername });
      } catch { /* swallow */ }
    }
    await notifyApproval(this.notifications, 'approval:cancel:' + id + ':' + tx.cancelRequest?.requestedAt + ':rejected', tx.ref, 'tx:' + id, { actorName: reqName, actionKey: 'cancel', status: 'rejected' });
    return updated!;
  }

  /**
   * إغلاق تنبيه تعارض العنوان بعد الشحن.
   *
   * ⚠ لا يُعدّل shippingAddress إطلاقاً. العنوان المخزَّن هو العنوان الذي شُحنت عليه
   *   الشحنة فعلاً، وهو الحقيقة التي تصف أين ذهبت. الإغلاق يسجّل فقط أن إنساناً تعامل
   *   مع الأمر — النظام لا يستطيع معرفة ذلك بنفسه لأن Bosta لا تعرض تعديلاً للعنوان.
   *
   * تعارض جديد بعد الإغلاق يعيد فتح الحالة (handleOrderUpdate يكتب resolved:false)،
   * لأن تغييراً ثانياً للعنوان واقعة مستقلة تستحق قراراً مستقلاً.
   */
  /**
   * إغلاق أي من تنبيهات تعارض شوبيفاي على الحركة.
   *
   * ⚠ الإغلاق إقرار بشري فقط — لا يُلغي حركة ولا يعدّل عنواناً ولا يحرّك خزنة. النظام لا
   *   يستطيع معرفة أن الموظف اتصل ببوسطا أو ألغى الحركة يدوياً، ولا يجوز أن يستنتج ذلك.
   */
  async resolveShopifyConflict(id: string, kind: string, by: string) {
    const FIELDS: Record<string, string> = {
      address: 'addressChangeConflict',
      cancel: 'shopifyCancelConflict',
      fulfillment: 'externalFulfillment',
    };
    const field = FIELDS[kind];
    if (!field) throw new BadRequestException('نوع التنبيه غير معروف');

    const tx: any = await this.transactionModel.findById(id);
    if (!tx) throw new NotFoundException('المعاملة غير موجودة');
    if (!tx[field]) throw new BadRequestException('لا يوجد تنبيه من هذا النوع على المعاملة');

    tx[field] = {
      ...tx[field],
      resolved: true,
      resolvedBy: by,
      resolvedAt: new Date().toISOString(),
    };
    tx.markModified(field);
    await tx.save();
    return { success: true, transaction: tx.toObject() };
  }

  async resolveAddressConflict(id: string, by: string) {
    const tx: any = await this.transactionModel.findById(id);
    if (!tx) throw new NotFoundException('المعاملة غير موجودة');
    if (!tx.addressChangeConflict) {
      throw new BadRequestException('لا يوجد تعارض عنوان على هذه المعاملة');
    }
    tx.addressChangeConflict = {
      ...tx.addressChangeConflict,
      resolved: true,
      resolvedBy: by,
      resolvedAt: new Date().toISOString(),
    };
    tx.markModified('addressChangeConflict');
    await tx.save();
    return { success: true, transaction: tx.toObject() };
  }

  /** Close an order belonging to a single bank payout. The payout owns the only vault entry. */
  async finalizeCarrierPayoutOrder(id: string, payoutId: string, date: string, by: string): Promise<void> {
    const tx: any = await this.transactionModel.findById(id).lean().exec();
    if (!tx) throw new NotFoundException('طلب دفعة بوسطة غير موجود');
    const cs = tx.carrierSettlement;
    if (cs?.payoutId !== payoutId) throw new BadRequestException('الطلب لا ينتمي لدفعة التحويل');
    if (cs.finalizedPayoutId === payoutId) return;
    if (tx.cancelled || Number(tx.remaining || 0) !== Number(cs.remaining || 0)) {
      throw new BadRequestException('تغيّرت حالة الطلب أثناء تجهيز دفعة بوسطة');
    }
    const round = (n: number) => Math.round(n * 100) / 100;
    const cod = Number(cs.carrierCod) || 0;
    const now = new Date().toISOString();
    const snapshotBefore = Object.fromEntries([
      'deposit', 'remaining', 'payStatus', 'collectMethod', 'collectNote', 'collectedAt',
      'actualShipCost', 'shipLoss', 'shipSaving', 'codCollectionStatus', 'codCollectedBy',
      'codCollectedAt', 'codCollectionMethod',
    ].map(k => [k, tx[k] ?? (['deposit', 'remaining', 'actualShipCost', 'shipLoss', 'shipSaving'].includes(k) ? 0 : '')]));
    const paymentId = `carrier_${payoutId}_${id}`;
    const cashoutAt = bostaCashoutDueAt({ wallet: { cashout: { next_cashout_date: date } } });
    const next = {
      actualShipCost: Number(cs.fees?.priceAfterVat) || 0,
      shipLoss: round((Number(tx.shipLoss) || 0) + (Number(cs.shipLossAdd) || 0)),
      shipSaving: round((Number(tx.shipSaving) || 0) + (Number(cs.shipSavingAdd) || 0)),
      ...(cod > 0 ? {
        deposit: round((Number(tx.deposit) || 0) + cod), remaining: 0, payStatus: 'مكتمل',
        collectMethod: cs.vaultMethod, collectNote: `ضمن دفعة بوسطة ${payoutId}`, collectedAt: date,
        codCollectionStatus: 'Collected', codCollectedBy: by, codCollectedAt: now, codCollectionMethod: cs.vaultMethod,
      } : {}),
      carrierSettlement: { ...cs, status: 'settled', phase: 'bank', finalizedPayoutId: payoutId,
        scheduledCashoutDueAt: cs.cashoutDueAt, cashoutDueAt: cashoutAt,
        settledAt: now, settledBy: by, bookDate: date, snapshotBefore,
        collectPaymentId: cod > 0 ? paymentId : '', collectVaultEntryId: '', shortfallVaultEntryId: '' },
    };
    const result = await this.transactionModel.updateOne(
      { _id: id, 'carrierSettlement.payoutId': payoutId, 'carrierSettlement.finalizedPayoutId': { $ne: payoutId },
        cancelled: { $ne: true }, remaining: tx.remaining },
      { $set: next, $push: {
        ...(cod > 0 ? { payments: { id: paymentId, amount: cod, collectedAmount: cod, method: cs.vaultMethod,
          note: `تحصيل ضمن دفعة بوسطة ${payoutId}`, date: cashoutAt, by,
          remaining: tx.remaining, vaultDelta: 0, carrierPayoutId: payoutId, snapshotBefore } } : {}),
        codCollectionHistory: { action: 'carrier-settled', by, at: now, amount: cod, method: cs.vaultMethod,
          note: `دفعة مجمعة ${payoutId} — مستحقات بوسطة ${next.actualShipCost} ج` },
      }, $inc: { __v: 1 } },
    ).exec();
    if (!result.modifiedCount) throw new BadRequestException('تغيّر الطلب أثناء تسوية دفعة بوسطة');
    this.emit('tx:updated', { _id: id });
  }

  async collect(
    id: string,
    dto: CollectTransactionDto,
    by = 'مستخدم',
    callerRole = '',
    callerPerms: string[] = [],
    /**
     * Internal callers only — deliberately NOT a DTO field, so no HTTP request can switch it on.
     * `carrierActual`: the carrier's real charge (dto.actualShipCost) is deducted EXACTLY, so a
     * carrier that took less than the tariff credits the difference to the vault (shipSaving).
     * Without it the full billed tariff is deducted, which is what manual collection has always
     * done and keeps doing.
     */
    opts: { carrierActual?: boolean } = {},
  ): Promise<TransactionDocument> {
    const tx = await this.transactionModel.findById(id).exec();
    if (!tx) {
      throw new NotFoundException('المعاملة غير موجودة');
    }
    if (tx.cancelled) {
      throw new BadRequestException('لا يمكن تحصيل معاملة ملغية');
    }
    // A Bosta settlement in progress or awaiting review owns this order's collection. Collecting it
    if (tx.afterSales?.caseId) throw new BadRequestException('سجل التحصيل من ملف الاسترجاع والاستبدال المرتبط');
    if ((tx as any).afterSalesBundle?.caseId) throw new BadRequestException(`يُحصَّل متبقي هذا الطلب مع شحنة الاستبدال ${(tx as any).afterSalesBundle.caseRef || ''} في تسوية بوسطة`);
    // here as well is how the same cash would be booked twice.
    if ((tx as any).carrierSettlement?.payoutId || (!opts.carrierActual && ['processing', 'review', 'pending'].includes((tx as any).carrierSettlement?.status || ''))) {
      throw new BadRequestException('هذا الطلب قيد تسوية بوسطة — راجع التسوية من الخزنة ← تسويات بوسطة');
    }
    if (tx.payStatus === 'مكتمل') {
      throw new BadRequestException('المعاملة محصلة بالفعل');
    }
    this.assertNoOpenShipIssue(tx, 'التحصيل');
    const totalRemaining = tx.remaining || 0;
    const isPurchase = tx.type === 'مشتريات';

    // Paying a SUPPLIER moves cash out of a vault. This route had no authorization check of any
    // kind — any authenticated user could settle any purchase invoice. It cannot be a route-level
    // @RequirePerms because the same endpoint collects from CUSTOMERS (money coming in), which is
    // a different operation with a different audience; only the transaction type tells them apart.
    if (isPurchase && callerRole !== 'admin' && !callerPerms.includes('suppliers-pay')) {
      throw new ForbiddenException('ليست لديك صلاحية سداد مبالغ للموردين');
    }

    // Partial payment support for purchases
    let payAmount: number;
    // Amounts are money: rounded to the piastre. A bulk split left float dust (1234.5599999) that
    // kept an invoice «معلق» over 1e-10 forever, or posted a 1e-13 "payment" to a third invoice.
    const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
    if (isPurchase && dto.collectAmount !== undefined && dto.collectAmount > 0) {
      const asked = r2(dto.collectAmount);
      if (asked > r2(totalRemaining) + 0.005) {
        throw new BadRequestException(
          `المبلغ المدخل (${asked} ج) أكبر من المتبقي (${r2(totalRemaining)} ج)`
        );
      }
      payAmount = Math.min(asked, r2(totalRemaining));
      if (!(payAmount > 0)) throw new BadRequestException('المبلغ المدخل غير صحيح');
    } else {
      payAmount = isPurchase ? r2(totalRemaining) : totalRemaining;
    }

    // A retried part of the same bulk payment must not pay this invoice twice.
    if (isPurchase && dto.batchId) {
      const dup = ((tx.payments || []) as any[]).some((p) => !p?.reversed && p?.batchId && p.batchId === String(dto.batchId).slice(0, 64));
      if (dup) throw new ConflictException('تم تسجيل هذه الدفعة على الفاتورة من قبل — لن تُسجَّل مرة ثانية');
    }

    const newRemainingRaw = Math.max(0, totalRemaining - payAmount);
    const newRemaining = isPurchase ? (newRemainingRaw < 0.005 ? 0 : r2(newRemainingRaw)) : newRemainingRaw;
    const isFullyPaid = newRemaining === 0;

    // ===== التحقق الحاسم: الرصيد كافٍ؟ (للمشتريات فقط) =====
    if (isPurchase && payAmount > 0) {
      await this.vaultService.assertSufficientBalance(dto.collectMethod, payAmount);
    }

    // ===== التحقق من OTP لسداد المورد (للمشتريات فقط — يُتجاوز للمدير) =====
    // The code is a BUDGET, not a pass: each payment spends from the amount the manager approved,
    // for that supplier only, and a spent code cannot pay again. It used to be checked against an
    // amount the browser sent, never consumed — one code approved for 100 paid any sum, forever.
    let releaseOtp: (() => Promise<void>) | null = null;
    if (isPurchase && callerRole !== 'admin') {
      // The code names the supplier as the profile shows it; an invoice may still carry the name
      // it was entered under (before a rename) — both are this supplier.
      const names = [tx.client || ''];
      if (tx.supplierId) {
        try {
          const rec = (await this.suppliersService.findAll()).find((sp) => String(sp._id) === String(tx.supplierId));
          if (rec?.name) names.push(rec.name);
        } catch { /* name on the invoice still applies */ }
      }
      releaseOtp = await this.discountOtpService.claimSupplierPayOtp(dto.otpId || '', names, payAmount);
    }

    // لقطة الحالة قبل التحصيل — تُحفظ في سجل الدفعة لاستخدامها في التراجع (UNDO)
    const snapshotBefore = {
      deposit: Number(tx.deposit) || 0,
      remaining: Number(tx.remaining) || 0,
      payStatus: tx.payStatus || 'معلق',
      collectMethod: tx.collectMethod || '',
      collectNote: tx.collectNote || '',
      collectedAt: tx.collectedAt || '',
      actualShipCost: Number(tx.actualShipCost) || 0,
      shipLoss: Number(tx.shipLoss) || 0,
      shipSaving: Number((tx as any).shipSaving) || 0,
      codCollectionStatus: tx.codCollectionStatus || '',
    };

    // حساب الشحن للمبيعات
    // + «رسوم فتح الشحنة» (Dec 13, 2026): the carrier keeps it, like the shipping tariff.
    const billedShip = !isPurchase ? (Number(tx.shipCost) || 0) + Math.max(0, Number((tx as any).openPackageFee) || 0) : 0;
    let shipExtra = 0; // الزيادة في الشحن الفعلي عن المحصل
    let carrierNet: number | null = null; // carrierActual: the exact net, replacing the formula below
    if (!isPurchase && opts.carrierActual) {
      const r2 = (n: number) => Math.round(n * 100) / 100;
      const actual = r2(Number(dto.actualShipCost) || 0);
      shipExtra = r2(Math.max(0, actual - billedShip));
      const saving = billedShip > 0 ? r2(Math.max(0, billedShip - actual)) : 0;
      tx.actualShipCost = actual;
      tx.shipLoss = r2((Number(tx.shipLoss) || 0) + shipExtra);
      (tx as any).shipSaving = r2((Number((tx as any).shipSaving) || 0) + saving);
      carrierNet = r2(Math.max(0, payAmount - actual));
    } else if (!isPurchase && dto.actualShipCost !== undefined && dto.actualShipCost > 0) {
      const actualShipCost = Number(dto.actualShipCost);
      shipExtra = Math.max(0, actualShipCost - billedShip);
      tx.actualShipCost = actualShipCost;
      tx.shipLoss = (Number(tx.shipLoss) || 0) + shipExtra;
    }

    // الشحن يُخصم من التحصيل الأول فقط - تحقق من التحصيلات السابقة
    const alreadyDeductedShip = !isPurchase ? (tx.payments || []).reduce((sum, p: any) => sum + Math.min(billedShip, Math.max(0, ((p.collectedAmount || p.amount) - (p.amount || 0)))), 0) : 0;
    const remainingShipToDeduct = Math.max(0, billedShip - alreadyDeductedShip);

    // الخزنة = المتبقي - الشحن المحصل (الجزء المتبقي فقط) - زيادة الشحن
    // الشحن المحصل لا يدخل الخزنة (شركة الشحن تأخذه)
    // الزيادة = خسارة إضافية على الشركة
    const netVaultAmount = isPurchase
      ? payAmount
      : carrierNet !== null ? carrierNet : Math.max(0, payAmount - remainingShipToDeduct - shipExtra);

    tx.remaining = newRemaining;
    tx.payStatus = isFullyPaid ? 'مكتمل' : 'معلق';
    // المدفوع = الرقم الحقيقي الي دخل الخزنة
    tx.deposit = (tx.deposit || 0) + (isPurchase ? payAmount : netVaultAmount);
    tx.collectMethod = dto.collectMethod;
    tx.collectNote = dto.collectNote || '';
    // COD orders collected via the generic collect flow (not the Bosta-specific
    // confirm-collection endpoint) should still be reflected as Collected —
    // never regress an already-finalized Collected/FailedCollection status.
    // The who/when must be stamped here too: confirmCodCollection writes all three fields,
    // so setting only the status here left codCollectedBy/At empty and made the collection
    // step vanish from the order-handling log, which gates its row on codCollectedBy.
    if (!isPurchase && isFullyPaid && tx.codCollectionStatus === 'CODWaitingCollection') {
      tx.codCollectionStatus = 'Collected';
      tx.codCollectedBy = by || tx.employee || '';
      tx.codCollectedAt = new Date().toISOString();
      tx.codCollectionMethod = dto.collectMethod;
    }
    if (isFullyPaid) {
      tx.collectedAt = new Date().toISOString().split('T')[0];
    }

    // سجل السدادات
    if (!tx.payments) tx.payments = [];
    const vaultDelta = isPurchase ? -payAmount : netVaultAmount;
    const paymentDate = (dto.collectDate && /^\d{4}-\d{2}-\d{2}/.test(dto.collectDate))
      ? new Date(dto.collectDate).toISOString()
      : new Date().toISOString();
    const paymentId = this.genPaymentId();
    tx.payments.push({
      id: paymentId,
      amount: isPurchase ? payAmount : netVaultAmount,
      method: dto.collectMethod,
      note: dto.collectNote || (shipExtra > 0 ? `زيادة شحن: ${shipExtra} ج` : ''),
      date: paymentDate,
      by: by || tx.employee || '',
      remaining: totalRemaining,
      collectedAmount: payAmount,
      // لقطة لاستخدام التراجع (UNDO) — ترجع كل شيء كما كان قبل التحصيل
      vaultDelta,
      shipExtra,
      snapshotBefore,
      ...(isPurchase && dto.batchId ? { batchId: String(dto.batchId).slice(0, 64) } : {}),
    } as any);

    // Purchases save only if nobody changed the invoice since it was read (two tabs, or a retry
    // after a timeout, both read remaining 1000 and both paid it). `increment()` puts the version
    // in the update filter, so the second write fails instead of silently paying twice.
    if (isPurchase && typeof (tx as any).increment === 'function') tx.increment();
    let saved: TransactionDocument;
    try {
      saved = await tx.save();
    } catch (err) {
      if (releaseOtp) await releaseOtp();
      if ((err as any)?.name === 'VersionError') {
        throw new ConflictException('تم تعديل الفاتورة من جلسة أخرى — أعد التحميل وتحقق من المتبقي قبل السداد');
      }
      throw err;
    }
    if (payAmount > 0) {
      const vaultAmount = isPurchase ? -payAmount : netVaultAmount;
      await this.vaultService.addSystemEntry(
        vaultAmount,
        dto.collectMethod,
        isPurchase
          ? `سداد مشتريات #${tx.ref || tx._id} — ${tx.client || ''}${!isFullyPaid ? ` (جزئي — متبقي: ${newRemaining} ج)` : ' (مكتمل)'}`
          : carrierNet !== null
            ? `تسوية بوسطة #${tx.ref || tx._id} — حصّلت ${payAmount} ج، مستحقاتها ${tx.actualShipCost} ج، الصافي ${netVaultAmount} ج`
            : `تحصيل #${tx.ref || tx._id} — صافي: ${netVaultAmount} ج${billedShip > 0 ? ` (شحن: ${billedShip} ج${shipExtra > 0 ? ` + زيادة: ${shipExtra} ج` : ''})` : ''}`,
        paymentDate.split('T')[0],
        isPurchase ? 'مشتريات' : 'تحصيل',
        tx.ref || String(tx._id),
        isPurchase ? { supplier: tx.client || '' } : { customer: tx.client || '' },
        tx.employee || '',
        { txId: String(saved._id), isPurchase, payAmount, isPartial: !isFullyPaid, newRemaining, client: tx.client || '' },
      );
      if (isPurchase) {
        const supplierId = await this.resolveSupplierIdForLedger(
          saved.supplierId,
          saved.client || '',
        );
        if (supplierId) {
          await this.supplierLedgerService.postPayment({
            supplierId,
            supplierName: saved.client || '',
            transactionId: String(saved._id),
            transactionRef: saved.ref || String(saved._id),
            date: paymentDate.split('T')[0],
            amount: payAmount,
            employee: by || saved.employee || '',
            paymentId,
          });
        }
      }
    }
    this.emit('tx:updated', { tx: saved, action: 'collect' });
    if (isPurchase && isFullyPaid) {
      // purchase fully paid — inventory was already committed at creation, just notify
      this.emit('inventory:changed', {
        reason: 'tx:collect:completed',
        txId: String(saved._id),
        txType: saved.type,
        items: (saved.items || []).map((it) => ({ name: it.name, qty: it.qty })),
      });
    }
    return saved;
  }

  async reverseCollect(
    id: string,
    _reversedBy: string,
  ): Promise<{ tx: TransactionDocument; reversedAmount: number; vaultMethod: string }> {
    const tx = await this.transactionModel.findById(id).exec();
    if (!tx) throw new NotFoundException('المعاملة غير موجودة');
    if (tx.cancelled) throw new BadRequestException('لا يمكن التراجع على معاملة ملغية');

    const payments = tx.payments || [];
    if (!payments.length) throw new BadRequestException('لا يوجد تحصيل مسجل لهذه المعاملة');

    // آخر عملية تحصيل
    const lastPayment: any = payments[payments.length - 1];
    if (lastPayment?.carrierPayoutId) throw new BadRequestException('هذا التحصيل ضمن دفعة بوسطة — التراجع يكون عن الدفعة كاملة');
    // An already-undone payment stays in the list (marked reversed); undoing it again here
    // restored its snapshot a second time and deleted another payment's vault + ledger rows.
    if (lastPayment?.reversed) throw new BadRequestException('آخر دفعة سبق التراجع عنها — استخدم التراجع عن دفعة محددة من سجل المدفوعات');
    const isPurchase = tx.type === 'مشتريات';
    const txRef = tx.ref || String(tx._id);

    // المبلغ الذي دخل/خرج من الخزنة فعلياً عند التحصيل
    const reversedAmount = Number(lastPayment.amount) || 0;
    const vaultMethod = String(lastPayment.method || tx.collectMethod || 'كاش');

    // اللقطة المحفوظة وقت التحصيل — مصدر الحقيقة للتراجع
    // (للسجلات القديمة قبل إضافة اللقطة، نُعيد الحساب من البيانات المتاحة)
    const snap = lastPayment.snapshotBefore as undefined | {
      deposit: number;
      remaining: number;
      payStatus: string;
      collectMethod: string;
      collectNote: string;
      collectedAt: string;
      actualShipCost: number;
      shipLoss: number;
      shipSaving?: number;
      codCollectionStatus?: string;
    };

    // عكس المبيعات = إرجاع المال للخزنة (لا خصم) — لا حاجة للتحقق من الرصيد
    // عكس المشتريات = خصم ما أُعيد للخزنة — نتحقق من الرصيد
    if (isPurchase && reversedAmount > 0) {
      await this.vaultService.assertSufficientBalance(vaultMethod, reversedAmount);
    }

    // ===== UNDO كامل: إعادة كل الحقول كما كانت قبل التحصيل =====
    if (snap) {
      tx.deposit = snap.deposit;
      tx.remaining = snap.remaining;
      tx.payStatus = snap.payStatus;
      tx.collectMethod = snap.collectMethod;
      tx.collectNote = snap.collectNote;
      tx.actualShipCost = snap.actualShipCost;
      tx.shipLoss = snap.shipLoss;
      // Snapshots taken before these two fields existed lack them — leave the current values.
      if (snap.shipSaving !== undefined) (tx as any).shipSaving = snap.shipSaving;
      if (snap.codCollectionStatus !== undefined) tx.codCollectionStatus = snap.codCollectionStatus;
      if (snap.collectedAt) {
        tx.collectedAt = snap.collectedAt;
      } else {
        tx.set('collectedAt', undefined);
      }
    } else {
      // مسار توافقي للسجلات القديمة (قبل إضافة snapshotBefore)
      const remainingBefore = typeof lastPayment.remaining === 'number'
        ? lastPayment.remaining
        : (tx.remaining || 0) + reversedAmount;
      tx.remaining = remainingBefore;
      tx.payStatus = remainingBefore > 0 ? 'معلق' : 'مكتمل';
      // إنقاص ما أُضيف فعلياً للـ deposit وقت التحصيل = reversedAmount
      tx.deposit = Math.max(0, (Number(tx.deposit) || 0) - reversedAmount);
      if (tx.payStatus === 'معلق') {
        tx.set('collectedAt', undefined);
      }
    }

    // حذف آخر دفعة — UNDO صامت بلا أي سجل (كأن التحصيل لم يحدث)
    tx.payments = payments.slice(0, -1);

    const saved = await tx.save();

    // حذف آخر سجل تحصيل من الخزنة (بدون إضافة سجل عكسي)
    await this.vaultService.deleteLastEntryByRef(txRef);

    // نفس المنطق في الخزنة يجب أن ينعكس في دفتر المورد، وإلا بقيت الدفعة مخصومة من المديونية.
    await this.reverseSupplierPaymentLedgerEntry(
      saved,
      _reversedBy || saved.employee || '',
      `تراجع عن تحصيل #${txRef}`,
      { paymentId: lastPayment?.id, amount: reversedAmount },
    );

    this.emit('tx:updated', { tx: saved, action: 'reverse-collect' });
    this.emit('vault:changed', { reason: 'tx:reverse-collect', txId: String(saved._id) });
    return { tx: saved, reversedAmount, vaultMethod };
  }

  /**
   * Undoes an automatic Bosta settlement completely: the shipping-outflow entry, the collection,
   * and the shipLoss / shipSaving / actualShipCost it wrote. Lives here, not in the settlement
   * service, because performCancellation must call it — and that direction would be a cycle.
   *
   * ⚠ Order is load-bearing: the outflow entry goes first (by id), then reverseCollect(), which
   *   deletes the newest تحصيل row for this ref. The collection must still be the LAST payment,
   *   or reverseCollect would undo somebody else's.
   */
  async reverseCarrierSettlement(id: string, by: string, why: 'undo' | 'cancel' = 'undo'): Promise<TransactionDocument> {
    const tx = await this.transactionModel.findById(id).exec();
    if (!tx) throw new NotFoundException('المعاملة غير موجودة');
    const cs: any = (tx as any).carrierSettlement;
    if (!cs || cs.status !== 'settled') throw new BadRequestException('لا توجد تسوية بوسطة مسجلة لهذا الطلب');
    if (cs.payoutId) throw new BadRequestException('هذا الطلب ضمن تحويل مجمع — تراجع عن دفعة التحويل كاملة من كشف بوسطة');

    if (cs.collectPaymentId) {
      const pays = tx.payments || [];
      const last: any = pays[pays.length - 1];
      if (!last || last.id !== cs.collectPaymentId) {
        throw new BadRequestException('يوجد تحصيل مسجل بعد التسوية — تراجع عنه أولاً');
      }
    }

    if (cs.shortfallVaultEntryId) await this.vaultService.removeSystemEntryById(cs.shortfallVaultEntryId);
    if (cs.collectPaymentId) {
      await this.reverseCollect(id, by);
    } else if (cs.snapshotBefore) {
      // Prepaid path — nothing went through collect(), so the fields are restored from our own snapshot.
      await this.transactionModel.findByIdAndUpdate(id, {
        $set: {
          actualShipCost: cs.snapshotBefore.actualShipCost || 0,
          shipLoss: cs.snapshotBefore.shipLoss || 0,
          shipSaving: cs.snapshotBefore.shipSaving || 0,
        },
      }).exec();
    }

    const now = new Date().toISOString();
    const saved = await this.transactionModel.findByIdAndUpdate(
      id,
      {
        $set: { carrierSettlement: { ...cs, status: 'reversed', reversedBy: by, reversedAt: now, reversedWhy: why }, carrierSettleLock: '' },
        $push: { codCollectionHistory: { action: 'carrier-settle-reversed', by, at: now, amount: -(Number(cs.net) || 0), method: cs.vaultMethod || '', note: why === 'cancel' ? 'إلغاء الطلب' : 'تراجع عن تسوية بوسطة' } },
      },
      { new: true },
    ).exec();
    this.emit('tx:updated', { _id: id });
    this.emit('settlement:changed', { txId: id, status: 'reversed' });
    return saved as TransactionDocument;
  }

  /** Generate a stable id for a payment/deposit entry. */
  private genPaymentId(): string {
    return `pay_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }

  /**
   * Lazily backfill ids on legacy deposits/payments so old records can be targeted by Undo.
   * Returns true if any change was made.
   */
  private backfillPaymentIds(tx: TransactionDocument): boolean {
    let changed = false;
    (tx.deposits || []).forEach((d: any) => {
      if (!d.id) { d.id = this.genPaymentId(); changed = true; }
    });
    (tx.payments || []).forEach((p: any) => {
      if (!p.id) { p.id = this.genPaymentId(); changed = true; }
    });
    if (changed) {
      tx.markModified('deposits');
      tx.markModified('payments');
    }
    return changed;
  }

  /**
   * Undo a specific payment OR deposit by id.
   * - If targeting the most recent non-reversed payment, performs the full snapshot restore (same as reverseCollect).
   * - Otherwise, performs a partial reversal: subtracts amount from deposit, adds to remaining,
   *   marks the entry as reversed (kept for audit), and writes a reverse vault entry.
   * Concurrency: uses Mongoose document version (__v) for optimistic locking.
   */
  async undoSpecificPayment(
    txId: string,
    paymentId: string,
    undoBy: string,
    reason?: string,
    callerRole = '',
    callerPerms: string[] = [],
  ): Promise<{ tx: TransactionDocument; reversedAmount: number; vaultMethod: string; mode: 'full' | 'partial' | 'deposit' }> {
    const tx = await this.transactionModel.findById(txId).exec();
    if (!tx) throw new NotFoundException('المعاملة غير موجودة');
    if (tx.cancelled) throw new BadRequestException('لا يمكن التراجع على معاملة ملغاة');

    // Route-level @RequirePerms('suppliers-reverse') already let the caller in. That perm only
    // covers PURCHASE payments, so a non-purchase reversal still needs the original admin rule —
    // otherwise granting the supplier perm would silently widen into sales collections too.
    if (tx.type !== 'مشتريات' && callerRole !== 'admin') {
      throw new ForbiddenException('التراجع عن تحصيل المبيعات متاح للمدير فقط');
    }
    if (tx.type === 'مشتريات' && callerRole !== 'admin' && !callerPerms.includes('suppliers-reverse')) {
      throw new ForbiddenException('ليست لديك صلاحية التراجع عن دفعات الموردين');
    }

    this.backfillPaymentIds(tx);

    const payments = (tx.payments || []) as any[];
    const deposits = (tx.deposits || []) as any[];

    const paymentIdx = payments.findIndex((p) => p.id === paymentId);
    const depositIdx = paymentIdx === -1 ? deposits.findIndex((d) => d.id === paymentId) : -1;

    if (paymentIdx === -1 && depositIdx === -1) {
      throw new NotFoundException('الدفعة المستهدفة غير موجودة');
    }
    if (paymentIdx !== -1 && payments[paymentIdx]?.carrierPayoutId) {
      throw new BadRequestException('هذا التحصيل ضمن دفعة بوسطة — التراجع يكون عن الدفعة كاملة');
    }

    const isPurchase = tx.type === 'مشتريات';
    const txRef = tx.ref || String(tx._id);
    const expectedVersion = (tx as any).__v;

    // ---------- DEPOSIT UNDO ----------
    if (depositIdx !== -1) {
      const dep = deposits[depositIdx];
      if (dep.reversed) throw new BadRequestException('هذه الدفعة سبق التراجع عنها');
      const amount = Number(dep.amount) || 0;
      const method = String(dep.method || tx.depMethod || 'كاش');

      // Sales deposit: money was added to vault → undoing removes it (need balance check)
      // Purchase deposit: money was deducted from vault → undoing returns it (no check)
      if (!isPurchase && amount > 0) {
        await this.vaultService.assertSufficientBalance(method, amount);
      }

      tx.deposit = Math.max(0, (Number(tx.deposit) || 0) - amount);
      tx.remaining = (Number(tx.remaining) || 0) + amount;
      tx.payStatus = tx.remaining > 0 ? 'معلق' : 'مكتمل';
      dep.reversed = true;
      dep.reversedAt = new Date().toISOString();
      dep.reversedBy = undoBy;
      if (reason) dep.reversalReason = reason;
      tx.markModified('deposits');

      const saved = await this.saveWithVersion(tx, expectedVersion);

      // Reverse vault entry (audit trail). Sales deposit was +amount → record -amount; purchase was -amount → record +amount.
      const reverseAmount = isPurchase ? amount : -amount;
      if (amount > 0) {
        await this.vaultService.addSystemEntry(
          reverseAmount,
          method,
          `تراجع عن عربون — ${tx.type} #${txRef}${reason ? ` — ${reason}` : ''}`,
          new Date().toISOString().split('T')[0],
          'إلغاء',
          txRef,
          isPurchase ? { supplier: tx.client || '' } : { customer: tx.client || '' },
          undoBy,
          { txId: String(saved._id), undoOf: paymentId, kind: 'deposit-undo' },
        );
      }

      // A purchase deposit was booked net of the opening debt (debt = total − deposit). Undoing it
      // makes that amount owed again — the ledger moves with the invoice, or the two disagree.
      if (isPurchase && amount > 0) {
        await this.adjustSupplierLedgerForPayableChange(
          saved,
          amount,
          undoBy,
          `تراجع عن عربون فاتورة مشتريات #${txRef}${reason ? ` — ${reason}` : ''}`,
        );
      }

      this.emit('tx:updated', { tx: saved, action: 'undo-payment' });
      await this.queueDepositMetafields(saved, 'deposit-undo');
      return { tx: saved, reversedAmount: amount, vaultMethod: method, mode: 'deposit' };
    }

    // ---------- PAYMENT UNDO ----------
    const pay = payments[paymentIdx];
    if (pay.reversed) throw new BadRequestException('هذه الدفعة سبق التراجع عنها');

    const amount = Number(pay.amount) || 0;
    const method = String(pay.method || tx.collectMethod || 'كاش');
    const isLastActive =
      paymentIdx === payments.length - 1 ||
      payments.slice(paymentIdx + 1).every((p) => p.reversed);

    // Purchase payment: money was deducted from vault → undoing returns it (no check)
    // Sales collection: money was added to vault → undoing removes it (need balance check)
    if (!isPurchase && amount > 0) {
      await this.vaultService.assertSufficientBalance(method, amount);
    }

    // Purchases always undo by arithmetic. Restoring the snapshot taken before this payment wiped
    // every later change: an earlier undo (300 then 200 undone → remaining 700, truth 1000) and a
    // later «إقفال المتبقي» (the waived amount came back as debt the ledger no longer had).
    if (isLastActive && pay.snapshotBefore && !isPurchase) {
      // Full snapshot restore — most recent live payment
      const snap = pay.snapshotBefore;
      tx.deposit = snap.deposit;
      tx.remaining = snap.remaining;
      tx.payStatus = snap.payStatus;
      tx.collectMethod = snap.collectMethod;
      tx.collectNote = snap.collectNote;
      tx.actualShipCost = snap.actualShipCost;
      tx.shipLoss = snap.shipLoss;
      if (snap.collectedAt) tx.collectedAt = snap.collectedAt;
      else tx.set('collectedAt', undefined);
    } else {
      // Partial reversal — older payment, do not touch later payments
      tx.deposit = Math.max(0, (Number(tx.deposit) || 0) - amount);
      tx.remaining = (Number(tx.remaining) || 0) + amount;
      tx.payStatus = tx.remaining > 0 ? 'معلق' : 'مكتمل';
      if (tx.payStatus === 'معلق') tx.set('collectedAt', undefined);
    }

    pay.reversed = true;
    pay.reversedAt = new Date().toISOString();
    pay.reversedBy = undoBy;
    if (reason) pay.reversalReason = reason;
    tx.markModified('payments');

    const saved = await this.saveWithVersion(tx, expectedVersion);

    // Reverse vault entry (audit trail). Purchase payment was -amount → record +amount; sales was +amount → record -amount.
    const reverseAmount = isPurchase ? amount : -amount;
    if (amount > 0) {
      await this.vaultService.addSystemEntry(
        reverseAmount,
        method,
        `تراجع عن دفعة — ${tx.type} #${txRef}${reason ? ` — ${reason}` : ''}`,
        new Date().toISOString().split('T')[0],
        'إلغاء',
        txRef,
        isPurchase ? { supplier: tx.client || '' } : { customer: tx.client || '' },
        undoBy,
        { txId: String(saved._id), undoOf: paymentId, kind: 'payment-undo' },
      );
    }

    // Mirror the vault reversal in the supplier ledger, or the undone payment stays deducted
    // from the supplier balance forever.
    await this.reverseSupplierPaymentLedgerEntry(
      saved,
      undoBy,
      `تراجع عن دفعة #${txRef}${reason ? ` — ${reason}` : ''}`,
      { paymentId: pay.id, amount },
    );

    this.emit('tx:updated', { tx: saved, action: 'undo-payment' });
    this.emit('vault:changed', { reason: 'tx:undo-payment', txId: String(saved._id) });
    return { tx: saved, reversedAmount: amount, vaultMethod: method, mode: isLastActive && !isPurchase ? 'full' : 'partial' };
  }

  /** Save with optimistic concurrency check on document version. */
  private async saveWithVersion(
    tx: TransactionDocument,
    expectedVersion: number | undefined,
  ): Promise<TransactionDocument> {
    if (expectedVersion !== undefined) {
      const fresh = await this.transactionModel.findById(tx._id).select('__v').lean().exec();
      if (fresh && (fresh as any).__v !== expectedVersion) {
        throw new BadRequestException('تم تعديل المعاملة من جلسة أخرى — أعد التحميل وحاول مرة أخرى');
      }
    }
    return tx.save();
  }


  async addComments(id: string, comments: Array<any>, actorUserId = ''): Promise<TransactionDocument> {
    const before = await this.transactionModel.findById(id).lean();
    const oldIds = new Set((before?.comments || []).map(c => String(c.id)));
    // Update ONLY comments field - without triggering editHistory
    const tx = await this.transactionModel.findByIdAndUpdate(
      id,
      { comments },
      { new: true }
    ).exec();
    if (!tx) {
      throw new NotFoundException('المعاملة غير موجودة');
    }
    for (const c of comments) if (c.id != null && !oldIds.has(String(c.id))) await this.notifications?.enqueue('comment', 'comment:tx:' + id + ':' + c.id, tx.ref, 'tx:' + id, undefined, undefined, { actorUserId, actorName: c.employee, commentId: c.id, commentText: c.text });
    return tx;
  }

  async updateTags(id: string, tags: string[]): Promise<TransactionDocument> {
    const tx = await this.transactionModel.findByIdAndUpdate(
      id,
      { tags },
      { new: true }
    ).exec();
    if (!tx) {
      throw new NotFoundException('المعاملة غير موجودة');
    }
    this.presence.emitEvent('tx:updated', {
      txId: id,
      action: 'tags',
      tx,
    });
    return tx;
  }

  async remove(id: string, archivedBy?: string): Promise<void> {
    if (!isValidObjectId(id)) {
      throw new BadRequestException('معرّف المعاملة غير صالح');
    }
    const tx = await this.transactionModel.findById(id).exec();
    if (!tx) {
      throw new NotFoundException('المعاملة غير موجودة');
    }
    // Freeze is only allowed for cancelled transactions (archiving purposes)
    if (!tx.cancelled) {
      throw new BadRequestException('🔒 تجميد يقتصر على المعاملات الملغاة فقط');
    }
    this.assertNotExchangePendingCollect(tx);
    // Archive the cancelled transaction — does NOT reverse vault entries
    // Freezing is just archiving for organization, not affecting vault
    await this.transactionModel
      .findByIdAndUpdate(id, {
        archived: true,
        archivedAt: new Date().toISOString(),
        archivedBy: archivedBy || '',
      })
      .exec();
  }

  async bulkRemove(ids: string[], archivedBy?: string): Promise<number> {
    if (!ids.length) {
      return 0;
    }
    const docs = await this.transactionModel
      .find({ _id: { $in: ids }, archived: { $ne: true } })
      .exec();

    // Enforce: only cancelled transactions can be frozen
    const nonCancelledTx = docs.find(tx => !tx.cancelled);
    if (nonCancelledTx) {
      throw new BadRequestException('تجميد يقتصر على المعاملات الملغاة فقط');
    }

    for (const tx of docs) {
      this.assertNotExchangePendingCollect(tx);
    }

    // Archive all cancelled transactions — does NOT reverse vault entries
    // Freezing is just archiving for organization, not affecting vault
    const result = await this.transactionModel
      .updateMany(
        { _id: { $in: ids } },
        {
          archived: true,
          archivedAt: new Date().toISOString(),
          archivedBy: archivedBy || '',
        },
      )
      .exec();

    return result.modifiedCount;
  }

  async restore(id: string, restoredBy = ''): Promise<TransactionDocument> {
    if (!isValidObjectId(id)) {
      throw new BadRequestException('معرّف المعاملة غير صالح');
    }
    const tx = await this.transactionModel.findById(id).exec();
    if (!tx) {
      throw new NotFoundException('المعاملة غير موجودة');
    }
    if (!tx.archived) {
      throw new BadRequestException('المعاملة ليست مجمدة');
    }
    // Unarchive first — guaranteed
    const restored = await this.transactionModel
      .findByIdAndUpdate(
        id,
        { archived: false, archivedAt: undefined, archivedBy: undefined },
        { new: true },
      )
      .exec();
    // ⚠ Restore only UN-ARCHIVES: a frozen transaction is a cancelled one and stays cancelled. Its
    // cancellation already put the money back; re-recording the vault here took it out again each
    // freeze → restore cycle (a purchase's deposit left the vault a second time), and the
    // "restore" stock rows described a movement that never happened (stock is derived from
    // non-cancelled transactions). Only a non-cancelled archived row is re-recorded, as before.
    if (!restored!.cancelled) {
      this.recordVaultForTransaction(restored!).catch((err) =>
        console.error(`[restore] vault re-record failed for ${id}:`, err),
      );
      this.recordRestoreInventoryMovement(restored!, restoredBy).catch((err) =>
        this.logger.error(`[restore] inventory movement logging failed for ${id}: ${(err as Error).message}`, (err as Error).stack),
      );
    }
    await this.queueDepositMetafields(restored, 'tx-restored');
    return restored!;
  }

  private async recordRestoreInventoryMovement(restored: TransactionDocument, restoredBy: string): Promise<void> {
    const movementInfo = this.classifyInventoryMovement(restored);
    if (!movementInfo) return;
    const invSnapshot = await this.getInventory();
    const invByCode = new Map(invSnapshot.map((r) => [String(r.code).trim(), r]));
    const movementEntries: RecordMovementEntry[] = [];
    for (const item of restored.items || []) {
      const code = String(item.code || '').trim();
      const invRow = invByCode.get(code);
      if (!invRow) continue;
      const qtyDelta = movementInfo.sign * (Number(item.qty) || 0);
      const currentStock = Number(invRow.warehouseBalances?.[warehouseCode(restored.warehouseCode)] || 0);
      movementEntries.push({
        productId: invRow._id,
        productCode: code,
        productName: item.name || invRow.name,
        type: movementInfo.type,
        qtyDelta,
        qtyBefore: currentStock - qtyDelta,
        qtyAfter: currentStock,
        sourceTransactionId: String(restored._id),
        sourceTransactionRef: restored.ref || String(restored._id),
        sourceType: 'transaction-restore',
        by: restoredBy || 'مستخدم',
      });
    }
    await this.inventoryMovementsService.record(movementEntries);
  }

  async clearAll(): Promise<void> {
    await this.transactionModel.deleteMany({}).exec();
  }

  async assertWarehouseSale(items: any[], location = MAIN_WAREHOUSE, snapshot?: InventoryItem[]) {
    const code = await requireWarehouse(this.transactionModel.db, location);
    return this.assertWarehouseChange(null, { type: 'مبيعات', warehouseCode: code, items }, undefined, snapshot);
  }

  private async assertWarehouseChange(before: any, after: any, session?: ClientSession, snapshot?: InventoryItem[]) {
    const differences = new Map<string, { code: string; location: string; quantity: number }>();
    const receiptLocations = await legacyReceiptLocations(this.transactionModel.db, [before, after].filter(Boolean), session);
    const accumulate = (tx: any, multiplier: number) => {
      if (!tx || tx.cancelled || tx.archived) return;
      const location = receiptLocations.get(String(tx._id)) || warehouseCode(tx.warehouseCode);
      for (const item of tx.items || []) {
        const code = String(item.code || '').trim();
        const delta = this.transactionAddsSupplierPurchases(tx) ? Number(item.qty) : this.transactionAddsReturnToStock(tx) ? this.returnedItemQtyForStock(item) : ['مبيعات', 'مرتجع مشتريات'].includes(tx.type) ? -Number(item.qty) : 0;
        const key = location + ':' + code;
        const current = differences.get(key) || { code, location, quantity: 0 };
        current.quantity += multiplier * delta; differences.set(key, current);
      }
    };
    accumulate(before, -1); accumulate(after, 1);
    if (![...differences.values()].some(change => change.quantity < 0)) return;
    // A caller may reuse the fresh, request-local snapshot also used for its audit log.
    // Never cache this across requests: every sale must validate its own current stock.
    const inventory = snapshot ?? await this.getInventory(session);
    for (const change of differences.values()) {
      if (change.quantity >= 0) continue;
      const product = inventory.find(row => String(row.code).trim() === change.code);
      if (Number(product?.warehouseBalances?.[change.location] || 0) + change.quantity < -0.000001) throw new BadRequestException(`رصيد المخزن لا يكفي للصنف ${product?.name || change.code}؛ راجع المخزن المختار أو حركة النقل`);
    }
  }

  /** Display-only breakdown of the stock balance — see inventory-breakdown.ts. */
  getInventoryBreakdown() {
    return loadInventoryBreakdown(this.transactionModel.db);
  }

  async getInventory(session?: ClientSession): Promise<InventoryItem[]> {
    const products = session ? await this.productsService.findAll(session) : await this.productsService.findAll();
    // Stock does not need receipts, comments, edit history or hydrated documents.
    const query = this.transactionModel.find({ cancelled: { $ne: true }, archived: { $ne: true } })
      .select('type ref notes date warehouseCode items.code items.qty items.condition').lean();
    if (session) query.session(session);
    const transactions = await query.exec();
    const receiptLocations = await legacyReceiptLocations(this.transactionModel.db, transactions, session);
    const transfers = await this.transactionModel.db.collection('warehousetransfers').find({}, { session, projection: { lines: 1, from: 1, to: 1 } }).toArray();
    const transferBalances = new Map<string, Record<string, number>>();
    for (const transfer of transfers) for (const line of transfer.lines || []) {
      const balances = transferBalances.get(line.productId) || Object.create(null);
      balances[transfer.from] = (balances[transfer.from] || 0) - line.quantity;
      balances[transfer.to] = (balances[transfer.to] || 0) + line.quantity;
      transferBalances.set(line.productId, balances);
    }
    // Manual stock corrections are a fourth term alongside purchases/returns/sales — see
    // getManualAdjustmentQtyByProductCode(). Must stay in step with getAvailableQtyByProductCode:
    // if the two disagree, the oversell guard and this screen report different on-hand figures.
    const adjustmentsByCode =
      session ? await this.inventoryMovementsService.getManualAdjustmentQtyByProductCode(session) : await this.inventoryMovementsService.getManualAdjustmentQtyByProductCode();
    const adjustmentLocations = await this.inventoryMovementsService.getManualAdjustmentWarehouseRows(session);
    const warehouseAdjustments = new Map<string, Record<string, number>>();
    for (const adjustment of adjustmentLocations) {
      const code = String(adjustment.productCode || '').trim(), location = warehouseCode(adjustment.warehouseCode);
      const balances = warehouseAdjustments.get(code) || Object.create(null);
      balances[location] = (balances[location] || 0) + Number(adjustment.qtyDelta || 0);
      warehouseAdjustments.set(code, balances);
    }
    // Accumulate each transaction line once, rather than scanning the entire
    // history again for every product (and again for each Shopify approval).
    const totalsByCode = new Map<string, {
      purchases: number; sales: number; returnsToStock: number;
      warehouseBalances: Record<string, number>; returnRefs: Set<string>; returnDates: Set<string>;
    }>();
    for (const tx of transactions) {
      const purchase = this.transactionAddsSupplierPurchases(tx as TransactionDocument);
      const returned = !purchase && this.transactionAddsReturnToStock(tx as TransactionDocument);
      const sale = !purchase && !returned && (tx.type === 'مبيعات' || tx.type === 'مرتجع مشتريات');
      if (!purchase && !returned && !sale) continue;
      const location = purchase
        ? receiptLocations.get(String(tx._id)) || warehouseCode(tx.warehouseCode)
        : warehouseCode(tx.warehouseCode);
      for (const item of tx.items || []) {
        const code = String(item.code || '').trim();
        let totals = totalsByCode.get(code);
        if (!totals) {
          totals = { purchases: 0, sales: 0, returnsToStock: 0,
            warehouseBalances: Object.create(null), returnRefs: new Set(), returnDates: new Set() };
          totalsByCode.set(code, totals);
        }
        let delta: number;
        if (purchase) { totals.purchases += item.qty; delta = item.qty; }
        else if (returned) {
          delta = this.returnedItemQtyForStock(item);
          totals.returnsToStock += delta;
          const ref = String(tx.ref || '').trim();
          const date = tx.date ? String(tx.date).split('T')[0] : '';
          if (ref) totals.returnRefs.add(ref);
          if (date) totals.returnDates.add(date);
        } else { totals.sales += item.qty; delta = -item.qty; }
        totals.warehouseBalances[location] = (totals.warehouseBalances[location] || 0) + delta;
      }
    }
    return products.map((product) => {
      const productCodeNorm = String(product.code || '').trim();
      const totals = totalsByCode.get(productCodeNorm);
      const warehouseBalances: Record<string, number> = Object.create(null);
      Object.assign(warehouseBalances, totals?.warehouseBalances);
      const addWarehouse = (code: string, quantity: number) => { warehouseBalances[code] = (warehouseBalances[code] || 0) + quantity; };
      const purchases = totals?.purchases || 0;
      const sales = totals?.sales || 0;
      const returnsToStock = totals?.returnsToStock || 0;
      const openingBal = Math.max(
        0,
        Math.floor(Number(product.openingBalance) || 0),
      );
      const adjustments = adjustmentsByCode.get(productCodeNorm) || 0;
      addWarehouse(MAIN_WAREHOUSE, openingBal);
      for (const [location, quantity] of Object.entries(warehouseAdjustments.get(productCodeNorm) || {})) addWarehouse(location, quantity);
      for (const [location, quantity] of Object.entries(transferBalances.get(String(product._id)) || {})) addWarehouse(location, quantity);
      const current = openingBal + purchases + returnsToStock - sales + adjustments;
      let status: 'ok' | 'low' | 'zero' = 'ok';
      if (current <= 0) {
        status = 'zero';
      } else if (current <= (product.minStock || 10)) {
        status = 'low';
      }
      return {
        warehouseBalances,
        _id: product._id.toString(),
        code: product.code,
        name: product.name,
        imageUrl: (product as { imageUrl?: string }).imageUrl || '',
        sellPrice: product.sellPrice,
        buyPrice: product.buyPrice,
        avgCost: (product as { avgCost?: number | null }).avgCost ?? null,
        minStock: product.minStock,
        openingBalance: openingBal,
        purchases,
        returnsToStock,
        returnRefs: [...(totals?.returnRefs || [])].sort().join('، '),
        returnDates: [...(totals?.returnDates || [])].sort().join('، '),
        sales,
        adjustments,
        current,
        status,
        isActive: (product as { isActive?: boolean }).isActive !== false,
      };
    });
  }

  async getSalesOverview(year?: number, month?: number) {
    const cairo = cairoToday();
    const selectedYear = year ?? Number(cairo.slice(0, 4));
    const selectedMonth = month ?? Number(cairo.slice(5, 7));
    const { start, next, broadStart, broadEnd } = salesOverviewMonth(selectedYear, selectedMonth);
    const inBroadRange = (field: string) => ({ [field]: { $gte: broadStart, $lt: broadEnd } });
    const number = (field: string) => ({ $convert: { input: field, to: 'double', onError: 0, onNull: 0 } });
    // Net of the invoice discount — the same rule as getReports (shared/sale-discount.util):
    // the stored discount, else the one implied by the totals (= total − shipping).
    const goodsCharged = { $max: [0, { $subtract: [number('$total'), number('$shipCost')] }] };
    // Product discount = stored discount − shipping discount (invoiceDiscount). A row without the
    // field reads 0, i.e. exactly the old figure. The inferred branch only runs when the stored
    // discount is 0, where the shipping discount is 0 too.
    const shipDiscount = { $max: [0, { $min: [number('$shippingDiscount'), number('$shipCost'), number('$discount')] }] };
    const productDiscount = { $max: [0, { $subtract: [number('$discount'), shipDiscount] }] };
    const productRevenue = { $cond: [
      { $ne: [number('$itemsTotal'), 0] },
      { $cond: [
        { $gt: [number('$discount'), 0] },
        { $max: [0, { $subtract: [number('$itemsTotal'), { $min: [productDiscount, number('$itemsTotal')] }] }] },
        { $min: [number('$itemsTotal'), goodsCharged] },
      ] },
      goodsCharged,
    ] };
    // Match Shopify KPIs: source-order arrivals and confirmation, independently of invoice creation.
    // Net accounting revenue remains a separate aggregate over all sales invoices.
    const confirmed = mongoShopifyConfirmed();
    const shopifyPipeline: any[] = [
      { $match: { $or: [inBroadRange('shopifyCreatedAt'), {
        createdAt: { $gte: new Date(broadStart), $lt: new Date(broadEnd) },
      }] } },
      { $set: { day: { $ifNull: [mongoCairoDay('$shopifyCreatedAt'), mongoCairoDay('$createdAt')] } } },
      { $match: { day: { $gte: start, $lt: next } } },
      { $project: {
        day: 1,
        receivedValue: number('$total'),
        confirmedValue: { $cond: [confirmed, number('$total'), 0] },
        confirmed: { $cond: [confirmed, 1, 0] },
      } },
      { $group: {
        _id: '$day', receivedOrders: { $sum: 1 },
        confirmedOrders: { $sum: '$confirmed' },
        receivedValue: { $sum: '$receivedValue' }, confirmedValue: { $sum: '$confirmedValue' },
      } },
    ];

    // Report revenue uses the invoice's business date, including timestamped date strings.
    // This indexed range reads only the selected month and returns one bucket per day.
    const revenuePipeline: any[] = [
      { $match: { type: 'مبيعات', cancelled: { $ne: true }, archived: { $ne: true }, date: { $gte: start, $lt: next } } },
      { $group: {
        _id: { $substrBytes: ['$date', 0, 10] },
        activeSales: { $sum: 1 }, grossRevenue: { $sum: productRevenue },
      } },
    ];

    // getReports() filters approved returns by UTC createdAt bounds.
    const returnsFrom = new Date(`${start}T00:00:00.000Z`);
    const returnsTo = new Date(`${next}T00:00:00.000Z`);
    const returnsPipeline: any[] = [
      { $match: {
        status: 'معتمد', createdAt: { $gte: returnsFrom, $lt: returnsTo },
        $or: [{ reversedAt: null }, { reversedAt: { $exists: false } }],
      } },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'UTC' } }, amount: { $sum: number('$total') } } },
    ];

    const [shopifyRows, revenueRows, returnRows] = await Promise.all([
      this.shopifyOrderModel.aggregate(shopifyPipeline).exec(),
      this.transactionModel.aggregate(revenuePipeline).exec(),
      this.returnRequestModel.aggregate(returnsPipeline).exec(),
    ]);
    return buildSalesOverview(selectedYear, selectedMonth, [...shopifyRows, ...revenueRows], returnRows);
  }

  /**
   * «خسائر فشل التوصيل» over a period (shared/failed-delivery-accounting.util.ts). Reads cancelled sales
   * too — a failed delivery closed without a reship IS a cancelled sale, and its costs are exactly what
   * every sales report skipped. Never throws: a reporting panel must not take the report down.
   */
  async failedDeliveryReport(from?: string, to?: string) {
    try {
      const [rows, mark] = await Promise.all([
        this.transactionModel.find({ type: 'مبيعات', archived: { $ne: true }, $or: [
          { 'failedDelivery.fault': { $in: ['courier', 'customer'] } },
          { 'shipmentAttempts.fault': { $in: ['courier', 'customer'] } },
          { 'carrierCompensations.status': { $in: ['approved', 'received'] } },
        ] }).select('ref client type failedDelivery shipmentAttempts carrierCompensations').lean().exec(),
        this.transactionModel.db.collection('classificationchanges').findOne({ key: FAILED_DELIVERY_ACCOUNTING_KEY }),
      ]);
      return { ...summarizeFailedDeliveries(rows as any[], from, to), effectiveAt: (mark as any)?.effectiveAt || null };
    } catch (e) {
      this.logger?.error?.(`[failedDeliveryReport] ${(e as Error).message}`);
      return null;
    }
  }

  async getDashboard(expenseTotal = 0): Promise<DashboardData> {
    const [inventory, transactions, products, approvedReturns, supplierReturnsTotal, supplierPayables, recentTransactions] = await Promise.all([
      this.getInventory(),
      this.transactionModel.find({ archived: { $ne: true } }).exec(),
      this.productsService.findAll(),
      this.returnRequestModel.find({
        status: 'معتمد',
        $or: [{ reversedAt: null }, { reversedAt: { $exists: false } }],
      }).exec().then((rows): ReturnRequestDocument[] => rows).catch((): ReturnRequestDocument[] => []),
      this.getSettledSupplierReturnsTotal(),
      this.getTotalSupplierDebt(),
      this.transactionModel.find().sort({ createdAt: -1 }).limit(8).exec(),
    ]);
    const activeTx = transactions.filter((t) => !t.cancelled);
    const stockAlerts = inventory.filter((p) => p.isActive !== false && p.status !== 'ok');
    const lowStockCount = stockAlerts.length;
    const salesTx = activeTx.filter((t) => t.type === 'مبيعات');

    // احسب المرتجعات المقبولة (مرة واحدة فقط)
    let returnedProfit = 0;
    // A reversed return keeps its approved status, so reversedAt must also be checked.
    const totalReturns = approvedReturns.reduce((s, r) => s + (Number(r.total) || 0), 0);

    // الشحن المحصَّل من العملاء (بعد خصم الشحن) — دعم الشحن رقم منفصل (shipping-breakdown.util.ts).
    const shipSplit = shippingBreakdown(salesTx);
    const totalShipping = shipSplit.shippingCollected;
    const totalShipLoss = salesTx.reduce((s, t) => s + (Number(t.shipLoss) || 0), 0);
    // The carrier took less than the invoice tariff — written only by the automatic Bosta settlement.
    const totalShipSaving = salesTx.reduce((s, t) => s + (Number((t as any).shipSaving) || 0), 0);
    // صافي المبيعات = الأصناف − خصومات الفواتير − المرتجعات (shared/sale-discount.util) — زي التقارير.
    const grossProductSales = salesTx.reduce((s, t) => s + invoiceItemsTotal(t), 0);
    const totalDiscounts = salesTx.reduce((s, t) => s + invoiceDiscount(t), 0);
    const totalSales = Math.max(0, grossProductSales - totalDiscounts - totalReturns);
    // Purchases are reported NET of settled supplier returns — goods sent back are not spend we
    // kept. Mirrors totalSales being net of customer returns above. No date window here: the
    // dashboard is all-time.
    const grossPurchases = activeTx
      .filter((t) => this.transactionAddsSupplierPurchases(t))
      .reduce((sum, t) => sum + t.total, 0);
    const totalPurchases = Math.max(0, grossPurchases - supplierReturnsTotal);
    // "المتبقي / الديون" mixes money owed TO us and money we owe. The supplier half can no longer
    // be read from tx.remaining: supplier-return debt offsets and manual ledger adjustments move
    // what we owe WITHOUT touching any invoice's remaining (verified — neither SupplierReturnsService
    // nor SupplierLedgerService writes tx.remaining). Summing invoices therefore over-reports
    // supplier debt by exactly the value of every settled return and correction ever made.
    // The ledger is authoritative for the payable side, so take it from there.
    const customerReceivables = activeTx
      .filter((t) => t.type === 'مبيعات')
      .reduce((sum, t) => sum + (t.remaining || 0), 0);
    // Returns/exchanges that still carry a balance — neither a sale nor a supplier purchase.
    const otherRemaining = activeTx
      .filter((t) => t.type !== 'مبيعات' && t.type !== 'مشتريات')
      .reduce((sum, t) => sum + (t.remaining || 0), 0);
    const totalRemaining =
      customerReceivables + otherRemaining + supplierPayables;
    const totalDeposit = salesTx.reduce((s, t) => s + (Number(t.deposit) || 0), 0);
    const productByCode = new Map<string, (typeof products)[number]>();
    for (const product of products) {
      if (!productByCode.has(product.code)) productByCode.set(product.code, product);
    }
    let grossProfit = 0;
    salesTx.forEach((tx) => {
      const keep = 1 - invoiceDiscountRatio(tx);   // product discount spread over its lines
      // Shipping subsidy (free shipping we absorbed) — spread the same way, so gross profit is
      // identical to the pre-split formula (shared/sale-discount.util.ts).
      const subsidy = invoiceShippingSubsidyRatio(tx);
      tx.items.forEach((item) => {
        const product = productByCode.get(item.code);
        grossProfit +=
          (item.price * (keep - subsidy) - lineUnitCost(item, product ? product.buyPrice : 0)) * item.qty;
      });
    });

    // اخصم ربح المنتجات المرتجعة من الربح الإجمالي (استخدم البيانات المجلوبة بالفعل)
    try {
      returnedProfit = this.computeReturnedProfitLoss(approvedReturns, products);
    } catch (e) {
      returnedProfit = 0;
    }

    // Failed deliveries (carrier fees, lost goods, minus redelivery fees, kept shipping, compensation).
    const failedDeliveries = await this.failedDeliveryReport();
    grossProfit = Math.max(0, grossProfit - returnedProfit - totalShipLoss + totalShipSaving - (failedDeliveries?.totals.net || 0));
    const netProfit = grossProfit - expenseTotal;
    const salesMap: Record<string, number> = {};
    salesTx.forEach((tx) => {
      tx.items.forEach((item) => {
        salesMap[item.name] = (salesMap[item.name] || 0) + item.qty;
      });
    });
    const sorted = Object.entries(salesMap)
      .map(([name, qty]) => ({ name, qty }))
      .sort((a, b) => b.qty - a.qty);
    const topSellers = sorted.slice(0, 5);
    const lowSellers =
      sorted.length > 5 ? sorted.slice(-5).reverse() : [...sorted].reverse();
    const lowStockItems = stockAlerts.slice(0, 8);
    return {
      totalProducts: inventory.length,
      lowStockCount,
      totalSales,
      totalPurchases,
      // Breakdown behind the netted figure, so the UI can show "gross − returns".
      grossPurchases,
      supplierReturnsTotal,
      totalRemaining,
      // Breakdown of the mixed debts figure — receivable vs payable are opposite-signed in
      // accounting terms, so the split is what a user actually needs to act on.
      customerReceivables,
      supplierPayables,
      totalExpenses: expenseTotal,
      grossProfit,
      netProfit,
      totalShipping,
      totalShipLoss,
      totalShipSaving,
      // Nov 13, 2026 — منتجات / شحن / شركة الشحن، كل واحد في رقم (shipping-breakdown.util.ts).
      productRevenue: grossProductSales,
      productDiscounts: totalDiscounts,
      shippingCollected: shipSplit.shippingCollected,
      shippingSubsidy: shipSplit.shippingSubsidy,
      shippingSubsidyOrders: shipSplit.shippingSubsidyOrders,
      actualCarrierCost: shipSplit.actualCarrierCost,
      shippingClassification: await shippingClassificationStatus(this.transactionModel.db, salesTx),
      failedDeliveries,
      returnCount: approvedReturns.length,
      totalReturns,
      totalDiscounts,
      totalDeposit,
      lowStockItems,
      recentTransactions,
      topSellers,
      lowSellers,
    };
  }

  async getReports(
    from?: string,
    to?: string,
    expenseTotal = 0,
    /**
     * Narrows the SHIPPING panel to one carrier. Scoped to that report alone on purpose —
     * sales, profit and expenses are not per-carrier quantities, and filtering them by a
     * shipping company would silently change every other KPI on the page.
     */
    shippingCarrier?: string,
  ): Promise<Record<string, unknown>> {
    let transactions = await this.transactionModel
      .find({ cancelled: { $ne: true }, archived: { $ne: true } })
      .exec();
    // Unfiltered handle, captured before the two filters below rebind `transactions` to a
    // narrowed array. «آخر بيع» in the stagnant-stock panel is a lifetime fact about the
    // product — scoping it to the selected period would report every product as never-sold
    // whenever the user picks "اليوم".
    const allTx = transactions;
    // ⚠ Compared on the DAY, not the raw string: 63% of transactions store `date` as a full ISO
    //   timestamp, and `'2026-06-30T00:39…' <= '2026-06-30'` is false — which silently dropped
    //   every timestamped row on the last day of the period. See date-window.util.ts.
    if (from || to) {
      transactions = transactions.filter((t) => inDateWindow(t.date, from, to));
    }
    const salesTx = transactions.filter((t) => t.type === 'مبيعات');
    const pursTx = transactions.filter((t) =>
      this.transactionAddsSupplierPurchases(t),
    );

    // احسب المرتجعات المقبولة (مرة واحدة فقط)
    let totalReturns = 0;
    let returnedProfit = 0;
    let approvedReturns: ReturnRequestDocument[] = [];
    try {
      // Same reversal guard as getDashboard() — see the comment there.
      const returnQuery: any = {
        status: 'معتمد',
        $or: [{ reversedAt: null }, { reversedAt: { $exists: false } }],
      };
      if (from || to) {
        returnQuery.createdAt = {};
        if (from) returnQuery.createdAt.$gte = new Date(from + 'T00:00:00.000Z');
        if (to) returnQuery.createdAt.$lte = new Date(to + 'T23:59:59.999Z');
      }
      approvedReturns = await this.returnRequestModel.find(returnQuery).exec();
      console.log(`[getReports] Found ${approvedReturns.length} approved returns`);
      totalReturns = approvedReturns.reduce((s, r) => s + (Number(r.total) || 0), 0);
      console.log(`[getReports] totalReturns: ${totalReturns}`);
    } catch (e) {
      console.error('[getReports] Error fetching returns:', e);
      totalReturns = 0;
      approvedReturns = [];
    }

    // الشحن: المحصل من العملاء والفرق المتحمل من الشركة
    // الشحن المحصَّل من العملاء (بعد خصم الشحن) — دعم الشحن رقم منفصل (shipping-breakdown.util.ts).
    const shipSplit = shippingBreakdown(salesTx);
    const totalShipping = shipSplit.shippingCollected;
    const totalShipLoss = salesTx.reduce((s, t) => s + (Number(t.shipLoss) || 0), 0);
    // The carrier took less than the invoice tariff — written only by the automatic Bosta settlement.
    const totalShipSaving = salesTx.reduce((s, t) => s + (Number((t as any).shipSaving) || 0), 0);
    // صافي المبيعات = الأصناف (بدون شحن) − خصومات الفواتير − المرتجعات (shared/sale-discount.util).
    // ⚠ الخصم كان مش متطروح (Nov 12, 2026) — المبيعات والربح كانوا أعلى بقيمة كل الخصومات.
    const grossProductSales = salesTx.reduce((s, t) => s + invoiceItemsTotal(t), 0);
    const totalDiscounts = salesTx.reduce((s, t) => s + invoiceDiscount(t), 0);
    const totalSales = Math.max(0, grossProductSales - totalDiscounts - totalReturns);
    // Purchases are reported NET of settled supplier returns — goods sent back are not spend we
    // kept. Mirrors how totalSales is net of customer returns just above.
    const grossPurchases = pursTx.reduce((s, t) => s + t.total, 0);
    const settledSupplierReturns = await this.getSettledSupplierReturns(
      from,
      to,
    );
    const supplierReturnsTotal = settledSupplierReturns.reduce(
      (s, r) => s + (Number(r.total) || 0),
      0,
    );
    const totalPurchases = Math.max(0, grossPurchases - supplierReturnsTotal);
    const totalDeposit = salesTx.reduce((s, t) => s + (t.deposit || 0), 0);
    const totalRemaining = salesTx.reduce(
      (s, t) => s + (t.remaining || 0),
      0,
    );
    const products = await this.productsService.findAll();
    let grossProfit = 0;
    const prodProfitMap: Record<
      string,
      { qty: number; rev: number; cost: number; profit: number; profitBeforeShipping: number; shippingSubsidy: number }
    > = {};
    // التدقيق المحاسبي: تصنيف مصدر التكلفة — للعرض بس، الربح فوق بيتحسب زي ما هو.
    const costSources: Record<string, { lines: number; qty: number; cost: number }> = Object.fromEntries(
      LINE_COST_SOURCE_KEYS.map((k) => [k, { lines: 0, qty: 0, cost: 0 }]));
    let zeroCostLines = 0;
    // تخفيضات عن السعر الأساسي حسب مصدرها (عرض / Shopify / يدوي) — سطور فيها listPrice بس (من Nov 12, 2026).
    const priceMarkdowns: Record<string, { lines: number; qty: number; value: number }> = {};
    salesTx.forEach((tx) => (tx.items || []).forEach((item: any) => {
      const md = lineMarkdown(item);
      if (!md || md.source === 'list') return;
      const b = (priceMarkdowns[md.source] ||= { lines: 0, qty: 0, value: 0 });
      b.lines++; b.qty += Number(item.qty) || 0; b.value = Math.round((b.value + md.value) * 100) / 100;
    }));
    salesTx.forEach((tx) => {
      // خصم المنتجات متوزع على سطورها بنسبة قيمتها — الربح من السعر الصافي.
      const keep = 1 - invoiceDiscountRatio(tx);
      // دعم الشحن (شحن مجاني شالته الشركة) متوزع بنفس الطريقة. `profit` = بعد الدعم = نفس الرقم
      // اللي كان بيطلع قبل الفصل (Nov 13, 2026)، فالربح الإجمالي والمنتجات قابلين للمقارنة بالماضي.
      const subsidyRatio = invoiceShippingSubsidyRatio(tx);
      tx.items.forEach((item) => {
        const p = products.find((x) => x.code === item.code);
        const cost = lineUnitCost(item, p ? p.buyPrice : 0);
        const profitBeforeShipping = (item.price * keep - cost) * item.qty;
        const lineSubsidy = item.price * subsidyRatio * item.qty;
        const profit = profitBeforeShipping - lineSubsidy;
        grossProfit += profit;
        const src = costSources[lineCostSourceKey(item, p ? p.buyPrice : null)];
        src.lines++; src.qty += Number(item.qty) || 0; src.cost += cost * (Number(item.qty) || 0);
        if (cost === 0) zeroCostLines++;
        if (!prodProfitMap[item.name]) {
          prodProfitMap[item.name] = { qty: 0, rev: 0, cost: 0, profit: 0, profitBeforeShipping: 0, shippingSubsidy: 0 };
        }
        prodProfitMap[item.name].profitBeforeShipping += profitBeforeShipping;
        prodProfitMap[item.name].shippingSubsidy += lineSubsidy;
        prodProfitMap[item.name].qty += item.qty;
        prodProfitMap[item.name].rev += (Number(item.total) || 0) * keep;
        prodProfitMap[item.name].cost += cost * item.qty;
        prodProfitMap[item.name].profit += profit;
      });
    });

    // اخصم ربح المنتجات المرتجعة من الربح الإجمالي (استخدم البيانات المجلوبة بالفعل)
    try {
      returnedProfit = this.computeReturnedProfitLoss(approvedReturns, products);
    } catch (e) {
      console.error('[getReports] Error calculating returned profit:', e);
      returnedProfit = 0;
    }

    // Failed deliveries in the period — carrier fees of failed waybills, goods that did not come back,
    // minus redelivery fees, shipping kept from a deposit and Bosta compensation (Dec 6, 2026).
    const failedDeliveries = await this.failedDeliveryReport(from, to);
    grossProfit = Math.max(0, grossProfit - returnedProfit - totalShipLoss + totalShipSaving - (failedDeliveries?.totals.net || 0));
    console.log(`[getReports] Final grossProfit: ${grossProfit}`);
    const netProfit = grossProfit - expenseTotal;

    const orderCount = salesTx.length;
    const avgOrderValue = orderCount > 0 ? Math.round((grossProductSales - totalDiscounts) / orderCount) : 0;
    const productProfits = Object.entries(prodProfitMap)
      .map(([name, data]) => ({ name, ...data }))
      .sort((a, b) => b.profit - a.profit);
    const bestByQty = [...productProfits].sort((a, b) => (b.qty || 0) - (a.qty || 0))[0];
    const bestSellingProduct = bestByQty
      ? { name: bestByQty.name, qty: bestByQty.qty, revenue: bestByQty.rev }
      : null;

    // Series purchases must be netted the same way as the KPI, or the daily chart contradicts the
    // headline figure it sits beside.
    const series = this.buildDailySeries(
      salesTx,
      pursTx,
      from,
      to,
      settledSupplierReturns,
    );
    // Intake includes orders later cancelled/archived. Linked invoices represent the
    // same arrival, and active confirmations stay on that original arrival day.
    const [arrivalOrders, arrivalSales] = await Promise.all([
      this.shopifyOrderModel.find().select('_id shopifyId shopifyCreatedAt').lean().exec(),
      this.transactionModel.find({ type: 'مبيعات' })
        .select('_id shopifyOrderId shopifyCreatedAt transactionDate date cancelled archived').lean().exec(),
    ]);
    const orderActivity = buildOrderArrivalTrend(arrivalOrders, arrivalSales, from, to);

    const customerMap: Record<string, { orders: number; revenue: number }> = {};
    salesTx.forEach((tx) => {
      const name = String(tx.client || '').trim() || 'بدون اسم';
      if (!customerMap[name]) customerMap[name] = { orders: 0, revenue: 0 };
      customerMap[name].orders += 1;
      customerMap[name].revenue += invoiceNetSales(tx);
    });
    const topCustomers = Object.entries(customerMap)
      .map(([name, data]) => ({ name, ...data }))
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 10);

    const stagnantStock = await this.buildStagnantStock(salesTx, allTx);
    const cancellations = await this.buildCancellationsReport(from, to);
    const shipping = await this.buildShippingReport(from, to, shippingCarrier);

    return {
      totalSales,
      // صافي المبيعات = grossSales − totalDiscounts − totalReturns.
      grossSales: grossProductSales,
      totalDiscounts,
      priceMarkdowns,
      totalPurchases,
      // Breakdown behind the netted figure, so the UI can show "gross − returns" instead of an
      // unexplained number that no longer matches the invoices list.
      grossPurchases,
      supplierReturnsTotal,
      totalDeposit,
      totalRemaining,
      grossProfit,
      netProfit,
      expenseTotal,
      totalShipping,
      totalShipLoss,
      totalShipSaving,
      // Nov 13, 2026 — منتجات / شحن / شركة الشحن، كل واحد في رقم (shipping-breakdown.util.ts).
      productRevenue: grossProductSales,
      productDiscounts: totalDiscounts,
      shippingCollected: shipSplit.shippingCollected,
      shippingSubsidy: shipSplit.shippingSubsidy,
      shippingSubsidyOrders: shipSplit.shippingSubsidyOrders,
      actualCarrierCost: shipSplit.actualCarrierCost,
      shippingClassification: await shippingClassificationStatus(this.transactionModel.db, salesTx),
      failedDeliveries,
      returnCount: approvedReturns.length,
      totalReturns,
      transactionCount: transactions.length,
      orderCount,
      avgOrderValue,
      bestSellingProduct,
      series,
      orderActivity,
      topCustomers,
      from: from || '',
      to: to || '',
      productProfits,
      stagnantStock,
      costSources: { ...costSources, zeroCostLines },
      cancellations,
      shipping,
      salesMap: salesTx.reduce(
        (acc: Record<string, number>, tx) => {
          tx.items.forEach((it) => {
            acc[it.name] = (acc[it.name] || 0) + it.qty;
          });
          return acc;
        },
        {},
      ),
    };
  }

  /**
   * Why orders get cancelled, over the reporting period, across BOTH cancellation paths.
   *
   * The two paths are counted separately and then together, because they answer different
   * questions and cost different amounts:
   *   • `shopify` — cancelled on the Shopify page while still pending. Nothing moved: no stock was
   *     deducted, no vault entry was written, no invoice exists. The cost is the lost sale.
   *   • `transaction` — cancelled after it entered سجل المعاملات. `performCancellation` had to
   *     reverse real effects: refund the deposit out of (or back into) the vault, write reversing
   *     inventory movements, and unwind the supplier payable. This is the expensive kind, and
   *     separating it is the whole point of the split — a rising `transaction` share means orders
   *     are being caught too late.
   *
   * ⚠ `getReports` filters `transactions` to `cancelled: { $ne: true }`, so the cancelled rows this
   *   panel needs are NOT in that array by construction. This method runs its own query. Do not
   *   "optimise" it by reusing the caller's list — it would always return zero.
   *
   * The period selects when the ORDER was placed, regardless of when it was cancelled.
   * Shopify's original creation time takes precedence over local ingestion/registration.
   * Manual orders use their business date, then legacy date/creation time. Timestamp dates
   * are interpreted in Cairo; date-only business values are already calendar days.
   * `cancelledAt` is used only to measure elapsed time until cancellation.
   *
   * Money is reported as `lostValue` — the invoice total that did not become revenue — and, for
   * the transaction path only, `refunded`: cash that actually left the vault again. A Shopify-stage
   * cancellation can never have a refund, which is exactly the difference the panel exists to show.
   */
  /**
   * Shipping-cost analysis — what the carrier ACTUALLY charged, against what we billed.
   *
   * WHY THIS EXISTS
   * `shipCost` is the tariff we charge the customer; `actualShipCost` is what the carrier
   * deducted. The gap between them was already being recorded per order (as `shipLoss`) and had
   * never been added up anywhere, so it was spread across hundreds of invoices and invisible.
   * Measured on the live data before this was written: of 206 orders carrying an actual cost, 174
   * were charged MORE than billed, one matched exactly, and the total gap was 4,602 EGP.
   *
   * ⚠ THE VAULT IS THE POINT. Shipping is not an expense line here — `collect()` subtracts it from
   *   the collection BEFORE the cash reaches the vault (`netVaultAmount = payAmount − billedShip −
   *   shipExtra`). So an overcharge is not a cost we pay later, it is money that never arrives.
   *   That is why this reports a vault chain rather than a cost table.
   *
   * ⚠ COVERAGE IS STATED, NEVER HIDDEN. Orders with no `actualShipCost` are counted and reported
   *   as such, and the projection over them is returned as a SEPARATE field (`estimatedGap`) from
   *   the measured one (`totalGap`). An estimate presented as a fact in an accounting report is
   *   the one thing this must not do — same rule as the LOAD_FAIL three-state convention.
   *
   * ⚠ Bosta's «Total Fees» is shipping + insurance + VAT, so once a period contains imported rows
   *   `actualShipCost` is a TOTAL DEDUCTION, not a pure shipping rate. `byCity` therefore reports
   *   what the carrier costs us per governorate, which is the question that decides pricing —
   *   the fee split lives on the import record for anyone who needs to go further.
   *
   * Wrapped in try/catch: a reporting panel must never take the whole report down.
   */
  /**
   * Binds historical sales to a carrier code.
   *
   * WHY THIS EXISTS: `carrierCode` was added after the data. Measured on the live database at the
   * time of writing, 0 of 484 non-cancelled sales carried one, while `shipCo` held 'Bosta' (78),
   * 'bosta +' (219), '' (180) and 'Free Shipping🎉' (7). Reports therefore rely on inferring the
   * carrier at READ time on every row, forever. This writes the inference down once, so the code
   * becomes the stored fact it was designed to be and the «غير محدد» bucket shrinks for real.
   *
   * RULES:
   * • **Only rows with no code are touched.** A row that already carries one is never rewritten —
   *   a backfill must not overwrite a decision someone made deliberately.
   * • **Only sales.** A purchase has no outbound shipment; stamping one would put supplier
   *   invoices into the shipping report (the same rule resolveCarrierForWrite follows).
   * • **Cancelled rows are included.** They are excluded from the shipping report but still
   *   appear in the cancellations report and the archive export, and leaving them uncoded would
   *   make the two disagree about the same order.
   * • **`shipCo` is left exactly as it is.** It is what the invoice view, the pickup group and the
   *   archive export render verbatim; rewriting it would alter what historical documents say.
   * • **A row whose name resolves to nothing is REPORTED, never guessed.** `fallback` lets an
   *   admin bind those explicitly (the 180 empty + 7 'Free Shipping' rows) after deciding what
   *   they actually were — the decision belongs to a human, not to a heuristic.
   *
   * ⚠ `dryRun` defaults to TRUE. A bare call previews and writes nothing.
   */
  async backfillCarrierCodes(
    by: string,
    dryRun = true,
    fallback = '',
  ): Promise<Record<string, unknown>> {
    if (fallback && !isValidCarrier(fallback)) {
      throw new BadRequestException(`شركة شحن غير معروفة: ${fallback}`);
    }
    const rows = await this.transactionModel
      .find({
        type: 'مبيعات',
        $or: [{ carrierCode: { $exists: false } }, { carrierCode: '' }, { carrierCode: null }],
      })
      .select('_id ref shipCo carrierCode')
      .lean()
      .exec();

    const resolved: { ref: string; from: string; code: string }[] = [];
    const unresolved: { ref: string; shipCo: string }[] = [];
    const byCode: Record<string, number> = {};
    const ops: { updateOne: { filter: Record<string, unknown>; update: Record<string, unknown> } }[] = [];

    for (const tx of rows as any[]) {
      const name = String(tx.shipCo || '').trim();
      const code = carrierCodeFromLooseName(name) || fallback;
      if (!code) {
        unresolved.push({ ref: String(tx.ref || ''), shipCo: name });
        continue;
      }
      resolved.push({ ref: String(tx.ref || ''), from: name, code });
      byCode[code] = (byCode[code] || 0) + 1;
      ops.push({ updateOne: { filter: { _id: tx._id }, update: { $set: { carrierCode: code } } } });
    }

    let written = 0;
    if (!dryRun && ops.length) {
      const res: any = await this.transactionModel.bulkWrite(ops as any);
      written = Number(res?.modifiedCount) || 0;
      this.logger.log(
        `backfillCarrierCodes by ${by}: ${written} sales bound to a carrier` +
          (fallback ? ` (fallback=${fallback})` : ''),
      );
    }

    return {
      dryRun,
      fallback,
      candidates: rows.length,
      resolvedCount: resolved.length,
      unresolvedCount: unresolved.length,
      written,
      byCarrier: Object.entries(byCode)
        .map(([code, count]) => ({ code, label: carrierLabel(code, 'ar'), count }))
        .sort((a, b) => b.count - a.count),
      // Capped: this is a preview for a human, not a data export. The counts above are complete.
      sample: resolved.slice(0, 25),
      unresolved: unresolved.slice(0, 50),
    };
  }

  private async buildShippingReport(
    from?: string,
    to?: string,
    carrierFilter?: string,
  ): Promise<Record<string, unknown>> {
    const empty = {
      billed: 0,
      actual: 0,
      totalGap: 0,
      estimatedGap: 0,
      overCount: 0,
      underCount: 0,
      equalCount: 0,
      measuredCount: 0,
      unmeasuredCount: 0,
      coverage: 0,
      avgGap: 0,
      byCity: [] as unknown[],
      byCarrier: [] as unknown[],
      carriers: [] as unknown[],
      carrier: '',
      worst: [] as unknown[],
      worstTruncated: false,
      worstLimit: 0,
      worstTotal: 0,
      feeOnly: { count: 0, amount: 0 },
      imports: [] as unknown[],
      vaultChain: {
        collected: 0,
        billedShip: 0,
        overCharge: 0,
        feeOnly: 0,
        toVault: 0,
      },
    };
    try {
      const sales = await this.transactionModel
        .find({
          type: 'مبيعات',
          cancelled: { $ne: true },
          ...dateWindowQuery(from, to),
        })
        .select('ref client date shipCost actualShipCost shipLoss shippingBostaCity shippingCity shipZone payments total carrierCode shipCo')
        .lean()
        .exec();

      let billed = 0;
      let actual = 0;
      let totalGap = 0;
      let overCount = 0;
      let underCount = 0;
      let equalCount = 0;
      let measuredCount = 0;
      let unmeasuredCount = 0;
      let collected = 0;
      let billedShipOnCollected = 0;

      // Rows that carry no city at all. Named once so the report, the UI and any future
      // consumer agree on the bucket — the same convention as LEGACY_CARRIER_CODE.
      const UNKNOWN_CITY = 'غير محدد';
      const cityMap: Record<string, { orders: number; billed: number; actual: number; zone: string }> = {};
      /**
       * Per-carrier performance. Accumulated over EVERY sale in the window — including the ones
       * excluded by an active carrier filter — because the filter must not be able to hide a
       * carrier from its own comparison table. `carrierFilter` narrows the detail panels; the
       * comparison is always the full picture.
       */
      const carrierMap: Record<
        string,
        { orders: number; billed: number; actual: number; measured: number; gap: number; over: number }
      > = {};
      const worst: {
        ref: string; client: string; city: string;
        carrier: string; carrierLabel: string;
        billed: number; actual: number; gap: number;
      }[] = [];

      for (const tx of sales as any[]) {
        const b = Number(tx.shipCost) || 0;
        const a = Number(tx.actualShipCost) || 0;

        // ⚠ Read-side resolution: `carrierCode` is a new field and NO historical row carries it,
        //   so the legacy free-text `shipCo` is the only carrier evidence on 100% of existing
        //   sales. See resolveCarrierForRead for the measurement.
        const carrier = resolveCarrierForRead(tx) || LEGACY_CARRIER_CODE;

        // The comparison table is built BEFORE the filter is applied — a filter that removed a
        // carrier from the table it is meant to be compared in would make the two panels
        // disagree about how many carriers exist.
        const cm = (carrierMap[carrier] ||= {
          orders: 0, billed: 0, actual: 0, measured: 0, gap: 0, over: 0,
        });
        cm.orders++;
        cm.billed += b;
        if (a > 0) {
          cm.measured++;
          cm.actual += a;
          const g = a - b;
          if (g > 0.01) { cm.gap += g; cm.over++; }
        }

        // Everything below this line describes the SELECTED carrier only.
        if (carrierFilter && carrier !== carrierFilter) continue;

        billed += b;

        // Cash actually collected on this order, for the vault chain.
        const paid = (tx.payments || []).reduce(
          (s: number, p: any) => s + (Number(p.collectedAmount) || Number(p.amount) || 0),
          0,
        );
        if (paid > 0) {
          collected += paid;
          billedShipOnCollected += b;
        }

        if (a <= 0) {
          unmeasuredCount++;
          continue;
        }
        measuredCount++;
        actual += a;
        const gap = a - b;
        if (gap > 0.01) {
          overCount++;
          totalGap += gap;
        } else if (gap < -0.01) underCount++;
        else equalCount++;

        // ⚠ `shipZone` IS NOT A CITY. It is the two-value tariff zone ('cairo' | 'gov')
        //   produced by cityToShipZone(), where 'gov' means "any governorate outside
        //   Cairo/Giza". Falling back to it put a ZONE into a column headed المحافظة, so
        //   the table listed lowercase `cairo` (239 rows, a zone) beside `Cairo` (91 rows,
        //   the real city) as if they were two peer governorates — and printed a bare
        //   `gov`, which names no place at all.
        //
        //   Measured on the live backup: 302 of 484 sales (62%) carry no city and were
        //   being reported as zones. `normalizeCity` recovers 40 of them from the raw
        //   `shippingCity` (verified: 40 resolved, 0 unresolved); the remaining 262 hold
        //   nothing but a zone, so they are bucketed as UNKNOWN and counted, never
        //   disguised as a governorate. Same rule as LEGACY_CARRIER_CODE: the total must
        //   still equal what actually shipped, and a shrinking unknown bucket is the
        //   adoption metric.
        const rawCity = String(tx.shippingBostaCity || '').trim();
        const city =
          normalizeCity(rawCity) ||
          rawCity ||
          normalizeCity(String((tx as any).shippingCity || '').trim()) ||
          UNKNOWN_CITY;
        const c = (cityMap[city] ||= { orders: 0, billed: 0, actual: 0, zone: '' });
        c.orders++;
        c.billed += b;
        c.actual += a;
        // The zone is still worth reporting — it is what the tariff is actually priced on —
        // but as its own attribute of the city, never as a substitute for one.
        if (city === UNKNOWN_CITY) c.zone = String(tx.shipZone || '').trim();

        if (gap > 0.01) {
          worst.push({
            ref: String(tx.ref || ''),
            client: String(tx.client || ''),
            city,
            // Carried per row so the list stays readable with the filter set to "all" — an
            // overcharge is only actionable once you know who to raise it with.
            carrier,
            carrierLabel: carrierLabel(carrier, 'ar'),
            billed: b,
            actual: a,
            gap: Math.round(gap * 100) / 100,
          });
        }
      }

      const round = (n: number) => Math.round(n * 100) / 100;
      const avgGap = overCount ? totalGap / overCount : 0;

      // ⚠ A PROJECTION, returned separately from the measured figure and never folded into it.
      //   It answers "how much are we probably not seeing?" — useful, but not a fact.
      const estimatedGap = unmeasuredCount * avgGap;

      const byCity = Object.entries(cityMap)
        .map(([city, v]) => ({
          city,
          // `unknown` lets the UI label the row honestly ("طلبات بلا محافظة مسجَّلة")
          // instead of printing a zone code the reader cannot interpret.
          unknown: city === UNKNOWN_CITY,
          zone: v.zone,
          orders: v.orders,
          billed: round(v.billed),
          actual: round(v.actual),
          gap: round(v.actual - v.billed),
          avgActual: round(v.actual / Math.max(1, v.orders)),
          avgBilled: round(v.billed / Math.max(1, v.orders)),
        }))
        // The no-city bucket always sorts last: it is not a governorate competing for
        // "worst gap", it is the measurement gap itself. Ranking it among real cities
        // would put a bucket nobody can act on at the top of a table meant for pricing.
        .sort((a, b) => (a.unknown ? 1 : 0) - (b.unknown ? 1 : 0) || b.gap - a.gap);

      worst.sort((a, b) => b.gap - a.gap);
      const MAX_WORST_ROWS = 500;

      // Fee-only deductions: the carrier kept money on shipments that collected nothing (returns).
      // Only import records know about these — they never become a collection, so no transaction
      // carries them.
      // ⚠ The carrier filter MUST reach this query. `feeOnly` — and therefore the «خصم بدون
      //   تحصيل» KPI — is derived entirely from these documents, so leaving them unfiltered
      //   would show one carrier's orders beside every carrier's fee deductions: a KPI strip
      //   that silently mixes two different scopes.
      const importWhere: Record<string, unknown> = {};
      if (from || to) importWhere.date = { $gte: String(from || ''), $lte: String(to || '\uffff') };
      if (carrierFilter) importWhere.carrier = carrierFilter;
      const importDocs = await this.carrierImportModel
        .find(importWhere)
        .select('importNo date by fileName carrier rowsSettled totalCod totalFees totalVault totalVariance feeOnlyCount feeOnlyAmount')
        .sort({ createdAt: -1 })
        .limit(50)
        .lean()
        .exec()
        .catch(() => [] as any[]);

      const feeOnly = (importDocs as any[]).reduce(
        (acc, d) => {
          acc.count += Number(d.feeOnlyCount) || 0;
          acc.amount += Number(d.feeOnlyAmount) || 0;
          return acc;
        },
        { count: 0, amount: 0 },
      );

      return {
        billed: round(billed),
        actual: round(actual),
        totalGap: round(totalGap),
        estimatedGap: round(estimatedGap),
        overCount,
        underCount,
        equalCount,
        measuredCount,
        unmeasuredCount,
        coverage: measuredCount + unmeasuredCount
          ? round((measuredCount / (measuredCount + unmeasuredCount)) * 100)
          : 0,
        avgGap: round(avgGap),
        // Per-carrier comparison — always the full window, never narrowed by `carrierFilter`.
        byCarrier: Object.entries(carrierMap)
          .map(([code, v]) => ({
            code,
            label: carrierLabel(code, 'ar'),
            labelEn: carrierLabel(code, 'en'),
            orders: v.orders,
            measured: v.measured,
            billed: round(v.billed),
            actual: round(v.actual),
            gap: round(v.gap),
            overCount: v.over,
            // Coverage is per carrier: a company whose statements were never imported has no
            // measured cost, and its zero gap means "not yet measured", not "no overcharge".
            coverage: v.orders ? round((v.measured / v.orders) * 100) : 0,
            avgBilled: v.orders ? round(v.billed / v.orders) : 0,
            avgActual: v.measured ? round(v.actual / v.measured) : 0,
            // The share of the shipping we charged that this carrier takes back above tariff —
            // the one figure that compares carriers of different sizes fairly.
            gapPct: v.billed > 0 ? round((v.gap / v.billed) * 100) : 0,
          }))
          // The unspecified bucket sorts last: it is the measurement gap, not a competitor.
          .sort((a, b) =>
            (a.code === LEGACY_CARRIER_CODE ? 1 : 0) - (b.code === LEGACY_CARRIER_CODE ? 1 : 0) ||
            b.gap - a.gap || b.orders - a.orders),
        // The filter's option list, so the UI never offers a carrier with no rows in the period.
        carriers: Object.keys(carrierMap).map((code) => ({
          code,
          label: carrierLabel(code, 'ar'),
          labelEn: carrierLabel(code, 'en'),
          orders: carrierMap[code].orders,
        })),
        carrier: String(carrierFilter || ''),
        byCity: byCity.slice(0, 25),
        // ⚠ The UI paginates, sorts and filters this list CLIENT-SIDE, so it must receive the
        //   real set — not a top-25 slice. Paging a truncated payload makes page 2 and every
        //   re-sort silently wrong: they would reorder 25 arbitrary rows rather than the
        //   period's actual overcharges. MAX_WORST_ROWS bounds the response instead, and
        //   `worstTruncated` makes the UI SAY SO rather than present a partial list as
        //   complete. Same rule as MAX_CANCEL_ROWS above.
        worst: worst.slice(0, MAX_WORST_ROWS),
        worstTruncated: worst.length > MAX_WORST_ROWS,
        worstLimit: MAX_WORST_ROWS,
        worstTotal: worst.length,
        feeOnly: { count: feeOnly.count, amount: round(feeOnly.amount) },
        imports: importDocs,
        // The vault chain — the shape the panel renders. Each line is money that did or did not
        // arrive, in the order `collect()` applies it.
        vaultChain: {
          collected: round(collected),
          billedShip: round(billedShipOnCollected),
          overCharge: round(totalGap),
          feeOnly: round(feeOnly.amount),
          toVault: round(collected - billedShipOnCollected - totalGap - feeOnly.amount),
        },
      };
    } catch (err) {
      this.logger.warn(`buildShippingReport failed: ${(err as Error).message}`);
      return empty;
    }
  }

  private async buildCancellationsReport(
    from?: string,
    to?: string,
  ): Promise<Record<string, unknown>> {
    const empty = {
      total: 0,
      shopifyCount: 0,
      transactionCount: 0,
      lostValue: 0,
      refunded: 0,
      reasons: [] as unknown[],
      groups: [] as unknown[],
      series: [] as unknown[],
      recent: [] as unknown[],
      recentTruncated: false,
      recentLimit: 0,
      products: [],
      productCoverage: [],
      breakdown: [],
      avgHoursToCancel: null as number | null,
      unspecified: 0,
    };
    try {
      const orderDayFormat = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
      });
      const orderDay = (...candidates: unknown[]): string => {
        for (const value of candidates) {
          if (value instanceof Date && Number.isNaN(value.getTime())) continue;
          const text = value instanceof Date ? value.toISOString() : String(value || '').trim();
          if (!text) continue;
          const date = new Date(text);
          if (Number.isNaN(date.getTime())) continue;
          if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
          return orderDayFormat.format(date);
        }
        return '';
      };
      const within = (day: string): boolean => {
        if (!day) return false;
        if (from && day < from) return false;
        if (to && day > to) return false;
        return true;
      };

      const [cancelledTx, cancelledShopify] = await Promise.all([
        this.transactionModel.find({ cancelled: true }).exec(),
        this.shopifyOrderModel.find({ cancelled: true }).exec(),
      ]);

      type Row = {
        stage: CancelStage;
        code: string;
        note: string;
        summary: string;
        day: string;
        by: string;
        requestedBy: string;
        approvedBy: string;
        cancelledBy: string;
        cancellationMode: 'approved-request' | 'direct' | 'system';
        ref: string;
        client: string;
        /** Invoice value that never became revenue. */
        lostValue: number;
        /** Cash that actually went back out of the vault. Shopify-stage rows are always 0. */
        refunded: number;
        /** Hours between the order being placed and it being cancelled; null when unknowable. */
        hoursToCancel: number | null;
        type: string;
        items: Parameters<typeof buildCancelledProducts>[0][number]['items'];
      };

      const hoursBetween = (placed?: string, cancelled?: string): number | null => {
        const a = placed ? Date.parse(placed) : NaN;
        const b = cancelled ? Date.parse(cancelled) : NaN;
        if (Number.isNaN(a) || Number.isNaN(b) || b < a) return null;
        return Math.round(((b - a) / 3600000) * 10) / 10;
      };

      const rows: Row[] = [];

      // Only an approved request establishes who asked and who authorised it.
      // Pending/rejected requests may remain attached when an admin cancels directly.
      const cancellationActors = (record: {
        cancelledBy?: string; cancelReasonCode?: string;
        cancelRequest?: { status?: string; requestedBy?: string; requestedByUsername?: string; reviewedBy?: string } | null;
      }) => {
        const request = record.cancelRequest;
        const approved = request?.status === 'معتمد';
        const cancelledBy = String(record.cancelledBy || '').trim();
        const requestedBy = approved ? String(request.requestedBy || request.requestedByUsername || '').trim() : '';
        const approvedBy = approved ? String(request.reviewedBy || '').trim() : '';
        const cancellationMode: Row['cancellationMode'] = approved ? 'approved-request' : record.cancelReasonCode === SHOPIFY_CANCELLED_CODE ? 'system' : 'direct';
        return { requestedBy, approvedBy, cancelledBy, cancellationMode, by: approved ? requestedBy : cancelledBy };
      };

      for (const tx of cancelledTx) {
        const day = orderDay(tx.shopifyCreatedAt, tx.transactionDate, tx.date, (tx as any).createdAt);
        if (!within(day)) continue;
        // Only the deposit ever left the vault at cancellation time; the remaining balance was
        // never collected, so calling the whole total "refunded" would double-count the loss
        // that `lostValue` already carries.
        const refunded = Number(tx.deposit) || 0;
        rows.push({
          stage: ((tx as any).cancelStage as CancelStage) || 'transaction',
          code: (tx as any).cancelReasonCode || '',
          note: (tx as any).cancelReasonNote || '',
          summary: tx.cancelReason || '',
          day,
          ...cancellationActors(tx),
          ref: tx.ref || String(tx._id),
          client: tx.client || '',
          lostValue: Number(tx.total) || 0,
          refunded,
          hoursToCancel: hoursBetween(
            (tx as any).createdAt
              ? new Date((tx as any).createdAt).toISOString()
              : tx.date,
            (tx as any).cancelledAt,
          ),
          type: tx.type || '',
          items: tx.items || [],
        });
      }

      for (const o of cancelledShopify) {
        const day = orderDay(o.shopifyCreatedAt, (o as any).createdAt);
        if (!within(day)) continue;
        rows.push({
          stage: 'shopify',
          code: (o as any).cancelReasonCode || '',
          note: (o as any).cancelReasonNote || '',
          summary: (o as any).cancelReason || '',
          day,
          ...cancellationActors(o),
          ref: (o as any).ref || String(o._id),
          client: (o as any).client || '',
          lostValue: Number((o as any).total) || 0,
          // Before deposit receipts this was a hard 0: nothing was ever taken before confirmation.
          // An APPROVED receipt is cash in the vault before the order is a transaction, and
          // cancelling refunds it — so the figure is what was actually refunded, read from the
          // receipts (status «مُسترد»), and still 0 for every order without one.
          refunded: Math.round(
            ((((o as any).depositReceipts || []) as any[])
              .filter((r) => r?.status === 'مُسترد')
              .reduce((s, r) => s + (Number(r.amount) || 0), 0)) * 100,
          ) / 100,
          hoursToCancel: hoursBetween(
            (o as any).createdAt
              ? new Date((o as any).createdAt).toISOString()
              : '',
            (o as any).cancelledAt,
          ),
          type: 'شوبيفاي',
          items: o.items || [],
        });
      }

      if (!rows.length) return empty;

      const productAnalysis = buildCancelledProducts(rows);
      const analysisBuckets = new Map<string, { code: string; stage: string; count: number; lostValue: number; refunded: number }>();
      for (const row of rows) {
        const code = row.code || LEGACY_CANCEL_REASON_CODE;
        const stage = row.stage === 'shopify' ? 'shopify' : 'transaction';
        const key = JSON.stringify([code, stage]);
        if (!analysisBuckets.has(key)) analysisBuckets.set(key, { code, stage, count: 0, lostValue: 0, refunded: 0 });
        const bucket = analysisBuckets.get(key)!;
        bucket.count++;
        bucket.lostValue += row.lostValue;
        bucket.refunded += row.refunded;
      }

      // ── Per-reason breakdown ────────────────────────────────────────────
      // Rows with no code are bucketed under LEGACY_CANCEL_REASON_CODE rather than dropped, so
      // the reason totals always add up to the number of cancellations that actually happened.
      // A shrinking «غير محدد» bucket is also the adoption metric for this system.
      const byCode = new Map<
        string,
        {
          code: string;
          label: string;
          group: string;
          count: number;
          shopifyCount: number;
          transactionCount: number;
          lostValue: number;
          refunded: number;
        }
      >();
      for (const r of rows) {
        const code = r.code || LEGACY_CANCEL_REASON_CODE;
        const def = cancelReasonDef(code);
        if (!byCode.has(code)) {
          byCode.set(code, {
            code,
            label: def ? def.ar : LEGACY_CANCEL_REASON_AR,
            group: def ? def.group : 'other',
            count: 0,
            shopifyCount: 0,
            transactionCount: 0,
            lostValue: 0,
            refunded: 0,
          });
        }
        const b = byCode.get(code)!;
        b.count += 1;
        if (r.stage === 'shopify') b.shopifyCount += 1;
        else b.transactionCount += 1;
        b.lostValue += r.lostValue;
        b.refunded += r.refunded;
      }
      const reasons = [...byCode.values()]
        .map((b) => ({
          ...b,
          lostValue: Math.round(b.lostValue),
          refunded: Math.round(b.refunded),
          share: Math.round((b.count / rows.length) * 1000) / 10,
        }))
        // By count, not by value: the question this panel answers is "what keeps going wrong",
        // and one large cancelled invoice is not a bigger problem than ten small recurring ones.
        .sort((a, b) => b.count - a.count);

      // ── Per-group rollup ────────────────────────────────────────────────
      const groups = CANCEL_REASON_GROUPS.map((g) => {
        const members = reasons.filter((r) => r.group === g.key);
        return {
          key: g.key,
          label: g.ar,
          count: members.reduce((s, r) => s + r.count, 0),
          lostValue: members.reduce((s, r) => s + r.lostValue, 0),
        };
      })
        .filter((g) => g.count > 0)
        .sort((a, b) => b.count - a.count);

      // ── Daily series ────────────────────────────────────────────────────
      // Split by stage so the trend shows WHEN in the funnel orders are dying, not just how many.
      const dayMap = new Map<
        string,
        { date: string; shopify: number; transaction: number; lostValue: number }
      >();
      for (const r of rows) {
        if (!dayMap.has(r.day)) {
          dayMap.set(r.day, { date: r.day, shopify: 0, transaction: 0, lostValue: 0 });
        }
        const d = dayMap.get(r.day)!;
        if (r.stage === 'shopify') d.shopify += 1;
        else d.transaction += 1;
        d.lostValue += r.lostValue;
      }
      const series = [...dayMap.values()]
        .map((d) => ({ ...d, lostValue: Math.round(d.lostValue) }))
        .sort((a, b) => a.date.localeCompare(b.date));

      const timed = rows
        .map((r) => r.hoursToCancel)
        .filter((h): h is number => h !== null);
      const avgHoursToCancel = timed.length
        ? Math.round((timed.reduce((s, h) => s + h, 0) / timed.length) * 10) / 10
        : null;

      // The full list, not a top-25 slice: the table paginates and sorts client-side, and a
      // truncated payload would make page 2 and every sort silently wrong (they would reorder
      // 25 arbitrary rows rather than the period's actual cancellations). Bounded by
      // MAX_CANCEL_ROWS so a very long period cannot return an unbounded payload — the UI states
      // the truncation rather than hiding it.
      const MAX_CANCEL_ROWS = 500;
      const sorted = rows.slice().sort((a, b) => b.day.localeCompare(a.day));
      const recent = sorted
        .slice(0, MAX_CANCEL_ROWS)
        .map((r) => ({
          ref: r.ref,
          client: r.client,
          stage: r.stage,
          type: r.type,
          code: r.code || LEGACY_CANCEL_REASON_CODE,
          label: cancelReasonDef(r.code)?.ar || LEGACY_CANCEL_REASON_AR,
          note: r.note,
          summary: r.summary,
          date: r.day,
          by: r.by,
          requestedBy: r.requestedBy,
          approvedBy: r.approvedBy,
          cancelledBy: r.cancelledBy,
          cancellationMode: r.cancellationMode,
          lostValue: Math.round(r.lostValue),
          refunded: Math.round(r.refunded),
        }));

      return {
        total: rows.length,
        shopifyCount: rows.filter((r) => r.stage === 'shopify').length,
        transactionCount: rows.filter((r) => r.stage !== 'shopify').length,
        lostValue: Math.round(rows.reduce((s, r) => s + r.lostValue, 0)),
        refunded: Math.round(rows.reduce((s, r) => s + r.refunded, 0)),
        unspecified: rows.filter((r) => !r.code).length,
        avgHoursToCancel,
        ...productAnalysis,
        breakdown: [...analysisBuckets.values()],
        reasons,
        groups,
        series,
        recent,
        // Stated, never silent: the table says "showing 500 of 640" rather than presenting a
        // truncated list as if it were the whole period.
        recentTruncated: rows.length > MAX_CANCEL_ROWS,
        recentLimit: MAX_CANCEL_ROWS,
      };
    } catch (e) {
      // Same rule as buildStagnantStock: a reporting panel must never take the whole report down.
      console.error('[getReports] Error building cancellations report:', e);
      return empty;
    }
  }

  /**
   * Stock that did not move in the reporting period, and what it costs to hold it.
   *
   * The reports page used to answer "what isn't selling?" from `productProfits`, which is
   * accumulated from sold line items — so a product with zero sales could never appear in it.
   * The genuinely dead stock was structurally invisible, and the panel showed the ten
   * *least*-sold-but-still-sold products instead (usually ten identical bars of qty 1).
   *
   * The list therefore starts from inventory, not from sales. Stock is read through
   * `getInventory()` rather than recomputed here — it and `getAvailableQtyByProductCode` are
   * the only two places stock is derived, and a third would drift from both.
   *
   * @param salesTx sales in the selected period — decides what counts as "did not move".
   * @param allTx   every transaction, unfiltered — «آخر بيع» is a lifetime fact.
   */
  private async buildStagnantStock(
    salesTx: TransactionDocument[],
    allTx: TransactionDocument[],
  ): Promise<{
    items: Array<{
      code: string;
      name: string;
      stock: number;
      buyPrice: number;
      frozenValue: number;
      lastSale: string;
      daysSinceSale: number | null;
    }>;
    count: number;
    totalValue: number;
    neverSold: number;
  }> {
    const empty = { items: [], count: 0, totalValue: 0, neverSold: 0 };
    try {
      const inventory = await this.getInventory();

      const soldInPeriod = new Set<string>();
      salesTx.forEach((tx) =>
        tx.items.forEach((it) => {
          const code = String(it.code || '').trim();
          if (code && (Number(it.qty) || 0) > 0) soldInPeriod.add(code);
        }),
      );

      const lastSaleByCode: Record<string, string> = {};
      allTx.forEach((tx) => {
        if (tx.type !== 'مبيعات') return;
        const day = tx.date ? String(tx.date).split('T')[0] : '';
        if (!day) return;
        tx.items.forEach((it) => {
          const code = String(it.code || '').trim();
          if (!code) return;
          if (!lastSaleByCode[code] || day > lastSaleByCode[code]) {
            lastSaleByCode[code] = day;
          }
        });
      });

      // Both sides are plain YYYY-MM-DD, so Date.parse reads them as UTC midnight and the
      // difference is a whole number of days with no timezone drift.
      const todayMs = Date.parse(new Date().toISOString().slice(0, 10));
      const rows = inventory
        // Stock on hand is the whole point: a discontinued item at zero stock ties up no cash
        // and needs no decision. Inactive products are excluded for the same reason.
        .filter((p) => p.isActive !== false && p.current > 0)
        .filter((p) => !soldInPeriod.has(String(p.code || '').trim()))
        .map((p) => {
          const code = String(p.code || '').trim();
          const lastSale = lastSaleByCode[code] || '';
          const lastMs = lastSale ? Date.parse(lastSale) : NaN;
          return {
            code,
            name: p.name,
            stock: p.current,
            buyPrice: currentUnitCost(p) ?? 0, // خطوة 3: متوسط التكلفة (أو سعر الكارت لو لسه ماتحسبش)
            frozenValue: Math.round((p.current || 0) * (currentUnitCost(p) ?? 0)),
            lastSale,
            daysSinceSale: Number.isNaN(lastMs)
              ? null
              : Math.max(0, Math.round((todayMs - lastMs) / 86400000)),
          };
        })
        // Ordered by capital at risk, not by how long it sat: the decision the panel exists to
        // support is "which pile of dead stock do I clear first", and that is a money question.
        .sort((a, b) => b.frozenValue - a.frozenValue);

      return {
        items: rows.slice(0, 12),
        count: rows.length,
        totalValue: rows.reduce((s, r) => s + r.frozenValue, 0),
        neverSold: rows.filter((r) => !r.lastSale).length,
      };
    } catch (e) {
      // A reporting panel must never take the whole report down with it.
      console.error('[getReports] Error building stagnant stock:', e);
      return empty;
    }
  }

  /**
   * Daily-bucketed series of sales/purchases/profit between from..to (inclusive).
   * If from/to omitted, covers min..max of input transactions; empty if no data.
   */
  private buildDailySeries(
    salesTx: TransactionDocument[],
    pursTx: TransactionDocument[],
    from?: string,
    to?: string,
    supplierReturns: SupplierReturnOrderDocument[] = [],
  ): Array<{ date: string; sales: number; purchases: number; orders: number }> {
    const dayKey = (d: string | Date | undefined): string => {
      if (!d) return '';
      if (d instanceof Date) return d.toISOString().slice(0, 10);
      const s = String(d);
      return s.includes('T') ? s.slice(0, 10) : s.slice(0, 10);
    };
    const allKeys = [
      ...salesTx.map((t) => dayKey(t.date)),
      ...pursTx.map((t) => dayKey(t.date)),
      ...supplierReturns.map((r) => dayKey(r.returnDate)),
    ].filter(Boolean);
    if (!from && !to && allKeys.length === 0) return [];
    const minDay = from || allKeys.sort()[0];
    const maxDay = to || allKeys.sort().slice(-1)[0];
    if (!minDay || !maxDay) return [];

    const buckets: Record<string, { sales: number; purchases: number; orders: number }> = {};
    const start = new Date(minDay + 'T00:00:00.000Z');
    const end = new Date(maxDay + 'T00:00:00.000Z');
    // Cap series length at 366 days to keep payload bounded
    const MAX_DAYS = 366;
    let dayCount = 0;
    for (let d = new Date(start); d <= end && dayCount < MAX_DAYS; d.setUTCDate(d.getUTCDate() + 1)) {
      const k = d.toISOString().slice(0, 10);
      buckets[k] = { sales: 0, purchases: 0, orders: 0 };
      dayCount++;
    }
    salesTx.forEach((tx) => {
      const k = dayKey(tx.date);
      if (buckets[k]) {
        // Net of the invoice discount, like the sales KPI it sits beside.
        buckets[k].sales += invoiceNetSales(tx);
        buckets[k].orders += 1;
      }
    });
    pursTx.forEach((tx) => {
      const k = dayKey(tx.date);
      if (buckets[k]) {
        buckets[k].purchases += Number(tx.total) || 0;
      }
    });
    // Net settled supplier returns out of the day they were settled on, matching the headline KPI.
    // Clamped per-day: a return can be settled on a day with no purchases of its own, which would
    // otherwise render a negative bar.
    supplierReturns.forEach((r) => {
      const k = dayKey(r.returnDate);
      if (buckets[k]) {
        buckets[k].purchases = Math.max(
          0,
          buckets[k].purchases - (Number(r.total) || 0),
        );
      }
    });
    return Object.entries(buckets)
      .map(([date, v]) => ({ date, ...v }))
      .sort((a, b) => a.date.localeCompare(b.date));
  }

  private sumTransactionItemsLineTotal(tx: TransactionDocument): number {
    return Math.round(
      (tx.items || []).reduce(
        (sum, it) => sum + (Number(it.total) || 0),
        0,
      ),
    );
  }

  /**
   * مبلغ خصم الخزنة عند مرتجع: الأفضلية لـ total (استرجاع معتمد).
   * حركة استبدال تُنشأ بـ total=0 عمداً؛ الرد النقدي يمر عبر تحصيل الفرق أو مصروف.
   */
  private resolveReturnRefundVaultAmount(tx: TransactionDocument): number {
    const roundedTotal = Math.round(Number(tx.total) || 0);
    if (roundedTotal > 0) {
      return roundedTotal;
    }
    if (String(tx.notes || '').includes('استبدال')) {
      return 0;
    }
    const itemsTotal = Math.round(Number(tx.itemsTotal) || 0);
    if (itemsTotal > 0) {
      return itemsTotal;
    }
    return this.sumTransactionItemsLineTotal(tx);
  }

  private formatTxDateForVault(tx: TransactionDocument): string {
    const d = tx.date as string | Date | undefined;
    if (d == null || d === '') {
      return new Date().toISOString().split('T')[0];
    }
    if (d instanceof Date) {
      return d.toISOString().split('T')[0];
    }
    const s = String(d);
    return s.includes('T') ? s.split('T')[0] : s.slice(0, 10);
  }

  async applyPostDiscount(
    id: string,
    amount: number,
    vaultAccount: string,
    appliedBy: string,
    notes = '',
  ): Promise<TransactionDocument> {
    const tx = await this.transactionModel.findById(id).exec();
    if (!tx) throw new NotFoundException('المعاملة غير موجودة');
    if (tx.cancelled) throw new BadRequestException('لا يمكن تطبيق خصم على معاملة ملغية');
    if (tx.type !== 'مبيعات') throw new BadRequestException('الخصم البعدي يُطبَّق على فواتير المبيعات فقط');
    const discountAmount = Math.round(amount);
    if (discountAmount <= 0) throw new BadRequestException('مبلغ الخصم يجب أن يكون أكبر من صفر');
    
    // Check vault balance before applying discount
    await this.vaultService.assertSufficientBalance(vaultAccount, discountAmount);
    
    const historyEntry = {
      editedAt: new Date().toISOString(),
      editedBy: appliedBy,
      action: 'خصم بعدي',
      before: { discount: tx.discount, total: tx.total, remaining: tx.remaining },
      discountApplied: discountAmount,
      vaultAccount,
      notes,
    };
    tx.discount = Math.round((tx.discount || 0) + discountAmount);
    tx.total = Math.max(0, Math.round(tx.total - discountAmount));
    tx.remaining = Math.max(0, Math.round((tx.remaining || 0) - discountAmount));
    if (tx.remaining <= 0) tx.payStatus = 'مكتمل';
    tx.editHistory = [...(tx.editHistory || []), historyEntry];
    const saved = await tx.save();
    const txDate = this.formatTxDateForVault(tx);
    await this.vaultService.addSystemEntry(
      -discountAmount,
      vaultAccount,
      `خصم بعدي على فاتورة #${tx.ref || tx._id} — ${tx.client || ''}${notes ? ' — ' + notes : ''}`,
      txDate,
      'خصم بعدي',
      tx.ref || String(tx._id),
    );
    return saved;
  }

  /**
   * تصحيح خزنة عربون مُقيَّد بالفعل (مثال: سُجِّل على Instapay والصحيح فودافون كاش).
   *
   * يُنفَّذ كقيدين متقابلين — سحب من الخزنة القديمة وإيداع في الجديدة — لا بتعديل أو
   * حذف القيد الأصلي: القيد الأصلي دليل تدقيقي، والتحويل هو ما حدث فعلاً محاسبياً.
   * (وعملياً `VaultService.deleteLastEntryByRef` مقصورة على `تحصيل`/`مشتريات` ولا
   * تصل إلى قيود `ديبوزت مبيعات` أصلاً.)
   *
   * ⚠ ترتيب القيدين مقصود: السحب أولاً. `addSystemEntry` ترفض أي خصم يجعل رصيد
   * القطاع سالباً؛ فلو نُفِّذ الإيداع أولاً ثم فشل السحب لتضاعف المبلغ في الخزنتين.
   * بهذا الترتيب يفشل التحويل كاملاً قبل كتابة أي قيد.
   */
  private async transferDepositVaultSegment(
    tx: TransactionDocument,
    fromMethod: string,
    toMethod: string,
    amount: number,
    txDate: string,
    txRef: string,
    editedBy = '',
  ): Promise<void> {
    if (!(amount > 0) || !fromMethod || !toMethod || fromMethod === toMethod) return;
    // اسمان مختلفان قد يُحلّان لنفس القطاع (والمجهول يقع على 'cash')؛ عندها لا مال يتحرك.
    if (
      resolveVaultSegmentFromPaymentMethod(fromMethod) ===
      resolveVaultSegmentFromPaymentMethod(toMethod)
    ) {
      return;
    }
    const party = tx.client || '';
    const by = editedBy || 'مجهول';
    const isPurchase = tx.type === 'مشتريات';
    const kind = isPurchase ? 'عربون مشتريات' : 'عربون مبيعات';
    const entityCtx = isPurchase ? { supplier: party } : { customer: party };

    // A sale deposit came INTO the vault: the old vault gives it back, the new one receives it.
    // A purchase deposit went OUT of the vault: the new vault pays it, the old one gets it back.
    // Purchases used the sale direction — moving 2,000 from كاش to Instapay left كاش at −4,000 and
    // Instapay at +2,000 instead of 0 and −2,000. The withdrawal is always written first (see above).
    const outMethod = isPurchase ? toMethod : fromMethod;
    const inMethod = isPurchase ? fromMethod : toMethod;
    await this.vaultService.addSystemEntry(
      -amount,
      outMethod,
      `تصحيح خزنة ${kind} #${txRef} — ${party} | نقل ${isPurchase ? 'من' : 'إلى'}: ${isPurchase ? fromMethod : toMethod} | بواسطة: ${by}`,
      txDate,
      'تصحيح خزنة',
      txRef,
      entityCtx,
      by,
    );
    try {
      await this.vaultService.addSystemEntry(amount,inMethod,
        `تصحيح خزنة ${kind} #${txRef} — ${party} | نقل ${isPurchase ? 'إلى' : 'من'}: ${isPurchase ? toMethod : fromMethod} | بواسطة: ${by}`,
        txDate,'تصحيح خزنة',txRef,entityCtx,by);
    } catch(error) {
      await this.vaultService.addSystemEntry(amount,outMethod,
        `تراجع عن تصحيح خزنة ${kind} #${txRef} — تعذّر القيد في: ${inMethod}`,
        txDate,'تصحيح خزنة',txRef,entityCtx,by);
      throw error;
    }
  }

  private planDepositVaultCorrections(tx: TransactionDocument, dto: UpdateTransactionDto) {
    const input=dto.depositVaultCorrections || [];
    if (!Array.isArray(input)) throw new BadRequestException('بيانات خزن الدفعات غير صالحة');
    const allowed=['كاش','فودافون كاش','Instapay','تحويل بنكي','Paymob'];
    const lines=(tx.deposits || []).filter((d: any)=>d.source==='deposit-receipt' && !d.reversed && Number(d.amount)>0);
    const seen=new Set<string>();
    return input.flatMap(c=>{
      if (!c || !c.id || seen.has(c.id) || !allowed.includes(c.method)) throw new BadRequestException('حدّد دفعة صحيحة وخزنة معروفة دون تكرار');
      seen.add(c.id);
      const line=lines.find((d: any)=>d.id===c.id);
      if (!line || tx.cancelled) throw new BadRequestException('لا يمكن تعديل خزنة هذه الدفعة');
      // ⚠ A Paymob payment sits where Paymob put it (the Paymob vault segment, paid out to the bank later) —
      // never moved to another vault by hand, and nothing is moved INTO Paymob. A no-op «Paymob → Paymob» passes.
      if (line.method !== c.method && (/paymob/i.test(String(line.method)) || /paymob/i.test(String(c.method)))) {
        throw new BadRequestException('دفعة Paymob تبقى في خزنة Paymob — لا تُنقل إلى خزنة أخرى');
      }
      const snapshot=(tx.depositReceipts || []).find(r=>r.id===c.id);
      if (!snapshot || Math.abs(Number(snapshot.amount)-Number(line.amount))>.005 || snapshot.method!==line.method) throw new BadRequestException('بيانات الدفعة غير متطابقة — راجع سجل العربون');
      return line.method===c.method ? [] : [{id:c.id,from:line.method,to:c.method,amount:Number(line.amount)}];
    });
  }

  private async recordVaultForTransaction(
    tx: TransactionDocument,
    manualReceiptId?: string,
    context?: DatabaseWriteContext,
  ): Promise<void> {
    const purchaseEntry = (...args: Parameters<VaultService['addSystemEntry']>) => {
      if (context) args[9] = context;
      return this.vaultService.addSystemEntry(...args);
    };
    const txRef = tx.ref || String(tx._id);
    const txDate = this.formatTxDateForVault(tx);
    const emp = (tx as unknown as { employee?: string }).employee || '';
    const entityCtx = tx.client
      ? (tx.type === 'مشتريات' ? { supplier: tx.client } : { customer: tx.client })
      : undefined;
    if (tx.type === 'مبيعات' && (tx.deposit || 0) > 0) {
      const entry = await purchaseEntry(
        tx.deposit,
        tx.depMethod || 'كاش',
        `عربون مبيعات #${txRef} — ${tx.client || ''}`,
        txDate,
        'ديبوزت مبيعات',
        txRef,
        entityCtx,
        emp,
        manualReceiptId ? { receiptId: manualReceiptId, transactionId: String(tx._id) } : undefined,
      );
      if (manualReceiptId) {
        tx.depositReceipts = tx.depositReceipts.map(r => r.id === manualReceiptId ? { ...r, vaultTxNo: entry?.txNo || '' } : r);
        tx.deposits = tx.deposits.map(d => d.id === manualReceiptId ? { ...d, vaultTxNo: entry?.txNo || '' } : d);
        if (context) await tx.save({ session: context.session }); else await tx.save();
      }
      // If collected, also record the collected remaining
      if (
        tx.payStatus === 'مكتمل' &&
        tx.collectMethod &&
        (tx.deposit || 0) < (tx.total || 0)
      ) {
        const collectedAmount = (tx.total || 0) - (tx.deposit || 0);
        if (collectedAmount > 0) {
          await purchaseEntry(
            collectedAmount,
            tx.collectMethod,
            `تحصيل مُستعاد #${txRef} — ${tx.client || ''}`,
            txDate,
            'تحصيل',
            txRef,
            entityCtx,
            emp,
          );
        }
      }
    } else if (tx.type === 'مشتريات') {
      if (this.transactionAddsSupplierPurchases(tx)) {
        const depositPaid = Number(tx.deposit) || 0;
        if (depositPaid > 0) {
          await purchaseEntry(
            -depositPaid,
            tx.depMethod || 'كاش',
            `مشتريات #${txRef} — ${tx.client || ''}${depositPaid < (tx.total || 0) ? ' (عربون)' : ''}`,
            txDate,
            'مشتريات',
            txRef,
            entityCtx,
            emp,
          );
        }
        if (
          tx.payStatus === 'مكتمل' &&
          tx.collectMethod &&
          (tx.total || 0) > depositPaid
        ) {
          const remainingPaid = (tx.total || 0) - depositPaid;
          await purchaseEntry(
            -remainingPaid,
            tx.collectMethod,
            `دفع متبقي مشتريات #${txRef} — ${tx.client || ''}`,
            txDate,
            'دفع مشتريات',
            txRef,
            entityCtx,
            emp,
          );
        }
      } else {
        const refundAmount = this.resolveReturnRefundVaultAmount(tx);
        if (refundAmount <= 0) {
          return;
        }
        await this.vaultService.addSystemEntry(
          -refundAmount,
          tx.depMethod || 'كاش',
          `رد مرتجع للعميل #${txRef} — ${tx.client || ''}`,
          txDate,
          'رد مرتجع',
          txRef,
          entityCtx,
          emp,
        );
      }
    } else if (tx.type === 'مرتجع' || tx.type === 'مرتجع مبيعات') {
      const refundAmount = this.resolveReturnRefundVaultAmount(tx);
      if (refundAmount <= 0) {
        return;
      }
      await this.vaultService.addSystemEntry(
        -refundAmount,
        tx.depMethod || 'كاش',
        `رد مرتجع للعميل #${txRef} — ${tx.client || ''}`,
        txDate,
        'رد مرتجع',
        txRef,
        entityCtx,
        emp,
      );
    } else if (tx.type === 'مرتجع مشتريات') {
      const refundAmount = Number(tx.total) || 0;
      if (refundAmount <= 0) {
        return;
      }
      await this.vaultService.addSystemEntry(
        refundAmount,
        tx.depMethod || 'كاش',
        `رد مرتجع مشتريات #${txRef} — ${tx.client || ''}`,
        txDate,
        'مرتجع مشتريات',
        txRef,
        entityCtx,
        emp,
      );
    }
  }

  /**
   * Reverses all vault entries that were originally recorded for this transaction.
   * Used when archiving — so the vault balance is correctly adjusted back.
   */
  private async reverseVaultForTransaction(
    tx: TransactionDocument,
    reason: string,
  ): Promise<void> {
    const txRef = tx.ref || String(tx._id);
    const today = new Date().toISOString().split('T')[0];

    if (tx.cancelled) {
      // Cancelled transactions already had their deposit reversed — nothing to undo
      return;
    }

    if (tx.type === 'مبيعات') {
      const deposit = tx.deposit || 0;
      if (deposit > 0 && tx.depMethod) {
        await this.vaultService.addSystemEntry(
          -deposit,
          tx.depMethod,
          `${reason} — عكس عربون #${txRef} — ${tx.client || ''}`,
          today,
          'تجميد',
          txRef,
        );
      }
      // If already collected (remaining=0, مكتمل), also reverse the collected amount
      if (tx.payStatus === 'مكتمل' && tx.collectMethod) {
        // collected = total - deposit (what was paid at collect time)
        const collectedAmount = (tx.total || 0) - deposit;
        if (collectedAmount > 0) {
          await this.vaultService.addSystemEntry(
            -collectedAmount,
            tx.collectMethod,
            `${reason} — عكس تحصيل #${txRef} — ${tx.client || ''}`,
            today,
            'تجميد',
            txRef,
          );
        }
      }
    } else if (tx.type === 'مشتريات') {
      if (this.transactionAddsSupplierPurchases(tx)) {
        // Reverse deposit (upfront payment). 0 = nothing was paid upfront.
        const depositPaid = Number(tx.deposit) || 0;
        if (depositPaid > 0 && tx.depMethod) {
          await this.vaultService.addSystemEntry(
            depositPaid, // positive: reverses the negative deposit entry
            tx.depMethod,
            `${reason} — عكس مشتريات #${txRef} — ${tx.client || ''}`,
            today,
            'تجميد',
            txRef,
          );
        }
        // If remaining was already collected (paid to supplier), reverse that too
        if (
          tx.payStatus === 'مكتمل' &&
          tx.collectMethod &&
          (tx.total || 0) > depositPaid
        ) {
          const remainingPaid = (tx.total || 0) - depositPaid;
          await this.vaultService.addSystemEntry(
            remainingPaid, // positive: reverses the negative remaining-paid entry
            tx.collectMethod,
            `${reason} — عكس دفع متبقي مشتريات #${txRef} — ${tx.client || ''}`,
            today,
            'تجميد',
            txRef,
          );
        }
      } else {
        const refundAmount = this.resolveReturnRefundVaultAmount(tx);
        if (refundAmount > 0 && tx.depMethod) {
          await this.vaultService.addSystemEntry(
            refundAmount, // positive: reverses the negative refund entry
            tx.depMethod,
            `${reason} — عكس رد مرتجع #${txRef} — ${tx.client || ''}`,
            today,
            'تجميد',
            txRef,
          );
        }
      }
    } else if (tx.type === 'مرتجع' || tx.type === 'مرتجع مبيعات') {
      const refundAmount = this.resolveReturnRefundVaultAmount(tx);
      if (refundAmount > 0 && tx.depMethod) {
        await this.vaultService.addSystemEntry(
          refundAmount, // positive: reverses the negative refund entry
          tx.depMethod,
          `${reason} — عكس رد مرتجع #${txRef} — ${tx.client || ''}`,
          today,
          'تجميد',
          txRef,
        );
      }
    } else if (tx.type === 'مرتجع مشتريات') {
      const refundAmount = Number(tx.total) || 0;
      if (refundAmount > 0 && tx.depMethod) {
        await this.vaultService.addSystemEntry(
          -refundAmount, // negative: reverses the positive inflow entry
          tx.depMethod,
          `${reason} — عكس رد مرتجع مشتريات #${txRef} — ${tx.client || ''}`,
          today,
          'تجميد',
          txRef,
        );
      }
    }
  }

  // ─── Pick-Up Management ───────────────────────────────────────────────────

  /** Return all sales transactions eligible for pick-up tracking */
  async findPickupOrders() {
    return this.transactionModel
      .find({ type: 'مبيعات', cancelled: { $ne: true }, archived: { $ne: true } })
      .select(TransactionsService.LIST_EXCLUDED_FIELDS)
      .sort({ createdAt: -1 })
      .lean()
      .exec();
  }

  /**
   * Orders cancelled or archived AFTER the courier collected them. The board feeds leave
   * cancelled orders out, so a shipped day lost a parcel whenever one was cancelled later
   * (e.g. a failed delivery closed). The «تم الشحن» column adds these back so each day keeps
   * the number of parcels the courier actually took. Display only.
   */
  async findPickupShippedHistory() {
    return cachedRead('pickup-shipped-history', 3000, () => this.transactionModel
      .find({
        type: 'مبيعات',
        $and: [
          { $or: [{ cancelled: true }, { archived: true }] },
          { $or: [{ shippedAt: { $nin: [null, ''] } }, { bostaStatus: { $in: COURIER_HAS_PARCEL_STATUSES } }] },
        ],
      })
      .select(TransactionsService.PICKUP_WORKSPACE_EXCLUDED_FIELDS)
      .sort({ createdAt: -1 })
      .lean()
      .exec());
  }

  /** Smaller grouped-board feed; GET /pickup-orders remains unchanged. */
  async findPickupWorkspaceOrders() {
    return cachedRead('pickup-workspace', 3000, () => this.transactionModel
      .find({ type: 'مبيعات', cancelled: { $ne: true }, archived: { $ne: true } })
      .select(TransactionsService.PICKUP_WORKSPACE_EXCLUDED_FIELDS)
      .sort({ createdAt: -1 })
      .lean()
      .exec());
  }

  /** Generate a unified group reference: RRR-DDMON (e.g. 104-08MAY) */
  private genPickupRef(forDate?: string): string {
    const MONTHS = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
    const now = new Date();
    const parts = /^\d{4}-(\d{2})-(\d{2})$/.exec(forDate || '');
    const day = parts?.[2] || String(now.getDate()).padStart(2, '0');
    const month = MONTHS[parts ? Number(parts[1]) - 1 : now.getMonth()] || MONTHS[now.getMonth()];
    const rnd   = Math.floor(100 + Math.random() * 900);
    return `${rnd}-${day}${month}`;
  }

  /**
   * Move orders into Preparing state (entering a prep group).
   *
   * ⚠ The group's identity (note / shipCo / createdAt / createdBy) is stored on
   * every member row, so it is written ONLY when this call opens the group. An
   * order JOINING an existing group inherits what that group already carries.
   * Writing the caller's meta unconditionally is what the Shopify confirm
   * dialog's "add to this card" path would otherwise do on every order: a group
   * created as «مجموعة الأحمدي — شحن سريع» at 09:00 would lose its note and
   * report itself as created at the moment the newest order joined, because
   * that caller has no note to send and a fresh timestamp. The board reads
   * these fields off the first member row, so the whole card would be renamed.
   */
  async setPickupPreparing(
    ids: string[],
    by: string,
    prepRef: string,
    meta?: { note?: string; shipCo?: string; createdAt?: string; createdBy?: string },
  ): Promise<{ updated: number }> {
    const validIds = [...new Set(ids.filter(id => isValidObjectId(id)))];
    if (!validIds.length) return { updated: 0 };
    const now = new Date().toISOString().slice(0, 10);

    const pendingOrders = await this.transactionModel.find({
      _id: { $in: validIds }, type: 'مبيعات', cancelled: { $ne: true },
      pickupStatus: { $in: ['Pending', null] },
    }).select('_id').exec();
    if (pendingOrders.length !== validIds.length) {
      throw new BadRequestException('يجب أن تكون كل الطلبات في حالة معلّق قبل بدء التحضير');
    }

    // An existing member is the authority on the group's identity.
    const existing = prepRef
      ? await this.transactionModel
          .findOne({ pickupRef: prepRef, pickupStatus: 'Preparing' })
          .select('prepNote prepShipCo prepCreatedAt prepCreatedBy')
          .lean()
      : null;

    const groupMeta = existing
      ? {
          prepNote:      (existing as any).prepNote      || '',
          prepShipCo:    (existing as any).prepShipCo    || '',
          prepCreatedAt: (existing as any).prepCreatedAt || now,
          prepCreatedBy: (existing as any).prepCreatedBy || by,
        }
      : {
          prepNote:      meta?.note      || '',
          prepShipCo:    meta?.shipCo    || '',
          prepCreatedAt: meta?.createdAt || now,
          prepCreatedBy: meta?.createdBy || by,
        };

    const result = await this.transactionModel.updateMany(
      { _id: { $in: validIds }, type: 'مبيعات', cancelled: { $ne: true }, pickupStatus: { $in: ['Pending', null] } },
      {
        $set: {
          pickupStatus: 'Preparing',
          pickupRef: prepRef,
          prepChecked: false,
          ...groupMeta,
        },
        $push: { pickupHistory: { action: 'preparing', date: now, by, pickupRef: prepRef } },
      },
    );
    if (result.modifiedCount !== validIds.length) {
      throw new BadRequestException('تغيّرت حالة بعض الطلبات؛ حدّث الصفحة وحاول مرة أخرى');
    }
    if (result.modifiedCount === validIds.length) {
      this.emit('pickup:updated', { ids: validIds, action: 'preparing', pickupRef: prepRef, by, groupMeta });
      // One notification for the saved batch, including the full group size when joining it.
      if (this.notifications && prepRef) {
        try {
          const orderCount = await this.transactionModel.countDocuments({
            pickupRef: prepRef, pickupStatus: 'Preparing', type: 'مبيعات', cancelled: { $ne: true },
          });
          await notifyApproval(this.notifications,
            `prep-group:${prepRef}:${groupMeta.prepCreatedAt}:${[...validIds].sort().join(',')}`,
            prepRef, 'prep-group:' + prepRef,
            { actionKey: 'prep-group', status: 'approved', prepRef, orderCount, actorName: by });
        } catch { /* Preparation is committed; notification failures must not fail the batch. */ }
      }
    }
    return { updated: result.modifiedCount };
  }

  /**
   * Merge one preparation group into another (drag a prep card onto another).
   * Only orders still `Preparing` under `sourceRef` move; the client sends the ids
   * it saw, and the merge is refused if the source group changed since (an order
   * added, removed, moved to Ready). The target keeps its own identity (note,
   * carrier, creation time/by) — same rule as joining a group — and every moved
   * order keeps its own `prepChecked`, because the picking already happened.
   */
  async mergePrepGroups(
    sourceRef: string,
    targetRef: string,
    ids: string[],
    by: string,
    /** false = move only the chosen orders (multi-select in the prep window); they must all
     *  still be in the source group. true (the card drag) = the source must hold exactly `ids`. */
    wholeGroup = true,
  ): Promise<{ moved: number; pickupRef: string }> {
    const src = String(sourceRef || '').trim();
    const dst = String(targetRef || '').trim();
    if (!src || !dst) throw new BadRequestException('حدد مجموعتي التحضير');
    if (src === dst) throw new BadRequestException('لا يمكن دمج المجموعة في نفسها');
    const validIds = [...new Set((ids || []).map(String).filter(id => isValidObjectId(id)))];
    if (!validIds.length) throw new BadRequestException('المجموعة المسحوبة فارغة');

    const base = { type: 'مبيعات', cancelled: { $ne: true }, pickupStatus: 'Preparing' };
    const sourceNow = await this.transactionModel.find({ ...base, pickupRef: src }).select('_id').lean().exec();
    const sourceIds = new Set(sourceNow.map((o: any) => String(o._id)));
    if ((wholeGroup && sourceIds.size !== validIds.length) || validIds.some(id => !sourceIds.has(id))) {
      throw new ConflictException('تغيّرت المجموعة المسحوبة منذ فتح الصفحة؛ حدّث الصفحة وحاول مرة أخرى');
    }

    const target: any = await this.transactionModel.findOne({ ...base, pickupRef: dst })
      .select('prepNote prepShipCo prepCreatedAt prepCreatedBy').lean().exec();
    if (!target) throw new ConflictException('مجموعة التحضير المستهدفة لم تعد موجودة؛ حدّث الصفحة');

    const now = new Date().toISOString().slice(0, 10);
    const groupMeta = {
      prepNote: target.prepNote || '',
      prepShipCo: target.prepShipCo || '',
      prepCreatedAt: target.prepCreatedAt || now,
      prepCreatedBy: target.prepCreatedBy || by,
    };
    const result = await this.transactionModel.updateMany(
      { ...base, _id: { $in: validIds }, pickupRef: src },
      {
        $set: { pickupRef: dst, ...groupMeta },
        $push: { pickupHistory: { action: 'merge-prep', date: now, by, pickupRef: dst, fromRef: src } },
      },
    );
    if (result.modifiedCount !== validIds.length) {
      // Partial write: the orders that moved are already in the target, the rest stayed —
      // both are valid groups. Report it rather than pretend the merge was whole.
      this.emit('pickup:updated', { ids: validIds, action: 'merge-prep', pickupRef: dst, by, groupMeta, mergedFrom: src });
      throw new ConflictException('تم نقل بعض الطلبات فقط؛ حدّث الصفحة وراجع المجموعتين');
    }
    this.emit('pickup:updated', { ids: validIds, action: 'merge-prep', pickupRef: dst, by, groupMeta, mergedFrom: src });
    return { moved: result.modifiedCount, pickupRef: dst };
  }

  private static readonly READY_BASE = { type: 'مبيعات', cancelled: { $ne: true }, archived: { $ne: true }, pickupStatus: { $in: ['Ready', 'Picked-Up'] } };
  private static readonly READY_FIELDS = '_id ref pickupRef pickupStatus pickupDate bostaStatus bostaOrderId bostaTrackingNumber shippedAt shipCo carrierCode warehouseCode';

  /**
   * The one protection rule for moving ready orders into another ready group — used by the
   * card merge (`mergeReadyGroups`) AND the edit-run window (`addToPickupRun`), so the two
   * can never accept different moves. Throws when the target has no order still waiting,
   * or `readyMergeBlock` refuses (collected / carrier / warehouse / two pickup requests).
   */
  private async assertReadyMoveAllowed(source: any[], targetRef: string): Promise<{ target: any[]; pickupDate: string | null }> {
    const targetNow: any[] = await this.transactionModel.find({ ...TransactionsService.READY_BASE, pickupRef: targetRef })
      .select(TransactionsService.READY_FIELDS).lean().exec();
    const target = targetNow.filter(o => o.pickupStatus === 'Ready');
    if (!target.length) throw new ConflictException('المجموعة المستهدفة لم تعد جاهزة للشحن؛ حدّث الصفحة');
    const ids = [...source, ...target].map(o => String(o._id));
    const requests = (await this.transactionModel.db.collection('bostapickups')
      .find({ status: { $in: ['pending', 'created'] }, active: { $ne: false }, orderIds: { $in: ids } })
      .project({ _id: 1, orderIds: 1 }).toArray())
      .map((r: any) => ({ id: String(r._id), orderIds: (r.orderIds || []).map(String) }));
    const block = readyMergeBlock(source, target, requests, (o: any) => String(o.ref || o._id));
    if (block) throw new BadRequestException({ code: 'READY_MERGE_BLOCKED', reason: block.code, message: readyMergeBlockMessage(block) });
    return { target, pickupDate: target.map(o => o.pickupDate).find(Boolean) || null };
  }

  /**
   * Merge one «جاهز للشحن» group into another (drag a ready card onto another).
   * Only the grouping moves (`pickupRef`, and the target's `pickupDate`); the Bosta
   * shipment, the pickup-request membership, money and stock are untouched. Refused
   * when the source changed since the screen read it, or when the two groups could
   * not leave together (`readyMergeBlock`: collected, other carrier, other warehouse,
   * two different Bosta pickup requests).
   */
  async mergeReadyGroups(
    sourceRef: string,
    targetRef: string,
    ids: string[],
    by: string,
  ): Promise<{ moved: number; pickupRef: string; pickupDate: string | null }> {
    const src = String(sourceRef || '').trim();
    const dst = String(targetRef || '').trim();
    if (!src || !dst) throw new BadRequestException('حدد مجموعتي الشحن');
    if (src === dst) throw new BadRequestException('لا يمكن دمج المجموعة في نفسها');
    const validIds = [...new Set((ids || []).map(String).filter(id => isValidObjectId(id)))];
    if (!validIds.length) throw new BadRequestException('المجموعة المسحوبة فارغة');

    const base = TransactionsService.READY_BASE;
    const sourceNow: any[] = await this.transactionModel.find({ ...base, pickupRef: src }).select(TransactionsService.READY_FIELDS).lean().exec();
    const sourceIds = new Set(sourceNow.map(o => String(o._id)));
    if (sourceIds.size !== validIds.length || validIds.some(id => !sourceIds.has(id))) {
      throw new ConflictException('تغيّرت المجموعة المسحوبة منذ فتح الصفحة؛ حدّث الصفحة وحاول مرة أخرى');
    }
    const { pickupDate } = await this.assertReadyMoveAllowed(sourceNow, dst);
    const now = new Date().toISOString().slice(0, 10);
    const result = await this.transactionModel.updateMany(
      { ...base, pickupStatus: 'Ready', _id: { $in: validIds }, pickupRef: src },
      {
        $set: { pickupRef: dst, ...(pickupDate ? { pickupDate } : {}) },
        $push: { pickupHistory: { action: 'merge-ready', date: now, by, pickupRef: dst, fromRef: src } },
      },
    );
    this.emit('pickup:updated', { ids: validIds, action: 'merge-ready', pickupRef: dst, ...(pickupDate ? { pickupDate } : {}), by, mergedFrom: src });
    if (result.modifiedCount !== validIds.length) {
      throw new ConflictException('تم نقل بعض الطلبات فقط؛ حدّث الصفحة وراجع المجموعتين');
    }
    return { moved: result.modifiedCount, pickupRef: dst, pickupDate };
  }

  /**
   * Take orders out of a preparation group into a NEW group of their own
   * (right-click → «نقله لمجموعة تحضير جديدة»). The server names the new group
   * (same RRR-DDMON shape as the board, Cairo date) and never reuses a ref in use.
   * The source must keep at least one order — moving all of them is not a split.
   * Each order keeps its «prepared» tick; the new group inherits the carrier.
   */
  async splitPrepGroup(
    sourceRef: string,
    ids: string[],
    by: string,
  ): Promise<{ moved: number; pickupRef: string }> {
    const src = String(sourceRef || '').trim();
    if (!src) throw new BadRequestException('حدد مجموعة التحضير');
    const validIds = [...new Set((ids || []).map(String).filter(id => isValidObjectId(id)))];
    if (!validIds.length) throw new BadRequestException('اختر طلباً واحداً على الأقل');

    const base = { type: 'مبيعات', cancelled: { $ne: true }, pickupStatus: 'Preparing' };
    const members: any[] = await this.transactionModel.find({ ...base, pickupRef: src })
      .select('_id prepShipCo').lean().exec();
    const memberIds = new Set(members.map(o => String(o._id)));
    if (validIds.some(id => !memberIds.has(id))) {
      throw new ConflictException('الطلب لم يعد في هذه المجموعة؛ حدّث الصفحة وحاول مرة أخرى');
    }
    if (memberIds.size - validIds.length < 1) {
      throw new BadRequestException('لا يمكن نقل كل طلبات المجموعة إلى مجموعة جديدة');
    }

    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', day: '2-digit', month: 'short' })
      .formatToParts(new Date());
    const day = parts.find(p => p.type === 'day')?.value || '01';
    const mon = (parts.find(p => p.type === 'month')?.value || 'JAN').slice(0, 3).toUpperCase();
    let newRef = '';
    for (let attempt = 0; attempt < 12 && !newRef; attempt++) {
      const candidate = `${Math.floor(100 + Math.random() * 900)}-${day}${mon}`;
      if (!(await this.transactionModel.exists({ pickupRef: candidate }))) newRef = candidate;
    }
    if (!newRef) throw new ConflictException('تعذر إنشاء رقم مجموعة جديد؛ حاول مرة أخرى');

    const now = new Date().toISOString();
    const groupMeta = {
      prepNote: '',
      prepShipCo: members[0]?.prepShipCo || '',
      prepCreatedAt: now,
      prepCreatedBy: by,
    };
    const result = await this.transactionModel.updateMany(
      { ...base, _id: { $in: validIds }, pickupRef: src },
      {
        $set: { pickupRef: newRef, ...groupMeta },
        $push: { pickupHistory: { action: 'split-prep', date: now.slice(0, 10), by, pickupRef: newRef, fromRef: src } },
      },
    );
    this.emit('pickup:updated', { ids: validIds, action: 'split-prep', pickupRef: newRef, by, groupMeta, splitFrom: src });
    if (result.modifiedCount !== validIds.length) {
      throw new ConflictException('تم نقل بعض الطلبات فقط؛ حدّث الصفحة وراجع المجموعتين');
    }
    return { moved: result.modifiedCount, pickupRef: newRef };
  }

  /** Confirm pick-up for one or more transaction IDs — moves to Ready */
  async confirmPickup(ids: string[], by: string, date?: string, reuseOpenRun = false): Promise<{ updated: number; pickupRef: string; skipped?: Array<{ _id: string; ref: string; bostaStatus: string }> }> {
    const requestedIds = [...new Set(ids.filter(id => isValidObjectId(id)))];
    if (!requestedIds.length) return { updated: 0, pickupRef: '' };
    const foundOrders = await this.transactionModel.find({
      _id: { $in: requestedIds },
      type: 'مبيعات',
      cancelled: { $ne: true },
    }).select('_id ref pickupStatus prepChecked bostaStatus').exec();
    // ⚠ An order the courier already has (picked up … delivered) is never moved back to
    // «جاهز»: a prep group moved to Ready on Nov 23 carried orders Bosta had delivered on
    // Nov 21 into a new ready ticket (#3198). They are left out and named to the caller.
    const skipped = foundOrders.filter(o => courierHasParcel((o as any).bostaStatus))
      .map(o => ({ _id: String(o._id), ref: String((o as any).ref || ''), bostaStatus: String((o as any).bostaStatus || '') }));
    const skippedIds = new Set(skipped.map(o => o._id));
    const validIds = requestedIds.filter(id => !skippedIds.has(String(id)));
    if (!validIds.length) {
      throw new BadRequestException(`شركة الشحن استلمت هذه الطلبات بالفعل، فلا يمكن نقلها إلى الجاهز: ${skipped.map(o => '#' + o.ref).join('، ')}`);
    }
    const sourceOrders = foundOrders.filter(o => !skippedIds.has(String(o._id)));
    const allOrdersPrepared = sourceOrders.length === validIds.length && sourceOrders.every(order =>
      order.pickupStatus === 'Preparing' && order.prepChecked === true,
    );
    const allOrdersAlreadyReady = sourceOrders.length === validIds.length && sourceOrders.every(order =>
      order.pickupStatus === 'Ready' || order.pickupStatus === 'Picked-Up',
    );
    // A prep group where some orders were handed to Bosta from the workspace:
    // createOrder already moved those to Ready, the rest are prepared. Every
    // order is still either prepared or ready — move them as one run.
    const isPrepared = (o: any) => o.pickupStatus === 'Preparing' && o.prepChecked === true;
    const isReady = (o: any) => o.pickupStatus === 'Ready' || o.pickupStatus === 'Picked-Up';
    const mixedPreparedAndReady = !allOrdersPrepared && !allOrdersAlreadyReady
      && sourceOrders.length === validIds.length && sourceOrders.every(o => isPrepared(o) || isReady(o));
    if (!allOrdersPrepared && !allOrdersAlreadyReady && !mixedPreparedAndReady) {
      throw new BadRequestException('لا يمكن نقل الطلب إلى الجاهز قبل نقله للتحضير وإكمال تحضيره');
    }
    const now = date || new Date().toISOString().slice(0, 10);
    // A pickup date has one active Ready ticket. Continue that ticket when it
    // already has ready orders; otherwise open a new date-stamped ticket.
    const openRun = reuseOpenRun ? await this.transactionModel.findOne({
      type: 'مبيعات',
      cancelled: { $ne: true },
      pickupStatus: { $in: ['Ready', 'Picked-Up'] },
      pickupDate: now,
      pickupRef: { $nin: ['', null] },
    }).sort({ createdAt: -1, _id: -1 }).select('pickupRef').exec() : null;
    const batchRef = openRun?.pickupRef || this.genPickupRef(now);
    const historyEntry = { action: 'ready', date: now, by, pickupRef: batchRef };
    const result = await this.transactionModel.updateMany(
      {
        _id: { $in: validIds }, type: 'مبيعات', cancelled: { $ne: true },
        bostaStatus: { $nin: COURIER_HAS_PARCEL_STATUSES },
        ...(mixedPreparedAndReady
          ? { $or: [{ pickupStatus: 'Preparing', prepChecked: true }, { pickupStatus: { $in: ['Ready', 'Picked-Up'] } }] }
          : {
            pickupStatus: allOrdersPrepared ? 'Preparing' : { $in: ['Ready', 'Picked-Up'] },
            ...(allOrdersPrepared ? { prepChecked: true } : {}),
          }),
      },
      {
        $set: { pickupStatus: 'Ready', pickupDate: now, pickupBy: by, pickupRef: batchRef },
        $push: { pickupHistory: historyEntry },
      },
    );
    if (result.modifiedCount === validIds.length) {
      this.emit('pickup:updated', { ids: validIds, action: 'ready', pickupRef: batchRef, pickupDate: now });
    }

    return { updated: result.modifiedCount, pickupRef: batchRef, ...(skipped.length ? { skipped } : {}) };
  }

  /** Undo pick-up for one or more transaction IDs — reverts Ready or Preparing → Pending */
  async undoPickup(ids: string[], by: string, actorId?: string, sourceRef?: string): Promise<{ updated: number }> {
    const validIds = [...new Set(ids.filter(id => isValidObjectId(id)))];
    if (!validIds.length) return { updated: 0 };
    const changed = await resetPickupPreparation(this.transactionModel, validIds, by, actorId, sourceRef);
    if (changed.length) this.emit('pickup:updated', { ids: changed, action: 'undo', scansReset: true });
    return { updated: changed.length };
  }

  /** Return a Ready ticket without changing scans, unit assignments or preparation checks. */
  async returnPickupToPreparing(ids: string[], by: string, actorId: string, prepRef: string,
    meta?: { note?: string; shipCo?: string; sourceRef?: string; joinExisting?: boolean }): Promise<{ updated: number }> {
    const validIds = [...new Set((ids || []).filter(id => isValidObjectId(id)))];
    if (!validIds.length || validIds.length !== ids.length || !String(prepRef || '').trim()) {
      throw new BadRequestException('Valid orders and a preparation reference are required');
    }
    const now = new Date().toISOString();
    const newGroupMeta = { prepNote: meta?.note || '', prepShipCo: meta?.shipCo || '', prepCreatedAt: now, prepCreatedBy: by };
    let groupMeta = { ...newGroupMeta };
    const session = await this.transactionModel.db.startSession();
    let changed: string[] = [];
    try {
      await session.withTransaction(async () => {
        changed = [];
        const orders = await this.transactionModel.find({ _id: { $in: validIds }, type: 'مبيعات',
          cancelled: { $ne: true }, archived: { $ne: true }, pickupStatus: { $in: ['Ready', 'Picked-Up'] },
        }).session(session).lean();
        if (orders.length !== validIds.length || (meta?.sourceRef !== undefined && orders.some(o =>
          (o.pickupRef || `noref-${o._id}`) !== meta.sourceRef))) {
          throw new ConflictException('تم تغيير المجموعة أو إرجاعها بالفعل بواسطة موظف آخر. تم تحديث القائمة؛ راجع مكان الطلبات الحالي.');
        }
        if (orders.length !== validIds.length || orders.some(o => o.shippedAt || o.deliveredAt ||
          (o.bostaStatus && !['CREATED', 'VALIDATION_ERROR', 'DELETED'].includes(o.bostaStatus)))) {
          throw new BadRequestException('Some orders are no longer awaiting courier pickup. Refresh and try again.');
        }
        const target = await this.transactionModel.findOne({ type: 'مبيعات', pickupRef: prepRef.trim(),
          pickupStatus: 'Preparing', cancelled: { $ne: true }, archived: { $ne: true },
        }).session(session).lean();
        if (meta?.joinExisting && !target) throw new ConflictException('مجموعة التحضير المختارة لم تعد متاحة. حدّث القائمة واختر مجموعة أخرى.');
        groupMeta = target ? { prepNote: target.prepNote || '', prepShipCo: target.prepShipCo || '',
          prepCreatedAt: target.prepCreatedAt || now, prepCreatedBy: target.prepCreatedBy || by } : { ...newGroupMeta };
        if (target) await this.transactionModel.updateOne({ _id: target._id }, { $inc: { unitTrackingRevision: 1 } }, { session });
        const result = await this.transactionModel.updateMany({ _id: { $in: validIds } }, {
          $set: { pickupStatus: 'Preparing', pickupRef: prepRef.trim(), pickupDate: null, pickupBy: null, ...groupMeta },
          $push: { pickupHistory: { action: 'preparing', date: now, by,
            pickupRef: prepRef.trim(), note: 'Returned to preparation; existing scans and piece identities preserved' } },
        }, { session });
        if (result.modifiedCount !== validIds.length) throw new BadRequestException('Some orders changed. Refresh and try again.');
        changed = validIds;
      });
    } finally { await session.endSession(); }
    if (changed.length) this.emit('pickup:updated', { ids: changed, action: 'preparing', preparationPreserved: true,
      pickupRef: prepRef.trim(), pickupDate: null, pickupBy: null, by, groupMeta });
    return { updated: changed.length };
  }

  /**
   * Move selected Ready orders into another active pickup run (the edit-run window).
   * Same protection as the card merge (`assertReadyMoveAllowed`). It used to accept
   * `Picked-Up` orders and write them back to `Ready`, and to answer every refusal with
   * `{updated: 0}`; now only orders still waiting move, and a refusal says why.
   */
  async addToPickupRun(idsInput: string | string[], pickupRef: string, by: string, date?: string): Promise<{ updated: number }> {
    const ids = [...new Set((Array.isArray(idsInput) ? idsInput : [idsInput]).map(String).filter(id => isValidObjectId(id)))];
    const dst = String(pickupRef || '').trim();
    if (!ids.length || !dst) return { updated: 0 };
    const base = TransactionsService.READY_BASE;
    const source: any[] = await this.transactionModel.find({ ...base, _id: { $in: ids } }).select(TransactionsService.READY_FIELDS).lean().exec();
    if (source.length !== ids.length) throw new ConflictException('بعض الطلبات لم تعد جاهزة للشحن؛ حدّث الصفحة وحاول مرة أخرى');
    if (source.some(o => o.pickupRef === dst)) throw new BadRequestException('بعض الطلبات موجودة بالفعل في هذه المجموعة');
    const { pickupDate } = await this.assertReadyMoveAllowed(source, dst);
    const now = pickupDate || date || new Date().toISOString().slice(0, 10);
    const result = await this.transactionModel.updateMany(
      { ...base, pickupStatus: 'Ready', _id: { $in: ids }, pickupRef: { $ne: dst } },
      {
        $set: { pickupDate: now, pickupBy: by, pickupRef: dst },
        $push: { pickupHistory: { action: 'ready_transfer', date: now, by, pickupRef: dst } },
      },
    );
    if (result.modifiedCount) this.emit('pickup:updated', { ids, action: 'ready', pickupRef: dst, pickupDate: now });
    if (result.modifiedCount !== ids.length) throw new ConflictException('تم نقل بعض الطلبات فقط؛ حدّث الصفحة وراجع المجموعتين');
    return { updated: result.modifiedCount };
  }

  /** Mark pick-up orders as delivered — called only when Bosta/manual delivery
   *  confirms the shipment actually arrived. Accepts either 'Ready' or 'Shipped'
   *  as the prior state — a normal Bosta-tracked order is 'Shipped' by the time
   *  Bosta reports DELIVERED, not still 'Ready'. Payment status must never drive
   *  this transition — a fully-paid order can still be sitting unshipped. */
  async markPickupDelivered(id: string, by: string): Promise<void> {
    const now = new Date().toISOString().slice(0, 10);
    await this.transactionModel.updateOne(
      { _id: id, pickupStatus: { $in: ['Ready', 'Picked-Up', 'Shipped'] } },
      {
        $set: { pickupStatus: 'Delivered' },
        $push: { pickupHistory: { action: 'delivered', date: now, by } },
      },
    );
    this.emit('pickup:updated', { ids: [id], action: 'delivered' });
  }

  /** Toggle the per-order preparation tick inside a prep group */
  async setPrepChecked(id: string, prepChecked: boolean, by: string, reason = ''): Promise<{ ok: boolean; updated: number }> {
    if (!isValidObjectId(id) || typeof prepChecked !== 'boolean') return { ok: false, updated: 0 };
    if (!prepChecked && !reason.trim()) throw new BadRequestException('سبب التراجع عن التجهيز مطلوب');
    const now = new Date().toISOString();
    const trackingRevision = prepChecked ? await this.assertTrackedPickupPrepared(id) : null;
    const result = await this.transactionModel.updateOne(
      { _id: id, pickupStatus: 'Preparing', cancelled: { $ne: true }, prepChecked: { $ne: prepChecked },
        'afterSales.shipmentPending': { $ne: true },
        ...(trackingRevision == null ? {} : { $or: [{ unitTrackingRevision: trackingRevision }, { unitTrackingRevision: { $exists: false } }] }) },
      {
        $set: { prepChecked },
        ...(trackingRevision == null ? {} : { $inc: { unitTrackingRevision: 1 } }),
        $push: { pickupHistory: { action: prepChecked ? 'prep-check' : 'prep-check-undo', date: now, by, prepChecked, ...(reason.trim() ? { note: reason.trim().slice(0, 300) } : {}) } },
      },
    );
    if (!result.modifiedCount) return { ok: false, updated: 0 };
    const tx = await this.transactionModel.findById(id).select('pickupRef pickupHistory prepChecked').lean();
    this.emit('pickup:updated', {
      ids: [id], action: 'prepCheck', prepChecked,
      pickupRef: tx?.pickupRef || null,
      pickupHistory: tx?.pickupHistory || [],
    });
    return { ok: true, updated: result.modifiedCount };
  }

  async ackPrepEditNotice(id: string, noticeId: string, by: string) {
    if (!isValidObjectId(id) || !noticeId) throw new BadRequestException('طلب غير صالح');
    // Conditional on the same notice: a newer edit that arrived meanwhile stays on screen.
    const result = await this.transactionModel.updateOne({ _id: id, 'prepEditNotice.id': noticeId },
      { $set: { prepEditNotice: null }, $push: { pickupHistory: { action: 'edit-during-prep-ack', date: new Date().toISOString(), by } } });
    if (result.modifiedCount) this.emit('tx:updated', { _id: id, action: 'prep-edit-ack' });
    return { ok: true, cleared: result.modifiedCount === 1 };
  }

  notifyPickingReopened(id: string, pickupRef: string | null, pickupHistory: any[]) {
    this.emit('pickup:updated', { ids: [id], action: 'prepCheck', prepChecked: false, pickupRef, pickupHistory });
  }

  notifyPickingPrepared(id: string, pickupRef: string | null, pickupHistory: any[]) {
    this.emit('pickup:updated', { ids: [id], action: 'prepCheck', prepChecked: true, pickupRef, pickupHistory });
  }

  private async assertTrackedPickupPrepared(id: string): Promise<number | null> {
    const db = this.transactionModel.db;
    if (!db || typeof db.collection !== 'function') return null;
    const sale: any = await this.transactionModel.findById(id).select('items pickupStatus cancelled archived unitTrackingRevision pickingExceptions').lean();
    if (!sale || sale.pickupStatus !== 'Preparing' || sale.cancelled || sale.archived) return null;
    const products = await db.collection('products').find({}, { projection: { _id: 1, code: 1 } }).toArray();
    const units = db.collection('inventoryunits');
    for (const line of sale.items || []) {
      const matches = products.filter((product: any) => String(product.code || '').trim() === String(line.code || '').trim());
      const skipped = pickingExceptions(sale, line).length;
      const qty = Number(line.qty) || 0;
      if (!Number.isSafeInteger(qty) || qty <= 0) throw new BadRequestException('Invalid preparation quantity');
      if (skipped === qty) {
        const assigned = await units.countDocuments({ 'assignment.transactionId': String(sale._id), 'assignment.lineId': line.lineId, status: { $in: ['reserved', 'picking', 'prepared'] } });
        if (assigned) throw new BadRequestException('Scanned/assigned units and damaged-label exceptions exceed the required quantity');
        continue;
      }
      if (matches.length !== 1) throw new BadRequestException(`Scan or record a damaged-label exception for every piece of ${line.code || line.name} before completing preparation`);
      const productId = String(matches[0]._id), transactionId = String(sale._id), lineId = String(line.lineId || '');
      const [available, assigned] = await Promise.all([
        units.countDocuments({ productId, status: 'available', assignment: null }),
        lineId ? units.countDocuments({ productId, 'assignment.transactionId': transactionId, 'assignment.lineId': lineId,
          status: { $in: ['reserved', 'picking', 'prepared'] } }) : Promise.resolve(0),
      ]);
      const trackedCapacity = available + assigned + skipped;
      if (!lineId || trackedCapacity < qty) throw new BadRequestException(`Barcode identity coverage is incomplete for ${line.code}; reconcile unit identities before preparing this order`);
      const prepared = await units.countDocuments({ productId, 'assignment.transactionId': transactionId, 'assignment.lineId': lineId, status: 'prepared' });
      if (prepared + skipped !== qty) throw new BadRequestException(`Scan and prepare all ${qty} identified units for ${line.code}, or record a damaged-label exception, before marking the order ready`);
    }
    return Number(sale.unitTrackingRevision) || 0;
  }

  /** Revert delivered → Ready when payment is reversed */
  async revertPickupDelivered(id: string, by: string): Promise<void> {
    const now = new Date().toISOString().slice(0, 10);
    await this.transactionModel.updateOne(
      { _id: id, pickupStatus: 'Delivered' },
      {
        $set: { pickupStatus: 'Ready' },
        $push: { pickupHistory: { action: 'revert-delivered', date: now, by } },
      },
    );
    this.emit('pickup:updated', { ids: [id], action: 'revert-delivered' });
  }

  /**
   * إصلاح بأثر رجعي لـ`items[].imageUrl` على المعاملات القديمة.
   *
   * كل سطر اتخزن قبل ما `TransactionItemDto.imageUrl` يتعرّف اتكتب من غير صورة،
   * لأن الـValidationPipe (`whitelist:true`) كان بيشيل الحقل في صمت وهو في طريقه
   * من الـfrontend/Shopify للـschema. الـDTO اتصلّح، بس ده بيغطي الجديد بس —
   * المعاملات المكتوبة قبل كده لسه فاضية والفواتير بتاعتها بتعرض أيقونة بديلة.
   *
   * المطابقة بـ`productId` الأول وبعدين بـ`code`:
   * - `productId` هو الرابط الحقيقي، وهو المكتوب على السطر ساعة البيع.
   * - `code` هو الاحتياطي للسطور القديمة اللي اتخزنت من غير `productId`
   *   (وأي سطر Shopify كوده `SHOPIFY` لأن الـSKU مامتطابقش).
   *
   * ⚠ **بنملا الفاضي بس — مابنستبدلش صورة موجودة.** الصورة المتخزنة على
   * المعاملة هي صورة المنتج **وقت البيع**؛ لو منتج اتغيّرت صورته بعد كده،
   * الكتابة فوقها بتزوّر شكل فاتورة اتطبعت واتسلّمت للعميل خلاص.
   *
   * `dryRun` افتراضياً true زي `backfillMissingSaleMovements` — لازم تبعت
   * `{"dryRun": false}` عشان يكتب فعلياً. آمن للتكرار: تشغيلة تانية بتلاقي
   * الحقول اتملت وبتتخطاها.
   */
  async backfillItemImages(
    dryRun = true,
  ): Promise<{
    dryRun: boolean;
    scanned: number;
    txUpdated: number;
    linesFilled: number;
    linesUnmatched: number;
    unmatched: string[];
    returnRequestsUpdated: number;
    supplierReturnsUpdated: number;
  }> {
    const products = await this.productsService.findAll();

    // فهرسين: بالـid وبالكود. الكود بيتقارن lowercase عشان اختلاف حالة الحروف
    // في سطور Shopify القديمة مايمنعش المطابقة.
    const byId = new Map<string, string>();
    const byCode = new Map<string, string>();
    for (const p of products) {
      const img = String((p as any).imageUrl || '').trim();
      if (!/^https?:\/\//i.test(img)) continue;
      byId.set(String((p as any)._id), img);
      const code = String((p as any).code || '').trim().toLowerCase();
      if (code) byCode.set(code, img);
    }

    const txs = await this.transactionModel.find({}).lean();

    let txUpdated = 0;
    let linesFilled = 0;
    let linesUnmatched = 0;
    const unmatched = new Set<string>();

    // نفس المنطق بيتطبق على 3 مجموعات، فاتعمل مرة واحدة: أي اختلاف بينهم
    // معناه إن فاتورة ومرتجعها يعرضوا صور مختلفة لنفس الصنف.
    const fillDoc = (doc: any): any[] | null => {
      const items = Array.isArray(doc.items) ? doc.items : [];
      if (!items.length) return null;

      let touched = false;
      const nextItems = items.map((it: any) => {
        // موجودة بالفعل → سيبها زي ما هي (شوف التحذير فوق).
        if (String(it?.imageUrl || '').trim()) return it;

        const img =
          byId.get(String(it?.productId || '')) ||
          byCode.get(String(it?.code || '').trim().toLowerCase()) ||
          '';

        if (!img) {
          linesUnmatched++;
          unmatched.add(String(it?.code || it?.name || '؟'));
          return it;
        }

        linesFilled++;
        touched = true;
        return { ...it, imageUrl: img };
      });

      return touched ? nextItems : null;
    };

    for (const tx of txs as any[]) {
      const nextItems = fillDoc(tx);
      if (!nextItems) continue;
      txUpdated++;
      if (!dryRun) {
        await this.transactionModel.updateOne(
          { _id: tx._id },
          { $set: { items: nextItems } },
        );
      }
    }

    // طلبات مرتجع العملاء — بتتنسخ حرفياً على معاملة الـ'مرتجع' وقت الاعتماد
    // (`items: ret.items`)، فطلب معتمد قبل الإصلاح لسه سطوره فاضية.
    let returnRequestsUpdated = 0;
    const rrs = await this.returnRequestModel.find({}).lean();
    for (const rr of rrs as any[]) {
      const nextItems = fillDoc(rr);
      if (!nextItems) continue;
      returnRequestsUpdated++;
      if (!dryRun) {
        await this.returnRequestModel.updateOne(
          { _id: rr._id },
          { $set: { items: nextItems } },
        );
      }
    }

    // مرتجعات الموردين — نفس الحكاية عبر معاملة 'مرتجع مشتريات'.
    let supplierReturnsUpdated = 0;
    const srs = await this.supplierReturnModel.find({}).lean();
    for (const sr of srs as any[]) {
      const nextItems = fillDoc(sr);
      if (!nextItems) continue;
      supplierReturnsUpdated++;
      if (!dryRun) {
        await this.supplierReturnModel.updateOne(
          { _id: sr._id },
          { $set: { items: nextItems } },
        );
      }
    }

    this.logger.log(
      `[backfillItemImages] dryRun=${dryRun} scanned=${txs.length} txUpdated=${txUpdated} ` +
        `returnRequests=${returnRequestsUpdated} supplierReturns=${supplierReturnsUpdated} ` +
        `linesFilled=${linesFilled} linesUnmatched=${linesUnmatched}`,
    );

    return {
      dryRun,
      scanned: txs.length,
      txUpdated,
      returnRequestsUpdated,
      supplierReturnsUpdated,
      linesFilled,
      linesUnmatched,
      // الأصناف اللي مالقيناش لها صورة — بالاسم، عشان تتراجع يدوي بدل ما تختفي في صمت.
      unmatched: [...unmatched].slice(0, 50),
    };
  }

  /**
   * خطوة 1 من خطة تصحيح الربح: تثبيت تكلفة كل سطر بيع قديم بسعر الشراء الحالي في الكارت.
   *
   * - نفس قاعدة التقارير بالظبط: المنتج بالكود، وأول منتج يطابق يكسب (`products.find`)،
   *   فالأرقام الظاهرة ماتتغيرش.
   * - بيشمل الملغي والمؤرشف (لو اتسترجع يلاقي تكلفته)، وسطور طلبات المرتجع
   *   (`computeReturnedProfitLoss` بيقراها).
   * - السطر المتثبّت مايتلمسش، فالتشغيل آمن للتكرار. السطر اللي منتجه مش موجود يفضل
   *   من غير تثبيت ويتبلّغ بالكود.
   * - الكتابة مشروطة إن السطور ماتغيرتش من وقت القراءة؛ اللي اتغيّر يتعدّ ويتساب للتشغيلة الجاية.
   * - dryRun افتراضيًا true.
   */
  /**
   * خطوة 4: ملء أسعار الموردين من فواتير الشراء القديمة، من الأقدم للأحدث (فآخر فاتورة تكسب).
   * المورد بيتطابق بنفس قاعدة دفتر المورد: `supplierId` لو موجود، وإلا الاسم بالظبط
   * (بدون فرق حروف كبيرة/صغيرة). الفاتورة اللي اسمها مايطابقش أي مورد بتتساب وتتبلّغ —
   * مفيش تخمين. dryRun افتراضيًا true.
   */
  async backfillSupplierPrices(dryRun = true) {
    const purchases = await this.transactionModel
      .find({ type: 'مشتريات', cancelled: { $ne: true }, archived: { $ne: true } })
      .sort({ date: 1, createdAt: 1 }).exec();
    const stats = { dryRun, invoices: 0, matchedById: 0, matchedByName: 0, unmatched: 0, linesWritten: 0, skippedOlder: 0,
      unmatchedNames: [] as string[], unmatchedCodes: [] as string[] };
    const names = new Set<string>(), codes = new Set<string>();
    for (const tx of purchases) {
      if (!this.transactionAddsSupplierPurchases(tx)) continue;
      stats.invoices++;
      const supplierId = await this.resolveSupplierIdForLedger(tx.supplierId, tx.client || '');
      if (!supplierId) { stats.unmatched++; names.add(String(tx.client || '—')); continue; }
      if (tx.supplierId) stats.matchedById++; else stats.matchedByName++;
      const r = await this.productSuppliers?.recordPurchase(tx.toObject(), supplierId, tx.client || '', 'استيراد من الفواتير', dryRun);
      if (r) { stats.linesWritten += r.written; stats.skippedOlder += r.skippedOlder; r.unmatched.forEach((c) => codes.add(c)); }
    }
    stats.unmatchedNames = [...names];
    stats.unmatchedCodes = [...codes].slice(0, 100);
    this.logger.log(`[backfillSupplierPrices] ${JSON.stringify({ ...stats, unmatchedNames: stats.unmatchedNames.length })}`);
    return stats;
  }

  /** سعر التكلفة الحالي لكل كود — نفس المصدر اللي التقارير بتستخدمه للسطر الغير مثبّت. */
  async currentUnitCosts(): Promise<Map<string, number>> {
    const products = await this.productsService.findAll();
    const map = new Map<string, number>();
    for (const p of products) if (!map.has(p.code)) map.set(p.code, currentUnitCost(p as any) ?? 0);
    return map;
  }

  /**
   * Shipping-discount reclassification (Nov 13, 2026) — shipping-discount-correction.ts.
   * Dry run by default: returns the full plan and writes nothing. Writing needs dryRun:false, a
   * runId and the owner's approval note; cancelled sales are written only when named.
   */
  async correctShippingDiscounts(opts: { dryRun?: boolean; runId?: string; approvalNote?: string; onlyTxIds?: string[]; approveCancelledIds?: string[]; excludeTxIds?: string[] }, by: string) {
    const db = this.transactionModel.db;
    const plan = buildCorrectionPlan(await loadCorrectionInputs(db), db.name);
    if (opts.dryRun !== false) return { dryRun: true, plan };
    if (!String(opts.approvalNote || '').trim()) throw new BadRequestException('اكتب مرجع موافقة المالك على تقرير الـ Dry Run');
    if (!plan.checks.every((c) => c.pass)) throw new BadRequestException('فحوصات الخطة لم تنجح — لن يُكتب شيء');
    if (!Array.isArray(opts.onlyTxIds) || !opts.onlyTxIds.length) throw new BadRequestException('أرسل القائمة المعتمدة بالضبط (onlyTxIds) من تقرير الموافقة');
    const result = await applyCorrectionPlan(db, plan, { runId: String(opts.runId || ''), approvedBy: `${by} — ${String(opts.approvalNote).trim()}`,
      onlyTxIds: opts.onlyTxIds, approveCancelledIds: opts.approveCancelledIds || [], excludeTxIds: opts.excludeTxIds || [] });
    return { dryRun: false, result };
  }

  async rollbackShippingDiscountCorrection(runId: string, by: string) {
    if (!String(runId || '').trim()) throw new BadRequestException('runId مطلوب');
    return rollbackCorrection(this.transactionModel.db, String(runId), by);
  }

  /**
   * Two board facts that must come from Bosta, fixed together (courier-collected.util):
   *  - kind 'stage': Bosta picked up / delivered the order while the board still shows it
   *    in «معلّق» / «قيد التجهيز» / «جاهز» (the sync used to promote only from Ready) →
   *    «تم الشحن» under its collection day.
   *  - kind 'date': already shipped, but shippedAt (when we first heard) falls on another
   *    day than Bosta's own pickup time → corrected, so the shipped card shows the day the
   *    courier collected it. Cancelled/archived orders included — they stay in that day.
   * Board fields only: no money, stock, pieces or carrier call. Dry run unless dryRun=false;
   * each write is conditional on the order being unchanged since the read.
   */
  async repairCourierCollectedBoard(dryRun = true, by = 'system'): Promise<{
    dryRun: boolean;
    found: number;
    moved: number;
    orders: Array<{ _id: string; ref: string; kind: 'stage' | 'date' | 'exchange-date'; bostaStatus: string; from: string; fromRef: string; toRef: string; fromDay: string; toDay: string; shippedAt: string; cancelled: boolean; moved?: boolean }>;
  }> {
    const rows = await this.transactionModel.find({
      type: 'مبيعات',
      bostaStatus: { $in: COURIER_HAS_PARCEL_STATUSES },
    }).select('_id ref type cancelled archived pickupStatus pickupRef bostaStatus shipCo shippedAt deliveredAt bostaRawResponse.collectedFromBusiness bostaRawResponse.timeline bostaRawResponse.data.collectedFromBusiness bostaRawResponse.data.timeline').lean().exec();
    const now = new Date().toISOString();
    const orders: any[] = [];
    let moved = 0;
    for (const tx of rows as any[]) {
      let kind: 'stage' | 'date';
      let update: Record<string, any>;
      if (courierCollectedButOnBoard(tx)) {
        kind = 'stage';
        update = courierCollectedUpdate(tx, tx.bostaStatus, tx.bostaRawResponse, now);
      } else {
        kind = 'date';
        update = collectedDateCorrection(tx, tx.bostaRawResponse);
      }
      if (!Object.keys(update).length) continue;
      const row: any = {
        _id: String(tx._id), ref: String(tx.ref || ''), kind, bostaStatus: String(tx.bostaStatus || ''),
        from: String(tx.pickupStatus || 'Pending'), fromRef: String(tx.pickupRef || ''),
        toRef: String(update.pickupRef || tx.pickupRef || ''),
        fromDay: tx.shippedAt ? cairoDay(new Date(tx.shippedAt).toISOString()) : '',
        toDay: cairoDay(String(update.shippedAt || '')), shippedAt: String(update.shippedAt || ''),
        cancelled: !!(tx.cancelled || tx.archived),
      };
      if (!dryRun) {
        const res = await this.transactionModel.updateOne(
          { _id: tx._id, bostaStatus: tx.bostaStatus, pickupStatus: tx.pickupStatus ?? { $in: [null, ''] }, shippedAt: tx.shippedAt ?? null },
          {
            $set: update,
            $push: { pickupHistory: { action: kind === 'stage' ? 'courier-collected-repair' : 'collected-date-repair', date: now.slice(0, 10), by, pickupRef: row.toRef, fromRef: row.fromRef, fromStatus: row.from, fromDay: row.fromDay, toDay: row.toDay, bostaStatus: row.bostaStatus } },
          },
        );
        row.moved = res.modifiedCount === 1;
        if (row.moved) { moved++; this.emit('tx:updated', { _id: row._id }); }
      }
      orders.push(row);
    }
    // Exchange replacements (and sales bundled into the waybill): their waybill lives on the
    // after-sales case and never stored a pickup day, so the shipped column guessed one.
    const cases = await this.transactionModel.db.collection('returnrequests').find({
      'workflow.replacementTxId': { $nin: [null, ''] }, 'workflow.shipment.carrierStatus': { $in: COURIER_HAS_PARCEL_STATUSES },
    }).project({ 'workflow.replacementTxId': 1, 'workflow.shipment': 1, 'workflow.history': 1 }).toArray();
    for (const c of cases as any[]) {
      const at = afterSalesCollectedAt(c.workflow);
      if (!at) continue;
      const ids = [c.workflow.replacementTxId, ...((c.workflow.shipment?.bundled || []).map((b: any) => b.transactionId))]
        .filter(Boolean).map(String).filter(id => isValidObjectId(id));
      const txs = await this.transactionModel.find({ _id: { $in: ids } }).select('_id ref pickupStatus pickupRef bostaStatus shippedAt cancelled archived').lean().exec();
      for (const tx of txs as any[]) {
        const fromDay = tx.shippedAt ? cairoDay(new Date(tx.shippedAt).toISOString()) : '';
        if (fromDay === cairoDay(at)) continue;
        const row: any = {
          _id: String(tx._id), ref: String(tx.ref || ''), kind: 'exchange-date', bostaStatus: String(tx.bostaStatus || ''),
          from: String(tx.pickupStatus || ''), fromRef: String(tx.pickupRef || ''), toRef: String(tx.pickupRef || ''),
          fromDay, toDay: cairoDay(at), shippedAt: at, cancelled: !!(tx.cancelled || tx.archived),
        };
        if (!dryRun) {
          const res = await this.transactionModel.updateOne(
            { _id: tx._id, shippedAt: tx.shippedAt ?? null },
            { $set: { shippedAt: at }, $push: { pickupHistory: { action: 'collected-date-repair', date: now.slice(0, 10), by, fromDay, toDay: row.toDay, exchange: true } } },
          );
          row.moved = res.modifiedCount === 1;
          if (row.moved) { moved++; this.emit('tx:updated', { _id: row._id }); }
        }
        orders.push(row);
      }
    }
    if (!dryRun) this.logger.log(`courier-collected repair by ${by}: fixed ${moved}/${orders.length}`);
    return { dryRun, found: orders.length, moved, orders };
  }

  async freezeLegacyLineCosts(dryRun = true): Promise<{
    dryRun: boolean; frozenAt: string;
    sales: { scanned: number; updated: number; linesFrozen: number; linesAlreadyFrozen: number; conflicts: number };
    returnRequests: { scanned: number; updated: number; linesFrozen: number; linesAlreadyFrozen: number; conflicts: number };
    linesUnmatched: number; unmatchedCodes: string[];
    /** سطور منتجها سعر الكارت فيه صفر: تكلفة ناقصة، ماتتثبّتش صفر وبتظهر في تقرير مصدر التكلفة. */
    linesMissingCost: number; missingCostCodes: string[];
  }> {
    const frozenAt = new Date().toISOString();
    const products = await this.productsService.findAll();
    const buyPriceByCode = new Map<string, number>();
    for (const p of products) if (!buyPriceByCode.has(p.code)) buyPriceByCode.set(p.code, p.buyPrice);
    const unmatched = new Set<string>();
    let linesUnmatched = 0;
    const missingCost = new Set<string>();
    let linesMissingCost = 0;

    const run = async (model: Model<any>, filter: Record<string, unknown>) => {
      const stats = { scanned: 0, updated: 0, linesFrozen: 0, linesAlreadyFrozen: 0, conflicts: 0 };
      const docs = await model.find(filter, { items: 1 }).lean();
      for (const doc of docs as any[]) {
        stats.scanned++;
        let changed = 0;
        const next = (doc.items || []).map((item: any) => {
          const live = buyPriceByCode.has(item?.code) ? buyPriceByCode.get(item.code)! : null;
          const frozen = freezeLineCost(item, live, frozenAt);
          if (frozen) { changed++; return frozen; }
          if (frozenUnitCost(item) !== null) stats.linesAlreadyFrozen++;
          else if (live === null) { linesUnmatched++; unmatched.add(String(item?.code || item?.name || '؟')); }
          else if (!(Number(live) > 0)) { linesMissingCost++; missingCost.add(String(item?.code || '؟')); }
          return item;
        });
        if (!changed) continue;
        stats.linesFrozen += changed;
        stats.updated++;
        if (!dryRun) {
          const res = await model.updateOne({ _id: doc._id, items: doc.items }, { $set: { items: next } });
          if (!res.modifiedCount) { stats.conflicts++; stats.updated--; stats.linesFrozen -= changed; }
        }
      }
      return stats;
    };

    const sales = await run(this.transactionModel, { type: 'مبيعات' });
    const returnRequests = await run(this.returnRequestModel, {});
    this.logger.log(`[freezeLegacyLineCosts] dryRun=${dryRun} sales=${JSON.stringify(sales)} ` +
      `returnRequests=${JSON.stringify(returnRequests)} unmatched=${linesUnmatched}`);
    return { dryRun, frozenAt, sales, returnRequests, linesUnmatched, unmatchedCodes: [...unmatched].slice(0, 100),
      linesMissingCost, missingCostCodes: [...missingCost].slice(0, 100) };
  }
}
