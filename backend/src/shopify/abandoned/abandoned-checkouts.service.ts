import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit, Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import { Collection, Connection, Types } from 'mongoose';
import { ShopifyAdminService } from '../shopify-admin.service';
import { EmployeeShiftService } from '../../employee-performance/employee-shift.service';
import { MentionsService } from '../../mentions/mentions.service';
import { UsersService } from '../../users/users.service';
import { PresenceGateway } from '../../auth/presence.gateway';
import { FollowUpsService } from '../../followups/followups.service';
import { ABANDONED_FU_REASON, ABANDONED_FU_STATUSES, abandonedFuStatus } from '../../shared/abandoned-followup.constants';
/** Stored follow-up status of «طلب التواصل في وقت لاحق» — the «مؤجّلة التواصل» view. */
const CALL_LATER = ABANDONED_FU_STATUSES.find(s => s.code === 'call-later')?.ar || 'طلب التواصل في وقت لاحق';
import {
  AbandonedState, CONVERT_STALE_MS, CONVERT_TOTAL_TOLERANCE, LEGACY_OUTCOME_LABELS, cairoDay, checkoutAddress, checkoutContact,
  cartRef, checkoutKey, checkoutLines, checkoutMoney, draftOrderPayload, isFollowable, localPhone, money, orderMatchesCheckout, phoneKey,
} from './abandoned-checkout.util';

export interface AbandonedActor { id: string; name: string; isAdmin: boolean; perms: string[] }

/** Sender name of the notices — also the client's routing hint (txId `abandoned:<id>`). */
export const ABANDONED_SENDER = 'نظام السلات المتروكة';
export const ABANDONED_EVENT = 'shopify:abandoned-changed';
const CONFIG_ID = 'global';
/** First run imports this far back (no notices for those — they are not new). */
const FIRST_RUN_BACK_MS = 48 * 3_600_000;
/**
 * The one-time full read (`backfilledAt`) imports every checkout Shopify still lists, so the page
 * shows Shopify's whole count. A checkout untouched for longer than this is imported WITHOUT an
 * assignee or a follow-up (`backfilled:true`) — weeks of old carts must not land on whoever is on
 * shift as dozens of follow-ups with 12h/24h reminders. It is assigned when someone acts on it.
 */
const BACKFILL_FRESH_MS = FIRST_RUN_BACK_MS;
/** Raised when the full read must run again: 2 = also keep checkouts paid at once / with no contact (Dec 4, 2026). */
const BACKFILL_VERSION = 2;
/** Safety cap on the full read: 40 pages × 250. */
const BACKFILL_MAX_PAGES = 40;
/** Each read overlaps the previous one, so a checkout updated during a read is never skipped. */
const CURSOR_OVERLAP_MS = 2 * 60_000;
/** After Shopify refuses the read (missing permission), ask again only this often. */
const REFUSED_RETRY_MS = 10 * 60_000;

type Doc = Record<string, any>;
/** Shown on the page / counted: listed once the customer could be reached. Everything else is kept, unshown. */
const LISTED = { $exists: true };
/** A search that is a number, as staff type it: «#47397253251373», «# 373», «٣٧٣» → its Latin digits; else ''. */
export function numberQuery(search: string): string {
  const s = String(search || '').trim()
    .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
  const m = /^#?\s*(\d+)$/.exec(s);
  return m ? m[1] : '';
}
/** Summary card → the states it counts (null = every state). ⚠ Mirrors `summary()`: listed · open · won. */
const KPI_STATES: Record<string, string[] | null> = {
  listed: null, open: ['open', 'converting'], recovered: ['recovered', 'converted'],
};

/**
 * «السلات المتروكة» — Shopify checkouts the customer did not pay, kept so staff can follow them up.
 *
 * Sources: a read of Shopify's checkout list every 30 s (works with no Shopify setup) and the
 * `checkouts/create|update` webhooks when they are registered (faster). Both go through `ingest`.
 * ⚠ A checkout is assigned and announced exactly once: the first writer to set `listedAt` wins.
 * ⚠ Nothing here creates a Shopify order except `convert`, a deliberate click by an employee, and
 *   it never runs twice for one checkout (`converting` claim + the stored draft id).
 */
@Injectable()
export class AbandonedCheckoutsService implements OnModuleInit {
  private readonly logger = new Logger(AbandonedCheckoutsService.name);
  private polling = false;

  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly shopifyAdmin: ShopifyAdminService,
    private readonly shifts: EmployeeShiftService,
    private readonly mentions: MentionsService,
    private readonly users: UsersService,
    @Optional() private readonly presence?: PresenceGateway,
    @Optional() private readonly followUps?: FollowUpsService,
  ) {}

  private get col(): Collection<Doc> { return this.connection.collection('shopifyabandonedcheckouts') as any; }
  private get cfg(): Collection<Doc> { return this.connection.collection('shopifyabandonedconfig') as any; }

  async onModuleInit() {
    try {
      await Promise.all([
        this.col.createIndex({ state: 1, shopifyCreatedAt: -1 }),
        this.col.createIndex({ assignedTo: 1, state: 1 }),
        this.col.createIndex({ phoneKey: 1 }),
        this.col.createIndex({ token: 1 }),
        this.col.createIndex({ shopifyCheckoutId: 1 }),
        this.col.createIndex({ orderShopifyId: 1 }, { sparse: true }),
        this.col.createIndex({ cartNo: 1 }, { sparse: true }),
      ]);
    } catch (e) { this.logger.warn(`Abandoned checkout indexes: ${(e as Error).message}`); }
    // Background: never holds the start-up.
    setTimeout(() => { void this.numberCarts().catch(e => this.logger.warn(`Abandoned checkout numbers: ${(e as Error).message}`)); }, 0);
  }

  /** Our short sequence (C1, C2 …) — atomic, never reused. */
  private async nextCartNo(): Promise<number> {
    const r: any = await this.cfg.findOneAndUpdate({ _id: 'cart-seq' as any }, { $inc: { n: 1 } },
      { upsert: true, returnDocument: 'after' } as any);
    const doc = r?.value !== undefined ? r.value : r;
    return Number(doc?.n) || 1;
  }

  /** Gives a number to a stored checkout that has none (only the first writer's number sticks). */
  private async assignCartNo(id: unknown): Promise<number> {
    const n = await this.nextCartNo();
    await this.col.updateOne({ _id: id as any, cartNo: { $exists: false } }, { $set: { cartNo: n } });
    const doc = await this.col.findOne({ _id: id as any }, { projection: { cartNo: 1 } });
    return Number(doc?.cartNo) || n;
  }

  /**
   * One pass at start-up: numbers checkouts stored before the short number existed (oldest first), and
   * moves their follow-ups to the short ref (orderRef C<n>, ticket FU-<day>-C<n>; the day is kept) and
   * the phone to 01XXXXXXXXX. Idempotent.
   */
  async numberCarts() {
    const missing = await this.col.find({ cartNo: { $exists: false } }, { projection: { _id: 1 } })
      .sort({ shopifyCreatedAt: 1, _id: 1 }).toArray();
    for (const d of missing) await this.assignCartNo(d._id);
    const linked = await this.col.find({ followUpId: { $exists: true }, cartNo: { $exists: true } },
      { projection: { followUpId: 1, cartNo: 1, phone: 1 } }).toArray();
    const fus = this.connection.collection('followups');
    for (const d of linked) {
      const ref = cartRef(d);
      const fu: any = await fus.findOne({ _id: this.oid(d.followUpId) as any }, { projection: { orderRef: 1, ticketNo: 1, clientPhone: 1 } });
      if (!fu) continue;
      const set: Doc = {};
      if (fu.orderRef !== ref) {
        set.orderRef = ref;
        const m = /^FU-(\d{6})-/.exec(String(fu.ticketNo || ''));
        if (m) set.ticketNo = `FU-${m[1]}-${ref}`;
      }
      const phone = localPhone(fu.clientPhone);
      if (phone && phone !== fu.clientPhone) set.clientPhone = phone;
      if (!Object.keys(set).length) continue;
      await fus.updateOne({ _id: fu._id }, { $set: set });
      await this.col.updateOne({ _id: d._id }, { $set: {
        ...(set.ticketNo ? { 'followUp.ticketNo': set.ticketNo } : {}),
      } }).catch(() => undefined);
    }
    const phones = await this.col.find({ phone: { $regex: /^(\+|00)?20/ } }, { projection: { phone: 1 } }).toArray();
    for (const d of phones) {
      const phone = localPhone(d.phone);
      if (phone !== d.phone) await this.col.updateOne({ _id: d._id }, { $set: { phone } });
    }
  }

  private emit(payload: Record<string, unknown>) {
    try { this.presence?.emitEvent(ABANDONED_EVENT, payload); } catch { /* best effort */ }
  }

  // ── Reading Shopify ───────────────────────────────────────────────────────

  @Cron('*/30 * * * * *', { name: 'shopify-abandoned-checkouts' })
  async pollCron() {
    if (process.env.NODE_ENV === 'test') return;
    await this.poll().catch(e => this.logger.warn(`Abandoned checkouts read failed: ${(e as Error).message}`));
    // Listed checkouts still without a follow-up (nobody was on shift, or listed before the follow-up
    // module carried them) — also when the Shopify read itself is skipped or refused.
    await this.ensureFollowUps().catch(e => this.logger.warn(`Abandoned follow-ups: ${(e as Error).message}`));
  }

  /** One read of Shopify's checkout list. Single-flight; never throws past the cron. */
  async poll(now = Date.now()): Promise<{ read: number; listed: number } | null> {
    if (this.polling) return null;
    if (!(await this.shopifyAdmin.isConfigured())) return null;
    this.polling = true;
    try {
      const conf = ((await this.cfg.findOne({ _id: CONFIG_ID as any })) || {}) as Doc;
      if (conf.refusedAt && now - Date.parse(conf.refusedAt) < REFUSED_RETRY_MS) return null;
      const firstRun = !conf.cursor;
      const since = firstRun ? new Date(now - FIRST_RUN_BACK_MS) : new Date(Date.parse(conf.cursor) - CURSOR_OVERLAP_MS);
      let checkouts: any[];
      try {
        if ((Number(conf.backfillVersion) || (conf.backfilledAt ? 1 : 0)) < BACKFILL_VERSION) await this.backfill(now);
        checkouts = await this.shopifyAdmin.listAbandonedCheckouts({ updatedAtMin: since.toISOString() });
      } catch (e: any) {
        const refused = e?.statusCode === 401 || e?.statusCode === 403;
        await this.cfg.updateOne({ _id: CONFIG_ID as any }, { $set: {
          lastError: refused ? 'permission' : String(e?.message || e).slice(0, 300),
          lastErrorAt: new Date(now).toISOString(),
          ...(refused ? { refusedAt: new Date(now).toISOString() } : {}),
        } }, { upsert: true });
        return null;
      }
      let latest = Date.parse(conf.cursor || '') || since.getTime();
      let listed = 0;
      for (const raw of checkouts) {
        const r = await this.ingest(raw, { quiet: firstRun, source: 'poll' }).catch(err => {
          this.logger.warn(`Abandoned checkout ${raw?.id} skipped: ${(err as Error).message}`); return null;
        });
        if (r?.listed) listed++;
        const t = Date.parse(raw?.updated_at || raw?.created_at || '');
        if (Number.isFinite(t) && t > latest) latest = t;
      }
      await this.cfg.updateOne({ _id: CONFIG_ID as any }, {
        $set: { cursor: new Date(Math.min(latest, now)).toISOString(), lastRunAt: new Date(now).toISOString(), lastRead: checkouts.length },
        $unset: { lastError: '', lastErrorAt: '', refusedAt: '' },
      }, { upsert: true });
      if (now - (Date.parse(conf.reconciledAt || '') || 0) > 5 * 60_000) {
        await this.reconcileRecovered().catch(() => undefined);
        await this.cfg.updateOne({ _id: CONFIG_ID as any }, { $set: { reconciledAt: new Date(now).toISOString() } });
      }
      return { read: checkouts.length, listed };
    } finally {
      this.polling = false;
    }
  }

  /**
   * One full read of Shopify's checkout list, page by page (since_id), quietly — no notices. Fresh
   * checkouts are assigned with a follow-up as usual; older ones are listed without either
   * (see BACKFILL_FRESH_MS). Throws on a refused read, like the regular one. Runs once (`backfilledAt`).
   */
  async backfill(now = Date.now()): Promise<{ read: number; listed: number }> {
    let sinceId = '0';
    let read = 0, listed = 0;
    for (let page = 0; page < BACKFILL_MAX_PAGES; page++) {
      const list = await this.shopifyAdmin.listAbandonedCheckouts({ sinceId });
      for (const raw of list) {
        const t = Date.parse(raw?.updated_at || raw?.created_at || '');
        const old = !Number.isFinite(t) || now - t > BACKFILL_FRESH_MS;
        const r = await this.ingest(raw, { quiet: true, source: 'backfill', backfilled: old }).catch(err => {
          this.logger.warn(`Abandoned checkout ${raw?.id} skipped: ${(err as Error).message}`); return null;
        });
        if (r?.listed) listed++;
      }
      read += list.length;
      if (list.length < 250 || list[list.length - 1]?.id == null) break;
      sinceId = String(list[list.length - 1].id);
    }
    await this.cfg.updateOne({ _id: CONFIG_ID as any },
      { $set: { backfilledAt: new Date(now).toISOString(), backfillVersion: BACKFILL_VERSION, backfillRead: read, backfillListed: listed } }, { upsert: true });
    // Old checkouts whose customer ordered later through the same checkout — any date.
    await this.reconcileRecovered(0).catch(() => undefined);
    this.logger.log(`Abandoned checkouts full read: ${read} read, ${listed} newly listed`);
    if (listed) this.emit({ kind: 'backfill' });
    return { read, listed };
  }

  /** Webhook `checkouts/create|update`. Never throws (Shopify would retry, then disable the webhook). */
  async handleWebhook(raw: any) {
    try {
      const r = await this.ingest(raw, { source: 'webhook' });
      return { received: true, listed: !!r?.listed };
    } catch (e) {
      this.logger.warn(`Abandoned checkout webhook failed: ${(e as Error).message}`);
      return { received: true, handled: false };
    }
  }

  /**
   * Saves / refreshes one checkout. Returns `listed:true` only for the call that first listed it —
   * that call alone assigns it and sends the notices.
   */
  async ingest(raw: any, opts: { quiet?: boolean; source?: string; backfilled?: boolean } = {}): Promise<{ id: string; listed: boolean } | null> {
    const id = checkoutKey(raw);
    if (!id) return null;
    const now = new Date().toISOString();
    const snapshot = await this.snapshotOf(raw, now);
    const existing = await this.col.findOne({ _id: id as any }, { projection: { state: 1, listedAt: 1 } });
    if (raw?.completed_at) {
      // Paid at Shopify: the order arrives through the order webhook, which links it. Close here too.
      // ⚠ Kept even when we never saw it open — the system is the reference, not Shopify (owner, Dec 4, 2026).
      if (!existing) {
        await this.col.updateOne({ _id: id as any }, { $setOnInsert: {
          ...snapshot, lastSeenAt: now, state: 'recovered', recoveredAt: raw.completed_at || now,
          createdAt: now, outcomes: [], source: opts.source || 'poll',
        } }, { upsert: true });
        await this.assignCartNo(id);
      } else {
        const reopenable = ['open', 'closed'].includes(existing.state);
        await this.col.updateOne({ _id: id as any }, { $set: {
          raw, lastSeenAt: now, shopifyUpdatedAt: snapshot.shopifyUpdatedAt,
          ...(reopenable ? { state: 'recovered', recoveredAt: raw.completed_at || now, updatedAt: now } : {}),
        } });
      }
      return { id, listed: false };
    }
    // A closed / recovered / converted record keeps what staff worked on (its display fields and state);
    // Shopify's latest payload is still kept in `raw`. Only an open one follows Shopify.
    if (existing && !['open', 'converting'].includes(existing.state)) {
      await this.col.updateOne({ _id: id as any }, { $set: { raw, lastSeenAt: now, shopifyUpdatedAt: snapshot.shopifyUpdatedAt } });
      return { id, listed: false };
    }
    // ⚠ Stored even before the customer typed a phone / email (not listed, not counted, not shown until then):
    //   nothing Shopify sends is dropped, and nothing here is ever deleted when Shopify purges old checkouts.
    await this.col.updateOne({ _id: id as any }, {
      $set: { ...snapshot, lastSeenAt: now },
      $setOnInsert: { state: 'open', createdAt: now, outcomes: [], source: opts.source || 'poll' },
    }, { upsert: true });
    if (!existing) await this.assignCartNo(id);
    if (!isFollowable(raw)) return { id, listed: false };
    // An old checkout from the full read is dated by Shopify, so the 7-day recovery rate stays true.
    const listedAt = opts.backfilled ? (raw?.created_at ? new Date(raw.created_at).toISOString() : now) : now;
    const first = await this.col.findOneAndUpdate(
      { _id: id as any, listedAt: { $exists: false } },
      { $set: { listedAt, ...(opts.backfilled ? { backfilled: true } : {}) } }, { returnDocument: 'after' } as any);
    const doc: Doc | null = (first as any)?.value !== undefined ? (first as any).value : first;
    if (!doc || !doc.listedAt) return { id, listed: false };
    if (opts.backfilled) { this.emit({ id, kind: 'new' }); return { id, listed: true }; }
    await this.assignAndNotify(doc, !!opts.quiet);
    this.emit({ id, kind: 'new' });
    return { id, listed: true };
  }

  /** Everything the page shows, read from Shopify's payload; `raw` keeps the payload itself, whole. */
  private async snapshotOf(raw: any, now: string): Promise<Doc> {
    const contact = checkoutContact(raw);
    return {
      shopifyCheckoutId: raw?.id != null ? String(raw.id) : '',
      token: raw?.token ? String(raw.token) : '',
      name: raw?.name ? String(raw.name).replace(/^#+/, '') : '',
      client: contact.name, phone: contact.phone, email: contact.email, phoneKey: phoneKey(contact.phone),
      address: checkoutAddress(raw),
      items: await this.withImages(checkoutLines(raw)),
      money: checkoutMoney(raw),
      recoveryUrl: typeof raw?.abandoned_checkout_url === 'string' ? raw.abandoned_checkout_url : '',
      shopifyCreatedAt: raw?.created_at || now,
      shopifyUpdatedAt: raw?.updated_at || raw?.created_at || now,
      note: typeof raw?.note === 'string' ? raw.note.slice(0, 1000) : '',
      raw,
      updatedAt: now,
    };
  }

  /** Product photos from our catalogue by SKU — the checkout payload carries none. */
  private async withImages(lines: ReturnType<typeof checkoutLines>) {
    const skus = [...new Set(lines.map(l => l.sku).filter(Boolean))];
    if (!skus.length) return lines;
    const products = await this.connection.collection('products')
      .find({ code: { $in: skus } }, { projection: { code: 1, imageUrl: 1 } }).toArray();
    const by = new Map(products.map((p: any) => [String(p.code), p]));
    return lines.map(l => {
      const p: any = by.get(l.sku);
      return p ? { ...l, imageUrl: p.imageUrl || '', localProductId: String(p._id) } : l;
    });
  }

  private async assignAndNotify(doc: Doc, quiet: boolean) {
    let assignee: { userId: string; name: string; username?: string; reason?: string } | null = null;
    try { assignee = await this.shifts.resolveAssignee(new Date().toISOString()); } catch { assignee = null; }
    if (assignee?.userId) {
      await this.col.updateOne({ _id: doc._id }, { $set: {
        assignedTo: assignee.userId, assignedToName: assignee.name, assignedToUsername: assignee.username || '',
        assignedAt: new Date().toISOString(), assignmentReason: assignee.reason || 'shift',
      } });
      doc.assignedTo = assignee.userId; doc.assignedToName = assignee.name; doc.assignedToUsername = assignee.username || '';
    }
    await this.ensureFollowUp(doc).catch(e => this.logger.warn(`Abandoned follow-up for ${doc._id}: ${(e as Error).message}`));
    if (quiet) return;
    await this.notify(doc).catch(e => this.logger.warn(`Abandoned checkout notice failed: ${(e as Error).message}`));
  }

  /**
   * ⚠ Wire text parsed by the page (`_abnSysNotice`). The first line never contains «مُسند»,
   *   so the client's new-ORDER branch (headline card + cha-ching) does not fire for it.
   */
  private async notify(doc: Doc) {
    const admins = await this.users.findAdmins();
    const targets = new Set<string>(admins.map(a => String(a._id)));
    if (doc.assignedTo) targets.add(String(doc.assignedTo));
    const total = money(doc.money?.total);
    // Owner (Dec 4, 2026): the customer and the cart value only — no phone, no employee name.
    const line = (_forAssignee: boolean) => [
      `سلة متروكة جديدة: ${doc.client || doc.phone || '-'}`,
      `الإجمالي: ${total} EGP`,
    ].join('\n');
    const rows = [...targets].map(targetUserId => ({
      targetUserId, targetUsername: '', targetName: doc.assignedToName || '',
      fromUserId: 'system', fromName: ABANDONED_SENDER,
      txId: 'abandoned:' + doc._id, txRef: cartRef(doc), commentId: 0,
      commentText: line(targetUserId === String(doc.assignedTo || '')), read: false,
    }));
    const created = await this.mentions.createMany(rows as any);
    for (const m of created as any[]) {
      try {
        this.presence?.emitToUser(String(m.targetUserId), 'mention:new', {
          id: String(m._id), _id: String(m._id), targetUserId: m.targetUserId, targetName: m.targetName,
          fromUserId: m.fromUserId, fromName: m.fromName, txId: m.txId, txRef: m.txRef, commentId: 0,
          commentText: m.commentText, read: false, ts: new Date().toISOString(),
        });
      } catch { /* best effort */ }
    }
  }

  // ── «متابعة سلة متروكة» — the follow-up module carries the contact work ──────

  /** Opens the checkout's follow-up (once). Earlier outcomes (before the follow-up existed) become its trail. */
  private async ensureFollowUp(doc: Doc): Promise<any | null> {
    if (!this.followUps || doc.followUpId) return null;
    if (!doc.cartNo) doc.cartNo = await this.assignCartNo(doc._id); // the follow-up carries the short ref
    const outcomes: Doc[] = Array.isArray(doc.outcomes) ? doc.outcomes : [];
    const last = [...outcomes].reverse().find(o => abandonedFuStatus(o.code));
    const fu = await this.followUps.openForAbandonedCheckout({
      id: String(doc._id), ref: cartRef(doc),
      client: doc.client, phone: doc.phone, total: money(doc.money?.total),
      pieces: (doc.items || []).reduce((s: number, i: Doc) => s + (Number(i.qty) || 0), 0),
      assignedTo: doc.assignedTo, assignedToName: doc.assignedToName, assignedToUsername: doc.assignedToUsername,
      status: doc.state === 'closed' && !last ? 'not-interested' : last?.code,
      history: outcomes.map(o => ({ text: `${LEGACY_OUTCOME_LABELS[o.code] || o.code}${o.note ? ` — ${o.note}` : ''}`, by: o.by, byId: o.byId, at: o.at })),
    });
    if (fu?._id) await this.col.updateOne({ _id: doc._id }, { $set: { followUpId: String(fu._id) } });
    return fu;
  }

  /** Checkouts listed before the follow-up module carried them (or when nobody was on shift). */
  async ensureFollowUps(limit = 50) {
    if (!this.followUps) return;
    // An old checkout from the full read waits for someone to act on it (or an admin to assign it).
    const docs = await this.col.find({ state: { $in: ['open', 'closed'] }, listedAt: { $exists: true }, followUpId: { $exists: false },
      $or: [{ backfilled: { $ne: true } }, { assignedTo: { $nin: ['', null] } }] },
      { projection: { raw: 0 } }).limit(limit).toArray();
    for (const d of docs) await this.ensureFollowUp(d).catch(() => undefined);
  }

  statuses() {
    return { reason: ABANDONED_FU_REASON, statuses: ABANDONED_FU_STATUSES };
  }

  /** All the statuses through one endpoint (code or stored Arabic). Opens the follow-up first if missing. */
  async setStatus(id: string, body: { status?: string; note?: string; deferUntil?: string; deferReason?: string }, actor: AbandonedActor) {
    if (!this.followUps) throw new ServiceUnavailableException('وحدة المتابعات غير متاحة');
    const doc = await this.getOr404(id);
    if (doc.state === 'recovered' || doc.state === 'converted') throw new ConflictException('أصبحت السلة طلبًا — المتابعة مغلقة');
    let fuId = doc.followUpId;
    if (!fuId && !doc.assignedTo && actor.id) {
      // An old, unassigned checkout (full read): whoever acts on it first takes it.
      const set = { assignedTo: actor.id, assignedToName: actor.name, assignedToUsername: '',
        assignedAt: new Date().toISOString(), assignmentReason: 'self' };
      const won = await this.col.updateOne({ _id: doc._id, assignedTo: { $in: ['', null] } }, { $set: set });
      if (won.modifiedCount) Object.assign(doc, set);
      else Object.assign(doc, await this.col.findOne({ _id: doc._id }, { projection: { raw: 0 } }));
      fuId = doc.followUpId;
    }
    if (!fuId) fuId = (await this.ensureFollowUp(doc))?._id;
    if (!fuId) throw new ConflictException('لا يوجد موظف متاح لإسناد المتابعة إليه الآن');
    await this.followUps.setAbandonedStatus(String(fuId), String(body?.status || ''), String(body?.note || ''), actor,
      { until: body?.deferUntil, reason: body?.deferReason });
    this.emit({ id: doc._id, kind: 'status' });
    return this.detail(id);
  }

  // ── Orders arriving from Shopify ──────────────────────────────────────────

  /** Called by ShopifyService.handleOrder for every new order. Never throws. */
  async onOrderCreated(rawOrder: any, order: { _id: unknown; ref?: string }) {
    try {
      const or: Doc[] = [];
      if (rawOrder?.id != null) or.push({ orderShopifyId: String(rawOrder.id) });
      if (rawOrder?.checkout_id != null) or.push({ shopifyCheckoutId: String(rawOrder.checkout_id) });
      if (rawOrder?.checkout_token) or.push({ token: String(rawOrder.checkout_token) });
      if (!or.length) return;
      const docs = await this.col.find({ $or: or }).toArray();
      const now = new Date().toISOString();
      for (const doc of docs) {
        if (!orderMatchesCheckout(rawOrder, doc as any)) continue;
        const ours = doc.orderShopifyId && doc.orderShopifyId === String(rawOrder.id);
        await this.col.updateOne({ _id: doc._id }, { $set: {
          ...(ours ? {} : { state: 'recovered', recoveredAt: rawOrder.created_at || now }),
          orderShopifyId: String(rawOrder.id), orderId: String(order._id), orderRef: String(order.ref || '').replace(/^#+/, ''),
          updatedAt: now,
        } });
        const ref = String(order.ref || '').replace(/^#+/, '');
        await this.followUps?.closeAbandoned(String(doc._id), ours ? 'converted' : 'recovered', ref ? `الطلب #${ref}` : '').catch(() => undefined);
        this.emit({ id: doc._id, kind: ours ? 'converted' : 'recovered' });
      }
    } catch (e) {
      this.logger.warn(`Abandoned checkout link failed: ${(e as Error).message}`);
    }
  }

  /** Open checkouts whose order already arrived (missed link). Last 14 days; `days = 0` = any date. */
  async reconcileRecovered(days = 14) {
    const filter: Doc = { state: { $in: ['open', 'closed'] } };
    if (days > 0) filter.shopifyCreatedAt = { $gte: new Date(Date.now() - days * 86_400_000).toISOString() };
    const open = await this.col.find(filter, { projection: { token: 1, shopifyCheckoutId: 1 } }).toArray();
    const tokens = open.map(d => d.token).filter(Boolean);
    if (!tokens.length) return;
    const orders = await this.connection.collection('shopifyorders').find(
      { 'rawData.checkout_token': { $in: tokens } },
      { projection: { ref: 1, shopifyId: 1, 'rawData.checkout_token': 1, 'rawData.checkout_id': 1, 'rawData.id': 1, 'rawData.created_at': 1 } },
    ).toArray();
    for (const o of orders as any[]) await this.onOrderCreated(o.rawData, o);
  }

  // ── Reading for the page ──────────────────────────────────────────────────

  private present(doc: Doc, sameDay: Doc[] = []) {
    const { raw, phoneKey: _pk, ...rest } = doc;
    return { ...rest, id: String(doc._id), sameDayOrders: sameDay };
  }

  async status() {
    const conf = ((await this.cfg.findOne({ _id: CONFIG_ID as any })) || {}) as Doc;
    return {
      configured: await this.shopifyAdmin.isConfigured(),
      lastRunAt: conf.lastRunAt || null,
      lastError: conf.lastError || null,
      lastErrorAt: conf.lastErrorAt || null,
    };
  }

  /**
   * `active` (the Shopify tab's number, owner Dec 4, 2026) = carts being worked on: in follow-up and either new
   * or already taken by someone — the old carts imported from Shopify's history that nobody picked up are left out.
   * `open` = every cart in follow-up (the view's own count); `mine` = assigned to the reader.
   * `done` / `closed` / `all` = the other views' counts (the views list shows a number on every view — owner,
   * Dec 4, 2026). ⚠ Same filters as `list()`.
   */
  async counts(actor: AbandonedActor) {
    const inFollowUp = { state: { $in: ['open', 'converting'] }, listedAt: LISTED };
    const [open, active, mine, later, done, closed, all] = await Promise.all([
      this.col.countDocuments(inFollowUp),
      this.col.countDocuments({ ...inFollowUp, $or: [{ backfilled: { $ne: true } }, { assignedTo: { $nin: ['', null] } }, { followUpId: { $exists: true } }] }),
      this.col.countDocuments({ ...inFollowUp, assignedTo: actor.id }),
      this.col.countDocuments({ ...inFollowUp, 'followUp.status': CALL_LATER }),
      this.col.countDocuments({ state: { $in: ['recovered', 'converted'] }, listedAt: LISTED }),
      this.col.countDocuments({ state: 'closed', listedAt: LISTED }),
      this.col.countDocuments({ listedAt: LISTED }),
    ]);
    return { open, active, mine, later, done, closed, all };
  }

  /** The page's filter: a view and a search (name, email, phone, Shopify / short number, order). */
  private filterFor(actor: AbandonedActor, q: Record<string, string>): { view: string; filter: Doc } {
    const view = ['open', 'mine', 'later', 'done', 'closed', 'all'].includes(q.view) ? q.view : 'open';
    // Only listed checkouts are shown; the others are kept as a record (no way to reach / paid at once).
    const filter: Doc = { listedAt: LISTED };
    if (view === 'open') filter.state = { $in: ['open', 'converting'] };
    if (view === 'mine') { filter.state = { $in: ['open', 'converting'] }; filter.assignedTo = actor.id; }
    // «مؤجّلة التواصل» (owner, Dec 4, 2026): the customer asked to be called later — soonest callback first (list()).
    if (view === 'later') { filter.state = { $in: ['open', 'converting'] }; filter['followUp.status'] = CALL_LATER; }
    if (view === 'done') filter.state = { $in: ['recovered', 'converted'] };
    if (view === 'closed') filter.state = 'closed';
    // A summary card clicked (owner, Dec 4, 2026 — like the orders tab's cards): the checkouts that card counts,
    // in the strip's period. ⚠ Same states and the same date comparison as `summary()`, so a card's number equals
    // the rows it opens. It replaces the view's state filter.
    const kpi = Object.prototype.hasOwnProperty.call(KPI_STATES, String(q.kpi || '')) ? KPI_STATES[String(q.kpi)] : undefined;
    const from = Date.parse(String(q.kpiFrom || '')), to = Date.parse(String(q.kpiTo || ''));
    if (kpi !== undefined && Number.isFinite(from) && Number.isFinite(to) && to > from && to - from <= 400 * 86_400_000) {
      delete filter.state; delete filter.assignedTo; delete filter['followUp.status'];
      if (kpi) filter.state = { $in: kpi };
      filter.$expr = { $and: [
        { $gte: [{ $toDate: '$shopifyCreatedAt' }, new Date(from)] },
        { $lt: [{ $toDate: '$shopifyCreatedAt' }, new Date(to)] }] };
    }
    const search = String(q.q || '').trim().slice(0, 60);
    if (search) {
      const rx = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      const key = phoneKey(search) || search.replace(/\D/g, '');
      const short = /^#?c?(\d{1,7})$/i.exec(search);
      // Shopify's long checkout number as staff copy it (owner, Dec 4, 2026): «#47397253251373», its last digits
      // «373» / «#373», Arabic digits. The «#» is not part of the stored number, so a number search also matches
      // the digits alone — anywhere in it (a tail like «251373» finds it too).
      const num = numberQuery(search);
      const numRx = num.length >= 3 ? new RegExp(num) : null;
      filter.$or = [{ client: rx }, { email: rx }, { name: rx }, { orderRef: rx }, ...(short ? [{ cartNo: Number(short[1]) }] : []),
        ...(numRx ? [{ name: numRx }, { shopifyCheckoutId: numRx }] : []),
        ...(key.length >= 4 ? [{ phoneKey: new RegExp(key) }] : [])];
    }
    return { view, filter };
  }

  async list(actor: AbandonedActor, q: Record<string, string> = {}) {
    const { view, filter } = this.filterFor(actor, q);
    const limit = [15, 30, 50, 100].includes(Number(q.limit)) ? Number(q.limit) : 30;
    const page = Math.max(1, Math.floor(Number(q.page) || 1));
    const [total, docs, counts, summary, load] = await Promise.all([
      this.col.countDocuments(filter),
      this.col.find(filter, { projection: { raw: 0 } }).sort(view === 'later' ? { 'followUp.deferredUntil': 1, _id: 1 } : { shopifyCreatedAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
      this.counts(actor),
      this.summary({ from: q.kpiFrom, to: q.kpiTo }),
      // Open checkouts per employee — shown beside each name in the assign window, like the orders tab.
      this.col.aggregate([{ $match: { state: { $in: ['open', 'converting'] }, listedAt: LISTED, assignedTo: { $nin: ['', null] } } },
        { $group: { _id: '$assignedTo', n: { $sum: 1 } } }]).toArray(),
    ]);
    const sameDay = await this.sameDayOrders(docs);
    return {
      rows: docs.map(d => this.present(d, sameDay.get(String(d._id)) || [])),
      total, page, limit, pages: Math.max(1, Math.ceil(total / limit)), view, counts, summary,
      assignmentCounts: Object.fromEntries(load.map((x: any) => [String(x._id), x.n])),
      statuses: ABANDONED_FU_STATUSES,
    };
  }

  /**
   * Rows for the Excel export: the chosen checkouts (`ids`), else everything the current view and search
   * match (newest first, at most 5000). Display fields only — never the Shopify payload. The file itself
   * is written in the browser, behind the app's export gate (`data-export`, else a manager code).
   */
  async exportRows(actor: AbandonedActor, q: Record<string, string> = {}) {
    const ids = String(q.ids || '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 5000);
    const filter: Doc = ids.length ? { _id: { $in: ids as any[] }, listedAt: LISTED } : this.filterFor(actor, q).filter;
    const docs = await this.col.find(filter, { projection: { raw: 0 } }).sort({ shopifyCreatedAt: -1, _id: -1 }).limit(5000).toArray();
    return { rows: docs.map(d => this.present(d)), total: docs.length };
  }

  /**
   * Header figures: open checkouts and their value; checkouts listed in the last 7 days and how many of
   * those became orders (customer paid, or staff converted) with their value — the recovery rate.
   */
  async summary(range?: { from?: string; to?: string }) {
    const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const from = Date.parse(String(range?.from || '')), to = Date.parse(String(range?.to || ''));
    const hasPeriod = Number.isFinite(from) && Number.isFinite(to) && to > from && to - from <= 400 * 86_400_000;
    const won = { $in: ['$state', ['recovered', 'converted']] };
    const open = { $in: ['$state', ['open', 'converting']] };
    const money = { $ifNull: ['$money.total', 0] };
    const [openNow, week, period] = await Promise.all([
      this.col.aggregate([{ $match: { state: { $in: ['open', 'converting'] }, listedAt: LISTED } },
        { $group: { _id: null, n: { $sum: 1 }, value: { $sum: money } } }]).toArray(),
      this.col.aggregate([{ $match: { listedAt: { $gte: since } } },
        { $group: { _id: null, listed: { $sum: 1 },
          won: { $sum: { $cond: [won, 1, 0] } },
          wonValue: { $sum: { $cond: [won, money, 0] } } } }]).toArray(),
      // The KPI strip's period (owner, Dec 4, 2026 — like the orders tab's report): checkouts the customer
      // LEFT in it (Shopify's date; it carries an offset, so it is compared as a date, not as text).
      hasPeriod ? this.col.aggregate([
        { $match: { listedAt: LISTED } },
        { $match: { $expr: { $and: [
          { $gte: [{ $toDate: '$shopifyCreatedAt' }, new Date(from)] },
          { $lt: [{ $toDate: '$shopifyCreatedAt' }, new Date(to)] }] } } },
        { $group: { _id: null, listed: { $sum: 1 }, value: { $sum: money },
          open: { $sum: { $cond: [open, 1, 0] } }, openValue: { $sum: { $cond: [open, money, 0] } },
          won: { $sum: { $cond: [won, 1, 0] } }, wonValue: { $sum: { $cond: [won, money, 0] } },
          closed: { $sum: { $cond: [{ $eq: ['$state', 'closed'] }, 1, 0] } } } }]).toArray() : Promise.resolve([]),
    ]);
    const o: any = openNow[0] || {}, w: any = week[0] || {}, p: any = period[0] || {};
    const r2 = (n: number) => Math.round((n || 0) * 100) / 100;
    return {
      openCount: o.n || 0, openValue: r2(o.value),
      listed7: w.listed || 0, recovered7: w.won || 0, recoveredValue7: r2(w.wonValue),
      rate7: w.listed ? Math.round((w.won / w.listed) * 1000) / 10 : 0,
      period: hasPeriod ? {
        from: new Date(from).toISOString(), to: new Date(to).toISOString(),
        listed: p.listed || 0, value: r2(p.value), open: p.open || 0, openValue: r2(p.openValue),
        recovered: p.won || 0, recoveredValue: r2(p.wonValue), closed: p.closed || 0,
        rate: p.listed ? Math.round((p.won / p.listed) * 1000) / 10 : 0,
      } : null,
    };
  }

  /** Orders from the same phone on the same Cairo day (the recovery order itself excluded). */
  private async sameDayOrders(docs: Doc[]): Promise<Map<string, Doc[]>> {
    const out = new Map<string, Doc[]>();
    const keyed = docs.filter(d => d.phoneKey && d.shopifyCreatedAt);
    if (!keyed.length) return out;
    const earliest = Math.min(...keyed.map(d => Date.parse(d.shopifyCreatedAt)).filter(Number.isFinite));
    if (!Number.isFinite(earliest)) return out;
    const orders = await this.connection.collection('shopifyorders').find(
      { shopifyCreatedAt: { $gte: new Date(earliest - 86_400_000).toISOString() }, phone: { $nin: ['', null] } },
      { projection: { ref: 1, phone: 1, shopifyCreatedAt: 1, cancelled: 1 } },
    ).limit(2000).toArray();
    for (const d of keyed) {
      const day = cairoDay(d.shopifyCreatedAt);
      const hits = orders.filter((o: any) => phoneKey(o.phone) === d.phoneKey && cairoDay(o.shopifyCreatedAt) === day
        && String(o._id) !== String(d.orderId || ''))
        .map((o: any) => ({ id: String(o._id), ref: String(o.ref || '').replace(/^#+/, ''), at: o.shopifyCreatedAt, cancelled: !!o.cancelled }));
      if (hits.length) out.set(String(d._id), hits);
    }
    return out;
  }

  private async getOr404(id: string): Promise<Doc> {
    const doc = await this.col.findOne({ _id: String(id) as any });
    if (!doc) throw new NotFoundException('السلة غير موجودة');
    return doc;
  }

  async detail(id: string) {
    const doc = await this.getOr404(id);
    const [sameDay, followUpDoc] = await Promise.all([
      this.sameDayOrders([doc]),
      doc.followUpId ? this.connection.collection('followups').findOne({ _id: this.oid(doc.followUpId) as any }) : null,
    ]);
    return { ...this.present(doc, sameDay.get(String(doc._id)) || []), followUpDoc: followUpDoc || null, statuses: ABANDONED_FU_STATUSES };
  }

  private oid(id: string) {
    try { return new Types.ObjectId(String(id)); } catch { return String(id); }
  }

  // ── Staff actions ─────────────────────────────────────────────────────────

  async reassign(id: string, userId: string, actor: AbandonedActor) {
    const user: any = await this.users.findById(String(userId || ''));
    if (!user || user.isActive === false) throw new BadRequestException('الموظف غير موجود أو غير نشط');
    const res = await this.col.updateOne({ _id: String(id) as any, state: { $in: ['open', 'closed'] } }, { $set: {
      assignedTo: String(user._id), assignedToName: user.name || user.username, assignedToUsername: user.username || '',
      assignedAt: new Date().toISOString(), assignmentReason: 'manual', assignedBy: actor.name,
    } });
    if (!res.matchedCount) throw new ConflictException('لا يمكن إسناد هذه السلة');
    const fuId = (await this.col.findOne({ _id: String(id) as any }, { projection: { followUpId: 1 } }))?.followUpId;
    if (fuId && this.followUps) await this.followUps.update(String(fuId), {
      responsibleId: String(user._id), responsibleName: user.name || user.username, responsibleUsername: user.username || '',
    } as any).catch(() => null);
    // An old checkout from the full read had no follow-up yet — the assignment opens it.
    if (!fuId) {
      const fresh = await this.col.findOne({ _id: String(id) as any }, { projection: { raw: 0 } });
      if (fresh) await this.ensureFollowUp(fresh).catch(e => this.logger.warn(`Abandoned follow-up for ${id}: ${(e as Error).message}`));
    }
    this.emit({ id, kind: 'assign' });
    return this.detail(id);
  }

  /**
   * Turns the checkout into a real Shopify order: a draft order recreating it, completed unpaid
   * (cash on delivery). The order then arrives through the normal orders/create webhook and joins
   * the usual confirmation path — this method writes nothing else in the ERP.
   *
   * ⚠ One order per checkout: the `converting` claim is atomic, and a draft already created by an
   *   earlier attempt is reused, never created again.
   * ⚠ If Shopify now prices the draft differently from the checkout, nothing is completed until the
   *   employee accepts the new total (`acceptTotal`) — they quoted the checkout total to the customer.
   */
  async convert(id: string, body: { acceptTotal?: number } = {}, actor: AbandonedActor) {
    if (!actor.isAdmin && !actor.perms.includes('shopify-abandoned-convert')) throw new ForbiddenException('لا تملك صلاحية تحويل السلة إلى طلب');
    const doc = await this.getOr404(id);
    if (doc.state === 'recovered' || doc.state === 'converted') throw new ConflictException('هذه السلة أصبحت طلبًا بالفعل' + (doc.orderRef ? ` (#${doc.orderRef})` : ''));
    if (!doc.raw) throw new BadRequestException('بيانات السلة غير مكتملة');
    const paid = await this.connection.collection('shopifyorders').findOne(
      { $or: [{ 'rawData.checkout_token': doc.token || '__none__' }, { 'rawData.checkout_id': Number(doc.shopifyCheckoutId) || -1 }] },
      { projection: { ref: 1, rawData: 1 } });
    if (paid) {
      await this.onOrderCreated((paid as any).rawData, paid as any);
      throw new ConflictException(`العميل أكمل الطلب بنفسه (#${String((paid as any).ref || '').replace(/^#+/, '')})`);
    }
    const now = Date.now();
    const claim = await this.col.findOneAndUpdate(
      { _id: doc._id, $or: [{ state: { $in: ['open', 'closed'] } },
        { state: 'converting', convertStartedAt: { $lt: new Date(now - CONVERT_STALE_MS).toISOString() } }] },
      { $set: { state: 'converting', convertStartedAt: new Date(now).toISOString(), convertBy: actor.name, prevState: doc.state === 'converting' ? 'open' : doc.state } },
      { returnDocument: 'after' } as any);
    const claimed: Doc | null = (claim as any)?.value !== undefined ? (claim as any).value : claim;
    if (!claimed || claimed.state !== 'converting') throw new ConflictException('يجري تحويل هذه السلة الآن');

    const release = async (extra: Doc = {}) => {
      await this.col.updateOne({ _id: doc._id, state: 'converting' }, { $set: { state: claimed.prevState || 'open', ...extra }, $unset: { convertStartedAt: '' } });
    };
    try {
      let draft: any = claimed.draftOrderId ? await this.shopifyAdmin.getDraftOrder(claimed.draftOrderId).catch(() => null) : null;
      if (!draft) {
        draft = await this.shopifyAdmin.createDraftOrder(draftOrderPayload(doc.raw, { by: actor.name, ref: doc.name || String(doc._id) }));
        if (!draft?.id) throw new ServiceUnavailableException('لم يُنشئ Shopify الطلب');
        await this.col.updateOne({ _id: doc._id }, { $set: { draftOrderId: String(draft.id) } });
      }
      if (draft.status !== 'completed') {
        const expected = money(doc.money?.total);
        const draftTotal = money(draft.total_price);
        const accepted = body?.acceptTotal !== undefined && Math.abs(money(body.acceptTotal) - draftTotal) <= 0.01;
        if (Math.abs(draftTotal - expected) > CONVERT_TOTAL_TOLERANCE && !accepted) {
          await release();
          throw new ConflictException({ code: 'ABANDONED_TOTAL_CHANGED', message: `الإجمالي في Shopify الآن ${draftTotal} بدلًا من ${expected}`, draftTotal, expected });
        }
        draft = await this.shopifyAdmin.completeDraftOrder(String(draft.id));
      }
      const orderShopifyId = draft?.order_id != null ? String(draft.order_id) : '';
      const at = new Date().toISOString();
      await this.col.updateOne({ _id: doc._id }, {
        $set: { state: 'converted', convertedAt: at, convertedBy: actor.name, convertedById: actor.id, orderShopifyId, updatedAt: at },
        $unset: { convertStartedAt: '', convertError: '', convertErrorAt: '' },
        $push: { outcomes: { code: 'converted', note: '', by: actor.name, byId: actor.id, at } } as any,
      });
      // The order webhook may already have arrived before we stored its id.
      if (orderShopifyId) {
        const order: any = await this.connection.collection('shopifyorders').findOne({ shopifyId: orderShopifyId }, { projection: { ref: 1, rawData: 1 } });
        if (order) await this.onOrderCreated(order.rawData, order);
      }
      void this.followUps?.closeAbandoned(String(doc._id), 'converted', `بواسطة ${actor.name}`);
      this.emit({ id: doc._id, kind: 'converted' });
      return this.detail(id);
    } catch (e: any) {
      if (e instanceof ConflictException) throw e;
      const refused = e?.statusCode === 403 || e?.statusCode === 401;
      // Shopify answers «requires merchant approval for …draft_orders scope» when the app's NEW version carries the
      // scope but the store has not approved it yet (Dec 4, 2026) — adding it to the app is not enough.
      const awaitingApproval = refused && /merchant approval/i.test(JSON.stringify(e?.shopifyErrors ?? e?.message ?? ''));
      const message = awaitingApproval
        ? 'صلاحية إنشاء الطلبات (write_draft_orders) مضافة لتطبيق Shopify، لكن المتجر لم يوافق عليها بعد. يوافق عليها مالك المتجر من Shopify ← الإعدادات ← التطبيقات ← التطبيق ← مراجعة الصلاحيات (أو بإعادة تثبيت التطبيق من لوحة المطوّر).'
        : refused
          ? 'تطبيق Shopify لا يملك صلاحية إنشاء الطلبات (write_draft_orders). أضفها من إعدادات التطبيق في Shopify، ثم وافق عليها من المتجر.'
          : `تعذّر إنشاء الطلب في Shopify: ${String(e?.message || e).slice(0, 200)}`;
      await release({ convertError: message, convertErrorAt: new Date().toISOString() });
      throw new ServiceUnavailableException(message);
    }
  }
}

export type { AbandonedState };
