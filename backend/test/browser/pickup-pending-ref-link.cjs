// Pending orders on the pickup board: the order number reads «#ref» and opens the invoice page,
// without ticking the row. Runs over the shipped index.html with a mocked API (needs `node frontend/server.js`).
const assert = require('node:assert/strict');
const path = require('node:path');
const puppeteer = require('puppeteer');

const user = { _id: 'preview', name: 'Preview', role: 'staff', perms: ['pickup-orders', 'pickup-orders-edit', 'movements'] };
const order = (n, extra = {}) => ({
  _id: String(n).padStart(24, '0'), ref: '2026800002' + n, type: 'مبيعات', client: 'Customer ' + n, date: '2026-12-06',
  total: 750, remaining: 750, pickupStatus: 'Pending', shipCo: 'Bosta', items: [{ code: 'T', name: 'Basket', qty: 1, price: 750 }], ...extra,
});
let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; };

async function run(browser, lang, dark) {
  const orders = [order(1), order(2), order(3, { client: 'Exchange Customer', afterSales: { role: 'replacement', caseRef: 'AS-2026-000026' } })];
  const page = await browser.newPage(), errors = [];
  await page.setViewport({ width: 1920, height: 900 });
  page.on('pageerror', e => errors.push(e.message));
  await page.evaluateOnNewDocument((user, lang, dark) => {
    localStorage.clear(); localStorage.setItem('token', 'preview'); localStorage.setItem('user', JSON.stringify(user)); localStorage.setItem('soulia_lang_pref', lang);
    if (dark) localStorage.setItem('darkMode', 'true');
  }, user, lang, dark);
  await page.setRequestInterception(true);
  page.on('request', request => {
    const url = new URL(request.url());
    const respond = data => request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(data) }).catch(() => {});
    if (url.origin !== 'http://localhost:8080') return request.respond({ status: 200, contentType: 'text/javascript', body: url.hostname === 'cdn.socket.io' ? 'window.io=()=>({on(){},emit(){},disconnect(){}})' : '' });
    if (!url.pathname.startsWith('/api/')) return request.continue();
    const route = url.pathname.slice(4);
    const one = route.match(/^\/transactions\/([0-9a-f]{24})$/);
    if (one) return respond(orders.find(o => o._id === one[1]) || {});
    return respond(route === '/auth/me' ? user : route === '/settings' ? { lang } :
      ['/transactions', '/transactions/pickup-orders', '/transactions/pickup-orders/workspace'].includes(route) ? orders : []);
  });
  await page.goto('http://localhost:8080/#pickup-orders', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.pu-pt-row');
  await new Promise(r => setTimeout(r, 400));
  const refs = await page.$$eval('.pu-pt-row .pu-pt-ref', ns => ns.map(n => ({ tag: n.tagName, text: n.textContent.trim() })));
  ok(refs.length === 3 && refs.every(r => r.tag === 'BUTTON'), `${lang}: every pending order number is a button`);
  // Classified: sales first, then exchanges, each under a heading with its icon and count.
  const layout = await page.$eval('.pu-pt-list', list => [...list.children].map(n => n.classList.contains('pu-pt-kindhead')
    ? 'H:' + n.dataset.kind + ':' + n.querySelector('b').textContent + ':' + !!n.querySelector('.pu-pt-kind svg')
    : 'R:' + n.querySelector('.pu-pt-kind').className.replace('pu-pt-kind is-', '')));
  assert.deepEqual(layout, ['H:sale:2:true', 'R:sale', 'R:sale', 'H:exchange:1:true', 'R:exchange'], `${lang}: sections ${layout}`); passed++;
  ok((await page.$$eval('.pu-pt-kindhead > span:not(.pu-pt-kind)', ns => ns.map(n => n.textContent))).join('|') === (lang === 'ar' ? 'بيع|استبدال' : 'Sale|Exchange'), `${lang}: section names`);
  ok(await page.$eval('.pu-pt-row:last-child .pu-pt-kind', n => /استبدال|Exchange/.test(n.getAttribute('title'))), `${lang}: the row icon names its kind`);
  // Shift-range runs over the visual order, across the heading.
  await page.$eval('.pu-pt-row', r => r.click());
  await page.evaluate(() => { const rows = document.querySelectorAll('.pu-pt-row'); rows[rows.length - 1].dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })); });
  ok(await page.evaluate(() => _puPendingSelected.size === 3), `${lang}: Shift+click selects across both sections`);
  await page.evaluate(() => { _puPendingSelected.clear(); document.querySelectorAll('.pu-pt-row input').forEach(c => { c.checked = false; }); });
  ok(refs[0].text === '#20268000021' || refs[1].text === '#20268000021', `${lang}: the number reads «#ref»`);
  const box = await page.$eval('.pu-pt-row .pu-pt-ref', n => { const r = n.getBoundingClientRect(), row = n.closest('.pu-pt-row').getBoundingClientRect(); return { h: r.height, inside: r.top >= row.top - 1 && r.bottom <= row.bottom + 1 }; });
  ok(box.h < 28 && box.inside, `${lang}: the chip keeps its size (${box.h}px) inside the row`);
  const fit = await page.$eval('.pu-pt-row', r => { const ref = r.querySelector('.pu-pt-ref'), cl = r.querySelector('.pu-pt-client'); return { over: ref.scrollWidth - ref.clientWidth, client: cl.getBoundingClientRect().width, overlap: ref.getBoundingClientRect().left < cl.getBoundingClientRect().right && cl.getBoundingClientRect().left < ref.getBoundingClientRect().right }; });
  ok(fit.over <= 0 && fit.client > 40 && !fit.overlap, `${lang}: «#ref» fits its column and never covers the client name`);
  await page.screenshot({ path: path.join(__dirname, '../../../artifacts', `pickup-pending-ref-${lang}${dark ? '-dark' : ''}.png`), clip: await page.$eval('.pu-pt-row', n => { const r = n.parentElement.getBoundingClientRect(); return { x: r.x, y: r.y - 40, width: r.width, height: Math.min(r.height + 50, 300) }; }) });
  await page.$eval('.pu-pt-row .pu-pt-ref', n => n.click());
  await page.waitForFunction(() => location.hash.includes('/view/'), { timeout: 5000 });
  const hash = decodeURIComponent(await page.evaluate(() => location.hash));
  ok(/\/orders\/view\/sales-2026800002\d$/.test(hash), `${lang}: clicking it opens the invoice page (${hash})`);
  ok(await page.evaluate(() => typeof _puPendingSelected === 'undefined' || _puPendingSelected.size === 0), `${lang}: the click does not tick the row`);
  await page.waitForSelector('#page-invoice-view.active', { timeout: 5000 });
  ok(true, `${lang}: invoice page shown`);
  assert.deepEqual(errors, [], 'no page errors'); passed++;
  await page.close();
}
(async () => {
  const browser = await puppeteer.launch({ headless: 'new', executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined, args: ['--no-sandbox'] });
  try { await run(browser, 'ar', false); await run(browser, 'en', true); console.log(`PASS pickup pending order number: ${passed} checks`); }
  finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
