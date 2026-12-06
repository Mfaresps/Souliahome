import { Injectable, ForbiddenException, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Draft, DraftDocument } from './schemas/draft.schema';

const LOCK_TTL_MS = 5 * 60 * 1000; // 5 minutes

/**
 * A return / exchange request left before «تسجيل» (owner, Dec 6, 2026) is kept as a draft, one per employee per invoice:
 * `as:<userId>:<invoiceId>`. Each employee reads and writes only their own; a manager sees every one and may delete it.
 * Untouched for 14 days → deleted. ⚠ These never appear in the transaction drafts drawer (`findAll`) nor in its «delete all».
 */
export const AFTER_SALES_DRAFT_PREFIX = 'as:';
export const AFTER_SALES_DRAFT_DAYS = 14;
const AFTER_SALES_DRAFT_MAX_BYTES = 60_000;
const OBJECT_ID = /^[a-f0-9]{24}$/i;
export function afterSalesDraftId(userId: string, invoiceId: string): string {
  return `${AFTER_SALES_DRAFT_PREFIX}${userId}:${invoiceId}`;
}
export type AfterSalesDraftView = {
  draftId: string; invoiceId: string; ref: string; client: string; kind: string; pieces: number; replacements: number;
  by: string; mine: boolean; updatedAt: number; createdAt: number; snap: Record<string, any>;
};

@Injectable()
export class DraftsService {
  constructor(@InjectModel(Draft.name) private draftModel: Model<DraftDocument>) {}

  async findAll(): Promise<Draft[]> {
    return this.draftModel.find({ draftId: { $not: /^as:/ } }).sort({ updatedAt: -1 }).lean();
  }

  // ── After-sales request drafts ────────────────────────────────────────────────────────────────────────────────
  private static readonly afterSalesFilter = { draftId: { $regex: '^as:' } };

  /** Own drafts (a manager: every one), newest first; drafts untouched for 14 days are removed first. */
  async listAfterSales(userId: string, isAdmin: boolean): Promise<AfterSalesDraftView[]> {
    await this.draftModel.deleteMany({ ...DraftsService.afterSalesFilter, updatedAt: { $lt: Date.now() - AFTER_SALES_DRAFT_DAYS * 86_400_000 } });
    const filter = isAdmin ? DraftsService.afterSalesFilter : { draftId: { $regex: `^as:${escapeRegex(userId)}:` } };
    const rows = await this.draftModel.find(filter).sort({ updatedAt: -1 }).limit(200).lean();
    return rows.map(d => {
      const snap: any = d.snap || {};
      return {
        draftId: d.draftId, invoiceId: String(snap.invoiceId || d.draftId.split(':')[2] || ''), ref: String(snap.ref || ''), client: String(snap.client || ''),
        kind: snap.kind === 'exchange' ? 'exchange' : 'return',
        pieces: (snap.items || []).reduce((n: number, i: any) => n + (Number(i.qty) || 0), 0),
        replacements: (snap.exchangeItems || []).reduce((n: number, i: any) => n + (Number(i.qty) || 0), 0),
        by: d.by, mine: d.draftId.startsWith(`as:${userId}:`), updatedAt: Number(d.updatedAt) || 0, createdAt: Number(d.createdAt) || 0,
        snap,
      };
    });
  }

  /** Writes the caller's draft for this invoice (the id is built here, so nobody writes over another employee's draft). */
  async saveAfterSales(userId: string, by: string, byUsername: string, invoiceId: string, snap: Record<string, any>) {
    if (!OBJECT_ID.test(String(invoiceId || ''))) throw new BadRequestException('رقم الفاتورة غير صالح');
    if (!snap || typeof snap !== 'object' || Array.isArray(snap)) throw new BadRequestException('بيانات المسودة غير صالحة');
    if (JSON.stringify(snap).length > AFTER_SALES_DRAFT_MAX_BYTES) throw new BadRequestException('المسودة أكبر من المسموح');
    const draftId = afterSalesDraftId(userId, invoiceId), now = Date.now();
    const clean = { ...snap, invoiceId: String(invoiceId) };
    await this.draftModel.updateOne({ draftId },
      { $set: { snap: clean, updatedAt: now, by, byUsername }, $setOnInsert: { draftId, createdAt: now, lockedBy: '', lockedByUsername: '', lockedAt: 0 } },
      // ⚠ The schema has `timestamps: true`, which would store updatedAt/createdAt as Dates: the 14-day purge compares numbers.
      { upsert: true, timestamps: false });
    return { draftId, updatedAt: now };
  }

  /** Removes a draft: its author always; a manager any. */
  async deleteAfterSales(draftId: string, userId: string, isAdmin: boolean): Promise<void> {
    if (!String(draftId || '').startsWith(AFTER_SALES_DRAFT_PREFIX)) throw new BadRequestException('مسودة غير صالحة');
    if (!isAdmin && !draftId.startsWith(`as:${userId}:`)) throw new ForbiddenException('لا يمكنك حذف مسودة موظف آخر');
    await this.draftModel.deleteOne({ draftId });
  }

  async upsert(
    draftId: string,
    snap: Record<string, any>,
    by: string,
    byUsername: string,
    now: number,
    isNew: boolean,
  ): Promise<Draft> {
    const existing = await this.draftModel.findOne({ draftId }).lean();
    if (existing && !isNew) {
      return this.draftModel
        .findOneAndUpdate({ draftId }, { snap, updatedAt: now }, { new: true })
        .lean() as Promise<Draft>;
    }
    const created = new this.draftModel({
      draftId,
      snap,
      by,
      byUsername,
      createdAt: now,
      updatedAt: now,
    });
    return created.save();
  }

  async acquireLock(draftId: string, by: string, byUsername: string): Promise<{ ok: boolean; lockedBy?: string }> {
    const draft = await this.draftModel.findOne({ draftId }).lean();
    if (!draft) throw new NotFoundException('المسودة غير موجودة');
    const now = Date.now();
    const isExpired = !draft.lockedAt || now - draft.lockedAt > LOCK_TTL_MS;
    const isMine = draft.lockedByUsername === byUsername;
    if (!isExpired && !isMine && draft.lockedBy) {
      return { ok: false, lockedBy: draft.lockedBy };
    }
    await this.draftModel.updateOne({ draftId }, { lockedBy: by, lockedByUsername: byUsername, lockedAt: now });
    return { ok: true };
  }

  async releaseLock(draftId: string, byUsername: string, isAdmin: boolean): Promise<void> {
    const draft = await this.draftModel.findOne({ draftId }).lean();
    if (!draft) return;
    if (!isAdmin && draft.lockedByUsername !== byUsername) return;
    await this.draftModel.updateOne({ draftId }, { lockedBy: '', lockedByUsername: '', lockedAt: 0 });
  }

  async delete(draftId: string, callerUsername: string, isAdmin: boolean): Promise<void> {
    const draft = await this.draftModel.findOne({ draftId }).lean();
    if (!draft) return;
    if (!isAdmin && draft.byUsername !== callerUsername) {
      throw new ForbiddenException('لا يمكنك حذف مسودة شخص آخر');
    }
    await this.draftModel.deleteOne({ draftId });
  }

  async deleteAll(keepSpecSheets = false): Promise<void> {
    await this.draftModel.deleteMany({ draftId: { $not: keepSpecSheets ? /^(spec|as):/ : /^as:/ } });
  }
}

function escapeRegex(value: string): string { return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
