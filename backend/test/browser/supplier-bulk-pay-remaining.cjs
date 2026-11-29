/* Bulk supplier payment confirm: «المتبقي للمورد بعد السداد» must follow the supplier's ledger
   balance (the figure on the supplier card and the ceiling), not the sum of open invoices.
   Talla Home case (Nov 29, 2026): ledger 55,329 − 25,000 = 30,329, invoices sum 67,009.
   Shipped index.html, API mocked; showConfirm is stubbed to capture the rows it would show. */
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const root = path.resolve(__dirname, '../../..'), PUB = path.join(root, 'frontend/public');
let checks = 0;
const ok = (v, m) => { assert.ok(v, m); checks++; };

const pending = [
  { _id: 'i17', ref: '900017', total: 14799, remaining: 14799 },
  { _id: 'i18', ref: '900018', total: 10201, remaining: 10201 },
  { _id: 'i19', ref: '900019', total: 42009, remaining: 42009 },
];

(async () => {
  const browser = await puppeteer.launch({ headless: true, pipe: true });
  try {
    const page = await browser.newPage(), errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.setViewport({ width: 1440, height: 1000 });
    await page.setRequestInterception(true);
    page.on('request', request => {
      const url = new URL(request.url());
      if (url.origin === 'http://soulia.test' && url.pathname === '/') return request.respond({ status: 200, contentType: 'text/html', body: fs.readFileSync(path.join(PUB, 'index.html'), 'utf8') });
      const local = path.join(PUB, url.pathname.slice(1));
      if (url.origin === 'http://soulia.test' && /\.(js|css)$/.test(url.pathname) && fs.existsSync(local))
        return request.respond({ status: 200, contentType: url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript', body: fs.readFileSync(local) });
      if (request.resourceType() === 'script') return request.respond({ status: 200, contentType: 'text/javascript', body: 'window.Chart=class{static register(){} destroy(){}};window.XLSX={utils:{}};window.io=()=>({on(){},emit(){},disconnect(){}});' });
      return request.respond({ status: 200, contentType: 'application/json', body: '[]' });
    });
    await page.goto('http://soulia.test/', { waitUntil: 'domcontentloaded' });

    // Runs the real confirmBulkSupplierPay with its collaborators stubbed. Returns what it showed.
    const run = (ledger, amount) => page.evaluate((ledger, amount, pending) => {
      window.__shown = null; window.__toasts = [];
      _supLedgerBalances = ledger ? { 'sup-talla': { debt: ledger, credit: 0 } } : null;
      currentSupplierId = 'sup-talla'; currentLang = 'ar';
      window._bulkPayPending = pending;
      window.requireSupPerm = () => true;
      window.moneyInputValue = () => amount;
      window.getVaultBalance = () => 1e9;
      window.toast = (m, err) => window.__toasts.push({ m, err });
      window.showConfirm = async (_q, opts) => { window.__shown = opts; return false; };
      document.querySelectorAll('#bulk-pay-harness').forEach(n => n.remove());
      const h = document.createElement('div'); h.id = 'bulk-pay-harness'; h.hidden = true;
      h.innerHTML = '<select id="bulk-pay-method"><option value="Instapay" selected>Instapay</option></select><input id="bulk-pay-date" value="2026-11-29"><input id="bulk-pay-note" value="">';
      document.body.appendChild(h);
      return confirmBulkSupplierPay('Talla Home').then(() => {
        return { rows: window.__shown ? window.__shown.rows : null, toasts: window.__toasts };
      });
    }, ledger, amount, pending);
    const owedRow = rows => rows && rows.find(r => r[0] === 'المتبقي للمورد بعد السداد');

    // 1. Ledger loaded: the figure is ledger − payment, not the invoices' sum.
    const a = await run(55329, 25000);
    ok(a.rows, 'confirm dialog is shown for a valid payment');
    const left1 = owedRow(a.rows);
    ok(left1, 'the «still owed» row is present');
    ok(/30,329/.test(left1[1]), `still owed = 30,329 (got ${left1[1]})`);
    ok(!/42,009/.test(left1[1]), 'the invoice-sum figure 42,009 is no longer shown');
    const invRows = a.rows.filter(r => r[0].startsWith('فاتورة #'));
    ok(invRows.length === 2 && /14,799/.test(invRows[0][1]) && /10,201/.test(invRows[1][1]), 'the payment still lists invoices 900017 and 900018');

    // 2. Ledger not loaded: keeps the old derived figure (invoice sum − payment).
    const b = await run(null, 25000);
    ok(/42,009/.test(owedRow(b.rows)[1]), `ledger unloaded falls back to invoice sum (got ${owedRow(b.rows)[1]})`);

    // 3. Ceiling unchanged: paying more than the ledger is still refused before any dialog.
    const c = await run(55329, 60000);
    ok(c.rows === null, 'payment above the ledger balance opens no confirm dialog');
    ok(c.toasts.some(t => t.err), 'and shows the over-ledger error');

    ok(errors.length === 0, 'no page errors: ' + errors.join(' | '));
    console.log(`supplier-bulk-pay-remaining: ${checks} checks passed`);
  } finally { await browser.close(); }
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
