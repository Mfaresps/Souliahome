import { mirrorAbandonedFollowUp } from '../../shared/abandoned-followup.constants';
import { CommentReaction } from '../../shared/comment-reactions';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type FollowUpDocument = HydratedDocument<FollowUp>;

@Schema({ _id: true, timestamps: true })
export class FollowUpComment {
  _id?: Types.ObjectId;

  @Prop()
  requestKey?: string;

  @Prop({ required: true })
  authorId: string;

  @Prop({ required: true })
  authorName: string;

  @Prop({ required: true })
  text: string;

  @Prop({ default: false })
  edited: boolean;

  @Prop({ default: 'note' })
  kind: string; // 'note' | 'call' — 'call' entries mark a logged customer call attempt

  @Prop()
  callAttemptNo?: number; // 1-3, set only when kind === 'call'

  @Prop()
  callOutcome?: string; // 'answered' | 'no_answer' — set only when kind === 'call'

  @Prop({ enum: ['phone', 'vrobo'] })
  contactChannel?: string; // channel explicitly recorded with a customer-contact note
}

export const FollowUpCommentSchema = SchemaFactory.createForClass(FollowUpComment);

@Schema({ timestamps: true })
export class FollowUp {
  @Prop({ type: [Object], default: [] })
  commentReactions: CommentReaction[];

  // Human-facing ticket id, unique per follow-up: FU-YYMMDD-{orderRef}, with a
  // -2/-3 suffix when the same order gets more than one follow-up the same day.
  // Mirrors the Complaint.complaintNo scheme (CMP-YYMMDD-REF) so both
  // customer-service records read the same way. Not `required` at the schema
  // level: records created before this field existed are backfilled on boot.
  @Prop({ unique: true, sparse: true, index: true })
  ticketNo: string;

  @Prop({ required: true })
  orderRef: string; // transaction ref pulled from system

  @Prop()
  transactionId: string;

  @Prop()
  shopifyOrderId: string; // set when orderRef was picked from a Shopify order instead of a system sales transaction

  @Prop({ default: '' })
  abandonedCheckoutId: string; // «متابعة سلة متروكة» — the Shopify abandoned checkout this follows (shopify/abandoned/)

  @Prop()
  clientName: string;

  @Prop()
  clientPhone: string;

  @Prop({ required: true })
  responsibleId: string;

  /**
   * The same person, addressed by the identifier that survives a restore.
   * responsibleId is a User._id and breaks on a cross-database restore exactly as
   * ShopifyOrder.assignedTo does — see the note there. Defaults to '', no migration.
   */
  @Prop({ default: '', index: true })
  responsibleUsername: string;

  @Prop({ required: true })
  responsibleName: string;

  @Prop({ default: '' })
  reason: string; // triggers notification when set

  // ── Auto-opened shipping-problem follow-ups ──────────────────────────────
  // Set only on follow-ups the system opened by itself when Bosta reported a
  // delivery problem (FAILED_ATTEMPT / RETURNED / DELIVERY_FAILED). Manual
  // follow-ups leave both fields at their defaults, so `autoSource` doubles as
  // the "was this machine-created?" flag the UI uses to render the auto badge.
  @Prop({ default: '' })
  autoSource: string; // '' | 'shipping-issue' | 'shipping-followup' (customer postponement)

  @Prop({ default: '' })
  autoTrigger: string; // the Bosta status code that opened it, e.g. 'FAILED_ATTEMPT'

  @Prop({ type: Object, default: null })
  carrierUpdate: import('../../bosta/bosta-tracking.util').CarrierTrackingUpdate | null;

  /** Last actionable exception; ordinary movement must not erase this identity. */
  @Prop({ type: Object, default: null })
  lastCarrierAction: import('../../bosta/bosta-tracking.util').CarrierTrackingUpdate | null;

  // How the assignee was picked — mirrors AssigneeResolution.reason from
  // EmployeeShiftService ('shift' | 'on-call-fallback' | 'unassigned'). Shown
  // in the badge tooltip so an on-call fallback is distinguishable from a real
  // shift match without opening the record.
  @Prop({ default: '' })
  assignSource: string;

  @Prop({ default: 'قيد المتابعة' })
  status: string; // قيد المتابعة | تمت المتابعة | بانتظار العميل | يحتاج مراجعة | لم يتم الحل

  @Prop({ default: '' })
  comment: string; // deprecated — legacy single-note field, kept for old records; use `comments` going forward

  @Prop({ type: [FollowUpCommentSchema], default: [] })
  comments: FollowUpComment[]; // full comment thread — one entry per user note, each editable/deletable by its author

  @Prop({ default: '' })
  reasonOther: string; // free-text reason when reason === 'أخرى'

  @Prop({ default: '' })
  resolution: string; // free-text resolution method when status === 'تم حل المشكلة'

  @Prop({ default: '' })
  orderOutcome: string; // confirmed | cancelled; set only after the order operation commits

  @Prop()
  closedAt?: Date;

  @Prop({ type: Date, default: null })
  deferredUntil?: Date | null;

  @Prop({ default: '' })
  deferReason: string; // confirmation_contact | awaiting_deposit | confirm_details | awaiting_customer | customer_postponed | carrier_delay | awaiting_return

  @Prop({ default: '' })
  deferNote: string;

  @Prop({ default: false })
  deferReminderSent: boolean;

  @Prop({ type: [String], default: [] })
  tags: string[];

  @Prop({ default: false })
  notified: boolean; // whether notification was sent for this reason

  @Prop({ default: Date.now })
  escalationBaseline: Date; // resets when status/reason change — start point for 12h/24h/day reminders

  @Prop({ default: 0 })
  escalationLevel: number; // highest reminder threshold already sent (0=none, 1=12h, 2=24h, 3=48h, ...)

  @Prop({ default: false })
  cancelled: boolean; // true once an "Action → إلغاء" decision has been recorded

  @Prop({ default: '' })
  cancelReason: string; // one of FU_CANCEL_REASONS, or free text when 'سبب آخر'

  @Prop()
  cancelledAt?: Date;

  @Prop({ default: '' })
  cancelledById: string;

  @Prop({ default: '' })
  cancelledByName: string;
}

export const FollowUpSchema = SchemaFactory.createForClass(FollowUp);
// Every minute `reconcileCustomerCancellations` runs one updateMany per customer
// cancellation ever recorded, matching siblings by order link — with no index that is one
// full scan of this collection per cancellation, per minute, growing forever. The order
// links are also how the invoice, Shopify quick view and follow-up page find a ticket.
// Indexes only speed reads up — they never change a query's result (Nov 10, 2026).
FollowUpSchema.index({ shopifyOrderId: 1 });
FollowUpSchema.index({ transactionId: 1 });
FollowUpSchema.index({ orderRef: 1 });
FollowUpSchema.index({ reason: 1, status: 1 });
// One follow-up per abandoned checkout (the empty default is outside the index).
FollowUpSchema.index({ abandonedCheckoutId: 1 }, { unique: true, partialFilterExpression: { abandonedCheckoutId: { $type: 'string', $gt: '' } } });

// «متابعة سلة متروكة»: every change to such a follow-up is copied onto its checkout (status, owner,
// open ↔ closed). The doc is re-read, so a hook on an update that returned the OLD doc still mirrors
// the new state. Never throws — see mirrorAbandonedFollowUp.
async function mirrorAfter(model: any, res: any) {
  if (!res?.abandonedCheckoutId || !model) return;
  try { const fresh = await model.collection.findOne({ _id: res._id }); await mirrorAbandonedFollowUp(model.db, fresh); } catch { /* best effort */ }
}
FollowUpSchema.post('findOneAndUpdate', async function (res: any) { await mirrorAfter((this as any).model, res); });
FollowUpSchema.post('save', async function (doc: any) { await mirrorAfter(doc?.constructor, doc); });
