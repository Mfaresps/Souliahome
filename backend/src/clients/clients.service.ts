import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model } from 'mongoose';
import { buildClientProfiles, clientCode, clientPhone, shopifyContact } from './client-profile.util';
import { toLatinDigits } from '../shared/digits.util';
import { normalizeCity } from '../shared/normalize-city.util';
import { SEGMENT_KEYS, SEGMENT_RULES, badgeOf, deliveredSpend, governorateOf, segmentContext, segmentSort, segmentValue, segmentsFor } from './client-segments.util';

const COMMON = '_id client phone customerEmail shopifyCustomerId ref total deposit remaining date transactionDate createdAt shopifyCreatedAt '
  + 'cancelled payStatus cancelReason cancelReasonCode shippingAddress shippingCity shippingGov';
@Injectable()
export class ClientsService {
  constructor(@InjectModel('Transaction') private readonly transactions: Model<any>,
    @InjectModel('ShopifyOrder') private readonly orders: Model<any>,
    @InjectModel('ReturnRequest') private readonly returns: Model<any>,
    @InjectModel('FollowUp') private readonly followups: Model<any>,
    @InjectModel('ClientContact') private readonly contacts: Model<any>,
    @InjectModel('Complaint') private readonly complaints: Model<any>,
    @Optional() @InjectConnection() private readonly connection?: Connection) {}

  private profileRead: Promise<any[]> | null = null;

  async profiles() {
    // Share concurrent list/profile/ticket reads; retain no stale server-side snapshot.
    if (this.profileRead) return this.profileRead;
    const task = this.readProfiles();
    this.profileRead = task;
    try { return await task; } finally { if (this.profileRead === task) this.profileRead = null; }
  }
  private async readProfiles() {
    const [transactions, orders, returns, followups, contacts, carts] = await Promise.all([
      this.transactions.find({ type: 'مبيعات' }).select(COMMON + ' type depMethod depositReceipts.source depositReceipts.amount shopifyOrderId pickupStatus deliveredAt bostaStatus bostaShippingStatus failedDelivery shipIssueState'
        + ' bostaOrderId deliverySource shipCo carrierCode shipmentAttempts.bostaOrderId afterSales.caseId afterSales.shipments'
        + ' afterSales.role afterSales.kind afterSales.caseRef afterSales.originalTransactionId afterSales.originalRef afterSales.creditApplied'
        + ' bostaIsDelayed bostaDeliveryException.code bostaLastTrackingUpdate.status bostaLastTrackingUpdate.reason bostaLastTrackingUpdate.reasonAr').lean().exec(),
      this.orders.find().select(COMMON + ' shopifyId status shipWithoutDeposit depositAmount depositReceipts.status depositReceipts.amount depositReceipts.source rawData.customer.id rawData.customer.email rawData.contact_email rawData.email').lean().exec(),
      this.returns.find().select('originalTransactionId originalRef returnTxId returnTxRef approvedAt createdAt total reason reasonDetails requestKind status reversedAt'
        + ' workflow.version workflow.ref workflow.stage workflow.approvedAt workflow.receivedAt workflow.replacementTxId workflow.replacementRef'
        + ' workflow.quote.refundDue workflow.quote.collectDue workflow.quote.creditApplied workflow.refund.amount workflow.collection.amount').lean().exec(),
      this.followups.find({ reason: 'عملية تأكيد الطلب', status: 'العميل ألغى الطلب', cancelled: { $ne: true }, autoSource: { $ne: 'shipping-issue' } })
        .select('transactionId shopifyOrderId status reason resolution orderOutcome cancelled autoSource').lean().exec(),
      this.contacts.find().select('key email updatedAt').sort({ updatedAt: -1 }).lean().exec(),
      // Listed abandoned checkouts (shopifyabandonedcheckouts) — a customer with only a cart still has a profile.
      this.connection?.db ? this.connection.db.collection('shopifyabandonedcheckouts').find({ listedAt: { $exists: true } }, {
        projection: { client: 1, phone: 1, email: 1, shopifyCreatedAt: 1, listedAt: 1, 'money.total': 1, state: 1, cartNo: 1, name: 1,
          'followUp.status': 1, orderRef: 1, address: 1, 'raw.customer.id': 1 } }).toArray().catch(() => []) : Promise.resolve([]),
    ]);
    const normalized = orders.map((r: any) => ({ ...r, customerEmail: r.customerEmail || shopifyContact(r.rawData).customerEmail,
      shopifyCustomerId: r.shopifyCustomerId || shopifyContact(r.rawData).shopifyCustomerId }));
    const cartRows = (carts as any[]).map(c => ({ ...c, raw: undefined, shopifyCustomerId: c.raw?.customer?.id != null ? String(c.raw.customer.id) : '' }));
    const profiles = buildClientProfiles(transactions, normalized, returns, followups, cartRows);
    const overrides = new Map(contacts.map((r: any) => [r.key, r.email]));
    const aliasOwners = new Map<string, Set<string>>();
    for (const p of profiles) for (const alias of [...p.phones.map(phone => 'p:' + clientPhone(phone)), ...p.emails.map(email => 'e:' + email)]) {
      if (!aliasOwners.has(alias)) aliasOwners.set(alias, new Set());
      aliasOwners.get(alias)!.add(p.key);
    }
    const legacyOverrides = new Map<string, string>();
    for (const c of contacts as any[]) {
      const keys = aliasOwners.get(c.key);
      if (keys?.size === 1) {
        const key = [...keys][0];
        if (!legacyOverrides.has(key)) legacyOverrides.set(key, c.email);
      }
    }
    return profiles.map(p => {
      // Keep a manually entered contact when a legacy phone identity later gains a Shopify ID.
      // A shared number never transfers an override between different customers.
      const hasOverride = overrides.has(p.key) || legacyOverrides.has(p.key);
      return { ...p, email: overrides.has(p.key) ? overrides.get(p.key) : legacyOverrides.get(p.key) ?? p.email,
        emailSource: hasOverride ? 'manual' : p.email ? 'shopify' : '' };
    });
  }
  /**
   * The customers list, by segment (owner, Dec 4, 2026 — client-segments.util.ts). `segment` / `gov` narrow it;
   * every reply also carries each segment's count + value (within the chosen governorate) and the governorates'
   * counts (within the chosen segment), so the bar and the chips always describe what a click would show.
   * Totals only — no name leaves through them (the list's page rule still applies to the rows).
   */
  async list(page = 1, includeTotal = false, query = '', segment = '', gov = '', withKpi = true) {
    const pageSize = 30;
    const all = await this.profiles();
    const ctx = segmentContext(all);
    const items = all.map((p: any) => ({ p, segs: segmentsFor(p, ctx), gov: governorateOf(p) }));
    const seg = (SEGMENT_KEYS as readonly string[]).includes(segment) ? segment : '';
    const g = gov === 'none' ? 'none' : gov ? normalizeCity(gov) || '' : '';
    const govMatch = (x: { gov: string }) => !g || (g === 'none' ? !x.gov : x.gov === g);
    const inGov = items.filter(govMatch);
    const segments = Object.fromEntries(SEGMENT_KEYS.map(k => {
      const members = inGov.filter(x => x.segs.includes(k));
      return [k, { count: members.length, value: Math.round(members.reduce((n, x) => n + segmentValue(x.p, k), 0) * 100) / 100 }];
    }));
    const govCounts = new Map<string, number>();
    for (const x of items) if (!seg || x.segs.includes(seg as any)) govCounts.set(x.gov || 'none', (govCounts.get(x.gov || 'none') || 0) + 1);
    const govs = [...govCounts].map(([name, count]) => ({ gov: name, count })).sort((a, b) => b.count - a.count);
    let rows = items.filter(x => (!seg || x.segs.includes(seg as any)) && govMatch(x));
    const tokens = toLatinDigits(String(query || '')).normalize('NFKC').trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.length) rows = rows.filter(({ p }) => {
      const searchable = toLatinDigits([p.name, ...(p.phones || []), p.phone, p.email]
        .filter(Boolean).join(' ')).normalize('NFKC').toLocaleLowerCase();
      return tokens.every(token => searchable.includes(token));
    });
    const order = seg ? segmentSort(seg) : (a: any, b: any) => (Number(b.stats?.orders) || 0) - (Number(a.stats?.orders) || 0);
    rows.sort((a, b) => order(a.p, b.p));
    const slice = rows.slice((page - 1) * pageSize, page * pageSize)
      .map(({ p, segs, gov: place }) => {
        const { history, addresses, returns, emails, abandoned, ...profile } = p;
        // `spent` = what the customer actually paid for, i.e. delivered orders (owner, Dec 4, 2026 — replaces «المتبقي» in the list).
        return { ...profile, segments: segs, badge: badgeOf(segs), gov: place, spent: deliveredSpend(p).spend };
      });
    return {
      rows: slice,
      page,
      pageSize,
      hasMore: page * pageSize < rows.length,
      ...(includeTotal ? { total: rows.length } : {}),
      segment: seg, gov: g, rules: SEGMENT_RULES,
      // Segment / governorate counts and values are KPIs — admins only (owner, Dec 4, 2026); others get the names.
      ...(withKpi ? { customers: inGov.length, segments, govs } : { govs: govs.map(x => ({ gov: x.gov })) }),
    };
  }
  async profile(key: string) {
    return this.resolveProfile(await this.profiles(), key);
  }
  private resolveProfile(profiles: any[], key: string) {
    const code = key.match(/(?:^|~)(CL-[a-f\d]{20})$/i)?.[1]?.toUpperCase();
    let profile = profiles.find(p => p.key === key || code && p.code === code);
    if (!profile && key) {
      const matches = profiles.filter(p => {
        const aliases = [...p.phones.map((phone: string) => 'p:' + clientPhone(phone)), ...p.emails.map((email: string) => 'e:' + email)];
        return aliases.some(alias => alias === key || code && clientCode(alias) === code);
      });
      if (matches.length === 1) profile = matches[0];
    }
    if (!profile) throw new NotFoundException('العميل غير موجود');
    return profile;
  }
  async orderProfile(id: string, source = 'shopify') {
    if (!id) throw new NotFoundException('سجل العميل غير متاح');
    const profiles = await this.profiles();
    // A cart's window opens its customer's profile (owner, Dec 4, 2026).
    if (source === 'abandoned') {
      const owner = profiles.find(p => (p.abandoned || []).some((c: any) => c.id === id));
      if (!owner) throw new NotFoundException('سجل العميل غير متاح');
      return owner;
    }
    let profile = profiles.find(p => p.history.some((r: any) => source === 'transaction'
      ? r.source === 'transaction' && r.id === id : r.orderId === id || r.source === 'shopify' && r.id === id)
      || source === 'transaction' && p.returns.some((r: any) => r.id === id));
    if (!profile && source === 'transaction') {
      const returned: any = await this.returns.findOne({ returnTxId: id }).select('originalTransactionId').lean().exec();
      if (returned) profile = profiles.find(p => p.history.some((r: any) => r.source === 'transaction' && r.id === String(returned.originalTransactionId)));
    }
    if (!profile) throw new NotFoundException('سجل العميل غير متاح');
    return profile;
  }
  async tickets(key: string) {
    const all = await this.profiles();
    const p = this.resolveProfile(all, key);
    const txIds = p.history.filter((r: any) => r.source === 'transaction').map((r: any) => r.id);
    const orderIds = [...new Set(p.history.flatMap((r: any) => [r.orderId, r.shopifyId, r.source === 'shopify' ? r.id : '']).filter(Boolean))];
    const refs = p.history.map((r: any) => String(r.ref || '').replace(/^#+/, '')).filter((ref: string) => ref && !all.some(other => other.key !== p.key
      && other.history.some((r: any) => String(r.ref || '').replace(/^#+/, '') === ref)));
    const phones = p.phones.map(clientPhone).filter((phone: string) => !all.some(other => other.key !== p.key && other.phones.some((v: string) => clientPhone(v) === phone)))
      .flatMap((phone: string) => [phone, '+' + phone, '00' + phone, ...p.phones.filter((v: string) => clientPhone(v) === phone),
        ...(phone.startsWith('20') ? ['0' + phone.slice(2), phone.slice(2)] : [])]);
    const noTx = { transactionId: { $in: ['', null] } }, noOrder = { shopifyOrderId: { $in: ['', null] } };
    const [followups, complaints] = await Promise.all([
      this.followups.find({ $or: [{ transactionId: { $in: txIds } }, { shopifyOrderId: { $in: orderIds } },
        { $and: [noTx, noOrder, { orderRef: { $in: refs.flatMap((ref: string) => [ref, '#' + ref]) } }] },
        { $and: [noTx, noOrder, { clientPhone: { $in: phones } }] }] })
        .select('ticketNo orderRef status reason reasonOther responsibleName createdAt').sort({ createdAt: -1 }).limit(101).lean().exec(),
      this.complaints.find({ $or: [{ transactionId: { $in: txIds } },
        { $and: [noTx, { transactionRef: { $in: refs.flatMap((ref: string) => [ref, '#' + ref]) } }] },
        { $and: [noTx, { phone: { $in: phones } }] }] })
        .select('complaintNo transactionRef status progressStage description createdAt').sort({ createdAt: -1 }).limit(101).lean().exec(),
    ]);
    const rows = [...followups.map((r: any) => ({ id: String(r._id), kind: 'followup', number: r.ticketNo || String(r._id), ref: r.orderRef || '',
      status: r.status || '', subject: r.reasonOther || r.reason || '', assignedTo: r.responsibleName || '', date: r.createdAt })),
    ...complaints.map((r: any) => ({ id: String(r._id), kind: 'complaint', number: r.complaintNo || String(r._id), ref: r.transactionRef || '',
      status: r.progressStage || r.status || '', subject: r.description || '', assignedTo: '', date: r.createdAt }))]
      .sort((a, b) => String(b.date instanceof Date ? b.date.toISOString() : b.date || '').localeCompare(String(a.date instanceof Date ? a.date.toISOString() : a.date || '')));
    return { rows: rows.slice(0, 100), hasMore: rows.length > 100 };
  }
  async updateEmail(key: string, email: string, updatedBy: string) {
    const profile = await this.profile(key);
    await this.contacts.updateOne({ key: profile.key }, { $set: { email, updatedBy } }, { upsert: true }).exec();
    return { email };
  }
}
