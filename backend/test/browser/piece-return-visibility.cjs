/* «تسجيل وصول قطعة مرتجعة» (owner, Dec 6, 2026): on the invoice only when a piece is expected back and not received from
   an after-sales case; otherwise the invoice ⋮ menu offers it. Loads the shipped invoice-unit-identities.js. */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const publicDir = path.resolve(__dirname, '../../../frontend/public');

(async () => {
  const browser = await puppeteer.launch({ headless: true, pipe: true });
  let passed = 0;
  const ok = (value, label, extra) => { assert.ok(value, label + (extra === undefined ? '' : ' ' + JSON.stringify(extra))); passed++; console.log('  ✓ ' + label); };
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setRequestInterception(true);
    page.on('request', request => {
      const url = new URL(request.url());
      if (url.pathname === '/') return request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: `<!doctype html><html dir="rtl"><head><meta charset="utf-8"></head><body>
        <script>window.currentLang='ar';window.currentUser={_id:'u1',username:'admin',role:'admin'};window.hasPerm=()=>true;window.returnRequests=[];
        window.api=async url=>{const id=url.split('/')[3];return window.identityData[id];};</script>
        <script src="/invoice-unit-identities.js"></script><script src="/customer-piece-return.js"></script></body></html>` });
      const file = path.resolve(publicDir, url.pathname.slice(1));
      if (file.startsWith(publicDir + path.sep) && fs.existsSync(file)) return request.respond({ status: 200, contentType: (file.endsWith('.css') ? 'text/css' : 'text/javascript') + '; charset=utf-8', body: fs.readFileSync(file) });
      return request.respond({ status: 404, body: '' });
    });
    await page.goto('http://soulia.test/', { waitUntil: 'load' });
    // Four delivered invoices with a shipped piece each.
    await page.evaluate(() => {
      const ids = { plain: 'a'.repeat(24), failed: 'b'.repeat(24), legacy: 'c'.repeat(24), cased: 'd'.repeat(24) };
      window.ids = ids;
      window.identityData = Object.fromEntries(Object.values(ids).map(id => [id, { transactionId: id, warehouseCode: 'MAIN',
        lines: [{ lineId: 'l1', sku: 'C1', current: [{ unitId: 'u' + id.slice(0, 3), active: true, orderStatus: 'delivered', status: 'delivered', matchesProduct: true }], history: [] }] }]));
      const base = { type: 'مبيعات', deliveredAt: '2026-12-01T10:00:00Z', pickupStatus: 'Delivered', bostaStatus: 'DELIVERED' };
      window.txs = { plain: { ...base, _id: ids.plain }, failed: { ...base, _id: ids.failed, bostaStatus: 'RETURNED', shipIssueState: 'awaiting', deliveredAt: null, pickupStatus: 'Shipped' },
        legacy: { ...base, _id: ids.legacy }, cased: { ...base, _id: ids.cased, bostaStatus: 'RETURNED' } };
      window.returnRequests = [{ originalTransactionId: ids.legacy, status: 'معتمد' },
        { originalTransactionId: ids.cased, status: 'معتمد', workflow: { version: 2, stage: 'shipping' } }];
      document.body.insertAdjacentHTML('beforeend', Object.entries(txs).map(([k, tx]) => `<section id="s-${k}">${InvoiceUnitIdentities.actions(tx)}</section>`).join(''));
    });
    const I = 'InvoiceUnitIdentities';
    const expect = await page.evaluate(I => Object.fromEntries(Object.entries(txs).map(([k, tx]) => [k, window[I].returnExpected(tx)])), I);
    ok(!expect.plain && expect.failed && expect.legacy && !expect.cased, 'a return is expected after a failed delivery and on an approved older return — not on a plain delivered invoice, not while a case is open', expect);
    await page.evaluate(() => Promise.all(Object.values(ids).map(id => InvoiceUnitIdentities.changed(id))));
    await page.waitForFunction(() => !document.querySelector('#s-failed [data-ivi-return-slot]').hidden, { timeout: 4000 });
    const shown = await page.evaluate(() => Object.fromEntries(Object.keys(txs).map(k => [k, !document.querySelector(`#s-${k} [data-ivi-return-slot]`).hidden])));
    ok(!shown.plain && shown.failed && shown.legacy && !shown.cased, 'the button shows only where a piece is expected back', shown);
    ok(await page.evaluate(() => /تسجيل وصول قطعة مرتجعة/.test(document.querySelector('#s-failed .ivi-return-button').textContent) && !/بدون ملصق/.test(document.body.textContent)), 'it reads «تسجيل وصول قطعة مرتجعة» (not «استلام مرتجع بدون ملصق»)');
    ok(await page.evaluate(() => /ملصق QR/.test(document.querySelector('#s-failed .ivi-return-button').title)), 'it explains when to use it (label torn or missing)');
    const menu = await page.evaluate(I => Object.fromEntries(Object.entries(txs).map(([k, tx]) => [k, window[I].menuReturnOk(tx)])), I);
    ok(menu.plain && !menu.failed && !menu.legacy && !menu.cased, 'an unexpected return (plain delivered invoice) is the ⋮ menu item; never twice; never with an open case', menu);
    await page.evaluate(() => { txs.plain.deliveredAt = null; txs.plain.pickupStatus = 'Pending'; txs.plain.bostaStatus = ''; identityData[ids.plain].lines[0].current = []; return InvoiceUnitIdentities.changed(ids.plain); });
    await new Promise(r => setTimeout(r, 200));
    ok(await page.evaluate(() => !InvoiceUnitIdentities.menuReturnOk(txs.plain)), 'an invoice whose pieces never left offers nothing');
    ok(!errors.length, 'no page errors', errors);
    console.log(`PASS piece return visibility: ${passed} checks`);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
