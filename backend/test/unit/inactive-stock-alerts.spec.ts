import { readFileSync } from 'fs';
import { resolve } from 'path';
import { runInNewContext } from 'vm';
import { TransactionsService } from '../../src/transactions/transactions.service';

// Line endings depend on the checkout (core.autocrlf) — the helper slices below look for '\n}\n'.
const html = readFileSync(resolve(__dirname, '../../../frontend/public/index.html'), 'utf8').replace(/\r\n/g, '\n');
const rows = () => [
  { code: 'inactive-low', name: 'Inactive low', current: 1, minStock: 5, status: 'low', isActive: false },
  { code: 'inactive-zero', name: 'Inactive zero', current: 0, minStock: 5, status: 'zero', isActive: false },
  { code: 'active-low', name: 'Active low', current: 1, minStock: 5, status: 'low', isActive: true },
  { code: 'active-zero', name: 'Active zero', current: 0, minStock: 5, status: 'zero', isActive: true },
  { code: 'legacy-low', name: 'Legacy low', current: 1, minStock: 5, status: 'low' },
  { code: 'active-ok', name: 'Available', current: 20, minStock: 5, status: 'ok', isActive: true },
];

it('excludes inactive low and empty products from notifications and restores alerts on reactivation', () => {
  const source = html.slice(html.indexOf('function buildStockNotifs()'), html.indexOf('function buildNotifications()'));
  const c: any = { currentUser: { role: 'admin' }, inventoryCache: rows(), ICON: () => '', t: (s: string) => s, notifDismissed: [] };
  runInNewContext(source, c);
  expect(c.buildStockNotifs().map((n: any) => n.id)).toEqual(['stock-low-active-low', 'stock-out-active-zero', 'stock-low-legacy-low']);
  c.inventoryCache[0].isActive = true;
  expect(c.buildStockNotifs().map((n: any) => n.id)).toContain('stock-low-inactive-low');
  c.inventoryCache[0].isActive = false;
  expect(c.buildStockNotifs().map((n: any) => n.id)).not.toContain('stock-low-inactive-low');
});

it('uses active products for dashboard alert counts and lists while retaining all inventory records', async () => {
  const inventory = rows();
  const service: any = Object.create(TransactionsService.prototype);
  const chain: any = { exec: jest.fn(async () => []) };
  chain.sort = chain.limit = () => chain;
  service.getInventory = jest.fn(async () => inventory);
  service.transactionModel = { find: () => chain };
  service.returnRequestModel = { find: () => chain };
  service.productsService = { findAll: async () => [] };
  service.getSettledSupplierReturnsTotal = async () => 0;
  service.getTotalSupplierDebt = async () => 0;
  const result = await service.getDashboard();
  expect(result.totalProducts).toBe(6);
  expect(result.lowStockCount).toBe(3);
  expect(result.lowStockItems.map((r: any) => r.code)).toEqual(['active-low', 'active-zero', 'legacy-low']);
  inventory[0].isActive = true;
  expect((await service.getDashboard()).lowStockCount).toBe(4);
});

it('excludes inactive products from inventory shortage counts and filters, and keeps their stock visible in All', () => {
  const source = html.slice(html.indexOf('function renderInventory()'), html.indexOf('function openInventoryDetail('));
  const elements = new Map<string, any>();
  const element = (selector: string) => {
    if (!elements.has(selector)) elements.set(selector, { innerHTML: '', textContent: '', value: '', style: {}, classList: { toggle() {}, remove() {} }, setAttribute() {}, closest: () => null, querySelectorAll: () => [] });
    return elements.get(selector);
  };
  const c: any = {
    inventoryCache: rows(), window: {}, settings: {}, isAdmin: () => true, _canSeeCost: () => true, currentLang: 'ar',
    qs: element, qsa: () => [], fmtN: String, fmtJ: String, t: (s: string) => s, ICON: () => '', esc: String, escHtml: String,
    normalizeUiSearch: (s: string) => s, fxState: { inv: {} }, invFilter: 'all', invPage: 1,
    _fxInRange: () => true, _fxMatchSupplier: () => true, _fxMatchSpecs: () => true, _fxApplySort: (_: string, data: any) => data,
    _fxBuildChips: () => {}, renderEmptyState: () => '', productThumbHtml: () => '', renderPagination: () => {},
  };
  // The table values stock at the moving average (shipped helpers, not copies).
  const helper = (name: string) => html.slice(html.indexOf(`function ${name}(`), html.indexOf('\n}\n', html.indexOf(`function ${name}(`)) + 3);
  // Since Nov 15, 2026 the tabs and their counts come from the shipped inventory-overview.js (window.InvOverview):
  // «يحتاج طلب شراء» (reorder) replaced the old low/out tabs, and «متوقف» (inactive) lists discontinued products.
  c.document = { getElementById: () => null, querySelector: () => null, addEventListener: () => {} };
  c.addEventListener = () => {};
  const overview = readFileSync(resolve(__dirname, '../../../frontend/public/inventory-overview.js'), 'utf8');
  runInNewContext(overview + '\n' + helper('_unitCostOf') + helper('_avgCostSubHtml') + source, c);
  const tbody = () => element('#inv-tbody').innerHTML as string;
  c.renderInventory();
  expect(element('#inv-count-all').textContent).toBe('6');
  // Shortage = active products only: active-low, active-zero and legacy-low (no isActive flag = active).
  expect(element('#inv-count-reorder').textContent).toBe('3');
  expect(element('#inv-count-inactive').textContent).toBe('2');
  expect(tbody()).toContain('inactive-low');
  expect(tbody()).toContain('is-inactive-row');
  for (const filter of ['reorder', 'low']) { // 'low' is the dashboard link's old key, mapped to reorder
    c.invFilter = filter; c.renderInventory();
    expect(tbody()).not.toContain('inactive-low');
    expect(tbody()).not.toContain('inactive-zero');
    expect(tbody()).toContain('active-low');
    expect(tbody()).toContain('active-zero');
  }
  c.invFilter = 'inactive'; c.renderInventory();
  expect(tbody()).toContain('inactive-low');
  expect(tbody()).toContain('inactive-zero');
  expect(tbody()).not.toContain('"active-ok"');
});
