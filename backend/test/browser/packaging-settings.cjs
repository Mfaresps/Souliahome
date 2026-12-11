// Settings ← الشحن ← «مقاسات التغليف» (packaging-settings.js) and the product page «بيانات التغليف».
// Runs over the shipped page with a mocked API (needs `node frontend/server.js` on 8080).
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const puppeteer = require('puppeteer');

const admin = { _id: 'admin1', name: 'Admin', username: 'admin', role: 'admin', perms: [] };
const PRODUCT = { _id: '6650000000000000000000a1', code: 'BAS-1', name: 'Basket One', sellPrice: 500, buyPrice: 200, minStock: 0, openingBalance: 0, isActive: true, sizeType: 'standard', size: 'Standard' };
let passed = 0;
const ok = (c, m) => { assert.ok(c, m); passed++; };
const out = path.join(__dirname, '../../../artifacts/packaging-settings');
fs.mkdirSync(out, { recursive: true });

async function open(browser, { lang = 'ar', width = 1440, dark = false, hash = 'settings' } = {}) {
  const state = { settings: { lang, darkMode: dark, packagingSizes: [], packagingRules: null }, puts: [], productPuts: [] };
  const page = await browser.newPage(), errors = [];
  await page.setViewport({ width, height: 1000 });
  page.on('pageerror', e => errors.push(e.message));
  await page.evaluateOnNewDocument((user, lang, dark) => {
    localStorage.clear(); localStorage.setItem('token', 'preview'); localStorage.setItem('user', JSON.stringify(user)); localStorage.setItem('soulia_lang_pref', lang);
    localStorage.setItem('soulia-push-prompt:' + user._id, 'dismissed');
    if (dark) localStorage.setItem('darkMode', 'true');
  }, admin, lang, dark);
  await page.setRequestInterception(true);
  page.on('request', request => {
    const url = new URL(request.url());
    const respond = (data, status = 200) => request.respond({ status, contentType: 'application/json', body: JSON.stringify(data) }).catch(() => {});
    if (url.origin !== 'http://localhost:8080') return request.respond({ status: 200, contentType: 'text/javascript', body: url.hostname === 'cdn.socket.io' ? 'window.io=()=>({on(){},emit(){},disconnect(){}})' : '' });
    if (!url.pathname.startsWith('/api/')) return request.continue();
    const route = url.pathname.slice(4), method = request.method();
    const body = request.postData() ? JSON.parse(request.postData()) : {};
    if (route === '/settings' && method === 'PUT') {
      state.puts.push(body);
      if (body.packagingSizes) state.settings.packagingSizes = body.packagingSizes.map((s, i) => ({ ...s, id: s.id || ('srv' + Date.now().toString(16) + i) }));
      if (body.packagingRules) state.settings.packagingRules = body.packagingRules;
      return respond(state.settings);
    }
    if (route.startsWith('/products/') && method === 'PUT') { state.productPuts.push(body); return respond({ ...PRODUCT, ...body }); }
    if (route === '/products') return respond([PRODUCT]);
    if (route === '/auth/me') return respond(admin);
    if (route === '/settings') return respond(state.settings);
    return respond([]);
  });
  await page.goto('http://localhost:8080/#' + hash, { waitUntil: 'domcontentloaded' });
  return { page, errors, state };
}

const card = page => page.$eval('#stg-packaging-card', el => ({
  rows: [...el.querySelectorAll('.pks-table tbody tr')].map(tr => tr.innerText.replace(/\s+/g, ' ').trim()),
  err: el.querySelector('.pks-err')?.textContent || '', hasHeight: !!el.querySelector('#pks-height'),
}));
async function fill(page, values) {
  for (const [id, v] of Object.entries(values)) {
    await page.$eval('#pks-' + id, (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, String(v));
  }
}
async function save(page) { await page.click('#stg-packaging-card [data-act="save"]'); await new Promise(r => setTimeout(r, 250)); }

(async () => {
  const browser = await puppeteer.launch({ headless: true, executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
  try {
    for (const lang of ['ar', 'en']) {
      const ar = lang === 'ar';
      const { page, errors, state } = await open(browser, { lang, dark: lang === 'en' });
      await page.waitForFunction(() => typeof stgOpenInnerPage === 'function' && document.querySelector('#stg-packaging-card .pks-form'));
      await page.evaluate(() => stgOpenInnerPage('shipping', document.querySelector('[data-inner-tab="shipping"]')));
      await page.waitForFunction(() => document.querySelector('#stg-packaging-card')?.getClientRects().length);
      let c = await card(page);
      ok(!c.rows.length && !c.hasHeight, `${lang}: empty list, mailer form has no height`);

      // refused before any request
      await fill(page, { code: 'M', width: 35 });
      await save(page);
      c = await card(page);
      ok(c.err && !state.puts.length, `${lang}: missing length refused in place, nothing sent (${c.err})`);

      await fill(page, { code: 'M', name: 'Medium', width: 35, length: '٤٥', weight: 2 });
      await save(page);
      ok(state.puts.length === 1 && state.puts[0].packagingSizes[0].kind === 'flyer' && state.puts[0].packagingSizes[0].length === 45, `${lang}: mailer added (Arabic digits read)`);
      c = await card(page);
      ok(c.rows.length === 1 && /35 × 45/.test(c.rows[0]), `${lang}: row shows the inside size (${c.rows[0]})`);

      // duplicate code of the same type
      await fill(page, { code: 'm', width: 20, length: 30 });
      await save(page);
      c = await card(page);
      ok(c.err && state.puts.length === 1, `${lang}: duplicate code refused (${c.err})`);

      // a box needs a height
      await page.click('#stg-packaging-card [data-act="kind"][data-kind="box"]');
      c = await card(page);
      ok(c.hasHeight, `${lang}: box form asks for the height`);
      await fill(page, { code: 'M', width: 40, length: 30, height: 25, weight: 10 });
      await save(page);
      ok(state.puts.length === 2 && state.puts[1].packagingSizes.length === 2 && state.puts[1].packagingSizes[1].kind === 'box', `${lang}: box added (same code allowed on another type)`);

      // edit the mailer
      await page.click('#stg-packaging-card .pks-table [data-act="edit"]');
      ok(await page.$eval('#pks-code', el => el.value === 'M'), `${lang}: edit fills the form`);
      await fill(page, { length: 50 });
      await save(page);
      const flyer = state.puts[2].packagingSizes.find(s => s.kind === 'flyer');
      ok(flyer.length === 50 && flyer.id && state.puts[2].packagingSizes.length === 2, `${lang}: edit keeps the id and the other rows`);

      // turn off, then delete the box
      await page.click('#stg-packaging-card .pks-table [data-act="toggle"]');
      await new Promise(r => setTimeout(r, 250));
      ok(state.puts[3].packagingSizes.find(s => s.kind === 'flyer').active === false, `${lang}: turned off`);
      c = await card(page);
      ok(c.rows.some(r => (ar ? /موقوف/ : /Off/).test(r)), `${lang}: shows «off»`);
      const boxDel = await page.$$('#stg-packaging-card .pks-table [data-act="delete"]');
      await boxDel[boxDel.length - 1].click();
      await page.waitForSelector('#soulia-modal-overlay.active');
      await page.click('#soulia-modal-confirm');
      await page.waitForFunction(n => window.__x || true, {}, 0);
      await new Promise(r => setTimeout(r, 400));
      ok(state.puts[4]?.packagingSizes.length === 1 && state.puts[4].packagingSizes[0].kind === 'flyer', `${lang}: box deleted after confirming`);

      // rules
      await page.$eval('#pks-margin', el => { el.value = '3'; el.dispatchEvent(new Event('change', { bubbles: true })); });
      await new Promise(r => setTimeout(r, 300));
      const rulePut = state.puts[state.puts.length - 1];
      ok(rulePut.packagingRules && rulePut.packagingRules.marginCm === 3 && rulePut.packagingRules.maxFlyerPieces === 4, `${lang}: margin saved with the other rules`);
      await page.$eval('#stg-packaging-card [data-rule="rigidToBox"]', el => el.click());
      await new Promise(r => setTimeout(r, 300));
      ok(state.puts[state.puts.length - 1].packagingRules.rigidToBox === false, `${lang}: rule switch saved`);

      // nothing spills
      const spill = await page.evaluate(() => { const el = document.querySelector('#stg-packaging-card'); return el.scrollWidth - el.clientWidth; });
      ok(spill <= 1, `${lang}: card does not spill (${spill})`);
      await page.$eval('#stg-packaging-card', el => el.scrollIntoView());
      await page.screenshot({ path: path.join(out, `settings-${lang}.png`) }).catch(() => {});
      ok(!errors.length, `${lang}: no page errors (${errors.join(' | ')})`);
      await page.close();
    }

    // Phone
    {
      const { page, errors } = await open(browser, { width: 390 });
      await page.waitForFunction(() => typeof stgOpenInnerPage === 'function' && document.querySelector('#stg-packaging-card .pks-form'));
      await page.evaluate(() => stgOpenInnerPage('shipping', document.querySelector('[data-inner-tab="shipping"]')));
      const bad = await page.evaluate(() => [...document.querySelectorAll('#stg-packaging-card input, #stg-packaging-card button')].filter(e => e.getClientRects().length).filter(e => { const b = e.getBoundingClientRect(); return b.left < -1 || b.right > innerWidth + 1; }).length);
      ok(bad === 0, `390: every control on screen (${bad} off)`);
      ok(!errors.length, `390: no page errors (${errors.join(' | ')})`);
      await page.close();
    }

    // Product page «بيانات التغليف»
    {
      const { page, errors, state } = await open(browser, { hash: 'products' });
      await page.waitForFunction(() => typeof openProductPage === 'function' && Array.isArray(window.products || products) && products.length);
      await page.evaluate(id => openProductPage(id), PRODUCT._id);
      await page.waitForSelector('#pm-packing-picker');
      ok(await page.evaluate(() => _diffRecord(products[0], { packing: _pmReadPacking() }).packing === undefined), 'product: an untouched card is not a change');
      await page.evaluate(() => { document.querySelector('#pm-packing-picker').open = true; });
      const set = async (id, v) => page.$eval(id, (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }, v);
      await set('#pm-pack-length', '30.26'); await set('#pm-pack-width', '20'); await set('#pm-pack-height', '4'); await set('#pm-pack-weight', '0.8');
      await page.click('#pm-pack-rigid');
      ok(/30.3 × 20 × 4/.test(await page.$eval('#pm-packing-preview', el => el.textContent)), 'product: preview follows the fields');
      // Warehouse locations are not part of this test (the mock has none): mark them loaded.
      await page.evaluate(() => { const wl = document.querySelector('.wl-product'); if (wl) wl.dataset.ready = 'true'; });
      const saveRes = await page.evaluate(async id => { try { await saveProduct(id); return 'ok'; } catch (e) { return 'ERR ' + e.message; } }, PRODUCT._id);
      await new Promise(r => setTimeout(r, 600));
      if (!state.productPuts.length) console.log('DEBUG', saveRes, await page.evaluate(() => [...document.querySelectorAll('.toast, #toast, [class*=toast]')].map(e => e.textContent.trim()).filter(Boolean).slice(-3)));
      const put = state.productPuts[0];
      ok(put && JSON.stringify(put.packing) === JSON.stringify({ length: 30.3, width: 20, height: 4, weight: 0.8, rigid: true }), `product: packing sent in the server's order and rounding (${JSON.stringify(put?.packing)})`);
      ok(await page.evaluate(() => _diffRecord({ packing: { length: 30.3, width: 20, height: 4, weight: 0.8, rigid: true } }, { packing: _pmReadPacking() }).packing === undefined), 'product: saved values read back as unchanged');
      await page.screenshot({ path: path.join(out, 'product-packing.png') }).catch(() => {});
      ok(!errors.length, `product: no page errors (${errors.join(' | ')})`);
      await page.close();
    }
    console.log(`packaging-settings: ${passed} checks passed`);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
