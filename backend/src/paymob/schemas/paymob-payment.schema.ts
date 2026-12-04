import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type PaymobPaymentDocument = HydratedDocument<PaymobPayment>;

/**
 * One live Paymob payment (= one Paymob transaction), the system's own record of it.
 * `_id` is Paymob's transaction id, so the same payment can never be recorded twice.
 *
 * State:
 *   booking  — verified, the deposit is being written on the order
 *   booked   — an approved deposit receipt on the order (or its invoice) holds it
 *   review   — needs a person (see `review.code`); nothing booked
 *   closed   — nothing to book any more (refunded in full before booking, dismissed by an admin)
 */
@Schema({ timestamps: true, collection: 'paymobpayments' })
export class PaymobPayment {
  @Prop({ type: String, required: true })
  _id: string;

  /** Shopify `receipt.payment_id` = Paymob `merchant_order_id`. */
  @Prop({ required: true, unique: true })
  paymentId: string;

  @Prop({ default: '' }) paymobOrderId: string;
  @Prop({ default: '' }) shopifyOrderId: string;
  @Prop({ default: '' }) shopifyId: string;
  @Prop({ default: '' }) ref: string;
  @Prop({ default: '' }) client: string;
  /** The sale created when the order was confirmed (filled lazily). */
  @Prop({ default: '' }) transactionId: string;

  @Prop({ required: true }) amount: number;
  @Prop({ default: 'EGP' }) currency: string;
  @Prop({ default: 0 }) feeTotal: number;
  @Prop({ default: 0 }) feeBase: number;
  @Prop({ default: 0 }) feeVat: number;
  @Prop({ default: '' }) sourceType: string;
  @Prop({ default: '' }) masked: string;
  /** Paymob local (Cairo) time. */
  @Prop({ default: '' }) paidAt: string;
  /** Cairo day of the payment — the day its fee is booked under. */
  @Prop({ default: '' }) day: string;
  @Prop({ default: '' }) valueDate: string;
  @Prop({ default: false }) isSettled: boolean;
  /** Display only (Paymob dashboard fields): integration, «Other References», payer name, card brand, issuer bank. */
  @Prop({ default: '' }) integrationId: string;
  @Prop({ default: '' }) otherReference: string;
  @Prop({ default: '' }) payerName: string;
  @Prop({ default: '' }) cardBrand: string;
  @Prop({ default: '' }) issuerBank: string;

  @Prop({ default: 'booking' }) state: string;
  @Prop({ default: '' }) receiptId: string;
  @Prop({ default: 0 }) bookedAmount: number;
  @Prop({ default: '' }) vaultTxNo: string;

  /** What Paymob has returned to the customer (cumulative). */
  @Prop({ default: 0 }) paymobRefunded: number;
  /** What our books show as refunded for this payment (computed at each check). */
  @Prop({ default: 0 }) systemRefunded: number;
  /** none · matched · due-at-paymob · unbooked */
  @Prop({ default: 'none' }) refundState: string;
  /** Paymob's refunded total the admins were already told about (each new refund is announced once). */
  @Prop({ default: 0 }) refundNoticed: number;

  @Prop({ default: '' }) feeExpenseId: string;
  @Prop({ default: '' }) payoutId: string;

  @Prop({ type: Object, default: null })
  review: { code: string; message: string; at: string } | null;

  @Prop({ type: [Object], default: [] })
  history: Array<{ at: string; action: string; by?: string; note?: string }>;

  @Prop({ default: '' }) checkedAt: string;
  /** null = nothing can change any more; the refresher stops asking Paymob. */
  @Prop({ type: String, default: null }) nextCheckAt: string | null;
}

export const PaymobPaymentSchema = SchemaFactory.createForClass(PaymobPayment);
PaymobPaymentSchema.index({ shopifyOrderId: 1 });
PaymobPaymentSchema.index({ nextCheckAt: 1 });
PaymobPaymentSchema.index({ day: 1, feeExpenseId: 1 });
PaymobPaymentSchema.index({ payoutId: 1, valueDate: 1 });

export type PaymobPayoutDocument = HydratedDocument<PaymobPayout>;

/** A Paymob payout to the bank, recorded by an admin. `_id` = «PMO-0001». */
@Schema({ timestamps: true, collection: 'paymobpayouts' })
export class PaymobPayout {
  @Prop({ type: String, required: true }) _id: string;
  @Prop({ required: true }) date: string;
  @Prop({ required: true }) amount: number;
  @Prop({ default: 0 }) expected: number;
  @Prop({ default: 0 }) difference: number;
  @Prop({ default: '' }) reference: string;
  @Prop({ default: 'تحويل بنكي' }) toMethod: string;
  @Prop({ type: [String], default: [] }) paymentIds: string[];
  @Prop({ default: '' }) outEntryId: string;
  @Prop({ default: '' }) inEntryId: string;
  @Prop({ default: '' }) outTxNo: string;
  @Prop({ default: '' }) diffExpenseId: string;
  @Prop({ default: '' }) note: string;
  @Prop({ default: '' }) by: string;
  @Prop({ default: 'posting' }) status: string; // posting · posted · reversed
  @Prop({ default: '' }) reversedBy: string;
  @Prop({ default: '' }) reversedAt: string;
}

export const PaymobPayoutSchema = SchemaFactory.createForClass(PaymobPayout);

/** One fee expense booked for a Cairo day (claim document — prevents booking a day twice). */
@Schema({ timestamps: true, collection: 'paymobfeedays' })
export class PaymobFeeDay {
  @Prop({ type: String, required: true }) _id: string; // `${day}:${hash of the payment ids}`
  @Prop({ required: true }) day: string;
  @Prop({ type: [String], default: [] }) paymentIds: string[];
  @Prop({ default: 0 }) total: number;
  @Prop({ default: '' }) expenseId: string;
  @Prop({ default: 'booking' }) status: string;
}

export type PaymobFeeDayDocument = HydratedDocument<PaymobFeeDay>;
export const PaymobFeeDaySchema = SchemaFactory.createForClass(PaymobFeeDay);
