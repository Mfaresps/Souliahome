import { Schema, Types } from 'mongoose';
import { trackingMongo } from '../helpers/tracking-mongo';
import { AfterSalesService } from '../../src/after-sales/after-sales.service';
import { ReturnRequestSchema } from '../../src/returns/schemas/return-request.schema';
import { ReturnsValidationService } from '../../src/returns/returns-validation.service';
import { InventoryUnitsService } from '../../src/inventory-units/inventory-units.service';
import { InventoryUnitSchema } from '../../src/inventory-units/schemas/inventory-unit.schema';
import { InventoryUnitEventSchema } from '../../src/inventory-units/schemas/inventory-unit-event.schema';
import { afterSalesQuote } from '../../src/after-sales/after-sales.policy';
import { UnitManualCodesService } from '../../src/inventory-units/unit-manual-codes.service';
import { TransactionsService } from '../../src/transactions/transactions.service';
import { TransactionSchema } from '../../src/transactions/schemas/transaction.schema';
import { VaultService } from '../../src/vault/vault.service';
import { VaultEntrySchema } from '../../src/vault/schemas/vault-entry.schema';
import { InventoryUnitOperationSchema } from '../../src/inventory-units/schemas/inventory-unit-operation.schema';
import { migrateInventoryUnitIndexes } from '../../src/inventory-units/inventory-unit-index.migration';
import { BostaService } from '../../src/bosta/bosta.service';
import { ComplaintSchema } from '../../src/complaints/schemas/complaint.schema';
import { ComplaintsService } from '../../src/complaints/complaints.service';
import { invalidateReadCaches } from '../../src/shared/read-cache.util';

describe('After-sales atomic workflow (isolated Mongo replica set)', () => {
  let mongo: Awaited<ReturnType<typeof trackingMongo>>, Cases: any, Unit: any, Event: any, Tx: any, Vault: any, Operations: any, tracking: InventoryUnitsService, service: AfterSalesService;
  let actor: any, saleId: string, unitId: string, productId: string, carrier: any, vault: any, transactions: any, notifications: any;
  const oid = () => new Types.ObjectId();
  // A direct request says why for every piece (owner, Dec 6, 2026).
  const ISSUE = { issueType: 'damaged', issueDescription: 'Broken corner' };
  const op = (extra: any = {}) => ({ operationKey: new Types.ObjectId().toHexString(), ...extra });
  beforeAll(async () => {
    mongo = await trackingMongo();
    Cases = mongo.connection.model('ReturnRequest', ReturnRequestSchema);
    Unit = mongo.connection.model('InventoryUnit', InventoryUnitSchema);
    Event = mongo.connection.model('InventoryUnitEvent', InventoryUnitEventSchema);
    Tx = mongo.connection.model('Transaction', TransactionSchema);
    Vault = mongo.connection.model('VaultEntry', VaultEntrySchema);
    Operations = mongo.connection.model('InventoryUnitOperation', InventoryUnitOperationSchema);
    for (const name of ['returnrequests', 'inventoryunitevents', 'vaultentries']) await mongo.connection.createCollection(name);
    await migrateInventoryUnitIndexes(mongo.connection.db!, true);
  }, 40000);
  afterAll(async () => { await mongo?.close(); });
  beforeEach(async () => {
    for (const name of ['transactions', 'returnrequests', 'users', 'products', 'inventoryunits', 'inventoryunitevents', 'inventoryunitoperations', 'settings', 'vaultentries', 'inventorymovements']) await mongo.connection.collection(name).deleteMany({});
    actor = { userId: String(oid()), role: 'admin' }; saleId = String(oid()); productId = String(oid());
    await mongo.connection.collection('users').insertOne({ _id: new Types.ObjectId(actor.userId), name: 'Test operator' });
    await mongo.connection.collection('settings').insertOne({ vaultCash: 10000, vaultBalance: 10000, afterSalesPolicy: { customerFeesEnabled: true, returnFee: 50, exchangeFee: 50, feePolicyNote: 'Eligible policy exception' } });
    await mongo.connection.collection('products').insertOne({ _id: new Types.ObjectId(productId), code: 'ITEM', name: 'Product', sellPrice: 600, buyPrice: 200, openingBalance: 10 });
    await Tx.create({ _id: saleId, ref: '1001', date: '2026-10-24', client: 'Test customer', employee: 'Test operator', type: 'مبيعات', total: 500, remaining: 0,
      deliveredAt: new Date().toISOString(), pickupStatus: 'Delivered', warehouseCode: 'MAIN', items: [{ lineId: 'line1', code: 'ITEM', name: 'Product', qty: 1, price: 500, total: 500 }] });
    const unit = await Unit.create({ productId, status: 'delivered', warehouseCode: 'MAIN', assignment: { transactionId: saleId, lineId: 'line1' },
      origin: { kind: 'legacy-unknown', reconciliationRef: 'after-sales-test' }, registeredByUserId: actor.userId, registeredBy: 'Test operator' });
    unitId = String(unit._id);
    const settings: any = { getSettings: (session?: any) => mongo.connection.collection('settings').findOne({}, { session }),
      adjustVaultBalance: async (seg: string, amount: number, session?: any) => {
        const field = { cash: 'vaultCash', bank: 'vaultBank', vodafone: 'vaultVodafone', instapay: 'vaultInstapay' }[seg]!;
        return mongo.connection.collection('settings').findOneAndUpdate({}, { $inc: { [field]: amount, vaultBalance: amount } }, { session, returnDocument: 'after' });
      } };
    vault = new VaultService(Vault, settings, { emitEvent() {} } as any);
    transactions = Object.create(TransactionsService.prototype);
    Object.assign(transactions, { transactionModel: Tx, returnRequestModel: Cases, settingsService: settings, vaultService: vault,
      presence: { emitEvent() {} }, productsService: { findAll: (session?: any) => mongo.connection.collection('products').find({}, { session }).toArray() },
      inventoryMovementsService: { getManualAdjustmentQtyByProductCode: async () => new Map(), getManualAdjustmentWarehouseRows: async () => [],
        record: async (rows: any[], ctx: any) => { if (rows.length) await mongo.connection.collection('inventorymovements').insertMany(rows, { session: ctx.session }); } } });
    carrier = { createAfterSalesShipment: jest.fn(async () => ({ deliveryId: 'carrier-one', trackingNumber: '123456' })) };
    const codes = new UnitManualCodesService(mongo.connection); await codes.onModuleInit();
    tracking = new InventoryUnitsService(mongo.connection, Unit, Event, Operations, transactions, codes);
    notifications = { enqueue: jest.fn(async () => {}) };
    service = new AfterSalesService(mongo.connection, Cases, transactions, new ReturnsValidationService(Cases, vault), tracking, vault, carrier, notifications);
  });
  const request = (kind = 'return', reason = 'customer-choice') => op({ originalTransactionId: saleId, kind, reason,
    items: [{ lineIndex: 0, qty: 1, ...ISSUE, unitIds: [unitId] }], feeBasis: 'Eligible exception', ...(kind === 'exchange' ? { exchangeItems: [{ productId, qty: 1 }] } : {}) });
  const receive = () => op({ physicalPossessionConfirmed: true, items: [{ lineIndex: 0, condition: 'سليم' }], identities: [{ unitId, labelState: 'intact', labelAttached: true }] });
  const settle = (kind: string, extra: any = {}) => op({ kind, method: 'كاش', confirmed: true, reference: 'physical-payment-reference', ...extra });
  it('a direct request says why for every piece — issue, description, our photos only (owner, Dec 6, 2026)', async () => {
    const bare = request(); bare.items = [{ lineIndex: 0, qty: 1, unitIds: [unitId] }];
    await expect(service.create(bare, actor)).rejects.toThrow('حدد مشكلة المنتج');
    const noText = request(); noText.items = [{ lineIndex: 0, qty: 1, unitIds: [unitId], issueType: 'damaged', issueDescription: ' ' }];
    await expect(service.create(noText, actor)).rejects.toThrow('اكتب وصف المشكلة');
    const unknown = request(); unknown.items = [{ lineIndex: 0, qty: 1, unitIds: [unitId], issueType: 'missing', issueDescription: 'Not here' }];
    await expect(service.create(unknown, actor)).rejects.toThrow('غير معروفة');
    const outside = request(); outside.items = [{ lineIndex: 0, qty: 1, unitIds: [unitId], ...ISSUE, photos: ['https://evil.example/x.jpg'] }];
    await expect(service.create(outside, actor)).rejects.toThrow('صور المنتج');
    const photo = '/api/invoice-images/' + 'a'.repeat(64) + '.jpg';
    const ok = request(); ok.items = [{ lineIndex: 0, qty: 1, unitIds: [unitId], ...ISSUE, photos: [photo] }];
    const row: any = await service.create(ok, actor);
    expect(row.items[0]).toMatchObject({ issueType: 'damaged', issueLabel: 'منتج تالف أو مكسور', issueDescription: 'Broken corner', photos: [photo] });
  });
  it('lets the employee who recorded a request, or a manager, edit it until it is approved (owner, Dec 6, 2026)', async () => {
    const staffId = String(oid()), otherId = String(oid());
    await mongo.connection.collection('users').insertMany([{ _id: new Types.ObjectId(staffId), name: 'Malak' }, { _id: new Types.ObjectId(otherId), name: 'Omar' }]);
    const staff = { userId: staffId, role: 'staff', perms: ['transaction'] }, other = { userId: otherId, role: 'staff', perms: ['transaction'] };
    const row: any = await service.create(request(), staff), id = String(row._id);
    expect(row.workflow.requestedById).toBe(staffId);
    const change = (extra: any = {}) => op({ kind: 'exchange', reason: 'defect', fulfillmentChannel: 'direct', items: [{ lineIndex: 0, qty: 1, ...ISSUE }], exchangeItems: [{ productId, qty: 1 }], note: 'Colour wrong', ...extra });
    // Another employee cannot; the same request is not counted as «already requested» on its own piece.
    await expect(service.edit(id, change(), other)).rejects.toThrow('يعدّل الطلب');
    const edited: any = await service.edit(id, change(), staff);
    expect(edited.requestKind).toBe('exchange'); expect(edited.reason).toBe('defect'); expect(edited.workflow.fulfillmentChannel).toBe('direct');
    expect(edited.workflow.ref).toBe(row.workflow.ref); expect(edited.workflow.stage).toBe('requested'); expect(edited.exchangeItems).toHaveLength(1);
    expect(edited.workflow.history.at(-1)).toMatchObject({ action: 'edited', by: 'Malak' });
    expect(edited.workflow.history.at(-1).note).toContain('نوع الطلب');
    // Nothing changed → refused; a manager may edit it too.
    await expect(service.edit(id, change(), staff)).rejects.toThrow('لم يتغيّر');
    const back: any = await service.edit(id, change({ note: 'Manager note' }), actor);
    expect(back.reasonDetails).toBe('Manager note');
    // Once approved, nobody edits it.
    await service.approve(id, op(), actor);
    await expect(service.edit(id, change({ note: 'late' }), actor)).rejects.toThrow('اعتُمد');
  });
  it('runs a complaint-linked return through real stock receipt and payment before customer closure', async () => {
    const Complaints = mongo.connection.models.Complaint || mongo.connection.model('Complaint',ComplaintSchema);
    await Complaints.createCollection();
    const complaints = new ComplaintsService(Complaints as any,vault);
    let complaint:any=await complaints.create({transactionId:saleId,phone:'01000000000',categoryGroup:'مشكلة في المنتج',description:'Defective piece',items:[{lineIndex:0,qty:1,issueType:'damaged',issueDescription:'The piece arrived broken'}],operationKey:String(oid())},'Test operator',actor.userId);
    complaint=await complaints.workflow(String(complaint._id),{action:'plan',solution:'return',note:'Approved return',dueAt:new Date(Date.now()+86400000).toISOString(),operationKey:String(oid()),expectedRevision:0},actor);
    const row=await service.create({...request('return','defect'),complaintId:String(complaint._id),expectedComplaintRevision:complaint.workflow.revision},actor);
    expect(row.workflow.complaintIds).toContain(String(complaint._id));
    complaint=await complaints.detail(String(complaint._id));expect(complaint.workflow.caseId).toBe(String(row._id));
    const close=()=>complaints.workflow(String(complaint._id),{action:'close',outcome:'resolved',note:'Customer confirmed refund',customerConfirmed:true,operationKey:String(oid()),expectedRevision:complaint.workflow.revision},actor);
    await expect(close()).rejects.toThrow();
    await service.approve(String(row._id),op(),actor);await service.receive(String(row._id),receive(),actor);
    await expect(close()).rejects.toThrow();
    await service.settle(String(row._id),settle('refund'),actor);
    complaint=await close();expect(complaint.workflow.stage).toBe('closed');expect(complaint.workflow.financialPending).toBe(true);
    expect(complaint.workflow.executionEvents.map((e:any)=>e.action)).toEqual(expect.arrayContaining(['requested','approved','received-and-inspected','settlement:refund']));
  });
  it('an employee with «complaints-plan» alone records the request of a complaint, and approval decides it (owner, Dec 6, 2026)', async () => {
    const Complaints = mongo.connection.models.Complaint || mongo.connection.model('Complaint',ComplaintSchema);
    await Complaints.createCollection();
    const complaints = new ComplaintsService(Complaints as any,vault), workerId = String(oid());
    const worker = { userId: workerId, role: 'staff', perms: ['complaints','complaints-plan'] };
    await mongo.connection.collection('users').insertOne({ _id: new Types.ObjectId(workerId), name: 'Hassan', role: 'staff', perms: worker.perms });
    let complaint:any=await complaints.create({transactionId:saleId,phone:'01000000000',categoryGroup:'مشكلة في المنتج',description:'Defective piece',items:[{lineIndex:0,qty:1,issueType:'damaged',issueDescription:'The piece arrived broken'}],operationKey:String(oid())},'Hassan',workerId);
    complaint=await complaints.workflow(String(complaint._id),{action:'plan',solution:'return',dueAt:new Date(Date.now()+86400000).toISOString(),operationKey:String(oid()),expectedRevision:0} as any,worker);
    await expect(service.create(request('return','defect'),worker)).rejects.toThrow('transaction');
    const row:any=await service.create({...request('return','defect'),complaintId:String(complaint._id),expectedComplaintRevision:complaint.workflow.revision},worker);
    expect(row).toMatchObject({status:'معلق',requestedBy:'Hassan',workflow:{stage:'requested'}});
    expect(await complaints.detail(String(complaint._id))).toMatchObject({status:'معلق',execution:{blockers:['approval']}});
    // One set of data: the request carries the complaint's own issue, whatever the browser sent, and names the complaint.
    const own={issueType:'damaged',issueLabel:'منتج تالف أو مكسور',issueDescription:'The piece arrived broken'};
    expect(row.items[0]).toMatchObject(own);
    expect((await service.get(String(row._id))).complaints).toMatchObject([{complaintNo:complaint.complaintNo}]);
    expect((await service.list()).find((r:any)=>String(r._id)===String(row._id)).complaints).toHaveLength(1);
    const other={...request('return','defect'),note:'x',items:[{lineIndex:0,qty:1,issueType:'changed_mind',issueDescription:'Something else entirely'}]};
    expect((await service.edit(String(row._id),other,worker)).items[0]).toMatchObject(own);
    await expect(service.edit(String(row._id),{...other,...op(),kind:'exchange',exchangeItems:[{productId,qty:1}]},worker)).rejects.toThrow('خطة حل الشكوى');
    const edited:any=await service.edit(String(row._id),{...request('return','defect'),note:'Customer sent a photo'},worker);
    expect(edited.reasonDetails).toBe('Customer sent a photo');
    await service.approve(String(row._id),op(),actor);
    expect(await complaints.detail(String(complaint._id))).toMatchObject({status:'مقبول',lifecycleStage:'execution'});
  });
  it('does not ask which piece comes back when it cannot be known: the warehouse scans it at receipt (owner, Dec 6, 2026)', async () => {
    // One piece sold, two identities on the line (the screenshot case): nobody knows which one the customer returns.
    const other = await Unit.create({ productId, status: 'delivered', warehouseCode: 'MAIN', assignment: { transactionId: saleId, lineId: 'line1' },
      origin: { kind: 'legacy-unknown', reconciliationRef: 'second-identity' }, registeredByUserId: actor.userId, registeredBy: 'Test operator' });
    const otherSale = String(oid());
    await Tx.create({ _id: otherSale, ref: '1009', date: '2026-10-24', client: 'Someone else', employee: 'Test operator', type: 'مبيعات', total: 500, remaining: 0,
      deliveredAt: new Date().toISOString(), pickupStatus: 'Delivered', warehouseCode: 'MAIN', items: [{ lineId: 'line1', code: 'ITEM', name: 'Product', qty: 1, price: 500, total: 500 }] });
    const foreign = await Unit.create({ productId, status: 'delivered', warehouseCode: 'MAIN', assignment: { transactionId: otherSale, lineId: 'line1' },
      origin: { kind: 'legacy-unknown', reconciliationRef: 'another-invoice' }, registeredByUserId: actor.userId, registeredBy: 'Test operator' });
    const row: any = await service.create(op({ originalTransactionId: saleId, kind: 'return', reason: 'customer-choice', items: [{ lineIndex: 0, qty: 1, ...ISSUE }], feeBasis: 'Eligible exception' }), actor);
    const line = row.workflow.selectedLines[0];
    expect(line).toMatchObject({ unitIds: [], identifyAtReceipt: true });
    expect(line.candidateUnits.map((u: any) => u.unitId).sort()).toEqual([unitId, String(other._id)].sort());
    expect(row.workflow.selectedUnits).toEqual([]);
    const id = String(row._id);
    await service.approve(id, op(), actor);
    const base = { physicalPossessionConfirmed: true, items: [{ lineIndex: 0, condition: 'سليم' }] };
    await expect(service.receive(id, op(base), actor)).rejects.toThrow('امسح كود');
    await expect(service.receive(id, op({ ...base, scanned: [{ lineIndex: 0, unitIds: [String(foreign._id)] }], identities: [{ unitId: String(foreign._id), labelState: 'intact', labelAttached: true }] }), actor)).rejects.toThrow('ليس من قطع');
    const received: any = await service.receive(id, op({ ...base, scanned: [{ lineIndex: 0, unitIds: [String(other._id)] }], identities: [{ unitId: String(other._id), labelState: 'intact', labelAttached: true }] }), actor);
    expect(received.workflow.selectedUnits).toEqual([String(other._id)]);
    expect(received.items[0].unitIds).toEqual([String(other._id)]);
    expect(await Unit.findById(other._id).lean()).toMatchObject({ status: 'available', assignment: null });   // the scanned piece came back
    expect(await Unit.findById(unitId).lean()).toMatchObject({ status: 'delivered' });                      // the other stays with the customer
  });
  it('fills the identity in when only one piece can be the returned one', async () => {
    const row: any = await service.create(op({ originalTransactionId: saleId, kind: 'return', reason: 'customer-choice', items: [{ lineIndex: 0, qty: 1, ...ISSUE }], feeBasis: 'Eligible exception' }), actor);
    expect(row.workflow.selectedLines[0]).toMatchObject({ unitIds: [unitId] });
    expect(row.workflow.selectedLines[0].identifyAtReceipt).toBeUndefined();
    expect(row.workflow.selectedUnits).toEqual([unitId]);
  });
  it('quotes several invoice lines with one catalog read and one identity read', async () => {
    await Tx.updateOne({ _id: saleId }, { $set: { total: 1500, items: [0, 1, 2].map(i => ({ lineId: 'line' + (i + 1), code: 'ITEM', name: 'Product', qty: 1, price: 500, total: 500 })) } });
    const products = mongo.connection.collection('products'), units = mongo.connection.collection('inventoryunits');
    const catalogFind = jest.spyOn(products, 'find'), catalogFindOne = jest.spyOn(products, 'findOne'), unitFind = jest.spyOn(units, 'find');
    try {
      const result = await service.quote({ ...request('exchange', 'defect'), items: [0, 1, 2].map(lineIndex => ({ lineIndex, qty: 1, unitIds: lineIndex === 0 ? [unitId] : [] })), exchangeItems: [{ productId, qty: 3 }] });
      expect(result.quote).toMatchObject({ credit: 1500, replacement: 1500, collectDue: 0, refundDue: 0 });
      expect(result.items[0].unitIds).toEqual([unitId]);
      expect(catalogFind).toHaveBeenCalledTimes(1);
      expect(catalogFindOne).not.toHaveBeenCalled();
      expect(unitFind).toHaveBeenCalledTimes(1);
    } finally { catalogFind.mockRestore(); catalogFindOne.mockRestore(); unitFind.mockRestore(); }
  });
  it('opens the request form without stock, catalogue or heavy invoice fields; the exchange catalogue is read apart', async () => {
    await Tx.updateOne({ _id: saleId }, { $set: { bostaRawResponse: { dump: 'x'.repeat(5000) }, comments: [{ text: 'internal' }], editHistory: [{ by: 'someone' }] } });
    await mongo.connection.collection('products').insertOne({ _id: oid(), code: 'OTHER', name: 'Other product', sellPrice: 100, openingBalance: 4 });
    invalidateReadCaches();
    const stock = jest.spyOn(transactions, 'getInventory');
    try {
      const form: any = await service.invoice(saleId);
      expect(stock).not.toHaveBeenCalled();
      expect(form.invoice).toMatchObject({ ref: '1001', client: 'Test customer', items: [expect.objectContaining({ lineId: 'line1', code: 'ITEM', qty: 1, total: 500 })] });
      for (const heavy of ['bostaRawResponse', 'comments', 'editHistory']) expect(form.invoice[heavy]).toBeUndefined();
      expect(form.products.map((p: any) => p.code)).toEqual(['ITEM']);
      expect(form.prior).toEqual([]);
      const catalog: any[] = await service.replacementCatalog(saleId);
      expect(stock).toHaveBeenCalledTimes(1);
      expect(catalog.find(p => p.code === 'ITEM').available).toBe(9);
      expect(catalog.find(p => p.code === 'OTHER').available).toBe(4);
    } finally { stock.mockRestore(); invalidateReadCaches(); }
    const purchase = String(oid());
    await Tx.create({ _id: purchase, ref: '900001', date: '2026-10-24', client: 'Supplier', employee: 'Test operator', type: 'مشتريات', total: 100, remaining: 0, items: [] });
    await expect(service.invoice(purchase)).rejects.toThrow('يلزم فاتورة مبيعات فعالة');
    await expect(service.replacementCatalog(purchase)).rejects.toThrow('يلزم فاتورة مبيعات فعالة');
  });
  it('does not allow an archived returned product to bypass replacement validation', async () => {
    await mongo.connection.collection('products').updateOne({ _id: new Types.ObjectId(productId) }, { $set: { archived: true } });
    await expect(service.quote(request('exchange', 'defect'))).rejects.toThrow('البديل أو الكمية');
    await expect(service.quote(request('return', 'defect'))).resolves.toMatchObject({ quote: { credit: 500 } });
  });
  it('calculates exchange differences and keeps company errors free of shipping fees', () => {
    expect(afterSalesQuote('exchange', 'customer-choice', 500, 600, 50)).toMatchObject({ collectDue: 150, refundDue: 0, creditApplied: 500 });
    expect(afterSalesQuote('exchange', 'customer-choice', 500, 300, 50)).toMatchObject({ collectDue: 0, refundDue: 150, creditApplied: 350 });
    expect(afterSalesQuote('return', 'customer-choice', 500, 0, 50)).toMatchObject({ refundDue: 450 });
    expect(() => afterSalesQuote('exchange', 'defect', 500, 500, 50)).toThrow();
  });
  it('completes a direct return without a fictitious shipment or carrier settlement', async () => {
    const row:any=await service.create({...request(),fulfillmentChannel:'direct'},actor);
    expect(row.workflow.quote.customerFee).toBe(0);
    await service.approve(String(row._id),op(),actor);
    await expect(service.ship(String(row._id),op(),actor)).rejects.toThrow();
    await service.receive(String(row._id),receive(),actor);
    const closed:any=await service.settle(String(row._id),settle('refund'),actor);
    expect(closed.workflow.stage).toBe('closed');expect(closed.workflow.shipment).toBeUndefined();expect(closed.workflow.carrierSettlement).toBeUndefined();
    expect(carrier.createAfterSalesShipment).not.toHaveBeenCalled();
  });
  it.each(['bosta', 'direct'])('deducts a manual return cost from the actual refund for %s', async fulfillmentChannel => {
    const row: any = await service.create({ ...request(), fulfillmentChannel, customerFee: 75.25 }, actor);
    expect(row.workflow.quote).toMatchObject({ customerFee: 75.25, refundDue: 424.75, collectDue: 0 });
    expect(row.workflow.policy.returnFee).toBe(50);
    await service.approve(String(row._id), op(), actor);
    await service.receive(String(row._id), receive(), actor);
    const paid: any = await service.settle(String(row._id), settle('refund'), actor);
    expect(paid.workflow.refund.amount).toBe(424.75);
    const entry: any = await Vault.findById(paid.workflow.refund.vaultEntryId).lean();
    expect(entry.amount).toBe(-424.75);
    expect((await mongo.connection.collection('settings').findOne({}))?.vaultCash).toBe(9575.25);
  });
  it.each(['bosta', 'direct'])('deducts a manual exchange cost from a cheaper replacement refund for %s', async fulfillmentChannel => {
    const other = oid();
    await mongo.connection.collection('products').insertOne({ _id: other, code: 'CHEAPER', name: 'Cheaper replacement', sellPrice: 300, buyPrice: 100, openingBalance: 10 });
    const row: any = await service.create({ ...request('exchange'), fulfillmentChannel, customerFee: 75.25,
      exchangeItems: [{ productId: String(other), qty: 1 }] }, actor);
    expect(row.workflow.quote).toMatchObject({ customerFee: 75.25, refundDue: 124.75, collectDue: 0, creditApplied: 375.25 });
    const approved: any = await service.approve(String(row._id), op(), actor);
    const replacement: any = await Tx.findById(approved.workflow.replacementTxId).lean();
    expect(replacement).toMatchObject({ total: 375.25, deposit: 375.25, remaining: 0, shipCost: 75.25 });
  });
  it('allows zero overrides and validates manual costs without changing the policy', async () => {
    expect((await service.quote({ ...request(), customerFee: 0 })).quote.refundDue).toBe(500);
    for (const customerFee of [-1, 501, 'invalid']) {
      await expect(service.quote({ ...request(), fulfillmentChannel: 'direct', customerFee })).rejects.toThrow();
    }
    // The live quote shows the figures without a reason (owner, Dec 6, 2026: the summary vanished until one was
    // picked); saving the request still needs it.
    expect((await service.quote({ ...request(), fulfillmentChannel: 'direct', customerFee: 20, feeBasis: '' })).quote).toMatchObject({ customerFee: 20, refundDue: 480 });
    await expect(service.create(op({ ...request(), fulfillmentChannel: 'direct', customerFee: 20, feeBasis: '' }), actor)).rejects.toThrow('سبب انطباق');
    for (const reason of ['defect', 'wrong-item']) {
      expect((await service.quote({ ...request('return', reason), fulfillmentChannel: 'direct', customerFee: 20 })).quote.customerFee).toBe(0);
    }
    await mongo.connection.collection('settings').updateOne({}, { $set: { 'afterSalesPolicy.customerFeesEnabled': false } });
    expect((await service.quote({ ...request(), fulfillmentChannel: 'direct', customerFee: 20 })).quote.refundDue).toBe(500);
  });
  it('posts complaint compensation to the real vault and expense ledger once, blocking independent reversals', async () => {
    const Complaints=mongo.connection.models.Complaint||mongo.connection.model('Complaint',ComplaintSchema);
    const complaints=new ComplaintsService(Complaints as any,vault);
    let c:any=await complaints.create({transactionId:saleId,phone:'01000000000',categoryGroup:'مشكلة في الخدمة',description:'Service compensation',operationKey:String(oid())},'Test operator',actor.userId);
    c=await complaints.workflow(String(c._id),{action:'plan',solution:'compensation',amount:100,confirmed:true,note:'Agreed compensation',dueAt:new Date(Date.now()+86400000).toISOString(),operationKey:String(oid()),expectedRevision:0},actor);
    const body:any={action:'payment',method:'كاش',reference:'PAY-100',confirmed:true,note:'Actual transfer',operationKey:String(oid()),expectedRevision:c.workflow.revision};
    await complaints.workflow(String(c._id),body,actor);await complaints.workflow(String(c._id),body,actor);
    const entries=await Vault.find({complaintId:String(c._id)}).lean();expect(entries).toHaveLength(1);expect(entries[0].amount).toBe(-100);
    expect((await mongo.connection.collection('settings').findOne({}))?.vaultCash).toBe(9900);
    expect(await mongo.connection.collection('expenses').findOne({complaintId:String(c._id)})).toMatchObject({amount:100,status:'معتمد'});
    await expect(vault.freezeEntry(String(entries[0]._id),'incorrect','operator')).rejects.toThrow();
  });
  it('requires preparation and proves physical delivery for a direct exchange', async () => {
    const row:any=await service.create({...request('exchange','defect'),fulfillmentChannel:'direct'},actor);
    const approved:any=await service.approve(String(row._id),op(),actor);
    await expect(service.delivery(String(row._id),op({confirmed:true,note:'Direct handover'}),actor)).rejects.toThrow();
    const replacement:any=await Tx.findById(approved.workflow.replacementTxId).lean();
    const piece=await Unit.create({productId,status:'prepared',warehouseCode:'MAIN',assignment:{transactionId:String(replacement._id),lineId:replacement.items[0].lineId},origin:{kind:'legacy-unknown',reconciliationRef:'direct-fixture'},registeredByUserId:actor.userId,registeredBy:'Test operator'});
    await Tx.updateOne({_id:replacement._id},{$set:{prepChecked:true}});
    await service.receive(String(row._id),receive(),actor);
    const closed:any=await service.delivery(String(row._id),op({confirmed:true,note:'Signed handover receipt'}),actor);
    expect(closed.workflow.stage).toBe('closed');expect((await Unit.findById(piece._id)).status).toBe('delivered');expect(carrier.createAfterSalesShipment).not.toHaveBeenCalled();
  });
  it('deducts prior no-return complaint refunds from after-sales credit eligibility', async () => {
    await Tx.updateOne({_id:saleId},{$set:{afterSales:{complaintRefunded:100}}});
    await expect(service.create(request('return','defect'),actor)).rejects.toThrow();
  });
  const undo = async (id: string) => {
    const view: any = await service.get(id);
    return op({ step: view.rollback.step, expectedToken: view.rollback.token, note: 'Correct accidental workflow action', confirmed: true });
  };
  it('loads case invoices together and keeps rollback checks fresh after opening', async () => {
    const row: any = await service.create(request('exchange'), actor), id = String(row._id);
    const approved: any = await service.approve(id, op(), actor);
    await Tx.updateOne({ _id: saleId }, { $set: { shippingAddress: 'Original customer address', phone: '01012345678' } });
    const invoices = mongo.connection.collection('transactions');
    const find = jest.spyOn(invoices, 'find'), findOne = jest.spyOn(invoices, 'findOne');
    let view: any;
    try {
      view = await service.get(id);
      expect(find).toHaveBeenCalledTimes(1);
      expect(findOne).not.toHaveBeenCalled();
      expect(view.addressHint).toMatchObject({ firstLine: 'Original customer address', phone: '01012345678' });
      expect(view.workflow.replacementPickupStatus).toBe('Pending');
      expect(view.rollback).toMatchObject({ available: true, step: 'approval' });
    } finally { find.mockRestore(); findOne.mockRestore(); }
    // A shipping change after the page opened must still block a stale undo.
    await Tx.updateOne({ _id: approved.workflow.replacementTxId }, { $set: { bostaOrderId: 'new-waybill' } });
    await expect(service.rollback(id, op({ step: view.rollback.step, expectedToken: view.rollback.token,
      note: 'Attempt using old page', confirmed: true }), actor)).rejects.toThrow('الشحن');
    expect((await service.get(id)).rollback.available).toBe(false);
  });
  it('blocks rollback when the replacement is missing and retains address fallbacks', async () => {
    const row: any = await service.create(request('exchange'), actor), id = String(row._id);
    await service.approve(id, op(), actor);
    await Cases.updateOne({ _id: id }, { $set: { originalTransactionId: String(oid()), 'workflow.replacementTxId': String(oid()) } });
    const view: any = await service.get(id);
    expect(view.addressHint).toMatchObject({ firstLine: '', customerName: row.client });
    expect(view.workflow.replacementPickupStatus).toBe('Pending');
    expect(view.workflow.replacementPrepared).toBe(false);
    expect(view.rollback.available).toBe(false);
  });
  it('undoes approval once, restores replacement stock, and permits a fresh approval', async () => {
    const row: any = await service.create(request('exchange'), actor), id = String(row._id);
    const before = (await transactions.getInventory())[0].current;
    const approved: any = await service.approve(id, op(), actor), replacementId = approved.workflow.replacementTxId;
    expect((await transactions.getInventory())[0].current).toBe(before - 1);
    const body = await undo(id);
    expect(body.step).toBe('approval');
    const reverted: any = await service.rollback(id, body, actor);
    expect(reverted.workflow.stage).toBe('requested'); expect(reverted.workflow.approvedAt).toBeUndefined(); expect(reverted.workflow.replacementTxId).toBeUndefined();
    expect((await Tx.findById(replacementId).lean()).cancelled).toBe(true);
    expect((await transactions.getInventory())[0].current).toBe(before);
    await service.rollback(id, body, actor);
    expect((await Cases.findById(id).lean()).workflow.history.filter((h: any) => h.action === 'step-rolled-back')).toHaveLength(1);
    expect(await mongo.connection.collection('vaultentries').countDocuments()).toBe(0);
    const again: any = await service.approve(id, op(), actor);
    expect(again.workflow.replacementTxId).not.toBe(replacementId);
    expect((await transactions.getInventory())[0].current).toBe(before - 1);
    await expect(service.rollback(id, { ...body, operationKey: op().operationKey }, actor)).rejects.toThrow('تغيرت');
  });
  it('undoes replacement preparation and releases scanned identities without cancelling approval', async () => {
    const row: any = await service.create(request('exchange'), actor), id = String(row._id);
    const approved: any = await service.approve(id, op(), actor), replacementId = approved.workflow.replacementTxId;
    await Tx.updateOne({ _id: replacementId }, { $set: { pickupStatus: 'Preparing', prepChecked: true, 'items.0.lineId': 'replacement-line' } });
    const piece = await Unit.create({ productId, status: 'prepared', warehouseCode: 'MAIN', assignment: { transactionId: replacementId, lineId: 'replacement-line' },
      origin: { kind: 'legacy-unknown', reconciliationRef: 'undo-prep' }, registeredByUserId: actor.userId, registeredBy: 'Test operator' });
    const before = (await transactions.getInventory())[0].current, body = await undo(id);
    expect(body.step).toBe('preparation');
    await service.rollback(id, body, actor);
    expect(await Unit.findById(piece._id).lean()).toMatchObject({ status: 'available', assignment: null });
    expect(await Tx.findById(replacementId).lean()).toMatchObject({ pickupStatus: 'Pending', prepChecked: false, cancelled: false });
    expect((await service.get(id)).rollback.step).toBe('approval');
    expect((await transactions.getInventory())[0].current).toBe(before);
    expect(await Event.countDocuments({ unitId: String(piece._id), action: 'picking-undone' })).toBe(1);
  });
  it('undoes initial submission explicitly as cancellation and rejects stale or unauthorized undo', async () => {
    const row: any = await service.create(request(), actor), id = String(row._id), body = await undo(id);
    expect(body.step).toBe('request');
    expect(() => service.rollback(id, body, { ...actor, role: 'staff' })).toThrow();
    expect(() => service.rollback(id, { ...body, confirmed: false }, actor)).toThrow();
    await service.approve(id, op(), actor);
    await expect(service.rollback(id, body, actor)).rejects.toThrow('تغيرت');
    await service.rollback(id, await undo(id), actor);
    await service.rollback(id, await undo(id), actor);
    expect((await service.get(id)).workflow.stage).toBe('cancelled');
    expect((await service.get(id)).rollback.available).toBe(false);
  });
  it('blocks undo after shipping or stock receipt and rolls back all partial database effects', async () => {
    const row: any = await service.create(request('exchange'), actor), id = String(row._id);
    const approved: any = await service.approve(id, op(), actor), body = await undo(id);
    await Cases.updateOne({ _id: id }, { $set: { 'workflow.shipment': { status: 'creating' } } });
    expect((await service.get(id)).rollback.available).toBe(false);
    await expect(service.rollback(id, body, actor)).rejects.toThrow('شحن');
    await Cases.updateOne({ _id: id }, { $unset: { 'workflow.shipment': 1 }, $set: { 'workflow.receivedAt': new Date().toISOString() } });
    await expect(service.rollback(id, body, actor)).rejects.toThrow('استلام');
    await Cases.updateOne({ _id: id }, { $unset: { 'workflow.receivedAt': 1 } });
    const cancel = transactions.cancelAfterSalesReplacement.bind(transactions);
    const spy = jest.spyOn(transactions, 'cancelAfterSalesReplacement').mockImplementation(async (...args: any[]) => { await cancel(...args); throw new Error('Injected failure'); });
    await expect(service.rollback(id, await undo(id), actor)).rejects.toThrow('Injected failure'); spy.mockRestore();
    expect((await Cases.findById(id).lean()).workflow.stage).toBe('approved');
    expect((await Tx.findById(approved.workflow.replacementTxId).lean()).cancelled).toBe(false);
  });
  it('receives the original identity once, credits the invoice and refunds only on physical payment', async () => {
    const body = request(), row: any = await service.create(body, actor);
    expect(String((await service.create(body, actor))._id)).toBe(String(row._id));
    await service.approve(String(row._id), op(), actor);
    expect(await Tx.countDocuments({ type: 'مرتجع' })).toBe(0);
    await expect(service.settle(String(row._id), settle('refund'), actor)).rejects.toThrow();
    const receipt = receive(); await service.receive(String(row._id), receipt, actor); await service.receive(String(row._id), receipt, actor);
    expect(await Tx.countDocuments({ type: 'مرتجع' })).toBe(1);
    expect(await Unit.findById(unitId).lean()).toMatchObject({ status: 'available', assignment: null });
    expect(await mongo.connection.collection('vaultentries').countDocuments()).toBe(0);
    expect((await transactions.getInventory())[0].current).toBe(10);
    const payment = settle('refund'); await service.settle(String(row._id), payment, actor); await service.settle(String(row._id), payment, actor);
    const closed: any = await service.settle(String(row._id), settle('carrier', { actualCost: 70 }), actor);
    expect(closed.workflow.stage).toBe('closed');
    const entries = await mongo.connection.collection('vaultentries').find().toArray();
    expect(entries.map(e => e.amount).sort((a,b) => a-b)).toEqual([-450, -70]);
    expect(await Tx.findById(saleId).lean()).toMatchObject({ shipLoss: 20 });
    expect(await mongo.connection.collection('settings').findOne({})).toMatchObject({ vaultCash: 9480 });
    expect(entries.every(e => e.afterSalesId === String(row._id))).toBe(true);
    expect(row.workflow.ref).toMatch(/^AS-\d{4}-\d{6}$/);
    expect(closed.returnTxRef).toMatch(/^RT-\d{4}-\d{6}$/);
    expect(entries.find(e => e.amount === -450)).toMatchObject({ txNo: row.workflow.ref + '-RF', afterSales: { kind: 'refund', originalRef: '1001', net: -450, paymentReference: 'physical-payment-reference' } });
    const original = await Tx.findById(saleId).lean();
    expect(original.afterSalesEvents.map(e => e.action)).toEqual(['requested', 'approved', 'received-and-inspected', 'settlement:refund', 'settlement:carrier']);
    expect(original.afterSalesEvents.every(e => e.kind === 'return')).toBe(true);
    expect(original.afterSalesEvents.at(-1).stage).toBe('closed');
    expect(notifications.enqueue).toHaveBeenCalledTimes(5);
    expect(new Set(notifications.enqueue.mock.calls.map(call => call[1])).size).toBe(5);
  });
  it('serializes concurrent requests for the same physical piece', async () => {
    const results = await Promise.allSettled([service.create(request(), actor), service.create(request(), actor)]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(await Cases.countDocuments()).toBe(1);
  });
  it('allocates readable references without reusing a cancelled case number', async () => {
    const first: any = await service.create(request('exchange'), actor);
    const approved: any = await service.approve(String(first._id), op(), actor);
    await service.cancel(String(first._id), op({ note: 'Customer cancelled before preparation' }), actor);
    const second: any = await service.create(request('exchange'), actor);
    const next: any = await service.approve(String(second._id), op(), actor);
    expect(second.workflow.ref).not.toBe(first.workflow.ref);
    expect(Number(next.workflow.replacementRef)).toBeGreaterThan(Number(approved.workflow.replacementRef));
    const movements = await mongo.connection.collection('inventorymovements').find({ afterSalesId: String(first._id) }).toArray();
    expect(movements.map(m => m.lifecycle)).toEqual(['replacement-reserved', 'replacement-cancelled']);
    expect(movements.reduce((n, m) => n + m.qtyDelta, 0)).toBe(0);
    expect((await service.list(undefined, next.workflow.replacementRef)).map((r: any) => String(r._id))).toEqual([String(second._id)]);
  });
  it('rejects missing label evidence and rolls back a failed identity inspection', async () => {
    const row: any = await service.create(request(), actor); await service.approve(String(row._id), op(), actor);
    await expect(service.receive(String(row._id), { ...receive(), identities: [{ unitId, labelState: 'reprinted', labelAttached: true }] }, actor)).rejects.toThrow();
    await mongo.connection.collection('inventoryunits').updateOne({ _id: new Types.ObjectId(unitId) }, { $set: { status: 'available' } });
    await expect(service.receive(String(row._id), receive(), actor)).rejects.toThrow();
    expect(await Tx.countDocuments({ type: 'مرتجع' })).toBe(0);
    expect((await Cases.findById(row._id)).status).toBe('معلق');
  });
  it('quarantines damaged pieces and never returns them to available identities', async () => {
    const row: any = await service.create(request('return', 'defect'), actor); await service.approve(String(row._id), op(), actor);
    await service.receive(String(row._id), { ...receive(), items: [{ lineIndex: 0, condition: 'تالف' }] }, actor);
    expect(await Unit.findById(unitId).lean()).toMatchObject({ status: 'damaged', assignment: null });
    expect(await Cases.findById(row._id).lean()).toMatchObject({ damagedValue: 500 });
    expect((await transactions.getInventory())[0].current).toBe(9);
    expect(await mongo.connection.collection('inventorymovements').findOne()).toMatchObject({ qtyDelta: 0, physicalQty: 1, quarantinedQty: 1, lifecycle: 'returned-damaged', afterSalesId: String(row._id), unitIds: [unitId] });
  });
  it.each(['customer-choice', 'defect', 'wrong-item'])('keeps the discounted paid value for the same product (%s)', async reason => {
    await Tx.updateOne({ _id: saleId }, { $set: { total: 726, discount: 24, 'items.0.price': 750, 'items.0.total': 750 } });
    await mongo.connection.collection('products').updateOne({ _id: new Types.ObjectId(productId) }, { $set: { sellPrice: 750 } });
    const row: any = await service.create({ ...request('exchange', reason), customerFee: 0 }, actor);
    expect(row.workflow.quote).toMatchObject({ credit: 726, replacement: 726, creditApplied: 726, collectDue: 0, refundDue: 0 });
    expect(row.exchangeItems[0]).toMatchObject({ price: 726, total: 726 });
    const approved: any = await service.approve(String(row._id), op(), actor);
    expect(await Tx.findById(approved.workflow.replacementTxId).lean()).toMatchObject({ total: 726, deposit: 726, remaining: 0 });
    expect(await Vault.countDocuments()).toBe(0);
  });
  it('preserves the full credit across split lines and fractional unit prices', async () => {
    await Tx.updateOne({ _id: saleId }, { $set: { total: 99.98, discount: .02, items: [
      { lineId: 'line1', code: 'ITEM', name: 'Product', qty: 2, price: 25, total: 50 },
      { lineId: 'line2', code: 'ITEM', name: 'Product', qty: 1, price: 50, total: 50 },
    ] } });
    const result = await service.quote({ ...request('exchange'), customerFee: 0,
      items: [{ lineIndex: 0, qty: 2, ...ISSUE, unitIds: [unitId] }, { lineIndex: 1, qty: 1, ...ISSUE }], exchangeItems: [{ productId, qty: 3 }] });
    expect(result.quote).toMatchObject({ credit: 99.98, replacement: 99.98, collectDue: 0, refundDue: 0 });
  });
  describe('each product carries its own discount (#3178, Dec 7, 2026)', () => {
    let otherId: string;
    // A Shopify code of 390 on the second product alone: the customer paid 1,482 for it, and full price for the rest.
    const items = [{ lineId: 'line0', code: 'REST', name: 'Rest', qty: 1, price: 2500, total: 2500, shopifyLineDiscount: 0 },
      { lineId: 'line1', code: 'ITEM', name: 'Twist', qty: 1, price: 1872, total: 1872, shopifyLineDiscount: 390 }];
    const ask = (extra: any = {}) => ({ ...request('exchange'), customerFee: 0, items: [{ lineIndex: 1, qty: 1, ...ISSUE, unitIds: [unitId] }], exchangeItems: [{ productId: otherId, qty: 1 }], ...extra });
    beforeEach(async () => {
      const other = oid(); otherId = String(other);
      await mongo.connection.collection('products').insertOne({ _id: other, code: 'OTHER', name: 'Other', sellPrice: 3249, buyPrice: 900, openingBalance: 10 });
      await Tx.updateOne({ _id: saleId }, { $set: { total: 4127, shipCost: 145, discount: 390 } });
      // Raw: `shopifyLineDiscount` as the confirmed Shopify sale stores it.
      await mongo.connection.collection('transactions').updateOne({ _id: new Types.ObjectId(saleId) }, { $set: { items } });
    });
    it('credits the discounted product net of the whole code, and an undiscounted one in full', async () => {
      expect((await service.quote(ask())).quote).toMatchObject({ credit: 1482, replacement: 3249, collectDue: 1767 });
      expect((await service.quote(ask({ items: [{ lineIndex: 0, qty: 1, ...ISSUE }] }))).quote.credit).toBe(2500);
    });
    it('never takes a free-shipping discount off the returned product', async () => {
      await mongo.connection.collection('transactions').updateOne({ _id: new Types.ObjectId(saleId) }, { $set: { discount: 535, shippingDiscount: 145, total: 3982 } });
      expect((await service.quote(ask())).quote.credit).toBe(1482);
    });
    /** The case as it was approved under the old rule. */
    const oldCase = async () => {
      const row: any = await service.create(ask(), actor), approved: any = await service.approve(String(row._id), op(), actor);
      const w = approved.workflow, line = { ...approved.items[0], price: 1705.01, total: 1705.01 };
      await mongo.connection.collection('returnrequests').updateOne({ _id: row._id }, { $set: { items: [line], total: 1705.01, itemsTotal: 1705.01,
        'workflow.selectedLines': [line], 'workflow.quote': { ...w.quote, credit: 1705.01, creditApplied: 1705.01, collectDue: 1543.99 } } });
      await mongo.connection.collection('transactions').updateOne({ _id: new Types.ObjectId(w.replacementTxId) }, { $set: { deposit: 1705.01, remaining: 1543.99, 'afterSales.creditApplied': 1705.01 } });
      return { id: String(row._id), replacementId: w.replacementTxId };
    };
    const fixBody = (extra: any = {}) => op({ customerFee: 50, note: 'Shipping fee was left out', confirmed: true, ...extra });
    it('revalues an approved exchange together with its fee, keeping a deposit already paid', async () => {
      const { id, replacementId } = await oldCase();
      await mongo.connection.collection('transactions').updateOne({ _id: new Types.ObjectId(replacementId) }, { $set: { deposit: 2205.01, remaining: 1043.99, deposits: [{ id: 'd1', amount: 500, method: 'كاش', source: 'deposit-receipt' }] } });
      expect((await service.get(id) as any).creditFix).toEqual({ from: 1705.01, to: 1482 });
      const fixed: any = await service.correctFee(id, fixBody({ recalcCredit: true }), actor);
      expect(fixed.workflow.quote).toMatchObject({ credit: 1482, creditApplied: 1482, customerFee: 50, collectDue: 1817 });
      expect(fixed.items[0]).toMatchObject({ total: 1482, price: 1482, code: 'ITEM', unitIds: [unitId] });
      expect(fixed).toMatchObject({ total: 1482, priceDifference: 1817 });
      expect(fixed.workflow.feeCorrections[0]).toMatchObject({ from: 0, to: 50, creditFrom: 1705.01, creditTo: 1482 });
      expect(await Tx.findById(replacementId).lean()).toMatchObject({ total: 3299, shipCost: 50, deposit: 1982, remaining: 1317, afterSales: { creditApplied: 1482 } });
      const view: any = await service.get(id);
      expect(view.creditFix).toBeUndefined();
      expect(view.accounting).toMatchObject({ exchangeRemaining: 1317 });
      expect(await Vault.countDocuments()).toBe(0);
      await expect(service.correctFee(id, fixBody({ recalcCredit: true }), actor)).rejects.toThrow('إعادة حساب');
    });
    it('leaves the credit alone unless asked, and refuses once the waybill exists', async () => {
      const { id, replacementId } = await oldCase();
      const fixed: any = await service.correctFee(id, fixBody(), actor);
      expect(fixed.workflow.quote).toMatchObject({ credit: 1705.01, collectDue: 1593.99 });
      expect(await Tx.findById(replacementId).lean()).toMatchObject({ deposit: 1705.01, remaining: 1593.99 });
      await mongo.connection.collection('returnrequests').updateOne({ _id: new Types.ObjectId(id) }, { $set: { 'workflow.shipment': { status: 'created', exchangeCod: 1593.99 } } });
      expect((await service.get(id) as any).creditFix).toBeUndefined();
      await expect(service.correctFee(id, fixBody({ recalcCredit: true }), actor)).rejects.toThrow('إعادة حساب');
    });
  });
  it('still prices a different replacement at its catalog price', async () => {
    const other = oid();
    await mongo.connection.collection('products').insertOne({ _id: other, code: 'OTHER', name: 'Other', sellPrice: 750 });
    const result = await service.quote({ ...request('exchange'), customerFee: 0, exchangeItems: [{ productId: String(other), qty: 1 }] });
    expect(result.quote).toMatchObject({ credit: 500, replacement: 750, collectDue: 250 });
  });
  it('does not apply a one-for-one price to extra replacement units', async () => {
    const result = await service.quote({ ...request('exchange'), customerFee: 0, exchangeItems: [{ productId, qty: 2 }] });
    expect(result.quote).toMatchObject({ credit: 500, replacement: 1200, collectDue: 700 });
  });
  it('creates a defect replacement at the original price without a fictitious cash deposit', async () => {
    const row: any = await service.create(request('exchange', 'defect'), actor);
    const approved: any = await service.approve(String(row._id), op(), actor);
    expect(await Tx.findById(approved.workflow.replacementTxId).lean()).toMatchObject({ total: 500, deposit: 500, remaining: 0, pickupStatus: 'Pending', afterSales: { kind: 'exchange', creditApplied: 500, returnedQty: 1, replacementQty: 1 } });
    await transactions.setPickupPreparing([approved.workflow.replacementTxId], 'Test operator', 'PREP-EXCHANGE');
    expect(await Tx.findById(approved.workflow.replacementTxId).lean()).toMatchObject({ pickupStatus: 'Preparing', pickupRef: 'PREP-EXCHANGE', afterSales: { role: 'replacement' } });
    expect((await service.get(String(row._id))).workflow.replacementPickupStatus).toBe('Preparing');
    expect(await mongo.connection.collection('vaultentries').countDocuments()).toBe(0);
    expect(await Unit.findById(unitId).lean()).toMatchObject({ assignment: { transactionId: saleId }, status: 'delivered' });
    expect((await transactions.getInventory())[0].current).toBe(8);
  });
  it('never resends an ambiguous carrier request, even when the operator retries', async () => {
    const row: any = await service.create(request(), actor); await service.approve(String(row._id), op(), actor);
    carrier.createAfterSalesShipment.mockRejectedValue(new Error('connection interrupted'));
    const shipping = op(); await expect(service.ship(String(row._id), shipping, actor)).rejects.toThrow();
    await service.ship(String(row._id), shipping, actor);
    expect(carrier.createAfterSalesShipment).toHaveBeenCalledTimes(1);
    expect((await service.get(String(row._id)) as any).workflow.shipment.status).toBe('reconcile');
  });
  it('settles the exchange COD net of actual carrier cost, preserving separate piece identities', async () => {
    const row: any = await service.create(request('exchange'), actor);
    const approved: any = await service.approve(String(row._id), op(), actor);
    const replacement = await Tx.findById(approved.workflow.replacementTxId).lean();
    const newUnit = await Unit.create({ productId, status: 'prepared', warehouseCode: 'MAIN', assignment: { transactionId: String(replacement._id), lineId: replacement.items[0].lineId },
      origin: { kind: 'legacy-unknown', reconciliationRef: 'replacement-fixture' }, registeredByUserId: actor.userId, registeredBy: 'Test operator' });
    await Tx.updateOne({ _id: replacement._id }, { $set: { prepChecked: true } });
    await service.ship(String(row._id), op(), actor);
    await service.receive(String(row._id), receive(), actor);
    await service.delivery(String(row._id), op({ confirmed: true, note: 'Confirmed recipient handover' }), actor);
    expect(await mongo.connection.collection('vaultentries').countDocuments()).toBe(0);
    const closed: any = await service.settle(String(row._id), settle('carrier', { actualCost: 70, includesCollection: true }), actor);
    expect(closed.workflow.stage).toBe('closed');
    expect(await Vault.findOne().lean()).toMatchObject({ amount: -20, afterSalesId: String(row._id) });
    expect(await Vault.findOne().lean()).toMatchObject({ afterSales: { grossCollection: 50, carrierCost: 70, net: -20, creditApplied: 500 } });
    expect(replacement.ref).toMatch(/^\d{4}8\d{6}$/);
    expect(await mongo.connection.collection('inventorymovements').findOne({ lifecycle: 'replacement-delivered' })).toMatchObject({ qtyDelta: 0, physicalQty: -1, unitIds: [String(newUnit._id)] });
    expect(await Tx.findById(replacement._id).lean()).toMatchObject({ deposit: 550, remaining: 0, shipLoss: 20 });
    expect(await Unit.findById(newUnit._id).lean()).toMatchObject({ status: 'delivered', assignment: { transactionId: String(replacement._id) } });
    expect(await Unit.findById(unitId).lean()).toMatchObject({ status: 'available', assignment: null });
    expect((await transactions.getInventory())[0].current).toBe(9);
    await expect(transactions.collect(String(replacement._id), {}, 'operator', 'admin')).rejects.toThrow();
    await expect(vault.freezeEntry(String((await Vault.findOne())._id), 'test', 'operator')).rejects.toThrow();
  });
  it('accepts a real print request for an obscured label and keeps the same identity', async () => {
    const row: any = await service.create(request(), actor); await service.approve(String(row._id), op(), actor);
    const print = op({ unitIds: [unitId], sizeId: '50x30', allowReprint: true, reason: 'Obscured original identity' });
    await tracking.labels(print as any, actor);
    await service.receive(String(row._id), { ...receive(), identities: [{ unitId, labelState: 'reprinted', labelAttached: true, printOperationKey: print.operationKey }] }, actor);
    expect(await Unit.findById(unitId).lean()).toMatchObject({ status: 'available', barcode: 'SU-' + unitId.toUpperCase() });
  });
  it('rolls financial settlement back when the actual vault cannot cover the refund', async () => {
    const row: any = await service.create(request(), actor); await service.approve(String(row._id), op(), actor); await service.receive(String(row._id), receive(), actor);
    await mongo.connection.collection('settings').updateOne({}, { $set: { vaultCash: 0, vaultBalance: 0 } });
    await expect(service.settle(String(row._id), settle('refund'), actor)).rejects.toThrow();
    expect((await service.get(String(row._id)) as any).workflow.refund).toBeUndefined();
    expect(await Vault.countDocuments()).toBe(0);
    expect((await Tx.findById(saleId).lean()).afterSalesEvents.some(e => e.action === 'settlement:refund')).toBe(false);
    expect(notifications.enqueue).toHaveBeenCalledTimes(3);
  });
  it('uses Cairo calendar days including daylight saving for reporting', async () => {
    const row: any = await service.create(request(), actor);
    await mongo.connection.collection('returnrequests').updateOne({ _id: row._id }, { $set: { createdAt: new Date('2026-10-23T21:30:00Z') } });
    expect((await service.report('2026-10-24', '2026-10-24')).rows).toHaveLength(1);
    expect((await service.report('2026-10-23', '2026-10-23')).rows).toHaveLength(0);
  });
  it('splits a mixed receipt into sound and damaged stock without losing piece history', async () => {
    await Tx.updateOne({ _id: saleId }, { $set: { total: 1000, 'items.0.qty': 2, 'items.0.total': 1000 } });
    const second = await Unit.create({ productId, status: 'delivered', warehouseCode: 'MAIN', assignment: { transactionId: saleId, lineId: 'line1' },
      origin: { kind: 'legacy-unknown', reconciliationRef: 'mixed-fixture' }, registeredByUserId: actor.userId, registeredBy: 'Test operator' });
    const secondId = String(second._id), body = request(); body.items = [{ lineIndex: 0, qty: 2, ...ISSUE, unitIds: [unitId, secondId] }];
    const row: any = await service.create(body, actor); await service.approve(String(row._id), op(), actor);
    await service.receive(String(row._id), op({ physicalPossessionConfirmed: true, items: [{ lineIndex: 0, condition: 'mixed', damagedQty: 1 }], identities: [
      { unitId, condition: 'سليم', labelState: 'intact', labelAttached: true }, { unitId: secondId, condition: 'تالف', labelState: 'intact', labelAttached: true },
    ] }), actor);
    expect((await transactions.getInventory())[0].current).toBe(9);
    expect(await Unit.findById(unitId).lean()).toMatchObject({ status: 'available' });
    expect(await Unit.findById(secondId).lean()).toMatchObject({ status: 'damaged' });
    expect(await Cases.findById(row._id).lean()).toMatchObject({ damagedValue: 500 });
    expect(await mongo.connection.collection('inventorymovements').findOne()).toMatchObject({ qtyDelta: 1 });
  });
  it('projects actual exchange shipping to linked invoices without financial or warehouse side effects', async () => {
    await Tx.updateOne({ _id: saleId }, { $set: { bostaStatus: 'DELIVERED', bostaTrackingNumber: 'original-tracking' } });
    const row: any = await service.create(request('exchange'), actor);
    const approved: any = await service.approve(String(row._id), op(), actor);
    await Cases.updateOne({ _id: row._id }, { $set: { 'workflow.shipment': { deliveryId: 'exchange-shipment', trackingNumber: '12345', status: 'created' } } });
    const bosta: any = Object.create(BostaService.prototype);
    Object.assign(bosta, { txModel: Tx, presence: { emitEvent: jest.fn() }, resolveApiKey: async () => 'test-only' });
    const event = { _id: 'exchange-shipment', state: { code: 30 }, updatedAt: '2026-10-24T12:00:00Z' };
    await bosta.applyAfterSalesUpdate(event);
    expect(await Tx.findById(approved.workflow.replacementTxId).lean()).toMatchObject({ bostaStatus: 'IN_TRANSIT', bostaTrackingNumber: '12345', pickupStatus: 'Shipped' });
    const original = await Tx.findById(saleId).lean();
    expect(original).toMatchObject({ bostaStatus: 'DELIVERED', bostaTrackingNumber: 'original-tracking' });
    expect(original.afterSales.shipments[String(row._id)]).toMatchObject({ status: 'IN_TRANSIT', kind: 'exchange' });
    await Tx.updateOne({ _id: approved.workflow.replacementTxId }, { $unset: { bostaStatus: 1, 'afterSales.shipments': 1 } });
    bosta.fetchAfterSalesShipment = jest.fn(async () => event);
    expect(await bosta.syncStatus(approved.workflow.replacementTxId)).toMatchObject({ success: true, status: 'IN_TRANSIT', trackingNumber: '12345' });
    await bosta.applyAfterSalesUpdate({ ...event, state: { code: 45 }, updatedAt: '2026-10-24T14:00:00Z' });
    await bosta.applyAfterSalesUpdate(event);
    const replacement = await Tx.findById(approved.workflow.replacementTxId).lean();
    expect(replacement).toMatchObject({ bostaStatus: 'DELIVERED', pickupStatus: 'Delivered' });
    expect(replacement.bostaOrderId).toBeFalsy();
    expect(replacement.afterSalesEvents.filter(e => e.action === 'carrier-status')).toHaveLength(2);
    expect((await Cases.findById(row._id).lean()).workflow.receivedAt).toBeUndefined();
    expect(await Unit.findById(unitId).lean()).toMatchObject({ status: 'delivered', assignment: { transactionId: saleId } });
    expect(await Vault.countDocuments()).toBe(0);
    expect((await transactions.getInventory())[0].current).toBe(8);
  });
  it('cancels an unshipped replacement and restores stock with an auditable movement, without cash', async () => {
    const row: any = await service.create(request('exchange'), actor);
    const approved: any = await service.approve(String(row._id), op(), actor);
    await service.cancel(String(row._id), op({ note: 'Customer withdrew before preparation' }), actor);
    expect((await transactions.getInventory())[0].current).toBe(9);
    expect(await Tx.findById(approved.workflow.replacementTxId).lean()).toMatchObject({ cancelled: true });
    const moves = await mongo.connection.collection('inventorymovements').find().toArray();
    expect(moves.map(m => m.qtyDelta)).toEqual([-1, 1]);
    expect(await Vault.countDocuments()).toBe(0);
  });
  it('uses Bosta CRP/EXCHANGE types and never treats carrier receipt as warehouse receipt or cash', async () => {
    await Tx.updateOne({ _id: saleId }, { $set: { shippingAddress: 'Test address', shippingBostaCity: 'Cairo', phone: '01000000000', bostaOrderId: 'original-delivery' } });
    const row: any = await service.create(request(), actor);
    await service.approve(String(row._id), op(), actor);
    const bosta: any = Object.create(BostaService.prototype);
    Object.assign(bosta, { txModel: Tx, settingsService: { getBostaApiKey: async () => 'test-only' }, presence: { emitEvent: jest.fn() },
      fetchDelivery: jest.fn(async () => ({ data: { dropOffAddress: { district: { _id: 'customer-district' }, city: { _id: 'cairo-id' }, floor: '2' }, pickupAddress: { district: { _id: 'business-district' } } } })),
      request: jest.fn(async () => ({ data: { _id: 'return-shipment', trackingNumber: '12345' } })) });
    await bosta.createAfterSalesShipment(row);
    expect(bosta.request.mock.calls[0][2]).toMatchObject({ type: 25, cod: 0, pickupAddress: { firstLine: 'Test address', districtId: 'customer-district', floor: '2' }, returnSpecs: { packageDetails: { itemsCount: 1 } } });
    await Cases.updateOne({ _id: row._id }, { $set: { 'workflow.shipment': { deliveryId: 'return-shipment', trackingNumber: '12345', status: 'created' } } });
    expect(await bosta.processWebhook({ _id: 'return-shipment', state: { code: 46 }, updatedAt: '2026-10-24T12:00:00Z' })).toMatchObject({ success: true, code: 'AFTER_SALES' });
    await bosta.processWebhook({ _id: 'return-shipment', state: { code: 23 }, updatedAt: '2026-10-24T10:00:00Z' });
    const synced: any = await Cases.findById(row._id).lean();
    expect(synced.workflow.shipment.carrierCode).toBe(46);
    await bosta.processWebhook({ _id: 'return-shipment', state: { code: 46 }, updatedAt: '2026-10-24T12:00:00Z' });
    expect((await Tx.findById(saleId).lean()).afterSalesEvents.filter(e => e.action === 'carrier-status')).toHaveLength(1);
    expect(synced.workflow.receivedAt).toBeUndefined();
    expect(await Unit.findById(unitId).lean()).toMatchObject({ status: 'delivered', assignment: { transactionId: saleId } });
    expect(await Vault.countDocuments()).toBe(0);
    expect(await Tx.countDocuments({ type: 'مرتجع' })).toBe(0);
    await bosta.createAfterSalesShipment({ ...row, requestKind: 'exchange', workflow: { ...row.workflow, replacementTxId: saleId, quote: { ...row.workflow.quote, replacement: 600, collectDue: 150 } } });
    expect(bosta.request.mock.calls[1][2]).toMatchObject({ type: 30, cod: 150, dropOffAddress: { firstLine: 'Test address', districtId: 'customer-district' } });
    bosta.request.mockClear();
    bosta.fetchDelivery.mockResolvedValue({ data: { dropOffAddress: { city: { _id: 'cairo-id' }, district: { name: 'Nasr City' } } } });
    await bosta.createAfterSalesShipment(row);
    expect(bosta.request.mock.calls[0][2].pickupAddress).toMatchObject({ districtName: 'Nasr City', cityId: 'cairo-id' });
    bosta.request.mockClear();
    bosta.fetchDelivery.mockResolvedValue({ data: { dropOffAddress: { city: { _id: 'cairo-id' } } } });
    await bosta.createAfterSalesShipment({ ...row, workflow: { ...row.workflow, customerDistrictName: 'Customer confirmed district' } });
    expect(bosta.request.mock.calls[0][2].pickupAddress).toMatchObject({ districtName: 'Customer confirmed district', cityId: 'cairo-id' });
    bosta.request.mockClear();
    bosta.fetchDelivery.mockResolvedValue({ data: { dropOffAddress: {} } });
    await expect(bosta.createAfterSalesShipment(row)).rejects.toMatchObject({ beforeSend: true });
    expect(bosta.request).not.toHaveBeenCalled();
    bosta.fetchDelivery.mockRejectedValue(new Error('Read timed out'));
    await expect(bosta.createAfterSalesShipment(row)).rejects.toMatchObject({ beforeSend: true });
    expect(bosta.request).not.toHaveBeenCalled();
    bosta.fetchDelivery.mockClear();
    bosta.afterSalesCities = jest.fn(async()=>[{id:'manual-city',name:'Cairo',nameAr:'القاهرة'}]);
    bosta.afterSalesDistricts = jest.fn(async()=>[{id:'manual-district',pickupAvailability:true,dropOffAvailability:true}]);
    const manual = { ...row, workflow: { ...row.workflow, customerAddress: { cityId:'manual-city',districtId:'manual-district',firstLine:'Customer confirmed return address' } } };
    await bosta.createAfterSalesShipment(manual);
    expect(bosta.fetchDelivery).not.toHaveBeenCalled();
    expect(bosta.request.mock.calls[0][2].pickupAddress).toMatchObject({city:'Cairo',districtId:'manual-district',firstLine:'Customer confirmed return address'});
    await Tx.updateOne({ _id: saleId }, { $set: { phone: '', shippingAddress: '' } });
    bosta.request.mockClear();
    await bosta.createAfterSalesShipment({ ...manual, phone: '', workflow: { ...manual.workflow, customerAddress: { ...manual.workflow.customerAddress, phone: '٠١٠٠٠٠٠٠٠٠٠', customerName: 'Confirmed Customer' } } });
    expect(bosta.request.mock.calls[0][2].receiver).toMatchObject({ phone: '01000000000', firstName: 'Confirmed', lastName: 'Customer' });
    bosta.request.mockClear();
    await expect(bosta.createAfterSalesShipment({ ...manual, phone: '' })).rejects.toMatchObject({ beforeSend: true, message: expect.stringContaining('هاتف') });
    expect(bosta.request).not.toHaveBeenCalled();
    await Tx.updateOne({ _id: saleId }, { $set: { phone: '01000000000' } });
    bosta.request.mockClear();
    bosta.afterSalesDistricts.mockResolvedValue([{id:'other-district'}]);
    await expect(bosta.createAfterSalesShipment(manual)).rejects.toMatchObject({beforeSend:true});
    expect(bosta.request).not.toHaveBeenCalled();
  });
  describe('a new sale shipped inside the exchange waybill', () => {
    let saleB: string, colourId: string;
    const prepareParcel = async (row: any) => {
      const replacement: any = await Tx.findById(row.workflow.replacementTxId).lean();
      await Unit.create({ productId: colourId, status: 'prepared', warehouseCode: 'MAIN', assignment: { transactionId: String(replacement._id), lineId: replacement.items[0].lineId },
        origin: { kind: 'legacy-unknown', reconciliationRef: 'replacement-fixture' }, registeredByUserId: actor.userId, registeredBy: 'Test operator' });
      await Tx.updateOne({ _id: replacement._id }, { $set: { prepChecked: true } });
      const bUnit = await Unit.create({ productId, status: 'prepared', warehouseCode: 'MAIN', assignment: { transactionId: saleB, lineId: 'b1' },
        origin: { kind: 'legacy-unknown', reconciliationRef: 'bundled-fixture' }, registeredByUserId: actor.userId, registeredBy: 'Test operator' });
      return String(bUnit._id);
    };
    beforeEach(async () => {
      colourId = String(oid());
      await mongo.connection.collection('products').insertOne({ _id: new Types.ObjectId(colourId), code: 'ITEM-RED', name: 'Product in red', sellPrice: 600, buyPrice: 200, openingBalance: 10 });
      // B: a new order of the same customer, with its own discount (100), shipping (50) and an approved deposit (300).
      saleB = String(oid());
      await Tx.create({ _id: saleB, ref: '1002', date: '2026-11-15', client: 'Test customer', employee: 'Test operator', type: 'مبيعات',
        itemsTotal: 1000, discount: 100, shipCost: 50, total: 950, deposit: 300, remaining: 650, payStatus: 'معلق', pickupStatus: 'Pending', warehouseCode: 'MAIN',
        items: [{ lineId: 'b1', code: 'ITEM', name: 'Product', qty: 1, price: 1000, total: 1000 }] });
    });
    const exchange = async () => {
      const row: any = await service.create({ ...request('exchange'), exchangeItems: [{ productId: colourId, qty: 1 }] }, actor);
      expect(row.workflow.quote).toMatchObject({ credit: 500, replacement: 600, customerFee: 50, collectDue: 150 });
      return service.approve(String(row._id), op(), actor);
    };
    it('ships B with the replacement: one waybill, COD = difference + B remaining, one settlement closes both', async () => {
      const row: any = await exchange(), id = String(row._id);
      const candidates: any = await service.bundleCandidates(id);
      expect(candidates.candidates).toEqual([expect.objectContaining({ transactionId: saleB, remaining: 650, deposit: 300, discount: 100, block: '' })]);
      const bundled: any = await service.bundle(id, op({ transactionId: saleB }), actor);
      expect(bundled.workflow.bundledSales).toEqual([expect.objectContaining({ transactionId: saleB, ref: '1002' })]);
      expect((await service.get(id) as any).bundleCod).toBe(800);
      expect(await Tx.findById(saleB).lean()).toMatchObject({ afterSalesBundle: { caseId: id, caseRef: row.workflow.ref } });
      await expect(service.bundle(id, op({ transactionId: saleB }), actor)).rejects.toThrow('بالفعل');
      // B stays an ordinary sale, but it cannot be collected or cancelled on its own while bundled.
      await expect(transactions.collect(saleB, { collectMethod: 'كاش' }, 'operator', 'admin')).rejects.toThrow('شحنة الاستبدال');
      await expect(transactions.cancel(saleB, { cancelReason: 'test', cancelledBy: 'operator' } as any)).rejects.toThrow('مضموم');

      // Shipping waits for B to be prepared and for its deposit to be final.
      const bUnit = await prepareParcel(row);
      await expect(service.ship(id, op(), actor)).rejects.toThrow('أكمل تجهيز الطلب المضموم');
      await Tx.updateOne({ _id: saleB }, { $set: { prepChecked: true, depositRequests: [{ id: 'r1', amount: 100, status: 'معلق' }] } });
      await expect(service.ship(id, op(), actor)).rejects.toThrow('بانتظار الموافقة');
      await Tx.updateOne({ _id: saleB }, { $set: { depositRequests: [] } });
      expect(carrier.createAfterSalesShipment).not.toHaveBeenCalled();

      await service.ship(id, op(), actor);
      const sent = (carrier.createAfterSalesShipment.mock.calls[0] as any[])[0];
      expect(sent.workflow.shipment).toMatchObject({ cod: 800, bundled: [{ transactionId: saleB, ref: '1002', cod: 650, shipCharged: 50 }] });
      const shippedB: any = await Tx.findById(saleB).lean();
      expect(shippedB).toMatchObject({ bostaTrackingNumber: '123456', afterSalesBundle: { shipmentPending: true, shipment: { trackingNumber: '123456' } } });
      expect(shippedB.bostaOrderId || '').toBe('');
      await expect(service.unbundle(id, op({ transactionId: saleB }), actor)).rejects.toThrow('أُنشئت شحنة');

      await service.receive(id, receive(), actor);
      await service.delivery(id, op({ confirmed: true, note: 'Courier handed the parcel over' }), actor);
      expect(await Tx.findById(saleB).lean()).toMatchObject({ pickupStatus: 'Delivered', remaining: 650 });
      expect(await Unit.findById(bUnit).lean()).toMatchObject({ status: 'delivered' });
      await expect(service.settle(id, settle('carrier', { actualCost: 70 }), actor)).rejects.toThrow('يشمل');

      const closed: any = await service.settle(id, settle('carrier', { actualCost: 70, includesCollection: true }), actor);
      expect(closed.workflow.stage).toBe('closed');
      // 150 difference + 650 for B - 70 carrier fee, in one vault entry.
      const entries = await Vault.find().lean();
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ amount: 730, afterSales: { grossCollection: 800, carrierCost: 70, bundledSales: [{ ref: '1002', cod: 650 }] } });
      expect(await Tx.findById(saleB).lean()).toMatchObject({ deposit: 950, remaining: 0, payStatus: 'مكتمل', discount: 100,
        afterSalesBundle: { collection: { amount: 650, viaCarrier: true, caseRef: row.workflow.ref } } });
      // The customer paid 50 (exchange fee) + 50 (B shipping); Bosta charged 70 once: 30 saved, booked once.
      const replacement: any = await Tx.findById(row.workflow.replacementTxId).lean();
      expect(replacement).toMatchObject({ deposit: 650, remaining: 0, shipSaving: 30 });
      expect(replacement.shipLoss || 0).toBe(0);
      expect((await Tx.findById(saleB).lean() as any).shipSaving || 0).toBe(0);
    });
    it("refuses another customer's order, a sale already sent to Bosta and the original invoice", async () => {
      const row: any = await exchange(), id = String(row._id);
      await Tx.updateOne({ _id: saleB }, { $set: { client: 'Someone else' } });
      await expect(service.bundle(id, op({ transactionId: saleB }), actor)).rejects.toThrow('عميل آخر');
      await Tx.updateOne({ _id: saleB }, { $set: { client: 'Test customer', bostaOrderId: 'bosta-1' } });
      await expect(service.bundle(id, op({ transactionId: saleB }), actor)).rejects.toThrow('بوسطة');
      await expect(service.bundle(id, op({ transactionId: saleId }), actor)).rejects.toThrow();
    });
    it('detaches B on unbundle and when the exchange is cancelled', async () => {
      const row: any = await exchange(), id = String(row._id);
      await service.bundle(id, op({ transactionId: saleB }), actor);
      const detached: any = await service.unbundle(id, op({ transactionId: saleB }), actor);
      expect(detached.workflow.bundledSales).toEqual([]);
      expect((await Tx.findById(saleB).lean() as any).afterSalesBundle).toBeUndefined();
      await service.bundle(id, op({ transactionId: saleB }), actor);
      await service.cancel(id, op({ note: 'Customer withdrew the exchange' }), actor);
      expect((await Tx.findById(saleB).lean() as any).afterSalesBundle).toBeUndefined();
    });
  });
  describe('a deposit paid on the exchange difference', () => {
    let colourId: string;
    beforeEach(async () => {
      colourId = String(oid());
      await mongo.connection.collection('products').insertOne({ _id: new Types.ObjectId(colourId), code: 'ITEM-BLUE', name: 'Product in blue', sellPrice: 600, buyPrice: 200, openingBalance: 10 });
    });
    const exchange = async () => {
      const row: any = await service.create({ ...request('exchange'), exchangeItems: [{ productId: colourId, qty: 1 }] }, actor);
      expect(row.workflow.quote.collectDue).toBe(150);
      return service.approve(String(row._id), op(), actor);
    };
    // What DepositReceiptsService.approveSaleDeposit writes on the replacement once a manager approves.
    const approvedDeposit = async (txId: string, amount: number) => {
      const tx: any = await Tx.findById(txId).lean();
      await vault.addSystemEntry(amount, 'كاش', 'عربون إضافي', '2026-11-15', 'ديبوزت مبيعات', tx.ref);
      await Tx.updateOne({ _id: txId }, { $inc: { deposit: amount }, $set: { remaining: Math.max(0, tx.remaining - amount) },
        $push: { deposits: { id: 'r' + amount, amount, method: 'كاش', source: 'deposit-receipt', date: new Date().toISOString(), by: 'Test operator' } } });
    };
    const prepare = async (row: any) => {
      const replacement: any = await Tx.findById(row.workflow.replacementTxId).lean();
      await Unit.create({ productId: colourId, status: 'prepared', warehouseCode: 'MAIN', assignment: { transactionId: String(replacement._id), lineId: replacement.items[0].lineId },
        origin: { kind: 'legacy-unknown', reconciliationRef: 'replacement-fixture' }, registeredByUserId: actor.userId, registeredBy: 'Test operator' });
      await Tx.updateOne({ _id: replacement._id }, { $set: { prepChecked: true } });
    };
    it('lowers the waybill COD by the deposit and settles only the rest', async () => {
      const row: any = await exchange(), id = String(row._id), replacementId = row.workflow.replacementTxId;
      expect(await Tx.findById(replacementId).lean()).toMatchObject({ deposit: 500, remaining: 150 });
      await approvedDeposit(replacementId, 100);
      expect((await service.get(id) as any).advance).toMatchObject({ due: 150, paid: 100, left: 50, pending: 0 });
      await prepare(row);
      await Tx.updateOne({ _id: replacementId }, { $set: { depositRequests: [{ id: 'w1', amount: 50, status: 'معلق' }] } });
      await expect(service.ship(id, op(), actor)).rejects.toThrow('بانتظار الموافقة');
      await Tx.updateOne({ _id: replacementId }, { $set: { depositRequests: [] } });
      await service.ship(id, op(), actor);
      expect((carrier.createAfterSalesShipment.mock.calls[0] as any[])[0].workflow.shipment).toMatchObject({ exchangeCod: 50, cod: 50 });
      await service.receive(id, receive(), actor);
      await service.delivery(id, op({ confirmed: true, note: 'Handed over' }), actor);
      const closed: any = await service.settle(id, settle('carrier', { actualCost: 70, includesCollection: true }), actor);
      expect(closed.workflow.stage).toBe('closed');
      expect(closed.workflow.collection).toMatchObject({ amount: 50, advance: 100 });
      const entries = (await Vault.find().lean()).map((e: any) => e.amount).sort((a: number, b: number) => a - b);
      expect(entries).toEqual([-20, 100]);
      expect(await Tx.findById(replacementId).lean()).toMatchObject({ deposit: 650, remaining: 0, payStatus: 'مكتمل' });
    });
    it('corrects a fee typed by mistake after shipping: the overpayment is refunded once, the case closes after it (#3095)', async () => {
      const row: any = await exchange(), id = String(row._id), replacementId = row.workflow.replacementTxId;
      await approvedDeposit(replacementId, 100);
      await prepare(row);
      await service.ship(id, op(), actor);                       // COD frozen at 150 − 100 = 50
      await expect(service.correctFee(id, op({ customerFee: 0, confirmed: true }), actor)).rejects.toThrow('سبب');
      const fixed: any = await service.correctFee(id, op({ customerFee: 0, note: 'The amount due was typed as the fee', confirmed: true }), actor);
      expect(fixed.workflow.quote).toMatchObject({ customerFee: 0, collectDue: 100 });
      expect(fixed.workflow.overpayment).toEqual({ amount: 50 });   // paid 100 + Bosta collects 50 = 150, due 100
      expect(fixed.workflow.feeCorrections[0]).toMatchObject({ from: 50, to: 0, overpayment: 50 });
      expect(await Tx.findById(replacementId).lean()).toMatchObject({ total: 600, shipCost: 0, remaining: 0 });
      await service.receive(id, receive(), actor);
      await service.delivery(id, op({ confirmed: true, note: 'Handed over' }), actor);
      await expect(service.settle(id, settle('overpayment'), actor)).rejects.toThrow('تسوية بوسطة');
      const afterCarrier: any = await service.settle(id, settle('carrier', { actualCost: 70, includesCollection: true }), actor);
      expect(afterCarrier.workflow.stage).not.toBe('closed');     // the customer is still owed 50
      await expect(service.correctFee(id, op({ customerFee: 20, note: 'Another change', confirmed: true }), actor)).rejects.toThrow('سُوّيت');
      const closed: any = await service.settle(id, settle('overpayment'), actor);
      expect(closed.workflow.stage).toBe('closed');
      expect(closed.workflow.overpayment.refunded).toMatchObject({ amount: 50 });
      await expect(service.settle(id, settle('overpayment'), actor)).rejects.toThrow();
      const entries = (await Vault.find().lean()).map((e: any) => e.amount).sort((a: number, b: number) => a - b);
      expect(entries).toEqual([-50, -20, 100]);                    // refund · Bosta 50 − 70 · deposit
      expect(await Tx.findById(replacementId).lean()).toMatchObject({ total: 600, deposit: 600, remaining: 0, payStatus: 'مكتمل', shipLoss: 70 });
    });
    it('closes a difference paid in full in advance without collecting it again', async () => {
      const row: any = await exchange(), id = String(row._id), replacementId = row.workflow.replacementTxId;
      await approvedDeposit(replacementId, 150);
      await prepare(row);
      await service.ship(id, op(), actor);
      expect((carrier.createAfterSalesShipment.mock.calls[0] as any[])[0].workflow.shipment).toMatchObject({ exchangeCod: 0, cod: 0 });
      await service.receive(id, receive(), actor);
      const delivered: any = await service.delivery(id, op({ confirmed: true, note: 'Handed over' }), actor);
      expect(delivered.workflow.collection).toMatchObject({ amount: 0, prepaid: true, advance: 150 });
      const closed: any = await service.settle(id, settle('carrier', { actualCost: 70 }), actor);
      expect(closed.workflow.stage).toBe('closed');
      expect((await Vault.find().lean()).map((e: any) => e.amount).sort((a: number, b: number) => a - b)).toEqual([-70, 150]);
    });
    it('gives the deposit back from its vault when the exchange is cancelled', async () => {
      const row: any = await exchange(), id = String(row._id), replacementId = row.workflow.replacementTxId;
      await approvedDeposit(replacementId, 100);
      const cash = (await mongo.connection.collection('settings').findOne({}))!.vaultCash;
      await Tx.updateOne({ _id: replacementId }, { $set: { depositRequests: [{ id: 'w1', amount: 50, status: 'معلق' }] } });
      await expect(service.cancel(id, op({ note: 'Customer withdrew' }), actor)).rejects.toThrow('بانتظار البتّ فيه');
      await Tx.updateOne({ _id: replacementId }, { $set: { depositRequests: [] } });
      await service.cancel(id, op({ note: 'Customer withdrew' }), actor);
      const cancelled: any = await Tx.findById(replacementId).lean();
      expect(cancelled.cancelled).toBe(true);
      expect(cancelled.deposits[0]).toMatchObject({ reversed: true });
      expect(cancelled.cancellationDepositRefunds).toEqual([expect.objectContaining({ method: 'كاش', amount: 100 })]);
      expect((await mongo.connection.collection('settings').findOne({}))!.vaultCash).toBe(cash - 100);
    });
  });
  describe('discount and deposit sent WITH the exchange request (owner, Dec 6, 2026)', () => {
    let colourId: string, deposits: any, otp: any, svc: AfterSalesService;
    beforeEach(async () => {
      colourId = String(oid());
      await mongo.connection.collection('products').insertOne({ _id: new Types.ObjectId(colourId), code: 'ITEM-BLUE', name: 'Product in blue', sellPrice: 600, buyPrice: 200, openingBalance: 10 });
      const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
      await mongo.connection.collection('settings').updateOne({}, { $set: { highValueDiscountLimit: 200, discountCodes: [
        { id: 'c10', code: 'SAVE10', type: 'percent', value: 10, active: true },
        { id: 'old', code: 'OLD', type: 'fixed', value: 30, active: true, endDate: '2020-01-01' },
        { id: 'off', code: 'OFF', type: 'fixed', value: 30, active: false, startDate: today }] } });
      deposits = {
        holdReceiptForCase: jest.fn(async (id: string, owner: string) => ({ id, kind: 'image', amount: 40, method: 'كاش', submittedById: owner, submittedBy: 'Malak' })),
        authoriseCaseNoImage: jest.fn(async (_orig: string, body: any) => ({ advance: { id: 'dr_ni', kind: 'noimage', amount: Number(body.amount), method: body.method, auth: 'direct' }, release: jest.fn(async () => {}) })),
        unholdCaseReceipt: jest.fn(async () => {}), releaseCaseReceipt: jest.fn(async () => {}),
        bookCaseDeposit: jest.fn(async () => ({ vaultTxNo: 'TXN-9' })),
      };
      otp = { assertOtpForTransaction: jest.fn(async (id: string) => { if (id !== 'otp-ok') throw new Error('OTP مطلوب'); return { requestedById: staff.userId, txRef: '1001', kind: 'discount', expiresAt: new Date(Date.now() + 60000).toISOString() }; }) };
      svc = new AfterSalesService(mongo.connection, Cases, transactions, new ReturnsValidationService(Cases, vault), tracking, vault, carrier, notifications, deposits, otp, { recordDiscountUsage: jest.fn(async () => {}) } as any);
      await mongo.connection.collection('users').insertOne({ _id: new Types.ObjectId(staff.userId), name: 'Malak' });
    });
    const staff = { userId: String(new Types.ObjectId()), role: 'staff', perms: ['transaction'] };
    const exchange = (extra: any = {}) => ({ ...request('exchange'), exchangeItems: [{ productId: colourId, qty: 1 }], ...extra });

    it('takes a code and an extra discount off the replacement, exactly like a sale (and books it on the replacement invoice)', async () => {
      // 600 replacement − 60 (SAVE10) − 20 extra − 500 credit + 50 fee = 70 to collect.
      const row: any = await svc.create(exchange({ discount: { codeIds: ['c10'], manualType: 'fixed', manualValue: 20 } }), actor);
      expect(row.workflow.quote).toMatchObject({ replacement: 600, discount: 80, collectDue: 70, creditApplied: 500 });
      expect(row.workflow.discount).toMatchObject({ amount: 80, manualAmount: 20, codes: [expect.objectContaining({ code: 'SAVE10', amount: 60 })] });
      const approved: any = await svc.approve(String(row._id), op(), actor);
      expect(await Tx.findById(approved.workflow.replacementTxId).lean()).toMatchObject({ itemsTotal: 600, discount: 80, total: 570, deposit: 500, remaining: 70, discountCode: 'SAVE10', manualDiscount: 20 });
    });
    it('refuses a discount the sales rules refuse: expired / inactive code, more than the replacement, staff above the limit without the manager code', async () => {
      await expect(svc.create(exchange({ discount: { codeIds: ['old'] } }), actor)).rejects.toThrow('منتهي');
      await expect(svc.create(exchange({ discount: { codeIds: ['off'] } }), actor)).rejects.toThrow('غير مفعل');
      await expect(svc.create(exchange({ discount: { manualType: 'fixed', manualValue: 700 } }), actor)).rejects.toThrow('يتجاوز قيمة البديل');
      await expect(svc.create(exchange({ discount: { manualType: 'percent', manualValue: 50 } }), staff)).rejects.toThrow('OTP');
      const ok: any = await svc.create(exchange({ discount: { manualType: 'percent', manualValue: 50, otpId: 'otp-ok' } }), staff);
      expect(ok.workflow.discount).toMatchObject({ amount: 300, otpId: 'otp-ok' });
      await svc.cancel(String(ok._id), op({ note: 'Next case' }), actor);
      // Below the limit staff need no code.
      const small: any = await svc.create(exchange({ discount: { manualType: 'fixed', manualValue: 100 } }), staff);
      expect(small.workflow.quote.discount).toBe(100);
    });
    it('holds the deposit with the request (no money) and books it when the manager approves both', async () => {
      const row: any = await svc.create(exchange({ advance: { kind: 'image', receiptId: 'dr_1' } }), staff);
      expect(deposits.holdReceiptForCase).toHaveBeenCalledWith('dr_1', staff.userId, saleId);
      expect(row.workflow.advanceRequest).toMatchObject({ id: 'dr_1', amount: 40, status: 'held' });
      expect(await Vault.countDocuments()).toBe(0);
      const approved: any = await svc.approve(String(row._id), op(), actor);
      expect(deposits.bookCaseDeposit).toHaveBeenCalledWith(approved.workflow.replacementTxId, expect.objectContaining({ id: 'dr_1' }), expect.objectContaining({ id: staff.userId }), expect.objectContaining({ isAdmin: true }));
      expect(approved.workflow.advanceRequest).toMatchObject({ status: 'approved', vaultTxNo: 'TXN-9' });
      expect((await Cases.findById(row._id).lean()).workflow.advanceRequest.status).toBe('approved');
    });
    it('a deposit larger than the difference is refused and the receipt goes back to the employee', async () => {
      deposits.holdReceiptForCase.mockResolvedValueOnce({ id: 'dr_2', kind: 'image', amount: 400, method: 'كاش' });
      await expect(svc.create(exchange({ advance: { kind: 'image', receiptId: 'dr_2' } }), staff)).rejects.toThrow('أكبر من فرق الاستبدال');
      expect(deposits.unholdCaseReceipt).toHaveBeenCalledWith('dr_2');
      await expect(svc.create({ ...request('return'), advance: { kind: 'image', receiptId: 'dr_3' } }, staff)).rejects.toThrow('لطلبات الاستبدال فقط');
    });
    it('the manager may approve the exchange and reject the deposit alone (with a reason); rejecting the request rejects it too', async () => {
      const row: any = await svc.create(exchange({ advance: { kind: 'image', receiptId: 'dr_1' } }), staff);
      await expect(svc.approve(String(row._id), op({ approveAdvance: false }), actor)).rejects.toThrow('سبب رفض العربون');
      const approved: any = await svc.approve(String(row._id), op({ approveAdvance: false, advanceNote: 'Blurry screenshot' }), actor);
      expect(approved.workflow.stage).toBe('approved');
      expect(approved.workflow.advanceRequest).toMatchObject({ status: 'rejected', rejectNote: 'Blurry screenshot' });
      expect(deposits.bookCaseDeposit).not.toHaveBeenCalled();
      expect(deposits.releaseCaseReceipt).toHaveBeenCalledWith('dr_1', 'rejected');
      await svc.cancel(String(row._id), op({ note: 'Next case' }), actor);
      const other: any = await svc.create(exchange({ advance: { kind: 'noimage', amount: 30, method: 'كاش', reason: 'Cash at the shop' } }), staff);
      expect(other.workflow.advanceRequest).toMatchObject({ kind: 'noimage', amount: 30, status: 'held' });
      const rejected: any = await svc.cancel(String(other._id), op({ note: 'Customer changed mind' }), actor);
      expect(rejected.workflow.advanceRequest.status).toBe('rejected');
    });
    it('an edit that removes the deposit frees the receipt; a failed booking leaves the approval standing', async () => {
      const row: any = await svc.create(exchange({ advance: { kind: 'image', receiptId: 'dr_1' } }), staff);
      const edited: any = await svc.edit(String(row._id), { ...exchange(), operationKey: String(oid()) }, staff);
      expect(edited.workflow.advanceRequest).toBeNull();
      expect(edited.workflow.history.at(-1).note).toContain('العربون');
      expect(deposits.releaseCaseReceipt).toHaveBeenCalledWith('dr_1', 'removed');
      const kept: any = await svc.create(exchange({ items: [{ lineIndex: 0, qty: 1, ...ISSUE }], advance: { kind: 'image', receiptId: 'dr_5' } }), staff).catch(() => null);
      expect(kept).toBeNull(); // the same piece already has an open request
      await svc.cancel(String(row._id), op({ note: 'Reset' }), actor);
      const again: any = await svc.create(exchange({ advance: { kind: 'image', receiptId: 'dr_6' } }), staff);
      deposits.bookCaseDeposit.mockRejectedValueOnce(new Error('Vault closed'));
      const approved: any = await svc.approve(String(again._id), op(), actor);
      expect(approved.workflow.stage).toBe('approved');
      expect(approved.workflow.advanceRequest).toMatchObject({ status: 'failed', error: 'Vault closed' });
    });
  });
});
