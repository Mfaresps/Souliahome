import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, isValidObjectId } from 'mongoose';
import { Transaction, TransactionDocument } from './schemas/transaction.schema';
import { VaultService } from '../vault/vault.service';
import { PresenceGateway } from '../auth/presence.gateway';

/**
 * «تعويض بوسطة» — a claim against the carrier for a delivery it failed or a parcel it lost (Dec 6, 2026).
 *
 *   claimed → approved (Bosta accepted, with the amount it grants) → received
 *           ↘ rejected
 *
 * ⚠ Where the money arrives decides whether the vault moves — never twice:
 *   wallet  Bosta adds it to what it holds for us and pays it inside its next transfer. The transfer
 *           is the only vault entry; the payout's «expected» figure includes the compensation and marks
 *           it received when the transfer is recorded (carrier-batch-payout.service.ts).
 *   direct  Bosta paid it outside the transfer (bank / cash). «تم الاستلام» posts one vault entry.
 * The approved amount counts as income in «خسائر فشل التوصيل» from the day Bosta accepted it.
 */
export const COMPENSATION_REASONS = ['lost', 'damaged', 'courier-error', 'other'] as const;
const VAULTS = ['كاش', 'فودافون كاش', 'Instapay', 'تحويل بنكي'];
const MAX = 1_000_000;

const money = (v: unknown): number => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0 || n > MAX || Math.abs(n * 100 - Math.round(n * 100)) > 1e-6) {
    throw new BadRequestException('اكتب مبلغًا صحيحًا بالجنيه والقرش');
  }
  return Math.round(n * 100) / 100;
};

@Injectable()
export class CarrierCompensationService {
  private readonly logger = new Logger(CarrierCompensationService.name);

  constructor(
    @InjectModel(Transaction.name) private readonly txModel: Model<TransactionDocument>,
    private readonly vault: VaultService,
    @Optional() private readonly presence?: PresenceGateway,
  ) {}

  private emit(id: string): void {
    try { this.presence?.emitEvent('tx:updated', { _id: id }); } catch { /* best effort */ }
  }

  private async load(txId: string): Promise<any> {
    if (!isValidObjectId(txId)) throw new BadRequestException('معرّف غير صالح');
    const tx: any = await this.txModel.findById(txId).lean().exec();
    if (!tx || tx.type !== 'مبيعات') throw new NotFoundException('فاتورة المبيعات غير موجودة');
    return tx;
  }

  private claimOf(tx: any, claimId: string): any {
    const c = (tx.carrierCompensations || []).find((x: any) => String(x._id) === String(claimId));
    if (!c) throw new NotFoundException('طلب التعويض غير موجود');
    return c;
  }

  async list(txId: string) {
    const tx = await this.load(txId);
    return { claims: tx.carrierCompensations || [] };
  }

  /** Only an order the carrier handled can be claimed for — one open claim at a time. */
  async claim(txId: string, body: { amount?: unknown; reason?: string; note?: string }, by: string) {
    const tx = await this.load(txId);
    const handled = !!(tx.bostaOrderId || tx.bostaTrackingNumber || (tx.shipmentAttempts || []).length || tx.failedDelivery);
    if (!handled) throw new BadRequestException('لا توجد شحنة لدى شركة الشحن على هذا الطلب');
    const reason = String(body?.reason || '');
    if (!(COMPENSATION_REASONS as readonly string[]).includes(reason)) throw new BadRequestException('اختر سبب طلب التعويض');
    const note = String(body?.note || '').trim().slice(0, 300);
    if (reason === 'other' && note.length < 3) throw new BadRequestException('اكتب سبب طلب التعويض');
    const amount = money(body?.amount);
    const now = new Date().toISOString();
    const row = {
      _id: new Types.ObjectId().toString(), reason, claimedAmount: amount, status: 'claimed',
      approvedAmount: 0, channel: '', note, createdAt: now, by,
      history: [{ action: 'claimed', at: now, by, amount, note }],
    };
    const res = await this.txModel.updateOne(
      { _id: tx._id, carrierCompensations: { $not: { $elemMatch: { status: 'claimed' } } } },
      { $push: { carrierCompensations: row } },
    ).exec();
    if (!res.modifiedCount) throw new ConflictException('يوجد طلب تعويض مفتوح على هذا الطلب — أكمله أولًا');
    this.emit(String(tx._id));
    return row;
  }

  async approve(txId: string, claimId: string, body: { amount?: unknown; channel?: string; bostaRef?: string; note?: string }, by: string) {
    const tx = await this.load(txId);
    const claim = this.claimOf(tx, claimId);
    if (claim.status !== 'claimed') throw new ConflictException('طلب التعويض ليس في انتظار رد شركة الشحن');
    const amount = money(body?.amount);
    const channel = body?.channel === 'direct' ? 'direct' : body?.channel === 'wallet' ? 'wallet' : '';
    if (!channel) throw new BadRequestException('حدد كيف سيصل التعويض: داخل تحويل بوسطة أو خارجه');
    const now = new Date().toISOString();
    const note = String(body?.note || '').trim().slice(0, 300);
    const res = await this.txModel.updateOne(
      { _id: tx._id, carrierCompensations: { $elemMatch: { _id: claim._id, status: 'claimed' } } },
      {
        $set: {
          'carrierCompensations.$.status': 'approved', 'carrierCompensations.$.approvedAmount': amount,
          'carrierCompensations.$.channel': channel, 'carrierCompensations.$.approvedAt': now,
          'carrierCompensations.$.approvedBy': by, 'carrierCompensations.$.bostaRef': String(body?.bostaRef || '').trim().slice(0, 80),
        },
        $push: { 'carrierCompensations.$.history': { action: 'approved', at: now, by, amount, channel, note } },
      },
    ).exec();
    if (!res.modifiedCount) throw new ConflictException('تغيّر طلب التعويض أثناء الحفظ — أعد فتح الفاتورة');
    this.emit(String(tx._id));
    return { ok: true };
  }

  /**
   * Compensation paid outside Bosta's transfer: one vault entry. The claim is taken first (approved →
   * received, atomic), so two clicks write one entry; a failed vault write puts it back.
   */
  async receive(txId: string, claimId: string, body: { vaultMethod?: string; date?: string }, by: string) {
    const tx = await this.load(txId);
    const claim = this.claimOf(tx, claimId);
    if (claim.status !== 'approved') throw new ConflictException('التعويض لم تُوافق عليه شركة الشحن بعد');
    if (claim.channel !== 'direct') {
      throw new BadRequestException('هذا التعويض يصل داخل تحويل بوسطة — يُسجَّل تلقائيًا عند تسجيل التحويل');
    }
    const method = String(body?.vaultMethod || '');
    if (!VAULTS.includes(method)) throw new BadRequestException('اختر الخزنة التي استلمت التعويض');
    const now = new Date().toISOString();
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(body?.date || '')) ? String(body!.date) : now.slice(0, 10);
    const taken = await this.txModel.updateOne(
      { _id: tx._id, carrierCompensations: { $elemMatch: { _id: claim._id, status: 'approved', channel: 'direct' } } },
      { $set: { 'carrierCompensations.$.status': 'received', 'carrierCompensations.$.receivedAt': now,
        'carrierCompensations.$.receivedBy': by, 'carrierCompensations.$.vaultMethod': method } },
    ).exec();
    if (!taken.modifiedCount) throw new ConflictException('تم تسجيل استلام هذا التعويض بالفعل');
    try {
      const entry = await this.vault.addSystemEntry(
        Number(claim.approvedAmount), method,
        `تعويض من بوسطة — طلب #${tx.ref || tx._id}${claim.bostaRef ? ` (${claim.bostaRef})` : ''}`,
        date, 'تحصيل', `${tx.ref || tx._id}-CMP`, { customer: tx.client || '' }, by,
        { linkedTransactionId: String(tx._id), carrierCompensationId: String(claim._id) },
      );
      await this.txModel.updateOne(
        { _id: tx._id, 'carrierCompensations._id': claim._id },
        { $set: { 'carrierCompensations.$.vaultEntryId': String(entry._id) },
          $push: { 'carrierCompensations.$.history': { action: 'received', at: now, by, amount: Number(claim.approvedAmount), vaultMethod: method } } },
      ).exec();
    } catch (err) {
      await this.txModel.updateOne(
        { _id: tx._id, 'carrierCompensations._id': claim._id },
        { $set: { 'carrierCompensations.$.status': 'approved' },
          $unset: { 'carrierCompensations.$.receivedAt': '', 'carrierCompensations.$.receivedBy': '', 'carrierCompensations.$.vaultMethod': '' } },
      ).exec();
      this.logger.error(`[compensation] VAULT_FAILED tx=${tx.ref || tx._id} claim=${claim._id}: ${(err as Error).message}`);
      throw new BadRequestException('تعذّر تسجيل التعويض في الخزنة — لم يتغير شيء، حاول مرة أخرى');
    }
    this.emit(String(tx._id));
    return { ok: true };
  }

  /** A claim Bosta refused, or one accepted but never paid. Not once its money is on the books. */
  async reject(txId: string, claimId: string, body: { note?: string }, by: string) {
    const tx = await this.load(txId);
    const claim = this.claimOf(tx, claimId);
    const note = String(body?.note || '').trim().slice(0, 300);
    if (note.length < 3) throw new BadRequestException('اكتب سبب الرفض');
    const now = new Date().toISOString();
    const res = await this.txModel.updateOne(
      { _id: tx._id, carrierCompensations: { $elemMatch: {
        _id: claim._id, status: { $in: ['claimed', 'approved'] }, carrierPayoutId: { $in: [null, ''] } } } },
      { $set: { 'carrierCompensations.$.status': 'rejected', 'carrierCompensations.$.rejectedAt': now, 'carrierCompensations.$.rejectedBy': by },
        $push: { 'carrierCompensations.$.history': { action: 'rejected', at: now, by, note } } },
    ).exec();
    if (!res.modifiedCount) throw new ConflictException('لا يمكن رفض هذا التعويض — دخل بالفعل في تحويل بوسطة أو تم استلامه');
    this.emit(String(tx._id));
    return { ok: true };
  }
}
