/* «خدمة ما بعد البيع» — the returns and exchanges page under Customer Service (Dec 6, 2026).
   Replaces the «متابعة الاسترجاع والاستبدال» window on Movements. One workspace:
     الطلبات  — requests waiting for a manager first (approve / reject in place), then every case file
     التقرير  — the after-sales report          السياسة — the policy (admins)
     «طلب استرجاع / استبدال جديد» — step 1 here (find the invoice), step 2 = the same form, on the page.
   Every flow is after-sales.js's own (AfterSales.page): this file only lays out the page, lists the cases
   and searches invoices. No amount, stock or approval rule lives here.
   Routes: #after-sales · #after-sales/report · #after-sales/policy · #after-sales/new · #after-sales/case/<id> · #after-sales/complaint/<complaint id> */
(function () {
  'use strict';
  const tr = (ar, en) => (typeof currentLang !== 'undefined' && currentLang === 'en' ? en : ar);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const admin = () => typeof isAdmin === 'function' && isAdmin();
  const can = p => admin() || (typeof hasPerm === 'function' && hasPerm(p));
  const money = v => (typeof fmtMoneyN === 'function' ? fmtMoneyN(v || 0) : Number(v || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })) + ' ' + tr('ج', 'EGP');
  const AS = () => window.AfterSales;
  const PAGE_SIZE = 30;

  const S = {
    view: 'list', // list | pick | work | report | policy
    back: 'list', // where the surface's «back» returns to
    rows: null, loading: false, error: '',
    filter: 'active', kind: 'all', q: '', page: 1, per: PAGE_SIZE, vopen: false,
    pickFor: '', pickQ: '', pickRows: null, pickLoading: false, pickError: '', pickSerial: 0,
    reloadTimer: 0,
    origin: null, originSerial: 0, // a complaint's request on its way to the form
    drafts: null, draftSerial: 0, // requests left before «تسجيل» (owner, Dec 6, 2026)
  };

  const ICON = {
    plus: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
    search: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
    ret: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/></svg>',
    exc: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m17 3 4 4-4 4"/><path d="M3 11V9a2 2 0 0 1 2-2h16"/><path d="m7 21-4-4 4-4"/><path d="M21 13v2a2 2 0 0 1-2 2H3"/></svg>',
    filter: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4"/></svg>',
    down: '<svg class="asp-vsel-chev" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 4v5h-5"/></svg>',
    chev: () => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${tr('M15 18l-6-6 6-6', 'M9 18l6-6-6-6')}"/></svg>`,
    check: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
    x: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    edit: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
    open: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>',
    trash: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>',
    draft: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/><path d="M8 13h6M8 17h4"/></svg>',
    back: () => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${tr('M9 18l6-6-6-6', 'M15 18l-6-6 6-6')}"/></svg>`,
  };

  // ── Stages ────────────────────────────────────────────────────────────────────────────────
  const stageOf = r => r?.workflow?.stage || '';
  const isPending = r => stageOf(r) === 'requested';
  const isActive = r => ['approved', 'shipping'].includes(stageOf(r));
  const FILTERS = [
    { key: 'active', ar: 'قيد التنفيذ', en: 'In progress', test: isActive },
    { key: 'settlement', ar: 'بانتظار التسوية', en: 'Awaiting settlement', test: r => stageOf(r) === 'settlement' },
    { key: 'closed', ar: 'مكتملة', en: 'Completed', test: r => stageOf(r) === 'closed' },
    { key: 'cancelled', ar: 'ملغاة ومرفوضة', en: 'Cancelled / rejected', test: r => stageOf(r) === 'cancelled' },
    { key: 'all', ar: 'كل الطلبات', en: 'All requests', test: () => true },
  ];
  const KINDS = [
    { key: 'all', ar: 'كل الأنواع', en: 'All types' },
    { key: 'return', ar: 'استرجاع', en: 'Return', icon: 'ret' },
    { key: 'exchange', ar: 'استبدال', en: 'Exchange', icon: 'exc' },
  ];
  const tip = text => (AS()?.infoTip ? AS().infoTip(`<p>${esc(text)}</p>`) : '');
  /* One tone per state — only where it tells something: a decision is waiting (amber), money is left to settle
     (amber), done (green), stopped (grey). Everything in between is neutral. */
  const toneOf = r => ({ requested: 'wait', settlement: 'wait', closed: 'ok', cancelled: 'off' }[stageOf(r)] || 'run');

  const host = () => document.getElementById('asp-root');
  const surfaceEl = () => document.getElementById('asp-surface');
  const pageActive = () => typeof currentPage !== 'undefined' && currentPage === 'after-sales';

  function setHash(sub) {
    const want = '#after-sales' + (sub ? '/' + sub : '');
    if ((window.SouliaRoute?.hash ?? location.hash) !== want) history.replaceState(history.state, '', want);
  }

  // ── Data ──────────────────────────────────────────────────────────────────────────────────
  async function load({ quiet = false } = {}) {
    if (S.loading) return;
    S.loading = true; if (!quiet) { S.error = ''; if (!S.rows) paintList(); }
    let same = false;
    try {
      const rows = await api('/after-sales', { background: quiet });
      const next = Array.isArray(rows) ? rows : [];
      // A background refresh that brings nothing new draws nothing: redrawing replaced the search box being typed in
      // and the menu being clicked (the keystrokes then went nowhere).
      const sig = JSON.stringify(next);
      same = quiet && !S.error && sig === S.rowsSig;
      S.rows = next; S.rowsSig = sig;
      S.error = '';
      if (!quiet && S.filter === 'active' && !S.rows.some(isActive)) S.filter = S.rows.some(r => stageOf(r) === 'settlement') ? 'settlement' : 'all';
    } catch (e) {
      S.error = e?.message || String(e);
    } finally {
      S.loading = false;
    }
    if (same) { void loadDrafts(); return; }
    paintTabs();
    if (S.view === 'list') paintList();
    if (typeof buildSidebar === 'function') buildSidebar();
    void loadDrafts();
  }
  /** The drafts: the employee's own (a manager: everyone's). Read after the form's last save landed. */
  async function loadDrafts() {
    if (!can('transaction') && !can('complaints-plan')) { S.drafts = []; return; }
    const serial = ++S.draftSerial;
    try {
      await (AS()?.page?.draftSaving?.() || Promise.resolve());
      const rows = await api('/drafts/after-sales', { background: true });
      if (serial !== S.draftSerial) return;
      const next = Array.isArray(rows) ? rows : [];
      // Repaint only when something changed: a repaint closes an open menu and moves the focus.
      if (JSON.stringify(next) === JSON.stringify(S.drafts || [])) { S.drafts = next; return; }
      S.drafts = next;
    } catch (_) { if (serial === S.draftSerial && !S.drafts) S.drafts = []; return; }
    if (S.view === 'list') paintList(); else if (S.view === 'pick') paintPickResults();
  }
  const myDraftFor = invoiceId => (S.drafts || []).find(d => d.mine && String(d.invoiceId) === String(invoiceId));
  const pcs = n => (typeof currentLang !== 'undefined' && currentLang === 'en') ? `${n} piece${n === 1 ? '' : 's'}`
    : n === 1 ? 'قطعة واحدة' : n === 2 ? 'قطعتان' : n >= 3 && n <= 10 ? `${n} قطع` : `${n} قطعة`;
  function draftWhat(d) {
    return d.kind === 'exchange'
      ? (d.replacements ? tr(`يُرجع ${pcs(d.pieces)} · يأخذ ${pcs(d.replacements)}`, `Returns ${pcs(d.pieces)} · takes ${pcs(d.replacements)}`) : tr(`يُرجع ${pcs(d.pieces)} · لم يُختر البديل بعد`, `Returns ${pcs(d.pieces)} · no replacement chosen yet`))
      : tr(`يُرجع ${pcs(d.pieces)}`, `Returns ${pcs(d.pieces)}`);
  }
  function resumeDraft(d) {
    if (!d) return;
    S.back = S.view === 'pick' ? 'pick' : 'list';
    // A complaint's request goes back to its complaint's data (its state may have changed since).
    if (d.snap?.complaintId) { void openComplaint(d.snap.complaintId, { draft: d }); return; }
    void AS().page.create(d.invoiceId, d.kind, { ...(d.snap || {}), draftId: d.draftId, updatedAt: d.updatedAt });
  }
  async function deleteDraft(d, ask = true) {
    if (!d) return false;
    if (ask && typeof showConfirm === 'function') {
      const ok = await showConfirm(tr(`حذف مسودة طلب ${d.kind === 'exchange' ? 'الاستبدال' : 'الاسترجاع'} على الفاتورة #${d.ref}؟ لا يمكن التراجع.`, `Delete the ${d.kind === 'exchange' ? 'exchange' : 'return'} draft on invoice #${d.ref}? This cannot be undone.`),
        { title: tr('حذف المسودة', 'Delete the draft'), confirmLabel: tr('حذف المسودة', 'Delete the draft'), danger: true });
      if (!ok) return false;
    }
    try { await api('/drafts/after-sales/' + encodeURIComponent(d.draftId), { method: 'DELETE' }); }
    catch (e) { if (typeof toast === 'function') toast(e?.message || String(e), true); return false; }
    S.drafts = (S.drafts || []).filter(x => x.draftId !== d.draftId);
    if (S.view === 'list') paintList(); else if (S.view === 'pick') paintPickResults();
    return true;
  }
  /** «لديك مسودة لهذه الفاتورة»: a new request would take its place — asked first, then the draft is deleted. */
  async function startFresh(invoiceId, kind) {
    const d = myDraftFor(invoiceId);
    if (d) {
      const ok = typeof showConfirm !== 'function' || await showConfirm(tr(`لديك مسودة محفوظة لهذه الفاتورة (${draftWhat(d)}). بدء طلب جديد يحذفها.`, `You have a saved draft for this invoice (${draftWhat(d)}). Starting a new request deletes it.`),
        { title: tr('بدء طلب جديد؟', 'Start a new request?'), confirmLabel: tr('حذف المسودة وبدء طلب جديد', 'Delete the draft and start'), danger: true });
      if (!ok || !(await deleteDraft(d, false))) return;
    }
    S.back = 'pick'; void AS().page.create(invoiceId, kind);
  }
  /** The banner on an invoice that has a draft: resume it in one click. */
  const draftNoteHtml = d => d ? `<div class="asp-draft-note">${ICON.draft}<span><strong>${tr('مسودة محفوظة', 'Saved draft')}</strong> · ${d.kind === 'exchange' ? tr('استبدال', 'Exchange') : tr('استرجاع', 'Return')} · ${esc(draftWhat(d))} · ${whenText(new Date(d.updatedAt).toISOString())}</span><button type="button" class="btn btn-primary btn-sm" data-asp-draft-resume="${esc(d.draftId)}">${tr('استكمال المسودة', 'Resume the draft')}</button></div>` : '';
  function scheduleReload() {
    clearTimeout(S.reloadTimer);
    S.reloadTimer = setTimeout(() => { if (pageActive()) void load({ quiet: true }); }, 700);
  }

  // ── Shell ─────────────────────────────────────────────────────────────────────────────────
  function render() {
    const root = host(); if (!root) return;
    const canCreate = can('transaction');
    root.innerHTML = `<div class="asp" dir="${tr('rtl', 'ltr')}">
      <div class="asp-top" data-asp-top>
        <header class="asp-head">
          <div class="asp-head-txt">
            <h2 class="page-title">${tr('خدمة ما بعد البيع', 'After-sales')}</h2>
            <p class="page-subtitle">${tr('طلبات الاسترجاع والاستبدال، شحنها واستلامها، وتسويتها المالية', 'Return and exchange requests — shipping, receipt and settlement')}</p>
          </div>
          <div class="asp-head-actions">
            <button type="button" class="btn btn-outline btn-sm asp-icon-btn" data-asp-reload title="${tr('تحديث', 'Refresh')}" aria-label="${tr('تحديث', 'Refresh')}">${ICON.refresh}</button>
            ${canCreate ? `<button type="button" class="btn btn-primary asp-new" data-asp-new>${ICON.plus}<span>${tr('طلب استرجاع / استبدال جديد', 'New return / exchange')}</span></button>` : ''}
          </div>
        </header>
        <nav class="asp-tabs" role="tablist" aria-label="${tr('خدمة ما بعد البيع', 'After-sales')}" data-asp-tabs></nav>
      </div>
      <section class="asp-view" data-asp-view="list" role="tabpanel"></section>
      <section class="asp-view" data-asp-view="pick" hidden></section>
      <div id="asp-surface" class="as-dialog as-surface" hidden></div>
    </div>`;
    root.querySelector('[data-asp-new]')?.addEventListener('click', () => go('new'));
    root.querySelector('[data-asp-reload]').addEventListener('click', () => { if (S.view === 'list') void load(); else if (S.view === 'report') void AS().page.report(); });
    AS().page.attach(surfaceEl(), {
      isActive: pageActive,
      onClose: () => go(S.back === 'pick' ? 'pick' : S.back),
      onShow: onSurfaceShow,
      onChanged: () => scheduleReload(),
    });
    paintTabs();
  }

  function tabsFor() {
    const pending = (S.rows || []).filter(isPending).length;
    const tabs = [{ key: 'list', ar: 'الطلبات', en: 'Requests', count: pending, countTitle: tr('بانتظار الموافقة على الطلب', 'Awaiting approval') }];
    if (can('reports')) tabs.push({ key: 'report', ar: 'التقرير', en: 'Report' });
    if (admin()) tabs.push({ key: 'policy', ar: 'السياسة', en: 'Policy' });
    return tabs;
  }
  function paintTabs() {
    const nav = host()?.querySelector('[data-asp-tabs]'); if (!nav) return;
    const current = ['report', 'policy'].includes(S.view) ? S.view : 'list';
    nav.innerHTML = tabsFor().map(t => `<button type="button" role="tab" class="asp-tab${t.key === current ? ' is-on' : ''}" aria-selected="${t.key === current}" data-asp-tab="${t.key}">${esc(tr(t.ar, t.en))}${t.count ? `<span class="asp-tab-n" title="${esc(t.countTitle || '')}">${t.count}</span>` : ''}</button>`).join('');
    nav.querySelectorAll('[data-asp-tab]').forEach(b => b.addEventListener('click', () => go(b.dataset.aspTab)));
    nav.onkeydown = e => {
      if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
      const list = [...nav.querySelectorAll('[data-asp-tab]')], i = list.indexOf(document.activeElement);
      if (i < 0) return;
      const step = (e.key === 'ArrowLeft') === (tr('rtl', 'ltr') === 'rtl') ? 1 : -1;
      const next = list[(i + step + list.length) % list.length]; next.focus(); next.click(); e.preventDefault();
    };
  }

  /** Which part of the page is on screen. The surface hosts the form, a case, the report and the policy. */
  function showView(view) {
    const root = host(); if (!root) return;
    S.view = view;
    const surface = surfaceEl();
    const work = view === 'work';
    root.querySelector('[data-asp-top]').hidden = work || view === 'pick';
    root.querySelector('[data-asp-view="list"]').hidden = view !== 'list';
    root.querySelector('[data-asp-view="pick"]').hidden = view !== 'pick';
    surface.hidden = !['work', 'report', 'policy'].includes(view);
    surface.classList.toggle('is-tab', view === 'report' || view === 'policy');
    paintTabs();
    // A new view starts at the top: on a phone a view left scrolled kept its back button under the fixed header.
    if (S.shownView !== view) { S.shownView = view; if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: 'instant' }); }
  }

  /** after-sales.js drew something on the surface: a tab stays a tab, anything else is a drill-down. */
  function onSurfaceShow() {
    const s = surfaceEl(); if (!s) return;
    const tab = s.querySelector('[data-as-report-results]') ? 'report' : s.querySelector('[data-as-policy-form]') ? 'policy' : '';
    if (tab) { if (S.view !== tab) showView(tab); return; }
    if (S.view !== 'work') {
      S.back = ['report', 'policy', 'pick'].includes(S.view) ? S.view : 'list';
      showView('work');
      window.scrollTo({ top: 0 });
    }
    // A case, or a request being edited (its form keeps the case's address).
    const caseId = s.querySelector('[data-as-print],[data-as-create],[data-as-create-loading]') ? AS().page.caseId() : '';
    const complaintId = AS().page.complaintId?.() || '';
    setHash(caseId ? 'case/' + encodeURIComponent(caseId) : s.querySelector('[data-as-create],[data-as-create-loading]') ? (complaintId ? 'complaint/' + encodeURIComponent(complaintId) : 'new') : '');
  }

  // ── Navigation ────────────────────────────────────────────────────────────────────────────
  function go(where, arg) {
    if (AS().page.busy()) return;
    if (where === 'list') {
      S.pickFor = ''; showView('list'); setHash('');
      if (!S.rows) void load(); else { paintList(); void load({ quiet: true }); }
      return;
    }
    if (where === 'report') { if (!can('reports')) return go('list'); showView('report'); setHash('report'); void AS().page.report(); return; }
    if (where === 'policy') { if (!admin()) return go('list'); showView('policy'); setHash('policy'); void AS().page.policy(); return; }
    if (where === 'new' || where === 'pick') { if (!can('transaction')) return go('list'); showView('pick'); setHash('new' + (S.pickFor ? '/' + encodeURIComponent(S.pickFor) : '')); paintPick(); void loadDrafts(); return; }
    if (where === 'case') { S.back = S.view === 'work' ? S.back : (['report', 'policy', 'pick'].includes(S.view) ? S.view : 'list'); void AS().page.open(arg); }
  }

  /** «خطة الحل» of a complaint → its exchange / return request, on this page (owner, Dec 6, 2026). The complaint gives the
   *  products, quantities and issues; a draft the employee left is resumed; a request already recorded opens instead. */
  async function openComplaint(id, { origin = null, draft = null } = {}) {
    if (AS().page.busy()) return;
    const serial = ++S.originSerial, here = () => serial === S.originSerial && pageActive();
    S.back = 'list';
    if (origin && AS().page.suspended(origin)) { void AS().page.fromComplaint(origin); return; }
    showView('work'); setHash('complaint/' + encodeURIComponent(id));
    surfaceEl().innerHTML = `<div class="as-request-loading" role="status">${tr('جارٍ تحميل الشكوى…', 'Loading the complaint…')}</div>`;
    try {
      // Always the complaint as it is now: a copy kept in the page may miss a request already recorded, or a changed plan.
      origin = window.ComplaintFlow.origin(await api('/complaints/' + encodeURIComponent(id)));
      if (!origin.caseId && !draft) { await loadDrafts(); draft = (S.drafts || []).find(d => d.mine && String(d.snap?.complaintId) === String(id)); }
      if (!here()) return;
      if (origin.caseId) { S.view = 'list'; go('case', origin.caseId); return; }
      if (!['exchange', 'return'].includes(origin.kind)) { window.ComplaintFlow.open(id); return; }
      if (draft && draft.kind !== origin.kind) draft = null;
      S.view = 'list';
      void AS().page.fromComplaint(origin, draft ? { ...(draft.snap || {}), draftId: draft.draftId, updatedAt: draft.updatedAt } : null);
    } catch (e) {
      if (!here()) return;
      if (typeof toast === 'function') toast(e?.message || String(e), true);
      go('list');
    }
  }

  function enter() {
    if (!host()) return;
    if (!host().querySelector('#asp-surface')) render();
    const parts = (window.SouliaRoute?.hash ?? location.hash).slice(1).split('/');
    const sub = parts[1] || '', arg = parts[2] ? decodeURIComponent(parts[2]) : '';
    if (sub === 'case' && arg) { if (!S.rows) void load({ quiet: true }); go('case', arg); return; }
    if (sub === 'complaint' && arg) { if (!S.rows) void load({ quiet: true }); const origin = S.origin; S.origin = null; void openComplaint(arg, { origin: String(origin?.complaintId) === arg ? origin : null }); return; }
    if (sub === 'report') return go('report');
    if (sub === 'policy') return go('policy');
    if (sub === 'new') { const ref = arg || ''; if (ref !== S.pickFor) { S.pickFor = ref; if (ref) { S.pickQ = ref; S.pickRows = null; } } return go('new'); }
    go('list');
  }

  // ── Requests list ─────────────────────────────────────────────────────────────────────────
  const matches = (r, q) => !q || [r.client, r.phone, r.originalRef, r.workflow?.ref, r.returnTxRef, r.workflow?.replacementRef, r.workflow?.shipment?.trackingNumber, ...(r.complaints || []).map(c => c.complaintNo)]
    .join(' ').toLowerCase().includes(q);
  const kindChip = r => `<span class="asp-kind is-${r.requestKind === 'exchange' ? 'exc' : 'ret'}">${r.requestKind === 'exchange' ? ICON.exc : ICON.ret}${r.requestKind === 'exchange' ? tr('استبدال', 'Exchange') : tr('استرجاع', 'Return')}</span>`;
  function whenText(iso) {
    if (!iso) return '—';
    const d = new Date(iso); if (isNaN(d)) return '—';
    const loc = tr('ar-EG-u-nu-latn', 'en-GB');
    const day = new Intl.DateTimeFormat(loc, { day: 'numeric', month: 'short', timeZone: 'Africa/Cairo' }).format(d);
    const time = new Intl.DateTimeFormat(loc, { hour: 'numeric', minute: '2-digit', timeZone: 'Africa/Cairo' }).format(d);
    return `${day} · ${time}`;
  }
  /** The amount that still matters for the case, stated in words (never a bare signed figure). */
  function moneyLine(r) {
    const q = r.workflow?.quote; if (!q) return '<span class="asp-muted">—</span>';
    const collect = Number(q.collectDue) || 0, refund = Number(q.refundDue) || 0;
    if (r.requestKind === 'exchange') {
      if (collect > 0) return `<span class="asp-money"><small>${tr('يُحصَّل من العميل', 'To collect')}</small><bdi>${money(collect)}</bdi></span>`;
      if (refund > 0) return `<span class="asp-money"><small>${tr('يُرد للعميل', 'To refund')}</small><bdi>${money(refund)}</bdi></span>`;
      return `<span class="asp-money"><small>${tr('بدون فرق', 'No difference')}</small></span>`;
    }
    return `<span class="asp-money"><small>${tr('يُرد للعميل', 'To refund')}</small><bdi>${money(refund)}</bdi></span>`;
  }
  function shipLine(r) {
    const s = r.workflow?.shipment;
    if (r.workflow?.fulfillmentChannel === 'direct') return `<span class="asp-muted">${tr('تسليم في المخزن', 'Warehouse handover')}</span>`;
    if (!s?.trackingNumber) return '<span class="asp-muted">—</span>';
    // The app's own shipment badge, in the UI language (the stored carrierLabel is Arabic).
    const OS = window.SouliaOrderStatus;
    const badge = OS && s.deliveryId ? OS.badge(OS.resolve({ bostaOrderId: s.deliveryId, bostaStatus: s.carrierStatus || 'CREATED', shipCo: 'Bosta', afterSales: { caseId: String(r._id), kind: r.requestKind, received: !!r.workflow?.receivedAt } }, 'transaction', tr('ar', 'en'))) : '';
    return `<span class="asp-ship">${badge}<bdi dir="ltr">${esc(s.trackingNumber)}</bdi></span>`;
  }
  // The case files table: the shared stage chip (after-sales.js); `data-tone` stays for the old rules and tests.
  const stageHtml = r => AS().stageChip ? AS().stageChip(r, 'asp-stage').replace('<span class="as-stage-chip asp-stage"', `<span class="as-stage-chip asp-stage" data-tone="${toneOf(r)}"`) : `<span class="asp-stage" data-tone="${toneOf(r)}"><i aria-hidden="true"></i>${esc(AS().stageLabel(stageOf(r), r.requestKind, r))}</span>`;

  /** A square icon button with its name in the tooltip and for screen readers. */
  const iconBtn = (kind, id, label) => `<button type="button" class="btn btn-outline btn-sm asp-icon-btn" data-asp-${kind === 'open' ? 'open-btn' : 'edit-btn'}="${esc(id)}" title="${esc(label)}" aria-label="${esc(label)}">${ICON[kind]}</button>`;
  function draftsHtml() {
    const rows = (S.drafts || []).slice().sort((a, b) => (b.mine - a.mine) || (b.updatedAt - a.updatedAt));
    if (!rows.length) return '';
    return `<section class="asp-drafts" aria-labelledby="asp-drafts-h">
      <div class="asp-sec-head"><h3 id="asp-drafts-h">${ICON.draft}${tr('مسودات لم تُسجَّل', 'Unsubmitted drafts')}<span class="asp-count is-quiet">${rows.length}</span>${tip(tr('طلبات بدأ تسجيلها ولم تُرسل للموافقة بعد. تُحفظ تلقائيًا أثناء الكتابة، وتُحذف عند تسجيل الطلب، أو بعد 14 يومًا دون تعديل.', 'Requests started but not yet sent for approval. Saved automatically while writing; deleted once submitted, or after 14 days untouched.'))}</h3></div>
      <div class="asp-draft-list">${rows.map(d => `<article class="asp-drow${d.mine ? '' : ' is-other'}">
        <div class="asp-prow-main">
          <div class="asp-prow-line">${kindChip({ requestKind: d.kind })}<strong><bdi>${esc(d.client || '')}</bdi></strong><span class="asp-muted">${tr('فاتورة', 'Invoice')} <bdi dir="ltr">#${esc(d.ref || '')}</bdi></span></div>
          <div class="asp-prow-meta">${esc(draftWhat(d))} · ${tr('آخر تعديل', 'Last edited')} ${whenText(new Date(d.updatedAt).toISOString())}${d.mine ? '' : ` · ${tr('بواسطة', 'by')} ${esc(d.by || '')}`}</div>
        </div>
        <div class="asp-prow-acts">${d.mine ? `<button type="button" class="btn btn-outline btn-sm asp-act" data-asp-draft-resume="${esc(d.draftId)}">${ICON.edit}${tr('استكمال', 'Resume')}</button>` : ''}<button type="button" class="btn btn-outline btn-sm asp-icon-btn asp-draft-del" data-asp-draft-del="${esc(d.draftId)}" title="${tr('حذف المسودة', 'Delete the draft')}" aria-label="${tr('حذف المسودة', 'Delete the draft')}">${ICON.trash}</button></div>
      </article>`).join('')}</div>
    </section>`;
  }
  function bindDrafts(box) {
    const find = id => (S.drafts || []).find(d => d.draftId === id);
    box.querySelectorAll('[data-asp-draft-resume]').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); resumeDraft(find(b.dataset.aspDraftResume)); }));
    box.querySelectorAll('[data-asp-draft-del]').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); void deleteDraft(find(b.dataset.aspDraftDel)); }));
  }
  /** The complaint a request came from. */
  const complaintTag = r => (r.complaints || []).map(c => `<span class="asp-cmp">${tr('شكوى', 'Complaint')} <bdi dir="ltr">${esc(c.complaintNo || '')}</bdi></span>`).join('');
  function pendingHtml(rows) {
    if (!rows.length) return '';
    const decide = admin();
    return `<section class="asp-pending" aria-labelledby="asp-pending-h">
      <div class="asp-sec-head"><h3 id="asp-pending-h">${decide ? tr('بانتظار قرارك', 'Waiting for your decision') : tr('بانتظار الموافقة على الطلب', 'Awaiting approval')}<span class="asp-count">${rows.length}</span>${tip(decide ? tr('طلبات سجّلها الموظفون. الاعتماد يبدأ التنفيذ، والرفض يغلق الطلب دون أي حركة.', 'Requests submitted by staff. Approving starts the work; rejecting closes the request with no movement.') : tr('طلبات سُجّلت وتنتظر الموافقة قبل التنفيذ.', 'Submitted requests awaiting approval before any work starts.'))}</h3>
        </div>
      <div class="asp-pending-list">${rows.map(r => `<article class="asp-prow" data-asp-open="${esc(r._id)}" tabindex="0" aria-label="${esc((r.workflow?.ref || '') + ' ' + (r.client || ''))}">
        <div class="asp-prow-main">
          <div class="asp-prow-line">${kindChip(r)}<strong><bdi>${esc(r.client || '')}</bdi></strong><span class="asp-muted">${tr('فاتورة', 'Invoice')} <bdi dir="ltr">#${esc(r.originalRef || '')}</bdi></span>${complaintTag(r)}</div>
          <div class="asp-prow-meta"><bdi dir="ltr">${esc(r.workflow?.ref || '')}</bdi> · ${esc(AS().reasonLabel(r.reason))}${r.requestedBy ? ` · ${tr('بواسطة', 'by')} ${esc(r.requestedBy)}` : ''} · ${whenText(r.createdAt)}${r.workflow?.requiresReview ? ` · <span class="asp-flag">${tr('خارج مهلة السياسة', 'Outside the policy window')}</span>` : ''}</div>
        </div>
        <div class="asp-prow-money">${moneyLine(r)}</div>
        <div class="asp-prow-acts">${decide ? `<button type="button" class="btn btn-primary btn-sm asp-act" data-asp-decide="approve" data-id="${esc(r._id)}">${ICON.check}${tr('اعتماد', 'Approve')}</button><button type="button" class="btn btn-outline btn-sm asp-act asp-act-reject" data-asp-decide="reject" data-id="${esc(r._id)}">${ICON.x}${tr('رفض', 'Reject')}</button>` : ''}${AS().canEdit?.(r) ? iconBtn('edit', r._id, tr('تعديل الطلب', 'Edit request')) : ''}${iconBtn('open', r._id, tr('فتح الملف', 'Open case'))}</div>
      </article>`).join('')}</div>
    </section>`;
  }

  function paintList() {
    const box = host()?.querySelector('[data-asp-view="list"]'); if (!box) return;
    if (!S.rows) {
      box.innerHTML = S.error ? errorHtml(S.error) : `<div class="asp-skel" aria-busy="true" aria-label="${tr('جارٍ التحميل', 'Loading')}">${'<div></div>'.repeat(5)}</div>`;
      box.querySelector('[data-asp-retry]')?.addEventListener('click', () => load());
      return;
    }
    const all = S.rows;
    const pending = all.filter(isPending);
    // A repaint inside the search's 150 ms wait used to bring the box back empty: what is typed wins.
    const typedEl = document.activeElement?.matches?.('[data-asp-q]') && box.contains(document.activeElement) ? document.activeElement : null;
    if (typedEl) S.q = typedEl.value;
    const q = S.q.trim().toLowerCase();
    const f = FILTERS.find(x => x.key === S.filter) || FILTERS[0];
    const kindNow = KINDS.find(k => k.key === S.kind) || KINDS[0];
    const byKind = r => kindNow.key === 'all' || r.requestKind === kindNow.key;
    const counts = Object.fromEntries(FILTERS.map(x => [x.key, all.filter(r => byKind(r) && x.test(r)).length]));
    const kindCounts = Object.fromEntries(KINDS.map(k => [k.key, all.filter(r => (k.key === 'all' || r.requestKind === k.key) && f.test(r)).length]));
    const rows = all.filter(r => byKind(r) && f.test(r) && matches(r, q));
    const pages = Math.max(1, Math.ceil(rows.length / S.per));
    if (S.page > pages) S.page = pages;
    const visible = rows.slice((S.page - 1) * S.per, S.page * S.per);
    // A background refresh must not take the cursor out of the search box.
    const typing = document.activeElement?.matches?.('[data-asp-q]') && box.contains(document.activeElement) ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : null;
    box.innerHTML = `${S.error ? `<div class="asp-alert" role="alert">${esc(tr('تعذّر تحديث القائمة: ', 'Could not refresh the list: ') + S.error)}</div>` : ''}
      ${draftsHtml()}
      ${pendingHtml(pending)}
      <section class="asp-files asp-board" aria-labelledby="asp-files-h">
        <div class="asp-board-head"><h3 id="asp-files-h">${tr('ملفات الطلبات', 'Case files')}<span class="asp-count is-quiet">${all.length}</span></h3></div>
        <div class="asp-field" role="search">
          <div class="asp-vsel">
            <button type="button" class="asp-vsel-btn" data-asp-vsel aria-haspopup="true" aria-expanded="${S.vopen}" aria-controls="asp-vpop" title="${tr('تصفية حسب المرحلة والنوع', 'Filter by stage and type')}">${ICON.filter}<span class="asp-vsel-lbl">${esc(tr(f.ar, f.en))}${kindNow.key !== 'all' ? ` · ${esc(tr(kindNow.ar, kindNow.en))}` : ''}</span><b class="asp-vsel-n">${counts[f.key]}</b>${ICON.down}</button>
            <div class="asp-vpop" id="asp-vpop" role="menu"${S.vopen ? '' : ' hidden'}>
              <div class="asp-vpop-h">${tr('المرحلة', 'Stage')}</div>
              ${FILTERS.map(x => `<button type="button" role="menuitemradio" aria-checked="${x.key === f.key}" class="asp-vopt asp-seg-btn${x.key === f.key ? ' is-on' : ''}" data-asp-filter="${x.key}"><span>${esc(tr(x.ar, x.en))}</span><b>${counts[x.key]}</b>${x.key === f.key ? ICON.check : '<i></i>'}</button>`).join('')}
              <div class="asp-vpop-h">${tr('النوع', 'Type')}</div>
              ${KINDS.map(k => `<button type="button" role="menuitemradio" aria-checked="${k.key === kindNow.key}" class="asp-vopt${k.key === kindNow.key ? ' is-on' : ''}" data-asp-kind="${k.key}"><span>${k.icon ? ICON[k.icon] : ''}${esc(tr(k.ar, k.en))}</span><b>${kindCounts[k.key]}</b>${k.key === kindNow.key ? ICON.check : '<i></i>'}</button>`).join('')}
            </div>
          </div>
          <span class="asp-field-sep" aria-hidden="true"></span>
          <label class="asp-field-q">${ICON.search}<span class="asp-sr">${tr('بحث', 'Search')}</span><input type="search" data-asp-q value="${esc(S.q)}" placeholder="${tr('بحث بالعميل أو الفاتورة أو رقم الطلب أو البوليصة', 'Search customer, invoice, request or waybill')}" autocomplete="off"></label>
          <span class="asp-field-count" aria-live="polite">${tr('النتائج', 'Results')}: <b>${rows.length}</b></span>
        </div>
        ${rows.length ? `<div class="asp-table-wrap"><table class="asp-table">
          <thead><tr><th scope="col">${tr('الطلب', 'Request')}</th><th scope="col">${tr('العميل', 'Customer')}</th><th scope="col">${tr('المرحلة', 'Stage')}</th><th scope="col">${tr('الشحنة', 'Shipment')}</th><th scope="col" class="asp-num">${tr('المبلغ', 'Amount')}</th><th scope="col">${tr('التاريخ', 'Date')}</th><th scope="col" class="asp-go"><span class="asp-sr">${tr('فتح', 'Open')}</span></th></tr></thead>
          <tbody>${visible.map(r => `<tr data-asp-open="${esc(r._id)}" tabindex="0">
            <td data-l="${tr('الطلب', 'Request')}"><div class="asp-cell-req">${kindChip(r)}<bdi dir="ltr" class="asp-ref">${esc(r.workflow?.ref || '')}</bdi></div></td>
            <td data-l="${tr('العميل', 'Customer')}"><div class="asp-cell-cust"><strong><bdi>${esc(r.client || '')}</bdi></strong><small>${tr('فاتورة', 'Invoice')} <bdi dir="ltr">#${esc(r.originalRef || '')}</bdi></small>${complaintTag(r)}</div></td>
            <td data-l="${tr('المرحلة', 'Stage')}">${stageHtml(r)}</td>
            <td data-l="${tr('الشحنة', 'Shipment')}"${r.workflow?.shipment?.trackingNumber || r.workflow?.fulfillmentChannel === 'direct' ? '' : ' class="is-empty"'}>${shipLine(r)}</td>
            <td data-l="${tr('المبلغ', 'Amount')}" class="asp-num">${moneyLine(r)}</td>
            <td data-l="${tr('التاريخ', 'Date')}" class="asp-date">${whenText(r.createdAt)}</td>
            <td class="asp-go" aria-hidden="true">${ICON.chev()}</td>
          </tr>`).join('')}</tbody></table></div>
          <div class="pagination asp-pager" id="asp-pagination"></div>`
        : emptyHtml(all.length, q, f)}
      </section>`;
    bindList(box);
    if (rows.length && typeof renderPagination === 'function') renderPagination('asp-pagination', rows.length, S.page, S.per, 'AfterSalesPage.setPage', [15, 30, 50, 100], 'AfterSalesPage.setPer');
    if (typing) { const i = box.querySelector('[data-asp-q]'); i?.focus(); try { i?.setSelectionRange(...typing); } catch (_) { /* search inputs in some browsers */ } }
  }

  function emptyHtml(total, q, f) {
    if (!total) {
      return `<div class="asp-empty"><strong>${tr('لا توجد طلبات استرجاع أو استبدال بعد', 'No return or exchange requests yet')}</strong><p>${tr('عند تسجيل أول طلب سيظهر ملفه هنا مع مراحله وشحنته وتسويته.', 'Once the first request is recorded, its case appears here with its stages, shipment and settlement.')}</p>${can('transaction') ? `<button type="button" class="btn btn-primary btn-sm" data-asp-empty-new>${ICON.plus}${tr('طلب استرجاع / استبدال جديد', 'New return / exchange')}</button>` : ''}</div>`;
    }
    return `<div class="asp-empty"><strong>${q ? tr('لا توجد نتائج مطابقة للبحث', 'No results for this search') : tr('لا توجد طلبات في هذا التصنيف', 'No requests in this view')}</strong><p>${tr('جرّب تصنيفًا آخر أو امسح البحث.', 'Try another view or clear the search.')}</p><button type="button" class="btn btn-outline btn-sm" data-asp-clear>${tr('عرض كل الطلبات', 'Show all requests')}</button></div>`;
  }
  function errorHtml(message) {
    return `<div class="asp-empty is-error" role="alert"><strong>${tr('تعذّر تحميل الطلبات', 'Could not load the requests')}</strong><p>${esc(message)}</p><button type="button" class="btn btn-outline btn-sm" data-asp-retry>${tr('إعادة المحاولة', 'Retry')}</button></div>`;
  }

  if (!window.__aspMenuBound) {
    window.__aspMenuBound = true;
    document.addEventListener('mousedown', e => { if (S.vopen && !e.target.closest?.('.asp-vsel')) { S.vopen = false; paintList(); } }, true);
  }
  function bindList(box) {
    bindDrafts(box);
    box.querySelectorAll('[data-asp-filter]').forEach(b => b.addEventListener('click', () => { S.filter = b.dataset.aspFilter; S.page = 1; S.vopen = false; paintList(); box.querySelector('[data-asp-vsel]')?.focus(); }));
    box.querySelectorAll('[data-asp-kind]').forEach(b => b.addEventListener('click', () => { S.kind = b.dataset.aspKind; S.page = 1; S.vopen = false; paintList(); box.querySelector('[data-asp-vsel]')?.focus(); }));
    const vsel = box.querySelector('[data-asp-vsel]');
    if (vsel) {
      vsel.addEventListener('click', () => { S.vopen = !S.vopen; paintList(); if (S.vopen) box.querySelector('.asp-vopt.is-on')?.focus(); else box.querySelector('[data-asp-vsel]')?.focus(); });
      const pop = box.querySelector('.asp-vpop');
      pop?.addEventListener('keydown', e => {
        const opts = [...pop.querySelectorAll('.asp-vopt')], i = opts.indexOf(document.activeElement);
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); opts[(i + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length]?.focus(); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); S.vopen = false; paintList(); box.querySelector('[data-asp-vsel]')?.focus(); }
      });
    }
    const input = box.querySelector('[data-asp-q]');
    if (input) {
      let t = 0;
      input.addEventListener('input', () => {
        clearTimeout(t);
        t = setTimeout(() => {
          S.q = input.value; S.page = 1;
          const pos = input.selectionStart;
          paintList();
          const again = box.querySelector('[data-asp-q]'); again?.focus(); try { again?.setSelectionRange(pos, pos); } catch (_) { /* search inputs in some browsers */ }
        }, 150);
      });
    }
    box.querySelector('[data-asp-clear]')?.addEventListener('click', () => { S.q = ''; S.filter = 'all'; S.kind = 'all'; S.page = 1; paintList(); });
    box.querySelector('[data-asp-empty-new]')?.addEventListener('click', () => go('new'));
    box.querySelector('[data-asp-retry]')?.addEventListener('click', () => load());
    box.querySelectorAll('[data-asp-decide]').forEach(b => b.addEventListener('click', async e => {
      e.stopPropagation();
      const done = await AS().page.decide(b.dataset.id, b.dataset.aspDecide);
      if (done) void load({ quiet: true });
    }));
    box.querySelectorAll('[data-asp-open-btn]').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); go('case', b.dataset.aspOpenBtn); }));
    box.querySelectorAll('[data-asp-edit-btn]').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); S.back = 'list'; void AS().page.edit(b.dataset.aspEditBtn); }));
    box.querySelectorAll('[data-asp-open]').forEach(row => {
      row.addEventListener('click', e => { if (e.target.closest('button,a,input')) return; go('case', row.dataset.aspOpen); });
      row.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target === row) { e.preventDefault(); go('case', row.dataset.aspOpen); } });
    });
  }

  // ── New request, step 1: the invoice ──────────────────────────────────────────────────────
  function paintPick() {
    const box = host()?.querySelector('[data-asp-view="pick"]'); if (!box) return;
    box.innerHTML = `<div class="asp-pick">
      <header class="asp-pick-head">
        <button type="button" class="as-close as-page-back" data-asp-back aria-label="${tr('رجوع إلى الطلبات', 'Back to requests')}">${ICON.back()}<span>${tr('الطلبات', 'Requests')}</span></button>
        <div><h2>${tr('طلب استرجاع أو استبدال جديد', 'New return or exchange request')}</h2><p>${S.pickFor ? tr('الخطوة 1 من 2 · اختر نوع الطلب', 'Step 1 of 2 · choose the request type') : tr('الخطوة 1 من 2 · اختر فاتورة العميل', 'Step 1 of 2 · choose the customer’s invoice')}</p></div>
      </header>
      <ol class="asp-steps" aria-label="${tr('خطوات الطلب', 'Request steps')}"><li class="is-on"><span>1</span>${S.pickFor ? tr('نوع الطلب', 'Request type') : tr('الفاتورة', 'Invoice')}</li><li><span>2</span>${tr('القطع والتسوية', 'Items and settlement')}</li></ol>
      <label class="asp-search asp-search-lg"${S.pickFor ? ' hidden' : ''}>${ICON.search}<span class="asp-sr">${tr('بحث عن الفاتورة', 'Find the invoice')}</span><input type="search" data-asp-pick-q value="${esc(S.pickQ)}" placeholder="${tr('رقم الفاتورة أو هاتف العميل أو اسمه', 'Invoice number, customer phone or name')}" autocomplete="off" inputmode="search"></label>
      <p class="asp-pick-note"${S.pickFor ? ' hidden' : ''}>${tr('يُقبل الطلب على الفواتير التي سُلِّمت للعميل فقط. الطلب الذي لم يصل للعميل يُعالَج من «فشل التوصيل» في الفاتورة.', 'Requests can be opened only on invoices delivered to the customer. An order that never reached the customer is handled from «Failed delivery» on the invoice.')}</p>
      <div data-asp-pick-results aria-live="polite"></div>
    </div>`;
    box.querySelector('[data-asp-back]').addEventListener('click', () => go('list'));
    const input = box.querySelector('[data-asp-pick-q]');
    let t = 0;
    input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { S.pickQ = input.value; void searchInvoices(); }, 250); });
    input.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); go('list'); } });
    if (!S.pickFor) setTimeout(() => input.focus({ preventScroll: true }), 30);
    if (S.pickRows && S.pickQ === input.value) paintPickResults(); else void searchInvoices();
  }
  /** Invoices are read only for a search (owner, Dec 6, 2026): nothing is listed before the user types. */
  const PICK_MIN = 2;
  async function searchInvoices() {
    const serial = ++S.pickSerial;
    if (S.pickQ.trim().length < PICK_MIN) { S.pickLoading = false; S.pickError = ''; S.pickRows = null; paintPickResults(); return; }
    S.pickLoading = true; S.pickError = ''; paintPickResults();
    try {
      const rows = await api('/after-sales/invoices?q=' + encodeURIComponent(S.pickQ.trim()), { background: true });
      if (serial !== S.pickSerial) return;
      S.pickRows = Array.isArray(rows) ? rows : [];
    } catch (e) {
      if (serial !== S.pickSerial) return;
      S.pickError = e?.message || String(e); S.pickRows = null;
    } finally {
      if (serial === S.pickSerial) { S.pickLoading = false; paintPickResults(); }
    }
  }
  function paintPickResults() {
    const box = host()?.querySelector('[data-asp-pick-results]'); if (!box) return;
    if (S.pickLoading && !S.pickRows) { box.innerHTML = `<div class="asp-skel" aria-busy="true">${'<div></div>'.repeat(4)}</div>`; return; }
    if (S.pickQ.trim().length < PICK_MIN) {
      box.classList.remove('is-stale');
      box.innerHTML = `<div class="asp-empty asp-pick-prompt">${ICON.search}<strong>${tr('ابحث عن فاتورة العميل', 'Find the customer’s invoice')}</strong><p>${tr('اكتب رقم الفاتورة أو رقم هاتف العميل أو اسمه لعرض الفواتير المطابقة.', 'Type the invoice number, the customer’s phone or name to see matching invoices.')}</p></div>`;
      return;
    }
    if (S.pickError) { box.innerHTML = errorHtml(S.pickError).replace(tr('تعذّر تحميل الطلبات', 'Could not load the requests'), tr('تعذّر البحث عن الفواتير', 'Could not search invoices')); box.querySelector('[data-asp-retry]')?.addEventListener('click', searchInvoices); return; }
    const rows = S.pickRows || [];
    if (S.pickFor) { paintKindChooser(box, rows); return; }
    const heading = tr('نتائج البحث', 'Results');
    box.classList.toggle('is-stale', !!S.pickLoading);
    if (!rows.length) {
      box.innerHTML = `<div class="asp-empty"><strong>${tr('لا توجد فاتورة مطابقة', 'No matching invoice')}</strong><p>${tr('ابحث برقم الفاتورة كما يظهر في سجل المعاملات، أو برقم هاتف العميل.', 'Search by the invoice number shown in Transactions, or by the customer’s phone.')}</p></div>`;
      return;
    }
    box.innerHTML = `<div class="asp-pick-cap">${esc(heading)}</div><div class="asp-pick-list">${rows.map(r => {
      const items = (r.items || []).map(i => `${esc(i.name)} <bdi>× ${i.qty}</bdi>`).join(tr('، ', ', ')) + (r.itemCount > (r.items || []).reduce((n, i) => n + i.qty, 0) ? ' …' : '');
      const open = (r.openCases || [])[0];
      const state = !r.delivered
        ? `<span class="asp-stage" data-tone="off"><i aria-hidden="true"></i>${tr('لم يُسلَّم للعميل', 'Not delivered')}</span>`
        : `<span class="asp-stage" data-tone="ok"><i aria-hidden="true"></i>${tr('مُسلَّم', 'Delivered')}${r.deliveredAt ? ' · ' + whenText(r.deliveredAt).split(' · ')[0] : ''}</span>`;
      const acts = r.delivered
        ? `<button type="button" class="btn btn-outline btn-sm" data-asp-pick="${esc(r._id)}" data-kind="return">${ICON.ret}${tr('استرجاع', 'Return')}</button><button type="button" class="btn btn-outline btn-sm" data-asp-pick="${esc(r._id)}" data-kind="exchange">${ICON.exc}${tr('استبدال', 'Exchange')}</button>`
        : `<span class="asp-muted asp-why">${tr('فشل التوصيل له مسار مستقل في الفاتورة', 'Failed delivery has its own path on the invoice')}</span>`;
      return `<article class="asp-inv${r.delivered ? '' : ' is-off'}">
        <div class="asp-inv-main">
          <div class="asp-inv-line"><bdi dir="ltr" class="asp-ref">#${esc(r.ref)}</bdi><strong><bdi>${esc(r.client)}</bdi></strong>${r.phone ? `<bdi dir="ltr" class="asp-muted">${esc(r.phone)}</bdi>` : ''}</div>
          <div class="asp-inv-items">${items || '—'}</div>
          <div class="asp-inv-meta">${state}<span class="asp-muted">${tr('الإجمالي', 'Total')} <bdi>${money(r.total)}</bdi></span>${open ? `<button type="button" class="asp-open-case" data-asp-case="${esc(open._id)}">${tr('عليها طلب مفتوح', 'Has an open request')} <bdi dir="ltr">${esc(open.ref)}</bdi></button>` : ''}</div>
        </div>
        <div class="asp-inv-acts">${acts}</div>
        ${r.delivered ? draftNoteHtml(myDraftFor(r._id)) : ''}
      </article>`;
    }).join('')}</div>`;
    box.querySelectorAll('[data-asp-pick]').forEach(b => b.addEventListener('click', () => { void startFresh(b.dataset.aspPick, b.dataset.kind); }));
    box.querySelectorAll('[data-asp-case]').forEach(b => b.addEventListener('click', () => { S.back = 'pick'; go('case', b.dataset.aspCase); }));
    bindDrafts(box);
  }

  /* Opened from an invoice («طلب استرجاع / استبدال», owner, Dec 6, 2026): no search and no window — that invoice, then
     «ما نوع الطلب؟» with two choices; the choice opens the same form on the page. «فاتورة أخرى» returns to the search. */
  function paintKindChooser(box, rows) {
    const row = rows.find(r => String(r.ref) === String(S.pickFor) && r.delivered) || rows.find(r => String(r.ref) === String(S.pickFor));
    const other = `<button type="button" class="as-link asp-other-inv" data-asp-other>${tr('اختيار فاتورة أخرى', 'Choose another invoice')}</button>`;
    box.classList.remove('is-stale');
    if (!row) { box.innerHTML = `<div class="asp-empty"><strong>${tr('تعذّر العثور على الفاتورة', 'The invoice could not be found')}</strong><p>${tr('ابحث عنها برقمها أو برقم هاتف العميل.', 'Search for it by its number or the customer’s phone.')}</p>${other}</div>`; }
    else {
      const items = (row.items || []).map(i => `${esc(i.name)} <bdi>× ${i.qty}</bdi>`).join(tr('، ', ', '));
      const open = (row.openCases || [])[0];
      const choice = (kind, icon, title, text) => `<button type="button" class="asp-type" data-asp-pick="${esc(row._id)}" data-kind="${kind}"><span class="asp-type-ico">${icon}</span><span class="asp-type-text"><strong>${title}</strong><small>${text}</small></span></button>`;
      box.innerHTML = `<div class="asp-for">
        <article class="asp-inv asp-for-inv${row.delivered ? '' : ' is-off'}"><div class="asp-inv-main">
          <div class="asp-inv-line"><bdi dir="ltr" class="asp-ref">#${esc(row.ref)}</bdi><strong><bdi>${esc(row.client)}</bdi></strong>${row.phone ? `<bdi dir="ltr" class="asp-muted">${esc(row.phone)}</bdi>` : ''}</div>
          <div class="asp-inv-items">${items || '—'}</div>
          <div class="asp-inv-meta"><span class="asp-muted">${tr('الإجمالي', 'Total')} <bdi>${money(row.total)}</bdi></span>${open ? `<button type="button" class="asp-open-case" data-asp-case="${esc(open._id)}">${tr('عليها طلب مفتوح', 'Has an open request')} <bdi dir="ltr">${esc(open.ref || '')}</bdi></button>` : ''}</div>
        </div><div class="asp-inv-acts">${other}</div>${row.delivered ? draftNoteHtml(myDraftFor(row._id)) : ''}</article>
        ${row.delivered ? `<h3 class="asp-for-q">${tr('ما نوع الطلب؟', 'What does the customer want?')}</h3>
        <div class="asp-kinds" role="group" aria-label="${tr('نوع الطلب', 'Request type')}">
          ${choice('return', ICON.ret, tr('استرجاع', 'Return'), tr('يُعيد العميل القطع ويُرد له المبلغ بعد استلامها وفحصها.', 'The customer sends the items back and is refunded after receipt and inspection.'))}
          ${choice('exchange', ICON.exc, tr('استبدال', 'Exchange'), tr('يأخذ العميل منتجًا بديلًا، ويُحسب فرق السعر إن وُجد.', 'The customer gets a replacement; any price difference is worked out.'))}
        </div>` : `<p class="asp-empty">${tr('هذه الفاتورة لم تُسلَّم للعميل؛ الطلب الذي لم يصل يُعالَج من «فشل التوصيل» في الفاتورة.', 'This invoice was not delivered; an order that never arrived is handled from «Failed delivery» on the invoice.')}</p>`}
      </div>`;
    }
    box.querySelectorAll('[data-asp-pick]').forEach(b => b.addEventListener('click', () => { void startFresh(b.dataset.aspPick, b.dataset.kind); }));
    box.querySelectorAll('[data-asp-case]').forEach(b => b.addEventListener('click', () => { S.back = 'pick'; go('case', b.dataset.aspCase); }));
    bindDrafts(box);
    box.querySelector('[data-asp-other]')?.addEventListener('click', () => { S.pickFor = ''; S.pickQ = ''; S.pickRows = null; history.replaceState(null, '', '#after-sales/new'); paintPick(); });
    setTimeout(() => box.querySelector('.asp-type')?.focus({ preventScroll: true }), 30);
  }

  // ── Wiring ────────────────────────────────────────────────────────────────────────────────
  function leave() { AS()?.page?.leave(); }
  function relabel() {
    if (!host()?.querySelector('#asp-surface')) return;
    const view = S.view;
    render();
    if (view === 'work') { showView('list'); paintList(); return; }
    go(view === 'pick' ? 'new' : view);
  }
  /* The sidebar's pending count for this page: requests waiting for a manager (admins act on them). */
  function pendingCount() { return (S.rows || []).filter(isPending).length; }

  window.AfterSalesPage = {
    enter, leave, relabel, pendingCount,
    /** From a complaint: the recorded request, or its form. */
    fromComplaint(origin) { if (origin.caseId) return this.go('case', origin.caseId); S.origin = origin; this.go('complaint', String(origin.complaintId)); },
    /** A background refresh (as after a change elsewhere): redraws only if the requests changed. */
    refresh: () => load({ quiet: true }),
    setPage(p) { S.page = Math.max(1, Number(p) || 1); paintList(); host()?.querySelector('.asp-files')?.scrollIntoView({ block: 'start', behavior: 'instant' }); },
    setPer(n) { S.per = Number(n) || PAGE_SIZE; S.page = 1; paintList(); },
    // go('report'|'policy'|'new'|'list') or go('case', id) — from other pages and links.
    go(tab, arg) { if (typeof navigateTo !== 'function') return; const sub = tab === 'list' ? '' : tab === 'case' && arg ? 'case/' + encodeURIComponent(arg) : tab === 'complaint' && arg ? 'complaint/' + encodeURIComponent(arg) : tab === 'new' ? 'new' + (arg ? '/' + encodeURIComponent(arg) : '') : tab; history.pushState(null, '', '#after-sales' + (sub ? '/' + sub : '')); navigateTo('after-sales', false); },
  };
})();
