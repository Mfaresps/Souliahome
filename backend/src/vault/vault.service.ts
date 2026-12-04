import { notifyApproval } from '../notifications/admin-events';
import { NotificationsService } from '../notifications/notifications.service';
import { Inject as PushInject, Optional as PushOptional } from '@nestjs/common';
import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, isValidObjectId } from 'mongoose';
import { VaultEntry, VaultEntryDocument } from './schemas/vault-entry.schema';
import { SettingsService } from '../settings/settings.service';
import { VAULT_SEGMENT_LABEL, resolveVaultSegmentFromPaymentMethod, segmentAllowsNegative, vaultSegmentsTotal } from './vault-segment.util';
import { generateVaultTexts } from './vault-description.util';
import { CreateVaultEntryDto, UpdateVaultEntryDto } from './dto/vault.dto';
import { PresenceGateway } from '../auth/presence.gateway';
import { dateOnly, dateWindowQuery, normalizeDateOnly } from '../shared/date-window.util';
import { DatabaseWriteContext, sessionQuery } from '../shared/database-write-context';

@Injectable()
export class VaultService {
  @PushOptional() @PushInject(NotificationsService) private readonly notifications?: NotificationsService;
  constructor(
    @InjectModel(VaultEntry.name)
    private readonly vaultModel: Model<VaultEntryDocument>,
    private readonly settingsService: SettingsService,
    private readonly presence: PresenceGateway,
  ) {}

  private emit(event: string, payload: unknown): void {
    try { this.presence?.emitEvent(event, payload); } catch { /* swallow */ }
  }

  // Helper: sync vault transaction status to original transaction
  private async syncTransactionStatus(vaultEntry: VaultEntryDocument, newStatus: string): Promise<void> {
    if (!vaultEntry.ref) return;

    try {
      // Get transaction model from the same mongoose connection
      const transactionModel = this.vaultModel.db.model('Transaction');
      if (!transactionModel) return;

      // Find transaction by reference number
      const transaction = await transactionModel.findOne({ ref: vaultEntry.ref }).exec();
      if (!transaction) return;

      // Map vault status to transaction payStatus with descriptive messages
      let newPayStatus = transaction.payStatus;
      if (newStatus === 'frozen') {
        newPayStatus = 'تم تجميد المعاملة في الخزنة'; // Transaction frozen in vault
      } else if (newStatus === 'completed') {
        newPayStatus = 'مكتملة'; // Completed
      } else if (newStatus === 'cancelled') {
        newPayStatus = 'تم رفض المعاملة من الخزنة'; // Transaction rejected from vault
      }

      if (newPayStatus !== transaction.payStatus) {
        await transactionModel.findByIdAndUpdate(
          transaction._id,
          { payStatus: newPayStatus },
          { new: true }
        ).exec();
      }
    } catch (err) {
      // Log but don't throw - sync failure shouldn't block the operation
      console.error('Failed to sync transaction status:', err);
    }
  }

  async findAll(from?: string, to?: string): Promise<VaultEntryDocument[]> {
    const filter: Record<string, unknown> = {};
    // Day-window bounds — an exact `$lte` drops timestamped entries on the last day.
    const window = dateWindowQuery(from, to);
    if (window) filter.date = window;
    return this.vaultModel.find(filter).sort({ createdAt: -1 }).exec();
  }

  private async generateTxNo(source?: string, context?: DatabaseWriteContext): Promise<string> {
    // Map source to prefix
    const prefixes: Record<string, string> = {
      'ديبوزت مبيعات': 'SAL',
      'تحصيل': 'SAL',
      'مبيعات': 'SAL',
      'مشتريات': 'PUR',
      'دفع مشتريات': 'PUR',
      'مصروف': 'EXP',
      'رد مرتجع': 'RET',
      'مرتجع': 'RET',
      'إلغاء': 'CAN',
      'خصم بعدي': 'DIS',
      'يدوي': 'MAN',
    };

    const prefix = prefixes[source || ''] || 'TXN';

    // Get count of transactions with same prefix
    const count = await sessionQuery(this.vaultModel.countDocuments({
      txNo: { $regex: `^${prefix}-` },
    }), context?.session);

    const nextNumber = (count + 1).toString().padStart(3, '0');
    return `${prefix}-${nextNumber}`;
  }

  async getSegmentBalance(seg: string, context?: DatabaseWriteContext): Promise<number> {
    const settings = context ? await this.settingsService.getSettings(context.session) : await this.settingsService.getSettings();
    switch (seg) {
      case 'vodafone': return settings.vaultVodafone || 0;
      case 'instapay': return settings.vaultInstapay || 0;
      case 'bank': return settings.vaultBank || 0;
      case 'paymob': return (settings as any).vaultPaymob || 0;
      default: return settings.vaultCash || 0;
    }
  }

  async assertSufficientBalance(method: string, amount: number, context?: DatabaseWriteContext): Promise<void> {
    const seg = resolveVaultSegmentFromPaymentMethod(method);
    const balance = context ? await this.getSegmentBalance(seg, context) : await this.getSegmentBalance(seg);
    if (balance < amount && !segmentAllowsNegative(seg)) {
      const segLabel: Record<string, string> = VAULT_SEGMENT_LABEL;
      throw new BadRequestException(
        `رصيد ${segLabel[seg] || seg} غير كافٍ — الرصيد الحالي: ${balance} ج والمطلوب: ${amount} ج`
      );
    }
  }

  /** Verifies stored vaultBalance == sum of the four segment balances. Logs mismatch but does not throw. */
  async assertBalanceIntegrity(): Promise<{ ok: boolean; stored: number; computed: number; delta: number }> {
    const s = await this.settingsService.getSettings();
    const computed = vaultSegmentsTotal(s);
    const stored = s.vaultBalance || 0;
    const delta = Math.abs(computed - stored);
    if (delta > 0.01) {
      console.error('[assertBalanceIntegrity] BALANCE_INTEGRITY_MISMATCH', { stored, computed, delta });
    }
    return { ok: delta <= 0.01, stored, computed, delta };
  }

  async addEntry(dto: CreateVaultEntryDto, employee?: string): Promise<VaultEntryDocument> {
    // ⚠ Normalised to YYYY-MM-DD. The fallback below was always truncated, but a caller-supplied
    //   `dto.date` used to be stored verbatim — which is how 10 of 766 vault entries came to hold
    //   a full ISO timestamp and why the day-window helpers exist. New rows stay clean.
    const date =
      normalizeDateOnly(dto.date) || new Date().toISOString().split('T')[0];
    const desc = dto.desc || 'تعديل يدوي';

    // ── 1. Amount format & range guard ──
    if (typeof dto.amount !== 'number' || isNaN(dto.amount)) {
      throw new BadRequestException('المبلغ غير صحيح — يجب أن يكون رقماً صحيحاً');
    }
    if (dto.amount === 0) {
      throw new BadRequestException('المبلغ يجب أن يكون أكبر من صفر');
    }

    // ── 2. Duplicate detection: same seg + signed amount + desc within 15 s ──
    const fifteenSecondsAgo = new Date(Date.now() - 15000);
    const duplicate = await this.vaultModel.findOne({
      seg: dto.seg,
      amount: dto.amount,
      desc,
      source: 'يدوي',
      createdAt: { $gte: fifteenSecondsAgo },
    }).exec();
    if (duplicate) {
      throw new BadRequestException(
        'تم اكتشاف معاملة مكررة — نفس المبلغ والقسم والوصف سُجِّلا للتو. انتظر لحظة قبل إعادة الإرسال'
      );
    }

    // ── 3. Balance sufficiency for withdrawals ──
    if (dto.amount < 0 && !segmentAllowsNegative(dto.seg)) {
      const currentBalance = await this.getSegmentBalance(dto.seg);
      if (currentBalance + dto.amount < 0) {
        const segLabel: Record<string, string> = VAULT_SEGMENT_LABEL;
        throw new BadRequestException(
          `رصيد ${segLabel[dto.seg] || dto.seg} غير كافٍ — الرصيد الحالي: ${currentBalance} ج والمطلوب: ${Math.abs(dto.amount)} ج`
        );
      }
    }
    const settings = await this.settingsService.adjustVaultBalance(
      dto.seg,
      dto.amount,
    );
    const txNo = await this.generateTxNo('يدوي');
    const entry = await this.vaultModel.create({
      date,
      desc,
      amount: dto.amount,
      seg: dto.seg,
      method: dto.method || 'يدوي',
      source: 'يدوي',
      ref: '',
      balCash: settings.vaultCash,
      balVodafone: settings.vaultVodafone,
      balInstapay: settings.vaultInstapay,
      balBank: settings.vaultBank,
      balPaymob: (settings as any).vaultPaymob || 0,
      balance: settings.vaultBalance,
      employee: employee || dto.employee || '',
      txNo,
      accountingJustification: dto.accountingJustification || '',
      entityLabel: dto.entityLabel || '',
    });
    this.emit('vault:changed', {
      reason: 'manual',
      amount: dto.amount,
      seg: dto.seg,
      by: employee || dto.employee || '',
      desc,
      ref: '',
      txNo,
      balances: {
        cash: settings.vaultCash || 0,
        vodafone: settings.vaultVodafone || 0,
        instapay: settings.vaultInstapay || 0,
        bank: settings.vaultBank || 0,
        paymob: (settings as any).vaultPaymob || 0,
        total: settings.vaultBalance || 0,
      },
    });
    if (entry.requiresApproval && !entry.isApproved) await notifyApproval(this.notifications, 'approval:vault:' + entry._id + ':pending', entry.txNo, 'vault:' + entry._id, { actorName: entry.employee, actionKey: 'vault', status: 'pending' });
    return entry;
  }

  /** Single vault entry by id. Returns null on a malformed id rather than throwing. */
  async findEntryById(id: string): Promise<VaultEntryDocument | null> {
    if (!id || !isValidObjectId(id)) return null;
    return this.vaultModel.findById(id).exec();
  }

  /**
   * Newest vault entry carrying `ref` (a transaction ref), optionally narrowed by `source`.
   * Read-only — used to attach the vault operation number to records created elsewhere, e.g. the
   * supplier-ledger refund row whose cash actually moved through a مرتجع مشتريات transaction.
   */
  async findLatestByRef(
    ref: string,
    source?: string,
    context?: DatabaseWriteContext,
  ): Promise<VaultEntryDocument | null> {
    if (!ref) return null;
    const query: Record<string, unknown> = { ref };
    if (source) query.source = source;
    return this.vaultModel
      .findOne(query, null, { sort: { createdAt: -1 } })
      .session(context?.session || null)
      .exec();
  }

  /**
   * Silent undo of ONE system entry by id — restores the segment balance and deletes the row,
   * exactly what deleteLastEntryByRef does for collections. Used by the Bosta settlement undo for
   * the shipping-outflow entry, which deleteLastEntryByRef cannot reach (it is not a تحصيل row).
   * ⚠ Not cancelEntry(): that rewrites the linked transaction's payStatus to «رفض».
   */
  async removeSystemEntryById(id: string): Promise<boolean> {
    if (!id || !isValidObjectId(id)) return false;
    const entry = await this.vaultModel.findById(id).exec();
    if (!entry) return false;
    this.assertReceiptEntryLocked(entry);
    const seg = entry.seg || resolveVaultSegmentFromPaymentMethod(entry.method || 'كاش');
    await this.settingsService.adjustVaultBalance(seg, -entry.amount);
    await entry.deleteOne();
    this.emit('vault:changed', { reason: 'system-undo', ref: entry.ref, txNo: entry.txNo });
    return true;
  }

  async deleteLastEntryByRef(ref: string): Promise<boolean> {
    try {
      const entry = await this.vaultModel.findOne(
        { ref, source: { $in: ['تحصيل', 'مشتريات'] } },
        null,
        { sort: { date: -1, createdAt: -1 } }
      ).exec();
      if (!entry) return false;

      // عكس الرصيد: المبلغ الذي أُضيف وقت التحصيل يُخصم الآن (والعكس)
      this.assertReceiptEntryLocked(entry);
      const seg = entry.seg || resolveVaultSegmentFromPaymentMethod(entry.method || 'كاش');
      await this.settingsService.adjustVaultBalance(seg, -entry.amount);

      await entry.deleteOne();
      return true;
    } catch (error) {
      return false;
    }
  }

  async addSystemEntry(
    amount: number,
    method: string,
    desc: string,
    date: string,
    source = '',
    ref = '',
    entityContext?: { customer?: string; supplier?: string; category?: string; itemCount?: number },
    employee = '',
    meta?: Record<string, unknown>,
    context?: DatabaseWriteContext,
  ): Promise<VaultEntryDocument> {
    if (typeof meta?.receiptId === 'string' && meta.receiptId) {
      return this.addReceiptEntry(amount, method, desc, date, source, ref, entityContext, employee, meta, context);
    }
    const seg = resolveVaultSegmentFromPaymentMethod(method);
    // Block any deduction if balance is insufficient
    if (amount < 0 && !segmentAllowsNegative(seg)) {
      const balance = context ? await this.getSegmentBalance(seg, context) : await this.getSegmentBalance(seg);
      if (balance + amount < 0) {
        const segLabel: Record<string, string> = VAULT_SEGMENT_LABEL;
        throw new BadRequestException(
          `رصيد ${segLabel[seg] || seg} غير كافٍ — الرصيد الحالي: ${balance} ج والمطلوب خصم: ${Math.abs(amount)} ج`
        );
      }
    }
    // Generate smart description and accounting justification
    const { desc: finalDesc, justification: accountingJustification } = generateVaultTexts(
      amount,
      method,
      desc,
      source,
      ref,
      entityContext,
    );

    const entityLabel = entityContext?.customer || entityContext?.supplier || '';
    const txNo = meta?.afterSalesId && meta?.afterSales ? `${ref}-${(meta.afterSales as Record<string, any>).kind === 'refund' ? 'RF' : (meta.afterSales as Record<string, any>).kind === 'collection' ? 'CL' : 'CR'}`
      : context ? await this.generateTxNo(source, context) : await this.generateTxNo(source);
    const settings = context ? await this.settingsService.adjustVaultBalance(seg, amount, context.session) : await this.settingsService.adjustVaultBalance(seg, amount);

    let created: VaultEntryDocument;
    try {
      const data = {
        date,
        desc: finalDesc,
        ...(typeof meta?.afterSalesId === 'string' ? { afterSalesId: meta.afterSalesId } : {}),
        ...(typeof meta?.complaintId === 'string' ? { complaintId: meta.complaintId } : {}),
        ...(meta?.afterSales ? { afterSales: meta.afterSales } : {}),
        amount,
        seg,
        method,
        source,
        ref,
        balCash: settings.vaultCash,
        balVodafone: settings.vaultVodafone,
        balInstapay: settings.vaultInstapay,
        balBank: settings.vaultBank,
      balPaymob: (settings as any).vaultPaymob || 0,
        balance: settings.vaultBalance,
        status: 'completed',
        transactionType: source,
        accountingJustification,
        entityLabel,
        employee: employee || '',
        txNo,
      };
      created = context ? (await this.vaultModel.create([data], { session: context.session }))[0] : await this.vaultModel.create(data);
    } catch (error) {
      // Receipt approval/refund can be retried after a rejected ledger write.
      // Undo only this delta, preserving any concurrent balance adjustments.
      if (!context) await this.settingsService.adjustVaultBalance(seg, -amount);
      throw error;
    }
    const emit = () => this.emit('vault:changed', {
      reason: 'system',
      amount,
      seg,
      source,
      ref,
      txNo,
      desc: finalDesc,
      entityLabel,
      employee: employee || '',
      balances: {
        cash: settings.vaultCash || 0,
        vodafone: settings.vaultVodafone || 0,
        instapay: settings.vaultInstapay || 0,
        bank: settings.vaultBank || 0,
        paymob: (settings as any).vaultPaymob || 0,
        total: settings.vaultBalance || 0,
      },
      ...(meta || {}),
    });
    if (context) context.afterCommit.push(emit); else emit();
    return created;
  }

  private async addReceiptEntry(amount: number, method: string, desc: string, date: string, source: string,
    ref: string, context: { customer?: string; supplier?: string; category?: string; itemCount?: number } | undefined,
    employee: string, meta: Record<string, unknown>, writeContext?: DatabaseWriteContext): Promise<VaultEntryDocument> {
    if (!Number.isFinite(amount) || amount === 0) throw new BadRequestException('مبلغ العربون غير صالح');
    const key = `receipt:${meta.receiptId}:${amount > 0 ? 'approve' : 'refund'}`;
    const seg = resolveVaultSegmentFromPaymentMethod(method);
    let entry = await sessionQuery(this.vaultModel.findOne({ idempotencyKey: key }), writeContext?.session).exec();
    if (!entry) {
      const texts = generateVaultTexts(amount, method, desc, source, ref, context);
      try {
        const data = { idempotencyKey:key, date, desc:texts.desc, amount, seg, method,
          source, ref, employee, txNo:await this.generateTxNo(source, writeContext), status:'pending', transactionType:source,
          accountingJustification:texts.justification, entityLabel:context?.customer || context?.supplier || '',
        };
        entry = writeContext ? (await this.vaultModel.create([data], { session: writeContext.session }))[0] : await this.vaultModel.create(data);
      } catch (error) {
        if ((error as any)?.code !== 11000 || writeContext) throw error;
        entry = await this.vaultModel.findOne({ idempotencyKey:key }).exec();
        if (!entry) throw error;
      }
    }
    if (entry.amount !== amount || entry.method !== method || entry.ref !== ref || entry.source !== source) {
      throw new BadRequestException('تم تسجيل عملية لهذا الإيصال ببيانات مختلفة — لا يمكن تغيير المبلغ أو الخزنة أثناء إعادة المحاولة');
    }
    if (entry.status === 'completed') return entry;
    if (entry.status !== 'pending') throw new BadRequestException('عملية العربون موقوفة — راجع سجل الخزنة');
    const settings = writeContext ? await this.settingsService.adjustReceiptVaultBalance(seg, amount, key, writeContext.session) : await this.settingsService.adjustReceiptVaultBalance(seg, amount, key);
    const completed = await this.vaultModel.findOneAndUpdate({ _id:entry._id, status:'pending' }, { $set: {
      status:'completed', balCash:settings.vaultCash, balVodafone:settings.vaultVodafone,
      balInstapay:settings.vaultInstapay, balBank:settings.vaultBank, balPaymob:(settings as any).vaultPaymob || 0, balance:settings.vaultBalance,
    } }, { new:true, ...(writeContext ? { session: writeContext.session } : {}) }).exec();
    const saved = completed || await sessionQuery(this.vaultModel.findById(entry._id), writeContext?.session).exec();
    if (!saved || saved.status !== 'completed') throw new BadRequestException('تسجيل العربون لم يكتمل — أعد المحاولة');
    if (completed) {
      const emit = () => this.emit('vault:changed', { reason:'receipt', amount, seg, source, ref, txNo:saved.txNo, ...meta });
      if (writeContext) writeContext.afterCommit.push(emit); else emit();
    }
    return saved;
  }

  async receiptOperationApplied(receiptId: string, operation: 'approve' | 'refund'): Promise<boolean> {
    return this.settingsService.hasReceiptVaultOperation(`receipt:${receiptId}:${operation}`);
  }

  async receiptOperationStarted(receiptId: string, operation: 'approve' | 'refund'): Promise<boolean> {
    return !!await this.vaultModel.exists({ idempotencyKey: `receipt:${receiptId}:${operation}` })
      || await this.receiptOperationApplied(receiptId, operation);
  }

  private assertReceiptEntryLocked(entry: VaultEntryDocument): void {
    if (entry.complaintId) throw new BadRequestException('حركة دفع مرتبطة بشكوى؛ لا يمكن تعديلها أو إلغاؤها من الخزنة منفردة');
    if (entry.afterSalesId) throw new BadRequestException('حركة مرتبطة بتسوية استرجاع أو استبدال؛ راجع ملف الطلب بدل تعديل الخزنة منفردة');
    if (entry.idempotencyKey?.startsWith('receipt:')) {
      throw new BadRequestException('حركة عربون مرتبطة بإيصال — استخدم إجراءات العربون في الطلب لضمان عدم تكرار الأموال');
    }
  }

  async getById(id: string): Promise<VaultEntryDocument> {
    const entry = await this.vaultModel.findById(id).exec();
    if (!entry) throw new NotFoundException('المعاملة غير موجودة');
    return entry;
  }

  async updateEntry(id: string, dto: UpdateVaultEntryDto, editor: string): Promise<VaultEntryDocument> {
    const entry = await this.getById(id);
    this.assertReceiptEntryLocked(entry);
    const changes: Record<string, { oldValue: unknown; newValue: unknown }> = {};

    // Track changes
    if (dto.desc !== undefined && dto.desc !== entry.desc) {
      changes.desc = { oldValue: entry.desc, newValue: dto.desc };
      entry.desc = dto.desc;
    }
    if (dto.notes !== undefined && dto.notes !== entry.notes) {
      changes.notes = { oldValue: entry.notes, newValue: dto.notes };
      entry.notes = dto.notes;
    }
    if (dto.status !== undefined && dto.status !== entry.status) {
      changes.status = { oldValue: entry.status, newValue: dto.status };
      entry.status = dto.status;
    }
    if (dto.frozenReason !== undefined && dto.frozenReason !== entry.frozenReason) {
      changes.frozenReason = { oldValue: entry.frozenReason, newValue: dto.frozenReason };
      entry.frozenReason = dto.frozenReason;
    }

    // Handle amount changes (adjust vault balance)
    if (dto.amount !== undefined && dto.amount !== entry.amount) {
      const amountDiff = dto.amount - entry.amount;
      changes.amount = { oldValue: entry.amount, newValue: dto.amount };

      // Only adjust if not frozen/cancelled
      if (entry.status !== 'frozen' && entry.status !== 'cancelled') {
        try {
          await this.settingsService.adjustVaultBalance(entry.seg, amountDiff);
          entry.amount = dto.amount;
        } catch (err) {
          throw new BadRequestException(`لا يمكن تعديل المبلغ: رصيد غير كافٍ`);
        }
      }
    }

    // Rebuild edit history if it doesn't exist
    if (!entry.editHistory) {
      entry.editHistory = [];
    }

    // Add edit record
    entry.editHistory.push({
      editor,
      editedAt: new Date().toISOString(),
      changes,
    });

    const saved = await entry.save();
    await notifyApproval(this.notifications, 'approval:vault:' + id + ':' + entry.editHistory?.[entry.editHistory.length - 1]?.editedAt, entry.txNo, 'vault:' + id, { actorName: editor, actionKey: 'vault', status: 'modified' });
    return saved;
  }

  async freezeEntry(id: string, reason: string, freezer: string): Promise<VaultEntryDocument> {
    const entry = await this.getById(id);
    this.assertReceiptEntryLocked(entry);
    if (entry.status === 'frozen') throw new BadRequestException('المعاملة مجمدة بالفعل');
    if (entry.status === 'cancelled') throw new BadRequestException('لا يمكن تجميد معاملة ملغاة');

    // إذا كانت المعاملة مكتملة (المبلغ دخل الخزنة)، نسترجع المبلغ
    if (entry.status === 'completed' && entry.amount !== 0) {
      try {
        await this.settingsService.adjustVaultBalance(entry.seg, -entry.amount);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        throw new BadRequestException(`فشل استرجاع المبلغ من الخزنة: ${errMsg}`);
      }
    }

    entry.status = 'frozen';
    entry.frozenReason = reason;
    if (!entry.editHistory) entry.editHistory = [];
    entry.editHistory.push({
      editor: freezer,
      editedAt: new Date().toISOString(),
      changes: { status: { oldValue: 'completed', newValue: 'frozen' }, reason: { oldValue: '', newValue: reason } },
    });
    const saved = await entry.save();

    // Sync status to original transaction
    await this.syncTransactionStatus(saved, 'frozen');

    return saved;
  }

  async unfreezeEntry(id: string, unfreezer: string): Promise<VaultEntryDocument> {
    const entry = await this.getById(id);
    this.assertReceiptEntryLocked(entry);
    if (entry.status !== 'frozen') throw new BadRequestException('المعاملة ليست مجمدة');

    // Check if the entry was 'completed' when it was frozen (by looking at editHistory)
    // We only restore balance if it was originally completed (and thus had balance adjusted when frozen)
    let wasCompletedBeforeFreeze = false;
    if (entry.editHistory && entry.editHistory.length > 0) {
      const freezeRecord = entry.editHistory.find(
        (h) => h.changes?.status?.newValue === 'frozen'
      );
      wasCompletedBeforeFreeze = freezeRecord?.changes?.status?.oldValue === 'completed';
    }

    // إعادة المبلغ للخزنة عند التحرير (فقط إذا كانت المعاملة مكتملة قبل التجميد)
    if (wasCompletedBeforeFreeze && entry.amount !== 0) {
      try {
        await this.settingsService.adjustVaultBalance(entry.seg, entry.amount);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        throw new BadRequestException(`فشل إعادة المبلغ للخزنة: ${errMsg}`);
      }
    }

    const oldFrozenReason = entry.frozenReason;
    entry.status = 'completed';
    entry.frozenReason = '';
    if (!entry.editHistory) entry.editHistory = [];
    entry.editHistory.push({
      editor: unfreezer,
      editedAt: new Date().toISOString(),
      changes: { status: { oldValue: 'frozen', newValue: 'completed' }, frozenReason: { oldValue: oldFrozenReason, newValue: '' } },
    });

    const saved = await entry.save();

    // Sync status to original transaction
    await this.syncTransactionStatus(saved, 'completed');

    return saved;
  }

  async cancelEntry(id: string, canceller: string, reason?: string): Promise<VaultEntryDocument> {
    const entry = await this.getById(id);
    this.assertReceiptEntryLocked(entry);
    if (entry.status === 'cancelled') throw new BadRequestException('المعاملة ملغاة بالفعل');

    const oldStatus = entry.status;
    entry.status = 'cancelled';
    if (reason) entry.notes = `ملغاة: ${reason}`;

    // Reverse amount if it was completed
    if (oldStatus === 'completed') {
      try {
        await this.settingsService.adjustVaultBalance(entry.seg, -entry.amount);
      } catch (err) {
        throw new BadRequestException('خطأ في استرجاع المبلغ');
      }
    }

    if (!entry.editHistory) entry.editHistory = [];
    entry.editHistory.push({
      editor: canceller,
      editedAt: new Date().toISOString(),
      changes: { status: { oldValue: oldStatus, newValue: 'cancelled' }, reason: { oldValue: '', newValue: reason || '' } },
    });
    const saved = await entry.save();

    // Sync status to original transaction
    await this.syncTransactionStatus(saved, 'cancelled');

    return saved;
  }

  async approveEntry(id: string, approver: string): Promise<VaultEntryDocument> {
    const entry = await this.getById(id);
    if (entry.isApproved) throw new BadRequestException('المعاملة موافق عليها بالفعل');

    entry.isApproved = true;
    entry.approvedBy = approver;
    if (!entry.editHistory) entry.editHistory = [];
    entry.editHistory.push({
      editor: approver,
      editedAt: new Date().toISOString(),
      changes: { isApproved: { oldValue: false, newValue: true } },
    });
    const saved = await entry.save();
    await notifyApproval(this.notifications, 'approval:vault:' + id + ':approved', entry.txNo, 'vault:' + id, { actorName: entry.employee, actionKey: 'vault', status: 'approved' });
    return saved;
  }

  async searchAndFilter(filters: {
    from?: string;
    to?: string;
    seg?: string;
    employee?: string;
    status?: string;
    transactionType?: string;
  }): Promise<VaultEntryDocument[]> {
    const query: Record<string, unknown> = {};

    if (filters.from || filters.to) {
      query.date = {};
      if (filters.from) (query.date as Record<string, string>).$gte = filters.from;
      if (filters.to) (query.date as Record<string, string>).$lte = filters.to;
    }
    if (filters.seg) query.seg = filters.seg;
    if (filters.employee) query.employee = filters.employee;
    if (filters.status) query.status = filters.status;
    if (filters.transactionType) query.transactionType = filters.transactionType;

    return this.vaultModel.find(query).sort({ createdAt: -1 }).exec();
  }

  async getStatistics(seg?: string): Promise<{
    totalIncome: number;
    totalExpense: number;
    totalTransactions: number;
    frozenTransactions: number;
    cancelledTransactions: number;
    pendingApprovals: number;
  }> {
    // Only count 'completed' entries for income/expense totals (exclude frozen & cancelled)
    const query: Record<string, unknown> = { status: 'completed' };
    if (seg) query.seg = seg;

    const entries = await this.vaultModel.find(query).exec();
    const totalIncome = entries.filter((e) => e.amount > 0).reduce((s, e) => s + e.amount, 0);
    const totalExpense = Math.abs(entries.filter((e) => e.amount < 0).reduce((s, e) => s + e.amount, 0));
    // Count frozen/cancelled separately since we only queried 'completed' above
    const frozenQuery: Record<string, unknown> = { status: 'frozen' };
    if (seg) frozenQuery.seg = seg;
    const frozenTransactions = await this.vaultModel.countDocuments(frozenQuery);
    const cancelledTransactions = await this.vaultModel.countDocuments({ status: 'cancelled' });
    const pendingApprovals = entries.filter((e) => e.requiresApproval && !e.isApproved).length;

    return {
      totalIncome,
      totalExpense,
      totalTransactions: entries.length,
      frozenTransactions,
      cancelledTransactions,
      pendingApprovals,
    };
  }

  async getAnalytics(days = 30, seg?: string): Promise<any> {
    const endDate = new Date();
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - days);

    const fromStr = startDate.toISOString().split('T')[0];
    const toStr = endDate.toISOString().split('T')[0];

    // Previous period for trend
    const prevEnd = new Date(startDate);
    prevEnd.setDate(prevEnd.getDate() - 1);
    const prevStart = new Date(prevEnd);
    prevStart.setDate(prevStart.getDate() - days);
    const prevFromStr = prevStart.toISOString().split('T')[0];
    const prevToStr = prevEnd.toISOString().split('T')[0];

    // Only count 'completed' entries for analytics (exclude frozen & cancelled)
    const query = { status: 'completed', ...(seg ? { seg } : {}) };
    // ⚠ Day-window bounds, not exact `$lte`: some entries store `date` as a full ISO
    //   timestamp, and those sort AFTER a bare date — so an exact bound dropped every
    //   timestamped entry on the last day. See date-window.util.ts.
    const currentEntries = await this.vaultModel
      .find({ ...query, date: dateWindowQuery(fromStr, toStr) })
      .exec();
    const prevEntries = await this.vaultModel
      .find({ ...query, date: dateWindowQuery(prevFromStr, prevToStr) })
      .exec();

    // Calculate metrics
    const currentNet = currentEntries.reduce((s, e) => s + e.amount, 0);
    const prevNet = prevEntries.reduce((s, e) => s + e.amount, 0);

    const dailyByDate: Record<string, number> = {};
    currentEntries.forEach((e) => {
      // ⚠ Bucket by the DAY, as in getCashflow below. Keying on the raw `date` split a
      //   timestamped entry into its own bucket, which inflated `daysWithEntries` (the divisor
      //   for dailyAverage) and could surface a raw ISO string as the bestDay/worstDay label.
      const day = dateOnly(e.date);
      dailyByDate[day] = (dailyByDate[day] || 0) + e.amount;
    });

    const daysWithEntries = Object.keys(dailyByDate).length || 1;
    const dailyAverage = currentNet / daysWithEntries;
    const cashVelocity = currentEntries.reduce((s, e) => s + Math.abs(e.amount), 0) / days;

    // Best and worst days
    let bestDay = { date: '', net: 0 };
    let worstDay = { date: '', net: 0 };
    Object.entries(dailyByDate).forEach(([date, net]) => {
      if (net > bestDay.net) bestDay = { date, net };
      if (net < worstDay.net) worstDay = { date, net };
    });

    // Trend
    const trendPct = prevNet !== 0 ? ((currentNet - prevNet) / Math.abs(prevNet)) * 100 : 0;
    const trendDirection = currentNet > prevNet ? 'up' : currentNet < prevNet ? 'down' : 'flat';

    // Module breakdown
    const moduleMap: Record<string, { totalIn: number; totalOut: number; count: number }> = {};
    currentEntries.forEach((e) => {
      const source = e.source || 'يدوي';
      if (!moduleMap[source]) {
        moduleMap[source] = { totalIn: 0, totalOut: 0, count: 0 };
      }
      moduleMap[source].count++;
      if (e.amount > 0) moduleMap[source].totalIn += e.amount;
      else moduleMap[source].totalOut += Math.abs(e.amount);
    });

    const totalAbsFlow = currentEntries.reduce((s, e) => s + Math.abs(e.amount), 0) || 1;
    const moduleBreakdown = Object.entries(moduleMap).map(([source, { totalIn, totalOut, count }]) => ({
      source,
      totalIn,
      totalOut,
      count,
      pct: (((totalIn + totalOut) / totalAbsFlow) * 100).toFixed(2),
    }));

    // Top entities
    const entityMap: Record<string, { total: number; count: number }> = {};
    currentEntries.forEach((e) => {
      const label = e.entityLabel || 'داخلي';
      if (label && label.length > 0) {
        if (!entityMap[label]) entityMap[label] = { total: 0, count: 0 };
        entityMap[label].total += Math.abs(e.amount);
        entityMap[label].count++;
      }
    });

    const topEntities = Object.entries(entityMap)
      .sort(([, a], [, b]) => b.total - a.total)
      .slice(0, 10)
      .map(([label, { total, count }]) => ({ entityLabel: label, total, count }));

    // Current balances
    const settings = await this.settingsService.getSettings();

    return {
      dailyAverage,
      monthlyNet: currentNet,
      lastMonthNet: prevNet,
      trendDirection,
      trendPct: Math.abs(trendPct).toFixed(1),
      bestDay,
      worstDay,
      cashVelocity,
      moduleBreakdown,
      topEntities,
      segmentBalances: {
        cash: settings.vaultCash || 0,
        vodafone: settings.vaultVodafone || 0,
        instapay: settings.vaultInstapay || 0,
        bank: settings.vaultBank || 0,
        paymob: (settings as any).vaultPaymob || 0,
        total: settings.vaultBalance || 0,
      },
    };
  }

  async getCashFlow(days = 30, seg?: string): Promise<any> {
    const endDate = new Date();
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - days);

    const fromStr = startDate.toISOString().split('T')[0];
    const toStr = endDate.toISOString().split('T')[0];

    // Only count 'completed' entries for cash flow (exclude frozen & cancelled)
    const query = { status: 'completed', ...(seg ? { seg } : {}) };
    const entries = await this.vaultModel
      .find({ ...query, date: dateWindowQuery(fromStr, toStr) })
      .exec();

    // Build daily aggregates
    const dailyByDate: Record<string, { inflow: number; outflow: number }> = {};
    entries.forEach((e) => {
      // ⚠ Bucket by the DAY. Keying on the raw `date` gave a timestamped entry its own bucket
      //   ('2026-08-13T15:21:01.188Z'), which no day key below ever matches — so its amount
      //   vanished from the chart even once the query above included it.
      const day = dateOnly(e.date);
      if (!dailyByDate[day]) {
        dailyByDate[day] = { inflow: 0, outflow: 0 };
      }
      if (e.amount > 0) dailyByDate[day].inflow += e.amount;
      else dailyByDate[day].outflow += Math.abs(e.amount);
    });

    // Fill missing days
    const allDates = [];
    for (let i = 0; i < days; i++) {
      const d = new Date(startDate);
      d.setDate(d.getDate() + i);
      const dateStr = d.toISOString().split('T')[0];
      allDates.push(dateStr);
      if (!dailyByDate[dateStr]) {
        dailyByDate[dateStr] = { inflow: 0, outflow: 0 };
      }
    }

    // Build output arrays
    const labels = allDates;
    const inflow = allDates.map((d) => dailyByDate[d].inflow);
    const outflow = allDates.map((d) => dailyByDate[d].outflow);
    const net = allDates.map((d) => dailyByDate[d].inflow - dailyByDate[d].outflow);

    // Running balance
    let cumulative = 0;
    const runningBalance = net.map((n) => {
      cumulative += n;
      return cumulative;
    });

    return {
      labels,
      inflow,
      outflow,
      net,
      runningBalance,
    };
  }
}
