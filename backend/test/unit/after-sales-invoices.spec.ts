/**
 * «طلب جديد» on the after-sales page (Dec 6, 2026): GET /after-sales/invoices — the sales a request can be opened
 * on. Read only. Checks the real service method, the controller's phone masking and the access guard.
 */
import { AfterSalesService } from '../../src/after-sales/after-sales.service';
import { AfterSalesController } from '../../src/after-sales/after-sales.controller';
import { AfterSalesAccessGuard } from '../../src/after-sales/after-sales-access.guard';

export {};

const sales = [
  { _id: 'a1', ref: '13401', client: 'Salma Adel', phone: '01011112222', createdAt: '2026-12-05', total: 900, type: 'مبيعات', deliveredAt: '2026-12-01T10:00:00Z', items: [{ name: 'Ribbon', qty: 2 }] },
  { _id: 'a2', ref: '3401', client: 'Omar Nabil', phone: '01200003333', createdAt: '2026-12-04', total: 650, type: 'مبيعات', pickupStatus: 'Shipped', items: [{ name: 'Basket', qty: 1 }] },
  { _id: 'a3', ref: '3403', client: 'Doaa', phone: '01000000003', createdAt: '2026-12-03', total: 500, type: 'مبيعات', bostaStatus: 'DELIVERED', items: [{ name: 'Blanket', qty: 1 }] },
];

function serviceWith(rows: any[], openCases: any[] = []) {
  const service: any = Object.create(AfterSalesService.prototype);
  const seen: any = {};
  service.connection = { collection: () => ({ find: (filter: any, options: any) => { seen.filter = filter; seen.projection = options?.projection; return {
    sort: () => ({ limit: (n: number) => { seen.limit = n; return { toArray: async () => rows.slice(0, n) }; } }) }; } }) };
  service.cases = { find: (filter: any) => { seen.caseFilter = filter; return { lean: async () => openCases }; } };
  return { service, seen };
}

describe('GET /after-sales/invoices', () => {
  it('states delivery with the rule quote uses, and names an open request', async () => {
    const { service, seen } = serviceWith(sales, [{ _id: 'c1', originalTransactionId: 'a3', requestKind: 'exchange', workflow: { ref: 'AS-1', stage: 'approved' } }]);
    const out = await service.searchInvoices('');
    expect(out.map((r: any) => r.delivered)).toEqual([true, false, true]);
    expect(out[2].openCases).toEqual([{ _id: 'c1', ref: 'AS-1', stage: 'approved', kind: 'exchange' }]);
    expect(out[0].itemCount).toBe(2);
    expect(seen.filter.type).toBe('مبيعات');
    expect(seen.filter.cancelled).toEqual({ $ne: true });
    expect(seen.caseFilter['workflow.stage']).toEqual({ $nin: ['closed', 'cancelled'] });
    // An empty search lists delivered sales only, and fewer.
    expect(JSON.stringify(seen.filter.$or)).toContain('DELIVERED');
    expect(seen.limit).toBe(15);
  });

  it('puts the order number typed exactly first, and reads Arabic digits', async () => {
    const { service, seen } = serviceWith(sales);
    const out = await service.searchInvoices('٣٤٠١');
    expect(out[0].ref).toBe('3401');
    expect(String(seen.filter.$or.find((c: any) => c.ref).ref)).toBe('/3401/');
    // Six digits or more also search the phone (last nine digits, leading 0 dropped).
    await service.searchInvoices('01011112222');
    expect(String(seen.filter.$or.find((c: any) => c.phone).phone)).toBe('/011112222/');
  });

  it('sends no money detail or full item list — only what the picker shows', async () => {
    const { service, seen } = serviceWith(sales);
    await service.searchInvoices('Salma');
    expect(Object.keys(seen.projection)).not.toContain('deposits');
    expect(Object.keys(seen.projection)).not.toContain('bostaRawResponse');
  });

  it('masks phones for a user without phone visibility, keeps them for an admin', async () => {
    const { service } = serviceWith(sales);
    const controller = new AfterSalesController(service);
    const staff = await controller.invoices('', { user: { userId: 'u', role: 'staff', perms: ['transaction'] } });
    expect(staff[0].phone).toBe('010•••••222');
    const boss = await controller.invoices('', { user: { userId: 'u', role: 'admin', perms: [] } });
    expect(boss[0].phone).toBe('01011112222');
  });

  it('the price check of a request being edited leaves that request out (owner, Dec 6, 2026)', async () => {
    const quote = jest.fn(async () => ({ quote: {}, requiresReview: false, days: 1, allowedDays: 14 }));
    const controller = new AfterSalesController({ quote } as any);
    await controller.quote({ originalTransactionId: 'a1', editCaseId: 'c1' });
    expect(quote).toHaveBeenLastCalledWith(expect.anything(), undefined, 'c1');
    await controller.quote({ originalTransactionId: 'a1' });
    expect(quote).toHaveBeenLastCalledWith(expect.anything(), undefined, undefined);
  });

  it('is open to whoever may create a request (transaction), not to a read-only holder', () => {
    const guard = new AfterSalesAccessGuard();
    const ctx = (perms: string[]) => ({ switchToHttp: () => ({ getRequest: () => ({ user: { userId: 'u', role: 'staff', perms } }) }), getHandler: () => ({ name: 'invoices' }) }) as any;
    expect(guard.canActivate(ctx(['transaction']))).toBe(true);
    expect(guard.canActivate(ctx(['movements']))).toBe(false);
    expect(guard.canActivate(ctx(['reports']))).toBe(false);
  });
});
