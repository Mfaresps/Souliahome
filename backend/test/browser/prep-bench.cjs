// «طاولة التغليف» (prep-bench.js): top of the side column, beside the products (prep-studio.css), fills with each handled piece,
// seals on approval and leaves while the next order arrives; suggestion + local choice; hide is
// remembered; the label reminder (one short line); the order list progress line. Display only — the test also
// checks that nothing new is written. Runs over the shipped page with a mocked API
// (needs `node frontend/server.js` on 8080).
const assert = require('node:assert/strict');
const path = require('path');
const puppeteer = require('puppeteer');

const user = { _id: 'preview', name: 'Preview', role: 'staff', perms: ['pickup-orders', 'pickup-orders-edit', 'movements', 'inventory-units-view', 'inventory-units-allocate'] };
const mk = n => ({
  _id: String(n).padStart(24, '0'), ref: '830' + n, type: 'مبيعات', client: 'Customer ' + n, date: '2026-12-10',
  total: 400, remaining: n === 1 ? 400 : 0, notes: n === 1 ? 'Gift wrap please' : '', carrierCode: 'bosta', shipCo: 'Bosta', shippingAddress: 'Street 1', shippingGov: 'Cairo', phone: '0100000000' + n,
  pickupStatus: 'Preparing', pickupRef: 'PREP-B', prepCreatedAt: '2026-12-10',
  items: [{ lineId: 'a', productId: 'pa000000000000000000000a', code: 'A', name: 'Basket A', qty: 1, price: 200, imageUrl: 'http://localhost:8080/paymob-icon.png' }, { lineId: 'b', productId: 'pb000000000000000000000b', code: 'B', name: 'Basket B', qty: 1, price: 200, imageUrl: 'http://localhost:8080/paymob-icon.png' }],
});
let passed = 0;
const ok = (c, m) => { assert.ok(c, m); passed++; };
const shot = (page, name, opts = {}) => page.screenshot({ path: path.join(__dirname, `../../../artifacts/prep-bench/${name}.png`), ...opts }).catch(() => {});

const SIZES = [
  { id: 'f1s', kind: 'flyer', code: 'S', name: '', width: 25, length: 35, height: 0, maxWeight: 0, active: true },
  { id: 'f1m', kind: 'flyer', code: 'M', name: '', width: 35, length: 45, height: 0, maxWeight: 0, active: true },
  { id: 'b1m', kind: 'box', code: 'M', name: '', width: 40, length: 30, height: 25, maxWeight: 0, active: true },
];
const PRODUCTS = [
  { _id: 'pa000000000000000000000a', code: 'A', name: 'Basket A', packing: { length: 30, width: 20, height: 4 } },
  { _id: 'pb000000000000000000000b', code: 'B', name: 'Basket B', packing: { length: 28, width: 18, height: 4 } },
];

async function open(browser, { lang, width, dark, packaging }) {
  const orders = [mk(1), mk(2)];
  const summaries = Object.fromEntries(orders.map(o => [o._id, { lines: o.items.map(i => ({ lineId: i.lineId, qty: i.qty, units: [], skippedCount: 0 })) }]));
  const calls = [];
  const page = await browser.newPage(), errors = [];
  await page.setViewport({ width, height: 900 });
  page.on('pageerror', e => errors.push(e.message));
  await page.evaluateOnNewDocument((user, lang, dark) => {
    localStorage.clear(); localStorage.setItem('token', 'preview'); localStorage.setItem('user', JSON.stringify(user)); localStorage.setItem('soulia_lang_pref', lang);
    localStorage.setItem('soulia-push-prompt:' + user._id, 'dismissed');
    if (dark) localStorage.setItem('darkMode', 'true');
  }, user, lang, dark);
  await page.setRequestInterception(true);
  page.on('request', request => {
    const url = new URL(request.url());
    const respond = data => request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(data) }).catch(() => {});
    if (url.origin !== 'http://localhost:8080') return request.respond({ status: 200, contentType: 'text/javascript', body: url.hostname === 'cdn.socket.io' ? 'window.io=()=>({on(){},emit(){},disconnect(){}})' : '' });
    if (!url.pathname.startsWith('/api/')) return request.continue();
    const route = url.pathname.slice(4), body = request.postData() ? JSON.parse(request.postData()) : {};
    const id = route.split('/')[3];
    if (request.method() !== 'GET') calls.push(route);
    if (route.endsWith('/picking')) return respond(summaries[id]);
    if (route.endsWith('/picking/exceptions')) { summaries[id].lines.find(l => l.lineId === body.lineId).skippedCount += body.quantity || 1; return respond({ ok: true }); }
    if (route.endsWith('/picking/prepare')) { orders.find(o => o._id === id).prepChecked = true; summaries[id].prepChecked = true; return respond({ prepChecked: true, units: [] }); }
    if (route === '/products') return respond(packaging ? PRODUCTS : []);
    return respond(route === '/auth/me' ? user : route === '/settings' ? { lang, darkMode: !!dark, ...(packaging ? { packagingSizes: SIZES, packagingRules: { marginCm: 2, maxFlyerPieces: 4, rigidToBox: true, overweightUp: true } } : {}) } :
      ['/transactions', '/transactions/pickup-orders', '/transactions/pickup-orders/workspace'].includes(route) ? orders : []);
  });
  await page.goto('http://localhost:8080/#pickup-orders', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#pu-prep-col .pu-group');
  await page.evaluate(dark => {
    _awbPrepareSoon = () => {}; _awbWarm = () => {}; window._bsfMaybeOffer = () => new Promise(r => { window._bsfPrinted = r; });
    if (dark) document.body.classList.add('dark-mode');
    openPuCardOrdersModal('PREP-B', 'prep');
  }, dark);
  await page.waitForFunction(() => !!_pwPickState(_pwSelId).summary);
  await page.waitForSelector('#pw-work .pwb');
  return { page, errors, calls, orders };
}

(async () => {
  const fs = require('fs'); fs.mkdirSync(path.join(__dirname, '../../../artifacts/prep-bench'), { recursive: true });
  const browser = await puppeteer.launch({ headless: true, executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
  try {
    for (const lang of ['ar', 'en']) {
      const { page, errors, calls } = await open(browser, { lang, width: 1440 });
      const ar = lang === 'ar';
      const sel = await page.evaluate(() => _pwSelId);
      const bench = () => page.$eval('#pw-work .pwb', el => ({
        cls: el.className, sug: el.querySelector('.pwb-sug').textContent, st: el.querySelector('.pwb-st').textContent,
        slots: el.querySelectorAll('.pwb-slot').length, inSlots: el.querySelectorAll('.pwb-slot.is-in').length,
        bagImgs: el.querySelectorAll('.pwb-bag:not(.pwb-dep) .pwb-in img').length, newImgs: el.querySelectorAll('.pwb-in img.is-new').length,
        dep: !!el.querySelector('.pwb-dep'), label: el.querySelector('.pwb-bag:not(.pwb-dep) .pwb-lbl')?.textContent || '',
      }));

      // Layout (owner, Dec 10, 2026): products in the middle; the bench opens the side column beside them.
      const lay = await page.evaluate(() => {
        const b = document.querySelector('#pw-work .pw-side > .pwb')?.getBoundingClientRect();
        const items = document.querySelector('#pw-work .pw-grid').getBoundingClientRect();
        const work = document.querySelector('#pw-work');
        return { inSide: !!b, benchW: b?.width || 0, besideItems: !!(b && (b.right <= items.left + 1 || b.left >= items.right - 1)), spill: work.scrollWidth - work.clientWidth };
      });
      ok(lay.inSide && lay.besideItems, `${lang}: bench at the top of the side column, beside the items`);
      ok(lay.benchW >= 240 && lay.benchW <= 300, `${lang}: bench width ${lay.benchW}`);
      ok(lay.spill <= 1, `${lang}: no sideways scroll in the workspace (${lay.spill})`);

      let b = await bench();
      ok(b.slots === 2 && b.inSlots === 0 && b.bagImgs === 0, `${lang}: two empty slots, empty bag`);
      ok(ar ? /مقترح: فلاير M/.test(b.sug) : /Suggested: Mailer M/.test(b.sug), `${lang}: suggestion by piece count (${b.sug})`);
      ok(ar ? /في الكيس 0 من 2/.test(b.st) : /In the bag 0 of 2/.test(b.st), `${lang}: status 0 of 2`);
      ok(/#8301/.test(b.label) && /Customer 1/.test(b.label) && /COD/.test(b.label), `${lang}: label shows ref, client, COD`);
      await shot(page, `bench-empty-${lang}`);
      ok(await page.$eval('#pw-work .pwb', el => el.getBoundingClientRect().height <= 340), `${lang}: bench stays compact (side column; the scene fits an XXL mailer)`);
      ok(await page.$eval('#pw-work .pwb-opts', el => el.hidden), `${lang}: packaging choice folded by default`);
      await page.click('#pw-work .pwb-sug');
      ok(await page.$eval('#pw-work .pwb-opts', el => !el.hidden) && await page.$eval('#pw-work .pwb-sug', el => el.getAttribute('aria-expanded') === 'true'), `${lang}: the suggestion opens the choice`);

      // The mailer: the official wordmark on the film, the size mark, the label apart from the logo.
      const look = await page.evaluate(() => {
        const bag = document.querySelector('#pw-work .pwb-bag:not(.pwb-dep)'), r = s => bag.querySelector(s).getBoundingClientRect();
        const logo = r('.pwb-logo'), lbl = r('.pwb-lbl'), cs = getComputedStyle(bag.querySelector('.pwb-logo'));
        return { flyer: bag.classList.contains('f-flyer'), mask: (cs.maskImage || cs.webkitMaskImage || '').includes('soulia-label-logo'), size: bag.querySelector('.pwb-sz').textContent,
          apart: lbl.top >= logo.bottom || lbl.left >= logo.right || lbl.right <= logo.left, mouth: !!bag.querySelector('.pwb-mouth'), flap: !!bag.querySelector('.pwb-flap .pwb-fi') };
      });
      ok(look.flyer && look.mouth && look.flap, `${lang}: an open mailer with its lining and raised flap`);
      ok(look.mask, `${lang}: the Soulia wordmark is printed on the bag`);
      ok(look.size === 'M', `${lang}: the size mark reads the chosen size (${look.size})`);
      ok(look.apart, `${lang}: the order label never covers the logo`);
      await page.evaluate(() => { window.__flies = 0; new MutationObserver(rs => rs.forEach(r => r.addedNodes.forEach(n => { if (n.classList?.contains('pwb-fly')) window.__flies++; }))).observe(document.body, { childList: true }); });

      // First piece (without scan) → into the bag with the drop, list line 1 / 2.
      await page.evaluate(i => pwSkipDamagedLabel(i, 'a'), sel);
      await page.waitForFunction(() => document.querySelectorAll('#pw-work .pwb-slot.is-in').length === 1);
      b = await bench();
      ok(b.bagImgs === 1 && b.newImgs === 1, `${lang}: the piece drops into the bag once`);
      await page.waitForFunction(() => window.__flies >= 1, { timeout: 2000 }).catch(() => {});
      ok(await page.evaluate(() => window.__flies) === 1, `${lang}: the piece's photo flies from its card into the bag, once`);
      await page.waitForFunction(id => /1 \/ 2/.test(document.querySelector(`#puco-orders-list .pw-ocard[data-order-id="${id}"] .pwb-qn`)?.textContent || ''), {}, sel);
      ok(true, `${lang}: order list shows 1 / 2`);
      await new Promise(r => setTimeout(r, 700));
      await page.evaluate(() => _pwRenderWork());
      b = await bench();
      ok(b.newImgs === 0 && b.bagImgs === 1, `${lang}: a later re-render does not replay the drop`);

      // «شنطة بيضاء كبيرة»: a fixed type — handles drawn, no size buttons, no size mark.
      await page.evaluate(i => SouliaPrepBench.pick(i, 'kind', 'tote'), sel);
      const tote = await page.evaluate(() => { const w = document.querySelector('#pw-work .pwb'); return { cls: w.className, sug: w.querySelector('.pwb-sug').innerText, bag: !!w.querySelector('.pwb-bag.f-tote'), sizes: w.querySelectorAll('.pwb-opts .pwb-t').length, handle: getComputedStyle(w.querySelector('.pwb-bag.f-tote .pwb-back'), '::before').borderTopWidth }; });
      ok(tote.bag && /k-tote/.test(tote.cls) && (ar ? /شنطة بيضاء كبيرة/.test(tote.sug) : /Large white bag/.test(tote.sug)), `${lang}: large white bag chosen (${tote.sug})`);
      ok(tote.sizes === 3 && tote.handle === '5px', `${lang}: the bag has handles and no size buttons (${tote.sizes} buttons)`);
      // Choose a box M on this screen only.
      await page.evaluate(i => SouliaPrepBench.pick(i, 'kind', 'box'), sel);
      b = await bench();
      ok(/k-box/.test(b.cls) && (ar ? /اختيارك: كرتونة M/.test(b.sug) : /Your choice: Box M/.test(b.sug)), `${lang}: local choice shown (${b.sug})`);
      ok(await page.$eval('#pw-work .pwb-opts .pwb-t.is-on', el => el.getAttribute('aria-pressed') === 'true'), `${lang}: chosen toggle is pressed`);

      // Second piece → full, then approve → auto-advance; the sealed bag leaves, the next arrives.
      await page.evaluate(i => pwSkipDamagedLabel(i, 'b'), sel);
      await page.waitForFunction(() => document.querySelector('#pw-work .pwb')?.classList.contains('is-full'));
      ok(true, `${lang}: bench marks all pieces in`);
      await shot(page, `bench-full-${lang}`);
      await page.evaluate(i => pucoTickOrder(i, true), sel);
      // Bosta order: it stays selected through send + print — the bag seals in place.
      await page.waitForFunction(() => document.querySelector('#pw-work .pwb')?.classList.contains('is-sealing'));
      ok(await page.evaluate(first => _pwSelId === first, sel), `${lang}: stays on the order while the label is printed`);
      ok(true, `${lang}: the bag seals in place`);
      await new Promise(r => setTimeout(r, 700));
      await shot(page, `bench-sealed-${lang}`);
      await page.evaluate(() => window._bsfPrinted(true));
      await page.waitForFunction(first => _pwSelId && _pwSelId !== first, {}, sel);
      await page.waitForSelector('#pw-work .pwb-dep');
      b = await bench();
      ok(b.dep && /has-dep/.test(b.cls), `${lang}: previous sealed bag leaves on the belt`);
      ok(b.slots === 2 && b.inSlots === 0 && /#8302/.test(b.label), `${lang}: next order starts with a fresh bag`);
      ok(/k-flyer/.test(b.cls), `${lang}: the box choice stayed with the first order`);
      await new Promise(r => setTimeout(r, 1400));
      await page.evaluate(() => _pwRenderWork());
      ok(!(await bench()).dep, `${lang}: departing bag removed after it left`);
      ok(await page.$eval(`#puco-orders-list .pw-ocard[data-order-id="${sel}"] .pwb-qn`, el => /2 \/ 2/.test(el.textContent)), `${lang}: prepared order shows 2 / 2`);

      // Back to the prepared order: sealed, no animation replay.
      await page.evaluate(i => pwSelectOrder(i), sel);
      b = await bench();
      ok(/is-sealed/.test(b.cls) && !/is-sealing/.test(b.cls) && !b.dep, `${lang}: prepared order shows a sealed bag, no replay`);

      // Reminder.
      ok(await page.evaluate(() => !!window.printBostaAwb.__pwbWrapped), `${lang}: label printing is wrapped for the reminder`);
      await page.evaluate(i => SouliaPrepBench.remind(i), sel);
      const toast = await page.$eval('#pwb-toast', el => ({ text: el.innerText, z: +getComputedStyle(el).zIndex, dir: el.dir, h: el.getBoundingClientRect().height, mark: !!el.querySelector('.pwb-t-ic svg') }));
      ok(/#8301/.test(toast.text) && (ar ? /ضع البوليصة على/.test(toast.text) : /Label on/.test(toast.text)), `${lang}: reminder names the order`);
      ok(/400/.test(toast.text), `${lang}: reminder states the COD amount`);
      ok(toast.mark && toast.h <= 52, `${lang}: one short line with the waybill mark (${Math.round(toast.h)}px)`);
      ok(toast.z > 100000 && toast.dir === (ar ? 'rtl' : 'ltr'), `${lang}: reminder above the workspace, page direction`);
      await shot(page, `reminder-${lang}`);
      await page.click('#pwb-toast [data-pwb-done]');
      await page.waitForFunction(() => !document.getElementById('pwb-toast'));
      ok(true, `${lang}: «Done» closes the reminder`);

      // Hide, remembered, show again.
      await page.click('#pw-work .pwb-x');
      ok(await page.$('#pw-work .pwb') === null && !!(await page.$('#pw-work .pwb-show')), `${lang}: hidden → small «Packing» button`);
      ok(await page.evaluate(() => localStorage.getItem(_colsPrefKey('soulia_pw_bench_hidden')) === '1'), `${lang}: hide is remembered per user`);
      await page.evaluate(() => _pwRenderWork());
      ok(await page.$('#pw-work .pwb') === null, `${lang}: stays hidden on the next render`);
      await page.click('#pw-work .pwb-show');
      ok(!!(await page.$('#pw-work .pwb')), `${lang}: shown again`);

      const writes = calls.filter(r => !/picking\/(exceptions|prepare)$/.test(r) && !/prep-check/.test(r) && !/^\/(auth|presence|mentions)\//.test(r));
      ok(!writes.length, `${lang}: the bench wrote nothing (${writes.join(', ')})`);
      ok(!errors.length, `${lang}: no page errors (${errors.join(' | ')})`);
      await page.close();
    }

    // Sizes from Settings + products' packed sizes → a real size with its reason; a rigid product → box.
    for (const lang of ['ar', 'en']) {
      const { page, errors } = await open(browser, { lang, width: 1440, packaging: true });
      const ar = lang === 'ar';
      const read = () => page.$eval('#pw-work .pwb', el => ({ cls: el.className, sug: el.querySelector('.pwb-sug').textContent, why: el.querySelector('.pwb-why')?.textContent || el.querySelector('.pwb-sug').title, opts: [...el.querySelectorAll('.pwb-opts .pwb-t')].map(b => b.textContent) }));
      let r = await read();
      // two pieces 30×20×4 and 28×18×4: 30+8+4=42 > 35 (S) → M 35×45
      ok(ar ? /مقترح: فلاير M · 35 × 45 سم/.test(r.sug) : /Suggested: Mailer M · 35 × 45 cm/.test(r.sug), `${lang}: real size from settings (${r.sug})`);
      ok(ar ? /حسب أبعاد القطع/.test(r.why) : /From the pieces/.test(r.why), `${lang}: reason stated (${r.why})`);
      ok(r.opts.join(',') === (ar ? 'فلاير,كرتونة,شنطة كبيرة,S,M' : 'Mailer,Box,Large bag,S,M'), `${lang}: choices are the configured sizes (${r.opts})`);
      await page.evaluate(() => { products[0].packing = { ...products[0].packing, rigid: true }; _pwRenderWork(); });
      r = await read();
      ok(/k-box/.test(r.cls) && /M · 40 × 30 × 25/.test(r.sug), `${lang}: rigid product → box (${r.sug})`);
      await page.evaluate(() => { products[0].packing = null; products[1].packing = null; _pwRenderWork(); });
      r = await read();
      ok(ar ? /أضف «بيانات التغليف»/.test(r.why) : /add «Packing data»/.test(r.why), `${lang}: no packed sizes → by count, says so`);
      await page.evaluate(() => { products[0].packing = { length: 90, width: 60, height: 50, rigid: true }; _pwRenderWork(); });
      r = await read();
      ok(/is-warn/.test(await page.$eval('#pw-work .pwb-why', el => el.className)), `${lang}: nothing fits → warning`);
      const sel = await page.evaluate(() => _pwSelId);
      await page.evaluate(i => SouliaPrepBench.pick(i, 'sizeId', 'f1s'), sel);
      r = await read();
      ok((ar ? /اختيارك: فلاير S/ : /Your choice: Mailer S/).test(r.sug), `${lang}: a chosen size overrides`);
      await shot(page, `bench-sizes-${lang}`);
      ok(!errors.length, `${lang}: no page errors (${errors.join(' | ')})`);
      await page.close();
    }

    // Narrow workspace and phone: bench drops under the station, nothing spills.
    for (const [width, dark] of [[1100, true], [390, false]]) {
      const { page, errors } = await open(browser, { lang: 'ar', width, dark });
      if (width === 390) await page.evaluate(() => document.querySelector('#pw-body')?.classList.add('pw-show-work'));
      const r = await page.evaluate(() => {
        const b = document.querySelector('#pw-work .pw-side > .pwb').getBoundingClientRect();
        const work = document.querySelector('#pw-work');
        return { h: b.height, w: b.width, spill: work.scrollWidth - work.clientWidth, scene: getComputedStyle(document.querySelector('#pw-work .pwb-scene')).display };
      });
      ok(r.spill <= 1, `${width}: no sideways scroll (${r.spill})`);
      ok(r.scene === 'none' && r.h <= 120, `${width}: compact bench, no scene (${Math.round(r.w)}×${Math.round(r.h)}px)`);
      await shot(page, `bench-${width}${dark ? '-dark' : ''}`);
      ok(!errors.length, `${width}: no page errors (${errors.join(' | ')})`);
      await page.close();
    }
    console.log(`prep-bench: ${passed} checks passed`);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
