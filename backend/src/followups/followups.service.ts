import { setCommentReaction } from '../shared/comment-reactions';
import { NotificationsService } from '../notifications/notifications.service';
import { CarrierTrackingUpdate, carrierUpdateText } from '../bosta/bosta-tracking.util';
import { Optional as PushOptional, Inject as PushInject } from '@nestjs/common';
import { Injectable, Logger, OnModuleInit, ForbiddenException, BadRequestException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import { Model, Types } from 'mongoose';
import { FollowUp, FollowUpDocument } from './schemas/followup.schema';
import { CreateFollowUpDto, UpdateFollowUpDto, DeferFollowUpDto } from './dto/followup.dto';
import { MentionsService } from '../mentions/mentions.service';
import { PresenceGateway } from '../auth/presence.gateway';
import { EmployeeShiftService } from '../employee-performance/employee-shift.service';
import { CUSTOMER_CANCELLATION_QUERY } from '../employee-performance/customer-cancellation';
import {
  ABANDONED_FU_DEFAULT, ABANDONED_FU_REASON, ABANDONED_FU_SETTLED, ABANDONED_FU_SOURCE, abandonedFuStatus, abandonedFuStatusByCode,
} from '../shared/abandoned-followup.constants';

/**
 * A follow-up in any of these needs no further action.
 *
 * ⚠ This list is mirrored on the frontend as `FU_SETTLED_STATUSES`. They used to
 * disagree — the server knew only the first two — so a ticket closed as
 * «تمت عملية التأكيد» or «العميل ألغى الطلب» sank out of the way in the UI while
 * the server still counted it open and kept sending escalation reminders on it
 * for a week. Change one, change the other.
 */
export const DONE_STATUSES = [
  'تم حل المشكلة',     // default set — resolved
  'تمت المتابعة',      // legacy resolved
  'تمت عملية التأكيد', // confirmation set — order confirmed
  'العميل ألغى الطلب', // confirmation set — nothing left to chase
  // «متابعة سلة متروكة» — its own settled statuses (shared/abandoned-followup.constants.ts).
  ...ABANDONED_FU_SETTLED,
];

/**
 * The deposit wording a confirmation trail carries in `resolution` (stored). `refreshDepositOutcome`
 * moves a trail between these as the deposit changes. «عربون» is the one word for a deposit (owner,
 * Nov 29, 2026): trails written before carry the «ديبوزت» spellings in LEGACY_DEPOSIT_OUTCOME and are
 * renamed once at startup (`renameLegacyDepositOutcomes`). ⚠ Never change a value without adding the
 * old one there, or existing trails stop being recognised.
 */
export const DEPOSIT_OUTCOME = {
  pending: 'تم تسجيل عربون بانتظار المراجعة',
  approved: 'تم تسجيل عربون معتمد',
  withoutDeposit: 'الشحن بدون عربون',
  none: 'لا يوجد عربون مسجّل',
} as const;
export const LEGACY_DEPOSIT_OUTCOME: Record<string, string> = {
  'تم تسجيل ديبوزت بانتظار المراجعة': DEPOSIT_OUTCOME.pending,
  'تم تسجيل ديبوزت معتمد': DEPOSIT_OUTCOME.approved,
  'تم دفع الديبوزت': 'تم دفع العربون',
  'سيتم الشحن بدون ديبوزت': 'سيتم الشحن بدون عربون',
};

/** What the order's deposit says now: an approved or pending receipt, ship without deposit, or nothing. */
export function depositOutcomeOf(order: any): string {
  const active = (order?.depositReceipts || []).filter((r: any) => ['معلق', 'معتمد'].includes(r.status) && Number(r.amount) > 0);
  if (active.some((r: any) => r.status === 'معتمد')) return DEPOSIT_OUTCOME.approved;
  if (active.length) return DEPOSIT_OUTCOME.pending;
  return order?.shipWithoutDeposit === true ? DEPOSIT_OUTCOME.withoutDeposit : DEPOSIT_OUTCOME.none;
}

/** The update line under the old entry, in formal Arabic: what happened to the receipt, then what holds now. */
export function depositChangeText(desired: string, receipts: any[] = []): string {
  if (desired === DEPOSIT_OUTCOME.approved) return 'اعتُمد العربون';
  if (desired === DEPOSIT_OUTCOME.pending) return 'سُجّل عربون بانتظار المراجعة';
  const when = (r: any) => Date.parse(r.withdrawnAt || r.refundedAt || r.reviewedAt || '') || 0;
  const last = (receipts || []).filter((r: any) => ['مسحوب', 'مرفوض', 'مُسترد'].includes(r.status))
    .sort((a: any, b: any) => when(b) - when(a))[0];
  const why = last?.status === 'مسحوب' ? 'سُحب إيصال العربون'
    : last?.status === 'مرفوض' ? 'رُفض إيصال العربون'
      : last?.status === 'مُسترد' ? 'رُدّ العربون إلى العميل' : '';
  if (desired === DEPOSIT_OUTCOME.withoutDeposit) return why ? `${why}، ويُشحن الطلب بدون عربون` : 'يُشحن الطلب بدون عربون';
  return why ? `${why}، ولا يوجد عربون مسجّل على الطلب حاليًا` : 'لا يوجد عربون مسجّل على الطلب حاليًا';
}

/**
 * Reason + status stamped on follow-ups the system opens by itself when a
 * shipment hits a delivery problem. The VALUES are Arabic because that is what
 * every other follow-up stores — the frontend maps them to English at render
 * time (`_FU_REASON_EN` / `_FU_STATUS_EN`), never in the database.
 */
export const SHIPPING_ISSUE_REASON = 'مشكلة في الاستلام';
const SHIPPING_ISSUE_STATUS = 'في انتظار المتابعة';

/**
 * Bosta status codes that count as a delivery problem worth a follow-up.
 *
 * `DELIVERY_FAILED` used to sit here and was removed: nothing in Bosta's numeric
 * state table or its text-status map ever resolves to that string, so the check
 * could never be true. It read as a covered case while covering nothing.
 */
const SHIPPING_ISSUE_STATUSES = ['FAILED_ATTEMPT', 'RETURNED'];

/** Arabic label per trigger, used in the auto-generated opening comment. */
const TRIGGER_LABELS: Record<string, string> = {
  CUSTOMER_POSTPONED: 'العميل أجّل الاستلام',
  FAILED_ATTEMPT: 'محاولة تسليم فاشلة',
  RETURNED: 'مرتجع',
};

// Escalation thresholds in hours: 12h, then 24h, 48h, 72h, ... (one per day after the first day)
const ESCALATION_HOURS = [12, 24, 48, 72, 96, 120, 144, 168];

@Injectable()
export class FollowUpsService implements OnModuleInit {
  @PushOptional() @PushInject(NotificationsService) private readonly notifications?: NotificationsService;

  async reactToComment(id: string, commentId: string, userId: string, userName: string, reaction: unknown) {
    const result = await setCommentReaction(this.model, id, commentId, true, userId, userName, reaction, async event => {
      const recipientId = await this.notifications?.notifyCommentReaction('followup', event);
      if (recipientId) try { this.presence?.emitToUser(recipientId, 'notification:new', { source: 'reaction' }); } catch { /* best effort */ }
    });
    try { this.presence?.emitEvent('comment:reaction', { kind: 'followup', id, ...result }); } catch { /* best effort */ }
    return result;
  }

  private readonly logger = new Logger(FollowUpsService.name);

  constructor(
    @InjectModel(FollowUp.name) private model: Model<FollowUpDocument>,
    private readonly mentionsService: MentionsService,
    private readonly presence: PresenceGateway,
    private readonly shiftService: EmployeeShiftService,
  ) {}

  /** True when a Bosta status code is one this module opens a follow-up for. */
  static isShippingIssueStatus(status: string): boolean {
    return SHIPPING_ISSUE_STATUSES.includes(String(status || ''));
  }

  /**
   * Picks who handles a live delivery problem, preferring somebody who is
   * actually at a screen right now.
   *
   * The tiers, in order:
   *   1. on shift AND online       — the ideal: on duty and reachable
   *   2. scheduled AND online      — off their window but working; better than
   *                                  a ticket sitting on an empty chair
   *   3. on shift (offline)        — on duty, will see it when they log in
   *   4. the on-call employee      — the standing fallback
   *   5. nobody                    — returns null, and the CALLER still opens
   *                                  the ticket unassigned. A problem with no
   *                                  free employee is exactly the one that must
   *                                  not vanish.
   *
   * Within tiers 1 and 2 the person holding the fewest open follow-ups wins, so
   * a busy night does not pile everything on one employee.
   */
  private async pickAvailableAssignee(): Promise<{ userId: string; username: string; name: string; reason: string } | null> {
    try {
      const candidates = await this.shiftService.listShiftCandidates(new Date().toISOString());
      const onlineIds = new Set(this.presence.getOnlineUserIds().map(String));

      const onlineFrom = (list: Array<{ userId: string; username: string; name: string }>) =>
        list.filter((c) => onlineIds.has(String(c.userId)));

      const leastBusy = async (
        list: Array<{ userId: string; username: string; name: string }>,
        reason: string,
      ) => {
        if (!list.length) return null;
        const counts = await Promise.all(
          list.map((c) =>
            this.model
              .countDocuments({
                responsibleId: c.userId,
                cancelled: { $ne: true },
                status: { $nin: DONE_STATUSES },
              })
              .exec()
              .catch(() => 0),
          ),
        );
        let best = 0;
        for (let i = 1; i < list.length; i++) if (counts[i] < counts[best]) best = i;
        return { userId: list[best].userId, username: list[best].username || '', name: list[best].name, reason };
      };

      return (
        (await leastBusy(onlineFrom(candidates.onShift), 'shift-online')) ||
        (await leastBusy(onlineFrom(candidates.scheduled), 'available-online')) ||
        (candidates.onShift.length
          ? { userId: candidates.onShift[0].userId, username: candidates.onShift[0].username || '', name: candidates.onShift[0].name, reason: 'shift' }
          : null) ||
        (candidates.onCall
          ? { userId: candidates.onCall.userId, username: candidates.onCall.username || '', name: candidates.onCall.name, reason: 'on-call-fallback' }
          : null)
      );
    } catch (err: any) {
      this.logger.warn(`Assignee lookup failed: ${err.message}`);
      return null;
    }
  }

  /**
   * Opens — or reopens — the "مشكلة في الاستلام" follow-up for an order the
   * courier reported a delivery problem on, assigns it to an available employee
   * and pings them.
   *
   * ⚠ ONE TICKET PER ORDER, for the whole life of the order. A closed ticket is
   * reopened rather than replaced. The old rule reused a ticket only while it
   * was still open, which produced the duplicate the shop actually saw: the
   * ordinary sequence is FAILED_ATTEMPT → employee calls and closes → the
   * courier tries again and fails → RETURNED, and that second event landed on
   * whoever happened to be on shift *then*, as a fresh ticket with no trace of
   * the call that already happened. Same order, two tickets, two employees,
   * neither aware of the other.
   *
   * Never throws. Delivery-status ingestion must not fail because follow-up
   * assignment did, so every failure path is logged and swallowed; callers get
   * `null` back rather than an exception.
   */
  async openShippingIssueFollowUp(tx: {
    _id: unknown;
    ref?: string;
    client?: string;
    phone?: string;
    shopifyOrderId?: string;
  }, trigger: string, carrierUpdate?: CarrierTrackingUpdate): Promise<FollowUpDocument | null> {
    try {
      const transactionId = String(tx._id || '');
      if (!transactionId) return null;
      const triggerLabelForThread = carrierUpdate ? carrierUpdateText(carrierUpdate) : TRIGGER_LABELS[trigger] || trigger;
      const requestKey = carrierUpdate ? `bosta:${carrierUpdate.key}` : undefined;
      const postponed = trigger === 'CUSTOMER_POSTPONED';
      const autoSource = postponed ? 'shipping-followup' : 'shipping-issue';
      const reason = postponed ? 'أجل الاستلام' : SHIPPING_ISSUE_REASON;
      const scheduled = carrierUpdate?.scheduledAt;
      // A date-only promise has no agreed hour: retain it in the note, don't guess one.
      const deferredUntil = postponed && scheduled?.includes('T') && Date.parse(scheduled) > Date.now()
        ? new Date(scheduled) : null;

      // Any auto-ticket for this order — open, closed or cancelled. Newest first
      // so a legacy order carrying duplicates from before this rule converges on
      // one thread instead of resurrecting the oldest.
      const existing = await this.model
        .findOne({ transactionId, autoSource: { $in: ['shipping-issue', 'shipping-followup'] } })
        .sort({ createdAt: -1 })
        .exec();

      if (existing) {
        if (requestKey && existing.autoTrigger === trigger
          && existing.comments?.some(comment => comment.requestKey === requestKey)) return existing;
        const wasSettled = existing.cancelled || DONE_STATUSES.includes(existing.status);
        const lastAction = existing.lastCarrierAction || existing.carrierUpdate;
        const sameAttempt = carrierUpdate && lastAction
          && existing.autoTrigger === trigger
          && lastAction.reasonCode === carrierUpdate.reasonCode
          && lastAction.reasonAr === carrierUpdate.reasonAr
          && lastAction.reason === carrierUpdate.reason
          && lastAction.exceptionAt === carrierUpdate.exceptionAt
          && lastAction.attempts === carrierUpdate.attempts
          && lastAction.scheduledAt === carrierUpdate.scheduledAt;
        if (wasSettled && sameAttempt) {
          await this.recordCarrierUpdate(transactionId, carrierUpdate);
          return existing;
        }

        if (wasSettled) {
          // Reopened: a new failure on an order somebody already signed off is a
          // new piece of work, and it goes to whoever is free NOW — the person
          // who closed it may be off shift.
          const next = await this.pickAvailableAssignee();
          existing.status = SHIPPING_ISSUE_STATUS;
          existing.cancelled = false;
          existing.cancelReason = '';
          existing.escalationBaseline = new Date();
          existing.escalationLevel = 0;
          if (next?.userId) {
            existing.responsibleId = next.userId;
            existing.responsibleUsername = next.username || '';
            existing.responsibleName = next.name;
            existing.assignSource = next.reason;
          }
          (existing.comments as any[]).push({
            requestKey,
            authorId: 'system',
            authorName: 'النظام',
            text: `أُعيد فتح المتابعة — تحديث جديد على نفس الطلب: ${triggerLabelForThread}`,
            edited: false,
            kind: 'note',
          });
        } else if (existing.autoTrigger !== trigger || carrierUpdate) {
          // Still open, new trigger (FAILED_ATTEMPT → RETURNED): record the
          // escalation on the thread rather than opening a second ticket.
          (existing.comments as any[]).push({
            requestKey,
            authorId: 'system',
            authorName: 'النظام',
            text: `تحديث حالة الشحنة: ${triggerLabelForThread}`,
            edited: false,
            kind: 'note',
          });
        } else {
          return existing; // nothing new to say
        }

        existing.autoTrigger = trigger;
        existing.autoSource = autoSource;
        existing.reason = reason;
        if (carrierUpdate) { existing.carrierUpdate = carrierUpdate; existing.lastCarrierAction = carrierUpdate; }
        if (!sameAttempt || wasSettled) {
          existing.deferredUntil = deferredUntil;
          existing.deferReason = postponed ? 'customer_postponed' : '';
          existing.deferReminderSent = false;
        }
        if (wasSettled) { existing.resolution = ''; existing.closedAt = undefined; }
        await existing.save();
        this.presence.emitEvent('followup:changed', { action: 'update', id: String(existing._id) });
        if ((wasSettled || (carrierUpdate && !sameAttempt)) && existing.responsibleId) {
          await this.notifyAssignee(
            String(existing.responsibleId),
            existing.responsibleName || '',
            String(existing._id),
            existing.orderRef || '',
            triggerLabelForThread,
            wasSettled,
            postponed,
          );
        }
        return existing;
      }

      // ⚠ An unassignable problem still gets a ticket. The old code returned
      // null here, so a failure reported at 2am with nobody on shift produced no
      // record at all — the order fell out of the process entirely and the only
      // trace was a warning in the log.
      const assignee = await this.pickAvailableAssignee();
      if (!assignee?.userId) {
        this.logger.warn(
          `No employee on shift, online or on-call — shipping issue on tx=${transactionId} (${trigger}) opened UNASSIGNED`,
        );
      }

      const orderRef = String(tx.ref || transactionId);
      const ticketNo = await this.generateTicketNo(orderRef);
      const triggerLabel = triggerLabelForThread;

      const doc = await this.model.create({
        ticketNo,
        orderRef,
        transactionId,
        shopifyOrderId: tx.shopifyOrderId || '',
        clientName: tx.client || '',
        clientPhone: tx.phone || '',
        responsibleId: assignee?.userId || '',
        responsibleUsername: assignee?.username || '',
        responsibleName: assignee?.name || '',
        reason,
        status: SHIPPING_ISSUE_STATUS,
        autoSource,
        autoTrigger: trigger,
        deferredUntil,
        deferReason: postponed ? 'customer_postponed' : '',
        ...(carrierUpdate ? { carrierUpdate, lastCarrierAction: carrierUpdate } : {}),
        assignSource: assignee?.reason || 'unassigned',
        notified: true,
        comments: [
          {
            requestKey,
            authorId: 'system',
            authorName: 'النظام',
            text: assignee?.userId
              ? `تم فتح المتابعة تلقائياً — أبلغت شركة الشحن عن: ${triggerLabel}`
              : `تم فتح المتابعة تلقائياً — أبلغت شركة الشحن عن: ${triggerLabel}. لا يوجد موظف متاح الآن، التذكرة بانتظار الإسناد.`,
            edited: false,
            kind: 'note',
          },
        ],
      });

      if (assignee?.userId) {
        await this.notifyAssignee(assignee.userId, assignee.name, String(doc._id), orderRef, triggerLabel, false, postponed);
      }

      // Broadcast so every open client (dashboard shipping-issues card included)
      // picks the new ticket up without a manual refresh.
      this.presence.emitEvent('followup:changed', { action: 'create', id: String(doc._id) });
      this.presence.emitEvent('tx:updated', { _id: transactionId });

      this.logger.log(
        `Auto follow-up ${ticketNo} opened for tx=${transactionId} (${trigger}) → ${assignee?.name || 'UNASSIGNED'} [${assignee?.reason || 'unassigned'}]`,
      );
      return doc;
    } catch (err: any) {
      this.logger.error(`openShippingIssueFollowUp failed (${trigger}): ${err.message}`);
      return null;
    }
  }

  /** Every meaningful carrier update stays on the same ticket, including recovery. */
  async recordCarrierUpdate(transactionId: string, event: CarrierTrackingUpdate, historical = false): Promise<void> {
    try {
      const requestKey = `bosta:${event.key}`;
      const result = await this.model.updateMany({ transactionId: String(transactionId),
        autoSource: { $in: ['shipping-issue', 'shipping-followup'] }, 'comments.requestKey': { $ne: requestKey },
      }, {
        ...(!historical ? { $set: { carrierUpdate: event } } : {}),
        $push: { comments: { requestKey, authorId: 'system', authorName: 'بوسطة',
          text: carrierUpdateText(event), edited: false, kind: 'note', createdAt: new Date(), updatedAt: new Date() } },
      }).exec();
      if (result.modifiedCount) this.presence.emitEvent('followup:changed', { action: 'update', transactionId });
    } catch (err: any) {
      this.logger.error(`Carrier follow-up update failed for tx=${transactionId}: ${err.message}`);
    }
  }

  /**
   * Mention + socket ping for a shipping-issue assignment. Extracted because the
   * open and reopen paths both need it and were drifting apart.
   * Never throws — a notification failure must not undo a ticket that was saved.
   */
  private async notifyAssignee(
    userId: string,
    name: string,
    followUpId: string,
    orderRef: string,
    triggerLabel: string,
    reopened: boolean,
    postponed = false,
  ): Promise<void> {
    const notifyText = postponed ? `متابعة تأجيل استلام الطلب #${orderRef} (${triggerLabel})` : reopened
      ? `مشكلة جديدة على طلب #${orderRef} (${triggerLabel}) — أُعيد فتح المتابعة`
      : `مشكلة في الاستلام — طلب #${orderRef} (${triggerLabel})`;
    try {
      const created = await this.mentionsService.create({
        targetUserId: userId,
        targetName: name,
        fromUserId: 'system',
        fromName: 'متابعة تلقائية',
        txId: followUpId,
        txRef: orderRef,
        commentId: 0,
        commentText: notifyText,
      });
      this.presence.emitToUser(userId, 'mention:new', {
        id: String(created._id),
        _id: String(created._id),
        targetUserId: userId,
        targetName: name,
        fromUserId: 'system',
        fromName: 'متابعة تلقائية',
        txId: followUpId,
        txRef: orderRef,
        commentId: 0,
        commentText: notifyText,
        read: false,
        ts: new Date().toISOString(),
      });
      this.presence.emitToUser(userId, 'followup:notify', {
        id: followUpId,
        orderRef,
        reason: postponed ? 'أجل الاستلام' : SHIPPING_ISSUE_REASON,
        fromName: 'متابعة تلقائية',
        auto: true,
      });
    } catch (err: any) {
      this.logger.warn(`Failed to notify ${userId} of shipping follow-up ${followUpId}: ${err.message}`);
    }
  }

  /**
   * Closes the auto-opened shipping-issue ticket for an order whose failed
   * delivery has been resolved. Called from TransactionsService once the closing
   * decision is recorded, so the ticket and the order can never disagree about
   * whether the problem is over.
   *
   * Never throws: the money and the stock have already moved by the time this
   * runs, and a ticket-bookkeeping failure must not fail that.
   */
  async closeShippingIssueFollowUp(transactionId: string, outcomeLabel: string, by: string): Promise<void> {
    try {
      const at = new Date();
      // Close every open auto-ticket, including legacy duplicates. Repeated
      // courier updates must neither append duplicate notes nor reopen work.
      const result = await this.model.updateMany({
        transactionId: String(transactionId), autoSource: { $in: ['shipping-issue', 'shipping-followup'] },
        cancelled: { $ne: true }, status: { $nin: DONE_STATUSES },
      }, {
        $set: { status: 'تم حل المشكلة', resolution: outcomeLabel, closedAt: at,
          escalationBaseline: at, escalationLevel: 0 },
        $push: { comments: { authorId: 'system', authorName: 'النظام',
          text: `أُغلقت المشكلة: ${outcomeLabel}${by ? ` — بواسطة ${by}` : ''}`,
          edited: false, kind: 'note', createdAt: at, updatedAt: at } },
      }).exec();
      if (result.modifiedCount) this.presence.emitEvent('followup:changed', { action: 'update', transactionId: String(transactionId) });
    } catch (err: any) {
      this.logger.error(`closeShippingIssueFollowUp failed for tx=${transactionId}: ${err.message}`);
    }
  }

  findAll() {
    return this.model.find().sort({ createdAt: -1 }).lean();
  }

  /** The Orders invoice drawer needs only the tickets linked to its order. */
  async findForShopifyOrder(shopifyOrderId: string, ref: string) {
    const normalizedRef = (value: unknown) => String(value ?? '').trim().replace(/^#+/, '').toLowerCase();
    const id = String(shopifyOrderId || '').trim();
    const reference = normalizedRef(ref);
    if (!id && !reference) return [];
    const matches: Record<string, unknown>[] = [];
    if (id) matches.push({ shopifyOrderId: id });
    if (reference) {
      // Preserve legacy references with leading hashes, whitespace and letter case,
      // without fetching every ticket and its entire conversation into Node.
      const escaped = reference.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      matches.push({ orderRef: new RegExp(`^\\s*#*${escaped}\\s*$`, 'i') });
    }
    return this.model.find({ $or: matches }).sort({ createdAt: -1 }).lean();
  }

  /** Dashboard badges, notifications, and timed reminders only. The Follow-ups
   * page keeps using findAll so comments and action history remain available. */
  findDashboardSummary() {
    return this.model.find().select([
      '_id', 'ticketNo', 'orderRef', 'transactionId', 'shopifyOrderId',
      'clientName', 'responsibleId', 'responsibleName', 'reason', 'status',
      'autoSource', 'assignSource', 'orderOutcome', 'cancelled', 'createdAt',
      'deferredUntil', 'deferReason',
    ].join(' ')).sort({ createdAt: -1 }).lean().exec();
  }

  findById(id: string) {
    return this.model.findById(id).lean();
  }

  /**
   * Builds the human-facing ticket id: FU-YYMMDD-{orderRef}, adding a -2/-3
   * suffix when the same order already has a follow-up opened the same day.
   * Deliberately mirrors ComplaintsService.generateComplaintNo so a follow-up
   * ticket and a complaint number read identically apart from the prefix.
   */
  private async generateTicketNo(orderRef?: string, when: Date = new Date()): Promise<string> {
    const yy = String(when.getFullYear()).slice(-2);
    const mm = String(when.getMonth() + 1).padStart(2, '0');
    const dd = String(when.getDate()).padStart(2, '0');
    const ref = (orderRef || '').replace(/^#+/, '').trim();
    const datePart = `${yy}${mm}${dd}`;

    if (ref) {
      // Escape the ref before interpolating it into a regex — order refs can
      // carry dashes and other literal characters (e.g. "2254-RET").
      const safeRef = ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const base = `FU-${datePart}-${ref}`;
      const existing = await this.model
        .find({ ticketNo: { $regex: `^FU-${datePart}-${safeRef}(-\\d+)?$` } })
        .select('ticketNo')
        .lean()
        .exec();
      if (!existing.length) return base;
      let maxSuffix = 1;
      for (const e of existing) {
        const m = (e as any).ticketNo?.match(/-(\d+)$/);
        const n = m && (e as any).ticketNo !== base ? parseInt(m[1], 10) : 1;
        if (n > maxSuffix) maxSuffix = n;
      }
      return `${base}-${maxSuffix + 1}`;
    }

    // No linked order — fall back to a daily sequence so the id stays unique.
    const sameDay = await this.model
      .find({ ticketNo: { $regex: `^FU-${datePart}-N\\d+$` } })
      .select('ticketNo')
      .lean()
      .exec();
    let seq = 1;
    for (const e of sameDay) {
      const m = (e as any).ticketNo?.match(/-N(\d+)$/);
      const n = m ? parseInt(m[1], 10) : 0;
      if (n >= seq) seq = n + 1;
    }
    return `FU-${datePart}-N${String(seq).padStart(3, '0')}`;
  }

  async create(dto: CreateFollowUpDto, actorUserId = '') {
    const ticketNo = await this.generateTicketNo(dto.orderRef);
    const doc = await this.model.create({ ...dto, ticketNo });
    if (doc.status === 'العميل ألغى الطلب' && doc.reason === 'عملية تأكيد الطلب') {
      try { await this.closeCustomerCancellationSiblings(doc); }
      catch (err: any) { this.logger.error(`Customer cancellation follow-up closure failed: ${err.message}`); }
    }
    await this.notifications?.enqueue('followup', 'followup:' + doc._id, doc.orderRef, 'followup:' + doc._id, undefined, undefined, { actorUserId });
    return doc;
  }

  /**
   * Backfills ticketNo on records created before the field existed. Runs once
   * on boot; each ticket is derived from that record's own createdAt so the
   * date embedded in the id stays truthful rather than reflecting migration
   * day. Sequential (not Promise.all) because generateTicketNo reads back the
   * rows it just wrote to resolve same-day suffixes.
   */
  async onModuleInit(): Promise<void> {
    try {
      const missing = await this.model
        .find({ $or: [{ ticketNo: { $exists: false } }, { ticketNo: '' }, { ticketNo: null }] })
        .select('_id orderRef createdAt')
        .sort({ createdAt: 1 })
        .lean()
        .exec();
      for (const f of missing as any[]) {
        const when = f.createdAt ? new Date(f.createdAt) : new Date();
        const ticketNo = await this.generateTicketNo(f.orderRef, when);
        await this.model.updateOne({ _id: f._id }, { ticketNo }).exec();
      }
      if (missing.length) this.logger.log(`Backfilled ticketNo on ${missing.length} follow-up(s)`);
    } catch (err: any) {
      this.logger.error(`ticketNo backfill failed: ${err.message}`);
    }
    await this.reconcileCancelledOrders();
    await this.reconcileDepositConfirmations();
    await this.renameLegacyDepositOutcomes();
    await this.reconcileDepositOutcomes();
    await this.reconcileCustomerCancellations();
  }

  /** A submitted deposit confirms the customer, independently of financial approval. */
  async closeConfirmationForDeposit(order: any, by = ''): Promise<void> {
    if (!order || order.cancelled || order.status === 'rejected') return;
    const receipts = (order.depositReceipts || []).filter((r: any) =>
      ['معلق', 'معتمد'].includes(r.status) && Number(r.amount) > 0);
    if (!receipts.length) return;
    await this.closeForOrder({ shopifyOrderIds: [String(order._id), order.shopifyId], orderRef: order.ref },
      'confirmed', receipts.some((r: any) => r.status === 'معتمد')
        ? DEPOSIT_OUTCOME.approved : DEPOSIT_OUTCOME.pending, by, true);
    // A trail closed earlier by a deposit now approved must not keep saying «awaiting review».
    await this.refreshDepositOutcome(order, by);
  }

  /**
   * Keeps a confirmation trail's deposit wording true after the deposit changes (Nov 29, 2026).
   * A trail closed by «تم تسجيل عربون بانتظار المراجعة» used to keep saying so after the receipt
   * was withdrawn, rejected or refunded and the order was switched to ship without a deposit (#3307).
   * Only a trail whose resolution is one of the deposit wordings below is touched; the earlier
   * system entry stays as history and an update line is added under it. Never throws.
   */
  async refreshDepositOutcome(order: any, by = ''): Promise<void> {
    if (!order || order.cancelled || order.status === 'rejected') return;
    const receipts: any[] = order.depositReceipts || [];
    const desired = depositOutcomeOf(order);
    const managed = Object.values(DEPOSIT_OUTCOME);
    const shopifyIds = [String(order._id || ''), String(order.shopifyId || '')].filter(Boolean);
    const ref = String(order.ref || '').replace(/^#/, '').trim();
    const links: Record<string, unknown>[] = [];
    if (shopifyIds.length) links.push({ shopifyOrderId: { $in: shopifyIds } });
    if (ref) links.push({ orderRef: { $in: [ref, '#' + ref] }, shopifyOrderId: { $in: ['', null] } });
    if (!links.length) return;
    const text = 'تحديث العربون: ' + depositChangeText(desired, receipts) + (by ? ` — بواسطة ${by}` : '');
    const at = new Date();
    try {
      const result = await this.model.updateMany({
        $or: links, orderOutcome: 'confirmed', cancelled: { $ne: true },
        resolution: { $in: managed.filter(v => v !== desired) },
      }, {
        $set: { resolution: desired },
        $push: { comments: { authorId: 'system', authorName: 'النظام', text, kind: 'decision', edited: false,
          createdAt: at, updatedAt: at } },
      }).exec();
      if (result.modifiedCount) this.presence.emitEvent('followup:changed', { action: 'update' });
    } catch (err: any) {
      this.logger.error(`Deposit outcome refresh failed for ${ref || shopifyIds[0]}: ${err.message}`);
    }
    // Shipping without a deposit IS a confirmation (owner's rule): close a trail still open.
    if (desired === DEPOSIT_OUTCOME.withoutDeposit) {
      await this.closeForOrder({ shopifyOrderIds: shopifyIds, orderRef: order.ref }, 'confirmed', desired, by, true);
    }
  }

  /** «ديبوزت» → «عربون» in the stored resolution of older trails (idempotent; history lines stay as written). */
  async renameLegacyDepositOutcomes(): Promise<void> {
    try {
      for (const [legacy, current] of Object.entries(LEGACY_DEPOSIT_OUTCOME)) {
        await this.model.updateMany({ resolution: legacy }, { $set: { resolution: current } }).exec();
      }
    } catch (err: any) {
      this.logger.error(`Deposit wording rename failed: ${err.message}`);
    }
  }

  /** Repairs trails whose deposit wording went stale before refreshDepositOutcome existed. */
  async reconcileDepositOutcomes(): Promise<void> {
    try {
      const stale = await this.model.find({ orderOutcome: 'confirmed', cancelled: { $ne: true },
        resolution: { $in: Object.values(DEPOSIT_OUTCOME) } }).select('orderRef shopifyOrderId resolution').lean().exec();
      if (!stale.length) return;
      for (let offset = 0; offset < stale.length; offset += 200) {
        const batch = stale.slice(offset, offset + 200);
        const ids = [...new Set(batch.map(f => String(f.shopifyOrderId || '')).filter(Boolean))];
        const refs = [...new Set(batch.map(f => String(f.orderRef || '').replace(/^#/, '').trim()).filter(Boolean))];
        const orders = await this.model.db.collection('shopifyorders').find({
          cancelled: { $ne: true }, status: { $ne: 'rejected' },
          $or: [{ _id: { $in: ids.filter(id => Types.ObjectId.isValid(id)).map(id => new Types.ObjectId(id)) } },
            { shopifyId: { $in: ids } }, { ref: { $in: refs.flatMap(r => [r, '#' + r]) } }],
        }, { projection: { _id: 1, ref: 1, shopifyId: 1, status: 1, cancelled: 1, shipWithoutDeposit: 1,
          'depositReceipts.status': 1, 'depositReceipts.amount': 1, 'depositReceipts.withdrawnAt': 1,
          'depositReceipts.reviewedAt': 1, 'depositReceipts.refundedAt': 1 } }).toArray();
        for (const order of orders) {
          // Only when the trail disagrees with the order (the update filter re-checks it).
          const resolutions = batch.filter(f => String(f.shopifyOrderId || '') === String(order._id)
            || String(f.shopifyOrderId || '') === String(order.shopifyId || '')
            || String(f.orderRef || '').replace(/^#/, '') === String(order.ref || '').replace(/^#/, '')).map(f => f.resolution);
          if (resolutions.some(r => r !== depositOutcomeOf(order))) await this.refreshDepositOutcome(order);
        }
      }
    } catch (err: any) {
      this.logger.error(`Deposit outcome reconciliation failed: ${err.message}`);
    }
  }

  /** Repairs existing trails and retries closure if a receipt event could not be saved. */
  @Cron('15 * * * * *')
  async reconcileDepositConfirmations(): Promise<void> {
    try {
      const open = await this.model.find({ reason: 'عملية تأكيد الطلب', cancelled: { $ne: true },
        autoSource: { $ne: 'shipping-issue' }, status: { $nin: DONE_STATUSES },
        orderOutcome: { $in: ['', null] } }).select('orderRef shopifyOrderId').lean().exec();
      if (!open.length) return;
      // Batch the lookup rather than scanning all historical orders every minute.
      for (let offset = 0; offset < open.length; offset += 200) {
        const batch = open.slice(offset, offset + 200);
        const ids = [...new Set(batch.map(f => String(f.shopifyOrderId || '')).filter(Boolean))];
        const refs = [...new Set(batch.map(f => String(f.orderRef || '').replace(/^#/, '').trim()).filter(Boolean))];
        const orders = await this.model.db.collection('shopifyorders').find({
          cancelled: { $ne: true }, status: { $ne: 'rejected' },
          depositReceipts: { $elemMatch: { status: { $in: ['معلق', 'معتمد'] }, amount: { $gt: 0 } } },
          $or: [{ _id: { $in: ids.filter(id => Types.ObjectId.isValid(id)).map(id => new Types.ObjectId(id)) } },
            { shopifyId: { $in: ids } }, { ref: { $in: refs.flatMap(ref => [ref, '#' + ref]) } }],
        }, { projection: { _id: 1, ref: 1, shopifyId: 1, status: 1, cancelled: 1, depositReceipts: 1 } }).toArray();
        for (const order of orders) await this.closeConfirmationForDeposit(order);
      }
    } catch (err: any) {
      this.logger.error(`Deposit confirmation reconciliation failed: ${err.message}`);
    }
  }

  /** Repair trails left open by cancellations recorded before outcome syncing existed. */
  async reconcileCancelledOrders(): Promise<void> {
    try {
      const open = await this.model.find({ cancelled: { $ne: true }, status: { $nin: DONE_STATUSES },
        orderOutcome: { $in: ['', null] } }).select('orderRef').lean().exec();
      const refs = [...new Set(open.map(f => String(f.orderRef || '').replace(/^#/, '').trim()).filter(Boolean))];
      if (!refs.length) return;
      for (const collection of ['shopifyorders', 'transactions']) {
        const orders = await this.model.db.collection(collection).find({ cancelled: true,
          ref: { $in: refs.flatMap(ref => [ref, '#' + ref]) },
          ...(collection === 'transactions' ? { type: 'مبيعات' } : {}),
        }, { projection: { _id: 1, ref: 1, shopifyId: 1, shopifyOrderId: 1, cancelReason: 1, cancelledBy: 1, cancelledAt: 1 } }).toArray();
        for (const order of orders) await this.closeForOrder({
          ...(collection === 'transactions' ? { transactionId: String(order._id) } : {}),
          shopifyOrderIds: collection === 'shopifyorders' ? [String(order._id), order.shopifyId] : [order.shopifyOrderId],
          orderRef: order.ref, cancelledAt: order.cancelledAt,
        }, 'cancelled', order.cancelReason || '', order.cancelledBy || '');
      }
    } catch (err: any) {
      this.logger.error(`Cancelled order follow-up reconciliation failed: ${err.message}`);
    }
  }

  async defer(id: string, dto: DeferFollowUpDto, userId: string, role: string, name: string) {
    const until = new Date(dto.until), now = new Date();
    const labels: Record<string, string> = { confirmation_contact: 'إعادة التواصل لتأكيد الطلب', awaiting_deposit: 'متابعة سداد العربون', confirm_details: 'تأكيد بيانات الطلب مع العميل', awaiting_customer: 'بانتظار رد العميل', customer_postponed: 'تأجيل بناءً على طلب العميل', carrier_delay: 'بانتظار شركة الشحن', awaiting_return: 'بانتظار استلام المرتجع' };
    if (!labels[dto.reason] || !Number.isFinite(until.getTime()) || until <= now || until.getTime() > now.getTime() + 30 * 86400000) throw new BadRequestException('اختر موعد متابعة قادم خلال 30 يومًا');
    const doc = await this.model.findOneAndUpdate({ _id: id, cancelled: { $ne: true }, status: { $nin: DONE_STATUSES },
      ...(['confirmation_contact', 'awaiting_deposit', 'confirm_details'].includes(dto.reason) ? { reason: 'عملية تأكيد الطلب', autoSource: { $ne: 'shipping-issue' } } : {}),
      orderOutcome: { $in: ['', null] },
      ...(dto.requestId ? { 'comments.requestKey': { $ne: dto.requestId } } : {}),
      ...(role === 'admin' ? {} : { responsibleId: userId }),
    }, { $set: { deferredUntil: until, deferReason: dto.reason, deferNote: String(dto.note || '').trim(), deferReminderSent: false,
      escalationBaseline: until, escalationLevel: 0 },
      $push: { comments: { authorId: userId, authorName: name, kind: 'note', edited: false,
        ...(dto.requestId ? { requestKey: dto.requestId } : {}),
        ...(dto.channel ? { contactChannel: dto.channel } : {}),
        text: `${labels[dto.reason]} — موعد المتابعة: ${until.toISOString()}${dto.note ? ` — ${dto.note.trim()}` : ''}`, createdAt: now, updatedAt: now } },
    }, { new: true }).lean();
    if (!doc) {
      if (dto.requestId) {
        const saved = await this.model.findOne({ _id: id,
          ...(role === 'admin' ? {} : { responsibleId: userId }),
          comments: { $elemMatch: { requestKey: dto.requestId, authorId: userId } },
        }).lean();
        if (saved) return saved;
      }
      throw new ForbiddenException('يمكنك تأجيل متابعاتك المفتوحة فقط');
    }
    try {
      const recipients = await this.notifications?.notifyFollowUpSchedule({ id, orderRef: doc.orderRef, responsibleId: doc.responsibleId,
        until: until.toISOString(), reason: dto.reason }, false, userId, name);
      for (const recipient of recipients || []) this.presence.emitToUser(recipient, 'followup:notify', { id, orderRef: doc.orderRef, reason: 'تم تحديد موعد المتابعة', fromName: name });
    } catch (err: any) { this.logger.warn(`Follow-up schedule notification failed: ${err.message}`); }
    this.presence.emitEvent('followup:changed', { action: 'update', id });
    return doc;
  }

  /**
   * «تأجيل التواصل» from the Shopify orders page. Writes it into the order's open confirmation
   * follow-up (or opens one, assigned to the employee who deferred it) exactly like «تحديد موعد
   * المتابعة»: deferredUntil + reminder + a normal comment in the thread (reactions, replies).
   * Never throws — the deferral on the order is already saved.
   */
  async recordConfirmationDeferral(order: { _id: unknown; shopifyId?: unknown; ref?: string; client?: string; phone?: string },
    until: Date, reasonCode: string, reasonText: string, note: string, actor: { id: string; name: string }): Promise<{ id: string; responsibleId: string } | null> {
    try {
      const ref = String(order.ref || '').replace(/^#+/, '').trim();
      const ids = [String(order._id), String(order.shopifyId || '')].filter(Boolean);
      const links: Record<string, unknown>[] = [{ shopifyOrderId: { $in: ids } }];
      if (ref) links.push({ orderRef: { $in: [ref, '#' + ref] } });
      const open = { $or: links, cancelled: { $ne: true }, status: { $nin: DONE_STATUSES }, orderOutcome: { $in: ['', null] } };
      let existing: any = await this.model.findOne({ ...open, reason: 'عملية تأكيد الطلب', autoSource: { $ne: 'shipping-issue' } }).sort({ createdAt: -1 }).lean()
        || await this.model.findOne({ ...open, autoSource: { $nin: ['shipping-issue', 'shipping-followup'] } }).sort({ createdAt: -1 }).lean();
      const status = reasonCode === 'no_answer' ? 'العميل لم يرد' : reasonCode === 'consulting' ? 'العميل مازال متردد' : 'العميل أجل الطلب';
      if (!existing) {
        const created = await this.model.create({
          ticketNo: await this.generateTicketNo(ref), orderRef: ref, shopifyOrderId: String(order._id),
          clientName: order.client || '', clientPhone: order.phone || '',
          responsibleId: actor.id, responsibleName: actor.name, reason: 'عملية تأكيد الطلب', status,
          assignSource: 'confirmation-deferral', notified: true, comments: [],
        });
        existing = created.toObject();
      }
      const now = new Date();
      const isConfirmation = existing.reason === 'عملية تأكيد الطلب';
      const text = `تأجيل التواصل مع العميل: ${reasonText} — موعد المتابعة: ${until.toISOString()}${note ? ` — ${note}` : ''}`;
      const doc = await this.model.findOneAndUpdate({ _id: existing._id, orderOutcome: { $in: ['', null] } }, {
        $set: { deferredUntil: until, deferReason: 'confirmation_contact', deferNote: note, deferReminderSent: false,
          escalationBaseline: until, escalationLevel: 0, ...(isConfirmation ? { status } : {}) },
        $push: { comments: { authorId: actor.id, authorName: actor.name, kind: 'note', edited: false, contactChannel: 'phone',
          text, createdAt: now, updatedAt: now } },
      }, { new: true }).lean();
      if (!doc) return null;
      try {
        const recipients = await this.notifications?.notifyFollowUpSchedule({ id: String(doc._id), orderRef: doc.orderRef, responsibleId: doc.responsibleId,
          until: until.toISOString(), reason: 'confirmation_contact' }, false, actor.id, actor.name);
        for (const recipient of recipients || []) this.presence.emitToUser(recipient, 'followup:notify', { id: String(doc._id), orderRef: doc.orderRef, reason: 'تم تحديد موعد المتابعة', fromName: actor.name });
      } catch (err: any) { this.logger.warn(`Confirmation deferral notification failed: ${err.message}`); }
      this.presence.emitEvent('followup:changed', { action: 'update', id: String(doc._id) });
      return { id: String(doc._id), responsibleId: String(doc.responsibleId || '') };
    } catch (err: any) {
      this.logger.error(`Confirmation deferral follow-up failed: ${err.message}`);
      return null;
    }
  }

  /** The deferral was removed on the order: say so in the thread and drop the follow-up time it set. */
  async clearConfirmationDeferral(followUpId: string, dueAt: string, actor: { id: string; name: string }): Promise<void> {
    try {
      if (!/^[a-f\d]{24}$/i.test(followUpId)) return;
      const now = new Date();
      const until = new Date(dueAt);
      await this.model.updateOne({ _id: followUpId, deferredUntil: until }, { $set: { deferredUntil: null, deferReminderSent: false, escalationBaseline: now, escalationLevel: 0 } }).exec();
      await this.model.updateOne({ _id: followUpId }, { $push: { comments: { authorId: actor.id, authorName: actor.name, kind: 'note', edited: false,
        text: 'أُلغي تأجيل التواصل مع العميل', createdAt: now, updatedAt: now } } }).exec();
      this.presence.emitEvent('followup:changed', { action: 'update', id: followUpId });
    } catch (err: any) { this.logger.warn(`Clearing confirmation deferral failed: ${err.message}`); }
  }

  async update(id: string, dto: UpdateFollowUpDto) {
    const existing = await this.model.findById(id).lean();
    if (existing?.orderOutcome) throw new ForbiddenException('المتابعة مغلقة بنتيجة الطلب');
    const patch: Record<string, unknown> = { ...dto };
    const statusChanged = dto.status !== undefined && existing && dto.status !== existing.status;
    const reasonChanged = dto.reason !== undefined && existing && dto.reason !== existing.reason;
    if (statusChanged || reasonChanged) {
      patch.deferredUntil = null;
      patch.deferReminderSent = false;
      patch.escalationBaseline = new Date();
      patch.escalationLevel = 0;
    }
    const updated = await this.model.findOneAndUpdate({ _id: id, orderOutcome: { $in: ['', null] } }, patch, { new: true }).lean();
    if (updated?.status === 'العميل ألغى الطلب' && updated.reason === 'عملية تأكيد الطلب' && updated.autoSource !== 'shipping-issue') {
      try { await this.closeCustomerCancellationSiblings(updated); }
      catch (err: any) { this.logger.error(`Customer cancellation follow-up closure failed: ${err.message}`); }
    }
    return updated;
  }

  /** Older tickets on the same order must not keep asking the customer to confirm. */
  async closeCustomerCancellationSiblings(source: any): Promise<void> {
    const links: Record<string, unknown>[] = [];
    if (source.shopifyOrderId) links.push({ shopifyOrderId: String(source.shopifyOrderId) });
    if (source.transactionId) links.push({ transactionId: String(source.transactionId) });
    const ref = String(source.orderRef || '').trim().replace(/^#+/, '');
    if (ref) links.push({ orderRef: { $in: [ref, '#' + ref] } });
    if (!links.length) return;
    const now = new Date();
    const result = await this.model.updateMany({
      _id: { $ne: source._id }, $or: links,
      reason: 'عملية تأكيد الطلب', autoSource: { $ne: 'shipping-issue' },
      cancelled: { $ne: true }, status: { $nin: DONE_STATUSES }, orderOutcome: { $in: ['', null] },
    }, {
      $set: { status: 'العميل ألغى الطلب', orderOutcome: 'cancelled', closedAt: now,
        resolution: 'العميل ألغى الطلب في متابعة أخرى لنفس الطلب',
        deferredUntil: null, deferReminderSent: false, escalationLevel: 0, escalationBaseline: now },
      $push: { comments: { authorId: 'system', authorName: 'النظام', kind: 'decision', edited: false,
        text: `أُغلقت متابعة التأكيد — العميل ألغى الطلب في المتابعة ${source.ticketNo || String(source._id)}`,
        createdAt: now, updatedAt: now } },
    }).exec();
    if (result.modifiedCount) this.presence.emitEvent('followup:changed', { action: 'update' });
  }

  /** Also repair records saved before cancellation was shared across tickets. */
  @Cron('30 * * * * *')
  async reconcileCustomerCancellations(): Promise<void> {
    try {
      const sources = await this.model.find(CUSTOMER_CANCELLATION_QUERY)
        .select('shopifyOrderId transactionId orderRef ticketNo').lean().exec();
      for (const source of sources) await this.closeCustomerCancellationSiblings(source);
    } catch (err: any) { this.logger.error(`Customer cancellation reconciliation failed: ${err.message}`); }
  }

  /** Records a customer-confirmation outcome or a completed cancellation. */
  async closeForOrder(order: {
    transactionId?: string; shopifyOrderIds?: string[]; orderRef?: string; cancelledAt?: string | Date;
  }, outcome: 'confirmed' | 'cancelled', detail: string, by = '', confirmationOnly = false): Promise<void> {
    const links: Record<string, unknown>[] = [];
    if (order.transactionId) links.push({ transactionId: String(order.transactionId) });
    const shopifyIds = (order.shopifyOrderIds || []).filter(Boolean).map(String);
    if (shopifyIds.length) links.push({ shopifyOrderId: { $in: shopifyIds } });
    const ref = String(order.orderRef || '').replace(/^#/, '').trim();
    // Legacy trails may only have a reference, or still carry the local Shopify
    // ID after conversion to a transaction (whose Shopify ID is the remote ID).
    if (ref) links.push({ orderRef: { $in: [ref, '#' + ref] },
      transactionId: { $in: ['', null] },
      ...(!order.transactionId ? { shopifyOrderId: { $in: ['', null] } } : {}) });
    if (!links.length) return;
    const cancelledAt = order.cancelledAt ? new Date(order.cancelledAt) : null;
    const at = outcome === 'cancelled' && cancelledAt && Number.isFinite(cancelledAt.getTime()) ? cancelledAt : new Date();
    const text = outcome === 'confirmed'
      ? `العميل أكد الطلب — ${detail}`
      : `تم إلغاء الطلب — السبب: ${detail || 'لم يُسجل سبب'}`;
    try {
      const result = await this.model.updateMany({
        $or: links,
        orderOutcome: outcome === 'confirmed' ? { $in: ['', null] } : { $ne: 'cancelled' },
        ...(outcome === 'confirmed' ? { cancelled: { $ne: true }, autoSource: { $ne: 'shipping-issue' } } : {}),
        ...(confirmationOnly ? { reason: 'عملية تأكيد الطلب', status: { $nin: DONE_STATUSES } } : {}),
      }, {
        $set: {
          status: outcome === 'confirmed' ? 'تمت عملية التأكيد' : 'العميل ألغى الطلب',
          orderOutcome: outcome, closedAt: at, resolution: detail,
          deferredUntil: null, deferReminderSent: false,
          ...(order.transactionId ? { transactionId: String(order.transactionId) } : {}),
          escalationBaseline: at, escalationLevel: 0,
        },
        $push: { comments: { authorId: 'system', authorName: 'النظام',
          text: text + (by ? ` — بواسطة ${by}` : ''), kind: 'decision', edited: false,
          createdAt: at, updatedAt: at } },
      }).exec();
      if (result.modifiedCount) this.presence.emitEvent('followup:changed', { action: 'update' });
    } catch (err: any) {
      // The order and its money have already committed; retain an explicit operational error.
      this.logger.error(`Follow-up closure failed for ${ref || order.transactionId}: ${err.message}`);
    }
  }

  // ── «متابعة سلة متروكة» (Dec 4, 2026) — a follow-up for a Shopify abandoned checkout ──────────
  // Same collection, trail, call attempts, reminders and follow-ups page as every other follow-up,
  // under its own reason and status set. Every change is mirrored onto the checkout by the schema hook.

  /** Opens the checkout's follow-up once (unique per checkout). Returns the existing one when present. */
  async openForAbandonedCheckout(c: {
    id: string; ref: string; client?: string; phone?: string; total?: number; pieces?: number;
    assignedTo?: string; assignedToName?: string; assignedToUsername?: string;
    status?: string; history?: Array<{ text: string; by?: string; byId?: string; at?: string }>;
  }): Promise<any | null> {
    const existing = await this.model.findOne({ abandonedCheckoutId: c.id }).lean();
    if (existing) return existing;
    let owner = c.assignedTo ? { userId: c.assignedTo, name: c.assignedToName || '', username: c.assignedToUsername || '' } : null;
    if (!owner) {
      const picked = await this.pickAvailableAssignee().catch(() => null);
      if (picked) owner = { userId: picked.userId, name: picked.name, username: picked.username };
    }
    if (!owner?.userId) return null; // nobody on shift — retried on the next read
    const now = new Date();
    // Plain Arabic, no Latin run («EGP») inside the sentence — it reorders the numbers in RTL.
    const opening = ['سلة متروكة من Shopify', c.pieces ? `عدد القطع: ${c.pieces}` : '', c.total ? `الإجمالي: ${c.total} جنيه` : ''].filter(Boolean).join(' — ');
    const history = (c.history || []).map(h => ({
      authorId: h.byId || 'system', authorName: h.by || 'النظام', text: h.text, edited: false, kind: 'note',
      createdAt: h.at ? new Date(h.at) : now, updatedAt: h.at ? new Date(h.at) : now,
    }));
    try {
      const doc = await this.model.create({
        ticketNo: await this.generateTicketNo(c.ref),
        orderRef: c.ref, clientName: c.client || '', clientPhone: c.phone || '',
        responsibleId: owner.userId, responsibleName: owner.name || '—', responsibleUsername: owner.username || '',
        reason: ABANDONED_FU_REASON, status: abandonedFuStatus(c.status)?.ar || ABANDONED_FU_DEFAULT,
        autoSource: ABANDONED_FU_SOURCE, assignSource: 'shift', abandonedCheckoutId: c.id,
        comments: [{ authorId: 'system', authorName: 'النظام', text: opening, edited: false, kind: 'note', createdAt: now, updatedAt: now }, ...history],
      });
      try { this.presence.emitEvent('followup:changed', { action: 'create', id: String(doc._id) }); } catch { /* best effort */ }
      return doc.toObject();
    } catch (err: any) {
      if (err?.code === 11000) return this.model.findOne({ abandonedCheckoutId: c.id }).lean();
      throw err;
    }
  }

  /**
   * Sets an abandoned-checkout follow-up to one of its statuses (code or stored Arabic), with an
   * optional note, written into the trail like any status change. System statuses are refused.
   */
  /**
   * «طلب التواصل في وقت لاحق» (`call-later`) needs a contact time (owner, Dec 4, 2026 — the orders' «تأجيل التواصل»):
   * it becomes the follow-up's `deferredUntil` (reason `abandoned_call_later`), the owner is reminded at that time by
   * the deferred-reminder cron, and the escalation reminders wait until then. Every other status clears it.
   */
  async setAbandonedStatus(id: string, value: string, note: string, actor: { id: string; name: string },
    defer?: { until?: string; reason?: string }) {
    const def = abandonedFuStatus(value);
    if (!def) throw new BadRequestException('حالة غير معروفة لمتابعة السلة المتروكة');
    if (def.system) throw new BadRequestException('هذه الحالة يضبطها النظام تلقائيًا عند تحويل السلة إلى طلب');
    const before: any = await this.model.findById(id).lean();
    if (!before || !before.abandonedCheckoutId) throw new BadRequestException('المتابعة ليست متابعة سلة متروكة');
    if (before.orderOutcome || abandonedFuStatus(before.status)?.system) throw new ForbiddenException('أصبحت السلة طلبًا — المتابعة مغلقة');
    const text = String(note || '').trim().slice(0, 500);
    const at = new Date();
    let until: Date | null = null;
    if (def.code === 'call-later') {
      until = new Date(String(defer?.until || ''));
      if (!Number.isFinite(until.getTime()) || until.getTime() <= at.getTime() + 60_000 || until.getTime() > at.getTime() + 14 * 86_400_000)
        throw new BadRequestException('اختر موعد التواصل: وقتًا قادمًا خلال 14 يومًا');
    } else if (before.status === def.ar && !text && !before.cancelled) return before;
    const why = String(defer?.reason || '').trim().slice(0, 80);
    const line = until
      ? `حالة المتابعة: ${def.ar}${why ? ` — ${why}` : ''} — موعد المتابعة: ${until.toISOString()}${text ? ` — ${text}` : ''}`
      : `حالة المتابعة: ${def.ar}${text ? ` — ${text}` : ''}`;
    const doc = await this.model.findOneAndUpdate({ _id: id, orderOutcome: { $in: ['', null] } }, {
      $set: { status: def.ar, cancelled: false, deferReminderSent: false, escalationLevel: 0,
        ...(until ? { deferredUntil: until, deferReason: 'abandoned_call_later', deferNote: text, escalationBaseline: until }
          : { deferredUntil: null, escalationBaseline: at }),
        ...(def.settled ? { closedAt: at } : {}) },
      $push: { comments: { authorId: actor.id, authorName: actor.name, kind: 'note', edited: false, text: line, createdAt: at, updatedAt: at } },
    }, { new: true }).lean();
    if (doc && until) {
      try {
        const recipients = await this.notifications?.notifyFollowUpSchedule({ id, orderRef: doc.orderRef, responsibleId: doc.responsibleId,
          until: until.toISOString(), reason: 'abandoned_call_later' }, false, actor.id, actor.name);
        for (const r of recipients || []) this.presence.emitToUser(r, 'followup:notify', { id, orderRef: doc.orderRef, reason: 'تم تحديد موعد المتابعة', fromName: actor.name });
      } catch (err: any) { this.logger.warn(`Abandoned call-later notification failed: ${err.message}`); }
    }
    try { this.presence.emitEvent('followup:changed', { action: 'update', id }); } catch { /* best effort */ }
    return doc;
  }

  /** The checkout became an order (customer paid, or staff converted it): close the trail with the order. */
  async closeAbandoned(checkoutId: string, code: 'converted' | 'recovered', detail: string): Promise<void> {
    try {
      const def = abandonedFuStatusByCode(code);
      const at = new Date();
      const doc = await this.model.findOneAndUpdate({ abandonedCheckoutId: checkoutId, status: { $ne: def.ar } }, {
        $set: { status: def.ar, resolution: detail, closedAt: at, deferredUntil: null },
        $push: { comments: { authorId: 'system', authorName: 'النظام', kind: 'note', edited: false,
          text: `${def.ar}${detail ? ` — ${detail}` : ''}`, createdAt: at, updatedAt: at } },
      }, { new: true }).lean();
      if (doc) this.presence.emitEvent('followup:changed', { action: 'update', id: String(doc._id) });
    } catch (err: any) {
      this.logger.warn(`Abandoned follow-up close failed for ${checkoutId}: ${err.message}`);
    }
  }

  markNotified(id: string) {
    return this.model.findByIdAndUpdate(id, { notified: true }, { new: true }).lean();
  }

  remove(id: string) {
    return this.model.findByIdAndDelete(id);
  }

  async cancel(id: string, cancelReason: string, userId: string, userName: string) {
    const existing = await this.model.findById(id).lean();
    if (existing?.orderOutcome) throw new ForbiddenException('المتابعة مغلقة بنتيجة الطلب');
    return this.model
      .findOneAndUpdate(
        { _id: id, orderOutcome: { $in: ['', null] } },
        {
          cancelled: true,
          cancelReason,
          cancelledAt: new Date(),
          cancelledById: userId,
          cancelledByName: userName,
        },
        { new: true },
      )
      .lean();
  }

  async addComment(id: string, authorId: string, authorName: string, text: string, requestId?: string) {
    const before = await this.model.findById(id).lean();
    if (!before) return null;
    if (before.orderOutcome) throw new ForbiddenException('المتابعة مغلقة بنتيجة الطلب');
    const requestKey = requestId ? authorId + ':' + requestId : undefined;
    if (requestKey && before.comments.some(c => c.requestKey === requestKey)) return before;
    const doc = await this.model
      .findOneAndUpdate(
        { _id: id, orderOutcome: { $in: ['', null] }, ...(requestKey ? { 'comments.requestKey': { $ne: requestKey } } : {}) },
        { $push: { comments: { authorId, authorName, text, edited: false, ...(requestKey ? { requestKey } : {}) } } },
        { new: true },
      )
      .lean();
    if (!doc) return this.model.findById(id).lean();
    // Notify everyone already involved in this thread (responsible user +
    // anyone who has commented before) except whoever just wrote this one —
    // computed from the pre-push snapshot so the author's own new entry
    // never counts as a "prior participant" of itself.
    const participantIds = new Set<string>();
    if (before.responsibleId) participantIds.add(String(before.responsibleId));
    ((before.comments as any[]) || []).forEach((c) => participantIds.add(String(c.authorId)));
    participantIds.delete(String(authorId));

    // $push guarantees the new entry lands last — its _id is what the
    // notification needs so the client can scroll to/highlight this exact
    // comment instead of just opening the thread at the top.
    const newComments = (doc?.comments as any[]) || [];
    const newCommentId = newComments.length ? String(newComments[newComments.length - 1]._id) : '';

    if (newCommentId) await this.notifications?.enqueue('comment', 'comment:followup:' + id + ':' + newCommentId, before.orderRef, 'followup:' + id, undefined, undefined, { actorUserId: authorId, actorName: authorName, commentId: newCommentId, commentText: text });
    const preview = text.length > 80 ? `${text.slice(0, 80)}…` : text;
    const commentText = `تعليق جديد على متابعة #${before.orderRef}: ${preview}`;
    for (const targetUserId of participantIds) {
      try {
        const created = await this.mentionsService.create({
          targetUserId,
          fromUserId: authorId,
          fromName: authorName,
          txId: String(id),
          txRef: before.orderRef,
          commentId: 0,
          commentText,
          fuCommentId: newCommentId,
        });
        this.presence.emitToUser(targetUserId, 'mention:new', {
          id: String(created._id),
          _id: String(created._id),
          targetUserId,
          fromUserId: authorId,
          fromName: authorName,
          txId: String(id),
          txRef: before.orderRef,
          commentId: 0,
          commentText,
          fuCommentId: newCommentId,
          read: false,
          ts: new Date().toISOString(),
        });
      } catch (err: any) {
        this.logger.warn(`Failed to notify ${targetUserId} of new followup comment: ${err.message}`);
      }
    }
    return doc;
  }

  async addCallAttempt(id: string, authorId: string, authorName: string, outcome: 'answered' | 'no_answer') {
    const before = await this.model.findById(id).lean();
    if (!before) return null;
    if (before.orderOutcome) throw new ForbiddenException('المتابعة مغلقة بنتيجة الطلب');
    const existingAttempts = ((before.comments as any[]) || []).filter((c) => c.kind === 'call').length;
    if (existingAttempts >= 3) throw new Error('CALL_LIMIT_REACHED');
    const attemptNo = existingAttempts + 1;
    const outcomeLabel = outcome === 'answered' ? 'تم الرد' : 'لم يتم الرد';
    const text = `محاولة اتصال رقم ${attemptNo} بالعميل — ${outcomeLabel}`;
    const doc = await this.model
      .findOneAndUpdate(
        { _id: id, orderOutcome: { $in: ['', null] } },
        { $push: { comments: { authorId, authorName, text, edited: false, kind: 'call', callAttemptNo: attemptNo, callOutcome: outcome } } },
        { new: true },
      )
      .lean();

    const participantIds = new Set<string>();
    if (before.responsibleId) participantIds.add(String(before.responsibleId));
    ((before.comments as any[]) || []).forEach((c) => participantIds.add(String(c.authorId)));
    participantIds.delete(String(authorId));

    const newComments = (doc?.comments as any[]) || [];
    const newCommentId = newComments.length ? String(newComments[newComments.length - 1]._id) : '';
    const commentText = `تعليق جديد على متابعة #${before.orderRef}: ${text}`;
    for (const targetUserId of participantIds) {
      try {
        const created = await this.mentionsService.create({
          targetUserId,
          fromUserId: authorId,
          fromName: authorName,
          txId: String(id),
          txRef: before.orderRef,
          commentId: 0,
          commentText,
          fuCommentId: newCommentId,
        });
        this.presence.emitToUser(targetUserId, 'mention:new', {
          id: String(created._id),
          _id: String(created._id),
          targetUserId,
          fromUserId: authorId,
          fromName: authorName,
          txId: String(id),
          txRef: before.orderRef,
          commentId: 0,
          commentText,
          fuCommentId: newCommentId,
          read: false,
          ts: new Date().toISOString(),
        });
      } catch (err: any) {
        this.logger.warn(`Failed to notify ${targetUserId} of new call attempt: ${err.message}`);
      }
    }
    return doc;
  }

  async editComment(id: string, commentId: string, authorId: string, text: string, isAdmin = false) {
    const doc = await this.model.findById(id);
    if (!doc) return null;
    const entry = (doc.comments as any[]).find((c) => String(c._id) === String(commentId));
    if (!entry) return null;
    if (entry.authorId === 'system' && entry.kind === 'decision') throw new ForbiddenException('لا يمكن تعديل نتيجة النظام');
    if (!isAdmin && String(entry.authorId) !== String(authorId)) {
      throw new Error('FORBIDDEN');
    }
    entry.text = text;
    entry.edited = true;
    await doc.save();
    return doc.toObject();
  }

  async deleteComment(id: string, commentId: string, authorId: string, isAdmin = false) {
    const doc = await this.model.findById(id);
    if (!doc) return null;
    const entry = (doc.comments as any[]).find((c) => String(c._id) === String(commentId));
    if (!entry) return null;
    if (entry.authorId === 'system' && entry.kind === 'decision') throw new ForbiddenException('لا يمكن حذف نتيجة النظام');
    if (!isAdmin && String(entry.authorId) !== String(authorId)) {
      throw new Error('FORBIDDEN');
    }
    (doc.comments as any[]).splice((doc.comments as any[]).indexOf(entry), 1);
    await doc.save();
    return doc.toObject();
  }

  /**
   * Re-pings the responsible employee when an open follow-up has sat past a
   * reminder threshold (12h, then every 24h) since its last status/reason
   * change. Runs as a backstop cron rather than a client timer so the
   * reminder still fires even if nobody has the app open.
   */
  @Cron('0 * * * * *')
  async scheduledDeferredScan(): Promise<void> {
    const now = new Date();
    try {
      const due = await this.model.find({ cancelled: { $ne: true }, status: { $nin: DONE_STATUSES },
        orderOutcome: { $in: ['', null] },
        deferredUntil: { $ne: null, $lte: now }, deferReminderSent: { $ne: true } }).lean();
      for (const f of due) {
        const claimed = await this.model.findOneAndUpdate({ _id: f._id, deferredUntil: f.deferredUntil,
          deferReminderSent: { $ne: true }, cancelled: { $ne: true }, status: { $nin: DONE_STATUSES }, orderOutcome: { $in: ['', null] } },
          { $set: { deferReminderSent: true } }, { new: true }).lean();
        if (!claimed) continue;
        try {
          const reminder = { id: String(claimed._id), orderRef: claimed.orderRef, clientName: claimed.clientName,
            responsibleId: claimed.responsibleId, deferredUntil: new Date(claimed.deferredUntil!).toISOString(), deferReason: claimed.deferReason };
          const recipients = await this.notifications?.notifyFollowUpSchedule({ id: reminder.id, orderRef: reminder.orderRef,
            responsibleId: reminder.responsibleId, until: reminder.deferredUntil, reason: reminder.deferReason }, true);
          for (const recipient of new Set([reminder.responsibleId, ...(recipients || [])].filter(Boolean))) {
            this.presence.emitToUser(recipient, 'followup:changed', { action: 'reminder', ...reminder });
          }
        } catch (err) {
          await this.model.updateOne({ _id: f._id, deferredUntil: f.deferredUntil }, { $set: { deferReminderSent: false } }).exec();
          this.logger.warn(`Deferred reminder failed for ${f._id}`);
        }
      }
    } catch (err: any) { this.logger.error(`Deferred scan failed: ${err.message}`); }
  }

  @Cron('0 */15 * * * *')
  async scheduledEscalationScan(): Promise<void> {
    try {
      const open = await this.model.find({ status: { $nin: DONE_STATUSES }, cancelled: { $ne: true } }).lean();
      const now = Date.now();
      for (const f of open as any[]) {
        if (f.deferredUntil && new Date(f.deferredUntil).getTime() > now) continue;
        const baseline = f.escalationBaseline ? new Date(f.escalationBaseline).getTime() : new Date(f.createdAt).getTime();
        const hoursElapsed = (now - baseline) / 3_600_000;
        const currentLevel = f.escalationLevel || 0;
        let newLevel = currentLevel;
        for (let i = currentLevel; i < ESCALATION_HOURS.length; i++) {
          if (hoursElapsed >= ESCALATION_HOURS[i]) newLevel = i + 1;
          else break;
        }
        if (newLevel > currentLevel) {
          await this.model.updateOne({ _id: f._id }, { escalationLevel: newLevel }).exec();
          const thresholdHours = ESCALATION_HOURS[newLevel - 1];
          const label = thresholdHours < 24 ? `${thresholdHours} ساعة` : `${thresholdHours / 24} يوم`;
          const reminderText = `تذكير متابعة: طلب #${f.orderRef} بدون تحديث منذ ${label}${f.reason ? ` — ${f.reason}` : ''}`;
          try {
            const created = await this.mentionsService.create({
              targetUserId: f.responsibleId,
              targetName: f.responsibleName,
              fromUserId: 'system',
              fromName: 'تذكير المتابعة',
              txId: String(f._id),
              txRef: f.orderRef,
              commentId: 0,
              commentText: reminderText,
            });
            this.presence.emitToUser(String(f.responsibleId), 'mention:new', {
              id: String(created._id),
              _id: String(created._id),
              targetUserId: f.responsibleId,
              targetName: f.responsibleName,
              fromUserId: 'system',
              fromName: 'تذكير المتابعة',
              txId: String(f._id),
              txRef: f.orderRef,
              commentId: 0,
              commentText: reminderText,
              read: false,
              ts: new Date().toISOString(),
            });
          } catch (err: any) {
            this.logger.warn(`Failed to send escalation reminder for followup ${f._id}: ${err.message}`);
          }
        }
      }
    } catch (err: any) {
      this.logger.error(`Escalation scan failed: ${err.message}`);
    }
  }
}
