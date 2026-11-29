/* Sign-in page background (login-redesign.css): one-colour 3D icons (Soulia green) floating around the glass card,
   and three glass counters — orders today, units in stock, a shipment being tracked.
   ⚠ Decoration only. Every figure here is RANDOM: nothing is read from the server before sign-in (owner's design;
   showing real data on the sign-in page would leak it). The counters are aria-hidden.
   Motion: icons, counters and the 3D quote follow the cursor (CSS vars --mx/--my on #login-page, rAF that stops
   once settled) and float slowly (CSS).
   Off on touch / small screens / «reduce motion» / hidden tab / while the app is open. */
(function () {
  'use strict';
  const page = document.getElementById('login-page');
  const bd = document.getElementById('login-backdrop');
  if (!page || !bd) return;
  const still = window.matchMedia('(max-width: 760px), (hover: none), (pointer: coarse), (prefers-reduced-motion: reduce)');
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  const shown = () => page.style.display !== 'none' && !document.hidden;
  const lang = () => (page.getAttribute('lang') === 'en' ? 'en' : 'ar');
  const rnd = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
  const fmt = (n) => Math.round(n).toLocaleString('en-US');

  // ── 3D icons: green tiles, a light-green line glyph, an extruded edge (box-shadow layers) ──
  const G = {
    box: '<path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/><path d="M7.5 5.5l9 5"/>',
    tag: '<path d="M3.5 12.2V4.5a1 1 0 0 1 1-1h7.7l8.3 8.3a1.4 1.4 0 0 1 0 2l-6.7 6.7a1.4 1.4 0 0 1-2 0z"/><circle cx="8" cy="8" r="1.5"/>',
    barcode: '<path d="M4 5v14M7 5v14M9.5 5v14M13 5v14M15.5 5v14M20 5v14"/>',
    chart: '<path d="M3 20.5h18"/><path d="M6 17V11M11 17V6M16 17v-4M20 17V9"/>',
    bag: '<path d="M5.5 8h13l-1 12.5h-11z"/><path d="M9 8a3 3 0 0 1 6 0"/>',
    receipt: '<path d="M6 3h12v18l-2-1.5L14 21l-2-1.5L10 21l-2-1.5L6 21z"/><path d="M9 8h6M9 12h6M9 16h3"/>',
  };
  const ICONS = ['box', 'tag', 'barcode', 'chart', 'bag', 'receipt', 'logo'];
  const icons = ICONS.map((k) => {
    const glyph = k === 'logo'
      ? '<img src="/soulia-startup-flat.svg" alt="" draggable="false" decoding="async">'
      : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${G[k]}</svg>`;
    return `<div class="lbd-ico lbd-ico-${k}"><div class="lbd-tile${k === 'logo' ? ' is-logo' : ''}">${glyph}</div></div>`;
  }).join('');

  // ── Counters ──
  const TXT = {
    orders: ['طلبات اليوم', 'Orders today'],
    lastHour: ['آخر ساعة', 'last hour'],
    stock: ['قطع في المخزون', 'Units in stock'],
    updated: ['محدّث الآن', 'Updated just now'],
    tracking: ['تتبع شحنة', 'Shipment tracking'],
    steps: [['تم الاستلام', 'في الطريق', 'خرج للتوصيل', 'تم التسليم'], ['Picked up', 'In transit', 'Out for delivery', 'Delivered']],
  };
  const T = (k) => TXT[k][lang() === 'en' ? 1 : 0];
  const ICON_SMALL = {
    orders: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 8h13l-1 12.5h-11z"/><path d="M9 8a3 3 0 0 1 6 0"/></svg>',
    stock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8"/></svg>',
    tracking: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/></svg>',
  };
  bd.insertAdjacentHTML('beforeend', `${icons}
    <div class="lbd-chip lbd-chip-orders"><div class="lbd-chip-h">${ICON_SMALL.orders}<span data-t="orders"></span></div><div class="lbd-num" data-n="orders">0</div><div class="lbd-chip-sub"><span class="lbd-up" data-n="hour">+0</span> <span data-t="lastHour"></span></div></div>
    <div class="lbd-chip lbd-chip-stock"><div class="lbd-chip-h">${ICON_SMALL.stock}<span data-t="stock"></span></div><div class="lbd-num" data-n="stock">0</div><div class="lbd-chip-sub"><span class="lbd-live"></span><span data-t="updated"></span></div></div>
    <div class="lbd-chip lbd-chip-track"><div class="lbd-chip-h">${ICON_SMALL.tracking}<span data-t="tracking"></span></div><div class="lbd-code" data-n="code">SL-0000 0000</div><div class="lbd-steps"><i></i><i></i><i></i><i></i></div><div class="lbd-chip-sub" data-n="step"></div></div>`);

  const $n = (k) => bd.querySelector(`[data-n="${k}"]`);
  function relabel() {
    bd.querySelectorAll('[data-t]').forEach((el) => { el.textContent = T(el.dataset.t); });
    paintStep();
  }

  // A number that rolls to its new value (≈ 0.9 s, ease-out). Instant under «reduce motion».
  const live = { orders: 0, hour: 0, stock: 0 };
  function rollTo(key, to, dur) {
    const el = $n(key);
    const from = live[key];
    live[key] = to;
    if (!el) return;
    const label = (v) => (key === 'hour' ? '+' + fmt(v) : fmt(v));
    if (calm.matches || !shown()) { el.textContent = label(to); return; }
    const t0 = performance.now();
    const step = (t) => {
      const p = Math.min(1, (t - t0) / dur);
      el.textContent = label(from + (to - from) * (1 - Math.pow(1 - p, 3)));
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    if (key !== 'hour') { el.classList.remove('is-tick'); void el.offsetWidth; el.classList.add('is-tick'); }
  }

  // Tracking: a random number moving through the four steps, then a new one.
  let track = { code: '', step: 0 };
  const newCode = () => 'SL-' + rnd(1000, 9999) + ' ' + rnd(1000, 9999);
  function paintStep() {
    const s = $n('step'); if (s) s.textContent = TXT.steps[lang() === 'en' ? 1 : 0][track.step];
    bd.querySelectorAll('.lbd-steps i').forEach((i, ix) => i.classList.toggle('is-on', ix <= track.step));
    const c = $n('code'); if (c) c.textContent = track.code;
  }

  // Start values, then gentle random updates (only while the sign-in page is on screen).
  track = { code: newCode(), step: rnd(0, 2) };
  relabel();
  rollTo('orders', rnd(140, 360), 1400);
  rollTo('hour', rnd(6, 24), 1400);
  rollTo('stock', rnd(8200, 12400), 1600);
  function loop(fn, min, max) {
    setTimeout(() => { if (shown() && !calm.matches) fn(); loop(fn, min, max); }, rnd(min, max));
  }
  loop(() => { const add = rnd(1, 3); rollTo('orders', live.orders + add, 700); rollTo('hour', live.hour + add, 700); }, 3200, 6500);
  loop(() => rollTo('stock', live.stock + (Math.random() < 0.6 ? -rnd(1, 9) : rnd(4, 18)), 800), 3800, 7000);
  loop(() => {
    if (track.step >= 3) track = { code: newCode(), step: 0 };
    else track.step += 1;
    const box = bd.querySelector('.lbd-chip-track');
    if (box) { box.classList.remove('is-tick'); void box.offsetWidth; box.classList.add('is-tick'); }
    paintStep();
  }, 4200, 6800);
  // The page language switch (auth-security.js sets #login-page[lang]).
  new MutationObserver(relabel).observe(page, { attributes: true, attributeFilter: ['lang'] });

  // ── The quote flips between English and Arabic (owner): each line turns like a card, one after the other ──
  const QUOTE = {
    en: [['Little', 'details'], ['change', 'everything']],
    ar: [['التفاصيل', 'الصغيرة'], ['تصنع', 'الفرق', 'كله']],
  };
  const quote = page.querySelector('.lfp-quote');
  let qLang = 'en';
  const lineHtml = (words) => words.map((w) => `<span>${w}</span>`).join(' ');
  function flipQuote() {
    if (!quote || !shown()) return;
    const next = qLang === 'en' ? 'ar' : 'en';
    const lines = quote.querySelectorAll('.lq-line');
    quote.classList.add('is-cycled');               // the load-time rise does not replay
    lines.forEach((line, i) => {
      setTimeout(() => {
        line.classList.add('is-out');
        setTimeout(() => {
          line.innerHTML = lineHtml(QUOTE[next][i]);
          if (i === 0) { quote.setAttribute('lang', next); quote.setAttribute('dir', next === 'ar' ? 'rtl' : 'ltr'); quote.classList.toggle('is-ar', next === 'ar'); }
          line.classList.remove('is-out');
          line.classList.add('is-in');
          requestAnimationFrame(() => requestAnimationFrame(() => line.classList.remove('is-in')));
        }, calm.matches ? 200 : 320);
      }, i * 140);
    });
    qLang = next;
  }
  if (quote) loop(flipQuote, 5200, 5200);

  // ── Cursor parallax ──
  let tx = 0, ty = 0, x = 0, y = 0, raf = 0;
  function frame() {
    x += (tx - x) * 0.075;
    y += (ty - y) * 0.075;
    page.style.setProperty('--mx', x.toFixed(4));
    page.style.setProperty('--my', y.toFixed(4));
    raf = (Math.abs(tx - x) > 0.0006 || Math.abs(ty - y) > 0.0006) && shown() ? requestAnimationFrame(frame) : 0;
  }
  function aim(nx, ny) { tx = nx; ty = ny; if (!raf) raf = requestAnimationFrame(frame); }
  window.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse' || still.matches || !shown()) return;
    aim((e.clientX / window.innerWidth) * 2 - 1, (e.clientY / window.innerHeight) * 2 - 1);
  }, { passive: true });
  document.documentElement.addEventListener('mouseleave', () => { if (!still.matches && shown()) aim(0, 0); });
  const reset = () => { if (still.matches) { cancelAnimationFrame(raf); raf = 0; tx = ty = x = y = 0; page.style.setProperty('--mx', '0'); page.style.setProperty('--my', '0'); } };
  if (still.addEventListener) still.addEventListener('change', reset);
})();
