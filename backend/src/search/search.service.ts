import { Injectable, Optional } from '@nestjs/common';
import { ReturnRequest } from '../returns/schemas/return-request.schema';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Product, ProductDocument } from '../products/schemas/product.schema';
import {
  Transaction,
  TransactionDocument,
} from '../transactions/schemas/transaction.schema';
import {
  Supplier,
  SupplierDocument,
} from '../suppliers/schemas/supplier.schema';
import {
  Complaint,
  ComplaintDocument,
} from '../complaints/schemas/complaint.schema';
import {
  ShopifyOrder,
  ShopifyOrderDocument,
} from '../shopify/schemas/shopify-order.schema';
import { SearchResultItem, SearchResponse } from './dto/search.dto';
import { toLatinDigits } from '../shared/digits.util';

const MAX_RESULTS_PER_CATEGORY = 50;
// تجميع العملاء بيجمع إجمالي الطلبات والمبيعات — الحركة الملغاة لازم تفضل
// مستبعدة هناك، وإلا هنعدّ فلوس ما اتحصلتش في رصيد العميل.
const TX_ACTIVE_FILTER = { cancelled: { $ne: true } };

// ⚠ البحث عن حركة بذاتها لا يستخدم الفلتر ده. الموظف اللي بيدوّر برقم أوردر
// ملغي عايز يلاقيه ويشوف إنه ملغي — إخفاؤه بيخلي الشاشة تقول «لم يتم العثور
// على نتائج»، وده بيتقري إن الأوردر مش موجود أصلاً مش إنه اتلغى. الحالة
// بتتبعت للواجهة في `cancelled` وبتترسم كبادج أحمر، نفس قاعدة أوردرات شوبيفاي.
const TX_ANY_FILTER = {};

/* ════════════════════════════════════════════════════════════════════
   محرك الصلة (Relevance engine)

   قبل هذا: كل بحث كان boolean (مطابق / غير مطابق)، والنتائج تُقصّ عند
   أول 50 عنصر *بترتيب قاعدة البيانات* — أي أن أفضل نتيجة قد لا تظهر
   أصلاً. والترتيب بين الأقسام كان قائمة ثابتة في الواجهة.

   الآن: كل عنصر يحصل على درجة صلة مبنية على (أ) جودة المطابقة داخل
   الحقل، (ب) وزن الحقل نفسه، (ج) أولوية النوع حسب نية الاستعلام،
   (د) حداثة/شعبية السجل. الواجهة ترتّب الأقسام بأعلى درجة داخل كل قسم.

   ⚠ منطق التسجيل مُطابَق حرفياً في الواجهة (`_gsTokenFieldScore` /
   `_gsScoreFields` في frontend/public/index.html) لتسجيل عناصر التنقّل
   التي لا تمر بهذا الـ endpoint. أي تعديل هنا يجب أن ينعكس هناك.
   ════════════════════════════════════════════════════════════════════ */

/** فاصل الكلمات: أي شيء ليس حرفاً أو رقماً (يشمل - و _ و # و /) */
const WORD_SPLIT = /[^\p{L}\p{N}]+/u;

/** درجات جودة المطابقة داخل حقل واحد (قبل ضربها في وزن الحقل) */
const S_FIELD_EXACT = 100; // الحقل كله يساوي الكلمة
const S_WORD_EXACT = 88; // كلمة كاملة داخل الحقل تساوي الكلمة
const S_FIELD_PREFIX = 78; // الحقل يبدأ بالكلمة
const S_WORD_PREFIX = 60; // كلمة داخل الحقل تبدأ بالكلمة
const S_AL_PREFIX = 54; // كما سبق بعد تجاهل "ال" التعريف
const S_CONTAINS = 34; // ظهور في وسط كلمة
const S_FUZZY_NEAR = 26; // خطأ إملائي بحرف واحد
const S_FUZZY_FAR = 15; // خطأ إملائي بحرفين

/** مكافأة المطابقة التامة لحقل رئيسي (كود صنف، رقم مرجع…) — تثبّتها في القمة */
const EXACT_FIELD_BONUS = 150;
/** مكافأة ظهور الاستعلام متعدد الكلمات كعبارة متصلة */
const PHRASE_BONUS = 15;
/**
 * خصم الحركة الملغاة — تعديل صغير يفكّ التعادل فقط.
 *
 * ⚠ في البيانات الحقيقية فيه 6 حركات ملغاة بتشارك نفس الـ ref مع حركة حيّة
 * (إلغاء وإعادة إنشاء بنفس الرقم — نفس العميل ونفس المبلغ). الاتنين بيطابقوا
 * الاستعلام بنفس الدرجة بالظبط، فكان بيفصل بينهم `recencyBoost` — والملغاة
 * أحياناً أحدث، فتطلع فوق الحيّة وتوجّه الموظف للسجل الغلط.
 *
 * القيمة (12) أكبر من أقصى فرق حداثة (6) فبتضمن إن الحيّة تسبق الملغاة عند
 * تساوي المطابقة، وأصغر بكتير من الفرق بين درجات المطابقة نفسها (78 مقابل 34)
 * فمش ممكن تخفي حركة ملغاة مطابقتها أقوى. الترتيب مش إخفاء.
 */
const CANCELLED_ORDER_PENALTY = 12;
/** الحد الأدنى لطول الكلمة قبل السماح بالمطابقة التقريبية */
const FUZZY_MIN_LEN = 4;

/**
 * أولوية النوع — إضافة صغيرة تفكّ التعادل فقط، ولا تقلب مطابقة أقوى.
 * (الفرق بين prefix=78 و contains=34 أكبر بكثير من أي أولوية هنا.)
 */
const TYPE_PRIOR_TEXT: Record<string, number> = {
  order: 5,
  product: 4,
  customer: 3,
  supplier: 2,
  shopify_order: 2,
  complaint: 1,
};
const TYPE_PRIOR_NUMERIC: Record<string, number> = {
  order: 9,
  shopify_order: 6,
  complaint: 3,
  product: 2,
  customer: 1,
  supplier: 0,
};

/** حقل قابل للبحث مع وزنه. `primary` = يستحق مكافأة المطابقة التامة. */
interface WeightedField {
  v: unknown;
  w: number;
  primary?: boolean;
}

/** حقل بعد التطبيع والتقطيع — يُحسب مرة واحدة ويُعاد استخدامه لكل كلمة */
interface PreppedField {
  v: string;
  w: number;
  primary: boolean;
  words: string[];
}

/** سياق تسجيل استعلام واحد */
interface ScoreCtx {
  tokens: string[];
  phrase: string;
  numeric: boolean;
  fuzzy: boolean;
}

/** تهريب المدخلات قبل حقنها في $regex — الاستعلام يأتي من المستخدم */
function escapeRegex(s: string): string {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** هل الإدخال أرقام فقط؟ */
function isNumericOnly(q: string): boolean {
  return /^\d+$/.test(q.trim());
}

/** هل يبدأ الإدخال بمقدمة رقم هاتف مصري صالحة (010/011/012/015)؟ */
function isPhoneNumber(q: string): boolean {
  return /^(010|011|012|015)/.test(q.trim());
}

/**
 * رقم السلة المتروكة القصير: «C174»، «#C174»، «c 174»، «C#174» → 174.
 * ⚠ الحرف C مطلوب — رقم بدونه رقم أوردر، لا سلة.
 */
export function cartNumberOf(q: string): number | null {
  const m = /^c\s*(\d{1,7})$/i.exec(String(q || '').replace(/#/g, '').trim());
  if (!m) return null;
  const n = Number(m[1]);
  return n > 0 ? n : null;
}

/** أيقونة ديناميكية حسب نوع المعاملة */
function orderIcon(type: string): string {
  if (type === 'مبيعات') return '🛒';
  if (type === 'مشتريات') return '📦';
  if (type?.startsWith('مرتجع')) return '↩️';
  return '📋';
}

/**
 * درجة مطابقة كلمة واحدة داخل حقل واحد (0 = لا مطابقة).
 * تُعيد أفضل درجة ممكنة — لا تتوقف عند أول تطابق.
 */
function tokenFieldScore(f: PreppedField, token: string): number {
  if (!f.v || !token) return 0;
  if (f.v === token) return S_FIELD_EXACT;
  let best = 0;
  if (f.v.startsWith(token)) best = S_FIELD_PREFIX;
  for (const w of f.words) {
    if (w === token) return Math.max(best, S_WORD_EXACT);
    if (w.startsWith(token)) {
      if (S_WORD_PREFIX > best) best = S_WORD_PREFIX;
    } else if (
      // "المخزن" يجب أن يطابق "مخزن" — "ال" التعريف لا تُعد جزءاً من الكلمة
      w.length > token.length + 1 &&
      w.startsWith('ال') &&
      w.slice(2).startsWith(token) &&
      S_AL_PREFIX > best
    ) {
      best = S_AL_PREFIX;
    }
  }
  if (!best && f.v.includes(token)) best = S_CONTAINS;
  return best;
}

/** مسافة تحرير محدودة — تُعيد -1 فور تجاوز `max` (توقّف مبكر) */
function boundedEditDistance(a: string, b: string, max: number): number {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > max) return -1;
  let prev = new Array<number>(lb + 1);
  let cur = new Array<number>(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;
  for (let i = 1; i <= la; i++) {
    cur[0] = i;
    let rowMin = i;
    const lo = Math.max(1, i - max);
    const hi = Math.min(lb, i + max);
    for (let j = 1; j <= lb; j++) {
      if (j < lo || j > hi) {
        cur[j] = max + 1;
        continue;
      }
      const sub = prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1);
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, sub);
      if (cur[j] < rowMin) rowMin = cur[j];
    }
    if (rowMin > max) return -1;
    const tmp = prev;
    prev = cur;
    cur = tmp;
  }
  return prev[lb] <= max ? prev[lb] : -1;
}

/** مطابقة تقريبية (أخطاء إملائية) — تُستخدم فقط عند فشل البحث الدقيق كلياً */
function fuzzyTokenScore(f: PreppedField, token: string): number {
  if (token.length < FUZZY_MIN_LEN) return 0;
  const max = token.length >= 7 ? 2 : 1;
  let best = 0;
  for (const w of f.words) {
    if (Math.abs(w.length - token.length) > max) continue;
    const d = boundedEditDistance(w, token, max);
    if (d < 0) continue;
    const s = d <= 1 ? S_FUZZY_NEAR : S_FUZZY_FAR;
    if (s > best) best = s;
  }
  return best;
}

/** دفعة حداثة: ~6 نقاط لسجل اليوم، تتلاشى لوغاريتمياً حتى 0 بعد سنة */
function recencyBoost(createdAt: unknown): number {
  if (!createdAt) return 0;
  const t = new Date(createdAt as string).getTime();
  if (!t || Number.isNaN(t)) return 0;
  const days = (Date.now() - t) / 86_400_000;
  if (days <= 0) return 6;
  return Math.max(0, 6 - Math.log1p(days) * 1.4);
}

@Injectable()
export class SearchService {
  constructor(
    @InjectModel(Product.name)
    private readonly productModel: Model<ProductDocument>,
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    @InjectModel(Supplier.name)
    private readonly supplierModel: Model<SupplierDocument>,
    @InjectModel(Complaint.name)
    private readonly complaintModel: Model<ComplaintDocument>,
    @InjectModel(ShopifyOrder.name)
    private readonly shopifyOrderModel: Model<ShopifyOrderDocument>,
    @Optional() @InjectModel(ReturnRequest.name) private readonly returnModel?: Model<any>,
  ) {}

  async search(
    query: string,
    canViewPurchases = false,
    canSearchSuppliers = false,
    canSeeCost = false,
    canSeeSupplier = false,
    canSearchCarts = false,
  ): Promise<SearchResponse> {
    const raw = toLatinDigits(String(query || '')).trim();
    const trimmed = raw.replace(/^#+/, '').trim();
    if (!trimmed) {
      return { results: [], total: 0 };
    }

    // «C174» / «#C174» = an abandoned cart's short number (shown as #C174 everywhere).
    // It names one cart, so a hit is the whole answer: «174» inside #3174 / #2174 is noise.
    const cartNo = canSearchCarts ? cartNumberOf(raw) : null;
    if (cartNo !== null) {
      const carts = await this.searchAbandonedCartByNo(cartNo);
      if (carts.length) return { results: carts, total: carts.length };
    }

    const numeric = isNumericOnly(trimmed);
    const isPhone = isPhoneNumber(trimmed);

    let results = await this.runPass(trimmed, numeric, isPhone, false, canViewPurchases, canSearchSuppliers, canSeeCost, canSeeSupplier);

    // لا شيء إطلاقاً؟ أعد المحاولة بتسامح إملائي (بحث نصي فقط — الأرقام
    // لا تُصحَّح، فرقم مرجع مقارب لا يعني شيئاً وقد يفتح أوردر خطأ).
    if (
      !results.length &&
      !numeric &&
      !isPhone &&
      trimmed.length >= FUZZY_MIN_LEN
    ) {
      results = await this.runPass(trimmed, numeric, isPhone, true, canViewPurchases, canSearchSuppliers, canSeeCost, canSeeSupplier);
    }

    if (this.returnModel) {
      const rx = new RegExp(trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      const cases: any[] = await this.returnModel.find({ 'workflow.version': 2, $or: ['originalRef', 'returnTxRef', 'workflow.replacementRef', 'client', 'phone', 'workflow.ref', 'workflow.shipment.trackingNumber'].map(field => ({ [field]: rx })) }).sort({ createdAt: -1 }).limit(20).lean();
      results.push(...cases.map(row => ({ id: String(row._id), type: 'after_sales' as const, title: `${row.requestKind === 'exchange' ? 'استبدال' : 'استرجاع'} #${row.originalRef}`,
        subtitle: `${row.client} · ${row.workflow.ref}`, icon: '↩', meta: row.workflow.stage, total: row.total, score: row.originalRef === trimmed || row.workflow.shipment?.trackingNumber === trimmed ? 160 : 70 })));
    }
    results.sort((a, b) => (b.score || 0) - (a.score || 0));
    return { results, total: results.length };
  }

  /** تمريرة بحث واحدة عبر كل المصادر المناسبة لنية الاستعلام */
  private async runPass(
    trimmed: string,
    numeric: boolean,
    isPhone: boolean,
    fuzzy: boolean,
    canViewPurchases: boolean,
    canSearchSuppliers: boolean,
    canSeeCost = false,
    canSeeSupplier = false,
  ): Promise<SearchResultItem[]> {
    const ctx: ScoreCtx = {
      tokens: this.tokenizeQuery(trimmed),
      phrase: this.normalizeSearchText(trimmed),
      numeric: numeric && !isPhone,
      fuzzy,
    };

    if (isPhone) {
      // يبدأ بـ 01 → رقم هاتف بالتأكيد: عملاء وموردون وحركات
      const [customers, supplierResults, orders, complaintResults] =
        await Promise.all([
          this.searchCustomersByPhone(trimmed, ctx, canViewPurchases),
          this.searchSuppliersByPhone(trimmed, ctx, canSearchSuppliers),
          this.searchOrdersByPhone(trimmed, ctx, canViewPurchases),
          this.searchComplaintsByText(trimmed, ctx),
        ]);
      return [
        ...customers,
        ...supplierResults,
        ...orders,
        ...complaintResults,
      ];
    }

    if (numeric) {
      // أرقام لا تبدأ بمقدمة هاتف صالحة: رقم مرجع أوردر أو رقم تتبع بوسطة
      const [orders, complaintResults, shopifyResults, trackingResults] =
        await Promise.all([
          this.searchOrdersByRef(trimmed, ctx, canViewPurchases),
          this.searchComplaintsByText(trimmed, ctx),
          this.searchShopifyOrdersByRef(trimmed, ctx),
          this.searchOrdersByTracking(trimmed, ctx, canViewPurchases),
        ]);
      // دمج نتائج رقم التتبع مع نتائج المرجع (بدون تكرار نفس الحركة)
      const seenIds = new Set(orders.map((o) => o.id));
      const merged = [
        ...orders,
        ...trackingResults.filter((o) => !seenIds.has(o.id)),
      ];
      return [...merged, ...complaintResults, ...shopifyResults];
    }

    // نص عام
    const [products, orders, customers, supplierResults, complaintResults] =
      await Promise.all([
        this.searchProducts(trimmed, ctx, canSeeCost, canSeeSupplier),
        this.searchOrdersByText(trimmed, ctx, canViewPurchases),
        this.searchCustomersByText(trimmed, ctx, canViewPurchases),
        this.searchSuppliers(trimmed, ctx, canSearchSuppliers),
        this.searchComplaintsByText(trimmed, ctx),
      ]);
    return [
      ...products,
      ...orders,
      ...customers,
      ...supplierResults,
      ...complaintResults,
    ];
  }

  /** Apply purchase visibility at the database query boundary, before results are scored or serialized. */
  private transactionSearchFilter(filter: Record<string, any>, canViewPurchases: boolean) {
    return canViewPurchases ? filter : { ...filter, type: { $nin: ['مشتريات', 'مرتجع مشتريات'] } };
  }

  private normalizeSearchText(value: string): string {
    return toLatinDigits(String(value || ''))
      .normalize('NFKC')
      .replace(/[ً-ٰٟؐ-ؚ]/g, '')
      .replace(/[آأإ]/g, 'ا')
      .replace(/ى/g, 'ي')
      .replace(/ـ/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  private tokenizeQuery(query: string): string[] {
    const n = this.normalizeSearchText(query);
    if (!n) return [];
    return n.split(/\s+/).filter((t) => t.length > 0);
  }

  /** تطبيع وتقطيع الحقول مرة واحدة قبل الدوران على الكلمات */
  private prepFields(fields: WeightedField[]): PreppedField[] {
    const out: PreppedField[] = [];
    for (const f of fields) {
      const v = this.normalizeSearchText(
        Array.isArray(f.v) ? f.v.join(' ') : String(f.v ?? ''),
      );
      if (!v) continue;
      out.push({
        v,
        w: f.w,
        primary: !!f.primary,
        words: v.split(WORD_SPLIT).filter(Boolean),
      });
    }
    return out;
  }

  /**
   * درجة صلة عنصر واحد. تُعيد 0 إذا لم تطابق **كل** كلمات الاستعلام —
   * وهي نفس دلالة الـ AND التي كانت في `matchesTokens`، فالاسترجاع لم يتغيّر،
   * ما تغيّر هو الترتيب.
   */
  private scoreFields(fields: WeightedField[], ctx: ScoreCtx): number {
    const { tokens, phrase, fuzzy } = ctx;
    if (!tokens.length) return 0;
    const prepped = this.prepFields(fields);
    if (!prepped.length) return 0;

    let sum = 0;
    for (const tok of tokens) {
      let best = 0;
      for (const f of prepped) {
        const s = tokenFieldScore(f, tok) * f.w;
        if (s > best) best = s;
      }
      if (!best && fuzzy) {
        for (const f of prepped) {
          const s = fuzzyTokenScore(f, tok) * f.w;
          if (s > best) best = s;
        }
      }
      if (!best) return 0; // كلمة لم تطابق أي حقل ⇒ العنصر غير مطابق
      sum += best;
    }

    let score = sum / tokens.length;
    if (tokens.length > 1) {
      for (const f of prepped) {
        if (f.v.includes(phrase)) {
          score += PHRASE_BONUS * f.w;
          break;
        }
      }
    }
    for (const f of prepped) {
      if (f.primary && f.v === phrase) {
        score += EXACT_FIELD_BONUS;
        break;
      }
    }
    return score;
  }

  private typePrior(type: string, ctx: ScoreCtx): number {
    return (
      (ctx.numeric ? TYPE_PRIOR_NUMERIC[type] : TYPE_PRIOR_TEXT[type]) || 0
    );
  }

  /** ترتيب تنازلي بالدرجة ثم قصّ إلى الحد الأقصى — يستبدل الـ break المبكر */
  private topN(items: SearchResultItem[]): SearchResultItem[] {
    return items
      .sort((a, b) => (b.score || 0) - (a.score || 0))
      .slice(0, MAX_RESULTS_PER_CATEGORY);
  }

  private orderItem(
    tx: Record<string, any>,
    score: number,
    meta?: string,
  ): SearchResultItem {
    // الخصم متطبّق هنا مش في كل موقع استدعاء — ده المكان الوحيد اللي بتتبني فيه
    // نتيجة حركة، فأي مسار بحث جديد بياخد نفس القاعدة من غير ما حد يفتكر يضيفها.
    const cancelled = !!tx.cancelled;
    return {
      id: String(tx._id),
      type: 'order',
      title: `#${tx.ref || String(tx._id).slice(-6)}`,
      subtitle: `${tx.type} — ${tx.client || ''}`,
      icon: orderIcon(tx.type),
      meta: meta ?? `${tx.total} ج — ${tx.payStatus}`,
      total: tx.total,
      itemsCount: Array.isArray(tx.items) ? tx.items.length : 0,
      createdAt: tx.createdAt,
      transactionDate: tx.transactionDate,
      date: tx.date,
      payStatus: tx.payStatus,
      bostaStatusLabel: tx.bostaStatusLabel || '',
      // The order's REAL state, not just the last Bosta label. A shipment deleted at
      // Bosta keeps the label «محذوف من Bosta» forever, so a result built from the
      // label alone read «Deleted» on an order that is back to Ready — or already
      // resent and moving. The client resolves the chip from these, with the same
      // rule as the Movements table (_puDisplayStatus).
      bostaStatus: tx.bostaStatus || '',
      orderState: {
        type: tx.type,
        cancelled: !!tx.cancelled, payStatus: tx.payStatus || '', pickupStatus: tx.pickupStatus || 'Pending',
        prepChecked: !!tx.prepChecked, bostaStatus: tx.bostaStatus || '',
        hasShipment: !!(tx.bostaOrderId || tx.afterSales?.shipments?.[tx.afterSales?.caseId]?.deliveryId),
        deliverySource: tx.deliverySource || '', shipCo: tx.shipCo || '', carrierCode: tx.carrierCode || '',
        shipmentAttempts: Array.isArray(tx.shipmentAttempts) ? tx.shipmentAttempts.length : 0,
      },
      hasShipment: !!(tx.bostaOrderId || tx.afterSales?.shipments?.[tx.afterSales?.caseId]?.deliveryId),
      pickupStatus: tx.pickupStatus || '',
      deliverySource: tx.deliverySource || '',
      // عدد مرات الشحن السابقة. لازم يوصل للواجهة لأن إعادة الشحن بتفضّي
      // `bostaStatusLabel` (بوليصة جديدة لسه ما اتبعتتش)، فنتيجة البحث كانت
      // بتقرا «لم تُشحن» على طلب اتشحن ورجع — وده عكس الحقيقة مش مجرد نقص.
      shipmentAttempts: Array.isArray(tx.shipmentAttempts) ? tx.shipmentAttempts.length : 0,
      // الحركة الملغاة بتظهر في البحث زي أي حركة — الإلغاء حالة تُعرض، مش سبب
      // للإخفاء. الواجهة بترسم بادج أحمر وبتخفي بادج الشحن، لأن حالة بوسطة على
      // أوردر ملغي بتوصف بوليصة اتلغت.
      cancelled,
      cancelledAt: tx.cancelledAt || '',
      cancelReason: tx.cancelReason || '',
      score: cancelled ? score - CANCELLED_ORDER_PENALTY : score,
    };
  }

  /** الحقول القابلة للبحث في حركة، مع أوزانها */
  private orderFields(tx: Record<string, any>): WeightedField[] {
    return [
      { v: tx.ref, w: 1, primary: true },
      { v: tx.bostaTrackingNumber, w: 0.9, primary: true },
      { v: tx.client, w: 0.85 },
      { v: tx.phone, w: 0.85, primary: true },
      { v: tx.notes, w: 0.35 },
      { v: tx.type, w: 0.3 },
      { v: tx.total, w: 0.3 },
    ];
  }

  // ── بحث رقمي: ref يبدأ بـ أو يساوي ──────────────────────────────
  private async searchOrdersByRef(
    ref: string,
    ctx: ScoreCtx,
    canViewPurchases: boolean,
  ): Promise<SearchResultItem[]> {
    const transactions = await this.transactionModel
      .find(this.transactionSearchFilter({ ...TX_ANY_FILTER, ref: { $regex: `^${escapeRegex(ref)}`, $options: 'i' } }, canViewPurchases))
      .select(
        'ref client phone type total payStatus items createdAt transactionDate date afterSales bostaStatusLabel bostaStatus bostaOrderId pickupStatus deliverySource bostaTrackingNumber shipmentAttempts prepChecked shipCo carrierCode notes cancelled cancelledAt cancelReason',
      )
      .sort({ ref: 1 })
      .limit(200)
      .lean()
      .exec();

    return this.topN(
      transactions.map((tx: any) =>
        this.orderItem(
          tx,
          this.scoreFields(this.orderFields(tx), ctx) +
            this.typePrior('order', ctx) +
            recencyBoost(tx.createdAt),
        ),
      ),
    );
  }

  // ── بحث رقمي: رقم تتبع بوسطة (Bosta tracking number) ──────────────
  private async searchOrdersByTracking(
    trackingNo: string,
    ctx: ScoreCtx,
    canViewPurchases: boolean,
  ): Promise<SearchResultItem[]> {
    const transactions = await this.transactionModel
      .find(this.transactionSearchFilter({
        ...TX_ANY_FILTER,
        bostaTrackingNumber: { $regex: `^${escapeRegex(trackingNo)}`, $options: 'i' },
      }, canViewPurchases))
      .select(
        'ref client phone type total payStatus items createdAt transactionDate date afterSales bostaStatusLabel bostaStatus bostaOrderId pickupStatus deliverySource bostaTrackingNumber shipmentAttempts prepChecked shipCo carrierCode notes cancelled cancelledAt cancelReason',
      )
      .sort({ createdAt: -1 })
      .limit(200)
      .lean()
      .exec();

    return this.topN(
      transactions.map((tx: any) =>
        this.orderItem(
          tx,
          this.scoreFields(this.orderFields(tx), ctx) +
            this.typePrior('order', ctx) +
            recencyBoost(tx.createdAt),
          `تتبع: ${tx.bostaTrackingNumber} — ${tx.total} ج`,
        ),
      ),
    );
  }

  // ── «C174»: سلة متروكة برقمها القصير (cartNo) — المعروضة فقط (listedAt) ──
  private async searchAbandonedCartByNo(cartNo: number): Promise<SearchResultItem[]> {
    try {
      const col = this.transactionModel.db.collection('shopifyabandonedcheckouts');
      const docs: any[] = await col
        .find({ cartNo, listedAt: { $exists: true, $nin: ['', null] } },
          { projection: { cartNo: 1, client: 1, phone: 1, money: 1, items: 1, state: 1, shopifyCreatedAt: 1, orderRef: 1 } })
        .limit(5).toArray();
      const stateAr: Record<string, string> = {
        open: 'قيد المتابعة', converting: 'جارٍ التحويل', closed: 'مُغلقة',
        recovered: 'أكمل العميل الطلب', converted: 'حُوّلت إلى طلب',
      };
      return docs.map((d) => ({
        id: String(d._id),
        type: 'abandoned_cart' as const,
        title: `#C${d.cartNo}`,
        subtitle: d.client || d.phone || '',
        icon: '🛒',
        meta: stateAr[d.state] || '',
        total: Number(d.money?.total) || 0,
        itemsCount: Array.isArray(d.items) ? d.items.length : 0,
        createdAt: d.shopifyCreatedAt,
        orderState: { state: d.state, orderRef: d.orderRef || '' },
        score: 260,
      }));
    } catch {
      return [];
    }
  }

  // ── بحث رقمي: أوردرات Shopify غير المسجلة/الملغية (لا تظهر كحركة بعد) ──
  private async searchShopifyOrdersByRef(
    ref: string,
    ctx: ScoreCtx,
  ): Promise<SearchResultItem[]> {
    const orders = await this.shopifyOrderModel
      .find({
        ref: { $regex: `^#?${escapeRegex(ref)}`, $options: 'i' },
        status: { $ne: 'approved' },
      })
      .select('ref client phone total status cancelled items createdAt depositReceipts shipWithoutDeposit')
      .sort({ createdAt: -1 })
      .limit(200)
      .lean()
      .exec();

    return this.topN(
      orders.map((o: any) => {
        const confirmationApproved = o.shipWithoutDeposit === true
          || (Array.isArray(o.depositReceipts) && o.depositReceipts.some((r: any) => r.status === 'معتمد' && Number(r.amount) > 0));
        const statusLabel = o.cancelled
          ? 'ملغي'
          : o.status === 'rejected'
            ? 'مرفوض'
            : confirmationApproved ? 'مؤكّد · بانتظار التجهيز' : 'بانتظار تأكيد العميل';
        const score =
          this.scoreFields(
            [
              { v: String(o.ref || '').replace(/^#+/, ''), w: 1, primary: true },
              { v: o.client, w: 0.85 },
              { v: o.phone, w: 0.85, primary: true },
              { v: o.total, w: 0.3 },
            ],
            ctx,
          ) +
          this.typePrior('shopify_order', ctx) +
          recencyBoost(o.createdAt);
        return {
          id: String(o._id),
          type: 'shopify_order' as const,
          title: `#${String(o.ref || '').replace(/^#+/, '')}`,
          subtitle: `Shopify — ${o.client || ''}`,
          icon: '🛍️',
          meta: `${o.total} ج — ${statusLabel}`,
          total: o.total,
          itemsCount: Array.isArray(o.items) ? o.items.length : 0,
          createdAt: o.createdAt,
          shopifyStatus: statusLabel,
          shopifyCancelled: !!o.cancelled,
          orderState: { status: o.status, cancelled: !!o.cancelled, confirmationApproved },
          score,
        };
      }),
    );
  }

  // ── بحث رقمي: هاتف يحتوي على الرقم ──────────────────────────────
  private async searchOrdersByPhone(
    phone: string,
    ctx: ScoreCtx,
    canViewPurchases: boolean,
  ): Promise<SearchResultItem[]> {
    const transactions = await this.transactionModel
      .find(this.transactionSearchFilter({ ...TX_ANY_FILTER, phone: { $regex: escapeRegex(phone), $options: 'i' } }, canViewPurchases))
      .select(
        'ref client phone type total payStatus items createdAt transactionDate date afterSales bostaStatusLabel bostaStatus bostaOrderId pickupStatus deliverySource bostaTrackingNumber shipmentAttempts prepChecked shipCo carrierCode notes cancelled cancelledAt cancelReason',
      )
      .sort({ createdAt: -1 })
      .limit(300)
      .lean()
      .exec();

    return this.topN(
      transactions.map((tx: any) =>
        this.orderItem(
          tx,
          this.scoreFields(this.orderFields(tx), ctx) +
            this.typePrior('order', ctx) +
            recencyBoost(tx.createdAt),
        ),
      ),
    );
  }

  // ── بحث رقمي: عملاء بالهاتف ──────────────────────────────────────
  private async searchCustomersByPhone(
    phone: string,
    ctx: ScoreCtx,
    canViewPurchases: boolean,
  ): Promise<SearchResultItem[]> {
    const transactions = await this.transactionModel
      .find(this.transactionSearchFilter({ ...TX_ACTIVE_FILTER, phone: { $regex: escapeRegex(phone), $options: 'i' } }, canViewPurchases))
      .select('client phone total')
      .limit(2500)
      .lean()
      .exec();
    return this.aggregateCustomers(transactions, ctx, false);
  }

  private async searchSuppliersByPhone(
    phone: string,
    ctx: ScoreCtx,
    canSearchSuppliers: boolean,
  ): Promise<SearchResultItem[]> {
    if (!canSearchSuppliers) return [];
    const suppliers = await this.supplierModel
      .find({ phone: { $regex: escapeRegex(phone), $options: 'i' } })
      .select('name phone address email products notes')
      .limit(300)
      .lean()
      .exec();

    // الفلترة تمت في الاستعلام نفسه، فلا نشترط درجة مطابقة نصية هنا
    return this.topN(
      suppliers.map((s: any) =>
        this.supplierItem(s, this.supplierBaseScore(s, ctx), ctx),
      ),
    );
  }

  // ── بحث نصي ──────────────────────────────────────────────────────
  private async searchProducts(
    query: string,
    ctx: ScoreCtx,
    canSeeCost = false,
    canSeeSupplier = false,
  ): Promise<SearchResultItem[]> {
    if (!ctx.tokens.length) return [];
    const products = await this.productModel
      .find()
      .select(
        'name code supplier sellPrice buyPrice imageUrl isActive colors features material pattern',
      )
      .limit(3000)
      .lean()
      .exec();

    const out: SearchResultItem[] = [];
    for (const p of products as any[]) {
      const base = this.scoreFields(
        [
          { v: p.name, w: 1, primary: true },
          { v: p.code, w: 0.95, primary: true },
          ...(canSeeSupplier ? [{ v: p.supplier, w: 0.45 }] : []),
          { v: p.colors, w: 0.3 },
          // مثل الألوان: وزن منخفض حتى لا يزاحم مطابقة الاسم/الكود، لكنه يجعل
          // البحث بـ "waterproof" يصل إلى الأصناف المقاومة للماء.
          { v: p.features, w: 0.28 },
          { v: p.material, w: 0.25 },
          { v: p.pattern, w: 0.25 },
        ],
        ctx,
      );
      if (!base) continue;
      out.push({
        id: String(p._id),
        type: 'product',
        title: p.name,
        subtitle: `كود: ${p.code}`,
        icon: '🏷️',
        meta: canSeeCost ? `بيع: ${p.sellPrice} | شراء: ${p.buyPrice}` : `بيع: ${p.sellPrice}`,
        imageUrl: p.imageUrl || '',
        // الأصناف الموقوفة تنزل قليلاً — لا تُخفى، فقد تكون هي المقصودة
        score:
          base + this.typePrior('product', ctx) + (p.isActive === false ? -8 : 0),
      });
    }
    return this.topN(out);
  }

  private async searchOrdersByText(
    query: string,
    ctx: ScoreCtx,
    canViewPurchases: boolean,
  ): Promise<SearchResultItem[]> {
    if (!ctx.tokens.length) return [];
    const transactions = await this.transactionModel
      .find(this.transactionSearchFilter(TX_ANY_FILTER, canViewPurchases))
      .select(
        'ref client phone type total payStatus notes items createdAt transactionDate date afterSales bostaStatusLabel bostaStatus bostaOrderId pickupStatus deliverySource bostaTrackingNumber shipmentAttempts prepChecked shipCo carrierCode cancelled cancelledAt cancelReason',
      )
      .sort({ createdAt: -1 })
      .limit(2000)
      .lean()
      .exec();

    const out: SearchResultItem[] = [];
    for (const tx of transactions as any[]) {
      const base = this.scoreFields(this.orderFields(tx), ctx);
      if (!base) continue;
      out.push(
        this.orderItem(
          tx,
          base + this.typePrior('order', ctx) + recencyBoost(tx.createdAt),
        ),
      );
    }
    return this.topN(out);
  }

  private async searchCustomersByText(
    query: string,
    ctx: ScoreCtx,
    canViewPurchases: boolean,
  ): Promise<SearchResultItem[]> {
    if (!ctx.tokens.length) return [];
    const transactions = await this.transactionModel
      .find(this.transactionSearchFilter(TX_ACTIVE_FILTER, canViewPurchases))
      .select('client phone total')
      .limit(2500)
      .lean()
      .exec();
    return this.aggregateCustomers(transactions, ctx, true);
  }

  /**
   * العملاء ليسوا مجموعة مستقلة — يُشتقّون من الحركات. نجمّع أولاً ثم نسجّل
   * مرة واحدة لكل عميل، فالتسجيل على مستوى الحركة كان سيكرّر نفس الاسم.
   */
  private aggregateCustomers(
    transactions: any[],
    ctx: ScoreCtx,
    requireTokens: boolean,
  ): SearchResultItem[] {
    const clientMap = new Map<
      string,
      { name: string; phone: string; orders: number; total: number }
    >();
    for (const tx of transactions) {
      if (!tx.client) continue;
      const existing = clientMap.get(tx.client);
      if (existing) {
        existing.orders++;
        existing.total += tx.total || 0;
        if (!existing.phone && tx.phone) existing.phone = tx.phone;
      } else {
        clientMap.set(tx.client, {
          name: tx.client,
          phone: tx.phone || '',
          orders: 1,
          total: tx.total || 0,
        });
      }
    }

    const out: SearchResultItem[] = [];
    for (const c of clientMap.values()) {
      const base = this.scoreFields(
        [
          { v: c.name, w: 1, primary: true },
          { v: c.phone, w: 0.9, primary: true },
        ],
        ctx,
      );
      // في بحث الهاتف الفلترة تمت في الاستعلام نفسه، فلا نشترط مطابقة نصية
      if (requireTokens && !base) continue;
      out.push({
        id: c.name,
        type: 'customer',
        title: c.name,
        subtitle: c.phone || 'بدون رقم',
        icon: '👥',
        meta: `${c.orders} معاملة | ${c.total} ج`,
        // العميل الأكثر تعاملاً هو الأرجح — دفعة صغيرة تفكّ التعادل بين متشابهي الاسم
        score:
          base +
          this.typePrior('customer', ctx) +
          Math.min(6, Math.log1p(c.orders) * 2.2),
      });
    }
    return this.topN(out);
  }

  private async searchComplaintsByText(
    query: string,
    ctx: ScoreCtx,
  ): Promise<SearchResultItem[]> {
    if (!ctx.tokens.length) return [];
    const complaints = await this.complaintModel
      .find()
      .select(
        'complaintNo clientName phone submittedBy transactionRef productName productCode status priority createdAt',
      )
      .sort({ createdAt: -1 })
      .limit(2000)
      .lean()
      .exec();

    const out: SearchResultItem[] = [];
    for (const c of complaints as any[]) {
      const base = this.scoreFields(
        [
          { v: c.complaintNo, w: 1, primary: true },
          { v: String(c.transactionRef || '').replace(/^#+/, ''), w: 0.8, primary: true },
          { v: c.phone, w: 0.8, primary: true },
          { v: c.clientName, w: 0.7 },
          { v: c.productName, w: 0.5 },
          { v: c.productCode, w: 0.5 },
          { v: c.submittedBy, w: 0.4 },
          { v: c.status, w: 0.25 },
        ],
        ctx,
      );
      if (!base) continue;
      out.push({
        id: String(c._id),
        type: 'complaint',
        title: c.complaintNo,
        subtitle: `${c.clientName || c.submittedBy || ''} — ${c.status}`,
        icon: '📮',
        meta: c.transactionRef ? `الطلب: ${c.transactionRef}` : '',
        score:
          base + this.typePrior('complaint', ctx) + recencyBoost(c.createdAt),
      });
    }
    return this.topN(out);
  }

  private supplierBaseScore(s: any, ctx: ScoreCtx): number {
    return this.scoreFields(
      [
        { v: s.name, w: 1, primary: true },
        { v: s.phone, w: 0.85, primary: true },
        { v: s.email, w: 0.5 },
        { v: s.products, w: 0.45 },
        { v: s.address, w: 0.3 },
        { v: s.notes, w: 0.2 },
      ],
      ctx,
    );
  }

  private supplierItem(s: any, base: number, ctx: ScoreCtx): SearchResultItem {
    return {
      id: String(s._id),
      type: 'supplier',
      title: s.name,
      subtitle: s.phone || 'بدون رقم',
      icon: '🚚',
      meta: s.address || s.email || '',
      score: base + this.typePrior('supplier', ctx),
    };
  }

  private async searchSuppliers(
    query: string,
    ctx: ScoreCtx,
    canSearchSuppliers: boolean,
  ): Promise<SearchResultItem[]> {
    if (!canSearchSuppliers) return [];
    if (!ctx.tokens.length) return [];
    const suppliers = await this.supplierModel
      .find()
      .select('name phone address email products notes')
      .limit(2000)
      .lean()
      .exec();

    const out: SearchResultItem[] = [];
    for (const s of suppliers as any[]) {
      const base = this.supplierBaseScore(s, ctx);
      if (!base) continue;
      out.push(this.supplierItem(s, base, ctx));
    }
    return this.topN(out);
  }
}
