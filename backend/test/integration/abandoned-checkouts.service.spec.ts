import mongoose, { Connection, Types } from 'mongoose';
import { AbandonedCheckoutsService } from '../../src/shopify/abandoned/abandoned-checkouts.service';
import { FollowUpsService } from '../../src/followups/followups.service';
import { FollowUp, FollowUpSchema } from '../../src/followups/schemas/followup.schema';
import { ABANDONED_FU_REASON } from '../../src/shared/abandoned-followup.constants';

export {};
// Scratch database on the local Mongo (TEST_MONGODB_HOST overrides 127.0.0.1:27018). Dropped after.
const host = process.env.TEST_MONGODB_HOST || '127.0.0.1:27018';
const dbName = `soulia_test_abandoned_${process.pid}_${Date.now()}`;
let connection: Connection;
let service: AbandonedCheckoutsService;
let followUps: FollowUpsService;

const oid = () => new Types.ObjectId().toString();
const adminId = oid(); const staffId = oid();
const mentions: any[] = [];
const events: any[] = [];
const admin: any = {
  configured: true, list: [] as any[], listError: null as any,
  drafts: [] as any[], completed: [] as string[], draftTotal: '1170.00',
  isConfigured: async () => admin.configured,
  listAbandonedCheckouts: async (p: any = {}) => {
    if (admin.listError) throw admin.listError;
    admin.calls.push(p);
    if (p.sinceId == null) return admin.list;
    return admin.list.filter((c: any) => Number(c.id) > Number(p.sinceId)).sort((a: any, b: any) => a.id - b.id).slice(0, 250);
  },
  calls: [] as any[],
  createDraftOrder: async (body: any) => { await new Promise(r => setTimeout(r, 30)); const d = { id: 5000 + admin.drafts.length, status: 'open', total_price: admin.draftTotal, body }; admin.drafts.push(d); return d; },
  getDraftOrder: async (id: string) => admin.drafts.find((d: any) => String(d.id) === String(id)) || null,
  completeDraftOrder: async (id: string) => { admin.completed.push(String(id)); const d = admin.drafts.find((x: any) => String(x.id) === String(id)); d.status = 'completed'; d.order_id = 7000 + Number(id) % 100; return d; },
};
const shifts: any = { resolveAssignee: async () => ({ userId: staffId, username: 'reem', name: 'Reem', reason: 'shift' }) };
const mentionsService: any = { createMany: async (rows: any[]) => { const saved = rows.map(r => ({ ...r, _id: oid() })); mentions.push(...saved); return saved; } };
const users: any = {
  findAdmins: async () => [{ _id: adminId }],
  findById: async (id: string) => (id === staffId ? { _id: staffId, name: 'Reem', username: 'reem', isActive: true } : null),
};
const presence: any = { emitEvent: (e: string, p: any) => events.push({ e, p }), emitToUser: () => true };
const fuOf = () => connection.collection('followups').findOne({ abandonedCheckoutId: 'ac_9001' }) as Promise<any>;
const staff = { id: staffId, name: 'Reem', isAdmin: false, perms: ['shopify-abandoned', 'shopify-abandoned-convert'] };
const viewerOnly = { id: oid(), name: 'Omar', isAdmin: false, perms: ['shopify-abandoned'] };

const checkout = (over: any = {}) => ({
  id: 9001, token: 'tok-1', name: '#c9001', created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  email: 'mona@example.com', customer: { id: 55, first_name: 'منى', last_name: 'علي', phone: '01001234567' },
  shipping_address: { address1: 'النيل', city: 'Giza', province: 'Giza', phone: '01001234567' },
  line_items: [{ title: 'Bow dining', sku: 'C-42', quantity: 2, price: '500.00', line_price: '1000.00', variant_id: 111, product_id: 11 }],
  total_line_items_price: '1000.00', total_discounts: '0.00', total_price: '1170.00', shipping_lines: [{ title: 'Standard', price: '170.00' }],
  abandoned_checkout_url: 'https://soulia.store/checkouts/recover/tok-1',
  ...over,
});

beforeAll(async () => {
  connection = await mongoose.createConnection(`mongodb://${host}/${dbName}?directConnection=true`, { serverSelectionTimeoutMS: 4000 }).asPromise();
  const fuModel = connection.model(FollowUp.name, FollowUpSchema);
  await fuModel.syncIndexes();
  followUps = new FollowUpsService(fuModel as any, mentionsService, presence, shifts);
  service = new AbandonedCheckoutsService(connection, admin, shifts, mentionsService, users, presence, followUps);
  await service.onModuleInit();
  await connection.collection('products').insertOne({ code: 'C-42', imageUrl: 'https://cdn.example.com/c42.jpg' });
}, 20000);
afterAll(async () => {
  if (connection) {
    if (!/^soulia_test_abandoned_\d+_\d+$/.test(connection.name)) throw new Error('Unsafe scratch database');
    await connection.dropDatabase(); await connection.close();
  }
});
beforeEach(async () => {
  mentions.length = 0; events.length = 0;
  Object.assign(admin, { configured: true, list: [], listError: null, drafts: [], completed: [], draftTotal: '1170.00', calls: [] });
  await connection.collection('shopifyabandonedcheckouts').deleteMany({});
  await connection.collection('shopifyabandonedconfig').deleteMany({});
  await connection.collection('shopifyorders').deleteMany({});
  await connection.collection('followups').deleteMany({});
});

describe('Abandoned checkouts — arrival', () => {
  it('lists a reachable checkout once, assigns it and notifies the assignee and the admins once', async () => {
    const [a, b] = await Promise.all([service.ingest(checkout(), { source: 'webhook' }), service.ingest(checkout(), { source: 'poll' })]);
    expect([a?.listed, b?.listed].filter(Boolean)).toHaveLength(1);
    const doc: any = await connection.collection('shopifyabandonedcheckouts').findOne({ _id: 'ac_9001' as any });
    expect(doc).toMatchObject({ state: 'open', assignedTo: staffId, client: 'منى علي', phoneKey: '1001234567' });
    expect(doc.items[0].imageUrl).toBe('https://cdn.example.com/c42.jpg');
    expect(mentions.map(m => m.targetUserId).sort()).toEqual([adminId, staffId].sort());
    expect(mentions.every(m => m.txId === 'abandoned:ac_9001' && !m.commentText.includes('مُسند'))).toBe(true);
    // A later update refreshes the snapshot without a second notice.
    await service.ingest(checkout({ total_price: '1200.00' }));
    expect(mentions).toHaveLength(2);
    expect((await service.detail('ac_9001') as any).money.total).toBe(1200);
  });

  it('waits until the customer typed a way to be reached', async () => {
    expect((await service.ingest(checkout({ email: '', customer: null, shipping_address: null })))?.listed).toBe(false);
    // Kept as a record, but not shown or counted until the customer can be reached.
    expect(await connection.collection('shopifyabandonedcheckouts').countDocuments({ listedAt: { $exists: false } })).toBe(1);
    expect((await service.counts(staff)).open).toBe(0);
    expect((await service.list(staff, { view: 'all' }) as any).total).toBe(0);
    expect((await service.ingest(checkout()))?.listed).toBe(true);
    expect((await service.counts(staff)).open).toBe(1);
  });

  it('keeps every checkout as the reference: paid at once, and after Shopify stops listing it', async () => {
    const col = connection.collection('shopifyabandonedcheckouts');
    await service.ingest(checkout({ id: 9100, token: 'tok-paid', completed_at: new Date().toISOString() }));
    const paid: any = await col.findOne({ _id: 'ac_9100' as any });
    expect(paid).toMatchObject({ state: 'recovered', client: 'منى علي' });
    expect(paid.raw.id).toBe(9100);
    expect(paid.listedAt).toBeUndefined();
    expect((await service.list(staff, { view: 'done' }) as any).total).toBe(0);
    // Listed, then Shopify drops it from its list: nothing here deletes it.
    admin.list = [checkout()];
    await service.poll();
    admin.list = [];
    await service.poll(Date.now() + 60_000);
    expect(await col.countDocuments({ _id: 'ac_9001' as any })).toBe(1);
    expect((await service.detail('ac_9001') as any).items).toHaveLength(1);
  });

  it('first read is quiet, keeps a cursor, and a refused read is recorded without throwing', async () => {
    admin.list = [checkout(), checkout({ id: 9002, token: 'tok-2' })];
    expect(await service.poll()).toEqual({ read: 2, listed: 0 }); // the full read listed them first
    expect(mentions).toHaveLength(0); // imported history, not new
    const conf: any = await connection.collection('shopifyabandonedconfig').findOne({ _id: 'global' as any });
    expect(conf.cursor).toBeTruthy();
    expect(conf).toMatchObject({ backfillRead: 2, backfillListed: 2 });
    admin.listError = Object.assign(new Error('forbidden'), { statusCode: 403 });
    expect(await service.poll()).toBeNull();
    expect(await service.status()).toMatchObject({ lastError: 'permission' });
  });
});

describe('Abandoned checkouts — summary cards open their own rows', () => {
  it('a card (kpi) lists exactly the checkouts it counts in the period; an unknown kpi changes nothing', async () => {
    const day = new Date(); day.setHours(0, 0, 0, 0);
    const from = new Date(day), to = new Date(day.getTime() + 86_400_000);
    // Shopify's own date carries an offset — the same text form the real payload stores.
    const at = (ms: number) => new Date(ms).toISOString().replace('Z', '+00:00');
    const row = (n: number, state: string, when: number, extra: any = {}) => ({
      _id: `ac_k${n}`, cartNo: 500 + n, state, listedAt: new Date(when).toISOString(), shopifyCreatedAt: at(when),
      money: { total: 100 * n }, client: `C${n}`, items: [], ...extra,
    });
    const inP = day.getTime() + 3_600_000, before = day.getTime() - 3_600_000;
    await connection.collection('shopifyabandonedcheckouts').insertMany([
      row(1, 'open', inP), row(2, 'open', inP, { assignedTo: staffId }), row(3, 'converting', inP),
      row(4, 'recovered', inP), row(5, 'converted', inP), row(6, 'closed', inP),
      row(7, 'open', before), row(8, 'recovered', before),
      // Never listed (no way to reach the customer) — counted nowhere.
      { _id: 'ac_k9', state: 'open', shopifyCreatedAt: at(inP), money: { total: 900 }, items: [] },
    ] as any[]);
    const q = { kpiFrom: from.toISOString(), kpiTo: to.toISOString() };
    const p = (await service.summary({ from: q.kpiFrom, to: q.kpiTo }) as any).period;
    expect(p).toMatchObject({ listed: 6, open: 3, recovered: 2 });
    const total = async (extra: any) => (await service.list(staff, { ...q, ...extra }) as any).total;
    expect(await total({ view: 'all', kpi: 'listed' })).toBe(p.listed);
    expect(await total({ view: 'all', kpi: 'open' })).toBe(p.open);
    expect(await total({ view: 'all', kpi: 'recovered' })).toBe(p.recovered);
    // The card's rule replaces the view's — even «mine» (only one of them is assigned to Reem).
    expect(await total({ view: 'mine', kpi: 'open' })).toBe(p.open);
    // Unknown / prototype keys and a missing period leave the view as it was.
    expect(await total({ view: 'all', kpi: 'constructor' })).toBe(8);
    expect(await total({ view: 'all', kpi: 'open', kpiFrom: '' })).toBe(8);
    // The export follows the same rule.
    expect((await service.exportRows(staff, { view: 'all', kpi: 'recovered', ...q }) as any).total).toBe(p.recovered);
  });
});

describe('Abandoned checkouts — search by Shopify\'s long number', () => {
  it('finds «#47397253251373», its tail «373» / «#373», Arabic digits, and still the short C number', async () => {
    const base = { state: 'open', listedAt: new Date().toISOString(), shopifyCreatedAt: new Date().toISOString(), money: { total: 4020 }, items: [] };
    await connection.collection('shopifyabandonedcheckouts').insertMany([
      { _id: 'ac_47397253251373', cartNo: 174, name: '47397253251373', shopifyCheckoutId: '47397253251373', client: 'Mohammed Fares', phoneKey: '1008835575', ...base },
      { _id: 'ac_46901373337901', cartNo: 54, name: '46901373337901', shopifyCheckoutId: '46901373337901', client: 'Other', phoneKey: '1112223334', ...base },
      { _id: 'ac_47000000000001', cartNo: 373, name: '47000000000001', shopifyCheckoutId: '47000000000001', client: 'Third', phoneKey: '1229998887', ...base },
    ] as any[]);
    const refs = async (q: string) => ((await service.list(staff, { view: 'all', q }) as any).rows as any[]).map(r => String(r.id || r._id)).sort();
    const C174 = 'ac_47397253251373';
    expect(await refs('#47397253251373')).toEqual([C174]);
    expect(await refs('# 47397253251373')).toEqual([C174]);
    expect(await refs('47397253251373')).toEqual([C174]);
    expect(await refs('٤٧٣٩٧٢٥٣٢٥١٣٧٣')).toEqual([C174]);
    expect(await refs('251373')).toEqual([C174]);
    // «373»: the tail of C174's number, inside C54's number, and the short number C373 — all three.
    expect(await refs('373')).toEqual(['ac_46901373337901', C174, 'ac_47000000000001'].sort());
    expect(await refs('#373')).toEqual(['ac_46901373337901', C174, 'ac_47000000000001'].sort());
    // The short number keeps working, and a name search is unchanged.
    expect(await refs('C174')).toEqual([C174]);
    expect(await refs('#C174')).toEqual([C174]);
    expect(await refs('Fares')).toEqual([C174]);
  });
});

describe('Abandoned checkouts — the one-time full read', () => {
  it('imports every page Shopify lists; old ones wait unassigned, the one who acts first takes them', async () => {
    const old = new Date(Date.now() - 20 * 86_400_000).toISOString();
    admin.list = Array.from({ length: 260 }, (_, i) => checkout({
      id: 10_000 + i, token: `t-${i}`, name: `#c${i}`, created_at: old, updated_at: old,
      ...(i === 259 ? { created_at: new Date().toISOString(), updated_at: new Date().toISOString() } : {}),
    }));
    await service.poll();
    expect(admin.calls.filter((c: any) => c.sinceId != null).map((c: any) => c.sinceId)).toEqual(['0', '10249']);
    const col = connection.collection('shopifyabandonedcheckouts');
    expect(await col.countDocuments({ listedAt: { $exists: true } })).toBe(260);
    expect(mentions).toHaveLength(0);
    // Old ones: no assignee, no follow-up, dated by Shopify (out of the 7-day rate).
    const oldDoc: any = await col.findOne({ _id: 'ac_10000' as any });
    expect(oldDoc).toMatchObject({ backfilled: true, listedAt: old });
    expect(oldDoc.assignedTo).toBeUndefined();
    // The tab number counts the active ones only: the fresh one, not the 259 old ones nobody picked up.
    expect(await service.counts(staff)).toMatchObject({ open: 260, active: 1 });
    await service.ensureFollowUps(500);
    expect(await connection.collection('followups').countDocuments()).toBe(1); // only the fresh one
    expect((await service.summary()).listed7).toBe(1);
    // Taking an old one by acting on it.
    const taken: any = await service.setStatus('ac_10000', { status: 'no-answer' }, { ...viewerOnly, perms: ['shopify-abandoned'] });
    expect(taken).toMatchObject({ assignedTo: viewerOnly.id, assignedToName: 'Omar' });
    expect(taken.followUpDoc).toMatchObject({ responsibleId: viewerOnly.id, status: 'لم يرد على الاتصال' });
    expect((await service.counts(staff)).active).toBe(2); // taken → active
    // «Too old» closes it like the other settled statuses.
    const closed: any = await service.setStatus('ac_10001', { status: 'expired' }, { ...viewerOnly, perms: ['shopify-abandoned'] });
    expect(closed).toMatchObject({ state: 'closed' });
    expect((await service.counts(staff)).open).toBe(259);
    // A second full read never runs.
    admin.calls.length = 0;
    await service.poll();
    expect(admin.calls.some((c: any) => c.sinceId != null)).toBe(false);
  }, 60000);
});

describe('Abandoned checkouts — short numbers', () => {
  it('numbers checkouts C1, C2 … (oldest first) and moves old follow-ups to the short ref and a local phone', async () => {
    const col = connection.collection('shopifyabandonedcheckouts');
    await service.ingest(checkout());
    await service.ingest(checkout({ id: 9002, token: 'tok-2', name: '#47375481667885' }));
    expect((await col.find({}, { projection: { cartNo: 1 } }).sort({ cartNo: 1 }).toArray()).map((d: any) => [d._id, d.cartNo]))
      .toEqual([['ac_9001', 1], ['ac_9002', 2]]);
    // A follow-up written before the short number existed: long ref, international phone.
    const fu = await fuOf();
    await connection.collection('followups').updateOne({ _id: fu._id }, { $set: { orderRef: 'Cc9001', ticketNo: 'FU-261204-Cc9001', clientPhone: '+201001234567' } });
    await col.updateOne({ _id: 'ac_9001' as any }, { $unset: { cartNo: '' }, $set: { phone: '+201001234567' } });
    await service.numberCarts();
    expect(await fuOf()).toMatchObject({ orderRef: 'C3', ticketNo: 'FU-261204-C3', clientPhone: '01001234567' });
    expect(await col.findOne({ _id: 'ac_9001' as any })).toMatchObject({ cartNo: 3, phone: '01001234567' });
    // Search by the short number.
    expect((await service.list(staff, { view: 'all', q: 'C2' }) as any).rows.map((r: any) => r.id)).toEqual(['ac_9002']);
    // Page size, open checkouts per employee (assign window), and the export rows (selected ids or the view).
    const page: any = await service.list(staff, { view: 'open', limit: '15' });
    expect(page).toMatchObject({ limit: 15, total: 2, assignmentCounts: { [staffId]: 2 } });
    expect((await service.list(staff, { view: 'open', limit: '999' }) as any).limit).toBe(30);
    const picked: any = await service.exportRows(staff, { ids: 'ac_9002' });
    expect(picked.rows.map((r: any) => r.id)).toEqual(['ac_9002']);
    expect(picked.rows[0].raw).toBeUndefined();
    expect((await service.exportRows(staff, { view: 'open' }) as any).total).toBe(2);
    // KPI period: checkouts LEFT in it (Shopify's date carries an offset — compared as a date).
    await col.updateOne({ _id: 'ac_9001' as any }, { $set: { shopifyCreatedAt: '2026-12-04T11:51:31+02:00', state: 'recovered' } });
    await col.updateOne({ _id: 'ac_9002' as any }, { $set: { shopifyCreatedAt: '2026-12-02T09:00:00+02:00' } });
    const day: any = (await service.list(staff, { view: 'all', kpiFrom: '2026-12-03T22:00:00.000Z', kpiTo: '2026-12-04T22:00:00.000Z' })).summary.period;
    expect(day).toMatchObject({ listed: 1, recovered: 1, open: 0, rate: 100, value: 1170, recoveredValue: 1170 });
    const week: any = (await service.list(staff, { view: 'all', kpiFrom: '2026-11-27T22:00:00.000Z', kpiTo: '2026-12-04T22:00:00.000Z' })).summary.period;
    expect(week).toMatchObject({ listed: 2, recovered: 1, open: 1, rate: 50 });
    expect((await service.list(staff, { view: 'all' }) as any).summary.period).toBeNull();
  });
});

describe('Abandoned checkouts — orders and warnings', () => {
  it('closes itself when the customer pays, and warns about another order from the same phone today', async () => {
    await service.ingest(checkout());
    await connection.collection('shopifyorders').insertOne({ ref: '3400', phone: '+20 100 123 4567', shopifyCreatedAt: new Date().toISOString() });
    const list: any = await service.list(staff, { view: 'open' });
    expect(list.rows[0].sameDayOrders.map((o: any) => o.ref)).toEqual(['3400']);
    expect(list.rows[0].raw).toBeUndefined();

    const order = await connection.collection('shopifyorders').insertOne({ ref: '3401', phone: '01001234567', shopifyCreatedAt: new Date().toISOString() });
    await service.onOrderCreated({ id: 777, checkout_token: 'tok-1' }, { _id: order.insertedId, ref: '#3401' });
    const done: any = await service.detail('ac_9001');
    expect(done).toMatchObject({ state: 'recovered', orderRef: '3401' });
    expect(done.sameDayOrders.map((o: any) => o.ref)).toEqual(['3400']); // the recovery order itself is not a warning
    expect((await service.counts(staff)).open).toBe(0);
    expect((await fuOf()).status).toBe('أكمل العميل الطلب بنفسه');
  });

  it('opens one «متابعة سلة متروكة» follow-up, assigned like the checkout', async () => {
    await Promise.all([service.ingest(checkout()), service.ingest(checkout())]);
    expect(await connection.collection('followups').countDocuments()).toBe(1);
    const fu = await fuOf();
    expect(fu).toMatchObject({ reason: ABANDONED_FU_REASON, status: 'لم يُتواصل مع العميل بعد', responsibleId: staffId, orderRef: expect.stringMatching(/^C\d+$/), autoSource: 'abandoned-checkout' });
    const doc: any = await service.detail('ac_9001');
    expect(doc.followUpId).toBe(String(fu._id));
    expect(doc.followUpDoc.ticketNo).toMatch(/^FU-\d{6}-C\d+$/);
  });

  it('every status goes through one endpoint; a settled one closes the checkout, an open one reopens it', async () => {
    await service.ingest(checkout());
    await service.setStatus('ac_9001', { status: 'no-answer', note: 'اتصلت مرتين' }, staff);
    expect((await fuOf()).status).toBe('لم يرد على الاتصال');
    expect((await fuOf()).comments.at(-1).text).toContain('اتصلت مرتين');
    const closed: any = await service.setStatus('ac_9001', { status: 'لم يعد مهتمًا بالشراء' }, staff); // the stored Arabic works too
    expect(closed.state).toBe('closed');
    expect(closed.followUp).toMatchObject({ status: 'لم يعد مهتمًا بالشراء', settled: true });
    expect((await service.counts(staff)).open).toBe(0);
    expect((await service.setStatus('ac_9001', { status: 'call-later', deferUntil: new Date(Date.now() + 3600_000).toISOString() }, staff) as any).state).toBe('open');
    await expect(service.setStatus('ac_9001', { status: 'converted' }, staff)).rejects.toThrow(/النظام/);
    // «طلب التواصل في وقت لاحق» needs a contact time → the follow-up is deferred to it (reminder at that time).
    await expect(service.setStatus('ac_9001', { status: 'call-later' }, staff)).rejects.toThrow(/موعد التواصل/);
    const at = new Date(Date.now() + 3 * 3600_000).toISOString();
    const later: any = await service.setStatus('ac_9001', { status: 'call-later', deferUntil: at, deferReason: 'طلب العميل الاتصال لاحقًا', note: 'بعد العشاء' }, staff);
    expect(later.followUpDoc).toMatchObject({ status: 'طلب التواصل في وقت لاحق', deferReason: 'abandoned_call_later', deferReminderSent: false });
    expect(new Date(later.followUpDoc.deferredUntil).toISOString()).toBe(at);
    expect(later.followUpDoc.comments.at(-1).text).toContain('موعد المتابعة: ' + at);
    expect(later.followUp.deferredUntil).toBeTruthy();
    // Any other status clears the time.
    const cleared: any = await service.setStatus('ac_9001', { status: 'hesitant' }, staff);
    expect(cleared.followUpDoc.deferredUntil).toBeNull();
    await expect(service.setStatus('ac_9001', { status: 'bogus' }, staff)).rejects.toThrow(/غير معروفة/);
  });

  it('a change made in the follow-up trail itself (call attempt, page edit) reaches the checkout', async () => {
    await service.ingest(checkout());
    const fu = await fuOf();
    await followUps.addCallAttempt(String(fu._id), staffId, 'Reem', 'no_answer');
    expect((await service.detail('ac_9001') as any).followUp).toMatchObject({ calls: 1, lastCall: 'no_answer' });
    await followUps.update(String(fu._id), { status: 'رقم الهاتف غير صحيح' } as any);
    expect((await service.detail('ac_9001') as any).state).toBe('closed');
  });

  it('carries outcomes recorded before the follow-up existed into its trail', async () => {
    await service.ingest(checkout());
    await connection.collection('followups').deleteMany({});
    await connection.collection('shopifyabandonedcheckouts').updateOne({ _id: 'ac_9001' as any },
      { $unset: { followUpId: '', followUp: '' }, $set: { outcomes: [{ code: 'link-sent', note: 'واتساب', by: 'Reem', byId: staffId, at: new Date().toISOString() }] } });
    await service.ensureFollowUps();
    const fu = await fuOf();
    expect(fu.status).toBe('أُرسل رابط استكمال الطلب');
    expect(fu.comments.map((c: any) => c.text)).toContain('أُرسل رابط الاستكمال — واتساب');
  });
});

describe('Abandoned checkouts — turning into a Shopify order', () => {
  it('creates and completes exactly one draft order, even on two simultaneous clicks', async () => {
    await service.ingest(checkout());
    const results = await Promise.allSettled([service.convert('ac_9001', {}, staff), service.convert('ac_9001', {}, staff)]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(admin.drafts).toHaveLength(1);
    expect(admin.completed).toEqual([String(admin.drafts[0].id)]);
    const doc: any = await service.detail('ac_9001');
    expect(doc).toMatchObject({ state: 'converted', convertedBy: 'Reem', orderShopifyId: String(admin.drafts[0].order_id) });
    expect(doc.followUpDoc.status).toBe('حُوّلت السلة إلى طلب');
    await expect(service.convert('ac_9001', {}, staff)).rejects.toThrow(/طلبًا بالفعل/);
    // The order webhook then links the ref without calling it «recovered».
    const order = await connection.collection('shopifyorders').insertOne({ ref: '3402', shopifyId: doc.orderShopifyId });
    await service.onOrderCreated({ id: Number(doc.orderShopifyId) }, { _id: order.insertedId, ref: '3402' });
    expect(await service.detail('ac_9001')).toMatchObject({ state: 'converted', orderRef: '3402' });
  });

  it('stops before completing when Shopify prices it differently, then reuses the same draft once accepted', async () => {
    await service.ingest(checkout());
    admin.draftTotal = '1250.00';
    await expect(service.convert('ac_9001', {}, staff)).rejects.toMatchObject({ response: expect.objectContaining({ code: 'ABANDONED_TOTAL_CHANGED', draftTotal: 1250, expected: 1170 }) });
    expect(admin.completed).toHaveLength(0);
    expect((await service.detail('ac_9001') as any).state).toBe('open');
    await service.convert('ac_9001', { acceptTotal: 1250 }, staff);
    expect(admin.drafts).toHaveLength(1);
    expect(admin.completed).toHaveLength(1);
  });

  it('refuses without the permission, and when the customer already paid', async () => {
    await service.ingest(checkout());
    await expect(service.convert('ac_9001', {}, viewerOnly)).rejects.toThrow(/صلاحية/);
    await connection.collection('shopifyorders').insertOne({ ref: '3403', rawData: { id: 8, checkout_token: 'tok-1' } });
    await expect(service.convert('ac_9001', {}, staff)).rejects.toThrow(/أكمل الطلب بنفسه/);
    expect(admin.drafts).toHaveLength(0);
    expect((await service.detail('ac_9001') as any).state).toBe('recovered');
  });

  it('a refused Shopify permission puts the checkout back as it was, with the reason', async () => {
    await service.ingest(checkout());
    const create = admin.createDraftOrder;
    admin.createDraftOrder = async () => { throw Object.assign(new Error('denied'), { statusCode: 403 }); };
    await expect(service.convert('ac_9001', {}, staff)).rejects.toThrow(/write_draft_orders/);
    admin.createDraftOrder = create;
    expect(await service.detail('ac_9001')).toMatchObject({ state: 'open', convertError: expect.stringContaining('write_draft_orders') });
  });

  it('says the store has not approved the new scope yet when Shopify answers «requires merchant approval»', async () => {
    await service.ingest(checkout());
    const create = admin.createDraftOrder;
    admin.createDraftOrder = async () => { throw Object.assign(new Error('[API] This action requires merchant approval for write_draft_orders scope.'),
      { statusCode: 403, shopifyErrors: '[API] This action requires merchant approval for write_draft_orders scope.' }); };
    await expect(service.convert('ac_9001', {}, staff)).rejects.toThrow(/لم يوافق عليها بعد/);
    admin.createDraftOrder = create;
    expect(await service.detail('ac_9001')).toMatchObject({ state: 'open' });
  });
});
