// Settling lost pieces against a count (Dec 14, 2026): Code 32 case — balance 20, 20 available codes,
// 1 lost piece never written off whose stock already left → «19 of 20» and «1 coded, outside the balance».
// The popover explains the lost piece instead of offering «add 1 to the balance», and the count dialog
// states the outcome before the click. Runs over the shipped page with a mocked API.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require('puppeteer');
const origin = process.env.TEST_ORIGIN || 'http://127.0.0.1:8080';
const output = path.resolve(__dirname, '../../../artifacts/inventory-lost-reconcile');
const PID = '69ebc17ac7524ff8f691c8c1';
const stock = [{ _id: PID, code: 'Code 32', name: 'Ribbon Storage', sellPrice: 650, buyPrice: 250, current: 20,
  warehouseBalances: { MAIN: 20 }, openingBalance: 0, purchases: 20, sales: 0, returnsToStock: 0, minStock: 2, isActive: true }];
const breakdown = { [PID]: { byWarehouse: { MAIN: { reserved: 0, reservedOrders: [], damaged: 0, lost: 1, inspection: 0, coded: 20 } }, incoming: 0, incomingOrders: [] } };
const facts = { productId: PID, productName: 'Ribbon Storage', productCode: 'Code 32', warehouseCode: 'MAIN', balance: 20, underReview: 0, coded: 20,
  lost: [{ unitId: '6af72a7d34661ce319f8c05a', code: 'U-0000-1598-2' }] };

(async () => {
  fs.mkdirSync(output, { recursive: true });
  const browser = await puppeteer.launch({ headless: true });
  let passed = 0;
  const ok = (cond, msg) => { assert(cond, msg); passed++; };
  try {
    const page = await browser.newPage(), errors = [], posts = [];
    page.on('pageerror', error => errors.push(error.stack));
    await page.setViewport({ width: 1440, height: 900 });
    await page.evaluateOnNewDocument(() => {
      localStorage.setItem('token', 'lost-reconcile-test');
      for (const id of ['', 'undefined', 'u1']) localStorage.setItem('soulia-push-prompt:' + id, 'dismissed');
      localStorage.setItem('user', JSON.stringify({ _id: 'u1', name: 'Owner', role: 'admin', perms: [] }));
    });
    let settled = false;
    await page.setRequestInterception(true);
    page.on('request', request => {
      const url = new URL(request.url()), pathname = url.pathname;
      if (!pathname.startsWith('/api/')) return request.continue();
      const respond = (data, status = 200) => request.respond({ status, contentType: 'application/json', body: JSON.stringify(data) });
      if (pathname === '/api/inventory-movements/lost-reconcile' && request.method() === 'GET') return respond(facts);
      if (pathname === '/api/inventory-movements/lost-reconcile' && request.method() === 'POST') {
        posts.push(JSON.parse(request.postData())); settled = true;
        return respond({ insideBalance: 0, absorbed: 1, movement: {} }, 201);
      }
      if (pathname === '/api/transactions/inventory') return respond(stock);
      if (pathname === '/api/transactions/inventory/breakdown') return respond(settled
        ? { [PID]: { ...breakdown[PID], byWarehouse: { MAIN: { ...breakdown[PID].byWarehouse.MAIN, lost: 0 } } } } : breakdown);
      if (pathname === '/api/auth/me') return respond({ _id: 'u1', name: 'Owner', role: 'admin', perms: [] });
      if (pathname === '/api/settings') return respond({ lang: 'ar' });
      if (pathname === '/api/notifications' || pathname === '/api/notifications/preferences') return respond({ preferences: { enabled: false }, subscriptions: [] });
      if (pathname === '/api/products') return respond(stock);
      if (pathname === '/api/warehouses') return respond([{ code: 'MAIN', name: 'Main', active: true, isDefault: true }]);
      if (pathname === '/api/transactions/startup-overview') return respond({ rows: [], activeCount: 0 });
      if (pathname === '/api/collections/product-links') return respond({});
      return respond([]);
    });
    await page.goto(origin + '/#inventory', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof currentPage !== 'undefined' && currentPage === 'inventory' && !document.querySelector('#splash-screen'));
    await page.waitForFunction(() => window.InvOverview?.loaded() && document.querySelectorAll('#inv-tbody .inv-row').length === 1);
    await new Promise(r => setTimeout(r, 600));

    ok(await page.$eval('#inv-tbody .invo-ready strong', el => el.textContent.trim() === '19'), 'before: ready 19');
    await page.click('#inv-tbody .invo-gap');
    const pop = await page.$eval('.invo-pop', el => el.textContent.replace(/\s+/g, ' '));
    ok(/مسجّلة «مفقودة» ولم تُشطب/.test(pop), 'gap popover names the lost piece as the cause: ' + pop);
    ok(!/تصحيح الرصيد/.test(pop), 'no «correct the balance» while a lost piece explains the gap');
    ok(/تسوية المفقود بالجرد/.test(pop), 'offers settling the lost piece by count');
    await page.screenshot({ path: path.join(output, 'gap-lost-ar.png') });
    await page.click('.invo-pop .invo-pop-action');
    await page.waitForSelector('#lrc-count');
    const dlg = await page.$eval('.lrc', el => el.textContent.replace(/\s+/g, ' '));
    ok(/U-0000-1598-2/.test(dlg) && /الرصيد/.test(dlg), 'dialog lists the lost code and the balance');
    ok(await page.$eval('[data-lrc-go]', b => b.disabled), 'settle disabled before a count');
    await page.type('#lrc-count', '21');
    ok(await page.$eval('[data-lrc-result]', el => el.classList.contains('is-bad') && /أكثر من الرصيد/.test(el.textContent)), 'count above the balance refused in place');
    ok(await page.$eval('[data-lrc-go]', b => b.disabled), 'settle stays disabled');
    await page.click('#lrc-count', { clickCount: 3 }); await page.type('#lrc-count', '٢٠');
    const res = await page.$eval('[data-lrc-result]', el => el.textContent.replace(/\s+/g, ' '));
    ok(/خرج رصيدها سابقًا/.test(res) && /صالح للبيع بعد التسوية: 20/.test(res) && !/تُخصم من الرصيد/.test(res), 'Arabic digits: 20 counted → closed with no movement, ready 20: ' + res);
    await page.screenshot({ path: path.join(output, 'dialog-ar.png') });
    await page.click('#lrc-count', { clickCount: 3 }); await page.type('#lrc-count', '19');
    ok(/تُخصم من الرصيد \(−1\)/.test(await page.$eval('[data-lrc-result]', el => el.textContent)), '19 counted → one written off');
    await page.click('#lrc-count', { clickCount: 3 }); await page.type('#lrc-count', '20');
    await page.click('[data-lrc-go]');
    await page.waitForFunction(() => !document.querySelector('#modal-overlay.active'));
    ok(posts.length === 1 && posts[0].shelfCount === 20 && posts[0].productId === PID && posts[0].warehouseCode === 'MAIN' && /^lostrec:/.test(posts[0].requestKey), 'one POST with the count: ' + JSON.stringify(posts));
    await page.waitForFunction(() => document.querySelector('#inv-tbody .invo-ready strong')?.textContent.trim() === '20', { timeout: 5000 });
    ok(!(await page.$('#inv-tbody .invo-gap')), 'after: ready 20, no code outside the balance');

    // English + dark.
    await page.evaluate(() => { currentLang = 'en'; document.documentElement.dir = 'ltr'; applyLang(); document.body.classList.add('dark-mode'); window.InvOverview.reconcileLost('69ebc17ac7524ff8f691c8c1', 'MAIN'); });
    await page.waitForSelector('#lrc-count');
    await page.type('#lrc-count', '20');
    ok(/already left the balance/.test(await page.$eval('[data-lrc-result]', el => el.textContent)), 'English outcome');
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'no sideways scroll');
    await page.screenshot({ path: path.join(output, 'dialog-en-dark.png') });
    assert.deepEqual(errors, []);
    console.log(`PASS inventory lost reconcile: ${passed} checks`);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
