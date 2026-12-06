/**
 * «تحضير وشحن» (Shopify confirm dialog, `_confirmApproveShopify`) works like the deposit approval (Dec 5, 2026):
 * the same button busy in place (spinner + «جارٍ التحضير والشحن…», cancel locked, the window cannot close) → drawn
 * check «تم الإرسال للتحضير والشحن» + one ring → the window closes. A refusal brings the button back as it was.
 *   node test/browser/prepare-ship-decide-motion.cjs        screenshots → artifacts/prepare-ship-decide-motion/
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require('puppeteer');

const publicDir = path.resolve(__dirname, '../../../frontend/public');
const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
const shots = path.resolve(__dirname, '../../../artifacts/prepare-ship-decide-motion');
let passed = 0;
const ok = (cond, name) => { assert.ok(cond, name); passed++; console.log('  ✓', name); };
const clip = page => page.$eval('#shopify-confirm-modal .spd-actions', e => { const r = e.getBoundingClientRect(); return { x: r.x - 8, y: r.y - 8, width: r.width + 16, height: r.height + 16 }; });

(async () => {
  fs.mkdirSync(shots, { recursive: true });
  const browser = await puppeteer.launch({ headless: true, pipe: true });
  try {
    for (const [lang, dark] of [['ar', false], ['en', true]]) {
      const tag = `${lang}${dark ? ' dark' : ''}`;
      const page = await browser.newPage();
      await page.setViewport({ width: 1280, height: 900 });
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
        localStorage.setItem('token', 'test-token');
        currentUser = { _id: 'admin-1', name: 'Manager', role: 'admin', perms: ['shopify-orders', 'shopify-prepare-ship'] };
        qs('#app').style.display = '';
        qs('#login-page').style.display = 'none';
        qs('#splash-screen')?.remove();
        currentPage = 'shopify-orders';
        _spServerEnabled = false;
        transactions = []; inventoryCache = [];
        const order = (id, ref) => ({ _id: id, ref, client: 'Customer ' + ref, phone: '01012345678', shippingCity: 'القاهرة',
          shippingAddress: 'شارع التسعين، عمارة 12، الدور 3، شقة 7', status: 'pending', cancelled: false, total: 1500, shipCost: 50,
          createdAt: new Date().toISOString(), items: [], depositReceipts: [] });
        _shopifyOrders = [order('order-1', '3021'), order('order-2', '3022')];
        window.release = {}; window.calls = [];
        api = async (url) => {
          const m = url.match(/\/shopify\/orders\/(order-\d)\/approve$/);
          if (m) {
            calls.push(m[1]);
            return new Promise((resolve, reject) => { release[m[1]] = (fail) => fail ? reject(new Error('Stock changed — not enough units')) : resolve({ success: true, txId: 'tx-' + m[1] }); });
          }
          if (/^\/transactions\/tx-/.test(url)) return { _id: url.split('/').pop(), type: 'مبيعات' };
          return [];
        };
        loadShopifyOrders = async () => { window.reloaded = (window.reloaded || 0) + 1; };
      }, { lang, dark });

      const open = async (id) => {
        await page.evaluate(id => approveShopifyOrder(id), id);
        await page.waitForSelector('#shopify-confirm-modal.is-open');
        await page.evaluate(() => {
          const c = qs('#sp-carrier'); if (c && !c.value) c.value = c.querySelector('option[value]:not([value=""])')?.value || 'bosta';
          const box = qs('#sp-addr-check input[type=checkbox]'); if (box && !box.checked) box.click();
        });
        await new Promise(r => setTimeout(r, 350));
      };

      // ── success path ──
      await open('order-1');
      const before = await page.$eval('#shopify-approve-btn', b => ({ w: b.getBoundingClientRect().width, text: b.textContent.trim(), disabled: b.disabled }));
      ok(!before.disabled && before.text === (lang === 'ar' ? 'تحضير وشحن' : 'Prepare & Ship'), `${tag}: the dialog opens with «${before.text}» ready`);
      await page.click('#shopify-approve-btn');
      const busy = await page.evaluate(() => {
        const b = qs('#shopify-approve-btn'), cancel = qs('#shopify-confirm-modal .spd-actions button:not(#shopify-approve-btn)');
        return { busy: b.classList.contains('is-busy'), spin: !!b.querySelector('.spdep-spin'), text: b.textContent.trim(), aria: b.getAttribute('aria-busy'),
          w: b.getBoundingClientRect().width, cancel: cancel.disabled, spinAnim: getComputedStyle(b.querySelector('.spdep-spin')).animationName, calls: calls.slice() };
      });
      ok(busy.busy && busy.spin && busy.aria === 'true' && busy.spinAnim === 'spdepSpin', `${tag}: the same button turns into a turning spinner`);
      ok(busy.text === (lang === 'ar' ? 'جارٍ التحضير والشحن…' : 'Preparing & shipping…'), `${tag}: busy wording «${busy.text}»`);
      ok(busy.w >= before.w - 0.5, `${tag}: the button never gets narrower (${before.w.toFixed(0)} → ${busy.w.toFixed(0)}px)`);
      ok(busy.cancel && busy.calls.join() === 'order-1', `${tag}: one request sent, cancel locked`);
      // The backdrop and a second click change nothing while it works.
      await page.mouse.click(5, 5);
      await page.evaluate(() => qs('#shopify-approve-btn').click());
      await new Promise(r => setTimeout(r, 300));
      ok(await page.evaluate(() => !!qs('#shopify-confirm-modal.is-open') && calls.length === 1), `${tag}: backdrop and a second click change nothing while it works`);
      ok(await page.$eval('#shopify-approve-btn', b => { const s = b.querySelector(':scope>span'), cs = getComputedStyle(s), bs = getComputedStyle(b);
        return Number(cs.opacity) > 0.9 && cs.visibility === 'visible' && Number(bs.opacity) > 0.85 && !b.querySelector('.ss-action-loader') && s.getBoundingClientRect().width > 20; }),
        `${tag}: the busy label is readable (not hidden or dimmed)`);
      // A live refresh of the open dialog must not dim the working button.
      await page.evaluate(() => { const b = qs('#shopify-approve-btn'); const m = qs('#shopify-confirm-modal'); if (!m._running) throw new Error('not marked running'); });
      await page.screenshot({ path: path.join(shots, `busy-${lang}${dark ? '-dark' : ''}.png`), clip: await clip(page) });
      await page.evaluate(() => release['order-1']());
      await page.waitForFunction(() => qs('#shopify-approve-btn')?.classList.contains('is-done'), { timeout: 3000 });
      const done = await page.evaluate(() => {
        const b = qs('#shopify-approve-btn');
        return { text: b.textContent.trim(), check: !!b.querySelector('svg.spdep-check path'), ring: getComputedStyle(b).animationName,
          draw: getComputedStyle(b.querySelector('.spdep-check path')).animationName, open: !!qs('#shopify-confirm-modal.is-open') };
      });
      ok(done.text === (lang === 'ar' ? 'تم الإرسال للتحضير والشحن' : 'Sent to Prepare & Ship') && done.check, `${tag}: same button shows a check «${done.text}»`);
      ok(done.draw === 'spdepDraw' && done.ring === 'spdepDone', `${tag}: the check draws itself and the ring glows once`);
      ok(done.open, `${tag}: the window stays a moment so the result is seen`);
      await new Promise(r => setTimeout(r, 180));
      await page.screenshot({ path: path.join(shots, `done-${lang}${dark ? '-dark' : ''}.png`), clip: await clip(page) });
      await page.waitForFunction(() => !qs('#shopify-confirm-modal'), { timeout: 4000 });
      await page.waitForFunction(() => window.reloaded >= 1, { timeout: 4000 });
      ok(true, `${tag}: the window closes and the orders are reloaded`);

      // ── refused request ──
      await open('order-2');
      const idle = await page.$eval('#shopify-approve-btn', b => b.innerHTML);
      await page.click('#shopify-approve-btn');
      await page.evaluate(() => release['order-2'](true));
      await page.waitForFunction(() => !qs('#shopify-approve-btn').classList.contains('is-busy'), { timeout: 3000 });
      const failed = await page.evaluate(() => {
        const b = qs('#shopify-approve-btn'), m = qs('#shopify-confirm-modal');
        return { html: b.innerHTML, done: b.classList.contains('is-done'), disabled: b.disabled, minW: b.style.minWidth,
          cancel: m.querySelector('.spd-actions button:not(#shopify-approve-btn)').disabled, open: m.classList.contains('is-open'), running: !!m._running,
          toast: [...document.querySelectorAll('.toast, #toast, [class*="toast"]')].map(t => t.textContent).join(' ') };
      });
      ok(failed.html === idle && !failed.done && !failed.disabled && !failed.minW && !failed.cancel, `${tag}: a refusal brings the button back as it was`);
      ok(failed.open && !failed.running && /Stock changed/.test(failed.toast), `${tag}: the window stays open, closable, and the reason is shown`);
      await page.evaluate(() => qs('#shopify-confirm-modal .spd-actions button:not(#shopify-approve-btn)').click());
      await page.waitForFunction(() => !qs('#shopify-confirm-modal'), { timeout: 3000 });
      ok(await page.evaluate(() => window.reloaded === 1), `${tag}: cancel closes it; nothing reloaded`);
      ok(errors.length === 0, `${tag}: no page errors${errors.length ? ' — ' + errors.join(' | ') : ''}`);
      await page.close();
    }
    console.log(`prepare & ship decide motion: ${passed} checks passed`);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
