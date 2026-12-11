// Manual code entry in the prep window («إدخال باركود يدوي», Dec 10, 2026):
// - opening it puts the cursor in the first of the nine U-code boxes;
// - a re-render while typing keeps the digits (and the widget's submit check stays valid);
// - the ninth digit completes «U-1234-5678-9» (it used to switch to «full barcode» with the bare
//   digits, and Enter then sent nothing);
// - Enter on the last box sends the scan; the full-barcode mode sends with «تحقق».
// Over the shipped page with a mocked API (needs `node frontend/server.js` on 8080).
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');

const user = { _id: 'preview', name: 'Preview', role: 'staff', perms: ['pickup-orders', 'pickup-orders-edit', 'movements', 'inventory-units-view', 'inventory-units-allocate'] };
const orders = () => [{ _id: '1'.padStart(24, '0'), ref: '9001', type: 'مبيعات', client: 'C', date: '2026-12-10', total: 400, remaining: 0, carrierCode: 'bosta', shipCo: 'Bosta',
  pickupStatus: 'Preparing', pickupRef: 'G1', prepCreatedAt: '2026-12-10', items: [{ lineId: 'a', productId: 'p'.padEnd(24, 'a'), code: 'A', name: 'Basket A', qty: 2, price: 200 }] }];
let passed = 0;
const ok = (c, m) => { assert.ok(c, m); passed++; };

async function open(browser, lang) {
  const page = await browser.newPage(), errors = [], scans = [], list = orders();
  await page.setViewport({ width: 1440, height: 900 });
  page.on('pageerror', e => errors.push(e.message));
  await page.evaluateOnNewDocument((u, lang) => { localStorage.clear(); localStorage.setItem('token', 'x'); localStorage.setItem('user', JSON.stringify(u)); localStorage.setItem('soulia_lang_pref', lang); localStorage.setItem('soulia-push-prompt:' + u._id, 'dismissed'); }, user, lang);
  await page.setRequestInterception(true);
  page.on('request', req => {
    const url = new URL(req.url());
    const respond = (d, status = 200) => req.respond({ status, contentType: 'application/json', body: JSON.stringify(d) }).catch(() => {});
    if (url.origin !== 'http://localhost:8080') return req.respond({ status: 200, contentType: 'text/javascript', body: url.hostname === 'cdn.socket.io' ? 'window.io=()=>({on(){},emit(){},disconnect(){}})' : '' });
    if (!url.pathname.startsWith('/api/')) return req.continue();
    const route = url.pathname.slice(4);
    if (route.endsWith('/picking')) return respond({ lines: [{ lineId: 'a', qty: 2, units: [], skippedCount: 0 }] });
    if (route.endsWith('/picking/scans')) { scans.push(JSON.parse(req.postData() || '{}').identifier); return respond({ message: 'Barcode not found' }, 404); }
    if (/^\/inventory-units\/PK-/.test(route)) { scans.push(decodeURIComponent(route.split('/')[2])); return respond({ message: 'Barcode not found' }, 404); }
    return respond(route === '/auth/me' ? user : route === '/settings' ? { lang } : ['/transactions', '/transactions/pickup-orders', '/transactions/pickup-orders/workspace'].includes(route) ? list : []);
  });
  await page.goto('http://localhost:8080/#pickup-orders', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#pu-prep-col .pu-group');
  await page.evaluate(() => openPuCardOrdersModal('G1', 'prep'));
  await page.waitForFunction(() => !!_pwPickState(_pwSelId).summary);
  return { page, errors, scans };
}

(async () => {
  const browser = await puppeteer.launch({ headless: true, executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : undefined) });
  try {
    for (const lang of ['ar', 'en']) {
      // U code: nine boxes, Enter.
      let { page, errors, scans } = await open(browser, lang);
      await page.click('#pw-work .pw-manual-toggle');
      await page.waitForSelector('#pw-work .bm-code-cell');
      ok(await page.evaluate(() => document.activeElement?.dataset?.unitCodeCell === '0'), `${lang}: opening the entry focuses the first box`);
      await page.keyboard.type('1234');
      await page.evaluate(() => _pwRenderWork());
      const kept = await page.evaluate(() => ({ digits: [...document.querySelectorAll('#pw-work .bm-code-cell')].map(c => c.value).join(''), boxes: document.querySelectorAll('#pw-work .bm-code-cell').length }));
      ok(kept.digits === '1234' && kept.boxes === 9, `${lang}: a re-render keeps the typed digits (${JSON.stringify(kept)})`);
      await (await page.$$('#pw-work .bm-code-cell'))[4].focus();
      await page.keyboard.type('56789');
      const st = await page.evaluate(() => ({ raw: !document.querySelector('#pw-work .bm-code-raw')?.hidden, value: document.getElementById('pw-order-scan')?.value }));
      ok(!st.raw && st.value === 'U-1234-5678-9', `${lang}: the ninth digit completes the U code (${JSON.stringify(st)})`);
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => !!document.querySelector('#pw-work [data-pw-scan-result]'));
      ok(scans.includes('U-1234-5678-9'), `${lang}: Enter sends the scan (${JSON.stringify(scans)})`);
      ok(/U-1234-5678-9/.test(await page.$eval('#pw-work [data-pw-scan-result]', el => el.textContent)), `${lang}: the result names the code`);
      ok(!errors.length, `${lang}: no page errors (${errors.join(' | ')})`);
      await page.close();

      // Full barcode / pack mode, «تحقق».
      ({ page, errors, scans } = await open(browser, lang));
      await page.click('#pw-work .pw-manual-toggle');
      await page.waitForSelector('#pw-work .bm-code-cell');
      // In the header scan bar the mode button is not shown: typing a letter switches to full barcode by itself.
      ok(await page.$eval('#pw-work .bm-code-toggle', el => getComputedStyle(el).display === 'none'), `${lang}: only the boxes show in the header bar`);
      const before = await page.$eval('#pw-work .pws-station', el => el.getBoundingClientRect().height);
      await page.keyboard.type('PK-000123-4');
      await page.evaluate(() => _pwRenderWork());
      ok(await page.evaluate(() => document.getElementById('pw-order-scan')?.value) === 'PK-000123-4', `${lang}: full barcode survives a re-render`);
      ok(Math.abs(await page.$eval('#pw-work .pws-station', el => el.getBoundingClientRect().height) - before) <= 4, `${lang}: the scan bar keeps its height in full-barcode mode`);
      await page.click('#pw-work .pw-manual-form button[type=submit]');
      await page.waitForFunction(() => !!document.querySelector('#pw-work [data-pw-scan-result]'));
      ok(scans.includes('PK-000123-4'), `${lang}: «تحقق» sends the full barcode (${JSON.stringify(scans)})`);
      ok(await page.$eval('#pw-work .pw-manual-form button[type=submit]', b => { const f = b.closest('form').querySelector('.bm-code-entry').getBoundingClientRect(), r = b.getBoundingClientRect(); return r.top < f.bottom; }), `${lang}: «تحقق» sits beside the entry`);
      ok(!errors.length, `${lang}: no page errors (${errors.join(' | ')})`);
      await page.close();
    }
    console.log(`prep-manual-entry: ${passed} checks passed`);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
