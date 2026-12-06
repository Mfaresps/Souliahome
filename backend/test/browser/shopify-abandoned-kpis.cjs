/* «السلات المتروكة» summary cards = the orders tab's cards, and the page header's ⋯ menu shows each tab's own options
 * (Dec 4, 2026, owner). Over the SHIPPED index.html + its local files in Chromium; every request is intercepted.
 * Run: node backend/test/browser/shopify-abandoned-kpis.cjs [--shots <dir>]
 */
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const PUB = path.resolve(__dirname, '../../../frontend/public');
const html = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
const shotsDir = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : '';
let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; console.log('  ✓ ' + m); };

const ABN = {
  rows: [], total: 0, page: 1, pages: 1,
  counts: { active: 12, open: 12, mine: 3, later: 1, recovered: 4, done: 6, closed: 2, all: 20 },
  summary: { period: { listed: 20, value: 41250, open: 12, openValue: 26800, recovered: 4, recoveredValue: 8900, closed: 4, rate: 20 } },
};

async function open(browser, { lang, dark, width }) {
  const page = await browser.newPage();
  await page.setViewport({ width, height: 900 });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.setRequestInterception(true);
  page.on('request', req => {
    const url = new URL(req.url());
    const reply = d => req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(d) });
    if (url.origin === 'http://soulia.test' && url.pathname === '/') return req.respond({ status: 200, contentType: 'text/html', body: html });
    if (url.pathname === '/config.js') return req.respond({ status: 200, contentType: 'text/javascript', body: 'window.__ENV__={API_BASE_URL:""};' });
    const file = path.join(PUB, url.pathname.slice(1));
    if (url.origin === 'http://soulia.test' && /\.(js|css|svg|png)$/.test(url.pathname) && fs.existsSync(file)) {
      const t = url.pathname.endsWith('.css') ? 'text/css' : url.pathname.endsWith('.svg') ? 'image/svg+xml' : url.pathname.endsWith('.png') ? 'image/png' : 'text/javascript';
      return req.respond({ status: 200, contentType: t, body: fs.readFileSync(file) });
    }
    if (url.pathname.startsWith('/api/shopify/abandoned-checkouts/status')) return reply({ configured: true, lastRunAt: new Date().toISOString() });
    if (url.pathname.startsWith('/api/shopify/abandoned-checkouts/counts')) return reply(ABN.counts);
    if (url.pathname.startsWith('/api/shopify/abandoned-checkouts')) return reply(ABN);
    if (url.pathname.startsWith('/api/')) return reply([]);
    if (req.resourceType() === 'script') return req.respond({ status: 200, contentType: 'text/javascript', body: 'window.Chart=class{static register(){} destroy(){}};window.XLSX={utils:{}};window.io=()=>({on(){},emit(){},disconnect(){}});' });
    if (req.resourceType() === 'stylesheet') return req.respond({ status: 200, contentType: 'text/css', body: '' });
    return req.respond({ status: 200, contentType: 'text/plain', body: '' });
  });
  await page.goto('http://soulia.test/', { waitUntil: 'domcontentloaded' });
  await page.waitForNetworkIdle({ idleTime: 300, timeout: 15000 }).catch(() => {});
  await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation-duration:0s!important;animation-delay:0s!important}' });
  await page.evaluate(({ lang, dark }) => {
    localStorage.setItem('token', 't');
    currentUser = { _id: 'a1', name: 'Admin', username: 'admin', role: 'admin', perms: [] };
    currentLang = lang; document.documentElement.lang = lang; document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.body.classList.toggle('dark-mode', dark);
    try { localStorage.removeItem(_colsPrefKey('soulia_sp_kpi_hidden')); localStorage.removeItem(_colsPrefKey('soulia_abn_kpi_hidden')); } catch (_) {}
    const n = new Date();
    followUps = [];
    _shopifyOrders = Array.from({ length: 9 }, (_, i) => ({ _id: 'o' + i, ref: String(2700 + i), client: 'C' + i, status: 'pending',
      cancelled: i === 8, total: 500, shopifyCreatedAt: new Date(n.getTime() - (i + 1) * 60000).toISOString(),
      depositReceipts: i < 3 ? [{ id: 'r' + i, status: 'معتمد', amount: 200, method: 'Instapay' }] : [], items: [] }));
    transactions = []; inventoryCache = [];
    qs('#login-page').style.display = 'none'; qs('#app').style.display = ''; qs('#splash-screen')?.remove();
    document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
    qs('#page-shopify-orders').classList.add('active');
    currentPage = 'shopify-orders';
    if (typeof applyLang === 'function') try { applyLang(); } catch (_) {}
    renderShopifyOrders();
    if (typeof _initShopifySubnav === "function") _initShopifySubnav();
  }, { lang, dark });
  return { page, errors };
}

const menuItems = page => page.evaluate(() => [...document.querySelectorAll('#sp-tools-menu .sp-tools-panel > button')]
  .filter(b => !b.hidden && getComputedStyle(b).display !== 'none').map(b => b.id || b.textContent.trim()));
const tileShape = (page, host) => page.$$eval(`${host} .spk-tile`, ts => ts.map(t => {
  const r = t.getBoundingClientRect(), cs = getComputedStyle(t), val = t.querySelector('.spk-val'), lbl = t.querySelector('.spk-lbl');
  return { key: (t.className.match(/is-(received|confirmed|followup|cancelled|rate)\b/) || [])[1], tag: t.tagName, h: Math.round(r.height), w: Math.round(r.width), icon: !!t.querySelector('.spk-ic svg'), radius: cs.borderRadius, pad: cs.padding,
    border: cs.borderTopWidth + ' ' + cs.borderTopStyle, bg: cs.backgroundColor, valSize: getComputedStyle(val).fontSize, valWeight: getComputedStyle(val).fontWeight,
    valColor: getComputedStyle(val).color, lblSize: getComputedStyle(lbl).fontSize, lblColor: getComputedStyle(lbl).color, clickable: t.tagName === 'BUTTON' };
}));

(async () => {
  if (shotsDir) fs.mkdirSync(shotsDir, { recursive: true });
  const browser = await puppeteer.launch({ headless: true });
  try {
    for (const cfg of [{ lang: 'ar', dark: false, width: 1440 }, { lang: 'en', dark: true, width: 1440 }, { lang: 'ar', dark: false, width: 390 }]) {
      const { page, errors } = await open(browser, cfg);
      const tag = `${cfg.lang}${cfg.dark ? ' dark' : ''} ${cfg.width}`;
      const shot = async (name, sel) => { if (!shotsDir) return; const el = await page.$(sel); if (el) await el.screenshot({ path: path.join(shotsDir, `${name}-${cfg.lang}${cfg.dark ? '-dark' : ''}-${cfg.width}.png`) }); };
      // Phones start with both summaries hidden (as the orders tab always did); show them for the comparison.
      if (cfg.width < 800) await page.evaluate(() => { try { localStorage.setItem(_colsPrefKey('soulia_sp_kpi_hidden'), '0'); localStorage.setItem(_colsPrefKey('soulia_abn_kpi_hidden'), '0'); } catch (_) {} _spkRender(); });

      const WORD = await page.evaluate(() => ({ hide: _spkT('hide'), show: _spkT('show') }));
      // ── orders tab ──
      await page.waitForSelector('#sp-kpi .spk-tile .spk-val bdi');
      const ordersTiles = await tileShape(page, '#sp-kpi');
      const ordersMenu = await menuItems(page);
      await shot('orders-strip', '#sp-kpi');

      // ── abandoned tab ──
      await page.evaluate(() => switchShopifySubnav('abandoned'));
      await page.waitForFunction(() => document.querySelectorAll('#abn-kpis .spk-tile:not(.is-loading)').length === 4, { timeout: 8000 });
      const abnTiles = await tileShape(page, '#abn-kpis');
      const abnMenu = await menuItems(page);
      await shot('abandoned-strip', '#abn-kpis');
      if (process.argv.includes('--probe')) { console.log(JSON.stringify({ tag, ordersTiles: ordersTiles.slice(0, 2), abnTiles: abnTiles.slice(0, 2), ordersMenu, abnMenu }, null, 1)); await page.close(); continue; }

      // 1) the cards are the orders tab's cards
      const o = ordersTiles[0];
      ok(abnTiles.length === 4 && abnTiles.every(t => t.icon), `${tag}: every abandoned card carries its icon, like the orders cards`);
      // Card by card: the first card leads (larger figure, no divider before it) in both strips.
      const twin = i => ordersTiles.find(x => x.key === abnTiles[i].key) || ordersTiles[1];
      ok(abnTiles.every((t, i) => t.radius === twin(i).radius && t.pad === twin(i).pad && t.border === twin(i).border && t.bg === twin(i).bg), `${tag}: same frame (radius, padding, border, background)`);
      ok(abnTiles.every((t, i) => t.valSize === twin(i).valSize && t.valWeight === twin(i).valWeight && t.lblSize === twin(i).lblSize && t.lblColor === twin(i).lblColor), `${tag}: same type (figures ${o.valSize} / ${ordersTiles[1].valSize}, label ${o.lblSize})`);
      ok(!abnTiles.some(t => /236, 72, 153|244, 114, 182/.test(t.valColor)), `${tag}: no pink figures — the orders cards' colours`);
      // Desktop: one row, card for card. Phone: 4 cards sit 2×2 (the orders tab's 5 are 1 + 2 + 2), so only the range.
      const hMax = Math.max(...ordersTiles.map(x => x.h));
      ok(abnTiles.every((t, i) => cfg.width < 800 ? t.h <= hMax + 6 && t.h >= o.h - 2 : Math.abs(t.h - twin(i).h) <= 2), `${tag}: same height (orders ${ordersTiles.map(t => t.h).join('/')} · carts ${abnTiles.map(t => t.h).join('/')})`);
      ok(abnTiles.every(t => t.clickable), `${tag}: the cards are buttons (they filter the list, like the orders cards)`);

      // 2) the ⋯ menu shows the tab's own options
      ok(ordersMenu.includes('sp-kpi-toggle') && ordersMenu.includes('sp-tools-report'), `${tag}: orders tab menu has its summary toggle and report`);
      ok(abnMenu.includes('sp-kpi-toggle') && abnMenu.includes('sp-tools-report'), `${tag}: abandoned tab menu has a summary toggle and its report`);
      ok(!abnMenu.some(id => /sp-sync-old|import|openImportOldOrdersModal|sp-deposit-analysis|archive/i.test(id)) && !await page.evaluate(() => [...document.querySelectorAll('#sp-tools-menu .sp-tools-panel > button')].some(b => /openImportOldOrdersModal|openArchiveExport\('shopify'\)/.test(b.getAttribute('onclick') || '') && !b.hidden && getComputedStyle(b).display !== 'none')),
        `${tag}: orders-only options are not offered on the abandoned tab`);
      const lbl = await page.$eval('#sp-kpi-toggle-label', s => s.textContent.trim());
      ok(lbl === WORD.hide, `${tag}: abandoned tab says «${lbl}» while its cards are shown`);

      // 3) hide / show acts on THIS tab's cards, remembered per tab
      await page.evaluate(() => { document.getElementById('sp-tools-menu').open = true; document.getElementById('sp-kpi-toggle').click(); });
      const afterHide = await page.evaluate(() => ({ abnHidden: document.getElementById('abn-kpis').hidden || getComputedStyle(document.getElementById('abn-kpis')).display === 'none',
        label: document.getElementById('sp-kpi-toggle-label').textContent.trim(), saved: localStorage.getItem(_colsPrefKey('soulia_abn_kpi_hidden')),
        ordersSaved: localStorage.getItem(_colsPrefKey('soulia_sp_kpi_hidden')) }));
      ok(afterHide.abnHidden && afterHide.saved === '1', `${tag}: «Hide summary» hides the abandoned cards and remembers it`);
      ok(afterHide.label === WORD.show, `${tag}: the option now reads «${afterHide.label}»`);
      ok(afterHide.ordersSaved !== '1', `${tag}: the orders tab's choice is untouched`);
      await shot('abandoned-hidden', '#sp-abandoned-content');
      await page.evaluate(() => switchShopifySubnav('orders'));
      const ordersBack = await page.evaluate(() => ({ shown: !document.getElementById('sp-kpi').hidden && !!document.querySelector('#sp-kpi .spk-tile'), label: document.getElementById('sp-kpi-toggle-label').textContent.trim() }));
      ok(ordersBack.shown && ordersBack.label === WORD.hide, `${tag}: back on orders, its cards are still shown and the option reads «${ordersBack.label}»`);
      ok(!(await menuItems(page)).includes('nothing') && (await page.evaluate(() => !!document.querySelector('#sp-tools-menu [onclick*="openImportOldOrdersModal"]:not([hidden])'))), `${tag}: orders-only options come back on the orders tab`);
      await page.evaluate(() => switchShopifySubnav('abandoned'));
      const stillHidden = await page.evaluate(() => document.getElementById('abn-kpis').hidden);
      ok(stillHidden, `${tag}: the abandoned tab remembers its hidden summary`);
      await page.evaluate(() => { document.getElementById('sp-kpi-toggle').click(); });
      await page.waitForFunction(() => document.querySelectorAll('#abn-kpis .spk-tile').length === 4, { timeout: 5000 });
      ok(await page.evaluate(() => localStorage.getItem(_colsPrefKey('soulia_abn_kpi_hidden')) === '0'), `${tag}: «Show summary» brings the cards back`);

      // 4) a card filters the list (orders-tab behaviour)
      await page.click('#abn-kpis .spk-tile.is-followup');
      const pressed = await page.evaluate(() => ({ active: document.querySelector('#abn-kpis .spk-tile.is-followup')?.getAttribute('aria-pressed'), view: window.SouliaAbandoned?.view?.() }));
      await shot('abandoned-active', '#abn-kpis');
      ok(pressed.active === 'true', `${tag}: clicking «قيد المتابعة» marks the card active (view: ${pressed.view})`);
      ok(await page.evaluate(() => !document.querySelector('#sp-abandoned-content').scrollWidth || document.querySelector('#sp-abandoned-content').scrollWidth <= document.querySelector('#sp-abandoned-content').clientWidth + 1), `${tag}: nothing spills sideways`);
      ok(errors.length === 0, `${tag}: no page errors${errors.length ? ' — ' + errors.join(' | ') : ''}`);
      await page.close();
    }
    console.log(`abandoned summary cards + per-tab menu: ${checks} checks passed`);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
