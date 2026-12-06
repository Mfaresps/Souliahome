/**
 * Shopify edit request: «قبول التعديل» works like the deposit approval (Dec 5, 2026) — the confirm button busy in
 * place (spinner + «جارٍ القبول…», cancel locked, Escape ignored) → drawn check «تم قبول التعديل» + one ring → the
 * window closes → the request's row fades out of the approvals list. A refused request brings the button back and
 * keeps the window open. The next plain confirm window gets a plain button.
 *   node test/browser/edit-decide-motion.cjs        screenshots → artifacts/edit-decide-motion/
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require('puppeteer');

const publicDir = path.resolve(__dirname, '../../../frontend/public');
const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
const shots = path.resolve(__dirname, '../../../artifacts/edit-decide-motion');
let passed = 0;
const ok = (cond, name) => { assert.ok(cond, name); passed++; console.log('  ✓', name); };
const clip = page => page.$eval('#soulia-modal', e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; });

(async () => {
  fs.mkdirSync(shots, { recursive: true });
  const browser = await puppeteer.launch({ headless: true, pipe: true });
  try {
    for (const [lang, dark] of [['ar', false], ['en', true]]) {
      const tag = `${lang}${dark ? ' dark' : ''}`;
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
          return request.respond({ status: 200, contentType: ext === '.css' ? 'text/css' : ext === '.js' ? 'text/javascript' : 'application/octet-stream', body: fs.readFileSync(file) });
        }
        if (request.resourceType() === 'script') return request.respond({ status: 200, contentType: 'text/javascript', body: 'window.Chart=class{static register(){} destroy(){}};window.XLSX={utils:{}};window.io=()=>({on(){},emit(){},disconnect(){}});' });
        return request.respond({ status: 200, contentType: 'application/json', body: '[]' });
      });
      await page.goto('http://soulia.test/', { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => typeof decideShopifyEdit === 'function');
      await page.evaluate(({ lang, dark }) => {
        currentLang = lang;
        document.documentElement.lang = lang;
        document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
        document.body.classList.toggle('dark-mode', dark);
        currentUser = { _id: 'admin-1', name: 'Manager', role: 'admin', perms: [] };
        qs('#app').style.display = '';
        qs('#login-page').style.display = 'none';
        qs('#splash-screen')?.remove();
        const req = (id) => ({ id, status: 'معلق', requestedBy: 'Staff', requestedAt: new Date().toISOString(), changes: ['الخصم: 0 → 50'] });
        _shopifyOrders = [
          { _id: 'order-1', ref: '3021', client: 'Customer one', status: 'pending', total: 1485, items: [], editRequest: req('er-1') },
          { _id: 'order-2', ref: '3022', client: 'Customer two', status: 'pending', total: 900, items: [], editRequest: req('er-2') },
        ];
        window.release = {}; window.calls = [];
        api = async (url, opts) => {
          const m = url.match(/\/shopify\/orders\/(order-\d)\/edit-request\/(er-\d)\/(approve|reject)$/);
          if (m) {
            calls.push(m[3] + ':' + m[1]);
            return new Promise((resolve, reject) => { release[m[1]] = (fail) => fail ? reject(new Error('Order changed since the request')) : resolve({ success: true }); });
          }
          return [];
        };
        loadShopifyOrders = async () => { window.reloaded = (window.reloaded || 0) + 1; };
        // An approvals row on screen for the decided request.
        const host = document.createElement('div');
        host.innerHTML = '<article class="appr-card is-pending" data-appr-key="shopify-edit:order-1" style="padding:16px;border:1px solid #ccc;margin:20px">#3021</article>';
        document.body.appendChild(host);
      }, { lang, dark });

      // ── success path ──
      await page.evaluate(() => { window.decided = decideShopifyEdit('order-1', true); });
      await page.waitForFunction(() => qs('#soulia-modal-overlay').classList.contains('active'));
      const before = await page.$eval('#soulia-modal-confirm', b => ({ w: b.getBoundingClientRect().width, text: b.textContent.trim() }));
      ok(before.text === (lang === 'ar' ? 'قبول التعديل' : 'Approve edit'), `${tag}: the window opens with «${before.text}»`);
      await page.click('#soulia-modal-confirm');
      const busy = await page.evaluate(() => {
        const b = qs('#soulia-modal-confirm');
        return { busy: b.classList.contains('is-busy'), spin: !!b.querySelector('.spdep-spin'), text: b.textContent.trim(), aria: b.getAttribute('aria-busy'),
          w: b.getBoundingClientRect().width, cancel: qs('#soulia-modal-cancel').disabled, spinAnim: getComputedStyle(b.querySelector('.spdep-spin')).animationName,
          open: qs('#soulia-modal-overlay').classList.contains('active'), calls: calls.slice(), bg: getComputedStyle(b).backgroundColor };
      });
      ok(busy.busy && busy.spin && busy.aria === 'true' && busy.spinAnim === 'spdepSpin', `${tag}: the same button turns into a turning spinner`);
      ok(busy.text === (lang === 'ar' ? 'جارٍ القبول…' : 'Approving…'), `${tag}: busy wording «${busy.text}»`);
      ok(busy.w >= before.w - 0.5, `${tag}: the button never gets narrower (${before.w.toFixed(0)} → ${busy.w.toFixed(0)}px)`);
      ok(busy.cancel && busy.open && busy.calls.join() === 'approve:order-1', `${tag}: one request sent, window open, cancel locked`);
      await page.keyboard.press('Escape');
      await page.click('#soulia-modal-confirm').catch(() => {});
      ok(await page.evaluate(() => qs('#soulia-modal-overlay').classList.contains('active') && calls.length === 1), `${tag}: Escape and a second click change nothing while it works`);
      await new Promise(r => setTimeout(r, 260));
      ok(await page.$eval('#soulia-modal-confirm', b => { const s = b.querySelector(':scope>span'), cs = getComputedStyle(s);
        return Number(cs.opacity) > 0.9 && cs.visibility === 'visible' && !b.querySelector('.ss-action-loader') && s.getBoundingClientRect().width > 20; }),
        `${tag}: the busy label is readable (not hidden by the global loader)`);
      if (dark) { const bg = await page.$eval('#soulia-modal-confirm', e => getComputedStyle(e).backgroundColor); // after the .2s colour transition
        ok(bg === 'rgb(74, 222, 128)', `${tag}: the button stays the deposit button's green while it works (${bg})`); }
      await page.screenshot({ path: path.join(shots, `busy-${lang}${dark ? '-dark' : ''}.png`), clip: await clip(page) });
      await page.evaluate(() => release['order-1']());
      await page.waitForFunction(() => qs('#soulia-modal-confirm').classList.contains('is-done'), { timeout: 3000 });
      const done = await page.evaluate(() => {
        const b = qs('#soulia-modal-confirm');
        return { text: b.textContent.trim(), check: !!b.querySelector('svg.spdep-check path'), ring: getComputedStyle(b).animationName,
          draw: getComputedStyle(b.querySelector('.spdep-check path')).animationName, open: qs('#soulia-modal-overlay').classList.contains('active') };
      });
      ok(done.text === (lang === 'ar' ? 'تم قبول التعديل' : 'Edit approved') && done.check, `${tag}: same button shows a check «${done.text}»`);
      ok(done.draw === 'spdepDraw' && done.ring === 'spdepDone', `${tag}: the check draws itself and the ring glows once`);
      ok(done.open, `${tag}: the window stays a moment so the result is seen`);
      await new Promise(r => setTimeout(r, 180));
      await page.screenshot({ path: path.join(shots, `done-${lang}${dark ? '-dark' : ''}.png`), clip: await clip(page) });
      await page.waitForFunction(() => !qs('#soulia-modal-overlay').classList.contains('active'), { timeout: 3000 });
      const leaving = await page.evaluate(() => { const r = qs('[data-appr-key="shopify-edit:order-1"]'); return { cls: r.classList.contains('is-leaving'), anim: getComputedStyle(r).animationName }; });
      ok(leaving.cls && leaving.anim === 'spdepCardOut', `${tag}: the window closes and the approvals row fades out`);
      await page.evaluate(() => window.decided);
      ok(await page.evaluate(() => window.reloaded === 1), `${tag}: the orders are reloaded once after the approval`);

      // ── refused request ──
      await page.evaluate(() => { window.decided2 = decideShopifyEdit('order-2', true); });
      await page.waitForFunction(() => qs('#soulia-modal-overlay').classList.contains('active') && !qs('#soulia-modal-confirm').classList.contains('is-done'));
      const idle = await page.$eval('#soulia-modal-confirm', b => ({ html: b.innerHTML, cls: b.className, minW: b.style.minWidth }));
      ok(idle.html === (lang === 'ar' ? 'قبول التعديل' : 'Approve edit') && !/is-done|is-busy|soulia-decide/.test(idle.cls) && !idle.minW, `${tag}: the next window starts with a plain button`);
      await page.click('#soulia-modal-confirm');
      await page.evaluate(() => release['order-2'](true));
      await page.waitForFunction(() => !qs('#soulia-modal-confirm').classList.contains('is-busy'), { timeout: 3000 });
      const failed = await page.evaluate(() => {
        const b = qs('#soulia-modal-confirm');
        return { html: b.innerHTML, done: b.classList.contains('is-done'), cancel: qs('#soulia-modal-cancel').disabled, open: qs('#soulia-modal-overlay').classList.contains('active'),
          toast: [...document.querySelectorAll('.toast, #toast, [class*="toast"]')].map(t => t.textContent).join(' ') };
      });
      ok(failed.html === idle.html && !failed.done && !failed.cancel, `${tag}: a refusal brings the button back as it was`);
      ok(failed.open && /Order changed since the request/.test(failed.toast), `${tag}: the window stays open and the reason is shown`);
      await page.click('#soulia-modal-cancel');
      await page.evaluate(() => window.decided2);
      ok(await page.evaluate(() => !qs('#soulia-modal-overlay').classList.contains('active') && window.reloaded === 1 && !_spEditDecisionsBusy.size), `${tag}: cancel closes it; nothing reloaded, decision unlocked`);

      // ── a plain confirm elsewhere is unchanged ──
      const plain = await page.evaluate(async () => { const p = showConfirm('?'); qs('#soulia-modal-confirm').click(); return { v: await p, busy: qs('#soulia-modal-confirm').classList.contains('is-busy') }; });
      ok(plain.v === true && !plain.busy, `${tag}: an ordinary confirm window still closes at once`);
      ok(errors.length === 0, `${tag}: no page errors${errors.length ? ' — ' + errors.join(' | ') : ''}`);
      await page.close();
    }
    console.log(`edit decide motion: ${passed} checks passed`);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
