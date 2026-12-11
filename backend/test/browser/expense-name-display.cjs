// Expenses table: the expense name is shown whole (wraps, never cut), plain weight, its first part
// leading; the new-expense date uses the app's calendar. Real app at 8080 (TEST_ORIGIN), API answered here.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const origin = process.env.TEST_ORIGIN || 'http://127.0.0.1:8080';
const output = path.resolve(__dirname, '../../../artifacts/expense-name-display');
let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; console.log('  ✓', msg); };

const day = new Date().toISOString().slice(0, 10);
const LONG_EN = 'Subscription — hostinger — for December 2026 (web hosting, business plan, renewal for twelve months)';
const LONG_AR = 'رسوم الدفع الإلكتروني — Paymob · 6 ديسمبر 2026 (1 عملية)';
const expenses = [
  { _id: 'e1', date: day, desc: LONG_EN, category: 'اشتراكات', account: 'Instapay', amount: 3155, status: 'معتمد', employee: 'Owner', expenseNo: 'EXP-64707' },
  { _id: 'e2', date: day, desc: LONG_AR, category: 'رسوم الدفع الإلكتروني', account: 'Paymob', amount: 65.87, status: 'معتمد', employee: 'النظام', expenseNo: 'PMF-20261206-1a418a18' },
  { _id: 'e3', date: day, desc: 'soulia studio & wearhouse', category: 'أخرى', account: 'Instapay', amount: 9000, status: 'معلق', employee: 'Owner', expenseNo: 'EXP-51959' },
  { _id: 'e4', date: day, desc: '<b>x</b>', category: 'أخرى', account: 'Instapay', amount: 1, status: 'معلق', employee: 'Owner' },
];

async function open(browser, { lang, width, dark = false }) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewport({ width, height: 900 });
  await page.evaluateOnNewDocument((lang, dark) => {
    localStorage.setItem('token', 'xp-test');
    localStorage.setItem('user', JSON.stringify({ _id: 'u1', name: 'Owner', role: 'admin', perms: ['expenses'] }));
    localStorage.setItem('soulia_lang_pref', lang);
    localStorage.setItem('soulia-push-prompt:u1', 'dismissed');
    if (dark) localStorage.setItem('darkMode', 'true');
  }, lang, dark);
  await page.setRequestInterception(true);
  page.on('request', request => {
    const p = new URL(request.url()).pathname;
    if (!p.startsWith('/api/')) return request.continue();
    const respond = (data) => request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
    if (p === '/api/expenses') return respond(expenses);
    if (p === '/api/auth/me') return respond({ _id: 'u1', name: 'Owner', role: 'admin', perms: ['expenses'] });
    if (p === '/api/settings') return respond({ lang, darkMode: dark });
    if (p === '/api/transactions/startup-overview') return respond({ rows: [], activeCount: 0 });
    if (p === '/api/notifications' || p === '/api/notifications/preferences') return respond({ preferences: { enabled: false }, subscriptions: [] });
    return respond([]);
  });
  await page.goto(origin + '/#expenses', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof renderExpenses === 'function' && !document.querySelector('#splash-screen') && document.querySelectorAll('#exp-tbody tr.exp-clickable-row').length >= 4, { timeout: 30000 });
  return { page, errors };
}

(async () => {
  fs.mkdirSync(output, { recursive: true });
  const browser = await puppeteer.launch({ headless: 'new', executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined });
  try {
    for (const run of [{ lang: 'en', width: 1440 }, { lang: 'ar', width: 1280, dark: true }, { lang: 'en', width: 1024 }]) {
      const tag = `${run.lang} ${run.width}${run.dark ? ' dark' : ''}`;
      const { page, errors } = await open(browser, run);
      const m = await page.evaluate(() => {
        const rows = [...document.querySelectorAll('#exp-tbody tr.exp-clickable-row')];
        return rows.map(r => {
          const d = r.querySelector('.exp-row-desc');
          const main = d.querySelector('.exp-nm-main');
          const cs = getComputedStyle(d);
          return {
            text: d.textContent.replace(/\s+/g, ' ').trim(),
            cut: d.scrollWidth > d.clientWidth + 1,
            cellCut: d.closest('td').scrollWidth > d.closest('td').clientWidth + 1,
            weight: Number(getComputedStyle(main).fontWeight),
            mainText: main.textContent,
            rest: [...d.querySelectorAll('.exp-nm-rest')].map(x => x.textContent),
            align: cs.textAlign, lineH: d.getBoundingClientRect().height,
            meta: r.querySelector('.exp-row-meta')?.textContent.trim() || '',
            html: d.innerHTML,
          };
        });
      });
      const docW = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      ok(m[0].text === 'Subscription — hostinger — for December 2026 (web hosting, business plan, renewal for twelve months)', `${tag}: long English name shown whole`);
      ok(m[1].text.includes('Paymob · 6 ديسمبر 2026 (1 عملية)') && m[1].text.startsWith('رسوم الدفع الإلكتروني'), `${tag}: Arabic name shown whole`);
      ok(m.every(r => !r.cut && !r.cellCut), `${tag}: no name is clipped`);
      ok(m.every(r => r.weight <= 500), `${tag}: plain weight (≤500), not bold`);
      ok(m[0].mainText === 'Subscription' && m[0].rest.join('|') === 'hostinger|for December 2026 (web hosting, business plan, renewal for twelve months)', `${tag}: first part leads, the rest follows muted`);
      ok(m[2].rest.length === 0 && m[2].mainText === 'soulia studio & wearhouse', `${tag}: a name without parts is one piece`);
      ok(!m[3].html.includes('<b>'), `${tag}: name is escaped`);
      ok(m[0].meta.includes('#EXP-64707'), `${tag}: expense number on the meta line`);
      const want = run.lang === 'ar' ? 'right' : 'left';
      ok(m.every(r => r.align === want), `${tag}: every name aligned to the page (${want})`);
      ok(docW <= 1, `${tag}: no page-wide sideways scroll`);
      await page.screenshot({ path: path.join(output, `table-${run.lang}-${run.width}${run.dark ? '-dark' : ''}.png`), fullPage: false });

      // The new-expense date uses the app's calendar (DD/MM/YYYY label, panel on click).
      await page.evaluate(() => openExpenseModal());
      await page.waitForSelector('#em-date');
      const dateInfo = await page.evaluate(() => {
        const inp = qs('#em-date');
        return { cls: inp.classList.contains('sdp-input'), wrap: !!inp.closest('.dmy-date'), dmy: inp.closest('.dmy-date')?.dataset.dmy, v: inp.value };
      });
      ok(dateInfo.cls && dateInfo.wrap, `${tag}: expense date uses the app calendar`);
      const [y, mo, d] = dateInfo.v.split('-');
      ok(dateInfo.dmy === `${d}/${mo}/${y}`, `${tag}: date label reads DD/MM/YYYY`);
      await page.click('#em-date');
      await new Promise(r => setTimeout(r, 300));
      ok(await page.evaluate(() => !!document.querySelector('.sdp-panel.show')), `${tag}: clicking the date opens the app calendar`);
      await page.screenshot({ path: path.join(output, `form-${run.lang}-${run.width}.png`) });
      ok(errors.length === 0, `${tag}: no page errors ${errors.join(' | ')}`);
      await page.close();
    }
  } finally {
    await browser.close();
  }
  console.log(`\n${checks} checks passed`);
})().catch(e => { console.error(e); process.exit(1); });
