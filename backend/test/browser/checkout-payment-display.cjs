/* «اختار العميل» — the method the customer chose at Shopify checkout, on the invoice page, the invoice
   window and the Shopify quick view (#3345 shape: two failed card attempts, then COD). Shipped index.html, API mocked. */
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const root = path.resolve(__dirname, '../../..'), PUB = path.join(root, 'frontend/public');
const out = path.join(root, 'artifacts/checkout-payment'); fs.mkdirSync(out, { recursive: true });
let checks = 0;
const ok = (v, m) => { assert.ok(v, m); checks++; };

const PAYMOB = 'Paymob - Native Checkout for Debit/Credit Cards';
const cod = { gateway: 'Cash on Delivery (COD)', kind: 'cod', source: 'transactions', status: 'pending', card: null, test: false,
  tried: [{ gateway: PAYMOB, kind: 'card', attempts: 2, test: true }], namesKey: PAYMOB + '|Cash on Delivery (COD)', readAt: '2026-12-10T10:00:00Z' };
const insta = { gateway: 'Pay INSTAPAY → Get 50% OFF Free Shipping', kind: 'instapay', source: 'gateway-names', status: '', card: null, test: false, tried: [], namesKey: 'x', readAt: '2026-12-10T10:00:00Z' };
const sale = { _id: 'tx-3345', type: 'مبيعات', ref: '3345', client: 'هبة محمد', phone: '01001234567', date: '2026-12-02', createdAt: '2026-12-02T14:00:00Z',
  items: [{ code: '24', name: 'Twist Basket', qty: 1, price: 2539, total: 2539, lineId: 'a' }], itemsTotal: 2539, total: 2659, discount: 0, shipCost: 120,
  deposit: 0, remaining: 2659, payStatus: 'معلق', payment: 'كاش', shipCo: 'Bosta', pickupStatus: 'Pending', employee: 'Souliahome', source: 'shopify',
  shopifyOrderId: '7300452188461', checkoutPayment: cod, _fullyHydrated: true };
const order = { _id: 'so-3352', shopifyId: '7302272221485', ref: '3352', client: 'سارة علي', phone: '01011112222', status: 'pending', total: 770, itemsTotal: 650, shipCost: 120,
  discount: 0, items: [{ code: '24', name: 'Twist Basket', qty: 1, price: 650 }], depositReceipts: [], createdAt: '2026-12-03T14:45:00Z', shopifyCreatedAt: '2026-12-03T16:45:00+02:00',
  checkoutPayment: { ...insta, source: 'transactions', status: 'pending', tried: [{ gateway: PAYMOB, kind: 'card', attempts: 2, test: false }] } };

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
      if (url.origin === 'http://soulia.test' && /\.(js|css|svg|png)$/.test(url.pathname) && fs.existsSync(local)) {
        const type = url.pathname.endsWith('.css') ? 'text/css' : url.pathname.endsWith('.js') ? 'text/javascript' : url.pathname.endsWith('.svg') ? 'image/svg+xml' : 'image/png';
        return request.respond({ status: 200, contentType: type, body: fs.readFileSync(local) });
      }
      if (/\/transactions\/tx-3345$/.test(url.pathname)) return request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(sale) });
      if (request.resourceType() === 'script') return request.respond({ status: 200, contentType: 'text/javascript', body: 'window.Chart=class{static register(){} destroy(){}};window.XLSX={utils:{}};window.io=()=>({on(){},emit(){},disconnect(){}});' });
      return request.respond({ status: 200, contentType: 'application/json', body: '[]' });
    });
    await page.goto('http://soulia.test/', { waitUntil: 'domcontentloaded' });
    const boot = lang => page.evaluate((d, o, lang) => {
      currentUser = { _id: 'u-admin', role: 'admin', perms: [], name: 'Souliahome' }; currentLang = lang; document.documentElement.dir = document.body.dir = lang === 'ar' ? 'rtl' : 'ltr'; document.documentElement.lang = lang;
      transactions = [d]; _shopifyOrders = [o];
      document.querySelector('#app').style.display = ''; document.querySelector('#login-page').style.display = 'none'; document.querySelector('#splash-screen')?.remove();
    }, sale, order, lang);

    for (const [lang, dark] of [['ar', false], ['en', true]]) {
      await boot(lang);
      await page.evaluate(d => document.body.classList.toggle('dark-mode', d), dark);
      const ar = lang === 'ar';

      // 1. Invoice page — payment card.
      await page.evaluate(() => { window._invoiceViewTxId = 'tx-3345'; navigateTo('invoice-view', { updateHash: false }); renderInvoiceViewPage(); });
      await page.waitForSelector('#inv-view-content .ckp-kv');
      const row = await page.$eval('#inv-view-content .ckp-kv', n => ({ text: n.textContent.replace(/\s+/g, ' '), w: n.scrollWidth - n.clientWidth }));
      ok(ar ? /اختار العميل/.test(row.text) && /الدفع عند الاستلام/.test(row.text) : /Customer chose/.test(row.text) && /Cash on delivery/.test(row.text), `${lang} page: COD named`);
      ok(!/Cash on Delivery \(COD\)/.test(row.text) && /Cash on Delivery \(COD\)/.test(await page.$eval('#inv-view-content .ckp', n => n.title)), `${lang} page: Shopify's wording only in the tooltip`);
      ok(await page.$eval('#inv-view-content .ckp-kv', n => n.getBoundingClientRect().height < 60), `${lang} page: compact row`);
      ok(ar ? /جرّب قبلها: بطاقة بنكية/.test(row.text) && !/تجريبية|محاولتان/.test(row.text) : /Tried first: Bank card/.test(row.text) && !/attempts|test/.test(row.text), `${lang} page: failed card attempts stated, not chosen`);
      ok(row.w <= 0, `${lang} page: row does not overflow`);
      // The vault / sale payment field is untouched: COD is not printed as a deposit or money in hand.
      const card = await page.$eval('#inv-view-content .ckp-kv', n => n.closest('.inv2-card').textContent);
      ok(!/Paid online|مدفوع إلكترونيًا/.test(card), `${lang} page: no «paid online» claim`);
      const payCard = await page.evaluateHandle(() => document.querySelector('#inv-view-content .ckp-kv').closest('.inv2-card'));
      const cardBox = await payCard.evaluate(n => { const r = n.getBoundingClientRect(), b = n.querySelector('.ckp').getBoundingClientRect(); return { inside: b.left >= r.left - 0.5 && b.right <= r.right + 0.5 }; });
      ok(cardBox.inside, `${lang} page: the method block stays inside its card`);
      await payCard.asElement().screenshot({ path: path.join(out, `invoice-card-${lang}${dark ? '-dark' : ''}.png`) });

      // 2. Invoice window — meta chip.
      await page.evaluate(() => showInvoiceDetail('tx-3345'));
      await page.waitForSelector('#inv-detail-content .ckp-chip', { timeout: 8000 });
      const chip = await page.$eval('#inv-detail-content .ckp-chip', n => n.textContent.replace(/\s+/g, ' '));
      ok(ar ? /الدفع عند الاستلام/.test(chip) : /Cash on delivery/.test(chip), `${lang} window: COD chip`);
      await page.screenshot({ path: path.join(out, `invoice-window-${lang}${dark ? '-dark' : ''}.png`) });
      await page.evaluate(() => { try { closeInvoiceDetail?.(); } catch { /* */ } document.querySelector('#inv-detail-overlay')?.classList.remove('active'); });

      // 3. Shopify quick view — pending order chose InstaPay after card attempts.
      await page.evaluate(() => openSpOrderPeek('so-3352'));
      await page.waitForSelector('#sp-peek .sp-pk-ckp', { timeout: 8000 });
      const pk = await page.$eval('#sp-peek .sp-pk-ckp', n => ({ text: n.textContent.replace(/\s+/g, ' '), w: n.scrollWidth - n.clientWidth, img: !!n.querySelector('img,svg') }));
      ok(/InstaPay/.test(pk.text) && (ar ? /جرّب قبلها/.test(pk.text) : /Tried first/.test(pk.text)), `${lang} peek: InstaPay chosen, card attempt stated`);
      ok(pk.img && pk.w <= 0, `${lang} peek: icon, no overflow`);
      await (await page.$('#sp-peek')).screenshot({ path: path.join(out, `peek-${lang}${dark ? '-dark' : ''}.png`) });
      await page.evaluate(() => { try { closeSpOrderPeek(); } catch { /* */ } });
    }

    // 4. Labels for every method, and nothing drawn without a method.
    const labels = await page.evaluate(() => [
      _checkoutPayLabel({ gateway: 'VodafoneCach', kind: 'wallet' }, false),
      _checkoutPayLabel({ gateway: 'Paymob', kind: 'card', card: { brand: 'Visa', last4: '0250' } }, false),
      _checkoutPayLabel({ gateway: 'manual', kind: 'manual' }, true),
      _checkoutPayHtml(null), _checkoutPayHtml({ gateway: '' }),
      _checkoutPayHtml({ gateway: '<img src=x onerror=alert(1)>', kind: 'other' }),
    ]);
    ok(labels[0] === 'فودافون كاش' && labels[1] === 'بطاقة Visa' && labels[2] === 'Manual', 'labels: wallet, card, manual');
    ok(labels[3] === '' && labels[4] === '', 'nothing drawn without a method');
    ok(!/<img src=x/.test(labels[5]), 'gateway text is escaped');

    ok(errors.length === 0, 'no page errors: ' + errors.join(' | '));
    console.log(`checkout-payment-display: ${checks} checks passed`);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
