/* Saved accounts on the sign-in page — «الحسابات المحفوظة على هذا الجهاز» (Nov 29, 2026).
   Owner's concept (like «Continue as …»): a device that signed in with «تذكّرني» shows each saved
   account as a photo + name. Choosing one fills the username and asks for the PASSWORD — it never
   signs in by itself (owner's rule). Everything after that is the normal sign-in: doLogin() →
   POST /auth/login → second step / trusted device / source lock, unchanged.

   Storage: localStorage `soulia_login_accounts` = [{username, id, name, avatar, at}] (newest first,
   at most MAX). Written only after a successful sign-in with «تذكّرني» ticked; a sign-in without it
   removes that account. Never a password, never a token. «إزالة» also forgets this device's
   trusted-device token for that account, so the next sign-in here is verified again.

   Views (attribute `data-lac` on #login-form): 'list' (saved accounts) · 'pick' (one account chosen,
   password only) · none (the ordinary form). The fields stay in the DOM in every view — doLogin(),
   «نسيت كلمة المرور» and the unlock flow keep reading #login-user / #login-pass. */
(function () {
  'use strict';
  const KEY = 'soulia_login_accounts';
  const MAX = 6;
  const $ = (s, r) => (r || document).querySelector(s);
  const E = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const lang = () => {
    const s = localStorage.getItem('soulia_login_lang');
    if (s === 'ar' || s === 'en') return s;
    const a = localStorage.getItem('soulia_lang_pref');
    if (a === 'ar' || a === 'en') return a;
    return /^ar/i.test(navigator.language || '') ? 'ar' : 'en';
  };
  const TXT = {
    choose: ['اختر حسابًا للمتابعة', 'Choose an account'],
    continue: ['متابعة', 'Continue'],
    other: ['استخدام حساب آخر', 'Use another account'],
    manage: ['إزالة الحسابات من هذا المتصفح', 'Remove accounts from this browser'],
    close: ['إغلاق', 'Close'],
    remove: ['إزالة', 'Remove'],
    removeHint: ['تظهر هنا الحسابات التي سُجّل الدخول بها على هذا المتصفح مع تفعيل «تذكّرني». الإزالة لا تحذف الحساب، وسيُطلب التحقق من الجهاز عند الدخول التالي من هنا.', 'Accounts that signed in on this browser with «Remember me» appear here. Removing one does not delete the account; the next sign-in here will ask to verify this device again.'],
    noneLeft: ['لا توجد حسابات محفوظة على هذا المتصفح.', 'No accounts are saved on this browser.'],
    notYou: ['ليس حسابك؟', 'Not you?'],
    back: ['اختيار حساب آخر', 'Choose another account'],
    saved: ['الحسابات المحفوظة على هذا الجهاز', 'Accounts saved on this device'],
    passFor: ['أدخل كلمة المرور للمتابعة', 'Enter your password to continue'],
    removed: ['أُزيل الحساب من هذا الجهاز.', 'Account removed from this device.'],
  };
  const t = (k) => (TXT[k] ? TXT[k][lang() === 'en' ? 1 : 0] : k);
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');

  // ── Storage ─────────────────────────────────────────────────────────────────
  const cleanUser = (u) => String(u || '').trim().slice(0, 80);
  // Only a web photo or a same-origin path; anything else (javascript:, data:) falls back to initials.
  const cleanAvatar = (v) => { const s = String(v || '').trim(); return /^https?:\/\//i.test(s) || /^\/(?!\/)/.test(s) ? s.slice(0, 600) : ''; };
  function read() {
    let arr = [];
    try { arr = JSON.parse(localStorage.getItem(KEY) || '[]'); } catch (_) { arr = []; }
    if (!Array.isArray(arr)) arr = [];
    const seen = new Set();
    arr = arr.filter((a) => {
      const u = cleanUser(a && a.username).toLowerCase();
      if (!u || seen.has(u)) return false;
      seen.add(u); return true;
    }).map((a) => ({ username: cleanUser(a.username), id: String(a.id || '').slice(0, 40), name: String(a.name || '').slice(0, 120), avatar: cleanAvatar(a.avatar), at: Number(a.at) || 0 }));
    // A username remembered before this list existed («تذكّرني» kept only `rem_user`).
    const rem = cleanUser(localStorage.getItem('rem_user'));
    if (rem && !seen.has(rem.toLowerCase())) arr.push({ username: rem, id: '', name: '', avatar: '', at: 0 });
    return arr.slice(0, MAX);
  }
  function write(arr) { try { localStorage.setItem(KEY, JSON.stringify(arr.slice(0, MAX))); } catch (_) { /* storage full / private mode */ } }
  const same = (a, u) => a.username.toLowerCase() === cleanUser(u).toLowerCase();

  /** After a successful sign-in: keep this account (with «تذكّرني») or drop it (without). */
  function remember(user, on, typedUsername) {
    const username = cleanUser((user && user.username) || typedUsername);
    if (!username) return;
    let arr = read().filter((a) => !same(a, username));
    if (on) arr.unshift({ username, id: String((user && (user.id || user._id)) || ''), name: String((user && user.name) || ''), avatar: cleanAvatar(user && user.avatar), at: Date.now() });
    write(arr);
  }
  /** A signed-in session refreshes the name / photo of an account ALREADY saved — never adds one. */
  function touch(user) {
    if (!user || !user.username) return;
    const arr = read();
    const a = arr.find((x) => same(x, user.username));
    if (!a) return;
    a.name = String(user.name || a.name || ''); a.avatar = cleanAvatar(user.avatar); a.id = String(user.id || user._id || a.id || '');
    write(arr);
  }
  function forget(username) {
    write(read().filter((a) => !same(a, username)));
    if (cleanUser(localStorage.getItem('rem_user')).toLowerCase() === cleanUser(username).toLowerCase()) localStorage.removeItem('rem_user');
    try { window.SouliaAuth && window.SouliaAuth.forgetDeviceToken(username); } catch (_) { /* ignore */ }
    try { window.SouliaAuth && window.SouliaAuth.forgetDeviceToken(cleanUser(username).toLowerCase()); } catch (_) { /* ignore */ }
  }

  // ── Avatar ──────────────────────────────────────────────────────────────────
  const initials = (a) => {
    const n = String(a.name || a.username || '?').trim().split(/\s+/).filter(Boolean);
    return ((n[0] || '?')[0] + (n[1] ? n[1][0] : '')).toUpperCase();
  };
  const hue = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
  // ≡ placeholderAvatarUrl (index.html), copied: this file draws before index.html defines it, and a second draw with
  // a different picture made the photo change after the page appeared.
  const placeholder = (seed) => `https://api.dicebear.com/9.x/glass/svg?seed=${encodeURIComponent(String(seed || 'soulia').trim() || 'soulia')}`;
  function avatarHtml(a, cls) {
    const src = a.avatar || placeholder(a.id || a.username);
    // While the photo loads only the coloured circle shows (no initials flashing); a photo that fails to load
    // removes itself and the initials appear.
    return `<span class="lac-av has-src ${cls || ''}" style="--lac-h:${hue(a.username)}" aria-hidden="true"><span class="lac-av-ini">${E(initials(a))}</span><img src="${E(src)}" alt="" draggable="false" referrerpolicy="no-referrer" onload="this.parentNode.classList.add('has-img')" onerror="this.parentNode.classList.remove('has-src');this.remove()"></span>`;
  }
  const displayName = (a) => a.name || a.username;

  // ── Views ───────────────────────────────────────────────────────────────────
  const S = { view: '', picked: '' };
  const form = () => $('#login-form');
  function root() {
    const f = form();
    if (!f) return null;
    let r = $('#lac-root', f);
    if (!r) {
      r = document.createElement('div');
      r.id = 'lac-root';
      r.className = 'lac';
      const err = $('#login-error', f);
      f.insertBefore(r, err || f.firstChild);
      r.addEventListener('click', onClick);
      let foot = document.createElement('div');
      foot.id = 'lac-foot';
      foot.className = 'lac-foot';
      f.appendChild(foot);
      foot.addEventListener('click', onClick);
      // ⚠ The gear lives OUTSIDE #lac-root: that box rises (transform) during a view change, and a transformed
      // ancestor becomes the positioning box of an absolute child — the gear jumped for the length of the animation.
      f.insertAdjacentHTML('beforeend', manageBtnHtml());
      f.querySelector(':scope > .lac-gear').addEventListener('click', onClick);
    }
    return r;
  }
  function setView(view) {
    const f = form();
    if (!f) return;
    const apply = () => {
      S.view = view;
      if (view) f.setAttribute('data-lac', view); else f.removeAttribute('data-lac');
      paint();
    };
    // On screen and a real change: the card eases to its new height and the new view rises in.
    const swap = window.SouliaAuth && window.SouliaAuth.smoothSwap;
    if (swap && S.view !== view && f.getClientRects().length) swap(f, apply, { rise: true, skip: '#login-error, .lac-gear' });
    else apply();
  }
  // ⚠ The sign-in page asks for a draw several times while it opens (script load, the boot script, the language);
  // redrawing an unchanged card replaced the photo each time — it flashed twice after the page appeared.
  let lastKey = '';
  function paint() {
    const r = root();
    if (!r) return;
    const list = read();
    const gear = $('#login-form > .lac-gear');
    if (gear) { gear.title = t('manage'); gear.setAttribute('aria-label', t('manage')); }
    const key = JSON.stringify([S.view, S.picked, lang(), list]);
    if (key === lastKey && r.childElementCount) {
      if (S.view === 'pick') { const u = $('#login-user'); if (u && !u.value) u.value = S.picked; }
      return;
    }
    lastKey = key;
    const foot = $('#lac-foot');
    const userField = $('#login-user');
    if (S.view === 'list') {
      if (!list.length) { setView(''); return; }
      r.innerHTML = list.length === 1 ? heroHtml(list[0]) : listHtml(list);
      if (foot) foot.innerHTML = `<button type="button" class="lac-other" data-act="other">${E(t('other'))}</button>`;
    } else if (S.view === 'pick') {
      const a = list.find((x) => same(x, S.picked)) || { username: S.picked, name: '', avatar: '', id: '' };
      r.innerHTML = `<div class="lac-picked">${avatarHtml(a, 'is-md')}<div class="lac-name" dir="auto">${E(displayName(a))}</div><div class="lac-user" dir="ltr">@${E(a.username)}</div><p class="lac-hint">${E(t('passFor'))}</p></div>`;
      if (foot) foot.innerHTML = `<span class="lac-notyou">${E(t('notYou'))}</span> <button type="button" class="lac-link" data-act="back">${E(t('back'))}</button>`;
      if (userField) userField.value = a.username;
    } else {
      r.innerHTML = '';
      if (foot) foot.innerHTML = list.length ? `<button type="button" class="lac-link" data-act="list">${E(t('saved'))} (${list.length})</button>` : '';
    }
  }
  function manageBtnHtml() {
    return `<button type="button" class="lac-gear" data-act="manage" title="${E(t('manage'))}" aria-label="${E(t('manage'))}" aria-haspopup="dialog"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg></button>`;
  }
  function heroHtml(a) {
    return `<div class="lac-hero">${avatarHtml(a, 'is-lg')}<div class="lac-name" dir="auto">${E(displayName(a))}</div><div class="lac-user" dir="ltr">@${E(a.username)}</div></div>
      <button type="button" class="lac-continue" data-act="pick" data-user="${E(a.username)}">${E(t('continue'))}</button>`;
  }
  function listHtml(list) {
    return `<h2 class="lac-title">${E(t('choose'))}</h2><ul class="lac-list" role="list">${list.map((a) => `<li class="lac-row">
      <button type="button" class="lac-acc" data-act="pick" data-user="${E(a.username)}">${avatarHtml(a, 'is-sm')}<span class="lac-txt"><span class="lac-name" dir="auto">${E(displayName(a))}</span><span class="lac-user" dir="ltr">@${E(a.username)}</span></span><svg class="lac-chev" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg></button>
    </li>`).join('')}</ul>`;
  }

  function clearError() {
    const err = $('#login-error');
    if (err) { err.style.display = 'none'; err.textContent = ''; }
  }
  function onClick(e) {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'pick') return pick(b.dataset.user);
    if (act === 'other') return useOther();
    if (act === 'back' || act === 'list') { clearError(); clearFields(); return setView('list'); }
    if (act === 'manage') return openManage(b);
  }

  // ── «إزالة الحسابات من هذا المتصفح» — its own window (owner's design) ─────────
  let dlg = null, dlgOpener = null;
  function manageRowsHtml() {
    const list = read();
    if (!list.length) return `<p class="lac-dlg-empty">${E(t('noneLeft'))}</p>`;
    return `<ul class="lac-dlg-list" role="list">${list.map((a) => `<li class="lac-dlg-row">${avatarHtml(a, 'is-sm')}<span class="lac-txt"><span class="lac-name" dir="auto">${E(displayName(a))}</span><span class="lac-user" dir="ltr">@${E(a.username)}</span></span><button type="button" class="lac-remove" data-act="remove" data-user="${E(a.username)}">${E(t('remove'))}</button></li>`).join('')}</ul>`;
  }
  function openManage(opener) {
    dlgOpener = opener || null;
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'lac-dlg';
      dlg.className = 'lac-dlg';
      dlg.setAttribute('aria-labelledby', 'lac-dlg-title');
      dlg.addEventListener('click', (e) => {
        if (e.target === dlg) return closeManage(); // the backdrop
        const b = e.target.closest('[data-act]');
        if (!b) return;
        if (b.dataset.act === 'close') return closeManage();
        if (b.dataset.act === 'remove') {
          const row = b.closest('.lac-dlg-row');
          if (row && row.animate && !calm.matches && !row._going) {
            row._going = true;
            const h = row.getBoundingClientRect().height;
            const a = row.animate([{ opacity: 1, height: h + 'px' }, { opacity: 0, height: '0px', paddingTop: '0px', paddingBottom: '0px', borderWidth: '0px' }], { duration: 220, easing: 'ease-in' });
            a.onfinish = () => { row.style.display = 'none'; b.click(); };
            return;
          }
          forget(b.dataset.user);
          if (typeof toast === 'function') toast(t('removed'));
          if (!read().length) { closeManage(); useOther(); return; }
          dlg.querySelector('.lac-dlg-body').innerHTML = manageRowsHtml();
          dlg.querySelector('.lac-remove')?.focus();
          paint();
        }
      });
      dlg.addEventListener('cancel', (e) => { e.preventDefault(); closeManage(); });
      document.body.appendChild(dlg);
    }
    const l = lang();
    dlg.dir = l === 'en' ? 'ltr' : 'rtl';
    dlg.lang = l;
    dlg.innerHTML = `<div class="lac-dlg-card"><div class="lac-dlg-head"><h2 id="lac-dlg-title">${E(t('manage'))}</h2><button type="button" class="lac-dlg-x" data-act="close" aria-label="${E(t('close'))}" title="${E(t('close'))}"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
      <div class="lac-dlg-body">${manageRowsHtml()}</div><p class="lac-dlg-note">${E(t('removeHint'))}</p></div>`;
    if (!dlg.open) { try { dlg.showModal(); } catch (_) { dlg.setAttribute('open', ''); } }
    setTimeout(() => dlg.querySelector('.lac-remove, .lac-dlg-x')?.focus(), 20);
  }
  function closeManage() {
    if (!dlg) return;
    const finish = () => {
      dlg._closing = false;
      try { dlg.close(); } catch (_) { dlg.removeAttribute('open'); }
      const back = dlgOpener && document.contains(dlgOpener) ? dlgOpener : $('#login-form > .lac-gear') || $('#login-user');
      back?.focus({ preventScroll: true });
    };
    // Fades out first, then closes ONCE (a second request while it fades is ignored).
    if (dlg.open && dlg.animate && !calm.matches) {
      if (dlg._closing) return;
      dlg._closing = true;
      const a = dlg.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(8px) scale(.98)' }], { duration: 180, easing: 'ease-in', fill: 'forwards' });
      try { dlg.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 180, pseudoElement: '::backdrop', fill: 'forwards' }); } catch (_) { /* older browsers */ }
      a.onfinish = () => { finish(); dlg.getAnimations({ subtree: false }).forEach((x) => x.cancel()); try { dlg.getAnimations({ subtree: true }).forEach((x) => { if (x.effect && x.effect.pseudoElement === '::backdrop') x.cancel(); }); } catch (_) { /* ignore */ } };
      return;
    }
    finish();
  }

  function clearFields() {
    const u = $('#login-user'), p = $('#login-pass');
    if (u) u.value = '';
    if (p) p.value = '';
  }
  /** «متابعة» / a row: fills the username and asks for the password — never signs in. */
  function pick(username) {
    const a = read().find((x) => same(x, username));
    if (!a) return paint();
    S.picked = a.username;
    clearError();
    const p = $('#login-pass');
    if (p) p.value = '';
    const cb = $('#login-remember');
    if (cb) { cb.checked = true; if (typeof updateRememberBox === 'function') updateRememberBox(true); }
    setView('pick');
    setTimeout(() => $('#login-pass')?.focus({ preventScroll: true }), 30);
  }
  function useOther() {
    S.picked = '';
    clearError(); clearFields();
    const cb = $('#login-remember');
    if (cb) { cb.checked = false; if (typeof updateRememberBox === 'function') updateRememberBox(false); }
    const badge = $('#login-saved-badge');
    if (badge) badge.style.display = 'none';
    setView('');
    setTimeout(() => $('#login-user')?.focus({ preventScroll: true }), 30);
  }

  /** The sign-in page opens: saved accounts first when the device has any. */
  function show() {
    if (!form()) return;
    if (dlg && dlg.open) closeManage();
    // Already showing the saved accounts (drawn when this file loaded): nothing to redo.
    if (S.view === 'list' && read().length) return;
    S.picked = '';
    if (read().length) { clearFields(); setView('list'); }
    else setView('');
  }
  function relabel() { if (form()) paint(); if (dlg && dlg.open) openManage(dlgOpener); }

  window.SouliaLoginAccounts = { remember, touch, forget, show, relabel, list: read, pick, useOther, openManage };

  // ⚠ Loaded right after the sign-in markup (index.html), so the saved accounts are drawn BEFORE the page is
  // shown — no ordinary form first. Without a stored session the view is chosen now; with one, the app opens,
  // and if that session turns out invalid loadRememberedLogin() calls show() before the page appears.
  if (!localStorage.getItem('token') && form()) show();
  function boot() {
    const page = document.getElementById('login-page');
    const signedIn = typeof currentUser !== 'undefined' && !!currentUser;
    if (page && page.style.display !== 'none' && !signedIn && !S.view) show();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
