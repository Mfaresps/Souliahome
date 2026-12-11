import { CommentReaction } from '../../shared/comment-reactions';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type ShopifyOrderDocument = HydratedDocument<ShopifyOrder>;

/**
 * A deposit receipt — the photo of one transfer a customer made, and its review.
 *
 * Statuses (Arabic, stored as-is, the same convention as `cancelRequest.status`):
 *   مسودة   uploaded and read by OCR, not yet submitted — invisible to everyone but its uploader
 *   معلق    submitted, awaiting a manager
 *   معتمد   approved — the money WAS booked into the vault at that moment (vaultEntryId)
 *   مرفوض   rejected — image deleted, nothing booked
 *   ملغي    the order was cancelled while this was still a draft / pending
 *   مُسترد   was approved, then refunded out of the vault (order cancelled or manager refund)
 *
 * ⚠ The vault is moved by APPROVAL and REFUND only, never by confirming the order. Anything that
 *   books a receipt's money a second time is the bug this structure exists to prevent.
 */
export interface DepositReceipt {
  id: string;
  status: 'مسودة' | 'معلق' | 'معتمد' | 'مرفوض' | 'ملغي' | 'مُسترد' | 'مسحوب';
  senderName?: string;
  senderBank?: string;
  senderHandle?: string;
  senderPhone?: string;
  transferDateText?: string;
  transferReference?: string;
  screenshotTime?: string;
  screenshotTimeSource?: string;
  imageKey: string;
  imageSha256: string;
  rawSha256?: string;
  /** «عربون بدون صورة تحويل» — recorded with amount + vault only. imageKey is '' and
   *  imageSha256 is a per-receipt placeholder, so it never collides in the duplicate checks. */
  noImage?: boolean;
  noImageReason?: string;
  /** How the no-image entry was authorised: 'admin' | 'direct' | 'otp' | 'otp-skipped'. */
  noImageAuth?: string;
  noImageOtpId?: string;
  /** «إرسال للمراجعة رغم التطابق» (Dec 5, 2026): the image / transfer reference matched a receipt already
   *  recorded, and the uploader sent it anyway with a reason. It never takes the image/transfer lock, it is
   *  never auto-approved, and approval refuses it while the money could be counted twice. */
  duplicateReview?: {
    reason: 'wrong-order' | 'shared-transfer' | 'other';
    note: string;
    /** Whole transfer amount (shared transfer only): what every deposit taken from it may add up to. */
    transferTotal: number | null;
    matchReason: string;
    matches: Array<{ recordType: string; recordId: string; ref: string }>;
    by: string;
    byId: string;
    at: string;
  };
  imageBytes: number;
  imageDeleted: boolean;
  amount: number;
  method: string;
  ocr: {
    senderName?: string;
    senderBank?: string;
    senderHandle?: string;
    senderPhone?: string;
    screenshotTime?: string;
    screenshotTimeSource?: string;
    amount: number | null;
    amountConfidence?: number;
    method: string;
    pattern: string;
    reference: string;
    dateText: string;
    confident: boolean;
    ran: boolean;
    ms: number;
  };
  needsReview: boolean;
  /** Non-blocking warnings shown to the manager (reused image / reused transfer reference). */
  warnings: Array<{ code: 'same-image' | 'same-reference' | 'not-transfer' | 'ocr-unavailable' | 'awaiting-send'; orderRef: string }>;
  warningAcknowledgedAt?: string;
  warningAcknowledgedById?: string;
  uploadedAt: string;
  submittedBy: string;
  submittedById: string;
  submittedAt: string;
  lastEditedBy?: string;
  lastEditedAt?: string;
  reviewedBy?: string;
  reviewedById?: string;
  reviewedAt?: string;
  rejectedReason?: string;
  vaultEntryId?: string;
  vaultTxNo?: string;
  refundedBy?: string;
  refundedAt?: string;
  refundReason?: string;
  refundVaultEntryId?: string;
  refundVaultTxNo?: string;
  /**
   * 'paymob' = an online payment confirmed by Paymob itself and booked by the system (paymob/).
   * No image, no manager review; staff cannot edit, withdraw or reject it.
   */
  source?: 'paymob';
  paymob?: {
    transactionId: string;
    paymentId: string;
    paymobOrderId?: string;
    /** What the customer paid at Paymob (the receipt `amount` drops by later partial refunds). */
    paidAmount: number;
    feeTotal: number;
    sourceType: string;
    masked: string;
    paidAt: string;
    valueDate: string;
    /** Display only, copied from Paymob: integration, wallet/bank reference, payer name, card brand, issuer bank. */
    integrationId?: string; otherReference?: string; payerName?: string; cardBrand?: string; issuerBank?: string;
  };
  /** Partial refunds returned by Paymob before the order was confirmed (each lowered `amount`). */
  paymobReductions?: Array<{ key: string; amount: number; at: string; vaultTxNo: string; state?: 'booking' | 'done' }>;
}

@Schema({ timestamps: true })
export class ShopifyOrder {
  @Prop({ type: [Object], default: [] })
  commentReactions: CommentReaction[];

  @Prop({ required: true, unique: true })
  shopifyId: string;

  @Prop({ required: true })
  ref: string;

  @Prop({ default: '' })
  client: string;

  @Prop({ default: '' })
  phone: string;

  @Prop({ default: '' })
  customerEmail: string;

  /** Where the order was placed — Shopify `source_name` («web» = Online Store, «pos», «shopify_draft_order», an app id).
   *  Kept on its own: the order list leaves out `rawData`. Shown as «… from Online Store» under the order number. */
  @Prop({ default: '' })
  sourceName: string;

  @Prop({ default: '' })
  shopifyCustomerId: string;

  @Prop({ default: '' })
  notes: string;

  @Prop({ default: '' })
  payment: string;

  @Prop({ default: 0 })
  total: number;

  @Prop({ default: 0 })
  itemsTotal: number;

  @Prop({ default: 0 })
  shipCost: number;

  @Prop({ default: 0 })
  discount: number;

  /** The part of `discount` (Shopify's total_discounts) applied to shipping — shopify-discounts.util.ts. */
  @Prop({ type: Number, default: 0 })
  shippingDiscount: number;

  /**
   * Shopify native bundles (shopify-bundles.util.ts). ⚠ In no DTO — only the server writes them.
   * `bundleOriginal`: the verified composition at the time of the order — set ONCE, never overwritten.
   * `bundleCurrent`: the latest composition Shopify reports; every change is appended to `bundleHistory`.
   * `bundleFirstComposition`: composition key of the first arrival — a later verified snapshot may become
   *  `bundleOriginal` only if it matches it.
   */
  @Prop({ type: Object, default: null })
  bundleOriginal: Record<string, any> | null;

  @Prop({ type: Object, default: null })
  bundleCurrent: Record<string, any> | null;

  @Prop({ type: [Object], default: undefined })
  bundleHistory?: Record<string, any>[];

  @Prop({ type: String, default: '' })
  bundleFirstComposition: string;

  /** Soulia's total differs from Shopify's after an edit: {shopifyTotal, erpTotal, diff, by, at, changes,
   *  acknowledgedBy?, acknowledgedAt?}. Confirming requires acknowledging it. Nothing is pushed to Shopify. */
  @Prop({ type: Object, default: null })
  shopifyDivergence: Record<string, any> | null;

  /** A discount applied over bundle parts by exception: {reason, by, at, amount, base}. */
  @Prop({ type: Object, default: null })
  bundleDiscountOverride: Record<string, any> | null;

  @Prop({ default: '' })
  discountCode: string;

  /** The codes the customer used on Shopify (shopify-discount-codes.util.ts) — display only, never edited here. */
  @Prop({ type: [String], default: undefined })
  shopifyDiscountCodes?: string[];

  /** The payment method the customer chose at Shopify checkout (checkout-payment.util.ts) — display only. */
  @Prop({ type: Object, default: null })
  checkoutPayment: Record<string, any> | null;

  @Prop({ default: '' })
  discountType: string; // 'percent' | 'fixed'

  @Prop({ default: 0 })
  discountValue: number;

  @Prop({ default: '' })
  financialStatus: string;

  @Prop({ default: '' })
  shopifyCreatedAt: string;

  @Prop({ type: [Object], default: [] })
  items: Array<{
    productId: string;
    code: string;
    name: string;
    qty: number;
    price: number;
    total: number;
    imageUrl: string;
    shopifyPrice: number;
    shopifyName: string;
  }>;

  @Prop({ default: 'pending' })
  status: string; // 'pending' | 'approved' | 'rejected'

  @Prop({ default: '' })
  pendingStatus: string; // '' | 'msg_sent' | 'awaiting_transfer' | 'no_reply'

  @Prop({ default: false })
  cancelled: boolean;

  @Prop({ default: '' })
  cancelledBy: string;

  @Prop({ default: '' })
  cancelledAt: string;

  /** Derived summary — `cancelReasonSummary(cancelReasonCode, cancelReasonNote)`. Rendered as-is. */
  @Prop({ default: '' })
  cancelReason: string;

  /**
   * The countable reason, one of `CANCEL_REASON_CODES` (shared/cancellation.constants.ts).
   * Empty on orders cancelled before this system existed.
   */
  @Prop({ default: '' })
  cancelReasonCode: string;

  /** Optional free-text detail. Required only when the code is `other`. */
  @Prop({ default: '' })
  cancelReasonNote: string;

  /**
   * Cancellation requested by a staff member, awaiting a manager's decision.
   *
   * Mirrors `Transaction.cancelRequest` field-for-field so the approvals page can render both
   * kinds through the same row shape. `type: Object` for the same reason it is there: this is a
   * single embedded document, and a nullable typed sub-schema would need its own class — see the
   * nullable-@Prop rule in CLAUDE.md.
   *
   * ⚠ The order is NOT cancelled while this is 'معلق'. `cancelled` stays false and the order
   *   keeps its normal status, so it continues to appear in the pending list — a request is not
   *   an outcome, and hiding the order before approval would let a staff member remove it from
   *   everyone's view without authority.
   */
  @Prop({ type: Object, default: null })
  cancelRequest: {
    requestedBy: string;
    requestedById?: string;
    requestedByUsername?: string;
    /** Derived summary of the code + note below. */
    reason: string;
    cancelReasonCode?: string;
    cancelReasonNote?: string;
    requestedAt: string;
    status: string; // 'معلق' | 'معتمد' | 'مرفوض'
    reviewedBy?: string;
    reviewedAt?: string;
    rejectedReason?: string;
  } | null;

  @Prop({ default: '' })
  reviewedBy: string;

  /** Proposed staff changes are kept separate until an administrator decides. */
  @Prop({ type: Object, default: null })
  editRequest: {
    id: string; status: string; requestedBy: string; requestedById: string;
    requestedByUsername: string; requestedAt: string; before: Record<string, any>;
    patch: Record<string, any>; changes: string[]; transactionId?: string;
    reviewedBy?: string; reviewedAt?: string; rejectedReason?: string;
  } | null;

  @Prop({ type: [Object], default: [] })
  editRequestHistory: any[];

  @Prop({ default: '' })
  reviewedAt: string;

  @Prop({ default: '' })
  rejectReason: string;

  @Prop({ default: '' })
  tags: string;

  /** Last remote item list used to distinguish local changes from Shopify changes. */
  @Prop({ type: [Object], default: null })
  localItemsBaseline: any[] | null;

  @Prop({ type: Object, default: null })
  itemSyncConflict: {
    shopifyItems: any[];
    conflictingKeys: string[];
    detectedAt: string;
    revision: string;
  } | null;

  /**
   * تغيّرت أصناف/قيمة أوردر مؤكد في شوبيفاي بعد إنشاء حركته.
   *
   * ⚠ الأصناف والإجماليات مجمَّدة بعد التأكيد (نفس قاعدة الإيداع)، لأن الحركة خصمت مخزوناً
   *   وحرّكت خزنة. تعديل القيمة هنا قرار مالي — يُعرض للموظف ولا يُطبَّق تلقائياً.
   *
   * `type: Object` إلزامي — @Prop كائنية بدونه تُسقط الـ API عند تحميل الموديول.
   */
  @Prop({ type: Object, default: null })
  valueChangeConflict: {
    oldTotal: number;
    newTotal: number;
    oldItemsCount: number;
    newItemsCount: number;
    detectedAt: string;
    resolved: boolean;
    resolvedBy?: string;
    resolvedAt?: string;
  } | null;

  @Prop({ default: '' })
  shippingAddress: string;

  @Prop({ default: '' })
  shippingCity: string;

  @Prop({ default: '' })
  shippingGov: string;

  @Prop({ default: '' })
  shippingBostaCity: string;

  @Prop({ default: '' })
  orderStatusUrl: string;

  @Prop({ type: Object })
  rawData: Record<string, unknown>;

  // Shift-based auto-assignment — routing metadata only, not a scoring gate
  @Prop({ default: '' })
  assignedTo: string; // User._id as string

  /**
   * The assignee, addressed by the identifier that survives a restore.
   *
   * ⚠ assignedTo is a User._id, which is regenerated when an account is recreated on
   * another machine — so a backup carried between the local and the online install
   * leaves every order pointing at an id that exists nowhere, and «أوردراتي» comes back
   * empty for everyone. assignedToName is only a display label (it is denormalised and
   * can hold spelling variants of the same person), so it cannot be used to re-link.
   * See EmployeePerformanceLog.employeeUsername for the full reasoning.
   *
   * Defaults to '' so every pre-existing order remains valid with no migration.
   */
  @Prop({ default: '', index: true })
  assignedToUsername: string;

  @Prop({ default: '' })
  assignedToName: string;

  @Prop({ default: '' })
  assignedAt: string; // ISO

  @Prop({ default: '' })
  assignmentReason: string; // 'shift' | 'on-call-fallback' | 'unassigned' | 'manual'

  // Append-only audit trail of assignment changes — reassignment updates assignedTo/
  // assignedToName above but never rewrites this history, and never touches reviewedBy/
  // reviewedAt/deposit fields or any EmployeePerformanceLog row (scoring stays untouched).
  @Prop({ type: [Object], default: [] })
  assignmentHistory: Array<{
    previousUserId: string;
    previousName: string;
    newUserId: string;
    newName: string;
    changedBy: string;
    reason: string;
    at: string; // ISO
  }>;

  /**
   * Transfer receipts for this order's deposit — see `DepositReceipt`. Several per order are
   * normal (a customer pays in installments), and several may be pending at once.
   *
   * ⚠ `type: [Object]` is mandatory (the nullable/array @Prop rule — without it the API dies at
   *   module load). Embedded rather than a separate collection because every reader already
   *   holds the full order list in memory (`GET /shopify/orders`).
   * ⚠ The Shopify webhook never writes this field — it is ours, like `manualDiscount`.
   */
  @Prop({ type: [Object], default: [] })
  depositReceipts: DepositReceipt[];

  /** Prevents receipt writes/confirmation from racing the pending-order refund sequence. */
  @Prop({ default: '' })
  receiptCancelLock: string;

  /**
   * Paymob state of the order (paymob/paymob.util.ts `OrderPaymobStatus`), written only by the Paymob
   * service: none (only failed attempts) · test · pending (paid, not booked yet) · review · booked ·
   * dismissed (an admin confirmed it holds no Paymob money). Read by approveOrder's guard.
   * ⚠ `type: Object` — a nullable object @Prop without it kills the API at module load.
   */
  @Prop({ type: Object, default: null })
  paymob: Record<string, any> | null;

  /**
   * The order was cancelled ON SHOPIFY while it carried approved deposit money.
   *
   * A webhook must not refund the vault on its own — a financial decision is never derived from
   * an event (the rule all Shopify webhooks follow). The order stays pending and this flag tells
   * staff to cancel it here, where the refund is shown and confirmed.
   */
  @Prop({ type: Object, default: null })
  shopifyCancelConflict: {
    at: string;
    note: string;
    approvedAmount: number;
    resolved: boolean;
    resolvedBy?: string;
    resolvedAt?: string;
  } | null;

  /**
   * Deposit summary — derived from approved receipts while pending. On confirmation, an order
   * with no receipts may use an explicit paid amount in its Shopify note.
   */
  @Prop({ default: 0 })
  depositAmount: number;

  /** Staff choice; separate from money received and preserved by Shopify updates. */
  @Prop({ default: false })
  shipWithoutDeposit: boolean;

  @Prop({ default: '' })
  shipWithoutDepositBy: string;

  @Prop({ default: '' })
  shipWithoutDepositAt: string;

  /** Local shipping hold. Expiry makes the order eligible again; it never confirms it automatically. */
  @Prop({ type: Object, default: null })
  shippingPostponement: {
    dueAt: string;
    status: 'scheduled' | 'due' | 'completed' | 'cancelled';
    reasonCode?: string;
    reason?: string;
    createdAt: string;
    createdBy: string;
    createdById: string;
    updatedAt?: string;
    updatedBy?: string;
    notifiedAt?: string;
    completedAt?: string;
    completedBy?: string;
  } | null;

  @Prop({ type: [Object], default: [] })
  shippingPostponementHistory: Array<Record<string, any>>;

  /**
   * «تأجيل التواصل»: the customer has NOT confirmed yet and asked to be contacted later.
   * Different from shippingPostponement (a confirmed customer who wants delivery later):
   * it never blocks confirmation, and it ends by itself once the order leaves «pending».
   */
  @Prop({ type: Object, default: null })
  confirmationDeferral: {
    dueAt: string;
    status: 'scheduled' | 'due' | 'cancelled';
    reasonCode: string;
    note?: string;
    count: number;
    createdAt: string;
    createdBy: string;
    createdById: string;
    updatedAt?: string;
    updatedBy?: string;
    notifiedAt?: string;
    followUpId?: string;
    followUpResponsibleId?: string;
  } | null;

  @Prop({ type: [Object], default: [] })
  confirmationDeferralHistory: Array<Record<string, any>>;

  /** Local structured customer reason and shipping exception; never derived from Shopify notes. */
  @Prop({ type: Object, default: null })
  depositDecision: Record<string, any> | null;

  @Prop({ type: [Object], default: [] })
  depositDecisionHistory: Record<string, any>[];

  @Prop({ default: 0 })
  depositDecisionRevision: number;

  @Prop({ default: '' })
  depositMethod: string;

  @Prop({ default: '' })
  depositStatus: string; // 'full' | 'partial' | 'none'

  @Prop({ default: 0 })
  depositPercentage: number; // 0-100

  @Prop({ default: '' })
  depositDetectedAt: string; // ISO

  /**
   * خصم يدوي إضافي يضيفه الموظف — منفصل تماماً عن `discount` (خصم شوبيفاي).
   *
   * ⚠ الفصل مقصود وهو ما يجعل هذا آمناً: `handleOrderUpdate` يكتب فوق `discount`
   *   في كل مرة يصل فيها orders/updated، فلو كان الخصم اليدوي يُخزَّن في نفس الحقل
   *   لاختفى بصمت عند أول تحديث من شوبيفاي — وهو بالضبط سبب استبعاد تعديل العنوان.
   *   الويب هوك لا يلمس هذه الحقول إطلاقاً.
   *
   * نفس تقسيم `Transaction.discount` / `Transaction.manualDiscount`.
   */
  @Prop({ default: 0 })
  manualDiscount: number;

  /**
   * 'percent' | 'fixed'. النسبة تُحوَّل إلى مبلغ ثابت وقت التطبيق (مثل applyDiscount في
   * سجل المعاملات)، فهذا الحقل يسجّل ما اختاره الموظف لا طريقة حساب مستمرة.
   */
  @Prop({ default: 'fixed' })
  manualDiscountType: string;

  /** معرّفات أكواد الخصم المطبَّقة، مفصولة بفاصلة — نفس ترميز Transaction.discountCodeId. */
  @Prop({ default: '' })
  discountCodeId: string;

  /**
   * قيمة خصم الأكواد المطبَّقة (بالجنيه). محسوبة وقت التطبيق من نوع/قيمة كل كود.
   * تُخزَّن مستقلة عن `discount` لنفس سبب `manualDiscount` أعلاه.
   */
  @Prop({ default: 0 })
  codesDiscount: number;

  /**
   * «شحن مجاني» chosen by an employee in the edit window: the customer pays no shipping
   * (`{amount, by, byId, at}`, null = off). Ours — the webhook never writes it, like `manualDiscount`.
   * The total follows shared rule shopify-order-total.util.ts; confirming records shipping charged 0.
   * ⚠ `type: Object` is mandatory on a nullable prop (CannotDetermineTypeError at load otherwise).
   */
  @Prop({ type: Object, default: null })
  freeShipping: { amount: number; by: string; byId: string; at: string } | null;

  /** معرّف OTP الموافقة على الخصم العالي، للتدقيق. */
  @Prop({ default: '' })
  highValueDiscountOtpId: string;

  /**
   * تعليقات الموظفين على الأوردر. نفس شكل `Transaction.comments` حرفياً، لأن
   * `approveOrder` يرحّلها إلى الحركة عند التأكيد فتبقى مقروءة بنفس العارض.
   *
   * ⚠ تُكتب عبر endpoint منفصل لا يسجّل تعديلاً — التعليق ليس تغييراً في قيمة
   *   الأوردر، ونفس قاعدة TransactionsService.addComments.
   */
  /**
   * تمييز يدوي للأوردر — نجمة بجانب رقمه.
   *
   * ⚠ لا يحمل أي معنى في المنطق: لا يغيّر حالة ولا أولوية ولا يدخل في أي تقرير.
   *   هو علامة بصرية يضعها الموظف ليعود إليها، ولذلك يجوز لأي أحد وضعها ورفعها —
   *   لا صلاحية ولا موافقة. جعله حقلاً ذا معنى لاحقاً يحتاج قراراً منفصلاً.
   */
  @Prop({ default: false })
  starred: boolean;

  /** من وضع النجمة آخر مرة — للعرض عند المرور فوقها فقط. */
  @Prop({ default: '' })
  starredBy: string;

  @Prop({ default: '' })
  starredAt: string;

  @Prop({ type: [Object], default: [] })
  comments: Array<{
    id: number;
    text: string;
    type: string;
    employee: string;
    timestamp: string;
    createdAt: string;
  }>;

  /**
   * سجل التعديلات. نفس شكل `Transaction.editHistory` ليُعرض بنفس منطق العارض.
   *
   * ⚠ `type: [Object]` إلزامي — @Prop بمصفوفة كائنات بدون type صريح يرمي
   *   CannotDetermineTypeError وقت تحميل الموديول فيسقط الـ API كله، و`nest build`
   *   لا يمسك ذلك. انظر قاعدة الـ @Prop في CLAUDE.md.
   */
  @Prop({ type: [Object], default: [] })
  editHistory: Array<{
    editedAt: string;
    editedBy: string;
    action: string;
    before: Record<string, unknown>;
    after: Record<string, unknown>;
    changes: string[];
  }>;
}

export const ShopifyOrderSchema = SchemaFactory.createForClass(ShopifyOrder);
ShopifyOrderSchema.index({ shopifyCreatedAt: 1 });
ShopifyOrderSchema.index({ createdAt: 1 });
// The receipt-image route and the duplicate checks look a receipt up by id / hash across orders.
ShopifyOrderSchema.index({ 'depositReceipts.id': 1 });
ShopifyOrderSchema.index({ 'depositReceipts.imageSha256': 1 });
