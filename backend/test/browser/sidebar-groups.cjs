// Sidebar groups (owner, Dec 6, 2026): animated open/fold, one place says where you are, badges,
// keyboard, collapsed-rail panel, section names by screen height. Shipped index.html over a mocked API
// (needs `node frontend/server.js`).
const assert = require('node:assert/strict');
const path = require('node:path');
const puppeteer = require('puppeteer');
const out = path.join(__dirname, '../../../artifacts/sidebar-groups');
const user = { _id: 'admin1', name: 'Fares', username: 'fares', role: 'admin', perms: [] };
let passed = 0;
const ok = (c, m) => { assert.ok(c, m); passed++; };
const pause = ms => new Promise(r => setTimeout(r, ms));

async function run(browser, lang, dark) {
  const page = await browser.newPage(), errors = [];
  await page.setViewport({ width: 1440, height: 1000 });
  page.on('pageerror', e => errors.push(e.message));
  await page.evaluateOnNewDocument((user, lang, dark) => {
    localStorage.clear(); localStorage.setItem('token', 'x'); localStorage.setItem('user', JSON.stringify(user));
    localStorage.setItem('soulia_lang_pref', lang); localStorage.setItem('mov_seen_count', '0');
    localStorage.setItem('soulia-push-prompt:admin1', 'dismissed');
    if (dark) localStorage.setItem('darkMode', 'true');
  }, user, lang, dark);
  await page.setRequestInterception(true);
  page.on('request', req => {
    const url = new URL(req.url());
    const respond = d => req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(d) }).catch(() => {});
    if (url.origin !== 'http://localhost:8080') return req.respond({ status: 200, contentType: 'text/javascript', body: url.hostname === 'cdn.socket.io' ? 'window.io=()=>({on(){},emit(){},disconnect(){}})' : '' });
    if (!url.pathname.startsWith('/api/')) return req.continue();
    const route = url.pathname.slice(4);
    if (route === '/auth/me') return respond(user);
    if (route === '/settings') return respond({ lang, darkMode: dark });
    if (route === '/complaints') return respond([{ _id: 'c1', status: 'معلق' }, { _id: 'c2', status: 'معلق' }]);
    if (route === '/transactions') return respond([{ _id: 't1', type: 'مبيعات', ref: '1', date: '2026-12-06' }]);
    return respond([]);
  });
  await page.goto('http://localhost:8080/#dashboard', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#sidebar .nav-parent[data-page="complaints"]', { timeout: 20000 });
  await pause(800);
  if (dark) await page.evaluate(() => { if (!document.body.classList.contains('dark-mode')) document.body.classList.add('dark-mode'); });
  const tag = `${lang}${dark ? '-dark' : ''}`;
  const sub = '#nav-sub-complaints', parent = '#sidebar .nav-parent[data-page="complaints"]';

  // Closed group: folded to zero height, out of the tab order, caret along the reading direction.
  const closed = await page.$eval(sub, n => ({ h: n.getBoundingClientRect().height, inert: n.hasAttribute('inert'), hidden: n.hidden }));
  ok(closed.h < 1 && closed.inert && !closed.hidden, `${tag}: a closed group is folded and inert (${closed.h}px)`);
  ok(await page.$eval(parent + ' .nav-badge', b => getComputedStyle(b).opacity === '1'), `${tag}: closed group shows its total`);

  // Open: it grows over time (animation, not a jump), caret turns down, total steps aside.
  await page.click(parent);
  const mid = await page.evaluate(s => new Promise(r => requestAnimationFrame(() => setTimeout(() => r(document.querySelector(s).getBoundingClientRect().height), 60))), sub);
  await pause(400);
  const full = await page.$eval(sub, n => n.getBoundingClientRect().height);
  ok(full > 60 && mid > 0 && mid < full - 2, `${tag}: opening animates the height (${Math.round(mid)} → ${Math.round(full)})`);
  ok(await page.$eval(sub, n => !n.hasAttribute('inert') && n.getAttribute('aria-hidden') === null), `${tag}: open group is reachable`);
  ok(await page.$eval(parent, n => n.getAttribute('aria-expanded') === 'true'), `${tag}: aria-expanded true`);
  ok(await page.$eval(parent + ' .nav-badge', b => getComputedStyle(b).opacity === '0'), `${tag}: the total steps aside while the pages show their own counts`);
  ok(await page.$eval(sub, n => [...n.querySelectorAll('.nav-sub-badge')].some(b => b.textContent.trim() === '2')), `${tag}: complaints row shows its count`);
  const caret = await page.$eval(parent + ' .nav-caret', c => getComputedStyle(c).transform);
  ok(caret !== 'none', `${tag}: the caret turns when open`);
  // Tree line sits between the parent icon and the pages.
  ok(await page.$eval(sub + ' .nav-sub-inner', n => getComputedStyle(n, '::before').width === '1px'), `${tag}: tree line drawn`);

  // On a page inside: the page row carries the fill + marker, the parent only tints its name.
  await page.click(sub + ' [data-cs-sub="complaints"]');
  await pause(500);
  const state = await page.evaluate((s, p) => {
    const row = document.querySelector(s + ' [data-cs-sub="complaints"]'), par = document.querySelector(p);
    return { childActive: row.classList.contains('active'), childBg: getComputedStyle(row).backgroundColor, marker: getComputedStyle(row, '::after').content,
      parentActive: par.classList.contains('active'), parentOpen: par.classList.contains('is-open'), parentBg: getComputedStyle(par).backgroundColor };
  }, sub, parent);
  ok(state.childActive && state.childBg !== 'rgba(0, 0, 0, 0)' && state.marker !== 'none', `${tag}: the page row is filled and marked`);
  ok(state.parentActive && state.parentOpen && state.parentBg === 'rgba(0, 0, 0, 0)', `${tag}: the parent is not filled a second time`);
  await page.screenshot({ path: path.join(out, `open-${tag}.png`), clip: await page.$eval('#sidebar', n => { const r = n.getBoundingClientRect(); return { x: r.x, y: 0, width: r.width, height: 1000 }; }), captureBeyondViewport: false });

  // A count sits at the row's end, never against its label; dark mode keeps the pages readable.
  const ends = await page.$eval(sub + ' [data-cs-sub="complaints"]', row => { const b = row.querySelector('.nav-sub-badge').getBoundingClientRect(), r = row.getBoundingClientRect(); return document.documentElement.dir === 'rtl' ? b.left - r.left : r.right - b.right; });
  ok(ends < 14, `${tag}: the count sits at the row's end (${Math.round(ends)}px)`);
  const lum = c => { const [r, g, b] = c.match(/\d+/g).map(Number); return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255; };
  const colours = await page.$$eval(sub + ' .nav-sub-item', rows => rows.map(r => getComputedStyle(r).color));
  ok(colours.every(c => dark ? lum(c) > 0.6 : lum(c) < 0.4), `${tag}: every page in the group is readable (${colours})`);
  // Badge «+1» keeps its sign in front in Arabic.
  await page.evaluate(() => { _transactionSummariesComplete = false; _transactionActiveCount = 1; localStorage.setItem('mov_seen_count', '0'); buildSidebar(); });
  ok(await page.$eval('#sidebar [data-page="movements"] .nav-badge', b => getComputedStyle(b).direction === 'ltr' && b.textContent.trim() === '+1'), `${tag}: «+1» reads +1`);

  // Keyboard: ↓ walks rows, the closing key folds a group, the opening key opens it.
  await page.focus(parent);
  await page.keyboard.press('ArrowDown');
  ok(await page.evaluate(s => document.activeElement === document.querySelector(s + ' .nav-sub-item'), sub), `${tag}: ↓ enters the open group`);
  await page.focus(parent);
  await page.keyboard.press(lang === 'ar' ? 'ArrowRight' : 'ArrowLeft');
  await pause(350);
  ok(await page.$eval(parent, n => n.getAttribute('aria-expanded') === 'false'), `${tag}: ${lang === 'ar' ? '→' : '←'} folds the group`);
  ok(await page.$eval(parent, n => getComputedStyle(n).backgroundColor !== 'rgba(0, 0, 0, 0)'), `${tag}: folded with the page inside → the parent takes the fill`);
  await page.keyboard.press(lang === 'ar' ? 'ArrowLeft' : 'ArrowRight');
  await pause(350);
  ok(await page.$eval(parent, n => n.getAttribute('aria-expanded') === 'true'), `${tag}: ${lang === 'ar' ? '←' : '→'} opens it`);

  // Section names on tall screens; on a laptop height only hairlines, and everything fits.
  ok(await page.$$eval('#sidebar .shell-nav-label', ls => ls.filter(l => getComputedStyle(l).display !== 'none').length === 5), `${tag}: five section names at 1000px`);
  ok((await page.$$eval('#sidebar .shell-nav-label', ls => ls.map(l => l.textContent))).includes(lang === 'ar' ? 'العملاء' : 'CUSTOMERS'), `${tag}: the customers section is not named like its first row`);
  await page.setViewport({ width: 1440, height: 768 });
  await page.evaluate(p => { const el = document.querySelector(p); if (el.getAttribute('aria-expanded') === 'true') el.click(); }, parent);
  await pause(400);
  ok(await page.$$eval('#sidebar .shell-nav-label', ls => ls.every(l => getComputedStyle(l).display === 'none')), `${tag}: no section names at 768px`);
  const fit = await page.$eval('.shell-nav-scroll', el => [el.scrollHeight, el.clientHeight]);
  ok(fit[0] <= fit[1] + 1, `${tag}: the whole menu fits 1440×768 (${fit})`);
  await page.setViewport({ width: 1440, height: 1000 });

  // Collapsed rail: a name label on hover, a group's pages in a panel, Escape returns focus.
  await page.click('.shell-brand .shell-fold'); await pause(350);
  await page.hover('#sidebar [data-page="dashboard"]'); await pause(200);
  ok(await page.$eval('.shell-flyout.is-label', f => f.textContent.trim().length > 2), `${tag}: hovering an icon shows its name`);
  ok(await page.$eval('#sidebar [data-page="dashboard"]', n => !n.hasAttribute('title')), `${tag}: no second (browser) tooltip`);
  await page.hover(parent); await pause(200);
  const fly = await page.$eval('.shell-flyout.is-group', f => ({ items: f.querySelectorAll('.shell-flyout-item').length, title: f.querySelector('.shell-flyout-title').textContent, r: (({ left, right }) => ({ left, right }))(f.getBoundingClientRect()), bar: (({ left, right }) => ({ left, right }))(document.querySelector('#sidebar').getBoundingClientRect()) }));
  ok(fly.items === 3, `${tag}: the group's three pages in the panel`);
  ok(lang === 'ar' ? fly.r.right <= fly.bar.left - 4 : fly.r.left >= fly.bar.right + 4, `${tag}: the panel sits beside the rail, on the content side`);
  ok(await page.$eval('body', b => getComputedStyle(b).getPropertyValue('--sidebar-w').trim() === '76px'), `${tag}: the rail stays collapsed`);
  await page.screenshot({ path: path.join(out, `rail-${tag}.png`), clip: { x: lang === 'ar' ? 1100 : 0, y: 300, width: 340, height: 320 }, captureBeyondViewport: false });
  await page.click(parent); await pause(150);
  ok(await page.evaluate(() => document.activeElement?.classList.contains('shell-flyout-item')), `${tag}: clicking the group focuses its first page`);
  await page.keyboard.press('ArrowDown');
  ok(await page.evaluate(() => document.activeElement === document.querySelectorAll('.shell-flyout-item')[1]), `${tag}: ↓ inside the panel`);
  await page.keyboard.press('Escape'); await pause(200);
  ok(await page.evaluate(p => !document.querySelector('.shell-flyout') && document.activeElement === document.querySelector(p), parent), `${tag}: Escape closes it and returns to the icon`);
  await page.click(parent); await pause(150);
  await page.click('.shell-flyout .shell-flyout-item[data-cs-sub="followups"]'); await pause(400);
  ok(await page.evaluate(() => currentPage === 'followups' && !document.querySelector('.shell-flyout')), `${tag}: a page in the panel opens and the panel closes`);
  await page.click('.shell-expand'); await pause(350);
  ok(await page.$eval('#sidebar [data-page="dashboard"]', n => !!n.title), `${tag}: expanded again: tooltips are back`);

  assert.deepEqual(errors, [], 'no page errors'); passed++;
  await page.close();
}
(async () => {
  const browser = await puppeteer.launch({ headless: 'new', executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined, args: ['--no-sandbox'] });
  try { await run(browser, 'ar', false); await run(browser, 'en', true); console.log(`PASS sidebar groups: ${passed} checks`); }
  finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
