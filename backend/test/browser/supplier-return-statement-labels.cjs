// «بيان مرتجع جديد» → RTV labels, over the SHIPPED app: the same label window as the accounting return.
const fs = require('fs'), path = require('path'), assert = require('node:assert/strict'), puppeteer = require('puppeteer');
const PUB = path.resolve(__dirname, '../../../frontend/public'), OUT = path.resolve(__dirname, '../../../artifacts/supplier-return-labels');
fs.mkdirSync(OUT, { recursive: true });
const P = 'a'.repeat(24), D = 'd'.repeat(24);
const SIZES = [[50, 25], [100, 70]].map(([widthMm, heightMm]) => ({ id: `${widthMm}x${heightMm}`, widthMm, heightMm }));
(async () => {
  const browser = await puppeteer.launch({ headless: true });
  let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
  try {
    for (const [lang, dark, width] of [['ar', false, 1440], ['en', true, 1280], ['ar', true, 390]]) {
      const tag = `${lang}-${dark ? 'dark-' : ''}${width}`, page = await browser.newPage(), errors = [], calls = [];
      let doc = null;
      await page.setViewport({ width, height: width < 500 ? 844 : 900 });
      page.on('pageerror', e => { if (/supplier-return/.test(e.stack || '')) errors.push(e.message); });
      await page.setRequestInterception(true);
      page.on('request', req => {
        const u = new URL(req.url()), rel = u.pathname.slice(1), json = b => req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(b) });
        if (u.hostname !== 'soulia.test') return req.respond({ status: 200, contentType: req.resourceType() === 'script' ? 'text/javascript' : 'text/css', body: req.resourceType() === 'script' ? 'window.Chart=class{static register(){}};window.io=()=>({on(){},emit(){},connected:false});' : '' });
        if (!rel) return req.respond({ status: 200, contentType: 'text/html', body: fs.readFileSync(path.join(PUB, 'index.html')) });
        if (/\.(js|css|svg|png|webp)$/.test(rel) && fs.existsSync(path.join(PUB, rel))) return req.respond({ status: 200, contentType: { js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml' }[rel.split('.').pop()] || 'image/png', body: fs.readFileSync(path.join(PUB, rel)) });
        if (u.pathname.includes('/supplier-return-statements')) {
          calls.push(req.method() + ' ' + u.pathname);
          if (req.method() === 'POST' && /statements$/.test(u.pathname)) {
            const b = JSON.parse(req.postData());
            doc = { _id: D, seq: 1, number: 'SR 00003', supplierId: 's1', supplierName: 'Dream Bazaar', date: b.date, linkedDoc: null, notes: '', status: 'draft', revision: 1, createdBy: 'Admin', createdById: 'a1', createdAt: '2026-12-06T10:00:00Z', history: [],
              lines: b.lines.map(l => ({ ...l, code: 'Code 33', name: 'Oriva Dining Set', imageUrl: '', attachments: [] })) };
            return json(doc);
          }
          if (/\/labels$/.test(u.pathname)) return json({ id: D, returnNumber: doc.number, supplierName: doc.supplierName, status: doc.status, reason: '', reasonDetails: '', sizes: SIZES,
            items: doc.lines.map((l, i) => ({ code: l.code, name: l.name, imageUrl: '', qty: l.qty, reason: 'اختلاف اللون', reasonDetails: '', pieces: Array.from({ length: l.qty }, (_, k) => ({ key: i + ':' + k, manualCode: '', purchaseDate: '2026-11-23', purchaseRef: '900025' })) })) });
          if (new RegExp(D + '$').test(u.pathname)) return json(doc);
          return json(doc ? [doc] : []);
        }
        json([]);
      });
      await page.goto('http://soulia.test/', { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.SupplierReturnStatements && window.SupplierReturnLabels && typeof openModal === 'function', { timeout: 30000 });
      await new Promise(r => setTimeout(r, 1200));
      await page.evaluate((lang, dark, P) => {
        currentUser = { _id: 'a1', name: 'Admin', username: 'admin', role: 'admin', perms: [] }; currentLang = lang;
        document.documentElement.dir = lang === 'en' ? 'ltr' : 'rtl'; document.body.classList.toggle('dark-mode', dark);
        document.querySelector('#login-page').style.display = 'none'; document.querySelector('#splash-screen')?.remove();
        localStorage.removeItem('soulia_sr_label_size');
        suppliers = [{ _id: 's1', name: 'Dream Bazaar' }]; products = [{ _id: P, name: 'Oriva Dining Set', code: 'Code 33' }];
        const h = document.createElement('div'); h.id = 'host'; h.style.cssText = 'position:fixed;inset:0;z-index:900;background:var(--bg);padding:16px;overflow:auto'; document.body.append(h);
        SupplierReturnStatements.render(h, 's1');
      }, lang, dark, P);
      await page.waitForSelector('#host .rs-empty');
      await page.click('#host [data-rs-act="new"]'); await page.waitForSelector('[data-rs-editor]');
      await page.type('[data-rs-prod="0"]', 'Oriva'); await page.waitForSelector('.rs-combo-opt'); await page.keyboard.press('Enter');
      await page.evaluate(() => { const q = document.querySelector('[data-rs-line="qty"][data-i="0"]'); q.value = '4'; q.dispatchEvent(new Event('input', { bubbles: true })); const r = document.querySelector('select[data-rs-line="reason"]'); r.value = 'wrong-color'; r.dispatchEvent(new Event('change', { bubbles: true })); });
      await page.evaluate(() => document.querySelector('[data-rs-act="ed-save"]').click());

      await page.waitForSelector('.srl-foot');
      const sheets = () => page.evaluate(() => [...document.querySelector('.srl iframe').contentDocument.querySelectorAll('.rl')].map(l => [l.querySelector('.rl-rtv').textContent, ...[...l.querySelectorAll('.rl-text p')].map(p => p.textContent)]));
      await page.waitForFunction(() => document.querySelector('.srl iframe').contentDocument.querySelectorAll('.rl').length === 4);
      ok(JSON.stringify((await sheets())[3]) === JSON.stringify(['RTV', 'مرتجع', 'Oriva Dining Set', 'السبب: اختلاف اللون', 'تاريخ الشراء: 23/11/2026']), tag + ' a new statement opens the same RTV label');
      ok(calls.includes(`GET /api/supplier-return-statements/${D}/labels`), tag + ' read from the statement');
      ok(await page.evaluate(() => !document.querySelector('#modal-overlay').classList.contains('active')), tag + ' one window at a time');
      ok(!(await page.$('.srl-piece')) && (await page.$eval('.srl-info', e => e.textContent)).includes('23/11/2026'), tag + ' identical pieces are chosen by count, the date is stated once');
      ok(await page.evaluate(() => { const f = [...document.querySelector('.srl iframe').contentDocument.querySelectorAll('.rl-rtv span')].map(x => x.style.fontSize); return f.every(x => x === f[0] && parseFloat(x) > 20); }), tag + ' every copy is fitted alike');
      await page.click('[data-srl-step="-1"]'); ok((await sheets()).length === 3, tag + ' the count works');
      await page.evaluate(() => { document.querySelector('.srl iframe').contentWindow.print = () => { window._printed = (window._printed || 0) + 1; }; });
      await page.click('[data-srl-print]'); ok(await page.evaluate(() => window._printed) === 1, tag + ' prints');
      await page.screenshot({ path: path.join(OUT, 'statement-' + tag + '.png') });
      await page.click('.srl-foot [data-srl-close]'); await page.waitForSelector('[data-rs-view]');
      ok(!(await page.$('.srl')), tag + ' closing the labels shows the statement');

      await page.evaluate(() => document.querySelector('[data-rs-view] [data-rs-act="labels"]').click()); await page.waitForSelector('.srl-foot');
      ok(await page.evaluate(() => !document.querySelector('#modal-overlay').classList.contains('active')), tag + ' the details step aside');
      ok(!(await page.$('.srl-ok')), tag + ' no «created» note later');
      await page.click('.srl-foot [data-srl-close]'); await page.waitForFunction(() => document.querySelector('#modal-overlay').classList.contains('active') && document.querySelector('[data-rs-view]'));
      await page.screenshot({ path: path.join(OUT, 'statement-view-' + tag + '.png') });
      await page.evaluate(() => document.querySelector('[data-rs-act="view-close"]').click());

      await page.waitForSelector('#host [data-rs-act="row-labels"]'); await new Promise(r => setTimeout(r, 400));
      await page.screenshot({ path: path.join(OUT, 'statement-list-' + tag + '.png') });
      await page.focus('#host [data-rs-act="row-labels"]'); await page.keyboard.press('Enter'); await page.waitForSelector('.srl-foot');
      ok(await page.evaluate(() => !document.querySelector('#modal-overlay').classList.contains('active')), tag + ' the list button opens the labels, not the statement');
      await page.click('.srl-foot [data-srl-close]'); await new Promise(r => setTimeout(r, 200));
      ok(await page.evaluate(() => !document.querySelector('.srl') && !document.querySelector('#modal-overlay').classList.contains('active')), tag + ' and returns to the list');
      assert.deepEqual(errors, []); await page.close(); console.log('  ✓ ' + tag);
    }
    console.log(n + ' checks passed');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
