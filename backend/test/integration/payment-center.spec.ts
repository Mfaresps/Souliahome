import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';
import { JwtService } from '@nestjs/jwt';
import { PaymentCenterController } from '../../src/payment-center/payment-center.controller';
import { PaymentCenterService } from '../../src/payment-center/payment-center.service';
import { PaymentCenterEvidenceSchema } from '../../src/payment-center/payment-center.schemas';

describe('Payment Center isolated verification HTTP boundary', () => {
  let app: INestApplication, url: string;
  const env = { ...process.env };
  const shop = 'test-store.myshopify.com', secret = 'payment-center-test-secret-32-characters', vroboSecret = 'vrobo-test-only-secret-32-characters';
  const records = new Map<string, any>();
  const synced = new Map<string, any>();
  const live = new Map<string, any>();
  const query = (value: any) => ({ select: () => ({ lean: async () => value }) });
  const orders = { findOne: jest.fn((filter: any) => query(synced.get(filter.shopifyId))) };
  const evidence = {
    init: jest.fn(async () => undefined),
    findOne: jest.fn((filter: any) => query(records.get(filter.orderId))),
    updateOne: jest.fn(async (filter: any, update: any, options?: any) => {
      const record = records.get(filter.orderId);
      const conflicting = [...records.values()].some(r => r.vroboOrderId === filter.vroboOrderId && r.orderId !== filter.orderId);
      if (conflicting || record && record.vroboOrderId !== filter.vroboOrderId) {
        if (options?.upsert) throw Object.assign(new Error('duplicate'), { code: 11000 });
        return { matchedCount: 0 };
      }
      if (record) record.rank = Math.max(record.rank, update.$max.rank);
      else if (options?.upsert) records.set(filter.orderId, { ...filter, rank: update.$max.rank });
      return { matchedCount: record ? 1 : 0 };
    }),
  };
  const shopify = { getPaymentCenterOrder: jest.fn(async (id: string) => ({ success: true, order: live.get(id) })) };
  const settings = { getShopifyConfig: jest.fn(async () => ({ storeName: 'test-store' })) };
  let service: PaymentCenterService;
  const jwt = new JwtService();
  function token(claims: Record<string, any> = {}, signingSecret = secret, algorithm: any = 'HS256') {
    const now = Math.floor(Date.now() / 1000);
    const payload: any = { dest: shop, aud: 'payment-center-client', iat: now, nbf: now - 1, exp: now + 300,
      jti: 'shopify-cached-token', sub: 'gid://shopify/Customer/77', ...claims };
    for (const key of Object.keys(payload)) if (payload[key] === undefined) delete payload[key];
    return jwt.sign(payload, { secret: signingSecret, algorithm });
  }
  function status(orderId = '111', bearer = token()) {
    return fetch(`${url}/confirmation?orderId=${encodeURIComponent(orderId)}`, { headers: { Authorization: `Bearer ${bearer}` } });
  }
  const event = { shopifyOrderId: '111', vroboOrderId: 'vrobo-original-111', source: 'shopify', replyMethod: 'whatsapp', state: 'confirmed' };
  function receive(body: any = event, bearer = vroboSecret) {
    return fetch(`${url}/vrobo-confirmations`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` }, body: JSON.stringify(body) });
  }
  beforeAll(async () => {
    service = new PaymentCenterService(evidence as any, orders as any, settings as any, shopify as any);
    const module = await Test.createTestingModule({ imports: [ThrottlerModule.forRoot([{ ttl: 60000, limit: 1000 }])],
      controllers: [PaymentCenterController], providers: [{ provide: PaymentCenterService, useValue: service }],
    }).compile();
    app = module.createNestApplication(); app.setGlobalPrefix('api'); app.useLogger(false);
    await app.listen(0, '127.0.0.1'); url = `${await app.getUrl()}/api/payment-center`;
  });
  beforeEach(() => {
    Object.assign(process.env, { PAYMENT_CENTER_ENABLED: 'true', PAYMENT_CENTER_SHOP: shop,
      PAYMENT_CENTER_CLIENT_ID: 'payment-center-client', PAYMENT_CENTER_CLIENT_SECRET: secret,
      PAYMENT_CENTER_VROBO_ENABLED: 'true', PAYMENT_CENTER_VROBO_SECRET: vroboSecret });
    jest.clearAllMocks(); records.clear(); synced.clear(); live.clear();
    settings.getShopifyConfig.mockResolvedValue({ storeName: 'test-store' });
    shopify.getPaymentCenterOrder.mockImplementation(async id => ({ success: true, order: live.get(id) }));
    for (const id of ['111', '222']) {
      synced.set(id, { shopifyCustomerId: '77' });
      live.set(id, { id, customer: { id: '77' }, cancelled_at: null });
    }
  });
  afterAll(async () => {
    await app.close();
    for (const key of Object.keys(process.env)) if (key.startsWith('PAYMENT_CENTER_')) delete process.env[key];
    for (const [key, value] of Object.entries(env)) if (key.startsWith('PAYMENT_CENTER_')) process.env[key] = value;
  });
  it('publishes only the minimal status, with private cache headers', async () => {
    const response = await status();
    expect(response.status).toBe(200); expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ state: 'pending', canOpenInstapay: false });
  });
  it('confirms the original order only, even for two orders belonging to the same customer/phone', async () => {
    expect((await receive()).status).toBe(200);
    expect(await (await status()).json()).toEqual({ state: 'confirmed', canOpenInstapay: true });
    expect(await (await status('222')).json()).toEqual({ state: 'pending', canOpenInstapay: false });
    expect(shopify.getPaymentCenterOrder).toHaveBeenCalledWith('111');
  });
  it('accepts duplicate confirmations and cached JWT reuse without granting other orders', async () => {
    const bearer = token();
    await Promise.all(Array.from({ length: 4 }, () => receive()));
    expect(records.size).toBe(1);
    expect((await status('111', bearer)).status).toBe(200); expect((await status('111', bearer)).status).toBe(200);
  });
  it('never reopens after a cancelled event, even with a late or replayed confirmation', async () => {
    await receive({ ...event, state: 'cancelled' }); await receive();
    expect(await (await status()).json()).toEqual({ state: 'cancelled', canOpenInstapay: false });
  });
  it.each(['synced', 'live'])('cancellation from %s overrides Vrobo confirmation', async source => {
    await receive();
    if (source === 'synced') synced.set('111', { shopifyCustomerId: '77', shopifyCancelled: true });
    else live.set('111', { id: '111', customer: { id: '77' }, cancelled_at: new Date().toISOString() });
    expect(await (await status()).json()).toEqual({ state: 'cancelled', canOpenInstapay: false });
  });
  it.each([
    { aud: 'other-app' }, { dest: 'other-shop.myshopify.com' }, { exp: 1 }, { nbf: 9999999999 },
    { iat: 1 }, { exp: undefined }, { jti: undefined }, { sub: '77' },
  ])('rejects invalid signed claims %j before accessing any order', async claims => {
    expect((await status('111', token(claims))).status).toBe(401); expect(orders.findOne).not.toHaveBeenCalled();
  });
  it.each(['wrong-secret', 'wrong-algorithm'])('rejects %s tokens', async mode => {
    expect((await status('111', token({}, mode === 'wrong-secret' ? 'wrong' : secret, mode === 'wrong-algorithm' ? 'HS384' : 'HS256'))).status).toBe(401);
  });
  it('rejects guests before order lookup; anonymous session plus arbitrary order id is not ownership', async () => {
    expect((await status('111', token({ sub: undefined }))).status).toBe(403);
    expect(orders.findOne).not.toHaveBeenCalled(); expect(shopify.getPaymentCenterOrder).not.toHaveBeenCalled();
  });
  it.each(['local', 'live'])('rejects cross-customer ownership at %s boundary', async boundary => {
    if (boundary === 'local') synced.set('111', { shopifyCustomerId: '88' });
    else live.set('111', { id: '111', customer: { id: '88' } });
    expect((await status()).status).toBe(403);
    if (boundary === 'local') expect(shopify.getPaymentCenterOrder).not.toHaveBeenCalled();
  });
  it('waits safely for order sync after authoritative ownership succeeds, without importing it', async () => {
    synced.delete('111');
    expect(await (await status()).json()).toEqual({ state: 'unavailable', canOpenInstapay: false });
    expect(evidence.findOne).not.toHaveBeenCalled();
  });
  it('accepts Shopify GID order input and rejects malformed inputs', async () => {
    expect((await status('gid://shopify/Order/111')).status).toBe(200);
    expect((await status('111/../../222')).status).toBe(400);
  });
  it('fails closed on Shopify errors and incorrect order responses', async () => {
    await receive(); shopify.getPaymentCenterOrder.mockResolvedValueOnce({ success: false, order: undefined });
    expect(await (await status()).json()).toEqual({ state: 'unavailable', canOpenInstapay: false });
    live.set('111', { id: '222', customer: { id: '77' } });
    expect(await (await status()).json()).toEqual({ state: 'unavailable', canOpenInstapay: false });
  });
  it('requires the existing Shopify integration to match the allowed shop', async () => {
    settings.getShopifyConfig.mockResolvedValue({ storeName: 'other-shop' });
    expect((await status()).status).toBe(503); expect((await receive()).status).toBe(503);
    expect(evidence.updateOne).not.toHaveBeenCalled();
  });
  it('disables all functionality by default and never reuses ERP secrets', async () => {
    delete process.env.PAYMENT_CENTER_ENABLED; expect((await status()).status).toBe(503);
    process.env.PAYMENT_CENTER_ENABLED = 'true'; delete process.env.PAYMENT_CENTER_CLIENT_SECRET;
    expect((await status()).status).toBe(503);
  });
  it('keeps the unverified Vrobo adapter disabled and suppresses old evidence when disabled', async () => {
    await receive(); delete process.env.PAYMENT_CENTER_VROBO_ENABLED;
    expect((await receive()).status).toBe(404);
    expect(await (await status()).json()).toEqual({ state: 'unavailable', canOpenInstapay: false });
  });
  it('rejects callbacks with missing/wrong credentials or customer tokens', async () => {
    for (const credential of ['', 'wrong', token()]) expect((await receive(event, credential)).status).toBe(401);
    expect(evidence.updateOne).not.toHaveBeenCalled();
  });
  it.each([{ source: 'api' }, { replyMethod: 'manually' }, { replyMethod: 'call' }, { state: 'paid' },
    { shopifyOrderId: 'latest' }, { vroboOrderId: '' }, { phone: '201000000000' }])('rejects invalid callback %j', async extra => {
    expect((await receive({ ...event, ...extra })).status).toBe(400); expect(evidence.updateOne).not.toHaveBeenCalled();
  });
  it('rejects conflicting Vrobo-to-Shopify mappings', async () => {
    await receive();
    expect((await receive({ ...event, vroboOrderId: 'different-original-message-order' })).status).toBe(400);
    expect((await receive({ ...event, shopifyOrderId: '222' })).status).toBe(400);
  });
  it('retries a duplicate-key race with a constrained update', async () => {
    await receive(); evidence.updateOne.mockRejectedValueOnce(Object.assign(new Error('race'), { code: 11000 }));
    expect((await receive()).status).toBe(200);
  });
  it('defines unique shop/order and Vrobo/order constraints independently of ERP schemas', () => {
    const indexes = PaymentCenterEvidenceSchema.indexes();
    expect(indexes).toEqual(expect.arrayContaining([
      [expect.objectContaining({ shop: 1, orderId: 1 }), expect.objectContaining({ unique: true })],
      [expect.objectContaining({ shop: 1, vroboOrderId: 1 }), expect.objectContaining({ unique: true })],
    ]));
  });
  it('limits repeated status reads without sharing nginx limits across all buyer tokens', async () => {
    const bearer = token({ jti: 'dedicated-rate-limit-token' });
    for (let i = 0; i < 60; i++) expect((await status('111', bearer)).status).toBe(200);
    expect((await status('111', bearer)).status).toBe(429);
    expect((await status('111', token({ jti: 'another-browser-token' }))).status).toBe(200);
  });
});
