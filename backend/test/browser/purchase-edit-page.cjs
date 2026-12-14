// Editing a purchase invoice opens the NEW-PURCHASE PAGE itself in edit mode (#<transaction>/edit/<id>) — same fields,
// lists, buttons, items and «باركود القطع» options — and saves through the edit path. Real app at 8080, API answered here.
// Screenshots: artifacts/purchase-edit-page/<name>.png. Usage: node purchase-edit-page.cjs
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const origin = process.env.TEST_ORIGIN || 'http://127.0.0.1:8080';
const output = path.resolve(__dirname, '../../../artifacts/purchase-edit-page');
const TX = 'a'.repeat(23) + '1';
const BATCH = 'b'.repeat(24);
const UNIT = 'c'.repeat(24);
const products = [
  { _id: 'p1', code: 'BLA-BEI-LAU-BAS', name: 'Black & Beige Laundry Basket', buyPrice: 600, sellPrice: 900, isActive: true },
  { _id: 'p2', code: 'Code 09', name: 'Bohème Basket', buyPrice: 500, sellPrice: 900, isActive: true },
];
const purchase = () => ({ _id: TX, type: 'مشتريات', ref: '900030', client: 'بيت المكرميه', supplierId: 's1', phone: '01040123792',
  warehouseCode: 'MAIN', deposit: 0, depMethod: 'كاش', payment: 'كاش', remaining: 1200, total: 1200, itemsTotal: 1200, discount: 0,
  invoiceImages: ['http://127.0.0.1:8080/api/invoice-images/' + 'd'.repeat(64) + '.jpg', 'http://127.0.0.1:8080/api/invoice-images/' + 'e'.repeat(64) + '.jpg', 'http://127.0.0.1:8080/api/invoice-images/' + 'f'.repeat(64) + '.jpg'],
  payStatus: 'معلق', date: '2026-12-10', transactionDate: '2026-12-10', createdAt: '2026-12-10T10:00:00Z', notes: 'ملاحظة الفاتورة',
  comments: [{ id: 1, text: 'تعليق قديم', employee: 'Owner', timestamp: '2026-12-10T10:00:00Z' }],
  items: [{ lineId: 'L1', productId: 'p1', code: 'BLA-BEI-LAU-BAS', name: 'Black & Beige Laundry Basket', qty: 2, price: 600, total: 1200 }] });

async function open(browser, { lang = 'ar', width = 1440, dark = false, role = 'admin' } = {}) {
  const page = await browser.newPage(), errors = [], calls = [];
  // the receipt: the saved line holds 2 pieces, 1 with a barcode; it follows the save and the label link
  const st = { saved: false, linked: 0, created: 0 };
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', d => d.dismiss());
  await page.setViewport({ width, height: 1000 });
  const perms = role === 'admin' ? [] : ['movements', 'transaction', 'purchase-view'];
  await page.evaluateOnNewDocument((lang, dark, role, perms) => {
    localStorage.setItem('token', 'purchase-edit-test');
    localStorage.setItem('user', JSON.stringify({ _id: 'u1', name: 'Owner', role, perms }));
    localStorage.setItem('soulia_lang_pref', lang);
    localStorage.setItem('soulia-push-prompt:u1', 'dismissed');
    if (dark) localStorage.setItem('darkMode', 'true');
  }, lang, dark, role, perms);
  await page.setRequestInterception(true);
  page.on('request', request => {
    const url = new URL(request.url()), pathname = url.pathname, method = request.method();
    if (pathname.startsWith('/api/invoice-images/')) return request.respond({ status: 200, contentType: 'image/png', body: fs.readFileSync(path.resolve(__dirname, '../../../frontend/public/paymob-icon.png')) });
    if (!pathname.startsWith('/api/')) return request.continue();
    const respond = (data, status = 200) => request.respond({ status, contentType: 'application/json', body: JSON.stringify(data) });
    if (pathname.startsWith('/api/transactions/' + TX) || pathname.startsWith('/api/inventory-units/') || pathname.startsWith('/api/discount-otp')) calls.push({ method, pathname, query: url.search, body: request.postData() ? JSON.parse(request.postData()) : null });
    if (pathname === '/api/auth/me') return respond({ _id: 'u1', name: 'Owner', role, perms });
    if (pathname === '/api/settings') return respond({ lang, darkMode: dark });
    if (pathname === '/api/products' || pathname === '/api/transactions/inventory') return respond(products);
    if (pathname === '/api/suppliers') return respond([{ _id: 's1', name: 'بيت المكرميه', phone: '01040123792' }]);
    if (pathname === '/api/warehouses') return respond([{ code: 'MAIN', name: 'المخزن الرئيسي', active: true, isDefault: true }]);
    if (pathname === '/api/transactions/startup-overview') return respond({ rows: [], activeCount: 0 });
    if (pathname === '/api/notifications' || pathname === '/api/notifications/preferences') return respond({ preferences: { enabled: false }, subscriptions: [] });
    if (pathname === '/api/transactions/' + TX && method === 'GET') return respond(purchase());
    if (pathname === '/api/transactions/' + TX && method === 'PUT') st.saved = true;
    if (pathname === '/api/transactions/' + TX && method === 'PUT') return respond({ ...purchase(), ...JSON.parse(request.postData()) });
    if (pathname === '/api/discount-otp/edit-tx-request') return respond({ otpId: 'otp1', expiresAt: new Date(Date.now() + 600000).toISOString() });
    if (pathname === '/api/inventory-units/purchases/receipts') return respond({ receipts: [{ transactionId: TX, lines: [
      { lineIndex: 0, lineId: 'L1', sku: 'BLA-BEI-LAU-BAS', quantity: st.saved ? 3 : 2, createdUnits: 1 + st.linked, onHandUnits: 1 + st.linked, printedUnits: 1,
        codes: [{ id: 'u1', code: 'U-000101-0001-3', status: 'available', printed: true }] },
      ...(st.saved ? [{ lineIndex: 1, lineId: '', sku: 'Code 09', quantity: 1, createdUnits: 0, onHandUnits: 0 }] : [])] }] });
    if (pathname === '/api/inventory-units/prelabels/lookup') return respond({ unitId: UNIT, batchId: BATCH, ordinal: 3, state: 'unused', printCount: 1,
      productId: 'p1', sku: 'BLA-BEI-LAU-BAS', productName: 'x', manualCode: 'U-0000-1416-7' });
    if (pathname === '/api/inventory-units/prelabels/scan-check') return respond({ pieces: [{ id: UNIT, state: 'ok', productId: 'p1' }], packs: [] });
    if (pathname.endsWith('/prelabels/link')) { const b = JSON.parse(request.postData()); st.linked += b.quantity; return respond({ linked: b.quantity, status: 'available' }); }
    if (pathname.endsWith('/identify')) { const b = JSON.parse(request.postData()); return respond({ lineId: 'L2', createdUnits: b.physicalQuantity, stockChanged: false }); }
    return respond([]);
  });
  await page.goto(origin + '/#transaction', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof currentPage !== 'undefined' && currentPage === 'transaction' && !document.querySelector('#splash-screen'), { timeout: 30000 });
  await page.evaluate(id => { location.hash = '#' + _pageSlug('transaction') + '/edit/' + id; }, TX);
  await page.waitForFunction(() => window._txEditActive?.() && document.querySelector('#page-transaction.is-tx-edit') && document.querySelectorAll('#tx-items .tx-item-card').length === 1, { timeout: 15000 });
  await new Promise(r => setTimeout(r, 400));
  return { page, errors, calls };
}

(async () => {
  fs.mkdirSync(output, { recursive: true });
  const browser = await puppeteer.launch({ headless: true });
  let checks = 0;
  const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };
  try {
    for (const view of [{ lang: 'ar', width: 1440 }, { lang: 'en', width: 1440, dark: true }, { lang: 'ar', width: 390 }]) {
      const name = `${view.lang}-${view.width}${view.dark ? '-dark' : ''}`;
      const { page, errors, calls } = await open(browser, view);
      ok(!(await page.evaluate(() => document.querySelector('#modal-overlay')?.classList.contains('active'))), name + ' no window');
      ok(await page.evaluate(() => currentPage === 'transaction' && txType === 'مشتريات'), name + ' the new-purchase page itself, purchase type');
      ok(calls.some(c => c.method === 'POST' && c.pathname.endsWith('/lock')), name + ' takes the edit lock');
      const filled = await page.evaluate(() => ({ sup: qs('#tx-supplier').value, ref: qs('#tx-ref').value, acc: qs('#tx-account').value, dep: qs('#tx-deposit').value,
        date: qs('#tx-transaction-date').value, note: qs('#tx-inv-note').value, wh: qs('#tx-warehouse').value, whOff: getComputedStyle(qs('#tx-warehouse').closest('.wh-transaction-field').firstElementChild).pointerEvents === 'none',
        qty: txItems[0].qty, line: txItems[0].lineId, comments: txComments.length, tabs: getComputedStyle(qs('#tx-type-selector')).display,
        title: qs('#page-transaction .page-title').textContent, sum: qs('#tx-summary .tx-summary-hd').textContent, scanOpt: !!qs('#tx-scan-receive'), trackOpt: !!qs('#tx-track-units') }));
      ok(filled.sup === 'بيت المكرميه' && filled.ref === '900030' && filled.acc === '' && filled.dep === '0' && filled.date === '2026-12-10' && filled.note === 'ملاحظة الفاتورة', name + ' fields filled from the invoice ' + JSON.stringify(filled));
      ok(filled.wh === 'MAIN' && filled.whOff, name + ' warehouse shown, not changeable');
      ok(await page.evaluate(() => /اختر الخزنة|Choose the vault/.test(qs('#tx-account + .pm-sel-btn, #tx-account')?.textContent || '')), name + ' payment account starts unselected (no deposit on the invoice)');
      ok(filled.qty === 2 && filled.line === 'L1' && filled.comments === 1, name + ' items (with line id) and comments');
      await page.waitForFunction(() => txItems[0]?._edit?.loaded, { timeout: 8000 });
      const tags = await page.evaluate(() => qs('#tx-items .tx-item-card .psr-line')?.textContent.replace(/\s+/g, ' ').trim() || '');
      ok((/1 لها كود/.test(tags) || /1 coded/.test(tags)) && (/1 بدون باركود/.test(tags) || /1 without a barcode/.test(tags)) && !/بدون ملصق|without label/.test(tags),
        name + ' the line states its saved barcodes: 1 coded, 1 old piece without — never «all without a label» ' + JSON.stringify(tags));
      ok(/U-000101-0001-3/.test(tags) && await page.evaluate(() => !!qs('#tx-items .sale-piece-codes button.is-saved')), name + ' the saved codes are listed like scanned codes on a new purchase');
      ok(filled.tabs === 'none' && /900030/.test(filled.title) && /900030/.test(filled.sum), name + ' titled as an edit, no type tabs');
      const crumb = await page.evaluate(() => qs('#shell-breadcrumb')?.textContent || '');
      ok(/900030/.test(crumb) && /(تعديل|Edit)/.test(crumb), name + ' header path names the edit ' + JSON.stringify(crumb));
      ok(filled.scanOpt && filled.trackOpt, name + ' same «باركود القطع» options as a new purchase');
      const imgs = await page.evaluate(() => { const rows = [...qsa('#tx-invoice-imgs-list > .invoice-img-row')].map(r => r.getBoundingClientRect());
        const phone = qs('#tx-phone'), ps = getComputedStyle(phone);
        return { n: rows.length, w: rows.map(r => Math.round(r.width)), oneRow: new Set(rows.map(r => Math.round(r.top))).size === 1,
          phoneBorder: ps.borderTopWidth, debtAck: getComputedStyle(qs('#tx-debt-ack-row')).display }; });
      ok(imgs.n === 3 && imgs.w.every(w => w <= 100) && (view.width < 500 || imgs.oneRow), name + ' invoice photos are tiles side by side ' + JSON.stringify(imgs));
      ok(imgs.debtAck === 'none' && await page.evaluate(() => getComputedStyle(qs('#tx-phone').closest('.pf-phone') || qs('#tx-phone')).display === 'none'), name + ' no supplier phone and no full-debt box in an edit');
      const hd = await page.evaluate(() => { const h = qs('#tx-summary .tx-summary-hd'); const dep = [...qsa('#tx-summary .row')].find(r => /العربون المدفوع|Deposit Paid/.test(r.textContent)); return { edit: /وضع تعديل|Edit mode/.test(h.textContent), pencil: !!h.querySelector('svg path[d^="M12 20h9"]'), dep: dep?.textContent.replace(/\s+/g, ' ').trim() || '' }; });
      ok(hd.edit && hd.pencil, name + ' summary head: pencil + «وضع تعديل»');
      ok(!/-|−/.test(hd.dep), name + ' a zero deposit shows no minus sign ' + JSON.stringify(hd.dep));
      await page.screenshot({ path: path.join(output, name + '-open.png'), fullPage: true });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      ok(overflow <= 0, name + ' no horizontal overflow (' + overflow + ')');

      if (view.width === 1440 && !view.dark) {
        // scan mode: a printed label adds its piece to the line; «إضافة صنف» adds a piece without a label
        await page.evaluate(() => document.getElementById('tx-scan-receive').click());
        ok(await page.evaluate(() => { const t = qs('#tx-items .tx-item-card .psr-line')?.textContent || ''; return /1 لها كود/.test(t) && !/بدون ملصق/.test(t); }), 'scan mode on: saved pieces are not «without label»');
        await page.evaluate(() => PurchaseScanReceive.submit('U-0000-1416-7'));
        await page.waitForFunction(() => txItems[0]._prelabelScans?.length === 1);
        ok(await page.evaluate(() => txItems[0].qty === 2 && PurchaseScanReceive.split(txItems[0]).oldUncoded === 0), 'a scanned label first labels the old piece without a barcode (quantity stays 2)');
        await page.evaluate(() => { adjustTxItemQty(0, 1); PurchaseScanReceive.addManual('p2'); });
        const t2 = await page.evaluate(() => [...qsa('#tx-items .tx-item-card .psr-line')].map(e => e.textContent.replace(/\s+/g, ' ').trim()));
        ok(await page.evaluate(() => txItems.length === 2 && txItems[0].qty === 3 && txItems[1].qty === 1), 'one more piece on the line, manual product added');
        ok(/1 لها كود/.test(t2[0]) && /1 ممسوحة/.test(t2[0]) && /1 بدون ملصق/.test(t2[0]) && /1 بدون ملصق/.test(t2[1]), 'lines: 1 coded · 1 scanned · 1 new without label; the new product 1 without label ' + JSON.stringify(t2));
        ok(await page.evaluate(() => !localStorage.getItem('soulia-scan-receive:v1:u1:session')), 'an edit keeps no resumable scan session');
        await page.screenshot({ path: path.join(output, name + '-scan-window.png') });
        await page.evaluate(() => PurchaseScanReceive.closeWorkspace());
        // leaving with changes asks; cancel stays
        await page.evaluate(() => { navigateTo('dashboard'); });
        await page.waitForSelector('#soulia-modal-overlay.active, .sm-btn-cancel', { timeout: 5000 });
        await page.evaluate(() => (document.querySelector('#soulia-modal-cancel') || document.querySelector('.sm-btn-cancel'))?.click());
        await new Promise(r => setTimeout(r, 300));
        ok(await page.evaluate(() => currentPage === 'transaction' && window._txEditActive() && txItems.length === 2), 'leaving with changes asks first; cancel keeps the edit');
        ok(await page.evaluate(() => saveDraft(false) === null), 'no draft of an edit');
        await page.screenshot({ path: path.join(output, name + '-changed.png'), fullPage: true });
        // save → change list → confirm → PUT → link the scanned label → barcode for the added piece → leave
        await page.click('#tx-save-btn');
        await page.waitForSelector('#edit-confirm-ok', { timeout: 10000 });
        const confirmText = await page.evaluate(() => { let el = document.querySelector('#edit-confirm-ok'); while (el && !/ربط ملصقات/.test(el.textContent) && el !== document.body) el = el.parentElement; return (el?.textContent || '').replace(/\s+/g, ' '); });
        ok(/ربط ملصقات ممسوحة.{0,20}1 قطعة/.test(confirmText) && /باركود جديد للقطع المضافة بدون ملصق.{0,20}2 قطعة/.test(confirmText), 'the confirmation states the barcode work before saving');
        await page.click('#edit-confirm-ok');
        await page.waitForFunction(() => !window._txEditActive(), { timeout: 15000 });
        const put = calls.find(c => c.method === 'PUT');
        ok(put && put.body.items.length === 2 && put.body.items[0].qty === 3 && put.body.items[0].lineId === 'L1' && put.body.items[1].qty === 1 && put.body.total === 2300 && put.body.client === 'بيت المكرميه' && put.body.ref === '900030' && put.body.phone === '01040123792', 'PUT carries the page values ' + JSON.stringify(put?.body?.items));
        const link = calls.find(c => c.pathname.endsWith('/prelabels/link'));
        ok(link && link.body.lineIndex === 0 && link.body.start === 3 && link.body.quantity === 1 && link.body.batchId === BATCH, 'scanned label linked to line 0 after the save');
        const lookup = calls.filter(c => c.pathname.endsWith('/prelabels/lookup')).pop();
        ok(lookup && /SU-C{24}/.test(decodeURIComponent(lookup.query)), 'label looked up again by its id');
        const ident = calls.filter(c => c.pathname.endsWith('/identify'));
        const i0 = ident.find(c => /lines\/0\/identify$/.test(c.pathname)), i1 = ident.find(c => /lines\/1\/identify$/.test(c.pathname));
        ok(ident.length === 2 && i0?.body.physicalQuantity === 3 && i1?.body.physicalQuantity === 1, 'barcodes created exactly for the pieces shown «without label» (1 on each line) ' + JSON.stringify(ident.map(c => [c.pathname.split('/').slice(-2)[0], c.body.physicalQuantity])));
        ok(calls.some(c => c.pathname.endsWith('/unlock')), 'edit lock released');
        // the page is a new transaction again
        await page.evaluate(() => navigateTo('transaction'));
        await new Promise(r => setTimeout(r, 400));
        ok(await page.evaluate(() => !document.querySelector('#page-transaction.is-tx-edit') && getComputedStyle(qs('#tx-type-selector')).display !== 'none' && getComputedStyle(qs('#tx-warehouse').closest('.wh-transaction-field').firstElementChild).pointerEvents !== 'none' && !txItems.some(i => i.lineId) && !/900030/.test(qs('#shell-breadcrumb')?.textContent || '')), 'the page is back to a new transaction');
      }
      if (view.width === 390) {
        // a deposit needs a chosen vault: nothing defaults to «كاش»
        await page.evaluate(() => { qs('#tx-deposit').value = '100'; calcTxSummary(); markTxDirty(); saveTx(); });
        await new Promise(r => setTimeout(r, 400));
        ok(await page.evaluate(() => !!qs('#err-account')?.textContent && !document.querySelector('#edit-confirm-ok')), name + ' a deposit without a chosen vault is refused at the field');
        await page.evaluate(() => { qs('#tx-deposit').value = '0'; qs('#err-account').textContent = ''; calcTxSummary(); });
        await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
        ok(await page.evaluate(() => qs('#tx-transaction-date').value === '2026-12-10'), name + ' the invoice date stays the invoice\'s (never today)');
        // «معاملة جديدة» from the sidebar while editing, nothing changed: leaves the edit for a new, empty form
        await page.evaluate(() => navigateTo('transaction'));
        await new Promise(r => setTimeout(r, 300));
        ok(await page.evaluate(() => !window._txEditActive() && !document.querySelector('#page-transaction.is-tx-edit') && !/\/edit\//.test(window.SouliaRoute?.hash ?? location.hash)), name + ' «معاملة جديدة» during an edit opens a new form');
      }
      if (view.dark) {
        // nothing changed → no save button and nothing to ask; a change shows it; undoing the change hides it again
        const shown = () => page.evaluate(() => getComputedStyle(qs('#tx-save-btn')).display !== 'none');
        const tick = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
        ok(!(await shown()) && !(await page.evaluate(() => _hasUnsavedWork())), name + ' opened, nothing changed: no save button, nothing to protect');
        await page.evaluate(() => adjustTxItemQty(0, 1)); await tick();
        ok(await shown() && await page.evaluate(() => _hasUnsavedWork()), name + ' a change shows the save button and protects the page (close / reload asks)');
        await page.evaluate(() => adjustTxItemQty(0, -1)); await tick();
        ok(!(await shown()) && !(await page.evaluate(() => _hasUnsavedWork())), name + ' the change undone: no save button again');
        await page.evaluate(() => { qs('#tx-inv-note').value = 'x'; qs('#tx-inv-note').dispatchEvent(new Event('input', { bubbles: true })); }); await tick();
        ok(await shown(), name + ' editing the note shows the save button');
        // browser Back with a change asks; «cancel» keeps the edit and its address
        await page.evaluate(() => history.back());
        await page.waitForSelector('#soulia-modal-overlay.active, .sm-btn-cancel', { timeout: 5000 });
        await page.evaluate(() => (document.querySelector('#soulia-modal-cancel') || document.querySelector('.sm-btn-cancel'))?.click());
        await new Promise(r => setTimeout(r, 400));
        ok(await page.evaluate(() => window._txEditActive() && /\/edit\//.test(window.SouliaRoute?.hash ?? location.hash)), name + ' browser Back with a change asks first; cancel keeps the edit');
        await page.evaluate(() => { qs('#tx-inv-note').value = 'ملاحظة الفاتورة'; qs('#tx-inv-note').dispatchEvent(new Event('input', { bubbles: true })); }); await tick();
        ok(!(await shown()), name + ' the note put back: nothing to save');
        ok(await page.evaluate(() => qs('#tx-transaction-date').value === '2026-12-10'), name + ' Back + cancel did not rewrite the invoice date');
        // only a label for an old piece without a barcode: nothing changes on the invoice — no PUT, the label is linked
        await page.evaluate(() => document.getElementById('tx-scan-receive').click());
        await page.evaluate(() => PurchaseScanReceive.submit('U-0000-1416-7'));
        await page.waitForFunction(() => txItems[0]._prelabelScans?.length === 1);
        // the receiving window covers the page: in an edit it carries its own «حفظ التعديلات» (same save)
        ok(await page.evaluate(() => PurchaseScanReceive.workspaceOpen() && !!document.querySelector('#psr-ws [data-psr-save]')), name + ' the receiving window offers «حفظ التعديلات» in an edit');
        await page.click('#psr-ws [data-psr-save]');
        await page.waitForSelector('#edit-confirm-ok', { timeout: 10000 });
        await page.click('#edit-confirm-ok');
        await page.waitForFunction(() => !window._txEditActive(), { timeout: 15000 });
        ok(!calls.some(c => c.method === 'PUT') && calls.some(c => c.pathname.endsWith('/prelabels/link')) && !calls.some(c => c.pathname.endsWith('/identify')),
          name + ' labels only: linked without rewriting the invoice, no new barcode');
      }
      ok(errors.length === 0, name + ' no page errors ' + JSON.stringify(errors));
      await page.close();
    }
    // a long invoice: the list scrolls in its box; the count line and the column titles stay on top, solid
    {
      const { page, errors } = await open(browser, { lang: 'ar', width: 1440 });
      await page.evaluate(() => { for (let i = 0; i < 12; i++) txItems.push({ productId: 'p2', qty: 1, price: 500, code: 'Code 09', name: 'Bohème Basket' }); renderTxItems(); });
      const r = await page.evaluate(() => { const box = qs('#tx-items'); box.scrollTop = 600; return new Promise(res => setTimeout(() => {
        const c = qs('#tx-items .tx-items-counter').getBoundingClientRect(), h = qs('#tx-items .tx-items-thead').getBoundingClientRect(), b = box.getBoundingClientRect();
        const x = b.left + b.width / 2;
        res({ counterTop: Math.round(c.top - b.top), headTop: Math.round(h.top - c.bottom), scrolled: box.scrollTop > 0,
          onCounter: !!document.elementFromPoint(x - 200, c.top + c.height / 2)?.closest('.tx-items-counter'),
          onHead: !!document.elementFromPoint(x, h.top + h.height / 2)?.closest('.tx-items-thead') }); }, 300)); });
      ok(r.scrolled && r.counterTop === 0 && r.headTop === 0 && r.onCounter && r.onHead, 'a scrolled list keeps its count line and column titles on top, nothing showing through ' + JSON.stringify(r));
      ok(errors.length === 0, 'long list: no page errors ' + JSON.stringify(errors));
      await page.close();
    }
    // staff: same page; the save becomes a request to the manager
    const { page, errors, calls } = await open(browser, { lang: 'ar', width: 1440, role: 'staff' });
    await page.waitForFunction(() => txItems[0]?._edit?.loaded, { timeout: 8000 });
    ok(await page.evaluate(() => !/بدون باركود|بدون ملصق/.test(qs('#tx-items .psr-line')?.textContent || '')), 'staff without barcode access: no guessed «without barcode» counts');
    await page.evaluate(() => { adjustTxItemQty(0, 1); markTxDirty(); });
    await page.waitForFunction(() => getComputedStyle(qs('#tx-save-btn')).display !== 'none', { timeout: 3000 });
    await page.click('#tx-save-btn');
    await page.waitForSelector('#edit-confirm-ok', { timeout: 10000 });
    await page.click('#edit-confirm-ok');
    await page.waitForFunction(() => !window._txEditActive(), { timeout: 15000 });
    const req = calls.find(c => c.pathname === '/api/discount-otp/edit-tx-request');
    ok(req && req.body.payload.items[0].qty === 3 && !calls.some(c => c.method === 'PUT'), 'staff: the edit goes to the manager, nothing saved directly');
    ok(errors.length === 0, 'staff: no page errors ' + JSON.stringify(errors));
    await page.close();
    console.log('PASS purchase-edit-page', checks, 'checks');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
