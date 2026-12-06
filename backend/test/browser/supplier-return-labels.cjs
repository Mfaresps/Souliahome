// «طباعة ملصقات المرتجع» over the SHIPPED app (frontend/public): the RTV label window, its sizes and what prints.
const fs = require('fs'), path = require('path'), assert = require('node:assert/strict'), puppeteer = require('puppeteer');
const PUB = path.resolve(__dirname, '../../../frontend/public'), OUT = path.resolve(__dirname, '../../../artifacts/supplier-return-labels');
fs.mkdirSync(OUT, { recursive: true });
const SIZES = [[50, 25], [50, 30], [60, 40], [70, 40], [80, 40], [80, 50], [100, 50], [100, 70]].map(([widthMm, heightMm]) => ({ id: `${widthMm}x${heightMm}`, widthMm, heightMm }));
const DATA = { id: 'sr1', returnNumber: 'SR-2026-0010', supplierName: 'Dream Bazaar', status: 'معتمد', reason: 'مشكلة جودة', reasonDetails: '', sizes: SIZES, items: [
  { code: 'Code 33', name: 'Oriva Dining Set (15 pieces)', imageUrl: '', qty: 3, pieces: [['0:0', 'U-0000-2088-3', '2026-11-23'], ['0:1', 'U-0000-2091-7', '2026-11-23'], ['0:2', 'U-0000-2087-5', '2026-10-20']].map(([key, manualCode, purchaseDate]) => ({ key, manualCode, purchaseDate })) },
  { code: 'TBL-9', name: 'سلة خوص يدوية <b>كبيرة</b>', imageUrl: '', qty: 1, pieces: [{ key: '1:0', manualCode: '', purchaseDate: '' }] }] };
(async () => {
  const browser = await puppeteer.launch({ headless: true });
  let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
  try {
    for (const [lang, dark, width] of [['ar', false, 1440], ['en', true, 1280], ['ar', true, 390]]) {
      const tag = `${lang}-${dark ? 'dark-' : ''}${width}`, page = await browser.newPage(), errors = [];
      let fail = true, data = DATA;
      await page.setViewport({ width, height: width < 500 ? 844 : 900 });
      page.on('pageerror', e => { if (/supplier-return-labels|SupplierReturnLabels/.test(e.stack || '')) errors.push(e.message); });
      await page.setRequestInterception(true);
      page.on('request', req => {
        const u = new URL(req.url()), rel = u.pathname.slice(1);
        if (u.hostname !== 'soulia.test') return req.respond({ status: 200, contentType: req.resourceType() === 'script' ? 'text/javascript' : 'text/css', body: req.resourceType() === 'script' ? 'window.Chart=class{static register(){}};window.io=()=>({on(){},emit(){},connected:false});' : '' });
        if (!rel) return req.respond({ status: 200, contentType: 'text/html', body: fs.readFileSync(path.join(PUB, 'index.html')) });
        if (/\.(js|css|svg|png|webp)$/.test(rel) && fs.existsSync(path.join(PUB, rel))) return req.respond({ status: 200, contentType: { js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml' }[rel.split('.').pop()] || 'image/png', body: fs.readFileSync(path.join(PUB, rel)) });
        if (/supplier-returns\/sr1\/labels/.test(u.pathname)) return fail ? req.respond({ status: 500, contentType: 'application/json', body: '{"message":"تعذر"}' }) : req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
        req.respond({ status: 200, contentType: 'application/json', body: '[]' });
      });
      await page.goto('http://soulia.test/', { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.SupplierReturnLabels && typeof renderSpSupplierReturnsPanel === 'function', { timeout: 30000 });
      await page.evaluate((lang, dark) => {
        currentUser = { _id: 'a1', name: 'Admin', username: 'admin', role: 'admin', perms: [] }; currentLang = lang;
        document.documentElement.dir = lang === 'en' ? 'ltr' : 'rtl'; document.body.dir = document.documentElement.dir;
        document.body.classList.toggle('dark-mode', dark); document.querySelector('#login-page').style.display = 'none'; document.querySelector('#splash-screen')?.remove();
        localStorage.removeItem('soulia_sr_label_size');
        const row = (id, status, reversal) => ({ _id: id, returnNumber: id, status, reversal, items: [], total: 1, createdAt: '2026-12-01' });
        renderSpSupplierReturnsPanel([row('sr1', 'معتمد'), row('sr2', 'مرفوض'), row('sr3', 'ملغي'), row('sr4', 'مكتمل', { x: 1 }), row('sr5', 'مكتمل')]);
      }, lang, dark);
      const buttons = await page.$$eval('#sp-panel-sreturns [onclick*="SupplierReturnLabels"]', b => b.map(x => x.getAttribute('onclick')));
      ok(buttons.length === 2 && /sr1/.test(buttons.join()) && /sr5/.test(buttons.join()), tag + ' only live returns have a labels button: ' + buttons);

      await page.evaluate(() => SupplierReturnLabels.open('sr1', { created: true }));
      await page.waitForSelector('[data-srl-retry]'); ok(true, tag + ' a failed read offers retry');
      fail = false; await page.click('[data-srl-retry]');
      await page.waitForSelector('.srl-foot');
      await page.waitForFunction(() => document.querySelector('.srl iframe').contentDocument.querySelectorAll('.sheet').length === 4);
      const frameInfo = () => page.evaluate(() => {
        const doc = document.querySelector('.srl iframe').contentDocument;
        return { css: doc.getElementById('page-size').textContent, labels: [...doc.querySelectorAll('.rl')].map(l => {
          const b = l.getBoundingClientRect(), r = e => e.getBoundingClientRect(), w = l.querySelector('.rl-rtv span'), kids = [...l.querySelectorAll('.rl-text p')];
          return { text: kids.map(p => p.textContent.replace(/[⁦-⁩]/g, '')), word: w.textContent, rtvEm: parseFloat(getComputedStyle(w).fontSize), textEm: parseFloat(getComputedStyle(kids[0]).fontSize),
            share: r(l.querySelector('.rl-rtv')).height / b.height, inside: [w, ...kids].every(e => r(e).left >= b.left - 1 && r(e).right <= b.right + 1 && r(e).bottom <= b.bottom + 1), under: kids.every(p => r(p).top >= r(w).bottom - 2), bold: l.querySelector('b') !== null };
        }) };
      });
      let f = await frameInfo();
      ok(f.labels.every(l => l.word === 'RTV') && f.labels[0].text[0] === 'مرتجع' && f.labels[0].text[1] === 'Oriva Dining Set (15 pieces)' && f.labels[0].text[2] === 'السبب: مشكلة جودة' && f.labels[0].text[3] === 'تاريخ الشراء: 23/11/2026', tag + ' content ' + JSON.stringify(f.labels[0].text));
      ok(f.labels[2].text[3].endsWith('20/10/2026') && f.labels[3].text[3].includes('غير مسجّل'), tag + ' each piece has its own purchase date');
      ok(!f.labels[3].bold && f.labels[3].text[1].includes('<b>'), tag + ' names are text, never markup');
      ok(/size:50mm 25mm/.test(f.css), tag + ' opens on 50 × 25');
      for (const s of SIZES) {
        await page.click(`[data-srl-size="${s.id}"]`); f = await frameInfo();
        ok(f.css.includes(`@page{size:${s.widthMm}mm ${s.heightMm}mm`), `${tag} ${s.id} page size`);
        ok(f.labels.every(l => l.inside && l.under), `${tag} ${s.id} everything inside, under RTV`);
        ok(f.labels.every(l => l.rtvEm > l.textEm * 2 && l.share > .27), `${tag} ${s.id} RTV is huge ${JSON.stringify(f.labels.map(l => [l.rtvEm, l.textEm, l.share]))}`);
      }
      ok(await page.evaluate(() => localStorage.getItem('soulia_sr_label_size')) === '100x70', tag + ' size remembered');
      await page.click('[data-srl-size="50x25"]');
      await page.screenshot({ path: path.join(OUT, tag + '.png') });

      // choosing by count and by piece
      const count = () => page.evaluate(() => document.querySelector('.srl iframe').contentDocument.querySelectorAll('.sheet').length);
      await page.click('[data-srl-item="0"] [data-srl-step="-1"]'); ok(await count() === 3, tag + ' − drops one');
      await page.click('[data-srl-piece="0:0"]'); ok(await count() === 2, tag + ' a piece can be left out');
      f = await frameInfo(); ok(f.labels[0].text[3].endsWith('23/11/2026') && f.labels.length === 2, tag + ' the chosen piece stays');
      await page.click('[data-srl-all]'); ok(await count() === 4, tag + ' select all');
      await page.click('[data-srl-all]'); ok(await count() === 0 && await page.$eval('[data-srl-print]', b => b.disabled), tag + ' none chosen = no print');
      await page.evaluate(() => { const i = document.querySelector('[data-srl-item="0"] [data-srl-n]'); i.value = '٢'; i.dispatchEvent(new Event('change', { bubbles: true })); });
      ok(await count() === 2, tag + ' Arabic digits accepted');
      await page.evaluate(() => { const i = document.querySelector('[data-srl-item="0"] [data-srl-n]'); i.value = '99'; i.dispatchEvent(new Event('change', { bubbles: true })); });
      ok(await count() === 3, tag + ' never more than the returned pieces');
      await page.evaluate(() => { document.querySelector('.srl iframe').contentWindow.print = () => { window._printed = (window._printed || 0) + 1; }; });
      await page.click('[data-srl-print]'); ok(await page.evaluate(() => window._printed) === 1, tag + ' prints once');
      ok(await page.evaluate(() => { const d = document.querySelector('.srl'); return d.scrollWidth <= d.clientWidth + 1 && [...d.querySelectorAll('.srl-head,.srl-pick,.srl-view,.srl-foot')].every(e => e.scrollWidth <= e.clientWidth + 1); }), tag + ' no sideways overflow');

      // the printed document, exactly
      if (width === 1440) {
        const src = await page.evaluate(() => document.querySelector('.srl iframe').contentDocument.documentElement.outerHTML);
        const p2 = await browser.newPage(); await p2.setContent(src);
        const pdf = Buffer.from(await p2.pdf({ preferCSSPageSize: true, printBackground: false })); fs.writeFileSync(path.join(OUT, 'labels-50x25.pdf'), pdf);
        const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page\b(?!s)/g) || []).length; ok(pages === 3, 'one page per label: ' + pages);
        const box = /\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)/.exec(pdf.toString('latin1')); ok(Math.abs(box[1] - 141.7) < 1.5 && Math.abs(box[2] - 70.9) < 1.5, 'paper is 50 × 25 mm: ' + box.slice(1));
        await p2.close();
      }
      await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('.srl'));
      // a very long reason is cut, said so, and never spills
      data = { ...DATA, reason: 'أخرى', reasonDetails: 'تفاصيل طويلة جدًا عن سبب إرجاع هذه القطعة إلى المورد '.repeat(6) };
      await page.evaluate(() => SupplierReturnLabels.open('sr1')); await page.waitForSelector('.srl-foot');
      await page.waitForFunction(() => document.querySelector('.srl iframe').contentDocument.querySelectorAll('.sheet').length === 4);
      f = await frameInfo(); ok(f.labels.every(l => l.inside), tag + ' long reason stays inside');
      ok((await page.$eval('[data-srl-note]', e => e.textContent)).length > 5, tag + ' long reason is announced');
      ok(!f.labels[0].text[2].includes('أخرى'), tag + ' «أخرى» prints its own wording');
      assert.deepEqual(errors, []); await page.close(); console.log('  ✓ ' + tag);
    }
    console.log(n + ' checks passed');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
