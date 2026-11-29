// Saved accounts on the sign-in page (frontend/public/login-accounts.js). Real index.html over a mocked API.
// Needs the frontend dev server (TEST_ORIGIN, default http://127.0.0.1:8080).
// Security focus: choosing an account never signs in by itself — the password is always asked, and the
// server's second step / source lock / trusted-device token run exactly as with the ordinary form.
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');

const origin = process.env.TEST_ORIGIN || 'http://127.0.0.1:8080';
const json = (r, status, body) => r.respond({ status, contentType: 'application/json', body: JSON.stringify(body) });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const DT_FARES = 'a'.repeat(64);
const PASS = 'Right#Pass1';

const ACCOUNTS = [
  { username: 'fares', id: '1', name: 'Muhammad Fares', avatar: '/soulia-startup-flat.svg', at: 2 },
  { username: 'nour', id: '7', name: 'نور <img src=x onerror="window.__xss=1">', avatar: 'javascript:alert(1)', at: 1 },
];

async function open(browser, { accounts = ACCOUNTS, remUser = '', lang = 'ar', width = 1280 } = {}) {
  const page = await browser.newPage();
  const errors = [], logins = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewport({ width, height: 860 });
  await page.evaluateOnNewDocument((accounts, remUser, lang, dt) => {
    if (sessionStorage.getItem('__seeded')) return;
    sessionStorage.setItem('__seeded', '1');
    localStorage.clear();
    if (accounts) localStorage.setItem('soulia_login_accounts', JSON.stringify(accounts));
    if (remUser) localStorage.setItem('rem_user', remUser);
    localStorage.setItem('soulia_login_lang', lang);
    localStorage.setItem('soulia_dt:fares', dt);
    localStorage.setItem('soulia-push-prompt:7', 'dismissed');
  }, accounts, remUser, lang, DT_FARES);
  // The view at the very moment the sign-in page first appears (the refresh-flicker check).
  await page.evaluateOnNewDocument(() => {
    new MutationObserver((recs, mo) => {
      const pg = document.getElementById('login-page');
      if (!pg || pg.style.display !== 'flex') return;
      const f = document.getElementById('login-form');
      const u = document.getElementById('login-user');
      window.__firstView = { lac: f.getAttribute('data-lac') || '', userShown: !!u && getComputedStyle(u.closest('.lfp-field')).display !== 'none' };
      window.__firstImg = document.querySelector('#lac-root .lac-av img');
      // Every redraw of the saved-accounts card AFTER the page appeared (each one replaced the photo — it flashed).
      window.__redraws = 0;
      const root = document.getElementById('lac-root');
      if (root) new MutationObserver(() => { window.__redraws++; }).observe(root, { childList: true });
      mo.disconnect();
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ['style'] });
  });
  await page.setRequestInterception(true);
  page.on('request', (r) => {
    const url = new URL(r.url());
    if (url.hostname.includes('dicebear')) return r.respond({ status: 404, body: '' });
    const path = url.pathname;
    if (!path.startsWith('/api/')) return r.continue();
    const body = (() => { try { return JSON.parse(r.postData() || '{}'); } catch { return {}; } })();
    if (path === '/api/auth/login') {
      logins.push(body);
      if (body.password !== PASS) return json(r, 401, { message: 'بيانات الدخول غير صحيحة.', code: 'BAD_CREDENTIALS' });
      if (body.username === 'locked') return json(r, 423, { message: 'تم إيقاف محاولات تسجيل الدخول من هذا الجهاز مؤقتًا. حاول مرة أخرى بعد 15 دقيقة.', code: 'LOGIN_LOCKED', canUnlock: true });
      // An admin always gets a challenge, never a token.
      if (body.username === 'fares') return json(r, 201, { requireVerification: true, challenge: 'ch-1', methods: { totp: true, email: null, approval: false, backup: true } });
      return json(r, 201, { accessToken: 'tok-nour', user: { id: '7', username: 'nour', name: 'Nour Adel', role: 'staff', avatar: '/soulia-startup-flat.svg', perms: ['dashboard'], isActive: true, emailVerified: true, email: 'n@x.co' } });
    }
    if (path === '/api/auth/me') return json(r, 200, { id: '7', username: 'nour', name: 'Nour Adel', role: 'staff', perms: ['dashboard'], emailVerified: true, email: 'n@x.co' });
    if (path === '/api/auth/security/account-email') return json(r, 200, { email: 'n@x.co', verifiedAt: '2026-11-01', required: false, admin: false, mailConfigured: true });
    const fallback = path === '/api/transactions/startup-overview' ? { rows: [], activeCount: 0 } : /\/(mentionable|tags|products|followups|users)$/.test(path) ? [] : {};
    return json(r, 200, fallback);
  });
  await page.goto(origin + '/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => document.getElementById('login-page')?.style.display === 'flex' && window.SouliaLoginAccounts, { timeout: 30000 });
  await wait(250);
  return { page, errors, logins };
}
const view = (page) => page.$eval('#login-form', (f) => f.getAttribute('data-lac') || '');
const visible = (page, sel) => page.evaluate((s) => { const el = document.querySelector(s); if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; }, sel);
const saved = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('soulia_login_accounts') || '[]').map((a) => a.username));

(async () => {
  const browser = await puppeteer.launch({ headless: true });
  let n = 0;
  const ok = (cond, msg) => { assert.ok(cond, msg); n++; };
  try {
    // 1. No saved account → the ordinary form, nothing extra.
    {
      const { page, errors } = await open(browser, { accounts: null });
      ok(await view(page) === '', 'no saved account: ordinary form');
      ok(await page.evaluate(() => window.__firstView && window.__firstView.lac === '' && window.__firstView.userShown), 'no saved account: the ordinary form from the first frame');
      ok(await visible(page, '#login-user') && await visible(page, '#login-pass'), 'username + password visible');
      ok(await page.$eval('#lac-foot', (el) => el.textContent.trim() === ''), 'no «saved accounts» link');
      ok(errors.length === 0, 'no page errors: ' + errors.join(' | '));
      await page.close();
    }
    // 2. A username remembered before this feature (rem_user only) is offered as one account.
    {
      const { page } = await open(browser, { accounts: null, remUser: 'legacy.user' });
      ok(await view(page) === 'list', 'legacy rem_user → saved-account view');
      ok(await page.$eval('.lac-hero .lac-name', (el) => el.textContent === 'legacy.user'), 'name falls back to the username');
      ok(await page.$eval('.lac-hero .lac-av-ini', (el) => el.textContent === 'L'), 'initials when there is no photo');
      await page.close();
    }
    // 3. Two saved accounts — list, pick, password always asked, server rules unchanged.
    {
      const { page, errors, logins } = await open(browser);
      ok(await view(page) === 'list', 'two accounts → list view');
      const first = await page.evaluate(() => window.__firstView);
      ok(first && first.lac === 'list' && !first.userShown, 'no flicker: the saved accounts are already there when the page first shows ' + JSON.stringify(first));
      await wait(1200);
      ok(await page.evaluate(() => window.__redraws === 0), 'the card is not redrawn after the page appears (' + await page.evaluate(() => window.__redraws) + ' redraws)');
      ok(await page.evaluate(() => !!window.__firstImg && window.__firstImg === document.querySelector('#lac-root .lac-list li:nth-child(1) .lac-av img')), 'the photo is the same element from the first frame (never reloaded)');
      ok(await page.$$eval('.lac-list .lac-acc', (els) => els.length) === 2, 'one row per account');
      ok(await page.$eval('.lac-title', (el) => el.textContent === 'اختر حسابًا للمتابعة'), 'list heading (MSA)');
      ok(!(await visible(page, '#login-pass')) && !(await visible(page, '.lfp-btn-login')), 'no password field or sign-in button in the list');
      ok(await page.evaluate(() => window.__xss === undefined) && await page.$eval('.lac-list li:nth-child(2) .lac-name', (el) => el.textContent.startsWith('نور <img')), 'a stored name is text, never markup');
      ok(await page.$eval('.lac-list li:nth-child(2) .lac-av', (el) => !el.querySelector('img[src^="javascript"]')), 'a javascript: photo is dropped');
      ok(await page.$eval('.lac-list li:nth-child(1) .lac-av img', (el) => el.getAttribute('src') === '/soulia-startup-flat.svg'), 'saved photo shown');
      ok(logins.length === 0, 'opening the page sends no sign-in');

      const h0 = await page.$eval('#login-form', (f) => f.getBoundingClientRect().height);
      await page.click('.lac-list li:nth-child(1) .lac-acc');
      const anim = await page.$eval('#login-form', (f) => { const a = f.getAnimations()[0]; return { card: f.getAnimations().length, kids: [...f.children].reduce((n, c) => n + c.getAnimations().length, 0), h: a ? parseFloat(a.effect.getKeyframes()[0].height) : -1 }; });
      ok(anim.card === 1 && anim.kids >= 2, 'the card eases to the new view and its content rises in ' + JSON.stringify(anim));
      ok(Math.abs(anim.h - h0) < 1, 'no jump: the height animation starts from where the card was (' + h0 + ' → ' + anim.h + ')');
      await wait(500);
      ok(await page.$eval('#login-form', (f) => f.getAnimations().length === 0 && f.style.overflow === ''), 'animation finished and cleaned up');
      ok(await view(page) === 'pick', 'choosing an account → password step');
      ok(logins.length === 0, '«متابعة» alone never signs in');
      ok(await page.$eval('#login-user', (el) => el.value === 'fares'), 'username filled from the account');
      ok(!(await visible(page, '#login-user')), 'username field hidden in the picked view');
      ok(await visible(page, '#login-pass') && await page.$eval('#login-pass', (el) => el.value === ''), 'password field visible and empty');
      ok(await page.evaluate(() => document.activeElement?.id === 'login-pass'), 'focus in the password field');
      ok(await page.$eval('.lac-picked .lac-name', (el) => el.textContent === 'Muhammad Fares'), 'picked account named');

      await page.click('.lfp-btn-login'); await wait(200);
      ok(logins.length === 0, 'empty password: nothing sent');
      ok(await page.$eval('#login-error', (el) => el.style.display === 'block' && /كلمة المرور/.test(el.textContent)), 'empty password: asked for it');

      await page.type('#login-pass', 'wrong-one');
      await page.click('.lfp-btn-login'); await wait(500);
      ok(logins.length === 1 && logins[0].username === 'fares' && logins[0].password === 'wrong-one', 'wrong password sent to the server as usual');
      ok(await page.$eval('#login-error', (el) => /بيانات الدخول غير صحيحة/.test(el.textContent)), 'wrong password: the server refusal shown');
      ok(await view(page) === 'pick', 'still on the picked account after a refusal');
      ok(await page.evaluate(() => !localStorage.getItem('token')), 'no token after a wrong password');

      await page.$eval('#login-pass', (el) => { el.value = ''; });
      await page.type('#login-pass', PASS);
      await page.click('.lfp-btn-login');
      await page.waitForSelector('.sv-ov', { timeout: 8000 });
      await wait(450);
      const sv = await page.evaluate(() => { const o = document.querySelector('.sv-ov'); const c = o.querySelector('.sv-card'); return { onLogin: o.classList.contains('on-login'), bg: getComputedStyle(o).backgroundColor, glass: /blur/.test(getComputedStyle(c).backdropFilter), brand: getComputedStyle(o.querySelector('.sv-brand')).display, behind: document.getElementById('login-page').classList.contains('is-behind'), panel: getComputedStyle(document.getElementById('login-form-panel')).opacity, icons: document.querySelectorAll('#login-backdrop .lbd-ico').length }; });
      ok(sv.onLogin && sv.bg === 'rgba(0, 0, 0, 0)' && sv.glass && sv.brand === 'none' && sv.behind && +sv.panel === 0 && sv.icons === 7, 'verification page: glass card over the sign-in background, sign-in card faded away ' + JSON.stringify(sv));
      await page.screenshot({ path: require('path').join(__dirname, '../../../artifacts/login-redesign/verify-ar.png') });
      // The language switch stays put and usable over the verification page (it used to jump into the card and vanish).
      const sw = () => page.$eval('#login-page .lfp-lang', (e) => { const r = e.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), op: getComputedStyle(e).opacity, vis: getComputedStyle(e).visibility, inPanel: !!e.closest('#login-form-panel') }; });
      const swVerify = await sw();
      ok(!swVerify.inPanel && swVerify.vis === 'visible' && +swVerify.op === 1 && swVerify.y < 40, 'language switch visible in its corner over the verification page ' + JSON.stringify(swVerify));
      await page.click('#login-page .lfp-lang button[data-lang="en"]'); await wait(450);
      ok(await page.$eval('.sv-ov', (o) => o.lang === 'en' && /2-Step|Verification/i.test(o.textContent)), 'switching language from there redraws the verification page in English');
      ok(JSON.stringify(await sw()) === JSON.stringify(swVerify), 'the switch did not move');
      await page.click('#login-page .lfp-lang button[data-lang="ar"]'); await wait(450);
      await page.click('.sv-alt-link');
      ok(await page.$eval('.sv-card', (c) => [...c.children].reduce((n, x) => n + x.getAnimations().length, 0) > 0), '«طريقة تحقق أخرى»: the new view rises in');
      await wait(500);
      await page.click('.sv-back'); await wait(450);
      ok(!(await page.$('.sv-ov')) && await page.$eval('#login-page', (p) => !p.classList.contains('is-behind')) && +(await page.$eval('#login-form-panel', (e) => getComputedStyle(e).opacity)) === 1, 'back to sign in: the card returns');
      ok(await page.$eval('#login-page .lfp-lang', (e) => Math.round(e.getBoundingClientRect().top) < 40 && getComputedStyle(e).visibility === 'visible'), 'the switch is still in its corner after returning');
      // «نسيت كلمة المرور» page: same treatment.
      await page.click('.lfp-forgot'); await page.waitForSelector('.sv-ov .sv-card', { timeout: 5000 }); await wait(450);
      ok(await page.$eval('.sv-ov', (o) => o.classList.contains('on-login') && /blur/.test(getComputedStyle(o.querySelector('.sv-card')).backdropFilter)), 'reset-password page: same glass over the background');
      await page.screenshot({ path: require('path').join(__dirname, '../../../artifacts/login-redesign/reset-ar.png') });
      await page.click('.sv-ov .sv-back, .sv-ov [data-act="back"], .sv-ov .sv-link'); await wait(400);
      await page.click('.lac-list li:nth-child(1) .lac-acc').catch(() => {});
      await wait(400);
      if (await view(page) !== 'pick') { await page.evaluate(() => window.SouliaLoginAccounts.pick('fares')); await wait(400); }
      await page.$eval('#login-pass', (el) => { el.value = ''; });
      await page.type('#login-pass', PASS);
      await page.click('.lfp-btn-login');
      await page.waitForSelector('.sv-ov', { timeout: 8000 });
      ok(logins[1].deviceToken === DT_FARES, 'this device\'s trusted-device token sent for that account');
      ok(await page.evaluate(() => !localStorage.getItem('token')), 'admin: right password gives a challenge, no token');
      ok(await page.$eval('.sv-ov', (el) => el.getAttribute('role') === 'dialog'), 'second-step screen opens');
      ok(errors.length === 0, 'no page errors: ' + errors.join(' | '));
      await page.close();
    }
    // 4. Locked source: the lock and its unlock link appear on the picked account too.
    {
      const { page, logins } = await open(browser, { accounts: [{ username: 'locked', name: 'Locked One', at: 1 }] });
      await page.click('.lac-continue'); await wait(120);
      await page.type('#login-pass', PASS);
      await page.click('.lfp-btn-login'); await wait(500);
      ok(logins.length === 1 && await page.$eval('#login-error', (el) => /15 دقيقة/.test(el.textContent)), 'locked: the pause is stated');
      ok(await page.$('#login-error .lfp-unlock'), 'locked: «فتح القفل برمز التحقق» offered');
      ok(await page.evaluate(() => !localStorage.getItem('token')), 'locked: no token');
      await page.close();
    }
    // 5. A successful sign-in saves / refreshes the account; without «تذكّرني» it is removed.
    {
      const { page, errors } = await open(browser);
      await page.click('.lac-list li:nth-child(2) .lac-acc'); await wait(120);
      ok(await page.$eval('#login-remember', (el) => el.checked), '«تذكّرني» ticked for a saved account');
      await page.type('#login-pass', PASS);
      await page.click('.lfp-btn-login');
      await page.waitForFunction(() => document.getElementById('app')?.style.display === 'block', { timeout: 20000 });
      const list = await page.evaluate(() => JSON.parse(localStorage.getItem('soulia_login_accounts')));
      ok(list[0].username === 'nour' && list[0].name === 'Nour Adel' && list[0].avatar === '/soulia-startup-flat.svg', 'signed-in account moves first with the server\'s name + photo');
      ok(list.every((a) => !('password' in a) && !('token' in a)) && !JSON.stringify(list).includes(PASS), 'no password or token stored');
      await page.evaluate(() => doLogout()); await wait(400);
      ok(await view(page) === 'list' && await page.$eval('.lac-list li:nth-child(1) .lac-name', (el) => el.textContent === 'Nour Adel'), 'sign-out returns to the saved accounts');
      // Without «تذكّرني»: removed.
      await page.click('.lac-list li:nth-child(1) .lac-acc'); await wait(120);
      await page.click('.lfp-remember'); await wait(60);
      ok(await page.$eval('#login-remember', (el) => !el.checked), '«تذكّرني» unticked');
      await page.type('#login-pass', PASS);
      await page.click('.lfp-btn-login');
      await page.waitForFunction(() => document.getElementById('app')?.style.display === 'block', { timeout: 20000 });
      ok(!(await saved(page)).includes('nour'), 'signed in without «تذكّرني» → removed from the device');
      ok(errors.length === 0, 'no page errors: ' + errors.join(' | '));
      await page.close();
    }
    // 6. «إزالة الحسابات من هذا المتصفح» window.
    {
      const { page, errors } = await open(browser);
      await page.click('.lac-gear'); await wait(150);
      ok(await page.$eval('#lac-dlg', (d) => d.open), 'gear opens the removal window');
      ok(await page.$eval('#lac-dlg-title', (el) => el.textContent === 'إزالة الحسابات من هذا المتصفح'), 'window title');
      ok(await page.$$eval('#lac-dlg .lac-dlg-row', (els) => els.length) === 2, 'every saved account listed');
      ok(await page.$eval('#lac-dlg .lac-dlg-note', (el) => /لا تحذف الحساب/.test(el.textContent)), 'explains what removing means');
      const box = await page.$eval('#lac-dlg', (d) => { const r = d.getBoundingClientRect(); return { l: r.left, r: document.documentElement.clientWidth - r.right, t: r.top, b: innerHeight - r.bottom }; });
      // The page reserves a scrollbar gutter (≤ 10px) that the top layer centres within.
      const pin = await page.evaluate(() => Math.min(160, Math.max(24, innerHeight * 0.16)));
      ok(Math.abs(box.l - box.r) <= 10 && Math.abs(box.t - pin) < 14, 'window centred across, pinned from the top: ' + JSON.stringify(box) + ' pin ' + pin);
      await wait(300);
      const topBefore = await page.$eval('#lac-dlg', (d) => d.getBoundingClientRect().top);
      await page.click('#lac-dlg .lac-dlg-row:nth-child(1) .lac-remove'); await wait(450);
      const topAfter = await page.$eval('#lac-dlg', (d) => d.getBoundingClientRect().top);
      ok(Math.abs(topAfter - topBefore) < 1, 'the window stays in place when a row is removed (' + topBefore + ' → ' + topAfter + ')');
      ok(!(await saved(page)).includes('fares'), 'removed from the saved list');
      ok(await page.evaluate(() => !localStorage.getItem('soulia_dt:fares')), 'its trusted-device token forgotten too');
      ok(await page.$$eval('#lac-dlg .lac-dlg-row', (els) => els.length) === 1, 'window updates in place');
      ok(await page.$$eval('.lac-hero', (els) => els.length) === 1, 'card behind switched to the single-account view');
      await page.keyboard.press('Escape'); await wait(400);
      ok(await page.$eval('#lac-dlg', (d) => !d.open), 'Escape closes the window');
      ok(await page.evaluate(() => document.activeElement?.classList.contains('lac-gear')), 'focus back on the gear');
      await page.click('.lac-gear'); await wait(120);
      await page.click('#lac-dlg .lac-remove'); await wait(800);
      ok(await page.$eval('#lac-dlg', (d) => !d.open) && await view(page) === '', 'last account removed → window closes, ordinary form');
      ok(await visible(page, '#login-user') && await page.$eval('#login-user', (el) => el.value === ''), 'empty username field');
      ok(errors.length === 0, 'no page errors: ' + errors.join(' | '));
      await page.close();
    }
    // 7. «استخدام حساب آخر» and back.
    {
      const { page } = await open(browser);
      await page.click('.lac-other'); await wait(120);
      ok(await view(page) === '' && await page.$eval('#login-user', (el) => el.value === '') && await page.$eval('#login-remember', (el) => !el.checked), 'another account: empty form, «تذكّرني» off');
      const gearAt = async () => page.$eval('#login-form > .lac-gear', (g) => { if (!g.getClientRects().length) return 'hidden'; const r = g.getBoundingClientRect(), f = document.getElementById('login-form').getBoundingClientRect(); return Math.round(r.left - f.left) + ',' + Math.round(r.top - f.top); });
      ok(await page.$eval('#lac-foot .lac-link', (el) => /\(2\)/.test(el.textContent)), 'link back to the 2 saved accounts');
      await page.click('#lac-foot .lac-link');
      const seen = new Set();
      for (let i = 0; i < 8; i++) { seen.add(await gearAt()); await wait(45); }
      ok(seen.size === 1, 'the gear stays put while the list rises in (' + [...seen].join(' / ') + ')');
      ok(await view(page) === 'list', 'back to the list');
      await page.close();
    }
    // 8. English, language switch, phone.
    {
      const { page, errors } = await open(browser, { lang: 'en', width: 390 });
      ok(await page.$eval('.lac-title', (el) => el.textContent === 'Choose an account') && await page.$eval('#login-page', (el) => el.dir === 'ltr'), 'English list');
      ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'phone: no sideways scroll');
      await page.click('.lfp-lang button[data-lang="ar"]'); await wait(120);
      ok(await page.$eval('.lac-title', (el) => el.textContent === 'اختر حسابًا للمتابعة') && await page.$eval('.lac-other', (el) => el.textContent === 'استخدام حساب آخر'), 'language switch relabels the list');
      await page.click('.lac-gear'); await wait(150);
      const w = await page.$eval('#lac-dlg', (d) => d.getBoundingClientRect().width);
      ok(w <= 390 - 20, 'phone: window inside the screen (' + w + ')');
      ok(errors.length === 0, 'no page errors: ' + errors.join(' | '));
      await page.screenshot({ path: require('path').join(__dirname, '../../../artifacts/login-saved-accounts-390.png') });
      await page.close();
    }
    {
      const { page } = await open(browser, { accounts: [ACCOUNTS[0]] });
      await page.screenshot({ path: require('path').join(__dirname, '../../../artifacts/login-saved-accounts-one.png') });
      await page.click('.lac-gear'); await wait(200);
      await page.screenshot({ path: require('path').join(__dirname, '../../../artifacts/login-saved-accounts-remove.png') });
      await page.keyboard.press('Escape'); await wait(100);
      await page.click('.lac-continue'); await wait(200);
      await page.screenshot({ path: require('path').join(__dirname, '../../../artifacts/login-saved-accounts-pick.png') });
      await page.close();
    }
    console.log(`login-saved-accounts: ${n} checks passed`);
  } finally {
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
