// «سجل التعديلات» on the invoice page: «بواسطة» written once, an empty save named as such, «قبل/بعد» headings over
// their own columns, items first, removed products on one readable line, the codes removed by the server shown.
// Real app at 8080 (API answered here). Screenshots: artifacts/invoice-edit-history/<name>.png
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const origin = process.env.TEST_ORIGIN || 'http://127.0.0.1:8080';
const output = path.resolve(__dirname, '../../../artifacts/invoice-edit-history');
const items = [
  { code: 'Code 10', name: 'Riva Basket', qty: 10, price: 420 },
  { code: 'Code 20', name: 'Sandora Beige Medium', qty: 10, price: 280 },
];
const tx = {
  _id: 'f'.repeat(24), type: 'مشتريات', ref: '900030', client: 'بيت المكرميه', total: 4200, remaining: 4200, itemsTotal: 4200, deposit: 0,
  items: [items[0]],
  editHistory: [
    { editedAt: '2026-12-14T01:33:08.947Z', editedBy: 'Fares', approvedBy: '', changes: [],
      before: { client: 'بيت المكرميه', ref: '900030', total: 7000, remaining: 7000, itemsTotal: 7000, deposit: 0, items } },
    { editedAt: '2026-12-14T01:59:34.876Z', editedBy: 'Souliahome', approvedBy: 'Owner',
      changes: ['الإجمالي: 7000 ← 4200', 'حُذفت 10 هوية قطعة لم تُطبع ولم تُستخدم مع الأصناف المحذوفة أو المخفّضة'],
      before: { client: 'بيت المكرميه', ref: '900030', total: 7000, remaining: 7000, itemsTotal: 7000, deposit: 0, items } },
  ],
};

(async () => {
  fs.mkdirSync(output, { recursive: true });
  const browser = await puppeteer.launch({ headless: true });
  let checks = 0;
  const ok = (cond, msg) => { assert.ok(cond, msg); checks++; console.log('  ✓ ' + msg); };
  try {
    for (const view of [{ lang: 'ar', width: 1440 }, { lang: 'en', width: 1440, dark: true }, { lang: 'ar', width: 390 }]) {
      const name = `${view.lang}-${view.width}${view.dark ? '-dark' : ''}`;
      const page = await browser.newPage(), errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.setViewport({ width: view.width, height: 900 });
      await page.evaluateOnNewDocument((lang, dark) => {
        localStorage.setItem('token', 'history-test');
        localStorage.setItem('user', JSON.stringify({ _id: 'u1', name: 'Owner', role: 'admin', perms: [] }));
        localStorage.setItem('soulia_lang_pref', lang);
        localStorage.setItem('soulia-push-prompt:u1', 'dismissed');
        if (dark) localStorage.setItem('darkMode', 'true');
      }, view.lang, !!view.dark);
      await page.setRequestInterception(true);
      page.on('request', r => {
        const p = new URL(r.url()).pathname;
        if (!p.startsWith('/api/')) return r.continue();
        const body = p === '/api/auth/me' ? { _id: 'u1', name: 'Owner', role: 'admin', perms: [] } : p === '/api/settings' ? { lang: view.lang, darkMode: !!view.dark } : [];
        r.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      });
      await page.goto(origin + '/#dashboard', { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => typeof buildInvEditHistorySection === 'function' && !document.querySelector('#splash-screen'), { timeout: 30000 });
      await page.evaluate(tx => {
        const host = document.createElement('div');
        host.id = 'eh-host';
        host.style.cssText = 'position:fixed;inset:70px auto auto 50%;transform:translateX(-50%);width:min(760px,calc(100vw - 24px));z-index:99999;background:var(--surface);padding:12px;border-radius:12px';
        host.innerHTML = buildInvEditHistorySection(tx);
        host.querySelectorAll('.inv-section-header,.inv-section-body').forEach(el => el.classList.add('expanded'));
        document.body.append(host);
      }, tx);
      await new Promise(r => setTimeout(r, 300));
      const r = await page.evaluate(() => {
        const host = qs('#eh-host'), items = [...host.querySelectorAll('.eh-item')];
        const box = el => el.getBoundingClientRect();
        const by = items.map(i => i.querySelector('.eh-by')?.textContent.trim() || '');
        const cols = items[1].querySelector('.eh-cols');
        const firstChg = items[1].querySelector('.eh-chg:not(.is-note)');
        const center = el => { const b = box(el); return b.left + b.width / 2; };
        const headBeforeFirstValueRow = cols?.nextElementSibling === firstChg && !cols.previousElementSibling?.matches?.('.eh-chg:not(.is-note)');
        const colAlign = cols && getComputedStyle(cols).display !== 'none'
          ? [Math.abs(center(cols.children[1]) - center(firstChg.querySelector('.is-before'))), Math.abs(center(cols.children[2]) - center(firstChg.querySelector('.is-after')))]
          : null;
        const rows = [...items[1].querySelectorAll('.eh-chg')].map(li => li.textContent.replace(/\s+/g, ' ').trim());
        const overflow = [...host.querySelectorAll('.eh-chg, .eh-val')].some(el => el.scrollWidth > el.clientWidth + 1 && !el.classList.contains('eh-val'));
        return { headBeforeFirstValueRow, valueRows: items[1].querySelectorAll('.eh-chg:not(.is-note)').length, by, empty: items[0].querySelector('.eh-empty')?.textContent.trim(), colAlign, rows, overflow,
          removedBdi: !!items[1].querySelector('.eh-chg.is-removed bdi'), letterSpacing: cols ? getComputedStyle(cols).letterSpacing : '' };
      });
      const en = view.lang === 'en';
      ok(r.by[0] === (en ? 'by Fares' : 'بواسطة Fares'), name + ' «by» written once, no «عدّل:» ' + JSON.stringify(r.by));
      ok(/Owner/.test(r.by[1]) && !/عدّل|Edited by/.test(r.by[1]), name + ' approver on the same line');
      ok(r.empty === (en ? 'Saved without changing any data' : 'حُفظ دون تغيير في البيانات'), name + ' an empty save named as such');
      ok(/Sandora Beige Medium/.test(r.rows[0]) && r.removedBdi, name + ' removed product first, numbers isolated ' + JSON.stringify(r.rows[0]));
      ok(r.rows.some(x => (en ? /10 unprinted, unused piece codes/ : /حُذفت 10 هوية قطعة/).test(x)), name + ' codes removed by the server listed');
      ok(r.headBeforeFirstValueRow, name + ' «before/after» sits right above the first before/after row, not above the removed product');
      ok(r.valueRows === 1 && !r.rows.some(x => /(إجمالي الأصناف|Items total|المتبقي|Remaining)/i.test(x)), name + ' the same figure is not repeated (items total / remaining equal to the total are left out) ' + r.valueRows);
      if (r.colAlign) ok(r.colAlign[0] < 3 && r.colAlign[1] < 3, name + ' «before/after» headings centred over their values ' + JSON.stringify(r.colAlign));
      if (!en) ok(r.letterSpacing === 'normal' || r.letterSpacing === '0px', name + ' no letter-spacing on Arabic headings');
      ok(!r.overflow, name + ' no row spills');
      await page.screenshot({ path: path.join(output, name + '.png'), clip: await page.evaluate(() => { const b = qs('#eh-host').getBoundingClientRect(); return { x: b.left, y: b.top, width: b.width, height: Math.min(b.height, 860) }; }) });
      ok(errors.length === 0, name + ' no page errors ' + JSON.stringify(errors));
      await page.close();
    }
    console.log(`PASS invoice-edit-history ${checks} checks`);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
