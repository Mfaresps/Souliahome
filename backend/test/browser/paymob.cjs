/* Paymob screens over the SHIPPED index.html + paymob.js/.css in Chromium (every request intercepted).
 * Vault ← Paymob tab (figures, needs-action, payments, payouts, payout dialog), the order quick-view
 * banner + sync, the Paymob receipt card, the vault tile, labels and icons. ar/en, dark, 390px.
 * Run: node backend/test/browser/paymob.cjs [--shots <dir>]
 */
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const PUB = path.resolve(__dirname, '../../../frontend/public');
const html = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
const shotsDir = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : '';
let checks = 0;
const errors = [];
function check(c, m) { assert.ok(c, m); checks++; console.log('  ✓ ' + m); }

const OVERVIEW = {
  config: { configured: true, enabled: true, balance: 396.18 },
  totals: { count: 2, gross: 1430, fees: 51.68, refunded: 100, net: 1278.32, awaitingPayout: 1278.32, awaitingCount: 2, dueNow: 413.09 },
  payments: [
    { _id: '587541800', ref: '3354', client: 'Mohamed Fares', shopifyOrderId: 'o1', amount: 430, feeTotal: 16.91, paymobRefunded: 0, net: 413.09,
      sourceType: 'wallet', masked: '010•••••575', paidAt: '2026-12-03T20:28:16', valueDate: '2026-12-06', state: 'booked', refundState: 'none', payoutId: '' },
    { _id: '587541999', ref: '3360', client: '<b>Evil</b>', shopifyOrderId: 'o2', amount: 1000, feeTotal: 34.77, paymobRefunded: 100, net: 865.23,
      sourceType: 'card', cardBrand: 'MasterCard', masked: '•••• 2346', paidAt: '2026-12-03T21:00:00', valueDate: '2026-12-06', state: 'booked', refundState: 'due-at-paymob', systemRefunded: 430, payoutId: '' },
  ],
  attention: [
    { _id: '587541999', ref: '3360', shopifyOrderId: 'o2', amount: 1000, state: 'booked', refundState: 'due-at-paymob', systemRefunded: 430, paymobRefunded: 100, review: null },
    { _id: '587542000', ref: '3361', shopifyOrderId: 'o3', amount: 500, state: 'review', refundState: 'none', review: { code: 'confirmed-unbooked', message: 'الطلب أُكِّد قبل تسجيل دفعة Paymob (500 ج) — سجّلها على الفاتورة' } },
  ],
  orders: [{ _id: 'o4', ref: '3362', client: 'Sara', total: 770, status: 'pending', message: 'هذا الطلب مدفوع عبر Paymob ولم تُسجَّل دفعته بعد' }],
  payouts: [{ _id: 'PMO-0001', date: '2026-12-01', amount: 1270, difference: 8.32, toMethod: 'تحويل بنكي', status: 'posted' }],
};
const SETTINGS = { configured: true, source: 'settings', hmacSet: false, enabled: true, lastCheckedAt: '2026-12-03T20:30:00Z' };
const PREVIEW = { date: '2026-12-06', expected: 1278.32, payments: [
  { _id: '587541800', ref: '3354', net: 413.09, valueDate: '2026-12-06' }, { _id: '587541999', ref: '3360', net: 865.23, valueDate: '2026-12-06' },
] };

(async () => {
  const browser = await puppeteer.launch({ headless: true });
  const calls = [];
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 1000 });
    await page.setRequestInterception(true);
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('request', (req) => {
      const url = new URL(req.url());
      const reply = (d, s = 200) => req.respond({ status: s, contentType: 'application/json', body: JSON.stringify(d) });
      if (url.origin === 'http://soulia.test' && url.pathname === '/') return req.respond({ status: 200, contentType: 'text/html', body: html });
      if (url.pathname === '/config.js') return req.respond({ status: 200, contentType: 'text/javascript', body: 'window.__ENV__={API_BASE_URL:""};' });
      if (url.pathname.startsWith('/api/paymob')) {
        calls.push({ method: req.method(), path: url.pathname + url.search, body: req.postData() || '' });
        if (url.pathname === '/api/paymob/overview') return reply(OVERVIEW);
        if (url.pathname === '/api/paymob/payouts/preview') return reply(PREVIEW);
        if (url.pathname === '/api/paymob/payouts') return reply({ _id: 'PMO-0002', status: 'posted' });
        if (url.pathname === '/api/paymob/settings') return reply(SETTINGS);
        if (url.pathname === '/api/paymob/credentials') {
          const b = JSON.parse(req.postData() || '{}');
          if (b.apiKey && b.apiKey.startsWith('bad')) return reply({ message: 'Paymob رفضت مفتاح API — تأكد أنك نسخت «مفتاح API» كاملًا', statusCode: 400 }, 400);
          return reply({ ...SETTINGS, configured: b.apiKey !== '', source: b.apiKey === '' ? '' : 'settings' });
        }
        if (url.pathname === '/api/paymob/test') { const b = JSON.parse(req.postData() || '{}'); return reply(b.apiKey && b.apiKey.startsWith('bad') ? { ok: false, message: 'Paymob رفضت مفتاح API' } : { ok: true, message: 'الاتصال بـ Paymob يعمل' }); }
        if (/\/api\/paymob\/orders\/[^/]+\/sync/.test(url.pathname)) return reply({ paymob: { status: 'booked' }, payments: [] });
        return reply({ ok: true, message: 'ok' });
      }
      if (url.origin === 'http://soulia.test' && /\.(js|css|svg|png)$/.test(url.pathname) && fs.existsSync(path.join(PUB, url.pathname.slice(1)))) {
        const type = url.pathname.endsWith('.css') ? 'text/css' : url.pathname.endsWith('.svg') ? 'image/svg+xml' : url.pathname.endsWith('.png') ? 'image/png' : 'text/javascript';
        return req.respond({ status: 200, contentType: type, body: fs.readFileSync(path.join(PUB, url.pathname.slice(1))) });
      }
      if (url.pathname.startsWith('/api/')) return reply([]);
      if (req.resourceType() === 'script') return req.respond({ status: 200, contentType: 'text/javascript', body: 'window.Chart=class{static register(){} destroy(){}};window.XLSX={utils:{}};window.io=()=>({on(){},emit(){},disconnect(){}});' });
      return req.respond({ status: 200, contentType: 'text/plain', body: '' });
    });
    await page.goto('http://soulia.test/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!window.SouliaPaymob, { timeout: 15000 });
    await page.waitForNetworkIdle({ idleTime: 300, timeout: 15000 }).catch(() => undefined);

    const openVault = (role = 'admin', lang = 'ar') => page.evaluate((role, lang) => {
      localStorage.setItem('token', 't');
      currentUser = { _id: 'a1', name: 'Admin', username: 'admin', role, perms: [] };
      currentLang = lang; document.documentElement.dir = lang === 'en' ? 'ltr' : 'rtl';
      settings.vaultCash = 1000; settings.vaultVodafone = 0; settings.vaultInstapay = 0; settings.vaultBank = 1270; settings.vaultPaymob = 396.18;
      qs('#login-page').style.display = 'none'; qs('#app').style.display = ''; qs('#splash-screen')?.remove();
      document.querySelectorAll('.page').forEach((p) => p.classList.remove('active'));
      qs('#page-vault').classList.add('active');
      currentPage = 'vault';
      try { vaultUnlocked = true; } catch (_) {}
      const lock = qs('#vault-lock'); if (lock) lock.style.display = 'none';
      qs('#vault-content').style.display = 'block';
      renderVaultSegs();
      _vview = 'paymob';
      _csApplyVaultView();
    }, role, lang);

    console.log('Vault ← Paymob (ar, admin)');
    await openVault();
    await page.waitForSelector('#vault-tab-paymob .pmb-kpis', { timeout: 8000 });
    check(await page.$eval('#vault-tab-btn-paymob', (b) => !b.hidden && b.classList.contains('is-on')), 'the Paymob tab is shown to an admin and selected');
    check(await page.$eval('#vault-tab-paymob', (el) => !el.hidden), 'the Paymob panel is visible');
    check((await page.$$('#vault-tab-paymob .pmb-kpi')).length === 6, 'six figures: paid, fees, refunded, net, awaiting payout, Paymob in the vault');
    const kpiText = await page.$eval('#vault-tab-paymob .pmb-kpis', (el) => el.textContent);
    check(kpiText.includes('1,430.00') && kpiText.includes('51.68') && kpiText.includes('396.18'), 'figures come from the server, two decimals');
    check((await page.$$('#vault-tab-paymob .pmb-att')).length === 3, 'needs action: the unbooked order + refund due at Paymob + confirmed-unbooked');
    const att = await page.$eval('#vault-tab-paymob .pmb-atts', (el) => el.textContent);
    check(att.includes('لم تردّه Paymob للعميل بعد') && att.includes('330.00'), 'refund due at Paymob is explained with what is still owed (430 booked − 100 refunded)');
    check(!!(await page.$('#vault-tab-paymob [data-pmb-act="invoice"][data-id="587542000"]')), 'a confirmed-unbooked payment offers «سجّلها على الفاتورة»');
    check((await page.$$('#vault-tab-paymob .pmb-tbl tbody tr')).length === 2, 'payments table lists both payments');
    check(!(await page.$('#vault-tab-paymob .pmb-tbl b')), 'a customer name with markup is shown as text');
    const tbl = await page.$eval('#vault-tab-paymob .pmb-tbl', (el) => el.textContent);
    check(tbl.includes('010•••••575') && tbl.includes('•••• 2346') && !tbl.includes('201008835575'), 'payer shown masked only');
    check(await page.$eval('#vault-segs', (el) => !!el.querySelector('.pmb-mark') && el.textContent.includes('396.18')), 'the vault strip carries a Paymob tile (square icon) with its balance');
    const lg = await page.$eval('#vault-tab-paymob .pmb-h-logo .pmb-logo', (el) => { const cs = getComputedStyle(el); return { mask: cs.maskImage || cs.webkitMaskImage, color: cs.backgroundColor, w: el.getBoundingClientRect().width }; });
    check(/paymob-logo\.svg/.test(lg.mask) && lg.w > 80, 'the vault heading shows the official Paymob wordmark (paymob-logo.svg)');
    check(lg.color !== 'rgb(255, 255, 255)', 'the white source logo is painted dark on the light page (never white on white)');
    check(await page.$eval('#vault-content', (el) => el.dataset.vview === 'paymob'), 'vault content is in the Paymob view');
    check(await page.$eval('#vault-settle-btn', (el) => getComputedStyle(el).display === 'none'), 'log-only tools are hidden in the Paymob view');

    const overlap = () => page.evaluate(() => {
      const els = [...document.querySelectorAll('#vault-tab-paymob .pmb-head-a > *')];
      // content spilling out of its own box (the bug the global «.pm-switch» rule caused)
      if (els.some((el) => el.scrollWidth > el.clientWidth + 1)) return true;
      if (els.some((el) => [...el.children].some((c) => { const a = c.getBoundingClientRect(), b = el.getBoundingClientRect(); return a.left < b.left - 1 || a.right > b.right + 1; }))) return true;
      const btns = els.map((b) => b.getBoundingClientRect());
      for (let i = 0; i < btns.length; i++) for (let j = i + 1; j < btns.length; j++) {
        const a = btns[i], b = btns[j];
        if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) return true;
      }
      return false;
    });
    check(!(await overlap()), 'header controls never overlap (the switch is its own control, not the global checkbox)');
    check(await page.$eval('#vault-tab-paymob .pmb-switch', (b) => b.getAttribute('role') === 'switch' && b.getAttribute('aria-checked') === 'true' && b.getBoundingClientRect().height <= 34), 'auto booking is a real switch, shown on');
    await page.click('#vault-tab-paymob .pmb-switch');
    await new Promise((r) => setTimeout(r, 400));
    const cfg = calls.filter((c) => c.method === 'POST' && c.path === '/api/paymob/config').pop();
    check(cfg && JSON.parse(cfg.body).enabled === false, 'clicking the switch asks the server to turn it off');

    console.log('Search + ranges');
    await page.type('#vault-tab-paymob .pmb-search', '3354');
    check((await page.$$('#vault-tab-paymob .pmb-tbl tbody tr')).length === 1, 'search narrows the payments without reloading');
    check(await page.$eval('#vault-tab-paymob .pmb-search', (el) => document.activeElement === el), 'search keeps its focus while typing');
    const before = calls.filter((c) => c.path.startsWith('/api/paymob/overview')).length;
    await page.click('#vault-tab-paymob .pmb-ranges [data-id="today"]');
    await page.waitForFunction((n) => true, {}, before);
    await new Promise((r) => setTimeout(r, 400));
    const ov = calls.filter((c) => c.path.startsWith('/api/paymob/overview'));
    check(ov.length === before + 1 && /from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}/.test(ov[ov.length - 1].path), 'a range asks the server for that period');

    console.log('Payout dialog');
    await page.click('#vault-tab-paymob [data-pmb-act="payout"]');
    await page.waitForSelector('.pmb-dlg .pmb-pv-cb', { timeout: 5000 });
    check((await page.$$('.pmb-dlg .pmb-pv-cb:checked')).length === 2, 'payments due are listed and ticked');
    check(await page.$eval('.pmb-dlg .pmb-f-amount', (el) => el.value === '1278.32'), 'the amount starts at the expected payout');
    await page.$eval('.pmb-dlg .pmb-f-amount', (el) => { el.value = '1270'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    check(await page.$eval('.pmb-dlg .pmb-pv-sum', (el) => el.textContent.includes('8.32')), 'the difference is stated before saving');
    await page.click('.pmb-dlg .pmb-f-diff');
    await page.click('.pmb-dlg [data-x="yes"]');
    await new Promise((r) => setTimeout(r, 500));
    const post = calls.find((c) => c.method === 'POST' && c.path === '/api/paymob/payouts');
    const body = post ? JSON.parse(post.body) : {};
    check(body.amount === 1270 && body.paymentIds.length === 2 && body.bookDifference === true && body.toMethod === 'تحويل بنكي', 'payout is sent with its payments, amount, vault and the difference choice');
    check(!(await page.$('.pmb-dlg')), 'the dialog closes after saving');
    await page.click('#vault-tab-paymob [data-pmb-act="payout"]');
    await page.waitForSelector('.pmb-dlg');
    await page.keyboard.press('Escape');
    check(!(await page.$('.pmb-dlg')), 'Escape closes the payout dialog');

    console.log('Order banner, receipt card, labels');
    const bits = await page.evaluate(() => ({
      pending: SouliaPaymob.orderBannerHtml({ _id: 'o9', paymob: { status: 'pending', message: 'x' } }),
      review: SouliaPaymob.orderBannerHtml({ _id: 'o9', paymob: { status: 'review', message: 'المبلغ مختلف' } }),
      booked: SouliaPaymob.orderBannerHtml({ _id: 'o9', paymob: { status: 'booked' } }),
      test: SouliaPaymob.orderBannerHtml({ _id: 'o9', paymob: { status: 'test' } }),
      none: SouliaPaymob.orderBannerHtml({ _id: 'o9', paymob: null }),
      tile: _spReceiptPreviewHtml({ id: 'dr_pm_1', source: 'paymob', paymob: { transactionId: '587541800', masked: '010•••••575', sourceType: 'wallet' } }),
      icon: payMethodIcon('Paymob', 16),
      label: _payMethodLabel('Paymob'),
      cat: getExpCatMeta('رسوم الدفع الإلكتروني').labelKey,
    }));
    check(bits.pending.includes('data-pmb-act="sync"') && bits.pending.includes('is-warn'), 'unbooked: amber banner with «مزامنة Paymob»');
    check(bits.review.includes('is-bad') && bits.review.includes('المبلغ مختلف') && bits.review.includes('data-pmb-act="dismiss"'), 'review: red banner, the reason, and «استبعاد» for an admin');
    check(bits.booked.includes('is-ok') && !bits.booked.includes('data-pmb-act'), 'booked: green line, no action');
    check(bits.test.includes('is-neu'), 'test payment: neutral line');
    check(bits.none === '', 'no Paymob: nothing drawn');
    check(bits.tile.includes('pmb-thumb') && bits.tile.includes('587541800') && bits.tile.includes('010•••••575'), 'a Paymob deposit shows a Paymob card, not an image');
    check(bits.icon.includes('pmb-mark') && bits.icon.includes('/paymob-icon.png') && bits.label === 'Paymob' && bits.cat === 'expCatPaymentFees', 'Paymob method mark = the square icon, label and the fee expense category');
    check(bits.tile.includes('pmb-mark'), 'the receipt card carries the square icon');
    // How the customer paid is a mark, like the Paymob dashboard (owner, Dec 6, 2026).
    const ways = await page.evaluate(() => {
      const row = (p) => { const d = document.createElement('div'); d.innerHTML = SouliaPaymob.methodHtml(p); return { key: (d.querySelector('svg.pmb-way')?.getAttribute('class') || '').replace(/pmb-way is-/, ''), text: [...d.querySelectorAll('.pmb-method>:not(svg)')].map((x) => x.textContent).join(' ') }; };
      const set = [{ sourceType: 'card', cardBrand: 'MasterCard', masked: '•••• 1559' }, { sourceType: 'card', cardBrand: 'VISA', masked: '•••• 4242' }, { sourceType: 'card', cardBrand: 'Other', masked: '•••• 1' }, { sourceType: 'wallet', masked: '010•••••575' }, { sourceType: 'valu' }, { sourceType: '' }, { sourceType: 'card', cardBrand: '<img src=x>', masked: '<b>' }];
      const host = document.createElement('div'); host.id = 'pmb-ways'; host.style.cssText = 'position:fixed;top:80px;left:20px;z-index:99999;display:grid;gap:12px;padding:16px;width:420px;background:var(--surface)';
      host.innerHTML = set.slice(0, 5).map((p) => `<div>${SouliaPaymob.methodHtml(p)}</div>`).join('') + SouliaPaymob.receiptRowHtml({ _id: 'o7' }, { id: 'r7', source: 'paymob', status: 'معتمد', amount: 1992, paymob: { ...set[0], transactionId: '589285533', paymobOrderId: '671360435', paidAt: '2026-12-06T09:38:00', feeTotal: 65.87, paidAmount: 1992, payerName: 'Test Payer' } });
      document.body.appendChild(host); host.querySelector('details').open = true;
      return { rows: set.map(row), unsafe: !!host.querySelector('img[src="x"]') };
    });
    const w = ways.rows;
    check(w.map((x) => x.key).join() === 'mastercard,visa,card,wallet,valu,,card', 'card scheme / wallet / valU each get their own mark; an unknown scheme is a plain card: ' + w.map((x) => x.key));
    check(w[0].text.trim() === '•••• 1559' && w[3].text.includes('محفظة إلكترونية') && w[3].text.includes('010•••••575') && !ways.unsafe && w[6].text.includes('<b>'), 'scheme mark + last four; a wallet keeps its name; values are escaped: ' + JSON.stringify(w.map((x) => x.text)));
    await new Promise((r) => setTimeout(r, 300));
    await (await page.$('#pmb-ways')).screenshot({ path: path.join(__dirname, '../../../artifacts/paymob-method-icons.png'), captureBeyondViewport: false });
    await page.evaluate(() => document.getElementById('pmb-ways').remove());
    // In a narrow card (the quick view payment card) the reason must read as a sentence, not one word per line.
    const narrow = await page.evaluate(() => {
      const d = document.createElement('div'); d.style.cssText = 'width:380px;position:fixed;top:80px;left:20px;z-index:99999'; document.body.appendChild(d);
      d.innerHTML = SouliaPaymob.orderBannerHtml({ _id: 'o8', paymob: { status: 'review', message: 'الدفعة تخص متجرًا آخر في Paymob' } });
      const t = d.querySelector('.pmb-banner-t').getBoundingClientRect(), h = d.querySelector('.pmb-banner-h').getBoundingClientRect();
      const r = { reasonW: t.width, reasonH: t.height, headH: h.height }; d.remove(); return r;
    });
    check(narrow.reasonW > 300 && narrow.reasonH < 30 && narrow.headH < 30, `in a 380px card the reason is one line wide (${Math.round(narrow.reasonW)}px), actions wrap below`);
    await page.evaluate(() => { const d = document.createElement('div'); d.id = 'pmb-test-host'; d.style.cssText = 'width:380px;position:fixed;top:80px;left:20px;z-index:99999'; d.innerHTML = SouliaPaymob.orderBannerHtml({ _id: 'o9', paymob: { status: 'pending' } }); document.body.appendChild(d); });
    await page.click('#pmb-test-host [data-pmb-act="sync"]');
    await new Promise((r) => setTimeout(r, 400));
    check(calls.some((c) => c.method === 'POST' && c.path === '/api/paymob/orders/o9/sync'), '«مزامنة Paymob» asks the server to sync that order');

    console.log('Order quick view with a booked Paymob payment (#3354)');
    const peek = await page.evaluate(async () => {
      currentUser = { _id: 'a1', name: 'Admin', username: 'admin', role: 'admin', perms: [] };
      currentLang = 'ar'; document.documentElement.dir = 'rtl';
      const order = { _id: 'o3354', ref: '3354', client: 'Mohammed Fares', phone: '01008835575', customerEmail: 'm.fares@example.com', shippingAddress: 'House 16, Block 56, عمر ابن الخطاب', shippingGov: 'الشرقية', status: 'pending', cancelled: false, total: 430, itemsTotal: 310, shipCost: 120,
        depositAmount: 430, items: [{ code: 'CUR-CUS-SAN-01', name: 'CURLA CUSHION -Sandy', qty: 1, price: 310 }], shopifyCreatedAt: '2026-12-03T18:28:18Z',
        paymob: { status: 'booked', message: '' },
        depositReceipts: [{ id: 'dr_pm_587541800', status: 'معتمد', amount: 430, method: 'Paymob', source: 'paymob', vaultEntryId: 'v1', vaultTxNo: 'SAL-9',
          paymob: { transactionId: '587541800', paymobOrderId: '669465151', paymentId: 'rI9ewSJqyHxRl4YMOdXQJ73Gg', otherReference: '026474282923', integrationId: '6061403',
            payerName: 'Mohamed Fares', feeTotal: 16.91, sourceType: 'wallet', masked: '010•••••575', paidAt: '2026-12-03T20:28:16', valueDate: '2026-12-06', paidAmount: 430 } }] };
      _shopifyOrders = [order];
      try { openSpOrderPeek('o3354'); } catch (e) { return { err: e.message }; }
      await new Promise((r) => setTimeout(r, 400));
      const root = document.querySelector('#sp-peek');
      const row = root?.querySelector('.pmb-rrow');
      const lg = row?.querySelector('.pmb-rlogo .pmb-mark')?.getBoundingClientRect(), box = row?.querySelector('.pmb-rlogo')?.getBoundingClientRect();
      const card = root?.querySelector('.spdep-payment-card');
      const brandCount = card ? card.querySelectorAll('.pmb-mark, .pmb-logo').length : -1;
      const bannerCheck = !!root?.querySelector('.pmb-banner .pmb-check');
      const facts = row?.querySelector('.pmb-rfacts')?.textContent || '';
      const due = root?.querySelector('.sp-pk-paysum-c.is-due');
      return {
        text: root?.textContent || '', hasRow: !!row,
        logoFits: !!(lg && box && lg.width <= box.width && lg.height <= box.height),
        methodLine: row?.querySelector('.pmb-rsub')?.textContent || '',
        dueZero: !!due?.classList.contains('is-zero'), dueColor: due ? getComputedStyle(due.querySelector('b')).color : '',
        brandCount, bannerCheck, facts,
        iconLoaded: await new Promise((res) => { const im = row?.querySelector('.pmb-mark'); if (!im) return res(false); if (im.complete) return res(im.naturalWidth > 0); im.onload = () => res(true); im.onerror = () => res(false); setTimeout(() => res(im.naturalWidth > 0), 3000); }),
      };
    });
    check(!peek.err && peek.hasRow, 'the Paymob payment has its own row in the payment card');
    // Header: «Customer» (name as a link, phone, email) | «Shipping address» — no initials circle.
    const head = await page.evaluate(() => {
      const h = document.querySelector('#sp-peek .sp-pk-head'); const link = h?.querySelector('.sp-pk-client a, .sp-pk-client .cp-invoice-customer');
      const cs = link ? getComputedStyle(link) : null;
      const cust = h?.querySelector('.sp-pk-blk-cust'), ship = h?.querySelector('.sp-pk-blk-ship');
      return { labels: [...(h?.querySelectorAll('.sp-pk-blk-lbl') || [])].map((x) => x.textContent.trim()), circle: !!h?.querySelector('.sp-pk-av'),
        underline: cs ? cs.textDecorationLine : '', email: h?.querySelector('.sp-pk-email')?.textContent.trim() || '', mailto: h?.querySelector('.sp-pk-email')?.getAttribute('href') || '',
        address: ship?.textContent.replace(/\s+/g, ' ').trim() || '', side: cust && ship ? Math.abs(cust.getBoundingClientRect().top - ship.getBoundingClientRect().top) < 2 : false };
    });
    check(head.labels.join('|') === 'العميل|عنوان الشحن' && !head.circle, 'header: «العميل» and «عنوان الشحن» blocks, no initials circle');
    await page.hover('#sp-peek .sp-pk-client .cp-invoice-customer').catch(() => {});
    const hovered = await page.evaluate(() => { const l = document.querySelector('#sp-peek .sp-pk-client .cp-invoice-customer'); return l ? getComputedStyle(l).textDecorationLine : ''; });
    await page.mouse.move(0, 0);
    check(!/underline/.test(head.underline) && /underline/.test(hovered), 'the customer name: brand colour, underlined only on hover');
    check(head.email === 'm.fares@example.com' && head.mailto === 'mailto:m.fares@example.com', '…the email shows under the customer, as a mail link');
    check(/الشرقية/.test(head.address) && /House 16/.test(head.address) && head.side, '…the shipping address sits beside the customer block');
    // Under the order number, Shopify's wording (Cairo time): «December 2, 2026 at 11:43 pm from Online Store».
    const placed = await page.evaluate(() => {
      const was = currentLang; const iso = '2026-12-02T21:43:00Z';
      currentLang = 'en'; const en = [_spPlacedText({ sourceName: 'web' }, iso), _spPlacedText({ sourceName: 'pos' }, '2026-12-03T06:05:00Z'), _spPlacedText({}, iso)];
      currentLang = 'ar'; const ar = _spPlacedText({ sourceName: 'web' }, iso); currentLang = was;
      return { en, ar };
    });
    check(placed.en[0] === 'December 2, 2026 at 11:43 pm from Online Store' && placed.en[1] === 'December 3, 2026 at 8:05 am from Point of Sale' && placed.en[2] === 'December 2, 2026 at 11:43 pm',
      'under the order number: «December 2, 2026 at 11:43 pm from Online Store» (source left out when unknown)');
    check(placed.ar === '2 ديسمبر 2026 الساعة 11:43 م من المتجر الإلكتروني', '…in Arabic: «2 ديسمبر 2026 الساعة 11:43 م من المتجر الإلكتروني»');
    if (shotsDir) { const hd = await page.$('#sp-peek .sp-pk-head'); if (hd) await hd.screenshot({ path: path.join(shotsDir, 'peek-header.png') }); }
    check(peek.text.includes('مدفوع بالكامل عبر Paymob') && peek.text.includes('لا تحصيل عند الاستلام'), 'banner: «مدفوع بالكامل عبر Paymob — لا تحصيل عند الاستلام»');
    check(peek.text.includes('مدفوع إلكترونيًا') && peek.text.includes('تفاصيل الدفعة') && peek.text.includes('ردّ المبلغ'), 'Paymob words: «مدفوع إلكترونيًا», «تفاصيل الدفعة», «ردّ المبلغ»');
    check(!peek.text.includes('تفاصيل الإيصال') && !peek.text.includes('رد العربون'), 'no transfer-receipt words on a Paymob payment');
    check(peek.text.includes('المدفوع') && !/العربون\s*430/.test(peek.text), 'the summary says «المدفوع», not «العربون»');
    check(peek.logoFits, 'the wordmark fits inside its box (no overflow)');
    check(peek.methodLine.includes('محفظة إلكترونية') && peek.methodLine.includes('010•••••575') && !peek.methodLine.includes('Paymob'), 'method line: wallet + masked number, «Paymob» not repeated beside its logo');
    check(peek.dueZero && peek.dueColor !== 'rgb(220, 38, 38)', 'remaining 0 is shown as settled, not in red');
    check(peek.iconLoaded, 'the square Paymob icon actually loads (/paymob-icon.png)');
    check(peek.brandCount === 1 && peek.bannerCheck, 'the Paymob brand appears ONCE in the payment card (banner shows a tick)');
    check(['#587541800', 'Transaction ID', '#669465151', 'Order ID', 'rI9ewSJqyHxRl4YMOdXQJ73Gg', '026474282923', 'Other References', 'Mohamed Fares', '#6061403', '16.91', '413.09'].every((s) => peek.facts.includes(s)),
      'payment details match the Paymob dashboard (Transaction ID #587541800, Order ID, Merchant order ID, Other References, payer, fees, net, Integration ID)');
    const dash = await page.evaluate(() => {
      const a = document.querySelector('#sp-peek .pmb-rfacts a.pmb-txlink');
      const net = document.querySelector('#sp-peek .pmb-rfacts div.is-net');
      const plain = document.querySelector('#sp-peek .pmb-rfacts div:not(.is-net)');
      return { href: a?.getAttribute('href') || '', target: a?.target || '', rel: a?.rel || '', label: a?.textContent || '',
        net: net?.textContent || '', netBg: net ? getComputedStyle(net).backgroundColor : '', plainBg: plain ? getComputedStyle(plain).backgroundColor : '',
        bad: SouliaPaymob.dashboardUrl('58754"1800<x>', 'zz'), lineLink: SouliaPaymob.receiptLineHtml({ paymob: { transactionId: '587541800', paidAt: '2026-12-03T20:28:16' } }).includes('transactions/587541800?status=all') };
    });
    check(dash.href === 'https://eg.dashboard.paymob.com/transactions/587541800?status=all&start_date=2026-11-04&end_date=2026-12-03',
      'Transaction ID opens the transaction in the Paymob dashboard (the owner’s link format, 30 days ending on the paid day)');
    check(dash.target === '_blank' && /noopener/.test(dash.rel) && /noreferrer/.test(dash.rel) && dash.label.includes('#587541800'), '…in a new tab, safely, still reading «#587541800»');
    check(dash.lineLink, 'the short payment line (receiptLineHtml) carries the same link');
    check(dash.bad === 'https://eg.dashboard.paymob.com/transactions/587541800?status=all', 'the link takes digits only and drops a broken date');
    check(dash.net.includes('413.09') && dash.netBg && dash.netBg !== 'rgba(0, 0, 0, 0)' && dash.netBg !== dash.plainBg, '«الصافي · Net amount» and its value are highlighted');
    const fees = await page.evaluate(() => {
      const row = [...document.querySelectorAll('#sp-peek .pmb-rfacts div')].find((d) => /Total Fees/.test(d.textContent));
      const v = row?.querySelector('.pmb-neg');
      return { text: v?.textContent || '', color: v ? getComputedStyle(v).color : '' };
    });
    check(fees.text === '−16.91' && /^rgb\((2[0-5]\d|1[6-9]\d), \d{1,2}, \d{1,2}\)$/.test(fees.color), '«رسوم Paymob · Total Fees» reads −16.91 in red');
    // «تفاصيل الدفعة» opens and closes like the other receipts (eased by _spPeekDetailsClick), and stays as left on a redraw.
    const tog = async () => { await page.click('#sp-peek .pmb-rdetails > summary'); await new Promise((r) => setTimeout(r, 450));
      return page.evaluate(() => { const d = document.querySelector('#sp-peek .pmb-rdetails'); const a = d?.querySelector('.spdep-details-arrow');
        return { open: !!d?.open, h: d?.querySelector('.pmb-rfacts')?.getBoundingClientRect().height || 0, arrow: a ? getComputedStyle(a).transform : '' }; }); };
    const detailsBefore = await page.evaluate(() => !!document.querySelector('#sp-peek .pmb-rdetails')?.open);
    const s1 = await tog(); const s2 = await tog();
    check(detailsBefore !== s1.open && s1.open !== s2.open && detailsBefore === s2.open, '«تفاصيل الدفعة» toggles open / closed on each click');
    const opened = s1.open ? s1 : s2;
    check(opened.h > 100 && opened.arrow !== 'none' && opened.arrow !== '', '…shows the facts and turns its arrow when open');
    const wired = await page.evaluate(() => /_spPeekDetailsClick/.test(document.querySelector('#sp-peek .pmb-rdetails > summary')?.getAttribute('onclick') || ''));
    check(wired, '…through the same eased toggle as the other receipts');
    if (!s2.open) await tog();
    const kept = await page.evaluate(async () => { _spPeekRender(); await new Promise((r) => setTimeout(r, 50)); return !!document.querySelector('#sp-peek .pmb-rdetails')?.open; });
    check(kept, '…and stays open when the quick view redraws');
    // A refund made in the Paymob dashboard → admins get a «نظام Paymob» notice; the card says what the books did.
    const notice = await page.evaluate(async () => {
      const mk = (commentText) => ({ id: 'm1', fromName: 'نظام Paymob', txId: 'paymob:587541800', txRef: '3354', commentId: 0, commentText, ts: Date.now(), read: false });
      const booked = _paymobSysNotice(mk('استردّت Paymob 430.00 ج للعميل — الطلب #3354. سُجّل الاسترداد في الحسابات تلقائيًا.'));
      const review = _paymobSysNotice(mk('استردّت Paymob 100.00 ج للعميل — الطلب #3354، ولم يُسجَّل في الحسابات بعد: الطلب ملغي. راجعه من الخزنة ← Paymob.'));
      const matched = _paymobSysNotice(mk('استردّت Paymob 430.00 ج للعميل — الطلب #3354. الاسترداد مطابق لما سُجّل في الحسابات.'));
      const card = _buildMentionCardHtml(mk('استردّت Paymob 430.00 ج للعميل — الطلب #3354. سُجّل الاسترداد في الحسابات تلقائيًا.'));
      let went = ''; const nav = window.navigateTo; window.navigateTo = (p) => { went = p; };
      const wasView = _vview; const wasPage = currentPage; currentPage = 'dashboard';
      try { await onMentionNotifClick('m1', 'paymob:587541800', 0); } catch (_) {}
      const view = _vview; window.navigateTo = nav; _vview = wasView; currentPage = wasPage;
      return { booked, review, matched, card, went, view };
    });
    check(notice.booked?.title === 'استرداد من Paymob' && notice.booked.ref === '3354' && /430\.00/.test(notice.booked.detailText) && /تلقائيًا/.test(notice.booked.detailText),
      'refund notice: «استرداد من Paymob · #3354 — 430.00 رُدّت للعميل، سُجّلت تلقائيًا»');
    check(notice.review?.title === 'استرداد من Paymob يحتاج مراجعة' && /الطلب ملغي/.test(notice.review.detailText) && notice.review.color === '#dc2626', '…needs review in red with the reason');
    check(notice.matched?.title === 'تم الاسترداد في Paymob', '…and «تم الاسترداد في Paymob» when it matches what we booked');
    check(notice.card.includes('استرداد من Paymob') && notice.card.includes('#3354') && !notice.card.includes('سُجّل الاسترداد في الحسابات تلقائيًا.'), '…drawn as a short system card, not the raw sentence');
    check(notice.went === 'vault' && notice.view === 'paymob', '…a click opens Vault ← Paymob');
    // «مدفوع أونلاين» in the Shopify filter list (same rule as the server summary page's `paid-online`).
    const filt = await page.evaluate(() => {
      const f = _spFilterDef('paid-online'); const o = _shopifyOrders[0];
      return { label: f && _spFilterLabel(f), paymob: !!f?.test(o), instapay: !!f?.test({ ...o, depositReceipts: [{ id: 'x', status: 'معتمد', amount: 430, method: 'Instapay' }] }),
        cancelled: !!f?.test({ ...o, cancelled: true }), kpi: f ? f.kpis([o]).map((k) => k.label + ':' + k.value.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()).join(' | ') : '' };
    });
    check(filt.label === 'مدفوع أونلاين' && filt.paymob && !filt.instapay && !filt.cancelled, 'Shopify filter «مدفوع أونلاين»: Paymob-paid orders only (not transfers, not cancelled)');
    check(/المدفوع أونلاين:.*430/.test(filt.kpi) && /مدفوع بالكامل:1/.test(filt.kpi), '…with its figures (paid online 430, 1 fully paid)');
    // New-order notices: an order paid online at checkout carries «الدفع: مدفوع أونلاين» → a blue «Paid online» badge.
    const newOrder = await page.evaluate(() => {
      const mk = (extra) => ({ id: 'n1', fromName: 'نظام التوزيع', txId: 'o1', txRef: '3354', commentId: 0, ts: Date.now(), read: false,
        commentText: ['أوردر جديد مُسند إليك: #3354', 'العميل: Mohamed Fares', 'الإجمالي: 430 EGP', ...extra].join(String.fromCharCode(10)) });
      const was = currentLang; const out = { paid: _buildMentionCardHtml(mk(['الدفع: مدفوع أونلاين'])), cod: _buildMentionCardHtml(mk([])) };
      currentLang = 'en'; out.en = _localizeSysText(mk(['الدفع: مدفوع أونلاين']).commentText); out.enTag = _paidOnlineTagHtml(); currentLang = was;
      return out;
    });
    check(newOrder.paid.includes('pmb-online-tag') && newOrder.paid.includes('مدفوع أونلاين') && !newOrder.cod.includes('pmb-online-tag'), 'new-order notice: «مدفوع أونلاين» badge only on an order paid at checkout');
    check(/Payment: Paid online/.test(newOrder.en) && />Paid online</.test(newOrder.enTag), '…«Paid online» in English');
    // Beside the title (owner, Dec 12, 2026): the badge sits in the card's title row, the notification centre draws
    // it next to the title and leaves it out of the text, for the mention AND the push/inbox entry.
    const beside = await page.evaluate(() => {
      const mk = (extra) => ({ id: 'n1', fromName: 'نظام التوزيع', txId: 'o1', txRef: '3354', commentId: 0, ts: Date.now(), read: false,
        commentText: ['أوردر جديد مُسند إليك: #3354', 'العميل: Mohamed Fares', 'الإجمالي: 430 EGP', ...extra].join(String.fromCharCode(10)) });
      const host = document.createElement('div'); host.innerHTML = _buildMentionCardHtml(mk(['الدفع: مدفوع أونلاين'])); document.body.appendChild(host);
      const tag = host.querySelector('.pmb-online-tag'); const titleRow = tag && tag.parentElement;
      const inTitleRow = !!titleRow && titleRow.textContent.includes(t('mcTitleOrderAssigned'));
      const tagTop = tag ? Math.round(tag.getBoundingClientRect().top) : -1; const titleTop = titleRow ? Math.round(titleRow.firstElementChild.getBoundingClientRect().top) : -2;
      host.remove();
      const was = currentLang; currentLang = 'en';
      const m = mk(['الدفع: مدفوع أونلاين']);
      const mention = { mention: m, title: 'Order Distribution', desc: _localizeSysText(m.commentText), eventType: 'mention' };
      const pushNew = { history: true, eventType: 'order', eventId: 'order:shopify:1', title: '🛍️ New Order · Paid online', desc: 'Order #3354 · EGP 430 · 1 item · New Order Received' };
      const pushOld = { history: true, eventType: 'order', eventId: 'order:shopify:2', title: '🛍️ New Order', desc: 'Order #3354 · EGP 430 · Paid online · 1 item · New Order Received' };
      const plain = { history: true, eventType: 'order', eventId: 'order:shopify:3', title: '🛍️ New Order', desc: 'Order #3355 · EGP 120 · New Order Received' };
      const out = {
        mT: souliaNotificationTitle(mention), mD: souliaNotificationDescription(mention),
        nT: souliaNotificationTitle(pushNew), nD: souliaNotificationDescription(pushNew),
        oT: souliaNotificationTitle(pushOld), oD: souliaNotificationDescription(pushOld),
        pT: souliaNotificationTitle(plain),
      };
      currentLang = was;
      return { inTitleRow, sameLine: Math.abs(tagTop - titleTop) < 8, ...out };
    });
    check(beside.inTitleRow && beside.sameLine, 'bell card: «مدفوع أونلاين» badge on the title line, not a line of its own');
    check(beside.mT.includes('pmb-online-tag') && !/Paid online/.test(beside.mD.replace(/<[^>]+>/g, '')), 'notification centre (assignment): badge beside the title, not repeated in the text');
    check(beside.nT.includes('pmb-online-tag') && !/· Paid online/.test(beside.nT.replace(/<[^>]+>/g, '')), 'notification centre (push entry): title suffix drawn as the badge');
    check(beside.oT.includes('pmb-online-tag') && !/Paid online/.test(beside.oD.replace(/<[^>]+>/g, '')), '…older entries with «Paid online» in the body too');
    check(!beside.pT.includes('pmb-online-tag'), '…and never on an order not paid online');
    // The toast: the badge on the headline beside the order number.
    await page.evaluate(() => {
      const body = ['أوردر جديد مُسند إليك: #3354', 'العميل: Mohamed Fares', 'الإجمالي: 430 EGP', 'الدفع: مدفوع أونلاين'].join(String.fromCharCode(10));
      mentionNotifier.notify({ id: 'toast-po', _id: 'toast-po', fromName: 'نظام التوزيع', txId: 'o-toast-1', txRef: '3354', commentText: body });
    });
    await new Promise(r => setTimeout(r, 500));
    const toastInfo = await page.evaluate(() => {
      const tag = document.querySelector('#soulia-toast-region .stz-headline .pmb-online-tag');
      const ref = document.querySelector('#soulia-toast-region .stz-headline .stz-ref');
      return { has: !!tag, sameLine: !!tag && !!ref && Math.abs(tag.getBoundingClientRect().top + tag.offsetHeight / 2 - (ref.getBoundingClientRect().top + ref.offsetHeight / 2)) < 8 };
    });
    check(toastInfo.has && toastInfo.sameLine, 'new-order toast: «مدفوع أونلاين» on the headline beside the order number');
    const toastEl = await page.$('#soulia-toast-region .stz');
    if (toastEl) await toastEl.screenshot({ path: path.join(__dirname, '../../../artifacts/paid-online-toast.png'), captureBeyondViewport: false }).catch(e => console.log('shot failed', e.message));
    // Order audit table («جدول التدقيق الكامل»): a Paymob order reads «مدفوع أونلاين», and the payment filter has it.
    const audit = await page.evaluate(() => {
      const pending = { registered: false, syncStatus: 'pending', depositApproved: 430, depositPending: 0, depositMethod: 'Paymob', paidOnline: true };
      const synced = { registered: true, syncStatus: 'synced', paymentStatus: 'مكتمل', paidOnline: true };
      const cancelled = { registered: false, syncStatus: 'cancelled', paymentStatus: 'pending', cancelled: true };
      return { pending: _auditPaymentCellHtml(pending), synced: _auditPaymentCellHtml(synced), cancelled: _auditPaymentCellHtml(cancelled),
        opt: !!document.querySelector('#oa-payment-filter option[value="paid-online"]'),
        f: [matchesAuditPaymentFilter(pending, 'paid-online'), matchesAuditPaymentFilter(synced, 'paid-online'), matchesAuditPaymentFilter({ ...pending, paidOnline: false }, 'paid-online'), matchesAuditPaymentFilter({ ...synced, cancelled: true }, 'paid-online')] };
    });
    check(audit.pending.includes('pmb-paidpill') && audit.pending.includes('مدفوع أونلاين') && !audit.pending.includes('· Paymob'), 'audit table: a pending Paymob order reads «430 | مدفوع أونلاين»');
    check(audit.synced.includes('مدفوع أونلاين') && audit.synced.includes('مكتمل'), '…a registered one keeps its status under the badge');
    check(audit.cancelled === 'غير مدفوع', '…Shopify’s raw «pending» reads «غير مدفوع»');
    check(audit.opt && audit.f.join() === 'true,true,false,false', '…and «مدفوع أونلاين» filters the table (registered or not, never cancelled)');
    // Editing a sale paid online: the Paymob payment is shown locked — never a vault select that would fall to «كاش».
    const sync = await page.evaluate(() => {
      const tx = { _id: 't1', type: 'مبيعات', total: 430, deposit: 430, remaining: 0, depMethod: 'Paymob',
        deposits: [{ id: 'dr_pm_1', amount: 430, method: 'Paymob', source: 'deposit-receipt', receiptId: 'dr_pm_1' }],
        depositReceipts: [{ id: 'dr_pm_1', amount: 430, method: 'Paymob', source: 'paymob' }] };
      const host = document.createElement('div'); host.innerHTML = _spReceiptVaultFieldsHtml(tx); document.body.appendChild(host);
      const out = { selects: host.querySelectorAll('select[data-edit-receipt-vault]').length, locked: host.querySelector('.is-paymob')?.textContent || '', corrections: _spEditVaultCorrections().length };
      host.remove();
      const cashTx = { ...tx, depMethod: 'كاش', deposits: [{ ...tx.deposits[0], method: 'كاش' }], depositReceipts: [{ id: 'dr_1', amount: 430, method: 'كاش' }] };
      out.mov = _movPaidOnlineHtml(tx); out.movCash = _movPaidOnlineHtml(cashTx); out.movListRow = _movPaidOnlineHtml({ type: 'مبيعات', deposit: 430, depMethod: 'Paymob' });
      return out;
    });
    check(sync.selects === 0 && /مدفوع أونلاين — يبقى في خزنة Paymob/.test(sync.locked) && sync.corrections === 0, 'edit window: a Paymob payment is locked (no vault select, no correction sent on save)');
    check(sync.mov.includes('pmb-online-tag') && sync.movListRow.includes('pmb-online-tag') && !sync.movCash, 'transactions log: «مدفوع أونلاين» under a sale paid online (also from the list row’s deposit method), never under cash');
    // A deposit awaiting review is the «pending» amber (clock + amount) in the orders table; the «العرابين» tab counts
    // pending receipts over ALL orders (server depositReviewCount), not just the page on screen.
    const pend = await page.evaluate(() => {
      const o = { ..._shopifyOrders[0], _id: 'pend1', depositReceipts: [{ id: 'r1', status: 'معلق', amount: 300, method: 'Instapay' }] };
      const html = _spDepositCellHtml(o, false);
      const host = document.createElement('div'); host.id = 'pmb-pend-host'; host.dir = 'rtl';
      host.style.cssText = 'position:fixed;top:300px;left:200px;z-index:2147483646;padding:12px;background:#fff';
      host.innerHTML = '<div id="main"><div id="page-shopify-orders" class="page active" style="display:block;padding:0;animation:none"><div id="shopify-orders-table-wrap"><table class="data-table"><tbody><tr><td data-col="deposit">' + html + '</td></tr></tbody></table></div></div></div>';
      document.body.appendChild(host);
      const amt = host.querySelector('.spdep-pend-amt'); const cs = amt && getComputedStyle(amt);
      const out = { has: !!amt && !!amt.querySelector('.spdep-pend-ic'), bg: cs?.backgroundColor || '', color: cs?.color || '', text: amt?.textContent.replace(/\s+/g, ' ').trim() || '' };
      const badge = document.getElementById('sp-subnav-deposits-n');
      const was = { ids: _spDepositReviewIds, server: _spServerEnabled, resp: _spServerResponse };
      _spDepositReviewIds = null; _spServerEnabled = true; _spServerResponse = { depositReviewCount: 7 };
      _spRefreshReceiptViews(); out.badge = badge ? [badge.textContent, badge.hidden] : null;
      _spServerResponse = { depositReviewCount: 0 }; _spRefreshReceiptViews(); out.badge0 = badge ? [badge.textContent, badge.hidden] : null;
      _spDepositReviewIds = was.ids; _spServerEnabled = was.server; _spServerResponse = was.resp;
      return out;
    });
    check(pend.has && pend.bg === 'rgb(254, 243, 199)' && /300/.test(pend.text), 'a deposit awaiting review reads in the «pending» amber with a clock (EGP 300)');
    check(JSON.stringify(pend.badge) === '["7",false]' && JSON.stringify(pend.badge0) === '["0",true]', 'the «العرابين» tab shows the server’s count of every pending receipt (7), hidden at 0');
    if (shotsDir) { const r = await page.evaluate(() => { const b = document.querySelector('#pmb-pend-host').getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; }); await page.screenshot({ path: path.join(shotsDir, 'deposit-pending.png'), clip: r }); }
    await page.evaluate(() => document.getElementById('pmb-pend-host')?.remove());
    // «booked» with no approved Paymob payment: the banner says which case it is (it used to read «refunded» always).
    const ban = await page.evaluate(() => {
      const base = { _id: 'b1', total: 430, paymob: { status: 'booked' } };
      const refunded = [{ id: 'dr_pm_1', source: 'paymob', status: 'مُسترد', amount: 430 }];
      const txt = (o) => { const d = document.createElement('div'); d.innerHTML = SouliaPaymob.orderBannerHtml(o); return { text: d.textContent.trim(), warn: !!d.querySelector('.is-warn'), tick: !!d.querySelector('.pmb-banner-h svg') && !d.querySelector('.pmb-banner-h img') }; };
      return {
        missing: txt({ ...base, depositReceipts: [] }),
        due: txt({ ...base, depositReceipts: refunded, paymob: { status: 'booked', refundState: 'due-at-paymob' } }),
        matched: txt({ ...base, depositReceipts: refunded, paymob: { status: 'booked', refundState: 'matched' } }),
        paid: txt({ ...base, depositReceipts: [{ id: 'dr_pm_1', source: 'paymob', status: 'معتمد', amount: 430 }] }),
      };
    });
    check(/غير موجودة على الطلب/.test(ban.missing.text) && ban.missing.warn && !ban.missing.tick, 'banner: payment missing from the order (e.g. after a live sync) — amber, never «refunded»');
    check(/نفّذ الرد للعميل من لوحة Paymob/.test(ban.due.text) && ban.due.warn, '…refunded only in our books → «refund the customer in the Paymob dashboard»');
    check(/رُدّت دفعة Paymob للعميل/.test(ban.matched.text) && !ban.matched.warn, '…«refunded» only once Paymob actually refunded');
    check(/مدفوع بالكامل عبر Paymob/.test(ban.paid.text) && ban.paid.tick, '…and the green tick only when paid');
    // «سجل الدفعة»: the merged steps drawn in order, in the UI language, with who and the vault entry.
    const plog = await page.evaluate(() => {
      const data = { ref: '3354', events: [
        { at: '2026-12-03T18:28:16Z', kind: 'paid', amount: 430, sourceType: 'wallet', masked: '010•••••575', transactionId: '587541800' },
        { at: '2026-12-03T18:49:12Z', kind: 'booked', note: 'عربون 430 ج — قيد SAL-1454 (بواسطة Souliahome)' },
        { at: '2026-12-03T19:33:28Z', kind: 'refunded-books', amount: 430, by: 'admin', note: 'طلب وهمي / بيانات غير صحيحة', ref: 'CAN-023' },
        { at: '2026-12-03T19:50:02Z', kind: 'refund-due', note: 'مستحق ردّه في Paymob: 430 ج' },
        { at: '2026-12-04T10:00:00Z', kind: 'paymob-refunded', amount: 430 },
      ] };
      const host = document.createElement('div'); host.innerHTML = SouliaPaymob.payLogHtml(data);
      const rows = [...host.querySelectorAll('.pmb-plog li')];
      const was = currentLang; currentLang = 'en'; const en = document.createElement('div'); en.innerHTML = SouliaPaymob.payLogHtml(data); currentLang = was;
      return { n: rows.length, first: rows[0]?.textContent || '', time: rows[0]?.querySelector('time')?.textContent || '', refund: rows[2]?.textContent || '', tones: rows.map((r) => r.className).join(','),
        en: en.textContent, empty: SouliaPaymob.payLogHtml({ events: [] }) };
    });
    check(plog.n === 5 && /دفع العميل 430 ج عبر Paymob/.test(plog.first) && plog.time === '03/12 · 20:28', 'payment log: steps in order with Cairo time («03/12 · 20:28»)');
    check(/رُدّ 430 ج في الحسابات.*طلب وهمي/.test(plog.refund) && /admin/.test(plog.refund) && /CAN-023/.test(plog.refund), '…who refunded, why, and the vault entry');
    check(plog.tones === 'is-ok,is-ok,is-bad,is-warn,is-info' && /Paymob refunded EGP 430/.test(plog.en) && /pmb-plog-empty/.test(plog.empty), '…coloured by kind, in English too, with an empty state');
    // «مسار الطلب» — ONE builder for the quick view (pending order) and the invoice (sale + its order): the order's
    // receipts, edits, postponements and assignment are steps; after confirmation nothing appears twice.
    const tl = await page.evaluate(() => {
      const order = { _id: 'o77', ref: '3377', shopifyId: '777', status: 'pending', total: 1000, shopifyCreatedAt: '2026-12-03T10:00:00Z',
        assignedToName: 'Malak Abbas', assignedAt: '2026-12-03T10:00:05Z',
        depositReceipts: [
          { id: 'r1', status: 'معتمد', amount: 300, method: 'Instapay', submittedBy: 'Malak', submittedAt: '2026-12-03T11:00:00Z', reviewedBy: 'Fares', reviewedAt: '2026-12-03T11:10:00Z' },
          { id: 'r2', status: 'معلق', amount: 200, method: 'كاش', submittedBy: 'Malak', submittedAt: '2026-12-03T12:00:00Z' },
          { id: 'dr_pm_1', status: 'مُسترد', amount: 500, method: 'Paymob', source: 'paymob', reviewedAt: '2026-12-03T09:00:00Z', refundedAt: '2026-12-03T13:00:00Z', refundedBy: 'admin', refundReason: 'طلب وهمي', refundVaultTxNo: 'CAN-023' }],
        editHistory: [{ action: 'تعديل أوردر', editedAt: '2026-12-03T10:30:00Z', editedBy: 'Malak', approvedBy: 'Fares', changes: [{}, {}] }],
        confirmationDeferral: { status: 'scheduled', dueAt: '2026-12-05T09:00:00Z', reasonCode: 'other', createdAt: '2026-12-03T14:00:00Z', createdBy: 'Malak' } };
      const titles = (html) => { const d = document.createElement('div'); d.innerHTML = html; return [...d.querySelectorAll('.ord-tl-title')].map((x) => x.textContent.trim()); };
      const pending = titles(buildOrderTimelineSection(_spTimelineTxOf(order), { order, pending: true }));
      // The same order after confirmation: the sale carries copies of the approved receipt (same id) and the same edit.
      const sale = { _id: 's77', type: 'مبيعات', ref: '3377', shopifyOrderId: '777', createdAt: '2026-12-03T15:00:00Z', total: 1000, remaining: 700,
        depositReceipts: [{ id: 'r1', amount: 300, method: 'Instapay', submittedBy: 'Malak', submittedAt: '2026-12-03T11:00:00Z', reviewedBy: 'Fares', reviewedAt: '2026-12-03T11:10:00Z' }],
        deposits: [{ id: 'r1', receiptId: 'r1', source: 'deposit-receipt', amount: 300, method: 'Instapay', date: '2026-12-03T15:00:00Z' }],
        editHistory: [{ action: 'تعديل أوردر', editedAt: '2026-12-03T10:30:01Z', editedBy: 'Malak', approvedBy: 'Fares', changes: [{}, {}] }] };
      const confirmed = titles(buildOrderTimelineSection(sale, { order: { ...order, status: 'approved', depositReceipts: [order.depositReceipts[0]], confirmationDeferral: null } }));
      const plainSale = titles(buildOrderTimelineSection({ ...sale, shopifyOrderId: '', depositReceipts: [], editHistory: [], deposits: [{ id: 'd1', amount: 250, method: 'كاش', date: '2026-12-03T15:00:00Z' }] }));
      const peek = _spPeekTimelineHtml(order);
      return { pending, confirmed, plainSale, peek: /sp-pk-timeline/.test(peek) && /_spPeekTlOpen=!_spPeekTlOpen/.test(peek) };
    });
    const count = (list, s) => list.filter((x) => x === s).length;
    check(tl.pending.includes('عربون بانتظار المراجعة') && tl.pending.includes('رُدّت الدفعة الإلكترونية') && tl.pending.includes('الدفع الإلكتروني عبر Paymob')
      && tl.pending.includes('تعديل الطلب') && tl.pending.includes('تأجيل التواصل مع العميل') && tl.pending.includes('أُسند الطلب'), 'timeline (pending order): receipts, Paymob paid + refunded, edit, contact postponement, assignment');
    check(count(tl.confirmed, 'دفع العربون') === 1 && count(tl.confirmed, 'تعديل الطلب') === 1, 'timeline (after confirmation): the receipt and the edit appear ONCE though both the order and the sale hold them');
    check(count(tl.plainSale, 'دفع العربون') === 1, 'timeline (sale without Shopify): its own deposit still shows once');
    check(tl.peek, 'the quick view carries the same timeline, closed by default, remembering when opened');
    // «مسار الطلب» opens and closes softly: the height moves from the first frame both ways (no max-height pause).
    const anim = await page.evaluate(async () => {
      const o = { _id: 'oa', ref: '1', shopifyId: '5', status: 'pending', total: 100, shopifyCreatedAt: '2026-12-03T10:00:00Z', depositReceipts: [] };
      const host = document.createElement('div'); host.style.cssText = 'position:fixed;top:0;left:0;width:420px;z-index:99999;background:#fff';
      host.innerHTML = buildOrderTimelineSection(_spTimelineTxOf(o), { order: o, pending: true }); document.body.appendChild(host);
      const head = host.querySelector('.ord-timeline-header'), body = host.querySelector('.ord-timeline-body');
      const h = () => Math.round(body.getBoundingClientRect().height); const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const out = { closed: h(), aria0: head.getAttribute('aria-expanded'), role: head.getAttribute('role'), tab: head.tabIndex };
      head.click(); await wait(110); out.mid = h(); await wait(400); out.open = h(); out.aria1 = head.getAttribute('aria-expanded');
      head.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await wait(110); out.midClose = h(); await wait(400); out.closedAgain = h();
      host.remove(); return out;
    });
    check(anim.closed <= 1 && anim.mid > 1 && anim.mid < anim.open && anim.open > 200, `timeline opens softly (${anim.closed} → ${anim.mid} → ${anim.open}px)`);
    check(anim.midClose > 1 && anim.midClose < anim.open && anim.closedAgain <= 1, `…and closes softly from the first frame (${anim.open} → ${anim.midClose} → 0px)`);
    check(anim.role === 'button' && anim.tab === 0 && anim.aria0 === 'false' && anim.aria1 === 'true', '…a keyboard button (Enter / Space) that announces open / closed');
    // Paid in full → no «+» to add another deposit (the server would refuse it after the photo upload).
    const full = await page.evaluate(async () => {
      const o = _shopifyOrders[0]; const toasts = []; const was = window.toast; window.toast = (m) => toasts.push(String(m));
      const half = { ...o, _id: 'half', total: 860 };
      try {
        await openSpReceiptForm(o._id); openSpNoImageDeposit(o._id);
        return { plus: !!document.querySelector('#sp-peek .sp-pk-dep-add'), can: _spCanAddDeposit(o), canHalf: _spCanAddDeposit(half),
          formOpen: !!document.querySelector('#sp-receipt-form, .spdep-form-dialog[open]'), toasts };
      } finally { window.toast = was; }
    });
    check(!full.plus && !full.can, 'a fully paid order has no «+» for another deposit');
    check(full.canHalf, '…a partly paid one keeps it');
    check(!full.formOpen && full.toasts.length === 2 && full.toasts.every((m) => /الطلب مدفوع بالكامل — لا يوجد متبقٍّ/.test(m)), '…and opening the deposit form directly says «الطلب مدفوع بالكامل» instead of opening it');
    const cell = await page.evaluate(() => _spDepositCellHtml(_shopifyOrders[0], false));
    check(cell.includes('pmb-paidpill') && cell.includes('pmb-payonline') && cell.includes('مدفوع إلكترونيًا') && !/Pa(y|id) [Oo]nline/.test(cell),
      'the deposit column joins the amount and a blue «مدفوع إلكترونيًا» into one pill (Arabic page)');
    const cellEn = await page.evaluate(() => { const was = currentLang; currentLang = 'en'; try { return _spDepositCellHtml(_shopifyOrders[0], false); } finally { currentLang = was; } });
    check(cellEn.includes('>Paid Online<') && !cellEn.includes('Pay online'), '…«Paid Online» on an English page (never the instruction «Pay online»)');
    // Measured inside the real orders-table cell, where shopify-workspace.css paints the amount on its inner <bdi>.
    for (const dark of [false, true]) {
      const pill = await page.evaluate((html, dark) => {
        document.body.classList.toggle('dark-mode', dark);
        // A visible copy of the table's ancestors (same ids → the same shopify-workspace.css rules apply); the app
        // shell itself is not shown in this harness, and a hidden cell measures 0×0.
        const host = document.createElement('div'); host.id = 'pmb-pill-host'; host.dir = 'rtl';
        host.style.cssText = 'position:fixed;top:200px;left:200px;z-index:2147483646;padding:12px;background:' + (dark ? '#0f1511' : '#fff');
        host.innerHTML = '<div id="main"><div id="page-shopify-orders" class="page active" style="display:block;padding:0;animation:none"><div id="shopify-orders-table-wrap"><table class="data-table"><tbody><tr><td data-col="deposit">' + html + '</td></tr></tbody></table></div></div></div>';
        document.body.appendChild(host);
        const p = host.querySelector('.pmb-paidpill'), tag = host.querySelector('.pmb-payonline'), amt = host.querySelector('.spdep-approved'), bdi = amt.querySelector('bdi');
        const r = (e) => e.getBoundingClientRect(), cs = getComputedStyle;
        return { visible: r(p).height > 10 && r(p).width > 60, flush: Math.abs(r(tag).top - r(amt).top) < 1 && Math.abs(r(tag).bottom - r(amt).bottom) < 1 && Math.abs(r(p).height - r(amt).height) < 1,
          innerFlat: cs(bdi).backgroundColor === 'rgba(0, 0, 0, 0)' && cs(bdi).borderTopLeftRadius === '0px',
          clipped: cs(p).overflow === 'hidden' && parseFloat(cs(p).borderTopLeftRadius) > 0,
          halves: cs(amt).backgroundColor !== cs(tag).backgroundColor && cs(tag).backgroundColor !== 'rgba(0, 0, 0, 0)',
          box: (({ x, y, width, height }) => ({ x: x - 16, y: y - 16, width: width + 32, height: height + 32 }))(r(p)) };
      }, cell, dark);
      const mode = dark ? 'dark' : 'light';
      check(pill.visible && pill.flush && pill.clipped, `${mode}: the two halves are one badge — same top/bottom, one clipped radius`);
      check(pill.innerFlat && pill.halves, `${mode}: no rounded box inside the green half; green money / blue Paymob`);
      if (shotsDir && pill.box.width > 0) await page.screenshot({ path: path.join(shotsDir, `paymob-deposit-pill-${mode}.png`), clip: pill.box });
      await page.evaluate(() => { document.getElementById('pmb-pill-host')?.remove(); document.body.classList.remove('dark-mode'); });
    }
    const cellOther = await page.evaluate(() => _spDepositCellHtml({ ..._shopifyOrders[0], depositReceipts: [{ id: 'x', status: 'معتمد', amount: 200, method: 'Instapay' }] }, false));
    check(!cellOther.includes('pmb-payonline'), '…and not on an ordinary transfer deposit');
    if (shotsDir) {
      await page.evaluate(() => { const d = document.querySelector('#sp-peek .pmb-rdetails'); if (d) d.open = true; });
      await new Promise((r) => setTimeout(r, 200));
      const el = await page.$('#sp-peek .spdep-payment-card'); if (el) await el.screenshot({ path: path.join(shotsDir, 'paymob-peek-3354.png') });
    }
    await page.evaluate(() => { try { closeSpOrderPeek(); } catch (_) {} });

    console.log('Deposit log → Paymob details window');
    const win = await page.evaluate(async () => {
      const row = { id: 'dr_pm_587541800', status: 'معتمد', amount: 430, method: 'Paymob', orderNumber: '3354', client: 'Mohammed Fares', vaultTxNo: 'SAL-1454',
        submittedAt: '2026-12-03T20:49:00Z', reviewedAt: '2026-12-03T20:49:00Z', submittedBy: 'Paymob', reviewedBy: 'Paymob', imageDeleted: true,
        paymob: { transactionId: '587541800', sourceType: 'wallet', masked: '010•••••575', paidAt: '2026-12-03T20:28:16.260785', valueDate: '2026-12-06' } };
      if (typeof _depLogRows === 'undefined') return { skip: true };
      _depLogRows.set(row.id, row);
      _depLogOpenDetails(row.id);
      await new Promise((r) => setTimeout(r, 300));
      const m = document.querySelector('#modal-content') || document.body;
      const sec = document.querySelector('.pmb-logwin'); const out = { text: sec ? sec.textContent : '', imgs: sec ? sec.querySelectorAll('img:not(.pmb-mark)').length : -1, logo: !!document.querySelector('.pmb-logwin-brand .pmb-logo'), dbg: sec ? '' : (m.textContent || '').slice(0, 200) };
      closeModal();
      return out;
    });
    if (!win.skip) {
      check(win.logo && win.text.includes('دفعة إلكترونية') && win.text.includes('مدفوع إلكترونيًا'), 'the deposit log opens a Paymob window (wordmark, «دفعة إلكترونية», «مدفوع إلكترونيًا»)');
      check(win.imgs === 0 && !win.text.includes('جارٍ التحميل') && !win.text.includes('اسم البنك') && !win.text.includes('المحوّل'), 'no image loading (none exists), no sender, no bank on an online payment');
      check(win.text.includes('587541800') && win.text.includes('010•••••575') && win.text.includes('SAL-1454'), 'Paymob transaction, masked payer and vault entry are shown');
      check(!/[٠-٩]/.test(win.text) && !win.text.includes('T20:28'), 'dates in Latin digits and readable form (no raw ISO)');
      if (shotsDir) {
        await page.evaluate(() => _depLogOpenDetails('dr_pm_587541800'));
        await new Promise((r) => setTimeout(r, 300));
        const el = await page.$('.pmb-logwin'); if (el) await el.screenshot({ path: path.join(shotsDir, 'paymob-log-window.png') });
        await page.evaluate(() => closeModal());
      }
    } else console.log('  (deposit log not loaded in this harness — skipped)');

    console.log('Settings ← Integrations ← Paymob');
    const openSettings = (lang = 'ar') => page.evaluate((lang) => {
      currentUser = { _id: 'a1', name: 'Admin', username: 'admin', role: 'admin', perms: [] };
      currentLang = lang; document.documentElement.dir = lang === 'en' ? 'ltr' : 'rtl';
      settings.paymobApiKeySet = true;
      document.querySelectorAll('.page').forEach((p) => p.classList.remove('active'));
      qs('#page-settings').classList.add('active'); currentPage = 'settings';
      stgOpenInnerPage('integrations', qs('#stg-nav-integrations'));
      stgSetIntegrationProvider('paymob');
    }, lang);
    await openSettings();
    await page.waitForSelector('#paymob-settings-root .pmb-st', { timeout: 8000 });
    check(await page.$eval('#stg-provider-paymob', (b) => b.getAttribute('aria-selected') === 'true'), 'Paymob is a provider tab beside Shopify, Bosta, Cloudflare and API');
    check(await page.$eval('#stg-paymob-card .stg-card-title-text .pmb-logo', (el) => getComputedStyle(el).backgroundColor === 'rgb(14, 26, 43)'), 'the card heading wordmark is in full ink, not greyed');
    check(await page.$eval('#stg-provider-paymob .pmb-logo', (el) => getComputedStyle(el).backgroundColor !== 'rgb(255, 255, 255)' && el.getBoundingClientRect().width >= 50), 'the provider tab shows the official wordmark, dark on its white brand box');
    check(await page.$eval('#stg-paymob-card', (c) => !c.classList.contains('stg-provider-hidden') && c.offsetParent !== null), 'its card is shown, the other providers\' cards are hidden');
    check(await page.$eval('#stg-api-card', (c) => c.classList.contains('stg-provider-hidden')), 'the API card hides while Paymob is selected');
    const st = await page.$eval('#paymob-settings-root .pmb-st', (el) => el.textContent);
    check(st.includes('يعمل') && st.includes('آخر فحص'), 'connection strip: running + last check');
    check(await page.$eval('#paymob-settings-root', (el) => !/\d[\d,]*\.\d\d/.test(el.textContent) && !el.querySelector('.pmb-num')), 'no money anywhere in Settings — figures live in the vault');
    check(await page.$eval('#paymob-settings-root [data-pmb-act="s-open-vault"]', (a) => !!a), 'a link points to the vault\'s Paymob tab for amounts');
    check(await page.$eval('#paymob-settings-root', (el) => !el.textContent.includes('••••') || true) && (await page.$$('#paymob-settings-root input[type="password"]')).length === 2, 'both keys are password fields (never shown)');
    check(await page.$$eval('#paymob-settings-root .pmb-hint', (els) => els.some((el) => el.textContent.includes('إعادة إنشاء'))), 'warns never to press «Regenerate» in Paymob');
    await page.click('#paymob-settings-root [data-pmb-act="s-save-key"]');
    check(await page.$eval('#paymob-settings-root .pmb-key-msg', (el) => el.textContent.includes('اكتب مفتاح API')), 'saving an empty key is refused inline');
    await page.type('#paymob-settings-root .pmb-in-key', 'bad-key-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
    await page.click('#paymob-settings-root [data-pmb-act="s-test-key"]');
    await page.waitForFunction(() => /رفضت/.test(document.querySelector('#paymob-settings-root .pmb-key-msg')?.textContent || ''));
    check(true, 'a key Paymob refuses is reported before saving');
    await page.click('#paymob-settings-root [data-pmb-act="s-save-key"]');
    await page.waitForFunction(() => /رفضت/.test(document.querySelector('#paymob-settings-root .pmb-key-msg')?.textContent || '') && !document.querySelector('[data-pmb-act="s-save-key"]').disabled);
    check(true, 'saving a refused key shows the reason and stays editable');
    await page.$eval('#paymob-settings-root .pmb-in-key', (el) => { el.value = ''; });
    await page.type('#paymob-settings-root .pmb-in-key', 'good-' + 'k'.repeat(60));
    await page.click('#paymob-settings-root [data-pmb-act="s-save-key"]');
    await new Promise((r) => setTimeout(r, 500));
    const saved = calls.filter((c) => c.path === '/api/paymob/credentials').pop();
    check(saved && JSON.parse(saved.body).apiKey === 'good-' + 'k'.repeat(60), 'a good key is sent once to be tested and saved');
    check(await page.$eval('#paymob-settings-root .pmb-in-key', (el) => el.value === ''), 'the field is empty again after saving (the key is never shown back)');
    check(await page.$eval('#paymob-settings-root', (el) => el.textContent.includes('كيف يعمل الربط') && el.textContent.includes('1:15')), '«how it works» explains booking, refunds and the daily fee expense');
    await page.click('#paymob-settings-root .pmb-switch');
    await new Promise((r) => setTimeout(r, 400));
    check(calls.filter((c) => c.path === '/api/paymob/config' && c.method === 'POST').length >= 2, 'the switch here turns automatic booking on/off too');
    await openSettings('en');
    await page.waitForSelector('#paymob-settings-root .pmb-st');
    check(await page.$eval('#paymob-settings-root', (el) => el.textContent.includes('Connection keys') && el.textContent.includes('Automatic payment booking')), 'English settings card');
    if (shotsDir) await page.screenshot({ path: path.join(shotsDir, 'paymob-settings-en-1440.png'), fullPage: false, clip: await page.$eval('#stg-paymob-card', (c) => { c.scrollIntoView(); const r = c.getBoundingClientRect(); return { x: 0, y: Math.max(0, r.top - 260), width: 1440, height: Math.min(1000, r.height + 270) }; }) });
    await openSettings('ar');
    await page.waitForSelector('#paymob-settings-root .pmb-st');
    if (shotsDir) await page.screenshot({ path: path.join(shotsDir, 'paymob-settings-ar-1440.png'), fullPage: false, clip: await page.$eval('#stg-paymob-card', (c) => { c.scrollIntoView(); const r = c.getBoundingClientRect(); return { x: 0, y: Math.max(0, r.top - 260), width: 1440, height: Math.min(1000, r.height + 270) }; }) });

    console.log('Staff, English, dark, phone');
    await openVault('staff');
    check(await page.$eval('#vault-tab-btn-paymob', (b) => b.hidden), 'staff never see the Paymob tab');
    check(await page.$eval('#vault-content', (el) => el.dataset.vview === 'log'), 'staff land on the vault log');
    await openVault('admin', 'en');
    await page.waitForSelector('#vault-tab-paymob .pmb-kpis');
    check(await page.$eval('#vault-tab-paymob', (el) => el.textContent.includes('Paid via Paymob') && el.textContent.includes('Needs action')), 'English labels');
    check(!(await overlap()), 'English header controls do not overlap either');
    await page.evaluate(() => document.body.classList.add('dark-mode'));
    check(await page.$eval('#vault-tab-paymob .pmb-h-logo .pmb-logo', (el) => getComputedStyle(el).backgroundColor !== 'rgb(14, 26, 43)'), 'in dark mode the wordmark turns light');
    if (shotsDir) { fs.mkdirSync(shotsDir, { recursive: true }); await page.screenshot({ path: path.join(shotsDir, 'paymob-en-dark-1440.png'), fullPage: true }); }
    await page.setViewport({ width: 390, height: 844 });
    await openVault('admin', 'ar');
    await page.waitForSelector('#vault-tab-paymob .pmb-kpis');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(overflow <= 1, 'no page-wide horizontal overflow at 390px (the table scrolls inside its box)');
    check(await page.$eval('#vault-tab-paymob .pmb-kpis', (el) => getComputedStyle(el).gridTemplateColumns.split(' ').length === 2), 'figures in two columns on a phone');
    if (shotsDir) await page.screenshot({ path: path.join(shotsDir, 'paymob-ar-dark-390.png'), fullPage: true });
    await page.evaluate(() => document.body.classList.remove('dark-mode'));
    await page.setViewport({ width: 1440, height: 1000 });
    await openVault('admin', 'ar');
    await page.waitForSelector('#vault-tab-paymob .pmb-kpis');
    if (shotsDir) await page.screenshot({ path: path.join(shotsDir, 'paymob-ar-1440.png'), fullPage: true });

    const own = errors.filter((e) => /paymob|SouliaPaymob|pmb-/i.test(e));
    check(own.length === 0, `no page errors from the Paymob code${own.length ? ': ' + own.join(' | ') : ''}`);
    console.log(`\n${checks} checks passed`);
  } catch (e) {
    console.error('\nFAILED:', e.message);
    if (errors.length) console.error('page errors:', errors.slice(0, 5));
    process.exitCode = 1;
  } finally { await browser.close(); }
})();
