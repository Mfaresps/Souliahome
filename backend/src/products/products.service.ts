import { notifyApproval } from '../notifications/admin-events';
import { randomInt } from 'node:crypto';
import { NotificationsService } from '../notifications/notifications.service';
import { Inject as PushInject, Optional as PushOptional } from '@nestjs/common';
import { Injectable, NotFoundException, ConflictException, BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, isValidObjectId, ClientSession, Types } from 'mongoose';
import { Product, ProductDocument } from './schemas/product.schema';
import { Transaction, TransactionDocument } from '../transactions/schemas/transaction.schema';
import {
  CollectionProduct,
  CollectionProductDocument,
} from '../collections/schemas/collection-product.schema';
import { CreateProductDto, UpdateProductDto } from './dto/product.dto';
import { PresenceGateway } from '../auth/presence.gateway';
import { MentionsService } from '../mentions/mentions.service';
import { isDuplicateProductKey, productCodePrefix } from './product-code.util';
import { setPrimarySupplier } from '../suppliers/primary-supplier.util';
import { offersOverlap, offerStatusOn, PriceOffer } from '../shared/price-offer.util';
import { cairoToday } from '../transactions/sales-overview';
import { cleanProductPacking } from '../shared/packaging.util';

@Injectable()
export class ProductsService {
  @PushOptional() @PushInject(NotificationsService) private readonly notifications?: NotificationsService;
  constructor(
    @InjectModel(Product.name)
    private readonly productModel: Model<ProductDocument>,
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    @InjectModel(CollectionProduct.name)
    private readonly collectionProductModel: Model<CollectionProductDocument>,
    private readonly presence: PresenceGateway,
    private readonly mentionsService: MentionsService,
  ) {}

  private async validateStorageLocation(id?: string): Promise<void> {
    if (!id) return;
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('موقع التخزين غير صالح');
    const level = await this.productModel.db.collection('warehouselayoutnodes').findOne({ _id: new Types.ObjectId(id), kind: 'level' });
    if (!level) throw new BadRequestException('المستوى المحدد غير موجود');
    const rack = level.parentId && await this.productModel.db.collection('warehouselayoutnodes').findOne({ _id: level.parentId, kind: 'rack', warehouseCode: level.warehouseCode });
    const zone = rack?.parentId && await this.productModel.db.collection('warehouselayoutnodes').findOne({ _id: rack.parentId, kind: 'zone', warehouseCode: level.warehouseCode });
    if (!rack || !zone || !await this.productModel.db.collection('warehouses').findOne({ code: level.warehouseCode, active: { $ne: false } })) throw new BadRequestException('مسار موقع التخزين غير مكتمل');
  }

  private emit(event: string, payload: unknown): void {
    try { this.presence?.emitEvent(event, payload); } catch { /* swallow */ }
  }

  /** Suggestions are checked against the database; the unique index decides write races. */
  async suggestProductCode(name: string, exclude = ''): Promise<string> {
    const prefix = productCodePrefix(name);
    if (!prefix) throw new BadRequestException('اكتب اسم الصنف أولًا لتوليد SKU');
    for (let attempt = 0; attempt < 50; attempt++) {
      const code = `${prefix}-${randomInt(100000, 1000000)}`;
      if (code === exclude) continue;
      if (!await this.productModel.findOne({ code }).exec()) return code;
    }
    throw new ConflictException('تعذر تخصيص SKU فريد — حاول مرة أخرى');
  }

  /** Read-only prerequisite: never create/sync indexes from this write path. */
  private async assertSkuUniqueIndex(): Promise<void> {
    try {
      const indexes = await this.productModel.collection.indexes();
      if (indexes.some(index => index.unique && !index.sparse && !index.partialFilterExpression &&
        Object.keys(index.key).length === 1 && index.key.code === 1)) return;
    } catch { /* Missing collection/index or denied inspection must fail closed. */ }
    throw new ServiceUnavailableException('تعذر التحقق من فهرس SKU الفريد — راجع فهارس المنتجات قبل الإضافة أو الاستيراد');
  }

  private assertSkuUnchanged(product: { code: string }, patch: Record<string, unknown>): void {
    // Compare exactly: legacy whitespace/case must never be normalized by an unrelated edit.
    if (Object.prototype.hasOwnProperty.call(patch, 'code') && patch.code !== product.code) {
      throw new BadRequestException('لا يمكن تغيير SKU بعد إنشاء الصنف');
    }
  }

  private rethrowProductConflict(error: unknown): never {
    if (isDuplicateProductKey(error, 'name')) throw new ConflictException('الاسم موجود بالفعل');
    if (isDuplicateProductKey(error, 'code')) throw new ConflictException('الكود موجود بالفعل');
    throw error;
  }

  private async syncCollectionLink(
    productId: string,
    collectionId: string | null | undefined,
    actor: string,
  ): Promise<void> {
    await this.collectionProductModel.deleteMany({ productId }).exec();
    if (collectionId) {
      await this.collectionProductModel.create({
        collectionId,
        productId,
        addedBy: actor,
        addedAt: new Date().toISOString(),
      });
    }
  }

  private async logActivity(
    productId: string,
    action: string,
    detail: string,
    by: string,
    changes?: { field: string; label: string; oldValue: unknown; newValue: unknown }[],
  ): Promise<void> {
    await this.productModel
      .findByIdAndUpdate(productId, {
        $push: {
          activityLog: { action, detail, changes: changes || [], by, at: new Date().toISOString() },
        },
      })
      .exec();
  }

  async findAll(session?: ClientSession): Promise<ProductDocument[]> {
    const query = this.productModel.find().sort({ code: 1 });
    if (session) query.session(session);
    return query.exec();
  }

  async findById(id: string): Promise<ProductDocument> {
    const product = await this.productModel.findById(id).exec();
    if (!product) {
      throw new NotFoundException('الصنف غير موجود');
    }
    return product;
  }

  async findByCode(code: string): Promise<ProductDocument | null> {
    return this.productModel.findOne({ code }).exec();
  }

  async findByName(name: string): Promise<ProductDocument | null> {
    return this.productModel.findOne({ name }).exec();
  }

  /**
   * خانة «المورد» في الكارت = المورد الأساسي: بتتكتب في جدول أسعار الموردين (مصدر واحد —
   * suppliers/primary-supplier.util.ts) والاسم على المنتج نسخة منه. الصنف اتحفظ خلاص، فالفشل
   * هنا بيتسجل ومابيرجّعش خطأ.
   */
  private async syncPrimarySupplier(product: any, supplier: unknown, actor: string): Promise<void> {
    if (!product?._id) return;
    try {
      const r = await setPrimarySupplier(this.productModel.db, String(product._id), { name: String(supplier ?? '') }, actor || 'النظام');
      if (typeof product.set === 'function') product.set({ supplier: r.supplier, supplierId: r.supplierId });
      else Object.assign(product, { supplier: r.supplier, supplierId: r.supplierId });
    } catch (e: any) {
      console.error(`[products] primary supplier sync failed for ${product._id}: ${e?.message || e}`);
    }
  }

  // ── عروض أسعار البيع (shared/price-offer.util.ts) ────────────────────────────────────────
  /** عروض المنتج: الجاري والقادم الأول، بعدهم المنتهي — الأحدث أولًا. */
  async listOffers(id: string): Promise<Array<PriceOffer & { status: string }>> {
    if (!isValidObjectId(id)) throw new BadRequestException('الصنف غير صالح');
    const p: any = await this.productModel.findById(id, { priceOffers: 1 }).lean().exec();
    if (!p) throw new NotFoundException('الصنف غير موجود');
    const today = cairoToday();
    const rank = { active: 0, upcoming: 1, ended: 2, cancelled: 3 } as Record<string, number>;
    return ((p.priceOffers || []) as PriceOffer[]).map((o) => ({
      ...o,
      status: offerStatusOn(o, today),
    })).sort((a, b) => rank[a.status] - rank[b.status] || String(b.from).localeCompare(String(a.from)));
  }

  /**
   * كل العروض على كل الأصناف (صفحة العروض والخصومات): العرض + بيانات الصنف اللي محتاجها الجدول.
   * نفس قاعدة الحالة بتاعة listOffers بالظبط — لو اختلفوا الصفحة وكارت الصنف هيقولوا حاجتين.
   */
  async listAllOffers() {
    const today = cairoToday();
    const docs: any[] = await this.productModel
      .find({ 'priceOffers.0': { $exists: true } }, { name: 1, code: 1, sellPrice: 1, imageUrl: 1, priceOffers: 1, isActive: 1 })
      .lean().exec();
    const rows: any[] = [];
    for (const p of docs) {
      for (const o of (p.priceOffers || []) as PriceOffer[]) {
        rows.push({
          ...o,
          status: offerStatusOn(o, today),
          productId: String(p._id), productName: p.name || '', productCode: p.code || '',
          productImage: p.imageUrl || '', basePrice: Number(p.sellPrice) || 0,
        });
      }
    }
    const rank = { active: 0, upcoming: 1, ended: 2, cancelled: 3 } as Record<string, number>;
    rows.sort((a, b) => rank[a.status] - rank[b.status] || String(b.from).localeCompare(String(a.from)));
    return { today, rows };
  }

  /**
   * عرض جديد. ⚠ السعر الأساسي (`sellPrice`) مابيتغيّرش — العرض بيغطّيه في أيامه بس.
   * قواعد: السعر أقل من السعر الأساسي، التاريخين صح ومن ≤ إلى، النهاية مش في الماضي، مفيش تداخل
   * مع عرض تاني شغال أو جاي، والسبب مطلوب (بيتسجل في سجل الصنف).
   */
  async addOffer(id: string, body: { price?: unknown; from?: unknown; to?: unknown; reason?: unknown }, by: string) {
    if (!isValidObjectId(id)) throw new BadRequestException('الصنف غير صالح');
    const price = Math.round(Number(body?.price) * 100) / 100;
    const from = String(body?.from || '').trim(), to = String(body?.to || '').trim();
    const reason = String(body?.reason || '').trim().slice(0, 200);
    const day = /^\d{4}-\d{2}-\d{2}$/;
    if (!Number.isFinite(price) || price <= 0) throw new BadRequestException('سعر العرض لازم يكون أكبر من صفر');
    if (!day.test(from) || !day.test(to) || from > to) throw new BadRequestException('تواريخ العرض غير صحيحة — «من» لازم تكون قبل أو نفس «إلى»');
    if (to < cairoToday()) throw new BadRequestException('نهاية العرض في الماضي');
    if (reason.length < 2) throw new BadRequestException('سبب العرض مطلوب');
    const p: any = await this.productModel.findById(id, { sellPrice: 1, priceOffers: 1, name: 1 }).lean().exec();
    if (!p) throw new NotFoundException('الصنف غير موجود');
    if (!(price < Number(p.sellPrice))) throw new BadRequestException(`سعر العرض لازم يكون أقل من السعر الأساسي (${p.sellPrice})`);
    const clash = ((p.priceOffers || []) as PriceOffer[]).find((o) => !o.cancelled && o.to >= cairoToday() && !(o.endedOn && o.endedOn <= cairoToday()) && offersOverlap(o, { from, to }));
    if (clash) throw new ConflictException(`في عرض تاني في نفس الفترة (${clash.from} → ${clash.to}) — اوقفه الأول أو اختار أيام تانية`);
    const offer: PriceOffer = { id: new Types.ObjectId().toHexString(), price, from, to, reason, by, createdAt: new Date().toISOString(), endedAt: null };
    // ⚠ The write re-checks the list it read, so two offers saved at the same moment cannot both land.
    // A product that never had an offer has no field at all — `priceOffers: []` would not match it.
    const unchanged = (p.priceOffers || []).length
      ? { priceOffers: p.priceOffers }
      : { $or: [{ priceOffers: { $exists: false } }, { priceOffers: { $size: 0 } }] };
    const res = await this.productModel.updateOne({ _id: id, ...unchanged }, { $push: { priceOffers: offer } }).exec();
    if (!res.modifiedCount) throw new ConflictException('عروض الصنف اتغيّرت أثناء الحفظ — حدّث الصفحة وحاول تاني');
    await this.logActivity(id, 'عرض سعر', `${price} من ${from} إلى ${to} — ${reason}`, by);
    this.emit('product:changed', { action: 'offer', productId: id });
    return offer;
  }

  /**
   * تعديل عرض شغال أو جاي: السعر، النهاية، السبب — وكمان البداية لو لسه مابدأش.
   * ⚠ عرض شغال مابيتغيّرش بدايته: أيامه اللي فاتت اتباع فيها بسعره، وتحريكها يخلّي سجله يكدب.
   * التعديل بيأثر على البيعات الجاية بس — كل بيعة اتسجل عليها سعرها ومصدره. عرض خلص أو اتلغى مابيتعدّلش.
   */
  async updateOffer(id: string, offerId: string, body: { price?: unknown; from?: unknown; to?: unknown; reason?: unknown }, by: string) {
    if (!isValidObjectId(id)) throw new BadRequestException('الصنف غير صالح');
    const p: any = await this.productModel.findById(id, { sellPrice: 1, priceOffers: 1 }).lean().exec();
    if (!p) throw new NotFoundException('الصنف غير موجود');
    const offers = (p.priceOffers || []) as PriceOffer[];
    const o = offers.find((x) => x.id === offerId);
    const today = cairoToday();
    if (!o || o.cancelled) throw new NotFoundException('العرض غير موجود');
    if (o.to < today || (o.endedOn && o.endedOn <= today)) throw new BadRequestException('العرض خلص — اعمل عرض جديد بدل ما تعدّله');
    const started = o.from <= today;
    const price = body?.price !== undefined ? Math.round(Number(body.price) * 100) / 100 : o.price;
    const from = body?.from !== undefined ? String(body.from).trim() : o.from;
    const to = body?.to !== undefined ? String(body.to).trim() : o.to;
    const reason = body?.reason !== undefined ? String(body.reason).trim().slice(0, 200) : String(o.reason || '');
    const day = /^\d{4}-\d{2}-\d{2}$/;
    if (started && from !== o.from) throw new BadRequestException('العرض بدأ بالفعل — بدايته مابتتغيّرش');
    if (!Number.isFinite(price) || price <= 0) throw new BadRequestException('سعر العرض لازم يكون أكبر من صفر');
    if (!day.test(from) || !day.test(to) || from > to) throw new BadRequestException('تواريخ العرض غير صحيحة — «من» لازم تكون قبل أو نفس «إلى»');
    if (to < today) throw new BadRequestException('نهاية العرض في الماضي');
    if (reason.length < 2) throw new BadRequestException('سبب العرض مطلوب');
    if (!(price < Number(p.sellPrice))) throw new BadRequestException(`سعر العرض لازم يكون أقل من السعر الأساسي (${p.sellPrice})`);
    const clash = offers.find((x) => x.id !== offerId && !x.cancelled && x.to >= today && !(x.endedOn && x.endedOn <= today) && offersOverlap(x, { from, to }));
    if (clash) throw new ConflictException(`في عرض تاني في نفس الفترة (${clash.from} → ${clash.to})`);
    const changes: string[] = [];
    if (price !== o.price) changes.push(`السعر ${o.price} ← ${price}`);
    if (from !== o.from) changes.push(`البداية ${o.from} ← ${from}`);
    if (to !== o.to) changes.push(`النهاية ${o.to} ← ${to}`);
    if (reason !== String(o.reason || '')) changes.push(`السبب «${o.reason || ''}» ← «${reason}»`);
    if (!changes.length) return o;
    const next: PriceOffer = { ...o, price, from, to, reason, editedAt: new Date().toISOString(), editedBy: by } as PriceOffer;
    const res = await this.productModel.updateOne({ _id: id, priceOffers: offers }, { $set: { priceOffers: offers.map((x) => (x.id === offerId ? next : x)) } }).exec();
    if (!res.modifiedCount) throw new ConflictException('عروض الصنف اتغيّرت أثناء الحفظ — حدّث الصفحة وحاول تاني');
    await this.logActivity(id, 'تعديل عرض سعر', changes.join(' · '), by);
    this.emit('product:changed', { action: 'offer', productId: id });
    return next;
  }

  /** إيقاف عرض بدري: مابيطبّقش من النهارده (`endedOn`)، والبيعات اللي اتعملت بسعره قبل كده تفضل زي ما هي.
   *  عرض لسه مابدأش بيتلغي. */
  async endOffer(id: string, offerId: string, by: string) {
    if (!isValidObjectId(id)) throw new BadRequestException('الصنف غير صالح');
    const p: any = await this.productModel.findById(id, { priceOffers: 1 }).lean().exec();
    if (!p) throw new NotFoundException('الصنف غير موجود');
    const offers = (p.priceOffers || []) as PriceOffer[];
    const o = offers.find((x) => x.id === offerId);
    if (!o || o.cancelled) throw new NotFoundException('العرض غير موجود');
    const today = cairoToday();
    if (o.to < today || (o.endedOn && o.endedOn <= today)) throw new BadRequestException('العرض خلص بالفعل');
    const now = new Date().toISOString();
    const next: PriceOffer = o.from > today
      ? { ...o, cancelled: true, endedAt: now, endedBy: by }
      : { ...o, endedOn: today, endedAt: now, endedBy: by };
    const res = await this.productModel.updateOne({ _id: id, priceOffers: offers }, { $set: { priceOffers: offers.map((x) => (x.id === offerId ? next : x)) } }).exec();
    if (!res.modifiedCount) throw new ConflictException('عروض الصنف اتغيّرت أثناء الحفظ — حدّث الصفحة وحاول تاني');
    await this.logActivity(id, next.cancelled ? 'إلغاء عرض سعر' : 'إيقاف عرض سعر', `${o.price} (${o.from} → ${o.to})`, by);
    this.emit('product:changed', { action: 'offer', productId: id });
    return next;
  }

  async create(dto: CreateProductDto, actor = ''): Promise<ProductDocument> {
    await this.validateStorageLocation(dto.storageLocationId);
    const name = String(dto.name || '').trim();
    const nameConflict = await this.findByName(name);
    if (nameConflict) {
      throw new ConflictException('الاسم موجود بالفعل');
    }

    let code = String(dto.code || '').trim();
    const generated = !code;
    if (!generated) {
      const codeConflict = await this.findByCode(code);
      if (codeConflict) {
        throw new ConflictException('الكود موجود بالفعل');
      }
    }

    const openingBalance = Math.max(
      0,
      Math.floor(Number(dto.openingBalance ?? 0)),
    );
    await this.assertSkuUniqueIndex();
    let created: ProductDocument | undefined;
    for (let attempt = 0; attempt < 50; attempt++) {
      if (generated) code = await this.suggestProductCode(name);
      try {
        created = await this.productModel.create({ ...dto, code, name, openingBalance, packing: cleanProductPacking(dto.packing), createdBy: actor });
        break;
      } catch (error) {
        // The database unique index arbitrates across processes. Never retry name/other failures.
        if (generated && isDuplicateProductKey(error, 'code')) continue;
        this.rethrowProductConflict(error);
      }
    }
    if (!created) throw new ConflictException('تعذر تخصيص SKU بسبب طلبات متزامنة كثيرة — حاول مرة أخرى');

    if (dto.collectionId) {
      await this.syncCollectionLink(created._id.toString(), dto.collectionId, actor);
    }
    if (String(dto.supplier || '').trim()) await this.syncPrimarySupplier(created, dto.supplier, actor);

    this.emit('product:changed', { action: 'created', product: created });
    this.emit('inventory:changed', { reason: 'product:created', code });
    return created;
  }

  async update(
    id: string,
    dto: UpdateProductDto,
    actor = '',
  ): Promise<ProductDocument> {
    await this.validateStorageLocation(dto.storageLocationId);
    if (!isValidObjectId(id)) throw new BadRequestException(`معرّف الصنف غير صالح: "${id}"`);
    const patch: Record<string, unknown> = { ...dto };
    if (dto.packing !== undefined) patch.packing = cleanProductPacking(dto.packing);

    const current = await this.productModel.findById(id).exec();
    if (!current) throw new NotFoundException('الصنف غير موجود');

    this.assertSkuUnchanged(current, patch);
    delete patch.code; // Older clients may echo the unchanged SKU. Do not write it.

    let oldName: string | undefined;
    let newName: string | undefined;
    if (dto.name !== undefined) {
      newName = String(dto.name).trim();
      const conflict = await this.productModel.findOne({ name: newName, _id: { $ne: id } }).exec();
      if (conflict) throw new ConflictException('الاسم موجود بالفعل');
      if (current.name !== newName) oldName = current.name;
      patch.name = newName;
    }

    if (dto.openingBalance !== undefined) {
      patch.openingBalance = Math.max(0, Math.floor(Number(dto.openingBalance)));
    }

    const TRACKED_LABELS: Record<string, string> = {
      name: 'الاسم',
      code: 'الكود',
      sellPrice: 'سعر البيع',
      buyPrice: 'سعر الشراء',
      minStock: 'الحد الأدنى',
      openingBalance: 'الرصيد الافتتاحي',
      supplier: 'المورد',
      imageUrl: 'رابط الصورة',
      images: 'صور إضافية',
      categoryId: 'التصنيف',
      collectionId: 'المجموعة',
      storageLocationId: 'موقع التخزين',
      isActive: 'الحالة (مفعّل)',
      description: 'الوصف',
      colors: 'الألوان',
      features: 'المميزات',
      isPattern: 'نقشة',
      pattern: 'اسم النقشة',
      material: 'الخامة',
      sizeType: 'نوع المقاس',
      size: 'المقاس',
      dimensions: 'الأبعاد',
      packing: 'بيانات التغليف',
      tags: 'الوسوم',
    };
    // Use `patch` (already trimmed/normalized for name/code/openingBalance above), not the raw
    // `dto`, so whitespace-only edits don't produce spurious "changed" log entries.
    const changedFields = Object.keys(TRACKED_LABELS).filter((f) => {
      const newVal = patch[f];
      if (newVal === undefined) return false;
      const oldVal = (current as unknown as Record<string, unknown>)[f];
      return JSON.stringify(oldVal ?? null) !== JSON.stringify(newVal ?? null);
    });

    const product = await this.productModel.findByIdAndUpdate(id, patch, { new: true }).exec();
    if (!product) throw new NotFoundException('الصنف غير موجود');
    if (dto.supplier !== undefined) await this.syncPrimarySupplier(product, dto.supplier, actor);

    if (changedFields.length) {
      const changes = changedFields.map((f) => ({
        field: f,
        label: TRACKED_LABELS[f],
        oldValue: (current as unknown as Record<string, unknown>)[f] ?? null,
        newValue: patch[f] ?? null,
      }));
      const detail = changedFields.map((f) => TRACKED_LABELS[f]).join('، ');
      await this.logActivity(id, 'تعديل بيانات الصنف', `تم تحديث: ${detail}`, actor, changes);
    }

    if (dto.collectionId !== undefined) {
      await this.syncCollectionLink(id, dto.collectionId || null, actor);
    }

    this.emit('product:changed', { action: 'updated', product });
    this.emit('inventory:changed', { reason: 'product:updated', code: product.code });

    // Preserve existing name display synchronization, without changing historical identifiers.
    if (oldName) {
      await this.syncTransactionItemRefs(id, oldName, product.name, undefined, product.code);
    }

    return product;
  }

  async syncTransactionItemRefs(
    productId: string,
    oldName: string | undefined,
    newName: string,
    oldCode: string | undefined,
    newCode: string,
  ): Promise<number> {
    if (oldCode !== undefined && oldCode !== newCode) {
      throw new BadRequestException('لا يمكن تغيير SKU بعد إنشاء الصنف');
    }
    // Match items by productId, or by old name, or by old code
    const orClauses: object[] = [{ 'items.productId': productId }];
    if (oldName) orClauses.push({ 'items.name': oldName });
    if (oldCode) orClauses.push({ 'items.code': oldCode });

    const txDocs = await this.transactionModel.find({ $or: orClauses }).exec();
    let modifiedCount = 0;

    for (const tx of txDocs) {
      let changed = false;
      for (const item of tx.items as unknown as Array<Record<string, unknown>>) {
        const matchById = item['productId'] === productId;
        const matchByOldName = oldName && item['name'] === oldName;
        const matchByOldCode = oldCode && item['code'] === oldCode;
        if (matchById || matchByOldName || matchByOldCode) {
          if (item['name'] !== newName) { item['name'] = newName; changed = true; }
          // Name edits retain their existing display synchronization, but never rewrite
          // historical SKU/productId references (including unmatched legacy lines).
        }
      }
      if (changed) {
        tx.markModified('items');
        await tx.save();
        modifiedCount++;
      }
    }

    this.emit('product:name-synced', { oldName, newName, oldCode, newCode, productId, modifiedCount });
    return modifiedCount;
  }

  /** @deprecated Use syncTransactionItemRefs */
  async syncTransactionItemNames(oldName: string, newName: string, code: string): Promise<number> {
    return this.syncTransactionItemRefs('', oldName, newName, undefined, code);
  }

  async remove(id: string): Promise<void> {
    const result = await this.productModel.findByIdAndDelete(id).exec();
    if (!result) {
      throw new NotFoundException('الصنف غير موجود');
    }
    this.emit('product:changed', { action: 'deleted', id });
    this.emit('inventory:changed', { reason: 'product:deleted', id });
  }

  async countProducts(): Promise<number> {
    return this.productModel.countDocuments().exec();
  }

  async bulkUpdate(
    ids: string[],
    fields: {
      sellPrice?: number;
      buyPrice?: number;
      minStock?: number;
      openingBalance?: number;
      supplier?: string;
    },
  ): Promise<number> {
    if (Object.prototype.hasOwnProperty.call(fields, 'code')) {
      throw new BadRequestException('لا يمكن تغيير SKU بالتعديل الجماعي');
    }
    const update: Record<string, number | string> = {};
    if (fields.sellPrice !== undefined && fields.sellPrice >= 0)
      update.sellPrice = fields.sellPrice;
    if (fields.buyPrice !== undefined && fields.buyPrice >= 0)
      update.buyPrice = fields.buyPrice;
    if (fields.minStock !== undefined && fields.minStock >= 0)
      update.minStock = fields.minStock;
    if (fields.openingBalance !== undefined && fields.openingBalance >= 0) {
      update.openingBalance = Math.max(
        0,
        Math.floor(Number(fields.openingBalance)),
      );
    }
    if (fields.supplier !== undefined) update.supplier = fields.supplier;
    if (!Object.keys(update).length) return 0;
    const result = await this.productModel
      .updateMany({ _id: { $in: ids } }, update)
      .exec();
    
    if (fields.supplier !== undefined) {
      for (const pid of ids) await this.syncPrimarySupplier({ _id: pid }, fields.supplier, 'تعديل جماعي');
    }
    if (result.modifiedCount > 0) {
      this.emit('product:changed', { action: 'bulk-updated', ids, count: result.modifiedCount });
      this.emit('inventory:changed', { reason: 'product:bulk-updated', ids, count: result.modifiedCount });
    }
    
    return result.modifiedCount;
  }

  async bulkDelete(ids: string[]): Promise<number> {
    const result = await this.productModel
      .deleteMany({ _id: { $in: ids } })
      .exec();

    if (result.deletedCount > 0) {
      this.emit('product:changed', { action: 'bulk-deleted', ids, count: result.deletedCount });
      this.emit('inventory:changed', { reason: 'product:bulk-deleted', ids, count: result.deletedCount });
    }

    return result.deletedCount;
  }

  async batchDeleteByCodes(codes: string[]): Promise<number> {
    const result = await this.productModel
      .deleteMany({ code: { $in: codes } })
      .exec();

    if (result.deletedCount > 0) {
      this.emit('product:changed', { action: 'batch-deleted-by-code', codes, count: result.deletedCount });
      this.emit('inventory:changed', { reason: 'product:batch-deleted', codes, count: result.deletedCount });
    }

    return result.deletedCount;
  }

  /**
   * Backfill productId on all transaction items and sync name/code from current product data.
   * Price is intentionally NOT updated to preserve historical accuracy.
   */
  async syncProductRefs(): Promise<{ txUpdated: number; itemsPatched: number }> {
    const products = await this.productModel.find().exec();
    let txUpdated = 0;
    let itemsPatched = 0;

    for (const product of products) {
      const pid = String(product._id);
      const currentCode = product.code;
      const currentName = product.name;

      // Find transactions that have items matching this product by code or name but missing/wrong productId
      const txDocs = await this.transactionModel.find({
        $or: [
          { 'items.code': currentCode },
          { 'items.name': currentName },
          { 'items.productId': pid },
        ],
      }).exec();

      for (const tx of txDocs) {
        let changed = false;
        for (const item of tx.items as unknown as Array<Record<string, unknown>>) {
          if (item['code'] === currentCode || item['name'] === currentName || item['productId'] === pid) {
            if (item['productId'] !== pid) { item['productId'] = pid; changed = true; itemsPatched++; }
            if (item['name'] !== currentName) { item['name'] = currentName; changed = true; }
            if (item['code'] !== currentCode) { item['code'] = currentCode; changed = true; }
          }
        }
        if (changed) {
          tx.markModified('items');
          await tx.save();
          txUpdated++;
        }
      }
    }

    this.emit('product:refs-synced', { txUpdated, itemsPatched });
    return { txUpdated, itemsPatched };
  }

  async requestProductEdit(
    id: string,
    dto: {
      requestedBy: string;
      requestedById?: string;
      requestedByUsername?: string;
      changes: Record<string, unknown>;
    },
  ): Promise<ProductDocument> {
    const product = await this.productModel.findById(id).exec();
    if (!product) throw new NotFoundException('الصنف غير موجود');
    this.assertSkuUnchanged(product, dto.changes);
    if (dto.changes && dto.changes.packing !== undefined) dto.changes = { ...dto.changes, packing: cleanProductPacking(dto.changes.packing) };
    if (product.editRequest && product.editRequest.status === 'معلق') {
      throw new BadRequestException('يوجد طلب تعديل معلق بالفعل لهذا الصنف');
    }

    const FIELD_LABELS: Record<string, string> = {
      sellPrice: 'سعر البيع',
      buyPrice: 'سعر الشراء',
      minStock: 'الحد الأدنى',
      openingBalance: 'الرصيد الافتتاحي',
      supplier: 'المورد',
      name: 'الاسم',
      code: 'الكود',
      imageUrl: 'رابط الصورة',
      images: 'صور إضافية',
      categoryId: 'التصنيف',
      collectionId: 'المجموعة',
      storageLocationId: 'موقع التخزين',
      isActive: 'الحالة (مفعّل)',
      description: 'الوصف',
      colors: 'الألوان',
      features: 'المميزات',
      isPattern: 'نقشة',
      pattern: 'اسم النقشة',
      material: 'الخامة',
      sizeType: 'نوع المقاس',
      size: 'المقاس',
      dimensions: 'الأبعاد',
      packing: 'بيانات التغليف',
      tags: 'الوسوم',
    };

    const changes = Object.entries(dto.changes)
      .filter(([field]) => field !== 'code' && FIELD_LABELS[field] !== undefined)
      .map(([field, newValue]) => ({
        field,
        label: FIELD_LABELS[field] || field,
        oldValue: (product as unknown as Record<string, unknown>)[field],
        newValue,
      }));

    if (!changes.length) throw new BadRequestException('لا توجد تغييرات مطلوبة');

    product.editRequest = {
      requestedBy: dto.requestedBy,
      requestedById: dto.requestedById,
      requestedByUsername: dto.requestedByUsername,
      requestedAt: new Date().toISOString(),
      status: 'معلق',
      changes,
    } as typeof product.editRequest;
    product.markModified('editRequest');
    await product.save();

    this.emit('product:changed', { action: 'edit-requested', id });
    await notifyApproval(this.notifications, 'approval:product:' + id + ':' + product.editRequest?.requestedAt + ':pending', product.code, 'product:' + id, { actorName: dto.requestedBy, actionKey: 'product', status: 'pending' });
    return product;
  }

  async approveProductEdit(id: string, reviewedBy: string): Promise<ProductDocument> {
    const product = await this.productModel.findById(id).exec();
    if (!product) throw new NotFoundException('الصنف غير موجود');
    const req = product.editRequest;
    if (!req || req.status !== 'معلق') throw new BadRequestException('لا يوجد طلب تعديل معلق');

    const patch: Record<string, unknown> = {};
    for (const change of req.changes as Array<{ field: string; newValue: unknown }>) {
      this.assertSkuUnchanged(product, { [change.field]: change.newValue });
      if (change.field !== 'code') patch[change.field] = change.newValue;
    }
    if (patch.packing !== undefined) patch.packing = cleanProductPacking(patch.packing);
    if (patch.openingBalance !== undefined) {
      patch.openingBalance = Math.max(0, Math.floor(Number(patch.openingBalance)));
    }

    if (patch.storageLocationId !== undefined) await this.validateStorageLocation(String(patch.storageLocationId));

    req.status = 'معتمد';
    req.reviewedBy = reviewedBy;
    req.reviewedAt = new Date().toISOString();
    product.markModified('editRequest');

    Object.assign(product, patch);
    for (const key of Object.keys(patch)) product.markModified(key);
    await product.save();

    if (patch.collectionId !== undefined) {
      await this.syncCollectionLink(id, (patch.collectionId as string) || null, reviewedBy);
    }
    if (Object.keys(patch).length) {
      const changes = (
        req.changes as Array<{
          field: string;
          label?: string;
          oldValue: unknown;
          newValue: unknown;
        }>
      ).map((c) => ({
        field: c.field,
        label: c.label || c.field,
        oldValue: c.oldValue,
        newValue: c.newValue,
      }));
      const detail = changes.map((c) => c.label).join('، ');
      await this.logActivity(id, 'اعتماد طلب تعديل', `تم تحديث: ${detail}`, reviewedBy, changes);
    }

    try {
      if (req.requestedById || req.requestedByUsername) {
        await this.mentionsService.create({
          targetUserId: req.requestedById || '',
          targetUsername: req.requestedByUsername,
          targetName: req.requestedBy,
          fromUserId: 'system',
          fromName: reviewedBy,
          txId: String(product._id),
          txRef: product.name,
          commentId: 0,
          commentText: `تمت الموافقة على طلب تعديل الصنف "${product.name}"`,
          read: false,
        });
        this.emit('mentions:changed', { targetUserId: req.requestedById });
      }
    } catch { /* notification failure must not break approval */ }

    this.emit('product:changed', { action: 'edit-approved', id });
    this.emit('inventory:changed', { reason: 'product:edit-approved', code: product.code });
    await notifyApproval(this.notifications, 'approval:product:' + id + ':' + product.editRequest?.requestedAt + ':approved', product.code, 'product:' + id, { actorName: req.requestedBy, actionKey: 'product', status: 'approved' });
    return product;
  }

  async rejectProductEdit(id: string, reviewedBy: string, rejectedReason?: string): Promise<ProductDocument> {
    const product = await this.productModel.findById(id).exec();
    if (!product) throw new NotFoundException('الصنف غير موجود');
    const req = product.editRequest;
    if (!req || req.status !== 'معلق') throw new BadRequestException('لا يوجد طلب تعديل معلق');

    req.status = 'مرفوض';
    req.reviewedBy = reviewedBy;
    req.reviewedAt = new Date().toISOString();
    if (rejectedReason) req.rejectedReason = rejectedReason;
    product.markModified('editRequest');
    await product.save();

    try {
      if (req.requestedById || req.requestedByUsername) {
        await this.mentionsService.create({
          targetUserId: req.requestedById || '',
          targetUsername: req.requestedByUsername,
          targetName: req.requestedBy,
          fromUserId: 'system',
          fromName: reviewedBy,
          txId: String(product._id),
          txRef: product.name,
          commentId: 0,
          commentText: `تم رفض طلب تعديل الصنف "${product.name}"${rejectedReason ? ` — السبب: ${rejectedReason}` : ''}`,
          read: false,
        });
        this.emit('mentions:changed', { targetUserId: req.requestedById });
      }
    } catch { /* notification failure must not break rejection */ }

    this.emit('product:changed', { action: 'edit-rejected', id });
    await notifyApproval(this.notifications, 'approval:product:' + id + ':' + product.editRequest?.requestedAt + ':rejected', product.code, 'product:' + id, { actorName: req.requestedBy, actionKey: 'product', status: 'rejected' });
    return product;
  }

  async importProducts(
    items: {
      code: string;
      name: string;
      sellPrice?: number;
      buyPrice?: number;
      minStock?: number;
      openingBalance?: number;
      supplier?: string;
      imageUrl?: string;
      categoryId?: string;
      collectionId?: string;
      description?: string;
      colors?: string[];
      features?: string[];
      isPattern?: boolean;
      pattern?: string;
      material?: string;
      sizeType?: string;
      size?: string;
      dimensions?: { length?: number; width?: number; height?: number };
      isActive?: boolean;
    }[],
    actor = '',
  ): Promise<{ created: number; updated: number }> {
    await this.assertSkuUniqueIndex();
    // Validate identities before any row writes. Imports are keyed by SKU, never by name.
    for (const item of items) {
      const code = String(item.code || '').trim();
      if (!code) throw new BadRequestException('SKU مطلوب لكل صنف مستورد');
      const existing = await this.findByCode(code);
      const nameMatch = await this.findByName(String(item.name || '').trim());
      if (nameMatch && (!existing || String(nameMatch._id) !== String(existing._id))) {
        throw new ConflictException('الاسم مرتبط بصنف آخر — لا يمكن استخدام الاستيراد لتغيير SKU');
      }
    }
    let created = 0;
    let updated = 0;
    for (const item of items) {
      const code = String(item.code || '').trim();
      const openingBalance = Math.max(
        0,
        Math.floor(Number(item.openingBalance ?? 0)),
      );
      const row = {
        ...item,
        code,
        name: String(item.name || '').trim(),
        openingBalance,
      };
      const existing = await this.findByCode(code);
      if (existing) {
        // On update via import: if name is changing, check it won't collide with another product
        const newNameTrimmed = String(item.name || '').trim();
        if (newNameTrimmed && newNameTrimmed !== existing.name) {
          const nameConflict = await this.productModel.findOne({ name: newNameTrimmed, _id: { $ne: existing._id } }).exec();
          if (nameConflict) {
            throw new ConflictException(`الاسم "${newNameTrimmed}" موجود بالفعل لصنف آخر`);
          }
        }
        const { code: _sku, ...patch } = row;
        await this.productModel.findByIdAndUpdate(existing._id, patch).exec();
        if (item.supplier !== undefined) await this.syncPrimarySupplier({ _id: existing._id }, item.supplier, actor);
        if (item.collectionId !== undefined) {
          await this.syncCollectionLink(existing._id.toString(), item.collectionId || null, actor);
        }
        updated++;
      } else {
        // On create via import: check name uniqueness
        const nameConflict = await this.findByName(String(item.name || '').trim());
        if (nameConflict) {
          throw new ConflictException(`الاسم "${String(item.name || '').trim()}" موجود بالفعل`);
        }
        let createdProduct: ProductDocument;
        try {
          createdProduct = await this.productModel.create({ ...row, createdBy: actor });
        } catch (error) { this.rethrowProductConflict(error); }
        if (item.collectionId) {
          await this.syncCollectionLink(createdProduct._id.toString(), item.collectionId, actor);
        }
        if (String(item.supplier || '').trim()) await this.syncPrimarySupplier(createdProduct, item.supplier, actor);
        created++;
      }
    }

    if (created > 0 || updated > 0) {
      this.emit('product:changed', { action: 'imported', created, updated });
      this.emit('inventory:changed', { reason: 'product:imported', created, updated });
    }

    return { created, updated };
  }
}
