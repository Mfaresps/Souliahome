import { BostaService } from '../../src/bosta/bosta.service';
import { isBostaImageRefusal } from '../../src/shared/open-package.util';

export {};

// Photos of the piece coming back on an exchange / return (Dec 13, 2026): sent with the Bosta shipment
// through `deliveryImages`; a refused photo link never stops the shipment.
const HEX = 'a'.repeat(64);
function run(rowExtra: any = {}, request?: jest.Mock) {
  const svc: any = Object.create(BostaService.prototype);
  const tx = { _id: 'o1', bostaOrderId: 'B0', shippingBostaCity: 'Cairo', shippingAddress: 'Street 123, Nasr City', phone: '01000000000', client: 'Sara Ali' };
  svc.txModel = {
    findById: () => ({ lean: async () => tx }),
    find: () => ({ select: () => ({ lean: async () => [] }) }),
    db: { collection: () => ({ find: () => ({ toArray: async () => [{ _id: 'p1', code: 'C1', imageUrl: 'https://soulia.store/c1.jpg' }] }), findOne: async () => null }) },
  };
  svc.logger = { log: () => {}, warn: () => {}, error: () => {} };
  svc.resolveApiKey = async () => 'KEY';
  svc.fetchDelivery = async () => ({ data: { dropOffAddress: { districtId: 'D1', cityId: 'CT1' } } });
  svc.request = request || jest.fn(async () => ({ success: true, data: { _id: 'N1', trackingNumber: '777' } }));
  const row = {
    originalTransactionId: 'o1', requestKind: 'return', phone: '', client: '', notes: '',
    items: [{ code: 'C1', qty: 1, photos: [`/api/invoice-images/${HEX}.jpg`] }],
    workflow: { ref: 'RT-1', quote: { credit: 300 }, selectedLines: [{ code: 'C1', name: 'Bag', qty: 1, imageUrl: 'https://i.postimg.cc/bag.png' }] },
    ...rowExtra,
  };
  return { svc, row };
}
const sentImages = (svc: any, call = 0) => svc.request.mock.calls[call][2].deliveryImages?.[0]?.images;

describe('exchange / return shipment photos', () => {
  it("sends the customer's photos of the piece (made absolute) then the line's product photo, without opening", async () => {
    const { svc, row } = run();
    const r = await svc.createAfterSalesShipment(row, { origin: 'https://admin.soulia.store' });
    expect(r).toMatchObject({ deliveryId: 'N1', photos: 2 });
    const body = svc.request.mock.calls[0][2];
    expect(body.type).toBe(25);
    expect(body.allowToOpenPackage).toBeUndefined();
    expect(sentImages(svc)).toEqual([`https://admin.soulia.store/api/invoice-images/${HEX}.jpg`, 'https://i.postimg.cc/bag.png']);
  });

  it('never sends a localhost / plain-http link Bosta cannot open — only the public product photo', async () => {
    for (const origin of ['http://localhost:8080', 'https://localhost', 'http://admin.soulia.store', '']) {
      const { svc, row } = run();
      await svc.createAfterSalesShipment(row, { origin });
      expect(sentImages(svc)).toEqual(['https://i.postimg.cc/bag.png']);
    }
  });

  it('falls back to the catalogue photo when the line has none', async () => {
    const { svc, row } = run({ items: [{ code: 'C1', qty: 1 }], workflow: { ref: 'RT-1', quote: { credit: 300 }, selectedLines: [{ code: 'C1', name: 'Bag', qty: 1 }] } });
    await svc.createAfterSalesShipment(row, {});
    expect(sentImages(svc)).toEqual(['https://soulia.store/c1.jpg']);
  });

  it('a refused photo link → sent again once without photos; the shipment is created', async () => {
    const refused: any = Object.assign(new Error('Invalid delivery image url'), { statusCode: 400, bostaErrorCode: 2151 });
    const request = jest.fn().mockRejectedValueOnce(refused).mockResolvedValueOnce({ success: true, data: { _id: 'N2', trackingNumber: '888' } });
    const { svc, row } = run({}, request);
    const r = await svc.createAfterSalesShipment(row, { origin: 'https://admin.soulia.store' });
    expect(r).toMatchObject({ deliveryId: 'N2', photos: 0 });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1][2].deliveryImages).toBeUndefined();
  });

  it('any other refusal is not retried and is marked «nothing was sent»', async () => {
    const other: any = Object.assign(new Error('Invalid phone'), { statusCode: 400, bostaErrorCode: 1000 });
    const request = jest.fn().mockRejectedValue(other);
    const { svc, row } = run({}, request);
    await expect(svc.createAfterSalesShipment(row, {})).rejects.toMatchObject({ beforeSend: true });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('recognises Bosta photo refusals by code or wording', () => {
    expect(isBostaImageRefusal({ bostaErrorCode: 2152 })).toBe(true);
    expect(isBostaImageRefusal({ message: 'Invalid delivery image url' })).toBe(true);
    expect(isBostaImageRefusal({ message: 'Invalid phone number' })).toBe(false);
  });
});
