import mongoose, { Connection, Model } from 'mongoose';
import { spawn, ChildProcess } from 'child_process';
import { createServer } from 'net';
import { existsSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve, sep } from 'path';
import { PaymentCenterEvidenceSchema } from '../../src/payment-center/payment-center.schemas';
import { PaymentCenterService } from '../../src/payment-center/payment-center.service';

// Own disposable server/database only: never connect to MONGODB_URI or a running ERP database.
const binary = process.env.SOULIA_TEST_MONGOD || 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
const isolated = existsSync(binary) ? describe : describe.skip;
isolated('Payment Center evidence concurrency in isolated MongoDB', () => {
  let child: ChildProcess, connection: Connection, evidence: Model<any>, directory: string;
  let first: PaymentCenterService, second: PaymentCenterService;
  const env = { ...process.env };
  const key = 'local-vrobo-test-secret-32-characters';
  const event = { shopifyOrderId: '111', vroboOrderId: 'original-vrobo-111', source: 'shopify' as const, replyMethod: 'whatsapp' as const, state: 'confirmed' as const };
  beforeAll(async () => {
    const port = await new Promise<number>((done, reject) => {
      const server = createServer(); server.on('error', reject);
      server.listen(0, '127.0.0.1', () => { const address = server.address() as any; server.close(() => done(address.port)); });
    });
    directory = mkdtempSync(join(tmpdir(), 'soulia-payment-center-mongo-'));
    child = spawn(binary, ['--dbpath', directory, '--bind_ip', '127.0.0.1', '--port', String(port)], { windowsHide: true, stdio: 'ignore' });
    child.on('error', () => {});
    connection = mongoose.createConnection(`mongodb://127.0.0.1:${port}/payment_center_scratch`, { serverSelectionTimeoutMS: 15000 });
    await connection.asPromise();
    evidence = connection.model('PaymentCenterEvidence', PaymentCenterEvidenceSchema); await evidence.init();
    const settings: any = { getShopifyConfig: async () => ({ storeName: 'test-store' }) };
    first = new PaymentCenterService(evidence, {} as any, settings, {} as any);
    second = new PaymentCenterService(evidence, {} as any, settings, {} as any);
    Object.assign(process.env, { PAYMENT_CENTER_ENABLED: 'true', PAYMENT_CENTER_SHOP: 'test-store.myshopify.com',
      PAYMENT_CENTER_CLIENT_ID: 'test-client', PAYMENT_CENTER_CLIENT_SECRET: 'local-payment-center-test-secret-32-characters',
      PAYMENT_CENTER_VROBO_ENABLED: 'true', PAYMENT_CENTER_VROBO_SECRET: key });
  }, 30000);
  beforeEach(async () => { await evidence.deleteMany({}); });
  afterAll(async () => {
    await connection?.close();
    if (child?.pid && child.exitCode === null) await new Promise<void>(done => { child.once('exit', () => done()); child.kill(); });
    // Verify the exact disposable target is inside the expected temp directory before recursive deletion.
    if (directory && resolve(directory).startsWith(resolve(tmpdir()) + sep + 'soulia-payment-center-mongo-')) rmSync(directory, { recursive: true, force: true });
    for (const name of Object.keys(process.env)) if (name.startsWith('PAYMENT_CENTER_')) delete process.env[name];
    for (const [name, value] of Object.entries(env)) if (name.startsWith('PAYMENT_CENTER_')) process.env[name] = value;
  });
  it('deduplicates concurrent deliveries across separate service instances', async () => {
    await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? first : second).receive(`Bearer ${key}`, event)));
    expect(await evidence.countDocuments()).toBe(1);
    expect((await evidence.findOne().lean() as any).rank).toBe(1);
  });
  it('cancellation wins every race and late confirmation replay', async () => {
    await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? first : second).receive(`Bearer ${key}`, {
      ...event, state: i % 3 ? 'confirmed' : 'cancelled',
    })));
    await first.receive(`Bearer ${key}`, event);
    expect(await evidence.countDocuments()).toBe(1);
    expect((await evidence.findOne().lean() as any).rank).toBe(2);
  });
  it('allows exactly one winner for conflicting original-order mappings', async () => {
    const result = await Promise.allSettled([first.receive(`Bearer ${key}`, event), second.receive(`Bearer ${key}`, { ...event, shopifyOrderId: '222' })]);
    expect(result.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(await evidence.countDocuments()).toBe(1);
  });
  it('stores only evidence, without registering any ERP financial collections', async () => {
    await first.receive(`Bearer ${key}`, event);
    expect((await connection.db!.listCollections().toArray()).map(c => c.name)).toEqual(['paymentcenter_evidence']);
  });
});
