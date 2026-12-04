const fs = require('fs'), path = require('path');
const puppeteer = require(require.resolve('puppeteer', { paths: [require('path').resolve(__dirname, '../..')] }));
const PUB = path.resolve(__dirname, '../../../frontend/public');
const html = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
(async () => {
  const b = await puppeteer.launch(); const page = await b.newPage(); await page.setViewport({ width: 1440, height: 1000 });
  await page.setRequestInterception(true);
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (req) => {
    const u = new URL(req.url());
    if (u.origin === 'http://soulia.test' && u.pathname === '/') return req.respond({ status: 200, contentType: 'text/html', body: html });
    if (u.pathname === '/config.js') return req.respond({ status: 200, contentType: 'text/javascript', body: 'window.__ENV__={API_BASE_URL:""};' });
    if (/\.(js|css|svg|png)$/.test(u.pathname) && fs.existsSync(path.join(PUB, u.pathname.slice(1)))) {
      const t = u.pathname.endsWith('.css') ? 'text/css' : u.pathname.endsWith('.svg') ? 'image/svg+xml' : u.pathname.endsWith('.png') ? 'image/png' : 'text/javascript';
      return req.respond({ status: 200, contentType: t, body: fs.readFileSync(path.join(PUB, u.pathname.slice(1))) });
    }
    if (u.pathname.startsWith('/api/')) return req.respond({ status: 200, contentType: 'application/json', body: u.pathname.includes('/identities') ? JSON.stringify({transactionId:decodeURIComponent(u.pathname.split('/').slice(-2,-1)[0]),lines:[]}) : u.pathname.includes('/transactions/') ? 'null' : '[]' });
    if (req.resourceType() === 'script') return req.respond({ status: 200, contentType: 'text/javascript', body: 'window.Chart=class{static register(){} destroy(){}};window.XLSX={utils:{}};window.io=()=>({on(){},emit(){},disconnect(){}});' });
    req.respond({ status: 200, body: '' });
  });
  await page.goto('http://soulia.test/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.SouliaPaymob, { timeout: 20000 });
  await new Promise((r) => setTimeout(r, 1500));
  const lang = process.argv[2] || 'ar';
  const out = await page.evaluate(async (lang) => {
    currentUser = { _id: 'a1', name: 'Admin', username: 'admin', role: 'admin', perms: [] };
    currentLang = lang; document.documentElement.dir = lang === 'en' ? 'ltr' : 'rtl';
    qs('#login-page').style.display = 'none'; qs('#app').style.display = ''; qs('#splash-screen')?.remove();
    const pm = { transactionId: '587541800', paymobOrderId: '669465151', paymentId: 'rI9ew', sourceType: 'wallet', masked: '010•••••575', paidAt: '2026-12-03T20:28:16', valueDate: '2026-12-06', paidAmount: 430, feeTotal: 16.91 };
    const rcpt = { id: 'dr_pm_587541800', status: 'معتمد', amount: 430, method: 'Paymob', source: 'paymob', paymob: pm, vaultEntryId: 'v', vaultTxNo: 'SAL-1454' };
    const items = [{ productId: 'p1', code: 'CUR-CUS-SAN-01', name: 'CURLA CUSHION -Sandy', qty: 1, price: 310, total: 310 }];
    const tx = { _id: '6b11b4cc8aeb3165982285ff', type: 'مبيعات', ref: '3354', client: 'Mohammed Fares', phone: '01008835575', date: '2026-12-03', createdAt: '2026-12-03T18:30:00Z',
      total: 430, itemsTotal: 310, shipCost: 120, discount: 0, deposit: 430, initialDeposit: 430, remaining: 0, payStatus: 'مكتمل', depMethod: 'Paymob', payment: 'Paymob',
      deposits: [{ id: rcpt.id, amount: 430, method: 'Paymob', note: 'مدفوع إلكترونيًا عبر Paymob (مؤكَّد من Paymob)', source: 'deposit-receipt', receiptId: rcpt.id, vaultTxNo: 'SAL-1454', date: '2026-12-03T20:49:00Z' }],
      depositReceipts: [{ id: rcpt.id, amount: 430, method: 'Paymob', source: 'paymob', paymob: pm, vaultTxNo: 'SAL-1454', reviewedBy: 'Paymob', submittedBy: 'Paymob' }],
      items, source: 'shopify', shopifyOrderId: '7302631194925', shipCo: 'Bosta', carrierCode: 'bosta', shippingAddress: 'House 16', shippingCity: 'Sharqia' };
    tx._fullyHydrated = true; transactions = [tx]; window.transactions = transactions;
    const res = {};
    const grab = (sel) => { const el = document.querySelector(sel); return el ? (el.innerText||el.textContent).replace(/\s+/g, ' ').trim() : '(none)'; };
    // invoice page
    try { document.querySelectorAll('.page').forEach((p) => p.classList.remove('active')); qs('#page-invoice-view').classList.add('active'); currentPage = 'invoice-view';
      window._invoiceViewTxId = tx._id; window._invoiceViewRef = tx.ref; renderInvoiceViewPage(); await new Promise((r) => setTimeout(r, 400)); res.invoicePage = grab('#page-invoice-view'); } catch (e) { res.invoicePage = 'ERR ' + e.message; }
    // invoice window
    try { showInvoiceDetail(tx._id); await new Promise((r) => setTimeout(r, 400)); await new Promise((r) => setTimeout(r, 900)); res.invoiceWindow = grab('#inv-detail-content'); try { closeInvoiceDetail?.(); } catch (_) {} } catch (e) { res.invoiceWindow = 'ERR ' + e.message; }
    // print
    try { const h = buildInvoiceHtml(tx); const d = document.createElement('div'); d.innerHTML = h; res.print = d.innerText.replace(/\s+/g, ' ').trim(); } catch (e) { res.print = 'ERR ' + e.message; }
    // invoice image (capture canvas text)
    try { const texts = []; const orig = CanvasRenderingContext2D.prototype.fillText; CanvasRenderingContext2D.prototype.fillText = function (t, ...a) { texts.push(String(t)); return orig.call(this, t, ...a); };
      await buildCompactInvoiceCanvas(tx); CanvasRenderingContext2D.prototype.fillText = orig; res.image = texts.join(' | '); } catch (e) { res.image = 'ERR ' + e.message; }
    // pending Shopify order (edit window + customer order summary)
    const order = { _id: 'o3354', ref: '3354', client: 'Mohammed Fares', phone: '01008835575', status: 'pending', total: 430, itemsTotal: 310, shipCost: 120, items, depositAmount: 430, depositMethod: 'Paymob',
      depositReceipts: [rcpt], paymob: { status: 'booked' }, shopifyCreatedAt: '2026-12-03T18:28:18Z', shopifyId: '7302631194925' };
    _shopifyOrders = [order];
    try { await editShopifyOrder('o3354'); await new Promise((r) => setTimeout(r, 700)); res.edit = grab('#shopify-edit-modal'); document.getElementById('shopify-edit-modal')?.remove(); } catch (e) { res.edit = 'ERR ' + e.message; }
    try { const s = window.SouliaClients?.orderSummary ? SouliaClients.orderSummary({ ...tx, kind: 'tx' }) : '(no fn)'; const d = document.createElement('div'); d.innerHTML = typeof s === 'string' ? s : JSON.stringify(s); res.clientSummary = d.innerText.replace(/\s+/g, ' ').trim(); } catch (e) { res.clientSummary = 'ERR ' + e.message; }
    try { res.status = _spConfirmationStatus(order); res.statusLabel = _spConfirmationStatusLabel(res.status); } catch (e) { res.status = 'ERR ' + e.message; }
    const way = (sourceType, cardBrand) => _onlinePayWayLabel({ depositReceipts: [{ source: 'paymob', paymob: { sourceType, cardBrand } }] }, lang === 'en');
    res.ways = [way('wallet'), way('card', 'VISA'), way('card', 'MasterCard'), way('card', ''), way('valu'), way('')].join('|');
    return res;
  }, lang);
  const en = lang === 'en';
  let fail = 0; const ok = (name, cond) => { console.log((cond ? 'PASS ' : 'FAIL ') + lang + ' · ' + name); if (!cond) fail++; };
  const has = (k, re) => re.test(String(out[k] || ''));
  ok('invoice page: paid row names Paymob', has('invoicePage', en ? /Paid · Paymob 430/ : /المدفوع · Paymob 430/));
  ok('invoice page: fully paid, not «collected»', has('invoicePage', en ? /Fully paid/ : /مدفوع بالكامل/) && !has('invoicePage', en ? /Fully collected/ : /تم التحصيل بالكامل/));
  ok('invoice page: timeline says paid online via Paymob', has('invoicePage', en ? /Paid online via Paymob/ : /الدفع الإلكتروني عبر Paymob/));
  ok('invoice page: payment card says paid online', has('invoicePage', en ? /Paid online/ : /مدفوع إلكترونيًا/));
  ok('invoice page: no «deposit» wording', !has('invoicePage', en ? /Deposit|deposit/ : /عربون/));
  ok('invoice window: paid online · Paymob', has('invoiceWindow', en ? /Paid online · Paymob EGP 430/ : /مدفوع إلكترونيًا · Paymob EGP 430/) && !has('invoiceWindow', en ? /Deposit/ : /عربون/));
  // Customer copies (print + image): «أونلاين» and, small, the way paid — never the gateway's name.
  ok('print: online · mobile wallet, fully paid, no «Paymob»', has('print', /430 EGP\s*أونلاين · محفظة إلكترونية/) && has('print', /مدفوعة بالكامل/) && !has('print', /Paymob/));
  ok('image: paid · online, the way paid in small text, remaining fully paid, no «Paymob»',
    has('image', en ? /Paid · Online \| 430 EGP \| Mobile wallet \| Remaining \| Fully paid/ : /المدفوع · أونلاين \| 430 EGP \| محفظة إلكترونية \| المتبقي \| مدفوع بالكامل/)
      && !has('image', /Paymob/) && !has('image', en ? /Deposit/ : /عربون/));
  ok('the way paid follows the case (wallet / Visa / Mastercard / unknown card / other)', out.ways === (en
    ? 'Mobile wallet|Visa card|Mastercard card|Bank card|valU|'
    : 'محفظة إلكترونية|بطاقة Visa|بطاقة Mastercard|بطاقة بنكية|valU|'));
  ok('edit window: paid · Paymob and fully paid', has('edit', en ? /Paid · Paymob/ : /المدفوع · Paymob/) && has('edit', en ? /[Ff]ully paid/ : /مدفوع بالكامل/));
  ok('Shopify status: fully paid, not deposit paid', out.status === 'fully-paid' && /^(Fully Paid|مدفوع بالكامل)$/.test(out.statusLabel));
  ok('no page errors', errors.length === 0);
  if (errors.length) console.log(errors.slice(0, 5));
  await b.close(); process.exit(fail ? 1 : 0);

})();
