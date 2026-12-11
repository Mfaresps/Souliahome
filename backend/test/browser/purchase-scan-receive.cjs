// Purchase form «استلام بمسح QR المطبوع»: scanning builds the lines, duplicates and invalid codes are refused,
// removing a scan recalculates, a saved session resumes only if the server still agrees, and saving is one
// request that is retried identically when its outcome is unknown.
// Runs the SHIPPED purchase-scan-receive.js and the real mergeDuplicateTxItems from index.html, with a fake API.
const fs = require('fs'), path = require('path'), assert = require('node:assert/strict'), puppeteer = require('puppeteer');
const root = path.resolve(__dirname, '../../../frontend/public');
const js = fs.readFileSync(path.join(root, 'purchase-scan-receive.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'purchase-scan-receive.css'), 'utf8') + fs.readFileSync(path.join(root, 'sales-scanner.css'), 'utf8');
const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const mergeFn = index.slice(index.indexOf('function mergeDuplicateTxItems('), index.indexOf('\n}\n', index.indexOf('function mergeDuplicateTxItems(')) + 3);
assert.ok(mergeFn.includes('_prelabelScans'), 'index.html merge carries the scanned codes');
// The page's real «Enter in a field submits the form» handler — on the transaction page it clicks «Save».
const fnText = name => { const at = index.indexOf('function ' + name + '('); assert.ok(at > 0, name); return index.slice(at, index.indexOf('\n}\n', at) + 3); };
const enterFns = ['collectElementsPreOrder', 'isSubmitButtonVisible', 'getEnterSubmitScopeRoot', 'findPrimarySubmitAfterField', 'handleEnterToSubmit'].map(fnText).join('\n')
  + "\ndocument.addEventListener('keydown', e => { if (e.key === 'Enter') handleEnterToSubmit(e); });";
// The real product-picker functions (the «Select item» window).
const pickerFns = ['_txPickerLineIndex', '_txPickerSync', 'pickerAddItem', 'pickerChangeQty'].map(fnText).join('\n');

const hex = c => c.repeat(24);
async function setup(browser, lang = 'ar', width = 1280) {
  const page = await browser.newPage();
  await page.setViewport({ width, height: 900 });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  // A real origin, so localStorage (the saved scan session) is available as in the app.
  const doc = `<html dir="${lang === 'ar' ? 'rtl' : 'ltr'}" lang="${lang}"><body><div class="page active" id="page-transaction"><input type="checkbox" id="tx-scan-receive" onchange="PurchaseScanReceive.toggle(this)"><div id="tx-items"></div><button class="btn btn-primary" id="tx-save-btn" onclick="window.saveCalls++">Save</button></div></body></html>`;
  await page.setRequestInterception(true);
  page.on('request', request => request.url().startsWith('http://soulia.test/') ? request.respond({ contentType: 'text/html', body: doc }) : request.abort());
  await page.goto('http://soulia.test/' + lang);
  await page.evaluate(() => localStorage.clear());
  await page.addStyleTag({ content: ':root{--primary:#2f7a4f;--border:#ddd;--surface:#fff;--muted:#666;--text:#111;--bg-alt:#f6f6f6}body{font-family:sans-serif;margin:16px}' + css });
  await page.evaluate((lang, hexes) => {
    const [A1, A2, A3, PB, LNK, NP, INP] = hexes;
    window.currentLang = lang; window.currentPage = 'transaction'; window.txType = 'مشتريات'; window._txSaving = false; window._dsbDismissed = false;
    window.currentUser = { _id: 'user-1' }; window.saveCalls = 0; window.qs = s => document.querySelector(s);
    window.products = [{ _id: 'pA', code: 'SKU-A', name: 'Basket A', buyPrice: 50 }, { _id: 'pB', code: 'SKU-B', name: 'Tray B', buyPrice: 30 }];
    window.txItems = []; window.toasts = []; window.calls = []; window.modals = [];
    window.toast = (m, e) => toasts.push((e ? 'ERR:' : '') + m);
    window.BarcodeScanSound = { play: () => {}, warm: () => {}, unlock: async () => true };
    window.markTxDirty = () => {}; window.calcTxSummary = () => {}; window.hasPerm = () => true;
    window._txPurchasePrice = p => p.buyPrice; window.showConfirm = async () => window.confirmAnswer !== false;
    window.openModal = h => modals.push(h); window.closeModal = () => {};
    window.labels = {
      'U-A1': { unitId: A1, productId: 'pA', sku: 'SKU-A', state: 'unused', printCount: 1, manualCode: 'U-A1', batchId: 'b1' },
      'U-A2': { unitId: A2, productId: 'pA', sku: 'SKU-A', state: 'unused', printCount: 1, manualCode: 'U-A2', batchId: 'b1' },
      'U-A3': { unitId: A3, productId: 'pA', sku: 'SKU-A', state: 'unused', printCount: 1, manualCode: 'U-A3', batchId: 'b1' },
      'PK-B1': { unitId: PB, productId: 'pB', sku: 'SKU-B', state: 'unused', printCount: 1, manualCode: 'PK-000001-1', isPack: true, quantity: 2, piecesPerPack: 2, batchId: 'b2' },
      'U-LNK': { unitId: LNK, productId: 'pA', state: 'linked', printCount: 1, manualCode: 'U-LNK' },
      'U-NP': { unitId: NP, productId: 'pA', state: 'unused', printCount: 0, manualCode: 'U-NP' },
      'U-INPACK': { unitId: INP, productId: 'pB', state: 'unused', printCount: 1, piecesPerPack: 2, manualCode: 'U-INPACK' },
    };
    window.serverState = {}; // id → state reported by scan-check (default ok)
    window.receiveMode = 'ok';
    const fail = (status, message) => Object.assign(new Error(message), { status });
    window.api = async (url, opts = {}) => {
      calls.push({ url, body: opts.body ? JSON.parse(opts.body) : null });
      if (url.startsWith('/inventory-units/prelabels/lookup')) {
        const id = decodeURIComponent(url.split('identifier=')[1]);
        if (id === 'BAD') throw fail(400, 'bad'); const row = labels[id]; if (!row) throw fail(404, 'nf'); return row;
      }
      if (url === '/inventory-units/prelabels/scan-check') {
        if (window.checkDelay) await new Promise(r => setTimeout(r, window.checkDelay));
        const b = JSON.parse(opts.body), product = id => Object.values(labels).find(l => l.unitId === id)?.productId;
        return { pieces: b.unitIds.map(id => ({ id, productId: product(id), state: serverState[id] || 'ok' })),
          packs: b.packIds.map(id => ({ id, productId: product(id), quantity: 2, state: serverState[id] || 'ok' })) };
      }
      if (url === '/inventory-units/purchases/receive-scanned') {
        if (receiveMode === 'network') throw new Error('Failed to fetch');
        if (receiveMode === '409') throw fail(409, 'تغيرت حالة بعض الأكواد أثناء الاستلام');
        return { transaction: { _id: 'f'.repeat(24), ref: '300' }, receipt: { transactionId: 'f'.repeat(24), linkedUnits: 4, createdUnits: 1,
          lines: [{ name: 'Basket A', sku: 'SKU-A', receivedQty: 2, labelled: true }, { name: 'Tray B', sku: 'SKU-B', receivedQty: 2, labelled: true, packs: 1 }, { name: 'Basket A', sku: 'SKU-A', receivedQty: 1, labelled: false }] } };
      }
      throw fail(500, 'unexpected ' + url);
    };
    window.body = () => txItems.filter(it => it.productId).map(it => ({ productId: it.productId, qty: it.qty, price: it.price, total: it.qty * it.price }));
    window.renderTxItems = () => {
      document.getElementById('tx-items').innerHTML = txItems.map((it, i) => `<div class="tx-item-card"><div class="tx-item-info"><div>${it.productId} × ${it.qty}</div></div><div class="tx-item-qty"><button>-</button><input value="${it.qty}"><button>+</button></div></div>`).join('');
      window.PurchaseScanReceive.render();
    };
  }, lang, [hex('a'), 'a'.repeat(23) + 'b', 'a'.repeat(23) + 'c', hex('b'), hex('c'), hex('d'), hex('e')]);
  await page.addScriptTag({ content: js });
  await page.addScriptTag({ content: mergeFn });
  await page.addScriptTag({ content: enterFns });
  await page.addScriptTag({ content: 'window.updatePickerRowInPlace = () => true; window.filterTxPicker = () => {}; window._txPickerMaxFor = () => -1; window.getTxAvailableStock = () => 7; window.t = k => k;\n' + pickerFns });
  return { page, errors };
}
const scan = async (page, code) => { await page.evaluate(c => PurchaseScanReceive.submit(c), code); await page.waitForFunction(() => !document.querySelector('#tx-purchase-scanner .sale-reader-dot.is-busy')); };
const fb = page => page.evaluate(() => document.querySelector('#tx-purchase-scanner .sale-reader-feedback:last-child')?.textContent || '');

(async () => {
  const browser = await puppeteer.launch({ headless: true });
  const ok = (c, m) => { assert.ok(c, m); console.log('  ✓ ' + m); };
  try {
    const { page, errors } = await setup(browser);
    // a line already in the form stays one line; all of its pieces are «without label»
    await page.evaluate(() => { txItems.push({ productId: 'pB', qty: 1, price: 30 }); renderTxItems(); document.getElementById('tx-scan-receive').click(); });
    await page.waitForFunction(() => !document.getElementById('tx-purchase-scanner').hidden);
    ok(await page.evaluate(() => PurchaseScanReceive.workspaceOpen() && !document.getElementById('psr-ws').hidden), 'turning scan mode on opens the receiving window');
    await page.evaluate(() => PurchaseScanReceive.closeWorkspace());
    ok(await page.evaluate(() => txItems.length === 1 && !txItems[0]._prelabelScans && /1 بدون ملصق/.test(document.querySelector('.psr-line').textContent)), 'scan mode on: an existing line reads «1 without label»');
    await page.evaluate(() => { txItems.length = 0; renderTxItems(); });

    // a hand scanner types the code and presses Enter in the scan field: the code is added, the invoice is NOT saved
    await page.type('#psr-code', 'U-A1'); await page.keyboard.press('Enter');
    await page.waitForFunction(() => txItems.length === 1);
    ok(await page.evaluate(() => window.saveCalls === 0 && txItems[0].qty === 1 && document.getElementById('psr-code').value === ''), 'Enter from the scanner adds the code and does not press «Save»');
    await page.focus('#psr-code'); await page.keyboard.press('Enter');
    ok(await page.evaluate(() => window.saveCalls === 0), 'an empty Enter in the scan field does not save either');
    // scanning builds the lines
    await scan(page, 'U-A2');
    ok(await page.evaluate(() => txItems.length === 1 && txItems[0].productId === 'pA' && txItems[0].qty === 2 && txItems[0]._prelabelScans.length === 2), 'two scans of A → one line, quantity 2');
    await scan(page, 'PK-B1');
    ok(await page.evaluate(() => txItems.length === 2 && txItems[1].qty === 2 && txItems[1]._prelabelScans[0].isPack), 'a pack scan adds the whole pack (2 pieces of B)');
    ok(/مسحة صحيحة · أُضيفت القطعة/.test(await fb(page)) && await page.evaluate(() => !!document.querySelector('#tx-purchase-scanner .psr-fb-ok.is-fresh')), 'an accepted scan says plainly «correct scan · piece added»');
    ok(await page.evaluate(() => document.querySelectorAll('.tx-item-card.psr-line-hit').length === 1 && document.querySelector('.tx-item-card:nth-child(2)').classList.contains('psr-line-hit')), 'the product line that received the piece flashes');
    await page.evaluate(() => { window._kinds = []; const real = BarcodeScanSound.play; BarcodeScanSound.play = k => { _kinds.push(k); return real(k); }; });
    const before = await page.evaluate(() => JSON.stringify(txItems));
    for (const [code, re, label] of [['U-A1', /مُسح بالفعل/, 'a code scanned twice'], ['NOPE', /غير معروف/, 'an unknown code'], ['BAD', /غير صالح/, 'an invalid code'],
      ['U-LNK', /فاتورة سابقة/, 'a code received on an earlier invoice'], ['U-NP', /لم تُطلب طباعته/, 'an unprinted label'], ['U-INPACK', /داخل باك/, 'a piece that sits inside a pack']]) {
      await scan(page, code);
      const got = await fb(page); if (!re.test(got)) console.log("    feedback:", JSON.stringify(got));
      ok(re.test(got) && await page.evaluate(b => JSON.stringify(txItems) === b, before), `${label} is refused and changes nothing`);
    }
    ok(await page.evaluate(() => JSON.stringify(_kinds) === JSON.stringify(['duplicate', 'error', 'error', 'error', 'error', 'error'])), 'a repeated code beeps «duplicate»; every other refusal plays the refusal buzz');
    ok(/مسحة مرفوضة · لم يُضف شيء/.test(await fb(page)), 'a refused scan says plainly that nothing was added');
    await page.evaluate(() => { labels['U-A1'].state = 'unused'; });
    ok(await page.evaluate(() => document.querySelector('.tx-item-card:nth-child(1) .tx-item-qty button').disabled), '«−» is off while the quantity equals the scanned pieces');

    // ONE line per product: «Add item» or picker + adds a piece without a label to the same line
    await page.evaluate(() => PurchaseScanReceive.addManual('pA'));
    ok(await page.evaluate(() => txItems.length === 2 && txItems[0].qty === 3 && txItems[0]._prelabelScans.length === 2 && /2 ممسوحة/.test(document.querySelector('.psr-line').textContent) && /1 بدون ملصق/.test(document.querySelector('.psr-line').textContent)), '«Add item» on a scanned product: one line, 2 scanned + 1 without label');
    ok(await page.evaluate(() => !document.querySelector('.tx-item-card:nth-child(1) .tx-item-qty button').disabled), '«−» is available again for the unlabelled piece');
    ok(await page.evaluate(() => { pickerChangeQty('pB', 1); return txItems.length === 2 && txItems[1].qty === 3 && txItems[1]._prelabelScans.length === 1; }), 'picker + on a product whose pieces were all scanned adds a piece to the same line (the reported case)');
    ok(await page.evaluate(() => { pickerChangeQty('pB', -1); toasts.length = 0; pickerChangeQty('pB', -1); return txItems[1].qty === 2 && toasts[0]?.startsWith('ERR:'); }), 'picker − stops at the scanned pieces and says to remove a code');
    ok(await page.evaluate(() => { txItems.push({ productId: 'pA', qty: 1, price: 50 }); mergeDuplicateTxItems(true); const ok1 = txItems.length === 2 && txItems[0].qty === 4 && txItems[0]._prelabelScans.length === 2; pickerChangeQty('pA', -1); return ok1 && txItems[0].qty === 3; }), 'a duplicate line of a product merges into the one line');

    // removing a scan lowers the quantity; the unlabelled pieces stay; the last piece removes the line
    await scan(page, 'U-A3');
    ok(await page.evaluate(() => txItems[0].qty === 4 && txItems[0]._prelabelScans.length === 3), 'a scan adds one more piece to the line');
    await page.click('.tx-item-card:nth-child(1) [data-psr-unscan="2"]');
    ok(await page.evaluate(() => txItems[0].qty === 3 && txItems[0]._prelabelScans.map(s => s.code).join() === 'U-A1,U-A2'), 'removing a scanned code lowers the quantity, the unlabelled piece stays');
    await page.click('.tx-item-card:nth-child(2) [data-psr-unscan="0"]');
    ok(await page.evaluate(() => txItems.length === 1 && !txItems.some(it => it.productId === 'pB')), 'removing the only code of a line with no other piece removes the line');
    await scan(page, 'PK-B1');
    ok(await page.evaluate(() => calls.every(c => !c.url.includes('receive-scanned'))), 'nothing is sent to the receipt endpoint before saving');

    // the session is kept on the device
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('soulia-scan-receive:v1:user-1:session')));
    ok(stored.lines.length === 2 && stored.lines[0].qty === 3 && stored.lines[0].scans.length === 2, 'the scan session is saved on this device');

    // attach: lines and scans line up with the invoice items
    const attached = await page.evaluate(() => { const b = { items: body(), warehouseCode: 'MAIN', transactionDate: '2026-11-15', ref: '300', _debtAcked: true }; PurchaseScanReceive.attach(b); return b._scanReceive; });
    ok(attached.scans.length === 2 && attached.scans[0].lineIndex === 0 && attached.scans[0].unitIds.length === 2 && attached.invoice.items[0].qty === 3 && attached.scans[1].lineIndex === 1 && attached.scans[1].packIds.length === 1 && attached.pieces === 4 && attached.unlabelled === 1 && !('_debtAcked' in attached.invoice), 'the request sends one line of 3 with its 2 codes (the third gets a new barcode)');

    // unknown outcome → pending, the same request is retried; a definite answer clears it
    await page.evaluate(() => { receiveMode = 'network'; });
    const unknown = await page.evaluate(async () => { const b = { items: body(), warehouseCode: 'MAIN', transactionDate: '2026-11-15', ref: '300' }; PurchaseScanReceive.attach(b); try { await PurchaseScanReceive.save(b); } catch (e) { return { msg: e.message, key: b._scanReceive.operationKey }; } });
    ok(/غير مؤكدة/.test(unknown.msg) && await page.evaluate(() => !!localStorage.getItem('soulia-scan-receive:v1:user-1:pending')), 'a lost connection keeps the request as pending');
    ok(await page.evaluate(() => !document.querySelector('[data-psr-pending]')?.hidden || !!document.querySelector('[data-psr-retry]')), 'the panel offers to retry the pending receipt');
    const sameKey = await page.evaluate(() => { const b = { items: body(), warehouseCode: 'MAIN', transactionDate: '2026-11-15', ref: '300', date: 'later' }; PurchaseScanReceive.attach(b); return b._scanReceive.operationKey; });
    ok(sameKey === unknown.key, 'saving the same invoice again reuses the same operation key');
    ok(await page.evaluate(() => { try { PurchaseScanReceive.attach({ items: body(), warehouseCode: 'MAIN', transactionDate: '2026-11-15', ref: '999' }); return false; } catch (e) { return /معلق/.test(e.message); } }), 'a different invoice is refused while one is pending');
    await page.evaluate(() => { receiveMode = 'ok'; });
    const sent = await page.evaluate(async () => { const n = calls.length; const b = { items: body(), warehouseCode: 'MAIN', transactionDate: '2026-11-15', ref: '300' }; PurchaseScanReceive.attach(b); const r = await PurchaseScanReceive.save(b); return { r, req: calls.slice(n).find(c => c.url.includes('receive-scanned')).body }; });
    ok(sent.req.operationKey === unknown.key && sent.r._scanReceipt.linkedUnits === 4, 'the retry sends the identical request and returns the receipt');
    ok(await page.evaluate(() => !localStorage.getItem('soulia-scan-receive:v1:user-1:pending') && !localStorage.getItem('soulia-scan-receive:v1:user-1:session')), 'after saving, the pending request and the session are cleared');
    await page.evaluate(() => PurchaseScanReceive.showSummary({ transactionId: 'f'.repeat(24), linkedUnits: 4, createdUnits: 1, lines: [{ name: 'Basket A', sku: 'SKU-A', receivedQty: 3, labelled: true, linkedUnits: 2, createdUnits: 1 }] }));
    ok(await page.evaluate(() => /2 ممسوحة/.test(modals.at(-1)) && /1 باركود جديد/.test(modals.at(-1)) && /openPurchaseReceiptLabels/.test(modals.at(-1))), 'the summary shows scanned and new barcodes on one line and opens their label printing');

    // a definite refusal (409) clears the pending request and re-checks the scans
    await page.evaluate(() => { receiveMode = '409'; serverState[labels['U-A1'].unitId] = 'linked'; });
    await page.evaluate(async () => { const b = { items: body(), warehouseCode: 'MAIN', transactionDate: '2026-11-15', ref: '301' }; PurchaseScanReceive.attach(b); try { await PurchaseScanReceive.save(b); } catch (_) {} });
    await page.waitForFunction(() => !!document.querySelector('.psr-outdated'));
    ok(await page.evaluate(() => !localStorage.getItem('soulia-scan-receive:v1:user-1:pending') && /U-A1/.test(document.querySelector('.psr-outdated').textContent) && document.getElementById('psr-code').disabled), 'a refused save re-checks the codes and blocks the changed session');
    ok(await page.evaluate(() => { try { PurchaseScanReceive.attach({ items: body(), warehouseCode: 'MAIN' }); return false; } catch (e) { return true; } }), 'an outdated session cannot be saved');
    await page.click('[data-psr-restart]');
    ok(await page.evaluate(() => txItems.length === 1 && txItems[0].qty === 1 && !txItems[0]._prelabelScans && !document.querySelector('.psr-outdated')), '«Start scanning again» drops the scanned pieces and keeps the unlabelled one');

    // resume on a fresh form: allowed when the server agrees, refused when a code changed
    await page.evaluate(() => { serverState = {}; receiveMode = 'ok'; txItems.length = 0; PurchaseScanReceive.reset(); renderTxItems(); document.getElementById('tx-scan-receive').checked = true; return PurchaseScanReceive.toggle(document.getElementById('tx-scan-receive')); });
    await scan(page, 'U-A1'); await scan(page, 'PK-B1');
    await page.evaluate(() => { txItems.length = 0; PurchaseScanReceive.reset(); document.getElementById('tx-scan-receive').checked = true; return PurchaseScanReceive.toggle(document.getElementById('tx-scan-receive')); });
    await page.waitForFunction(() => !!document.querySelector('[data-psr-resume]'));
    ok(true, 'a fresh form offers to resume the saved session');
    await page.click('[data-psr-resume]');
    await page.waitForFunction(() => txItems.length === 2);
    ok(await page.evaluate(() => txItems[0].qty === 1 && txItems[1].qty === 2 && calls.at(-1).url.includes('scan-check')), 'resume re-checks every code with the server, then restores the lines');
    await page.evaluate(() => { txItems.length = 0; PurchaseScanReceive.reset(); serverState[labels['PK-B1'].unitId] = 'linked'; document.getElementById('tx-scan-receive').checked = true; return PurchaseScanReceive.toggle(document.getElementById('tx-scan-receive')); });
    await page.click('[data-psr-resume]');
    await page.waitForFunction(() => !!document.querySelector('.psr-outdated'));
    ok(await page.evaluate(() => txItems.length === 0 && /PK-000001-1/.test(document.querySelector('.psr-outdated').textContent)), 'a session whose codes changed on the server is not resumed');
    await page.click('[data-psr-restart]');
    ok(await page.evaluate(() => !localStorage.getItem('soulia-scan-receive:v1:user-1:session') && !document.querySelector('[data-psr-resume]')), 'the outdated session is discarded');

    // a page snapshot that brings scans back is checked before it can be saved
    await page.evaluate(() => { serverState = {}; window.checkDelay = 400; labels['U-A4'] = { unitId: '9'.repeat(24), productId: 'pA', state: 'unused', printCount: 1, manualCode: 'U-A4' }; txItems = [{ productId: 'pA', qty: 1, price: 50, _prelabelScans: [{ id: '9'.repeat(24), isPack: false, quantity: 1, code: 'U-A4', productId: 'pA' }] }]; renderTxItems(); });
    ok(await page.evaluate(() => { try { PurchaseScanReceive.attach({ items: body(), warehouseCode: 'MAIN' }); return false; } catch (_) { return true; } }), 'scans restored by a snapshot are not saved before the check');
    await page.waitForFunction(() => !document.querySelector('.psr-checking'));
    ok(await page.evaluate(() => { const b = { items: body(), warehouseCode: 'MAIN', transactionDate: 'x', ref: '1' }; PurchaseScanReceive.attach(b); return b._scanReceive.scans.length === 1; }), 'after the check passes the receipt can be saved');

    // turning the mode off asks, then removes the scanned lines; a receipt with no scan is refused
    await page.evaluate(() => { confirmAnswer = false; const c = document.getElementById('tx-scan-receive'); c.checked = false; return PurchaseScanReceive.toggle(c); });
    ok(await page.evaluate(() => PurchaseScanReceive.active() && document.getElementById('tx-scan-receive').checked), 'cancelling the «turn off» question keeps the scans');
    await page.evaluate(() => { txItems = [{ productId: 'pA', qty: 2, price: 50 }]; renderTxItems(); });
    ok(await page.evaluate(() => { try { PurchaseScanReceive.attach({ items: body(), warehouseCode: 'MAIN' }); return false; } catch (e) { return /لم يُمسح/.test(e.message); } }), 'a receipt with no scanned label is refused');
    assert.deepEqual(errors, []); console.log('  ✓ no page errors (ar)');
    await page.close();

    // ── the receiving window: cards per product, price, codes, unlabelled −/+, add, remove, close ──
    {
      const w = await setup(browser, 'ar', 1440);
      await w.page.evaluate(() => {
        window.fmtJ = v => `<span class="amt-cur">EGP</span> <span class="amt-num">${Number(v).toLocaleString('en')}</span>`;
        window.productThumbHtml = () => '<div class="product-thumb"><div class="tx-item-img-fallback">▢</div></div>';
        window.pickerOpened = 0; window.openProductPicker = () => { pickerOpened++; };
        window.adjustTxItemQty = (i, d) => { const it = txItems[i]; const n = Math.max(1, it.qty + d); if (n < PurchaseScanReceive.minimum(it)) return; it.qty = n; renderTxItems(); PurchaseScanReceive.changed(); };
        window.removeTxItem = i => { txItems.splice(i, 1); renderTxItems(); PurchaseScanReceive.changed(); };
        const c = document.getElementById('tx-scan-receive'); c.checked = true; return PurchaseScanReceive.toggle(c);
      });
      ok(await w.page.evaluate(() => { const ws = document.getElementById('psr-ws'); const r = ws.getBoundingClientRect(); return !ws.hidden && r.width === innerWidth && r.height === innerHeight && document.activeElement?.id === 'psr-code' && !!ws.querySelector('[data-ws-empty]:not([hidden])') && document.querySelectorAll('#psr-code').length === 1; }), 'window: full screen, empty state, the scan field focused, one scan field on the page');
      ok(await w.page.evaluate(() => /بانتظار المسحة التالية/.test(document.querySelector('#psr-ws .psr-wsfb.is-idle')?.textContent || '')), 'window: before any scan the result slot waits (same place, no jump later)');
      ok(await w.page.evaluate(() => { const f = document.querySelector('#psr-ws .psr-ws-field').getBoundingClientRect(), r = document.querySelector('#psr-ws .psr-wsfb').getBoundingClientRect(), top = document.querySelector('#psr-ws .psr-ws-top').getBoundingClientRect(), t = document.querySelector('#psr-ws .psr-ws-ttl').getBoundingClientRect(), x = document.querySelector('#psr-ws [data-psr-close]').getBoundingClientRect(); return Math.abs(f.left - r.left) < 1 && Math.abs(f.right - r.right) < 1 && r.top > f.bottom && Math.abs((f.left + f.right) / 2 - (top.left + top.right) / 2) < 2 && Math.abs(t.top + t.height / 2 - (f.top + f.height / 2)) < 6 && Math.abs(x.top + x.height / 2 - (f.top + f.height / 2)) < 6 && top.height < 150; }), 'window: one top bar — title, centred scan field with its result exactly under it, counters + close on the same line');
      const idleH = await w.page.evaluate(() => document.querySelector('#psr-ws .psr-wsfb').getBoundingClientRect().height);
      await w.page.type('#psr-code', 'U-A1'); await w.page.keyboard.press('Enter');
      await w.page.waitForFunction(() => txItems[0]?.qty === 1);
      await scan(w.page, 'U-A2'); await scan(w.page, 'PK-B1');
      const cards = await w.page.evaluate(() => [...document.querySelectorAll('#psr-ws .psr-ws-card')].map(c => ({ key: c.dataset.psrKey, qty: c.querySelector('.psr-ws-qty b').textContent, unit: c.querySelector('.psr-ws-qty small').textContent, price: c.querySelector('.psr-ws-money dd').textContent, total: c.querySelector('.psr-ws-money .is-total dd').textContent, sku: c.querySelector('.psr-ws-sku')?.textContent, chips: c.querySelectorAll('.psr-ws-chip').length })));
      ok(cards.length === 2 && cards[0].key === 'pA' && cards[0].qty === '2' && cards[0].unit === 'قطعتان' && /50/.test(cards[0].price) && /100/.test(cards[0].total) && cards[0].sku === 'SKU-A' && cards[0].chips === 2, 'window: one card per product with its count, code, purchase price and total');
      ok(cards[1].qty === '2' && /PK-000001-1/.test(await w.page.evaluate(() => document.querySelectorAll('#psr-ws .psr-ws-card')[1].textContent)), 'window: a pack scan shows on its product card');
      ok(await w.page.evaluate(() => /مسحة صحيحة/.test(document.querySelector('#psr-ws [data-ws-fb]').textContent) && /4ممسوحة/.test(document.querySelector('#psr-ws .psr-ws-stats').textContent) && /EGP/.test(document.querySelector('#psr-ws .psr-ws-sum').textContent) && /160/.test(document.querySelector('#psr-ws .psr-ws-sum').textContent)), 'window: the result, counters and receipt value (2×50 + 2×30 = 160) are shown');
      ok(await w.page.evaluate(h => { const fb = document.querySelector('#psr-ws .psr-wsfb.is-ok'); return fb && Math.abs(fb.getBoundingClientRect().height - h) < 2 && /Tray B/.test(fb.textContent) && /\+2/.test(fb.querySelector('.psr-wsfb-count').textContent) && fb.querySelector('.psr-wsfb-code').textContent === 'PK-000001-1' && !!fb.querySelector('[data-psr-undo]'); }, idleH), 'window result: product name, «+2 · now 2», the label code (not the raw QR), Undo — same height as the idle slot');
      await w.page.evaluate(() => { currentLang = 'en'; document.documentElement.lang = 'en'; });
      await new Promise(r => setTimeout(r, 50));
      ok(await w.page.evaluate(() => { const t = document.querySelector('#psr-ws .psr-wsfb').textContent; return /Correct scan/.test(t) && /now/.test(t) && !/[\u0600-\u06FF]/.test(t); }), 'window result: switching to English redraws the whole line in English (no mixed languages)');
      await w.page.evaluate(() => { currentLang = 'ar'; document.documentElement.lang = 'ar'; });
      await new Promise(r => setTimeout(r, 50));
      const sameNode = await w.page.evaluate(() => { window._cardA = document.querySelector('#psr-ws [data-psr-key="pB"]'); return true; });
      await scan(w.page, 'U-A3');
      ok(sameNode && await w.page.evaluate(() => document.querySelector('#psr-ws [data-psr-key="pB"]') === window._cardA && txItems[0].qty === 3), 'window: a scan redraws only its own card (the other keeps its node)');
      await w.page.click('#psr-ws [data-psr-key="pA"] [data-psr-loose$=":1"]');
      ok(await w.page.evaluate(() => txItems[0].qty === 4 && /1/.test(document.querySelector('#psr-ws [data-psr-key="pA"] .psr-ws-loose b').textContent) && !document.querySelector('#psr-ws [data-psr-key="pA"] [data-psr-loose$=":-1"]').disabled), 'window: + adds a piece without a label; − becomes available');
      await w.page.click('#psr-ws [data-psr-key="pA"] [data-psr-loose$=":-1"]');
      ok(await w.page.evaluate(() => txItems[0].qty === 3 && document.querySelector('#psr-ws [data-psr-key="pA"] [data-psr-loose$=":-1"]').disabled), 'window: − stops at the scanned pieces');
      ok(await w.page.evaluate(() => { const card = document.querySelector('#psr-ws [data-psr-key="pA"]'); return !card.querySelector('.psr-ws-chip') && /3/.test(card.querySelector('[data-psr-codes]').textContent) && /U-A3/.test(card.querySelector('[data-psr-codes]').textContent); }), 'window: from the third code the codes collapse into one button (count + latest code)');
      ok(await w.page.evaluate(() => { const [a, b] = [...document.querySelectorAll('#psr-ws .psr-ws-card')].map(c => c.getBoundingClientRect().height); return Math.abs(a - b) < 1; }), 'window: cards with 1 and 3 codes have the same height');
      await w.page.click('#psr-ws [data-psr-key="pA"] [data-psr-codes]');
      ok(await w.page.evaluate(() => { const pop = document.getElementById('psr-ws-codes'); return pop && !pop.hidden && pop.querySelectorAll('li').length === 3 && /U-A1/.test(pop.textContent); }), 'window: the button opens the list of every scanned code');
      await w.page.click('#psr-ws-codes [data-psr-chip="0:0"]');
      ok(await w.page.evaluate(() => txItems[0].qty === 2 && txItems[0]._prelabelScans.map(s => s.code).join() === 'U-A2,U-A3' && document.getElementById('psr-ws-codes').hidden && document.querySelectorAll('#psr-ws [data-psr-key="pA"] .psr-ws-chip').length === 2), 'window: removing a code from the list lowers the count; back to 2 chips the list closes');
      await scan(w.page, 'U-A1');
      await w.page.click('#psr-ws [data-psr-key="pA"] [data-psr-codes]');
      await w.page.keyboard.press('Escape');
      ok(await w.page.evaluate(() => document.getElementById('psr-ws-codes').hidden && PurchaseScanReceive.workspaceOpen()), 'window: Escape closes the code list first, not the window');
      await w.page.click('#psr-ws [data-psr-key="pA"] [data-psr-codes]');
      await w.page.mouse.click(700, 800);
      ok(await w.page.evaluate(() => document.getElementById('psr-ws-codes').hidden), 'window: a click elsewhere closes the code list');
      await w.page.click('#psr-ws [data-psr-key="pA"] [data-psr-codes]');
      await w.page.click('#psr-ws-codes [data-psr-chip="0:2"]');
      await scan(w.page, 'PK-B1');
      ok(await w.page.evaluate(() => { const fb = document.querySelector('#psr-ws .psr-wsfb.is-dup'); return fb && /Tray B/.test(fb.textContent) && /PK-000001-1/.test(fb.textContent) && !fb.querySelector('[data-psr-undo]'); }), 'window result: a repeated code names its product and code, no Undo');
      await w.page.evaluate(() => { document.querySelector('[data-ws-board]').scrollTop = 0; });
      await w.page.click('#psr-ws .psr-wsfb [data-psr-goto]');
      ok(await w.page.evaluate(() => document.querySelector('#psr-ws [data-psr-key="pB"]').classList.contains('is-hit')), 'window result: «Show card» marks the product card');
      await scan(w.page, 'U-A1');
      const beforeUndo = await w.page.evaluate(() => txItems[0].qty);
      await w.page.click('#psr-ws .psr-wsfb [data-psr-undo]');
      ok(await w.page.evaluate(n => txItems[0].qty === n - 1 && !txItems[0]._prelabelScans.some(s => s.code === 'U-A1'), beforeUndo), 'window result: «Undo» removes exactly the piece that scan added');
      await scan(w.page, 'U-A1');
      await w.page.click('#psr-ws .psr-ws-addtile');
      ok(await w.page.evaluate(() => pickerOpened === 1), 'window: «Add item» opens the product list');
      await w.page.hover('#psr-ws [data-psr-key="pB"]');
      await w.page.click('#psr-ws [data-psr-key="pB"] [data-psr-remove]');
      ok(await w.page.evaluate(() => txItems.length === 1 && !document.querySelector('#psr-ws [data-psr-key="pB"]')), 'window: × removes a product (after asking when it has scans)');
      // many products: the row holds as many cards as fit, and a scan scrolls to its card
      await w.page.evaluate(() => {
        for (let i = 0; i < 22; i++) { const id = 'pX' + i; products.push({ _id: id, code: 'SKU-X' + i, name: 'Product number ' + i, buyPrice: 10 + i }); txItems.push({ productId: id, qty: 1, price: 10 + i }); }
        products.push({ _id: 'pZ', code: 'SKU-Z', name: 'Last product', buyPrice: 99 }); txItems.push({ productId: 'pZ', qty: 1, price: 99 });
        labels['U-Z1'] = { unitId: 'f'.repeat(23) + '1', productId: 'pZ', sku: 'SKU-Z', state: 'unused', printCount: 1, manualCode: 'U-Z1', batchId: 'b9' };
        renderTxItems(); document.querySelector('[data-ws-board]').scrollTop = 0;
        document.querySelectorAll('#psr-ws .is-hit').forEach(c => c.classList.remove('is-hit')); // a scan ring from the previous step
      });
      const cols = await w.page.evaluate(() => { const g = document.querySelector('#psr-ws [data-ws-grid]'); const cards = [...g.children]; const top = cards[0].getBoundingClientRect().top; const row = cards.filter(c => Math.abs(c.getBoundingClientRect().top - top) < 2); const gr = g.getBoundingClientRect(); const used = Math.max(...row.map(c => c.getBoundingClientRect().right)) - Math.min(...row.map(c => c.getBoundingClientRect().left)); return { n: row.length, width: row[0].getBoundingClientRect().width, spare: gr.width - used, heights: new Set(cards.filter(c => c.matches('.psr-ws-card')).map(c => Math.round(c.getBoundingClientRect().height))).size }; });
      ok(cols.n >= 5 && cols.width >= 262 && cols.spare < 2 && cols.heights === 1, `window: ${cols.n} cards per row at 1440 (≥262px each), the row uses the full width, every card the same height`);
      await scan(w.page, 'U-Z1');
      await new Promise(r => setTimeout(r, 700));
      ok(await w.page.evaluate(() => { const card = document.querySelector('#psr-ws [data-psr-key="pZ"]'), b = document.querySelector('[data-ws-board]').getBoundingClientRect(), c = card.getBoundingClientRect(); return card.classList.contains('is-hit') && c.top >= b.top - 1 && c.bottom <= b.bottom + 1 && document.querySelector('[data-ws-board]').scrollTop > 0; }), 'window: scanning a product further down scrolls its card into view and marks it');
      ok(await w.page.evaluate(() => /\+1/.test(document.querySelector('#psr-ws [data-psr-key="pZ"] .psr-ws-burst')?.textContent || '')), 'window: the scanned card shows «+1» on its photo');
      await w.page.screenshot({ path: path.resolve(__dirname, '../../../artifacts/purchase-scan-ws-ar-1440-many.png') });
      await w.page.evaluate(() => { const b = document.querySelector('[data-ws-board]'); b.scrollTop = b.scrollHeight; });
      await new Promise(r => setTimeout(r, 300));
      const keep = await w.page.evaluate(() => document.querySelector('[data-ws-board]').scrollTop);
      await w.page.click('#psr-ws [data-psr-key="pX21"] [data-psr-loose$=":1"]');
      await w.page.click('#psr-ws [data-psr-key="pX21"] [data-psr-loose$=":1"]');
      ok(await w.page.evaluate(k => { const b = document.querySelector('[data-ws-board]'); return k > 200 && Math.abs(b.scrollTop - k) < 2 && txItems.find(i => i.productId === 'pX21').qty === 3 && document.activeElement?.closest('[data-psr-key]')?.dataset.psrKey === 'pX21' && document.activeElement.matches('[data-psr-loose$=":1"]'); }, keep), 'window: «+» on a lower card keeps the scroll position and the focus (it jumped to the top)');
      await w.page.evaluate(() => { txItems.splice(1); products.splice(2); renderTxItems(); });
      await w.page.setViewport({ width: 2057, height: 900 });
      ok(await w.page.evaluate(() => { const g = document.querySelector('#psr-ws [data-ws-grid]'); const r = g.getBoundingClientRect(); return r.width > 1950 && getComputedStyle(g).gridTemplateColumns.split(' ').length >= 7; }), 'window at 2057px: the grid spans the full width with 7+ columns');
      await w.page.setViewport({ width: 1440, height: 900 });
      await w.page.screenshot({ path: path.resolve(__dirname, '../../../artifacts/purchase-scan-ws-ar-1440.png') });
      await w.page.keyboard.press('Escape');
      ok(await w.page.evaluate(() => !PurchaseScanReceive.workspaceOpen() && document.getElementById('psr-ws').hidden && !document.documentElement.classList.contains('psr-ws-open') && PurchaseScanReceive.active() && txItems.length === 1), 'Escape closes the window; the lines stay on the invoice');
      await w.page.click('#tx-purchase-scanner [data-psr-open]');
      ok(await w.page.evaluate(() => PurchaseScanReceive.workspaceOpen() && document.querySelectorAll('#psr-ws .psr-ws-card').length === 1), '«Open receiving window» brings it back with the same cards');
      await w.page.click('#psr-ws [data-psr-done]');
      ok(await w.page.evaluate(() => !PurchaseScanReceive.workspaceOpen()), '«Done — review the invoice» closes it');
      await w.page.evaluate(() => { const c = document.getElementById('tx-scan-receive'); PurchaseScanReceive.openWorkspace(); c.checked = false; return PurchaseScanReceive.toggle(c); });
      ok(await w.page.evaluate(() => document.getElementById('psr-ws').hidden && !PurchaseScanReceive.active()), 'turning scan mode off closes the window');
      assert.deepEqual(w.errors, []); console.log('  ✓ no page errors (window ar)');
      await w.page.close();
      const m = await setup(browser, 'en', 390);
      await m.page.evaluate(() => { window.fmtJ = v => 'EGP ' + v; document.body.classList.add('dark-mode'); const c = document.getElementById('tx-scan-receive'); c.checked = true; return PurchaseScanReceive.toggle(c); });
      await scan(m.page, 'U-A1'); await scan(m.page, 'PK-B1');
      ok(await m.page.evaluate(() => { const ws = document.getElementById('psr-ws'); const over = [...ws.querySelectorAll('*')].some(el => { const r = el.getBoundingClientRect(); return r.width && (r.right > innerWidth + 1 || r.left < -1); }); return !over && /Receive purchase by scanning/.test(ws.textContent) && /units/.test(ws.textContent) && document.querySelectorAll('#psr-ws .psr-ws-card').length === 2; }), 'window in English at 390px: two cards, nothing spills off screen');
      await m.page.screenshot({ path: path.resolve(__dirname, '../../../artifacts/purchase-scan-ws-en-390-dark.png') });
      assert.deepEqual(m.errors, []); console.log('  ✓ no page errors (window en)');
      await m.page.close();
    }

    // English + phone width: the panel fits and reads left to right
    const en = await setup(browser, 'en', 390);
    await en.page.evaluate(() => { const c = document.getElementById('tx-scan-receive'); c.checked = true; return PurchaseScanReceive.toggle(c); });
    await en.page.evaluate(() => PurchaseScanReceive.closeWorkspace());
    await scan(en.page, 'U-A1'); await scan(en.page, 'NOPE');
    const layout = await en.page.evaluate(() => ({ over: document.documentElement.scrollWidth - innerWidth, txt: document.getElementById('tx-purchase-scanner').textContent }));
    ok(layout.over <= 0 && /Scanner ready/.test(layout.txt) && /Unknown code/.test(layout.txt), 'English at 390px: no horizontal overflow, English messages');
    await en.page.screenshot({ path: path.resolve(__dirname, '../../../artifacts/purchase-scan-receive-en-390.png'), fullPage: true });
    assert.deepEqual(en.errors, []); console.log('  ✓ no page errors (en)');
    console.log('PASS purchase-scan-receive');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
