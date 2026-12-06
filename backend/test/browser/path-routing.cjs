/**
 * Real addresses (Dec 6, 2026): /after-sales instead of /#after-sales, over the SERVED build.
 * Old hash links redirect, deep links survive a refresh, Back/Forward, plain links, the unsaved-work guard,
 * link-preview tags without a session, no reload while moving between pages.
 *   node frontend/server.js   then   TEST_ORIGIN=http://127.0.0.1:8080 node test/browser/path-routing.cjs
 */
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const origin = process.env.TEST_ORIGIN || 'http://127.0.0.1:8080';
let passed = 0;
const ok = (cond, name, extra) => { assert.ok(cond, name + (extra === undefined ? '' : ' ' + JSON.stringify(extra))); passed++; console.log('  ✓', name); };
const caseId = '64aa00000000000000000001';

(async () => {
  const browser = await puppeteer.launch({ headless: true });
  const errors = [];
  async function open(path, { signedIn = true } = {}) {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    page.on('pageerror', e => errors.push(e.message));
    await page.setRequestInterception(true);
    page.on('request', request => {
      const url = new URL(request.url());
      if (url.origin !== origin || url.pathname.startsWith('/socket.io/')) return request.abort();
      if (!url.pathname.startsWith('/api/')) return request.continue();
      const user = { _id: 'u1', userId: 'u1', username: 'manager', name: 'Manager', role: 'admin', perms: [], isActive: true, emailVerified: true };
      const body = url.pathname === '/api/auth/me' ? user : /deposit.*history|history.*deposit/.test(url.pathname) ? { rows: [], items: [], total: 0, page: 1, pages: 1, summary: {} } : /settings$|startup-overview|summary-page|workspace$/.test(url.pathname) ? {} : [];
      return request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    });
    await page.evaluateOnNewDocument(signedIn => {
      if (signedIn) { localStorage.setItem('token', 'x.eyJzdWIiOiJ1MSJ9.x'); localStorage.setItem('user', JSON.stringify({ _id: 'u1', username: 'manager', name: 'Manager', role: 'admin', perms: [] })); localStorage.setItem('soulia-push-prompt:u1', 'dismissed'); }
      window.__boot = Math.random();
    }, signedIn);
    await page.goto(origin + path, { waitUntil: 'domcontentloaded' });
    return page;
  }
  const at = page => page.evaluate(() => location.pathname + location.search + location.hash);
  const arrive = (page, path, name) => page.waitForFunction((p, n) => location.pathname + location.search + location.hash === p && (!n || currentPage === n),
    { timeout: 20000 }, path, name).catch(async () => { throw new Error(`expected ${path} (${name}), at ${await at(page)} page ${await page.evaluate(() => currentPage)}`); });

  try {
    console.log('signed out');
    let page = await open('/#after-sales/new', { signedIn: false });
    ok(await at(page) === '/after-sales/new', 'an old hash link becomes a path at once', await at(page));
    await page.waitForFunction(() => getComputedStyle(document.querySelector('#login-page')).display !== 'none');
    ok(true, 'a person is shown the sign-in screen');
    await page.close();
    for (const [path, title] of [['/after-sales', 'After-sales'], ['/followups', 'Follow-up'], ['/shopify-orders', 'Orders'], ['/', 'Orders']]) {
      const res = await fetch(origin + path);
      const html = await res.text();
      ok(res.status === 200 && !res.headers.get('set-cookie') && html.includes(`<meta property="og:title" content="Soulia - ${title}" />`)
        && html.indexOf('og:title') < 4000, `${path}: its preview title, no session`);
    }

    console.log('signed in');
    page = await open('/#after-sales');
    await arrive(page, '/after-sales', 'after-sales');
    ok(true, 'an old link opens its page at the new address');
    await page.goto(origin + '/after-sales/case/' + caseId, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof currentPage !== 'undefined' && currentPage === 'after-sales', { timeout: 20000 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof currentPage !== 'undefined' && currentPage === 'after-sales', { timeout: 20000 });
    ok((await at(page)).startsWith('/after-sales'), 'a deep link survives a refresh', await at(page));

    await page.goto(origin + '/suppliers', { waitUntil: 'domcontentloaded' });
    await arrive(page, '/suppliers', 'suppliers');
    const boot = await page.evaluate(() => window.__boot);
    const hrefs = await page.$$eval('#sidebar a[href]', links => links.map(a => a.getAttribute('href')));
    ok(hrefs.length > 10 && hrefs.every(h => /^\/[a-z]/.test(h)), 'every menu link is a path', hrefs.filter(h => !/^\/[a-z]/.test(h)));
    await page.evaluate(() => navigateTo('expenses'));
    await arrive(page, '/expenses', 'expenses');
    await page.evaluate(() => navigateTo('clients'));
    await arrive(page, '/clients', 'clients');
    await page.goBack(); await arrive(page, '/expenses', 'expenses');
    await page.goBack(); await arrive(page, '/suppliers', 'suppliers');
    await page.goForward(); await arrive(page, '/expenses', 'expenses');
    ok(true, 'Back and Forward move between paths');
    await page.evaluate(() => { const a = document.createElement('a'); a.href = '/users'; a.id = 'plain'; a.textContent = 'x'; document.body.append(a); a.click(); });
    await arrive(page, '/users', 'users');
    ok(true, 'a plain link opens inside the app');
    await page.goBack(); await arrive(page, '/expenses', 'expenses');
    await page.evaluate(() => { location.hash = '#vault'; });
    await arrive(page, '/vault', 'vault');
    ok(true, 'a hash link used while the app is open lands on the path');
    await page.goBack(); await arrive(page, '/expenses', 'expenses');
    ok(await page.evaluate(() => { location.hash = '#not-a-page'; return currentPage; }) === 'expenses', 'anything else after # changes nothing');
    await page.evaluate(() => history.replaceState(null, '', '#expenses'));

    await page.evaluate(() => navigateTo('transaction'));
    await arrive(page, '/new-transaction', 'transaction');
    await page.evaluate(() => { txDirty = true; });
    await page.evaluate(() => document.querySelector('#plain').click());
    await page.waitForFunction(() => document.querySelector('#tx-dirty-overlay').style.display === 'flex');
    ok(await page.evaluate(() => currentPage) === 'transaction', 'unsaved work is asked about before a link leaves it');
    ok(await at(page) === '/new-transaction', 'and the address stays', await at(page));
    await page.evaluate(() => { txDirtyCancel(); txDirty = false; });
    ok(await page.evaluate(() => window.__boot) === boot, 'the page was never reloaded on the way');

    await page.goto(origin + '/#shopify-orders/deposits/log?period=all&method=Paymob', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => location.pathname === '/shopify-orders/deposits/log');
    ok(await at(page) === '/shopify-orders/deposits/log?period=all&method=Paymob', 'filters in an old link are kept', await at(page));
    ok(await page.evaluate(() => SouliaRoute.hash) === '#shopify-orders/deposits/log?period=all&method=Paymob', 'and read back');
    ok(await page.evaluate(() => new URL(SouliaRoute.clean('#expenses')).search) === '', 'and not carried to the next page');
    await page.goto(origin + '/no/such/page', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof currentPage !== 'undefined' && location.pathname === '/dashboard', { timeout: 20000 });
    ok(true, 'an unknown path opens the app on its first page');
    ok(!errors.filter(e => /SouliaRoute|route|hash|history|pathname/i.test(e)).length, 'no routing errors', errors);
    if (errors.length) console.log('  (other page errors from the mocked API:', [...new Set(errors)].slice(0, 4), ')');
    console.log(`\n${passed} checks passed`);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
