import { ShopifyService } from '../../src/shopify/shopify.service';
import { ShopifyController } from '../../src/shopify/shopify.controller';

describe('Shopify preparation actor', () => {
  it.each([
    { userId: 'picker-id', name: 'Fares', username: 'fares-login' },
    { userId: 'picker-id', username: 'fares-login' },
  ])('takes the actor from the authenticated account: %j', async user => {
    const service = { approveOrder: jest.fn().mockResolvedValue({ success: true }) };
    const controller = new ShopifyController(service as any, undefined as any, undefined as any);
    await controller.approve('order-id', 'bosta', { user, body: { actorName: 'Gannh' } });
    expect(service.approveOrder).toHaveBeenCalledWith('order-id', user.name || user.username, 'bosta', user.userId);
  });

  it('attributes movements to the picker and leaves preparation notifications to the group commit', async () => {
    const service: any = Object.create(ShopifyService.prototype);
    const order = {
      _id: 'order-id', status: 'pending', assignedToName: 'Gannh', ref: '2924',
      shopifyId: 'shopify-id', total: 100, itemsTotal: 100, depositReceipts: [],
      items: [{ code: '40', name: 'Infinity runner', qty: 1 }],
      toObject() { return this; },
    };
    service.shopifyOrderModel = {
      findById: jest.fn().mockResolvedValue(order),
      findOneAndUpdate: jest.fn(() => ({ exec: jest.fn().mockResolvedValue(order) })),
      // The approval is undone with updateOne when the sale cannot be written (approveOrder rollback).
      updateOne: jest.fn(() => ({ exec: jest.fn().mockResolvedValue({}) })),
    };
    service.txModel = { create: jest.fn(async data => ({ ...data, _id: 'tx-id' })) };
    service.settingsService = { getSettings: jest.fn().mockResolvedValue({}) };
    service.transactionsService = {
      getInventory: jest.fn().mockResolvedValue([{ _id: 'product-id', code: '40', current: 2 }]),
      assertWarehouseSale: jest.fn(),
      settleOfferRemovalsOrThrow: jest.fn((items: any[]) => ({ items, added: [] })),
      // Nov 14, 2026: the server records which smart bundle a sale used (none here).
      smartBundlesFor: jest.fn(async () => []),
    };
    service.inventoryMovementsService = { record: jest.fn() };
    service.depositReceipts = { discardDrafts: jest.fn() };
    service.notifications = { enqueue: jest.fn() };
    service.emit = jest.fn();
    service.logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };

    await service.approveOrder('order-id', 'Fares', undefined, 'picker-id');

    expect(service.txModel.create).toHaveBeenCalledWith(expect.objectContaining({
      employee: 'Gannh', assignedToName: 'Gannh', confirmedByName: 'Fares',
    }));
    expect(service.inventoryMovementsService.record).toHaveBeenCalledWith([
      expect.objectContaining({ by: 'Fares', sourceTransactionRef: '2924' }),
    ]);
    expect(service.notifications.enqueue).not.toHaveBeenCalled();
    expect(service.emit).toHaveBeenCalledWith('tx:created', expect.objectContaining({ by: 'Fares' }));
  });
});
