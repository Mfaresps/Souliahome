/**
 * Deposit review: the decision button works like the abandoned-carts «تطبيق» (Dec 4, 2026) — busy in place
 * (spinner + «جارٍ الاعتماد…», cancel locked) → drawn check «تم الاعتماد» + one ring → the window closes →
 * the receipt card fades out of the review list. A failed request brings the button back as it was.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require('puppeteer');

const publicDir = path.resolve(__dirname, '../../../frontend/public');
const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
const shots = path.resolve(__dirname, '../../../artifacts/deposit-decide-motion');
let passed = 0;
const ok = (cond, name) => { assert.ok(cond, name); passed++; console.log('  ✓', name); };

(async () => {
  fs.mkdirSync(shots, { recursive: true });
  const browser = await puppeteer.launch({ headless: true, pipe: true });
  try {
    for (const [lang, dark] of [['ar', false], ['en', true]]) {
      const page = await browser.newPage();
      await page.setViewport({ width: 1280, height: 860 });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.setRequestInterception(true);
      page.on('request', request => {
        const url = new URL(request.url());
        if (url.origin === 'http://soulia.test' && url.pathname === '/') return request.respond({ status: 200, contentType: 'text/html', body: html });
        const file = path.join(publicDir, url.pathname.slice(1));
        if (url.origin === 'http://soulia.test' && fs.existsSync(file) && fs.statSync(file).isFile()) {
          const ext = path.extname(file);
          return request.respond({ status: 200, contentType: ext === '.css' ? 'text/css' : ext === '.js' ? 'text/javascript' : ext === '.svg' ? 'image/svg+xml' : 'application/octet-stream', body: fs.readFileSync(file) });
        }
        if (request.resourceType() === 'script') return request.respond({ status: 200, contentType: 'text/javascript', body: 'window.Chart=class{static register(){} destroy(){}};window.XLSX={utils:{}};window.io=()=>({on(){},emit(){},disconnect(){}});' });
        return request.respond({ status: 200, contentType: 'application/json', body: '[]' });
      });
      await page.goto('http://soulia.test/', { waitUntil: 'domcontentloaded' });
      await page.evaluate(({ lang, dark }) => {
        currentLang = lang;
        document.documentElement.lang = lang;
        document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
        document.body.classList.toggle('dark-mode', dark);
        currentUser = { _id: 'admin-1', name: 'Manager', role: 'admin', perms: ['shopify-orders', 'shopify-deposit-upload'] };
        qs('#app').style.display = '';
        qs('#login-page').style.display = 'none';
        qs('#splash-screen')?.remove();
        qsa('.page').forEach(el => el.classList.remove('active'));
        qs('#page-shopify-orders').classList.add('active');
        currentPage = 'shopify-orders';
        _spSubnavTab = 'deposits';
        const rec = (id) => ({ id, status: 'معلق', amount: 500, method: 'Instapay', submittedBy: 'Staff', submittedAt: new Date().toISOString(), imageDeleted: true });
        _shopifyOrders = [
          { _id: 'order-1', ref: '3021', client: 'Customer one', status: 'pending', cancelled: false, total: 1485, items: [], depositReceipts: [rec('receipt-1')] },
          { _id: 'order-2', ref: '3022', client: 'Customer two', status: 'pending', cancelled: false, total: 900, items: [], depositReceipts: [rec('receipt-2')] },
        ];
        window.release = {};
        api = async (url) => {
          const m = url.match(/deposit-receipts\/(receipt-\d)\/approve$/);
          if (m) {
            return new Promise((resolve, reject) => {
              release[m[1]] = (fail) => fail ? reject(new Error('Approval failed')) : resolve({ success: true, vaultEntryId: 'v', vaultTxNo: 'SAL-1' });
            });
          }
          if (url === '/shopify/orders/deposit-review') return _shopifyOrders.map(o => ({ ...o, depositReceipts: o.depositReceipts.map(r => ({ ...r })) }));
          return [];
        };
        renderSpDepositReview();
        _spDepositReviewIds = new Set(['order-1', 'order-2']);
        // Show the deposits panel (the card only animates out when it is on screen).
        qsa('#page-shopify-orders [role=tabpanel], #page-shopify-orders section[id$="-content"]').forEach(el => { el.style.display = 'none'; });
        const panel = qs('#sp-deposits-tab-content'); panel.style.display = ''; panel.removeAttribute('hidden');
        for (let el = panel.parentElement; el && el !== document.body; el = el.parentElement) if (getComputedStyle(el).display === 'none') el.style.display = '';
      }, { lang, dark });
      ok(await page.$$eval('[data-spdep-card]', c => c.every(x => !!x.offsetParent)), `${lang}: the review cards are on screen`);
      const tag = `${lang}${dark ? ' dark' : ''}`;
      ok(await page.$$eval('[data-spdep-card]', c => c.length) === 2, `${tag}: two review cards carry their receipt id`);

      // ── success path ──
      await page.evaluate(() => _spReceiptAction('order-1', 'receipt-1', 'approve'));
      const before = await page.$eval('#spdep-decide', b => ({ w: b.getBoundingClientRect().width, text: b.textContent.trim() }));
      await page.click('#spdep-decide');
      const busy = await page.evaluate(() => {
        const b = qs('#spdep-decide');
        return { busy: b.classList.contains('is-busy'), spin: !!b.querySelector('.spdep-spin'), text: b.textContent.trim(),
          w: b.getBoundingClientRect().width, cancelLocked: qs('#spdep-decision .btn-outline').disabled, aria: b.getAttribute('aria-busy'),
          spinAnim: getComputedStyle(b.querySelector('.spdep-spin')).animationName };
      });
      ok(busy.busy && busy.spin && busy.aria === 'true', `${tag}: the button turns into a spinner in place`);
      ok(busy.text === (lang === 'ar' ? 'جارٍ الاعتماد…' : 'Approving…'), `${tag}: busy wording «${busy.text}»`);
      ok(busy.spinAnim === 'spdepSpin', `${tag}: the spinner turns`);
      ok(busy.w >= before.w - 0.5, `${tag}: the button never gets narrower (${before.w.toFixed(0)} → ${busy.w.toFixed(0)}px)`);
      ok(busy.cancelLocked, `${tag}: cancel is locked while it works`);
      await new Promise(r => setTimeout(r, 260));
      // ⚠ loading-system.js hides the text of any aria-busy button and adds its own loader — #spdep-decide is excluded.
      ok(await page.$eval('#spdep-decide', b => { const s = b.querySelector(':scope>span'), cs = getComputedStyle(s), bs = getComputedStyle(b);
        return Number(cs.opacity) > 0.9 && cs.visibility === 'visible' && bs.color !== 'rgba(0, 0, 0, 0)' && !b.querySelector('.ss-action-loader') && s.getBoundingClientRect().width > 20; }),
        `${tag}: the busy label is readable (not hidden by the global loader)`);
      await page.screenshot({ path: path.join(shots, `busy-${lang}${dark ? '-dark' : ''}.png`), clip: await page.$eval('#modal-content', e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; }) });
      await page.evaluate(() => release['receipt-1']());
      await page.waitForFunction(() => qs('#spdep-decide')?.classList.contains('is-done'), { timeout: 3000 });
      const done = await page.evaluate(() => {
        const b = qs('#spdep-decide');
        return { text: b.textContent.trim(), check: !!b.querySelector('svg.spdep-check path'), ring: getComputedStyle(b).animationName,
          draw: getComputedStyle(b.querySelector('.spdep-check path')).animationName, stillOpen: qs('#modal-overlay').classList.contains('active') };
      });
      ok(done.text === (lang === 'ar' ? 'تم الاعتماد' : 'Approved') && done.check, `${tag}: same button shows a check «${done.text}»`);
      ok(done.draw === 'spdepDraw' && done.ring === 'spdepDone', `${tag}: the check draws itself and the ring glows once`);
      ok(done.stillOpen, `${tag}: the window stays a moment so the result is seen`);
      await new Promise(r => setTimeout(r, 180));
      await page.screenshot({ path: path.join(shots, `done-${lang}${dark ? '-dark' : ''}.png`), clip: await page.$eval('#modal-content', e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; }) });
      await page.waitForFunction(() => !qs('#modal-overlay').classList.contains('active'), { timeout: 3000 });
      const leaving = await page.evaluate(() => {
        const card = qsa('[data-spdep-card]').find(c => c.dataset.spdepCard === 'receipt-1');
        return card ? { leaving: card.classList.contains('is-leaving'), anim: getComputedStyle(card).animationName } : null;
      });
      ok(leaving && leaving.leaving && leaving.anim === 'spdepCardOut', `${tag}: the window closes and the card fades out of the list`);
      await page.waitForFunction(() => !qsa('[data-spdep-card]').some(c => c.dataset.spdepCard === 'receipt-1'), { timeout: 3000 });
      const after = await page.evaluate(() => ({ cards: qsa('[data-spdep-card]').map(c => c.dataset.spdepCard), status: _shopifyOrders[0].depositReceipts[0].status }));
      ok(after.cards.join() === 'receipt-2' && after.status === 'معتمد', `${tag}: the list is redrawn without it and the receipt is approved`);

      // ── failure path ──
      await page.evaluate(() => _spReceiptAction('order-2', 'receipt-2', 'approve'));
      const idle = await page.$eval('#spdep-decide', b => b.innerHTML);
      await page.click('#spdep-decide');
      await page.evaluate(() => release['receipt-2'](true));
      await page.waitForFunction(() => !qs('#spdep-error').hidden, { timeout: 3000 });
      const failed = await page.evaluate(() => {
        const b = qs('#spdep-decide');
        return { html: b.innerHTML, busy: b.classList.contains('is-busy'), done: b.classList.contains('is-done'), disabled: b.disabled,
          cancel: qs('#spdep-decision .btn-outline').disabled, err: qs('#spdep-error').textContent, open: qs('#modal-overlay').classList.contains('active'),
          card: qsa('[data-spdep-card]').some(c => c.dataset.spdepCard === 'receipt-2' && !c.classList.contains('is-leaving')) };
      });
      ok(failed.html === idle && !failed.busy && !failed.done && !failed.disabled && !failed.cancel, `${tag}: a failure brings the button back as it was`);
      ok(failed.open && failed.err.includes('Approval failed') && failed.card, `${tag}: the error shows in the window and the card stays`);
      ok(errors.length === 0, `${tag}: no page errors${errors.length ? ' — ' + errors.join(' | ') : ''}`);
      await page.close();
    }

    // ── reduced motion: same states, nothing animates ──
    const page = await browser.newPage();
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    await page.setRequestInterception(true);
    page.on('request', r => { const u = new URL(r.url()); if (u.pathname === '/') return r.respond({ status: 200, contentType: 'text/html', body: html }); const f = path.join(publicDir, u.pathname.slice(1)); if (fs.existsSync(f) && fs.statSync(f).isFile()) return r.respond({ status: 200, contentType: f.endsWith('.css') ? 'text/css' : 'text/javascript', body: fs.readFileSync(f) }); r.respond({ status: 200, contentType: r.resourceType() === 'script' ? 'text/javascript' : 'application/json', body: r.resourceType() === 'script' ? '' : '[]' }); });
    await page.goto('http://soulia.test/', { waitUntil: 'domcontentloaded' });
    const calm = await page.evaluate(async () => {
      currentUser = { _id: 'a', role: 'admin', perms: [] };
      _shopifyOrders = [{ _id: 'o', ref: '1', client: 'c', status: 'pending', total: 900, items: [], depositReceipts: [{ id: 'r', status: 'معلق', amount: 100, method: 'Instapay', imageDeleted: true }] }];
      api = async () => ({ success: true });
      loadShopifyOrders = async () => {};
      _spReceiptAction('o', 'r', 'approve');
      const b = qs('#spdep-decide'); b.click();
      await new Promise(r => setTimeout(r, 30));
      return { done: b.classList.contains('is-done'), ring: getComputedStyle(b).animationName, dash: getComputedStyle(b.querySelector('.spdep-check path')).strokeDashoffset };
    });
    ok(calm.done && calm.ring === 'none' && parseFloat(calm.dash) === 0, 'reduced motion: the check shows at once, no ring');
    console.log(`deposit decide motion: ${passed} checks passed`);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
