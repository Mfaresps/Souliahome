/* ═══════════════════════════════════════════════════════════════════════════
   «السلات المتروكة» — Shopify abandoned checkouts (Dec 4, 2026)

   Server: backend/src/shopify/abandoned/ (routes /shopify/abandoned-checkouts/*).
   A customer reached Shopify's checkout, typed their details and did not pay. The server reads
   Shopify every 30 s, assigns each new one like an order, notifies (txId `abandoned:<id>`) and opens
   a follow-up «متابعة سلة متروكة» in the ordinary follow-ups module — same trail, call attempts,
   reminders and follow-ups page, with its own statuses (ABANDONED_FU_STATUSES in index.html ≡
   backend/src/shared/abandoned-followup.constants.ts). Every status goes through ONE route:
   POST /shopify/abandoned-checkouts/:id/status {status: code | stored Arabic, note}.

   Page: summary strip · views · a Shopify-style table (one row per checkout, status column = the
   follow-up status) · the window, drawn in the SAME frame as the Shopify order window (#sp-peek, its
   sp-pk-* styles, drag-to-close, Escape/Tab rules) with the checkout's data.
   ⚠ The window reuses the order window's element, so it opens only on the Shopify page (that page's
     script owns the frame helpers). `_spPeekId` is set to null — the order window's live redraw then
     leaves it alone; the panel carries `data-order="abn:<id>"`.
   ⚠ Every value from Shopify is escaped — names and notes are typed by customers.
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const API = '/shopify/abandoned-checkouts';
  const en = () => (typeof currentLang !== 'undefined' && currentLang === 'en');
  const T = (ar, enText) => (en() ? enText : ar);
  const E = s => (typeof esc === 'function' ? esc(s) : String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
  const A = s => (typeof escHtml === 'function' ? escHtml(s) : E(s));
  const loggedIn = () => typeof currentUser !== 'undefined' && !!currentUser;
  const admin = () => typeof isAdmin === 'function' && isAdmin();
  const has = p => typeof hasPerm === 'function' && hasPerm(p);
  const can = () => loggedIn() && (admin() || has('shopify-abandoned'));
  const canConvert = () => admin() || has('shopify-abandoned-convert');
  const canReassign = () => admin() || has('shopify-reassign');
  const toastMsg = (m, err) => { if (typeof toast === 'function') toast(m, !!err); };
  const STATUSES = () => (typeof ABANDONED_FU_STATUSES !== 'undefined' ? ABANDONED_FU_STATUSES : []);
  const statusOf = v => STATUSES().find(s => s.ar === v || s.code === v) || null;
  const statusLabel = v => { const s = statusOf(v); return s ? (en() ? s.en : s.ar) : (typeof _fuStatusLabel === 'function' ? _fuStatusLabel(v) : v); };
  const statusStyle = v => (typeof FU_STATUS_STYLES !== 'undefined' && FU_STATUS_STYLES[v]) || { bg: 'var(--bg-alt)', color: 'var(--text)', dot: '#9ca3af' };

  const S = {
    view: null, kpi: '', q: '', page: 1, limit: 30, period: 'today', pFrom: '', pTo: '', periodRead: false, data: null, loading: false, error: '', reqId: 0, sel: new Set(), exporting: false,
    counts: null, status: null, token: '',
    detail: null, detailId: '', busy: false, pick: '', ddOpen: false,
  };

  const svg = (body, s = 16, sw = 1.8) => `<svg viewBox="0 0 24 24" width="${s}" height="${s}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  const ICON = {
    cart: svg('<circle cx="9" cy="20" r="1.4"/><circle cx="18" cy="20" r="1.4"/><path d="M2.5 3h2.6l2.3 11.2a2 2 0 0 0 2 1.6h8.1a2 2 0 0 0 2-1.5L21.5 7H6.2"/>'),
    phone: svg('<path d="M5 4h3.5l1.5 4-2 1.3a11 11 0 006.7 6.7L16 14l4 1.5V19a1.5 1.5 0 01-1.6 1.5A16 16 0 013.5 5.6 1.5 1.5 0 015 4z"/>', 15),
    link: svg('<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>', 15),
    box: svg('<path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/>', 15),
    warn: svg('<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>', 14),
    info: svg('<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>', 13, 2),
    search: svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>', 15),
    clock: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', 13),
    route: svg('<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5V13a4 4 0 004 4h5.5"/>', 15),
    wallet: svg('<rect x="3" y="6" width="18" height="14" rx="2.5"/><path d="M3 10h18M16 15h2"/><path d="M6 6l9-3 2 3"/>', 15),
    bag: svg('<path d="M5 8h14l-1.2 12.2a1 1 0 01-1 .8H7.2a1 1 0 01-1-.8z"/><path d="M9 8V6.5a3 3 0 016 0V8"/>', 15),
    pin: svg('<path d="M12 21s-7-6.2-7-11.5a7 7 0 0114 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>', 15),
    notePlus: svg('<path d="M5 18.5V7a2 2 0 012-2h10a2 2 0 012 2v7a2 2 0 01-2 2H8.5z"/><path d="M12 8v5M9.5 10.5h5"/>', 15),
    trailAdd: svg('<path d="M14 3.5H7a1.5 1.5 0 00-1.5 1.5v14A1.5 1.5 0 007 20.5h5"/><path d="M14 3.5l4.5 4.5V12"/><path d="M8.5 10h6M8.5 13.5h4"/><circle class="sp-pk-plus-bg" cx="17.5" cy="17.5" r="5"/><path class="sp-pk-plus" d="M17.5 15.2v4.6M15.2 17.5h4.6"/>', 17),
    copy: svg('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 012-2h8"/>', 14),
    tag: svg('<path d="M3 12V4a1 1 0 011-1h8l9 9-9 9z"/><circle cx="7.5" cy="7.5" r="1.3"/>', 13),
    note: svg('<path d="M14 3H6a2 2 0 00-2 2v14a2 2 0 002 2h12a2 2 0 002-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/>', 15),
    x: svg('<line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/>', 18, 2.2),
    download: svg('<path d="M12 4v11"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/>', 15, 2),
  };
  const waIcon = () => (typeof _WA_ICON_SVG !== 'undefined' ? _WA_ICON_SVG : svg('<path d="M21 12a8 8 0 01-11.6 7.1L4 20l1-4.6A8 8 0 1121 12z"/>'));
  const vroboIcon = () => '<span class="abn-vrobo" aria-hidden="true"><img src="/vrobo.png" alt="" loading="lazy" onerror="this.remove()"><b>V</b></span>';

  // ── Formatting ───────────────────────────────────────────────────────────
  const num = n => (Math.round((Number(n) || 0) * 100) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 });
  const money = n => `<bdi class="abn-money"><span class="abn-cur">EGP</span> ${num(n)}</bdi>`;
  function ago(iso) {
    const t = Date.parse(iso || '');
    if (!Number.isFinite(t)) return '';
    if (typeof _pwWhen === 'function') return _pwWhen(iso);
    const m = Math.max(0, Math.round((Date.now() - t) / 60000));
    if (m < 60) return T(`منذ ${m} د`, `${m}m`);
    const h = Math.round(m / 60);
    return h < 24 ? T(`منذ ${h} س`, `${h}h`) : new Date(t).toLocaleDateString(en() ? 'en-GB' : 'ar-EG-u-nu-latn', { day: 'numeric', month: 'short' });
  }
  function fullTime(iso) {
    const t = Date.parse(iso || '');
    if (!Number.isFinite(t)) return '';
    if (typeof _pwWhenFull === 'function') return _pwWhenFull(iso);
    return new Date(t).toLocaleString(en() ? 'en-GB' : 'ar-EG-u-nu-latn', { timeZone: 'Africa/Cairo', dateStyle: 'medium', timeStyle: 'short' });
  }
  function intlPhone(phone) {
    let d = String(phone || '').replace(/[٠-٩]/g, c => '٠١٢٣٤٥٦٧٨٩'.indexOf(c)).replace(/\D/g, '');
    if (d.startsWith('00')) d = d.slice(2);
    if (d.startsWith('0') && d.length === 11) d = '20' + d.slice(1);
    if (d.length === 10 && d.startsWith('1')) d = '20' + d;
    return d;
  }
  // Our short number (C153); Shopify's own 14-digit number stays searchable and in the tooltip.
  const refOf = r => (Number(r.cartNo) > 0 ? `C${Number(r.cartNo)}` : String(r.name || r.id || '').replace(/^#+/, ''));
  const shopifyNoOf = r => String(r.name || '').replace(/^#+/, '');
  const pieces = items => (items || []).reduce((s, i) => s + (Number(i.qty) || 0), 0);
  const avatar = (user, size) => (typeof userAvatarHtml === 'function' ? userAvatarHtml(user, size) : '');
  const userOf = (id, name) => ((typeof users !== 'undefined' && Array.isArray(users) && users.find(u => String(u._id) === String(id))) || { name: name || '—' });

  /** The checkout's status = its follow-up status; once it became an order, that fact. */
  function rowStatus(r) {
    if (r.state === 'recovered') return statusOf('recovered')?.ar || '';
    if (r.state === 'converted') return statusOf('converted')?.ar || '';
    return r.followUp?.status || statusOf('new')?.ar || '';
  }
  /**
   * Four calm colours for every status (owner, Dec 4, 2026 — the coloured pills crowded the table): a dot + plain
   * text. new = pink (the page's colour: a first call is due) · in progress = amber · going well / became an
   * order = green · closed = grey.
   */
  function statusTone(value) {
    const s = statusOf(value);
    if (!s) return 'progress';
    if (s.system) return 'good';
    if (s.settled) return 'closed';
    if (s.code === 'new') return 'new';
    if (s.code === 'will-complete') return 'good';
    return 'progress';
  }
  function statusChip(value) {
    return `<span class="abn-st" data-tone="${statusTone(value)}" title="${A(statusLabel(value))}"><i></i>${E(statusLabel(value))}</span>`;
  }
  const sameDay = r => (r.sameDayOrders || []).filter(o => !o.cancelled);
  function sameDayHtml(r, long) {
    const list = sameDay(r);
    if (!list.length) return '';
    const refs = list.map(o => `<bdi>#${E(o.ref)}</bdi>`).join('، ');
    const tip = A(T(`للعميل طلب من نفس الرقم في نفس اليوم (${list.map(o => '#' + o.ref).join('، ')}) — غالبًا استُعيدت السلة، راجع قبل التواصل`, `The customer ordered from the same phone that day (${list.map(o => '#' + o.ref).join(', ')}) — the checkout was probably recovered; check before contacting`));
    // A light note, not a warning (owner, Dec 4, 2026): the customer may simply have ordered again.
    return long
      ? `<div class="abn-note-soft" role="note">${ICON.info}<span>${T('للعميل طلب آخر اليوم من نفس الرقم:', 'This customer placed another order today:')} ${refs}</span></div>`
      // Table: a small pink mark beside the name — «✓ Recovered | #ref» (owner, Dec 4, 2026: no warning icon;
      // the word says what the mark means, pink = the page's colour).
      : `<span class="abn-sameday" title="${tip}" aria-label="${tip}"><span class="abn-sd-word">${svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>', 11, 2.6)}${E(T('مُستعادة', 'Recovered'))}</span><span class="abn-sd-ref">${refs}</span></span>`;
  }

  // ── Contact ──────────────────────────────────────────────────────────────
  function waText(r) {
    const name = String(r.client || '').split(/\s+/)[0] || '';
    return T(
      `مرحبًا ${name}، لاحظنا أن طلبك من SOULIA لم يكتمل. يسعدنا مساعدتك، ويمكنك إكماله مباشرة من هذا الرابط:\n${r.recoveryUrl || ''}`,
      `Hello ${name}, we noticed your SOULIA order was not completed. We are happy to help — you can finish it directly here:\n${r.recoveryUrl || ''}`,
    ).trim();
  }
  function links(r) {
    const ph = intlPhone(r.phone);
    if (!ph) return null;
    return {
      tel: `tel:+${ph}`,
      wa: `https://wa.me/${ph}${r.recoveryUrl ? '?text=' + encodeURIComponent(waText(r)) : ''}`,
      vrobo: `https://merchant.vrobo.co/inbox?contact=${ph}&channel=whatsapp`,
    };
  }
  /** Table: quiet icon buttons that take their brand colour on hover (the Shopify table's rule). */
  function rowContactHtml(r) {
    const l = links(r);
    const parts = [];
    if (l) {
      parts.push(`<a class="abn-ic is-wa" href="${A(l.wa)}" target="_blank" rel="noopener noreferrer" data-abn-stop title="${A(T('واتساب برسالة رابط الاستكمال', 'WhatsApp with the recovery link'))}" aria-label="${A(T('واتساب', 'WhatsApp'))}">${waIcon()}</a>`);
      parts.push(`<a class="abn-ic is-vb" href="${A(l.vrobo)}" target="_blank" rel="noopener noreferrer" data-abn-stop title="Vrobo" aria-label="Vrobo">${vroboIcon()}</a>`);
      parts.push(`<a class="abn-ic is-tel" href="${A(l.tel)}" data-abn-stop title="${A(T('اتصال', 'Call'))}" aria-label="${A(T('اتصال', 'Call'))}">${ICON.phone}</a>`);
    }
    if (r.recoveryUrl) parts.push(`<button type="button" class="abn-ic is-link" data-abn-copy="${A(r.id)}" title="${A(T('نسخ رابط الاستكمال', 'Copy recovery link'))}" aria-label="${A(T('نسخ رابط الاستكمال', 'Copy recovery link'))}">${ICON.link}</button>`);
    return parts.join('');
  }
  async function copyText(text, msg) {
    if (!text) return;
    try { await navigator.clipboard.writeText(text); }
    catch (_) {
      const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch (__) {} ta.remove();
    }
    toastMsg(msg);
  }

  // ── Counts / badge ───────────────────────────────────────────────────────
  // Admins: the active carts (new or being followed up); staff: the ones assigned to them.
  const badgeCount = () => (S.counts ? (admin() ? (S.counts.active ?? S.counts.open) : S.counts.mine) : 0);
  function paintBadge() {
    const n = badgeCount();
    const el = document.getElementById('sp-subnav-abandoned-n');
    if (el) { el.textContent = n > 99 ? '99+' : String(n); el.hidden = !n; }
    const btn = document.getElementById('sp-subnav-abandoned');
    if (btn) btn.title = admin() ? T(`${n} سلة نشطة — جديدة أو قيد المتابعة`, `${n} active checkouts — new or in follow-up`) : T(`${n} سلة مُسندة إليك`, `${n} assigned to you`);
  }
  let countsAt = 0, countsBusy = false;
  async function refreshCounts(force) {
    if (!can() || countsBusy) return;
    if (!force && Date.now() - countsAt < 20000) return;
    countsBusy = true;
    try { S.counts = await api(API + '/counts', { background: true }); countsAt = Date.now(); paintBadge(); }
    catch (_) { /* keeps its last value */ }
    finally { countsBusy = false; }
  }

  // ── Page ─────────────────────────────────────────────────────────────────
  const host = () => document.getElementById('sp-abandoned-content');
  const isShown = () => { const h = host(); return !!h && h.style.display !== 'none' && typeof currentPage !== 'undefined' && currentPage === 'shopify-orders'; };

  function shell() {
    const h = host();
    if (!h) return;
    h.innerHTML = `
      <div class="abn">
        <div class="abn-kpis" id="abn-kpis"></div>
        <div id="abn-status"></div>
        <div class="abn-card">
          <div class="abn-bar">
            <div id="abn-bulk" class="abn-bulk-slot"></div>
            <!-- The orders tab's combined field: [view ▾] | search | [export] -->
            <div class="abn-field" id="abn-field">
              <button type="button" class="abn-vsel" id="abn-vsel" aria-haspopup="listbox" aria-expanded="false"></button>
              <div class="abn-vpop" id="abn-vpop" role="listbox" hidden></div>
              <span class="abn-field-sep" aria-hidden="true"></span>
              ${ICON.search}
              <input type="search" id="abn-q" dir="auto" placeholder="${A(T('بحث برقم السلة أو رقم Shopify أو العميل أو الهاتف', 'Search by checkout no., Shopify no., customer or phone'))}" aria-label="${A(T('بحث في السلات المتروكة', 'Search abandoned checkouts'))}" value="${A(S.q)}" autocomplete="off">
              <button type="button" class="abn-field-ic" data-abn-export="view" title="${A(T('تصدير Excel', 'Export to Excel'))}" aria-label="${A(T('تصدير Excel', 'Export to Excel'))}">${ICON.download}</button>
            </div>
          </div>
          <div class="abn-tbl-wrap"><table class="abn-tbl" id="abn-tbl">
            <thead><tr>
              <th class="c-sel"><label class="abn-cb" title="${A(T('تحديد كل سلات الصفحة', 'Select every checkout on this page'))}"><input type="checkbox" id="abn-sel-all" aria-label="${A(T('تحديد الكل', 'Select all'))}"><span></span></label></th>
              <th class="c-ref">${T('# السلة', 'Cart #')}</th>
              <th class="c-cust">${T('العميل', 'Customer')}</th>
              <th class="c-items">${T('الأصناف', 'Items')}</th>
              <th class="c-total">${T('الإجمالي', 'Total')}</th>
              <th class="c-status">${T('حالة المتابعة', 'Follow-up status')}</th>
              <th class="c-act">${T('آخر تحديث', 'Last update')}</th>
              <th class="c-contact"><span class="abn-sr">${T('تواصل', 'Contact')}</span></th>
              <th class="c-owner">${T('المسؤول', 'Owner')}</th>
            </tr></thead>
            <tbody id="abn-list" aria-live="polite"></tbody>
          </table></div>
        </div>
        <div id="abn-pager"></div>
      </div>`;
    const q = document.getElementById('abn-q');
    let tm = null;
    q.addEventListener('input', () => { clearTimeout(tm); tm = setTimeout(() => { S.q = q.value.trim(); S.page = 1; S.sel.clear(); load(); }, 300); });
    paintViews(); paintKpis(); paintBulk();
  }

  // ── Views: the «All ▾» segment of the orders tab's search field ──────────
  function viewList() {
    const c = S.counts || {};
    // Formal wording (owner, Dec 4, 2026).
    return [['open', T('قيد المتابعة', 'In follow-up'), c.open], ['mine', T('المُسندة إليّ', 'Assigned to me'), c.mine],
      ['later', T('مؤجّلة التواصل', 'Call later'), c.later],
      ['done', T('المُستعادة', 'Recovered'), c.done], ['closed', T('المُغلقة', 'Closed'), c.closed], ['all', T('جميع السلات', 'All checkouts'), c.all]];
  }
  // One icon per view (owner, Dec 4, 2026).
  const VIEW_ICON = {
    open: '<path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 4v5h-5"/>',
    mine: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
    later: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    done: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
    closed: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
    all: '<circle cx="9" cy="20" r="1.4"/><circle cx="18" cy="20" r="1.4"/><path d="M2.5 3h2.6l2.3 11.2a2 2 0 0 0 2 1.6h8.1a2 2 0 0 0 2-1.5L21.5 7H6.2"/>',
  };
  function paintViews() {
    const btn = document.getElementById('abn-vsel');
    const pop = document.getElementById('abn-vpop');
    if (!btn || !pop) return;
    const views = viewList();
    const cur = views.find(v => v[0] === S.view) || views[0];
    // The real number on every view (0 included, quiet) — «99+» hid the actual size of the list.
    const nTag = n => (n == null ? '' : `<span class="abn-n${Number(n) ? '' : ' is-zero'}"><bdi>${Number(n).toLocaleString('en-US')}</bdi></span>`);
    const ico = key => `<span class="abn-vico">${svg(VIEW_ICON[key] || VIEW_ICON.all, 15, 1.9)}</span>`;
    btn.innerHTML = `${ico(cur[0])}<span>${E(cur[1])}</span>${nTag(cur[2])}${svg('<polyline points="6 9 12 15 18 9"/>', 12, 2.2)}`;
    pop.innerHTML = views.map(([key, label, n]) => `<button type="button" role="option" class="abn-vopt${S.view === key ? ' is-on' : ''}" aria-selected="${S.view === key}" data-abn-view="${key}"><span class="abn-vopt-l">${ico(key)}<span>${E(label)}</span></span>${nTag(n)}</button>`).join('');
  }
  function toggleViews(open) {
    const btn = document.getElementById('abn-vsel'), pop = document.getElementById('abn-vpop');
    if (!btn || !pop) return;
    const on = open === undefined ? pop.hidden : open;
    pop.hidden = !on; btn.setAttribute('aria-expanded', String(on));
    if (on) pop.querySelector('.is-on, .abn-vopt')?.focus();
  }

  // ── Day separators: the orders tab's own label («اليوم», «أمس», «منذ 2 أيام», date) ──
  function dayParts(iso) {
    const d = new Date(Date.parse(iso || ''));
    if (!Number.isFinite(d.getTime())) return null;
    const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    const sod = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((sod(new Date()) - sod(d)) / 86400000);
    const label = typeof _spDayLabel === 'function' ? _spDayLabel(d)
      : diff === 0 ? T('اليوم', 'Today') : diff === 1 ? T('أمس', 'Yesterday')
        : diff > 1 && diff < 7 ? T(`منذ ${diff} أيام`, `${diff} days ago`) : '';
    const full = d.toLocaleDateString(en() ? 'en-GB' : 'ar-EG-u-nu-latn', { day: 'numeric', month: 'long', year: 'numeric' });
    const iso8601 = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return { key, label, full, iso: iso8601, today: diff === 0 };
  }
  const COLS = 9;
  const daySepHtml = (p, afterToday) => `<tr class="abn-day${afterToday ? ' is-after-today' : ''}" data-abn-day="${p.iso}"><td colspan="${COLS}">${p.label ? `<span class="abn-day-lbl">${E(p.label)}</span>` : ''}<time class="abn-day-date" datetime="${p.iso}">${E(p.full)}</time></td></tr>`;

  // ── The orders table's cells: «#ref · time · Recent» on one line, and the «N items ⌄» button ──
  function timeOf(iso) {
    const t = Date.parse(iso || '');
    if (!Number.isFinite(t)) return '';
    if (typeof _spOrderTimeLabel === 'function') return _spOrderTimeLabel(iso, Date.now(), true);
    return new Date(t).toLocaleTimeString(en() ? 'en-US' : 'ar-EG-u-nu-latn', { hour: 'numeric', minute: '2-digit', hour12: true }).toLowerCase();
  }
  const isRecent = iso => { const t = Date.parse(iso || ''); return Number.isFinite(t) && Date.now() - t < 86400000; };
  function itemsBtnHtml(r, n) {
    if (!n) return '<span class="abn-muted">—</span>';
    const label = en() ? (n === 1 ? '1 item' : `${n} items`) : `${n} ${n === 1 ? 'صنف' : 'أصناف'}`;
    return `<button type="button" class="mov-items-btn abn-items-btn" data-abn-items="${A(r.id)}" title="${A(T('عرض الأصناف', 'View items'))}" aria-haspopup="dialog" aria-expanded="false">
      <span class="mov-items-count">${E(label)}</span>${svg('<polyline points="6 9 12 15 18 9"/>', 11, 2.2).replace('<svg ', '<svg class="mov-items-chev" ')}</button>`;
  }
  /** The orders table's items popover (`mov-items-popover` look): photo, name, variant, SKU, qty, line price. */
  function closeItems() {
    document.getElementById('abn-ipop')?.remove();
    document.querySelectorAll('.abn-items-btn.is-open').forEach(b => { b.classList.remove('is-open'); b.setAttribute('aria-expanded', 'false'); });
  }
  function openItems(btn) {
    const id = btn.getAttribute('data-abn-items');
    const wasOpen = btn.classList.contains('is-open');
    closeItems();
    if (wasOpen) return;
    const r = (S.data?.rows || []).find(x => x.id === id);
    if (!r) return;
    const items = r.items || [];
    const pop = document.createElement('div');
    pop.id = 'abn-ipop'; pop.className = 'mov-items-popover abn-ipop'; pop.dataset.id = id; pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', T('أصناف السلة', 'Checkout items'));
    pop.innerHTML = `<div class="mip-head">${T(`${items.length} ${items.length === 1 ? 'صنف' : 'أصناف'} · ${pieces(items)} قطعة`, `${items.length} line${items.length === 1 ? '' : 's'} · ${pieces(items)} pcs`)}</div>${items.map(it => {
      const url = it.imageUrl && typeof sanitizeUrl === 'function' ? sanitizeUrl(it.imageUrl) : '';
      return `<div class="mip-row"><div class="mip-img">${url ? `<img src="${A(url)}" alt="" loading="lazy" onerror="this.remove()">` : ICON.box}</div>
        <div style="min-width:0"><div class="mip-name" title="${A(it.title)}"><bdi>${E(it.title)}</bdi></div>
          <div class="mip-code">${it.variantTitle ? `<bdi>${E(it.variantTitle)}</bdi>` : ''}${it.sku ? ` <span class="mip-code-v" dir="ltr">${E(it.sku)}</span>` : ''}</div></div>
        <div class="mip-qty" dir="ltr">× ${Number(it.qty) || 0}</div><div class="mip-price">${money(it.lineTotal != null ? it.lineTotal : (Number(it.price) || 0) * (Number(it.qty) || 0))}</div></div>`;
    }).join('')}`;
    document.body.appendChild(pop);
    btn.classList.add('is-open'); btn.setAttribute('aria-expanded', 'true');
    const b = btn.getBoundingClientRect(), w = Math.min(340, innerWidth - 16);
    pop.style.width = w + 'px';
    const rtl = getComputedStyle(btn).direction === 'rtl';
    let left = rtl ? b.right - w : b.left;
    left = Math.max(8, Math.min(left, innerWidth - w - 8));
    const h = pop.offsetHeight;
    const top = b.bottom + 6 + h > innerHeight - 8 && b.top - 6 - h > 8 ? b.top - 6 - h : b.bottom + 6;
    pop.style.left = left + 'px'; pop.style.top = top + 'px';
  }
  window.addEventListener('scroll', e => { if (document.getElementById('abn-ipop') && !e.target?.closest?.('#abn-ipop')) closeItems(); }, true);
  window.addEventListener('resize', closeItems);

  function rowHtml(r) {
    const n = pieces(r.items);
    const fu = r.followUp || {};
    const st = rowStatus(r);
    const done = r.state === 'recovered' || r.state === 'converted';
    const ownerName = r.assignedToName || fu.responsibleName || '';
    const deferAt = fu.deferredUntil && st === statusOf('call-later')?.ar ? fu.deferredUntil : '';
    // «طلب التواصل في وقت لاحق»: the status itself reads «تواصل: <time>» (full name + time in the tooltip) — one short line.
    const deferChip = deferAt ? (() => {
      const when = window.SouliaConfirmDeferral?.whenShort ? SouliaConfirmDeferral.whenShort(deferAt) : fullTime(deferAt);
      const due = Date.parse(deferAt) <= Date.now();
      return `<span class="abn-st abn-st-defer${due ? ' is-due' : ''}" data-tone="progress" title="${A(statusLabel(st) + ' — ' + T('موعد التواصل: ', 'contact at: ') + fullTime(deferAt))}"><i></i>${E(due ? T('حان موعد التواصل', 'Time to call') : T('تواصل: ', 'Call: ') + when)}</span>`;
    })() : '';
    const calls = fu.calls && !deferAt ? `<span class="abn-calls" title="${A(T('محاولات الاتصال', 'Call attempts'))}">${ICON.phone}<bdi>${fu.calls}/3</bdi></span>` : '';
    const last = fu.lastAt || r.shopifyUpdatedAt || r.shopifyCreatedAt;
    const on = S.sel.has(r.id);
    const ownerInner = ownerName
      ? avatar(userOf(r.assignedTo, ownerName), 26)
      : `<span class="abn-owner-none">${svg('<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0116 0"/>', 15)}</span>`;
    const ownerTip = ownerName ? T('المسؤول: ', 'Owner: ') + ownerName : T('بدون مسؤول', 'Unassigned');
    const owner = canReassign() && !done
      ? `<button type="button" class="abn-owner is-btn${ownerName ? '' : ' is-none'}" data-abn-assign-one="${A(r.id)}" title="${A(ownerTip + ' — ' + T('تغيير المسؤول', 'change owner'))}" aria-label="${A(ownerTip + ' — ' + T('تغيير المسؤول', 'change owner'))}">${ownerInner}</button>`
      : `<span class="abn-owner${ownerName ? '' : ' is-none'}" title="${A(ownerTip)}" aria-label="${A(ownerTip)}">${ownerInner}</span>`;
    return `<tr class="abn-row${done ? ' is-done' : ''}${r.state === 'closed' ? ' is-closed' : ''}${on ? ' is-sel' : ''}" data-abn-open="${A(r.id)}" tabindex="0">
      <td class="c-sel"><label class="abn-cb"><input type="checkbox" data-abn-sel="${A(r.id)}"${on ? ' checked' : ''} aria-label="${A(T('تحديد السلة ', 'Select checkout ') + refOf(r))}"><span></span></label></td>
      <td class="c-ref"><div class="abn-refline"><button type="button" class="abn-ref abn-ref-link" data-abn-open-cart="${A(r.id)}" title="${A(T('فتح السلة — رقم Shopify: ', 'Open the cart — Shopify no.: ') + shopifyNoOf(r))}" aria-label="${A(T('فتح السلة ', 'Open cart ') + '#' + refOf(r))}"><bdi dir="ltr">#${E(refOf(r))}</bdi></button><time class="abn-time" datetime="${A(r.shopifyCreatedAt || '')}" title="${A(fullTime(r.shopifyCreatedAt))}">${E(timeOf(r.shopifyCreatedAt))}</time>${isRecent(r.shopifyCreatedAt) ? `<span class="abn-recent" title="${A(T('سلة من آخر 24 ساعة', 'A checkout from the last 24 hours'))}">${T('حديث', 'Recent')}</span>` : ''}</div></td>
      <td class="c-cust"><div class="abn-custline"><span class="abn-name"><bdi>${E(r.client || T('عميل بدون اسم', 'Unnamed customer'))}</bdi></span>${sameDayHtml(r)}</div></td>
      <td class="c-items">${itemsBtnHtml(r, n)}</td>
      <td class="c-total">${money(r.money?.total)}</td>
      <td class="c-status"><div class="abn-stcell">${deferChip || statusChip(st)}${done && r.orderRef ? `<span class="abn-sub"><bdi dir="ltr">#${E(r.orderRef)}</bdi></span>` : calls}</div></td>
      <td class="c-act"><span class="abn-ago" title="${A(fullTime(last))}">${E(ago(last))}</span></td>
      <td class="c-contact"><div class="abn-ics">${done ? '' : rowContactHtml(r)}</div></td>
      <td class="c-owner">${owner}</td>
    </tr>`;
  }

  /** The orders tab's pager (`sp-pagination` markup) worded for checkouts. */
  function pagerHtml(total, page, limit) {
    const pages = Math.max(1, Math.ceil(total / limit));
    const f = n => (typeof fmtN === 'function' ? fmtN(n) : String(n));
    const range = total ? `${f((page - 1) * limit + 1)}–${f(Math.min(page * limit, total))}` : '0';
    const arrow = dbl => svg(`<path d="m14 7-5 5 5 5${dbl ? 'M20 7l-5 5 5 5' : ''}"/>`, 16);
    const nav = (target, label, icon, disabled, next) => `<button type="button" class="sp-pag-arrow${next ? ' is-next' : ''}" data-abn-page="${target}" aria-label="${A(label)}" title="${A(label)}"${disabled ? ' disabled' : ''}>${icon}</button>`;
    const size = `<label class="sp-pag-size"><span>${T('لكل صفحة', 'Per page')}</span><select data-abn-limit aria-label="${A(T('عدد السلات لكل صفحة', 'Checkouts per page'))}">${[15, 30, 50, 100].map(v => `<option value="${v}"${v === limit ? ' selected' : ''}>${v}</option>`).join('')}</select></label>`;
    return `<div class="sp-pagination"><div class="sp-pag-summary"><span class="sp-pag-range" aria-live="polite">${T(`السلات ${range} من إجمالي ${f(total)}`, `Checkouts ${range} of ${f(total)}`)}</span>${size}</div>${pages > 1 ? `<nav class="sp-pag-nav" aria-label="${A(T('صفحات السلات', 'Checkout pages'))}">
      ${nav(1, T('الصفحة الأولى', 'First page'), arrow(true), page <= 1)}
      ${nav(page - 1, T('الصفحة السابقة', 'Previous page'), arrow(false), page <= 1)}
      <label class="sp-pag-current"><span>${T('صفحة', 'Page')}</span><select data-abn-goto aria-label="${A(T('الانتقال إلى صفحة', 'Go to page'))}">${Array.from({ length: pages }, (_, i) => `<option value="${i + 1}"${i + 1 === page ? ' selected' : ''}>${f(i + 1)}</option>`).join('')}</select><span>${T(`من ${f(pages)}`, `of ${f(pages)}`)}</span></label>
      ${nav(page + 1, T('الصفحة التالية', 'Next page'), arrow(false), page >= pages, true)}
      ${nav(pages, T('الصفحة الأخيرة', 'Last page'), arrow(true), page >= pages, true)}
    </nav>` : ''}</div>`;
  }

  function paintList() {
    const body = document.getElementById('abn-list');
    const pager = document.getElementById('abn-pager');
    if (!body) return;
    const span = n => `<tr class="abn-empty-row"><td colspan="${COLS}">${n}</td></tr>`;
    if (S.loading && !S.data) {
      body.innerHTML = Array.from({ length: 6 }, () => `<tr class="abn-skel">${'<td><span></span></td>'.repeat(COLS)}</tr>`).join('');
      if (pager) pager.innerHTML = '';
      return;
    }
    if (S.error) {
      body.innerHTML = span(`<div class="abn-empty is-err"><p>${T('تعذّر تحميل السلات المتروكة.', 'Could not load abandoned checkouts.')}</p><button type="button" class="btn btn-outline btn-sm" data-abn-retry>${T('إعادة المحاولة', 'Retry')}</button></div>`);
      return;
    }
    const rows = S.data?.rows || [];
    if (!rows.length) {
      const msg = S.q ? T('لا توجد نتائج لهذا البحث.', 'No results for this search.')
        : S.view === 'mine' ? T('لا توجد سلات متروكة مسندة إليك الآن.', 'No abandoned checkouts are assigned to you right now.')
          : S.view === 'open' ? T('لا توجد سلات قيد المتابعة حاليًا.', 'No checkouts in follow-up right now.')
            : T('لا توجد سلات هنا.', 'Nothing here.');
      body.innerHTML = span(`<div class="abn-empty">${ICON.cart}<p>${msg}</p></div>`);
      if (pager) pager.innerHTML = '';
      paintSelAll();
      return;
    }
    let lastDay = '', lastToday = false;
    body.innerHTML = rows.map(r => {
      const p = dayParts(r.shopifyCreatedAt);
      // The pink dashed line closes TODAY's carts only (owner, Dec 4, 2026): on the separator that follows them.
      const sep = p && p.key !== lastDay ? daySepHtml(p, lastToday && !p.today) : '';
      if (p) { lastDay = p.key; lastToday = !!p.today; }
      return sep + rowHtml(r);
    }).join('');
    if (pager) pager.innerHTML = pagerHtml(S.data.total || 0, S.data.page || 1, S.data.limit || S.limit);
    // A repaint (live update, 15 s tick) keeps an open items list attached to its new button.
    const op = document.getElementById('abn-ipop');
    if (op) { const b = document.querySelector(`[data-abn-items="${CSS.escape(op.dataset.id || '')}"]`); if (b) { b.classList.add('is-open'); b.setAttribute('aria-expanded', 'true'); } else closeItems(); }
    paintSelAll();
  }

  // ── Selection (checkbox per checkout, «select all» = this page) ──────────
  function pageIds() { return (S.data?.rows || []).map(r => r.id); }
  function paintSelAll() {
    const all = document.getElementById('abn-sel-all');
    if (all) {
      const ids = pageIds(), n = ids.filter(id => S.sel.has(id)).length;
      all.checked = !!ids.length && n === ids.length;
      all.indeterminate = n > 0 && n < ids.length;
      all.disabled = !ids.length;
    }
    paintBulk();
  }
  function setSel(id, on) {
    if (on) S.sel.add(id); else S.sel.delete(id);
    document.querySelectorAll(`#abn-list tr[data-abn-open="${CSS.escape(id)}"]`).forEach(tr => {
      tr.classList.toggle('is-sel', on);
      const cb = tr.querySelector('[data-abn-sel]'); if (cb) cb.checked = on;
    });
  }
  function clearSel() { S.sel.clear(); selAnchor = ''; paintList(); }
  // Shift+click (or Shift+Space) on a checkbox applies its new state to every row between it and the last one
  // clicked — on this page, in the table's order (owner, Dec 4, 2026). The `change` event carries no shiftKey,
  // so the key is read from the mousedown / keydown that caused it.
  let selAnchor = '', selShift = false;
  function toggleSel(id, on) {
    const ids = pageIds();
    const a = ids.indexOf(selAnchor), b = ids.indexOf(id);
    if (selShift && a >= 0 && b >= 0 && a !== b) ids.slice(Math.min(a, b), Math.max(a, b) + 1).forEach(x => setSel(x, on));
    else setSel(id, on);
    selAnchor = id; selShift = false;
    paintSelAll();
  }

  // ── Bulk follow-up status — the same route as the window, once per checkout ──
  // «طلب التواصل في وقت لاحق» is left out: it needs a time per customer (set it from the checkout window).
  // A checkout that already became an order is skipped (its follow-up is closed — the server refuses too).
  function openBulkStatus(ids) {
    if (!ids.length || typeof openModal !== 'function') return;
    const rows = (S.data?.rows || []).filter(r => ids.includes(r.id));
    const doneIds = new Set(rows.filter(r => r.state === 'recovered' || r.state === 'converted').map(r => r.id));
    const todo = ids.filter(id => !doneIds.has(id));
    if (!todo.length) { toastMsg(T('كل السلات المحددة أصبحت طلبات — لا متابعة لتغييرها.', 'Every selected checkout already became an order — there is no follow-up to change.'), true); return; }
    const choices = byImportance(STATUSES().filter(s => !s.system && s.code !== 'call-later'));
    const card = s => `<label class="abn-bst-opt"><input type="radio" name="abn-bst" value="${A(s.code)}"><span class="abn-bst-card">${statusChip(s.ar)}</span></label>`;
    const group = (label, list) => list.length ? `<div class="abn-bst-group">${E(label)}</div>${list.map(card).join('')}` : '';
    const sub = doneIds.size
      ? T(`ستُستثنى ${doneIds.size} سلة أصبحت طلبات.`, `${doneIds.size} checkout(s) that became orders will be skipped.`)
      : T('تُكتب الحالة وملاحظتك في مسار متابعة كل سلة.', 'The status and your note are written to each checkout’s follow-up trail.');
    openModal(`<div class="sp-asg" id="abn-bst">
      <div class="modal-head"><div><div class="sp-cmtwin-title">${E(T(`تغيير حالة المتابعة — ${todo.length} سلة`, `Change follow-up status — ${todo.length} checkouts`))}</div><div class="sp-cmtwin-sub">${E(sub)}</div></div>
        <button class="modal-x" type="button" onclick="closeModal()" aria-label="${A(T('إغلاق', 'Close'))}">${svg('<line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/>', 16, 2.2)}</button></div>
      <div class="abn-bst-list" role="radiogroup" aria-label="${A(T('الحالة', 'Status'))}">
        ${group(T('تبقى قيد المتابعة', 'Stays in follow-up'), choices.filter(s => !s.settled))}
        ${group(T('تُغلق السلة', 'Closes the checkout'), choices.filter(s => s.settled))}
      </div>
      <label class="abn-bst-note"><textarea id="abn-bst-note" maxlength="500" placeholder="${A(T('ملاحظة تُضاف لكل سلة (اختياري)', 'A note added to each checkout (optional)'))}"></textarea></label>
      <div class="abn-bst-hint">${E(T('«طلب التواصل في وقت لاحق» يُحدَّد من نافذة السلة لأنه يحتاج موعدًا لكل عميل.', '«Call later» is set from the checkout window — it needs a time for each customer.'))}</div>
      <div class="sp-asg-foot"><button type="button" class="btn btn-outline btn-sm" onclick="closeModal()">${T('إلغاء', 'Cancel')}</button>
        <button type="button" class="btn btn-primary btn-sm" id="abn-bst-save" disabled>${T('تحديث الحالة', 'Update status')}</button></div>
    </div>`, 'max-width:560px;padding:0;overflow:hidden');
    const box = document.getElementById('abn-bst');
    const save = document.getElementById('abn-bst-save');
    const picked = () => box?.querySelector('input[name="abn-bst"]:checked')?.value || '';
    box?.addEventListener('change', () => { if (save) save.disabled = !picked(); });
    save?.addEventListener('click', async () => {
      const code = picked();
      if (!code || save.disabled) return;
      const note = (document.getElementById('abn-bst-note')?.value || '').trim();
      save.disabled = true;
      let ok = 0; const failed = [], failedIds = [];
      for (const id of todo) {
        save.textContent = T(`جارٍ التحديث… ${ok + failed.length + 1}/${todo.length}`, `Updating… ${ok + failed.length + 1}/${todo.length}`);
        try { await api(`${API}/${encodeURIComponent(id)}/status`, { method: 'POST', body: JSON.stringify({ status: code, note }) }); ok++; }
        catch (e) { const r = rows.find(x => x.id === id); failedIds.push(id); failed.push(`#${r ? refOf(r) : id}: ${e.message || ''}`); }
      }
      if (typeof closeModal === 'function') closeModal();
      const label = statusLabel(code);
      if (failed.length) toastMsg(T(`حُدّثت ${ok} وتعذّر ${failed.length}: `, `Updated ${ok}, ${failed.length} failed: `) + failed.slice(0, 3).join(' · '), true);
      else toastMsg(T(`تم تحديث ${ok} سلة إلى «${label}»`, `${ok} checkouts set to «${label}»`));
      // Failed ones stay selected so they can be tried again.
      S.sel = new Set(failedIds); selAnchor = '';
      refreshCounts(true); load();
      if (S.detail && todo.includes(S.detail.id)) reloadDetail(S.detail.id);
    });
  }
  function paintBulk() {
    const slot = document.getElementById('abn-bulk');
    const field = document.getElementById('abn-field');
    if (!slot) return;
    const n = S.sel.size;
    field?.classList.toggle('has-bulk', !!n);
    if (!n) { slot.innerHTML = ''; return; }
    const total = (S.data?.rows || []).filter(r => S.sel.has(r.id)).reduce((s, r) => s + (Number(r.money?.total) || 0), 0);
    slot.innerHTML = `<div class="abn-bulk" role="region" aria-label="${A(T('إجراءات على السلات المحددة', 'Actions on the selected checkouts'))}">
      <span class="abn-bulk-n">${T(`${n} محددة`, `${n} selected`)}</span>
      ${total ? `<span class="abn-bulk-total">${money(total)}</span>` : ''}
      ${canReassign() ? `<button type="button" class="abn-bulk-btn" data-abn-assign-sel>${svg('<circle cx="9" cy="8" r="4"/><path d="M2 21a7 7 0 0114 0"/><path d="M19 8v6M16 11h6"/>', 13, 2)}<span>${T('إسناد', 'Assign')}</span></button>` : ''}
      <button type="button" class="abn-bulk-btn" data-abn-status-sel>${ICON.route}<span>${T('تغيير الحالة', 'Change status')}</span></button>
      <button type="button" class="abn-bulk-btn" data-abn-export="sel">${ICON.download}<span>${T('تصدير', 'Export')}</span></button>
      <button type="button" class="abn-bulk-x" data-abn-sel-clear title="${A(T('إلغاء التحديد', 'Clear selection'))}" aria-label="${A(T('إلغاء التحديد', 'Clear selection'))}">${svg('<line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/>', 14, 2.2)}</button>
    </div>`;
  }

  // ── Assign (one or many) — the orders tab's assign window, same look ──────
  function staffList() {
    return (typeof users !== 'undefined' && Array.isArray(users) ? users : [])
      .filter(u => u && u.role === 'staff' && u.isActive !== false && u.active !== false);
  }
  function openAssign(ids) {
    if (!canReassign()) { toastMsg(T('ليست لديك صلاحية إسناد السلات.', 'You are not allowed to assign checkouts.'), true); return; }
    const rows = (S.data?.rows || []).filter(r => ids.includes(r.id));
    if (!ids.length || typeof openModal !== 'function') return;
    const single = ids.length === 1 ? rows[0] : null;
    const cur = single ? String(single.assignedTo || '') : '';
    const openLoad = S.data?.assignmentCounts || {};
    const staff = staffList();
    const opts = staff.length ? staff.map(u => {
      const id = String(u._id);
      return `<label class="sp-asg-opt"><input type="radio" name="abn-asg-user" value="${A(id)}"${id === cur ? ' checked' : ''}>
        <span class="sp-asg-card">${avatar(u, 30)}<span class="sp-asg-name">${E(u.name || u.username)}${id === cur ? `<small>${T('الحالي', 'current')}</small>` : ''}</span>
        <span class="sp-asg-load" title="${A(T('السلات قيد المتابعة المُسندة إليه', 'Checkouts in follow-up assigned'))}">${T(`${Number(openLoad[id] || 0)} قيد المتابعة`, `${Number(openLoad[id] || 0)} in follow-up`)}</span></span></label>`;
    }).join('') : `<div class="sp-pk-empty">${T('لا يوجد موظفون نشطون للإسناد.', 'No active employees to assign.')}</div>`;
    const title = single ? T(`إسناد السلة #${refOf(single)}`, `Assign checkout #${refOf(single)}`) : T(`إسناد ${ids.length} سلة`, `Assign ${ids.length} checkouts`);
    const already = rows.filter(r => r.assignedTo).length;
    const sub = single ? `${T('المسؤول الحالي:', 'Current owner:')} <b>${E(single.assignedToName || T('بدون مسؤول', 'Unassigned'))}</b>`
      : T(`منها ${already} مسندة بالفعل — ستُنقل لمن تختاره.`, `${already} of them already have an owner — they move to the person you pick.`);
    openModal(`<div class="sp-asg" id="abn-asg">
      <div class="modal-head"><div><div class="sp-cmtwin-title">${E(title)}</div><div class="sp-cmtwin-sub">${sub}</div></div>
        <button class="modal-x" type="button" onclick="closeModal()" aria-label="${A(T('إغلاق', 'Close'))}">${svg('<line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/>', 16, 2.2)}</button></div>
      <div class="sp-asg-list" role="radiogroup" aria-label="${A(T('الموظف', 'Employee'))}">${opts}</div>
      <div class="sp-asg-foot"><button type="button" class="btn btn-outline btn-sm" onclick="closeModal()">${T('إلغاء', 'Cancel')}</button>
        <button type="button" class="btn btn-primary btn-sm" id="abn-asg-save" disabled>${T('إسناد', 'Assign')}</button></div>
    </div>`, 'max-width:460px;padding:0;overflow:hidden');
    const box = document.getElementById('abn-asg');
    const save = document.getElementById('abn-asg-save');
    const picked = () => box?.querySelector('input[name="abn-asg-user"]:checked')?.value || '';
    box?.addEventListener('change', () => { save.disabled = !picked() || (single && picked() === cur); });
    save?.addEventListener('click', async () => {
      const userId = picked();
      if (!userId) return;
      save.disabled = true; save.textContent = T('جارٍ الإسناد…', 'Assigning…');
      let ok = 0; const failed = [], failedIds = [];
      for (const id of ids) {
        try { await api(`${API}/${encodeURIComponent(id)}/reassign`, { method: 'POST', body: JSON.stringify({ userId }) }); ok++; }
        catch (e) { const r = rows.find(x => x.id === id); failedIds.push(id); failed.push(`#${r ? refOf(r) : id}: ${e.message || ''}`); }
      }
      if (typeof closeModal === 'function') closeModal();
      if (failed.length) toastMsg(T(`أُسندت ${ok} وتعذّر ${failed.length}: `, `Assigned ${ok}, ${failed.length} failed: `) + failed.slice(0, 3).join(' · '), true);
      else toastMsg(ids.length === 1 ? T('تم إسناد السلة', 'Checkout assigned') : T(`تم إسناد ${ok} سلة`, `${ok} checkouts assigned`));
      // Failed ones stay selected so they can be tried again.
      S.sel = new Set(failedIds);
      refreshCounts(true); load();
      if (S.detail && ids.includes(S.detail.id)) reloadDetail(S.detail.id);
    });
  }

  // ── Excel export — behind the app's export gate (data-export, else a manager code) ──
  async function exportXlsx(scope) {
    if (S.exporting) return;
    const ids = scope === 'sel' ? [...S.sel] : [];
    if (scope === 'sel' && !ids.length) return;
    S.exporting = true;
    try {
      if (typeof souliaRequireExcel === 'function' ? !(await souliaRequireExcel()) : !window.XLSX) return;
      const pr = periodRange();
      const qs = new URLSearchParams(ids.length ? { ids: ids.join(',') } : { view: S.view || 'open', ...(S.q ? { q: S.q } : {}),
        ...(S.kpi ? { kpi: KPI_SERVER[S.kpi], kpiFrom: pr.from.toISOString(), kpiTo: pr.to.toISOString() } : {}) });
      const data = await api(`${API}/export?${qs.toString()}`);
      const rows = data?.rows || [];
      if (!rows.length) { toastMsg(T('لا توجد سلات للتصدير.', 'Nothing to export.'), true); return; }
      const d = iso => { const t = Date.parse(iso || ''); return Number.isFinite(t) ? new Date(t).toLocaleString('en-GB', { timeZone: 'Africa/Cairo', dateStyle: 'short', timeStyle: 'short' }) : ''; };
      const stateAr = { open: 'قيد المتابعة', converting: 'جارٍ التحويل', closed: 'مُغلقة', recovered: 'أكمل العميل الطلب', converted: 'حُوّلت إلى طلب' };
      const header = ['رقم السلة', 'رقم Shopify', 'تاريخ السلة', 'العميل', 'الهاتف', 'البريد الإلكتروني', 'المحافظة', 'المدينة', 'العنوان',
        'الأصناف', 'عدد القطع', 'الإجمالي (EGP)', 'حالة السلة', 'حالة المتابعة', 'محاولات الاتصال', 'المسؤول', 'الطلب الناتج', 'رابط الاستكمال', 'آخر تحديث'];
      const body = rows.map(r => [
        refOf(r), shopifyNoOf(r), d(r.shopifyCreatedAt), r.client || '', r.phone || '', r.email || '',
        r.address?.province || '', r.address?.city || '', [r.address?.address1, r.address?.address2].filter(Boolean).join(' — '),
        (r.items || []).map(i => `${i.title}${i.variantTitle ? ' (' + i.variantTitle + ')' : ''} × ${i.qty}`).join(' | '),
        pieces(r.items), Number(r.money?.total) || 0, stateAr[r.state] || r.state || '', rowStatus(r), Number(r.followUp?.calls) || 0,
        r.assignedToName || r.followUp?.responsibleName || '', r.orderRef ? '#' + r.orderRef : '', r.recoveryUrl || '',
        d(r.followUp?.lastAt || r.shopifyUpdatedAt || r.shopifyCreatedAt),
      ]);
      const X = window.XLSX;
      const ws = X.utils.aoa_to_sheet([header, ...body]);
      ws['!cols'] = header.map((h, i) => ({ wch: [10, 16, 16, 22, 14, 24, 12, 14, 34, 48, 9, 12, 16, 22, 10, 16, 12, 40, 16][i] || 14 }));
      body.forEach((_, i) => { const c = ws[X.utils.encode_cell({ r: i + 1, c: 11 })]; if (c) c.z = '#,##0.00'; });
      const wb = X.utils.book_new();
      wb.Workbook = { Views: [{ RTL: true }] };
      X.utils.book_append_sheet(wb, ws, 'السلات المتروكة');
      const day = new Date().toISOString().slice(0, 10);
      // XLSX.writeFile is wrapped by the app: without «data-export» it asks for a manager code first.
      X.writeFile(wb, `السلات-المتروكة-${day}.xlsx`);
    } catch (e) { toastMsg(e.message || T('تعذّر التصدير.', 'Export failed.'), true); }
    finally { S.exporting = false; }
  }

  // ── Period figures: the orders tab's strip (head «<b>Today</b> · date» + calendar button, flat tiles) ──
  const PERIODS = { today: [0, 0], yesterday: [1, 1], last3: [2, 0], last7: [6, 0], last30: [29, 0] };
  const PERIOD_NAME = { today: ['اليوم', 'Today'], yesterday: ['أمس', 'Yesterday'], last3: ['آخر 3 أيام', 'Last 3 days'],
    last7: ['آخر 7 أيام', 'Last 7 days'], last30: ['آخر 30 يومًا', 'Last 30 days'], custom: ['فترة مخصصة', 'Custom range'] };
  const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const sod = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  /** [from, to) as local dates — the same calendar days the orders tab uses. */
  function periodRange() {
    const today = sod(new Date());
    if (S.period === 'custom' && S.pFrom && S.pTo) {
      const [fy, fm, fd] = S.pFrom.split('-').map(Number), [ty, tm, td] = S.pTo.split('-').map(Number);
      return { from: new Date(fy, fm - 1, fd), to: new Date(ty, tm - 1, td + 1) };
    }
    const [back, end] = PERIODS[S.period] || PERIODS.today;
    return { from: addDays(today, -back), to: addDays(today, 1 - end) };
  }
  function periodLabel() {
    const { from, to } = periodRange();
    const last = addDays(to, -1);
    const loc = en() ? 'en-GB' : 'ar-EG-u-nu-latn';
    const one = d => d.toLocaleDateString(loc, { weekday: 'long', day: 'numeric', month: 'long' });
    const short = d => d.toLocaleDateString(loc, { day: 'numeric', month: 'long' });
    const dates = ymd(from) === ymd(last) ? one(from) : `${short(from)} – ${short(last)}`;
    return S.period === 'custom' ? dates : `<b>${E(T(...PERIOD_NAME[S.period]))}</b> · ${E(dates)}`;
  }
  function openPeriod(btn) {
    if (!window.SouliaDateRange) return;
    const { from, to } = periodRange();
    SouliaDateRange.open(btn, {
      from: ymd(from), to: ymd(addDays(to, -1)), presets: ['today', 'yesterday', 'last3', 'last7', 'last30'],
      max: ymd(new Date()), allowPartial: false,
      onApply: (f, t) => {
        const now = new Date();
        const hit = Object.keys(PERIODS).find(k => { const r = SouliaDateRange.presets[k](now); return f === ymd(r[0]) && t === ymd(r[1]); });
        if (hit) S.period = hit; else { S.period = 'custom'; S.pFrom = f; S.pTo = t; }
        periodChanged();
      },
      onClear: () => { S.period = 'today'; periodChanged(); },
    });
  }
  // The tiles show placeholders until the new period's figures arrive (never the old period's under the new name).
  function periodChanged() { savePeriod(); if (S.data?.summary) S.data.summary.period = null; paintKpis(); load(); }
  const PERIOD_KEY = () => 'soulia_abn_period' + (typeof _myUserId === 'function' && _myUserId() ? '__u' + _myUserId() : '');
  function savePeriod() { try { localStorage.setItem(PERIOD_KEY(), JSON.stringify({ p: S.period, f: S.pFrom, t: S.pTo })); } catch (_) {} }
  function readPeriod() {
    try {
      const v = JSON.parse(localStorage.getItem(PERIOD_KEY()) || 'null');
      if (v && (PERIODS[v.p] || (v.p === 'custom' && v.f && v.t))) { S.period = v.p; S.pFrom = v.f || ''; S.pTo = v.t || ''; }
    } catch (_) {}
  }

  // ── Summary cards = the orders tab's cards (owner, Dec 4, 2026): buttons that filter the list to what they
  // count in the strip's period (server `kpi`, ⚠ same rule as `summary()`), hidden / shown from the page header's
  // ⋯ menu («إخفاء الملخص») — remembered per user, apart from the orders tab's choice.
  const KPI_KEY = 'soulia_abn_kpi_hidden';
  const KPI_SERVER = { listed: 'listed', open: 'open', recovered: 'recovered', rate: 'recovered' };
  const prefKey = () => (typeof _colsPrefKey === 'function' ? _colsPrefKey(KPI_KEY) : KPI_KEY);
  function kpiHidden() {
    const phone = () => { try { return matchMedia('(max-width:768px)').matches; } catch (_) { return false; } };
    try { const v = localStorage.getItem(prefKey()); return v === null ? phone() : v === '1'; } catch (_) { return phone(); }
  }
  function toggleKpis() {
    const hide = !kpiHidden();
    try { localStorage.setItem(prefKey(), hide ? '1' : '0'); } catch (_) {}
    paintKpis();
    return hide;
  }
  function setKpi(key) {
    if (!KPI_SERVER[key] || !S.data?.summary?.period) return;
    S.kpi = S.kpi === key ? '' : key;
    // Like the orders tab (a card switches to «all»): the card's own rule replaces the view's.
    if (S.kpi) S.view = 'all';
    S.page = 1; S.sel.clear();
    paintKpis(); paintViews(); load();
  }

  function paintKpis() {
    const el = document.getElementById('abn-kpis');
    if (!el) return;
    if (kpiHidden()) { el.hidden = true; el.innerHTML = ''; return; }
    el.hidden = false;
    const p = S.data?.summary?.period;
    const loading = !p;
    const ico = k => (typeof _spkIco === 'function' ? `<span class="spk-ic">${_spkIco(k)}</span>` : '');
    const tile = (key, cls, icon, label, value, sub, inner = '') => `<button type="button" class="spk-tile ${cls}${loading ? ' is-loading' : ''}${!loading && /^0%?$/.test(String(value)) ? ' is-zero' : ''}${S.kpi === key ? ' is-active' : ''}"
        data-abn-kpi="${key}" aria-pressed="${S.kpi === key}" ${loading ? 'disabled' : ''}>
        <div class="spk-tile-top"><span class="spk-lbl">${label}</span>${ico(icon)}</div>
        <div class="spk-val"><bdi>${loading ? '<span class="ss-skeleton spk-loading-value" aria-hidden="true"></span>' : value}</bdi></div>
        <div class="spk-sub">${loading ? '<span class="ss-skeleton spk-loading-sub" aria-hidden="true"></span>' : sub}</div>${loading ? '' : inner}
      </button>`;
    const worth = v => T(`بقيمة <bdi>${num(v)}</bdi> جنيه`, `worth <bdi>${num(v)}</bdi> EGP`);
    el.innerHTML = `<div class="spk-head">
        <span class="spk-range">${periodLabel()}</span>
        <div class="spk-actions"><div class="spk-period"><button type="button" class="spk-icon-btn${S.period !== 'today' ? ' is-set' : ''}" id="abn-period-btn" data-abn-period
          title="${A(T('اختيار الفترة: ', 'Pick the period: ') + T(...PERIOD_NAME[S.period]))}" aria-label="${A(T('اختيار الفترة: ', 'Pick the period: ') + T(...PERIOD_NAME[S.period]))}" aria-haspopup="dialog">${svg('<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>', 16)}</button></div>
          ${canShareReport() ? `<button type="button" class="spk-report-btn abn-report-btn" onclick="SouliaAbandoned.openReport()" ${loading ? 'disabled' : ''} title="${A(T('تقرير السلات المتروكة', 'Abandoned checkouts report'))}">
            ${svg('<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.6"/><path d="M21 15l-5-5L5 21"/>', 14)}<span>${E(T('تقرير', 'Report'))}</span></button>` : ''}</div>
      </div>
      <div class="spk-grid abn-kpi-grid">
      ${tile('listed', 'is-received', 'received', T('السلات المتروكة', 'Abandoned checkouts'), p ? num(p.listed) : '', p ? worth(p.value) : '')}
      ${tile('open', 'is-followup', 'followup', T('قيد المتابعة', 'In follow-up'), p ? num(p.open) : '', p ? worth(p.openValue) : '')}
      ${tile('recovered', 'is-confirmed', 'confirmed', T('المُستعادة', 'Recovered'), p ? num(p.recovered) : '', p ? worth(p.recoveredValue) : '')}
      ${tile('rate', 'is-rate', 'rate', T('نسبة الاستعادة', 'Recovery rate'), p ? `${p.rate}%` : '', p ? T(`من <bdi>${num(p.listed)}</bdi> سلة`, `of <bdi>${num(p.listed)}</bdi> checkouts`) : '',
        /* A share of one total — the orders tab's single-hue meter. */
        `<div class="spk-meter" aria-hidden="true"><i style="width:${Math.max(0, Math.min(100, Number(p?.rate) || 0))}%"></i></div>`)}
    </div>`;
  }

  // ── Report: image + text (owner, Dec 4, 2026) ──
  // The orders tab's report, rebuilt for the carts and drawn in the page's pink: the same window,
  // «تحميل الصورة» / «مشاركة» / «نسخ النص», the same author stamp. Figures = the strip's period
  // (`summary.period` from the server), never recounted here. ⚠ Same share rule as the orders report
  // (`_spRepCanShare`: admin, or a report range + «shopify-reports-share»).
  const canShareReport = () => can() && (typeof _spRepCanShare === 'function' ? _spRepCanShare() : admin());
  const R = { stats: null, canvas: null, file: null };
  function reportStats() {
    const p = S.data?.summary?.period;
    if (!p) return null;
    const { from, to } = periodRange();
    const days = Math.round((Date.UTC(to.getFullYear(), to.getMonth(), to.getDate()) - Date.UTC(from.getFullYear(), from.getMonth(), from.getDate())) / 86400000);
    const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
    return {
      period: S.period, from, to, days,
      listed: p.listed || 0, value: r2(p.value), open: p.open || 0, openValue: r2(p.openValue),
      recovered: p.recovered || 0, recoveredValue: r2(p.recoveredValue), closed: p.closed || 0,
      closedValue: Math.max(0, r2((p.value || 0) - (p.openValue || 0) - (p.recoveredValue || 0))),
      rate: p.listed ? p.rate : null,
    };
  }
  function reportTitle(s) {
    if (s.days === 1) return T('تقرير السلات المتروكة اليومي', 'Daily Abandoned Checkouts Report');
    if (s.period === 'custom') return T('تقرير السلات المتروكة', 'Abandoned Checkouts Report');
    return T('تقرير السلات المتروكة — ', 'Abandoned Checkouts Report — ') + T(...PERIOD_NAME[s.period]);
  }
  const dmy = d => `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`;
  const reportDate = s => (s.days === 1 ? dmy(s.from) : `${dmy(s.from)} – ${dmy(addDays(s.to, -1))}`);
  const dateLine = s => `${T(s.days === 1 ? 'التاريخ' : 'الفترة', s.days === 1 ? 'Date' : 'Period')}: ${reportDate(s)}`;
  const egp = v => T(`${num(v)} جنيه`, `${num(v)} EGP`);
  function stamp() {
    const n = new Date();
    const u = typeof currentUser !== 'undefined' && currentUser ? currentUser : null;
    const who = String(u?.name || u?.username || '').trim();
    const hm = `${String(n.getHours()).padStart(2, '0')}:${String(n.getMinutes()).padStart(2, '0')}`;
    return `${T('أُنشئ', 'Generated')} ${dmy(n)} · ${hm}${who ? ` · ${T('بواسطة', 'by')} ${who}` : ''}`;
  }
  function reportText(s) {
    return [
      `🛒 ${reportTitle(s)}`,
      `📅 ${dateLine(s)}`,
      '',
      `🛒 ${T('السلات المتروكة', 'Abandoned checkouts')}: ${num(s.listed)} — ${egp(s.value)}`,
      '',
      `✅ ${T('المُستعادة', 'Recovered')}: ${num(s.recovered)} — ${egp(s.recoveredValue)}`,
      `🔄 ${T('قيد المتابعة', 'In follow-up')}: ${num(s.open)} — ${egp(s.openValue)}`,
      `🔒 ${T('أُغلقت دون استعادة', 'Closed, not recovered')}: ${num(s.closed)}`,
      '',
      `📊 ${T('نسبة الاستعادة', 'Recovery rate')}: ${s.rate == null ? '—' : s.rate + '%'}`,
      '',
      `👤 ${stamp()}`,
    ].join('\n');
  }
  let logoImg = null;
  const loadLogo = () => logoImg || (logoImg = new Promise(res => {
    const im = new Image(); im.onload = () => res(im); im.onerror = () => res(null); im.src = '/soulia-logo.svg';
  }));
  async function drawReport(s) {
    const rtl = !en();
    const FONT = rtl ? "'Cairo','Inter',sans-serif" : "'Inter','Cairo',sans-serif";
    try {
      await Promise.all(['400', '600', '700'].flatMap(w => [`${w} 40px Cairo`, `${w} 40px Inter`]).map(f => document.fonts.load(f).catch(() => {})));
    } catch (_) {}
    const logo = await loadLogo();
    // Pink is the ONE accent (top band, SOULIA, the lead tile, the rate meter): #DB2777 figures, #BE185D small text.
    const PINK = '#DB2777', PINK_INK = '#BE185D', PINK_SOFT = '#FCE7F3';
    // Everything else is neutral grey.
    const INK = '#16181b', LABEL = '#4b5157', MUTED = '#6b7178', FAINT = '#9aa0a6', SURFACE = '#f4f5f6', LINE = '#e3e6e9', TRACK = '#eceef0';
    const W = 1080, P = 72, GAP = 24, LEAD_H = 230, TILE_H = 208, RATE_H = 216;
    const H = P + 64 + 34 + 66 + 46 + 40 + LEAD_H + GAP + TILE_H * 2 + GAP + GAP + RATE_H + 52 + 30 + P;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const x = c.getContext('2d');
    x.direction = rtl ? 'rtl' : 'ltr';
    const X = (lx, w) => (rtl ? W - lx - (w || 0) : lx);
    const font = (wt, px) => { x.font = `${wt} ${px}px ${FONT}`; };
    const text = (str, lx, y, align) => { x.textAlign = align || 'start'; x.fillText(str, X(lx), y); };
    const rrect = (lx, y, w, h, r, fill, stroke) => {
      x.beginPath(); x.roundRect(X(lx, w), y, w, h, r);
      if (fill) { x.fillStyle = fill; x.fill(); }
      if (stroke) { x.strokeStyle = stroke; x.lineWidth = 2; x.stroke(); }
    };
    x.fillStyle = '#ffffff'; x.fillRect(0, 0, W, H);
    // A pink band along the top edge names the report type before anything is read.
    x.fillStyle = PINK; x.fillRect(0, 0, W, 12);
    x.textBaseline = 'alphabetic';

    let y = P;
    if (logo) x.drawImage(logo, X(P, 64), y, 64, 64);
    x.fillStyle = PINK_INK; font(700, 30);
    text('SOULIA', P + (logo ? 82 : 0), y + 43);
    y += 64 + 34;
    x.fillStyle = INK; font(700, 54);
    text(reportTitle(s), P, y + 50);
    y += 66;
    x.fillStyle = MUTED; font(400, 30);
    text(dateLine(s), P, y + 30);
    y += 46 + 40;

    const full = W - P * 2;
    // Abandoned checkouts — the lead figure, on the page's pink.
    rrect(P, y, full, LEAD_H, 28, PINK_SOFT);
    x.fillStyle = PINK_INK; font(600, 32);
    text(T('السلات المتروكة', 'Abandoned checkouts'), P + 40, y + 70);
    x.fillStyle = PINK; font(700, 104);
    text(num(s.listed), P + 40, y + 180);
    x.fillStyle = PINK_INK; font(600, 30);
    text(T('بقيمة', 'Worth'), P + full - 40, y + 130, 'end');
    font(700, 40);
    text(egp(s.value), P + full - 40, y + 180, 'end');
    y += LEAD_H + GAP;

    // Outcomes — neutral (owner, Dec 4, 2026: pink is the ONE colour; green / blue / grey tints read as noise).
    // Recovered takes the row; follow-up and closed share the next. Each states its value.
    const tile = (lx, ty, tw, label, value, sub) => {
      rrect(lx, ty, tw, TILE_H, 24, SURFACE);
      x.fillStyle = LABEL; font(600, 30); text(label, lx + 40, ty + 69);
      x.fillStyle = INK; font(700, 78); text(value, lx + 40, ty + 160);
      if (sub) { x.fillStyle = MUTED; font(400, 26); text(sub, lx + 40, ty + 194); }
    };
    tile(P, y, full, T('المُستعادة', 'Recovered'), num(s.recovered), '');
    x.fillStyle = MUTED; font(400, 28);
    text(T('أصبحت طلبات بقيمة', 'Became orders worth'), P + full - 40, y + 112, 'end');
    x.fillStyle = INK; font(700, 34);
    text(egp(s.recoveredValue), P + full - 40, y + 160, 'end');
    y += TILE_H + GAP;
    const tw = (full - GAP) / 2;
    tile(P, y, tw, T('قيد المتابعة', 'In follow-up'), num(s.open), T('بقيمة ', 'Worth ') + egp(s.openValue));
    tile(P + tw + GAP, y, tw, T('أُغلقت دون استعادة', 'Closed, not recovered'), num(s.closed), T('بقيمة ', 'Worth ') + egp(s.closedValue));
    y += TILE_H + GAP + GAP;

    // Recovery rate: neutral box, the meter's fill is the only pink in it.
    rrect(P, y, full, RATE_H, 28, '#ffffff', LINE);
    x.fillStyle = LABEL; font(600, 32);
    text(T('نسبة الاستعادة', 'Recovery rate'), P + 40, y + 66);
    x.fillStyle = INK; font(700, 84);
    text(s.rate == null ? '—' : `${s.rate}%`, W - P - 40, y + 98, 'end');
    const mx = P + 40, mw = full - 80, my = y + 140;
    rrect(mx, my, mw, 16, 8, TRACK);
    if (s.rate) rrect(mx, my, Math.max(16, mw * Math.min(100, s.rate) / 100), 16, 8, PINK);
    x.fillStyle = MUTED; font(400, 26);
    text(T(`مُستعادة ${num(s.recovered)} من ${num(s.listed)} سلة`, `${num(s.recovered)} of ${num(s.listed)} checkouts recovered`), P + 40, y + 196);
    y += RATE_H;

    y += 52;
    x.strokeStyle = LINE; x.lineWidth = 2;
    x.beginPath(); x.moveTo(P, y - 22); x.lineTo(W - P, y - 22); x.stroke();
    x.fillStyle = FAINT; font(400, 24);
    const st = stamp();
    text(st, P, y + 16);
    if (x.measureText(st).width < W - P * 2 - 140) text('SOULIA', W - P, y + 16, 'end');
    return c;
  }
  function reportFileName(s) {
    const prefix = { yesterday: '', last3: '3d-', last7: '7d-', last30: '30d-' }[s.period] || '';
    const end = s.days > 1 ? '-to-' + ymd(addDays(s.to, -1)) : '';
    return `soulia-abandoned-${prefix}${ymd(s.from)}${end}.png`;
  }
  function shareGuard() {
    if (canShareReport()) return true;
    toastMsg(T('ليست لديك صلاحية تحميل التقرير أو مشاركته', 'You do not have permission to download or share the report'), true);
    return false;
  }
  async function openReport() {
    if (!shareGuard()) return;
    const s = reportStats();
    if (!s) { toastMsg(T('انتظر حتى تكتمل أرقام الفترة.', 'Wait until the period figures have loaded.'), true); return; }
    if (typeof openModal !== 'function') return;
    R.stats = s; R.canvas = null; R.file = null;
    const title = T('تقرير السلات المتروكة', 'Abandoned checkouts report');
    openModal(`
      <div class="modal-head">
        <h3 style="margin:0">${E(title)} · <span class="spk-rep-period abn-rep-period">${E(T(...PERIOD_NAME[s.period]))}</span></h3>
        <button class="modal-x" type="button" onclick="closeModal()" aria-label="${A(T('إغلاق', 'Close'))}">&times;</button>
      </div>
      <div class="spk-rep-prev" id="abn-rep-prev"><div class="spk-rep-skel"></div></div>
      <div class="spk-rep-actions abn-rep-actions">
        <button type="button" class="btn btn-primary" id="abn-rep-dl" onclick="SouliaAbandoned.reportDownload()" disabled>${E(T('تحميل الصورة', 'Download image'))}</button>
        <button type="button" class="btn btn-outline" id="abn-rep-share" onclick="SouliaAbandoned.reportShare()" disabled>${E(T('مشاركة', 'Share'))}</button>
        <button type="button" class="btn btn-outline" onclick="SouliaAbandoned.reportCopy()">${E(T('نسخ النص', 'Copy text'))}</button>
      </div>`, 'max-width:460px');
    try {
      const c = await drawReport(s);
      if (R.stats !== s) return;                 // a newer report replaced this one
      R.canvas = c;
      const prev = document.getElementById('abn-rep-prev');
      if (prev) prev.innerHTML = `<img src="${c.toDataURL('image/png')}" alt="${A(title)}">`;
      const dl = document.getElementById('abn-rep-dl'); if (dl) dl.disabled = false;
      // Prepared before the click so native sharing keeps the user's gesture.
      const b = await new Promise(res => c.toBlob(res, 'image/png'));
      if (R.stats !== s) return;
      R.file = b ? new File([b], reportFileName(s), { type: 'image/png' }) : null;
      const sh = document.getElementById('abn-rep-share'); if (sh) sh.disabled = false;
    } catch (e) {
      console.error('abandoned report draw failed', e);
      const prev = document.getElementById('abn-rep-prev');
      if (prev) prev.innerHTML = `<div class="spk-warn" style="padding:24px">${E(T('تعذّر إنشاء الصورة', 'Could not create the image'))}</div>`;
    }
  }
  async function reportDownload() {
    if (!shareGuard() || !R.canvas) return;
    try {
      const b = await new Promise((res, rej) => R.canvas.toBlob(v => (v ? res(v) : rej(new Error('blob'))), 'image/png'));
      const url = URL.createObjectURL(b);
      const a = document.createElement('a');
      a.href = url; a.download = reportFileName(R.stats);
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      toastMsg(T('تم تحميل التقرير', 'Report downloaded'));
    } catch (_) { toastMsg(T('تعذّر إنشاء الصورة', 'Could not create the image'), true); }
  }
  async function reportCopy() {
    if (!shareGuard()) return;
    const s = R.stats || reportStats();
    if (!s) return;
    const txt = reportText(s);
    const ok = typeof _copyTextWithFallback === 'function' ? await _copyTextWithFallback(txt)
      : await navigator.clipboard?.writeText(txt).then(() => true, () => false);
    toastMsg(ok ? T('تم نسخ التقرير', 'Report copied') : T('تعذّر النسخ', 'Could not copy'), !ok);
  }
  async function reportShare() {
    if (!shareGuard() || !R.stats || !R.canvas) return;
    try {
      if (typeof navigator.share !== 'function') { await reportCopy(); return; }
      const data = { text: reportText(R.stats) };
      if (R.file && navigator.canShare?.({ files: [R.file] })) data.files = [R.file];
      await navigator.share(data);
    } catch (e) { if (e && e.name !== 'AbortError') toastMsg(T('تعذّر إنشاء الصورة', 'Could not create the image'), true); }
  }

  function paintStatus() {
    const el = document.getElementById('abn-status');
    if (!el) return;
    const st = S.status;
    const note = (msg, warn) => `<div class="abn-banner${warn ? '' : ' is-quiet'}">${ICON.warn}<span>${msg}</span></div>`;
    if (!st) el.innerHTML = '';
    else if (!st.configured) el.innerHTML = note(T('ربط Shopify غير مضبوط — أضف بيانات المتجر من الإعدادات ← التكاملات ← Shopify.', 'Shopify is not connected — add the store details in Settings → Integrations → Shopify.'), true);
    else if (st.lastError === 'permission') el.innerHTML = note(T('رفض Shopify قراءة السلات المتروكة. أضف صلاحية «read_orders» لتطبيق Shopify المتصل.', 'Shopify refused to list abandoned checkouts. Give the connected Shopify app the «read_orders» permission.'), true);
    else if (st.lastError) el.innerHTML = note(T('تعذّرت آخر قراءة من Shopify، وستُعاد المحاولة تلقائيًا.', 'The last read from Shopify failed; it will retry automatically.'));
    else el.innerHTML = '';
    const kp = document.getElementById('abn-kpis');
    if (kp && st?.lastRunAt) kp.title = T('آخر قراءة من Shopify: ', 'Last read from Shopify: ') + fullTime(st.lastRunAt);
  }

  async function load() {
    if (!can()) return;
    const id = ++S.reqId;
    S.loading = true; S.error = '';
    paintList();
    try {
      const pr = periodRange();
      const qs = new URLSearchParams({ view: S.view, page: String(S.page), limit: String(S.limit), kpiFrom: pr.from.toISOString(), kpiTo: pr.to.toISOString() });
      if (S.q) qs.set('q', S.q);
      if (S.kpi) qs.set('kpi', KPI_SERVER[S.kpi]);
      const data = await api(`${API}?${qs.toString()}`);
      if (id !== S.reqId) return;
      S.data = data; S.counts = data.counts; countsAt = Date.now();
      paintBadge(); paintViews(); paintKpis();
    } catch (e) {
      if (id !== S.reqId) return;
      S.error = e.message || 'error';
    } finally {
      if (id === S.reqId) { S.loading = false; paintList(); }
    }
  }
  async function loadStatus() {
    try { S.status = await api(API + '/status', { background: true }); paintStatus(); } catch (_) { /* quiet */ }
  }
  function enter() {
    if (!can()) return;
    if (S.view == null) S.view = admin() ? 'open' : 'mine';
    if (!S.periodRead) { S.periodRead = true; readPeriod(); }
    shell(); paintStatus(); load(); loadStatus();
  }

  // ── The window — the Shopify order window's frame with the checkout's data ─
  const peekReady = () => typeof _spPeekAttachDrag === 'function' && typeof closeSpOrderPeek === 'function' && typeof _spPeekKey === 'function';
  async function waitPeek() {
    for (let i = 0; i < 60 && !peekReady(); i++) await new Promise(r => setTimeout(r, 100));
    return peekReady();
  }
  const panel = () => document.querySelector('#sp-peek .sp-peek');
  const isOpenFor = id => { const p = panel(); const ov = document.getElementById('sp-peek'); return !!p && !ov?._closing && p.dataset.order === 'abn:' + id; };

  function frame() {
    let ov = document.getElementById('sp-peek');
    if (ov && ov._closing) ov._closing = false;
    if (!ov) {
      try { _spPeekReturnFocus = document.activeElement; } catch (_) {}
      ov = document.createElement('div');
      ov.id = 'sp-peek';
      ov.className = 'sp-peek-overlay';
      ov.innerHTML = '<aside class="sp-peek" role="dialog" aria-modal="true" aria-labelledby="sp-pk-title" tabindex="-1"></aside>';
      ov.addEventListener('mousedown', e => { if (e.target === ov) closeSpOrderPeek(); });
      document.body.appendChild(ov);
      _spPeekAttachDrag(ov);
    }
    ov._resetDrag?.();
    document.addEventListener('keydown', _spPeekKey, true);
    ov.setAttribute('dir', document.dir || 'rtl');
    try { _spPeekId = null; } catch (_) {}
    return ov;
  }

  async function openDetail(id) {
    if (!can() || !id) return;
    if (!(await waitPeek())) { toastMsg(T('افتح صفحة طلبات Shopify أولًا', 'Open the Shopify orders page first'), true); return; }
    const ov = frame();
    S.detailId = String(id); S.pick = '';
    S.detail = (S.data?.rows || []).find(r => r.id === String(id)) || null;
    paintDetail(true);
    requestAnimationFrame(() => { ov.classList.add('is-open'); panel()?.focus({ preventScroll: true }); });
    await reloadDetail(String(id), true);
  }
  async function reloadDetail(id, fresh) {
    try {
      const d = await api(`${API}/${encodeURIComponent(id)}`);
      if (S.detailId !== id || !isOpenFor(id)) return;
      S.detail = d; paintDetail(fresh);
    } catch (e) {
      if (S.detailId === id && fresh && !S.detail) toastMsg(e.message, true);
    }
  }

  function trailHtml(f) {
    const comments = (Array.isArray(f.comments) ? f.comments : []).slice().sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0));
    return comments.map(c => {
      const u = typeof _fuCommentAuthor === 'function' ? _fuCommentAuthor(c) : { name: c.authorName };
      const isCall = c.kind === 'call';
      const outcome = c.callOutcome === 'answered' ? T('رد', 'answered') : T('لم يرد', 'no answer');
      const body = isCall
        ? `<span class="sp-pk-call ${c.callOutcome === 'answered' ? 'is-ok' : 'is-bad'}">${T(`محاولة اتصال ${c.callAttemptNo || 0}`, `Call attempt ${c.callAttemptNo || 0}`)} — ${outcome}</span>`
        : `<div class="sp-pk-txt" dir="auto">${typeof _fuCommentDisplayHtml === 'function' ? _fuCommentDisplayHtml(c.text, true) : E(c.text)}</div>`;
      const who = typeof _fuNameHtml === 'function' ? _fuNameHtml(u) : E(u.name);
      return `<li class="sp-pk-tl"><span class="sp-pk-tl-av">${avatar(u, 24)}</span><div class="sp-pk-tl-b">
        <div class="sp-pk-tl-top"><span class="cmt-who"><b>${who}</b>${typeof cmtJobTitleHtml === 'function' ? cmtJobTitleHtml(u) : ''}</span><time title="${A(fullTime(c.createdAt))}">${E(ago(c.createdAt))}</time></div>${body}</div></li>`;
    }).join('');
  }

  /**
   * Every selectable status (system ones excluded) in ONE dropdown (owner, Dec 4, 2026) — one route:
   * POST …/:id/status. Our own list, not a <select>: the app turns selects into a flat list, which lost the groups.
   * Two groups: the statuses that keep the cart in follow-up, and — marked with a lock and «تُغلق» — those that
   * close it. «طلب التواصل في وقت لاحق» opens the orders' «تأجيل التواصل» window for a contact time.
   */
  // Statuses in the order they are used (owner, Dec 4, 2026): the outcome of a call first, «not contacted yet»
  // (a reset) last; among the closing ones the real outcomes before the housekeeping ones. Display order only.
  const STATUS_ORDER = ['no-answer', 'link-sent', 'call-later', 'will-complete', 'hesitant', 'new',
    'not-interested', 'wrong-number', 'duplicate', 'expired'];
  const byImportance = list => list.slice().sort((a, b) => {
    const i = STATUS_ORDER.indexOf(a.code), j = STATUS_ORDER.indexOf(b.code);
    return (i < 0 ? 99 : i) - (j < 0 ? 99 : j);
  });
  const LOCK = () => svg('<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 018 0v3"/>', 13, 2);
  const CLOCK = () => svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', 13, 2);
  // ── Smooth status changes (owner, Dec 4, 2026: «بدون حدّية، بسلاسة ونعومة») ──
  // Opening the list, picking, «تطبيق» and «تراجع» repaint ONLY the picker, in place — the window around it stays
  // still (a full rebuild made every click jump). Each step has a short motion; none under «reduce motion».
  const calm = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const settle = el => el?.addEventListener('animationend', () => el.classList.remove('is-enter', 'is-swap', 'is-updated'), { once: true });
  function repaintPick() {
    const old = document.querySelector('#sp-peek .abn-pick'), d = S.detail;
    if (!old || !d) { paintDetail(false, true); return null; }
    const note = document.getElementById('abn-pick-note')?.value || '';
    const hadApply = !!old.querySelector('.abn-pick-apply'), hadHint = !!old.querySelector('.abn-hint.is-close');
    const prevLabel = old.querySelector('.abn-dd-btn .abn-dd-l')?.textContent;
    const tpl = document.createElement('div');
    tpl.innerHTML = pickerHtml(d).trim();
    const fresh = tpl.firstElementChild;
    old.replaceWith(fresh);
    const box = document.getElementById('abn-pick-note'); if (box && note) box.value = note;
    if (!calm()) {
      const apply = fresh.querySelector('.abn-pick-apply');
      if (apply && !hadApply) { apply.classList.add('is-enter'); settle(apply); }
      const hint = fresh.querySelector('.abn-hint.is-close');
      if (hint && !hadHint) { hint.classList.add('is-enter'); settle(hint); }
      const lbl = fresh.querySelector('.abn-dd-btn .abn-dd-l');
      if (lbl && prevLabel != null && lbl.textContent !== prevLabel) { lbl.classList.add('is-swap'); settle(lbl); }
    }
    const p = panel(); if (p) p._abnHtml = peekHtml(d);   // the window's cache matches the DOM again
    if (S.ddOpen) placeDd();
    return fresh;
  }
  function openDd() {
    S.ddOpen = true;
    const pop = repaintPick()?.querySelector('.abn-dd-pop');
    if (pop && !calm()) { pop.classList.add('is-enter'); settle(pop); }
    document.querySelector('#sp-peek .abn-dd-o.is-on, #sp-peek .abn-dd-o')?.focus({ preventScroll: true });
  }
  let ddClosing = false;
  async function closeDd(then) {
    if (ddClosing) return;
    const pop = document.querySelector('#sp-peek .abn-dd-pop');
    if (pop && !pop.hidden && !calm()) {
      ddClosing = true;
      pop.classList.add('is-leave');
      document.querySelector('#sp-peek [data-abn-dd]')?.setAttribute('aria-expanded', 'false');
      await sleep(120);
      ddClosing = false;
    }
    S.ddOpen = false;
    repaintPick();
    if (typeof then === 'function') then();
  }
  async function foldApply() {
    const row = document.querySelector('#sp-peek .abn-pick-apply');
    const hint = document.querySelector('#sp-peek .abn-pick .abn-hint.is-close');
    if (calm() || !row) return;
    row.classList.add('is-leave'); hint?.classList.add('is-leave');
    await sleep(180);
  }
  function flashUpdated() {
    if (calm()) return;
    document.querySelectorAll('#sp-peek .abn-dd-btn, #sp-peek .sp-pk-head .abn-st, #sp-peek .sp-pk-sec-h .abn-st')
      .forEach(el => { el.classList.add('is-updated'); settle(el); });
  }

  /** The status list opens where it fits: as wide as its field, down when there is room, else up, and never
   *  taller than the space the window leaves it (the panel body scrolls and clipped it — owner, Dec 4, 2026). */
  function placeDd() {
    const pop = document.querySelector('#sp-peek .abn-dd-pop'), btn = document.querySelector('#sp-peek [data-abn-dd]');
    if (!pop || pop.hidden || !btn) return;
    pop.classList.remove('is-up'); pop.style.maxHeight = '';
    const b = btn.getBoundingClientRect();
    let top = 0, bottom = window.innerHeight;
    for (let el = btn.parentElement; el && el !== document.body; el = el.parentElement) {
      if (/(auto|scroll|hidden)/.test(getComputedStyle(el).overflowY)) {
        const r = el.getBoundingClientRect(); top = Math.max(0, r.top); bottom = Math.min(window.innerHeight, r.bottom); break;
      }
    }
    const below = bottom - b.bottom - 10, above = b.top - top - 10, need = pop.scrollHeight;
    const up = below < Math.min(need, 280) && above > below;
    pop.classList.toggle('is-up', up);
    pop.style.maxHeight = `${Math.max(150, Math.min(need, up ? above : below))}px`;
  }
  /** The status list itself — the cart window AND the follow-ups page draw it from here (one list, two places).
   *  `pickAttr` names the click attribute, so each place handles its own clicks. */
  const toneDot = v => `<i class="abn-tone-dot" data-tone="${statusTone(v)}"></i>`;
  function statusListHtml(value, current, pickAttr) {
    const list = byImportance(STATUSES().filter(s => !s.system));
    const item = s => `<button type="button" role="option" class="abn-dd-o${s.settled ? ' is-close' : ''}${s.ar === value ? ' is-on' : ''}" aria-selected="${s.ar === value}" ${pickAttr}="${A(s.code)}">
        ${toneDot(s.ar)}<span class="abn-dd-l">${E(en() ? s.en : s.ar)}</span>${s.code === 'call-later' ? `<span class="abn-dd-tag is-time">${CLOCK()}${T('يُحدَّد موعد', 'pick a time')}</span>` : ''}${s.settled ? `<span class="abn-dd-tag">${T('تُغلق', 'closes')}</span>` : ''}${s.ar === current ? `<span class="abn-dd-cur">${T('الحالية', 'current')}</span>` : ''}</button>`;
    return `<div class="abn-dd-g">${T('تبقى السلة قيد المتابعة', 'Keeps the checkout in follow-up')}</div>
            ${list.filter(s => !s.settled).map(item).join('')}
            <div class="abn-dd-g is-close">${LOCK()}${T('تُغلق المتابعة وتخرج السلة من القائمة', 'Closes the follow-up — the cart leaves the list')}</div>
            ${list.filter(s => s.settled).map(item).join('')}`;
  }
  /** Note + «تطبيق» (+ the closing warning) shown once a new status is picked — same in both places. */
  function applyRowHtml(chosen, busy, saveAttr, cancelAttr, noteId) {
    if (!chosen) return '';
    return `<div class="abn-pick-apply">
        <input type="text" id="${noteId}" maxlength="500" dir="auto" placeholder="${A(T('ملاحظة مع الحالة (اختياري)', 'Note with the status (optional)'))}">
        <button type="button" class="abn-apply${chosen.settled ? ' is-close' : ''}" ${saveAttr} ${busy ? 'disabled' : ''}>${chosen.settled ? `${LOCK()}${T('تطبيق وإغلاق المتابعة', 'Apply and close')}` : T('تطبيق', 'Apply')}</button>
        <button type="button" class="abn-apply-cancel" ${cancelAttr}>${T('تراجع', 'Undo')}</button>
      </div>${chosen.settled ? `<p class="abn-hint is-close">${LOCK()}${T('ستُغلق المتابعة وتخرج السلة من قائمة «قيد المتابعة»، ويُعيدها إليها اختيار أي حالة متابعة لاحقًا.', 'The follow-up closes and the cart leaves the follow-up list; choosing a follow-up status later brings it back.')}</p>` : ''}`;
  }
  function pickerHtml(d) {
    const current = d.followUpDoc?.status || '';
    const chosen = S.pick && statusOf(S.pick);
    const value = S.pick || current;
    const cur = statusOf(value);
    const dot = toneDot;
    return `<div class="abn-pick${chosen?.settled ? ' is-closing' : ''}" role="group" aria-label="${A(T('تغيير حالة المتابعة', 'Change follow-up status'))}">
      <span class="abn-pick-h">${T('تغيير الحالة', 'Change status')}</span>
      <div class="abn-pick-row">
        <div class="abn-dd">
          <button type="button" class="abn-dd-btn${cur?.settled ? ' is-close' : ''}" data-abn-dd aria-haspopup="listbox" aria-expanded="${!!S.ddOpen}" ${S.busy ? 'disabled' : ''}>
            ${value ? dot(value) : ''}<span class="abn-dd-l">${value ? E(statusLabel(value)) : T('اختر الحالة', 'Choose a status')}</span>${cur?.settled ? LOCK() : ''}${svg('<path d="m6 9 6 6 6-6"/>', 14, 2)}</button>
          <div class="abn-dd-pop" role="listbox" ${S.ddOpen ? '' : 'hidden'}>
            ${statusListHtml(value, current, 'data-abn-dd-pick')}
          </div>
        </div>
      </div>
      ${applyRowHtml(chosen, S.busy, 'data-abn-pick-save', 'data-abn-pick-cancel', 'abn-pick-note')}
      ${deferLineHtml(d)}
    </div>`;
  }
  /** The contact time set with «طلب التواصل في وقت لاحق» (the follow-up's deferredUntil), with «تعديل الموعد». */
  function deferLineHtml(d) {
    const f = d.followUpDoc;
    const until = f?.deferredUntil && Date.parse(f.deferredUntil) > Date.now() - 86400000 ? f.deferredUntil : '';
    if (!until || f.status !== statusOf('call-later')?.ar) return '';
    const due = Date.parse(until) <= Date.now();
    const when = window.SouliaConfirmDeferral?.whenShort ? SouliaConfirmDeferral.whenShort(until) : fullTime(until);
    return `<div class="abn-defer${due ? ' is-due' : ''}">${CLOCK()}<span>${due ? T('حان موعد التواصل', 'Time to contact') : T('موعد التواصل:', 'Contact at:')} <b>${E(when)}</b></span>
      <button type="button" class="abn-defer-edit" data-abn-defer>${T('تعديل الموعد', 'Change time')}</button></div>`;
  }
  /** «تأجيل التواصل» — the Shopify orders' own window (shopify-confirm-deferral.js `openCustom`). */
  function openDefer() {
    const d = S.detail;
    if (!d || !window.SouliaConfirmDeferral?.openCustom) { toastMsg(T('تعذّر فتح نافذة الموعد.', 'Could not open the time window.'), true); return; }
    const f = d.followUpDoc || {};
    const isCallLater = f.status === statusOf('call-later')?.ar;
    SouliaConfirmDeferral.openCustom({
      eyebrow: `${E(T('سلة متروكة', 'Abandoned checkout'))} &#183; #${E(refOf(d))}${d.client ? ' &#183; ' + E(d.client) : ''}`,
      intro: T('يبقى العميل في «قيد المتابعة» ويصلك تنبيه في الموعد للتواصل معه.', 'The customer stays in follow-up; you are reminded to call at the time.'),
      initialISO: isCallLater ? f.deferredUntil : '',
      save: async v => {
        const id = d.id;
        const fresh = await api(`${API}/${encodeURIComponent(id)}/status`, { method: 'POST',
          body: JSON.stringify({ status: 'call-later', note: v.note, deferUntil: v.dueAt, deferReason: v.reasonText }) });
        S.pick = ''; S.ddOpen = false;
        if (S.detailId === id) { S.detail = fresh; paintDetail(false, true); }
        replaceRow(fresh); refreshCounts(true);
      },
    });
  }

  function fuSectionHtml(d) {
    const f = d.followUpDoc;
    const done = d.state === 'recovered' || d.state === 'converted';
    const st = rowStatus(d);
    const head = `<div class="sp-pk-sec-h">${ICON.route}<span>${T('متابعة السلة', 'Checkout follow-up')}</span>${f?.ticketNo ? ` <bdi class="sp-pk-mono">${E(f.ticketNo)}</bdi>` : ''}<span class="sp-pk-h-end">${statusChip(st)}</span></div>`;
    if (!f) {
      const msg = d.backfilled && !d.assignedTo
        ? T('سلة سابقة لم تُسند لأحد. اختر حالة لتُسند إليك وتُفتح متابعتها.', 'An earlier checkout, not assigned to anyone. Pick a status to take it and open its follow-up.')
        : T('تُفتح المتابعة عند إسناد السلة لموظف. اختر حالة لفتحها الآن.', 'The follow-up opens when the checkout is assigned. Pick a status to open it now.');
      const assign = !done && !d.assignedTo && canReassign() && typeof users !== 'undefined' && Array.isArray(users)
        ? `<div class="sp-pk-fchips"><span class="sp-pk-fchip">${ICON.tag}<select class="abn-owner-sel" data-abn-assign aria-label="${A(T('إسناد لموظف', 'Assign to'))}"><option value="">${T('إسناد لموظف…', 'Assign to…')}</option>${users.filter(u => u && u.isActive !== false && u.role !== 'viewer').map(u => `<option value="${A(u._id)}">${E(u.name || u.username)}</option>`).join('')}</select></span></div>`
        : '';
      return `${head}<div class="sp-pk-empty">${msg}</div>${assign}${done ? '' : pickerHtml(d)}`;
    }
    const comments = Array.isArray(f.comments) ? f.comments : [];
    const calls = comments.filter(c => c.kind === 'call');
    const lastCall = calls[calls.length - 1];
    const callTxt = calls.length ? `${calls.length}/3 · ${lastCall.callOutcome === 'answered' ? T('رد', 'answered') : T('لم يرد', 'no answer')}` : T('لا مكالمات بعد', 'No calls yet');
    const fchip = (ico, label, val, cls = '') => `<span class="sp-pk-fchip${cls}" title="${A(label)}"><span class="sp-pk-sr">${E(label)}: </span>${ico}${val}</span>`;
    const owner = canReassign() && !done && typeof users !== 'undefined' && Array.isArray(users)
      ? `<select class="abn-owner-sel" data-abn-assign aria-label="${A(T('المسؤول', 'Owner'))}">${users.filter(u => u && u.isActive !== false && u.role !== 'viewer').map(u => `<option value="${A(u._id)}"${String(u._id) === String(f.responsibleId) ? ' selected' : ''}>${E(u.name || u.username)}</option>`).join('')}</select>`
      : `<span>${E(f.responsibleName || '—')}</span>`;
    const trail = trailHtml(f);
    const history = typeof _spPeekHistoryHtml === 'function'
      ? _spPeekHistoryHtml(trail, 'abn-pk-trail', T('مسار المتابعة', 'Follow-up trail'))
      : `<ol class="sp-pk-trail" id="abn-pk-trail">${trail}</ol>`;
    return `${head}
      <div class="sp-pk-fchips">
        ${fchip(avatar(userOf(f.responsibleId, f.responsibleName), 18), T('المسؤول', 'Owner'), owner)}
        ${fchip(ICON.tag, T('السبب', 'Reason'), `<bdi>${E(typeof _fuReasonLabel === 'function' ? _fuReasonLabel(f.reason) : f.reason)}</bdi>`)}
        ${fchip(ICON.phone, T('محاولات الاتصال', 'Calls'), E(callTxt), calls.length ? '' : ' is-quiet')}
        <span class="sp-pk-fchip" title="${A(T('فُتحت ', 'Opened ') + fullTime(f.createdAt))}">${ICON.clock}${E(ago(f.createdAt) || '—')}</span>
      </div>
      ${done ? `<div class="sp-pk-fu-outcome abn-outcome" role="status"><strong>${E(statusLabel(st))}</strong>${d.orderRef ? `<span>${T('الطلب', 'Order')} <bdi>#${E(d.orderRef)}</bdi></span>` : ''}</div>` : pickerHtml(d)}
      ${trail ? history : `<div class="sp-pk-empty">${T('لا توجد إدخالات في المسار بعد.', 'No entries in the trail yet.')}</div>`}
      <button type="button" class="btn btn-outline btn-sm sp-pk-trail-btn ui-action ui-action--secondary" data-abn-trail>${done ? ICON.notePlus : ICON.trailAdd}<span>${done ? T('فتح المسار', 'Open trail') : T('ملاحظة أو مكالمة', 'Note or call')}</span></button>`;
  }

  function itemsHtml(d) {
    return (d.items || []).map(it => {
      const thumb = typeof _spThumbHtml === 'function'
        ? _spThumbHtml({ imageUrl: it.imageUrl, name: it.title, shopifyName: it.title, code: it.sku }, null, 'sp-pk-img')
        : `<span class="sp-pk-img">${ICON.box}</span>`;
      return `<li class="sp-pk-item">${thumb}<div class="sp-pk-item-txt">
        <div class="sp-pk-item-n" title="${A(it.title)}"><bdi>${E(it.title)}</bdi></div>
        <div class="sp-pk-item-sub">${it.variantTitle ? `<span class="abn-variant"><bdi>${E(it.variantTitle)}</bdi></span>` : ''}${it.sku ? `<bdi class="sp-pk-code">${E(it.sku)}</bdi>` : ''}</div>
      </div><span class="sp-pk-item-q"><bdi>× ${E(it.qty)}</bdi></span><span class="abn-item-sum">${money(it.lineTotal)}</span></li>`;
    }).join('');
  }

  function valueHtml(d) {
    const m = d.money || {};
    const chips = [
      m.discounts > 0 ? `<span class="sp-pk-meta-chip is-disc">${T('الخصم', 'Discount')}${(m.discountCodes || []).map(c => ` <code class="abn-code">${E(c)}</code>`).join('')} <bdi>− ${num(m.discounts)}</bdi></span>` : '',
      m.shippingTitle ? `<span class="sp-pk-meta-chip"><bdi>${E(m.shippingTitle)}</bdi></span>` : '',
    ].filter(Boolean).join('');
    return `<section class="sp-pk-sec sp-pk-paybox">
      <div class="sp-pk-sec-h">${ICON.wallet}<span>${T('قيمة السلة', 'Checkout value')}</span><span class="sp-pk-h-end abn-unpaid">${T('لم تُدفع', 'Not paid')}</span></div>
      <div class="sp-pk-paysum">
        <div class="sp-pk-paysum-c"><small>${T('الأصناف', 'Items')}</small><b>${money(m.itemsTotal)}</b></div>
        <div class="sp-pk-paysum-c"><small>${T('الشحن', 'Shipping')}</small><b>${m.shipping ? money(m.shipping) : T('مجاني', 'Free')}</b></div>
        <div class="sp-pk-paysum-c is-due"><small>${T('الإجمالي', 'Total')}</small><b>${money(m.total)}</b></div>
      </div>
      ${chips ? `<div class="sp-pk-m-meta">${chips}</div>` : ''}
    </section>`;
  }

  function recoveryHtml(d) {
    if (!d.recoveryUrl || d.state === 'recovered' || d.state === 'converted') return '';
    return `<section class="sp-pk-sec abn-recover">
      <div class="sp-pk-sec-h">${ICON.link}<span>${T('رابط استكمال الطلب', 'Recovery link')}</span></div>
      <p class="abn-hint">${T('يفتح للعميل سلته كما تركها ليدفع مباشرة.', 'Opens the customer’s own checkout, as they left it, to pay.')}</p>
      <div class="abn-url"><bdi dir="ltr">${E(d.recoveryUrl)}</bdi><button type="button" class="sp-pk-copy" data-abn-copy="${A(d.id)}" title="${A(T('نسخ الرابط', 'Copy link'))}" aria-label="${A(T('نسخ الرابط', 'Copy link'))}">${ICON.copy}</button></div>
    </section>`;
  }

  function peekHtml(d) {
    const addr = d.address || {};
    const places = [addr.province, addr.city].filter(Boolean);
    const region = places.filter((v, i) => places.findIndex(x => String(x).toLowerCase() === String(v).toLowerCase()) === i).join(' · ');
    const done = d.state === 'recovered' || d.state === 'converted';
    const recentError = d.convertError && Date.now() - (Date.parse(d.convertErrorAt || '') || 0) < 15 * 60000;
    const owner = d.assignedToName ? userOf(d.assignedTo, d.assignedToName) : null;
    // «تحويل السلة إلى طلب» follows the follow-up (owner, Dec 4, 2026): gone once the cart is closed or became an
    // order; a quiet outline button while it is being followed; filled pink only when the customer agreed
    // («وعد بإكمال الطلب») — the moment it is the next step. While Shopify creates the order it says so.
    const fuCode = statusOf(d.followUpDoc?.status)?.code || '';
    const ready = fuCode === 'will-complete';
    const foot = !done && d.state !== 'closed' && canConvert()
      ? `<footer class="sp-pk-foot"><button type="button" class="abn-convert${ready ? ' is-ready' : ''}${d.state === 'converting' ? ' is-busy' : ''}" data-abn-convert ${S.busy || d.state === 'converting' ? 'disabled' : ''}>${ICON.cart}<span>${d.state === 'converting' ? T('يجري إنشاء الطلب…', 'Creating the order…') : T('تحويل السلة إلى طلب', 'Turn into an order')}</span></button></footer>` : '';
    return `<div class="sp-pk-grip" aria-hidden="true"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m7 6 5 5 5-5M7 13l5 5 5-5"/></svg></div>
      <header class="sp-pk-head">
        <div class="sp-pk-head-row">
          <div class="sp-pk-head-main">
            <div class="sp-pk-ref" id="sp-pk-title"><span class="abn-kind">${ICON.cart}${T('سلة متروكة', 'Abandoned checkout')}</span><bdi dir="ltr" title="${A(T('رقم Shopify: ', 'Shopify no.: ') + shopifyNoOf(d))}">#${E(refOf(d))}</bdi></div>
            <div class="sp-pk-sub">
              ${statusChip(rowStatus(d))}
              <span class="sp-pk-sub-i" title="${A(fullTime(d.shopifyCreatedAt))}">${ICON.clock}${T('تُركت ', 'Left ')}${E(ago(d.shopifyCreatedAt))}</span>
              ${owner ? `<span class="sp-pk-sub-i">${avatar(owner, 18)}${E(d.assignedToName)}</span>` : ''}
            </div>
          </div>
          <div class="sp-pk-head-acts">
            <button type="button" class="sp-pk-x sp-pk-close ui-action ui-action--secondary ui-action--icon" data-abn-close aria-label="${A(T('إغلاق', 'Close'))}">${ICON.x}</button>
          </div>
        </div>
        <div class="sp-pk-cust-top">
          <div class="sp-pk-blk sp-pk-blk-cust">
            <span class="sp-pk-blk-lbl">${T('العميل', 'Customer')}</span>
            <div class="sp-pk-cust-id"><div class="sp-pk-identity">
              <div class="sp-pk-client"><bdi>${d.client && window.SouliaClients?.customerLink ? SouliaClients.customerLink({ _id: d.id, client: d.client }, 'abandoned') : E(d.client || T('عميل بدون اسم', 'Unnamed customer'))}</bdi></div>
              ${d.phone ? `<div class="sp-pk-phone-row"><a class="sp-pk-phone" href="tel:+${A(intlPhone(d.phone))}"><bdi dir="ltr">${E(d.phone)}</bdi></a>
                <button type="button" class="sp-pk-copy" data-abn-copy-phone="${A(d.phone)}" title="${A(T('نسخ الرقم', 'Copy number'))}" aria-label="${A(T('نسخ الرقم', 'Copy number'))}">${ICON.copy}</button></div>` : ''}
            </div>
            ${d.email ? `<div class="sp-pk-email-row"><a class="sp-pk-email" href="mailto:${A(d.email)}"><bdi dir="ltr">${E(d.email)}</bdi></a></div>` : ''}</div>
          </div>
          <div class="sp-pk-blk sp-pk-blk-ship">
            <span class="sp-pk-blk-lbl">${T('عنوان الشحن', 'Shipping address')}</span>
            ${region || addr.line ? `<div class="sp-pk-address">${ICON.pin}<span class="sp-pk-address-txt">${region ? `<strong class="sp-pk-region" dir="auto">${E(region)}</strong>` : ''}${addr.line ? `<span class="sp-pk-address-detail" dir="auto">${E(addr.line)}</span>` : ''}</span></div>` : '<div class="sp-pk-address is-empty">—</div>'}
          </div>
        </div>
        ${d.note ? `<div class="sp-pk-header-note">${ICON.note}<span><strong>${T('ملاحظة العميل', 'Customer note')}:</strong> <bdi>${E(d.note)}</bdi></span></div>` : ''}
      </header>
      <div class="sp-pk-body">
        ${sameDayHtml(d, true)}
        ${recentError ? `<div class="abn-banner is-err" role="alert">${ICON.warn}<span>${E(d.convertError)}</span></div>` : ''}
        <div class="sp-pk-column">
          <details class="sp-pk-sec sp-pk-disclosure sp-pk-items-section" data-pk-section="abn-items" open><summary>${ICON.bag}<b>${T('الأصناف', 'Items')}</b><span class="sp-pk-count">${pieces(d.items)}</span><svg class="sp-pk-chevron" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="m6 9 6 6 6-6"/></svg></summary><ul class="sp-pk-items">${itemsHtml(d)}</ul></details>
          ${valueHtml(d)}
          ${recoveryHtml(d)}
        </div><div class="sp-pk-column">
          <section class="sp-pk-sec sp-pk-fu" aria-live="polite">${fuSectionHtml(d)}</section>
        </div>
      </div>
      ${foot}`;
  }

  /* A background repaint (live update) waits while the user is pressing something in the window and
     for a moment after — rebuilding the DOM under the pointer swallows the click being made. */
  let pointerDown = false, pointerAt = 0, deferTimer = null;
  document.addEventListener('pointerdown', e => { if (e.target instanceof Element && e.target.closest('#sp-peek')) { pointerDown = true; pointerAt = Date.now(); } }, true);
  document.addEventListener('pointerup', () => { if (pointerDown) { pointerDown = false; pointerAt = Date.now(); } }, true);
  function paintDetail(fresh, user) {
    const p = panel();
    if (!p) return;
    if (!fresh && !user && (pointerDown || Date.now() - pointerAt < 700)) {
      clearTimeout(deferTimer);
      deferTimer = setTimeout(() => { if (S.detail && isOpenFor(S.detail.id)) paintDetail(); }, 750);
      return;
    }
    const d = S.detail;
    if (!d) {
      p.dataset.order = 'abn:' + S.detailId; p.classList.add('is-loading');
      p.innerHTML = `<div class="sp-pk-body">${typeof _spPeekFuSkeletonHtml === 'function' ? _spPeekFuSkeletonHtml() : ''}</div>`;
      return;
    }
    const same = p.dataset.order === 'abn:' + d.id && !p.classList.contains('is-loading');
    const note = document.getElementById('abn-pick-note')?.value || '';
    const body = p.querySelector('.sp-pk-body');
    const keep = same && !fresh && body ? body.scrollTop : 0;
    const historyState = same && typeof _spPeekHistoryState === 'function' ? _spPeekHistoryState(p) : new Map();
    const sections = same ? new Map([...p.querySelectorAll('details[data-pk-section]')].map(el => [el.dataset.pkSection, el.open])) : new Map();
    const html = peekHtml(d);
    // A live refresh with nothing new must not rebuild the window: replacing the DOM under the
    // pointer loses the click the user is making (and resets focus).
    if (same && p._abnHtml === html) return;
    p.classList.remove('is-loading');
    p.dataset.order = 'abn:' + d.id;
    p.innerHTML = html;
    p._abnHtml = html;
    p.querySelectorAll('details[data-pk-section]').forEach(el => { if (sections.has(el.dataset.pkSection)) el.open = sections.get(el.dataset.pkSection); });
    const nb = p.querySelector('.sp-pk-body'); if (nb) nb.scrollTop = keep;
    const box = document.getElementById('abn-pick-note'); if (box && note) box.value = note;
    if (typeof _spPeekScrollTrail === 'function') try { _spPeekScrollTrail(historyState); } catch (_) {}
    if (typeof _pmEnhanceSelects === 'function') try { _pmEnhanceSelects(p); } catch (_) {}
    if (S.ddOpen) placeDd();
  }

  function replaceRow(fresh) {
    if (!S.data?.rows) return;
    const i = S.data.rows.findIndex(r => r.id === fresh.id);
    if (i >= 0) { S.data.rows[i] = { ...S.data.rows[i], ...fresh }; paintList(); }
  }

  async function saveStatus() {
    const d = S.detail, s = statusOf(S.pick);
    if (!d || !s || S.busy) return;
    const note = document.getElementById('abn-pick-note')?.value.trim() || '';
    S.busy = true;
    // Busy in place — the button turns into a spinner; nothing else moves.
    const btn = document.querySelector('#sp-peek [data-abn-pick-save]');
    if (btn) { btn.disabled = true; btn.classList.add('is-busy'); btn.innerHTML = `<i class="abn-spin" aria-hidden="true"></i><span>${T('جارٍ التطبيق…', 'Applying…')}</span>`; }
    document.querySelector('#sp-peek [data-abn-dd]')?.setAttribute('disabled', '');
    const undo = document.querySelector('#sp-peek [data-abn-pick-cancel]'); if (undo) undo.disabled = true;
    try {
      const fresh = await api(`${API}/${encodeURIComponent(d.id)}/status`, { method: 'POST', body: JSON.stringify({ status: s.code, note }) });
      await foldApply();                       // the note line folds away, then the window shows the new state
      S.pick = ''; S.detail = fresh; S.busy = false;
      const box = document.getElementById('abn-pick-note'); if (box) box.value = '';
      paintDetail(false, true);
      flashUpdated();
      replaceRow(fresh); refreshCounts(true);
      toastMsg(T('تم تحديث حالة المتابعة', 'Follow-up status updated'));
      if (isShown()) load();
    } catch (e) {
      S.busy = false;
      toastMsg(e.message, true);
      repaintPick();                           // the button comes back with the note still typed
    }
  }

  function openTrail() {
    const f = S.detail?.followUpDoc;
    if (!f || typeof openFuCommentPopup !== 'function') return;
    try {
      const i = followUps.findIndex(x => String(x._id) === String(f._id));
      if (i >= 0) followUps[i] = f; else followUps.push(f);
    } catch (_) { return; }
    openFuCommentPopup(String(f._id));
  }

  async function convert(acceptTotal) {
    const d = S.detail;
    if (!d || S.busy) return;
    if (acceptTotal === undefined) {
      const ok = typeof showConfirm === 'function' ? await showConfirm(
        T('سيُنشأ طلب حقيقي في Shopify بأصناف هذه السلة وأسعارها، بالدفع عند الاستلام، ثم يصل إلى تبويب الطلبات كأي طلب جديد. تأكد أن العميل وافق على الطلب.',
          'A real Shopify order will be created with this checkout’s items and prices, cash on delivery, and it will arrive on the Orders tab like any new order. Make sure the customer agreed.'),
        { title: T('تحويل السلة إلى طلب', 'Turn the checkout into an order'), confirmLabel: T('إنشاء الطلب', 'Create order'),
          rows: [[T('العميل', 'Customer'), d.client || d.phone || '—'], [T('الإجمالي', 'Total'), `EGP ${num(d.money?.total)}`]] }) : true;
      if (!ok || S.detailId !== d.id) return;
    }
    S.busy = true; paintDetail(false, true);
    try {
      const fresh = await api(`${API}/${encodeURIComponent(d.id)}/convert`, { method: 'POST', body: JSON.stringify(acceptTotal !== undefined ? { acceptTotal } : {}) });
      S.detail = fresh; replaceRow(fresh); refreshCounts(true);
      toastMsg(T('تم إنشاء الطلب في Shopify', 'Order created in Shopify'));
    } catch (e) {
      if (e.code === 'ABANDONED_TOTAL_CHANGED' && e.details) {
        S.busy = false; paintDetail();
        const nt = Number(e.details.draftTotal) || 0, old = Number(e.details.expected) || 0;
        const ok = typeof showConfirm === 'function' && await showConfirm(
          T(`تغيّرت أسعار بعض الأصناف في Shopify منذ ترك العميل السلة. الإجمالي الآن ${num(nt)} بدلًا من ${num(old)}. أبلغ العميل بالإجمالي الجديد قبل المتابعة.`,
            `Some prices changed in Shopify since the customer left. The total is now ${num(nt)} instead of ${num(old)}. Tell the customer the new total before continuing.`),
          { title: T('تغيّر الإجمالي', 'The total changed'), confirmLabel: T('إنشاء الطلب بالإجمالي الجديد', 'Create with the new total') });
        if (ok && S.detailId === d.id) return convert(nt);
        return;
      }
      toastMsg(e.message, true);
      await reloadDetail(d.id);
    } finally { S.busy = false; paintDetail(false, true); }
  }

  async function reassign(userId) {
    const d = S.detail;
    if (!d || !userId || String(userId) === String(d.followUpDoc?.responsibleId || d.assignedTo)) return;
    try {
      const fresh = await api(`${API}/${encodeURIComponent(d.id)}/reassign`, { method: 'POST', body: JSON.stringify({ userId }) });
      S.detail = fresh; replaceRow(fresh); paintDetail(); refreshCounts(true);
      toastMsg(T('تم إسناد السلة', 'Checkout reassigned'));
    } catch (e) { toastMsg(e.message, true); paintDetail(); }
  }

  // ── Events (one delegated listener) ──────────────────────────────────────
  document.addEventListener('click', e => {
    const t = e.target;
    if (!(t instanceof Element)) return;
    if (t.closest('[data-abn-stop]')) { e.stopPropagation(); return; }
    const copy = t.closest('[data-abn-copy]');
    if (copy) {
      e.preventDefault(); e.stopPropagation();
      const id = copy.getAttribute('data-abn-copy');
      const r = (S.detail && S.detail.id === id) ? S.detail : (S.data?.rows || []).find(x => x.id === id);
      copyText(r?.recoveryUrl, T('تم نسخ رابط الاستكمال', 'Recovery link copied'));
      return;
    }
    const cp = t.closest('[data-abn-copy-phone]');
    if (cp) { copyText(cp.getAttribute('data-abn-copy-phone'), T('تم نسخ الرقم', 'Number copied')); return; }
    if (!t.closest('#abn-vpop, #abn-vsel')) { const pop = document.getElementById('abn-vpop'); if (pop && !pop.hidden) toggleViews(false); }
    if (!t.closest('#abn-ipop, [data-abn-items]')) closeItems();
    const ib = t.closest('[data-abn-items]');
    if (ib) { e.stopPropagation(); openItems(ib); return; }
    const kt = t.closest('[data-abn-kpi]');
    if (kt) { setKpi(kt.getAttribute('data-abn-kpi')); return; }
    const pb = t.closest('[data-abn-period]');
    if (pb) { openPeriod(pb); return; }
    if (t.closest('#abn-vsel')) { toggleViews(); return; }
    const v = t.closest('[data-abn-view]');
    if (v) { S.view = v.getAttribute('data-abn-view'); S.kpi = ''; paintKpis(); S.page = 1; S.sel.clear(); toggleViews(false); paintViews(); load(); return; }
    const ex = t.closest('[data-abn-export]');
    if (ex) { exportXlsx(ex.getAttribute('data-abn-export')); return; }
    if (t.closest('[data-abn-assign-sel]')) { openAssign([...S.sel]); return; }
    if (t.closest('[data-abn-status-sel]')) { openBulkStatus([...S.sel]); return; }
    const one = t.closest('[data-abn-assign-one]');
    if (one) { e.stopPropagation(); openAssign([one.getAttribute('data-abn-assign-one')]); return; }
    if (t.closest('[data-abn-sel-clear]')) { clearSel(); return; }
    if (t.closest('#abn-list .c-sel')) return; // the checkbox cell selects, it never opens the checkout
    const pg = t.closest('[data-abn-page]');
    if (pg && !pg.disabled) { S.page = Math.max(1, Number(pg.getAttribute('data-abn-page')) || 1); load(); host()?.scrollIntoView({ block: 'start', behavior: 'smooth' }); return; }
    if (t.closest('[data-abn-retry]')) { load(); return; }
    if (t.closest('[data-abn-close]')) { if (typeof closeSpOrderPeek === 'function') closeSpOrderPeek(); return; }
    if (S.ddOpen && !t.closest('.abn-dd')) closeDd();
    const ddb = t.closest('[data-abn-dd]');
    if (ddb) { if (!ddb.disabled) { if (S.ddOpen) closeDd(); else openDd(); } return; }
    if (t.closest('[data-abn-pick-cancel]')) { foldApply().then(() => { S.pick = ''; repaintPick(); }); return; }
    const ddp = t.closest('[data-abn-dd-pick]');
    if (ddp) {
      const s = statusOf(ddp.getAttribute('data-abn-dd-pick'));
      const current = S.detail?.followUpDoc?.status;
      if (s?.code === 'call-later') { S.pick = ''; closeDd(openDefer); return; }
      S.pick = !s || s.ar === current ? '' : s.ar;
      closeDd(() => document.getElementById('abn-pick-note')?.focus({ preventScroll: true }));
      return;
    }
    if (t.closest('[data-abn-defer]')) { openDefer(); return; }
    if (t.closest('[data-abn-pick-save]')) { saveStatus(); return; }
    if (t.closest('[data-abn-trail]')) { openTrail(); return; }
    if (t.closest('[data-abn-convert]')) { convert(); return; }
    // The cart number is a link of its own (owner, Dec 4, 2026), like the order number on the orders tab.
    const refBtn = t.closest('[data-abn-open-cart]');
    if (refBtn) { e.stopPropagation(); openDetail(refBtn.getAttribute('data-abn-open-cart')); return; }
    const row = t.closest('[data-abn-open]');
    if (row && !t.closest('a,button,select,input')) openDetail(row.getAttribute('data-abn-open'));
  });
  // Shift on the checkbox cell = range select; no text selection in between.
  document.addEventListener('mousedown', e => {
    const t = e.target;
    if (!(t instanceof Element) || !t.closest('#abn-list .c-sel')) return;
    selShift = e.shiftKey;
    if (e.shiftKey) e.preventDefault();
  }, true);
  document.addEventListener('change', e => {
    const t = e.target;
    if (!(t instanceof Element)) return;
    const sel = t.closest('[data-abn-assign]');
    if (sel) { reassign(sel.value); return; }
    const cb = t.closest('[data-abn-sel]');
    if (cb) { toggleSel(cb.getAttribute('data-abn-sel'), cb.checked); return; }
    if (t.id === 'abn-sel-all') { pageIds().forEach(id => setSel(id, t.checked)); paintSelAll(); return; }
    if (t.matches('[data-abn-limit]')) { S.limit = Number(t.value) || 30; S.page = 1; load(); return; }
    if (t.matches('[data-abn-goto]')) { S.page = Math.max(1, Number(t.value) || 1); load(); host()?.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
  });
  document.addEventListener('keydown', e => {
    const t = e.target;
    if (t instanceof Element && t.matches('[data-abn-sel]')) selShift = e.shiftKey;
    if (t instanceof Element && t.id === 'abn-pick-note' && e.key === 'Enter') { e.preventDefault(); saveStatus(); return; }
    if (e.key === 'Escape' && S.ddOpen) { e.preventDefault(); e.stopPropagation(); closeDd(() => document.querySelector('#sp-peek [data-abn-dd]')?.focus()); return; }
    if (e.key === 'Escape' && document.getElementById('abn-ipop')) { e.preventDefault(); e.stopPropagation(); const btn = document.querySelector('.abn-items-btn.is-open'); closeItems(); btn?.focus(); return; }
    if (e.key === 'Escape') { const pop = document.getElementById('abn-vpop'); if (pop && !pop.hidden) { e.preventDefault(); e.stopPropagation(); toggleViews(false); document.getElementById('abn-vsel')?.focus(); return; } }
    if (t instanceof Element && t.matches('[data-abn-open]') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openDetail(t.getAttribute('data-abn-open')); }
  }, true);

  // ── Live updates ─────────────────────────────────────────────────────────
  let liveTimer = null, liveIds = new Set();
  function onChanged(payload) {
    if (payload?.id) liveIds.add(String(payload.id));
    clearTimeout(liveTimer);
    liveTimer = setTimeout(() => {
      const ids = liveIds; liveIds = new Set();
      refreshCounts(true);
      if (isShown() && !S.loading) load();
      const d = S.detail;
      if (d && isOpenFor(d.id) && !S.busy && (!ids.size || ids.has(d.id) || ids.has(String(d.followUpId || '')))) reloadDetail(d.id);
    }, 700);
  }
  function bindSocket() {
    if (typeof socket === 'undefined' || !socket || socket.__abnBound) return;
    socket.__abnBound = true;
    socket.on('shopify:abandoned-changed', onChanged);
    // The trail, call attempts and status changes are follow-up events; the server mirrors them onto the checkout.
    socket.on('followup:changed', p => onChanged(p && p.id ? { id: p.id } : {}));
  }
  function tick() {
    const token = localStorage.getItem('token') || '';
    // A different account signed in on this page: nothing from the previous one may survive.
    // ⚠ Not on the first sight of a token (sign-in) — that would wipe the list just loaded.
    if (token !== S.token) {
      const switched = !!S.token;
      S.token = token;
      if (switched) { S.counts = null; S.data = null; S.view = null; S.kpi = ''; S.detail = null; countsAt = 0; S.period = 'today'; S.pFrom = S.pTo = ''; S.periodRead = false; paintBadge(); if (isShown()) enter(); }
    }
    if (!loggedIn() || !can()) return;
    bindSocket();
    refreshCounts(false);
    if (isShown() && S.data && !S.loading) paintList(); // keeps «منذ N د» current
  }
  setInterval(tick, 15000);
  setTimeout(tick, 2500);

  /** From a notification or the follow-ups page (`abandoned:<id>`): the tab, then the checkout. */
  function openFromNotice(id) {
    if (!can()) return;
    if (typeof currentPage === 'undefined' || currentPage !== 'shopify-orders') {
      history.pushState(null, '', '#shopify-orders/abandoned');
      if (typeof navigateTo === 'function') navigateTo('shopify-orders');
    }
    setTimeout(() => {
      if (typeof switchShopifySubnav === 'function' && typeof _spSubnavTab !== 'undefined' && _spSubnavTab !== 'abandoned') switchShopifySubnav('abandoned');
      openDetail(String(id));
    }, 300);
  }

  function relabel() {
    if (isShown()) { shell(); paintStatus(); paintList(); }
    if (S.detail && isOpenFor(S.detail.id)) paintDetail();
    paintBadge();
  }

  /* ── «تغيير الحالة» from the follow-ups page (owner, Dec 4, 2026: «نفس التحكم من مكانين، ونفس النتيجة») ──
     A follow-up of an abandoned cart changes status with the cart window's own list (statusListHtml), its own note
     line (applyRowHtml), its own «تأجيل التواصل» window, and the SAME request: POST …/:checkoutId/status — never
     PATCH /followups, which skipped the trail line, the contact time and the cart's own checks.
     `onSaved(fresh)` receives the checkout reply (fresh.followUpDoc = the updated follow-up). */
  const FM = { el: null, anchor: null, fu: null, pick: '', busy: false, onSaved: null };
  function fmClose() {
    if (!FM.el) return;
    FM.el.remove(); FM.el = null;
    document.removeEventListener('mousedown', fmOutside, true);
    document.removeEventListener('keydown', fmKey, true);
    window.removeEventListener('resize', fmPlace);
    document.removeEventListener('scroll', fmScroll, true);
    const a = FM.anchor; FM.anchor = null; FM.fu = null; FM.pick = ''; FM.busy = false;
    return a;
  }
  // The page (or the table) scrolled under it → its anchor moved: close. Its own list scrolling is fine.
  function fmScroll(e) { if (FM.el && !FM.el.contains(e.target) && !FM.busy) fmClose(); }
  function fmOutside(e) { if (FM.el && !FM.el.contains(e.target) && !FM.anchor?.contains(e.target)) fmClose(); }
  function fmKey(e) {
    if (e.key !== 'Escape' || !FM.el) return;
    e.preventDefault(); e.stopPropagation();
    if (FM.pick) { FM.pick = ''; fmPaint(); return; }
    fmClose()?.focus?.();
  }
  function fmPlace() {
    const el = FM.el, a = FM.anchor; if (!el || !a) return;
    const r = a.getBoundingClientRect(), vw = window.innerWidth, vh = window.innerHeight;
    const w = Math.min(330, vw - 16);
    el.style.width = w + 'px';
    const rtl = (document.documentElement.dir || 'rtl') === 'rtl';
    let left = rtl ? r.right - w : r.left;
    left = Math.max(8, Math.min(left, vw - w - 8));
    const below = vh - r.bottom - 12, above = r.top - 12;
    const up = below < Math.min(el.scrollHeight, 320) && above > below;
    el.style.maxHeight = Math.max(200, up ? above : below) + 'px';
    el.style.left = left + 'px';
    el.style.top = up ? '' : (r.bottom + 6) + 'px';
    el.style.bottom = up ? (vh - r.top + 6) + 'px' : '';
    el.classList.toggle('is-up', up);
  }
  function fmPaint() {
    if (!FM.el || !FM.fu) return;
    const current = FM.fu.status || '';
    const chosen = FM.pick && statusOf(FM.pick);
    const note = document.getElementById('abn-fm-note')?.value || '';
    FM.el.innerHTML = `<div class="abn-dd-pop" role="listbox" aria-label="${A(T('تغيير حالة المتابعة', 'Change follow-up status'))}">${statusListHtml(FM.pick || current, current, 'data-abn-fm-pick')}</div>
      ${chosen ? `<div class="abn-fm-apply">${applyRowHtml(chosen, FM.busy, 'data-abn-fm-save', 'data-abn-fm-cancel', 'abn-fm-note')}</div>` : ''}`;
    const box = document.getElementById('abn-fm-note');
    if (box) { box.value = note; if (!FM.busy) box.focus({ preventScroll: true }); }
    fmPlace();
  }
  function fmDefer() {
    const f = FM.fu, onSaved = FM.onSaved; fmClose();
    if (!f || !window.SouliaConfirmDeferral?.openCustom) { toastMsg(T('تعذّر فتح نافذة الموعد.', 'Could not open the time window.'), true); return; }
    const isCallLater = f.status === statusOf('call-later')?.ar;
    const ref = String(f.orderRef || '').replace(/^#+/, '');
    SouliaConfirmDeferral.openCustom({
      eyebrow: `${E(T('سلة متروكة', 'Abandoned checkout'))}${ref ? ' &#183; #' + E(ref) : ''}${f.clientName ? ' &#183; ' + E(f.clientName) : ''}`,
      intro: T('يبقى العميل في «قيد المتابعة» ويصلك تنبيه في الموعد للتواصل معه.', 'The customer stays in follow-up; you are reminded to call at the time.'),
      initialISO: isCallLater ? f.deferredUntil : '',
      save: async v => {
        const fresh = await api(`${API}/${encodeURIComponent(f.abandonedCheckoutId)}/status`, { method: 'POST',
          body: JSON.stringify({ status: 'call-later', note: v.note, deferUntil: v.dueAt, deferReason: v.reasonText }) });
        fmDone(fresh, onSaved);
      },
    });
  }
  function fmDone(fresh, onSaved) {
    if (S.detailId && fresh && S.detailId === fresh.id) { S.detail = fresh; paintDetail(false, true); }
    if (fresh) replaceRow(fresh);
    refreshCounts(true);
    if (typeof onSaved === 'function') onSaved(fresh);
  }
  async function fmSave() {
    const s = statusOf(FM.pick), f = FM.fu;
    if (!s || !f || FM.busy) return;
    const note = document.getElementById('abn-fm-note')?.value.trim() || '';
    FM.busy = true;
    const btn = FM.el?.querySelector('[data-abn-fm-save]');
    if (btn) { btn.disabled = true; btn.classList.add('is-busy'); btn.innerHTML = `<i class="abn-spin" aria-hidden="true"></i><span>${T('جارٍ التطبيق…', 'Applying…')}</span>`; }
    try {
      const fresh = await api(`${API}/${encodeURIComponent(f.abandonedCheckoutId)}/status`, { method: 'POST', body: JSON.stringify({ status: s.code, note }) });
      const onSaved = FM.onSaved; fmClose();
      toastMsg(T('تم تحديث حالة المتابعة', 'Follow-up status updated'));
      fmDone(fresh, onSaved);
    } catch (e) {
      FM.busy = false; toastMsg(e.message, true); fmPaint();
    }
  }
  /** Opens the list under `anchor` for a follow-up that belongs to an abandoned cart. Returns false otherwise. */
  function openFollowUpStatus(anchor, fu, onSaved) {
    // Without the carts permission the cart route would refuse — the page keeps its own list then.
    if (!fu?.abandonedCheckoutId || !STATUSES().length || !can()) return false;
    const wasSame = FM.el && FM.fu && String(FM.fu._id) === String(fu._id);
    fmClose();
    if (wasSame) return true;                    // a second click on the same chip closes it
    if (typeof closeAllMenus === 'function') closeAllMenus();
    FM.anchor = anchor; FM.fu = fu; FM.pick = ''; FM.busy = false; FM.onSaved = onSaved || null;
    const el = document.createElement('div');
    el.id = 'abn-fu-menu';
    el.className = 'abn-fu-menu';
    FM.el = el;
    document.body.appendChild(el);
    fmPaint();
    if (!calm()) { el.classList.add('is-enter'); settle(el); }
    el.addEventListener('click', e => {
      e.stopPropagation();
      const t = e.target;
      const p = t.closest('[data-abn-fm-pick]');
      if (p) {
        const s = statusOf(p.getAttribute('data-abn-fm-pick'));
        if (s?.code === 'call-later') { fmDefer(); return; }
        FM.pick = !s || s.ar === (FM.fu?.status || '') ? '' : s.ar;
        fmPaint();
        return;
      }
      if (t.closest('[data-abn-fm-cancel]')) { FM.pick = ''; fmPaint(); return; }
      if (t.closest('[data-abn-fm-save]')) fmSave();
    });
    el.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'abn-fm-note') { e.preventDefault(); fmSave(); } });
    document.addEventListener('mousedown', fmOutside, true);
    document.addEventListener('keydown', fmKey, true);
    window.addEventListener('resize', fmPlace);   // phone keyboard opening = a resize: follow, never close
    document.addEventListener('scroll', fmScroll, true);
    el.querySelector('.abn-dd-o.is-on, .abn-dd-o')?.focus({ preventScroll: true });
    return true;
  }

  window.SouliaAbandoned = { can, enter, open: openFromNotice, openDetail, refreshCounts, relabel, openFollowUpStatus,
    kpiHidden, toggleKpis, exportView: () => exportXlsx('view'), kpi: () => S.kpi, view: () => S.view, openReport, reportDownload, reportShare, reportCopy };
})();
