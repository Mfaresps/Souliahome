import { Schema } from 'mongoose';

// Verification evidence only. Never stored on an ERP sale, receipt, or financial record.
export const PaymentCenterEvidenceSchema = new Schema({
  shop: { type: String, required: true },
  orderId: { type: String, required: true },
  vroboOrderId: { type: String, required: true },
  // Monotonic: confirmed = 1, cancelled = 2. Cancellation cannot be replayed away.
  rank: { type: Number, required: true, enum: [1, 2] },
}, { collection: 'paymentcenter_evidence', timestamps: true });
PaymentCenterEvidenceSchema.index({ shop: 1, orderId: 1 }, { unique: true });
PaymentCenterEvidenceSchema.index({ shop: 1, vroboOrderId: 1 }, { unique: true });

export const PAYMENT_CENTER_EVIDENCE = 'PaymentCenterEvidence';
