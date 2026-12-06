/* Customer list and profile. All analysis comes from the complete server-side order history. */
window.SouliaClients = (() => {
  const CLIENTS_PAGE_SIZE = 30;
  let loadedFilter = '';
  let rows = [], loading = null, loadingPage = 0, loadingQuery = '', loadedAt = 0, loadedPage = 0, loadedQuery = '', loadedRevision = '', profile = null, serial = 0;
  let listTotal = null, listHasMore = false, serverPagedList = false;
  let account = '', dataEpoch = 0;
  let refreshTimer = 0, profileStale = false;
  const profileCache = new Map(), profileTasks = new Map(), ticketCache = new Map(), ticketTasks = new Map();
  const orderSummaries = new Map();
  let summaryRefreshTimer = 0;
  let ticketsOpen = false, listScroll = 0, restoreListScroll = false;
  let navigationState = null;
  const connectedSockets = new WeakSet();
  let filter = 'all', query = '';
  // Segments (owner, Dec 4, 2026): the list is read through one segment and/or governorate; the server returns every
  // segment's count + value and the governorates' counts with each page (GET /clients?segment=&gov=).
  const seg = { segment: '', gov: '', data: null, open: '' };
  const $ = selector => document.querySelector(selector);
  const tr = (ar, en) => currentLang === 'en' ? en : ar;
  const e = value => esc(String(value ?? ''));
  const enc = value => encodeURIComponent(String(value));
  const n = value => fmtN(value);
  const revision = () => String(typeof _apiWriteRevision === 'undefined' ? '' : _apiWriteRevision)
    + ':' + String(typeof _transactionLiveRevision === 'undefined' ? '' : _transactionLiveRevision);
  const labels = {
    delivered: ['تم الاستلام', 'Delivered'], failed: ['فشل الاستلام', 'Failed delivery'],
    cancelledBefore: ['إلغاء قبل التسجيل', 'Cancelled before registration'], cancelledAfter: ['إلغاء بعد التسجيل', 'Cancelled after registration'],
    active: ['طلبات جارية', 'In progress'], returns: ['الاسترجاع', 'Returns'], exchanges: ['الاستبدال', 'Exchanges'],
    unknown: ['نتيجة غير مسجّلة', 'Outcome not recorded'],
    all: ['كل الطلبات', 'All orders'], insufficient: ['سجل غير كافٍ للتقييم', 'Not enough history'],
    reliable: ['منتظم في الاستلام', 'Reliable recipient'], valued: ['عميل مميز', 'Valued customer'],
    confirmFirst: ['تأكيد قبل الشحن', 'Confirm before shipping'], depositRecommended: ['يُفضّل عربون قبل الشحن', 'Deposit recommended'],
    documentedFake: ['بيانات غير صحيحة مسجّلة', 'Invalid details recorded'],
    refused: ['رفض الاستلام', 'Customer refused delivery'], unreachable: ['تعذّر الوصول للعميل', 'Customer unreachable'],
    'bad-address': ['عنوان غير صحيح', 'Incorrect address'], 'courier-error': ['خطأ شركة الشحن', 'Courier error'], lost: ['فقد الشحنة', 'Shipment lost'],
  };
  const label = key => labels[key] ? tr(...labels[key]) : key;
  const tone = p => ['documentedFake', 'depositRecommended'].includes(p.assessment) ? 'risk'
    : p.assessment === 'confirmFirst' ? 'warning' : ['reliable', 'valued'].includes(p.assessment) ? 'good' : 'neutral';
  const badge = p => `<span class="cp-badge cp-${tone(p)}">${e(label(p.assessment))}</span>`;
  const routeKey = () => {
    const parts = (window.SouliaRoute?.hash ?? location.hash).slice(1).split('/');
    if (parts[0] !== 'clients' || parts[1] !== 'profile') return '';
    try { return decodeURIComponent(parts.slice(2).join('/')); } catch { return ''; }
  };
  const pathFor = p => p.profilePath || '#clients/profile/' + enc(p.key);
  // The route as a link: the app speaks '#route', the address bar shows a path (route-path.js).
  const linkFor = route => window.SouliaRoute?.href(route) ?? route;
  const cleanURL = url => new URL(window.SouliaRoute?.clean(url) ?? url);
  const matches = (p, key) => p && (p.key === key || p.code === key || p.code && key.endsWith('~' + p.code));
  const backLink = () => navBackBtnHtml({ forPage: 'clients', cls: 'cp-back' });
  function syncAccount() {
    const session = localStorage.getItem('token') || String(currentUser?._id || currentUser?.username || '');
    if (account === session) return;
    account = session; dataEpoch++; serial++; rows = []; loading = null; loadingPage = 0; loadingQuery = ''; loadedAt = 0; loadedPage = 0; loadedQuery = ''; listTotal = null; listHasMore = false; profile = null;
    profileCache.clear(); profileTasks.clear(); ticketCache.clear(); ticketTasks.clear();
    orderSummaries.clear(); clearTimeout(summaryRefreshTimer);
    selectedClientNames.clear();
  }
  function cached(reference) {
    const item = profileCache.get(reference);
    return item && item.expires > Date.now() && item.revision === revision() ? item.data : null;
  }
  function remember(data, reference) {
    const item = { data, expires: Date.now() + 30000, revision: revision() };
    const named = decodeURIComponent(pathFor(data).split('/').pop());
    [data.key, data.code, named, reference].filter(Boolean).forEach(key => profileCache.set(key, item));
    while (profileCache.size > 80) profileCache.delete(profileCache.keys().next().value);
    return data;
  }
  async function getProfile(reference, force = false) {
    syncAccount();
    const known = !force && cached(reference);
    if (known) return known;
    if (profileTasks.has(reference)) return profileTasks.get(reference);
    // `order:abandoned:<cart id>` — a cart's window opens its customer (owner, Dec 4, 2026), even with no order.
    const lookup = /^order:(transaction|shopify|abandoned):(.+)$/.exec(reference);
    if (!force && lookup) {
      for (const item of new Set(profileCache.values())) {
        if (item.expires <= Date.now() || item.revision !== revision()) continue;
        if (lookup[1] === 'abandoned' ? (item.data.abandoned || []).some(c => c.id === lookup[2])
          : item.data.history.some(r => lookup[1] === 'transaction' ? r.source === 'transaction' && r.id === lookup[2]
          : r.orderId === lookup[2] || r.source === 'shopify' && r.id === lookup[2])) return remember(item.data, reference);
      }
    }
    const url = lookup ? '/clients/order-profile?id=' + enc(lookup[2]) + '&source=' + lookup[1]
      : '/clients/profile?key=' + enc(reference);
    const epoch = dataEpoch;
    const task = api(url).then(data => {
      if (!data?.stats || !Array.isArray(data.history)) throw new Error(tr('بيانات العميل غير متاحة', 'Customer data unavailable'));
      return epoch === dataEpoch ? remember(data, reference) : data;
    }).finally(() => { if (profileTasks.get(reference) === task) profileTasks.delete(reference); });
    profileTasks.set(reference, task);
    return task;
  }
  function view(detail) {
    $('#clients-list-view').hidden = detail;
    $('#clients-profile-view').hidden = !detail;
  }
  function failure(message, retry = 'refresh') {
    return `<div class="cp-empty" role="alert"><p>${e(message)}</p><button class="btn btn-outline" data-cp="${retry}">${tr('إعادة المحاولة', 'Retry')}</button></div>`;
  }
  async function load(force = false) {
    const requestedQuery = String($('#clients-search')?.value || '').trim();
    if (loading && loadingPage === clientsPage && loadingQuery === requestedQuery) return loading;
    const requestedFilter = seg.segment + '|' + seg.gov;
    if (!force && loadedPage === clientsPage && loadedQuery === requestedQuery && loadedFilter === requestedFilter && loadedAt && Date.now() - loadedAt < 30000 && loadedRevision === revision()) return rows;
    const requestedRevision = revision();
    const requestedPage = clientsPage;
    const epoch = dataEpoch;
    loadingPage = requestedPage;
    loadingQuery = requestedQuery;
    const params = new URLSearchParams({ page: String(requestedPage) });
    if (requestedQuery) params.set('q', requestedQuery);
    if (seg.segment) params.set('segment', seg.segment);
    if (seg.gov) params.set('gov', seg.gov);
    loading = api('/clients?' + params.toString()).then(data => {
      if (epoch !== dataEpoch || requestedPage !== clientsPage || requestedQuery !== String($('#clients-search')?.value || '').trim()
        || requestedFilter !== seg.segment + '|' + seg.gov) return rows;
      const envelope = Array.isArray(data) ? { rows: data, total: data.length, hasMore: false } : data;
      if (!Array.isArray(envelope?.rows)) throw new Error(tr('Unable to load clients', 'Unable to load clients'));
      rows = envelope.rows; listTotal = Number.isFinite(envelope.total) ? envelope.total : null;
      listHasMore = !!envelope.hasMore; serverPagedList = !Array.isArray(data);
      loadedAt = Date.now(); loadedPage = requestedPage; loadedQuery = requestedQuery; loadedRevision = requestedRevision; loadedFilter = requestedFilter;
      // Staff get the segment names and governorates without counts (KPIs are admins only) — the menus still draw.
      seg.data = envelope.rules ? { segments: envelope.segments || null, govs: envelope.govs || [], customers: envelope.customers, rules: envelope.rules } : null;
      return rows;
    }).finally(() => { if (epoch === dataEpoch && loadingPage === requestedPage && loadingQuery === requestedQuery) loading = null; });
    return loading;
  }
  function showLoading() {
    const host = $('#clients-grid'); if (!host) return;
    const isList = $('#clients-view-mode')?.value === 'list';
    const bar = (width='70%',height=14,cls='') => `<span class="ss-skeleton ss-field-placeholder ${cls}" style="width:${width};height:${height}px" aria-hidden="true"></span>`;
    host.className = isList ? 'cp-list' : 'cp-client-grid';
    host.setAttribute('aria-busy','true');
    host.innerHTML = isList
      ? `<div class="cp-table-scroll"><table class="cp-table"><thead><tr><th></th><th>${tr('العميل','Client')}</th><th>${tr('التقييم','Assessment')}</th><th>${tr('نجاح الاستلام','Delivery success')}</th><th>${tr('المتبقي','Due')}</th></tr></thead><tbody>${`<tr><td>${bar('16px',16)}</td><td>${bar('140px',18)}<small>${bar('110px',12)}</small></td><td>${bar('110px',24)}</td><td>${bar('44px',18)}</td><td>${bar('70px',18)}</td></tr>`.repeat(6)}</tbody></table></div>`
      : `<article class="cp-client-card" aria-hidden="true"><div class="cp-card-top"><span class="cp-avatar ss-skeleton"></span><div><span class="cp-client-name">${bar('140px',18)}</span><small class="cp-name-orders">${bar('80px',12)}</small><small>${bar('110px',12)}</small></div>${bar('16px',16)}</div><span class="cp-badge">${bar('110px',16)}</span><footer>${bar('140px',12)}</footer></article>`.repeat(6);
  }
  // ── Segments bar ─────────────────────────────────────────────────────────
  // Four groups of written rules (⚠ mirror backend client-segments.util.ts) + governorate chips. A tile shows its
  // count and value; clicking it narrows the list (again = off). The chosen rule is stated in one line.
  const SEG_GROUPS = [
    ['value', ['القيمة', 'Value'], ['top-value', 'high-aov']],
    ['frequency', ['التكرار', 'Frequency'], ['frequent', 'new', 'lapsed']],
    ['chance', ['فرص', 'Opportunities'], ['cart-open', 'cart-only']],
    ['care', ['تحتاج انتباهًا', 'Needs care'], ['returns', 'failed', 'caution']],
  ];
  const SEG_NAME = {
    'top-value': ['الأعلى قيمة', 'Top value'], 'high-aov': ['متوسط طلب مرتفع', 'High order value'],
    frequent: ['يطلبون كثيرًا', 'Frequent buyers'], new: ['عملاء جدد', 'New customers'], lapsed: ['توقفوا عن الطلب', 'Stopped ordering'],
    'cart-open': ['تركوا سلة', 'Left a cart'], 'cart-only': ['سلة فقط بلا طلب', 'Cart, never ordered'],
    returns: ['لهم مرتجعات أو استبدال', 'Returns or exchanges'], failed: ['تعثّر تسليم طلب لهم', 'Failed delivery'], caution: ['تأكيد أو عربون قبل الشحن', 'Confirm or deposit first'],
  };
  const SEG_ICON = {
    value: '<path d="M12 2l2.9 6.3 6.9.7-5.2 4.6 1.5 6.8L12 17l-6.1 3.4 1.5-6.8L2.2 9l6.9-.7z"/>',
    frequency: '<path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 4v5h-5"/>',
    chance: '<circle cx="9" cy="20" r="1.4"/><circle cx="18" cy="20" r="1.4"/><path d="M2.5 3h2.6l2.3 11.2a2 2 0 0 0 2 1.6h8.1a2 2 0 0 0 2-1.5L21.5 7H6.2"/>',
    care: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
    place: '<path d="M12 21s-7-6.2-7-11.5a7 7 0 0114 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
  };
  const segIco = (k, size = 15) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SEG_ICON[k]}</svg>`;
  function segRule(key, r = {}) {
    const top = Math.round((r.topShare || 0.2) * 100), f = r.frequentOrders || 3, nd = r.newDays || 30, ld = r.lapsedDays || 90, lo = r.lapsedOrders || 2, x = r.aovFactor || 1.5;
    return {
      'top-value': tr(`أعلى ${top}% من العملاء حسب قيمة الطلبات المستلَمة.`, `The top ${top}% of customers by delivered order value.`),
      'high-aov': tr(`متوسط طلبهم المستلَم ${x} ضعف متوسط المتجر أو أكثر.`, `Their average delivered order is at least ${x}× the store average.`),
      frequent: tr(`استلموا ${f} طلبات أو أكثر.`, `${f} or more delivered orders.`),
      new: tr(`أول طلب لهم خلال آخر ${nd} يومًا.`, `First order within the last ${nd} days.`),
      lapsed: tr(`طلبوا ${lo} مرات أو أكثر، ولم يطلبوا منذ ${ld} يومًا.`, `${lo}+ orders, none in the last ${ld} days.`),
      'cart-open': tr('لهم سلة متروكة ما زالت قيد المتابعة.', 'They have an abandoned cart still in follow-up.'),
      'cart-only': tr('تركوا سلة ولم يطلبوا أي طلب بعد.', 'They left a cart and have never ordered.'),
      returns: tr('لهم مرتجع أو استبدال واحد على الأقل.', 'At least one return or exchange.'),
      failed: tr('فشل تسليم طلب واحد على الأقل لهم (رفض الاستلام، تعذّر الوصول، عنوان غير صحيح…).', 'At least one delivery failed (refused, unreachable, wrong address…).'),
      caution: tr('تقييم الاستلام يوصي بالتأكيد أو العربون قبل الشحن.', 'The delivery assessment advises confirming or a deposit before shipping.'),
    }[key] || '';
  }
  const govLabel = g => {
    if (!g || g === 'none') return tr('بدون عنوان', 'No address');
    const group = typeof CITY_GROUPS !== 'undefined' ? CITY_GROUPS.find(x => x.bostaEn === g) : null;
    return currentLang === 'en' || !group ? g : group.label;
  };
  const segBadge = p => p.badge && SEG_NAME[p.badge]
    ? `<span class="cs-badge cs-badge-${e(p.badge)}" title="${e(segRule(p.badge, seg.data?.rules))}">${e(tr(...SEG_NAME[p.badge]))}</span>` : '';
  // Two menus (owner, Dec 4, 2026 — the tile grid + chip row became menus: faster to read, take one line):
  // «الشريحة» (grouped, icon per group) and «المحافظة» (with its own search). Counts and values are KPIs —
  // admins only (the server does not even send them to anyone else). Keyboard: ↑/↓, Enter, Escape; outside click closes.
  const canKpi = () => typeof isAdmin === 'function' && isAdmin();
  const segGroupOf = k => (SEG_GROUPS.find(x => x[2].includes(k)) || ['value'])[0];
  const CHECK = '<svg class="cs-check" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
  const CHEV = '<svg class="cs-chev" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
  const ALL_ICON = '<path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 00-3-3.87M16 3.13a4 4 0 010 7.75"/>';
  const allIco = (size = 15) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ALL_ICON}</svg>`;
  const money = v => `<bdi>${fmtN(Math.round(Number(v) || 0))}</bdi> ${tr('ج', 'EGP')}`;
  function segMenuHtml(d) {
    const kpi = canKpi();
    const opt = (key, name, count, value, icon) => {
      const on = seg.segment === key;
      return `<button type="button" role="option" class="cs-opt${on ? ' is-on' : ''}" aria-selected="${on}" data-cs-seg="${e(key)}"${key ? ` title="${e(segRule(key, d.rules))}"` : ''}>
        <span class="cs-opt-ico">${icon || ''}</span><span class="cs-opt-name">${e(name)}</span>
        ${kpi && count != null ? `<span class="cs-opt-kpi"><b><bdi>${n(count)}</bdi></b>${value != null ? `<small>${money(value)}</small>` : ''}</span>` : ''}${on ? CHECK : ''}</button>`;
    };
    return `<div class="cs-pop cs-pop-seg" role="listbox" aria-label="${e(tr('الشريحة', 'Segment'))}">
      ${opt('', tr('كل العملاء', 'All customers'), kpi ? d.customers : null, null, allIco())}
      ${SEG_GROUPS.map(([g, label, keys]) => `<div class="cs-pop-g">${segIco(g, 13)}<span>${e(tr(...label))}</span></div>
        ${keys.map(k => { const st = d.segments?.[k] || {}; return opt(k, tr(...SEG_NAME[k]), st.count, st.value); }).join('')}`).join('')}
    </div>`;
  }
  function govMenuHtml(d) {
    const kpi = canKpi(), govs = d.govs || [];
    const opt = (g, count) => {
      const on = seg.gov === g;
      return `<button type="button" role="option" class="cs-opt${on ? ' is-on' : ''}" aria-selected="${on}" data-cs-gov="${e(g)}" data-cs-find="${e(normalizeUiSearch(g ? govLabel(g) + ' ' + g : ''))}">
        <span class="cs-opt-name">${e(g ? govLabel(g) : tr('كل المحافظات', 'All governorates'))}</span>
        ${kpi && count != null ? `<span class="cs-opt-kpi"><b><bdi>${n(count)}</bdi></b></span>` : ''}${on ? CHECK : ''}</button>`;
    };
    return `<div class="cs-pop cs-pop-gov">
      <label class="cs-find">${segIco('place', 14)}<input type="search" id="cs-gov-find" autocomplete="off" placeholder="${e(tr('بحث عن محافظة…', 'Search governorates…'))}" aria-label="${e(tr('بحث عن محافظة', 'Search governorates'))}"></label>
      <div class="cs-pop-list" role="listbox" aria-label="${e(tr('المحافظة', 'Governorate'))}">
        ${opt('', kpi ? govs.reduce((t, x) => t + (x.count || 0), 0) : null)}${govs.map(x => opt(x.gov, x.count)).join('')}
        <div class="cs-none" hidden>${tr('لا توجد محافظة بهذا الاسم', 'No governorate matches')}</div>
      </div></div>`;
  }
  // The toolbar's tools (owner, Dec 4, 2026 — one field like the Shopify orders tab): sort (admins, as before) ·
  // grid / list · ⋯ exports. Sort and view values stay in the hidden inputs #clients-order-filter / #clients-view-mode.
  const TOOL_ICON = {
    sort: '<path d="M7 4v16M7 20l-3-3M7 20l3-3M17 20V4M17 4l-3 3M17 4l3 3"/>',
    grid: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13"/><circle cx="3.5" cy="6" r="1"/><circle cx="3.5" cy="12" r="1"/><circle cx="3.5" cy="18" r="1"/>',
    more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
    excel: '<path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><path d="M14 2v6h6M9 13l6 6M15 13l-6 6"/>',
    archive: '<path d="M21 8v13H3V8M1 3h22v5H1zM10 12h4"/>',
    csv: '<path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>',
  };
  const toolIco = (k, size = 16) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${TOOL_ICON[k]}</svg>`;
  const SORTS = [['orders', ['الأكثر طلبات', 'Most orders']], ['spent', ['الأعلى إنفاقًا', 'Top spenders']], ['total', ['الأعلى مبيعات', 'Top sales']], ['name', ['أبجدي', 'Alphabetical']]];
  const sortValue = () => $('#clients-order-filter')?.value || 'orders';
  // The list (one line per customer) is the default view (owner, Dec 4, 2026); the grid is one click away.
  const viewValue = () => $('#clients-view-mode')?.value || 'list';
  function toolMenuHtml(kind) {
    const item = (act, label, icon, on) => `<button type="button" role="menuitem" class="cs-opt${on ? ' is-on' : ''}" data-cs-act="${act}"><span class="cs-opt-ico">${icon || ''}</span><span class="cs-opt-name">${e(label)}</span>${on ? CHECK : ''}</button>`;
    if (kind === 'sort') return `<div class="cs-pop cs-pop-tool" role="menu" aria-label="${e(tr('الترتيب', 'Sort'))}">${SORTS.map(([v, l]) => item('sort:' + v, tr(...l), '', sortValue() === v)).join('')}</div>`;
    return `<div class="cs-pop cs-pop-tool" role="menu" aria-label="${e(tr('تصدير', 'Export'))}">
      ${item('excel', tr('تصدير Excel', 'Export to Excel'), toolIco('excel', 15))}
      ${item('archive', tr('نسخة كاملة (Excel متعدد الأوراق)', 'Full offline copy (multi-sheet Excel)'), toolIco('archive', 15))}
      ${item('csv', tr('تصدير CSV', 'Export CSV'), toolIco('csv', 15))}</div>`;
  }
  function paintTools() {
    const host = $('#clients-tools');
    if (!host) return;
    const tool = (kind, label, icon) => `<div class="cs-dd cs-tool-dd${seg.open === kind ? ' is-open' : ''}"><button type="button" class="cs-icon-btn" data-cs-open="${kind}" aria-haspopup="menu" aria-expanded="${seg.open === kind}" title="${e(label)}" aria-label="${e(label)}">${icon}</button>${seg.open === kind ? toolMenuHtml(kind) : ''}</div>`;
    const sortLabel = tr('الترتيب: ', 'Sort: ') + tr(...(SORTS.find(x => x[0] === sortValue()) || SORTS[0])[1]);
    host.innerHTML = `${canKpi() ? tool('sort', sortLabel, toolIco('sort')) : ''}
      <div class="cs-view" role="group" aria-label="${e(tr('طريقة العرض', 'View'))}">
        <button type="button" class="cs-icon-btn" data-cs-act="view:grid" aria-pressed="${viewValue() === 'grid'}" title="${e(tr('عرض الشبكة', 'Grid view'))}" aria-label="${e(tr('عرض الشبكة', 'Grid view'))}">${toolIco('grid')}</button>
        <button type="button" class="cs-icon-btn" data-cs-act="view:list" aria-pressed="${viewValue() === 'list'}" title="${e(tr('عرض القائمة', 'List view'))}" aria-label="${e(tr('عرض القائمة', 'List view'))}">${toolIco('list')}</button>
      </div>
      ${tool('more', tr('تصدير', 'Export'), toolIco('more'))}`;
  }
  function runAction(act) {
    seg.open = '';
    if (act.startsWith('sort:')) { const i = $('#clients-order-filter'); if (i) i.value = act.slice(5); paintSegments(); renderList(); return; }
    if (act.startsWith('view:')) { const i = $('#clients-view-mode'); if (i) i.value = act.slice(5); clientsPage = 1; paintSegments(); renderList(); return; }
    paintSegments();
    if (act === 'excel' && typeof exportClientsExcel === 'function') exportClientsExcel();
    if (act === 'archive' && typeof openArchiveExport === 'function') openArchiveExport('clients');
    if (act === 'csv' && typeof exportClientsCsv === 'function') exportClientsCsv();
  }
  function paintSegments() {
    const host = $('#clients-segments'), ruleHost = $('#clients-rule');
    paintTools();
    if (!host) return;
    const d = seg.data;
    if (!d) { host.innerHTML = ''; if (ruleHost) ruleHost.innerHTML = ''; host.closest('.cs-field')?.classList.remove('has-segs'); return; }
    host.closest('.cs-field')?.classList.add('has-segs');
    const kpi = canKpi();
    const segName = seg.segment ? tr(...SEG_NAME[seg.segment]) : tr('كل العملاء', 'All customers');
    const segCount = kpi ? (seg.segment ? d.segments?.[seg.segment]?.count : d.customers) : null;
    const govName = seg.gov ? govLabel(seg.gov) : tr('كل المحافظات', 'All governorates');
    const trigger = (kind, label, icon, value, count) => `<div class="cs-dd${seg.open === kind ? ' is-open' : ''}${(kind === 'seg' ? seg.segment : seg.gov) ? ' is-set' : ''}">
      <button type="button" class="cs-trigger" data-cs-open="${kind}" aria-haspopup="listbox" aria-expanded="${seg.open === kind}" title="${e(label + ': ' + value)}">
        <span class="cs-trigger-ico">${icon}</span><b class="cs-trigger-val">${e(value)}</b>
        ${count != null ? `<span class="cs-trigger-n"><bdi>${n(count)}</bdi></span>` : ''}${CHEV}</button>
      ${seg.open === kind ? (kind === 'seg' ? segMenuHtml(d) : govMenuHtml(d)) : ''}</div>`;
    host.innerHTML = `${trigger('seg', tr('الشريحة', 'Segment'), seg.segment ? segIco(segGroupOf(seg.segment)) : allIco(), segName, segCount)}
      <span class="cs-sep" aria-hidden="true"></span>
      ${trigger('gov', tr('المحافظة', 'Governorate'), segIco('place'), govName, null)}`;
    if (ruleHost) ruleHost.innerHTML = seg.segment || seg.gov ? `<span class="cs-rule-txt">${seg.segment ? `<b>${e(segName)}</b> — ${e(segRule(seg.segment, d.rules))}` : ''}${seg.segment && seg.gov ? ' · ' : ''}${seg.gov ? `${tr('في', 'in')} <b>${e(govName)}</b>` : ''}</span><button type="button" class="cs-clear" data-cs-clear>${tr('مسح الفلتر', 'Clear filter')}</button>` : '';
    if (seg.open) {
      const pop = document.querySelector('#clients-field .cs-pop');
      if (seg.open === 'gov') $('#cs-gov-find')?.focus({ preventScroll: true });
      else (pop?.querySelector('.cs-opt.is-on') || pop?.querySelector('.cs-opt'))?.focus({ preventScroll: true });
    }
  }
  function openMenu(kind) { seg.open = seg.open === kind ? '' : kind; paintSegments(); }
  function closeMenu(focusTrigger) {
    if (!seg.open) return;
    const kind = seg.open; seg.open = ''; paintSegments();
    if (focusTrigger) $(`#clients-field [data-cs-open="${kind}"]`)?.focus();
  }
  function setSegment(next) {
    if (next.segment !== undefined) seg.segment = next.segment;
    if (next.gov !== undefined) seg.gov = next.gov;
    seg.open = '';
    clientsPage = 1; selectedClientNames.clear();
    paintSegments(); showLoading(); renderList();
  }
  function filterGovs(q) {
    const want = normalizeUiSearch(q || '').trim();
    let shown = 0;
    document.querySelectorAll('#clients-field .cs-pop-gov [data-cs-gov]').forEach(b => {
      const hit = !want || (b.dataset.csGov && b.dataset.csFind.includes(want));
      b.hidden = !hit; if (hit) shown++;
    });
    const none = $('#clients-field .cs-none'); if (none) none.hidden = shown > 0;
  }
  document.addEventListener('click', event => {
    const t = event.target;
    if (!(t instanceof Element)) return;
    if (!t.closest('#clients-field, #clients-rule')) { if (seg.open) closeMenu(false); return; }
    const act = t.closest('[data-cs-act]');
    if (act) { runAction(act.dataset.csAct); return; }
    const opener = t.closest('[data-cs-open]');
    if (opener) { openMenu(opener.dataset.csOpen); return; }
    const so = t.closest('[data-cs-seg]');
    if (so) { setSegment({ segment: so.dataset.csSeg }); $('#clients-field [data-cs-open="seg"]')?.focus(); return; }
    const go = t.closest('[data-cs-gov]');
    if (go) { setSegment({ gov: go.dataset.csGov }); $('#clients-field [data-cs-open="gov"]')?.focus(); return; }
    if (t.closest('[data-cs-clear]')) setSegment({ segment: '', gov: '' });
  });
  document.addEventListener('input', event => { if (event.target?.id === 'cs-gov-find') filterGovs(event.target.value); });
  document.addEventListener('keydown', event => {
    if (!seg.open || !event.target?.closest?.('#clients-field')) return;
    const opts = [...document.querySelectorAll('#clients-field .cs-pop .cs-opt')].filter(o => !o.hidden);
    const i = opts.indexOf(document.activeElement);
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeMenu(true); }
    else if (event.key === 'ArrowDown') { event.preventDefault(); opts[Math.min(opts.length - 1, i + 1)]?.focus(); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); if (i <= 0 && seg.open === 'gov') $('#cs-gov-find')?.focus(); else opts[Math.max(0, i - 1)]?.focus(); }
    else if (event.key === 'Enter' && event.target.id === 'cs-gov-find') { event.preventDefault(); opts[0]?.click(); }
  }, true);
  async function renderList() {
    if (!$('#clients-list-view')) return;
    syncAccount();
    paintTools();
    const key = routeKey();
    if (key) {
      view(true);
      if (profileStale || !cached(key) || !matches(profile, key) || !$('#clients-profile-view').querySelector('.cp-profile')) await showProfile(key);
      else paintProfile();
      return;
    }
    serial++; profile = null; view(false);
    // A restored page number (Back) never reaches page 2+ without «تصفح قائمة العملاء كاملة».
    if (clientsPage > 1 && typeof _canBrowseClients === 'function' && !_canBrowseClients()) clientsPage = 1;
    const host = $('#clients-grid');
    if (!loadedAt && !rows.length) {
      showLoading();
    }
    const epoch = dataEpoch;
    const requestedPage = clientsPage;
    const requestedQuery = String($('#clients-search')?.value || '').trim();
    try { await load(); }
    catch (error) { if (epoch === dataEpoch) { host.innerHTML = failure(error.message); host.setAttribute('aria-busy', 'false'); } return; }
    if (epoch === dataEpoch) host.setAttribute('aria-busy', 'false');
    paintSegments();
    if (epoch !== dataEpoch || requestedPage !== clientsPage || requestedQuery !== String($('#clients-search')?.value || '').trim() || currentPage !== 'clients' || routeKey()) return;
    const tokens = normalizeUiSearch($('#clients-search')?.value || '').split(/\s+/).filter(Boolean);
    const sort = isAdmin() ? $('#clients-order-filter')?.value : 'orders';
    let data = rows.filter(p => {
      const blob = normalizeUiSearch([p.name, ...p.phones, p.email].join(' '));
      return tokens.every(token => blob.includes(token));
    });
    if (!seg.segment || sort !== 'orders') data.sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name) : sort === 'total' ? b.money.total - a.money.total
      : sort === 'spent' ? (b.spent ?? b.money.total) - (a.spent ?? a.money.total) : b.stats.orders - a.stats.orders);
    if (listTotal !== null) clientsPage = Math.max(1, Math.min(clientsPage, Math.ceil(listTotal / CLIENTS_PAGE_SIZE) || 1));
    const pageRows = serverPagedList ? data : data.slice((clientsPage - 1) * CLIENTS_PAGE_SIZE, clientsPage * CLIENTS_PAGE_SIZE);
    const isList = $('#clients-view-mode')?.value === 'list';
    host.className = isList ? 'cp-list' : 'cp-client-grid'; host.style.display = '';
    const select = p => `<input type="checkbox" data-cp-select="${e(p.key)}" aria-label="${e(tr('تحديد ', 'Select ') + p.name)}" ${selectedClientNames.has(p.key) ? 'checked' : ''}>`;
    const name = p => `<a class="cp-client-name" href="${e(linkFor(pathFor(p)))}" data-cp-open="${e(p.key)}">${e(p.name)}</a>${segBadge(p)}<small class="cp-name-orders">${n(p.stats.orders)} ${tr('طلبات', 'orders')}</small>${p.stats.invoices === 0 ? `<small class="cp-no-invoice">${p.stats.orders === 0 && p.stats.abandoned ? tr('سلة متروكة فقط', 'Abandoned cart only') : tr('بدون فاتورة حتى الآن', 'No invoice yet')}</small>` : ''}`;
    const rate = p => p.stats.deliveryRate === null ? '—' : n(p.stats.deliveryRate) + '%';
    // List view = one line per customer (owner, Dec 4, 2026): name + segment badge | phone | orders | assessment |
    // delivery success | total spent (delivered orders — «المتبقي» left the list; it is a carrier-settlement figure).
    const spentOf = p => p.spent != null ? p.spent : p.money.total;
    const listOrders = p => `<bdi>${n(p.stats.orders)}</bdi>${p.stats.invoices === 0 ? ` <span class="cp-row-note">${p.stats.orders === 0 && p.stats.abandoned ? tr('سلة فقط', 'Cart only') : tr('بدون فاتورة', 'No invoice')}</span>` : ''}`;
    const listRow = p => `<tr><td class="cp-c-sel">${select(p)}</td><td class="cp-c-name"><span class="cp-row-name"><a class="cp-client-name" href="${e(linkFor(pathFor(p)))}" data-cp-open="${e(p.key)}" title="${e(p.name)}">${e(p.name)}</a>${segBadge(p)}</span></td>
      <td class="cp-c-phone"><bdi dir="ltr">${e(p.phone || p.email || '—')}</bdi></td><td class="cp-c-orders">${listOrders(p)}</td><td>${badge(p)}</td><td class="cp-c-num">${rate(p)}</td><td class="cp-c-num cp-c-spent">${fmtJ(spentOf(p))}</td></tr>`;
    host.innerHTML = !pageRows.length ? `<div class="cp-empty">${seg.segment || seg.gov ? tr('لا يوجد عملاء في هذه الشريحة', 'No customers in this segment') : tr('لا يوجد عملاء مطابقون', 'No matching clients')}</div>` : isList
      ? `<div class="cp-table-scroll"><table class="cp-table cp-table-rows"><thead><tr><th class="cp-c-sel"></th><th>${tr('العميل', 'Client')}</th><th>${tr('الهاتف', 'Phone')}</th><th>${tr('الطلبات', 'Orders')}</th><th>${tr('التقييم', 'Assessment')}</th><th class="cp-c-num">${tr('نجاح الاستلام', 'Delivery success')}</th><th class="cp-c-num" title="${e(tr('قيمة الطلبات التي استلمها العميل', 'Value of the orders the customer received'))}">${tr('إجمالي ما أنفقه', 'Total spent')}</th></tr></thead><tbody>${pageRows.map(listRow).join('')}</tbody></table></div>`
      : pageRows.map(p => `<article class="cp-client-card" data-cp-card="${e(p.key)}"><div class="cp-card-top"><span class="cp-avatar" aria-hidden="true">${e(p.name.slice(0, 1))}</span><div>${name(p)}<small><bdi>${e(p.phone || p.email || tr('بدون بيانات تواصل', 'No contact details'))}</bdi></small></div>${select(p)}</div>${badge(p)}<footer>${tr('آخر طلب', 'Last order')} · ${e(fmtDate(p.lastOrder))}</footer></article>`).join('');
    const pagination = $('#clients-pagination');
    if (listTotal !== null) renderPagination('clients-pagination', listTotal, clientsPage, CLIENTS_PAGE_SIZE, 'setClientsPage');
    else if (pagination) {
      // Without «تصفح قائمة العملاء كاملة» only page 1 is readable; «›» stays to explain why (privacy notice).
      const more = listHasMore ? `<button class="cp-private-lock" onclick="setClientsPage(2)" title="${e(tr('صفحات العملاء محمية', 'Client pages are private'))}" aria-label="${e(tr('صفحات العملاء محمية', 'Client pages are private'))}"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg></button><span class="cp-private-hint"><svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>${tr('الصفحات الأخرى محمية — ابحث عن العميل بالاسم أو الهاتف', 'Other pages are private — search for the client by name or phone')}</span>` : '';
      pagination.innerHTML = `<div class="pagination"><button disabled>‹</button><button class="active" onclick="setClientsPage(1)">1</button>${more}</div>`;
    }
    updateClientsSelBar();
    if (restoreListScroll) { restoreListScroll = false; requestAnimationFrame(() => window.scrollTo(0, listScroll)); }
  }
  function open(key) {
    if (!_requirePageAccess('clients')) return;
    if (currentPage === 'clients' && !routeKey()) { listScroll = window.scrollY; restoreListScroll = true; }
    const known = cached(key) || rows.find(p => matches(p, key));
    const path = known ? pathFor(known) : '#clients/profile/' + enc(key);
    const invoiceOpen = $('#inv-detail-overlay')?.classList.contains('active');
    const destination = new URL(location.href); destination.hash = path;
    ['sale','purchase','return','tx','invoice'].forEach(param => destination.searchParams.delete(param));
    const address = cleanURL(destination).href;
    if (location.href !== address) history.pushState(null, '', address);
    if (invoiceOpen) closeInvoiceDetail();
    if (currentPage !== 'clients') navigateTo('clients', false);
    else showProfile(routeKey());
    window.scrollTo(0, 0);
  }
  async function showProfile(key) {
    syncAccount();
    const request = ++serial;
    const requestEpoch = dataEpoch;
    if (navigationState?.reference === key) {
      filter = navigationState.filter; query = navigationState.query; ticketsOpen = navigationState.ticketsOpen; navigationState = null;
    } else if (!matches(profile, key)) { filter = 'all'; query = ''; ticketsOpen = false; profileTab = ''; }
    profile = null; view(true);
    const fast = cached(key);
    if (!fast) $('#clients-profile-view').innerHTML = backLink() + `<div class="cp-empty" role="status">${tr('جارٍ تحميل بروفايل العميل…', 'Loading customer profile…')}</div>`;
    try {
      const data = fast || await getProfile(key);
      if (request !== serial || routeKey() !== key || currentPage !== 'clients') return;
      if (requestEpoch !== dataEpoch) return showProfile(key);
      if ((window.SouliaRoute?.hash ?? location.hash) !== pathFor(data)) history.replaceState(null, '', pathFor(data));
      profile = data; profileStale = false; paintProfile();
      $('#clients-profile-view h1')?.focus({ preventScroll: true });
    } catch (error) {
      if (request !== serial || routeKey() !== key) return;
      $('#clients-profile-view').innerHTML = backLink() + failure(error.message, 'retry-profile');
    }
  }
  function reason(row) {
    if (row.reasonCode && typeof cancelReasonLabel === 'function') {
      const title = cancelReasonLabel(row.reasonCode);
      return row.reason && currentLang !== 'en' && row.reason !== title ? row.reason : title;
    }
    return row.reason && row.reason !== row.failureCode ? row.reason : (row.failureCode ? label(row.failureCode) : '');
  }
  function evidence(p) {
    const s = p.stats;
    if (s.fake) return tr(`سُجّل ${s.fake} طلب ببيانات وهمية أو غير صحيحة. راجع التفاصيل قبل الشحن.`, `${s.fake} order(s) recorded with invalid details. Review before shipping.`);
    if (s.recentCustomerIssues) return tr(`${s.recentCustomerIssues} إلغاء أو تعثّر استلام بسبب يخص العميل، ضمن آخر ${s.recentOrders} طلبات محسومة.`, `${s.recentCustomerIssues} customer-related issue(s) in the last ${s.recentOrders} resolved orders.`);
    if (['valued', 'reliable'].includes(p.assessment)) return tr(`استلم ${s.delivered} طلبات بنجاح؛ لا توجد مشكلات تخص العميل في آخر ${s.recentOrders} طلبات محسومة.`, `${s.delivered} successful deliveries; no customer-related issues in the last ${s.recentOrders} resolved orders.`);
    return tr('البيانات الحالية لا تكفي للحكم على انتظام العميل.', 'The available history is insufficient to assess consistency.');
  }
  // «السلات المتروكة» on the profile (owner, Dec 4, 2026): every cart the customer left, newest first — its number
  // opens the cart window on the Shopify page (when the user may open carts), its follow-up status, or the order it
  // became. Carts are never counted as orders above.
  function cartStatus(c) {
    if (c.state === 'recovered' || c.state === 'converted') return { text: tr('أصبحت طلبًا', 'Became an order'), ref: c.orderRef, tone: 'done' };
    const st = (typeof ABANDONED_FU_STATUSES !== 'undefined' ? ABANDONED_FU_STATUSES : []).find(x => x.ar === c.status || x.code === c.status);
    const label = st ? (currentLang === 'en' ? st.en : st.ar) : c.status;
    if (c.state === 'closed') return { text: label || tr('مغلقة', 'Closed'), tone: 'closed' };
    return { text: label || tr('قيد المتابعة', 'In follow-up'), tone: st?.code === 'new' || !st ? 'new' : 'open' };
  }
  function cartsHtml(p) {
    const carts = p.abandoned || [];
    if (!carts.length) return '';
    const canOpen = !!window.SouliaAbandoned?.can?.();
    return `<div class="cp-table-scroll"><table class="cp-table"><thead><tr><th>${tr('السلة', 'Cart')}</th><th>${tr('التاريخ', 'Date')}</th><th>${tr('القيمة', 'Value')}</th><th>${tr('الحالة', 'Status')}</th></tr></thead><tbody>${carts.map(c => {
        const st = cartStatus(c);
        const ref = canOpen ? `<button type="button" class="cp-text-action cp-invoice-link" data-cp-cart="${e(c.id)}"><bdi dir="ltr">#${e(c.ref || '—')}</bdi></button>` : `<bdi dir="ltr">#${e(c.ref || '—')}</bdi>`;
        return `<tr><td>${ref}</td><td>${e(fmtDate(c.date))}</td><td data-cp-amount data-label="${tr('القيمة', 'Value')}">${fmtJ(c.total)}</td><td><span class="cp-cart-st cp-cart-${st.tone}">${e(st.text)}${st.ref ? ` <bdi dir="ltr">#${e(st.ref)}</bdi>` : ''}</span></td></tr>`;
      }).join('')}</tbody></table></div>`;
  }
  // «الفواتير والطلبات» | «السلات المتروكة» are two tabs of ONE card (owner, Dec 4, 2026). A customer with carts but no
  // order opens on the carts tab. The orders' filters and search belong to the orders tab only.
  let profileTab = '';
  function setProfileTab(next) {
    profileTab = next === 'carts' ? 'carts' : 'orders';
    document.querySelectorAll('#clients-profile-view [data-cp-tab]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.cpTab === profileTab)));
    const filters = $('#clients-profile-view .cp-filters'); if (filters) filters.hidden = cartsTab();
    paintOrders();
  }
  const cartsTab = () => profileTab === 'carts' && (profile?.abandoned || []).length > 0;
  function paintProfile() {
    const p = profile, s = p.stats;
    if (!profileTab) profileTab = !s.orders && (p.abandoned || []).length ? 'carts' : 'orders';
    if (navigationState && matches(p, navigationState.reference)) navigationState = null;
    const stat = (value, title, cls = '') => `<div class="cp-metric ${cls}"><strong>${value}</strong><span>${title}</span></div>`;
    const contact = p.phones.length ? p.phones.map(phone => {
      const digits = phone.replace(/\D/g, '');
      const wa = /^01[0125]\d{8}$/.test(digits) ? '2' + digits : /^1[0125]\d{8}$/.test(digits) ? '20' + digits : digits.replace(/^00/, '');
      return `<div class="cp-phone"><a dir="ltr" href="tel:${e(digits)}">${e(phone)}</a><div><a class="cp-text-action" href="https://wa.me/${e(wa)}" target="_blank" rel="noopener">${tr('واتساب', 'WhatsApp')}</a><button class="cp-text-action" data-cp-copy="${e(phone)}">${tr('نسخ', 'Copy')}</button></div></div>`;
    }).join('') : `<p class="cp-muted">${tr('لا يوجد رقم مسجّل', 'No phone recorded')}</p>`;
    const segments = ['delivered', 'failed', 'cancelledBefore', 'cancelledAfter', 'active', ...(s.unknown ? ['unknown'] : [])];
    $('#clients-profile-view').innerHTML = `<div class="cp-profile">
      ${backLink()}
      <header class="cp-header"><div class="cp-identity"><span class="cp-avatar cp-avatar-large" aria-hidden="true">${e(p.name.slice(0, 1))}</span><div><h1 tabindex="-1">${e(p.name)}</h1><div class="cp-header-meta"><span class="cp-name-orders">${n(s.orders)} ${tr('طلبات', 'orders')}</span>${s.abandoned ? `<span class="cp-name-orders cp-name-carts">${n(s.abandoned)} ${tr('سلات متروكة', 'abandoned carts')}</span>` : ''}<bdi class="cp-code">${e(p.code || '')}</bdi><button class="cp-text-action" data-cp="copy-profile">${tr('نسخ الرابط', 'Copy link')}</button></div><p>${tr('عميل منذ', 'Customer since')} ${e(fmtDate(p.firstOrder))} <span>·</span> ${p.lastOrder ? `${tr('آخر طلب', 'Last order')} ${e(fmtDate(p.lastOrder))}` : tr('لم يطلب بعد', 'No order yet')}</p></div></div>${badge(p)}</header>
      <div class="cp-layout"><aside class="cp-sidebar">
        <section class="cp-panel"><h2>${tr('بيانات التواصل', 'Contact details')}</h2>${contact}
          <form id="cp-email-form"><label for="cp-email">${tr('البريد الإلكتروني', 'Email')}</label><div class="cp-email-input"><input id="cp-email" name="email" type="email" maxlength="254" dir="ltr" autocomplete="email" value="${e(p.email || '')}" placeholder="name@example.com"><button class="btn btn-outline btn-sm" type="submit">${tr('حفظ', 'Save')}</button></div><small id="cp-email-status" role="status">${p.emailSource === 'shopify' ? tr('من بيانات Shopify', 'From Shopify') : p.emailSource === 'manual' ? tr('تم تحديثه يدويًا', 'Updated manually') : tr('يُجلب من Shopify عند توفره', 'Imported from Shopify when available')}</small></form>
        </section>
        <section class="cp-panel"><h2>${tr('العناوين المستخدمة', 'Previous addresses')} <span class="cp-count">${n(p.addresses.length)}</span></h2>${p.addresses.length ? p.addresses.map((a, i) => `<article class="cp-address">${i === 0 ? `<span class="cp-muted">${tr('آخر عنوان مستخدم', 'Most recently used')}</span>` : ''}<h3 class="cp-address-location">${e([...new Set([a.gov, a.city].filter(Boolean))].join(' · ') || tr('العنوان', 'Address'))}</h3><p>${e(a.address || '—')}</p><div><time>${e(fmtDate(a.date))}</time><button class="cp-text-action" data-cp-copy="${e([a.address, a.city, a.gov].filter(Boolean).join('، '))}">${tr('نسخ', 'Copy')}</button></div></article>`).join('') : `<p class="cp-muted">${tr('لا توجد عناوين مسجّلة', 'No addresses recorded')}</p>`}</section>
      </aside><div class="cp-main">
        <section class="cp-panel cp-behavior"><div class="cp-section-title"><h2>${tr('سجل الاستلام', 'Delivery history')}</h2><span class="cp-muted">${n(s.orders)} ${tr('طلب فعلي', 'actual orders')}</span></div>
          <div class="cp-delivery-summary"><div class="cp-success"><strong>${s.deliveryRate === null ? '—' : n(s.deliveryRate) + '%'}</strong><span>${tr('نجاح الاستلام', 'Delivery success')}</span><small>${tr('من الشحنات المحسومة فقط', 'Resolved shipments only')}</small></div><div class="cp-evidence"><p>${e(evidence(p))}</p><div class="cp-outcome-bar" aria-hidden="true">${segments.filter(k => s[k]).map(k => `<span class="cp-segment-${k}" style="flex:${s[k]}"></span>`).join('')}</div><div class="cp-outcomes">${segments.map(k => `<button class="cp-outcome" data-cp-filter="${k}"><i class="cp-dot cp-segment-${k}" aria-hidden="true"></i><b>${n(s[k])}</b> ${label(k)}</button>`).join('')}</div></div></div>
          <details class="cp-method"><summary>${tr('كيف يُحسب التقييم؟', 'How is this assessed?')}</summary><p>${tr('نسبة الاستلام = التسليم المؤكد ÷ (التسليم المؤكد + فشل التسليم النهائي). تُستبعد الطلبات الجارية والإلغاء قبل الشحن. لا يُعد الدفع إثباتًا للتسليم. لا تُحسب أخطاء الشركة أو الشحن أو الأسباب المجهولة ضد العميل. التقييم يراجع آخر 10 طلبات محسومة: تنبيه بعد واقعة تخص العميل، وتوصية عربون بعد واقعتين بنسبة 40% على الأقل من هذه الطلبات. انتظام بعد 3 استلامات بنسبة 80%، وتميّز بعد 5 بنسبة 90% دون وقائع حديثة تخص العميل. المرتجع بعد الاستلام منفصل. الطلبات التجريبية والمكررة وأخطاء الإدخال مستبعدة.', 'Delivery rate = confirmed deliveries ÷ (confirmed deliveries + final failed deliveries). In-progress orders and pre-shipping cancellations are excluded. Payment is not delivery proof. Company, courier and unknown causes do not count against the customer. Assessment uses the last 10 resolved orders: one customer-related incident prompts confirmation; two at a rate of at least 40% prompt a deposit recommendation. Reliable: 3 deliveries at 80%; valued: 5 at 90%, without recent customer-related incidents. After-sales returns are separate. Test, duplicate and data-entry-error orders are excluded.')}</p></details>
        </section>
        <section class="cp-finances" aria-label="${tr('ملخص الحساب', 'Account summary')}">${stat(fmtJ(p.money.total), tr('قيمة الفواتير', 'Invoice total'))}${stat(fmtJ(p.money.paid), tr('المدفوع فعليًا', 'Actual payments'))}${stat(fmtJ(p.money.remaining), tr('المتبقي', 'Due'), p.money.remaining > 0 ? 'cp-due' : '')}${stat(fmtJ(p.money.returns), tr('مرتجعات معتمدة', 'Approved returns'))}</section>
        ${hasPerm('complaints') ? `<details class="cp-panel cp-tickets" id="cp-ticket-panel" ${ticketsOpen ? 'open' : ''}><summary><span>${tr('التذاكر', 'Tickets')}<small>${tr('المتابعات والشكاوى', 'Follow-ups & complaints')}</small></span><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6"><path d="m9 5 7 7-7 7"/></svg></summary><div class="cp-ticket-body"><div class="cp-ticket-actions"><label for="cp-ticket-order">${tr('الطلب المرتبط', 'Related order')}</label><select id="cp-ticket-order">${p.history.filter(r => !r.excluded).map(r => `<option value="${e(r.source + ':' + r.id)}">#${e(r.ref)} · ${e(fmtDate(r.date))}</option>`).join('')}</select><button type="button" class="btn btn-outline btn-sm" data-cp="new-ticket">${tr('إضافة تذكرة', 'Add ticket')}</button></div><div id="cp-ticket-results"></div></div></details>` : ''}
        <section class="cp-panel cp-orders"><div class="cp-section-title">${(p.abandoned || []).length ? `<div class="cp-tabs" role="tablist" aria-label="${tr('سجل العميل', 'Customer history')}">
          <button type="button" role="tab" class="cp-tab" data-cp-tab="orders" aria-selected="${!cartsTab()}">${tr('الفواتير والطلبات', 'Invoices & orders')} <span class="cp-count">${n(p.history.length)}</span></button>
          <button type="button" role="tab" class="cp-tab" data-cp-tab="carts" aria-selected="${cartsTab()}">${tr('السلات المتروكة', 'Abandoned carts')} <span class="cp-count">${n(p.abandoned.length)}</span></button></div>`
          : `<h2>${tr('الفواتير والطلبات', 'Invoices & orders')}</h2>`}<input id="cp-order-search" type="search" aria-label="${tr('بحث برقم الطلب', 'Search order number')}" placeholder="${tr('بحث برقم الطلب…', 'Search order number…')}" value="${e(query)}"></div><div class="cp-filters" role="group" aria-label="${tr('تصفية الطلبات', 'Filter orders')}"${cartsTab() ? ' hidden' : ''}>${['all', ...segments, 'returns', 'exchanges'].map(k => `<button type="button" data-cp-filter="${k}" aria-pressed="${filter === k}">${label(k)} <span>${n(k === 'all' ? p.history.length : s[k] || 0)}</span></button>`).join('')}</div><div id="cp-order-results"></div></section>
      </div></div></div>`;
    paintOrders();
    if (ticketsOpen) loadTickets();
    if (typeof syncNavigationShell === 'function') syncNavigationShell();
  }
  function orderStatusBadge(row, isReturn) {
    const state = row.orderState;
    const unknown = row.outcome === 'unknown' && row.source === 'transaction' && state
      && !state.pickupStatus && !state.bostaStatus && !state.hasShipment && !state.deliverySource;
    if (!isReturn && state && !unknown) {
      return SouliaOrderStatus.badge(SouliaOrderStatus.resolve(state, row.source, currentLang));
    }
    return `<span class="cp-result cp-result-${e(row.outcome || 'returns')}">${e(isReturn ? label('returns') : label(row.outcome))}</span>`;
  }
  const canOpenCase = () => isAdmin() || ['transaction', 'movements', 'reports', 'inventory-units-condition', 'shopify-prepare-ship', 'complaints', 'pickup-orders'].some(hasPerm);
  function caseInvoice(id, ref, title) {
    return id ? `<small>${title} <a class="cp-invoice-link" href="/transactions/orders/view/sales-${enc(ref)}" data-cp-invoice="${e(id)}" data-cp-source="transaction"><bdi>#${e(ref || '—')}</bdi></a></small>` : '';
  }
  function paintAfterSales(data) {
    const refund = tr('رُد للعميل فعليًا', 'Refund paid'), collect = tr('فرق تم تحصيله', 'Difference collected');
    $('#cp-order-results').innerHTML = data.length ? `<div class="cp-table-scroll"><table class="cp-table cp-after-sales-table"><thead><tr><th>${tr('العملية والفواتير', 'Case & invoices')}</th><th>${tr('التاريخ', 'Date')}</th><th>${tr('قيمة المرتجع', 'Return value')}</th><th>${refund}</th><th>${collect}</th><th>${tr('الحالة والسبب', 'Status & reason')}</th></tr></thead><tbody>${data.map(row => {
      const stage = row.reversed ? tr('تم التراجع', 'Reversed') : window.AfterSales?.stageLabel?.(row.stage, row.kind) || row.status;
      const why = row.reason && row.reason !== row.reasonCode ? row.reason : window.AfterSales?.reasonLabel?.(row.reasonCode) || row.reason;
      const reference = row.caseId && canOpenCase() ? `<button type="button" class="cp-text-action cp-invoice-link" data-cp-case="${e(row.caseId)}"><bdi>${e(row.ref)}</bdi></button>`
        : row.id ? `<a class="cp-invoice-link" href="/transactions/orders/view/sales-${enc(row.returnRef || row.ref)}" data-cp-invoice="${e(row.id)}" data-cp-source="transaction"><bdi>#${e(row.ref)}</bdi></a>` : `<bdi>${e(row.ref)}</bdi>`;
      return `<tr class="${row.reversed || row.stage === 'cancelled' ? 'cp-excluded' : ''}"><td>${reference}<small>${row.kind === 'exchange' ? label('exchanges') : label('returns')}</small>${caseInvoice(row.originalId, row.originalRef, tr('الأصل', 'Original'))}${caseInvoice(row.replacementId, row.replacementRef, tr('البديل', 'Replacement'))}${row.caseId ? caseInvoice(row.id, row.returnRef, tr('فاتورة المرتجع', 'Return invoice')) : ''}</td><td>${e(fmtDate(row.date))}</td><td data-cp-amount data-label="${tr('قيمة المرتجع', 'Return value')}">${fmtJ(row.total)}</td><td data-cp-amount data-label="${refund}">${fmtJ(row.refunded)}${row.refundDue > 0 ? `<small>${tr('مستحق للعميل', 'Refund due')}: ${fmtJ(row.refundDue)}</small>` : ''}</td><td data-cp-amount data-label="${collect}">${fmtJ(row.collected)}${row.collectDue > 0 ? `<small>${tr('متبقي للتحصيل', 'To collect')}: ${fmtJ(row.collectDue)}</small>` : ''}</td><td><span class="cp-result">${e(stage)}</span>${why ? `<small class="cp-order-reason">${e(why)}</small>` : ''}</td></tr>`;
    }).join('')}</tbody></table></div>` : `<div class="cp-empty">${tr('لا توجد عمليات في هذا القسم', 'No cases in this section')}</div>`;
  }
  function paintOrders() {
    if (!profile) return;
    const search = $('#cp-order-search'); if (search) search.hidden = cartsTab();
    if (cartsTab()) { $('#cp-order-results').innerHTML = cartsHtml(profile); return; }
    const isReturn = filter === 'returns';
    const isAfterSales = isReturn || filter === 'exchanges';
    const data = (isAfterSales ? profile.returns : profile.history).filter(r => (isAfterSales ? r.kind === (isReturn ? 'return' : 'exchange') : filter === 'all' || r.outcome === filter)
      && normalizeUiSearch(isAfterSales ? [r.ref, r.originalRef, r.replacementRef, r.returnRef].join(' ') : r.ref).includes(normalizeUiSearch(query)));
    document.querySelectorAll('#clients-profile-view [data-cp-filter]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.cpFilter === filter)));
    if (isAfterSales) { paintAfterSales(data); return; }
    $('#cp-order-results').innerHTML = data.length ? `<div class="cp-table-scroll"><table class="cp-table"><thead><tr><th>${tr('الطلب', 'Order')}</th><th>${tr('التاريخ', 'Date')}</th><th>${tr('الإجمالي', 'Total')}</th>${isReturn ? '' : `<th>${tr('المدفوع', 'Paid')}</th><th>${tr('المتبقي', 'Due')}</th>`}<th>${tr('الحالة والسبب', 'Status & reason')}</th></tr></thead><tbody>${data.map(r => `<tr class="${r.excluded ? 'cp-excluded' : ''}"><td>${r.id ? `<a href="${r.source === 'shopify' ? '#shopify-orders' : '#transactions/orders/view/sales-' + enc(r.ref)}" class="cp-invoice-link" data-cp-invoice="${e(r.id)}" data-cp-source="${e(r.source || 'transaction')}"><bdi>#${e(r.ref || '—')}</bdi></a>` : e(r.ref)}${r.replacement ? `<small>${tr('بديل استبدال', 'Exchange replacement')} · #${e(r.originalRef)}</small>` : ''}${r.source === 'shopify' ? `<small>Shopify · ${tr('بدون فاتورة', 'Not registered')}</small>${r.paid > 0 ? `<small class="cp-deposit-paid">${r.paidVia === 'Paymob' ? (r.paid >= r.total - 0.5 ? tr('مدفوع بالكامل · Paymob', 'Fully paid · Paymob') : tr('مدفوع إلكترونيًا · Paymob', 'Paid online · Paymob')) : tr('عربون مدفوع', 'Deposit paid')}</small>` : ''}` : ''}</td><td>${e(fmtDate(r.date))}</td><td data-cp-amount data-label="${tr('الإجمالي', 'Total')}">${fmtJ(r.total)}</td>${isReturn ? '' : `<td data-cp-amount data-label="${tr('المدفوع', 'Paid')}">${fmtJ(r.paid)}${r.paidVia === 'Paymob' && r.paid > 0 ? `<small>${r.remaining <= 0 && r.source !== 'shopify' ? tr('مدفوع بالكامل · Paymob', 'Fully paid · Paymob') : 'Paymob'}</small>` : ''}${r.creditApplied > 0 ? `<small>${tr('رصيد مرتجع مستخدم', 'Return credit applied')}: ${fmtJ(r.creditApplied)}</small>` : ''}</td><td data-cp-amount data-label="${tr('المتبقي', 'Due')}">${fmtJ(r.remaining)}</td>`}<td>${orderStatusBadge(r, isReturn)}${r.excluded ? `<small>${tr('مستبعد من التقييم', 'Excluded from assessment')}</small>` : ''}${reason(r) ? `<small class="cp-order-reason">${e(reason(r))}</small>` : !isReturn && ['failed', 'cancelledBefore', 'cancelledAfter'].includes(r.outcome) ? `<small>${tr('السبب غير مسجّل', 'Reason not recorded')}</small>` : ''}</td></tr>`).join('')}</tbody></table></div>` : `<div class="cp-empty">${tr('لا توجد طلبات في هذا القسم', 'No orders in this section')}</div>`;
  }
  async function loadTickets(force = false) {
    const p = profile, host = $('#cp-ticket-results');
    if (!p || !host || !hasPerm('complaints')) return;
    const saved = ticketCache.get(p.key);
    if (!force && saved && saved.expires > Date.now() && saved.revision === revision()) { paintTickets(saved.data); return; }
    host.innerHTML = `<p class="cp-muted" role="status">${tr('جارٍ تحميل التذاكر…', 'Loading tickets…')}</p>`;
    try {
      let task = ticketTasks.get(p.key);
      if (!task) {
        const epoch = dataEpoch;
        task = api('/clients/tickets?key=' + enc(p.key)).then(data => {
          if (!Array.isArray(data?.rows)) throw new Error(tr('تعذّر تحميل التذاكر', 'Unable to load tickets'));
          if (epoch === dataEpoch) ticketCache.set(p.key, { data, expires: Date.now() + 30000, revision: revision() });
          while (ticketCache.size > 20) ticketCache.delete(ticketCache.keys().next().value);
          return data;
        }).finally(() => { if (ticketTasks.get(p.key) === task) ticketTasks.delete(p.key); });
        ticketTasks.set(p.key, task);
      }
      const data = await task;
      if (profile?.key === p.key && host.isConnected) paintTickets(data);
    } catch (error) { if (host.isConnected) host.innerHTML = failure(error.message, 'tickets-retry'); }
  }
  function paintTickets(data) {
    const host = $('#cp-ticket-results');
    if (!host) return;
    host.innerHTML = data.rows.length ? `<div class="cp-ticket-list">${data.rows.map(t => `<article class="cp-ticket"><div><a class="cp-invoice-link" href="/${t.kind === 'followup' ? 'complaints/fu/view/' : 'complaints/view/'}${enc(t.number)}" data-cp-ticket="${e(t.number)}" data-cp-kind="${e(t.kind)}"><bdi>${e(t.number)}</bdi></a><span class="cp-muted">${t.kind === 'followup' ? tr('متابعة', 'Follow-up') : tr('شكوى', 'Complaint')}</span><span class="cp-ticket-status">${e(t.status)}</span></div><p>${e(t.subject)}</p><small>${e([t.ref ? '#' + t.ref : '', t.assignedTo, fmtDate(t.date)].filter(Boolean).join(' · '))}</small></article>`).join('')}</div>${data.hasMore ? `<a class="cp-text-action" href="#complaints">${tr('عرض بقية التذاكر في خدمة العملاء', 'View remaining tickets in Customer Care')}</a>` : ''}`
      : `<p class="cp-muted cp-ticket-empty">${tr('لا توجد متابعات أو شكاوى مسجّلة لهذا العميل.', 'No follow-ups or complaints recorded for this customer.')}</p>`;
  }
  async function newTicket() {
    if (!profile || !_requirePageAccess('complaints')) return;
    const selected = $('#cp-ticket-order')?.value;
    const row = profile.history.find(r => r.source + ':' + r.id === selected);
    if (!row) return;
    try {
      if (row.source === 'shopify') { await openShopifyOrderFollowup(row.ref, row.id); return; }
      const data = await api('/transactions/' + enc(row.id));
      const i = transactions.findIndex(r => String(r._id) === row.id);
      if (i >= 0) transactions[i] = data; else transactions.push(data);
      openAddTicketModal(row.id);
    } catch (error) { toast(error.message, true); }
  }
  function customerLink(tx, source = 'transaction') {
    if (!hasPerm('clients')) return e(tx.client || '—');
    const reference = 'order:' + source + ':' + tx._id;
    const known = cached(reference);
    return `<a class="cp-invoice-customer" href="${e(linkFor(known ? pathFor(known) : '#clients/profile/' + enc(reference)))}" data-cp-customer="${e(reference)}">${e(tx.client || '—')}</a>`;
  }
  async function invoice(id, source) {
    try {
      if (source === 'shopify') {
        if (!_requirePageAccess('shopify-orders')) return;
        const ready = await window.souliaLibraryReady('shopifyOrders');
        if (!ready) throw new Error(tr('تعذّر فتح الطلب', 'Unable to open order'));
        const data = await api('/shopify/orders/detail/' + enc(id));
        const i = _shopifyOrders.findIndex(r => String(r._id) === id);
        if (i >= 0) _shopifyOrders[i] = data; else _shopifyOrders.push(data);
        openSpOrderPeek(id);
      } else {
        if (!_requirePageAccess('invoice-view')) return;
        const data = await api('/transactions/' + enc(id));
        const i = transactions.findIndex(r => String(r._id) === id);
        if (i >= 0) transactions[i] = data; else transactions.push(data);
        openOrderView(id);
      }
    } catch (error) { toast(error.message, true); }
  }
  async function orderEvidence(order, panel) {
    if (!hasPerm('clients') || !panel) return;
    syncAccount();
    const host = panel.querySelector('.cp-order-evidence');
    if (!host) return;
    const reference = 'order:shopify:' + order._id, entry = orderSummaryEntry(order);
    const paint = p => {
      if (!p || !host.isConnected || panel.dataset.order !== String(order._id)) return;
      const html = orderSummaryContent(p, order);
      if (host.innerHTML !== html) host.innerHTML = html;
      host.setAttribute('aria-busy', 'false');
      const link = panel.querySelector('.sp-pk-client [data-cp-customer]');
      if (link) link.href = linkFor(pathFor(p));
    };
    paint(entry.data);
    if (entry.data && entry.epoch === dataEpoch && entry.signature === summarySignature(order) && Date.now() - entry.checkedAt < 30000) return;
    if (!entry.task && (Date.now() < entry.retryAt || Date.now() - entry.startedAt < 1000)) {
      if (!entry.retryAt) scheduleOrderSummary(1000 - (Date.now() - entry.startedAt));
      return;
    }
    try {
      if (!entry.task) {
        const epoch = dataEpoch, signature = summarySignature(order);
        entry.startedAt = Date.now();
        entry.task = getProfile(reference, entry.force || !!entry.data && entry.signature !== signature).then(p => {
          if (orderSummaries.get(reference) !== entry || epoch !== dataEpoch) return null;
          Object.assign(entry, { data: p, checkedAt: Date.now(), epoch, signature, retryAt: 0, force: false });
          return p;
        }).finally(() => { entry.task = null; });
      }
      const p = await entry.task;
      if (orderSummaries.get(reference) !== entry) return;
      if (p) paint(p); else scheduleOrderSummary(1000);
    } catch {
      if (orderSummaries.get(reference) !== entry) return;
      entry.retryAt = Date.now() + 10000;
      if (!entry.data && host.isConnected) {
        host.innerHTML = `<span class="cp-badge cp-neutral">${tr('غير متاح', 'Unavailable')}</span>`;
        host.setAttribute('aria-busy', 'false');
      }
    }
  }
  function scheduleOrderSummary(delay = 200) {
    clearTimeout(summaryRefreshTimer);
    summaryRefreshTimer = setTimeout(() => {
      const panel = $('#sp-peek .sp-peek');
      const order = panel && typeof _spOrderById === 'function' && _spOrderById(panel.dataset.order);
      if (order) orderEvidence(order, panel);
    }, Math.max(0, delay));
  }
  const summarySignature = order => JSON.stringify([order.status, order.cancelled, order.deliveredAt, order.bostaShippingStatus, order.cancelReasonCode]);
  function orderSummaryEntry(order) {
    const reference = 'order:shopify:' + order._id;
    const identity = JSON.stringify([String(order.phone || '').replace(/\D/g, ''), order.shopifyCustomerId, order.shopifyId]);
    let entry = orderSummaries.get(reference);
    if (!entry || entry.identity !== identity) {
      const force = !!entry;
      entry = { identity, data: null, epoch: -1, checkedAt: 0, startedAt: 0, retryAt: 0, task: null, force };
      orderSummaries.set(reference, entry);
      while (orderSummaries.size > 50) orderSummaries.delete(orderSummaries.keys().next().value);
    }
    return entry;
  }
  function orderSummaryContent(p, order) {
    const history = p.history.filter(r => !r.excluded).slice().reverse();
    const position = history.findIndex(r => r.source === 'shopify' && r.id === String(order._id)
      || r.orderId === String(order._id) || order.shopifyId && r.shopifyId === String(order.shopifyId));
    const count = position + 1;
    const suffix = count % 100 >= 11 && count % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[count % 10] || 'th');
    const title = count ? tr(`الطلب ${n(count)}`, `${n(count)}${suffix.toUpperCase()} order`)
      : p.stats.orders ? tr(`${n(p.stats.orders)} طلبات`, `${n(p.stats.orders)} orders`) : tr('طلب مستبعد', 'Excluded order');
    const fullTitle = count ? tr(`الطلب رقم ${n(count)}`, `${n(count)}${suffix} order`) : title;
    const previous = position >= 0 ? history.slice(0, position) : history;
    const delivered = previous.filter(r => r.outcome === 'delivered').length;
    const failed = previous.filter(r => r.outcome === 'failed').length;
    const cancelled = previous.filter(r => ['cancelledBefore', 'cancelledAfter'].includes(r.outcome)).length;
    const parts = [];
    const add = (text, kind = '') => parts.push({ text, kind });
    if (delivered) add(tr(delivered === 1 ? 'استلم طلبًا سابقًا' : delivered === 2 ? 'استلم طلبين سابقًا'
      : `استلم ${n(delivered)} ${delivered <= 10 ? 'طلبات' : 'طلبًا'} سابقًا`, `${n(delivered)} ${delivered === 1 ? 'order' : 'orders'} delivered before`), 'delivered');
    if (failed) add(tr(`${n(failed)} تعثّر`, `${n(failed)} failed`));
    if (cancelled) add(tr(`${n(cancelled)} ملغي`, `${n(cancelled)} cancelled`));
    const rate = delivered + failed ? Math.round(delivered / (delivered + failed) * 100) : null;
    if (rate !== null) add(tr(`نجاح ${n(rate)}%`, `${n(rate)}% success`), rate >= 80 ? 'positive' : '');
    if (p.assessment === 'documentedFake') add(tr('بيانات غير صحيحة', 'Invalid details'));
    else if (p.assessment === 'depositRecommended') add(tr('يُفضّل عربون', 'Deposit advised'));
    else if (p.assessment === 'confirmFirst') add(tr('تأكيد قبل الشحن', 'Confirm before shipping'));
    const summary = parts.map(part => part.text).join(' · ');
    const check = '<svg class="cp-summary-check" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m8 12 2.5 2.5L16 9"/></svg>';
    const content = parts.map(part => `<span class="cp-summary-part${part.kind ? ' cp-summary-' + part.kind : ''}">${part.kind === 'delivered' ? check : ''}${e(part.text)}</span>`).join(' <span class="cp-summary-divider" aria-hidden="true">·</span> ');
    return `<span class="cp-badge cp-${tone(p)}" title="${e(fullTitle)}" aria-label="${e(fullTitle)}">${e(title)}</span>${summary ? `<small class="cp-order-summary" title="${e(summary)}">${content}</small>` : ''}`;
  }
  function orderSummary(order) {
    if (!hasPerm('clients')) return '';
    syncAccount();
    const entry = orderSummaryEntry(order);
    const p = entry.data || !entry.force && cached('order:shopify:' + order._id);
    return `<span class="cp-order-evidence" role="status" aria-busy="${!p}" aria-atomic="true" aria-label="${tr('سجل استلام العميل', 'Customer delivery history')}">${p ? orderSummaryContent(p, order) : '<span class="ss-skeleton cp-history-placeholder" aria-hidden="true"></span>'}</span>`;
  }
  document.addEventListener('click', event => {
    if (event.target.closest('a') && (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)) return;
    const customer = event.target.closest('[data-cp-customer]');
    if (customer) { event.preventDefault(); if ($('#sp-peek')) closeSpOrderPeek(); open(customer.dataset.cpCustomer); return; }
    const cart = event.target.closest('[data-cp-cart]');
    if (cart) { event.preventDefault(); window.SouliaAbandoned?.open?.(cart.dataset.cpCart); return; }
    const ticket = event.target.closest('[data-cp-ticket]');
    if (ticket) {
      event.preventDefault();
      if (!_requirePageAccess('complaints')) return;
      if (ticket.dataset.cpKind === 'followup') openFuTicketBySlug(ticket.dataset.cpTicket);
      else openComplaintBySlug(ticket.dataset.cpTicket, true);
      return;
    }
    const caseButton = event.target.closest('[data-cp-case]');
    if (caseButton) {
      event.preventDefault();
      if (canOpenCase()) window.AfterSales?.open(caseButton.dataset.cpCase);
      return;
    }
    const openButton = event.target.closest('[data-cp-open]');
    if (openButton) { event.preventDefault(); if ($('#sp-peek')) closeSpOrderPeek(); open(openButton.dataset.cpOpen); return; }
    const inv = event.target.closest('[data-cp-invoice]');
    if (inv) { event.preventDefault(); invoice(inv.dataset.cpInvoice, inv.dataset.cpSource); return; }
    const card = event.target.closest('[data-cp-card]');
    if (card && !event.target.closest('a,button,input,label')) { open(card.dataset.cpCard); return; }
    const tab = event.target.closest('[data-cp-tab]');
    if (tab) { setProfileTab(tab.dataset.cpTab); return; }
    const btn = event.target.closest('[data-cp-filter]');
    if (btn) { filter = btn.dataset.cpFilter; if (profileTab === 'carts') setProfileTab('orders'); else paintOrders(); return; }
    const copy = event.target.closest('[data-cp-copy]');
    if (copy) { _copyTextWithFallback(copy.dataset.cpCopy).then(ok => toast(ok ? tr('تم النسخ', 'Copied') : tr('تعذّر النسخ', 'Copy failed'), !ok)); return; }
    const action = event.target.closest('[data-cp]')?.dataset.cp;
    if (action === 'refresh') { loadedAt = 0; renderList(); }
    if (action === 'retry-profile') showProfile(routeKey());
    if (action === 'tickets-retry') loadTickets(true);
    if (action === 'new-ticket') newTicket();
    if (action === 'copy-profile' && profile) {
      const url = new URL(location.href); url.hash = pathFor(profile);
      ['sale', 'purchase', 'return', 'tx', 'invoice'].forEach(key => url.searchParams.delete(key));
      _copyTextWithFallback(cleanURL(url).href).then(ok => toast(ok ? tr('تم نسخ رابط العميل', 'Customer link copied') : tr('تعذّر النسخ', 'Copy failed'), !ok));
    }
  });
  document.addEventListener('toggle', event => {
    if (event.target.id === 'cp-ticket-panel') {
      ticketsOpen = event.target.open;
      if (ticketsOpen) loadTickets();
    }
  }, true);
  document.addEventListener('change', event => {
    const key = event.target.dataset.cpSelect;
    if (key) toggleClientSelect(key, event.target.checked);
  });
  document.addEventListener('input', event => {
    if (event.target.id === 'cp-order-search') { query = event.target.value; paintOrders(); }
  });
  document.addEventListener('submit', async event => {
    if (event.target.id !== 'cp-email-form') return;
    event.preventDefault();
    const form = event.target, key = profile?.key, status = form.querySelector('[role="status"]'), button = form.querySelector('button');
    if (!key || !form.reportValidity()) return;
    button.disabled = true; status.textContent = tr('جارٍ الحفظ…', 'Saving…');
    try {
      const email = form.querySelector('input').value.trim();
      await api('/clients/email?key=' + enc(key), { method: 'PATCH', body: JSON.stringify({ email }) });
      if (profile?.key === key) { profile.email = email; profile.emailSource = 'manual'; }
      if (profile?.key === key) remember(profile);
      rows.forEach(p => { if (p.key === key) p.email = email; });
      loadedAt = 0; status.textContent = tr('تم حفظ البريد الإلكتروني', 'Email saved');
    } catch (error) { status.textContent = error.message; }
    finally { button.disabled = false; }
  });
  function changed() {
    // Orders create the profile as soon as they are saved, independently of invoicing.
    // Invalidate in-flight reads too, so an earlier response cannot hide a new arrival.
    dataEpoch++; loading = null; loadedAt = 0; profileStale = true;
    profileCache.clear(); profileTasks.clear(); ticketCache.clear(); ticketTasks.clear();
    orderSummaries.forEach(entry => { entry.retryAt = 0; });
    scheduleOrderSummary();
    clearTimeout(refreshTimer);
    if (currentPage === 'clients' && !routeKey()) {
      refreshTimer = setTimeout(() => {
        if (currentPage === 'clients' && !routeKey() && hasPerm('clients')) renderList();
      }, 150);
    }
  }
  function bindSocket(connection) {
    if (!connection || connectedSockets.has(connection)) return;
    connectedSockets.add(connection);
    ['connect', 'shopify:order-created', 'shopify:order-cancelled', 'shopify:phone-changed',
      'shopify:client-changed', 'shopify:edit-changed', 'shopify:deposit-changed', 'tx:created', 'tx:updated', 'tx:cancelled', 'tx:deleted',
      'followup:changed', 'complaint:changed', 'after-sales:updated']
      .forEach(event => connection.on(event, changed));
  }
  return { renderList, showLoading, open, orderEvidence, orderSummary, bindSocket, customerLink,
    captureNavigationState(url = location.href) {
      const parts = (window.SouliaRoute?.hashOf(url) ?? new URL(url, location.href).hash).slice(1).split('/');
      let reference = ''; try { if (parts[1] === 'profile') reference = decodeURIComponent(parts.slice(2).join('/')); } catch (_) {}
      return { reference, filter, query, ticketsOpen, clientsPage, name: profile?.name || '' };
    },
    restoreNavigationState(state) {
      if (!state) return;
      clientsPage = state.clientsPage; filter = state.filter; query = state.query; ticketsOpen = state.ticketsOpen;
      navigationState = state;
    },
    currentProfile: () => currentPage === 'clients' && routeKey()
      ? matches(profile, routeKey()) ? profile : rows.find(p => matches(p, routeKey())) : null,
    exportRows: () => rows.map(p => ({ key: p.key, name: p.name, phone: p.phone, email: p.email,
      orders: p.stats.orders, total: p.money.total, remaining: p.money.remaining })),
  };
})();
