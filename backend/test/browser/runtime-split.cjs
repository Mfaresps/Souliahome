/**
 * The SERVED app (frontend/runtime — build-runtime.cjs splits index.html into app-core + parts loaded on demand).
 * Code after the «Shopify Orders» marker and the invoice renderers live in lazy parts; shared code calling them gets a
 * promise stand-in (or nothing). Dec 4, 2026: the paid-online helpers sat in the Shopify part and the invoice page /
 * quick view timeline broke only in this build. Run `node frontend/scripts/build-runtime.cjs` first.
 */
const fs = require('fs'), path = require('path');
const puppeteer = require('puppeteer');
const RT = path.resolve(__dirname, '../../../frontend/runtime'), PUB = path.resolve(__dirname, '../../../frontend/public');
(async () => {
  const b = await puppeteer.launch(); const page = await b.newPage(); await page.setViewport({ width: 1440, height: 1000 });
  await page.setRequestInterception(true);
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  const served = [];
  page.on('request', (req) => {
    const u = new URL(req.url());
    if (u.origin === 'http://soulia.test' && u.pathname === '/') return req.respond({ status: 200, contentType: 'text/html', body: fs.readFileSync(path.join(RT, 'index.html')) });
    if (u.pathname === '/config.js') return req.respond({ status: 200, contentType: 'text/javascript', body: 'window.__ENV__={API_BASE_URL:""};' });
    const rel = u.pathname.slice(1);
    for (const dir of [RT, PUB]) if (rel && /\.(js|css|svg|png|webp)$/.test(rel) && fs.existsSync(path.join(dir, rel))) {
      served.push(rel);
      const t = rel.endsWith('.css') ? 'text/css' : rel.endsWith('.svg') ? 'image/svg+xml' : /\.(png|webp)$/.test(rel) ? 'image/png' : 'text/javascript';
      return req.respond({ status: 200, contentType: t, body: fs.readFileSync(path.join(dir, rel)) });
    }
    if (u.pathname.startsWith('/api/')) return req.respond({ status: 200, contentType: 'application/json', body: u.pathname.includes('/identities') ? '{"lines":[]}' : u.pathname.includes('/shopify/orders/detail/') ? 'null' : u.pathname.includes('/transactions/') ? 'null' : '[]' });
    if (req.resourceType() === 'script') return req.respond({ status: 200, contentType: 'text/javascript', body: 'window.Chart=class{static register(){} destroy(){}};window.XLSX={utils:{}};window.io=()=>({on(){},emit(){},disconnect(){}});' });
    req.respond({ status: 200, body: '' });
  });
  await page.goto('http://soulia.test/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window._isPaymobPaidTx === 'function', { timeout: 20000 });
  await new Promise((r) => setTimeout(r, 1500));
  const out = await page.evaluate(async () => {
    currentUser = { _id: 'a1', name: 'Admin', username: 'admin', role: 'admin', perms: [] }; currentLang = 'ar';
    qs('#login-page').style.display = 'none'; qs('#app').style.display = ''; qs('#splash-screen')?.remove();
    const res = { split: !!window.__SOULIA_SPLIT_SHOPIFY__, shopifyLoaded: !!window.__SOULIA_SHOPIFY_LOADED__, invoicePartLoaded: typeof buildOrderTimelineSection === 'function' };
    const tx = { _id: '6b11b4cc8aeb3165982285ff', type: 'مبيعات', ref: '3354', client: 'Mohammed Fares', total: 430, deposit: 430, remaining: 0, depMethod: 'Paymob', date: '2026-12-03', createdAt: '2026-12-03T18:50:00Z',
      shopifyOrderId: '7302631194925', deposits: [{ id: 'dr_pm_1', receiptId: 'dr_pm_1', source: 'deposit-receipt', amount: 430, method: 'Paymob', date: '2026-12-03T18:49:00Z' }],
      depositReceipts: [{ id: 'dr_pm_1', amount: 430, method: 'Paymob', source: 'paymob', reviewedAt: '2026-12-03T18:49:00Z', paymob: { sourceType: 'wallet' } }], items: [{ name: 'X', qty: 1, price: 310, total: 310 }], _fullyHydrated: true };
    res.helpers = { isPaymob: _isPaymobPaidTx(tx), tag: typeof _paidOnlineTagHtml(), has: _txHasPaymob(tx), way: _onlinePayWayLabel(tx) };
    await window.souliaLibraryReady('shopifyOrders');
    { const o0 = { _id: 'o0', ref: '1', shopifyId: '9', status: 'pending', total: 100, shopifyCreatedAt: '2026-12-03T18:28:00Z', depositReceipts: [] };
      res.freshFirst = /is-loading/.test(_spPeekTimelineHtml(o0)) ? 'placeholder' : 'other';
      await new Promise((r) => setTimeout(r, 2500));
      res.freshAfter = /ord-timeline/.test(_spPeekTimelineHtml(o0)) ? 'timeline' : 'missing'; }
    transactions = [tx];
    document.querySelectorAll('.page').forEach((p) => p.classList.remove('active')); qs('#page-invoice-view').classList.add('active'); currentPage = 'invoice-view';
    window._invoiceViewTxId = tx._id; window._invoiceViewRef = tx.ref;
    await renderInvoiceViewPage(); await new Promise((r) => setTimeout(r, 800));
    const w = qs('#inv-view-content');
    res.invoice = { timeline: !!w.querySelector('.ord-timeline'), titles: [...w.querySelectorAll('.ord-tl-title')].map((x) => x.textContent.trim()), tabs: [...w.querySelectorAll('.inv2-log-tab')].map((x) => x.dataset.logTab), promise: /object Promise/.test(w.textContent) };
    // Quick view: load the Shopify part, then draw the timeline (the invoice part is already in after the invoice page).
    await window.souliaLibraryReady('shopifyOrders');
    const order = { _id: 'o1', ref: '3354', shopifyId: '1', status: 'pending', total: 430, shopifyCreatedAt: '2026-12-03T18:28:00Z', depositReceipts: [{ id: 'r1', status: 'معلق', amount: 200, method: 'كاش', submittedAt: '2026-12-03T19:00:00Z' }] };
    res.peekTimeline = /ord-timeline/.test(_spPeekTimelineHtml(order));
    return res;
  });
  let fail = 0; const ok = (cond, name) => { console.log((cond ? '  ✓ ' : '✗ ') + name); if (!cond) fail++; };
  ok(out.split, 'the served app is the split build (app-core + parts loaded on demand)');
  ok(out.helpers.isPaymob === true && out.helpers.tag === 'string' && out.helpers.has === true && out.helpers.way === 'محفظة إلكترونية',
    'paid-online helpers answer in the shared part (no promise stand-in before the Shopify part loads)');
  ok(out.freshFirst === 'placeholder' && out.freshAfter === 'timeline', 'quick view: «مسار الطلب» loads its builder from the invoice part on a fresh Shopify page');
  ok(out.invoice.timeline && out.invoice.titles.includes('الدفع الإلكتروني عبر Paymob') && out.invoice.tabs.includes('paymob') && !out.invoice.promise,
    'invoice page: the timeline, the «سجل Paymob» tab, and no «[object Promise]»');
  ok(out.peekTimeline, 'quick view timeline once both parts are in');
  ok(errors.length === 0, 'no page errors' + (errors.length ? ' — ' + errors.slice(0, 3).join(' | ') : ''));
  console.log(fail ? `${fail} check(s) FAILED` : 'runtime split: all checks passed');
  await b.close(); process.exit(fail ? 1 : 0);
})();
