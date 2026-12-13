import { BostaService } from '../../src/bosta/bosta.service';
import { canAllowOpenPackage, openPackageImages, planOpenPackage } from '../../src/shared/open-package.util';
import { invoiceShipCharged } from '../../src/shared/sale-discount.util';

export {};

describe('«السماح بفتح الشحنة» — rules', () => {
  it('charges the customer the configured fee on top of what is left', () => {
    expect(planOpenPackage({ total: 900, remaining: 400 }, true, 10)).toEqual(
      { allowed: true, fee: 10, absorbed: false, baseRemaining: 400, cod: 410, total: 910 });
  });
  it('a fully paid order is still opened, and we bear the fee (nothing added to the invoice)', () => {
    expect(planOpenPackage({ total: 900, remaining: 0 }, true, 10)).toMatchObject({ fee: 0, absorbed: true, cod: 0, total: 900 });
  });
  it('a resend never charges twice, and a resend without opening gives the fee back', () => {
    const charged = { total: 910, remaining: 410, openPackageFee: 10 };
    expect(planOpenPackage(charged, true, 10)).toMatchObject({ fee: 10, cod: 410, total: 910 });
    expect(planOpenPackage(charged, false, 10)).toMatchObject({ fee: 0, cod: 400, total: 900, allowed: false });
  });
  it('not allowed and never charged = nothing changes', () => {
    expect(planOpenPackage({ total: 900, remaining: 400 }, false, 10)).toMatchObject({ fee: 0, absorbed: false, cod: 400, total: 900 });
  });
  it('admins always; others only with the role key', () => {
    expect(canAllowOpenPackage({ role: 'admin', perms: [] })).toBe(true);
    expect(canAllowOpenPackage({ role: 'staff', perms: ['pickup-orders', 'pickup-orders-bosta'] })).toBe(false);
    expect(canAllowOpenPackage({ role: 'staff', perms: ['pickup-orders-bosta-open'] })).toBe(true);
    expect(canAllowOpenPackage(undefined)).toBe(false);
  });
  it('photos: the line snapshot first, else the product photo; http(s) only, unique, at most 10', () => {
    const items = [{ imageUrl: 'https://a/1.jpg' }, { productId: 'p2' }, { imageUrl: '/relative.jpg', productId: 'p3' }, { imageUrl: 'https://a/1.jpg' }];
    const photo = (it: any) => ({ p2: 'https://b/2.jpg', p3: 'javascript:alert(1)' } as any)[it.productId] || '';
    expect(openPackageImages(items, photo)).toEqual(['https://a/1.jpg', 'https://b/2.jpg']);
    const many = Array.from({ length: 14 }, (_, i) => ({ imageUrl: `https://a/${i}.jpg` }));
    expect(openPackageImages(many, () => '')).toHaveLength(10);
  });
  it('the opening fee is shipping the customer paid, never product sales', () => {
    expect(invoiceShipCharged({ shipCost: 120, openPackageFee: 10 })).toBe(130);
  });
});

describe('createOrder with «السماح بفتح الشحنة»', () => {
  function run(tx: any, products: any[] = [{ _id: 'p1', code: 'C1', imageUrl: 'https://soulia.store/c1.jpg' }]) {
    const updates: any[] = [];
    const svc: any = Object.create(BostaService.prototype);
    svc.txModel = {
      findById: () => ({ lean: async () => tx, select: () => ({ lean: async () => tx }) }),
      findByIdAndUpdate: (_id: string, u: any) => { updates.push(u); return { lean: async () => tx }; },
      db: { collection: () => ({ find: () => ({ toArray: async () => products }) }) },
    };
    svc.logger = { log: () => {}, warn: () => {}, error: () => {} };
    svc.emit = jest.fn();
    svc.resolveApiKey = async () => 'KEY';
    svc.request = jest.fn(async () => ({ data: { _id: 'B2', trackingNumber: 'T2', state: { code: 10 } } }));
    svc.settingsService = { getSettings: async () => ({ openPackageEnabled: true, openPackageFee: 10 }) };
    svc.shopifyAdmin = { fulfillOrder: async () => ({ success: true }) };
    return { svc, updates };
  }
  const base = { _id: 't1', type: 'مبيعات', pickupStatus: 'Preparing', phone: '01000000000', shippingAddress: 'شارع 9',
    shippingBostaCity: 'Cairo', client: 'سارة أحمد', total: 900, remaining: 400, items: [{ name: 'Bag', code: 'C1', qty: 1 }] };
  const admin = { role: 'admin', perms: [] };
  const sent = (svc: any) => svc.request.mock.calls[0][2];

  it('sends allowToOpenPackage + the product photos, Bosta collects the fee, the invoice grows by it', async () => {
    const { svc, updates } = run({ ...base });
    const r = await svc.createOrder('t1', 'Reem', { allowOpenPackage: true, user: admin });
    expect(r).toMatchObject({ success: true, openPackage: { fee: 10, absorbed: false } });
    expect(sent(svc)).toMatchObject({ cod: 410, allowToOpenPackage: true,
      deliveryImages: [{ type: 'ALLOW_TO_OPEN_THE_PACKAGE', images: ['https://soulia.store/c1.jpg'] }] });
    const u = updates.find(x => x.bostaOrderId === 'B2');
    expect(u).toMatchObject({ openPackageFee: 10, $inc: { total: 10, remaining: 10 }, bostaOriginalCod: 410, openPackage: { allowed: true, fee: 10, absorbed: false, by: 'Reem' } });
  });

  it('a fully paid order: opened, nothing collected, nothing added to the invoice', async () => {
    const { svc, updates } = run({ ...base, remaining: 0 });
    await svc.createOrder('t1', 'Reem', { allowOpenPackage: true, user: admin });
    expect(sent(svc)).toMatchObject({ cod: 0, allowToOpenPackage: true });
    const u = updates.find(x => x.bostaOrderId === 'B2');
    expect(u.$inc).toBeUndefined();
    expect(u.openPackage).toMatchObject({ absorbed: true, fee: 0 });
  });

  it('a plain send writes no money and sends no opening', async () => {
    const { svc, updates } = run({ ...base });
    await svc.createOrder('t1', 'Reem');
    expect(sent(svc).allowToOpenPackage).toBeUndefined();
    expect(sent(svc).cod).toBe(400);
    const u = updates.find(x => x.bostaOrderId === 'B2');
    expect(u.$inc).toBeUndefined();
    expect(u.remaining).toBeUndefined();
    expect(u.openPackage).toBeNull();
  });

  it('refused without the permission, without photos, or when switched off — before anything is written or sent', async () => {
    for (const [tx, user, settings, code] of [
      [{ ...base }, { role: 'staff', perms: ['pickup-orders', 'pickup-orders-bosta'] }, null, 'OPEN_PACKAGE_FORBIDDEN'],
      [{ ...base, bostaOrderId: 'old', bostaStatus: 'DELETED', items: [{ name: 'X', qty: 1 }] }, admin, null, 'OPEN_PACKAGE_NO_IMAGES'],
      [{ ...base }, admin, { openPackageEnabled: false }, 'OPEN_PACKAGE_DISABLED'],
    ] as any[]) {
      const { svc, updates } = run(tx, tx.items[0].code ? undefined : []);
      if (settings) svc.settingsService = { getSettings: async () => settings };
      const r = await svc.createOrder('t1', 'Reem', { allowOpenPackage: true, user });
      expect(r).toMatchObject({ success: false, code });
      expect(svc.request).not.toHaveBeenCalled();
      expect(updates).toEqual([]);
    }
  });

  it('a staff member with the role key may allow it', async () => {
    const { svc } = run({ ...base });
    const r = await svc.createOrder('t1', 'Reem', { allowOpenPackage: true, user: { role: 'staff', perms: ['pickup-orders-bosta-open'] } });
    expect(r.success).toBe(true);
  });
});
