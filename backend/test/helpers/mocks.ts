/**
 * Common Jest mock helpers for service-level unit testing.
 */

export const createMockMongooseModel = <T = unknown>() => {
  const mock: any = {
    create: jest.fn(),
    insertMany: jest.fn().mockResolvedValue([]),
    find: jest.fn().mockReturnThis(),
    findOne: jest.fn().mockReturnThis(),
    findById: jest.fn().mockReturnThis(),
    findByIdAndUpdate: jest.fn().mockReturnThis(),
    findByIdAndDelete: jest.fn().mockReturnThis(),
    findOneAndUpdate: jest.fn().mockReturnThis(),
    findOneAndDelete: jest.fn().mockReturnThis(),
    updateOne: jest.fn().mockReturnThis(),
    updateMany: jest.fn().mockReturnThis(),
    deleteOne: jest.fn().mockReturnThis(),
    deleteMany: jest.fn().mockReturnThis(),
    countDocuments: jest.fn().mockReturnThis(),
    aggregate: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    populate: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    // Defaults to [] rather than undefined: service methods that internally list documents
    // (e.g. getInventory() iterating tx.items) would otherwise throw on an unstubbed query,
    // failing tests for reasons unrelated to what they assert.
    exec: jest.fn().mockResolvedValue([]),
    save: jest.fn(),
    // Queries run inside a transaction chain .session(session) before .exec().
    session: jest.fn().mockReturnThis(),
    // model.db — what services reach through the model since writes became transactional (Nov 2026):
    // one transaction per operation, and raw collections (e.g. the warehouse every stock write checks).
    db: createMockConnection(),
  };
  return mock as jest.Mocked<any>;
};

/**
 * A stand-in for a Mongoose connection: `startSession()` runs the transaction body once, and
 * `collection(name)` answers like an empty database — except `warehouses`, which holds the main
 * warehouse (MAIN), because every stock-moving write requires an active warehouse (requireWarehouse).
 * Tests that need data in a raw collection override `collection` on their own model.
 */
export const createMockConnection = () => {
  const warehouses = [{ code: 'MAIN', name: 'المخزن الرئيسي', active: true }];
  const matchWarehouse = (filter: any = {}) => warehouses.find(w => !filter.code || w.code === filter.code) || null;
  const collection = (name: string) => ({
    findOne: jest.fn(async (filter?: any) => (name === 'warehouses' ? matchWarehouse(filter) : null)),
    findOneAndUpdate: jest.fn(async (filter?: any) => (name === 'warehouses' ? matchWarehouse(filter) : null)),
    find: jest.fn(() => ({ toArray: async () => [], sort() { return this; }, limit() { return this; }, project() { return this; } })),
    countDocuments: jest.fn(async () => 0),
    insertOne: jest.fn(async () => ({ acknowledged: true })),
    insertMany: jest.fn(async () => ({ acknowledged: true })),
    updateOne: jest.fn(async () => ({ acknowledged: true, matchedCount: 0, modifiedCount: 0 })),
    updateMany: jest.fn(async () => ({ acknowledged: true, matchedCount: 0, modifiedCount: 0 })),
    deleteOne: jest.fn(async () => ({ acknowledged: true, deletedCount: 0 })),
    deleteMany: jest.fn(async () => ({ acknowledged: true, deletedCount: 0 })),
    bulkWrite: jest.fn(async () => ({ ok: 1 })),
    createIndex: jest.fn(async () => 'index'),
    aggregate: jest.fn(() => ({ toArray: async () => [] })),
  });
  return {
    collection: jest.fn(collection),
    startSession: jest.fn(async () => ({
      withTransaction: async (work: () => Promise<unknown>) => { await work(); },
      endSession: async () => {},
      inTransaction: () => true,
      startTransaction: () => {}, commitTransaction: async () => {}, abortTransaction: async () => {},
    })),
  };
};

export const createMockProductsService = () => ({
  // Defaults to [] for the same reason as the model mock's exec() — tests that don't care about
  // products shouldn't crash inside getInventory(). Tests that do care override it.
  findAll: jest.fn().mockResolvedValue([]),
  findById: jest.fn(),
  findByCode: jest.fn(),
  create: jest.fn(),
  update: jest.fn(),
  delete: jest.fn(),
});

export const createMockVaultService = () => ({
  findAll: jest.fn(),
  create: jest.fn(),
  recordTransactionDeposit: jest.fn(),
  recordCollection: jest.fn(),
  assertSufficientBalance: jest.fn(),
  getCurrentBalance: jest.fn().mockResolvedValue(10000),
  getStatistics: jest.fn(),
  cancelByRef: jest.fn(),
  addSystemEntry: jest.fn().mockResolvedValue({ _id: 'vault-entry-1' }),
});

export const createMockSettingsService = () => ({
  getSettings: jest.fn().mockResolvedValue({
    cairoPrice: 100,
    govPrice: 150,
    vaultPass: '1234',
    // Carrier registry: TransactionsService.resolveCarrierForWrite reads the configured
    // tariff from here to decide whether a submitted shipCost is on- or off-tariff.
    shipCos: [
      { code: 'bosta', name: 'Bosta', cairo: 110, gov: 150 },
      { code: 'mylerz', name: 'Mylerz', cairo: 90, gov: 130 },
    ],
    defaultCarrierCode: 'bosta',
  }),
  getSettingsSafe: jest.fn(),
  updateSettings: jest.fn(),
  verifyVaultPassword: jest.fn(),
  adjustVaultBalance: jest.fn(),
});

export const createMockPresenceGateway = () => ({
  emitEvent: jest.fn(),
});

export const createMockMentionsService = () => ({
  create: jest.fn(),
  notifyAdmins: jest.fn(),
});

export const createMockDiscountOtpService = () => ({
  assertOtpForTransaction: jest.fn(),
  assertPurchaseOtp: jest.fn(),
  assertSupplierPayOtp: jest.fn(),
  attachToTransaction: jest.fn(),
});

export const createMockShopifyAdminService = () => ({
  syncOrder: jest.fn(),
});

export const createMockSuppliersService = () => ({
  findAll: jest.fn().mockResolvedValue([]),
  findById: jest.fn(),
  create: jest.fn(),
  update: jest.fn(),
  remove: jest.fn(),
  addLog: jest.fn(),
});

export const createMockSupplierLedgerService = () => ({
  getCurrentBalance: jest.fn().mockResolvedValue(0),
  getBalanceSummary: jest
    .fn()
    .mockResolvedValue({ balance: 0, debt: 0, credit: 0 }),
  findBySupplier: jest.fn().mockResolvedValue([]),
  findById: jest.fn(),
  postPurchaseDebt: jest.fn(),
  postPayment: jest.fn(),
  postReturnSettlement: jest.fn().mockResolvedValue({
    entries: [],
    debtOffsetAmount: 0,
    creditAmount: 0,
    refundAmount: 0,
    balanceAfter: 0,
  }),
  postCreditUsed: jest.fn(),
  postManualAdjustment: jest.fn(),
  reverseEntry: jest.fn(),
  reverseReturnSettlement: jest.fn().mockResolvedValue({
    reversedEntries: [],
    balanceAfter: 0,
    supplierId: '',
  }),
});

export const createMockInventoryMovementsService = () => ({
  record: jest.fn().mockResolvedValue(undefined),
  adjustStock: jest.fn().mockResolvedValue(undefined),
  findAll: jest.fn().mockResolvedValue([]),
  // Defaults to an empty Map, not undefined: both derived-stock loops call this on every run, so
  // an unstubbed mock would throw inside getInventory() and fail tests that never touch
  // adjustments. Tests that assert on adjustments override it.
  getManualAdjustmentQtyByProductCode: jest.fn().mockResolvedValue(new Map()),
});

// TransactionsService injects this with forwardRef (FollowUpsModule ↔ TransactionsModule cycle);
// only closeShippingIssueFollowUp is called from the service, on the shipping-issue paths.
export const createMockFollowUpsService = () => ({
  closeForOrder: jest.fn().mockResolvedValue(undefined),
  closeShippingIssueFollowUp: jest.fn().mockResolvedValue(undefined),
});
