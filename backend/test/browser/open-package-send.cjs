// «السماح بفتح الشحنة» (Dec 13, 2026): the send-to-Bosta dialog offers it unticked (admin / role key
// only), states what it does to THIS order (fee added to what the courier collects, or absorbed when the
// order is fully paid), shows the photos Bosta gets, refuses an order with no photo, and sends the choice.
// Also: the invoice-page confirmation carries the same choice, and the printed invoice has its own line.
// Needs the frontend server on :8080.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');

const id = n => String(n).padStart(24, '0');
const order = (n, extra = {}) => ({
  _id: id(n), ref: '880' + n, type: 'مبيعات', client: 'Customer ' + n, date: '2026-12-13',
  total: 900, remaining: 400, deposit: 500, pickupStatus: 'Preparing', pickupRef: 'PREP-O', prepCreatedAt: '2026-12-13',
  carrierCode: 'bosta', shipCo: 'Bosta', shippingAddress: 'Street 1', shippingGov: 'Cairo', shippingBostaCity: 'Cairo', phone: '0100000000' + n,
  items: [{ code: 'T', name: 'Basket', qty: 1, price: 900, total: 900, imageUrl: 'http://localhost:8080/vrobo.png' }], ...extra,
});
// ⚠ Like production: `transactions` holds LIGHT startup-overview rows (no items, no total).
const light = o => { const { items, total, ...rest } = o; return rest; };
let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; };

async function open(browser, { user, lang = 'ar', dark = false, width = 1440, orders }) {
  const page = await browser.newPage(), errors = [], bodies = [];
  await page.setViewport({ width, height: 900 });
  page.on('pageerror', e => errors.push(e.message));
  await page.evaluateOnNewDocument((user, lang, dark) => {
    localStorage.clear(); localStorage.setItem('token', 'preview'); localStorage.setItem('user', JSON.stringify(user));
    localStorage.setItem('soulia_lang_pref', lang); localStorage.setItem(`soulia-push-prompt:${user._id}`, 'dismissed');
    if (dark) localStorage.setItem('darkMode', 'true');
  }, user, lang, dark);
  await page.setRequestInterception(true);
  page.on('request', request => {
    const url = new URL(request.url());
    const respond = data => request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(data) }).catch(() => {});
    if (url.origin !== 'http://localhost:8080') return request.respond({ status: 200, contentType: 'text/javascript', body: url.hostname === 'cdn.socket.io' ? 'window.io=()=>({on(){},emit(){},disconnect(){}})' : '' });
    if (!url.pathname.startsWith('/api/')) return request.continue();
    const route = url.pathname.slice(4);
    if (route.startsWith('/shipping/create-order/')) {
      const body = JSON.parse(request.postData() || '{}');
      bodies.push({ route, body });
      const o = orders.find(x => route.endsWith(x._id));
      const base = Math.max(0, o.remaining - (o.openPackageFee || 0));
      const open = body.allowOpenPackage ? { fee: base > 0 ? 10 : 0, absorbed: base <= 0 } : null;
      const money = open && open.fee ? { openPackageFee: 10, total: o.total + 10, remaining: base + 10 } : {};
      return respond({ success: true, bostaOrderId: 'bo-' + o._id.slice(-1), trackingNumber: 'TR-' + o._id.slice(-1), openPackage: open, ...money });
    }
    return respond(route === '/auth/me' ? user : route === '/settings' ? { lang, openPackageEnabled: true, openPackageFee: 10 } :
      route === '/transactions' || route === '/transactions/startup-overview' ? orders.map(light)
      : ['/transactions/pickup-orders', '/transactions/pickup-orders/workspace'].includes(route) ? orders : []);
  });
  await page.goto('http://localhost:8080/#pickup-orders', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof _bsfMaybeOffer === 'function' && typeof settings !== 'undefined' && settings && settings.openPackageFee === 10, { timeout: 30000 });
  await page.evaluate(() => {
    _awbPrepareSoon = () => {}; _awbForget = () => {}; _awbWarm = () => {};
    window._printCalls = []; printBostaAwb = async id => { _printCalls.push(id); return false; };
  });
  return { page, errors, bodies };
}
const offer = (page, o) => page.evaluate(o => { window._lastOffer = _bsfMaybeOffer(o); }, o);
const card = page => page.$eval('#bsf-overlay .bsf-card', el => el.innerText.replace(/\s+/g, ' '));

(async () => {
  const browser = await puppeteer.launch({ headless: true, executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
  const admin = { _id: 'adm', name: 'Admin', role: 'admin', perms: [] };
  try {
    for (const [lang, dark, width] of [['ar', false, 1440], ['en', true, 1280], ['ar', true, 390]]) {
      const orders = [order(1), order(2, { remaining: 0, deposit: 900 }), order(3, { items: [{ code: 'X', name: 'No photo', qty: 1, price: 900 }] })];
      const { page, errors, bodies } = await open(browser, { user: admin, lang, dark, width, orders });

      // 1 · offered as a small icon button only (most shipments are not opened)
      await offer(page, orders[0]);
      await page.waitForSelector('#bsf-overlay [data-stage="ask"]');
      ok(await page.$('#bsf-overlay [data-opk-toggle]'), `${lang}: the dialog offers a compact «allow opening» button`);
      ok(!(await page.$('#bsf-overlay #bsf-opk')) && !(await page.$('#bsf-overlay .opk')), `${lang}: no panel until it is pressed`);
      const chipH = await page.$eval('#bsf-overlay [data-opk-toggle]', el => el.getBoundingClientRect().height);
      ok(chipH <= 32, `${lang}: the button is small (${chipH}px)`);
      ok(/10/.test(await page.$eval('#bsf-overlay [data-opk-toggle]', el => el.title)), `${lang}: its tooltip names the fee`);
      if (lang === 'ar' && width === 1440) { await page.waitForSelector('#bsf-overlay.is-on'); await new Promise(r => setTimeout(r, 600)); await page.screenshot({ path: '../artifacts/open-package-chip-ar.png' }); }
      // 2 · pressed → the panel unfolds ticked, with the new amount + photos
      await page.click('#bsf-overlay [data-opk-toggle]');
      await page.waitForSelector('#bsf-overlay .opk.is-on .opk-photos img');
      const t1 = await card(page);
      ok(/410/.test(t1), `${lang}: the courier collects 400 + 10`);
      ok(await page.$eval('#bsf-overlay #bsf-opk', el => el.checked), `${lang}: stays ticked after the redraw`);
      const photoOk = await page.$eval('#bsf-overlay .opk-photos img', img => img.complete && img.naturalWidth > 0);
      ok(photoOk, `${lang}: the product photo loads`);
      const box = await page.$eval('#bsf-overlay .opk', el => { const r = el.getBoundingClientRect(), c = el.closest('.bsf-card').getBoundingClientRect(); return r.left >= c.left - 1 && r.right <= c.right + 1; });
      ok(box, `${lang}: the block stays inside the dialog`);
      if (lang === 'en' && dark) await page.screenshot({ path: '../artifacts/open-package-dialog-en-dark.png' });
      if (width === 390) await page.screenshot({ path: '../artifacts/open-package-dialog-ar-390.png' });
      if (lang === 'ar' && width === 1440) await page.screenshot({ path: '../artifacts/open-package-dialog-ar.png' });
      // 3 · send carries the choice; in-memory copies take the server's money
      await page.click('#bsf-overlay [data-bsf="send"]');
      await page.waitForFunction(() => _printCalls.length === 1);
      ok(bodies.at(-1).body.allowOpenPackage === true, `${lang}: the request asks to allow opening`);
      const mem = await page.evaluate(i => (_pickupOrders || []).concat(transactions || []).filter(o => o._id === i).map(o => [o.openPackageFee, o.remaining]), id(1));
      ok(mem.length && mem.every(([f, r]) => f === 10 && r === 410), `${lang}: every copy shows fee 10, remaining 410`);
      await page.evaluate(() => _bsfClose());

      // 4 · fully paid → absorbed wording; unticking folds back to the button
      await offer(page, orders[1]);
      await page.waitForSelector('#bsf-overlay [data-stage="ask"] [data-opk-toggle]');
      await page.click('#bsf-overlay [data-opk-toggle]');
      await page.waitForSelector('#bsf-overlay .opk-line.is-absorbed');
      ok(true, `${lang}: a fully paid order says we bear the fee`);
      await page.click('#bsf-overlay .opk-row');
      await page.waitForSelector('#bsf-overlay [data-opk-toggle]');
      ok(!(await page.$('#bsf-overlay .opk')), `${lang}: unticking folds the panel back to the button`);
      await page.evaluate(() => _bsfClose());

      // 5 · no photo → disabled + reason
      await offer(page, orders[2]);
      await page.waitForSelector('#bsf-overlay [data-stage="ask"] [data-opk-toggle]');
      ok(await page.$eval('#bsf-overlay [data-opk-toggle]', el => el.disabled), `${lang}: no photo → the button is disabled`);
      ok(/صور|photos/.test(await page.$eval('#bsf-overlay [data-opk-toggle]', el => el.title)), `${lang}: the reason is in its tooltip`);
      // sending it plain sends no opening
      await page.click('#bsf-overlay [data-bsf="send"]');
      await page.waitForFunction(() => _printCalls.length === 2);
      ok(bodies.at(-1).body.allowOpenPackage === false, `${lang}: a plain send asks for no opening`);
      await page.evaluate(() => _bsfClose());

      // 6 · printed invoice + invoice window line
      const printed = await page.evaluate(() => buildInvoiceHtml({ _id: 'x', ref: '9', type: 'مبيعات', client: 'C', date: '2026-12-13', items: [{ name: 'B', qty: 1, price: 900, total: 900 }], itemsTotal: 900, shipCost: 0, openPackageFee: 10, total: 910, remaining: 410, deposit: 500 }));
      ok(/رسوم فتح الشحنة/.test(printed), `${lang}: the printed invoice has its own opening-fee line`);
      ok(errors.length === 0, `${lang}: no page errors (${errors.join(' | ')})`);
      await page.close();
    }

    // 7 · staff without the role key → not offered; with it → offered
    for (const [perms, expected] of [[['pickup-orders', 'pickup-orders-bosta'], false], [['pickup-orders', 'pickup-orders-bosta', 'pickup-orders-bosta-open'], true]]) {
      const orders = [order(1)];
      const { page } = await open(browser, { user: { _id: 'st', name: 'Staff', role: 'staff', perms }, orders });
      await offer(page, orders[0]);
      await page.waitForSelector('#bsf-overlay [data-stage="ask"]');
      ok(!!(await page.$('#bsf-overlay [data-opk-toggle]')) === expected, `staff ${expected ? 'with' : 'without'} the role key: ${expected ? 'offered' : 'not offered'}`);
      await page.close();
    }

    // 8 · the invoice-page send confirmation carries the same choice
    {
      const orders = [order(1, { pickupStatus: 'Ready' })];
      const { page, bodies } = await open(browser, { user: admin, orders });
      await page.evaluate(o => { _bsfMissing = () => []; if (!transactions.some(x => x._id === o._id)) transactions.push(o); }, light(orders[0]));
      await page.evaluate(i => { window._stb = sendToBosta(i); }, id(1));
      await page.waitForSelector('#soulia-modal-overlay .opk-confirm .opk-chip');
      ok(await page.$eval('#soulia-modal-overlay .opk-in-confirm', el => el.hidden), 'invoice-page confirmation: only the small button at first');
      await page.click('#soulia-modal-overlay .opk-confirm .opk-chip');
      ok(/410/.test(await page.$eval('#soulia-modal-overlay', el => el.innerText)), 'invoice-page confirmation states the new amount once pressed');
      await page.click('#soulia-modal-confirm');
      for (let i = 0; i < 50 && !bodies.length; i++) await new Promise(r => setTimeout(r, 100));
      ok(bodies.at(-1)?.body.allowOpenPackage === true, 'invoice-page send asks to allow opening');
      await page.close();
    }
    // 9 · the order reached only as a light row (no copy has its items) → never blocked; the server decides
    {
      const orders = [order(1)];
      const { page, bodies } = await open(browser, { user: admin, orders });
      await page.evaluate(i => { _pickupOrders = (_pickupOrders || []).filter(o => o._id !== i); transactions = transactions.filter(o => o._id !== i); }, id(1));
      await offer(page, light(orders[0]));
      await page.waitForSelector('#bsf-overlay [data-stage="ask"] [data-opk-toggle]');
      ok(!(await page.$eval('#bsf-overlay [data-opk-toggle]', el => el.disabled)), 'items unknown here: not blocked');
      await page.click('#bsf-overlay [data-opk-toggle]');
      await page.waitForSelector('#bsf-overlay .opk.is-on .opk-note');
      ok(!(await page.$('#bsf-overlay .opk-warn')), 'items unknown here: no «no photos» warning');
      await page.click('#bsf-overlay [data-bsf="send"]');
      await page.waitForFunction(() => _printCalls.length === 1);
      ok(bodies.at(-1).body.allowOpenPackage === true, 'items unknown here: the choice is still sent');
      await page.close();
    }
    console.log(`open-package-send: ${passed} checks passed`);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
