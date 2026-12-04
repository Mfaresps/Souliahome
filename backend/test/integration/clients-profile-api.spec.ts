import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { ValidationPipe } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import mongoose, { Connection } from 'mongoose';
import { ClientsController } from '../../src/clients/clients.controller';
import { ClientsService } from '../../src/clients/clients.service';
import { ClientContactSchema } from '../../src/clients/client-contact.schema';
import { TransactionSchema } from '../../src/transactions/schemas/transaction.schema';
import { ShopifyOrderSchema } from '../../src/shopify/schemas/shopify-order.schema';
import { ReturnRequestSchema } from '../../src/returns/schemas/return-request.schema';
import { FollowUpSchema } from '../../src/followups/schemas/followup.schema';
import { ComplaintSchema } from '../../src/complaints/schemas/complaint.schema';
import { JwtAuthGuard } from '../../src/core/guards/jwt-auth.guard';

// Real projections and contact persistence, isolated from the workspace database.
const uri = process.env.CLIENT_PROFILE_TEST_MONGODB_URI || `mongodb://127.0.0.1:27017/soulia_test_client_profile_${process.pid}_${Date.now()}`;
if (!/^soulia_test_client_profile_[a-zA-Z0-9_-]+$/.test(uri.match(/\/([^/?]+)(?:\?|$)/)?.[1] || '')) {
  throw new Error('Only a dedicated soulia_test_client_profile_ database is allowed');
}
describe('clients API — real MongoDB', () => {
  let connection: Connection, app: any, origin: string, models: any;
  const phone = '01012345678', key = 'p:201012345678';
  const sale = (id: mongoose.Types.ObjectId, extra: any = {}) => ({ _id: id, type: 'مبيعات', client: 'منى', phone,
    ref: String(id), total: 1000, deposit: 250, remaining: 750, date: '2026-10-01', ...extra });
  const request = (path: string, init: RequestInit = {}) => fetch(origin + '/api/clients' + path, {
    ...init, headers: { 'Content-Type': 'application/json', ...init.headers },
  });
  beforeAll(async () => {
    connection = await mongoose.createConnection(uri, { serverSelectionTimeoutMS: 3000 }).asPromise();
    models = { Transaction: connection.model('Transaction', TransactionSchema),
      ShopifyOrder: connection.model('ShopifyOrder', ShopifyOrderSchema),
      ReturnRequest: connection.model('ReturnRequest', ReturnRequestSchema), FollowUp: connection.model('FollowUp', FollowUpSchema),
      ClientContact: connection.model('ClientContact', ClientContactSchema), Complaint: connection.model('Complaint', ComplaintSchema) };
    const module = await Test.createTestingModule({ controllers: [ClientsController], providers: [ClientsService,
      { provide: getConnectionToken(), useValue: connection },
      ...Object.entries(models).map(([name, model]) => ({ provide: getModelToken(name), useValue: model }))] })
      .overrideGuard(JwtAuthGuard).useValue({ canActivate(context: any) {
        const req = context.switchToHttp().getRequest();
        req.user = { role: req.headers['x-test-role'] === 'admin' ? 'admin' : 'staff', username: 'profile-reviewer', perms: req.headers['x-test-access'] === 'none' ? []
          : req.headers['x-test-access'] === 'tickets' ? ['clients', 'complaints'] : ['clients'] };
        return true;
      } }).compile();
    app = module.createNestApplication({ logger: false });
    app.setGlobalPrefix('api'); app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.listen(0, '127.0.0.1'); origin = await app.getUrl();
  });
  afterEach(async () => {
    if (models) for (const model of Object.values(models) as any[]) await model.deleteMany({});
    await connection?.db?.collection('shopifyabandonedcheckouts').deleteMany({});
  });
  afterAll(async () => {
    await app?.close();
    if (connection) { await connection.dropDatabase(); await connection.close(); }
  });
  it('gives a customer with only an abandoned cart a profile, and joins a cart to an existing customer by phone', async () => {
    const carts = connection.db!.collection('shopifyabandonedcheckouts');
    await carts.insertMany([
      { _id: 'cart-only' as any, listedAt: '2026-12-04T10:00:00Z', shopifyCreatedAt: '2026-12-04T09:55:00+02:00', client: 'رنا ماهر',
        phone: '01008107027', email: 'rana@example.com', money: { total: 2981 }, state: 'open', cartNo: 164,
        followUp: { status: 'لم يُتواصل مع العميل بعد' }, address: { line: 'شارع الجيش', city: 'Mansoura', province: 'Dakahlia' } },
      { _id: 'cart-known' as any, listedAt: '2026-12-03T10:00:00Z', shopifyCreatedAt: '2026-12-03T09:00:00+02:00', client: 'منى',
        phone: '+20 10 1234 5678', money: { total: 500 }, state: 'recovered', cartNo: 150, orderRef: '3351' },
      { _id: 'not-listed' as any, shopifyCreatedAt: '2026-12-03T09:00:00+02:00', client: 'X', phone: '01099999999', state: 'open' },
    ]);
    await models.Transaction.collection.insertMany([sale(new mongoose.Types.ObjectId())]);
    const own = await (await request('/order-profile?id=cart-only&source=abandoned')).json();
    expect(own).toMatchObject({ name: 'رنا ماهر', phone: '01008107027', stats: { orders: 0, abandoned: 1, abandonedOpen: 1 } });
    expect(own.abandoned).toEqual([expect.objectContaining({ id: 'cart-only', ref: 'C164', total: 2981, state: 'open' })]);
    expect(own.addresses[0]).toMatchObject({ city: 'Mansoura', gov: 'Dakahlia' });
    const known = await (await request('/order-profile?id=cart-known&source=abandoned')).json();
    expect(known).toMatchObject({ key, stats: { orders: 1, abandoned: 1, abandonedOpen: 0 } });
    expect(known.abandoned[0]).toMatchObject({ ref: 'C150', orderRef: '3351' });
    expect((await request('/order-profile?id=not-listed&source=abandoned')).status).toBe(404);
    const list = await (await request('/')).json();
    expect(list.rows.every((r: any) => r.abandoned === undefined)).toBe(true);
    // Segments (owner, Dec 4, 2026): the cart-only customer is found by segment and by governorate.
    // Staff (the test user is staff) get no segment KPIs — names only (owner, Dec 4, 2026).
    const staffView = await (await request('/?segment=cart-only')).json();
    expect(staffView.segments).toBeUndefined();
    expect(staffView.customers).toBeUndefined();
    expect(staffView.govs).toEqual([{ gov: 'Dakahlia' }]);
    const seg = await (await request('/?segment=cart-only', { headers: { 'x-test-role': 'admin' } })).json();
    expect(seg.rows.map((r: any) => r.name)).toEqual(['رنا ماهر']);
    expect(seg.rows[0]).toMatchObject({ badge: 'cart-open', gov: 'Dakahlia', segments: ['cart-open', 'cart-only'] });
    expect(seg.segments['cart-only']).toEqual({ count: 1, value: 2981 });
    expect(seg.govs).toEqual([{ gov: 'Dakahlia', count: 1 }]);
    const byGov = await (await request('/?gov=' + encodeURIComponent('الدقهلية'), { headers: { 'x-test-role': 'admin' } })).json();
    expect(byGov).toMatchObject({ gov: 'Dakahlia', customers: 1 });
    expect(byGov.rows.map((r: any) => r.name)).toEqual(['رنا ماهر']);
    expect((await (await request('/?segment=nonsense')).json()).segment).toBe('');
  });
  it('includes unregistered cancellations, deduplicates conversions, and reads legacy Shopify email without exposing raw data', async () => {
    const txId = new mongoose.Types.ObjectId(), orderId = new mongoose.Types.ObjectId();
    await models.Transaction.collection.insertMany([sale(txId, { shopifyOrderId: '101', pickupStatus: 'Delivered' })]);
    await models.ShopifyOrder.collection.insertMany([{ _id: orderId, shopifyId: '101', ref: '101', client: 'منى', phone,
      rawData: { customer: { id: 'customer-1', email: 'Person@Example.com' }, privateToken: 'NEVER_RETURN_RAW_DATA' } },
    { _id: new mongoose.Types.ObjectId(), shopifyId: '102', ref: '102', client: 'منى', phone,
      cancelled: true, cancelReasonCode: 'customer-changed-mind' }]);
    const res = await request('/profile?key=s%3Acustomer-1');
    expect(res.status).toBe(200);
    const p: any = await res.json();
    expect(p.stats).toMatchObject({ orders: 2, delivered: 1, cancelledBefore: 1 });
    expect(p.email).toBe('person@example.com');
    expect(JSON.stringify(p)).not.toContain('NEVER_RETURN_RAW_DATA');
    const byOrder: any = await (await request('/order-profile?id=' + orderId)).json();
    expect(byOrder.key).toBe(p.key);
    const list: any = (await (await request('')).json()).rows;
    expect(list).toHaveLength(1); expect(list[0].history).toBeUndefined();
  });
  it('opens a profile at the first Shopify order without an invoice and reuses it for manual sales and conversion', async () => {
    const orderId = new mongoose.Types.ObjectId();
    await models.ShopifyOrder.create({ _id: orderId, shopifyId: 'first-site-order', ref: 'site-1', client: 'عميل جديد', phone,
      rawData: { customer: { id: 'first-customer', email: 'first@example.com' } }, status: 'pending', total: 1000, items: [] });
    let list: any = (await (await request('')).json()).rows;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ key: 's:first-customer', stats: { orders: 1, invoices: 0, unregisteredOrders: 1 }, money: { total: 0 } });
    const savedKey = list[0].key;
    let p: any = await (await request('/profile?key=' + encodeURIComponent(savedKey))).json();
    expect(p.history).toHaveLength(1); expect(p.history[0].source).toBe('shopify');

    // A separate manually saved sale for the same phone joins the same customer.
    await models.Transaction.collection.insertOne(sale(new mongoose.Types.ObjectId()));
    list = (await (await request('')).json()).rows;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ key: savedKey, stats: { orders: 2, invoices: 1, unregisteredOrders: 1 } });

    // Converting the original website order replaces its history row rather than duplicating it.
    await models.Transaction.collection.insertOne(sale(new mongoose.Types.ObjectId(), { shopifyOrderId: 'first-site-order' }));
    p = await (await request('/profile?key=' + encodeURIComponent(savedKey))).json();
    expect(p.stats).toMatchObject({ orders: 2, invoices: 2, unregisteredOrders: 0 });
    expect(p.history).toHaveLength(2);
    expect(await models.ClientContact.countDocuments()).toBe(0); // No manual profile/contact setup is required.
  });
  it('projects live shipment status, retry counts and delay details for the shared delivery badges', async () => {
    const id = new mongoose.Types.ObjectId();
    await models.Transaction.collection.insertOne(sale(id, { bostaOrderId: 'b1', bostaStatus: 'OUT_FOR_DELIVERY',
      bostaIsDelayed: true, shipCo: 'Bosta', shipmentAttempts: [{ bostaOrderId: 'old', private: 'PRIVATE_ATTEMPT' }],
      bostaDeliveryException: { code: 3 }, bostaLastTrackingUpdate: { status: 'OUT_FOR_DELIVERY', reason: 'Postponed', reasonAr: 'مؤجل' } }));
    let p: any = await (await request('/profile?key=' + encodeURIComponent(key))).json();
    expect(p.history[0].orderState).toMatchObject({ bostaStatus: 'OUT_FOR_DELIVERY', hasShipment: true,
      bostaIsDelayed: true, shipCo: 'Bosta', shipmentAttempts: 1,
      bostaDeliveryException: { code: 3 }, bostaLastTrackingUpdate: { reason: 'Postponed' } });
    expect(JSON.stringify(p)).not.toContain('PRIVATE_ATTEMPT');
    await models.Transaction.updateOne({ _id: id }, { $set: { bostaStatus: 'DELIVERED' } });
    p = await (await request('/profile?key=' + encodeURIComponent(key))).json();
    expect(p.history[0].orderState.bostaStatus).toBe('DELIVERED');
  });
  it('reads approved unregistered deposits through the real projection and counts them once after conversion', async () => {
    const orderId = new mongoose.Types.ObjectId();
    await models.ShopifyOrder.collection.insertOne({ _id: orderId, shopifyId: 'deposit-order', ref: '3122',
      client: 'منى', phone, total: 2300, status: 'pending', depositAmount: 999,
      depositReceipts: [{ status: 'معتمد', amount: 500.25, imageKey: 'PRIVATE_RECEIPT', senderPhone: 'PRIVATE_PHONE' },
        { status: 'معلق', amount: 200 }, { status: 'مُسترد', amount: 100 }] });
    let p: any = await (await request('/profile?key=' + encodeURIComponent(key))).json();
    expect(p.history).toHaveLength(1);
    expect(p.history[0]).toMatchObject({ source: 'shopify', paid: 500.25, outcome: 'active' });
    expect(p.money.paid).toBe(500.25);
    expect(JSON.stringify(p)).not.toMatch(/PRIVATE_RECEIPT|PRIVATE_PHONE|depositReceipts/);
    const list: any = (await (await request('')).json()).rows;
    expect(list[0].money.paid).toBe(500.25);
    await models.Transaction.collection.insertOne(sale(new mongoose.Types.ObjectId(),
      { shopifyOrderId: 'deposit-order', deposit: 500.25 }));
    p = await (await request('/profile?key=' + encodeURIComponent(key))).json();
    expect(p.history).toHaveLength(1);
    expect(p.history[0]).toMatchObject({ source: 'transaction', paid: 500.25 });
    expect(p.money.paid).toBe(500.25);
  });
  it('includes a customer immediately after their first manual sale, even without a previous website order', async () => {
    await models.Transaction.collection.insertOne(sale(new mongoose.Types.ObjectId(), { client: 'عميل يدوي جديد' }));
    const list: any = (await (await request('')).json()).rows;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ key, name: 'عميل يدوي جديد', stats: { orders: 1, invoices: 1, unregisteredOrders: 0 } });
    expect((await request('/profile?key=' + encodeURIComponent(key))).status).toBe(200);
  });
  it('persists manual email through subsequent reads and later Shopify identity enrichment', async () => {
    await models.Transaction.collection.insertOne(sale(new mongoose.Types.ObjectId()));
    expect((await request('/email?key=' + encodeURIComponent(key), { method: 'PATCH', body: JSON.stringify({ email: 'Manual@Example.com' }) })).status).toBe(200);
    let p: any = await (await request('/profile?key=' + encodeURIComponent(key))).json();
    expect(p.email).toBe('manual@example.com'); expect(p.emailSource).toBe('manual');
    await models.ShopifyOrder.collection.insertOne({ _id: new mongoose.Types.ObjectId(), shopifyId: 'new-order', client: 'منى', phone,
      rawData: { customer: { id: 'new-customer', email: 'shopify@example.com' } } });
    p = await (await request('/profile?key=' + encodeURIComponent(key))).json();
    expect(p.key).toBe('s:new-customer'); expect(p.email).toBe('manual@example.com');
    await request('/email?key=' + encodeURIComponent(key), { method: 'PATCH', body: JSON.stringify({ email: '' }) });
    p = await (await request('/profile?key=s%3Anew-customer')).json();
    expect(p.email).toBe('');
  });
  it('does not transfer a manual email to other customers sharing a phone', async () => {
    await models.ClientContact.create({ key, email: 'private@example.com' });
    await models.ShopifyOrder.collection.insertMany(['a', 'b'].map(id => ({ _id: new mongoose.Types.ObjectId(), shopifyId: id,
      client: id, phone, shopifyCustomerId: id })));
    const list: any = (await (await request('')).json()).rows;
    expect(list).toHaveLength(2); expect(list.every((p: any) => p.email !== 'private@example.com')).toBe(true);
    expect((await request('/profile?key=' + encodeURIComponent(key))).status).toBe(404);
  });
  it('validates email, rejects missing clients permission, and returns explicit not-found responses', async () => {
    expect((await request('/email?key=' + encodeURIComponent(key), { method: 'PATCH', body: JSON.stringify({ email: 'invalid' }) })).status).toBe(400);
    expect((await request('', { headers: { 'x-test-access': 'none' } })).status).toBe(403);
    expect((await request('/email?key=' + encodeURIComponent(key), { method: 'PATCH', headers: { 'x-test-access': 'none' }, body: JSON.stringify({ email: 'x@example.com' }) })).status).toBe(403);
    expect((await request('/profile?key=missing')).status).toBe(404);
    expect((await request('/order-profile')).status).toBe(404);
  });
  it('provides distinct named profile links, resolves older names, and opens the customer from an invoice', async () => {
    const first = new mongoose.Types.ObjectId(), second = new mongoose.Types.ObjectId();
    await models.Transaction.collection.insertMany([sale(first), sale(second, { phone: '01112345678' })]);
    const list: any = (await (await request('')).json()).rows;
    expect(list[0].code).not.toBe(list[1].code);
    expect(list[0].code).toMatch(/^CL-[A-F\d]{20}$/);
    expect(decodeURIComponent(list[0].profilePath)).toContain('منى~CL-');
    const token = decodeURIComponent(list[0].profilePath.split('/').pop());
    let p: any = await (await request('/profile?key=' + encodeURIComponent(token))).json();
    expect(p.key).toBe(list[0].key);
    await models.Transaction.updateOne({ _id: first }, { $set: { client: 'الاسم الجديد' } });
    p = await (await request('/profile?key=' + encodeURIComponent(token))).json();
    expect(p.name).toBe('الاسم الجديد'); expect(p.code).toBe(list[0].code);
    const byInvoice: any = await (await request('/order-profile?source=transaction&id=' + first)).json();
    expect(byInvoice.code).toBe(p.code);
  });
  it('keeps an old coded link usable when a legacy phone gains a Shopify customer identity', async () => {
    await models.Transaction.collection.insertOne(sale(new mongoose.Types.ObjectId()));
    const before: any = (await (await request('')).json()).rows;
    const token = decodeURIComponent(before[0].profilePath.split('/').pop());
    await models.ShopifyOrder.collection.insertOne({ _id: new mongoose.Types.ObjectId(), shopifyId: 'new', phone, client: 'منى', shopifyCustomerId: 'stable-customer' });
    const p: any = await (await request('/profile?key=' + encodeURIComponent(token))).json();
    expect(p.key).toBe('s:stable-customer'); expect(p.stats.orders).toBe(2);
  });
  it('loads related follow-ups and complaints only with Customer Care permission and excludes other customers', async () => {
    const txId = new mongoose.Types.ObjectId(), unrelated = new mongoose.Types.ObjectId();
    await models.Transaction.collection.insertMany([sale(txId), sale(unrelated, { phone: '01112345678' })]);
    await models.FollowUp.collection.insertMany([{ transactionId: String(txId), ticketNo: 'FU-1', reason: 'تأكيد البيانات', status: 'قيد المتابعة', createdAt: new Date() },
      { transactionId: String(unrelated), ticketNo: 'FU-OTHER', reason: 'عميل آخر', createdAt: new Date() }]);
    await models.Complaint.collection.insertMany([{ transactionId: String(txId), complaintNo: 'CMP-1', description: 'شكوى العميل', status: 'معلق', createdAt: new Date() },
      { phone, complaintNo: 'CMP-PHONE', description: 'شكوى مرتبطة بالهاتف', createdAt: new Date() },
      { transactionId: String(unrelated), complaintNo: 'CMP-OTHER', description: 'عميل آخر', createdAt: new Date() }]);
    expect((await request('/tickets?key=' + encodeURIComponent(key))).status).toBe(403);
    const response = await request('/tickets?key=' + encodeURIComponent(key), { headers: { 'x-test-access': 'tickets' } });
    expect(response.status).toBe(200);
    const data: any = await response.json();
    expect(data.rows.map((r: any) => r.number).sort()).toEqual(['CMP-1', 'CMP-PHONE', 'FU-1']);
    expect(data.rows.map((r: any) => r.kind)).toEqual(expect.arrayContaining(['followup', 'complaint']));
  });
  it('does not attach phone-only tickets to different Shopify customers sharing a family number', async () => {
    const txId = new mongoose.Types.ObjectId();
    await models.Transaction.collection.insertOne(sale(txId, { shopifyOrderId: 'a', shopifyCustomerId: 'a' }));
    await models.ShopifyOrder.collection.insertMany(['a', 'b'].map(id => ({ _id: new mongoose.Types.ObjectId(), shopifyId: id, shopifyCustomerId: id, client: id, phone })));
    await models.Complaint.collection.insertMany([{ complaintNo: 'CMP-SHARED', phone, description: 'غير محدد' },
      { complaintNo: 'CMP-LINKED', transactionId: String(txId), phone, description: 'مرتبطة بالطلب' }]);
    const headers = { 'x-test-access': 'tickets' };
    const a: any = await (await request('/tickets?key=s%3Aa', { headers })).json();
    const b: any = await (await request('/tickets?key=s%3Ab', { headers })).json();
    expect(a.rows.map((r: any) => r.number)).toEqual(['CMP-LINKED']); expect(b.rows).toEqual([]);
  });
  it('opens the customer from a reversed return invoice through its original sale', async () => {
    const txId = new mongoose.Types.ObjectId();
    await models.Transaction.collection.insertOne(sale(txId));
    await models.ReturnRequest.collection.insertOne({ originalTransactionId: String(txId), returnTxId: 'old-return', status: 'معتمد', reversedAt: new Date().toISOString() });
    const response = await request('/order-profile?source=transaction&id=old-return');
    expect(response.status).toBe(200); expect((await response.json() as any).key).toBe(key);
  });
  it('shows pending returns, exchanges and reversal history, with replacement credit separated from real payments', async () => {
    const original = new mongoose.Types.ObjectId(), replacement = new mongoose.Types.ObjectId();
    const pending = new mongoose.Types.ObjectId(), exchange = new mongoose.Types.ObjectId();
    await models.Transaction.collection.insertMany([sale(original, { shopifyCustomerId: 'customer-a', deposit: 1000 }),
      sale(replacement, { total: 600, deposit: 600, remaining: 0,
        afterSales: { caseId: String(exchange), role: 'replacement', originalTransactionId: String(original), originalRef: '1001', creditApplied: 500 } })]);
    await models.ShopifyOrder.collection.insertOne({ _id: new mongoose.Types.ObjectId(), shopifyId: 'shared', shopifyCustomerId: 'customer-b', client: 'آخر', phone });
    await models.ReturnRequest.collection.insertMany([
      { _id: pending, originalTransactionId: String(original), originalRef: '1001', status: 'معلق', total: 300, requestKind: 'return',
        workflow: { version: 2, ref: 'AS-1', stage: 'approved', quote: { refundDue: 250 }, history: ['PRIVATE_HISTORY'] } },
      { _id: exchange, originalTransactionId: String(original), originalRef: '1001', status: 'معتمد', total: 500, requestKind: 'exchange', returnTxId: 'exchange-return',
        workflow: { version: 2, ref: 'AS-2', stage: 'closed', receivedAt: '2026-11-10', replacementTxId: String(replacement),
          replacementRef: '2001', quote: { collectDue: 100 }, collection: { amount: 100 } } },
      { originalTransactionId: String(original), originalRef: '1001', status: 'معتمد', total: 200, returnTxId: 'reversed-return', reversedAt: '2026-11-10' },
    ]);
    const p: any = await (await request('/profile?key=s%3Acustomer-a')).json();
    expect(p.history).toHaveLength(2);
    expect(p.money).toMatchObject({ paid: 1100, returns: 500 });
    expect(p.stats).toMatchObject({ returns: 2, exchanges: 1 });
    expect(p.returns).toHaveLength(3);
    expect(p.returns.find((r: any) => r.caseId === String(pending))).toMatchObject({ stage: 'approved', refunded: 0, refundDue: 250 });
    expect(p.returns.find((r: any) => r.kind === 'exchange')).toMatchObject({ replacementId: String(replacement), collected: 100, collectDue: 0 });
    expect(p.returns.find((r: any) => r.reversed)).toMatchObject({ refunded: 0, stage: 'reversed' });
    expect(JSON.stringify(p)).not.toContain('PRIVATE_HISTORY');
    const byReturn: any = await (await request('/order-profile?source=transaction&id=exchange-return')).json();
    const byReplacement: any = await (await request('/order-profile?source=transaction&id=' + replacement)).json();
    expect(byReturn.key).toBe(p.key); expect(byReplacement.key).toBe(p.key);
    const list: any = (await (await request('')).json()).rows;
    expect(list).toHaveLength(2);
    expect(list.every((r: any) => r.returns === undefined)).toBe(true);
  });
});
