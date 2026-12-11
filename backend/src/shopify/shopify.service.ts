import { setCommentReaction } from '../shared/comment-reactions';
import { carryLineIds } from '../shared/line-identity.util';
import { cachedRead } from '../shared/read-cache.util';
import { shopifyConfirmationBucket } from './shopify-confirmation.util';
import { notifyApproval } from '../notifications/admin-events';
import { NotificationsService } from '../notifications/notifications.service';
import { Cron } from '@nestjs/schedule';
import { FollowUpsService } from '../followups/followups.service';
import { Optional as PushOptional, Inject as PushInject } from '@nestjs/common';
import {
  Injectable,
  Inject,
  forwardRef,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import * as crypto from 'crypto';
import {
  Transaction,
  TransactionDocument,
} from '../transactions/schemas/transaction.schema';
import {
  Product,
  ProductDocument,
} from '../products/schemas/product.schema';
import {
  ShopifyOrder,
  ShopifyOrderDocument,
} from './schemas/shopify-order.schema';
import { VaultService } from '../vault/vault.service';
import { PresenceGateway } from '../auth/presence.gateway';
import { normalizeCity, cityToShipZone } from '../shared/normalize-city.util';
import { ShopifyAdminService } from './shopify-admin.service';
import { stampSaleLineCosts } from '../shared/line-cost.util';
import { knownUnitCost } from '../shared/avg-cost.util';
import { stampSaleLinePrices } from '../shared/price-offer.util';
import { CONFIRMATION_DEFERRAL_REASONS, CONFIRMATION_DEFERRAL_LABELS, confirmationDeferralActive, orderAwaitsConfirmation } from './confirmation-deferral.util';
import {
  approvedDepositTotal,
  computeDepositFieldsFromReceipts,
  DEPOSIT_TOLERANCE,
  receiptsIn,
  round2,
  visibleReceipts,
} from './deposit-receipts.util';
import { DepositReceiptsService } from './deposit-receipts.service';
import { ShopifyDepositMetafieldsService } from './sync/deposit-metafields.service';
import { shopifyContact } from '../clients/client-profile.util';
import { EmployeeShiftService } from '../employee-performance/employee-shift.service';
import { EmployeeScoringService } from '../employee-performance/employee-scoring.service';
import { MentionsService } from '../mentions/mentions.service';
import { UsersService } from '../users/users.service';
import {
  cancelReasonDef,
  cancelReasonSummary,
  SHOPIFY_CANCELLED_CODE,
} from '../shared/cancellation.constants';
import {
  InventoryMovementsService,
  RecordMovementEntry,
} from '../inventory-movements/inventory-movements.service';
import { TransactionsService } from '../transactions/transactions.service';
import { SettingsService } from '../settings/settings.service';
import { DiscountOtpService } from '../discount-otp/discount-otp.service';
import { carrierLabel, isValidCarrier } from '../shared/carriers.constants';
import { resolveShopifyPhone } from './shopify-phone.util';
import { resolveShopifyClientName } from './shopify-client-name.util';
import { shopifyLineQuantity } from './shopify-line-quantity.util';
import { clampShippingDiscount, shopifyShippingDiscount, shopifyShippingDiscountCodes } from './shopify-discounts.util';
import { confirmedFreeShipping, shopifyOrderMoney, ShopifyOrderMoneyInput } from './shopify-order-total.util';
import { buildBundleSnapshot, bundleParentConflicts, compositionKey, groupInfoFromGraphql, hasBundles, lineDiscountOf, stampBundleItems } from './shopify-bundles.util';
import { ShopifySyncApiService } from './sync/sync-api.service';
import { carryShopifyLineFields } from '../shared/shopify-line.util';
import { BundleGuardError, bundleGuard, hasBundleLines, nonBundleSubtotal } from '../shared/bundle-guard.util';
import { applyShopifyConflictItems, differingItemKeys, itemKey, mergeShopifyItems } from './shopify-item-merge.util';
import { OrderEditActor, OrderEditInput, orderEditSnapshot, transactionEditSnapshot, normalizeInvoiceEdit, validEditItems, validDiscountAmount, FREE_SHIPPING_PERM } from './order-edit.util';
import { UpdateTransactionDto } from '../transactions/dto/transaction.dto';
import { DEPOSIT_REASONS, DEPOSIT_EXCEPTIONS, validateDepositDecision, depositDecisionReport } from './deposit-decision.util';
import { depositFromShopifyNote } from './shopify-note-deposit.util';
import { shopifyDiscountCodesOf } from './shopify-discount-codes.util';
import { DEPOSIT_NO_PENDING_REQUESTS, depositOrderConflict } from './deposit-order-conflict.util';
import { ReportUser, shopifyReportAllows, canSeeShopifyDepositTotals } from '../shared/shopify-report-access.util';
import { orderPaidOnlineAtCheckout, paymobConfirmBlock } from '../paymob/paymob.util';
import { AbandonedCheckoutsService } from './abandoned/abandoned-checkouts.service';
import { CheckoutPayment, checkoutPaymentFromNames, checkoutPaymentFromTransactions, checkoutPaymentNeedsTransactions, gatewayNamesKey, sameCheckoutPayment } from './checkout-payment.util';

@Injectable()
export class ShopifyService {
  @PushOptional() @PushInject(NotificationsService) private readonly notifications?: NotificationsService;
  @PushOptional() @PushInject(FollowUpsService) private readonly followUpsService?: FollowUpsService;
  // Links a new order to the abandoned checkout it came from («السلات المتروكة» → recovered).
  @PushOptional() @PushInject(AbandonedCheckoutsService) private readonly abandonedCheckouts?: AbandonedCheckoutsService;

  async reactToComment(id: string, commentId: string, userId: string, userName: string, reaction: unknown) {
    const result = await setCommentReaction(this.shopifyOrderModel, id, commentId, false, userId, userName, reaction, async event => {
      const recipientId = await this.notifications?.notifyCommentReaction('shopify', event);
      if (recipientId) try { this.presence?.emitToUser(recipientId, 'notification:new', { source: 'reaction' }); } catch { /* best effort */ }
    });
    try { this.presence?.emitEvent('comment:reaction', { kind: 'shopify', id, ...result }); } catch { /* best effort */ }
    return result;
  }

  private readonly logger = new Logger(ShopifyService.name);

  constructor(
    @InjectModel(Transaction.name)
    private readonly txModel: Model<TransactionDocument>,
    @InjectModel(Product.name)
    private readonly productModel: Model<ProductDocument>,
    @InjectModel(ShopifyOrder.name)
    private readonly shopifyOrderModel: Model<ShopifyOrderDocument>,
    private readonly vaultService: VaultService,
    private readonly presence: PresenceGateway,
    private readonly shopifyAdminService: ShopifyAdminService,
    private readonly employeeShiftService: EmployeeShiftService,
    private readonly employeeScoringService: EmployeeScoringService,
    private readonly mentionsService: MentionsService,
    private readonly usersService: UsersService,
    @Inject(forwardRef(() => InventoryMovementsService))
    private readonly inventoryMovementsService: InventoryMovementsService,
    @Inject(forwardRef(() => TransactionsService))
    private readonly transactionsService: TransactionsService,
    private readonly settingsService: SettingsService,
    private readonly discountOtpService: DiscountOtpService,
    private readonly depositReceipts: DepositReceiptsService,
    @PushOptional() private readonly depositMetafields?: ShopifyDepositMetafieldsService,
    @PushOptional() private readonly shopifyGraphql?: ShopifySyncApiService,
  ) {}

  /**
   * Shopify native bundles (Phase 2) — keeps `bundleCurrent`/`bundleHistory` in step with Shopify and sets
   * `bundleOriginal` ONCE, only from a verified snapshot (name + quantity read from GraphQL) whose composition
   * equals the first arrival. Not saved here. GraphQL is asked only when the data is unverified or changed.
   * Returns true when anything changed.
   */
  private async refreshBundles(order: ShopifyOrderDocument, raw: any): Promise<boolean> {
    const o: any = order;
    if (!hasBundles(raw)) {
      if (!o.bundleCurrent) return false;
      o.bundleHistory = [...(o.bundleHistory || []), { at: new Date().toISOString(), change: 'removed', snapshot: null }];
      o.bundleCurrent = null;
      order.markModified('bundleHistory');
      return true;
    }
    // Lines mapped before bundle support carry no bundleGroupId — mark them from the payload.
    const stamped = stampBundleItems(o.items, raw);
    if (stamped) order.markModified('items');
    const plain = buildBundleSnapshot(raw, null);
    const sameAsCurrent = o.bundleCurrent?.verified && compositionKey(o.bundleCurrent) === compositionKey(plain);
    let snap = sameAsCurrent ? o.bundleCurrent : plain;
    if (!sameAsCurrent && this.shopifyGraphql && raw?.id != null) {
      try {
        const data = await this.shopifyGraphql.query(
          'query BundleGroups($id: ID!) { order(id: $id) { lineItems(first: 100) { nodes { id lineItemGroup { id title quantity productId variantId variantSku } } } } }',
          { id: `gid://shopify/Order/${raw.id}` });
        snap = buildBundleSnapshot(raw, groupInfoFromGraphql(data?.order?.lineItems?.nodes));
      } catch (e) {
        this.logger.warn(`Bundle details unavailable for ${o.ref}: ${(e as Error).message}`);
      }
    }
    let changed = stamped > 0;
    if (!o.bundleFirstComposition) { o.bundleFirstComposition = compositionKey(plain); changed = true; }
    const prev = o.bundleCurrent;
    if (!prev || compositionKey(prev) !== compositionKey(snap) || (!prev.verified && snap.verified)) {
      o.bundleHistory = [...(o.bundleHistory || []), { at: new Date().toISOString(), change: prev ? 'changed' : 'first', snapshot: snap }];
      o.bundleCurrent = snap;
      order.markModified('bundleHistory'); order.markModified('bundleCurrent');
      changed = true;
    }
    // ⚠ Set once, only verified, only if it is still the composition that arrived first.
    if (!o.bundleOriginal?.verified && snap.verified && compositionKey(snap) === o.bundleFirstComposition) {
      o.bundleOriginal = snap; order.markModified('bundleOriginal'); changed = true;
    }
    return changed;
  }

  /**
   * Once per start: orders that arrived before bundle support (component lines present, no bundle data yet)
   * get their bundle data read. Order records only — sales are never touched. Background, never throws.
   */
  onModuleInit(): void {
    // Orders saved before `sourceName` existed: copy it out of the stored Shopify payload once (idempotent).
    setTimeout(() => {
      this.shopifyOrderModel.updateMany(
        { $or: [{ sourceName: { $exists: false } }, { sourceName: '' }], 'rawData.source_name': { $nin: [null, ''] } },
        [{ $set: { sourceName: '$rawData.source_name' } }] as any,
      ).exec().then((r: any) => { if (r?.modifiedCount) this.logger.log(`Order source backfill: ${r.modifiedCount} order(s)`); })
        .catch((e: Error) => this.logger.warn(`Order source backfill failed: ${e.message}`));
    }, 12000);
    setTimeout(() => {
      (async () => {
        // ⚠ $elemMatch, not a plain $nin on the array path: $nin [null] fails an order that mixes
        //   bundle parts with ordinary lines (any element null → excluded).
        const pending = await this.shopifyOrderModel.find({
          'rawData.line_items': { $elemMatch: { sales_line_item_group_id: { $nin: [null, ''] } } },
          // no bundle data yet, OR lines never marked as bundle parts (mapped before bundle support)
          $or: [{ bundleCurrent: null }, { bundleCurrent: { $exists: false } },
            { items: { $not: { $elemMatch: { bundleGroupId: { $nin: [null, ''] } } } } }],
        }).limit(200);
        let n = 0;
        for (const order of pending) {
          if (await this.refreshBundles(order, order.rawData)) { await order.save(); n++; }
        }
        this.logger.log(`Bundle backfill: ${pending.length} order(s) without bundle data, ${n} updated`);
      })().catch((e) => this.logger.warn(`Bundle backfill skipped: ${(e as Error).message}`));
      this.backfillShopifyDiscountCodes()
        .catch((e) => this.logger.warn(`Shopify discount code backfill skipped: ${(e as Error).message}`));
      this.backfillCheckoutPayments()
        .catch((e) => this.logger.warn(`Checkout payment backfill skipped: ${(e as Error).message}`));
    }, 15000);
  }

  /**
   * The payment method the customer chose at checkout (checkout-payment.util.ts). Reads the order's transactions
   * only when the name list cannot say it alone (several methods tried, or a card). Writes the order and its sale.
   * Display only — never throws past the caller's catch, never touches money.
   */
  async refreshCheckoutPayment(orderId: unknown, opts: { force?: boolean } = {}): Promise<CheckoutPayment | null> {
    const order: any = await this.shopifyOrderModel.findById(orderId)
      .select('shopifyId status checkoutPayment rawData.payment_gateway_names').lean();
    if (!order) return null;
    const raw = order.rawData || {};
    const prev: CheckoutPayment | null = order.checkoutPayment || null;
    if (!opts.force && prev?.source === 'transactions' && prev.namesKey === gatewayNamesKey(raw)) return prev;
    let next = checkoutPaymentFromNames(raw);
    if (order.shopifyId && checkoutPaymentNeedsTransactions(raw)) {
      const read = await this.shopifyAdminService.getOrderTransactions(String(order.shopifyId));
      if (read?.success) next = checkoutPaymentFromTransactions(read.transactions || [], raw) || next;
    }
    if (!next || sameCheckoutPayment(prev, next)) return prev;
    await this.saveCheckoutPayment(order, next);
    return next;
  }

  /** Writes the chosen method on the order and, once confirmed, on its sale (same copy, display only). */
  private async saveCheckoutPayment(order: any, cp: CheckoutPayment): Promise<void> {
    await this.shopifyOrderModel.updateOne({ _id: order._id }, { $set: { checkoutPayment: cp } });
    if (order.status === 'pending') return;
    const links: any[] = [{ shopifyOrderId: String(order._id) }];
    if (order.shopifyId) links.push({ shopifyOrderId: String(order.shopifyId) });
    await this.txModel.updateMany({ $or: links, type: 'مبيعات' }, { $set: { checkoutPayment: cp } });
  }

  /** Background read after a webhook — waits a moment (Shopify writes the transactions with the order). */
  private refreshCheckoutPaymentSoon(orderId: unknown, raw: any): void {
    if (!checkoutPaymentNeedsTransactions(raw)) return;
    const timer = setTimeout(() => {
      this.refreshCheckoutPayment(orderId)
        .catch((e) => this.logger.warn(`Checkout payment read failed: ${(e as Error).message}`));
    }, 3000);
    (timer as any).unref?.();
  }

  /**
   * Once per start: orders stored before `checkoutPayment` existed get it — from the name list, or from Shopify's
   * transactions when several methods were tried. Orders whose earlier read had to fall back to the name list
   * (Shopify unreachable) are asked again, a limited number per start. Idempotent.
   */
  private async backfillCheckoutPayments(): Promise<void> {
    const missing = await this.shopifyOrderModel.find({ $or: [{ checkoutPayment: null }, { checkoutPayment: { $exists: false } }],
      'rawData.payment_gateway_names.0': { $exists: true } },
    { _id: 1, shopifyId: 1, status: 1, checkoutPayment: 1, 'rawData.payment_gateway_names': 1 }).lean();
    const unsure = await this.shopifyOrderModel.find({ 'checkoutPayment.source': 'gateway-names',
      'rawData.payment_gateway_names.1': { $exists: true } }, { _id: 1 }).limit(100).lean();
    let fromNames = 0, fromShopify = 0;
    for (const order of missing as any[]) {
      if (checkoutPaymentNeedsTransactions(order.rawData)) continue;
      const cp = checkoutPaymentFromNames(order.rawData);
      if (cp) { await this.saveCheckoutPayment(order, cp); fromNames++; }
    }
    const toRead = [...(missing as any[]).filter(o => checkoutPaymentNeedsTransactions(o.rawData)).map(o => o._id), ...unsure.map((o: any) => o._id)];
    for (const id of toRead) {
      const cp = await this.refreshCheckoutPayment(id, { force: true });
      if (cp?.source === 'transactions') fromShopify++;
      await new Promise(r => setTimeout(r, 250));
    }
    if (fromNames || toRead.length) this.logger.log(`Checkout payment: ${fromNames} order(s) from Shopify's method list, ${fromShopify}/${toRead.length} read from Shopify's transactions`);
  }

  /**
   * Once per start: orders that arrived before `shopifyDiscountCodes` existed get it from their
   * stored rawData, and their confirmed sale gets the same copy. Idempotent (only rows without it).
   */
  private async backfillShopifyDiscountCodes(): Promise<void> {
    const orders = await this.shopifyOrderModel.find({ shopifyDiscountCodes: { $exists: false },
      $or: [{ 'rawData.discount_codes.0': { $exists: true } }, { 'rawData.discount_applications.0': { $exists: true } }] },
    { _id: 1, shopifyId: 1, ref: 1, 'rawData.discount_codes': 1, 'rawData.discount_applications': 1 }).lean();
    let orderCount = 0, saleCount = 0;
    for (const order of orders as any[]) {
      const codes = shopifyDiscountCodesOf(order.rawData);
      await this.shopifyOrderModel.updateOne({ _id: order._id, shopifyDiscountCodes: { $exists: false } }, { $set: { shopifyDiscountCodes: codes } });
      orderCount++;
      if (!codes.length) continue;
      const links: any[] = [{ shopifyOrderId: String(order._id) }];
      if (order.shopifyId) links.push({ shopifyOrderId: String(order.shopifyId) });
      const result = await this.txModel.updateMany({ $or: links, type: 'مبيعات', shopifyDiscountCodes: { $exists: false } },
        { $set: { shopifyDiscountCodes: codes } });
      saleCount += result.modifiedCount || 0;
    }
    if (orderCount) this.logger.log(`Shopify discount codes: ${orderCount} order(s), ${saleCount} sale(s) filled from Shopify data`);
  }

  /** Background bundle refresh after a webhook — never delays the webhook reply, never throws. */
  private refreshBundlesSoon(orderId: unknown, raw: any): void {
    if (!hasBundles(raw)) return;
    (async () => {
      const fresh = await this.shopifyOrderModel.findById(orderId);
      if (fresh && await this.refreshBundles(fresh, raw)) await fresh.save();
    })().catch((e) => this.logger.warn(`Bundle refresh failed: ${(e as Error).message}`));
  }

  /** Writes the deposit summary derived from APPROVED receipts onto the order (not saved). */
  private applyDerivedDeposit(order: ShopifyOrderDocument, at = new Date().toISOString()): void {
    const f = computeDepositFieldsFromReceipts(order);
    order.depositAmount = f.depositAmount;
    order.depositMethod = f.depositMethod;
    order.depositStatus = f.depositStatus;
    order.depositPercentage = f.depositPercentage;
    order.depositDetectedAt = at;
  }

  private emit(event: string, payload: unknown): void {
    try { this.presence?.emitEvent(event, payload); } catch { /* swallow */ }
  }

  verifyWebhook(rawBody: Buffer, signature: string, secret = process.env.SHOPIFY_WEBHOOK_SECRET || ''): boolean {
    if (!secret || !Buffer.isBuffer(rawBody) || typeof signature !== 'string') return false;
    const hash = crypto
      .createHmac('sha256', secret)
      .update(rawBody)
      .digest('base64');
    const supplied = Buffer.from(signature);
    const expected = Buffer.from(hash);
    return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
  }

  async verifyWebhookRequest(rawBody: Buffer, signature: string): Promise<boolean> {
    if (!Buffer.isBuffer(rawBody) || typeof signature !== 'string') return false;
    const config = await this.settingsService.getShopifyConfig();
    return this.verifyWebhook(rawBody, signature, config.webhookSecret);
  }

  async getConnectionStatus(): Promise<{ webhookConfigured: boolean; adminApiConfigured: boolean; adminApiReachable: boolean | null }> {
    const config = await this.settingsService.getShopifyConfig();
    const usesAppCredentials = !!(config.clientId || config.clientSecret);
    const adminApiConfigured = !!(config.storeName && (usesAppCredentials ? config.clientId && config.clientSecret : config.accessToken));
    const check = adminApiConfigured ? await this.shopifyAdminService.listOrders({ limit: 1, status: 'any' }) : null;
    return {
      webhookConfigured: !!config.webhookSecret,
      adminApiConfigured,
      adminApiReachable: check ? !!check.success : null,
    };
  }

  // استقبال الأوردر من Shopify وحفظه للمراجعة
  async handleOrder(orderData: any): Promise<{ saved: boolean; id?: string; reason?: string }> {
    try {
      if (!orderData.id) {
        this.logger.warn(`Shopify order missing id, skipping. name=${orderData.name}`);
        return { saved: false, reason: 'بيانات ناقصة - لا يوجد id' };
      }
      const shopifyId = String(orderData.id);
      this.logger.log(`Shopify order fields: id=${orderData.id}, name=${orderData.name}, order_number=${orderData.order_number}`);

      // تجنب التكرار
      const exists = await this.shopifyOrderModel.findOne({ shopifyId }).lean();
      if (exists) {
        return { saved: false, reason: 'مكرر - تم الحفظ مسبقاً' };
      }

      const items = await this.mapItems(orderData.line_items || []);
      const clientName = resolveShopifyClientName(orderData) || 'عميل Shopify';
      const clientPhone = resolveShopifyPhone(orderData) || '';
      const address = this.formatAddress(orderData.shipping_address);
      const city = this.formatCity(orderData.shipping_address);
      const bostaCity = city; // formatCity already returns English Bosta-accepted city name
      const govArabic = orderData.shipping_address?.province || orderData.shipping_address?.city || '';
      const notes = orderData.note || '';
      const shipCost = this.parsePrice(orderData.shipping_lines?.[0]?.price);
      const discount = this.parsePrice(orderData.total_discounts);
      // الجزء من total_discounts اللي على الشحن (Free Shipping) — تصنيف بس، الإجمالي تحت ما بيتغيّرش.
      const shippingDiscount = clampShippingDiscount(shopifyShippingDiscount(orderData), shipCost, discount);
      // الإجمالي من أسعار Shopify (اللي العميل شافها وقت الطلب) — mapItems بيسعّر السطر بيها.
      const itemsTotal = items.reduce((s, i) => s + (i.price * i.qty), 0);
      const total = Math.max(0, itemsTotal + shipCost - discount);

      // بيانات الخصم — نتجاهل تطبيقات الخصم الخاصة بالشحن (مثل Free Shipping التلقائي)
      // لأنها ليست خصماً حقيقياً على قيمة الأوردر
      const discountApp = this.pickOrderDiscountApplication(orderData.discount_applications);
      const discountCode = orderData.discount_codes?.[0]?.code || '';
      const discountType = discountApp?.value_type === 'percentage' ? 'percent' : 'fixed';
      const discountValue = this.parsePrice(discountApp?.value);
      const payment = this.mapPaymentMethod(orderData);
      const rawRef = orderData.name || (orderData.order_number ? `#${orderData.order_number}` : `#${shopifyId}`);
      const ref = rawRef.replace(/^#+/, '');

      const order = await this.shopifyOrderModel.create({
        shopifyId,
        ref,
        sourceName: String(orderData.source_name || ''),
        client: clientName,
        phone: clientPhone,
        ...shopifyContact(orderData),
        notes,
        payment,
        total,
        itemsTotal,
        shipCost,
        discount,
        shippingDiscount,
        discountCode,
        shopifyDiscountCodes: shopifyDiscountCodesOf(orderData),
        // The method the customer chose at checkout — from the name list now; the transactions are read
        // right after (refreshCheckoutPaymentSoon) when several methods were tried.
        checkoutPayment: checkoutPaymentFromNames(orderData),
        discountType,
        discountValue,
        financialStatus: orderData.financial_status || '',
        shopifyCreatedAt: orderData.created_at || '',
        tags: orderData.tags || '',
        shippingAddress: address,
        shippingCity: city,
        shippingGov: govArabic,
        shippingBostaCity: bostaCity,
        orderStatusUrl: orderData.order_status_url || '',
        items,
        status: 'pending',
        rawData: orderData,
      });

      this.logger.log(`📦 أوردر Shopify جديد بانتظار المراجعة: ${ref}`);

      // إسناد استرشادي للموظف المسؤول حسب جدول الورديات — لا يمنع إنشاء الأوردر عند الفشل
      try {
        const assignment = await this.employeeShiftService.resolveAssignee(order.shopifyCreatedAt || new Date().toISOString());
        if (assignment) {
          order.assignedTo = assignment.userId;
          // Stamped so the order still finds its owner after a restore onto a database
          // where this account holds a different _id — see assignedToUsername.
          order.assignedToUsername = assignment.username || '';
          order.assignedToName = assignment.name;
          order.assignedAt = new Date().toISOString();
          order.assignmentReason = assignment.reason;
          await order.save();
          this.notifyOrderAssigned(order, assignment.userId).catch((err) =>
            this.logger.error(`Order-assigned notification failed for order ${order._id}: ${(err as Error).message}`),
          );
        }
      } catch (assignErr) {
        this.logger.warn(`Auto-assignment failed for order ${order._id}: ${(assignErr as Error).message}`);
      }

      // ملخص العربون — من الإيصالات المعتمدة فقط (لا شيء بعد عند الوصول)، ويُسجَّل فوراً
      // لتقييم الموظف المسؤول. لم يعد يُقرأ من نص الملاحظة.
      try {
        this.applyDerivedDeposit(order);
        await order.save();
        this.employeeScoringService.scoreDepositDetection(order).catch((err) =>
          this.logger.error(`Deposit scoring failed for order ${order._id}: ${(err as Error).message}`),
        );
      } catch (depositErr) {
        this.logger.warn(`Deposit parsing failed for order ${order._id}: ${(depositErr as Error).message}`);
      }

      // Arrival has one push event; the order remains pending for review.
      // Tell open Orders workspaces to revalidate their current page after the
      // saved order (including its assignment/deposit summary) is visible.
      this.emit('shopify:order-created', { id: String(order._id) });
      void this.abandonedCheckouts?.onOrderCreated(orderData, order);
      // Bundle name/quantity come from GraphQL — read in the background, never delaying this webhook.
      this.refreshBundlesSoon(order._id, orderData);
      this.refreshCheckoutPaymentSoon(order._id, orderData);
      const itemCount = items.reduce((sum, item) => sum + item.qty, 0);
      await this.notifications?.enqueue('order', 'order:shopify:' + shopifyId, order.ref, 'shopify:' + order._id, undefined, undefined, { orderTotal: order.total, itemCount, assignedUserId: order.assignedTo || undefined, ...(orderPaidOnlineAtCheckout(order) ? { paidOnline: true } : {}) });
      return { saved: true, id: String(order._id) };
    } catch (err) {
      this.logger.error(`❌ خطأ: ${err.message}`);
      return { saved: false, reason: err.message };
    }
  }

  /**
   * Notifies the assigned employee (and all admins) that a new Shopify order
   * was routed to them, via the existing mentions/presence infrastructure —
   * persisted notification + real-time push, same pipe the frontend already
   * renders (mentionNotifier sound/toast, notification bell/list).
   */
  private async notifyOrderAssigned(order: ShopifyOrderDocument, assignedUserId: string): Promise<void> {
    const cleanRef = String(order.ref || '').replace(/^#+/, '');
    const assigneeName = order.assignedToName || '-';

    // Personalized per recipient: the assignee sees "assigned to YOU"; admins (who did not
    // receive the order themselves) see "assigned to <name>" — same event, different framing.
    const buildText = (forAssignee: boolean) =>
      [
        forAssignee ? `أوردر جديد مُسند إليك: #${cleanRef}` : `أوردر جديد مُسند إلى ${assigneeName}: #${cleanRef}`,
        `العميل: ${order.client || '-'}`,
        `الإجمالي: ${order.total || 0} EGP`,
        // ⚠ Wire line, parsed by the page (toast + notification card) into a «Paid online» badge.
        ...(orderPaidOnlineAtCheckout(order) ? ['الدفع: مدفوع أونلاين'] : []),
      ].join('\n');

    const admins = await this.usersService.findAdmins();
    const targetIds = new Set<string>([assignedUserId, ...admins.map((a) => String(a._id))]);

    const rows = [...targetIds].map((targetUserId) => ({
      targetUserId,
      targetUsername: '',
      targetName: order.assignedToName || '',
      fromUserId: 'system',
      fromName: 'نظام التوزيع',
      txId: String(order._id),
      txRef: cleanRef,
      commentId: 0,
      commentText: buildText(targetUserId === assignedUserId),
      read: false,
    }));

    const created = await this.mentionsService.createMany(rows);
    for (const m of created as any[]) {
      const payload = {
        id: String(m._id),
        _id: String(m._id),
        targetUserId: m.targetUserId,
        targetUsername: m.targetUsername,
        targetName: m.targetName,
        fromUserId: m.fromUserId,
        fromName: m.fromName,
        txId: m.txId,
        txRef: m.txRef,
        commentId: m.commentId,
        commentText: m.commentText,
        read: false,
        ts: (m.createdAt instanceof Date) ? m.createdAt.toISOString() : new Date().toISOString(),
      };
      try { this.presence.emitToUser(String(m.targetUserId), 'mention:new', payload); } catch { /* best-effort */ }
    }
  }

  /**
   * Manual (re)assignment notice — deliberately different from notifyOrderAssigned.
   *
   * ⚠ The first line is the wire format the client dispatches on:
   *     «تم إسناد الأوردر إليك: #ref»            → the new assignee
   *     «تم نقل الأوردر منك إلى <name>: #ref»    → the previous assignee
   *     «تم إسناد الأوردر إلى <name>: #ref»      → other admins
   *   None contains «مُسند», so the client's new-order branch (headline card +
   *   cha-ching) never fires for it. Keep it that way.
   * ⚠ The actor is skipped: the admin who pressed «إسناد» already got a success
   *   toast; a notification about their own click is what read as «a new order».
   */
  private async notifyOrderReassigned(
    order: ShopifyOrderDocument,
    newUserId: string,
    previousUserId: string,
    previousName: string,
    changedBy: string,
    changedById: string,
  ): Promise<void> {
    const cleanRef = String(order.ref || '').replace(/^#+/, '');
    const newName = order.assignedToName || '-';
    const isUnassign = !newUserId;
    const tail = [
      `العميل: ${order.client || '-'}`,
      `الإجمالي: ${order.total || 0} EGP`,
      `بواسطة: ${changedBy || '-'}`,
      ...(previousName && previousUserId !== newUserId ? [`السابق: ${previousName}`] : []),
    ];
    const admins = await this.usersService.findAdmins();
    const targets = new Map<string, string>();   // userId → first line
    if (isUnassign) {
      for (const a of admins) targets.set(String(a._id), `تم إلغاء إسناد الأوردر: #${cleanRef}`);
      if (previousUserId) targets.set(String(previousUserId), `تم إلغاء إسناد الأوردر منك: #${cleanRef}`);
    } else {
      for (const a of admins) targets.set(String(a._id), `تم إسناد الأوردر إلى ${newName}: #${cleanRef}`);
      if (previousUserId && previousUserId !== newUserId) targets.set(String(previousUserId), `تم نقل الأوردر منك إلى ${newName}: #${cleanRef}`);
      targets.set(String(newUserId), `تم إسناد الأوردر إليك: #${cleanRef}`);
    }
    if (changedById) targets.delete(String(changedById));
    if (!targets.size) return;

    const rows = [...targets.entries()].map(([targetUserId, first]) => ({
      targetUserId,
      targetUsername: '',
      targetName: isUnassign ? '' : newName,
      fromUserId: 'system',
      fromName: 'نظام التوزيع',
      txId: String(order._id),
      txRef: cleanRef,
      commentId: 0,
      commentText: [first, ...tail].join('\n'),
      read: false,
    }));

    const created = await this.mentionsService.createMany(rows);
    for (const m of created as any[]) {
      const payload = {
        id: String(m._id),
        _id: String(m._id),
        targetUserId: m.targetUserId,
        targetUsername: m.targetUsername,
        targetName: m.targetName,
        fromUserId: m.fromUserId,
        fromName: m.fromName,
        txId: m.txId,
        txRef: m.txRef,
        commentId: m.commentId,
        commentText: m.commentText,
        read: false,
        ts: (m.createdAt instanceof Date) ? m.createdAt.toISOString() : new Date().toISOString(),
      };
      try { this.presence.emitToUser(String(m.targetUserId), 'mention:new', payload); } catch { /* best-effort */ }
    }
  }

  /**
   * Permission-controlled manual reassignment. Changes ONLY routing metadata (assignedTo/
   * assignedToName/assignedAt/assignmentReason) and appends to assignmentHistory —
   * never touches reviewedBy/reviewedAt or deposit fields, so historical
   * scoring/attribution is unaffected by a REASSIGNMENT to someone else.
   *
   * ⚠ Passing an empty `newEmployeeId` means UNASSIGN, not "assign to nobody in
   * particular" — it skips the staff-user validation entirely and also deletes
   * the order's deposit-detection EmployeePerformanceLog row via
   * `removeAssignmentScore`: that credit always follows the current assignee, and
   * with nobody assigned there is no one left for it to belong to.
   */
  async reassignOrder(
    orderId: string,
    newEmployeeId: string,
    reason: string,
    changedBy: string,
    changedById = '',
  ): Promise<{ success: boolean; error?: string }> {
    const order = await this.shopifyOrderModel.findById(orderId);
    if (!order) return { success: false, error: 'الأوردر غير موجود' };

    // newEmployeeId فاضي = إلغاء الإسناد، لا إسناد لموظف جديد
    const isUnassign = !newEmployeeId;
    let newName = '';
    let newUsername = '';
    if (!isUnassign) {
      const newUser = await this.usersService.findById(newEmployeeId);
      if (!newUser) return { success: false, error: 'الموظف غير موجود' };
      if (newUser.role !== 'staff') return { success: false, error: 'يمكن إسناد الأوردر لموظف (staff) فقط' };
      if (newUser.isActive === false) return { success: false, error: 'لا يمكن إسناد الأوردر لموظف معطل' };
      newName = newUser.name || newUser.username || '';
      newUsername = newUser.username || '';
    }

    const previousUserId = order.assignedTo || '';
    const previousName = order.assignedToName || '';
    if (isUnassign && !previousUserId) return { success: false, error: 'الأوردر غير مُسند لأحد' };
    const now = new Date().toISOString();

    order.assignedTo = newEmployeeId || '';
    order.assignedToUsername = newUsername;
    order.assignedToName = newName;
    order.assignedAt = isUnassign ? '' : now;
    order.assignmentReason = isUnassign ? '' : 'manual';
    order.assignmentHistory = [
      ...(order.assignmentHistory || []),
      {
        previousUserId,
        previousName,
        newUserId: newEmployeeId || '',
        newName,
        changedBy,
        reason: reason || '',
        at: now,
      },
    ];

    // أوردرات قديمة كانت لسه معلقة قبل تفعيل هذا النظام قد لا يكون تحليل الإيداع
    // تم لها من قبل — نعيد التحليل هنا فقط إذا لم يُنفَّذ بعد، حتى تُحسب نقاط الإيداع
    // للموظف الجديد. لا نلمس reviewedBy/reviewedAt أو نقاط سرعة التأكيد/التسليم إطلاقاً،
    // لأن توقيتات أوردر قديم لا تعطي قياس سرعة منطقي.
    if (order.status === 'pending' && !order.depositDetectedAt) {
      this.applyDerivedDeposit(order, now);
    }

    await order.save();

    if (isUnassign) {
      this.employeeScoringService.removeAssignmentScore(String(order._id)).catch((err) =>
        this.logger.error(`removeAssignmentScore failed after unassign for order ${order._id}: ${(err as Error).message}`),
      );
    } else if (order.status === 'pending') {
      this.employeeScoringService.scoreDepositDetection(order).catch((err) =>
        this.logger.error(`Deposit scoring failed after reassignment for order ${order._id}: ${(err as Error).message}`),
      );
    }

    /* ⚠ NOT notifyOrderAssigned. That one says «أوردر جديد مُسند إليك» and the client
       plays the new-order sound for it — so a reassignment of an order that arrived
       hours ago read as a fresh order, to the assignee AND to the admin who had just
       done it. A reassignment is its own message. */
    this.notifyOrderReassigned(order, newEmployeeId, previousUserId, previousName, changedBy, changedById).catch((err) =>
      this.logger.error(`Reassignment notification failed for order ${order._id}: ${(err as Error).message}`),
    );

    return { success: true };
  }

  // جلب أوردرات قديمة من Shopify مباشرة (Admin API) لعرضها واختيار ما يُستورد
  async fetchRemoteOrders(params: {
    limit?: number;
    status?: 'open' | 'closed' | 'cancelled' | 'any';
    createdAtMin?: string;
    createdAtMax?: string;
    name?: string;
  }): Promise<{ success: boolean; orders?: any[]; error?: string }> {
    const res = await this.shopifyAdminService.listOrders(params);
    if (!res.success) return res;

    const existingIds = new Set(
      (await this.shopifyOrderModel.find({}, { shopifyId: 1 }).lean()).map((o: any) => o.shopifyId),
    );

    const orders = (res.orders || []).map((o: any) => ({
      shopifyId: String(o.id),
      name: o.name,
      orderNumber: o.order_number,
      createdAt: o.created_at,
      client: resolveShopifyClientName(o) || 'عميل Shopify',
      phone: resolveShopifyPhone(o) || '',
      total: this.parsePrice(o.total_price),
      financialStatus: o.financial_status || '',
      fulfillmentStatus: o.fulfillment_status || '',
      itemsCount: (o.line_items || []).filter((item: any) => shopifyLineQuantity(item) > 0).length,
      alreadyImported: existingIds.has(String(o.id)),
    }));

    return { success: true, orders };
  }

  // استيراد أوردر قديم محدد بالـ ID من Shopify (نفس مسار الأوردر الفوري: pending ثم موافقة الأدمن)
  async importOrderById(shopifyOrderId: string): Promise<{ saved: boolean; id?: string; reason?: string }> {
    const res = await this.shopifyAdminService.getOrder(shopifyOrderId);
    if (!res.success || !res.order) {
      return { saved: false, reason: res.error || 'تعذر جلب الأوردر من Shopify' };
    }
    return this.handleOrder(res.order);
  }

  async handleOrderEdited(payload: any): Promise<{ updated: boolean; reason?: string }> {
    const orderId = String(payload?.order_edit?.order_id ?? '');
    if (!/^\d+$/.test(orderId)) {
      throw new BadRequestException('Missing or invalid order_edit.order_id');
    }
    const result = await this.shopifyAdminService.getOrder(orderId);
    if (!result.success || !result.order || String(result.order.id) !== orderId) {
      // A temporary API/config failure must not acknowledge and lose the edit.
      // Do not apply partial delta fields: missing fields would erase order data.
      throw new ServiceUnavailableException('Unable to fetch edited order from Shopify');
    }
    return this.handleOrderUpdate(result.order);
  }

  // مزامنة تحديث الأوردر الكامل من Shopify
  async handleOrderUpdate(orderData: any): Promise<{ updated: boolean; reason?: string }> {
    try {
      const shopifyId = String(orderData.id);
      const order = await this.shopifyOrderModel.findOne({ shopifyId });
      if (!order) {
        return { updated: false, reason: 'الأوردر غير موجود في النظام' };
      }

      const notes = orderData.note || '';
      const address = this.formatAddress(orderData.shipping_address);
      const city = this.formatCity(orderData.shipping_address);
      const bostaCity = city;
      const govArabic = orderData.shipping_address?.province || orderData.shipping_address?.city || '';
      const tags = orderData.tags || '';
      const financialStatus = orderData.financial_status || order.financialStatus;
      const phone = resolveShopifyPhone(orderData, order.rawData, order.phone || '');
      const clientName = resolveShopifyClientName(orderData, order.rawData, order.client || '');

      const items = await this.mapItems(orderData.line_items || []);
      const shipCost = this.parsePrice(orderData.shipping_lines?.[0]?.price);
      const discount = this.parsePrice(orderData.total_discounts);
      const itemsTotal = items.reduce((s: number, i: any) => s + (i.price * i.qty), 0);
      const total = Math.max(0, itemsTotal + shipCost - discount);

      order.notes = notes;
      if (clientName !== undefined) order.client = clientName;
      if (phone !== undefined) order.phone = phone;
      const contact = shopifyContact(orderData);
      if (contact.customerEmail) order.customerEmail = contact.customerEmail;
      if (contact.shopifyCustomerId) order.shopifyCustomerId = contact.shopifyCustomerId;
      // العنوان على سجل الأوردر يتتبّع شوبيفاي دائماً — هذا السجل يمثّل ما يقوله المتجر،
      // والتجميد يحدث على الحركة/الشحنة أدناه حيث توجد Bosta. الاثنان يختلفان عمداً عند
      // التعارض، وهو بالضبط ما يجعل الاختلاف قابلاً للعرض بدل أن يُمحى.
      order.shippingAddress = address;
      if (city) order.shippingCity = city;
      if (city) order.shippingBostaCity = bostaCity;
      if (govArabic) order.shippingGov = govArabic;
      order.tags = tags;
      order.financialStatus = financialStatus;
      // ⚠ الأصناف والإجماليات تُجمَّد بعد التأكيد — نفس منطق الإيداع أدناه بالضبط.
      //
      //   بعد التأكيد توجد حركة: خُصم مخزون، تحرّكت خزنة، وربما طُبعت فاتورة. تعديل
      //   `total` على سجل الأوردر وحده كان يجعله يخالف الحركة بصمت — رقمان لنفس الأوردر
      //   ولا شيء يقول أيهما الصحيح. (الحركة نفسها لم تكن تُحدَّث أصلاً، فالفاتورة كانت
      //   سليمة؛ المشكلة في الانحراف غير المعلن بين السجلين.)
      //
      //   تغيير قيمة أوردر مؤكد قرار مالي — يُسجَّل كتعارض ويقرره الموظف.
      const itemsFrozen = order.status !== 'pending';
      const itemSnapshot = (rows: any[]) => rows.map(i => [i.productId, i.code, i.name, i.qty, i.price]);
      const previousItemsSnapshot = JSON.stringify(itemSnapshot(order.items || []));
      const previousConflictRevision = order.itemSyncConflict?.revision || order.itemSyncConflict?.detectedAt;
      const totalChanged = itemsFrozen && Math.abs((order.total || 0) - total) > 0.01;

      if (!itemsFrozen) {
        // Existing locally edited rows may predate explicit baseline tracking.
        if (order.localItemsBaseline == null && order.rawData?.line_items &&
            (order.editHistory || []).some(h => h.action === 'تعديل الأصناف' &&
              Array.isArray(h.after?.items) && !differingItemKeys(h.after.items as any[], order.items || []).length)) {
          order.localItemsBaseline = await this.mapItems(order.rawData.line_items as any[]);
        }
        if (order.localItemsBaseline != null) {
          const merged = mergeShopifyItems(order.localItemsBaseline, order.items || [], items);
          const remainingDifferences = new Set(differingItemKeys(merged.items, items));
          const conflictingKeys = [...new Set([
            ...merged.conflictingKeys,
            ...(order.itemSyncConflict?.conflictingKeys || []).filter(key => remainingDifferences.has(key)),
          ])];
          order.items = merged.items;
          if (conflictingKeys.length) {
            const previous = order.itemSyncConflict;
            const sameConflict = previous && !differingItemKeys(previous.shopifyItems, items).length &&
              JSON.stringify([...previous.conflictingKeys].sort()) === JSON.stringify([...conflictingKeys].sort());
            const revision = crypto.createHash('sha256').update(JSON.stringify([
              items.map(i => [itemKey(i), Number(i.qty), Number(i.price)]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
              [...conflictingKeys].sort(),
            ])).digest('hex');
            order.itemSyncConflict = { shopifyItems: items, conflictingKeys, revision,
              detectedAt: sameConflict ? previous.detectedAt : new Date().toISOString() };
          } else order.itemSyncConflict = null;
          order.localItemsBaseline = items;
        } else order.items = items;
        order.shipCost = shipCost;
        order.itemsTotal = order.items.reduce((sum, item) => sum + Number(item.price) * Number(item.qty), 0);
        order.discount = discount;
        order.shippingDiscount = clampShippingDiscount(shopifyShippingDiscount(orderData), shipCost, discount);
        // ⚠ الإجمالي يُعاد حسابه عبر computeShopifyOrderTotal، لا من أرقام شوبيفاي وحدها.
        //   `total` أعلاه يعرف خصم شوبيفاي فقط، فإسناده مباشرة كان يمحو الخصم اليدوي من
        //   الإجمالي عند أول orders/updated — الحقول تبقى لكن الرقم يعود لما قبل الخصم،
        //   وهو أسوأ من المحو لأن الخصم يظل ظاهراً في الواجهة بينما الإجمالي يخالفه.
        //   خصمنا في حقول منفصلة لا يلمسها هذا المسار، فالحساب هنا يستعيدها.
        order.total = this.computeShopifyOrderTotal(order).total;
        // A recorded difference from Shopify follows Shopify's own updates: gone once the totals agree again.
        const div: any = (order as any).shopifyDivergence;
        const shopifyNow = parseFloat(String(orderData.current_total_price ?? ''));
        if (div && Number.isFinite(shopifyNow)) {
          const diff = Math.round((order.total - shopifyNow) * 100) / 100;
          (order as any).shopifyDivergence = Math.abs(diff) > 0.5 ? { ...div, shopifyTotal: shopifyNow, erpTotal: order.total, diff } : null;
          order.markModified('shopifyDivergence');
        }
      } else if (totalChanged) {
        order.valueChangeConflict = {
          oldTotal: order.total || 0,
          newTotal: total,
          oldItemsCount: (order.items || []).length,
          newItemsCount: items.length,
          detectedAt: new Date().toISOString(),
          resolved: false,
        };
        this.logger.warn(
          `تغيّرت قيمة أوردر مؤكد في شوبيفاي — ref=${order.ref} ${order.total} → ${total}`,
        );
      }
      // rawData يُحفظ دائماً — هو أرشيف ما أرسلته شوبيفاي، لا مصدر قرار
      order.rawData = orderData;
      // Shopify's own fact about the order (any status) — our edits never write this field.
      order.shopifyDiscountCodes = shopifyDiscountCodesOf(orderData);
      // The chosen checkout method: rewritten only when Shopify's method list changed (a transactions read
      // already made stays until then). The sale gets the same copy below.
      const prevCheckout: any = (order as any).checkoutPayment;
      const checkoutChanged = !prevCheckout || prevCheckout.namesKey !== gatewayNamesKey(orderData);
      const checkoutFromNames = checkoutChanged ? checkoutPaymentFromNames(orderData) : null;
      if (checkoutFromNames) (order as any).checkoutPayment = checkoutFromNames;

      // الإجمالي قد يتغيّر بتعديل شوبيفاي، فتتغيّر نسبة العربون المعتمد منه — يُعاد الاشتقاق
      // طالما الأوردر معلّق. ⚠ الإيصالات نفسها لا يلمسها هذا المسار إطلاقاً (حقلنا لا حقل شوبيفاي).
      if (order.status === 'pending') {
        this.applyDerivedDeposit(order);
      }

      await order.save();
      // A Shopify-side total edit changes custom.remaining_amount of an order already sent.
      await this.depositMetafields?.requestSyncIfTotalChanged(shopifyId, orderData.current_total_price);
      this.refreshBundlesSoon(order._id, orderData);
      if (checkoutFromNames) {
        if (order.status !== 'pending') {
          await this.saveCheckoutPayment(order, checkoutFromNames)
            .catch((e) => this.logger.warn(`Checkout payment copy failed: ${(e as Error).message}`));
        }
        this.refreshCheckoutPaymentSoon(order._id, orderData);
      }

      if (order.status === 'pending') {
        this.employeeScoringService.scoreDepositDetection(order).catch((err) =>
          this.logger.error(`Deposit re-scoring failed for order ${order._id}: ${(err as Error).message}`),
        );
      }

      // تحديث الحركة المقابلة في سجل المبيعات إن وُجدت
      // tags في Shopify نص مفصول بفواصل، transaction تحتفظ بها كمصفوفة
      const txTags = tags ? tags.split(',').map((t: string) => t.trim()).filter(Boolean) : [];
      const txUpdate: any = { notes, tags: txTags };
      if (contact.customerEmail) txUpdate.customerEmail = contact.customerEmail;
      if (contact.shopifyCustomerId) txUpdate.shopifyCustomerId = contact.shopifyCustomerId;
      if (clientName !== undefined) txUpdate.client = clientName;
      if (phone !== undefined) txUpdate.phone = phone;

      // ⚠ العنوان لا يُكتب فوقه بعد الشحن.
      //
      // هذا المسار ساخن — قياس على اللوج: 92 orders/updated مقابل 24 orders/create، أي
      // ~4 تحديثات لكل أوردر. وكان يكتب العنوان الجديد فوق القديم دون أي أثر، حتى على
      // حركة سُلّمت بالفعل إلى Bosta. النتيجة: النظام يعرض عنواناً والشحنة ذاهبة إلى آخر،
      // ولا شيء في الشاشة يشير إلى الاختلاف.
      //
      // Bosta لا تسمح بتعديل عنوان شحنة قائمة (لا يوجد سوى POST /deliveries و
      // PUT /deliveries/:id/terminate)، فالإصلاح التلقائي مستحيل ومحاولته تفشل بصمت.
      // البديل: نُبقي العنوان المشحون كما هو — لأنه يصف أين ذهبت الشحنة فعلاً — ونسجّل
      // التعارض ليقرر الموظف: يتصل ببوسطا أو يلغي الشحنة ويعيد إنشاءها.
      const tx = await this.txModel
        .findOne({ shopifyOrderId: shopifyId })
        .select('bostaOrderId bostaStatus shippingAddress shippingCity addressChangeConflict')
        .lean() as any;

      const isShipped = !!tx?.bostaOrderId;
      const addrChanged = !!address && !!tx && address !== (tx.shippingAddress || '');
      const cityChanged = !!city && !!tx && city !== (tx.shippingCity || '');

      if (isShipped && (addrChanged || cityChanged)) {
        // تعارض: الشحنة خرجت بالفعل. لا نكتب فوق العنوان، ونسجّل الاختلاف.
        txUpdate.addressChangeConflict = {
          oldAddress: tx.shippingAddress || '',
          newAddress: address || tx.shippingAddress || '',
          oldCity: tx.shippingCity || '',
          newCity: city || tx.shippingCity || '',
          detectedAt: new Date().toISOString(),
          bostaStatus: tx.bostaStatus || '',
          // تعارض جديد يعيد فتح الحالة — تغيير ثانٍ بعد "تم التعامل معه" واقعة مستقلة
          resolved: false,
        };
        this.logger.warn(
          `تعارض عنوان بعد الشحن — ref=${order.ref} bostaStatus=${tx.bostaStatus || '-'} ` +
          `"${tx.shippingAddress || ''}" → "${address}"`,
        );
      } else {
        // لم تُشحن بعد (أو لا يوجد تغيير) — التحديث آمن وهو السلوك الصحيح
        if (address) txUpdate.shippingAddress = address;
        if (city) txUpdate.shippingCity = city;
        if (city) txUpdate.shippingBostaCity = bostaCity;
        if (govArabic) txUpdate.shippingGov = govArabic;
      }

      await this.txModel.updateOne(
        { shopifyOrderId: shopifyId },
        { $set: txUpdate },
      );

      if (txUpdate.addressChangeConflict) {
        this.emit('tx:address-conflict', { shopifyOrderId: shopifyId, ref: order.ref });
      }
      if (totalChanged) {
        this.emit('shopify:value-conflict', { shopifyOrderId: shopifyId, ref: order.ref });
      }
      const itemsChanged = !itemsFrozen && previousItemsSnapshot !== JSON.stringify(itemSnapshot(order.items || []));
      if (itemsChanged || previousConflictRevision !== (order.itemSyncConflict?.revision || order.itemSyncConflict?.detectedAt)) {
        this.emit('shopify:items-changed', { shopifyOrderId: shopifyId, ref: order.ref });
      }
      if (phone !== undefined) {
        this.emit('shopify:phone-changed', { shopifyOrderId: shopifyId, ref: order.ref });
      }
      if (clientName !== undefined) {
        this.emit('shopify:client-changed', { shopifyOrderId: shopifyId, ref: order.ref });
      }
      if (phone !== undefined || clientName !== undefined) {
        if (tx?._id) this.emit('tx:updated', { _id: String(tx._id) });
      }

      this.logger.log(`🔄 تحديث أوردر Shopify: ${order.ref}`);
      return { updated: true };
    } catch (err) {
      this.logger.error(`❌ خطأ في تحديث الأوردر: ${err.message}`);
      return { updated: false, reason: err.message };
    }
  }

  /**
   * webhook «orders/cancelled» — الأوردر أُلغي في شوبيفاي نفسه.
   *
   * كان هذا الـ webhook مسجّلاً في شوبيفاي ويُرمى بصمت مع 200 OK: أوردر يلغيه العميل أو
   * التاجر من المتجر يظل `pending` في النظام إلى الأبد، فيؤكّده موظف ويشحنه لعميل ألغى طلبه.
   *
   * ⚠ المسار مختلف جذرياً حسب ما إذا كان الأوردر قد أُكِّد:
   *
   *   pending  → لم يتحرك شيء (لا مخزون ولا خزنة ولا فاتورة)، فالإلغاء يُطبَّق مباشرة.
   *              هذا هو نفس ما يفعله `cancelOrder` يدوياً، والواقعة حدثت بالفعل في شوبيفاي.
   *
   *   confirmed → توجد حركة: مخزون خُصم، خزنة تحرّكت، وربما شحنة عند Bosta. إلغاؤها يمرّ
   *              عبر `performCancellation` الذي يعكس كل ذلك — وهذا **قرار مالي لا يُتخذ من
   *              webhook**. يُسجَّل التعارض ويُعرض للموظف ليقرر، بنفس منطق تعارض العنوان.
   *
   * لا يرمي أبداً: خطأ هنا يجعل شوبيفاي يعيد المحاولة ثم يعطّل الـ webhook كله.
   */
  async handleOrderCancelled(orderData: any): Promise<{ handled: boolean; reason?: string }> {
    try {
      const shopifyId = String(orderData.id);
      const order = await this.shopifyOrderModel.findOne({ shopifyId });
      if (!order) return { handled: false, reason: 'الأوردر غير موجود في النظام' };
      if (order.cancelled) return { handled: true, reason: 'ملغي بالفعل' };

      const at = orderData.cancelled_at || new Date().toISOString();
      // سبب شوبيفاي حقل حر (customer/fraud/inventory/declined/other) — يُحفظ كملاحظة،
      // بينما الرمز يبقى ثابتاً ليظل الإلغاء قابلاً للعدّ في تقرير الإلغاءات.
      const note = String(orderData.cancel_reason || '').trim();
      const summary = cancelReasonSummary(SHOPIFY_CANCELLED_CODE, note);

      const tx: any = await this.txModel
        .findOne({ shopifyOrderId: shopifyId })
        .select('_id ref cancelled bostaOrderId shopifyCancelConflict')
        .lean();

      // الحركة موجودة وغير ملغاة → لا نلغي تلقائياً، نرفع تعارضاً
      if (tx && !tx.cancelled) {
        await this.txModel.updateOne(
          { _id: tx._id },
          {
            $set: {
              shopifyCancelConflict: {
                cancelledAt: at,
                reason: summary,
                shipped: !!tx.bostaOrderId,
                detectedAt: new Date().toISOString(),
                resolved: false,
              },
            },
          },
        );
        this.logger.warn(
          `أوردر أُلغي في شوبيفاي وله حركة مؤكدة — ref=${order.ref} shipped=${!!tx.bostaOrderId}`,
        );
        this.emit('tx:shopify-cancelled', { shopifyOrderId: shopifyId, ref: order.ref });
        return { handled: true, reason: 'تم تسجيل تعارض — الحركة تحتاج قراراً يدوياً' };
      }

      // أوردر معلّق عليه عربون معتمد: الفلوس دخلت الخزنة، وردّها قرار مالي لا يُتخذ من
      // webhook. لا يُلغى هنا — يُرفع علم ليُلغيه موظف من النظام حيث يُعرض الرد ويُؤكَّد.
      const approvedAmount = approvedDepositTotal(order);
      if (!tx && approvedAmount > 0) {
        order.shopifyCancelConflict = {
          at,
          note: summary,
          approvedAmount,
          resolved: false,
        };
        await order.save();
        this.logger.warn(`أوردر أُلغي في شوبيفاي وعليه عربون معتمد ${approvedAmount} — ref=${order.ref}`);
        this.emit('shopify:order-cancel-conflict', { shopifyOrderId: shopifyId, ref: order.ref });
        return { handled: true, reason: 'عليه عربون معتمد — يحتاج إلغاءً يدوياً لرد المبلغ' };
      }

      // لا توجد حركة (أو ملغاة بالفعل) → الإلغاء آمن ويُطبَّق مباشرة. الإيصالات التي لم
      // تُعتمد بعد تُلغى (لا مال تحرّك)، ولا يُرد شيء لأن لا معتمد.
      if (!tx) await this.depositReceipts.settleOnCancel(String(order._id), 'Shopify', summary);
      order.cancelled = true;
      order.cancelledBy = 'Shopify';
      order.cancelledAt = at;
      order.cancelReason = summary;
      order.cancelReasonCode = SHOPIFY_CANCELLED_CODE;
      order.cancelReasonNote = note;
      // طلب إلغاء معلّق لم يعد له معنى بعد وقوع الإلغاء فعلاً
      if (order.cancelRequest) order.cancelRequest = null;
      await order.save();

      this.logger.log(`تم إلغاء أوردر Shopify من المتجر: ${order.ref}`);
      await this.followUpsService?.closeForOrder({ shopifyOrderIds: [String(order._id), order.shopifyId], orderRef: order.ref }, 'cancelled', summary, 'Shopify');
      this.emit('shopify:order-cancelled', { shopifyOrderId: shopifyId, ref: order.ref });
      return { handled: true };
    } catch (err) {
      this.logger.error(`خطأ في معالجة إلغاء شوبيفاي: ${(err as Error).message}`);
      return { handled: false, reason: (err as Error).message };
    }
  }

  /**
   * webhooks «fulfillments/create» و «fulfillments/update».
   *
   * ⚠ أغلب هذه الأحداث صدى لفعلنا نحن: `BostaService.createOrder` ينادي
   *   `shopifyAdmin.fulfillOrder` فور نجاح الشحن، فيرتد الحدث إلينا. التصرف بناءً عليه
   *   دون تمييز يعني حلقة — نكتب حالة كتبناها للتو، وقد نُشغّل مزامنة عند كل تحديث.
   *
   * لذلك: الحدث يُسجَّل ويُقارَن برقم تتبع Bosta المخزَّن، ولا يُكتب أي شيء إلا في الحالة
   * الوحيدة التي تحمل معلومة جديدة — شحنة أنشأها شخص من لوحة شوبيفاي مباشرة برقم تتبع
   * لا يعرفه النظام. تلك حالة يجب أن يراها الموظف لأن الطلب شُحن خارج المسار.
   *
   * لا يرمي أبداً — خطأ هنا يعطّل الـ webhook لدى شوبيفاي.
   */
  async handleFulfillment(fulfillmentData: any): Promise<{ handled: boolean; reason?: string }> {
    try {
      const shopifyId = String(fulfillmentData.order_id || '');
      if (!shopifyId) return { handled: false, reason: 'لا يوجد order_id' };

      const order = await this.shopifyOrderModel.findOne({ shopifyId }).lean() as any;
      if (!order) return { handled: false, reason: 'الأوردر غير موجود في النظام' };

      const tracking = String(fulfillmentData.tracking_number || '').trim();
      const tx: any = await this.txModel
        .findOne({ shopifyOrderId: shopifyId })
        .select('_id ref bostaTrackingNumber bostaOrderId externalFulfillment')
        .lean();

      // شحنتنا نحن — رقم التتبع هو ما أرسلناه إلى شوبيفاي بعد إنشاء شحنة Bosta
      const isOurs =
        !!tx &&
        !!tracking &&
        (tracking === (tx.bostaTrackingNumber || '') || tracking === (tx.bostaOrderId || ''));

      if (isOurs) {
        this.logger.log(`fulfillment صادر عنّا — ref=${order.ref} tracking=${tracking}`);
        return { handled: true, reason: 'صدى لشحنة أنشأها النظام' };
      }

      // شحنة خارجية: أُنشئت من لوحة شوبيفاي مباشرة، والنظام لا يعرف عنها شيئاً
      if (tx && !tx.bostaOrderId) {
        await this.txModel.updateOne(
          { _id: tx._id },
          {
            $set: {
              externalFulfillment: {
                trackingNumber: tracking,
                trackingCompany: String(fulfillmentData.tracking_company || '').trim(),
                status: String(fulfillmentData.status || '').trim(),
                detectedAt: new Date().toISOString(),
                resolved: false,
              },
            },
          },
        );
        this.logger.warn(
          `شحنة من خارج النظام — ref=${order.ref} tracking=${tracking || '-'}`,
        );
        this.emit('tx:external-fulfillment', { shopifyOrderId: shopifyId, ref: order.ref });
        return { handled: true, reason: 'تم تسجيل شحنة خارجية' };
      }

      // شُحن عبر Bosta ثم ظهر رقم تتبع مختلف — يُسجَّل في اللوج ولا يُكتب فوق شيء
      this.logger.warn(
        `fulfillment برقم تتبع مختلف — ref=${order.ref} bosta=${tx?.bostaTrackingNumber || '-'} shopify=${tracking || '-'}`,
      );
      return { handled: true, reason: 'رقم تتبع مختلف — مسجَّل في اللوج' };
    } catch (err) {
      this.logger.error(`خطأ في معالجة fulfillment: ${(err as Error).message}`);
      return { handled: false, reason: (err as Error).message };
    }
  }

  // جلب كل الأوردرات المعلقة
  async getPendingOrders(): Promise<ShopifyOrderDocument[]> {
    return this.shopifyOrderModel.find({ status: 'pending' }).sort({ createdAt: -1 }).lean() as any;
  }

  async postponeShipping(orderId: string, dueAtInput: unknown, reasonInput: unknown, actor: { id: string; name: string }, reasonCodeInput?: unknown) {
    if (!/^[a-f\d]{24}$/i.test(orderId)) throw new BadRequestException('Invalid order id');
    const dueAtMs = typeof dueAtInput === 'string' ? Date.parse(dueAtInput) : NaN;
    const now = Date.now();
    if (!Number.isFinite(dueAtMs) || dueAtMs <= now + 30000) throw new BadRequestException('موعد الشحن لازم يكون في المستقبل');
    const allowedReasons = new Set(['customer_request', 'stock_shortage', 'customer_unavailable', 'address_confirmation', 'payment_pending', 'operations_capacity', 'other']);
    const reasonCode = typeof reasonCodeInput === 'string' ? reasonCodeInput : '';
    if (reasonCode && !allowedReasons.has(reasonCode)) throw new BadRequestException('سبب التأجيل غير صالح');
    const reason = typeof reasonInput === 'string' ? reasonInput.trim().slice(0, 240) : '';
    const order = await this.shopifyOrderModel.findOne({ _id: orderId, status: 'pending', cancelled: { $ne: true }, 'cancelRequest.status': { $ne: 'معلق' } });
    if (!order) throw new BadRequestException('الأوردر غير متاح للتأجيل');
    const dueAt = new Date(dueAtMs).toISOString();
    const at = new Date(now).toISOString();
    const previous = (order as any).shippingPostponement;
    const state = {
      dueAt, status: 'scheduled', reasonCode, reason,
      createdAt: previous?.createdAt || at,
      createdBy: previous?.createdBy || actor.name,
      createdById: previous?.createdById || actor.id,
      updatedAt: at, updatedBy: actor.name, notifiedAt: '',
    };
    const history = (order as any).shippingPostponementHistory || [];
    (order as any).shippingPostponementHistory = [...history, {
      action: previous && ['scheduled', 'due'].includes(previous.status) ? 'rescheduled' : 'scheduled',
      dueAt, reasonCode, reason, by: actor.name, byId: actor.id, at,
    }].slice(-30);
    (order as any).shippingPostponement = state;
    await order.save();
    this.emit('shopify:shipping-postponed', { orderId: String(order._id), dueAt });
    return { success: true, shippingPostponement: state };
  }

  async cancelShippingPostponement(orderId: string, actor: { id: string; name: string }) {
    if (!/^[a-f\d]{24}$/i.test(orderId)) throw new BadRequestException('Invalid order id');
    const order = await this.shopifyOrderModel.findOne({ _id: orderId, status: 'pending', cancelled: { $ne: true } });
    const current = (order as any)?.shippingPostponement;
    if (!order || !current || !['scheduled', 'due'].includes(current.status)) throw new BadRequestException('لا يوجد تأجيل نشط لهذا الأوردر');
    const at = new Date().toISOString();
    current.status = 'cancelled'; current.updatedAt = at; current.updatedBy = actor.name;
    (order as any).shippingPostponement = current;
    (order as any).shippingPostponementHistory = [...((order as any).shippingPostponementHistory || []), {
      action: 'cancelled', dueAt: current.dueAt, by: actor.name, byId: actor.id, at,
    }].slice(-30);
    order.markModified('shippingPostponement');
    order.markModified('shippingPostponementHistory');
    await order.save();
    this.emit('shopify:shipping-postponement-cancelled', { orderId: String(order._id) });
    return { success: true };
  }

  /**
   * «تأجيل التواصل» — the customer asked to be called back before confirming.
   * Only on a pending order; never blocks confirming; reminder at `dueAt`.
   */
  async deferConfirmation(orderId: string, input: { dueAt?: unknown; reasonCode?: unknown; note?: unknown }, actor: { id: string; name: string }) {
    if (!/^[a-f\d]{24}$/i.test(orderId)) throw new BadRequestException('Invalid order id');
    const dueAtMs = typeof input.dueAt === 'string' ? Date.parse(input.dueAt) : NaN;
    const now = Date.now();
    if (!Number.isFinite(dueAtMs) || dueAtMs <= now + 60000 || dueAtMs > now + 14 * 86400000)
      throw new BadRequestException('اختر موعد تواصل قادمًا خلال 14 يومًا');
    const reasonCode = typeof input.reasonCode === 'string' ? input.reasonCode : '';
    if (!CONFIRMATION_DEFERRAL_REASONS.includes(reasonCode)) throw new BadRequestException('سبب التأجيل غير صالح');
    const note = typeof input.note === 'string' ? input.note.replace(/[\u0000-\u001f‪-‮⁦-⁩]/g, ' ').trim().slice(0, 240) : '';
    if (reasonCode === 'other' && note.length < 3) throw new BadRequestException('اكتب سبب التأجيل');
    const order = await this.shopifyOrderModel.findOne({ _id: orderId, status: 'pending', cancelled: { $ne: true } });
    if (!order) throw new BadRequestException('لا يمكن تأجيل التواصل لهذا الأوردر');
    if (!orderAwaitsConfirmation(order)) throw new BadRequestException('تأجيل التواصل متاح للطلبات غير المؤكدة فقط');
    const dueAt = new Date(dueAtMs).toISOString();
    const at = new Date(now).toISOString();
    const previous = (order as any).confirmationDeferral;
    const state = {
      dueAt, status: 'scheduled', reasonCode, note,
      count: (Number(previous?.count) || 0) + 1,
      createdAt: previous?.createdAt || at,
      createdBy: actor.name, createdById: actor.id,
      updatedAt: at, updatedBy: actor.name, notifiedAt: '',
    };
    (order as any).confirmationDeferralHistory = [...((order as any).confirmationDeferralHistory || []), {
      action: previous && ['scheduled', 'due'].includes(previous.status) ? 'rescheduled' : 'scheduled',
      dueAt, reasonCode, note, by: actor.name, byId: actor.id, at,
    }].slice(-30);
    (order as any).confirmationDeferral = state;
    order.markModified('confirmationDeferral');
    order.markModified('confirmationDeferralHistory');
    await order.save();
    // The same deferral is written into the order's confirmation follow-up as a normal comment.
    const linked = await this.followUpsService?.recordConfirmationDeferral(order as any, new Date(dueAt),
      reasonCode, CONFIRMATION_DEFERRAL_LABELS[reasonCode] || reasonCode, note, actor);
    if (linked) {
      Object.assign(state, { followUpId: linked.id, followUpResponsibleId: linked.responsibleId });
      await this.shopifyOrderModel.updateOne({ _id: order._id, 'confirmationDeferral.dueAt': dueAt },
        { $set: { 'confirmationDeferral.followUpId': linked.id, 'confirmationDeferral.followUpResponsibleId': linked.responsibleId } });
    }
    this.emit('shopify:confirmation-deferral-changed', { orderId: String(order._id), dueAt });
    return { success: true, confirmationDeferral: state };
  }

  async cancelConfirmationDeferral(orderId: string, actor: { id: string; name: string }) {
    if (!/^[a-f\d]{24}$/i.test(orderId)) throw new BadRequestException('Invalid order id');
    const order = await this.shopifyOrderModel.findOne({ _id: orderId });
    const current = (order as any)?.confirmationDeferral;
    if (!order || !current || !['scheduled', 'due'].includes(current.status)) throw new BadRequestException('لا يوجد تأجيل تواصل نشط لهذا الأوردر');
    const at = new Date().toISOString();
    (order as any).confirmationDeferral = { ...current, status: 'cancelled', updatedAt: at, updatedBy: actor.name };
    (order as any).confirmationDeferralHistory = [...((order as any).confirmationDeferralHistory || []), {
      action: 'cancelled', dueAt: current.dueAt, by: actor.name, byId: actor.id, at,
    }].slice(-30);
    order.markModified('confirmationDeferral');
    order.markModified('confirmationDeferralHistory');
    await order.save();
    if (current.followUpId) await this.followUpsService?.clearConfirmationDeferral(String(current.followUpId), current.dueAt, actor);
    this.emit('shopify:confirmation-deferral-changed', { orderId: String(order._id) });
    return { success: true };
  }

  /** At the agreed time: the employee who deferred it and the assignee are reminded, once. */
  @Cron('*/30 * * * * *')
  async notifyDueConfirmationDeferrals() {
    const now = new Date();
    const notified = { $or: [{ 'confirmationDeferral.notifiedAt': { $exists: false } }, { 'confirmationDeferral.notifiedAt': '' }, { 'confirmationDeferral.notifiedAt': null }] };
    const due = await this.shopifyOrderModel.find({
      status: 'pending', cancelled: { $ne: true },
      'confirmationDeferral.status': 'scheduled',
      'confirmationDeferral.dueAt': { $lte: now.toISOString() },
      ...notified,
    }).select('_id ref assignedTo confirmationDeferral').limit(100).lean();
    for (const order of due as any[]) {
      const d = order.confirmationDeferral;
      const claimed = await this.shopifyOrderModel.updateOne({ _id: order._id, 'confirmationDeferral.dueAt': d.dueAt,
        'confirmationDeferral.status': 'scheduled', ...notified },
        { $set: { 'confirmationDeferral.status': 'due', 'confirmationDeferral.notifiedAt': now.toISOString() } });
      if (!claimed.modifiedCount) continue;
      // The linked follow-up reminds its own responsible employee; remind everyone else here.
      const recipients = [...new Set([d.createdById, order.assignedTo].filter(Boolean).map(String))]
        .filter(id => !d.followUpId || id !== String(d.followUpResponsibleId || ''));
      if (this.notifications && recipients.length) {
        try {
          await this.notifications.enqueue('followup', `confirm-deferral-due:${order._id}:${d.dueAt}`, order.ref || '',
            `shopify:${order._id}`, recipients, undefined,
            { actionKey: 'followup-due', followupAt: d.dueAt, followupReason: 'confirmation_contact' });
        } catch (err: any) { this.logger.warn(`Confirmation deferral reminder failed: ${err.message}`); }
      }
      this.emit('shopify:confirmation-deferral-changed', { orderId: String(order._id), due: true });
    }
  }

  /** Release due orders once; notification inbox/push writes are idempotent by event id. */
  @Cron('*/30 * * * * *')
  async notifyDueShippingPostponements() {
    const now = new Date();
    const due = await this.shopifyOrderModel.find({
      status: 'pending', cancelled: { $ne: true },
      'shippingPostponement.status': { $in: ['scheduled', 'due'] },
      'shippingPostponement.dueAt': { $lte: now.toISOString() },
      $or: [{ 'shippingPostponement.notifiedAt': { $exists: false } }, { 'shippingPostponement.notifiedAt': '' }, { 'shippingPostponement.notifiedAt': null }],
    }).select('_id ref shippingPostponement').limit(100).lean();
    for (const order of due as any[]) {
      const at = now.toISOString();
      const released = await this.shopifyOrderModel.updateOne({ _id: order._id, status: 'pending', cancelled: { $ne: true },
        'shippingPostponement.dueAt': order.shippingPostponement.dueAt,
        $or: [{ 'shippingPostponement.notifiedAt': { $exists: false } }, { 'shippingPostponement.notifiedAt': '' }, { 'shippingPostponement.notifiedAt': null }], },
        { $set: { 'shippingPostponement.status': 'due' } });
      if (!released.matchedCount) continue;
      if (this.notifications) {
        await this.notifications.enqueue('shopifyShipDue', `shopify-ship-due:${order._id}:${order.shippingPostponement.dueAt}`,
          order.ref || '', `shopify:${order._id}`, undefined, undefined, { postponedUntil: order.shippingPostponement.dueAt, postponedById: String(order.shippingPostponement.createdById || '') });
        await this.shopifyOrderModel.updateOne({ _id: order._id, 'shippingPostponement.dueAt': order.shippingPostponement.dueAt },
          { $set: { 'shippingPostponement.notifiedAt': at } });
      }
      this.emit('shopify:shipping-postponement-due', { orderId: String(order._id), ref: order.ref });
    }
  }

  /** Full single-order read for the workspace. The caller applies receipt visibility. */
  async getOrderDetail(orderId: string): Promise<ShopifyOrderDocument> {
    // «shopify:<Shopify order id>» — the invoice of a confirmed sale reads its order's pre-confirmation history
    // (receipts, edits, deferrals) for the shared order timeline. The raw Shopify payload is not needed there.
    const byShopify = /^shopify:(\d{1,20})$/.exec(String(orderId || ''));
    if (byShopify) {
      const o = await this.shopifyOrderModel.findOne({ shopifyId: byShopify[1] }).select('-rawData').lean();
      if (!o) throw new NotFoundException('Order not found');
      return o as ShopifyOrderDocument;
    }
    if (!/^[a-f\d]{24}$/i.test(orderId)) throw new BadRequestException('Invalid order id');
    const order = await this.shopifyOrderModel.findById(orderId).lean();
    if (!order) throw new NotFoundException('Order not found');
    return order as ShopifyOrderDocument;
  }

  /**
   * Read-only, paged workspace feed. The legacy GET /orders response is deliberately
   * unchanged: other screens and external consumers still use its full documents.
   */
  /** `viewer` = the signed-in user (role + perms); omitted only by internal callers and tests,
   *  which see everything. The period KPIs and the deposit money totals follow the Shopify
   *  report permissions (shared/shopify-report-access.util.ts). */
  async getOrdersSummaryPage(query: Record<string, string>, actorId: string, viewer?: ReportUser) {
    const page = Math.max(1, Math.min(100000, Number.parseInt(query.page || '1', 10) || 1));
    const limit = Math.max(1, Math.min(100, Number.parseInt(query.limit || '30', 10) || 30));
    const tab = query.tab === 'all' ? 'all' : 'pending';
    const search = String(query.search || '').trim().toLocaleLowerCase();
    const from = query.dateFrom ? new Date(query.dateFrom) : null;
    const to = query.dateTo ? new Date(query.dateTo) : null;
    const statusFilter = String(query.statusFilter || '');
    const columnStatus = String(query.columnStatus || '');
    const starred = query.starred === '1';
    const kpiFrom = query.kpiFrom ? new Date(query.kpiFrom).getTime() : NaN;
    const kpiTo = query.kpiTo ? new Date(query.kpiTo).getTime() : NaN;
    const kpiPrevFrom = query.kpiPrevFrom ? new Date(query.kpiPrevFrom).getTime() : NaN;
    const kpiPrevTo = query.kpiPrevTo ? new Date(query.kpiPrevTo).getTime() : NaN;
    // ⚠ A period outside the caller's report window gets no figures — and its KPI filter is
    // ignored too, or the list's row count would give the same number away.
    const reportViewer: ReportUser = viewer === undefined ? { role: 'admin' } : viewer;
    const kpiAllowed = shopifyReportAllows(reportViewer, kpiFrom);
    const kpiPrevAllowed = kpiAllowed && shopifyReportAllows(reportViewer, kpiPrevFrom);
    const kpiFilter = kpiAllowed ? String(query.kpiFilter || '') : '';
    const selectedPanel = (() => { try { return JSON.parse(query.panel || '{}'); } catch { return {}; } })();
    const panel = {
      deposit: String(selectedPanel.deposit || ''),
      stock: Array.isArray(selectedPanel.stock) ? selectedPanel.stock.map(String) : [],
      status: Array.isArray(selectedPanel.status) ? selectedPanel.status.map(String) : [],
      staff: Array.isArray(selectedPanel.staff) ? selectedPanel.staff.map(String) : [],
      tags: Array.isArray(selectedPanel.tags) ? selectedPanel.tags.map(String) : [],
      hasComments: selectedPanel.hasComments === true,
    };
    // Exclude the Shopify webhook archive and append-only audit histories before
    // reading the collection. Only the requested page is serialized to the client.
    // Share source reads across staff and filter/page changes. Receipt visibility
    // stays below the cache so one employee can never receive another's drafts.
    const [rawOrders, inventory, sales, followUps] = await cachedRead('shopify-workspace-sources', 3000, () => Promise.all([
      this.shopifyOrderModel.find().select('-rawData -editHistory -editRequestHistory -assignmentHistory -localItemsBaseline -commentReactions -depositDecisionHistory -confirmationDeferralHistory').lean(),
      cachedRead('inventory', 5000, () => this.transactionsService.getInventory()),
      this.txModel.find({ type: 'مبيعات' }).select('_id ref client phone total cancelled shopifyOrderId pickupStatus bostaStatus bostaOrderId deliverySource shipCo payStatus shipmentAttempts createdAt').lean(),
      this.followUpsService?.findDashboardSummary() || Promise.resolve([]),
    ]));
    const orders = rawOrders.map(order => visibleReceipts(order as any, actorId) as any);
    const createdMs = (order: any) => {
      for (const value of [order.shopifyCreatedAt, order.createdAt]) {
        if (!value) continue;
        const ms = new Date(value).getTime();
        if (Number.isFinite(ms)) return ms;
      }
      return -Infinity;
    };
    const invByCode = new Map<string, any>(), invByName = new Map<string, any>();
    for (const product of inventory as any[]) {
      if (product.code) invByCode.set(String(product.code), product);
      if (product._id) invByCode.set(String(product._id), product);
      if (product.name) invByName.set(String(product.name).trim().toLowerCase(), product);
    }
    const stockBlock = (order: any) => {
      const items = Array.isArray(order.items) ? order.items : [];
      if (!items.length) return { missing: 0, short: 0 };
      let missing = 0, short = 0;
      const needed = new Map<string, { product: any; qty: number }>();
      for (const item of items) {
        if (!item.productId) { missing++; continue; }
        const product = (item.code && item.code !== 'SHOPIFY' ? invByCode.get(String(item.code)) : null)
          || invByCode.get(String(item.productId))
          || invByName.get(String(item.shopifyName || item.name || '').trim().toLowerCase());
        if (!product) { missing++; continue; }
        const key = String(product._id || product.code || item.productId);
        const old = needed.get(key);
        needed.set(key, { product, qty: (old?.qty || 0) + (Number(item.qty) || 0) });
      }
      for (const { product, qty } of needed.values()) {
        const available = product.warehouseBalances ? Number(product.warehouseBalances.MAIN || 0) : Number(product.current || 0);
        if (available < qty) short++;
      }
      return { missing, short };
    };
    const deposit = (order: any) => {
      const receipts = Array.isArray(order.depositReceipts) ? order.depositReceipts : [];
      const approved = receipts.filter((r: any) => r.status === 'معتمد');
      const pending = receipts.filter((r: any) => r.status === 'معلق');
      const legacy = order.status === 'approved' && !receipts.length ? Number(order.depositAmount) || 0 : 0;
      return { amount: round2(approved.reduce((n: number, r: any) => n + (Number(r.amount) || 0), 0) + legacy), pending };
    };
    const recorded = (o: any) => { const d = deposit(o); return d.amount > 0 || d.pending.length > 0; };
    const statusKey = (o: any) => {
      if (o.cancelled) return 'void';
      if (o.cancelRequest?.status === 'معلق') return 'cancel-req';
      if (o.shopifyCancelled || ['ملغي', 'محذوف'].includes(o.payStatus)) return 'void';
      const cancelledConfirmation = [...(followupById.get(String(o._id)) || []),
        ...(followupById.get(String(o.shopifyId || '')) || []),
        ...(followupByRef.get(String(o.ref || '').trim().replace(/^#+/, '').toLowerCase()) || [])]
        .some((ticket: any) => !ticket.cancelled && !ticket.orderOutcome
          && ticket.reason === 'عملية تأكيد الطلب' && ticket.autoSource !== 'shipping-issue'
          && ticket.status === 'العميل ألغى الطلب');
      if (cancelledConfirmation) return 'void';
      if (o.status === 'rejected') return 'rejected';
      if (o.status === 'approved' || o.confirmationApproved || o.shipWithoutDeposit || recorded(o)) return 'confirmed';
      return 'contact';
    };
    const confirmation = (o: any) => {
      const tags = String(o.tags || '').toLowerCase().split(',').map((x: string) => x.trim());
      if (o.cancelled || o.shopifyCancelled || tags.includes('cancelled')) return 'cancelled';
      if (o.status === 'rejected') return 'rejected';
      const d = deposit(o);
      // Paid in full (a Paymob checkout, or deposits covering the whole order) reads «Fully Paid», not «Deposit Paid».
      // ⚠ Mirrored by `_spConfirmationStatus` in index.html.
      if (d.amount > 0) return d.amount >= (Number(o.total) || 0) - 0.5 ? 'fully-paid' : 'deposit-paid';
      if (d.pending.some((r: any) => Number(r.amount) > 0)) return 'deposit-review';
      if (o.shipWithoutDeposit && !recorded(o)) return 'no-deposit';
      if (tags.includes('needs_support')) return 'attention';
      if (tags.includes('confirmed') || o.confirmationApproved || o.status === 'approved') return 'easy';
      return 'attention';
    };
    const filterKeys = ['ship-without-deposit', 'deposit-paid', 'paid-online', 'no-deposit', 'deposit-paid-in-stock', 'stock-blocked', 'shipping-postponed', 'confirmation-deferred'];
    // Paid online = an approved Paymob payment on the order. ⚠ Mirrored by SP_FILTERS «paid-online» in index.html.
    const paidOnline = (o: any) => (o.depositReceipts || []).some((r: any) => r?.source === 'paymob' && r.status === 'معتمد' && Number(r.amount) > 0);
    const matchesCard = (o: any, key: string) => {
      const block = stockBlock(o);
      if (key === 'ship-without-deposit') return !o.cancelled && !!o.shipWithoutDeposit && !recorded(o);
      if (key === 'deposit-paid') return !o.cancelled && recorded(o);
      if (key === 'paid-online') return !o.cancelled && paidOnline(o);
      if (key === 'no-deposit') return !o.cancelled && !recorded(o);
      if (key === 'deposit-paid-in-stock') return !o.cancelled && o.status === 'pending' && recorded(o) && !block.missing && !block.short;
      if (key === 'stock-blocked') return !o.cancelled && o.status === 'pending' && !!(block.missing || block.short);
      if (key === 'shipping-postponed') return !o.cancelled && o.status === 'pending'
        && ['scheduled', 'due'].includes(o.shippingPostponement?.status);
      if (key === 'confirmation-deferred') return confirmationDeferralActive(o);
      return true;
    };
    const matchesPanel = (o: any) => {
      const d = deposit(o), block = stockBlock(o);
      if (panel.deposit === 'paid' && d.amount <= 0) return false;
      if (panel.deposit === 'none' && d.amount > 0) return false;
      if (panel.deposit === 'review' && !d.pending.length) return false;
      if (panel.stock.length && (o.status !== 'pending' || o.cancelled || !panel.stock.some((key: string) => key === 'short' ? block.short : key === 'missing' ? block.missing : !block.short && !block.missing))) return false;
      if (panel.status.length && !panel.status.includes(statusKey(o))) return false;
      if (panel.staff.length && !panel.staff.includes(o.assignedTo ? String(o.assignedTo) : '__none')) return false;
      if (panel.tags.length && !panel.tags.some((tag: string) => String(o.tags || '').toLowerCase().split(',').map((x: string) => x.trim()).includes(tag.toLowerCase()))) return false;
      if (panel.hasComments && !(Array.isArray(o.comments) && o.comments.length)) return false;
      return true;
    };
    const normalized = (v: unknown) => String(v || '')
      .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x660))
      .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x6f0))
      .normalize('NFKC').replace(/[\u064B-\u065F\u0670\u0610-\u061A]/g, '')
      .replace(/[\u0622\u0623\u0625]/g, '\u0627').replace(/\u0649/g, '\u064A')
      .replace(/\u0640/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
    const refKey = (v: unknown) => String(v || '').trim().replace(/^#+/, '').toLowerCase();
    const scopeActive = !!query.scope;
    const scopeTickets: any[] = (() => { try { const value = JSON.parse(query.scope || '[]'); return Array.isArray(value) ? value : []; } catch { return []; } })();
    const scopeIds = new Set(scopeTickets.map(ticket => String(ticket.shopifyOrderId || '')).filter(Boolean));
    const scopeRefs = new Set(scopeTickets.map(ticket => refKey(ticket.orderRef)).filter(Boolean));
    const salesById = new Map((sales as any[]).map(tx => [String(tx._id), tx]));
    for (const ticket of scopeTickets) {
      const linked = salesById.get(String(ticket.transactionId || ''));
      if (linked?.shopifyOrderId) scopeIds.add(String(linked.shopifyOrderId));
    }
    const followupByRef = new Map<string, any[]>(), followupById = new Map<string, any[]>();
    for (const ticket of followUps as any[]) {
      const ref = refKey(ticket.orderRef);
      if (ref) followupByRef.set(ref, [...(followupByRef.get(ref) || []), ticket]);
      const id = String(ticket.shopifyOrderId || '');
      if (id) followupById.set(id, [...(followupById.get(id) || []), ticket]);
    }
    const settled = new Set(['تم حل المشكلة', 'تمت المتابعة', 'تمت عملية التأكيد', 'العميل ألغى الطلب']);
    const bucket = (o: any) => {
      const confirmed = shopifyConfirmationBucket(o);
      if (confirmed) return confirmed;
      // A customer who asked to be called back is being followed up (owner, Nov 25, 2026).
      if (confirmationDeferralActive(o)) return 'followup';
      const tickets = [...(followupById.get(String(o.shopifyOrderId || '')) || []), ...(followupByRef.get(refKey(o.ref)) || [])];
      if (tickets.some(ticket => !ticket.cancelled && !settled.has(ticket.status))) return 'followup';
      return 'open';
    };
    const kpiStats = (start: number, end: number) => {
      const result: Record<string, number | null> = { received: 0, deposit: 0, nodep: 0, followup: 0, cancelled: 0, open: 0 };
      for (const o of orders) {
        const ms = createdMs(o);
        if (!(ms >= start && ms < end)) continue;
        result.received!++;
        const key = bucket(o);
        result[key]!++;
      }
      result.confirmed = (result.deposit || 0) + (result.nodep || 0);
      result.rate = result.received ? Math.round(result.confirmed / result.received * 100) : null;
      return result;
    };
    const queryText = normalized(search).replace(/^#+/, '').trim();
    const base = orders.filter(o => {
      if (tab === 'pending' && o.status !== 'pending') return false;
      if (scopeActive && !scopeIds.has(String(o._id)) && !scopeIds.has(String(o.shopifyId || '')) && !scopeRefs.has(refKey(o.ref))) return false;
      const ms = createdMs(o);
      if (from && Number.isFinite(from.getTime()) && ms < from.getTime()) return false;
      if (to && Number.isFinite(to.getTime()) && ms >= to.getTime() + 86400000) return false;
      if (!queryText) return true;
      const items = Array.isArray(o.items) ? o.items : [];
      const hay = [o.ref, o.client, o.tags, ...items.flatMap((i: any) => [i.name, i.shopifyName, i.code === 'SHOPIFY' ? '' : i.code])].map(normalized).join(' | ');
      if (hay.includes(queryText)) return true;
      const digits = queryText.replace(/\D/g, '');
      return digits.length >= 3 && digits.length === queryText.replace(/[\s+\-()]/g, '').length && normalized(o.phone || o.clientPhone).replace(/\D/g, '').includes(digits);
    });
    const matchesKpi = (o: any) => {
      if (!kpiFilter) return true;
      const ms = createdMs(o);
      if (!(ms >= kpiFrom && ms < kpiTo)) return false;
      const value = bucket(o);
      if (kpiFilter === 'received') return true;
      if (kpiFilter === 'confirmed' || kpiFilter === 'rate') return value === 'deposit' || value === 'nodep';
      return value === kpiFilter;
    };
    const cardBase = base.filter(o => matchesPanel(o) && matchesKpi(o));
    const filterCounts = Object.fromEntries(filterKeys.map(key => [key, cardBase.filter(o => matchesCard(o, key)).length]));
    const panelBase = base.filter(o => (!statusFilter || matchesCard(o, statusFilter)) && (!starred || !!o.starred) && matchesKpi(o));
    const panelFacets = {
      status: Object.fromEntries(['contact', 'confirmed', 'rejected', 'cancel-req', 'void'].map(key => [key, panelBase.filter(o => statusKey(o) === key).length])),
      staff: Object.fromEntries([...new Set(panelBase.map(o => o.assignedTo ? String(o.assignedTo) : '__none'))].map(key => {
        const row = panelBase.find(o => (o.assignedTo ? String(o.assignedTo) : '__none') === key);
        return [key, { name: row?.assignedToName || '', count: panelBase.filter(o => (o.assignedTo ? String(o.assignedTo) : '__none') === key).length }];
      })),
      tags: Object.fromEntries([...new Set(panelBase.flatMap(o => String(o.tags || '').split(',').map((tag: string) => tag.trim().toLowerCase()).filter(Boolean)))].map(key => [key,
        { name: panelBase.flatMap(o => String(o.tags || '').split(',').map((tag: string) => tag.trim())).find((tag: string) => tag.toLowerCase() === key) || key,
          count: panelBase.filter(o => String(o.tags || '').split(',').map((tag: string) => tag.trim().toLowerCase()).includes(key)).length }])),
      comments: panelBase.filter(o => Array.isArray(o.comments) && o.comments.length).length,
      stock: { short: panelBase.filter(o => o.status === 'pending' && !o.cancelled && stockBlock(o).short).length,
        missing: panelBase.filter(o => o.status === 'pending' && !o.cancelled && stockBlock(o).missing).length,
        ok: panelBase.filter(o => o.status === 'pending' && !o.cancelled && !stockBlock(o).short && !stockBlock(o).missing).length },
    };
    let filtered = panelBase.filter(o => matchesPanel(o) && (!columnStatus || confirmation(o) === columnStatus));
    const collator = new Intl.Collator('en', { numeric: true });
    filtered.sort((a, b) => {
      const delta = createdMs(b) - createdMs(a);
      if (delta) return delta;
      for (const key of ['ref', 'shopifyId', '_id']) {
        const cmp = collator.compare(String(b[key] || ''), String(a[key] || ''));
        if (cmp) return cmp;
      }
      return 0;
    });
    const total = filtered.length;
    const actualPage = Math.min(page, Math.max(1, Math.ceil(total / limit)));
    const depositSummary = { instapay: 0, vodafone: 0, paidCount: 0, unpaidCount: 0 };
    for (const o of filtered) {
      if (o.cancelled) continue;
      const d = deposit(o);
      if (d.amount > 0) {
        depositSummary.paidCount++;
        const receipts = (o.depositReceipts || []).filter((r: any) => r.status === 'معتمد');
        for (const r of receipts) {
          if (r.method === 'Instapay') depositSummary.instapay += Number(r.amount) || 0;
          if (r.method === 'فودافون كاش') depositSummary.vodafone += Number(r.amount) || 0;
        }
        if (o.status === 'approved' && !(o.depositReceipts || []).length) {
          if (o.depositMethod === 'Instapay') depositSummary.instapay += Number(o.depositAmount) || 0;
          if (o.depositMethod === 'فودافون كاش') depositSummary.vodafone += Number(o.depositAmount) || 0;
        }
      } else depositSummary.unpaidCount++;
    }
    const phoneKey = (value: unknown) => { const digits = String(value || '').replace(/\D/g, ''); return digits.length >= 10 ? digits.slice(-10) : ''; };
    const customerCounts = new Map<string, Set<string>>();
    const bump = (phone: unknown, id: string) => {
      const key = phoneKey(phone); if (!key) return;
      if (!customerCounts.has(key)) customerCounts.set(key, new Set());
      customerCounts.get(key)!.add(id);
    };
    for (const tx of sales as any[]) if (!tx.cancelled) bump(tx.phone, tx.shopifyOrderId ? 'so:' + tx.shopifyOrderId : 'tx:' + tx._id);
    for (const o of orders) if (!o.cancelled) bump(o.phone || o.clientPhone, 'so:' + (o.shopifyId || o._id));
    const byShopifyId = new Map((sales as any[]).filter(tx => tx.shopifyOrderId).map(tx => [String(tx.shopifyOrderId), tx]));
    const siblingsByPhone = new Map<string, any[]>();
    const addSibling = (phone: unknown, value: any) => {
      const key = phoneKey(phone); if (!key) return;
      siblingsByPhone.set(key, [...(siblingsByPhone.get(key) || []), value]);
    };
    for (const o of orders) if (!o.cancelled && o.status === 'pending')
      addSibling(o.phone || o.clientPhone, { id: o._id, ref: o.ref, kind: 'shopify', client: o.client, total: Number(o.total) || 0, stage: 'pending' });
    for (const tx of sales as any[]) {
      if (tx.cancelled) continue;
      const code = String(tx.bostaStatus || '').trim().toUpperCase();
      const tracked = tx.bostaOrderId && !['VALIDATION_ERROR', 'DELETED'].includes(code);
      const stage = code === 'DELIVERED' ? 'Delivered' : tx.deliverySource === 'MANUAL' ? 'Shipped'
        : tracked ? (!code || code === 'CREATED' ? 'Ready' : 'Shipped') : tx.pickupStatus || 'Pending';
      if (['Pending', 'Preparing', 'Ready'].includes(stage))
        addSibling(tx.phone, { id: tx._id, ref: tx.ref, kind: 'tx', client: tx.client, total: Number(tx.total) || 0, stage });
    }
    const rows = filtered.slice((actualPage - 1) * limit, actualPage * limit).map(o => {
      // The list never needs the OCR record, audit trails, or private image key.
      const receipts = (o.depositReceipts || []).map((r: any) => ({ id: r.id, status: r.status, amount: r.amount, method: r.method,
        imageDeleted: r.imageDeleted, submittedById: r.submittedById, submittedBy: r.submittedBy,
        submittedAt: r.submittedAt, reviewedAt: r.reviewedAt, workflow: r.workflow, needsReview: r.needsReview,
        // A Paymob deposit shows its own card (no image): the source + the masked payer, never the full number.
        ...(r.source === 'paymob' ? { source: 'paymob', vaultTxNo: r.vaultTxNo || '', vaultEntryId: r.vaultEntryId || '', paymob: {
          transactionId: r.paymob?.transactionId || '', paymentId: r.paymob?.paymentId || '', paymobOrderId: r.paymob?.paymobOrderId || '',
          sourceType: r.paymob?.sourceType || '', masked: r.paymob?.masked || '', paidAt: r.paymob?.paidAt || '', valueDate: r.paymob?.valueDate || '',
          paidAmount: r.paymob?.paidAmount || 0, feeTotal: r.paymob?.feeTotal || 0, otherReference: r.paymob?.otherReference || '',
          integrationId: r.paymob?.integrationId || '', payerName: r.paymob?.payerName || '', cardBrand: r.paymob?.cardBrand || '',
          issuerBank: r.paymob?.issuerBank || '' }, paymobReductions: r.paymobReductions || [] } : {}) }));
      // ⚠ The masked payer only — never a full card / wallet number.
      return { ...o, depositReceipts: receipts,
        customerOrderCount: customerCounts.get(phoneKey(o.phone || o.clientPhone))?.size || 0,
        unshippedSiblings: (siblingsByPhone.get(phoneKey(o.phone || o.clientPhone)) || []).filter(x => String(x.id) !== String(o._id)),
        linkedTransaction: byShopifyId.get(String(o.shopifyId || '')) || null };
    });
    const assignmentCounts: Record<string, number> = {};
    for (const order of orders) {
      if (order.status !== 'pending' || order.cancelled || !order.assignedTo) continue;
      const key = String(order.assignedTo);
      assignmentCounts[key] = (assignmentCounts[key] || 0) + 1;
    }
    return { rows, page: actualPage, limit, total, allCount: orders.length,
      pendingCount: orders.filter(o => o.status === 'pending').length, tabCount: tab === 'pending' ? orders.filter(o => o.status === 'pending').length : orders.length,
      filterCounts, baseCount: cardBase.length, assignmentCounts,
      // The «العرابين» tab badge: receipts awaiting a manager over ALL orders (the page holds only one page of them).
      // ⚠ Same rule as getDepositReviewOrders; admins only (the review queue is admin-only).
      depositReviewCount: (viewer as any)?.role === 'admin' ? orders.reduce((n, o: any) => n + (o.depositReceipts || [])
        .filter((r: any) => r.status === 'معلق' && (r.workflow?.version !== 2 || r.workflow.stage === 'requested')).length, 0) : null,
      starredCount: cardBase.filter(o => (!statusFilter || matchesCard(o, statusFilter)) && !!o.starred).length,
      filteredIds: filtered.filter(o => o.status === 'pending' && !o.cancelled).map(o => String(o._id)),
      selectionRows: filtered.filter(o => o.status === 'pending' && !o.cancelled).map(o => {
        const byMethod: Record<string, number> = {};
        for (const receipt of o.depositReceipts || []) if (receipt.status === 'معتمد')
          byMethod[receipt.method] = round2((byMethod[receipt.method] || 0) + (Number(receipt.amount) || 0));
        if (o.status === 'approved' && !(o.depositReceipts || []).length && o.depositMethod)
          byMethod[o.depositMethod] = Number(o.depositAmount) || 0;
        return { _id: o._id, status: o.status, cancelled: o.cancelled, total: o.total, byMethod };
      }),
      depositSummary: canSeeShopifyDepositTotals(reportViewer) ? depositSummary
        : { ...depositSummary, instapay: null, vodafone: null, amountsHidden: true },
      panelFacets,
      kpiStats: kpiAllowed && Number.isFinite(kpiTo)
        ? { ...kpiStats(kpiFrom, kpiTo), prevReceived: kpiPrevAllowed ? kpiStats(kpiPrevFrom, kpiPrevTo).received : null }
        : null,
      kpiDenied: !kpiAllowed,
      pendingCancelCount: orders.filter(o => o.cancelRequest?.status === 'معلق').length,
      pendingEditCount: orders.filter(o => o.editRequest?.status === 'معلق').length,
    };
  }

  // Fetch only the orders that have a receipt waiting in the review queue.
  async getDepositReviewOrders(): Promise<Record<string, any>[]> {
    return this.shopifyOrderModel.find({ depositReceipts: { $elemMatch: {
      status: 'معلق', $or: [{ 'workflow.version': { $ne: 2 } }, { 'workflow.stage': 'requested' }],
    } } }).select('-rawData -editHistory -editRequestHistory -assignmentHistory -localItemsBaseline')
      .sort({ createdAt: -1 }).lean() as any;
  }

  // جلب كل الأوردرات
  async getAllOrders(): Promise<ShopifyOrderDocument[]> {
    return this.shopifyOrderModel.find().sort({ createdAt: -1 }).lean() as any;
  }

  // قبول الأوردر وتحويله لحركة مبيعات
  /**
   * @param carrierCode Which company will ship this order — chosen in the confirm dialog, which
   *   pre-selects `settings.defaultCarrierCode` so the common case stays one click.
   *
   *   ⚠ This parameter is why the method exists in this shape. Before it, approveOrder wrote
   *   `shipCost` and `shipZone` but **never `shipCo`**, so every confirmed Shopify sale carried no
   *   shipping company at all — while the manual form refused to save without one. That single
   *   omission put the whole Shopify volume into the «غير محدد» bucket of the shipping report and
   *   left `order-audit.service.ts`'s per-company breakdown measuring nothing.
   *
   * The deposit is never taken from the approval request. Approved receipts were already booked
   * into the vault and are copied to the sale without another entry. For an older order with no
   * receipts, an explicit paid amount in its Shopify note is booked once during confirmation.
   */
  async approveOrder(orderId: string, approvedBy: string, carrierCode?: string, actorUserId?: string, acknowledgeDivergence = false): Promise<{ success: boolean; txId?: string }> {
    const order = await this.shopifyOrderModel.findById(orderId);
    if (!order) throw new NotFoundException('الأوردر غير موجود');
    if (order.status !== 'pending' || order.cancelled || order.receiptCancelLock) {
      return { success: false };
    }
    const shippingPostponement: any = (order as any).shippingPostponement;
    if (shippingPostponement && ['scheduled', 'due'].includes(shippingPostponement.status)
        && Date.parse(shippingPostponement.dueAt || '') > Date.now()) {
      throw new BadRequestException({ code: 'SHOPIFY_SHIPPING_POSTPONED', dueAt: shippingPostponement.dueAt, message: 'هذا الأوردر مؤجل للشحن حتى الموعد المحدد' });
    }
    if (order.itemSyncConflict) throw new BadRequestException('راجع تعارض أصناف Shopify قبل التحضير والشحن');
    // A Paymob payment not booked yet would leave the deposit at 0 and Bosta would collect the full
    // amount from a customer who already paid online (paymob/paymob.util.ts).
    const paymobBlock = paymobConfirmBlock(order);
    if (paymobBlock) throw new BadRequestException({ code: paymobBlock.code, message: paymobBlock.message });
    if (order.editRequest?.status === 'معلق') throw new BadRequestException('راجع طلب تعديل الأوردر قبل التحضير والشحن');
    // An edit left Soulia's total different from what Shopify charged: confirming needs an explicit acknowledgement.
    const divergence: any = (order as any).shopifyDivergence;
    if (divergence && !acknowledgeDivergence) {
      throw new BadRequestException({ code: 'SHOPIFY_DIVERGENCE_ACK_REQUIRED', divergence,
        message: `إجمالي الطلب في النظام ${divergence.erpTotal} يختلف عن Shopify ${divergence.shopifyTotal} (فرق ${divergence.diff}) — راجع الفرق وأكّد قبل التأكيد` });
    }
    const acknowledgedDivergence = divergence ? { ...divergence, acknowledgedBy: approvedBy, acknowledgedAt: new Date().toISOString() } : null;
    // Shopify bundles (Phase 2): try once more to verify the composition, then refuse a line that carries the
    // bundle's OWN SKU beside its components — its revenue and stock would be counted twice.
    let confirmedBundleSnapshot: any = null;
    if (hasBundles(order.rawData)) {
      try { if (await this.refreshBundles(order, order.rawData)) await order.save(); }
      catch (e) { this.logger.warn(`Bundle verification at confirmation failed for ${order.ref}: ${(e as Error).message}`); }
      const o: any = order;
      const known = o.bundleOriginal?.verified ? o.bundleOriginal : (o.bundleCurrent || buildBundleSnapshot(order.rawData, null));
      const conflicts = bundleParentConflicts(order.rawData, known);
      if (conflicts.length) {
        throw new BadRequestException(`سطر الباقة وأجزاؤها معاً في نفس الأوردر (${conflicts.map(c => c.sku || c.lineId).join('، ')}) — احذف سطر الباقة نفسه قبل التأكيد حتى لا يُحسب الإيراد والمخزون مرتين`);
      }
      // ⚠ The sale's own record — written once here, never overwritten afterwards.
      confirmedBundleSnapshot = o.bundleOriginal?.verified
        ? { ...o.bundleOriginal, confirmedAt: new Date().toISOString() }
        : { ...known, verified: false, unverifiable: true, reason: known?.reason || 'Unverifiable Bundle Composition', confirmedAt: new Date().toISOString() };
    }

    // A receipt still under review is money not yet decided — confirming now would freeze the
    // order without it, and nothing could attach it afterwards.
    if (receiptsIn(order, 'معلق').length) {
      throw new BadRequestException('يوجد عربون قيد المراجعة على هذا الطلب — يجب اعتماده أو رفضه قبل التحضير والشحن');
    }
    const approvedReceipts = receiptsIn(order, 'معتمد');
    if (approvedReceipts.some(r => !r.vaultEntryId) || receiptsIn(order, 'مُسترد').some(r => !r.refundVaultEntryId)) {
      throw new BadRequestException('تسجيل العربون في الخزنة لم يكتمل — أعد المحاولة بعد انتهاء المراجعة');
    }
    // Older Shopify orders may carry a paid deposit only in the customer note.
    // A receipt or an explicit ship-without-deposit decision takes precedence.
    const noteDeposit = !order.shipWithoutDeposit && !(order.depositReceipts || []).length
      ? depositFromShopifyNote(order.notes) : null;
    const paidNow = round2(approvedDepositTotal(order) + (noteDeposit?.amount || 0));
    if (paidNow > (Number(order.total) || 0) + DEPOSIT_TOLERANCE) {
      throw new BadRequestException(
        `العربون المعتمد (${paidNow} ج) أكبر من إجمالي الطلب (${Number(order.total) || 0} ج) — رُدّ الزيادة قبل التحضير والشحن`,
      );
    }
    const remaining = round2(Math.max(0, Number(order.total) - paidNow));
    const payStatus = remaining <= 0 ? 'مكتمل' : 'معلق';
    const depMethod = computeDepositFieldsFromReceipts(order).depositMethod || noteDeposit?.method || order.payment || 'كاش';
    const depositSummary = noteDeposit ? {
      depositAmount: paidNow,
      depositMethod: depMethod,
      depositStatus: remaining <= 0 ? 'full' : 'partial',
      depositPercentage: order.total > 0 ? Math.min(100, Math.round(paidNow / order.total * 100)) : 0,
    } : computeDepositFieldsFromReceipts(order);
    // ⚠ "Shopify" moved cash to nobody — it is the sales channel, not the person who took the
    // deposit. The old `Shopify (${approvedBy})` named whoever happened to click «تأكيد», which is
    // a review action and often not the employee actually handling the order. The assigned staff
    // member (`order.assignedToName`) is who the order — and its deposit — belongs to; falling back
    // to the confirmer's own name (never prefixed with "Shopify") only when nobody is assigned.
    const employee = order.assignedToName || approvedBy || 'غير معروف';

    const now = new Date();
    // المعاملة بتتسجل بتاريخ إنشاء الأوردر الأصلي في شوبيفاي، مش تاريخ لحظة الإرسال لسجل المعاملات
    const orderDateSource = order.shopifyCreatedAt ? new Date(order.shopifyCreatedAt) : now;
    const date = `${orderDateSource.getFullYear()}-${String(orderDateSource.getMonth() + 1).padStart(2, '0')}-${String(orderDateSource.getDate()).padStart(2, '0')}`;

    // لحظة التأكيد — تُحسب مرة واحدة وتُكتب على المعاملة وعلى الأوردر معاً، فلا ينفصل
    // reviewedAt عن confirmedAt بفارق أجزاء الثانية بين الاثنين.
    const confirmedAt = now.toISOString();

    // One line per receipt, each with its own vault — a cancellation later refunds each from the
    // segment it came into (performCancellation), not the whole deposit from one.
    const depositsLog = approvedReceipts.map((r) => ({
      id: r.id,
      amount: r.amount,
      method: r.method,
      note: r.source === 'paymob' ? 'مدفوع إلكترونيًا عبر Paymob (مؤكَّد من Paymob)' : r.noImage ? 'عربون — بدون صورة تحويل (معتمد)' : 'عربون — إيصال تحويل معتمد',
      date: r.reviewedAt || now.toISOString(),
      by: r.submittedBy,
      source: 'deposit-receipt',
      receiptId: r.id,
      vaultTxNo: r.vaultTxNo || '',
    }));
    if (noteDeposit) depositsLog.push({
      id: crypto.randomUUID(), amount: noteDeposit.amount, method: depMethod,
      note: 'عربون من ملاحظة أوردر Shopify', date: confirmedAt, by: employee,
      source: 'shopify-note', receiptId: '', vaultTxNo: '',
    });
    const depositReceiptsSnapshot = approvedReceipts.map((r) => ({
      id: r.id,
      amount: r.amount,
      method: r.method,
      imageKey: r.imageKey,
      imageDeleted: !!r.imageDeleted,
      noImage: !!r.noImage,
      noImageReason: r.noImageReason || '',
      ...(r.duplicateReview ? { duplicateReview: r.duplicateReview } : {}),
      // A Paymob payment keeps what the invoice, its print and image show (masked payer only).
      ...(r.source === 'paymob' ? { source: 'paymob', paymob: r.paymob || null } : {}),
      needsReview: !!r.needsReview,
      submittedBy: r.submittedBy,
      submittedAt: r.submittedAt,
      reviewedBy: r.reviewedBy || '',
      reviewedAt: r.reviewedAt || '',
      vaultTxNo: r.vaultTxNo || '',
      senderName: r.senderName ?? r.ocr?.senderName ?? '',
      senderBank: r.senderBank ?? r.ocr?.senderBank ?? '',
      senderHandle: r.senderHandle ?? r.ocr?.senderHandle ?? '',
      senderPhone: r.senderPhone ?? r.ocr?.senderPhone ?? '',
      transferDateText: r.transferDateText ?? r.ocr?.dateText ?? '',
      transferReference: r.transferReference ?? r.ocr?.reference ?? '',
      screenshotTime: r.screenshotTime ?? r.ocr?.screenshotTime ?? '',
      screenshotTimeSource: r.screenshotTimeSource || r.ocr?.screenshotTimeSource || '',
      ocrAmount: r.ocr?.amount ?? null,
      ocrMethod: r.ocr?.method || '',
    }));

    // تنظيف ref من أي # مسبقة (دعم بيانات قديمة)
    const cleanRef = String(order.ref || '').replace(/^#+/, '');

    // shippingBostaCity is the English Bosta-accepted city name (most reliable)
    const bostaCity = (order as any).shippingBostaCity || order.shippingCity || '';
    const shipZone = cityToShipZone(bostaCity);

    // Carrier — required, exactly as it is on the manual form. Falling back to the configured
    // default keeps a caller that omits it working, but an UNKNOWN code is rejected rather than
    // dropped: the operator is still on screen to correct it, and a silently dropped carrier is
    // the failure this whole change exists to end.
    const [settingsDoc, invSnapshotBefore] = await Promise.all([
      this.settingsService.getSettings(),
      this.transactionsService.getInventory(),
    ]);
    const resolvedCarrier =
      String(carrierCode || '').trim() || String((settingsDoc as any).defaultCarrierCode || '').trim();
    if (resolvedCarrier && !isValidCarrier(resolvedCarrier)) {
      throw new BadRequestException('شركة الشحن غير معروفة');
    }
    // `shipCost` here is what the CUSTOMER was charged (Shopify's shipping_lines), not what the
    // carrier costs us — hence source 'shopify'. Recording that distinction is what will let the
    // two be compared once actualShipCost is captured.
    const shipTariff = resolvedCarrier
      // «شحن مجاني» → the customer is charged 0 (shopify-order-total.util.ts).
      ? { zone: shipZone, price: (order as any).freeShipping ? 0 : (Number(order.shipCost) || 0), source: 'shopify' as const, at: confirmedAt }
      : null;

    // Pre-creation stock snapshot for the Inventory Movement Log — taken BEFORE the
    // transaction exists so this order's own items don't pollute their own "before"
    // balance. Mirrors TransactionsService.create(); see recordInventoryMovementForSale.
    await this.transactionsService.assertWarehouseSale(order.items, 'MAIN', invSnapshotBefore);

    // Claim confirmation against the exact receipt snapshot. A concurrent upload, edit, refund,
    // cancellation or second confirm must not record a stale deposit or create another sale.
    this.applyDerivedDeposit(order);
    const receiptSnapshot = order.toObject().depositReceipts || [];
    const receiptMatch = receiptSnapshot.length
      ? { depositReceipts: receiptSnapshot }
      : { $or: [{ depositReceipts: { $size: 0 } }, { depositReceipts: { $exists: false } }] };
    const postponementFence = { $or: [
      { 'shippingPostponement.status': { $nin: ['scheduled', 'due'] } },
      { 'shippingPostponement.dueAt': { $lte: confirmedAt } },
    ] };
    const completesPostponement = !!shippingPostponement && ['scheduled', 'due'].includes(shippingPostponement.status);
    const claimed = await this.shopifyOrderModel.findOneAndUpdate(
      { _id: order._id, status: 'pending', cancelled: { $ne: true }, 'editRequest.status': { $ne: 'معلق' }, receiptCancelLock: { $in: ['', null] }, total: order.total, ...(noteDeposit ? { notes: order.notes, shipWithoutDeposit: { $in: [false, null] } } : {}), $and: [receiptMatch, postponementFence] },
      { $set: {
        status: 'approved', reviewedBy: approvedBy, reviewedAt: confirmedAt,
        ...depositSummary, depositDetectedAt: order.depositDetectedAt,
        ...(completesPostponement ? { 'shippingPostponement.status': 'completed', 'shippingPostponement.completedAt': confirmedAt, 'shippingPostponement.completedBy': approvedBy } : {}),
      }, ...(completesPostponement ? { $push: { shippingPostponementHistory: { action: 'completed', dueAt: shippingPostponement.dueAt, by: approvedBy, byId: actorUserId || '', at: confirmedAt } } } : {}) },
      { new: true },
    ).exec();
    if (!claimed) throw new BadRequestException('تغيّر الأوردر أو العربون — حدّث البيانات وأعد المحاولة');

    // ⚠ This invoice skips TransactionsService.create, so it stamps its own lines here: the cost
    // from the same stock snapshot (shared/line-cost.util.ts) and the price source — 'shopify',
    // the system price kept as listPrice (shared/price-offer.util.ts).
    const confirmedItems = stampSaleLinePrices(
      stampSaleLineCosts(
        (order.toObject ? order.toObject().items : order.items) as any[],
        (code) => { const row = (invSnapshotBefore as any[]).find((r) => String(r.code || '').trim() === code); return row ? knownUnitCost(row) : null; },
        confirmedAt,
      ),
      (code) => (invSnapshotBefore as any[]).find((r) => String(r.code || '').trim() === code) || null,
      String(confirmedAt).slice(0, 10), 'shopify',
    );
    // A line whose offer was taken off before confirming keeps that record on the invoice
    // (identical to what the order holds, so no perm is involved here).
    const settledConfirmed = this.transactionsService.settleOfferRemovalsOrThrow(confirmedItems as any[],
      (order.toObject ? order.toObject().items : order.items) as any[], approvedBy, 'admin', [],
      (line) => (invSnapshotBefore as any[]).find((r) => String(r.code || '').trim() === String(line?.code || '').trim()) || null).items;
    let tx: TransactionDocument;
    let createdTxId = '';
    try {
      // ⚠ مقصوص بخصم Shopify نفسه: الخصم اليدوي والأكواد عمرهم ما بيتحسبوا خصم شحن.
    // «شحن مجاني» (an employee waived shipping before confirming): the customer is charged 0 shipping, so the
    // invoice's shipCost is 0 and its discount is the items' part only (shopify-order-total.util.ts). The shipping
    // Shopify listed is kept in `freeShipping` for the record.
    const confirmedFree = confirmedFreeShipping(order as any);
    const confirmedShipCost = confirmedFree ? confirmedFree.shipCost : order.shipCost;
    const confirmedSd = confirmedFree ? 0 : clampShippingDiscount(order.shippingDiscount, order.shipCost,
      Math.min(Number(order.discount) || 0, Number(order.itemsTotal) || Number.MAX_SAFE_INTEGER));
    const confirmedSdCodes = confirmedSd > 0 ? shopifyShippingDiscountCodes(order.rawData) : [];
    const confirmedLines = (settledConfirmed as any[]).map((it: any) => (it.shopifyLineId && !it.lineId ? { ...it, lineId: 'sh:' + it.shopifyLineId } : it));
    const confirmedBundleField = confirmedBundleSnapshot ? { bundleSnapshot: confirmedBundleSnapshot } : {};
    const confirmedDiscount = confirmedFree ? confirmedFree.discount
      : Math.min((Number(order.discount) || 0) + (Number(order.codesDiscount) || 0) + (Number(order.manualDiscount) || 0),
        Number(order.itemsTotal) || Number.MAX_SAFE_INTEGER);
    const confirmedSmartBundles = await this.transactionsService.smartBundlesFor({
      items: confirmedLines, discountCodeId: order.discountCodeId || '', discount: confirmedDiscount,
      shippingDiscount: confirmedSd, shipCost: confirmedShipCost, itemsTotal: order.itemsTotal, total: order.total,
    });
    const confirmedFreeShippingField = confirmedFree ? { freeShipping: confirmedFree.freeShipping } : {};
    const confirmedDivergenceField = acknowledgedDivergence ? { shopifyDivergence: acknowledgedDivergence } : {};
    const confirmedShippingDiscount = confirmedSd > 0
      ? { shippingDiscount: confirmedSd, shippingDiscountSource: 'order', ...(confirmedSdCodes.length ? { shippingDiscountCodes: confirmedSdCodes } : {}) }
      : {};
    tx = await this.txModel.create({
      date,
      warehouseCode: 'MAIN',
      type: 'مبيعات',
      client: order.client,
      phone: order.phone,
      ref: cleanRef,
      notes: order.notes,
      payment: depMethod,
      depMethod,
      deposit: paidNow,
      initialDeposit: paidNow,
      shipWithoutDeposit: !!claimed.shipWithoutDeposit && paidNow <= 0,
      depositDecision: claimed.depositDecision || null,
      depositDecisionHistory: claimed.depositDecisionHistory || [],
      remaining,
      deposits: depositsLog,
      depositReceipts: depositReceiptsSnapshot,
      // ⚠ الفاتورة دي مابتعدّيش على TransactionsService.create، فلازم تحفظ تكلفة سطورها هنا
      // من نفس لقطة المخزون (خطوة 2 — shared/line-cost.util.ts).
      // The Shopify line id becomes the invoice line id, so later edits carry cost/price by the exact line.
      items: confirmedLines,
      ...confirmedBundleField,
      ...confirmedDivergenceField,
      total: order.total,
      itemsTotal: order.itemsTotal,
      shipCost: confirmedShipCost,
      ...confirmedFreeShippingField,
      shipZone,
      carrierCode: resolvedCarrier,
      shipCo: resolvedCarrier ? carrierLabel(resolvedCarrier, 'en') : '',
      shipTariff,
      // ⚠ `tx.discount` هو **إجمالي** الخصم على الحركة، لا خصم شوبيفاي وحده: نموذج
      //   سجل المعاملات يحفظ رقماً واحداً في `discount`، ولا يكتب `manualDiscount`
      //   إطلاقاً. وكل ما يقرأ الخصم بعد ذلك يقرأ `discount`:
      //     · `totalDiscounts` في لوحة التحكم والتقارير (`getDashboard`/`getReports`)
      //     · شارة الخصم في جدول الحركات وصفحة الفاتورة
      //     · تقرير أكواد الخصم
      //   `manualDiscount` مخزَّن للعرض فقط ولا يقرأه الخادم في أي تجميع — تركُ
      //   الخصم الإضافي خارج `discount` كان يجعل الفاتورة تعرض إجمالياً منخفضاً
      //   (صحيحاً) بجانب خصمٍ أقلّ منه، والـKPI يُبلغ عن خصومات أقلّ مما مُنح فعلاً.
      // ⚠ يُقصّ عند `itemsTotal` كمجموعة واحدة تماماً كـ`computeShopifyOrderTotal`
      //   الذي حسب `order.total` — وإلا اختلف الرقمان على الفاتورة نفسها.
      discount: confirmedDiscount,
      // الجزء من `discount` اللي Shopify عمله على الشحن — تصنيف للتقارير بس (shared/sale-discount.util.ts).
      ...confirmedShippingDiscount,
      // يبقى مخزَّناً كتفصيل: «كم منه قرّره موظف؟» سؤال مراجعة لا يجيب عنه المجموع.
      manualDiscount: Number(order.manualDiscount) || 0,
      manualDiscountType: order.manualDiscountType || 'fixed',
      discountCodeId: order.discountCodeId || '',
      discountCode: order.discountCode || '',
      discountCodeType: order.discountType || '',
      shopifyDiscountCodes: order.shopifyDiscountCodes?.length ? order.shopifyDiscountCodes : shopifyDiscountCodesOf(order.rawData),
      // How the customer chose to pay at checkout — display only (the vault is `payment`/`depMethod`).
      checkoutPayment: (order as any).checkoutPayment || checkoutPaymentFromNames(order.rawData),
      appliedBundles: confirmedSmartBundles,
      // التعليقات تنتقل مع الأوردر إلى حركته فتبقى مقروءة بعد التحوّل لفاتورة، ومربوطة
      // برقم الأوردر عبر shopifyOrderId/ref أدناه.
      comments: order.comments || [],
      commentReactions: order.commentReactions || [],
      // Preserve the original audit details; confirmation adds invoice fields that
      // must not be reported as changes made by the last employee who edited it.
      editHistory: (order.editHistory || []).map(entry => ({ ...entry, source: 'shopify' })),
      payStatus,
      employee,
      source: 'shopify',
      shopifyOrderId: order.shopifyId,
      shopifyCreatedAt: order.shopifyCreatedAt || '',
      assignedToName: order.assignedToName || '',
      assignedAt: order.assignedAt || '',
      confirmedByName: approvedBy || '',
      confirmedAt: confirmedAt,
      depositDetectedAt: order.depositDetectedAt || '',
      shippingAddress: order.shippingAddress || '',
      customerEmail: order.customerEmail || shopifyContact(order.rawData).customerEmail,
      shopifyCustomerId: order.shopifyCustomerId || shopifyContact(order.rawData).shopifyCustomerId,
      shippingCity: order.shippingCity || '',
      shippingGov: (order as any).shippingGov || '',
      shippingBostaCity: bostaCity,
      pickupStatus: 'Pending',
      cancelled: false,
      archived: false,
      });
      createdTxId = String(tx._id);
      if (noteDeposit) {
        await this.vaultService.addSystemEntry(
          noteDeposit.amount, depMethod,
          `عربون مبيعات #${cleanRef} — ${order.client || ''} (من ملاحظة Shopify)`,
          date, 'ديبوزت مبيعات', cleanRef, { customer: order.client || '' }, employee,
          { transactionId: String(tx._id), shopifyOrderId: order.shopifyId, source: 'shopify-note' },
        );
      }
    } catch (err) {
      // A failed create or note-deposit vault write leaves no sale.
      if (createdTxId) await this.txModel.deleteOne({ _id: createdTxId });
      await this.shopifyOrderModel.updateOne(
        { _id: order._id, status: 'approved', reviewedAt: confirmedAt },
        { $set: { status: 'pending', reviewedBy: order.reviewedBy || '', reviewedAt: order.reviewedAt || '' } },
      ).exec();
      throw err;
    }

    // إيصالات التحويل لا تُقيد مجددًا؛ قيد الملاحظة وحده سُجل أعلاه عند إنشاء المعاملة.

    // سجل حركة المخزون — لازم يتكتب هنا لأن approveOrder بتكتب المعاملة مباشرة
    // على txModel وبتتخطى TransactionsService.create() اللي بتسجل الحركة عادة.
    await this.recordInventoryMovementForSale(tx, invSnapshotBefore, approvedBy);

    // إرسال أحداث التحديث الفوري (inventory + transactions)
    this.emit('tx:created', { tx, by: approvedBy });
    this.emit('inventory:changed', {
      reason: 'tx:created',
      txId: String(tx._id),
      txType: tx.type,
      items: (tx.items || []).map((it: any) => ({ name: it.name, qty: it.qty })),
    });

    // Uploads abandoned before submission have no further use once the order is a transaction.
    this.logger.log(`✅ تم قبول أوردر Shopify: ${cleanRef}`);
    // Preparation is announced once by setPickupPreparing, after the group is saved.
    await Promise.all([
      this.followUpsService?.closeForOrder({ transactionId: String(tx._id), shopifyOrderIds: [String(order._id), order.shopifyId], orderRef: order.ref }, 'confirmed', paidNow > 0 ? 'تم دفع العربون' : 'سيتم الشحن بدون عربون', approvedBy),
      this.depositReceipts.discardDrafts(String(order._id)),
    ]);
    // The transaction now owns the deposit (a note-only deposit is first booked here).
    if (paidNow > 0) await this.depositMetafields?.requestSync(order.shopifyId, 'order-confirmed');
    else await this.depositMetafields?.requestSyncIfTracked(order.shopifyId, 'order-confirmed');
    return { success: true, txId: String(tx._id) };
  }

  /**
   * Writes the سجل حركة المخزون rows for a Shopify sale.
   *
   * approveOrder creates its transaction straight on txModel rather than through
   * TransactionsService.create(), so none of that method's side effects run — this
   * replicates the movement-logging block at transactions.service.ts (create()).
   * A Shopify order is always type 'مبيعات', so the movement is always sign -1.
   *
   * `snapshotBefore` MUST be the getInventory() result taken before the transaction
   * was created, or qtyBefore already absorbs this order's own deduction.
   *
   * Never throws: the sale and its vault entry are already committed by this point,
   * and a logging failure must not fail an order that has otherwise succeeded.
   */
  private async recordInventoryMovementForSale(
    tx: TransactionDocument,
    snapshotBefore: Array<{ _id: string; code: string; name: string; current: number; warehouseBalances?: Record<string, number> }>,
    employee: string,
  ): Promise<void> {
    try {
      const byCodeBefore = new Map(
        snapshotBefore.map((r) => [String(r.code).trim(), r]),
      );
      const entries: RecordMovementEntry[] = [];
      const skipped: string[] = [];

      for (const item of tx.items || []) {
        const code = String(item.code || '').trim();
        const invRow = byCodeBefore.get(code);
        if (!invRow) {
          // Shopify line items are copied verbatim, so a SKU that matches no product
          // code yields no movement row. Silent in create(); named here, because for a
          // Shopify order this is the likely failure and it is otherwise invisible.
          skipped.push(`${item.name || '?'}${code ? ` (${code})` : ' (بدون كود)'}`);
          continue;
        }
        const qtyBefore = Number(invRow.warehouseBalances?.[tx.warehouseCode || 'MAIN'] ?? invRow.current);
        const qtyDelta = -(Number(item.qty) || 0);
        entries.push({
          productId: invRow._id,
          productCode: code,
          productName: item.name || invRow.name,
          type: 'مبيعات',
          warehouseCode: tx.warehouseCode || 'MAIN',
          qtyDelta,
          qtyBefore,
          qtyAfter: qtyBefore + qtyDelta,
          sourceTransactionId: String(tx._id),
          sourceTransactionRef: tx.ref || String(tx._id),
          sourceType: 'transaction-create',
          by: employee || 'Shopify',
        });
      }

      if (skipped.length) {
        this.logger.warn(
          `[approveOrder] tx ${tx.ref}: ${skipped.length} صنف بدون مطابقة في المخزن، لم تُسجَّل حركته — ${skipped.join('، ')}`,
        );
      }
      await this.inventoryMovementsService.record(entries);
    } catch (err) {
      this.logger.error(
        `[approveOrder] inventory movement logging failed for tx ${tx._id}: ${(err as Error).message}`,
        (err as Error).stack,
      );
    }
  }

  /**
   * One-off repair for Shopify sales approved BEFORE approveOrder logged inventory
   * movements. Writes the missing 'مبيعات' rows for the given transaction refs.
   *
   * ⚠ qtyBefore/qtyAfter are RECONSTRUCTED, not recovered — the true historical
   * balance was never recorded. Current stock already reflects these sales (it is
   * derived from the transactions themselves), so using getInventory() directly
   * would double-count. Instead each row is rewound from the present balance:
   *
   *     qtyAfter  = current stock + (qty of every LATER movement already logged)
   *     qtyBefore = qtyAfter + qty sold
   *
   * That is exact only if no untracked movement happened after this sale. Rows are
   * therefore flagged in `notes` so the log never presents them as original records.
   *
   * Idempotent: a ref that already has movement rows is skipped, never duplicated.
   */
  async backfillMissingSaleMovements(
    refs: string[],
    by: string,
    dryRun = true,
  ): Promise<{
    dryRun: boolean;
    results: Array<{
      ref: string;
      status: 'written' | 'would-write' | 'skipped-existing' | 'not-found' | 'not-eligible' | 'no-items-matched';
      rows?: Array<{ code: string; name: string; qty: number; qtyBefore: number; qtyAfter: number }>;
      unmatchedItems?: string[];
      note?: string;
    }>;
  }> {
    const results: Array<{
      ref: string;
      status: 'written' | 'would-write' | 'skipped-existing' | 'not-found' | 'not-eligible' | 'no-items-matched';
      rows?: Array<{ code: string; name: string; qty: number; qtyBefore: number; qtyAfter: number }>;
      unmatchedItems?: string[];
      note?: string;
    }> = [];

    const inventory = await this.transactionsService.getInventory();
    const invByCode = new Map(inventory.map((r) => [String(r.code).trim(), r]));

    for (const rawRef of refs) {
      const ref = String(rawRef || '').replace(/^#+/, '').trim();
      if (!ref) continue;

      const tx = await this.txModel.findOne({ ref }).exec();
      if (!tx) {
        results.push({ ref, status: 'not-found' });
        continue;
      }
      if (tx.type !== 'مبيعات' || tx.cancelled || tx.archived) {
        results.push({
          ref,
          status: 'not-eligible',
          note: `النوع "${tx.type}"${tx.cancelled ? ' — ملغاة' : ''}${tx.archived ? ' — مؤرشفة' : ''}`,
        });
        continue;
      }

      // Idempotency. The question is specifically "is the CREATE row missing?", not
      // "does this ref have any row at all": a transaction edited after creation carries
      // 'transaction-update' rows, and counting those as proof would permanently block
      // the repair of the very row that is actually missing.
      const existingCreate = await this.inventoryMovementsService.countBySourceType(
        ref,
        'transaction-create',
      );
      if (existingCreate > 0) {
        results.push({
          ref,
          status: 'skipped-existing',
          note: `يوجد ${existingCreate} حركة إنشاء مسجّلة بالفعل لهذا المرجع`,
        });
        continue;
      }

      const entries: RecordMovementEntry[] = [];
      const preview: Array<{ code: string; name: string; qty: number; qtyBefore: number; qtyAfter: number }> = [];
      const unmatched: string[] = [];

      for (const item of tx.items || []) {
        const code = String(item.code || '').trim();
        const invRow = invByCode.get(code);
        if (!invRow) {
          unmatched.push(`${item.name || '?'}${code ? ` (${code})` : ' (بدون كود)'}`);
          continue;
        }
        const qty = Number(item.qty) || 0;

        // Rewind: sum the deltas of every movement logged AFTER this sale, then undo them
        // from the current balance to land on this sale's qtyAfter.
        const laterDelta = await this.inventoryMovementsService.sumDeltaAfter(
          code,
          (tx as unknown as { createdAt?: Date }).createdAt,
        );
        const qtyAfter = invRow.current - laterDelta;
        const qtyBefore = qtyAfter + qty;

        preview.push({ code, name: item.name || invRow.name, qty, qtyBefore, qtyAfter });
        entries.push({
          productId: invRow._id,
          productCode: code,
          productName: item.name || invRow.name,
          type: 'مبيعات',
          qtyDelta: -qty,
          qtyBefore,
          qtyAfter,
          sourceTransactionId: String(tx._id),
          sourceTransactionRef: ref,
          sourceType: 'transaction-create',
          by: tx.employee || 'Shopify',
          notes: `تسجيل بأثر رجعي — الحركة لم تُسجَّل وقت إنشاء المعاملة (أوردر Shopify). الرصيد قبل/بعد محسوب رجوعياً. نُفِّذ بواسطة ${by}`,
        });
      }

      if (!entries.length) {
        results.push({ ref, status: 'no-items-matched', unmatchedItems: unmatched });
        continue;
      }

      if (dryRun) {
        results.push({ ref, status: 'would-write', rows: preview, unmatchedItems: unmatched.length ? unmatched : undefined });
        continue;
      }

      await this.inventoryMovementsService.record(entries);
      this.logger.log(`[backfill] كُتبت ${entries.length} حركة مخزون للمرجع ${ref} بواسطة ${by}`);
      results.push({ ref, status: 'written', rows: preview, unmatchedItems: unmatched.length ? unmatched : undefined });
    }

    return { dryRun, results };
  }

  // ترقية: حفظ shopifyCreatedAt في transactions القديمة التي تفتقده
  async backfillShopifyCreatedAt(): Promise<{ updated: number }> {
    const txs = await this.txModel.find({ shopifyOrderId: { $exists: true, $ne: '' }, shopifyCreatedAt: { $in: [null, '', undefined] } }).lean();
    let updated = 0;
    for (const tx of txs) {
      const order = await this.shopifyOrderModel.findOne({ shopifyId: tx.shopifyOrderId }).lean();
      if (order?.shopifyCreatedAt) {
        await this.txModel.updateOne({ _id: tx._id }, { $set: { shopifyCreatedAt: order.shopifyCreatedAt } });
        updated++;
      }
    }
    return { updated };
  }

  // تحديث items الأوردر (تعديل المنتجات غير المعرّفة)
  /**
   * إجمالي الأوردر بعد كل الخصومات.
   *
   * ⚠ الخصومات الثلاثة تُجمع ثم تُقص عند `itemsTotal` كمجموعة واحدة، لا كل واحد على حدة —
   *   قص كل خصم بمفرده يسمح لمجموعها بتجاوز قيمة الأصناف فيخرج إجمالي سالب. نفس حارس
   *   `getEffectiveDiscount` في سجل المعاملات.
   *
   * `discount` هنا هو خصم شوبيفاي، و`manualDiscount`/`codesDiscount` خصومنا الإضافية.
   */
  private computeShopifyOrderTotal(order: ShopifyOrderMoneyInput): { totalDiscount: number; total: number } {
    // One rule, also used by the edit checks and the confirmation (shopify-order-total.util.ts):
    // with «شحن مجاني» the customer pays no shipping.
    const money = shopifyOrderMoney(order);
    return { totalDiscount: money.totalDiscount, total: money.total };
  }

  /**
   * يضيف سطراً إلى سجل تعديلات الأوردر.
   *
   * ⚠ `markModified('editHistory')` إلزامي — الحقل مصفوفة `[Object]` بلا مخطط فرعي،
   *   وmongoose لا يرصد التغيير داخلها تلقائياً، فبدونه يُحفظ الأوردر ولا يُكتب السجل.
   */
  private pushOrderHistory(
    order: ShopifyOrderDocument,
    entry: {
      action: string;
      editedBy: string;
      before: Record<string, unknown>;
      after: Record<string, unknown>;
      changes: string[];
    },
  ): void {
    if (!entry.changes.length) return; // لا تسجّل حفظاً لم يغيّر شيئاً
    order.editHistory = [
      ...(order.editHistory || []),
      { editedAt: new Date().toISOString(), ...entry },
    ];
    order.markModified('editHistory');
  }

  /**
   * فروق الأصناف سطراً سطراً — أُضيف / حُذف / تغيّرت كميته أو سعره.
   *
   * ⚠ كان السجل يكتب «عدد الأصناف: 4 ← 2» فقط، وهو رقم لا يقول أيّ صنف خرج. ومع
   *   استبدالٍ (حذف صنف وإضافة آخر) لا يتغيّر العدد أصلاً فلا يُسجَّل شيء إطلاقاً —
   *   تعديلٌ كامل على الأوردر بلا أثر. السطر الآن يسمّي الصنف.
   *
   * ⚠ المفتاح `productId || code || name`: صنف شوبيفاي غير مطابَق لا يحمل productId،
   *   ولو فُهرس بالاسم وحده لاندمج صنفان مختلفان يحملان الاسم نفسه.
   * ⚠ الأصناف المكرّرة بنفس المفتاح تُجمَّع كمياتها بدل أن يطغى آخرها، وإلا قرأ
   *   السطر نقصاً في الكمية لم يحدث.
   */
  private diffOrderItems(oldItems: any[], newItems: any[]): string[] {
    const keyOf = (i: any) =>
      String(i?.productId || i?.code || i?.name || '').trim().toLowerCase();
    const index = (arr: any[]) => {
      const m = new Map<string, { name: string; qty: number; price: number }>();
      for (const i of arr || []) {
        const k = keyOf(i);
        if (!k) continue;
        const prev = m.get(k);
        const qty = Number(i?.qty) || 0;
        if (prev) prev.qty += qty;
        else m.set(k, { name: String(i?.name || i?.code || '—'), qty, price: Number(i?.price) || 0 });
      }
      return m;
    };
    const a = index(oldItems);
    const b = index(newItems);
    const lines: string[] = [];

    for (const [k, v] of b) {
      if (!a.has(k)) lines.push(`أُضيف صنف: ${v.name} (كمية ${v.qty})`);
    }
    for (const [k, v] of a) {
      if (!b.has(k)) lines.push(`حُذف صنف: ${v.name} (كمية ${v.qty})`);
    }
    for (const [k, oldV] of a) {
      const newV = b.get(k);
      if (!newV) continue;
      if (oldV.qty !== newV.qty) lines.push(`كمية ${newV.name}: ${oldV.qty} ← ${newV.qty}`);
      if (oldV.price !== newV.price) lines.push(`سعر ${newV.name}: ${oldV.price} ← ${newV.price}`);
    }
    return lines;
  }

  private editWriteFilter(order: any) {
    return { _id: order._id, status: 'pending', cancelled: { $ne: true },
      ...(order.updatedAt ? { updatedAt: order.updatedAt } : { __v: order.__v ?? 0 }) };
  }

  private async prepareOrderEdit(order: any, input: OrderEditInput, actor: OrderEditActor) {
    if (order.status !== 'pending' || order.cancelled) throw new BadRequestException('يمكن تعديل أوردر معلق غير ملغى فقط؛ عدّل الفاتورة للأوردر المؤكد');
    const before = orderEditSnapshot(order);
    const patch: Record<string, any> = {};
    const changes: string[] = [];
    if (input.items && input.itemConflict) throw new BadRequestException('اختر مسار تعديل أصناف واحد');
    if (input.items || input.itemConflict) {
      let items = input.items;
      if (input.itemConflict) {
        const { source, revision } = input.itemConflict;
        const conflict = order.itemSyncConflict;
        if (!['local', 'shopify'].includes(source) || !conflict || revision !== (conflict.revision || conflict.detectedAt)) {
          throw new BadRequestException('تغيّر تعارض الأصناف — حدّث الأوردر وراجعه مجددًا');
        }
        items = source === 'shopify' ? applyShopifyConflictItems(order.items || [], conflict.shopifyItems, conflict.conflictingKeys) : order.items;
        patch.itemSyncConflict = null;
        changes.push(source === 'shopify' ? 'استخدام أصناف Shopify المتعارضة' : 'الاحتفاظ بأصناف النظام');
      }
      // Shopify line id + bundle fields come from the stored lines, never from the request.
      patch.items = carryShopifyLineFields(order.items || [], carryLineIds(order.items || [], validEditItems(items!)) as any[]);
      // Bundle protection (Phase 3, shared/bundle-guard.util.ts): parts keep Shopify's price, never grow;
      // a removed/reduced part breaks the bundle → the rest at their standalone price on the ORDER's day.
      if (hasBundleLines(order.items || [])) {
        const codes = [...new Set(patch.items.map((i: any) => String(i.code || '').trim()).filter(Boolean))];
        const prods: any[] = codes.length ? await this.productModel.find({ code: { $in: codes } }, { code: 1, sellPrice: 1, priceOffers: 1 }).lean() : [];
        const groupTitle = (g: string) => ((order as any).bundleOriginal || (order as any).bundleCurrent)?.groups?.find((x: any) => String(x.groupId) === g)?.title || '';
        try {
          const guarded = bundleGuard({ stored: order.items || [], incoming: patch.items, day: this.orderDayOf(order), delivered: false,
            confirmBreak: !!(input as any).confirmBundleBreak, titleOf: groupTitle,
            productOf: (line) => prods.find((p) => String(p.code).trim() === String(line?.code || '').trim()) || null });
          patch.items = guarded.items;
          for (const b of guarded.broken) {
            changes.push(`كسر الباقة «${b.title || b.groupId}»: الأجزاء الباقية بسعرها العادي يوم الطلب (${b.lines.map(l => `${l.name || l.code} ${l.from} ← ${l.to}`).join('، ') || 'لا أجزاء باقية'})`);
          }
        } catch (e) {
          if (e instanceof BundleGuardError) throw new BadRequestException({ code: e.code, message: e.message, preview: e.preview || null });
          throw e;
        }
      }
      // شيل عرض من سطر: نفس قاعدة الفاتورة — شيل جديد محتاج promotions-offers، والقديم بيعدّي كما هو.
      if (patch.items.some((i: any) => i.offerRemoved)) {
        const codes = [...new Set(patch.items.map((i: any) => String(i.code || '').trim()).filter(Boolean))];
        const prods: any[] = codes.length ? await this.productModel.find({ code: { $in: codes } }, { code: 1, priceOffers: 1 }).lean() : [];
        const settled = this.transactionsService.settleOfferRemovalsOrThrow(patch.items, order.items || [], actor.name, actor.role, actor.perms || [],
          (line) => prods.find((p) => String(p.code).trim() === String(line?.code || '').trim()) || null);
        patch.items = settled.items;
        for (const a of settled.added) changes.push(`إزالة عرض «${a.offerName}» من ${a.name} — ${a.reason}`);
        (patch as any).__offerRemovals = settled.added;
      }
      patch.itemsTotal = patch.items.reduce((sum: number, item: any) => sum + item.price * item.qty, 0);
      if (!Number.isFinite(patch.itemsTotal)) throw new BadRequestException('إجمالي الأصناف غير صالح');
      patch.localItemsBaseline = order.localItemsBaseline ?? before.items;
      changes.push(...this.diffOrderItems(before.items, patch.items));
      if (patch.itemsTotal !== before.itemsTotal) changes.push(`إجمالي الأصناف: ${before.itemsTotal} ← ${patch.itemsTotal}`);
    }
    if (input.discount) {
      const discount = input.discount;
      patch.manualDiscount = validDiscountAmount(discount.manualDiscount);
      patch.codesDiscount = validDiscountAmount(discount.codesDiscount);
      patch.manualDiscountType = discount.manualDiscountType === 'percent' ? 'percent' : 'fixed';
      patch.discountCodeId = String(discount.discountCodeId || '');
      patch.discountCode = String(discount.discountCode || '');
      const amount = patch.manualDiscount + patch.codesDiscount;
      if (amount > (patch.itemsTotal ?? before.itemsTotal)) throw new BadRequestException('الخصم يتجاوز إجمالي الأصناف');
      // «شحن مجاني»: our own field (the webhook never writes it), so it survives Shopify updates like manualDiscount.
      if (discount.freeShipping !== undefined) {
        const want = discount.freeShipping === true;
        if (want !== !!order.freeShipping) {
          // Owner's rule (Nov 27, 2026): staff need `shopify-free-shipping` to ask for it, and it always
          // reaches the manager for approval (submitOrderEdit never applies it directly for staff).
          if (actor.role !== 'admin' && !(actor.perms || []).includes(FREE_SHIPPING_PERM)) {
            throw new ForbiddenException('تفعيل الشحن المجاني يحتاج صلاحية «طلب شحن مجاني»');
          }
          const ship = Number(order.shipCost) || 0;
          if (want && ship <= 0) throw new BadRequestException('لا يوجد شحن على هذا الأوردر لإلغائه');
          patch.freeShipping = want ? { amount: ship, by: actor.name, byId: actor.id, at: new Date().toISOString() } : null;
          changes.push(want ? `تفعيل الشحن المجاني: لا يُحصَّل الشحن (${ship}) من العميل` : `إلغاء الشحن المجاني: يُحصَّل الشحن (${ship}) من العميل`);
        }
      }
      const freeOn = patch.freeShipping !== undefined ? !!patch.freeShipping : !!order.freeShipping;
      const money = shopifyOrderMoney({ ...before, shippingDiscount: order.shippingDiscount, ...patch, freeShipping: freeOn });
      // Our discount beyond what Shopify left of the items would be cut silently by the cap — refuse it instead
      // (only when the discount is being changed, so an unrelated edit is never blocked by an old figure).
      const discountChanged = patch.manualDiscount !== (before.manualDiscount || 0)
        || patch.codesDiscount !== (before.codesDiscount || 0) || patch.freeShipping !== undefined;
      if (discountChanged && amount > money.room + 0.005) {
        throw new BadRequestException({ code: 'DISCOUNT_OVER_ROOM', room: money.room, amount,
          message: `الخصم الإضافي (${amount}) يتجاوز ما تبقّى من قيمة الأصناف بعد خصم Shopify (${money.room}) — لإلغاء الشحن استخدم «شحن مجاني»` });
      }
      // The waived shipping is a concession like any discount: it counts toward the manager-approval limit.
      const approvalAmount = Math.round((amount + money.concession) * 100) / 100;
      // A direct-edit permission never bypasses the manual-entry discount ceiling.
      if (approvalAmount > 0 && actor.role !== 'admin') {
        const settings = await this.settingsService.getSettings();
        if (settings.otpEnabled !== false && approvalAmount > Number(settings.highValueDiscountLimit ?? 200)) {
          const otp = await this.discountOtpService.assertOtpForTransaction(discount.highValueDiscountOtpId || '', approvalAmount);
          if (otp.requestedById !== actor.id || String(otp.txRef).replace(/^#+/, '') !== String(order.ref).replace(/^#+/, '') || (otp.kind && otp.kind !== 'discount') || Date.parse(otp.expiresAt) <= Date.now()) {
            throw new BadRequestException('كود الخصم لا يخص هذا الموظف والأوردر أو انتهت صلاحيته');
          }
          patch.highValueDiscountOtpId = discount.highValueDiscountOtpId;
        }
      }
      for (const [key, label] of [['manualDiscount', 'الخصم اليدوي'], ['codesDiscount', 'خصم الأكواد'], ['discountCode', 'كود الخصم'], ['manualDiscountType', 'نوع الخصم']] as const) {
        if (before[key] !== patch[key]) changes.push(`${label}: ${before[key]} ← ${patch[key]}`);
      }
    }
    // Codes and extra discounts apply to the lines OUTSIDE bundles by default (owner's decision). Going over
    // that needs `shopify-bundle-discount-override` and a written reason — kept in the history.
    if ((input.items || input.discount) && hasBundleLines(patch.items ?? order.items ?? [])) {
      const lines = patch.items ?? order.items ?? [];
      const ours = (patch.manualDiscount ?? before.manualDiscount ?? 0) + (patch.codesDiscount ?? before.codesDiscount ?? 0);
      const base = nonBundleSubtotal(lines);
      if (ours > base + 0.005) {
        const reason = String((input.discount as any)?.bundleOverrideReason || '').trim();
        const allowed = actor.role === 'admin' || (actor.perms || []).includes('shopify-bundle-discount-override');
        if (!reason || reason.length < 5 || !allowed) {
          throw new BadRequestException({ code: 'BUNDLE_DISCOUNT_BLOCKED', base, amount: ours,
            message: allowed ? 'الخصم يتجاوز الأصناف خارج الباقة — اكتب سبب استثناء الباقة (5 أحرف على الأقل)'
              : `الأكواد والخصم الإضافي على الأصناف خارج الباقة فقط (${base}) — تطبيقه على الباقة يحتاج صلاحية خاصة` });
        }
        patch.bundleDiscountOverride = { reason, by: actor.name, at: new Date().toISOString(), amount: ours, base };
        changes.push(`استثناء خصم على الباقة (${ours} > ${base}) — ${reason}`);
      }
    }
    // ⚠ The snapshot carries neither Shopify's shipping discount nor (when off) free shipping — read them from the order.
    patch.total = this.computeShopifyOrderTotal({ ...before, shippingDiscount: order.shippingDiscount,
      freeShipping: patch.freeShipping !== undefined ? patch.freeShipping : order.freeShipping, ...patch }).total;
    if (patch.total !== before.total) changes.push(`الإجمالي: ${before.total} ← ${patch.total}`);
    // Any edit that moves the total away from what Shopify charged is recorded; confirming then needs an
    // explicit acknowledgement (approveOrder). Nothing is pushed to Shopify.
    const shopifyTotal = parseFloat(String(order.rawData?.current_total_price ?? ''));
    if (Number.isFinite(shopifyTotal)) {
      const diff = Math.round((patch.total - shopifyTotal) * 100) / 100;
      patch.shopifyDivergence = Math.abs(diff) > 0.5
        ? { shopifyTotal, erpTotal: patch.total, diff, by: actor.name, at: new Date().toISOString(), changes: changes.slice(0, 10) }
        : null;
    }
    return { before, patch, changes };
  }

  /** The Cairo calendar day the order was placed — the day a broken bundle's parts are priced at. */
  private orderDayOf(order: any): string {
    const at = String(order?.shopifyCreatedAt || '');
    if (/^\d{4}-\d{2}-\d{2}T/.test(at)) {
      const d = new Date(at);
      if (!isNaN(d.getTime())) return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
    }
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  }

  async submitOrderEdit(orderId: string, input: OrderEditInput, actor: OrderEditActor) {
    if (!actor.id || !['admin', 'staff'].includes(actor.role)) throw new ForbiddenException('ليس لديك صلاحية تعديل الطلب');
    const order = await this.shopifyOrderModel.findById(orderId);
    if (!order) throw new NotFoundException('الأوردر غير موجود');
    if (order.editRequest?.status === 'معلق') throw new BadRequestException('يوجد طلب تعديل ينتظر المراجعة');
    const { before, patch, changes } = await this.prepareOrderEdit(order, input, actor);
    const offerRemovals = (patch as any).__offerRemovals || [];
    delete (patch as any).__offerRemovals;
    if (!changes.length) return { success: true, pendingApproval: false, total: order.total };
    // A free-shipping change by staff always waits for a manager, even with the direct-edit permission.
    const direct = actor.role === 'admin' || (actor.perms.includes('shopify-edit-direct') && patch.freeShipping === undefined);
    const now = new Date().toISOString();
    const request = { id: crypto.randomUUID(), status: direct ? 'معتمد' : 'معلق', requestedBy: actor.name,
      requestedById: actor.id, requestedByUsername: actor.username, requestedAt: now,
      before, patch, changes, ...(direct ? { reviewedBy: actor.name, reviewedAt: now } : {}) };
    const update: any = { $set: { editRequest: request, ...(direct ? patch : {}) }, $inc: { __v: 1 } };
    if (direct) update.$push = { editRequestHistory: request, editHistory: {
      action: 'تعديل أوردر', editedAt: now, editedBy: actor.name, approvedBy: actor.name, before, after: patch, changes,
    } };
    const saved = await this.shopifyOrderModel.findOneAndUpdate({ ...this.editWriteFilter(order), 'editRequest.status': { $ne: 'معلق' } }, update, { new: true });
    if (!saved) throw new BadRequestException('تغيّر الأوردر أثناء التعديل — حدّثه وأعد المحاولة');
    if (offerRemovals.length) this.transactionsService.logOfferRemovals(actor.name, order.ref || '', offerRemovals);
    if (!direct) await notifyApproval(this.notifications, 'shopify-edit:' + request.id + ':pending', order.ref, 'shopify:' + orderId,
      { actorName: actor.name, actionKey: 'edit-shopify', status: 'pending', editRequestId: request.id });
    this.emit('shopify:edit-changed', { orderId, status: request.status });
    return { success: true, pendingApproval: !direct, requestId: request.id, total: saved.total,
      totalDiscount: this.computeShopifyOrderTotal(saved).totalDiscount };
  }

  async decideOrderEdit(orderId: string, requestId: string, approve: boolean, actor: OrderEditActor, reason = '') {
    if (actor.role !== 'admin') throw new ForbiddenException('الاعتماد والرفض للمدير فقط');
    const order = await this.shopifyOrderModel.findById(orderId);
    if (!order) throw new NotFoundException('الأوردر غير موجود');
    const request = order.editRequest;
    if (!request || request.id !== requestId || request.status !== 'معلق') throw new BadRequestException('طلب التعديل غير معلق أو تمت مراجعته');
    if (request.transactionId) return this.decideConfirmedOrderEdit(order, request, approve, actor, reason);
    if (approve && (order.status !== 'pending' || order.cancelled || JSON.stringify(orderEditSnapshot(order)) !== JSON.stringify(request.before))) {
      throw new BadRequestException('تغيّر الأوردر منذ إرسال الطلب — ارفض الطلب واطلب تعديلًا جديدًا');
    }
    const reviewedAt = new Date().toISOString();
    const decided = { ...request, status: approve ? 'معتمد' : 'مرفوض', reviewedBy: actor.name, reviewedAt,
      rejectedReason: approve ? '' : String(reason || '').trim().slice(0, 500) };
    const update: any = { $set: { editRequest: decided, ...(approve ? request.patch : {}) },
      $inc: { __v: 1 }, $push: { editRequestHistory: decided } };
    if (approve) update.$push.editHistory = { action: 'اعتماد تعديل أوردر', editedAt: reviewedAt,
      editedBy: request.requestedBy, approvedBy: actor.name, before: request.before, after: request.patch, changes: request.changes };
    const saved = await this.shopifyOrderModel.findOneAndUpdate({
      ...(approve ? this.editWriteFilter(order) : {}),
      _id: orderId, 'editRequest.id': requestId, 'editRequest.status': 'معلق',
    }, update, { new: true });
    if (!saved) throw new BadRequestException('تغيّر الطلب أثناء المراجعة — حدّث الصفحة');
    await this.notifyOrderEditDecision(saved, decided, actor);
    this.emit('shopify:edit-changed', { orderId, status: decided.status });
    return { success: true };
  }

  private async notifyOrderEditDecision(order: any, request: any, actor: OrderEditActor) {
    const status = request.status === 'معتمد' ? 'approved' : 'rejected';
    try {
      await this.notifications?.enqueue('orderEdit', 'shopify-edit:' + request.id + ':' + status, order.ref,
        'shopify:' + order._id, request.requestedById, undefined, { actorName: actor.name, status, editRequestId: request.id });
      const text = `تم ${status === 'approved' ? 'قبول' : 'رفض'} تعديل الأوردر #${order.ref} بواسطة ${actor.name}${request.rejectedReason ? ' — ' + request.rejectedReason : ''}`;
      const rows = await this.mentionsService.createMany([{ targetUserId: request.requestedById,
        targetUsername: request.requestedByUsername, targetName: request.requestedBy, fromUserId: actor.id,
        fromName: actor.name, txId: 'shopify:' + order._id, txRef: order.ref, commentId: 0, commentText: text }]);
      for (const row of rows) this.presence.emitToUser(request.requestedById, 'mention:new', row);
    } catch { this.logger.warn('تعذر إرسال إشعار قرار تعديل الأوردر'); }
  }

  async submitConfirmedOrderEdit(txId: string, dto: UpdateTransactionDto, actor: OrderEditActor) {
    if (!actor.id || !['admin', 'staff'].includes(actor.role)) throw new ForbiddenException('ليس لديك صلاحية تعديل الطلب');
    const tx = await this.txModel.findById(txId);
    if (!tx?.shopifyOrderId || tx.type !== 'مبيعات') throw new BadRequestException('هذه الفاتورة ليست لطلب مبيعات Shopify');
    const order = await this.shopifyOrderModel.findOne({ shopifyId: tx.shopifyOrderId });
    if (!order || order.cancelled || tx.cancelled) throw new BadRequestException('لا يمكن تعديل طلب ملغى');
    if (order.editRequest?.status === 'معلق' || order.editRequest?.status === 'قيد التنفيذ') throw new BadRequestException('يوجد طلب تعديل ينتظر المراجعة');
    const patch = normalizeInvoiceEdit(tx, dto);
    const before = transactionEditSnapshot(tx);
    if (patch.items) patch.items = validEditItems(patch.items);
    const changedKeys = Object.keys(patch).filter(key => key in before && JSON.stringify(patch[key]) !== JSON.stringify(before[key]));
    const labels: Record<string, string> = { ref: 'المرجع', client: 'العميل', phone: 'الهاتف', notes: 'الملاحظات',
      payment: 'طريقة الدفع', total: 'الإجمالي', discount: 'الخصم', shipCost: 'الشحن', shipCo: 'شركة الشحن',
      carrierCode: 'شركة الشحن', shipZone: 'منطقة الشحن', shippingAddress: 'العنوان', shippingCity: 'المدينة',
      shippingGov: 'المحافظة', deposit: 'العربون', depMethod: 'خزنة العربون', remaining: 'المتبقي', payStatus: 'حالة الدفع',
      transactionDate: 'تاريخ الفاتورة', discountCode: 'كود الخصم', discountCodeId: 'أكواد الخصم',
      itemsTotal: 'إجمالي الأصناف', manualDiscount: 'الخصم اليدوي', manualDiscountType: 'نوع الخصم', discountCodeType: 'نوع كود الخصم' };
    const changes = changedKeys.flatMap(key => key === 'items' ? this.diffOrderItems(before.items || [], patch.items)
      : [`${labels[key] || key}: ${before[key] ?? '—'} ← ${patch[key]}`]);
    if (patch.depositVaultCorrections?.length) changes.push(...patch.depositVaultCorrections.map((c: any) => `تصحيح خزنة الدفعة ${c.id}: ${c.method}`));
    if (!changes.length) return { success: true, pendingApproval: false };
    // Bundle break / bundle discount / Shopify-total difference: asked of the person editing NOW (the same
    // checks update() applies at approval), so a request is never stored that its approval would refuse.
    await this.transactionsService.preflightSaleEdit(tx, patch, { name: actor.name, role: actor.role, perms: actor.perms || [] });
    const amount = validDiscountAmount(patch.discount ?? tx.discount);
    const itemsTotal = (patch.items || tx.items || []).reduce((sum: number, item: any) => sum + Number(item.qty) * Number(item.price), 0);
    if (amount > itemsTotal) throw new BadRequestException('الخصم يتجاوز إجمالي الأصناف');
    if (actor.role !== 'admin' && amount !== Number(tx.discount || 0)) {
      const settings = await this.settingsService.getSettings();
      if (settings.otpEnabled !== false && amount > Number(settings.highValueDiscountLimit ?? 200)) {
        const otp = await this.discountOtpService.assertOtpForTransaction(patch.highValueDiscountOtpId || '', amount);
        if (otp.requestedById !== actor.id || String(otp.txRef).replace(/^#+/, '') !== String(tx.ref).replace(/^#+/, '') || (otp.kind && otp.kind !== 'discount') || Date.parse(otp.expiresAt) <= Date.now()) {
          throw new BadRequestException('كود الخصم لا يخص هذا الموظف والأوردر أو انتهت صلاحيته');
        }
      }
    }
    const now = new Date().toISOString();
    const request = { id: crypto.randomUUID(), status: 'معلق', requestedBy: actor.name, requestedById: actor.id,
      requestedByUsername: actor.username, requestedAt: now, transactionId: txId, before, patch,
      changes };
    const saved = await this.shopifyOrderModel.findOneAndUpdate({ _id: order._id,
      ...((order as any).updatedAt ? { updatedAt: (order as any).updatedAt } : {}),
      'editRequest.status': { $nin: ['معلق', 'قيد التنفيذ'] } }, { $set: { editRequest: request } }, { new: true });
    if (!saved) throw new BadRequestException('تغيّر طلب التعديل — حدّث الصفحة');
    if (actor.role === 'admin' || actor.perms.includes('shopify-edit-direct')) {
      await this.decideConfirmedOrderEdit(saved, request, true, actor, '', true);
      return { success: true, pendingApproval: false };
    }
    await notifyApproval(this.notifications, 'shopify-edit:' + request.id + ':pending', order.ref, 'shopify:' + order._id,
      { actorName: actor.name, actionKey: 'edit-shopify', status: 'pending', editRequestId: request.id });
    this.emit('shopify:edit-changed', { orderId: String(order._id), status: 'معلق' });
    return { success: true, pendingApproval: true, requestId: request.id };
  }

  private async decideConfirmedOrderEdit(order: any, request: any, approve: boolean, actor: OrderEditActor, reason: string, direct = false) {
    const reviewedAt = new Date().toISOString();
    let appliedPatch: Record<string, any> = {};
    const decided = { ...request, status: approve ? 'معتمد' : 'مرفوض', reviewedBy: actor.name, reviewedAt,
      rejectedReason: approve ? '' : String(reason || '').trim().slice(0, 500) };
    if (approve) {
      // The existing invoice editor owns stock, deposits, vault deltas and shipping
      // locks. Never patch a confirmed order's totals without going through it.
      this.transactionsService.acquireEditLock(request.transactionId, actor.name);
      let claimed = false;
      try {
        const tx = await this.txModel.findById(request.transactionId);
        if (!tx || JSON.stringify(transactionEditSnapshot(tx)) !== JSON.stringify(request.before)) {
          throw new BadRequestException('تغيّرت الفاتورة منذ إرسال التعديل — ارفض الطلب وأعد إرساله');
        }
        const lock = await this.shopifyOrderModel.findOneAndUpdate({ _id: order._id, cancelled: { $ne: true },
          'editRequest.id': request.id, 'editRequest.status': 'معلق' }, { $set: { 'editRequest.status': 'قيد التنفيذ' } });
        if (!lock) throw new BadRequestException('تمت مراجعة الطلب بالفعل');
        claimed = true;
        const updatedTx = await this.transactionsService.update(request.transactionId, request.patch, request.requestedBy, actor.name,
          direct ? actor.role : 'admin', actor.name, direct ? actor.perms : [], actor.id);
        // Keep the order list aligned with the authoritative invoice after its
        // inventory and money effects have been applied by the invoice service.
        appliedPatch = {
          items: updatedTx.items, itemsTotal: updatedTx.itemsTotal, total: updatedTx.total,
          client: updatedTx.client, phone: updatedTx.phone, notes: updatedTx.notes,
          shipCost: updatedTx.shipCost, shippingAddress: updatedTx.shippingAddress,
          shippingCity: updatedTx.shippingCity, shippingGov: updatedTx.shippingGov,
        };
      } catch (error) {
        if (claimed) await this.shopifyOrderModel.updateOne({ _id: order._id, 'editRequest.id': request.id,
          'editRequest.status': 'قيد التنفيذ' }, { $set: { 'editRequest.status': 'معلق' } });
        throw error;
      } finally { this.transactionsService.releaseEditLock(request.transactionId); }
    }
    const saved = await this.shopifyOrderModel.findOneAndUpdate({ _id: order._id, 'editRequest.id': request.id,
      'editRequest.status': approve ? 'قيد التنفيذ' : 'معلق' }, {
      $set: { editRequest: decided, ...appliedPatch }, $push: { editRequestHistory: decided, ...(approve ? { editHistory: {
        action: 'اعتماد تعديل الفاتورة', editedAt: reviewedAt, editedBy: request.requestedBy,
        approvedBy: actor.name, before: request.before, after: request.patch, changes: request.changes,
      } } : {}) },
    }, { new: true });
    if (!saved) throw new BadRequestException('تعذر تسجيل قرار المراجعة — حدّث الصفحة');
    if (!direct) await this.notifyOrderEditDecision(saved, decided, actor);
    this.emit('shopify:edit-changed', { orderId: String(order._id), status: decided.status });
    return { success: true };
  }

  async updateOrderItems(
    orderId: string,
    items: any[],
    editedBy = '',
  ): Promise<{ success: boolean }> {
    const order = await this.shopifyOrderModel.findById(orderId);
    if (!order) throw new NotFoundException('الأوردر غير موجود');
    if (order.status !== 'pending') throw new NotFoundException('لا يمكن تعديل أوردر غير معلق');

    const oldItems = (order.items || []).map(i => ({ ...i }));
    if (order.localItemsBaseline == null) order.localItemsBaseline = oldItems.map(i => ({ ...i }));
    const oldItemsTotal = order.itemsTotal || 0;
    const oldTotal = order.total || 0;

    const itemsTotal = items.reduce((s, i) => s + (Number(i.price) || 0) * (Number(i.qty) || 0), 0);
    order.items = items;
    order.itemsTotal = itemsTotal;

    // إعادة قص الخصم بعد تغيّر قيمة الأصناف: خصم كان مقبولاً على 1000 قد يتجاوز 400.
    const { total } = this.computeShopifyOrderTotal(order);
    order.total = total;

    const changes: string[] = [...this.diffOrderItems(oldItems, items)];
    if (oldItemsTotal !== itemsTotal) {
      changes.push(`إجمالي الأصناف: ${oldItemsTotal} ← ${itemsTotal}`);
    }
    if (oldTotal !== order.total) {
      changes.push(`الإجمالي: ${oldTotal} ← ${order.total}`);
    }

    this.pushOrderHistory(order, {
      action: 'تعديل الأصناف',
      editedBy,
      before: { items: oldItems, itemsTotal: oldItemsTotal, total: oldTotal },
      after: { items, itemsTotal, total: order.total },
      changes,
    });

    await order.save();

    this.logger.log(`✏️ تم تعديل أوردر Shopify: ${order.ref}`);
    return { success: true };
  }

  async resolveItemSyncConflict(orderId: string, source: string, revision: string, editedBy = ''): Promise<{ success: boolean }> {
    if (!['local', 'shopify'].includes(source)) throw new BadRequestException('اختر أصناف السيستم أو Shopify');
    const order = await this.shopifyOrderModel.findById(orderId);
    if (!order) throw new NotFoundException('الأوردر غير موجود');
    if (order.status !== 'pending' || order.cancelled) throw new BadRequestException('يمكن مراجعة أصناف أوردر معلق فقط');
    const conflict = order.itemSyncConflict;
    if (!conflict || revision !== (conflict.revision || conflict.detectedAt)) throw new BadRequestException('تغيّرت حالة التعارض — حدّث الأوردر وراجع الأصناف مجددًا');
    const oldItems = (order.items || []).map(i => ({ ...i }));
    const oldTotal = order.total;
    if (source === 'shopify') order.items = applyShopifyConflictItems(order.items || [], conflict.shopifyItems, conflict.conflictingKeys);
    order.itemsTotal = order.items.reduce((sum, i) => sum + Number(i.price) * Number(i.qty), 0);
    order.total = this.computeShopifyOrderTotal(order).total;
    order.itemSyncConflict = null;
    this.applyDerivedDeposit(order);
    this.pushOrderHistory(order, { action: 'مراجعة تعارض الأصناف', editedBy,
      before: { items: oldItems, total: oldTotal }, after: { items: order.items, total: order.total },
      changes: [source === 'local' ? 'الاحتفاظ بالتعديلات المحلية' : 'استخدام أصناف Shopify المتعارضة'] });
    await order.save();
    this.emit('shopify:items-changed', { shopifyOrderId: order.shopifyId, ref: order.ref });
    return { success: true };
  }

  /**
   * تعديل الخصم اليدوي وأكواد الخصم على أوردر معلق.
   *
   * ⚠ لا يكتب في `discount` إطلاقاً. خصم شوبيفاي يبقى ملكاً للويب هوك، وخصمنا يعيش
   *   في `manualDiscount`/`codesDiscount` — وهذا الفصل هو ما يمنع محو الخصم اليدوي
   *   عند أول orders/updated.
   *
   * ⚠ بوابة OTP تُفرَض هنا على الخادم لا في الواجهة فقط: نفس شرط
   *   TransactionsService.create — الأدمن معفى، والحد من الإعدادات.
   */
  async updateOrderDiscount(
    orderId: string,
    body: {
      manualDiscount?: number;
      manualDiscountType?: string;
      codesDiscount?: number;
      discountCodeId?: string;
      discountCode?: string;
      highValueDiscountOtpId?: string;
    },
    editedBy = '',
    callerRole = '',
  ): Promise<{ success: boolean; total: number; totalDiscount: number }> {
    const order = await this.shopifyOrderModel.findById(orderId);
    if (!order) throw new NotFoundException('الأوردر غير موجود');
    if (order.status !== 'pending') {
      throw new BadRequestException('لا يمكن تعديل خصم أوردر غير معلق');
    }
    if (order.cancelled) {
      throw new BadRequestException('لا يمكن تعديل خصم أوردر ملغى');
    }

    const itemsTotal = order.itemsTotal || 0;
    const manualDiscount = Math.max(0, Number(body.manualDiscount) || 0);
    const codesDiscount = Math.max(0, Number(body.codesDiscount) || 0);

    // الحارس يقيس خصمنا وحده مقابل قيمة الأصناف. إدخال يتجاوزها يُرفض بدل أن يُقص
    // بصمت — الموظف يجب أن يرى أن رقمه غير مقبول لا أن يُغيَّر من تحته.
    if (manualDiscount + codesDiscount > itemsTotal) {
      throw new BadRequestException(
        `الخصم (${manualDiscount + codesDiscount}) يتجاوز إجمالي الأصناف (${itemsTotal})`,
      );
    }

    // بوابة OTP — على مجموع خصمنا الإضافي، لا على خصم شوبيفاي: خصم شوبيفاي ليس قراراً
    // اتخذه موظف هنا، فإخضاعه لموافقة مدير يطلب الموافقة على شيء لم يفعله أحد.
    const ourDiscount = manualDiscount + codesDiscount;
    if (ourDiscount > 0 && callerRole !== 'admin') {
      const settings = await this.settingsService.getSettings();
      if ((settings as any).otpEnabled !== false) {
        const limit = Number((settings as any).highValueDiscountLimit ?? 200);
        if (ourDiscount > limit) {
          await this.discountOtpService.assertOtpForTransaction(
            body.highValueDiscountOtpId || '',
            ourDiscount,
          );
        }
      }
    }

    const before = {
      manualDiscount: order.manualDiscount || 0,
      codesDiscount: order.codesDiscount || 0,
      discountCode: order.discountCode || '',
      total: order.total || 0,
    };

    order.manualDiscount = manualDiscount;
    order.manualDiscountType = body.manualDiscountType === 'percent' ? 'percent' : 'fixed';
    order.codesDiscount = codesDiscount;
    order.discountCodeId = body.discountCodeId || '';
    order.discountCode = body.discountCode || '';
    if (body.highValueDiscountOtpId) {
      order.highValueDiscountOtpId = body.highValueDiscountOtpId;
    }

    const { totalDiscount, total } = this.computeShopifyOrderTotal(order);
    order.total = total;

    const changes: string[] = [];
    if (before.manualDiscount !== manualDiscount) {
      changes.push(`الخصم اليدوي: ${before.manualDiscount} ← ${manualDiscount}`);
    }
    if (before.codesDiscount !== codesDiscount) {
      changes.push(`خصم الأكواد: ${before.codesDiscount} ← ${codesDiscount}`);
    }
    if (before.discountCode !== (order.discountCode || '')) {
      changes.push(`كود الخصم: ${before.discountCode || '—'} ← ${order.discountCode || '—'}`);
    }
    if (before.total !== total) {
      changes.push(`الإجمالي: ${before.total} ← ${total}`);
    }

    this.pushOrderHistory(order, {
      action: 'تعديل الخصم',
      editedBy,
      before,
      after: {
        manualDiscount,
        codesDiscount,
        discountCode: order.discountCode || '',
        total,
      },
      changes,
    });

    await order.save();
    this.logger.log(`💸 تم تعديل خصم أوردر Shopify: ${order.ref} (${ourDiscount})`);
    return { success: true, total, totalDiscount };
  }

  /** Save the explicit shipping choice without booking money or changing receipt totals. */
  async setShipWithoutDeposit(orderId: string, enabled: boolean, by = '', input: any = {}, actor: any = {}) {
    if (typeof enabled !== 'boolean') throw new BadRequestException('enabled must be a boolean');
    const order = await this.shopifyOrderModel.findById(orderId);
    if (!order) throw new NotFoundException('الأوردر غير موجود');
    if (enabled) {
      const conflict = depositOrderConflict(order);
      if (conflict) throw new BadRequestException(conflict);
    }
    const decision = enabled ? validateDepositDecision(input, true) : null;
    const revision = input.revision ?? (order.depositDecisionRevision || 0);
    if (!Number.isInteger(revision) || revision < 0) throw new BadRequestException('إصدار القرار غير صحيح');
    if (revision !== (order.depositDecisionRevision || 0)) throw new BadRequestException('تغيّر قرار العربون. حدّث الطلب وأعد المحاولة');
    const at = new Date().toISOString();
    const next = decision ? { ...decision, at, by, byId: actor.id || '', byUsername: actor.username || '' } : order.depositDecision || null;
    const updated = await this.shopifyOrderModel.findOneAndUpdate(
      {
        _id: orderId, status: 'pending', cancelled: { $ne: true },
        ...(enabled ? DEPOSIT_NO_PENDING_REQUESTS : {}),
        $and: [revision === 0 ? { $or: [{ depositDecisionRevision: 0 }, { depositDecisionRevision: { $exists: false } }] } : { depositDecisionRevision: revision }],
        receiptCancelLock: { $in: ['', null] },
        ...(enabled ? {
          // Receipts are authoritative; legacy depositAmount summaries may be stale.
          depositReceipts: { $not: { $elemMatch: { status: { $in: ['معلق', 'معتمد'] } } } },
        } : {}),
      },
      { $set: {
        shipWithoutDeposit: enabled,
        shipWithoutDepositBy: by,
        shipWithoutDepositAt: at,
        depositDecision: next,
      }, $inc: { depositDecisionRevision: 1 }, $push: { depositDecisionHistory: {
        id: crypto.randomUUID(), action: enabled ? (order.shipWithoutDeposit ? 'reason-changed' : 'enabled') : 'disabled',
        at, by, byId: actor.id || '', byUsername: actor.username || '',
        before: { ...(order.depositDecision || {}), enabled: !!order.shipWithoutDeposit },
        after: { ...(next || {}), enabled },
      } } },
      { new: true },
    );
    if (!updated) throw new BadRequestException('تعذر تغيير خيار الشحن: تأكد أن الطلب ما زال معلقًا ولا توجد إيصالات عربون معتمدة أو قيد المراجعة، ثم حدّث الطلب وأعد المحاولة');
    const change = {
      orderId: String(updated._id), ref: updated.ref,
      shipWithoutDeposit: updated.shipWithoutDeposit,
      shipWithoutDepositAt: updated.shipWithoutDepositAt,
      shipWithoutDepositBy: updated.shipWithoutDepositBy,
      depositDecision: updated.depositDecision,
      depositDecisionRevision: updated.depositDecisionRevision,
      depositDecisionHistory: updated.depositDecisionHistory,
    };
    this.emit('shopify:shipping-choice-changed', change);
    // The confirmation trail follows the choice: «الشحن بدون عربون» (or back to «no deposit»). Never awaited on failure.
    await this.followUpsService?.refreshDepositOutcome(updated.toObject ? updated.toObject() : updated, by)
      .catch((err: any) => this.logger.error(`Follow-up deposit refresh failed for ${updated.ref}: ${err?.message}`));
    return { success: true, ...change };
  }

  depositDecisionOptions() { return { reasons: DEPOSIT_REASONS, exceptions: DEPOSIT_EXCEPTIONS }; }

  async recordDepositObjection(orderId: string, input: any, actor: any) {
    const details = validateDepositDecision(input, false);
    const order = await this.shopifyOrderModel.findById(orderId);
    if (!order) throw new NotFoundException('الأوردر غير موجود');
    const revision = input.revision;
    if (!Number.isInteger(revision) || revision < 0) throw new BadRequestException('حدّث الطلب وأعد المحاولة');
    if (revision !== (order.depositDecisionRevision || 0)) throw new BadRequestException('تغيّر قرار العربون. حدّث الطلب وأعد المحاولة');
    const at = new Date().toISOString();
    const next = { ...(order.depositDecision || {}), ...details, at, by: actor.name || '', byId: actor.id || '', byUsername: actor.username || '' };
    const updated = await this.shopifyOrderModel.findOneAndUpdate({
      _id:orderId,status:'pending',cancelled:{$ne:true},
      $and:[revision===0?{$or:[{depositDecisionRevision:0},{depositDecisionRevision:{$exists:false}}]}:{depositDecisionRevision:revision}],
    },{$set:{depositDecision:next},$inc:{depositDecisionRevision:1},$push:{depositDecisionHistory:{
      id:crypto.randomUUID(),action:'objection-recorded',at,by:actor.name || '',byId:actor.id || '',byUsername:actor.username || '',
      before:{...(order.depositDecision || {}),enabled:!!order.shipWithoutDeposit},after:{...next,enabled:!!order.shipWithoutDeposit},
    }}},{new:true});
    if (!updated) throw new BadRequestException('تغيّر الطلب أو تم تأكيده/إلغاؤه. حدّث البيانات وأعد المحاولة');
    const change={orderId:String(updated._id),ref:updated.ref,shipWithoutDeposit:!!updated.shipWithoutDeposit,
      shipWithoutDepositAt:updated.shipWithoutDepositAt,shipWithoutDepositBy:updated.shipWithoutDepositBy,
      depositDecision:updated.depositDecision,depositDecisionHistory:updated.depositDecisionHistory,depositDecisionRevision:updated.depositDecisionRevision};
    this.emit('shopify:shipping-choice-changed',change);
    return {success:true,...change};
  }

  async getDepositDecisionReport(month: string) {
    // Validate before querying. No remote shipping calls or mutations are performed by this report.
    depositDecisionReport([], [], month);
    const orders = await this.shopifyOrderModel.find({}).select('shopifyId ref shopifyCreatedAt status cancelled cancelReason cancelReasonCode depositAmount depositReceipts shipWithoutDeposit depositDecision depositDecisionHistory').lean();
    const transactions = await this.txModel.find({type:'مبيعات'}).select('type ref shopifyOrderId initialDeposit deposits pickupStatus bostaStatus cancelled cancelReason cancelReasonCode shipWithoutDeposit depositDecision').lean();
    return depositDecisionReport(orders, transactions, month);
  }

  /** Personal visual marker, available in every state; does not change money or stock. */
  async toggleOrderStar(
    orderId: string,
    starred: boolean,
    by = '',
  ): Promise<{ success: boolean; starred: boolean }> {
    const order = await this.shopifyOrderModel.findById(orderId);
    if (!order) throw new NotFoundException('الأوردر غير موجود');

    order.starred = !!starred;
    order.starredBy = starred ? by : '';
    order.starredAt = starred ? new Date().toISOString() : '';
    await order.save();
    return { success: true, starred: order.starred };
  }

  /**
   * حفظ تعليقات الأوردر.
   *
   * ⚠ متاح في كل الحالات عمداً — قبل التأكيد وبعده وعلى أوردر ملغى. التعليق لا يحرّك
   *   قيمة ولا مخزوناً، وحصره في الأوردرات المعلقة يلغي فائدته وقت الحاجة إليه فعلاً.
   * ⚠ لا يُكتب أي سطر في editHistory — التعليق ليس تعديلاً على الأوردر.
   * ⚠ `markModified` إلزامي هنا للسبب نفسه في pushOrderHistory.
   */
  async updateOrderComments(
    orderId: string,
    comments: any[],
    actorUserId = '',
  ): Promise<{ success: boolean }> {
    const order = await this.shopifyOrderModel.findById(orderId);
    if (!order) throw new NotFoundException('الأوردر غير موجود');

    const oldIds = new Set((order.comments || []).map(c => String(c.id)));
    order.comments = comments;
    order.markModified('comments');
    await order.save();
    for (const c of comments) if (c.id != null && !oldIds.has(String(c.id))) await this.notifications?.enqueue('comment', 'comment:shopify:' + orderId + ':' + c.id, order.ref, 'shopify:' + orderId, undefined, undefined, { actorUserId, actorName: c.employee, commentId: c.id, commentText: c.text });
    return { success: true };
  }

  // إعادة حساب totals للأوردرات المعلقة بأسعار النظام الفعلية
  async recalcPendingOrders(): Promise<{ fixed: number }> {
    const orders = await this.shopifyOrderModel.find({ status: 'pending' });
    let fixed = 0;
    for (const order of orders) {
      order.itemsTotal = (order.items || []).reduce((s: number, i: any) => s + (i.price * i.qty), 0);
      // Same rule as every other path: keeps our discounts and «شحن مجاني» (they were dropped here before).
      order.total = this.computeShopifyOrderTotal(order).total;
      await order.save();
      fixed++;
    }
    this.logger.log(`✅ إعادة حساب ${fixed} أوردر`);
    return { fixed };
  }

  // إصلاح الأرقام المرجعية القديمة التي تبدأ بـ #
  async fixHashRefs(): Promise<{ shopifyFixed: number; txFixed: number }> {
    const shopifyResult = await this.shopifyOrderModel.updateMany(
      { ref: /^\#/ },
      [{ $set: { ref: { $ltrim: { input: '$ref', chars: '#' } } } }],
    );
    const txResult = await this.txModel.updateMany(
      { ref: /^\#/ },
      [{ $set: { ref: { $ltrim: { input: '$ref', chars: '#' } } } }],
    );
    this.logger.log(`✅ إصلاح الـ refs: ${shopifyResult.modifiedCount} shopify، ${txResult.modifiedCount} transactions`);
    return {
      shopifyFixed: shopifyResult.modifiedCount,
      txFixed: txResult.modifiedCount,
    };
  }

  // رفض الأوردر
  async rejectOrder(orderId: string, rejectedBy: string, reason: string): Promise<{ success: boolean }> {
    const order = await this.shopifyOrderModel.findById(orderId);
    if (!order) throw new NotFoundException('الأوردر غير موجود');

    order.status = 'rejected';
    order.reviewedBy = rejectedBy;
    order.reviewedAt = new Date().toISOString();
    order.rejectReason = reason;
    await order.save();

    this.logger.log(`❌ تم رفض أوردر Shopify: ${order.ref}`);
    await notifyApproval(this.notifications, 'approval:shopify:' + orderId + ':rejected', order.ref, 'shopify:' + orderId, { actorName: order.assignedToName || rejectedBy, actionKey: 'order', status: 'rejected' });
    return { success: true };
  }

  /**
   * إلغاء أوردر معلق (Admin فقط) — يستبعده من الإحصائيات مع إمكانية الاسترجاع.
   *
   * The reason used to be free text and optional, which made these cancellations uncountable —
   * the Shopify page is where the largest share of them happen, and the reports could say nothing
   * about why. It is now a code from the shared list, validated for the `shopify` stage.
   *
   * `reasonCode` is optional in the signature so `restoreOrder`-style internal callers and any
   * un-migrated client keep working; when it is absent the free text is stored as before and the
   * report buckets the row under «غير محدد».
   */
  async cancelOrder(
    orderId: string,
    cancelledBy: string,
    reason = '',
    reasonCode = '',
    reasonNote = '',
  ): Promise<{ success: boolean }> {
    const order = await this.shopifyOrderModel.findById(orderId);
    if (!order) throw new NotFoundException('الأوردر غير موجود');
    if (order.status !== 'pending') {
      return { success: false };
    }
    // Shared with the request path so the two can never accept different reasons.
    const { code, note, summary } = this.resolveShopifyCancelReason(
      reasonCode,
      reasonNote,
      reason,
    );
    // ⚠ Approved deposits are real money in the vault — refunded (each from its own segment)
    //   BEFORE the order is marked cancelled. A refund that fails throws, and the order stays
    //   live: cancelling while keeping the customer's money is the failure to avoid.
    await this.depositReceipts.settleOnCancel(orderId, cancelledBy, summary);
    order.cancelled = true;
    order.cancelledBy = cancelledBy;
    order.cancelledAt = new Date().toISOString();
    order.cancelReason = summary;
    order.cancelReasonCode = code;
    order.cancelReasonNote = code ? note : '';
    this.resolveCancelConflict(order, cancelledBy);
    await order.save();
    this.logger.log(`🚫 تم إلغاء أوردر Shopify: ${order.ref}`);
    await this.followUpsService?.closeForOrder({ shopifyOrderIds: [String(order._id), order.shopifyId], orderRef: order.ref }, 'cancelled', summary, cancelledBy);
    return { success: true };
  }


  /** Cancelling here is the answer to a «cancelled on Shopify with approved deposit» flag. */
  private resolveCancelConflict(order: ShopifyOrderDocument, by: string): void {
    const c = order.shopifyCancelConflict;
    if (c && !c.resolved) {
      order.shopifyCancelConflict = { ...c, resolved: true, resolvedBy: by, resolvedAt: new Date().toISOString() };
    }
  }

  /**
   * Validates a cancellation reason for the shopify stage. Extracted so the direct-cancel path and
   * the request path cannot drift into accepting different reasons for the same action.
   *
   * @throws BadRequestException on an unknown code, a code not valid at this stage, or `other`
   *   with no note — an "other" with no detail is the unusable row the whole system exists to stop.
   */
  private resolveShopifyCancelReason(
    reasonCode: string,
    reasonNote: string,
    fallbackText = '',
  ): { code: string; note: string; summary: string } {
    const code = String(reasonCode || '').trim();
    const note = String(reasonNote || '').trim();
    if (!code) {
      const text = String(fallbackText || '').trim();
      if (!text) throw new BadRequestException('يجب اختيار سبب الإلغاء');
      return { code: '', note: '', summary: text };
    }
    const def = cancelReasonDef(code);
    if (!def || !def.stages.includes('shopify')) {
      throw new BadRequestException('سبب الإلغاء غير معروف أو غير متاح لأوردرات شوبيفاي');
    }
    if (def.requiresDetail) throw new BadRequestException('حدد السبب الفعلي لطلب العميل الإلغاء: المعاينة أو العربون أو تغيير الرأي أو السعر أو سبب آخر موضح');
    // ⚠ رمز systemOnly يكتبه النظام وحده. هذه الميثود تخدم مسارَي الإلغاء اليدوي
    //   (مباشر + طلب)، فقبوله هنا يسمح لموظف بوسم إلغائه اليدوي كإلغاء من شوبيفاي.
    if (def.systemOnly) {
      throw new BadRequestException('هذا السبب يسجّله النظام تلقائياً ولا يمكن اختياره');
    }
    if (def.requiresNote && !note) {
      throw new BadRequestException('يجب كتابة تفاصيل السبب عند اختيار «سبب آخر»');
    }
    if (def.minNoteLength && note.replace(/\s+/g, ' ').length < def.minNoteLength) {
      throw new BadRequestException(`وضّح السبب الذي ذكره العميل في ${def.minNoteLength} أحرف على الأقل`);
    }
    return { code, note, summary: cancelReasonSummary(code, note) };
  }

  /**
   * A staff member asks for an order to be cancelled. Nothing is cancelled here.
   *
   * ⚠ `cancelled` deliberately stays false and the order keeps its `pending` status, so it is
   *   still visible to everyone in the pending list. A request is not an outcome: letting the
   *   request itself remove the order from view would hand a staff member the effect of the
   *   permission they were not granted.
   */
  async requestCancelOrder(
    orderId: string,
    requestedBy: string,
    reasonCode: string,
    reasonNote: string,
    requestedById = '',
    requestedByUsername = '',
  ): Promise<{ success: boolean }> {
    const order = await this.shopifyOrderModel.findById(orderId);
    if (!order) throw new NotFoundException('الأوردر غير موجود');
    if (order.cancelled) throw new BadRequestException('الأوردر ملغي بالفعل');
    if (order.status !== 'pending') {
      throw new BadRequestException(
        'لا يمكن طلب إلغاء أوردر غادر قائمة الانتظار — راجع سجل المعاملات',
      );
    }
    if (order.cancelRequest && order.cancelRequest.status === 'معلق') {
      throw new BadRequestException('يوجد طلب إلغاء معلق بالفعل لهذا الأوردر');
    }
    // Validated at submission, not at approval: a bad reason must be rejected while the
    // requester is still on screen to fix it.
    const resolved = this.resolveShopifyCancelReason(reasonCode, reasonNote);
    order.cancelRequest = {
      requestedBy,
      requestedById,
      requestedByUsername,
      reason: resolved.summary,
      cancelReasonCode: resolved.code,
      cancelReasonNote: resolved.note,
      requestedAt: new Date().toISOString(),
      status: 'معلق',
    };
    await order.save();
    this.logger.log(`🔔 طلب إلغاء أوردر Shopify: ${order.ref} (بواسطة ${requestedBy})`);
    await notifyApproval(this.notifications, 'approval:shopify-cancel:' + orderId + ':' + order.cancelRequest?.requestedAt + ':pending', order.ref, 'shopify:' + orderId, { actorName: requestedBy, actionKey: 'cancel', status: 'pending' });
    return { success: true };
  }

  /**
   * Manager approves a pending request — this is where the order is actually cancelled.
   *
   * The requester's reason is carried through unchanged: the approver decides WHETHER the
   * cancellation happens, not WHY. Dropping the code here would send every approved request to
   * «غير محدد» in the report and make it a measure of which path was used rather than of what
   * went wrong.
   */
  async approveCancelRequest(
    orderId: string,
    reviewedBy: string,
  ): Promise<{ success: boolean }> {
    const order = await this.shopifyOrderModel.findById(orderId);
    if (!order) throw new NotFoundException('الأوردر غير موجود');
    const cr = order.cancelRequest;
    if (!cr || cr.status !== 'معلق') {
      throw new BadRequestException('لا يوجد طلب إلغاء معلق لهذا الأوردر');
    }
    if (order.cancelled) throw new BadRequestException('الأوردر ملغي بالفعل');

    // Same as the direct path: approved deposits are refunded first, or nothing is cancelled.
    await this.depositReceipts.settleOnCancel(orderId, reviewedBy, cr.reason || '');
    this.resolveCancelConflict(order, reviewedBy);
    order.cancelled = true;
    // The requester owns the cancellation, not the approver — the report attributes it to the
    // person who made the operational decision. `reviewedBy` below records who authorised it.
    order.cancelledBy = cr.requestedBy || reviewedBy;
    order.cancelledAt = new Date().toISOString();
    order.cancelReason = cr.reason || '';
    order.cancelReasonCode = cr.cancelReasonCode || '';
    order.cancelReasonNote = cr.cancelReasonNote || '';
    order.cancelRequest = {
      ...cr,
      status: 'معتمد',
      reviewedBy,
      reviewedAt: new Date().toISOString(),
    };
    await order.save();
    this.logger.log(`✅ اعتماد إلغاء أوردر Shopify: ${order.ref} (بواسطة ${reviewedBy})`);
    await this.followUpsService?.closeForOrder({ shopifyOrderIds: [String(order._id), order.shopifyId], orderRef: order.ref }, 'cancelled', order.cancelReason, reviewedBy);
    await notifyApproval(this.notifications, 'approval:shopify-cancel:' + orderId + ':' + order.cancelRequest?.requestedAt + ':approved', order.ref, 'shopify:' + orderId, { actorName: cr.requestedBy, actionKey: 'cancel', status: 'approved' });
    return { success: true };
  }

  /** Manager rejects the request. The order is untouched and stays live. */
  async rejectCancelRequest(
    orderId: string,
    reviewedBy: string,
    rejectedReason = '',
  ): Promise<{ success: boolean }> {
    const order = await this.shopifyOrderModel.findById(orderId);
    if (!order) throw new NotFoundException('الأوردر غير موجود');
    const cr = order.cancelRequest;
    if (!cr || cr.status !== 'معلق') {
      throw new BadRequestException('لا يوجد طلب إلغاء معلق لهذا الأوردر');
    }
    order.cancelRequest = {
      ...cr,
      status: 'مرفوض',
      reviewedBy,
      reviewedAt: new Date().toISOString(),
      rejectedReason: String(rejectedReason || '').trim(),
    };
    await order.save();
    this.logger.log(`🚫 رفض طلب إلغاء أوردر Shopify: ${order.ref} (بواسطة ${reviewedBy})`);
    await notifyApproval(this.notifications, 'approval:shopify-cancel:' + orderId + ':' + order.cancelRequest?.requestedAt + ':rejected', order.ref, 'shopify:' + orderId, { actorName: cr.requestedBy, actionKey: 'cancel', status: 'rejected' });
    return { success: true };
  }

  /**
   * مقدّم الطلب يسحب طلبه قبل أن يبتّ فيه المدير.
   *
   * الطلب ليس نتيجة، فسحبه لا يلغي شيئاً ولا يُرجّع شيئاً — يمحو `cancelRequest`
   * فيعود الأوردر لحالته الطبيعية تماماً كما كان قبل الطلب.
   *
   * ⚠ يُسمح به فقط والطلب «معلق». بعد الاعتماد صار الأوردر ملغياً فعلاً والمخرج
   *   الوحيد هو «استرجاع» (أدمن)، وبعد الرفض لم يعد هناك طلب ليُسحب — والسماح
   *   بمحو طلب مرفوض يمحو معه سبب الرفض، وهو الردّ الوحيد الذي وصل للموظف.
   * ⚠ صاحب الطلب وحده أو الأدمن. بدون هذا الشرط يستطيع موظف أن يسحب طلب زميله
   *   فيُسقط قراراً ليس له — وهي نفس الصلاحية التي لم تُمنح له أصلاً.
   */
  async withdrawCancelRequest(
    orderId: string,
    byUserId: string,
    byUsername: string,
    isAdmin: boolean,
  ): Promise<{ success: boolean }> {
    const order = await this.shopifyOrderModel.findById(orderId);
    if (!order) throw new NotFoundException('الأوردر غير موجود');
    const cr = order.cancelRequest;
    if (!cr || cr.status !== 'معلق') {
      throw new BadRequestException('لا يوجد طلب إلغاء معلق لهذا الأوردر');
    }
    if (!isAdmin) {
      // يُطابَق على الـid أولاً؛ اسم المستخدم احتياط للطلبات التي سُجّلت قبل تخزين الـid.
      const sameById = !!byUserId && !!cr.requestedById && String(cr.requestedById) === String(byUserId);
      const sameByUsername =
        !!byUsername && !!cr.requestedByUsername && cr.requestedByUsername === byUsername;
      if (!sameById && !sameByUsername) {
        throw new ForbiddenException('لا يمكنك سحب طلب إلغاء قدّمه شخص آخر');
      }
    }
    order.cancelRequest = null;
    await order.save();
    this.logger.log(
      `↩️ تراجع عن طلب إلغاء أوردر Shopify: ${order.ref} (بواسطة ${byUsername || byUserId})`,
    );
    return { success: true };
  }

  // استرجاع أوردر ملغي
  async restoreOrder(orderId: string): Promise<{ success: boolean }> {
    const order = await this.shopifyOrderModel.findById(orderId);
    if (!order) throw new NotFoundException('الأوردر غير موجود');
    order.cancelled = false;
    order.cancelledBy = '';
    order.cancelledAt = '';
    order.cancelReason = '';
    order.cancelReasonCode = '';
    order.cancelReasonNote = '';
    // Otherwise a restored order keeps an 'معتمد' request attached, so the approvals page would
    // still list a cancellation that no longer exists.
    order.cancelRequest = null;
    await order.save();
    this.logger.log(`↩️ تم استرجاع أوردر Shopify: ${order.ref}`);
    return { success: true };
  }

  // تحديث الحالة الفرعية لأوردر معلق
  async updatePendingStatus(orderId: string, pendingStatus: string): Promise<{ success: boolean }> {
    const order = await this.shopifyOrderModel.findById(orderId);
    if (!order) throw new NotFoundException('الأوردر غير موجود');
    order.pendingStatus = pendingStatus;
    await order.save();
    return { success: true };
  }

  private async mapItems(lineItems: any[]) {
    return Promise.all(
      lineItems
        .map(item => ({ item, qty: shopifyLineQuantity(item) }))
        .filter(({ qty }) => qty > 0)
        .map(async ({ item, qty }) => {
        const sku = item.sku || '';
        const shopifyPrice = this.parsePrice(item.price);
        const product = sku
          ? await this.productModel.findOne({ code: sku }).lean()
          : null;

        const warnings: string[] = [];
        // A bundle component: Shopify priced it as its share of the bundle — not a price mismatch.
        const bundleGroupId = item.sales_line_item_group_id != null && String(item.sales_line_item_group_id) !== ''
          ? String(item.sales_line_item_group_id) : '';

        if (product) {
          const p = product as any;
          // تحقق من تطابق سعر البيع (سطر الباقة سعره نصيبه من الباقة — مش اختلاف)
          if (!bundleGroupId && p.sellPrice && Math.abs(p.sellPrice - shopifyPrice) > 0.01) {
            warnings.push(`سعر مختلف: Shopify=${shopifyPrice}، النظام=${p.sellPrice}`);
          }
          // تحقق من تطابق الاسم
          const shopifyName = (item.title || item.name || '').trim().toLowerCase();
          const systemName = (p.name || '').trim().toLowerCase();
          if (shopifyName && systemName && shopifyName !== systemName) {
            warnings.push(`اسم مختلف: Shopify="${item.title}"، النظام="${p.name}"`);
          }
        }

        // ⚠ The line is priced at what Shopify charged — the price the customer saw at checkout
        // (Nov 12, 2026). It used to take the system's current sellPrice, so a product on offer in
        // Shopify (800) was recorded — and collected on delivery — at the system price (1000).
        // The system price is kept as `listPrice` for the «سعر مختلف» check and offer reporting.
        return {
          productId: product ? String((product as any)._id) : '',
          code: sku || 'SHOPIFY',
          name: product ? (product as any).name : (item.title || item.name || 'منتج'),
          qty,
          price: shopifyPrice,
          total: shopifyPrice * qty,
          listPrice: product ? Number((product as any).sellPrice) || 0 : shopifyPrice,
          imageUrl: product ? ((product as any).imageUrl || '') : '',
          shopifyPrice,
          shopifyName: item.title || item.name || '',
          warnings,
          // Shopify identity of the line (Phase 2) — the line id survives confirmation as `lineId` ('sh:<id>').
          shopifyLineId: item.id != null ? String(item.id) : '',
          shopifyVariantId: item.variant_id != null ? String(item.variant_id) : '',
          shopifyProductId: item.product_id != null ? String(item.product_id) : '',
          shopifyLineDiscount: lineDiscountOf(item),
          ...(bundleGroupId ? { bundleGroupId, priceBasis: 'bundle' } : {}),
        };
      }),
    );
  }

  private parsePrice(val: any): number {
    if (!val) return 0;
    return parseFloat(String(val).replace(/,/g, '')) || 0;
  }

  // يختار تطبيق الخصم الخاص بقيمة الأوردر/الأصناف من discount_applications،
  // متجاهلاً تطبيقات الشحن (target_type: 'shipping_line') مثل "Free Shipping"
  // التلقائي — والتي لا تمثل خصماً حقيقياً على سعر المنتجات ولا يجب عرضها كنسبة خصم
  private pickOrderDiscountApplication(apps: any[]): any {
    if (!Array.isArray(apps) || apps.length === 0) return undefined;
    return apps.find((a) => a?.target_type !== 'shipping_line') || undefined;
  }

  private formatAddress(addr: any): string {
    if (!addr) return '';
    // firstLine = address1 + address2 فقط (city تُحفظ منفصلاً في shippingCity)
    const parts = [addr.address1, addr.address2].filter(Boolean);
    return parts.join('، ');
  }

  private formatCity(addr: any): string {
    if (!addr) return '';
    // province = المحافظة (Gharbia, Alexandria...) أدق من city (Tanta, Smoha...)
    const raw = addr.province || addr.city || '';
    return normalizeCity(raw) || raw;
  }

  private formatBostaCity(addr: any): string {
    // نفس المنطق — يُرجع الاسم الإنجليزي الجاهز لبوسطا
    return this.formatCity(addr);
  }

  private mapPaymentMethod(order: any): string {
    const gateway = order.payment_gateway || '';
    if (gateway.includes('cash')) return 'كاش';
    if (gateway.includes('vodafone') || gateway.includes('fawry')) return 'فودافون كاش';
    if (gateway.includes('instapay')) return 'Instapay';
    if (gateway.includes('bank') || gateway.includes('transfer')) return 'تحويل بنكي';
    return 'كاش';
  }
}
