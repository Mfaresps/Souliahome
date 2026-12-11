import { EventEmitter } from 'events';
import { ShopifyAdminService } from '../../src/shopify/shopify-admin.service';
const https = require('https');

describe('Payment Center scoped Shopify reads', () => {
  afterEach(() => jest.restoreAllMocks());
  function subject(timeout = false) {
    const request = jest.spyOn(https, 'request').mockImplementation((options: any, callback: any) => {
      const req: any = new EventEmitter();
      req.setTimeout = jest.fn((_ms: number, onTimeout: () => void) => { if (timeout) setImmediate(onTimeout); });
      req.destroy = (error: Error) => req.emit('error', error);
      req.end = () => {
        if (timeout) return;
        const response: any = new EventEmitter(); response.statusCode = 200; callback(response);
        response.emit('data', JSON.stringify({ order: { id: '111', customer: { id: '77' }, cancelled_at: null } })); response.emit('end');
      };
      return req;
    });
    const admin = new ShopifyAdminService({ getShopifyConfig: async () => ({ storeName: 'test-store', accessToken: 'local-only-test-token' }) } as any);
    return { request, admin };
  }
  it('uses the existing credentials with a bounded, supported-version GET and minimal fields', async () => {
    const { admin, request } = subject();
    expect(await admin.getPaymentCenterOrder('111')).toMatchObject({ success: true, order: { id: '111' } });
    expect(request.mock.calls[0][0]).toMatchObject({ hostname: 'test-store.myshopify.com', method: 'GET',
      path: '/admin/api/2026-10/orders/111.json?fields=id,customer,cancelled_at' });
    expect((request.mock.results[0].value as any).setTimeout).toHaveBeenCalledWith(4000, expect.any(Function));
  });
  it('fails closed on request timeout', async () => {
    const { admin } = subject(true); expect(await admin.getPaymentCenterOrder('111')).toEqual({ success: false });
  });
  it('rejects path injection before requesting Shopify', async () => {
    const { admin, request } = subject(); expect(await admin.getPaymentCenterOrder('111/../../222')).toEqual({ success: false });
    expect(request).not.toHaveBeenCalled();
  });
  it('leaves existing Shopify reads on their original API path', async () => {
    const { admin, request } = subject(); await admin.getOrder('111');
    expect((request.mock.calls[0][0] as any).path).toBe('/admin/api/2024-01/orders/111.json');
  });
});
