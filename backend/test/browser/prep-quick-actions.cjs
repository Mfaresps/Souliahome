// Prep window (owner, Dec 11, 2026):
// - a button beside × switches between full screen and a centred window over the board; the choice
//   is remembered per user;
// - right-click on the workspace opens the order's quick actions: edit order (the usual edit window
//   opens ON TOP of the prep window, which stays open), message the customer on Vrobo, open the order
//   in Shopify (only for a Shopify order), view invoice, copy number / phone, window size;
// - the menu does not close when the prep window repaints at the same scroll position.
// Over the shipped page with a mocked API (needs `node frontend/server.js` on 8080).
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');

const user = { _id: 'preview', name: 'Preview', role: 'admin', perms: [] };
const order = () => ({ _id: '1'.padStart(24, '0'), ref: '9001', type: 'مبيعات', client: 'Om Yazan', phone: '01012345678', shopifyOrderId: '6650000001',
  date: '2026-12-10', total: 400, remaining: 0, carrierCode: 'bosta', shipCo: 'Bosta', pickupStatus: 'Preparing', pickupRef: 'G1', prepCreatedAt: '2026-12-10',
  items: [{ lineId: 'a', productId: 'p'.padEnd(24, 'a'), code: 'A', name: 'Basket A', qty: 2, price: 200 }] });
let passed = 0;
const ok = (c, m) => { assert.ok(c, m); passed++; };

async function open(browser, lang) {
  const page = await browser.newPage(), errors = [], opened = [];
  await page.setViewport({ width: 1440, height: 900 });
  page.on('pageerror', e => errors.push(e.message));
  await page.evaluateOnNewDocument((u, lang) => {
    if (!sessionStorage.getItem('qa-init')) { localStorage.clear(); sessionStorage.setItem('qa-init', '1'); }
    localStorage.setItem('token', 'x'); localStorage.setItem('user', JSON.stringify(u)); localStorage.setItem('soulia_lang_pref', lang);
    localStorage.setItem('soulia-push-prompt:' + u._id, 'dismissed');
    window.__opened = []; window.open = (url) => { window.__opened.push(String(url)); return null; };
  }, user, lang);
  await page.setRequestInterception(true);
  page.on('request', req => {
    const url = new URL(req.url());
    const respond = (d, status = 200) => req.respond({ status, contentType: 'application/json', body: JSON.stringify(d) }).catch(() => {});
    if (url.origin !== 'http://localhost:8080') return req.respond({ status: 200, contentType: 'text/javascript', body: url.hostname === 'cdn.socket.io' ? 'window.io=()=>({on(){},emit(){},disconnect(){}})' : '' });
    if (!url.pathname.startsWith('/api/')) return req.continue();
    const route = url.pathname.slice(4);
    if (route.endsWith('/picking')) return respond({ lines: [{ lineId: 'a', qty: 2, units: [], skippedCount: 0 }] });
    if (route === '/transactions/' + order()._id) return respond(order());
    return respond(route === '/auth/me' ? user : route === '/settings' ? { lang } : ['/transactions', '/transactions/pickup-orders', '/transactions/pickup-orders/workspace'].includes(route) ? [order()] : []);
  });
  await page.goto('http://localhost:8080/#pickup-orders', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#pu-prep-col .pu-group');
  await page.evaluate(() => openPuCardOrdersModal('G1', 'prep'));
  await page.waitForFunction(() => !!_pwPickState(_pwSelId).summary && document.querySelector('#pu-card-orders-modal').classList.contains('active'));
  return { page, errors, opened };
}

const rightClickWork = async page => {
  const pt = await page.evaluate(() => {
    const r = document.querySelector('#pw-work .pw-items-wrap').getBoundingClientRect(), sh = document.querySelector('#pu-card-orders-modal .pw-shell').getBoundingClientRect();
    return { x: r.left + 20, y: Math.min(r.bottom, sh.bottom) - 30 };
  });
  await page.mouse.click(pt.x, pt.y, { button: 'right' });
  await page.waitForSelector('.pu-ctx [data-ctx-item]', { timeout: 3000 });
  return page.evaluate(() => [...document.querySelectorAll('.pu-ctx [data-ctx-item]')].map(b => ({ text: b.textContent.replace(/\s+/g, ' ').trim(), off: b.disabled })));
};

(async () => {
  const browser = await puppeteer.launch({ headless: true, executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined, args: ['--no-sandbox'] });
  try {
    for (const lang of ['ar', 'en']) {
      const { page, errors } = await open(browser, lang);
      const en = lang === 'en';

      // Window size.
      ok(await page.$('#pw-winsize-btn') && !(await page.$eval('#pw-winsize-btn', b => b.classList.contains('pw-x'))), `${lang}: size button beside ×, not mistaken for it`);
      const full = await page.$eval('#pu-card-orders-modal .pw-shell', el => el.getBoundingClientRect().width);
      await page.click('#pw-winsize-btn');
      const win = await page.$eval('#pu-card-orders-modal .pw-shell', el => { const r = el.getBoundingClientRect(); return { w: r.width, cx: r.left + r.width / 2, mid: (() => { const o = document.querySelector('#pu-card-orders-modal').getBoundingClientRect(); return o.left + o.width / 2; })() }; });
      ok(win.w < full - 20 && Math.abs(win.cx - win.mid) < 3, `${lang}: smaller window, centred (${Math.round(win.w)}px, centre ${Math.round(win.cx)})`);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#pu-prep-col .pu-group');
      await page.evaluate(() => openPuCardOrdersModal('G1', 'prep'));
      await page.waitForFunction(() => !!_pwPickState(_pwSelId).summary);
      ok(await page.$eval('#pu-card-orders-modal', m => m.classList.contains('pw-windowed')), `${lang}: the window size is remembered`);
      await page.click('#pw-winsize-btn');
      ok(!(await page.$eval('#pu-card-orders-modal', m => m.classList.contains('pw-windowed'))), `${lang}: back to full screen`);

      // Quick actions.
      const items = await rightClickWork(page);
      ok(items.length === 7, `${lang}: seven quick actions (${items.map(i => i.text).join(' | ')})`);
      ok(/تعديل الطلب|Edit order/.test(items[0].text) && /Vrobo/.test(items[1].text) && /Shopify/.test(items[2].text) && !items[2].off, `${lang}: edit, Vrobo, Shopify first`);
      // The window repaints at the same scroll position: the menu stays open.
      await page.evaluate(() => { _pwRenderWork(); const w = document.querySelector('#pw-work .pw-items-wrap'); w.dispatchEvent(new Event('scroll')); });
      await new Promise(r => setTimeout(r, 150));
      ok(!!(await page.$('.pu-ctx')), `${lang}: a repaint does not close the menu`);
      await page.click('.pu-ctx [data-ctx-item][data-i="1"]');
      let urls = await page.evaluate(() => window.__opened);
      ok(urls.some(u => u === 'https://merchant.vrobo.co/inbox?contact=201012345678&channel=whatsapp'), `${lang}: Vrobo opens the customer's chat (${urls})`);
      await rightClickWork(page);
      await page.click('.pu-ctx [data-ctx-item][data-i="2"]');
      urls = await page.evaluate(() => window.__opened);
      ok(urls.some(u => u === 'https://admin.shopify.com/store/soulia-2/orders/6650000001'), `${lang}: Shopify opens the order (${urls})`);

      // Edit opens the usual edit window over the prep window, which stays open.
      await rightClickWork(page);
      await page.click('.pu-ctx [data-ctx-item][data-i="0"]');
      await page.waitForFunction(() => document.querySelector('#modal-overlay')?.classList.contains('active'), { timeout: 5000 });
      const top = await page.evaluate(() => { const el = document.elementFromPoint(innerWidth / 2, innerHeight / 2); return !!el?.closest('#modal-overlay'); });
      ok(top, `${lang}: the edit window is on top`);
      ok(await page.$eval('#pu-card-orders-modal', m => m.classList.contains('active')), `${lang}: the prep window stays open behind it`);
      // After saving, the order is read again so the prep window shows the change at once.
      ok(await page.evaluate(() => { let id = ''; const orig = window._rtFetchTx; window._rtFetchTx = x => { id = x; }; _pwRefreshAfterEdit(_pwSelId); window._rtFetchTx = orig; return id === _pwSelId; }), `${lang}: a saved edit re-reads the order`);

      await page.evaluate(() => closeModal());
      ok(errors.length === 0, `${lang}: no page errors (${errors.join(' | ')})`);
      await page.close();
    }
    console.log(`prep-quick-actions: ${passed} checks passed`);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
