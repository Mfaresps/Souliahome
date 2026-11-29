// Sign-in page redesign (login-redesign.css + login-backdrop.js). Real index.html over a mocked API.
// Needs the frontend dev server (TEST_ORIGIN, default http://127.0.0.1:8080). Screenshots → artifacts/login-redesign.
const path = require('path');
const fs = require('fs');
const assert = require('node:assert/strict');
const puppeteer = require('puppeteer');

const OUT = path.join(__dirname, '../../../artifacts/login-redesign');
fs.mkdirSync(OUT, { recursive: true });
const origin = process.env.TEST_ORIGIN || 'http://127.0.0.1:8080';
const json = (r, s, b) => r.respond({ status: s, contentType: 'application/json', body: JSON.stringify(b) });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function open(browser, { lang = 'ar', width = 1440, height = 900, accounts = null, reduce = false, touch = false } = {}) {
  const page = await browser.newPage();
  const errors = [], logins = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewport({ width, height, isMobile: touch, hasTouch: touch });
  if (reduce) await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.evaluateOnNewDocument((lang, accounts) => {
    localStorage.clear();
    localStorage.setItem('soulia_login_lang', lang);
    if (accounts) localStorage.setItem('soulia_login_accounts', JSON.stringify(accounts));
  }, lang, accounts);
  // The page's state at the very moment it first appears (the open-page flicker check).
  await page.evaluateOnNewDocument(() => {
    new MutationObserver((recs, mo) => {
      const pg = document.getElementById('login-page');
      if (!pg || pg.style.display !== 'flex') return;
      window.__first = { dir: pg.getAttribute('dir'), title: document.querySelector('.lfp-title')?.textContent || '', icons: document.querySelectorAll('#login-backdrop .lbd-ico').length, lang: !!document.querySelector('.lfp-lang') };
      mo.disconnect();
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ['style'] });
  });
  await page.setRequestInterception(true);
  page.on('request', async (r) => {
    const u = new URL(r.url());
    if (u.hostname.includes('dicebear')) return r.respond({ status: 404, body: '' });
    if (!u.pathname.startsWith('/api/')) return r.continue();
    if (u.pathname === '/api/auth/login') { logins.push(JSON.parse(r.postData() || '{}')); return json(r, 401, { message: 'بيانات الدخول غير صحيحة.', code: 'BAD_CREDENTIALS' }); }
    return json(r, 200, {});
  });
  await page.goto(origin + '/', { waitUntil: 'networkidle2', timeout: 60000 });
  await page.waitForFunction(() => document.getElementById('login-page')?.style.display === 'flex', { timeout: 30000 });
  await page.evaluate(() => document.fonts.ready);
  await wait(400);
  return { page, errors, logins };
}

// WCAG contrast of an element's text colour against the card / page background it sits on.
const contrast = (page, sel, bgHex) => page.$eval(sel, (el, bgHex) => {
  const p = (c) => c.match(/[\d.]+/g).slice(0, 3).map(Number);
  const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const fg = p(getComputedStyle(el).color);
  const bg = [parseInt(bgHex.slice(1, 3), 16), parseInt(bgHex.slice(3, 5), 16), parseInt(bgHex.slice(5, 7), 16)];
  const a = lum(fg), b = lum(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}, bgHex);

(async () => {
  const browser = await puppeteer.launch({ headless: true });
  let n = 0;
  const ok = (c, m) => { assert.ok(c, m); n++; };
  try {
    // Desktop Arabic: layout, logo out of the card, contrast, links, form unchanged.
    {
      const { page, errors, logins } = await open(browser);
      await page.screenshot({ path: path.join(OUT, 'desktop-ar.png') });
      ok(await page.$eval('#login-form .lfp-logo-wrap', (el) => getComputedStyle(el).display === 'none'), 'logo removed from the card');
      const first = await page.evaluate(() => window.__first);
      ok(first && first.dir === 'rtl' && /مرحبًا/.test(first.title) && first.icons === 7 && first.lang, 'no flicker: Arabic, right to left, icons and language switch already there at the first frame ' + JSON.stringify(first));
      ok(await page.$eval('#login-backdrop', (el) => { const b = getComputedStyle(el, '::before'); return /radial-gradient/.test(b.backgroundImage) && b.backgroundSize === '22px 22px'; }), 'dot-grid paper behind everything');
      ok(await page.$$eval('#login-backdrop .lbd-ico', (els) => els.length === 7 && els.every((e) => e.getBoundingClientRect().width > 40)), 'seven 3D icons in the background');
      ok(await page.$eval('#login-backdrop .lbd-ico-logo img', (el) => el.naturalWidth > 0), 'the Soulia mark is one of the 3D icons');
      ok(!(await page.evaluate(() => /bosta/i.test(document.getElementById('login-backdrop').innerHTML))), 'no Bosta mark in the background');
      ok(await page.$eval('#login-form', (el) => /blur\(28px\)/.test(getComputedStyle(el).backdropFilter) && (() => { const m = getComputedStyle(el).backgroundColor.match(/rgba\(255, 255, 255, ([\d.]+)\)/); return m && +m[1] >= .85; })() && /\d+px/.test(getComputedStyle(el).boxShadow) && /rgba\(170, 240, 200/.test(getComputedStyle(el).boxShadow)), 'card is bright frosted glass with a glow (night mood)');
      const card2 = await page.$eval('#login-form', (el) => el.getBoundingClientRect());
      const clash = await page.$$eval('#login-backdrop .lbd-ico, #login-backdrop .lbd-chip', (els, c) => els.filter((e) => getComputedStyle(e).display !== 'none').map((e) => { const r = e.getBoundingClientRect(); return { cls: e.className, hit: r.right > c.left && r.left < c.right && r.bottom > c.top && r.top < c.bottom }; }).filter((x) => x.hit), card2);
      ok(clash.length === 0, 'no icon or counter behind the card at 1440: ' + JSON.stringify(clash));
      await wait(1800);
      const nums = await page.evaluate(() => ({ o: document.querySelector('[data-n="orders"]').textContent, s: document.querySelector('[data-n="stock"]').textContent, c: document.querySelector('[data-n="code"]').textContent, st: document.querySelector('[data-n="step"]').textContent, label: document.querySelector('[data-t="orders"]').textContent }));
      ok(/^\d{3}$/.test(nums.o) && +nums.o >= 140 && /^\d{1,2},\d{3}$/.test(nums.s) && /^SL-\d{4} \d{4}$/.test(nums.c) && nums.st && nums.label === 'طلبات اليوم', 'counters filled (random): ' + JSON.stringify(nums));
      ok(await page.$eval('#login-backdrop', (el) => el.getAttribute('aria-hidden') === 'true'), 'background hidden from screen readers');
      ok(await page.$eval('#login-page', (el) => /rgb\(19, 40, 28\)|#13281c/.test(getComputedStyle(el).backgroundImage)), 'the page is in the night palette');
      await page.waitForFunction(() => document.querySelector('.lfp-quote').getAttribute('lang') === 'ar', { timeout: 9000 });
      await wait(700);
      const ar = await page.$eval('.lfp-quote', (el) => ({ dir: el.dir, lines: [...el.querySelectorAll('.lq-line')].map((l) => l.textContent.replace(/\s+/g, ' ').trim()), font: getComputedStyle(el).fontFamily, label: el.getAttribute('aria-label') }));
      ok(ar.dir === 'rtl' && ar.lines.join('|') === 'التفاصيل الصغيرة|تصنع الفرق كله' && /Cairo/.test(ar.font) && ar.label === 'Little details change everything', 'quote flips to Arabic (Arabic face, steady label) ' + JSON.stringify(ar));
      await page.screenshot({ path: path.join(OUT, 'desktop-ar-quote-ar.png') });
      await page.waitForFunction(() => document.querySelector('.lfp-quote').getAttribute('lang') === 'en', { timeout: 9000 });
      await wait(700);
      ok(await page.$$eval('.lfp-quote .lq-line', (ls) => ls.map((l) => l.textContent.replace(/\s+/g, ' ').trim()).join('|') === 'Little details|change everything'), 'and back to English');
      ok(await page.$eval('#login-backdrop', (el) => getComputedStyle(el).pointerEvents === 'none'), 'background never takes clicks');
      ok(await page.$eval('.lfp-quote', (el) => el.textContent.trim() === 'Little details change everything'), 'quote shown');
      const sw0 = await page.$eval('#login-page .lfp-lang', (e) => { const r = e.getBoundingClientRect(); return [Math.round(r.right), Math.round(r.top), [...e.querySelectorAll('button')].map((b) => Math.round(b.getBoundingClientRect().left)).join(',')]; });
      await page.click('#login-page .lfp-lang button[data-lang="en"]'); await wait(500);
      const sw1 = await page.$eval('#login-page .lfp-lang', (e) => { const r = e.getBoundingClientRect(); return [Math.round(r.right), Math.round(r.top), [...e.querySelectorAll('button')].map((b) => Math.round(b.getBoundingClientRect().left)).join(',')]; });
      ok(sw0[0] === sw1[0] && sw0[1] === sw1[1] && sw0[2].split(',').every((x, i) => Math.abs(x - sw1[2].split(',')[i]) <= 2) && sw0[0] > 1400, 'language switch keeps its corner and button order in both languages ' + JSON.stringify([sw0, sw1]));
      ok(await page.$eval('.lfp-title', (h) => h.textContent === 'Welcome back\nto SOULIA' && !h.querySelector('span')), 'plain two-line title (owner reverted the tags)');
      await page.click('#login-page .lfp-lang button[data-lang="ar"]'); await wait(500);
      ok(await page.$eval('.lfp-quote', (el) => { const cs = getComputedStyle(el); return +cs.fontWeight >= 800 && parseFloat(cs.fontSize) >= 24; }), 'quote is bold display text (large-text contrast rule applies)');
      ok(await page.$$eval('.lfp-quote .lq-line > span', (els) => els.length === 4 && els.every((e) => getComputedStyle(e).textShadow === 'none')), 'flat text: no 3D edge');
      ok(await page.$eval('.lfp-quote', (el) => getComputedStyle(el).transform === 'none'), 'flat text: no tilt');
      ok(await page.evaluate(() => { const q = document.querySelector('.lfp-quote').getBoundingClientRect(); return q.left < 80 && innerHeight - q.bottom < 80; }), 'quote in the bottom-left corner');
      ok(await page.$$eval('.lfp-quote .lq-line', (ls) => ls.length === 2 && ls.map((l) => l.textContent.replace(/\s+/g, ' ').trim()).join('|') === 'Little details|change everything'), 'two lines: Little details / change everything');
      const qr = await page.$eval('.lfp-quote', (el) => el.getBoundingClientRect().toJSON());
      const qHits = await page.$$eval('#login-backdrop .lbd-ico, #login-backdrop .lbd-chip, #login-form', (els, q) => els.filter((e) => getComputedStyle(e).display !== 'none').map((e) => { const r = e.getBoundingClientRect(); return { cls: e.className || e.id, hit: r.right > q.left && r.left < q.right && r.bottom > q.top && r.top < q.bottom }; }).filter((x) => x.hit), qr);
      ok(qHits.length === 0, 'nothing overlaps the quote: ' + JSON.stringify(qHits));
      const so = await page.$eval('.lfp-social', (el) => { const r = el.getBoundingClientRect(); return { right: innerWidth - r.right, bottom: innerHeight - r.bottom, w: r.width }; });
      ok(so.right < 80 && so.bottom < 80 && so.w > 150 && so.w < 220, 'social links in the bottom-right corner: ' + JSON.stringify(so));
      const sr = await page.$eval('.lfp-social', (el) => el.getBoundingClientRect().toJSON());
      const sHits = await page.$$eval('#login-backdrop .lbd-ico, #login-backdrop .lbd-chip, #login-form', (els, q) => els.filter((e) => getComputedStyle(e).display !== 'none').map((e) => { const r = e.getBoundingClientRect(); return { cls: e.className || e.id, hit: r.right > q.left && r.left < q.right && r.bottom > q.top && r.top < q.bottom }; }).filter((x) => x.hit), sr);
      ok(sHits.length === 0, 'nothing overlaps the social links: ' + JSON.stringify(sHits));
      const links = await page.$$eval('.lfp-social a', (as) => as.map((a) => [a.target, a.rel, a.querySelector('.lfp-sr')?.textContent]));
      ok(links.length === 5 && links.every(([t, r, l]) => t === '_blank' && /noopener/.test(r) && l), 'five social links, new tab, rel=noopener, named');
      const hrefs = await page.$$eval('.lfp-social a', (as) => as.map((a) => a.href));
      ok(JSON.stringify(hrefs) === JSON.stringify(['https://www.instagram.com/souliahome', 'https://www.facebook.com/souliahome', 'https://www.tiktok.com/@souliahome', 'https://wa.me/201515164279', 'https://soulia.store/']), 'the official links: ' + hrefs.join(' '));
      for (const [sel, bg, min] of [['.lfp-title', '#ffffff', 7], ['.lfp-sub', '#ffffff', 4.5], ['label[for="login-user"]', '#ffffff', 4.5], ['.lfp-forgot span', '#ffffff', 4.5], ['.lfp-quote .lq-line', '#0b1711', 4.5], ['.lfp-quote .lq-line:last-child', '#0b1711', 4.5], ['.lfp-social a', '#0b1711', 4.5], ['.login-mark', '#0b1711', 3], ['#login-backdrop .lbd-num', '#12221a', 4.5]]) {
        const c = await contrast(page, sel, bg);
        ok(c >= min, `contrast ${sel} ${c.toFixed(2)} ≥ ${min}`);
      }
      const card = await page.$eval('#login-form', (el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: innerWidth - r.right, w: r.width }; });
      ok(Math.abs(card.l - card.r) < 12 && card.w <= 420, 'card centred, ≤ 420px: ' + JSON.stringify(card));
      ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll');
      // Form still behaves exactly as before.
      await page.click('.lfp-btn-login'); await wait(200);
      ok(logins.length === 0 && await page.$eval('#login-error', (el) => el.style.display === 'block'), 'empty submit: error, nothing sent');
      ok(await page.$eval('#login-error', (el) => getComputedStyle(el).animationName === 'lr-err-in'), 'the error line eases open');
      await page.screenshot({ path: path.join(OUT, 'desktop-ar-error.png') });
      await page.type('#login-user', 'fares'); await page.type('#login-pass', 'x1');
      await page.click('.lfp-btn-login'); await wait(500);
      ok(logins.length === 1 && logins[0].username === 'fares' && logins[0].password === 'x1', 'same sign-in request as before');
      await page.click('#login-pass-toggle'); await wait(80);
      ok(await page.$eval('#login-pass', (el) => el.type === 'text'), 'show/hide password still works');
      await page.focus('#login-user');
      await page.screenshot({ path: path.join(OUT, 'desktop-ar-focus.png') });
      // Parallax: follows the cursor, then the loop stops.
      await page.mouse.move(1400, 880, { steps: 8 }); await wait(900);
      const mx = await page.$eval('#login-page', (el) => +el.style.getPropertyValue('--mx'));
      ok(mx > 0.5, 'shapes follow the cursor (--mx ' + mx + ')');
      await wait(2200);
      const settle = await page.$eval('#login-page', (el) => new Promise((res) => {
        let writes = 0;
        const mo = new MutationObserver(() => { writes++; });
        mo.observe(el, { attributes: true, attributeFilter: ['style'] });
        setTimeout(() => { mo.disconnect(); res(writes); }, 800);
      }));
      ok(settle === 0, 'loop stops once the shapes catch up (' + settle + ' writes while still)');
      ok(errors.length === 0, 'no page errors: ' + errors.join(' | '));
      await page.close();
    }
    // Frame cost while the cursor moves.
    {
      const { page } = await open(browser);
      const client = await page.target().createCDPSession();
      await client.send('Performance.enable');
      const t0 = Date.now();
      const deltas = await page.evaluate(() => new Promise((res) => { const d = []; let last = performance.now(); const tick = (t) => { d.push(t - last); last = t; if (d.length < 120) requestAnimationFrame(tick); else res(d); }; requestAnimationFrame(tick); }));
      // (moved in parallel below)
      void t0; void deltas;
      const moves = (async () => { for (let i = 0; i < 60; i++) { await page.mouse.move(200 + i * 18, 150 + i * 9); await wait(16); } })();
      const d2 = await page.evaluate(() => new Promise((res) => { const d = []; let last = performance.now(); const tick = (t) => { d.push(t - last); last = t; if (d.length < 90) requestAnimationFrame(tick); else res(d); }; requestAnimationFrame(tick); }));
      await moves;
      const sorted = d2.slice(1).sort((a, b) => a - b);
      const p95 = sorted[Math.floor(sorted.length * 0.95)];
      ok(p95 < 25, 'frame time p95 while moving: ' + p95.toFixed(1) + 'ms');
      await page.close();
    }
    // English desktop + saved accounts.
    {
      const { page, errors } = await open(browser, { lang: 'en', accounts: [{ username: 'fares', id: '1', name: 'Muhammad Fares', avatar: '/soulia-startup-flat.svg', at: 1 }] });
      await page.screenshot({ path: path.join(OUT, 'desktop-en-saved.png') });
      ok(await page.$eval('#login-page', (el) => el.dir === 'ltr'), 'English: left to right');
      ok(await page.$eval('[data-t="orders"]', (el) => el.textContent === 'Orders today') && await page.$eval('[data-t="tracking"]', (el) => el.textContent === 'Shipment tracking'), 'counters in English');
      await page.click('.lac-continue'); await wait(250);
      await page.screenshot({ path: path.join(OUT, 'desktop-en-pick.png') });
      ok(errors.length === 0, 'no page errors (en)');
      await page.close();
    }
    // Tablet + phone; touch and reduced motion → still background.
    for (const [w, h, name] of [[820, 1180, 'tablet-ar'], [390, 844, 'phone-ar']]) {
      const { page, errors } = await open(browser, { width: w, height: h, touch: w < 800 });
      await page.screenshot({ path: path.join(OUT, name + '.png') });
      ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + ': no sideways scroll');
      ok(await page.$eval('#login-form', (el) => el.getBoundingClientRect().right <= innerWidth && el.getBoundingClientRect().left >= 0), name + ': card inside the screen');
      if (w < 800) ok(await page.$eval('#login-backdrop .lbd-a', (el) => getComputedStyle(el).animationName === 'none'), name + ': drift off on phones');
      ok(await page.$eval('.lfp-social', (el) => getComputedStyle(el).display === 'none'), name + ': social links not shown');
      ok(await page.$eval('.lfp-quote', (el) => getComputedStyle(el).display === 'none'), name + ': slogan not shown');
      const ph = await page.$eval('#login-pass', (el) => parseFloat(getComputedStyle(el).fontSize));
      ok(ph >= 16, name + ': inputs 16px (no iOS zoom)');
      ok(errors.length === 0, name + ': no page errors');
      await page.close();
    }
    {
      const { page } = await open(browser, { reduce: true });
      ok(await page.$eval('#login-backdrop .lbd-a', (el) => getComputedStyle(el).animationName === 'none'), 'reduce motion: drift off');
      ok(await page.$eval('#login-backdrop .lbd-ico-box .lbd-tile', (el) => getComputedStyle(el).animationName === 'none'), 'reduce motion: icons still');
      await wait(5800);
      ok(await page.$eval('.lfp-quote', (el) => el.getAttribute('lang') === 'en'), 'reduce motion: the quote does not flip');
      await page.mouse.move(1400, 880, { steps: 6 }); await wait(400);
      ok(await page.$eval('#login-page', (el) => !el.style.getPropertyValue('--mx') || +el.style.getPropertyValue('--mx') === 0), 'reduce motion: no parallax');
      await page.close();
    }
    console.log(`login-redesign: ${n} checks passed`);
  } finally { await browser.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
