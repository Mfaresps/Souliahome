import {
  IsString,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsArray,
  IsBoolean,
  ValidateNested,
  Min,
  IsIn,
  IsObject,
  MaxLength,
} from 'class-validator';
import { Type } from 'class-transformer';
import { CANCEL_REASON_CODES } from '../../shared/cancellation.constants';

export class TransactionItemDto {
  @IsString()
  @IsOptional()
  readonly lineId?: string;
  @IsString()
  @IsOptional()
  readonly productId?: string;

  @IsString()
  @IsNotEmpty()
  readonly code: string;

  @IsString()
  @IsNotEmpty()
  readonly name: string;

  /**
   * صورة الصنف وقت البيع — منسوخة من `Product.imageUrl` على السطر نفسه.
   *
   * ⚠ الحقل ده إجباري في الـDTO مش «تحسين اختياري»: الـValidationPipe شغّال
   * بـ`whitelist:true` + `forbidNonWhitelisted:false`، يعني أي خاصية مش معرّفة
   * هنا **بتتشال في صمت** من غير أي خطأ. الـfrontend (`saveTx`) وShopify
   * (`mapItems`) الاتنين بيبعتوا `imageUrl` من الأول، والـschema
   * (`TransactionItem.imageUrl`) مستنياه — لكن غياب السطر ده هو اللي كان
   * بيمسحه بين الاتنين، فكل الـ1180 سطر في قاعدة البيانات اتخزنوا من غير صورة
   * وكل الفواتير بتعرض أيقونة بديلة. **متشلوش السطر ده.**
   *
   * بتتخزن على المعاملة (denormalised) مش بتتقرا من `products` وقت العرض،
   * لأن الفاتورة سجل تاريخي: تغيير صورة المنتج بعد سنة مالازمش يغيّر شكل
   * فاتورة اتطبعت واتسلّمت للعميل.
   */
  @IsString()
  @IsOptional()
  readonly imageUrl?: string;

  @IsNumber()
  @Min(1)
  readonly qty: number;

  @IsNumber()
  @Min(0)
  readonly price: number;

  @IsNumber()
  @Min(0)
  readonly total: number;

  /** سليم | تالف on a 'مرتجع' line — see TransactionItem.condition. Blank elsewhere. */
  @IsString()
  @IsOptional()
  readonly condition?: string;

  /**
   * «العرض اتشال من السطر ده» — {offerId, offerName, reason, by, at}. ⚠ Must be declared or the
   * whitelist pipe drops it silently. The server re-validates it (settleOfferRemovals): by/at come
   * from the session, and a new removal needs promotions-offers.
   */
  @IsObject()
  @IsOptional()
  readonly offerRemoved?: Record<string, unknown>;
}

export class CreateTransactionDto {
  @IsOptional() @IsString()
  readonly warehouseCode?: string;
  @IsString()
  @IsNotEmpty()
  readonly date: string;

  @IsString()
  @IsOptional()
  readonly transactionDate?: string;

  @IsString()
  @IsIn(['مبيعات', 'مشتريات', 'مرتجع مبيعات', 'مرتجع مشتريات', 'مرتجع'])
  readonly type: string;

  @IsString()
  @IsOptional()
  readonly client?: string;

  @IsString()
  @IsOptional()
  readonly supplierId?: string;

  @IsString()
  @IsOptional()
  readonly phone?: string;

  @IsString()
  @IsOptional()
  readonly ref?: string;

  @IsString()
  @IsOptional()
  readonly notes?: string;

  @IsString()
  @IsOptional()
  readonly payment?: string;

  @IsNumber()
  @Min(0)
  @IsOptional()
  readonly deposit?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  readonly remaining?: number;

  /** Amount of standing supplier credit (from SupplierLedger) applied against this purchase's
   *  total, reducing the debt newly posted. Only meaningful for type:'مشتريات'. */
  @IsNumber()
  @Min(0)
  @IsOptional()
  readonly creditApplied?: number;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TransactionItemDto)
  readonly items: TransactionItemDto[];

  @IsNumber()
  @Min(0)
  readonly total: number;

  @IsString()
  @IsNotEmpty()
  readonly employee: string;

  @IsArray()
  @IsOptional()
  readonly comments?: Array<{
    id: number;
    text: string;
    type: string;
    employee: string;
    timestamp: string;
    createdAt: string;
  }>;

  @IsString()
  @IsOptional()
  readonly shipCo?: string;

  /**
   * Carrier code (shared/carriers.constants.ts). Validated against the backend's own copy of the
   * list in TransactionsService — never trusted from the client.
   */
  @IsString()
  @IsOptional()
  readonly carrierCode?: string;

  @IsString()
  @IsOptional()
  readonly shipZone?: string;

  @IsString()
  @IsOptional()
  readonly shippingAddress?: string;

  @IsString()
  @IsOptional()
  readonly shippingCity?: string;

  @IsString()
  @IsOptional()
  readonly shippingGov?: string;

  /** Bosta's English city name chosen in the city picker (BostaService.createOrder prefers it). */
  @IsString()
  @IsOptional()
  readonly shippingBostaCity?: string;

  @IsNumber()
  @Min(0)
  @IsOptional()
  readonly shipCost?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  readonly discount?: number;

  @IsString()
  @IsOptional()
  readonly discountCodeId?: string;

  @IsString()
  @IsOptional()
  readonly discountCode?: string;

  @IsString()
  @IsOptional()
  readonly discountCodeType?: string;

  @IsOptional()
  readonly manualDiscount?: number;

  @IsString()
  @IsOptional()
  readonly manualDiscountType?: string;

  @IsString()
  @IsOptional()
  readonly depMethod?: string;

  @IsString()
  @IsOptional()
  readonly manualDepositReceiptId?: string;

  @IsString()
  @IsOptional()
  readonly payStatus?: string;

  @IsNumber()
  @Min(0)
  @IsOptional()
  readonly itemsTotal?: number;

  @IsString()
  @IsOptional()
  readonly invoiceImageUrl?: string;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  readonly invoiceImages?: string[];

  @IsString()
  @IsOptional()
  readonly highValueDiscountOtpId?: string;

  @IsString()
  @IsOptional()
  readonly purchaseOtpId?: string;
}

export class DepositVaultCorrectionDto {
  @IsString()
  @IsNotEmpty()
  readonly id: string;

  @IsIn(['كاش', 'فودافون كاش', 'Instapay', 'تحويل بنكي'])
  readonly method: string;
}

export class UpdateTransactionDto {
  /** Explicit confirmation that removing/reducing a Shopify bundle part reprices the rest (bundle-guard.util.ts). Never stored. */
  @IsOptional()
  @IsBoolean()
  readonly confirmBundleBreak?: boolean;
  /** Raising the discount above the lines outside intact bundles: the written reason (≥5 chars) for the exception. Never stored as-is. */
  @IsOptional() @IsString()
  readonly bundleDiscountOverrideReason?: string;
  /** A Shopify sale whose new total differs from what Shopify charged: explicit acknowledgement. Never stored. */
  @IsOptional() @IsBoolean()
  readonly acknowledgeDivergence?: boolean;

  @IsOptional() @IsString()
  readonly warehouseCode?: string;
  /** Sales: how an overpayment created by this edit is handled — 'credit' or 'unresolved'. */
  @IsOptional() @IsIn(['credit', 'unresolved'])
  readonly overpaymentResolution?: 'credit' | 'unresolved';
  /** Sales with a live Bosta shipment: the admin confirmed the carrier's COD must be fixed by hand. */
  @IsOptional() @IsBoolean()
  readonly shipmentChangeConfirmed?: boolean;
  @IsString()
  @IsOptional()
  readonly highValueDiscountOtpId?: string;
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => DepositVaultCorrectionDto)
  readonly depositVaultCorrections?: DepositVaultCorrectionDto[];
  @IsString()
  @IsOptional()
  readonly transactionDate?: string;

  @IsString()
  @IsOptional()
  readonly client?: string;

  @IsString()
  @IsOptional()
  readonly phone?: string;

  @IsString()
  @IsOptional()
  readonly ref?: string;

  @IsString()
  @IsOptional()
  readonly notes?: string;

  @IsString()
  @IsOptional()
  readonly payment?: string;

  @IsNumber()
  @Min(0)
  @IsOptional()
  readonly deposit?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  readonly remaining?: number;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TransactionItemDto)
  @IsOptional()
  readonly items?: TransactionItemDto[];

  @IsNumber()
  @Min(0)
  @IsOptional()
  readonly total?: number;

  @IsString()
  @IsOptional()
  readonly shipCo?: string;

  /**
   * Carrier code (shared/carriers.constants.ts). Validated against the backend's own copy of the
   * list in TransactionsService — never trusted from the client.
   */
  @IsString()
  @IsOptional()
  readonly carrierCode?: string;

  @IsString()
  @IsOptional()
  readonly shipZone?: string;

  @IsString()
  @IsOptional()
  readonly shippingAddress?: string;

  @IsString()
  @IsOptional()
  readonly shippingCity?: string;

  @IsString()
  @IsOptional()
  readonly shippingGov?: string;

  /** Bosta's English city name chosen in the city picker (BostaService.createOrder prefers it). */
  @IsString()
  @IsOptional()
  readonly shippingBostaCity?: string;

  @IsNumber()
  @Min(0)
  @IsOptional()
  readonly shipCost?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  readonly discount?: number;

  @IsString()
  @IsOptional()
  readonly discountCodeId?: string;

  @IsString()
  @IsOptional()
  readonly discountCode?: string;

  @IsString()
  @IsOptional()
  readonly discountCodeType?: string;

  @IsOptional()
  readonly manualDiscount?: number;

  @IsString()
  @IsOptional()
  readonly manualDiscountType?: string;

  @IsString()
  @IsOptional()
  readonly depMethod?: string;

  @IsString()
  @IsOptional()
  readonly payStatus?: string;

  @IsNumber()
  @Min(0)
  @IsOptional()
  readonly itemsTotal?: number;

  @IsString()
  @IsOptional()
  readonly invoiceImageUrl?: string;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  readonly invoiceImages?: string[];

  @IsArray()
  @IsOptional()
  readonly comments?: Array<{
    id: number;
    text: string;
    type: string;
    employee: string;
    timestamp: string;
    createdAt: string;
  }>;
}

export class CancelTransactionDto {
  /**
   * Free-text summary. Still accepted — and still required when no code is sent — so any
   * un-migrated caller keeps working. When `cancelReasonCode` is present the service DERIVES this
   * from the code + note and ignores whatever was sent here.
   */
  @IsString()
  @IsOptional()
  readonly cancelReason?: string;

  /** The countable reason. See shared/cancellation.constants.ts. */
  @IsString()
  @IsOptional()
  @IsIn(CANCEL_REASON_CODES, {
    message: 'سبب الإلغاء غير معروف',
  })
  readonly cancelReasonCode?: string;

  /** Free-text detail alongside the code. The service requires it when the code is `other`. */
  @IsString()
  @IsOptional()
  readonly cancelReasonNote?: string;

  @IsString()
  @IsNotEmpty()
  readonly cancelledBy: string;
}

/** The closing decision on a shipment that never reached the customer. */
export class ReturnedIdentityDto {
  @IsString() @IsOptional()
  readonly printOperationKey?: string;

  @IsString() @IsNotEmpty()
  readonly unitId: string;

  /** Empty only for a piece lost by the carrier — there is no label to check. */
  @IsIn(['intact', 'reprinted', '']) @IsOptional()
  readonly labelState: string;

  @IsBoolean() @IsOptional()
  readonly labelAttached: boolean;

  /** sound → back on sale · damaged → isolated and written off · lost → never came back, written off. */
  @IsIn(['sound', 'damaged', 'lost']) @IsOptional()
  readonly condition?: string;
}

export class CloseFailedDeliveryDto {
  @IsArray() @ValidateNested({ each: true }) @Type(() => ReturnedIdentityDto) @IsOptional()
  readonly identities?: ReturnedIdentityDto[];

  /** refused | unreachable | bad-address | courier-error | lost */
  @IsString()
  @IsNotEmpty()
  readonly outcome: string;

  /** What the courier charges for the return leg. Recorded as a cost, never posted to the vault. */
  @IsNumber()
  @Min(0)
  @IsOptional()
  readonly returnShipCost?: number;

  /**
   * How much of the customer's money goes back. Omitted means "all of it".
   * The service caps this at what was actually collected — the difference is
   * what the shop keeps against the shipping it paid for.
   */
  @IsNumber()
  @Min(0)
  @IsOptional()
  readonly refundAmount?: number;

  /**
   * Other costs the customer is charged on a failure they caused — packaging and the like (Dec 6, 2026).
   * Deducted from the refund together with the carrier fee; ignored for a courier fault.
   */
  @IsNumber()
  @Min(0)
  @IsOptional()
  readonly otherCharges?: number;

  @IsString()
  @IsOptional()
  readonly otherChargesNote?: string;

  @IsString()
  @IsOptional()
  readonly note?: string;
}

/** Sending the order out again on a fresh waybill — same transaction, same ref. */
export class ReshipTransactionDto {
  /**
   * Who caused the failure (Dec 6, 2026). 'courier' → Soulia carries the failed waybill, the customer
   * pays nothing more. 'customer' → `customerCharge` is added to the invoice as «رسوم إعادة التوصيل».
   */
  @IsIn(['courier', 'customer'])
  readonly fault: string;

  /** What Bosta charged for the failed waybill (pre-filled from Bosta, editable). A cost, never a vault entry. */
  @IsNumber()
  @Min(0)
  @IsOptional()
  readonly carrierFee?: number;

  @IsIn(['bosta', 'manual'])
  @IsOptional()
  readonly carrierFeeSource?: string;

  /** Redelivery fee the customer pays — customer fault only (ignored for a courier fault). */
  @IsNumber()
  @Min(0)
  @IsOptional()
  readonly customerCharge?: number;

  @IsString()
  @IsOptional()
  readonly note?: string;
}

/** Admin backfill for orders that came back before this path existed. */
export class BackfillShipIssueDto {
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  readonly refs?: string[];

  /** Defaults to a preview — must be explicitly false to write. */
  @IsBoolean()
  @IsOptional()
  readonly dryRun?: boolean;
}

export class CollectTransactionDto {
  @IsString()
  @IsNotEmpty()
  readonly collectMethod: string;

  @IsString()
  @IsOptional()
  readonly collectNote?: string;

  @IsNumber()
  @Min(0)
  @IsOptional()
  readonly collectAmount?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  readonly actualShipCost?: number;

  @IsString()
  @IsOptional()
  readonly otpId?: string;

  // For bulk payments: the total OTP amount (may differ from per-invoice collectAmount)
  @IsNumber()
  @Min(0)
  @IsOptional()
  readonly otpTotalAmount?: number;

  @IsString()
  @IsOptional()
  readonly collectDate?: string;

  // One supplier payment split over several invoices: every part carries the same id, so the
  // payments log can show it as one payment with its distribution (never inferred from date+method).
  @IsString()
  @IsOptional()
  @MaxLength(64)
  readonly batchId?: string;
}

export class BulkDeleteDto {
  @IsArray()
  @IsString({ each: true })
  readonly ids: string[];
}

export class PostDiscountDto {
  @IsNumber()
  @Min(0.01)
  readonly amount: number;

  @IsString()
  @IsNotEmpty()
  readonly vaultAccount: string;

  @IsString()
  @IsOptional()
  readonly notes?: string;
}

export class RequestCancelDto {
  /** Derived from the code when one is sent; see CancelTransactionDto.cancelReason. */
  @IsString()
  @IsOptional()
  readonly reason?: string;

  @IsString()
  @IsOptional()
  @IsIn(CANCEL_REASON_CODES, {
    message: 'سبب الإلغاء غير معروف',
  })
  readonly cancelReasonCode?: string;

  @IsString()
  @IsOptional()
  readonly cancelReasonNote?: string;

  @IsString()
  @IsNotEmpty()
  readonly requestedBy: string;

  @IsString()
  @IsOptional()
  readonly requestedById?: string;

  @IsString()
  @IsOptional()
  readonly requestedByUsername?: string;
}

export class ReviewCancelDto {
  @IsString()
  @IsOptional()
  readonly rejectedReason?: string;

  @IsString()
  @IsOptional()
  readonly vaultAccount?: string;
}
