(function () {
  'use strict';
  const tr = (ar, en) => typeof currentLang !== 'undefined' && currentLang === 'en' ? en : ar;
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  const amount = value => (typeof fmtMoneyN === 'function' ? fmtMoneyN(value || 0) : Number(value || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })) + ' ' + tr('ج', 'EGP');
  const date = value => value ? (typeof fmtDateTime === 'function' ? fmtDateTime(value) : new Date(value).toLocaleString('en-GB', { timeZone: 'Africa/Cairo' })) : '—';
  const key = () => 'after-sales:' + crypto.randomUUID();
  const admin = () => typeof isAdmin === 'function' && isAdmin();
  const allowed = perm => admin() || typeof hasPerm === 'function' && hasPerm(perm);
  function productCard(item, extra = '') {
    const catalog = typeof products !== 'undefined' && Array.isArray(products) ? products.find(p => p._id === item.productId || p.code === item.code) : null;
    const name = item.name || catalog?.name || item.code || tr('منتج','Product');
    const url = item.imageUrl || catalog?.imageUrl || catalog?.images?.[0] || '';
    const safe = /^(https?:\/\/|\/(?!\/)|data:image\/(png|jpeg|webp|gif);base64,)/i.test(url);
    return `<div class="as-product"><span class="as-thumb">${safe ? `<img src="${esc(url)}" alt="${esc(name)}" loading="lazy" onerror="this.hidden=true">` : '<span aria-hidden="true">▧</span>'}</span><span class="as-product-info"><strong>${esc(name)}</strong><small>${esc(item.code || catalog?.code || '')}</small>${extra}</span></div>`;
  }
  // A problem on the case (owner, Dec 6, 2026). ⚠ Mirrors backend after-sales/carrier-exception.util.ts: a problem Bosta
  // reported shows only while Bosta still reports it (older rows stored Bosta's English state, «بوسطة: Exception»); a
  // problem typed by staff shows until it is resolved.
  const CARRIER_EXCEPTIONS = { 47: ['تعذّر التسليم في آخر محاولة', 'The last delivery attempt failed'], 48: ['أنهت بوسطة الشحنة', 'Bosta terminated the shipment'],
    49: ['أُلغيت الشحنة لدى بوسطة', 'The shipment was cancelled at Bosta'], 100: ['الشحنة مفقودة لدى بوسطة', 'The shipment is lost at Bosta'],
    101: ['الشحنة تالفة لدى بوسطة', 'The shipment is damaged at Bosta'], 102: ['الشحنة قيد التحقيق لدى بوسطة', 'The shipment is under investigation at Bosta'],
    103: ['بوسطة بانتظار إجراء منك', 'Bosta is waiting for your action'] };
  // ⓘ An explanation behind one small icon (owner, Dec 6, 2026: «الشرح كثير — اختصره في علامة info»). A <details>:
  // click / Enter opens it, Escape and a click elsewhere close it; the text floats under the icon (the layout never moves).
  const INFO_ICON = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 7.6v.1"/></svg>';
  function infoTip(content, opts = {}) {
    if (!content) return '';
    const label = opts.label || tr('توضيح', 'More information');
    return `<details class="as-tip${opts.text ? ' has-text' : ''}"><summary class="as-tip-btn" aria-label="${esc(label)}" title="${esc(label)}">${INFO_ICON}${opts.text ? `<span>${opts.text}</span>` : ''}</summary><div class="as-tip-pop" role="note">${content}</div></details>`;
  }
  /** The settlement's small print (paid before, collected at delivery, outside the policy…) folded into one «ⓘ ملاحظات». */
  function foldNotes(html) {
    const notes = [];
    const rest = String(html).replace(/<p class="as-muted as-st-foot">([\s\S]*?)<\/p>/g, (m, inner) => { notes.push(inner); return ''; });
    if (!notes.length) return rest;
    return rest + `<div class="as-notes-line">${infoTip(notes.map(n => `<p>${n}</p>`).join(''), { label: tr('ملاحظات على التسوية', 'Notes on the settlement'), text: `${tr('ملاحظات', 'Notes')} (${notes.length})` })}</div>`;
  }
  if (!window.__asTipBound) {
    window.__asTipBound = true;
    document.addEventListener('click', e => { document.querySelectorAll('details.as-tip[open]').forEach(d => { if (!d.contains(e.target)) d.open = false; }); }, true);
    // Escape closes an open tip first — never the window it sits in.
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      const open = [...document.querySelectorAll('details.as-tip[open]')]; if (!open.length) return;
      e.preventDefault(); e.stopPropagation(); open.forEach(d => { d.open = false; }); open[0].querySelector('summary')?.focus();
    }, true);
  }
  function carrierExceptionBanner(w) {
    if (!w?.exception) return '';
    const carrier = w.exceptionSource ? w.exceptionSource === 'carrier' : /^بوسطة: [A-Za-z][A-Za-z ]*$/.test(String(w.exception));
    if (!carrier) return `<div class="as-banner as-error">${esc(w.exception)}</div>`;
    const label = CARRIER_EXCEPTIONS[Number(w.shipment?.carrierCode)];
    return label ? `<div class="as-banner as-error" data-as-carrier-exception>${tr('بوسطة', 'Bosta')}: ${esc(tr(label[0], label[1]))}</div>` : '';
  }
  // Replacement picker rows = the new-transaction picker's (owner, Dec 6, 2026: «نفس طريقة إضافة صنف»).
  function pickThumb(p) {
    const url = p.imageUrl || p.images?.[0] || '', name = p.name || p.code || '';
    const safe = /^(https?:\/\/|\/(?!\/)|data:image\/(png|jpeg|webp|gif);base64,)/i.test(url);
    return '<svg class="as-pk-ph" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/></svg>'
      + (safe ? `<img src="${esc(url)}" alt="${esc(name)}" loading="lazy" onerror="this.remove()">` : '');
  }
  function pickStatus(p) { if (p.available == null) return 'unknown'; const n = Number(p.available) || 0; return n <= 0 ? 'out' : n <= (Number(p.minStock) || 0) ? 'low' : 'ok'; }
  function pickStock(p) {
    const st = pickStatus(p), n = Number(p.available) || 0;
    if (st === 'unknown') return '';
    if (st === 'out') return `<span class="tx-picker-stock as-pk-out">${tr('نفد من المخزن', 'Out of stock')}</span>`;
    return `<span class="tx-picker-stock ${st === 'low' ? 'stock-low' : 'stock-available'}"><span class="stock-live-dot"></span>${st === 'low' ? tr(`منخفض: ${n}`, `Low: ${n}`) : tr(`متوفر: ${n}`, `In stock: ${n}`)}</span>`;
  }
  /** Arabic counted noun: 1 «قطعة واحدة», 2 «قطعتين» (genitive), 3–10 «3 قطع», 11+ «11 قطعة». */
  const arCount = (n, one, two, few, many) => n === 1 ? one : n === 2 ? two : n % 100 >= 3 && n % 100 <= 10 ? `${n} ${few}` : `${n} ${many}`;
  const piecesAr = n => arCount(n, 'قطعة واحدة', 'قطعتين', 'قطع', 'قطعة');
  const daysAr = n => arCount(n, 'يوم واحد', 'يومان', 'أيام', 'يومًا');
  const piecesEn = n => `${n} piece${n === 1 ? '' : 's'}`;
  /** Under «قيمة القطع المرتجعة» (owner, Dec 6, 2026): each returned piece by name and count, small, then where its price
   *  comes from. Up to 3 names; the rest counted. `items` = [{name, qty}]. */
  function returnedItemsNote(items, ref) {
    const list = (items || []).filter(i => Number(i.qty) > 0);
    const shown = list.slice(0, 3).map(i => `<span class="as-st-sub"><bdi>${esc(i.name || '')}</bdi> · ${tr(piecesAr(Number(i.qty)), piecesEn(Number(i.qty)))}</span>`);
    if (list.length > 3) shown.push(`<span class="as-st-sub">${tr(`و${list.length - 3} أصناف أخرى`, `and ${list.length - 3} more`)}</span>`);
    shown.push(`<span class="as-st-sub is-basis">${ref ? tr(`بسعرها في الفاتورة <bdi dir="ltr">#${esc(ref)}</bdi> بعد خصمها`, `At their price on invoice <bdi dir="ltr">#${esc(ref)}</bdi>, after its discount`) : tr('بسعرها في الفاتورة الأصلية بعد خصمها', 'At their price on the original invoice, after its discount')}</span>`);
    return shown.join('');
  }
  /** The discount on the replacement in the system's own discount mark (`discBadgeHtml`: tag icon, −%, the codes). */
  function discountMark(amountOff, base, codes) {
    if (!(Number(amountOff) > 0)) return '';
    const names = (codes || []).filter(Boolean);
    if (typeof discBadgeHtml === 'function') return `<span class="as-st-sub as-st-disc">${discBadgeHtml(Number(amountOff), names.join('+'), Number(base) || 0, { noClick: true, inline: true })}</span>`;
    return names.length ? `<span class="as-st-sub">${esc(names.join(tr('، ', ', ')))}</span>` : '';
  }
  function exchangeSummary(items, replacements) {
    const from = (items||[]).reduce((n,i)=>n+Number(i.qty||0),0), to = (replacements||[]).reduce((n,i)=>n+Number(i.qty||0),0);
    return `<div class="as-banner as-exchange-summary">${from===1&&to===1 ? tr('استبدال قطعة بقطعة','One piece for one piece') : tr(`استبدال ${piecesAr(from)} بـ${piecesAr(to)}`,`Exchange ${piecesEn(from)} for ${piecesEn(to)}`)}</div>`;
  }
  function operationIcon(kind) {
    return kind==='exchange'
      ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h15m-4-4 4 4-4 4M20 17H5m4-4-4 4 4 4"/></svg>'
      : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 13-5-5 5-5M4 8h10a6 6 0 0 1 0 12h-3"/></svg>';
  }
  function formIcon(name) {
    const paths={box:'M21 8l-9 5-9-5m9 5v9M3 8l9-5 9 5v10l-9 4-9-4V8Z',wallet:'M20 8V5a2 2 0 0 0-2-2H5a3 3 0 0 0 0 6h15v12H5a2 2 0 0 1-2-2V6m17 7h-5v4h5',note:'M8 3H5v18h14V7l-4-4H8Zm6 0v5h5M7 12h8m-8 4h6',calendar:'M8 2v4m8-4v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14H3V6a2 2 0 0 1 2-2Z',truck:'M14 7h4l4 5v6h-3m-5 0H9m-6 0H2V4h12v14M7 18a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm12 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM14 12h8',warehouse:'m3 10 9-7 9 7v11H3V10Zm5 11V11h8v10M8 15h8',check:'m5 12 4 4L19 6',plus:'M12 5v14M5 12h14',user:'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21v-3a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v3',alert:'M12 8v5m0 4h.01M10 3 2 19h20L14 3h-4Z',back:'m14 6-6 6 6 6',close:'m6 6 12 12M6 18 18 6'};
    if(name==='return'||name==='exchange')return operationIcon(name).replace('<svg ','<svg class="as-form-icon pm-select-icon" ');
    return `<svg class="as-form-icon pm-select-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]||paths.box}"/></svg>`;
  }
  /** «مشكلة هذا المنتج» (owner, Dec 6, 2026): the complaint list (complaint-flow.js) without «لم يصل» — a request is
   *  only on delivered pieces — plus «العميل غيّر رأيه». ⚠ Codes ≡ backend AFTER_SALES_ITEM_ISSUES. */
  function itemIssueTypes() {
    const out = { changed_mind: tr('العميل غيّر رأيه', 'Customer changed their mind') };
    for (const [code, label] of Object.entries(window.ComplaintFlow?.issueTypes?.() || {})) if (code !== 'missing') out[code] = label;
    return out;
  }
  const itemIssueHint = type => type === 'changed_mind' ? tr('ما الذي جعل العميل يغيّر رأيه؟', 'Why did the customer change their mind?')
    : (type && window.ComplaintFlow?.issueHint?.(type)) || tr('اشرح المشكلة في هذا المنتج والنتيجة المطلوبة.', 'Describe the issue with this product and the expected result.');
  // The request reason follows the first issue picked, until the employee chooses a reason themselves.
  const ISSUE_REASON = { changed_mind: 'customer-choice', damaged: 'defect', quality: 'defect', wrong_item: 'wrong-item', wrong_color: 'wrong-item', wrong_size: 'wrong-item', missing: 'wrong-item' };
  /** The request reason that the complaint's product issues mean; a defect leads when there are several. */
  const complaintReason = items => { const found = (items || []).map(i => ISSUE_REASON[i.issueType]); return ['defect', 'wrong-item'].find(r => found.includes(r)) || ''; };
  /** The complaint behind a request: its number, category and photos (the photos stay in the complaint). */
  function complaintCard(c) {
    if (!c) return '';
    const label = v => v ? (typeof _cmpCategoryLabel === 'function' ? _cmpCategoryLabel(v) : v) : '', photos = c.attachments || [];
    const what = [label(c.categoryGroup), label(c.category)].filter(Boolean).join(' · ');
    return `<section class="as-cmp" data-as-cmp="${esc(c._id || c.complaintId)}"><div class="as-cmp-head">${formIcon('note')}<strong>${tr('من الشكوى','From complaint')} <bdi dir="ltr">${esc(c.complaintNo || '')}</bdi></strong>${what ? `<span>${esc(what)}</span>` : ''}</div>${photos.length ? `<div class="as-cmp-photos">${photos.map((p, i) => `<button type="button" data-as-cmp-photo="${i}" aria-label="${esc(tr('صورة الشكوى', 'Complaint photo') + ' ' + (i + 1))}"><img alt="" hidden></button>`).join('')}</div>` : ''}</section>`;
  }
  function bindComplaintCard(c) {
    const box = c && dialog?.querySelector(`[data-as-cmp="${CSS.escape(String(c._id || c.complaintId))}"]`); if (!box) return;
    const row = { _id: c._id || c.complaintId, complaintNo: c.complaintNo };
    box.querySelectorAll('[data-as-cmp-photo]').forEach(button => {
      const photo = c.attachments[Number(button.dataset.asCmpPhoto)], read = window.ComplaintFlow?.photo?.(row, photo);
      // Someone who may not open complaints sees the request without the complaint's photos.
      if (!read) { button.remove(); return; }
      read.then(r => { if (!button.isConnected) return; const img = button.querySelector('img'); img.src = r.data; img.hidden = false; }, () => button.remove());
      button.onclick = () => window.ComplaintFlow.previewPhoto(row, c.attachments, Number(button.dataset.asCmpPhoto), button);
    });
  }
  const OUR_PHOTO = /\/api\/invoice-images\/[a-f0-9]{64}\.jpg$/;
  /** What the employee recorded for one returned piece — shown to the manager (decision window, case file). */
  /* The replacement drawn like the returned items above: piece · quantity · value (owner, Dec 6, 2026 —
     it was a list of «× 1» chips with no price). A line with several pieces states the piece price under
     its value; the total closes the table. Values are the case's stored lines (price × qty = total). */
  /* Both tables come from here, so quantity and value stand under each other from one table to the next
     (fixed column widths in after-sales.css — the browser used to size each table from its own names). */
  function itemsTable(title, rows, foot='', cls=''){
    return `<div class="as-table-wrap as-items-table${cls?' '+cls:''}"><table class="as-table"><thead><tr><th>${title}</th><th>${tr('الكمية','Qty')}</th><th>${tr('القيمة','Value')}</th></tr></thead><tbody>${rows}</tbody>${foot}</table></div>`;
  }
  // The piece's condition and problem sit under its name, beside the photo — never under the photo.
  function returnedTable(items){
    return itemsTable(tr('القطعة المرتجعة','Returned item'), items.map(i=>`<tr><td>${productCard(i,(i.condition?`<small>${esc(i.condition)}</small>`:'')+itemIssueHtml(i))}</td><td>${Number(i.qty)||0}</td><td>${amount(i.total)}</td></tr>`).join(''));
  }
  function replacementTable(items){
    const lineTotal=i=>Number(i.total)||(Number(i.price)||0)*(Number(i.qty)||0);
    const sum=items.reduce((s,i)=>s+lineTotal(i),0);
    return itemsTable(tr('القطعة البديلة','Replacement item'), items.map(i=>`<tr><td>${productCard(i)}</td><td>${Number(i.qty)||0}</td><td>${amount(lineTotal(i))}${Number(i.qty)>1&&Number(i.price)>0?`<small class="as-muted as-unit-price">${tr('سعر القطعة','Per piece')} ${amount(i.price)}</small>`:''}</td></tr>`).join(''),
      `<tfoot><tr><td>${tr('إجمالي البديل','Replacement total')}</td><td>${items.reduce((s,i)=>s+(Number(i.qty)||0),0)}</td><td>${amount(sum)}</td></tr></tfoot>`, 'as-rep-table');
  }
  function itemIssueHtml(item) {
    const photos = (item?.photos || []).filter(u => OUR_PHOTO.test(u));
    if (!item?.issueType && !item?.issueDescription && !photos.length) return '';
    const label = itemIssueTypes()[item.issueType] || item.issueLabel || '';
    return `<div class="as-issue-view">${label ? `<span class="as-issue-chip">${formIcon('alert')}${esc(label)}</span>` : ''}${item.issueDescription ? `<p>${esc(item.issueDescription)}</p>` : ''}${photos.length ? `<div class="as-issue-thumbs">${photos.map((u, i) => `<a href="${esc(u)}" target="_blank" rel="noopener" title="${tr('صورة المنتج', 'Product photo')} ${i + 1}"><img src="${esc(u)}" alt="${tr('صورة المنتج', 'Product photo')} ${i + 1}" loading="lazy"></a>`).join('')}</div>` : ''}</div>`;
  }
  function selectIcon(value) {
    return formIcon(({bosta:'truck',direct:'warehouse','customer-choice':'user',defect:'alert','wrong-item':'box'})[value]||value);
  }
  function requestSelect(name,label,options) {
    return `<div class="as-field"><span id="as-label-${name}">${label}</span><select name="${name}" data-icons="after-sales" aria-labelledby="as-label-${name}">${Object.entries(options).map(([value,text])=>`<option value="${value}">${text}</option>`).join('')}</select></div>`;
  }
  function operationIconButton(caseId, kind, detail='') {
    const label=tr(kind==='exchange'?'استبدال':'استرجاع',kind==='exchange'?'Exchange':'Return');
    const description=[label,detail].filter(Boolean).join(' · ');
    return `<button type="button" class="as-operation-icon as-operation-${kind==='exchange'?'exchange':'return'}" onclick="event.stopPropagation();AfterSales.open('${esc(caseId)}')" aria-label="${esc(description)}" title="${esc(description)}">${operationIcon(kind)}</button>`;
  }
  function shippingBadges(tx, compact=false) {
    return Object.values(tx.afterSales?.shipments || {}).filter(s => s.deliveryId).map(s => {
      const meta = SouliaOrderStatus.resolve({bostaOrderId:s.deliveryId,bostaStatus:s.status,shipCo:'Bosta',afterSales:{caseId:s.caseId,kind:s.kind,received:s.received}},'transaction',tr('ar','en'));
      const label = meta.label;
      if(compact)return operationIconButton(s.caseId,s.kind,[label,s.trackingNumber].filter(Boolean).join(' · '));
      return '<button type="button" class="as-badge as-shipment-badge" onclick="event.stopPropagation();AfterSales.open(&quot;'+esc(s.caseId)+'&quot;)" title="'+esc(s.trackingNumber||'')+'">'+tr(s.kind==='exchange'?'شحنة استبدال':'سحب مرتجع',s.kind==='exchange'?'Exchange shipment':'Return collection')+' · '+SouliaOrderStatus.badge(meta)+(s.trackingNumber?' · <span dir="ltr">'+esc(s.trackingNumber)+'</span>':'')+'</button>';
    }).join(' ');
  }
  function orderCases(tx) {
    const linked=tx?.afterSales;
    if(linked?.caseId)return [{...linked,kind:linked.kind||(linked.role==='replacement'?'exchange':'return')}];
    // A new sale shipped inside an exchange waybill.
    if(tx?.afterSalesBundle?.caseId)return [{caseId:tx.afterSalesBundle.caseId,caseRef:tx.afterSalesBundle.caseRef,originalRef:tx.afterSalesBundle.originalRef,kind:'bundle'}];
    return Object.values(linked?.shipments||{}).filter(s=>s.caseId);
  }
  function orderBadge(tx, interactive=true) {
    return orderCases(tx).map(c=>{
      const label=c.kind==='bundle'?tr('مع شحنة استبدال','With exchange shipment'):tr(c.kind==='exchange'?'استبدال':'استرجاع',c.kind==='exchange'?'Exchange':'Return');
      const title=[label,c.caseRef,c.originalRef?'#'+c.originalRef:''].filter(Boolean).join(' · ');
      const content=operationIcon(c.kind==='bundle'?'exchange':c.kind)+'<span>'+label+'</span>';
      return interactive?`<button type="button" class="as-order-type" onclick="event.stopPropagation();AfterSales.open('${esc(c.caseId)}')" title="${esc(title)}">${content}</button>`:`<span class="as-order-type" title="${esc(title)}">${content}</span>`;
    }).join(' ');
  }
  function preparationDetails(tx) {
    return orderCases(tx).map(c=>c.kind==='bundle'?`<section class="as-card as-preparation as-bundle-prep">
      <h3>${tr('يُشحن مع شحنة استبدال','Ships inside an exchange shipment')}</h3>
      <div class="as-prep-reference"><bdi dir="ltr">${esc(c.caseRef||'')}</bdi>${c.originalRef?'<span>'+tr('الفاتورة الأصلية','Original invoice')+' <bdi dir="ltr">#'+esc(c.originalRef)+'</bdi></span>':''}</div>
      <p class="as-muted">${tr('جهّز هذا الطلب كالمعتاد. البوليصة تُنشأ من ملف الاستبدال، وتضم هذا الطلب مع البديل في طرد واحد.','Prepare this order as usual. The waybill is created from the exchange case and carries this order with the replacement in one parcel.')}</p>
      <div class="as-actions"><button type="button" class="pw-abtn" onclick="AfterSales.open('${esc(c.caseId)}')">${tr('فتح ملف الاستبدال','Open exchange case')}</button></div>
    </section>`:`<section class="as-card as-preparation" data-as-preparation="${esc(c.caseId)}" data-as-view="${esc(navigationOwner()+':'+tr('ar','en'))}">
      <h3>${tr(c.kind==='exchange'?'طلب الاستبدال':'طلب الاسترجاع',c.kind==='exchange'?'Exchange request':'Return request')}</h3>
      <div class="as-prep-reference"><bdi>${esc(c.caseRef||'')}</bdi>${c.originalRef?'<span>'+tr('الفاتورة الأصلية','Original invoice')+' <bdi>#'+esc(c.originalRef)+'</bdi></span>':''}</div>
      <div data-as-preparation-content>${tr('جارٍ تحميل التفاصيل…','Loading details…')}</div>
      <div class="as-actions"><button type="button" class="pw-abtn" onclick="AfterSales.open('${esc(c.caseId)}')">${tr('فتح تفاصيل الطلب','Open request details')}</button><button type="button" class="pw-abtn" onclick="AfterSales.printOrderCase('${esc(c.caseId)}')">${tr('طباعة الطلب','Print request')}</button></div>
    </section>`).join('');
  }
  function preparationContent(row) {
    const exchange=row.requestKind==='exchange',q=row.workflow.quote;
    const lines=(items)=>`<ul class="as-prep-lines">${(items||[]).map(i=>`<li><span title="${esc(i.code||'')}">${esc(i.name||i.code)}</span><b><bdi>× ${esc(i.qty)}</bdi></b></li>`).join('')}</ul>`;
    const difference=exchange?(q.collectDue?tr('فرق مطلوب من العميل','Customer pays'):q.refundDue?tr('فرق يُرد للعميل','Customer refund'):tr('استبدال بدون فرق','No price difference')):tr('المستحق للعميل','Customer refund');
    return `<div class="as-prep-status">${esc(stage(row.workflow.stage,row.requestKind))}</div>
      <h4>${tr('القطع المرتجعة','Returned items')}</h4>${lines(row.items)}
      <div class="as-prep-difference"><span>${difference}</span>${q.collectDue||q.refundDue?'<b><bdi>'+amount(q.collectDue||q.refundDue)+'</bdi></b>':''}</div>
      <details class="as-prep-more"><summary>${tr('الأصناف والمبالغ والتفاصيل','Items, amounts and details')}</summary><div>
      <p class="as-muted">${esc(reasonLabel(row.reason))}${row.reasonDetails?' · '+esc(row.reasonDetails):''}</p>
      ${exchange?'<h4>'+tr('القطع البديلة','Replacement items')+'</h4>'+lines(row.exchangeItems):''}${summary(q,row.requestKind)}</div></details>`;
  }
  const preparationLoads=new WeakMap();
  function loadPreparationSection(section,force=false) {
    let state=preparationLoads.get(section);
    if(!state){state={attempted:false,task:null,revision:0};preparationLoads.set(section,state);}
    if(force){state.revision++;state.attempted=false;}
    if(state.task)return state.task;
    if(state.attempted)return Promise.resolve();
    state.attempted=true;
    const revision=state.revision,owner=navigationOwner(),target=section.querySelector('[data-as-preparation-content]');
    state.task=(async()=>{
      try {
        const row=await api('/after-sales/'+encodeURIComponent(section.dataset.asPreparation),{background:true});
        if(!section.isConnected||owner!==navigationOwner()||revision!==state.revision)return;
        target.querySelector('[data-as-load-error]')?.remove();
        const markup=preparationContent(row),expanded=target.querySelector('details')?.open;
        if(target._asMarkup!==markup){target.innerHTML=markup;target._asMarkup=markup;if(expanded)target.querySelector('details').open=true;}
      } catch(error) {
        if(!section.isConnected||owner!==navigationOwner()||revision!==state.revision)return;
        // Keep a previously loaded summary visible if a later refresh fails.
        target.querySelector('[data-as-load-error]')?.remove();
        const errorNode=document.createElement('div');errorNode.dataset.asLoadError='';
        errorNode.innerHTML=`<p class="as-error">${esc(error.message)}</p><button type="button" class="pw-abtn" data-as-retry>${tr('إعادة المحاولة','Retry')}</button>`;
        if(!target._asMarkup)target.textContent='';target.appendChild(errorNode);
        errorNode.querySelector('button').onclick=()=>loadPreparationSection(section,true);
      } finally {
        state.task=null;
        if(!state.attempted&&section.isConnected&&owner===navigationOwner())await loadPreparationSection(section);
      }
    })();
    return state.task;
  }
  async function loadPreparationDetails(host) {
    await Promise.all([...host.querySelectorAll('[data-as-preparation]')].map(section=>loadPreparationSection(section)));
  }
  function refreshPreparationDetails(id) {
    return Promise.all([...document.querySelectorAll('[data-as-preparation]')].filter(section=>!id||section.dataset.asPreparation===String(id)).map(section=>loadPreparationSection(section,true)));
  }
  async function printOrderCase(id) {
    const popup=window.open('','_blank');
    if(!popup){alert(tr('اسمح للمتصفح بفتح نافذة الطباعة.','Allow the print window.'));return;}
    popup.document.body.textContent=tr('جارٍ تحميل الطلب…','Loading request…');
    try { const row=await api('/after-sales/'+encodeURIComponent(id)); if(!popup.closed)await printCase(row,popup); }
    catch(error){if(!popup.closed)popup.close();alert(error.message);}
  }
  const stage = (v,kind,row) => v==='cancelled'&&row?.workflow?tr(row.workflow.approvedAt?'ملغي':'مرفوض',row.workflow.approvedAt?'Cancelled':'Rejected'):v==='approved'&&kind==='return'?tr('معتمد — بانتظار سحب المرتجع','Approved — awaiting return collection'):({ requested:tr('بانتظار الموافقة على الطلب','Awaiting approval'), approved:tr('معتمد — بانتظار تجهيز البديل','Approved — track preparation'), shipping:tr('قيد الشحن والاستلام','Shipping / receiving'), settlement:tr('بانتظار التسوية','Awaiting settlement'), closed:tr('مكتمل','Completed'), cancelled:tr('ملغي / مرفوض','Cancelled / rejected') }[v] || v);
  const reasonLabel = v => ({ 'customer-choice':tr('رغبة العميل','Customer preference'),defect:tr('عيب في المنتج','Product defect'),'wrong-item':tr('منتج مُرسل بالخطأ','Wrong item sent') }[v]||v);
  /** A case's stage as one framed chip: each stage its own colour and icon (owner, Dec 6, 2026). A cancelled request
   *  that was never approved reads «مرفوض». Colours in after-sales.css `.as-stage-chip[data-stage]`. */
  const STAGE_ICON = { requested:'<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>', approved:'<circle cx="12" cy="12" r="8.5"/><path d="m8.5 12.3 2.4 2.4 4.8-4.9"/>',
    shipping:'<path d="M14 7h4l3 4.5V16h-2M14 16H9M5 16H3V5h11v11"/><circle cx="7" cy="16.5" r="1.8"/><circle cx="17" cy="16.5" r="1.8"/>', settlement:'<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 10h18M16 14.5h2"/>',
    closed:'<path d="m4.5 12.5 4 4 11-10"/>', rejected:'<circle cx="12" cy="12" r="8.5"/><path d="m9 9 6 6m0-6-6 6"/>', cancelled:'<circle cx="12" cy="12" r="8.5"/><path d="M7 17 17 7"/>' };
  const stageKey = row => { const v=row?.workflow?.stage||''; return v==='cancelled'&&!row?.workflow?.approvedAt?'rejected':v; };
  function stageChip(row, extraClass='') {
    const key=stageKey(row), icon=STAGE_ICON[key]||STAGE_ICON.approved;
    return `<span class="as-stage-chip ${extraClass}" data-stage="${esc(key)}"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icon}</svg>${esc(stage(row?.workflow?.stage,row?.requestKind,row))}</span>`;
  }
  const actionLabel = v => ({'step-rolled-back':tr('التراجع عن خطوة','Step undone'),'shipment-created':tr('إنشاء بوليصة بوسطة','Bosta waybill created'),'carrier-status':tr('تحديث حالة بوسطة','Bosta status updated'),requested:tr('تسجيل الطلب','Request submitted'),edited:tr('تعديل الطلب','Request edited'),approved:tr('اعتماد الطلب','Request approved'),cancelled:tr('إلغاء الطلب','Case cancelled'),'shipment-requested':tr('طلب شحنة بوسطة','Bosta shipment requested'),'shipment-linked':tr('مطابقة البوليصة','Shipment reconciled'),'received-and-inspected':tr('استلام وفحص المرتجع','Return received and inspected'),'replacement-delivered':tr('تأكيد تسليم البديل','Replacement delivered'),'settlement:refund':tr('رد المبلغ للعميل','Customer refunded'),'settlement:collection':tr('تحصيل فرق العميل','Customer difference collected'),'settlement:carrier':tr('تسوية بوسطة','Carrier settled'),'settlement:overpayment':tr('رد المبلغ الزائد للعميل','Overpayment refunded'),'fee-corrected':tr('تصحيح الرسوم','Fee corrected'),exception:tr('تسجيل مشكلة','Issue recorded'),'exception-resolved':tr('معالجة المشكلة','Issue resolved'),'sale-bundled':tr('ضم طلب جديد للشحنة','New order added to the shipment'),'sale-unbundled':tr('فصل طلب عن الشحنة','Order removed from the shipment')}[v]||v);
  const reduceMotion=()=>window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  /* Owner, Dec 6, 2026: the settlement must not flash or redraw while the form is edited — only its
   * figures move, counting smoothly to the new value. `morphInto` keeps the existing nodes when the new
   * markup has the same shape (numbers aside): attributes are copied, each changed number counts from
   * its old value. A different shape (lines added/removed) swaps the markup with a short fade. */
  // The layout only (tags + attributes): words that change with the figures («قطعة واحدة» → «قطعتين») are updated in place.
  const NUM_RE=/\d[\d,]*(?:\.\d+)?/g, shapeOf=html=>String(html).replace(/>[^<]*</g,'><').replace(NUM_RE,'#');
  function numFormat(token, value){ const dec=(token.split('.')[1]||'').length; return value.toLocaleString('en-US',{minimumFractionDigits:dec,maximumFractionDigits:dec,useGrouping:token.includes(',')}); }
  function morphInto(target, html){
    if(!target)return;
    html=String(html);
    if(target._asMorph===html)return;
    const previous=target._asMorph;
    target._asMorph=html;
    target._asCount?.forEach(cancel=>cancel()); target._asCount=[];
    if(previous==null||reduceMotion()||shapeOf(previous)!==shapeOf(html)){
      target.innerHTML=html;
      if(previous!=null&&!reduceMotion()&&target.animate)target.animate([{opacity:.35},{opacity:1}],{duration:200,easing:'ease-out'});
      return;
    }
    const next=document.createElement(target.tagName); next.innerHTML=html;
    let mismatch=false;
    const same=(x,y)=>x&&y&&x.nodeType===y.nodeType&&(x.nodeType!==1||x.tagName===y.tagName)&&(x.nodeType!==1||x.childNodes.length===y.childNodes.length);
    const check=(x,y)=>{ if(mismatch)return; if(!same(x,y)){mismatch=true;return;} if(x.nodeType===1)for(let i=0;i<y.childNodes.length;i++)check(x.childNodes[i],y.childNodes[i]); };
    const walk=(a,b)=>{
      if(a.nodeType===3){
        if(a.nodeValue===b.nodeValue)return;
        const from=a.nodeValue.match(NUM_RE)||[], to=b.nodeValue.match(NUM_RE)||[], parts=b.nodeValue.split(NUM_RE);
        if(from.length!==to.length){a.nodeValue=b.nodeValue;return;}
        const start=from.map(t=>Number(t.replace(/,/g,''))), end=to.map(t=>Number(t.replace(/,/g,'')));
        let frame=0; const t0=performance.now(), dur=420;
        const paint=p=>{ a.nodeValue=parts.map((s,i)=>i<to.length?s+(p>=1?to[i]:numFormat(to[i],start[i]+(end[i]-start[i])*p)):s).join(''); };
        const step=now=>{ const p=Math.min(1,(now-t0)/dur); paint(1-Math.pow(1-p,3)); if(p<1)frame=requestAnimationFrame(step); };
        frame=requestAnimationFrame(step);
        target._asCount.push(()=>{cancelAnimationFrame(frame);paint(1);});
        return;
      }
      if(a.nodeType!==1)return;
      for(const {name,value} of [...b.attributes]) if(name!=='open'&&a.getAttribute(name)!==value)a.setAttribute(name,value);
      for(const {name} of [...a.attributes]) if(name!=='open'&&!b.hasAttribute(name))a.removeAttribute(name);
      const ac=a.childNodes, bc=b.childNodes;
      for(let i=0;i<bc.length;i++)walk(ac[i],bc[i]);
    };
    const ac=target.childNodes, bc=next.childNodes;
    if(ac.length!==bc.length)mismatch=true; else for(let i=0;i<bc.length;i++)check(ac[i],bc[i]);
    if(mismatch){target.innerHTML=html;return;}
    for(let i=0;i<bc.length;i++)walk(ac[i],bc[i]);
  }
  let entrance=null,resizeMotion=null,closingMotion=null;
  function cancelDialogClose(){if(closingMotion){const pending=closingMotion;closingMotion=null;pending.animation.cancel();}dialog?.classList.remove('as-is-closing');if(dialog&&!onPage())window.SouliaMotion?.cancelClose(dialog);}
  function enterDialog(delay=0){
    cancelDialogClose();entrance?.cancel();entrance=null;
    if(reduceMotion()||onPage())return;
    const animation=dialog.animate([{opacity:0,transform:'translateY(6px) scale(.99)'},{opacity:1,transform:'none'}],{duration:200,delay,easing:'cubic-bezier(.2,.8,.2,1)',fill:'backwards'});
    entrance=animation;animation.finished.then(()=>{if(entrance===animation)entrance=null;}).catch(()=>{});
  }
  function closeDialog(){
    if(typeof _pmSelClose==='function')_pmSelClose();
    void flushDraft();
    // On the page «close» means back to the list; the page decides what to show.
    if(onPage()){serial++;pageSurface.onClose?.();return Promise.resolve();}
    if(!dialog?.open)return Promise.resolve();
    if(closingMotion)return closingMotion.task;
    serial++; // A late invoice/case response must not cancel the user's close.
    const style=getComputedStyle(dialog),opacity=style.opacity,transform=style.transform,height=dialog.offsetHeight+'px',width=dialog.offsetWidth+'px';
    entrance?.cancel();entrance=null;resizeMotion?.cancel();resizeMotion=null;
    if(reduceMotion()){dialog.close();return Promise.resolve();}
    dialog.classList.add('as-is-closing');
    const pending={animation:dialog.animate([{opacity,transform,height,width},{opacity:0,transform:'translateY(4px) scale(.99)',height,width}],{duration:140,easing:'ease-in'})};
    pending.task=pending.animation.finished.catch(()=>{}).then(()=>{if(closingMotion!==pending)return;closingMotion=null;dialog.close();});
    closingMotion=pending;return pending.task;
  }
  let dialog, serial = 0, busy = false, activeCase, activeInvoice, quoteSerial = 0, caseReturn = null;
  /* A request left before «تسجيل» is kept as a draft (owner, Dec 6, 2026): `draftKeeper` belongs to the form on screen;
     it saves 1.5 s after a change and at once when the form is left (back, another page, a closed tab). */
  let draftKeeper = null;
  function flushDraft(keepalive) { try { return draftKeeper?.flush({ keepalive }) || Promise.resolve(); } catch (_) { return Promise.resolve(); } }
  if (!window.__asDraftLeaveBound) {
    window.__asDraftLeaveBound = true;
    window.addEventListener('pagehide', () => { void flushDraft(true); });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void flushDraft(true); });
  }
  /* «خدمة ما بعد البيع» page (Dec 6, 2026): the same flows draw either in their window (`realDialog`) or in a
     host on the page (`pageSurface.host`). `surface` is chosen by the ENTRY point: everything exported on
     window.AfterSales opens the window (invoices, approvals, complaints); the page calls `pageApi`, and every
     step taken from there (open the case, back, success, the decision's «open case») stays on the page. */
  let realDialog = null, surface = 'dialog';
  const pageSurface = { host: null, onClose: null, onShow: null };
  const onPage = () => surface === 'page' && !!pageSurface.host && dialog === pageSurface.host;
  let complaintOrigin=null,suspendedView=null,activeCaseOwner='';
  const navigationOwner=()=>String(currentUser?._id||currentUser?.userId||'');
  const originKey=origin=>`${origin.complaintId}:`+(origin.caseId?`case:${origin.caseId}`:`create:${origin.invoiceId}:${origin.kind}:${origin.expectedComplaintRevision}`);
  function showComplaintNavigation(){
    if(complaintOrigin?.owner!==navigationOwner()){complaintOrigin=null;suspendedView=null;}
    dialog?.toggleAttribute('data-as-from-complaint',!!complaintOrigin);
    const head=el('.as-head');if(!head)return;
    head.querySelector('[data-as-complaint-nav]')?.remove();
    if(!complaintOrigin)return;
    if(!el('.as-close')?.classList.contains('as-page-back'))el('.as-close')?.setAttribute('aria-label',tr('رجوع لملف الشكوى','Back to complaint'));
    const nav=document.createElement('div');nav.className='as-complaint-nav';nav.dataset.asComplaintNav='';
    nav.innerHTML=`<button type="button" class="btn btn-outline" data-as-back-complaint><span class="as-back-icon">${formIcon('back')}</span> ${tr('رجوع لملف الشكوى','Back to complaint')}</button><span><bdi>${esc(complaintOrigin.complaintNo||'')}</bdi><small>${tr('الشكوى / الاستبدال والاسترجاع','Complaint / returns and exchanges')}</small></span>`;
    nav.querySelector('button').onclick=backToComplaint;head.appendChild(nav);
  }
  function backToComplaint(){
    if(busy||!complaintOrigin)return;
    const origin=complaintOrigin;
    suspendedView={key:originKey(origin),owner:navigationOwner(),serial,top:(el('.as-create-content')||el('.as-body'))?.scrollTop||0};
    // Restore the complaint document before dismissing the execution overlay.
    const task=window.ComplaintFlow?.resume(origin.complaintId);
    if(document.querySelector('#page-complaint-detail.active')||document.querySelector('.cf-dialog[open]')){closeDialog();suspendedView.serial=serial;}
    return task;
  }
  const suspendedFor=origin=>!!suspendedView&&suspendedView.owner===navigationOwner()&&suspendedView.key===originKey(origin)&&suspendedView.serial===serial&&dialog===pageSurface.host&&!!dialog?.querySelector('form');
  function fromComplaint(origin,draft=null){
    if(busy)return;
    const next={...origin,owner:navigationOwner()},key=originKey(next);
    const resume=suspendedView&&suspendedView.owner===next.owner&&suspendedView.key===key&&suspendedView.serial===serial&&(surface==='page')===(dialog===pageSurface.host)&&dialog?.querySelector('form');
    complaintOrigin=next;
    if(resume){const top=suspendedView.top;suspendedView=null;showComplaintNavigation();if(surface==='page'){pageSurface.onShow?.();if(draftKeeper)draftKeeper.schedule();}if(!dialog.open)dialog.showModal();enterDialog();(el('.as-create-content')||el('.as-body')).scrollTop=top;el('[data-as-back-complaint]')?.focus({preventScroll:true});return;}
    if(suspendedView?.key===key)caseReturn={id:String(origin.caseId),top:suspendedView.top};
    suspendedView=null;
    return origin.caseId?open(origin.caseId,true):create(origin.invoiceId,origin.kind,origin,null,draft);
  }
  function show(title, subtitle, html) {
    serial++;
    if (surface === 'page' && pageSurface.host?.isConnected) {
      if (dialog !== pageSurface.host && realDialog?.open) realDialog.close();
      dialog = pageSurface.host;
      return showOnPage(title, subtitle, html);
    }
    surface = 'dialog';
    if (!realDialog) { realDialog = document.createElement('dialog'); realDialog.className = 'as-dialog'; document.body.appendChild(realDialog); realDialog.addEventListener('cancel', e => { e.preventDefault();if(!busy){if(complaintOrigin)backToComplaint();else closeDialog();} }); }
    dialog = realDialog;
    dialog.classList.remove('as-success-dialog');
    cancelDialogClose();
    const wasOpen = dialog.open;
    const previousHeight=wasOpen?dialog.offsetHeight:0,previousWidth=wasOpen?dialog.offsetWidth:0;
    resizeMotion?.cancel();resizeMotion=null;
    dialog.dir = tr('rtl','ltr'); dialog.setAttribute('aria-labelledby','as-title');
    dialog.innerHTML = `<header class="as-head"><div><h2 id="as-title">${esc(title)}</h2><p>${esc(subtitle || '')}</p></div><button type="button" class="as-close" aria-label="${tr('إغلاق','Close')}">×</button></header><div class="as-body"><div data-as-message role="status"></div>${html}</div>`;
    dialog.classList.toggle('as-compact', !!dialog.querySelector('form') && !dialog.querySelector('.as-grid, [data-as-report-results]'));
    dialog.classList.toggle('as-create-dialog',!!dialog.querySelector('[data-as-create],[data-as-create-loading]'));
    dialog.querySelector('.as-close').onclick = () => { if (!busy){if(complaintOrigin)backToComplaint();else closeDialog();} };
    showComplaintNavigation();
    if (!dialog.open) dialog.showModal();
    if(!wasOpen)enterDialog(dialog.querySelector('[data-as-create-loading]')?100:0);
    else if(!reduceMotion()){
      const nextHeight=dialog.offsetHeight,nextWidth=dialog.offsetWidth;
      const enteringVisible=!entrance||Number(entrance.currentTime)>=(entrance.effect?.getTiming().delay||0);
      if(enteringVisible&&(Math.abs(nextHeight-previousHeight)>1||Math.abs(nextWidth-previousWidth)>1)){resizeMotion=dialog.animate([{height:previousHeight+'px',width:previousWidth+'px'},{height:nextHeight+'px',width:nextWidth+'px'}],{duration:200,easing:'cubic-bezier(.2,.8,.2,1)'});resizeMotion.finished.catch(()=>{});}
      if(!entrance)dialog.querySelector('.as-body').animate?.([{opacity:0},{opacity:1}],{duration:160,easing:'ease-out'});
    }
    return serial;
  }
  /** The page version of show(): same markup inside the page, a «back to the requests» button for the ×. */
  function showOnPage(title, subtitle, html) {
    const host = pageSurface.host;
    host.classList.remove('as-success-dialog');
    host.dir = tr('rtl','ltr'); host.setAttribute('aria-labelledby','as-title');
    const back = `<button type="button" class="as-close as-page-back" aria-label="${tr('رجوع إلى الطلبات','Back to requests')}"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${tr('M9 18l6-6-6-6','M15 18l-6-6 6-6')}"/></svg><span>${tr('الطلبات','Requests')}</span></button>`;
    host.innerHTML = `<header class="as-head">${back}<div><h2 id="as-title">${esc(title)}</h2><p>${esc(subtitle || '')}</p></div></header><div class="as-body"><div data-as-message role="status"></div>${html}</div>`;
    host.classList.toggle('as-compact', !!host.querySelector('form') && !host.querySelector('.as-grid, [data-as-report-results]'));
    host.classList.toggle('as-create-dialog', !!host.querySelector('[data-as-create],[data-as-create-loading]'));
    // On the page «الطلبات» always returns to the requests; a complaint origin has its own «رجوع لملف الشكوى» button.
    host.querySelector('.as-close').onclick = () => { if (!busy) closeDialog(); };
    showComplaintNavigation();
    pageSurface.onShow?.();
    if (!reduceMotion()) host.querySelector('.as-body').animate?.([{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: 180, easing: 'cubic-bezier(.2,.8,.2,1)' });
    return serial;
  }
  const el = selector => dialog?.querySelector(selector);
  function message(text, error = true) {
    const node = el('[data-as-message]'); if (!node) return;
    let detail = String(text || '');
    if (/failed to fetch|network|timeout/i.test(detail)) detail = tr('تعذر الاتصال بالخادم. تحقق من الاتصال ثم أعد المحاولة.','Unable to reach the server. Check your connection and retry.');
    node.className = 'as-banner ' + (error ? 'as-error' : 'as-success'); node.setAttribute('role', error ? 'alert' : 'status');
    node.innerHTML = `<strong>${error ? tr('لم يكتمل الإجراء','Action could not be completed') : tr('تمت العملية بنجاح','Action completed')}</strong><div>${esc(detail)}</div>`;
    node.scrollIntoView({ block:'nearest' });
  }
  const disabledBeforeBusy = new WeakMap();
  const busyLabels = new WeakMap();
  function setBusy(value) {
    busy = value; dialog?.setAttribute('aria-busy', String(value));
    dialog?.querySelectorAll('button').forEach(button => {
      if(value){if(!disabledBeforeBusy.has(button))disabledBeforeBusy.set(button,button.disabled);button.disabled=true;}
      else if(disabledBeforeBusy.has(button)){button.disabled=disabledBeforeBusy.get(button);disabledBeforeBusy.delete(button);}
      if(value&&button.type==='submit'&&!busyLabels.has(button)){busyLabels.set(button,button.innerHTML);button.textContent=tr('جارٍ حفظ الخطوة…','Saving this step…');}
      else if(!value&&busyLabels.has(button)){button.innerHTML=busyLabels.get(button);busyLabels.delete(button);}
    });
    if(!value&&refreshNeeded.size)void refresh([]);
  }
  function requestStorage(action, id) { return 'as-pending:' + String(typeof currentUser !== 'undefined' ? currentUser?._id || currentUser?.userId || currentUser?.username : '') + ':' + id + ':' + action; }
  async function post(action, id, body = {}) {
    const owner=navigationOwner();
    const storage = requestStorage(action,id || body.complaintId || body.originalTransactionId || ''); let pending;
    try { pending = JSON.parse(sessionStorage.getItem(storage) || 'null'); } catch {}
    if (!pending) { pending = { ...body, operationKey:key() }; sessionStorage.setItem(storage, JSON.stringify(pending)); }
    try {
      const result = await api('/after-sales' + (id ? '/' + id : '') + (action ? '/' + action : ''), { method:'POST', body:JSON.stringify(pending) });
      sessionStorage.removeItem(storage);
      if(owner!==navigationOwner())throw new Error(tr('تغيّر الحساب أثناء الحفظ؛ افتح الملف من الحساب الحالي.','The account changed while saving; reopen the case with the current account.'));
      return result;
    } catch (error) {
      if (Number(error.status) >= 400 && Number(error.status) < 500 && ![408,429].includes(Number(error.status))) sessionStorage.removeItem(storage);
      throw error;
    }
  }
  const refreshNeeded = new Set(), refreshTx = new Set();
  let refreshTask;
  /** The invoices a case touches: re-read one by one instead of the whole transaction list. */
  const caseTransactionIds = row => [row?.originalTransactionId, row?.workflow?.replacementTxId, row?.returnTxId,
    ...(row?.workflow?.bundledSales || []).map(b => b.transactionId)].filter(Boolean).map(String);
  function refresh(datasets = ['returns','transactions','inventory','vault'], txIds = []) {
    datasets.forEach(dataset=>refreshNeeded.add(dataset));
    txIds.forEach(id=>refreshTx.add(String(id)));
    // Fold local socket echoes into the refresh after saving. Never make the
    // next case step wait for the full transaction history or inventory list.
    if(busy||refreshTask)return refreshTask;
    const owner=navigationOwner();
    refreshTask=(async()=>{
      while(refreshNeeded.size&&!busy&&owner===navigationOwner()){
        const requested=[...refreshNeeded];refreshNeeded.clear();
        await Promise.allSettled(requested.map(async dataset=>{
          if(dataset==='vault'){if(typeof syncVaultState==='function')await syncVaultState();return;}
          // ⚠ The full /transactions list (MBs on live) was downloaded after every step. The server already
          // sends tx:created / inventory:changed for what a step writes; re-read the case's own invoices only.
          if(dataset==='transactions'&&typeof _rtFetchTx==='function'&&refreshTx.size){const ids=[...refreshTx];refreshTx.clear();ids.forEach(id=>_rtFetchTx(id));return;}
          // Stock: the inventory:changed event refreshes it everywhere; read it here only where it is drawn.
          if(dataset==='inventory'&&currentPage!=='inventory')return;
          const rows=await api({returns:'/returns',transactions:'/transactions',inventory:'/transactions/inventory'}[dataset],{background:true});
          if(owner!==navigationOwner()||refreshNeeded.has(dataset))return;
          if(dataset==='returns'){returnRequests=rows;if(currentPage==='approvals')renderApprovals();}
          if(dataset==='transactions'){transactions=rows;if(currentPage==='movements')renderMovements();if(currentPage==='invoice-view')renderInvoiceViewPage();}
          if(dataset==='inventory'){inventoryCache=rows;if(currentPage==='inventory'&&typeof renderInventory==='function')renderInventory();}
        }));
        if(owner!==navigationOwner())break;
        if(typeof buildNotifications==='function')buildNotifications();
        if(typeof buildSidebar==='function')buildSidebar();
      }
    })().catch(error=>console.warn('After-sales background refresh',error)).finally(()=>{
      refreshTask=null;
      if(owner!==navigationOwner())refreshNeeded.clear();
      else if(refreshNeeded.size&&!busy)void refresh([]);
    });
    return refreshTask;
  }
  async function savedStep(result, id, datasets) {
    // Use the server's committed state, not an optimistic financial/stock update.
    await open(result?._id||id,false,result);
    refreshPreparationDetails(result?._id||id);
    window.InvoiceUnitIdentities?.changed(result?.originalTransactionId || activeInvoice?._id);
    void refresh(datasets,caseTransactionIds(result));
  }
  // Pre-select the customer's district: the one Bosta delivered the original order to,
  // else the single district whose name appears in the typed address. Several different
  // districts named equally well → no guess (a wrong district misroutes the parcel).
  const normPlace=s=>' '+String(s||'').toLowerCase().replace(/[ً-ْـ]/g,'').replace(/[أإآٱ]/g,'ا').replace(/ة/g,'ه').replace(/ى/g,'ي').replace(/[^\p{L}\p{N}]+/gu,' ').replace(/(^| )ال(?=\S{2})/g,'$1').replace(/\s+/g,' ').trim()+' ';
  function guessDistrict(rows, hint, address) {
    if(!Array.isArray(rows)||!rows.length)return null;
    if(hint?.districtId){const d=rows.find(r=>String(r.id)===String(hint.districtId));if(d)return {...d,how:'original'};}
    const names=[hint?.districtName,hint?.districtNameAr].map(normPlace).filter(n=>n.trim());
    if(names.length){const d=rows.find(r=>names.includes(normPlace(r.name))||names.includes(normPlace(r.nameAr)));if(d)return {...d,how:'original'};}
    const text=normPlace(address);if(!text.trim())return null;
    let best=null,bestLen=0,tie=false;
    for(const r of rows)for(const n of [normPlace(r.nameAr),normPlace(r.name)]){
      const len=n.trim().length;if(len<3||!text.includes(n))continue;
      if(len>bestLen){best=r;bestLen=len;tie=false;}else if(len===bestLen&&best&&String(best.id)!==String(r.id))tie=true;
    }
    return best&&!tie?{...best,how:'address'}:null;
  }
  function accountBreakdown(q, kind, account) {
    if (kind !== 'exchange' || !account) return '';
    const originalPaid = Number(account.originalPaid ?? account.deposit) || 0;
    const originalRemaining = Number(account.originalRemaining ?? account.remaining) || 0;
    const exchangeRemaining = Number(account.exchangeRemaining ?? q?.collectDue) || 0;
    const exchangePaid = Number(account.exchangePaid) || 0;
    // Cash the courier collected at delivery and has not paid out yet: owed by the carrier, not the customer.
    const carrierHeld = Number(account.originalCarrierHeld) || 0;
    const originalRow = carrierHeld > 0
      ? `<div><span>${tr('حصّلته بوسطة من العميل — بانتظار التسوية','Collected by Bosta from the customer — awaiting payout')}</span><b>${amount(carrierHeld)}</b></div>`
      : originalRemaining > 0 ? `<div><span>${tr('المتبقي على الفاتورة الأصلية','Still due on original invoice')}</span><b>${amount(originalRemaining)}</b></div>` : '';
    // Owner, Dec 6, 2026: a zero line («المتبقي على الفاتورة الأصلية 0»، «مدفوع من فرق الاستبدال 0») says nothing — left out.
    return `<div class="as-account-breakdown"><div><span>${tr('مدفوع سابقًا على الفاتورة الأصلية','Previously paid on original invoice')}</span><b>${amount(originalPaid)}</b></div>${originalRow}${exchangePaid > 0 ? `<div><span>${tr('مدفوع من فرق الاستبدال','Paid toward exchange difference')}</span><b>${amount(exchangePaid)}</b></div>` : ''}<div><span>${tr('المتبقي من فرق الاستبدال','Exchange difference remaining')}</span><b>${amount(exchangeRemaining)}</b></div><div class="as-account-total"><span>${tr('إجمالي المتبقي على العميل','Total customer balance remaining')}</span><b>${amount(originalRemaining + exchangeRemaining)}</b></div><small>${tr('العربون السابق محسوب على الفاتورة الأصلية، وفرق الاستبدال يُسوّى على حدة.','The previous deposit remains on the original invoice; the exchange difference is settled separately.')}</small></div>`;
  }
  function summary(q, kind = 'return', account = null, extra = null) {
    const exchange = kind === 'exchange';
    if (!q) return `<p class="as-muted">${exchange ? tr('اختر القطع المرتجعة والبديل لحساب فرق الاستبدال.','Select returned and replacement items to calculate the exchange difference.') : tr('اختر القطع المطلوب استرجاعها لحساب المبلغ المستحق للعميل.','Select returned items to calculate the customer refund.')}</p>`;
    // Amounts as everywhere in the app («750 ج»): «يُخصم / يُضاف» in the label carries the sign, deductions are red.
    // Read like an invoice (owner, Dec 6, 2026): item | amount, every deduction signed, the figure due once.
    // ⚠ Tests read the FIRST `.as-total` (the figure this request settles) and `data-as-summary-kind`.
    const line=(label,value,cls='',note='')=>`<div class="as-st-line ${cls}"><span>${label}${note?`<small>${note}</small>`:''}</span><b>${value}</b></div>`;
    const head=`<div class="as-inv-head"><span>${tr('البند','Item')}</span><span>${tr('المبلغ','Amount')}</span></div>`;
    const fee=Number(q.customerFee)||0, rows=[];
    if(!exchange){
      rows.push(line(tr('قيمة القطع المرتجعة','Returned items value'),amount(q.credit),'',returnedItemsNote(extra?.items,extra?.ref)));
      if(fee>0)rows.push(line(tr('يُخصم: رسوم الاسترجاع','Less: return fee'),amount(fee),'is-minus'));
      rows.push(`<div class="as-total"><span>${tr('صافي المبلغ المستحق للعميل','Net customer refund')}</span><b>${amount(q.refundDue)}</b></div>`);
      return `<div class="as-summary as-statement as-invoice" data-as-summary-kind="return">${head}${rows.join('')}</div>`;
    }
    rows.push(line(tr('قيمة البديل','Replacement value'),amount(q.replacement)));
    // A discount on the replacement (owner, Dec 6, 2026): codes + an extra amount, like any sale.
    if(Number(q.discount)>0)rows.push(line(tr('يُخصم: خصم على البديل','Less: discount on the replacement'),amount(q.discount),'is-minus',discountMark(q.discount,q.replacement,extra?.codes)));
    rows.push(line(tr('يُخصم: قيمة القطع المرتجعة','Less: returned items value'),amount(q.credit),'is-minus',returnedItemsNote(extra?.items,extra?.ref)));
    if(fee>0)rows.push(line(tr('يُضاف: رسوم الاستبدال','Plus: exchange fee'),amount(fee),'is-plus'));
    const due=Number(q.collectDue)||0, back=Number(q.refundDue)||0;
    rows.push(`<div class="as-total"><span>${due?tr('فرق الاستبدال المطلوب من العميل','Exchange difference due from the customer'):back?tr('فرق الاستبدال المستحق للعميل','Exchange difference due to the customer'):tr('استبدال بدون فرق','Exchange with no difference')}</span><b>${amount(due||back)}</b></div>`);
    let foot='';
    if(account){
      // ⚠ Owner, Dec 6, 2026: the original invoice was delivered (a request needs it), so its remaining was paid at the
      // door — to the courier or by hand — and waits to be recorded. It is information here, never added to the total.
      const originalPaid=Number(account.originalPaid ?? account.deposit)||0;
      const atDelivery=Number(account.originalCollectedAtDelivery ?? account.originalCarrierHeld ?? account.remaining)||0;
      const originalDue=Number(account.originalRemaining)||0, paidOnDiff=Number(account.exchangePaid)||0;
      const extra=[];
      if(originalDue>0)extra.push(line(tr('يُضاف: المتبقي على الفاتورة الأصلية','Plus: still due on the original invoice'),amount(originalDue),'is-plus'));
      if(paidOnDiff>0)extra.push(line(tr('يُخصم: عربون مدفوع على الفرق','Less: deposit paid on the difference'),amount(paidOnDiff),'is-minus'));
      if(extra.length){
        const grand=Math.max(0,due-paidOnDiff+originalDue);
        rows.push(`<div class="as-st-group">${tr('حساب العميل','Customer account')}</div>`,...extra,`<div class="as-total is-grand"><span>${tr('إجمالي المطلوب من العميل','Total due from the customer')}</span><b>${amount(grand)}</b></div>`);
      }
      if(originalPaid>0)foot=`<p class="as-muted as-st-foot">${tr(`المدفوع سابقًا على الفاتورة الأصلية (${amount(originalPaid)}) يخص تلك الفاتورة، ولا يُخصم من فرق الاستبدال.`,`What was paid on the original invoice (${amount(originalPaid)}) belongs to that invoice and is not deducted from the difference.`)}</p>`;
      if(atDelivery>0)foot+=`<p class="as-muted as-st-foot">${tr(`المتبقي على الفاتورة الأصلية (${amount(atDelivery)}) حُصّل من العميل عند التسليم، وينتظر تسجيله؛ لا يُضاف إلى ما هو مطلوب منه.`,`The original invoice's remaining (${amount(atDelivery)}) was collected from the customer on delivery and awaits recording; it is not added to what they owe.`)}</p>`;
    }
    // The request form (owner, Dec 6, 2026): a deposit sent WITH the request is deducted here and approved with it.
    if(extra?.form){
      const adv=extra.advance;
      if(adv&&due>0){
        rows.push(line(tr('يُخصم: عربون مرفق بالطلب','Less: deposit sent with the request'),amount(adv.amount),'is-minus',tr('يُعتمد مع الطلب','Approved with the request')));
        rows.push(`<div class="as-total is-grand"><span>${tr('المتبقي على العميل بعد العربون','Left for the customer after the deposit')}</span><b>${amount(Math.max(0,due-Number(adv.amount||0)))}</b></div>`);
      }
    }
    // Elsewhere: a deposit on the difference is taken on the replacement order, once the request is approved.
    else if(due>0)rows.push(line(tr('العربون على الفرق','Deposit on the difference'),`<span class="as-inv-later">${tr('بعد الاعتماد','After approval')}</span>`,'is-pending',tr('يُسجَّل من ملف الطلب فور اعتماده، ويُخصم من المبلغ المطلوب.','Recorded from the case once approved; it lowers the amount due.')));
    return `<div class="as-summary as-statement as-invoice" data-as-summary-kind="exchange">${head}${rows.join('')}${foot}</div>`;
  }
  /** The usual customer fee for this kind (policy), or null when the policy names none. */
  function usualFee(policy, kind) { const v=Number(policy?.[kind==='exchange'?'exchangeFee':'returnFee']); return Number.isFinite(v)?v:null; }
  /** A typed fee above the policy's usual fee is flagged, never refused (owner, Dec 5, 2026). */
  // Why a customer fee applies (owner, Dec 6, 2026): required, picked from the usual cases, or «سبب آخر» typed.
  // ⚠ The Arabic text is what is stored (`workflow.feeBasis`), as before — a free text field on the server.
  const FEE_BASIS = [
    { ar: 'تغيير المقاس بطلب العميل', en: 'Size change at the customer’s request' },
    { ar: 'تغيير اللون أو الموديل بطلب العميل', en: 'Colour or model change at the customer’s request' },
    // Owner, Dec 6, 2026: «عدول» was unclear — plain wording; requests saved with the old text still match it (`was`).
    { ar: 'تراجع العميل عن الشراء بعد الاستلام', en: 'Customer changed their mind after delivery', was: ['عدول العميل عن الشراء بعد الاستلام'] },
    { ar: 'رسوم الشحن وفق سياسة الاسترجاع والاستبدال', en: 'Shipping fee under the returns and exchange policy' },
  ];
  const FEE_BASIS_OTHER = '__other';
  function feeAboveUsual(fee, policy, kind) { const usual=usualFee(policy,kind),value=Number(fee)||0; return usual!==null&&value>usual+0.004?usual:null; }
  /**
   * The success screen (owner, Dec 6, 2026): a green check with soft rings, the request kind on its corner, the
   * reference, one line of what happens next, and the buttons. Used after a manager approves and after an employee
   * submits a request. `buttons` = [{key, label, primary}]; the caller binds `[data-as-success-act]`.
   */
  function successHtml({ kind, title, refs = [], next = '', buttons = [] }) {
    const exchange=kind==='exchange';
    return `<section class="as-success-view" role="status" aria-live="polite"><div class="as-success-mark"><svg viewBox="0 0 52 52" aria-hidden="true"><circle cx="26" cy="26" r="25"/><path d="M15 27.5l7.5 7.5L37.5 19"/></svg><span class="as-success-kind is-${exchange?'exchange':'return'}" title="${exchange?tr('استبدال','Exchange'):tr('استرجاع','Return')}">${formIcon(exchange?'exchange':'return')}</span></div>
      <h3 class="as-success-title">${esc(title)}</h3>${refs.length?`<p class="as-success-refs">${refs.map(r=>`<span>${esc(r.label)} <bdi dir="ltr">${esc(r.value)}</bdi></span>`).join('')}</p>`:''}${next?`<p class="as-success-next">${esc(next)}</p>`:''}
      <div class="as-success-actions">${buttons.map(b=>`<button type="button" class="btn ${b.primary?'btn-primary':'btn-outline'}" data-as-success-act="${esc(b.key)}">${esc(b.label)}</button>`).join('')}</div></section>`;
  }
  /** «تصحيح الرسوم» is open until money was settled for the case (mirror of AfterSalesService.correctFee). */
  function feeCorrectable(row) { const w=row.workflow; return admin()&&!['closed','cancelled'].includes(w.stage)&&!!w.approvedAt&&!w.refund&&!w.collection&&!w.carrierSettlement&&!w.overpayment?.refunded; }
  /** The exchange was handed over by Bosta (a succeeded delivery attempt), whatever its final status reads. */
  function handedOver(w) { return w.shipment?.carrierStatus==='DELIVERED'||!!w.shipment?.handedOverAt; }
  function feeWarnText(fee, usual) { return tr(`الرسوم (${amount(fee)}) أعلى من الرسوم المعتادة (${amount(usual)}). تأكد من الرقم قبل التسجيل.`,`The fee (${amount(fee)}) is above the usual fee (${amount(usual)}). Check the amount before submitting.`); }
  /** The note the one-click delivery confirmation records: Bosta's own facts. */
  function bostaDeliveryNote(w) { const s=w.shipment||{},at=s.handedOverAt?new Date(s.handedOverAt):s.lastEventAt?new Date(s.lastEventAt):null; return tr('سلّمت بوسطة البديل للعميل','Bosta delivered the replacement to the customer')+(s.trackingNumber?' — '+tr('بوليصة','waybill')+' '+s.trackingNumber:'')+(at&&!isNaN(at)?' · '+at.toLocaleString(tr('ar-EG-u-nu-latn','en-GB'),{timeZone:'Africa/Cairo',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}):''); }
  function flowSteps(row) {
    const w=row.workflow, exchange=row.requestKind==='exchange';
    const steps=[[exchange?tr('طلب استبدال','Exchange request'):tr('طلب استرجاع','Return request'),true,'status'],[tr('الاعتماد','Approval'),!!w.approvedAt,'approve']];
    if(exchange)steps.push([tr('البديل بانتظار التجهيز','Replacement awaiting prep'),!!w.replacementTxId,'orders'],[tr('تجهيز البديل','Prepare replacement'),['Preparing','Ready','Picked-Up','Shipped','Delivered'].includes(w.replacementPickupStatus)||!!w.shipment?.deliveryId,'orders']);
    const bundled=row.bundleView||[];
    if(exchange&&bundled.length)steps.push([tr('تجهيز الطلبات المضمومة','Prepare added orders'),!!w.shipment||bundled.every(b=>b.prepared&&!b.pendingDeposits),'bundle']);
    if(w.fulfillmentChannel!=='direct')steps.push([exchange?tr('شحنة الاستبدال','Exchange shipment'):tr('شحنة سحب المرتجع','Return collection'),!!w.shipment?.deliveryId,'ship']);
    steps.push([tr('استلام المرتجع وفحصه','Receive and inspect return'),!!w.receivedAt,'receive']);
    if(exchange)steps.push([tr('تسليم البديل','Deliver replacement'),!!w.replacementDeliveredAt,'delivery']);
    if(w.quote.refundDue)steps.push([exchange?tr('رد فرق السعر','Refund difference'):tr('رد مبلغ العميل','Refund customer'),!!w.refund,'settle']);
    if(exchange&&(w.quote.collectDue||bundled.some(b=>b.cod>0)))steps.push([bundled.length?tr('تحصيل الفرق والطلبات المضمومة','Collect difference and added orders'):tr('تحصيل الفرق','Collect difference'),w.fulfillmentChannel==='direct'?!!w.collection:!!w.carrierSettlement,'settle']);
    steps.push([tr('التسوية والإغلاق','Settle and close'),w.stage==='closed','settle']);
    const closed=w.stage==='closed', cancelled=w.stage==='cancelled';
    const current=closed||cancelled?-1:steps.findIndex(([,done])=>!done);
    const completed=steps.filter(([,done])=>done).length, total=steps.length;
    const n=v=>`<bdi>${v}</bdi>`;
    const count=closed?tr('اكتمل الطلب','Case completed'):cancelled?(w.approvedAt?tr('الطلب ملغي','Case cancelled'):tr('الطلب مرفوض','Request rejected'))
      :current>=0?tr(`الخطوة ${n(current+1)} من ${n(total)}`,`Step ${n(current+1)} of ${n(total)}`):tr(`${n(completed)} من ${n(total)} مكتملة`,`${n(completed)} of ${n(total)} done`);
    const check='<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
    const items=steps.map(([label,done,target],i)=>{
      const state=done?'is-done':i===current?'is-current':'is-todo', reached=i>0&&(steps[i-1][1]);
      const word=done?tr('مكتملة','done'):i===current?tr('الخطوة الحالية','current step'):tr('لم تبدأ','not started');
      return `<li class="as-step ${state}${reached?' is-reached':''}" ${i===current?'aria-current="step"':''}><button type="button" data-as-step="${target}" data-as-step-done="${done}" title="${tr('الانتقال إلى الخطوة','Go to step')}: ${esc(label)}"><span class="as-step-dot" aria-hidden="true">${done?check:`<b>${i+1}</b>`}</span><span class="as-step-label">${label}<span class="as-sr"> — ${word}</span></span></button></li>`;
    }).join('');
    return `<nav class="as-flow-nav${closed?' is-closed':cancelled?' is-cancelled':''}" data-steps="${total}" aria-label="${tr('مسار تنفيذ الطلب','Order workflow')}"><div class="as-flow-caption"><strong>${tr('خطوات الطلب','Case steps')}</strong><span class="as-flow-count">${count}</span></div><ol class="as-steps" data-as-flow="${row.requestKind}" style="--as-steps:${total}">${items}</ol></nav>`;
  }
  /** One quiet line above the steps: what kind of request, how it travels, when it was opened. */
  function caseFacts(row) {
    const w=row.workflow, exchange=row.requestKind==='exchange';
    const from=(row.items||[]).reduce((s,i)=>s+Number(i.qty||0),0), to=(row.exchangeItems||[]).reduce((s,i)=>s+Number(i.qty||0),0);
    const kind=exchange?(from===1&&to===1?tr('استبدال قطعة بقطعة','One piece for one piece'):tr(`استبدال ${piecesAr(from)} بـ${piecesAr(to)}`,`Exchange ${piecesEn(from)} for ${piecesEn(to)}`))
      :tr(`استرجاع ${piecesAr(from)}`,`Return of ${piecesEn(from)}`);
    const direct=w.fulfillmentChannel==='direct';
    const facts=[
      `<span class="as-fact as-fact-kind is-${exchange?'exchange':'return'}${exchange?' as-exchange-summary':''}">${operationIcon(row.requestKind)}${kind}</span>`,
      `<span class="as-fact" ${direct?`title="${tr('تسليم واستلام مباشر في المخزن · بدون بوليصة أو تسوية مع شركة الشحن','Direct warehouse handover · no waybill or carrier settlement')}"`:''}>${formIcon(direct?'warehouse':'truck')}${direct?tr('تسليم في المخزن','Handover at the warehouse'):tr('شحن عبر بوسطة','Shipped by Bosta')}</span>`];
    if(row.createdAt)facts.push(`<span class="as-fact">${formIcon('calendar')}${tr('فُتح','Opened')} <bdi>${date(row.createdAt)}</bdi></span>`);
    return `<div class="as-case-facts">${facts.join('')}</div>`;
  }
  function nextAction(row, available = []) {
    const w=row.workflow;if(['closed','cancelled'].includes(w.stage))return {used:new Set(),html:''};
    let action, text;
    if(w.stage==='requested'){action='approve';text=tr('الطلب بانتظار الموافقة عليه قبل بدء التنفيذ.','The request awaits approval before processing.');}
    else if(['creating','reconcile'].includes(w.shipment?.status)){action='link-shipment';text=tr('طابق البوليصة الموجودة قبل أي إرسال جديد.','Reconcile the existing waybill before sending again.');}
    else if(row.requestKind==='exchange'&&!w.shipment&&row.advance?.pending){action='advance';text=tr('عربون على فرق الاستبدال بانتظار الموافقة. اعتمده أو ارفضه قبل إنشاء الشحنة، لأنه يغيّر مبلغ التحصيل.','A deposit on the exchange difference awaits approval. Approve or reject it before creating the shipment: it changes the COD.');}
    else if(row.requestKind==='exchange'&&!w.shipment&&(row.bundleView||[]).some(b=>b.pendingDeposits)){action='bundle';text=tr('عربون أحد الطلبات المضمومة بانتظار الموافقة. اعتمده أو ارفضه أولًا، لأن متبقي الطلب يدخل في مبلغ التحصيل بالبوليصة.','A deposit on an added order awaits approval. Approve or reject it first: the order\'s remaining goes into the waybill COD.');}
    else if(row.requestKind==='exchange'&&!w.shipment&&(row.bundleView||[]).some(b=>!b.prepared)){action='bundle';text=tr('جهّز الطلبات المضمومة في شاشة التجهيز قبل إنشاء الشحنة.','Prepare the added orders on the preparation board before creating the shipment.');}
    else if(row.requestKind==='exchange'&&!w.shipment&&!w.replacementPrepared){action='orders';text=tr('ابدأ تجهيز البديل المسجّل، وأكمل فحص القطع قبل الشحن.','Start preparing the registered replacement and complete the item checks before shipping.');}
    else if(w.fulfillmentChannel!=='direct'&&!w.shipment&&!w.receivedAt){action='ship';text=tr('راجع عنوان العميل وأنشئ طلب الشحنة لدى بوسطة.','Review the customer address and create the Bosta shipment.');}
    else if(!w.receivedAt){action='receive';text=tr('بعد وصول القطع إلى المخزن، سجّل استلامها وحالة كل قطعة.','Once the items physically arrive, record warehouse receipt and each item condition.');}
    else if(row.requestKind==='exchange'&&!w.replacementDeliveredAt){action='delivery';text=handedOver(w)?tr('سجّلت بوسطة تسليم البديل للعميل. أكّد التسليم بضغطة واحدة.','Bosta recorded the replacement as delivered. Confirm it in one click.'):tr('أكّد تسليم البديل إلى العميل.','Confirm replacement delivery with proof of handover.');}
    else if(w.overpayment&&!w.overpayment.refunded&&(w.carrierSettlement||!w.shipment)){action='settle';text=tr(`ردّ المبلغ الزائد (${amount(w.overpayment.amount)}) للعميل لإغلاق الطلب.`,`Refund the overpayment (${amount(w.overpayment.amount)}) to the customer to close the case.`);}
    else{action='settle';text=tr('سجّل المدفوعات الفعلية وتكلفة الشحن لإكمال الطلب وإغلاقه.','Record actual payments and shipping cost to complete and close the case.');}
    const can=new Map(available), used=new Set();
    let buttons='';
    if(can.has(action)){
      used.add(action);
      buttons=action==='delivery'&&handedOver(w)
        ?`<button class="btn btn-primary" type="button" data-as-delivery-quick>${tr('تأكيد التسليم كما سجّلته بوسطة','Confirm delivery as Bosta recorded it')}</button><button class="btn btn-outline" type="button" data-as-action="delivery">${tr('كتابة ملاحظة أخرى','Write another note')}</button>`
        :`<button class="btn btn-primary" type="button" data-as-action="${action}">${can.get(action)}</button>`;
      if(action==='approve'&&can.has('cancel')){used.add('cancel');buttons+=`<button class="btn btn-outline" type="button" data-as-action="cancel">${can.get('cancel')}</button>`;}
    } else if(action==='orders') buttons=`<button class="btn btn-primary" type="button" data-as-next-go="orders">${tr('فتح شاشة التجهيز','Open the preparation board')}</button>`;
    else if(action==='advance'||action==='bundle') buttons=`<button class="btn btn-primary" type="button" data-as-next-go="${action}">${action==='advance'?tr('عرض طلب العربون','Show the deposit request'):tr('عرض الطلبات المضمومة','Show the added orders')}</button>`;
    else {
      const who={approve:tr('صاحب صلاحية الاعتماد','someone with approval authority'),'link-shipment':tr('صاحب صلاحية الاعتماد','someone with approval authority'),delivery:tr('صاحب صلاحية الاعتماد','someone with approval authority'),settle:tr('صاحب صلاحية الاعتماد','someone with approval authority'),ship:tr('من لديه صلاحية التحضير والشحن','someone with the prepare-and-ship permission'),receive:tr('من لديه صلاحية فحص القطع','someone with the piece-inspection permission')}[action];
      if(who)buttons=`<span class="as-next-wait">${tr('يُنفّذ هذه الخطوة','This step is done by')} ${who}.</span>`;
    }
    return {used,html:`<section class="as-next-step" data-as-next="${action}"><span class="as-next-ico" aria-hidden="true"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${tr('M19 12H5m6-6-6 6 6 6','M5 12h14m-6-6 6 6-6 6')}"/></svg></span><div class="as-next-text"><strong>${tr('الإجراء التالي','Next action')}</strong><p>${text}</p></div>${buttons?`<div class="as-actions">${buttons}</div>`:''}</section>`};
  }
  /** «سجل الطلب»: people's actions one per line; consecutive Bosta status updates become ONE line (latest status +
   *  count) that unfolds into the journey, repeated statuses merged (×N, first → last time). */
  const historyOpen=new Set();
  function historyHtml(row){
    const rows=(row.workflow.history||[]).slice().reverse(),out=[];
    const exchanged=row.requestKind==='exchange'&&!!row.workflow.shipment?.handedOverAt;
    const noteOf=n=>exchanged&&n==='مرتجع'?tr('تم الاستبدال وعادت القطعة القديمة','Exchanged; the old piece came back'):n;
    const shortTime=at=>{const d=new Date(at);if(isNaN(d))return '';const p=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Cairo',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(d).map(x=>[x.type,x.value]));return `${p.day}/${p.month} ${p.hour}:${p.minute}`;};
    for(let i=0;i<rows.length;i++){
      const h=rows[i];
      if(h.action!=='carrier-status'){out.push(`<li>${esc(actionLabel(h.action))} · ${esc(h.by)}<time>${date(h.at)}</time>${h.note?`<div>${esc(h.note)}</div>`:''}</li>`);continue;}
      const group=[h];while(rows[i+1]?.action==='carrier-status')group.push(rows[++i]);
      if(group.length===1){out.push(`<li class="as-hist-carrier">${tr('بوسطة','Bosta')}: <b>${esc(noteOf(h.note||''))}</b><time>${date(h.at)}</time></li>`);continue;}
      const runs=[];for(const g of group){const last=runs[runs.length-1];if(last&&last.note===g.note){last.n++;last.from=g.at;}else runs.push({note:g.note||'',n:1,from:g.at,to:g.at});}
      const key=String(row._id)+':'+group[group.length-1].at;
      out.push(`<li class="as-hist-carrier"><details data-as-hist="${esc(key)}"${historyOpen.has(key)?' open':''}><summary>${tr('بوسطة','Bosta')}: <b>${esc(noteOf(h.note||''))}</b> <span class="as-hist-count">${tr(`${group.length} تحديثات`,`${group.length} updates`)}</span><time>${date(h.at)}</time></summary><ol class="as-hist-runs">${runs.map(r=>`<li><span>${esc(noteOf(r.note))}${r.n>1?` <bdi dir="ltr" class="as-hist-count">×${r.n}</bdi>`:''}</span><time dir="ltr">${r.n>1?`${shortTime(r.from)} – ${shortTime(r.to)}`:shortTime(r.to)}</time></li>`).join('')}</ol></details></li>`);
    }
    return `<ol class="as-history">${out.join('')}</ol>`;
  }
  /** Scroll to a section of the case window and mark it briefly. */
  function focusTarget(destination) {
    if(!destination)return;
    destination.scrollIntoView({behavior:window.matchMedia?.('(prefers-reduced-motion: reduce)').matches?'instant':'smooth',block:'center'});
    destination.focus({preventScroll:true});
    destination.classList.add('as-step-target');
    setTimeout(()=>destination.classList.remove('as-step-target'),1400);
  }
  const EDIT_ICON='<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
  const MAIN_ACTIONS=['approve','edit','ship','receive','delivery','settle'], MORE_ORDER=['sync','link-shipment','correct-fee','exception','rollback','cancel'];
  /** The case window's bottom bar: other main steps, print, and «المزيد» for the rarely used actions. */
  function caseActionsHtml(actions, used) {
    const rest=actions.filter(([a])=>!used.has(a));
    const main=rest.filter(([a])=>MAIN_ACTIONS.includes(a));
    const more=rest.filter(([a])=>!MAIN_ACTIONS.includes(a)).sort((a,b)=>MORE_ORDER.indexOf(a[0])-MORE_ORDER.indexOf(b[0]));
    return `<div class="as-actions as-case-actions">${main.map(([a,label])=>`<button class="btn btn-outline${a==='edit'?' as-btn-ico':''}" type="button" data-as-action="${a}">${a==='edit'?EDIT_ICON:''}${label}</button>`).join('')}<button class="btn btn-outline" type="button" data-as-print>${tr('طباعة','Print')}</button>${more.length?`<details class="as-more" data-as-more><summary class="btn btn-outline" aria-haspopup="menu">${tr('المزيد','More')}<i class="as-more-chev" aria-hidden="true"></i></summary><div class="as-more-menu" role="menu">${more.map(([a,label])=>`<button type="button" role="menuitem" class="as-more-item${a==='cancel'?' is-danger':''}" data-as-action="${a}">${label}</button>`).join('')}</div></details>`:''}</div>`;
  }
  /** «المزيد»: Escape and an outside click close the menu only, never the case window. */
  function bindMoreMenu() {
    const details=el('[data-as-more]');if(!details)return;
    const summary=details.querySelector('summary');
    const outside=event=>{if(!details.contains(event.target))details.open=false;};
    details.addEventListener('toggle',()=>{
      if(details.open){dialog.addEventListener('pointerdown',outside,true);details.querySelector('.as-more-item')?.focus();}
      else dialog.removeEventListener('pointerdown',outside,true);
    });
    details.addEventListener('keydown',event=>{
      const items=[...details.querySelectorAll('.as-more-item')];
      if(event.key==='Escape'&&details.open){event.preventDefault();event.stopPropagation();details.open=false;summary.focus();}
      else if(details.open&&(event.key==='ArrowDown'||event.key==='ArrowUp')&&items.length){event.preventDefault();const i=items.indexOf(document.activeElement);items[(i+(event.key==='ArrowDown'?1:items.length-1))%items.length].focus();}
    });
  }
  function moveToCaseStep(button) {
    const target=button.dataset.asStep,done=button.dataset.asStepDone==='true';
    const section=target==='settle'||target==='advance'?'financial':target==='bundle'?'bundle':['ship','receive','delivery'].includes(target)?'shipment':'status';
    const actionButton=!done&&!['orders','bundle'].includes(target)?dialog.querySelector(`[data-as-action="${target}"]`):null;
    focusTarget(actionButton||(target==='orders'?el('[data-as-orders]'):null)||el(`[data-as-section="${section}"]`));
  }
  /** What is left of the exchange difference after deposits paid on it. */
  function exchangeDueNow(row) {
    const w=row.workflow;
    return Number(w.shipment?.exchangeCod ?? row.advance?.left ?? w.quote?.collectDue ?? 0);
  }
  /** The waybill COD: frozen once the waybill exists, else what is left of the difference + bundled orders. */
  function codNow(row) {
    const w=row.workflow;
    if(w.shipment?.cod!=null)return Number(w.shipment.cod);
    return exchangeDueNow(row)+(row.bundleView||[]).reduce((n,b)=>n+Number(b.cod||0),0);
  }
  const money=value=>`<bdi dir="ltr">${amount(value)}</bdi>`;
  const signed=(sign,value)=>`<bdi dir="ltr">${sign} ${amount(value)}</bdi>`;
  /**
   * «كشف حساب الطلب» — ONE statement read top to bottom, each figure once (owner, Dec 5, 2026: the old card showed the
   * difference, what was paid and what is left in three places). Only figures the server sent: the quote, deposits
   * on the replacement (`row.advance`), direct collection, bundled orders, the original invoice balance.
   */
  function caseStatement(row, { actions = true } = {}) {
    const w=row.workflow,q=w.quote||{},exchange=row.requestKind==='exchange',closed=['closed','cancelled'].includes(w.stage),acc=row.accounting||{};
    const line=(label,value,cls='',note='')=>`<div class="as-st-line ${cls}"><span>${label}${note?`<small>${note}</small>`:''}</span><b>${value}</b></div>`;
    const usual=feeAboveUsual(q.customerFee,w.policy,row.requestKind);
    const feeWarn=usual!==null?`<p class="as-fee-warn">${tr(`الرسوم أعلى من المعتاد في السياسة (${amount(usual)}). تأكد منها قبل التسوية.`,`The fee is above the policy's usual fee (${amount(usual)}). Check it before settling.`)}${actions&&feeCorrectable(row)?` <button type="button" class="as-link" data-as-fix-fee>${tr('تصحيح الرسوم','Correct the fee')}</button>`:''}</p>`:'';
    const corrections=(w.feeCorrections||[]).map(c=>`<p class="as-muted as-st-foot">${[Number(c.from)!==Number(c.to)||c.creditTo==null?tr(`صُحّحت الرسوم من ${amount(c.from)} إلى ${amount(c.to)}`,`Fee corrected from ${amount(c.from)} to ${amount(c.to)}`):'',c.creditTo!=null?tr(`أُعيد حساب قيمة القطع المرتجعة من ${amount(c.creditFrom)} إلى ${amount(c.creditTo)}`,`Returned items revalued from ${amount(c.creditFrom)} to ${amount(c.creditTo)}`):''].filter(Boolean).join(' · ')} · ${esc(c.by||'')} · ${date(c.at)}${c.note?` — ${esc(c.note)}`:''}</p>`).join('');
    const credit=Number(q.creditApplied ?? q.credit)||0, fee=Number(q.customerFee)||0;
    const creditNote=returnedItemsNote((row.items||[]).map(i=>({name:i.name||i.code,qty:i.qty})),row.originalRef);
    const rows=[];
    if(!exchange){
      rows.push(line(tr('قيمة القطع المرتجعة','Returned items value'),money(q.credit),'',creditNote));
      if(fee>0)rows.push(line(tr('رسوم الاسترجاع','Return fee'),signed('−',fee),'is-minus')+feeWarn);
      rows.push(line(tr('المستحق للعميل','Due to the customer'),money(q.refundDue),'is-sub'));
      if(w.refund)rows.push(line(tr('رُدّ للعميل','Refunded'),signed('−',w.refund.amount??q.refundDue),'is-minus',[w.refund.method,date(w.refund.at)].filter(Boolean).map(esc).join(' · ')));
      rows.push(line(w.refund?tr('المتبقي للعميل','Still due to the customer'):tr('يُرد للعميل بعد استلام القطع وفحصها','Refunded after receipt and inspection'),money(w.refund?0:q.refundDue),'as-total'));
    } else {
      const items=(row.exchangeItems||[]).reduce((n,i)=>n+Number(i.qty||0),0);
      rows.push(line(tr('قيمة البديل','Replacement value'),money(q.replacement),'',items?tr(`${piecesAr(items)}`,piecesEn(items)):''));
      if(Number(q.discount)>0)rows.push(line(tr('خصم على البديل','Discount on the replacement'),signed('−',q.discount),'is-minus',discountMark(q.discount,q.replacement,(w.discount?.codes||[]).map(c=>c.code))));
      rows.push(line(tr('قيمة القطع المرتجعة','Returned items value'),signed('−',credit),'is-minus',creditNote));
      if(fee>0)rows.push(line(tr('رسوم الاستبدال','Exchange fee'),signed('+',fee),'is-plus')+feeWarn);
      if(Number(q.refundDue)>0){
        rows.push(line(tr('فرق يُرد للعميل','Difference to refund'),money(q.refundDue),'is-sub'));
        if(w.refund)rows.push(line(tr('رُدّ للعميل','Refunded'),signed('−',w.refund.amount??q.refundDue),'is-minus',[w.refund.method,date(w.refund.at)].filter(Boolean).map(esc).join(' · ')));
        rows.push(line(w.refund?tr('المتبقي للعميل','Still due to the customer'):tr('يُرد للعميل بعد استلام القطع وتسليم البديل','Refunded after receipt and delivery'),money(w.refund?0:q.refundDue),'as-total'));
      } else {
        rows.push(line(tr('فرق الاستبدال','Exchange difference'),money(q.collectDue),'is-sub'));
        // The deposit sent WITH the request (owner, Dec 6, 2026): waiting for the manager, refused, or not booked.
        const sent=w.advanceRequest;
        if(sent){
          const how=[typeof _payMethodLabel==='function'?_payMethodLabel(sent.method):sent.method,sent.kind==='noimage'?tr('بدون صورة تحويل','no transfer image'):tr('إيصال تحويل','transfer receipt'),sent.submittedBy].filter(Boolean).map(esc).join(' · ');
          if(sent.status==='held')rows.push(line(tr('عربون مرفق بالطلب — بانتظار اعتماد المدير','Deposit sent with the request — awaiting the manager'),signed('−',sent.amount),'is-pending',how));
          else if(sent.status==='rejected')rows.push(`<p class="as-muted as-st-foot">${tr(`رُفض العربون المرفق بالطلب (${amount(sent.amount)})`,`The deposit sent with the request (${amount(sent.amount)}) was refused`)}${sent.rejectNote?' · '+esc(sent.rejectNote):''}</p>`);
          else if(sent.status==='failed')rows.push(`<p class="as-fee-warn">${tr(`تعذّر تسجيل العربون المرفق (${amount(sent.amount)}) عند الاعتماد`,`The deposit sent with the request (${amount(sent.amount)}) could not be booked at approval`)}${sent.error?': '+esc(sent.error):''}</p>`);
        }
        const a=row.advance;
        const deposits=(a?.deposits||[]).map(d=>line(tr('عربون مدفوع','Deposit paid'),signed('−',d.amount),'is-minus',[typeof _payMethodLabel==='function'?_payMethodLabel(d.method):d.method,d.vaultTxNo,d.by].filter(Boolean).map(esc).join(' · ')));
        const collected=w.collection&&!w.collection.prepaid&&Number(w.collection.amount)>0?line(tr('حُصّل من العميل مباشرة','Collected directly'),signed('−',w.collection.amount),'is-minus',date(w.collection.at)):'';
        const waiting=(a?.requests||[]).filter(r=>r.status==='معلق');
        const pendingSum=waiting.reduce((n,r)=>n+Number(r.amount||0),0);
        const open=actions&&!closed&&a&&w.replacementTxId&&!w.shipment&&!w.collection&&Number(a.left)-pendingSum>0.009;
        const noImage=typeof _spCanNoImageDeposit==='function'&&_spCanNoImageDeposit();
        // A deposit an employee recorded on the difference, awaiting a manager: who, when, how, and its transfer image.
        const waitingHtml=waiting.map(r=>`<div class="as-adv-req"><div class="as-adv-req-top"><span class="as-adv-req-state">${tr('بانتظار الموافقة على العربون','Awaiting approval')}</span><b class="as-adv-req-amt"><bdi>${money(r.amount)}</bdi></b></div><div class="as-adv-req-meta">${esc(typeof _payMethodLabel==='function'?_payMethodLabel(r.method):r.method)}${r.submittedBy?' · '+tr('سجّله','by')+' '+esc(r.submittedBy):''}${r.submittedAt?' · <bdi>'+esc(date(r.submittedAt))+'</bdi>':''}</div><div class="as-adv-req-foot">${r.noImage?`<span class="as-adv-noimg">${tr('بدون صورة تحويل','No transfer image')}</span>`:!(admin()||String(r.submittedById||'')===navigationOwner())?'':`<button type="button" class="btn btn-outline btn-sm as-adv-view" data-as-adv-view="${esc(r.id)}">${formIcon('note')}${tr('عرض صورة التحويل','View the transfer')}</button>`}${actions&&admin()?`<button type="button" class="btn btn-primary btn-sm" data-as-adv-approve="${esc(r.id)}">${tr('اعتماد العربون','Approve deposit')}</button>`:''}</div><small class="as-muted">${tr('لا يُخصم من المتبقي حتى يُعتمد.','Not deducted from the balance until approved.')}</small></div>`).join('');
        if(a&&w.replacementTxId)rows.push(`<div class="as-adv" data-as-section="advance" tabindex="-1"><div class="as-st-group">${tr('عربون على فرق الاستبدال','Deposit on the exchange difference')}</div>${deposits.join('')||(waiting.length?'':`<p class="as-muted as-st-empty">${tr('لم يُدفع عربون على الفرق.','No deposit paid on the difference.')}</p>`)}${collected}${waitingHtml}
          ${waiting.length&&actions?`<p class="as-muted">${tr('لرفض طلب العربون أو سحبه، افتح فاتورة البديل.','Reject or withdraw a request from the replacement invoice.')} <button type="button" class="as-link" data-as-invoice="${esc(w.replacementTxId)}">${tr('فاتورة البديل','Replacement invoice')}</button></p>`:''}
          ${open?`<div class="as-actions"><button type="button" class="btn btn-outline btn-sm" data-as-adv-add="image">${tr('إضافة عربون','Add a deposit')}</button>${noImage?`<button type="button" class="btn btn-outline btn-sm" data-as-adv-add="noimage">${tr('بدون صورة تحويل','Without a transfer image')}</button>`:''}</div>`:''}
          ${!closed&&!w.shipment&&a.pending?`<p class="as-muted">${tr('يُستأنف الشحن بعد البتّ في العربون، لأنه يغيّر مبلغ التحصيل.','Shipping waits for a decision on the deposit: it changes the COD.')}</p>`:''}</div>`);
        else rows.push(collected);
        const paidOnDifference=(a?.paid??0)+(collected?Number(w.collection.amount):0);
        const exchangeLeft=Number(acc.exchangeRemaining ?? Math.max(0,Number(q.collectDue||0)-paidOnDifference));
        const bundled=(row.bundleView||[]).filter(b=>Number(b.cod)>0&&!b.collected);
        bundled.forEach(b=>rows.push(line(tr('طلب مضموم','Added order')+` <bdi dir="ltr">#${esc(b.ref)}</bdi>`,signed('+',b.cod),'is-plus',tr('يُحصَّل مع شحنة الاستبدال','Collected with the exchange shipment'))));
        const originalDue=Number(acc.originalRemaining)||0;
        if(originalDue>0)rows.push(line(tr('متبقٍ على الفاتورة الأصلية','Still due on the original invoice')+` <bdi dir="ltr">#${esc(row.originalRef)}</bdi>`,signed('+',originalDue),'is-plus'));
        const total=exchangeLeft+bundled.reduce((n,b)=>n+Number(b.cod||0),0)+originalDue;
        const who=w.carrierSettlement?tr('حصّلته بوسطة وسُوّي في الخزنة','Collected by Bosta and settled'):w.collection?tr('حُصّل','Collected'):w.shipment?tr('تحصّله بوسطة عند تسليم البديل','Bosta collects it on delivery'):w.fulfillmentChannel==='direct'?tr('يُدفع عند التسليم في المخزن','Paid at the warehouse handover'):tr('تحصّله بوسطة مع بوليصة الاستبدال','Bosta collects it with the exchange waybill');
        // Once Bosta handed the parcel over, the customer has paid the waybill amount: nothing is «left» for them.
        const paidToBosta=handedOver(w)&&!w.collection&&!w.carrierSettlement&&w.shipment?.cod!=null;
        rows.push(line(paidToBosta?tr('دفعه العميل لبوسطة (الفرق بعد العربون)','Paid to Bosta (the difference after deposits)'):tr('المتبقي على العميل','Left for the customer to pay'),money(total),'as-total',paidToBosta?tr('بانتظار تسوية بوسطة','Awaiting the Bosta settlement'):total>0?who:tr('لا شيء مستحق','Nothing due')));
        // A fee corrected after the waybill: Bosta still collects the frozen COD; the excess goes back to the customer.
        const over=Number(w.overpayment?.amount)||0;
        if(over>0)rows.push(line(tr('مبلغ زائد دفعه العميل — يُرد له','Overpaid by the customer — refunded'),money(over),'is-refund',w.overpayment.refunded?tr('رُدّ','Refunded')+' · '+[w.overpayment.refunded.method,date(w.overpayment.refunded.at)].filter(Boolean).map(esc).join(' · '):w.shipment&&!w.carrierSettlement?(handedOver(w)?tr(`دفع العميل مبلغ البوليصة كاملًا (${amount(w.shipment.cod)})؛ يُرد الزائد بعد تسوية بوسطة.`,`The customer paid the full waybill amount (${amount(w.shipment.cod)}); the excess is refunded after the Bosta settlement.`):tr(`بوسطة تحصّل مبلغ البوليصة كما هو (${amount(w.shipment.cod)})؛ يُرد الزائد بعد تسوية بوسطة.`,`Bosta collects the waybill amount as it is (${amount(w.shipment.cod)}); the excess is refunded after the Bosta settlement.`)):tr('يُرد من الخزنة في التسوية.','Refunded from the vault at settlement.')));
        // The waybill amount is frozen at shipping: it must equal what is left here (plus any overpayment).
        const cod=w.shipment?.cod;
        if(cod!=null&&!w.carrierSettlement&&Math.abs(Number(cod)-(exchangeLeft+bundled.reduce((n,b)=>n+Number(b.cod||0),0)+over))>0.5)rows.push(`<p class="as-fee-warn">${tr(`مبلغ التحصيل في البوليصة (${amount(cod)}) يختلف عن المتبقي على العميل. راجع الطلب قبل التسوية.`,`The waybill COD (${amount(cod)}) differs from what is left for the customer. Review before settling.`)}</p>`);
      }
      const held=Number(acc.originalCarrierHeld)||0, byHand=Math.max(0,(Number(acc.originalCollectedAtDelivery)||0)-held);
      const paidOriginal=Number(acc.originalPaid)||0;
      if(byHand>0)rows.push(`<p class="as-muted as-st-foot">${tr(`الفاتورة الأصلية #${row.originalRef}: المتبقي (${amount(byHand)}) حُصّل من العميل عند التسليم وينتظر تسجيله — ليس على العميل.`,`Original invoice #${row.originalRef}: the remaining (${amount(byHand)}) was collected from the customer on delivery and awaits recording — not owed by the customer.`)}</p>`);
      else if(held>0)rows.push(`<p class="as-muted as-st-foot">${tr(`الفاتورة الأصلية #${row.originalRef}: حصّلت بوسطة ${amount(held)} من العميل وتنتظر تسويتها — ليس على العميل.`,`Original invoice #${row.originalRef}: Bosta collected ${amount(held)} from the customer, awaiting payout — not owed by the customer.`)}</p>`);
      else if(acc.originalTotal!=null&&!(Number(acc.originalRemaining)>0))rows.push(`<p class="as-muted as-st-foot">${tr(`الفاتورة الأصلية #${row.originalRef} مدفوعة بالكامل (${amount(paidOriginal)}). يُحتسب منها رصيد القطع المرتجعة فقط؛ شحنها وخصمها لا يُردّان.`,`Original invoice #${row.originalRef} is fully paid (${amount(paidOriginal)}). Only the returned items' credit counts; its shipping and discount are not refunded.`)}</p>`);
    }
    if(corrections)rows.push(corrections);
    if(w.fulfillmentChannel!=='direct')rows.push(`<p class="as-muted as-st-foot">${tr('تكلفة بوسطة الفعلية','Actual Bosta cost')}: ${w.carrierSettlement?money(w.carrierSettlement.cost):tr('تُسجَّل في التسوية','recorded at settlement')}</p>`);
    return `<div class="as-summary as-statement">${rows.join('')}</div>`;
  }
  async function addAdvance(row, mode) {
    if(busy||typeof openSaleDeposit!=='function')return;
    // The deposit dialogs live in the page's modal, under this dialog's top layer: close the case
    // first; openSaleDeposit brings it back when the deposit dialog finishes.
    const caseId=String(row._id),txId=row.workflow.replacementTxId;
    await closeDialog();
    await openSaleDeposit(txId,mode,false,caseId);
  }
  async function approveAdvance(row, receiptId) {
    if(busy)return;setBusy(true);
    try{await api('/transactions/'+encodeURIComponent(row.workflow.replacementTxId)+'/deposit-requests/'+encodeURIComponent(receiptId)+'/approve',{method:'PATCH'});
      await open(row._id,true);message(tr('تم اعتماد العربون وتسجيله في الخزنة.','Deposit approved and recorded in the vault.'),false);void refresh(['transactions','vault'],caseTransactionIds(row));}
    catch(error){message(error.message);}finally{setBusy(false);}
  }
  /** «طلبات تُشحن مع البديل»: new sales of the same customer that ride the exchange waybill. */
  function bundleSection(row) {
    const w=row.workflow,q=w.quote,list=row.bundleView||[];
    if(row.requestKind!=='exchange'||w.fulfillmentChannel==='direct')return '';
    const canEdit=!w.shipment&&!['closed','cancelled'].includes(w.stage)&&allowed('shopify-prepare-ship');
    if(!list.length&&!canEdit)return '';
    const bundledDue=list.reduce((n,b)=>n+Number(b.cod||0),0);
    const rows=list.map(b=>`<li class="as-bundle-row">
      <div class="as-bundle-head"><button type="button" class="as-link" data-as-invoice="${esc(b.transactionId)}"><bdi dir="ltr">#${esc(b.ref)}</bdi></button>
        <span class="as-bundle-state">${b.cancelled?`<span class="as-badge as-bundle-bad">${tr('ملغي — افصله','Cancelled — remove it')}</span>`:''}${b.pendingDeposits?`<span class="as-badge as-bundle-warn">${tr('عربون بانتظار الموافقة','Deposit awaiting approval')}</span>`:''}<span class="as-badge ${b.prepared?'as-bundle-ok':''}">${b.prepared?tr('تم التجهيز','Prepared'):tr('بانتظار التجهيز','Awaiting preparation')}</span></span>
        ${canEdit?`<button type="button" class="btn btn-outline btn-sm" data-as-unbundle="${esc(b.transactionId)}" data-as-ref="${esc(b.ref)}">${tr('فصل','Remove')}</button>`:''}</div>
      <p class="as-bundle-items">${(b.items||[]).map(i=>`${esc(i.name||i.code)} <bdi>× ${esc(i.qty)}</bdi>`).join(' · ')}</p>
      <dl class="as-bundle-money"><div><dt>${tr('الإجمالي','Total')}</dt><dd><bdi>${amount(b.total)}</bdi></dd></div>${b.discount?`<div><dt>${tr('الخصم','Discount')}</dt><dd><bdi>${amount(b.discount)}</bdi></dd></div>`:''}<div><dt>${tr('العربون','Deposit')}</dt><dd><bdi>${amount(b.collected?b.deposit-b.cod:b.deposit)}</bdi></dd></div><div class="is-due"><dt>${b.collected?tr('حُصِّل مع الشحنة','Collected with shipment'):tr('تحصّله بوسطة','Bosta collects')}</dt><dd><bdi>${amount(b.cod)}</bdi></dd></div></dl>
    </li>`).join('');
    const total=list.length?`<div class="as-bundle-total"><div><span>${tr('مبلغ التحصيل في البوليصة','Waybill COD')}</span><b><bdi>${amount(codNow(row))}</bdi></b></div><small>${tr('فرق الاستبدال','Exchange difference')} <bdi>${amount(exchangeDueNow(row))}</bdi> + ${tr('الطلبات المضمومة','Added orders')} <bdi>${amount(bundledDue)}</bdi></small></div>`:'';
    return `<section class="as-card as-bundle" data-as-section="bundle" tabindex="-1"><div class="as-bundle-title"><h3>${tr('طلبات تُشحن مع البديل','Orders shipped with the replacement')}</h3>${canEdit&&!row.bundleBlock?`<button type="button" class="btn btn-outline btn-sm" data-as-bundle-add>${tr('ضم طلب جديد','Add a new order')}</button>`:''}</div>
      <p class="as-muted">${tr('طلب جديد للعميل نفسه يُشحن في الطرد نفسه. يبقى فاتورة مستقلة بعربونها وخصمها، وتحصّل بوسطة متبقيه مع فرق الاستبدال.','A new order of the same customer ships in the same parcel. It stays a separate invoice with its own deposit and discount; Bosta collects its remaining with the exchange difference.')}</p>
      ${list.length?`<ul class="as-bundle-list">${rows}</ul>${total}`:''}</section>`;
  }
  async function bundlePicker(row) {
    const w=row.workflow;
    show(tr('ضم طلب جديد لشحنة الاستبدال','Add a new order to the exchange shipment'),w.ref,`<p class="as-muted">${tr('طلبات العميل التي لم تُشحن بعد. سجّل الطلب الجديد أولًا (من «حركة جديدة» أو بتأكيده من Shopify) ثم اختره هنا.','The customer\'s orders not shipped yet. Record the new order first (New transaction, or confirm it from Shopify), then pick it here.')}</p><div data-as-bundle-picker aria-busy="true"><div class="as-banner">${tr('جارٍ التحميل…','Loading…')}</div></div><footer class="as-foot"><button type="button" class="btn btn-outline" data-as-back>${tr('رجوع','Back')}</button></footer>`);
    el('[data-as-back]').onclick=()=>open(row._id,true);
    const version=serial;
    let data;
    try{data=await api('/after-sales/'+encodeURIComponent(row._id)+'/bundle-candidates');}
    catch(error){if(version!==serial)return;el('[data-as-bundle-picker]').innerHTML=`<div class="as-banner as-error">${esc(error.message)}</div><button type="button" class="btn btn-outline" data-as-retry>${tr('إعادة المحاولة','Retry')}</button>`;el('[data-as-retry]').onclick=()=>bundlePicker(row);return;}
    if(version!==serial)return;
    const host=el('[data-as-bundle-picker]');host.removeAttribute('aria-busy');
    if(data.blocked){host.innerHTML=`<div class="as-banner as-error">${esc(data.blocked)}</div>`;return;}
    if(!data.candidates.length){host.innerHTML=`<div class="as-banner">${tr('لا توجد طلبات غير مشحونة للعميل نفسه.','No unshipped orders for this customer.')}</div>`;return;}
    host.innerHTML=`<ul class="as-bundle-list">${data.candidates.map(c=>`<li class="as-bundle-row${c.block?' is-blocked':''}">
      <div class="as-bundle-head"><strong><bdi dir="ltr">#${esc(c.ref)}</bdi></strong><span class="as-muted">${esc(String(c.date||'').slice(0,10))}</span>
        ${c.block?'':`<button type="button" class="btn btn-primary btn-sm" data-as-bundle-pick="${esc(c.transactionId)}" data-as-ref="${esc(c.ref)}">${tr('اشحنه مع البديل','Ship with the replacement')}</button>`}</div>
      <p class="as-bundle-items">${(c.items||[]).map(i=>`${esc(i.name||i.code)} <bdi>× ${esc(i.qty)}</bdi>`).join(' · ')}</p>
      <dl class="as-bundle-money"><div><dt>${tr('الإجمالي','Total')}</dt><dd><bdi>${amount(c.total)}</bdi></dd></div>${c.discount?`<div><dt>${tr('الخصم','Discount')}</dt><dd><bdi>${amount(c.discount)}</bdi></dd></div>`:''}<div><dt>${tr('العربون','Deposit')}</dt><dd><bdi>${amount(c.deposit)}</bdi></dd></div><div class="is-due"><dt>${tr('المتبقي','Remaining')}</dt><dd><bdi>${amount(c.remaining)}</bdi></dd></div></dl>
      ${c.block?`<p class="as-bundle-why">${esc(c.block)}</p>`:c.pendingDeposits?`<p class="as-bundle-why is-warn">${tr('عليه عربون بانتظار الموافقة؛ يمكن ضمه، لكن الشحن ينتظر البتّ فيه.','It has a deposit awaiting approval: it can be added, but shipping waits for the decision.')}</p>`:''}
    </li>`).join('')}</ul>`;
    host.querySelectorAll('[data-as-bundle-pick]').forEach(button=>button.onclick=async()=>{
      if(busy)return;const txId=button.dataset.asBundlePick;
      // One pending request per action and case: a stored retry for another order must not be replayed.
      const storage=requestStorage('bundle',row._id);try{const pending=JSON.parse(sessionStorage.getItem(storage)||'null');if(pending&&pending.transactionId!==txId)sessionStorage.removeItem(storage);}catch{}
      setBusy(true);
      try{const result=await post('bundle',row._id,{transactionId:txId});await savedStep(result,row._id,['returns','transactions']);message(tr('تم ضم الطلب #','Order #')+button.dataset.asRef+tr(' لشحنة الاستبدال. جهّزه في شاشة التجهيز، وسيُضاف متبقيه لمبلغ التحصيل عند إنشاء البوليصة.',' was added. Prepare it on the preparation board; its remaining joins the COD when the waybill is created.'),false);}
      catch(error){message(error.message);}finally{setBusy(false);}
    });
  }
  async function unbundle(row, txId, ref) {
    if(busy)return;
    const ok=typeof showConfirm==='function'?await showConfirm(tr(`فصل الطلب #${ref} عن شحنة الاستبدال؟ سيعود طلبًا عاديًا يُشحن وحده.`,`Remove order #${ref} from the exchange shipment? It goes back to shipping on its own.`)):true;
    if(!ok)return;
    const storage=requestStorage('unbundle',row._id);try{const pending=JSON.parse(sessionStorage.getItem(storage)||'null');if(pending&&pending.transactionId!==txId)sessionStorage.removeItem(storage);}catch{}
    setBusy(true);
    try{const result=await post('unbundle',row._id,{transactionId:txId});await savedStep(result,row._id,['returns','transactions']);message(tr('تم فصل الطلب عن الشحنة.','The order was removed from the shipment.'),false);}
    catch(error){message(error.message);}finally{setBusy(false);}
  }
  function shipmentLabel(kind) {
    return kind==='exchange'?tr('شحن الاستبدال','Ship exchange'):tr('سحب المرتجع','Collect return');
  }
  function shippingAddressForm(row) {
    const a=row.workflow.customerAddress||{};
    const locationPicker=(name,label,hint)=>`<div class="as-field as-combo-field"><span>${label}</span><div class="as-combo" data-as-combo="${name}"><select name="${name}" class="as-combo-native" tabindex="-1" aria-hidden="true"><option value="">${hint}</option></select><input type="search" data-as-combo-search role="combobox" aria-autocomplete="list" aria-expanded="false" autocomplete="off" required placeholder="${hint}" aria-label="${tr('بحث واختيار','Search and select')} ${label}"><div class="as-combo-list" role="listbox" hidden></div></div></div>`;
    return `<section class="as-card"><h3>${tr('عنوان العميل لاستلام المرتجع أو تسليم البديل','Customer return / replacement address')}</h3><label class="as-field">${tr('مصدر العنوان','Address source')}<select name="addressMode"><option value="manual">${tr('تحديد المحافظة والمنطقة مباشرة','Select city and district directly')}</option><option value="original">${tr('استخدام عنوان بوليصة بوسطة الأصلية','Use the original Bosta waybill address')}</option></select></label><div data-as-address-fields><div class="as-two"><label class="as-field">${tr('اسم العميل','Customer name')}<input name="customerName" required maxlength="150" autocomplete="name" value="${esc(a.customerName||row.addressHint?.customerName||row.client||'')}"></label><label class="as-field">${tr('رقم هاتف العميل','Customer phone')}<input name="customerPhone" type="tel" required maxlength="40" autocomplete="tel" dir="ltr" value="${esc(a.phone||row.addressHint?.phone||row.phone||'')}"></label></div><div class="as-two">${locationPicker('customerCityId',tr('المحافظة','City'),tr('ابحث عن المحافظة','Search city'))}${locationPicker('customerDistrictId',tr('المنطقة','District'),tr('ابحث عن المنطقة','Search district'))}</div><label class="as-field">${tr('عنوان العميل بالتفصيل','Full customer address')}<textarea name="customerFirstLine" minlength="6" maxlength="500" required rows="2">${esc(a.firstLine||row.addressHint?.firstLine||'')}</textarea></label><p class="as-muted" data-as-address-message role="status"></p><button type="button" class="btn btn-outline" data-as-address-retry>${tr('إعادة تحميل العناوين','Reload addresses')}</button></div></section>`;
  }
  function bindShippingAddress(row) {
    const form=el('[data-as-action-form]'), f=form.elements, messageNode=el('[data-as-address-message]');
    let districtRequest=0;
    const combos=['customerCityId','customerDistrictId'].map(name=>{
      const host=form.querySelector(`[data-as-combo="${name}"]`),select=f[name],input=host.querySelector('[data-as-combo-search]'),list=host.querySelector('[role=listbox]');
      let active=0;
      const options=()=>[...select.options].filter(option=>option.value);
      const close=()=>{list.hidden=true;input.setAttribute('aria-expanded','false');input.removeAttribute('aria-activedescendant');};
      const sync=()=>{input.value=select.selectedOptions[0]?.value?select.selectedOptions[0].textContent:'';input.setCustomValidity('');};
      const render=(query='')=>{
        const found=options().filter(option=>option.textContent.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
        list.replaceChildren();active=0;
        found.slice(0,80).forEach((option,index)=>{
          const item=document.createElement('button');item.type='button';item.className='as-combo-option';item.setAttribute('role','option');item.id=`as-${name}-${index}`;item.textContent=option.textContent;
          item.setAttribute('aria-selected',String(select.value===option.value));
          item.onclick=()=>{select.value=option.value;sync();close();select.dispatchEvent(new Event('change',{bubbles:true}));input.focus();};
          list.appendChild(item);
        });
        if(!found.length){const empty=document.createElement('div');empty.className='as-combo-empty';empty.textContent=tr('لا توجد نتائج مطابقة','No matching results');list.appendChild(empty);}
        else if(found.length>80){const more=document.createElement('div');more.className='as-combo-empty';more.textContent=tr('اكتب جزءًا من الاسم لعرض بقية النتائج','Type part of the name to see more results');list.appendChild(more);}
        const body=form.closest('.as-body'),bounds=input.getBoundingClientRect(),frame=body.getBoundingClientRect();
        host.classList.toggle('is-up',Math.min(window.innerHeight-12,frame.bottom)-bounds.bottom<180&&bounds.top-Math.max(12,frame.top)>100);
        list.hidden=false;input.setAttribute('aria-expanded','true');input.setAttribute('aria-controls',`${name}-options`);list.id=`${name}-options`;
      };
      input.onfocus=()=>render('');
      input.oninput=()=>{select.value='';render(input.value);};
      input.onkeydown=event=>{
        const items=[...list.querySelectorAll('[role=option]')];
        if(event.key==='Escape'){close();input.blur();return;}
        if(event.key==='ArrowDown'||event.key==='ArrowUp'){
          event.preventDefault();if(list.hidden)render('');const available=[...list.querySelectorAll('[role=option]')];
          active=Math.max(0,Math.min(available.length-1,active+(event.key==='ArrowDown'?1:-1)));
          available.forEach((item,index)=>item.classList.toggle('is-active',index===active));
          if(available[active]){input.setAttribute('aria-activedescendant',available[active].id);available[active].scrollIntoView({block:'nearest'});}return;
        }
        if(event.key==='Enter'&&!list.hidden&&items.length){event.preventDefault();items[active]?.click();}
      };
      input.onblur=()=>setTimeout(()=>{if(!host.contains(document.activeElement)){close();if(select.value)sync();}},120);
      return {name,input,sync,close};
    });
    const syncCombo=name=>combos.find(combo=>combo.name===name)?.sync();
    form.addEventListener('submit',event=>{
      if(f.addressMode.value!=='manual')return;
      for(const combo of combos)if(!f[combo.name].value){event.preventDefault();combo.input.setCustomValidity(tr('اختر قيمة من نتائج البحث','Select a result from the list'));combo.input.reportValidity();combo.input.focus();return;}
    },true);
    const placeholder=(select,text)=>{select.innerHTML=`<option value="">${esc(text)}</option>`;};
    async function districts() {
      const request=++districtRequest,cityId=f.customerCityId.value;
      placeholder(f.customerDistrictId,tr('اختر المنطقة','Select district'));syncCombo('customerDistrictId');if(!cityId)return;
      messageNode.textContent=tr('جارٍ تحميل المناطق…','Loading districts…');
      try {
        const rows=await api('/after-sales/shipping/cities/'+encodeURIComponent(cityId)+'/districts',{background:true});
        if(request!==districtRequest||!form.isConnected)return;
        for(const d of rows){const available=row.requestKind==='exchange'?d.dropOffAvailability!==false:d.pickupAvailability!==false;if(!available)continue;const option=document.createElement('option');option.value=d.id;option.textContent=currentLang==='en'?d.name:d.nameAr;f.customerDistrictId.appendChild(option);}
        let guessed=null;
        if(cityId===row.workflow.customerAddress?.cityId)f.customerDistrictId.value=row.workflow.customerAddress.districtId;
        if(!f.customerDistrictId.value){guessed=guessDistrict([...f.customerDistrictId.options].filter(o=>o.value).map(o=>rows.find(d=>String(d.id)===o.value)).filter(Boolean),row.addressHint,f.customerFirstLine.value);if(guessed)f.customerDistrictId.value=guessed.id;}
        syncCombo('customerDistrictId');
        if(guessed){messageNode.textContent=guessed.how==='original'?tr('اختيرت المنطقة التي سُلّم إليها الطلب الأصلي؛ تأكد منها قبل الإرسال.','The original order’s delivery district was selected; check it before sending.'):tr('اختيرت المنطقة من العنوان: ','District picked from the address: ')+(currentLang==='en'?guessed.name:guessed.nameAr)+tr(' — تأكد منها قبل الإرسال.',' — check it before sending.');return;}
        messageNode.textContent=rows.length?tr('اختر منطقة العميل الفعلية؛ يتم التحقق منها قبل إرسال الشحنة.','Choose the actual customer district; it is verified before sending.'):tr('لا توجد مناطق متاحة لهذه المحافظة.','No districts available for this city.');
      }catch(error){if(request===districtRequest&&form.isConnected)messageNode.textContent=tr('تعذر تحميل المناطق. اضغط إعادة تحميل العناوين.','Districts could not be loaded. Reload the addresses.');}
    }
    async function cities(){
      messageNode.textContent=tr('جارٍ تحميل المحافظات…','Loading cities…');
      try{
        const rows=await api('/after-sales/shipping/cities',{background:true});if(!form.isConnected)return;
        const previous=f.customerCityId.value||row.workflow.customerAddress?.cityId;
        placeholder(f.customerCityId,tr('اختر المحافظة','Select city'));
        rows.forEach(c=>{const option=document.createElement('option');option.value=c.id;option.textContent=currentLang==='en'?c.name:c.nameAr;f.customerCityId.appendChild(option);});
        const hintCity=row.addressHint?.cityId&&rows.find(c=>String(c.id)===String(row.addressHint.cityId));
        f.customerCityId.value=previous||hintCity?.id||rows.find(c=>[c.name,c.nameAr].includes(row.addressHint?.city))?.id||'';
        syncCombo('customerCityId');
        messageNode.textContent='';await districts();
      }catch(error){if(form.isConnected)messageNode.textContent=tr('تعذر تحميل المحافظات. أعد المحاولة من زر إعادة التحميل.','Cities could not be loaded. Use Reload addresses to retry.');}
    }
    f.customerCityId.onchange=districts;
    f.addressMode.onchange=()=>{const manual=f.addressMode.value==='manual';el('[data-as-address-fields]').hidden=!manual;for(const name of ['customerCityId','customerDistrictId','customerFirstLine','customerName','customerPhone'])f[name].disabled=!manual;for(const combo of combos){combo.input.disabled=!manual;combo.close();}};
    el('[data-as-address-retry]').onclick=cities;void cities();
  }
  /** A complaint's request also opens for «complaints-plan». ⚠ Mirrors AfterSalesService.permitRequest. */
  const mayRequest = fromComplaint => allowed('transaction') || fromComplaint && allowed('complaints-plan');
  /** May this user change the request? Only before approval: a manager, or the employee who recorded it.
   *  ⚠ Mirrors AfterSalesService.mayEditRequest (rows written before `requestedById` match by name). */
  function canEditCase(row) {
    const w=row?.workflow; if(!w||w.stage!=='requested'||w.approvedAt||!mayRequest(!!w.complaintIds?.length))return false;
    if(admin())return true;
    const me=typeof currentUser!=='undefined'?currentUser:null;
    return w.requestedById?String(w.requestedById)===String(me?._id||me?.userId||''):!!row.requestedBy&&row.requestedBy===(me?.name||me?.username);
  }
  let editingId='';
  /** «تعديل الطلب»: the request form, filled with the request, saved through POST /after-sales/:id/edit. */
  async function edit(id) {
    if(busy)return;
    try{
      const row=await api('/after-sales/'+encodeURIComponent(id));
      if(!canEditCase(row)){message(tr('لا يعدّل الطلب قبل اعتماده إلا من سجّله أو صاحب صلاحية الاعتماد.','Only the employee who recorded the request, or someone with approval authority, can edit it before approval.'));return;}
      return create(row.originalTransactionId,row.requestKind,null,row);
    }catch(error){message(error.message);}
  }
  async function create(invoiceId, kind = 'return', complaint = null, editRow = null, draft = null) {
    if (!mayRequest(!!complaint || !!editRow?.workflow?.complaintIds?.length)) return;
    void flushDraft(); draftKeeper = null;
    if (draft && editRow) draft = null;
    // A complaint's request: the products, quantities, issues and kind are the complaint's own.
    const locked = !!complaint || !!editRow?.workflow?.complaintIds?.length;
    if (draft) kind = draft.kind === 'exchange' ? 'exchange' : 'return';
    editingId = editRow ? String(editRow._id) : ''; activeCase = null;
    if(!complaint||complaintOrigin?.complaintId!==complaint.complaintId){complaintOrigin=complaint?{...complaint,invoiceId,kind,owner:navigationOwner()}:null;suspendedView=null;}
    const version = show(kind==='exchange'?tr('طلب استبدال منتج','Product exchange request'):tr('طلب استرجاع منتج','Product return request'), '', `<div class="as-request-loading" data-as-create-loading role="status">${tr('جارٍ تحميل الفاتورة…','Loading invoice…')}</div>`);
    // Replacement products + their stock: an exchange only, read beside the invoice — never before the form shows.
    let catalog = null, catalogError = '', catalogTask = null, onCatalog = () => {};
    const loadCatalog = () => catalogTask || (catalogTask = api('/after-sales/invoice/' + encodeURIComponent(invoiceId) + '/catalog', { background:true })
      .then(rows => { catalog = Array.isArray(rows) ? rows : null; catalogError = ''; })
      .catch(error => { catalogError = error.message || String(error); catalogTask = null; })
      .finally(() => onCatalog())); // onCatalog checks the form is still on screen
    if (kind === 'exchange') loadCatalog();
    try {
      const data = await api('/after-sales/invoice/' + encodeURIComponent(invoiceId));
      if (version !== serial || !dialog.open) return;
      activeInvoice = data.invoice; activeCase = null;
      // While editing, the request itself is not «another open request» on its own pieces.
      if (editRow) data.prior = (data.prior || []).filter(r => String(r._id) !== String(editRow._id));
      const tx = data.invoice;
      // An open (pending/approved) request already holding a line: say so plainly, with a way to open it.
      const priorFor = (line,i) => (data.prior||[]).filter(r => (r.items||[]).some(l => l.lineIndex === i || l.lineIndex == null && l.code === line.code));
      const priorKind = r => r.requestKind==='exchange'?tr('استبدال','exchange'):tr('استرجاع','return');
      const priorText = r => tr('يوجد بالفعل طلب '+priorKind(r)+' مفتوح على هذه القطعة','An open '+priorKind(r)+' request already exists for this item')
        + ` · <bdi dir="ltr">${esc(r.workflow?.ref||'')}</bdi> · ${esc(stage(r.workflow?.stage,r.requestKind))}${r.createdAt?' · '+tr('أُنشئ','created')+' '+esc(date(r.createdAt)):''}`;
      const priorHtml = r => `<div class="as-prior-case" role="note">${formIcon(r.requestKind==='exchange'?'exchange':'return')}<span>${priorText(r)}</span><button type="button" class="btn btn-outline btn-sm" data-as-open-prior="${esc(r._id)}">${tr('فتح الطلب الحالي','Open existing request')}</button></div>`;
      const lineAvailable = (line,i) => Math.max(0, Number(line.qty) - priorFor(line,i).flatMap(r=>r.items||[]).filter(l => l.lineIndex === i || l.lineIndex == null && l.code === line.code).reduce((n,l)=>n+Number(l.qty),0));
      const fullyTaken = tx.items.length && tx.items.every((line,i) => lineAvailable(line,i) === 0);
      const complaintBlocked = !!complaint && (complaint.items||[]).some(item => { const line = tx.items[item.lineIndex]; return line && Number(item.qty) > lineAvailable(line,item.lineIndex); });
      const blockingCases = [...new Map(tx.items.flatMap((line,i) => lineAvailable(line,i) < Number(line.qty) ? priorFor(line,i) : []).map(r => [String(r._id), r])).values()];
      const blocked = (fullyTaken || complaintBlocked) && blockingCases.length;
      const issueBlockHtml = () => `<div class="as-line-issue" data-as-issue><div class="as-line-issue-fields"><label class="as-field">${tr('مشكلة هذا المنتج','Issue with this product')} <span class="as-req" aria-hidden="true">*</span><select data-as-issue-type aria-label="${tr('مشكلة هذا المنتج','Issue with this product')}"><option value="">${tr('اختر مشكلة المنتج','Choose the issue')}</option>${Object.entries(itemIssueTypes()).map(([code,label])=>`<option value="${code}">${esc(label)}</option>`).join('')}</select></label><label class="as-field">${tr('وصف المشكلة لهذا المنتج','Describe the issue')} <span class="as-req" aria-hidden="true">*</span><textarea data-as-issue-text rows="2" maxlength="500" placeholder="${esc(itemIssueHint(''))}"></textarea></label></div><div class="as-issue-photos"><div class="as-issue-photo-list" data-as-issue-photos></div><button type="button" class="btn btn-outline btn-sm" data-as-issue-photo>${formIcon('plus')}${tr('إرفاق صورة','Attach a photo')}</button><small class="as-muted">${tr('اختياري — صور توضح العيب أو حالة المنتج، حتى 4 صور.','Optional — photos of the defect or condition, up to 4.')}</small></div></div>`;
      const priorBanner = blocked ? `<div class="as-banner as-error as-prior-banner" role="alert"><strong>${tr('يوجد بالفعل طلب مفتوح على هذه الفاتورة','An open request already exists on this invoice')}</strong><div>${tr('لا يمكن تسجيل طلب جديد على القطع نفسها. افتح الطلب الحالي وأكمله، أو ألغِه أولًا ثم أنشئ طلبًا جديدًا.','A new request cannot be recorded for the same items. Open the existing request and continue it, or cancel it first and then create a new one.')}</div>${blockingCases.map(priorHtml).join('')}</div>` : '';
      show(editRow?tr('تعديل الطلب','Edit request'):tr('طلب استرجاع أو استبدال','After-sales request'), '#' + tx.ref + ' · ' + tx.client + (editRow ? ' · ' + (editRow.workflow?.ref || '') : ''),
        `<form data-as-create><div class="as-create-content">${priorBanner}${complaint?complaintCard(complaint):''}<p class="as-request-hint" data-as-path-description></p><section class="as-request-controls"><div class="as-request-fields">${requestSelect('kind',tr('نوع الطلب','Request type'),{return:tr('استرجاع','Return'),exchange:tr('استبدال','Exchange')})}${requestSelect('reason',tr('سبب الطلب','Request reason'),{'customer-choice':tr('رغبة العميل','Customer preference'),defect:tr('عيب في المنتج','Product defect'),'wrong-item':tr('منتج مُرسل بالخطأ','Wrong item sent')})}${requestSelect('fulfillmentChannel',tr('طريقة التنفيذ','Fulfillment method'),{bosta:tr('شحن عبر بوسطة','Ship via Bosta'),direct:tr('تسليم في المخزن','Warehouse handover')})}</div><div class="as-request-policy"><span>${tr('لا رسوم على العميل عند عيب المنتج أو خطأ الإرسال.','No customer fee for defects or wrong items.')}</span>${tx.deliveredAt?`<span class="as-request-date">${formIcon('calendar')}${tr('تم التسليم','Delivered')} <time datetime="${esc(tx.deliveredAt)}" title="${esc(date(tx.deliveredAt))}">${esc(new Intl.DateTimeFormat(tr('ar-EG','en-GB'),{day:'numeric',month:'short',year:'numeric',timeZone:'Africa/Cairo'}).format(new Date(tx.deliveredAt)))}</time></span>`:''}</div></section><div class="as-grid as-request-grid"><div class="as-request-products">
        <section class="as-card"><h3>${formIcon('return')}${tr('القطع المرتجعة','Returned items')}</h3><div class="as-return-lines">${tx.items.map((line,i) => {
          const available = lineAvailable(line,i), linePrior = available < Number(line.qty) ? priorFor(line,i) : [];
          const ids = data.identities.lines.find(l => line.lineId ? l.lineId === line.lineId : l.sku === line.code)?.current || [];
          // Owner, Dec 6, 2026: tap the product to choose it (check + quantity appear), then its issue opens, then — for an exchange — the replacement search.
          return `<div class="as-return-line${available?'':' is-off'}" data-as-line="${i}"><div class="as-row as-line-head"><label class="as-line-pick"><input type="checkbox" data-as-line-pick ${available?'':'disabled'} aria-label="${tr('اختيار المنتج','Select product')}: ${esc(line.name||line.code||'')}"><span class="as-line-check" aria-hidden="true"><svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg></span></label>${productCard({...data.products.find(p=>p.code===line.code),...line,imageUrl:line.imageUrl||data.products.find(p=>p.code===line.code)?.imageUrl})}<div class="as-return-quantity"><span>${tr('الكمية','Quantity')}</span><div class="as-qty-stepper"><button type="button" class="as-qty-btn" data-as-qty-minus aria-label="${tr('تقليل الكمية','Decrease quantity')}">−</button><input class="as-input as-qty" type="number" min="0" max="${available}" step="1" value="0" data-as-qty aria-label="${tr('الكمية المرتجعة','Returned quantity')}" ${available ? '' : 'disabled'}><button type="button" class="as-qty-btn" data-as-qty-plus aria-label="${tr('زيادة الكمية','Increase quantity')}">+</button></div><small>${tr('من','of')} ${available}</small></div><span class="as-line-tap">${available?tr('اضغط لاختيار المنتج','Tap to select'):tr('لا توجد قطع متاحة','No pieces left')}</span></div>${available?issueBlockHtml():''}${blocked?'':linePrior.map(priorHtml).join('')}${ids.length?`<details class="as-unit-details"><summary>${tr('تحديد القطعة بالكود (اختياري)','Pick the piece by its code (optional)')} <span>${ids.length}</span></summary><p class="as-muted as-unit-hint">${tr('إن لم تعرف أي قطعة سترجع فاتركها؛ تُحدَّد بمسح كودها عند استلامها في المخزن.','If you do not know which piece comes back, leave it: it is identified by scanning its code at warehouse receipt.')}</p>${ids.map(u => `<label class="as-identity"><input type="checkbox" value="${esc(u.unitId)}" data-as-unit><code dir="ltr">${esc(u.manualCode || u.barcode)}</code></label>`).join('')}</details>`:''}</div>`;
        }).join('')}</div></section><section class="as-card as-rep-card" data-as-replacements hidden><div class="as-card-heading"><h3>${formIcon('exchange')}${tr('المنتج البديل','Replacement items')}</h3><button type="button" class="btn btn-primary btn-sm as-rep-add" data-as-add-head data-as-add aria-expanded="false" aria-controls="as-replacement-picker"><svg viewBox="0 0 14 14" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><line x1="7" y1="2" x2="7" y2="12"/><line x1="2" y1="7" x2="12" y2="7"/></svg>${tr('إضافة صنف','Add item')}</button></div><div class="as-picker as-tx-picker" id="as-replacement-picker" data-as-picker hidden><div class="tx-picker-header"><h3>${tr('اختر الصنف البديل','Choose the replacement item')}</h3><button type="button" class="tx-picker-close" data-as-picker-close aria-label="${tr('إغلاق قائمة المنتجات','Close the product list')}"><svg viewBox="0 0 14 14" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><line x1="2" y1="2" x2="12" y2="12"/><line x1="12" y1="2" x2="2" y2="12"/></svg></button></div><div class="tx-picker-search-wrap"><div class="tx-picker-search-inner"><svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="9" cy="9" r="5.5"/><path d="M14 14l3 3"/></svg><input type="search" data-as-search autocomplete="off" placeholder="${tr('ابحث عن صنف بالاسم أو الكود','Search by name or code')}" aria-label="${tr('ابحث بالاسم أو كود المنتج','Search by product name or code')}"></div></div><div class="tx-picker-filters" role="group" aria-label="${tr('تصفية حسب المخزون','Filter by stock')}"><button type="button" class="tx-pf-btn active" data-as-pf="all" aria-pressed="true">${tr('الكل','All')}</button><button type="button" class="tx-pf-btn" data-as-pf="avail" aria-pressed="false"><svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M3 8l3 3 7-7"/></svg>${tr('متوفر فقط','In stock only')}</button><button type="button" class="tx-pf-btn is-low" data-as-pf="low" aria-pressed="false"><svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>${tr('منخفض','Low')}</button><button type="button" class="tx-pf-btn is-oos" data-as-pf="oos" aria-pressed="false"><svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="8" y1="8" x2="16" y2="16"/></svg>${tr('غير متوفر','Out of stock')}</button></div><div class="as-picker-results tx-picker-list" data-as-picker-results></div></div><div class="as-rep-list" data-as-replacement-list></div><div data-as-exchange-summary></div><label class="as-check"><input type="checkbox" name="upgradeAccepted">${tr('وافق العميل على دفع فرق السعر إن كان البديل أغلى.','Customer accepted any upgrade price difference.')}</label></section></div>
        <aside class="as-request-aside"><section class="as-card as-settlement-card"><h3>${formIcon('wallet')}${tr('ملخص التسوية','Settlement summary')}</h3><div data-as-quote aria-live="polite">${summary(null)}</div><details class="as-disc-details" data-as-disc hidden><summary><span>${tr('خصم على البديل','Discount on the replacement')}</span><b data-as-disc-value></b><i class="as-fee-chev" aria-hidden="true"></i></summary><div class="as-fee-content"><label class="as-field as-fee-field"><span class="as-fee-label">${tr('خصم إضافي','Extra discount')}</span><span class="as-fee-input"><input type="text" inputmode="decimal" autocomplete="off" data-as-disc-entry placeholder="${tr('50 أو 10%','50 or 10%')}" aria-describedby="as-disc-hint"><span class="as-fee-cur" data-as-disc-unit aria-hidden="true">${tr('ج','EGP')}</span></span><small class="as-muted" id="as-disc-hint">${tr('اكتب مبلغًا (50) أو نسبة من قيمة البديل (10%).','Type an amount (50) or a percent of the replacement (10%).')}</small></label><p class="as-fee-basis-err" data-as-disc-err role="alert" hidden></p><div class="as-disc-codes-wrap"><span class="as-fee-label">${tr('أكواد الخصم','Discount codes')}</span><div class="as-disc-codes" data-as-disc-codes></div></div><p class="as-disc-otp" data-as-disc-otp hidden></p></div></details><details class="as-fee-details"><summary><span>${tr('رسوم الطلب','Request fees')}</span><b data-as-fee-value></b><i class="as-fee-chev" aria-hidden="true"></i></summary><div class="as-fee-content"><label class="as-field as-fee-field"><span class="as-fee-label">${tr('رسوم إضافية على العميل','Extra fee charged to the customer')}${infoTip(`<p>${tr('ليست المبلغ المتبقي على العميل؛ النظام يحسب المتبقي وحده من الأسعار والعربون.','Not the amount still due: the system works that out from the prices and deposits.')}</p><p data-as-fee-help></p>${data.policy.feePolicyNote?`<p class="as-fee-policy"><b>${tr('السياسة','Policy')}:</b> ${esc(data.policy.feePolicyNote)}</p>`:''}`,{label:tr('عن رسوم الطلب','About the request fee')})}</span><span class="as-fee-input"><input type="number" name="customerFee" min="0" step="0.01" inputmode="decimal" value="${data.policy.returnFee || 0}" ${data.policy.customerFeesEnabled ? '' : 'disabled'}><span class="as-fee-cur" aria-hidden="true">${tr('ج','EGP')}</span></span></label><button type="button" class="as-link as-fee-reset" data-as-reset-fee>${tr('استعادة الافتراضي','Reset to default')}</button><p class="as-fee-warn" data-as-fee-warn hidden></p><div class="as-field as-fee-field as-fee-basis" data-as-fee-basis><label class="as-fee-basis-pick"><span class="as-fee-label">${tr('سبب انطباق الرسوم','Why the fee applies')} <small class="as-fee-req" data-as-fee-req hidden>${tr('مطلوب','Required')}</small></span><select name="feeBasisChoice"><option value="">${tr('اختر السبب','Choose the reason')}</option>${FEE_BASIS.map(o=>`<option value="${esc(o.ar)}">${tr(o.ar,o.en)}</option>`).join('')}<option value="${FEE_BASIS_OTHER}">${tr('سبب آخر…','Other reason…')}</option></select></label><textarea name="feeBasisOther" maxlength="1000" rows="2" hidden placeholder="${tr('اكتب سبب انطباق الرسوم','Write why the fee applies')}" aria-label="${tr('سبب آخر لانطباق الرسوم','Other reason the fee applies')}"></textarea><input type="hidden" name="feeBasis"><p class="as-fee-basis-err" data-as-fee-basis-err role="alert" hidden></p></div></div></details><section class="as-adv-box" data-as-adv-box hidden></section></section><section class="as-card as-note-card"><h3>${formIcon('note')}${tr('ملاحظات','Notes')}<small>${tr('اختياري','Optional')}</small></h3><label class="as-field"><span class="as-visually-hidden">${tr('تفاصيل المشكلة أو مرجع الصور','Issue details or photo reference')}</span><textarea name="note" maxlength="1000" rows="2" placeholder="${tr('تفاصيل تساعد في تنفيذ الطلب…','Details to help process the request…')}"></textarea></label></section></aside></div></div><footer class="as-foot"><span class="as-submit-hint"><span class="as-draft-state" data-as-draft-state aria-live="polite" hidden></span>${editRow?tr('يبقى الطلب بانتظار الموافقة عليه بعد الحفظ','The request still awaits approval after saving'):tr('يُحال الطلب للموافقة قبل التنفيذ','Sent for approval before processing')}</span><button type="submit" class="btn btn-primary"><span data-as-submit-label>${tr('تسجيل الطلب','Submit request')}</span>${formIcon('check')}</button></footer></form>`);
      const form = el('form'), field = name => form.elements.namedItem(name);
      let myKeeper = null; // this form's draft
      // The reason box: chips write the stored value; «سبب آخر» opens a text box. Shown only while a fee is charged.
      function readFeeBasis() {
        const choice = field('feeBasisChoice')?.value || '', other = field('feeBasisOther');
        other.hidden = choice !== FEE_BASIS_OTHER;
        field('feeBasis').value = choice === FEE_BASIS_OTHER ? other.value.trim() : choice;
        if (field('feeBasis').value) el('[data-as-fee-basis-err]').hidden = true;
      }
      function setFeeBasis(value) {
        const text = String(value || '').trim(), preset = FEE_BASIS.find(o => o.ar === text || (o.was || []).includes(text));
        field('feeBasisChoice').value = preset ? preset.ar : text ? FEE_BASIS_OTHER : '';
        field('feeBasisOther').value = preset ? '' : text;
        readFeeBasis();
      }
      function syncFeeBasisBox() {
        const box = el('[data-as-fee-basis]'); if (!box) return;
        const needed = field('feeBasis').required;
        box.hidden = !needed;
        box.querySelectorAll('select,textarea').forEach(n => { n.disabled = !needed; });
      }
      form.addEventListener('change', event => { if (event.target.name === 'feeBasisChoice') { el('[data-as-fee-basis-err]').hidden = true; readFeeBasis(); if (event.target.value === FEE_BASIS_OTHER) field('feeBasisOther').focus(); } });
      form.addEventListener('input', event => { if (event.target.name === 'feeBasisOther') readFeeBasis(); });
      let reasonTouched = !!editRow || !!draft?.reason, autoReason = false;
      field('reason').addEventListener('change', () => { if (!autoReason) reasonTouched = true; });
      field('kind').value = kind;
      if (editRow) {
        const w = editRow.workflow || {};
        if (editRow.reason) field('reason').value = editRow.reason;
        field('fulfillmentChannel').value = w.fulfillmentChannel || 'bosta';
        field('note').value = editRow.reasonDetails || ''; setFeeBasis(w.feeBasis || ''); field('upgradeAccepted').checked = !!w.upgradeAccepted;
        for (const row of form.querySelectorAll('[data-as-line]')) {
          const item = (editRow.items || []).find(i => Number(i.lineIndex) === Number(row.dataset.asLine)); if (!item) continue;
          row.querySelector('[data-as-qty]').value = item.qty;
          // A piece chosen by hand (more pieces than the quantity) is ticked again; ones the server filled in are not.
          const boxes = row.querySelectorAll('[data-as-unit]');
          if (boxes.length > Number(item.qty)) for (const box of boxes) if ((item.unitIds || []).includes(box.value)) box.checked = true;
        }
      }
      // A saved draft: the same fields, as they were left.
      if (draft) {
        if (draft.reason && [...field('reason').options].some(o => o.value === draft.reason)) field('reason').value = draft.reason;
        if (draft.fulfillmentChannel) field('fulfillmentChannel').value = draft.fulfillmentChannel;
        field('note').value = draft.note || ''; setFeeBasis(draft.feeBasis || ''); field('upgradeAccepted').checked = !!draft.upgradeAccepted;
        for (const row of form.querySelectorAll('[data-as-line]')) {
          const item = (draft.items || []).find(i => Number(i.lineIndex) === Number(row.dataset.asLine)), qty = row.querySelector('[data-as-qty]');
          if (!item || !qty || qty.disabled) continue;
          qty.value = String(Math.min(Number(qty.max) || 0, Math.max(0, Number(item.qty) || 0)));
          for (const box of row.querySelectorAll('[data-as-unit]')) if ((item.unitIds || []).includes(box.value)) box.checked = true;
        }
      }
      form.querySelectorAll('[data-as-open-prior]').forEach(button => button.onclick = () => open(button.dataset.asOpenPrior));
      if (blocked) { const submit = form.querySelector('button[type=submit]'); submit.disabled = true; submit.title = tr('يوجد بالفعل طلب مفتوح على هذه القطع','An open request already exists for these items'); }
      if (locked) field('kind').disabled = true;
      if (editRow && locked) form.querySelectorAll('[data-as-qty]').forEach(qty => { qty.readOnly = true; });
      if (complaint) {
        bindComplaintCard(complaint);
        if (!draft) {
          const reason = complaintReason(complaint.items);
          if (reason) field('reason').value = reason;
          if (complaint.note) field('note').value = String(complaint.note).slice(0, 1000);
        }
        for (const row of form.querySelectorAll('[data-as-line]')) {
          const item = complaint.items.find(i => i.lineIndex === Number(row.dataset.asLine));
          row.querySelector('[data-as-qty]').value = blocked ? 0 : item?.qty || 0;
          row.querySelector('[data-as-qty]').readOnly = true;
          for (const input of row.querySelectorAll('[data-as-unit]')) if (item?.unitIds?.includes(input.value)) input.checked = true;
        }
      }
      // «مشكلة هذا المنتج» per piece: issue, description, photos (uploaded like supplier invoices, purpose after-sales).
      const issueRows = [...form.querySelectorAll('[data-as-line]')].filter(row => row.querySelector('[data-as-issue]'));
      for (const row of issueRows) {
        const type = row.querySelector('[data-as-issue-type]'), text = row.querySelector('[data-as-issue-text]'), list = row.querySelector('[data-as-issue-photos]'), add = row.querySelector('[data-as-issue-photo]');
        const syncAdd = () => { add.disabled = list.children.length >= 4; };
        const addPhoto = url => {
          if (list.children.length >= 4) return null;
          const item = document.createElement('div'); item.className = 'as-issue-photo';
          // ⚠ disabled: a hidden type=url field with a relative address would make the browser refuse the whole form silently.
          item.innerHTML = `<input type="url" hidden disabled><div class="as-issue-img-preview"></div><button type="button" class="as-issue-photo-x" aria-label="${tr('إزالة الصورة','Remove photo')}" title="${tr('إزالة الصورة','Remove photo')}">×</button>`;
          item.querySelector('.as-issue-photo-x').onclick = () => { item.remove(); syncAdd(); };
          list.appendChild(item);
          if (url) { const input = item.querySelector('input'); input.value = url; input.setAttribute('value', url); item.querySelector('.as-issue-img-preview').innerHTML = `<a href="${esc(url)}" target="_blank" rel="noopener"><img src="${esc(url)}" alt="${tr('صورة المنتج','Product photo')}"></a>`; }
          syncAdd(); return item;
        };
        add.onclick = () => window.InvoiceImageUpload ? InvoiceImageUpload.pick(() => addPhoto(''), { purpose: 'after-sales', title: tr('صورة المنتج', 'Product photo') }) : message(tr('رفع الصور غير متاح الآن.', 'Photo upload is not available.'));
        type.addEventListener('change', () => {
          text.placeholder = itemIssueHint(type.value);
          const reason = ISSUE_REASON[type.value];
          if (reason && !reasonTouched && !complaint && field('reason').value !== reason) { autoReason = true; field('reason').value = reason; field('reason').dispatchEvent(new Event('change', { bubbles: true })); autoReason = false; }
        });
        const source = editRow ? (editRow.items || []).find(i => Number(i.lineIndex) === Number(row.dataset.asLine)) : complaint ? (complaint.items || []).find(i => Number(i.lineIndex) === Number(row.dataset.asLine)) : draft ? (draft.items || []).find(i => Number(i.lineIndex) === Number(row.dataset.asLine)) : null;
        if (source) {
          const known = source.issueType && (window.ComplaintFlow?.issueTypes?.()[source.issueType] || source.issueLabel);
          if (locked && known && ![...type.options].some(o => o.value === source.issueType)) type.add(new Option(known, source.issueType));
          if (source.issueType && [...type.options].some(o => o.value === source.issueType)) type.value = source.issueType;
          text.value = source.issueDescription || ''; text.placeholder = itemIssueHint(type.value);
          (source.photos || []).filter(u => OUR_PHOTO.test(u)).forEach(addPhoto);
        }
        // From a complaint the issue is the complaint's own, recorded there.
        if (locked) { row.querySelector('[data-as-issue]').classList.add('is-locked'); type.disabled = true; text.readOnly = true; row.querySelector('.as-issue-photos').hidden = true; if (!source?.issueType) row.querySelector('[data-as-issue]').style.display = 'none'; }
      }
      // ── Choosing a returned product (owner, Dec 6, 2026): tap → check + quantity → its issue slides open → (exchange) the
      //    replacement search opens by itself. Height animations only, never under reduced motion.
      const slide = (node, open, done) => {
        if (!node || reduceMotion() || !node.animate || !node.isConnected || node.offsetParent === null) { done?.(); return; }
        const h = node.scrollHeight; node.style.overflow = 'hidden';
        const anim = node.animate(open ? [{ height: '0px', opacity: 0 }, { height: h + 'px', opacity: 1 }] : [{ height: h + 'px', opacity: 1 }, { height: '0px', opacity: 0 }], { duration: open ? 260 : 200, easing: open ? 'cubic-bezier(.2,.7,.2,1)' : 'ease-in' });
        anim.onfinish = anim.oncancel = () => { node.style.overflow = ''; done?.(); };
      };
      const focusSoft = node => { if (!node) return; const target = node.matches('select') && node.nextElementSibling?.matches?.('.pm-sel-btn') ? node.nextElementSibling : node; target.focus({ preventScroll: true }); };
      const lineQty = row => row.querySelector('[data-as-qty]');
      const lineFixed = row => { const q = lineQty(row); return !q || q.disabled || q.readOnly; };
      function selectLine(row, on) {
        const qty = lineQty(row), box = row.querySelector('[data-as-line-pick]'), issue = row.querySelector('[data-as-issue]');
        if (lineFixed(row)) { if (box) box.checked = Number(qty?.value) > 0; return; }
        if (on) {
          if (!(Number(qty.value) > 0)) qty.value = '1';
          box.checked = true; row.classList.add('is-selected');
          row.querySelector('[data-as-qty-minus]').disabled = Number(qty.value) <= 1; row.querySelector('[data-as-qty-plus]').disabled = Number(qty.value) >= Number(qty.max);
          qty.dispatchEvent(new Event('input', { bubbles: true }));
          slide(issue, true, () => { const type = row.querySelector('[data-as-issue-type]'); if (type && !type.value) focusSoft(type); (issue || row).scrollIntoView({ block: 'nearest', behavior: reduceMotion() ? 'auto' : 'smooth' }); });
        } else {
          box.checked = false;
          slide(issue, false, () => { qty.value = '0'; row.classList.remove('is-selected'); qty.dispatchEvent(new Event('input', { bubbles: true })); });
        }
      }
      for (const row of form.querySelectorAll('[data-as-line]')) {
        const qty = lineQty(row), box = row.querySelector('[data-as-line-pick]');
        if (!qty || !box) continue;
        if (lineFixed(row)) { box.disabled = true; row.classList.add('is-fixed'); }
        box.addEventListener('change', () => selectLine(row, box.checked));
        row.querySelector('.as-line-head').addEventListener('click', event => {
          if (box.disabled || event.target.closest('.as-return-quantity,.as-line-pick,a,button,input,select,textarea')) return;
          selectLine(row, !box.checked);
        });
        const step = d => { const max = Number(qty.max) || 1, n = Math.min(max, Math.max(1, (Number(qty.value) || 0) + d)); qty.value = String(n);
          row.querySelector('[data-as-qty-minus]').disabled = n <= 1; row.querySelector('[data-as-qty-plus]').disabled = n >= max;
          qty.dispatchEvent(new Event('input', { bubbles: true })); };
        row.querySelector('[data-as-qty-minus]').onclick = () => step(-1);
        row.querySelector('[data-as-qty-plus]').onclick = () => step(1);
        // Issue chosen → the description is next.
        const type = row.querySelector('[data-as-issue-type]'), text = row.querySelector('[data-as-issue-text]');
        if (type && text && !locked) {
          type.addEventListener('change', () => { if (type.value && !text.value.trim()) setTimeout(() => text.focus({ preventScroll: false }), 0); else maybeOpenPicker(); });
          text.addEventListener('change', () => maybeOpenPicker());
        }
      }
      // Exchange: once every chosen product says what is wrong, the replacement search opens (once per form).
      let pickerAuto = false;
      function maybeOpenPicker() {
        if (pickerAuto || field('kind').value !== 'exchange' || selected.size || !el('[data-as-picker]')?.hidden) return;
        const rows = [...form.querySelectorAll('[data-as-line].is-selected')];
        if (!rows.length || rows.some(r => { const t = r.querySelector('[data-as-issue-type]'), x = r.querySelector('[data-as-issue-text]'); return t && !t.disabled && (!t.value || !x.value.trim()); })) return;
        pickerAuto = true;
        const a = document.activeElement, typing = a && a !== document.body && form.contains(a) && a.matches('input:not([type=checkbox]):not([type=radio]),textarea,select');
        openPicker(!typing);
      }
      const manualFees = new Map();
      if (editRow) manualFees.set(kind, String(editRow.workflow?.quote?.customerFee ?? 0));
      else if (draft && draft.manualFee != null && draft.manualFee !== '') manualFees.set(kind, String(draft.manualFee));
      function syncFee() {
        const charge = data.policy.customerFeesEnabled && field('reason').value === 'customer-choice';
        const defaultFee = field('fulfillmentChannel').value === 'direct' ? 0 : Number(data.policy[field('kind').value === 'exchange' ? 'exchangeFee' : 'returnFee'] || 0);
        field('customerFee').disabled = !charge;
        field('customerFee').value = charge ? (manualFees.get(field('kind').value) ?? defaultFee) : '0';
        field('feeBasis').disabled = !charge;
        field('feeBasis').required = charge && Number(field('customerFee').value) > 0;
        syncFeeBasisBox();
        el('[data-as-reset-fee]').textContent = tr('استعادة الافتراضي','Reset to default') + ' · ' + amount(defaultFee);
        el('[data-as-reset-fee]').hidden = !charge;
        el('[data-as-reset-fee]').disabled = !charge || Number(field('customerFee').value) === defaultFee;
        el('[data-as-fee-req]').hidden = !field('feeBasis').required;
        el('[data-as-fee-help]').textContent = !data.policy.customerFeesEnabled
          ? tr('فعّل رسوم العميل من سياسة الاسترجاع والاستبدال لتعديلها.', 'Enable customer fees in the returns and exchange policy to edit the cost.')
          : !charge ? tr('لا رسوم على العميل عند عيب الصناعة أو خطأ الشركة.', 'Defects and company errors have no customer cost.')
          : tr('تُعدَّل الرسوم لهذا الطلب وحده، حتى عند التسليم في المخزن. تُخصم من المبلغ المردود للعميل، أو تُضاف إلى الفرق المطلوب منه في الاستبدال.', 'Edit the cost for this request, including direct handover. It reduces the customer refund or increases any exchange amount to collect.');
      }
      syncFee();
      form.addEventListener('invalid',event=>{const details=event.target.closest('details');if(details)details.open=true;},true);
      el('[data-as-reset-fee]').onclick = () => { manualFees.delete(field('kind').value); syncFee(); void calculate(); };
      const selected = new Map();
      let pickerFilter = 'all';
      // The saved replacements; the catalogue row (with its stock) replaces each one when it arrives.
      for (const x of (!editRow && draft?.exchangeItems) || []) if (x?.productId) selected.set(String(x.productId), { product: { _id: String(x.productId), name: x.name, code: x.code, imageUrl: x.imageUrl, sellPrice: x.price }, qty: Math.max(1, Number(x.qty) || 1) });
      if (editRow) for (const x of editRow.exchangeItems || []) selected.set(String(x.productId), { product: { _id: String(x.productId), name: x.name, code: x.code, imageUrl: x.imageUrl, sellPrice: x.price }, qty: Number(x.qty) || 1 });
      const normalize = value => typeof normalizeUiSearch === 'function' ? normalizeUiSearch(String(value||'')) : String(value||'').toLocaleLowerCase().trim();
      function renderSelected(fresh) {
        const host=el('[data-as-replacement-list]');
        host.innerHTML=selected.size?[...selected.values()].map(({product:p,qty})=>{const max=Number(p.available??9999);return `<div class="as-replacement-row tx-picker-item already-added" data-as-replacement="${esc(p._id)}"><div class="tx-picker-thumb">${pickThumb(p)}</div><div class="tx-picker-info"><div class="tx-picker-name">${esc(p.name||p.code||'')}</div>${p.code?`<div class="tx-picker-code">${esc(p.code)}</div>`:''}${pickStock(p)}</div><div class="tx-picker-price">${amount(p.sellPrice)}</div><div class="tx-picker-stepper as-stepper"><button type="button" data-as-minus aria-label="${tr('تقليل الكمية','Decrease quantity')}" ${qty<=1?'disabled':''}>−</button><input class="tx-pq-input as-qty" type="number" inputmode="numeric" min="1" max="${max}" step="1" value="${qty}" data-as-replacement-qty aria-label="${tr('كمية البديل','Replacement quantity')}"><button type="button" data-as-plus aria-label="${tr('زيادة الكمية','Increase quantity')}" ${qty>=max?'disabled':''}>+</button></div><button type="button" class="as-rep-remove" data-as-remove aria-label="${tr('حذف البديل','Remove replacement')}" title="${tr('حذف','Remove')}"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg></button></div>`;}).join('')
          :`<button type="button" class="tx-empty-state as-rep-empty" data-as-add-empty data-as-add aria-expanded="false" aria-controls="as-replacement-picker"><span class="tx-empty-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg></span><span class="as-rep-empty-title">${tr('إضافة صنف','Add item')}</span><span class="as-rep-empty-sub">${tr('اضغط لاختيار البديل من قائمة المنتجات','Click to choose the replacement from the product list')}</span></button>`;
        host.querySelector('[data-as-add-empty]')?.addEventListener('click',()=>openPicker(true));
        // One «إضافة صنف» on screen (owner, Dec 6, 2026): the header button only once a replacement is chosen.
        const head=el('[data-as-add-head]');if(head){head.hidden=!selected.size;head.toggleAttribute('data-as-add',!!selected.size);}
        host.querySelectorAll('[data-as-replacement]').forEach(row=>{
          const entry=selected.get(row.dataset.asReplacement),input=row.querySelector('input');
          const change=qty=>{const max=Number(entry.product.available??9999);entry.qty=Math.max(1,Math.min(max,qty||1));input.value=entry.qty;row.querySelector('[data-as-minus]').disabled=entry.qty<=1;row.querySelector('[data-as-plus]').disabled=entry.qty>=max;void calculate();};
          input.onchange=()=>change(Number(input.value));
          row.querySelector('[data-as-minus]').onclick=()=>change(entry.qty-1);
          row.querySelector('[data-as-plus]').onclick=()=>change(entry.qty+1);
          row.querySelector('[data-as-remove]').onclick=()=>{const done=()=>{selected.delete(row.dataset.asReplacement);renderSelected();renderPicker();void calculate();};slide(row,false,done);};
          if(fresh&&row.dataset.asReplacement===String(fresh)&&!reduceMotion())row.classList.add('is-fresh');
        });
      }
      // Older replies (and test doubles) carried the whole catalogue in the invoice reply.
      const catalogRows=()=>catalog||(Array.isArray(data.products)&&data.products.some(p=>p.available!=null)?data.products:null);
      function renderPicker(){
        if(el('[data-as-picker]')?.hidden!==false)return;
        const results=el('[data-as-picker-results]'),rows=catalogRows();
        if(!rows){
          if(catalogError&&!catalogTask){results.innerHTML=`<p class="as-error">${esc(catalogError)}</p><button type="button" class="btn btn-outline" data-as-catalog-retry>${tr('إعادة المحاولة','Retry')}</button>`;results.querySelector('[data-as-catalog-retry]').onclick=()=>{loadCatalog();renderPicker();};}
          else{results.innerHTML=`<p class="as-muted" role="status">${tr('جارٍ تحميل المنتجات…','Loading products…')}</p>`;loadCatalog();}
          return;
        }
        const query=normalize(el('[data-as-search]').value).split(/\s+/).filter(Boolean);
        const matches=rows.filter(p=>p.isActive!==false&&query.every(t=>normalize(p.name+' '+p.code).includes(t))).filter(p=>{const st=pickStatus(p);return pickerFilter==='all'||(pickerFilter==='avail'?st!=='out':pickerFilter==='low'?st==='low':st==='out');}).slice(0,80);
        el('[data-as-picker-results]').innerHTML=matches.map(p=>{const added=selected.has(p._id),out=pickStatus(p)==='out',name=esc(p.name||p.code||'');return `<div class="tx-picker-item${out?' out-of-stock':''}${added?' already-added':''}"><div class="tx-picker-thumb">${pickThumb(p)}</div><div class="tx-picker-info"><div class="tx-picker-name">${name}</div>${p.code?`<div class="tx-picker-code">${esc(p.code)}</div>`:''}${pickStock(p)}</div><div class="tx-picker-price">${amount(p.sellPrice)}</div>${added?`<button type="button" class="tx-picker-add is-added" data-as-pick="${esc(p._id)}" disabled title="${tr('تمت الإضافة','Added')}" aria-label="${tr('تمت الإضافة','Added')}: ${name}"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg></button>`:`<button type="button" class="tx-picker-add${out?' out':''}" data-as-pick="${esc(p._id)}" ${out?'disabled':''} title="${out?tr('غير متاح','Out of stock'):tr('إضافة','Add')}" aria-label="${out?tr('غير متاح','Out of stock'):tr('إضافة','Add')}: ${name}"><svg viewBox="0 0 14 14" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><line x1="7" y1="2" x2="7" y2="12"/><line x1="2" y1="7" x2="12" y2="7"/></svg></button>`}</div>`;}).join('') || '<p class="as-muted as-pk-none">'+tr('لا توجد منتجات مطابقة. جرّب الاسم أو الكود أو غيّر التصفية.','No matching products. Try a name or code, or change the filter.')+'</p>';
        revealPicker();
        el('[data-as-picker-results]').querySelectorAll('[data-as-pick]').forEach(button=>button.onclick=()=>{
          const product=catalogRows().find(p=>p._id===button.dataset.asPick);
          selected.set(product._id,{product,qty:1});renderSelected(product._id);renderPicker();void calculate();
          // Picked: the search folds away, the chosen replacement slides in below; «إضافة صنف» adds another.
          el('[data-as-search]').value='';closePicker(true);
        });
      }
      let pickerReveal=false;
      // The list fades in at its full height, so one scroll clears it of the sticky submit bar; products arriving later scroll it once more.
      function revealPicker(mode){if(!pickerReveal)return;const picker=el('[data-as-picker]');if(!picker||picker.hidden)return;const ready=!!picker.querySelector('[data-as-pick],.as-pk-none,.as-error');picker.scrollIntoView({block:'nearest',behavior:mode==='smooth'&&!reduceMotion()?'smooth':'auto'});if(ready)pickerReveal=false;}
      function openPicker(focus=true){
        const picker=el('[data-as-picker]'),wasHidden=picker.hidden;
        picker.hidden=false;el('[data-as-replacements]').classList.add('is-picking');el('[data-as-add]').setAttribute('aria-expanded','true');renderPicker();
        // The list grows twice (the slide, then the products arriving): scroll it clear of the sticky submit bar when it has its height.
        if(wasHidden){pickerReveal=true;if(!reduceMotion()&&picker.animate)picker.animate([{opacity:0,transform:'translateY(-6px)'},{opacity:1,transform:'none'}],{duration:180,easing:'cubic-bezier(.2,.7,.2,1)'});revealPicker('smooth');}
        if(focus)el('[data-as-search]').focus({preventScroll:!wasHidden?false:true});
      }
      function closePicker(soft){
        const picker=el('[data-as-picker]');if(picker.hidden)return;
        el('[data-as-add]').setAttribute('aria-expanded','false');el('[data-as-replacements]').classList.remove('is-picking');
        if(soft)slide(picker,false,()=>{picker.hidden=true;});else picker.hidden=true;
      }
      // «إضافة صنف» opens the search (or moves to it when it is already open); Escape closes it.
      el('[data-as-add-head]').onclick=()=>openPicker(true);
      el('[data-as-search]').onkeydown=event=>{if(event.key==='Escape'&&!el('[data-as-picker]').hidden){event.preventDefault();event.stopPropagation();closePicker(false);el('[data-as-add]').focus();}};
      el('[data-as-search]').oninput=renderPicker;
      el('[data-as-picker-close]').onclick=()=>{closePicker(true);el('[data-as-add]').focus();};
      form.querySelectorAll('[data-as-pf]').forEach(button=>button.onclick=()=>{pickerFilter=button.dataset.asPf;form.querySelectorAll('[data-as-pf]').forEach(b=>{b.classList.toggle('active',b===button);b.setAttribute('aria-pressed',String(b===button));});renderPicker();});
      renderSelected();
      onCatalog=()=>{if(!form.isConnected)return;let swapped=false;for(const [id,entry] of selected){const row=(catalog||[]).find(p=>String(p._id)===id);if(row&&entry.product!==row){entry.product=row;swapped=true;}}if(swapped)renderSelected();renderPicker();};
      // ── Discount and deposit sent WITH the exchange request (owner, Dec 6, 2026) ─────────────────────────────
      //    Discount: the sales rules — codes + an extra amount or %, the manager code above the limit (staff). Deposit:
      //    the same upload / «بدون صورة تحويل» dialogs, handed back here; the manager approves it with the request.
      const disc = { codes: new Set(), type: 'fixed', value: '', otpId: '', otpFor: 0 };
      let advance = null, lastQuote = null, lastReview = false, afterQuote = () => {};
      { const d = editRow?.workflow?.discount; if (d) { (d.codes || []).forEach(c => disc.codes.add(String(c.id))); disc.type = d.manualType === 'percent' ? 'percent' : 'fixed'; disc.value = Number(d.manualValue) > 0 ? String(d.manualValue) : ''; disc.otpId = d.otpId || ''; disc.otpFor = Number(d.amount) || 0; } }
      { const a = editRow?.workflow?.advanceRequest; if (a && a.status === 'held') advance = { ...a, keep: true }; }
      // From a draft: the discount without its manager code (a code is spent once — asked again on submit); a receipt
      // only while it can still be used (24 h after its upload); a no-image deposit that needed a code is dropped.
      const draftNotes = [];
      if (draft?.discount) { (draft.discount.codeIds || []).forEach(id => disc.codes.add(String(id))); disc.type = draft.discount.manualType === 'percent' ? 'percent' : 'fixed'; disc.value = Number(draft.discount.manualValue) > 0 ? String(draft.discount.manualValue) : ''; }
      if (draft?.advance) {
        const a = draft.advance, fresh = Date.now() - Number(a.savedAt || 0) < 23 * 3600000;
        if (a.kind === 'image' && a.receiptId && fresh) advance = { kind: 'image', receiptId: a.receiptId, amount: Number(a.amount) || 0, method: a.method, needsReview: !!a.needsReview, savedAt: a.savedAt };
        else if (a.kind === 'noimage' && !a.hadOtp) advance = { kind: 'noimage', amount: Number(a.amount) || 0, method: a.method, reason: a.reason || '', savedAt: a.savedAt };
        else draftNotes.push(a.kind === 'image' ? tr('انتهت صلاحية إيصال العربون المحفوظ في المسودة؛ أرفقه من جديد.', 'The deposit receipt saved in the draft has expired; attach it again.') : tr('العربون بدون صورة يحتاج كود المدير من جديد؛ أضفه مرة أخرى.', 'The no-image deposit needs the manager code again; add it once more.'));
      }
      const appSettings = () => (typeof settings !== 'undefined' && settings) ? settings : {};
      const activeCodes = () => { const now = new Date(); return (appSettings().discountCodes || []).filter(c => c.active
        && !(typeof _codeNotStarted === 'function' ? _codeNotStarted(c.startDate, now) : (c.startDate && new Date(c.startDate) > now))
        && !(typeof _codeExpired === 'function' ? _codeExpired(c.endDate, now) : (c.endDate && new Date(c.endDate) < now))); };
      const discOtpNeeded = amountNow => !admin() && appSettings().otpEnabled !== false && amountNow > Number(appSettings().highValueDiscountLimit ?? 200)
        && !(disc.otpId && Math.abs(disc.otpFor - amountNow) < 0.5);
      const canNoImage = () => admin() || allowed('shopify-deposit-no-image') || allowed('shopify-deposit-no-image-otp');
      // An overlay of the app (#modal-overlay, the code window) sits under a <dialog>'s top layer: from the window the
      // dialog steps aside while it is open and comes back when it closes. On the page there is nothing to do.
      function aboveDialog(selector, open) {
        if (onPage() || !dialog?.open) return open();
        const layer = document.querySelector(selector); let seen = false, done = false;
        const back = () => { if (done) return; done = true; mo?.disconnect(); if (!dialog.open && form.isConnected) dialog.showModal(); };
        const mo = layer ? new MutationObserver(() => { if (layer.classList.contains('active')) seen = true; else if (seen) back(); }) : null;
        mo?.observe(layer, { attributes: true, attributeFilter: ['class'] });
        dialog.close();
        Promise.resolve(open()).then(r => { setTimeout(() => { if (!seen || r === false) back(); }, 350); }, () => back());
      }
      function paintDisc() {
        const box = el('[data-as-disc]'); if (!box) return;
        const isExchange = field('kind').value === 'exchange';
        box.hidden = !isExchange;
        if (box.hidden) return;
        const off = Number(lastQuote?.discount) || 0;
        el('[data-as-disc-value]').textContent = off > 0 ? '− ' + amount(off) : tr('لا يوجد', 'None');
        box.classList.toggle('has-value', off > 0);
        const entry = el('[data-as-disc-entry]');
        if (document.activeElement !== entry) entry.value = disc.value ? disc.value + (disc.type === 'percent' ? '%' : '') : '';
        el('[data-as-disc-unit]').textContent = disc.type === 'percent' ? '%' : tr('ج', 'EGP');
        const codes = activeCodes(), host = el('[data-as-disc-codes]');
        const chips = codes.map(c => `<button type="button" class="as-disc-code" data-as-disc-code="${esc(String(c.id))}" aria-pressed="${disc.codes.has(String(c.id))}"><b dir="ltr">${esc(c.code)}</b><span>${c.type === 'percent' ? esc(String(c.value)) + '%' : amount(c.value)}</span></button>`).join('');
        const html = chips || `<small class="as-muted">${tr('لا توجد أكواد خصم فعالة الآن.', 'No active discount codes right now.')}</small>`;
        if (host._asHtml !== html) { host._asHtml = html; host.innerHTML = html; host.querySelectorAll('[data-as-disc-code]').forEach(b => b.onclick = () => { const id = b.dataset.asDiscCode; if (disc.codes.has(id)) disc.codes.delete(id); else disc.codes.add(id); disc.otpId = ''; b.setAttribute('aria-pressed', String(disc.codes.has(id))); host._asHtml = ''; void calculate(); }); }
        const note = el('[data-as-disc-otp]'), limit = Number(appSettings().highValueDiscountLimit ?? 200);
        const needs = off > 0 && !admin() && appSettings().otpEnabled !== false && off > limit;
        note.hidden = !needs;
        note.classList.toggle('is-ok', needs && !discOtpNeeded(off));
        note.textContent = !needs ? '' : !discOtpNeeded(off) ? tr('وافق المدير على هذا الخصم بكوده.', 'The manager approved this discount with a code.')
          : tr(`الخصم أعلى من حد الموافقة (${amount(limit)})؛ سيُطلب كود المدير عند التسجيل.`, `The discount is above the approval limit (${amount(limit)}); the manager code is asked when you submit.`);
      }
      {
        const entry = el('[data-as-disc-entry]');
        entry.oninput = () => {
          const raw = String(entry.value || '').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/٫/g, '.').replace(/,/g, '').trim();
          const pct = /[%٪]/.test(raw), num = raw.replace(/[%٪\s]/g, ''), ok = num === '' || (/^\d*\.?\d*$/.test(num) && !isNaN(Number(num)) && (!pct || Number(num) <= 100));
          const err = el('[data-as-disc-err]'); err.hidden = ok; err.textContent = ok ? '' : tr('اكتب رقمًا، أو نسبة لا تتجاوز 100%.', 'Type a number, or a percent up to 100%.');
          if (!ok) return;
          const type = pct ? 'percent' : 'fixed';
          if (type !== disc.type || num !== disc.value) { disc.type = type; disc.value = num; disc.otpId = ''; }
          el('[data-as-disc-unit]').textContent = pct ? '%' : tr('ج', 'EGP');
        };
      }
      function paintAdv() {
        const box = el('[data-as-adv-box]'); if (!box) return;
        const due = Number(lastQuote?.collectDue) || 0, isExchange = field('kind').value === 'exchange';
        box.hidden = !isExchange || (!advance && !(due > 0));
        if (box.hidden) { box._asHtml = ''; return; }
        const head = `<div class="as-adv-head"><strong>${tr('عربون على الفرق', 'Deposit on the difference')}</strong><small>${tr('اختياري — يُعتمد مع الطلب', 'Optional — approved with the request')}</small></div>`;
        let html;
        if (!advance) {
          html = head + `<p class="as-muted as-adv-hint">${tr(`أرفق ما دفعه العميل من فرق الاستبدال (${amount(due)})؛ يراجعه المدير مع الطلب ويُخصم من المبلغ المطلوب.`, `Attach what the customer paid of the difference (${amount(due)}); the manager reviews it with the request and it lowers the amount due.`)}</p>`
            + `<div class="as-adv-actions"><button type="button" class="btn btn-outline btn-sm" data-as-adv-start="image">${formIcon('plus')}${tr('رفع صورة التحويل', 'Upload transfer image')}</button>${canNoImage() ? `<button type="button" class="as-link" data-as-adv-start="noimage">${tr('بدون صورة تحويل', 'Without a transfer image')}</button>` : ''}</div>`;
        } else {
          const over = due > 0 && Number(advance.amount) > due + 0.01;
          html = head + `<div class="as-adv-item${over ? ' is-over' : ''}"><span class="as-adv-ico" aria-hidden="true">${formIcon(advance.kind === 'noimage' ? 'note' : 'wallet')}</span><span class="as-adv-text"><b>${amount(advance.amount)}</b><small>${esc(typeof _payMethodLabel === 'function' ? _payMethodLabel(advance.method) : advance.method || '')} · ${advance.kind === 'noimage' ? tr('بدون صورة تحويل', 'No transfer image') : tr('إيصال تحويل', 'Transfer receipt')}${advance.needsReview ? ' · ' + tr('سيراجعه المدير', 'For manager review') : ''}</small></span><button type="button" class="as-adv-x" data-as-adv-remove aria-label="${tr('إزالة العربون', 'Remove the deposit')}" title="${tr('إزالة العربون', 'Remove the deposit')}">×</button></div>`
            + (over ? `<p class="as-fee-warn">${tr(`العربون أكبر من فرق الاستبدال الحالي (${amount(due)}) — أزله وأرفق المبلغ الصحيح.`, `The deposit is more than the current difference (${amount(due)}) — remove it and attach the right amount.`)}</p>` : '');
        }
        if (box._asHtml === html) return;
        const wasEmpty = !box._asHtml; box._asHtml = html; box.innerHTML = html;
        if (!wasEmpty && !reduceMotion() && box.animate) box.animate([{ opacity: .4 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
        box.querySelectorAll('[data-as-adv-start]').forEach(b => b.onclick = () => startAdvance(b.dataset.asAdvStart));
        const rm = box.querySelector('[data-as-adv-remove]');
        if (rm) rm.onclick = () => { const was = advance; advance = null; if (was && !was.keep && was.kind === 'image' && was.receiptId) void api('/transactions/deposit-receipts/' + encodeURIComponent(was.receiptId), { method: 'DELETE', background: true }).catch(() => {}); renderQuote(); };
      }
      function startAdvance(mode) {
        const due = Number(lastQuote?.collectDue) || 0;
        if (!(due > 0)) return;
        if (typeof window.souliaCaseDeposit !== 'function') { message(tr('العربون غير متاح الآن.', 'Deposits are not available right now.')); return; }
        aboveDialog('#modal-overlay', () => window.souliaCaseDeposit({ originalId: invoiceId, ref: tx.ref, client: tx.client, cap: due, mode,
          done: result => { advance = { ...result, submittedBy: currentUser?.name || currentUser?.username || '' }; renderQuote(); el('[data-as-adv-box]')?.scrollIntoView({ block: 'nearest', behavior: reduceMotion() ? 'auto' : 'smooth' }); },
          closed: () => {} }));
      }
      function renderQuote() {
        const target = el('[data-as-quote]'); if (!target) return;
        const kindNow = field('kind').value;
        if (lastQuote) morphInto(target, foldNotes(summary(lastQuote, kindNow, kindNow === 'exchange' ? { deposit: activeInvoice?.deposit, remaining: activeInvoice?.remaining } : null,
          { form: true, advance: kindNow === 'exchange' ? advance : null, codes: (lastQuote.discount > 0 ? activeCodes().filter(c => disc.codes.has(String(c.id))).map(c => c.code) : []), ref: tx.ref,
            items: [...form.querySelectorAll('[data-as-line]')].map(r => ({ name: r.querySelector('.as-product-info strong')?.textContent?.trim() || '', qty: Number(r.querySelector('[data-as-qty]')?.value) || 0 })).filter(i => i.qty > 0) })
          + (lastReview ? `<p class="as-muted as-st-foot">${tr('الطلب خارج مهلة السياسة أو بلا تاريخ تسليم؛ يُسجَّل سبب القبول عند الاعتماد.','Outside the return window or no delivery date: the reason for accepting it is recorded at approval.')}</p>` : '')));
        paintDisc(); paintAdv(); afterQuote();
      }
      function payload() {
        return { ...(complaint ? { complaintId:complaint.complaintId, expectedComplaintRevision:complaint.expectedComplaintRevision } : {}), fulfillmentChannel:field('fulfillmentChannel').value, originalTransactionId:invoiceId, kind:field('kind').value, reason:field('reason').value,
          items:[...form.querySelectorAll('[data-as-line]')].filter(row => Number(row.querySelector('[data-as-qty]').value) > 0).map(row => ({ lineIndex:Number(row.dataset.asLine), qty:Number(row.querySelector('[data-as-qty]').value), unitIds:[...row.querySelectorAll('[data-as-unit]:checked')].map(input=>input.value),
            // The server reads a complaint's issues from the complaint itself.
            issueType:locked?'':row.querySelector('[data-as-issue-type]')?.value||'', issueDescription:locked?'':(row.querySelector('[data-as-issue-text]')?.value||'').trim(), photos:[...row.querySelectorAll('[data-as-issue-photos] input[type=url]')].map(input=>input.value).filter(url=>OUR_PHOTO.test(url)) })),
          exchangeItems:field('kind').value==='exchange'?[...selected.values()].map(({product,qty})=>({productId:product._id,qty})):[],
          customerFee:Number(field('customerFee').value), feeBasis:field('feeBasis').value.trim(), upgradeAccepted:field('kind').value==='exchange'&&field('upgradeAccepted').checked, note:field('note').value.trim(),
          ...(field('kind').value==='exchange'&&(disc.codes.size||Number(disc.value)>0) ? { discount:{ codeIds:[...disc.codes], manualType:disc.type, manualValue:Number(disc.value)||0, ...(disc.otpId?{otpId:disc.otpId}:{}) } } : {}),
          ...(field('kind').value==='exchange'&&advance ? { advance: advance.keep ? { keep:true } : advance.kind==='image' ? { kind:'image', receiptId:advance.receiptId } : { kind:'noimage', amount:advance.amount, method:advance.method, reason:advance.reason||'', ...(advance.otpId?{otpId:advance.otpId}:{}) } } : {}),
          // Editing: the price check must not count this very request as «another open request» on its pieces.
          ...(editRow ? { editCaseId:String(editRow._id) } : {}) };
      }
      let quoteController, quoteKey = '';
      async function calculate() {
        if(!form.isConnected||!dialog.open||busy)return;
        const isExchange=field('kind').value==='exchange';
        if(isExchange)loadCatalog();
        { const rep=el('[data-as-replacements]'),opening=rep.hidden&&isExchange; rep.hidden = !isExchange; if(opening){ slide(rep,true); maybeOpenPicker(); } }
        field('upgradeAccepted').disabled=!isExchange;
        morphInto(el('#as-title'),formIcon(isExchange?'exchange':'return')+(editRow?tr(isExchange?'تعديل طلب الاستبدال':'تعديل طلب الاسترجاع',isExchange?'Edit exchange request':'Edit return request'):tr(isExchange?'طلب استبدال منتج':'طلب استرجاع منتج',isExchange?'Product exchange request':'Product return request')));
        el('[data-as-path-description]').textContent=isExchange?tr('اختر القطع المرتجعة والبديل، ثم راجع فرق السعر قبل تسجيل الطلب.','Choose returned and replacement items, then review the difference before submitting.'):tr('اختر القطع المرتجعة وراجع المبلغ المستحق للعميل. يُرد المبلغ بعد استلام القطع وفحصها.','Choose returned items and review the refund. Payment follows receipt and inspection.');
        // A fee already questioned keeps «الرسوم صحيحة» on the button until the fee itself changes.
        { const label=el('[data-as-submit-label]'); if(label.dataset.feeAsk!==String(field('customerFee').value)){ delete label.dataset.feeAsk; label.textContent=editRow?tr('حفظ التعديلات','Save changes'):isExchange?tr('تسجيل الاستبدال','Submit exchange'):tr('تسجيل الاسترجاع','Submit return'); } }
        el('[data-as-fee-value]').textContent=amount(field('customerFee').value);
        {const usual=field('customerFee').disabled?null:feeAboveUsual(field('customerFee').value,data.policy,field('kind').value),warn=el('[data-as-fee-warn]');warn.hidden=usual===null;warn.textContent=usual===null?'':feeWarnText(field('customerFee').value,usual);el('.as-fee-details').classList.toggle('is-warn',usual!==null);}
        form.querySelectorAll('[data-as-line]').forEach(row=>{const q=row.querySelector('[data-as-qty]'),n=Number(q.value)||0,box=row.querySelector('[data-as-line-pick]');row.classList.toggle('is-selected',n>0);if(box)box.checked=n>0;const minus=row.querySelector('[data-as-qty-minus]'),plus=row.querySelector('[data-as-qty-plus]');if(minus)minus.disabled=q.readOnly||n<=1;if(plus)plus.disabled=q.readOnly||n>=Number(q.max);});
        field('feeBasis').required = !field('customerFee').disabled && Number(field('customerFee').value) > 0;
        el('[data-as-fee-req]').hidden = !field('feeBasis').required;
        syncFeeBasisBox();
        { const reset=el('[data-as-reset-fee]'); if(reset&&!reset.hidden){ const def=field('fulfillmentChannel').value==='direct'?0:Number(data.policy[field('kind').value==='exchange'?'exchangeFee':'returnFee']||0); reset.disabled=Number(field('customerFee').value)===def; } }
        const body=payload(); morphInto(el('[data-as-exchange-summary]'),body.items.length&&body.exchangeItems.length?exchangeSummary(body.items,body.exchangeItems):'');
        // Notes/search and repeated input/change events do not change the quote.
        const signature=JSON.stringify({...body,note:undefined,advance:undefined,discount:body.discount?{...body.discount,otpId:undefined}:undefined,feeBasis:!!body.feeBasis,items:body.items.map(({issueType,issueDescription,photos,...item})=>item)});
        paintDisc(); paintAdv();
        if(signature===quoteKey)return;
        quoteKey=signature;
        quoteController?.abort();quoteController=new AbortController();
        const request = ++quoteSerial, target = el('[data-as-quote]');
        target.removeAttribute('aria-busy');
        target.classList.remove('is-calculating');
        if(!body.items.length || body.kind==='exchange'&&!body.exchangeItems.length){lastQuote=null;morphInto(target,summary(null,body.kind));paintDisc();paintAdv();return;}
        target.setAttribute('aria-busy','true');
        // The current figures stay on screen while the new quote is read (no «جارٍ الحساب» swap — it made the panel jump).
        // No figures yet (first quote, or the «choose items» line): a skeleton of the lines, so the panel visibly loads.
        if(!target.querySelector('.as-st-line'))morphInto(target,`<div class="as-st-skel" role="status" aria-label="${tr('جارٍ حساب المبلغ…','Calculating amount…')}"><i></i><i></i><i></i><i class="is-total"></i></div>`);
        else target.classList.add('is-calculating');
        try {
          const result = await api('/after-sales/quote', { method:'POST', body:JSON.stringify(body), background:true, signal:quoteController.signal });
          if (request !== quoteSerial || !target.isConnected) return;
          lastQuote = result.quote; lastReview = !!result.requiresReview; renderQuote();
        } catch(error) { if(request === quoteSerial && target.isConnected&&error.name!=='AbortError'){quoteKey='';morphInto(target, `<p class="as-muted">${esc(error.message)}</p>`);} }
        finally { if(request===quoteSerial&&target.isConnected){target.removeAttribute('aria-busy');target.classList.remove('is-calculating');} }
      }
      let timer; form.oninput = event => { if(event.target.name==='note'||event.target.name==='feeBasisOther'||event.target.matches('[data-as-search],[data-as-issue-text]'))return; if(event.target.name==='customerFee') manualFees.set(field('kind').value,field('customerFee').value); clearTimeout(timer); timer=setTimeout(calculate,180); };
      form.onchange = event => { if(event.target.name==='note'||event.target.name==='feeBasisChoice'||event.target.name==='feeBasisOther'||event.target.matches('[data-as-search]'))return; clearTimeout(timer); if(event.target.name==='customerFee') manualFees.set(field('kind').value,field('customerFee').value); if(['kind','reason','fulfillmentChannel'].includes(event.target.name)) syncFee(); void calculate(); };
      let feeConfirmed='';
      form.onsubmit = async event => { event.preventDefault(); if(busy)return; if(blocked){el('.as-prior-banner')?.scrollIntoView({block:'nearest'});return;}
        readFeeBasis();
        if(field('feeBasis').required&&!field('feeBasis').value){
          const choice=field('feeBasisChoice').value, err=el('[data-as-fee-basis-err]');
          el('.as-fee-details').open=true;
          err.textContent=choice===FEE_BASIS_OTHER?tr('اكتب سبب انطباق الرسوم.','Write why the fee applies.'):tr('اختر سبب انطباق الرسوم قبل التسجيل.','Choose why the fee applies before submitting.');
          err.hidden=false; el('[data-as-fee-basis]').scrollIntoView({block:'center'});
          (choice===FEE_BASIS_OTHER?field('feeBasisOther'):(field('feeBasisChoice').closest('.pm-sel')?.querySelector('.pm-sel-btn')||field('feeBasisChoice')))?.focus();
          return;
        }
        if(window.InvoiceImageUpload?.busy('form[data-as-create]')){message(tr('انتظر حتى يكتمل رفع الصور.','Wait until the photos finish uploading.'));return;}
        if(!locked)for(const row of issueRows){if(!(Number(row.querySelector('[data-as-qty]').value)>0))continue;const type=row.querySelector('[data-as-issue-type]'),text=row.querySelector('[data-as-issue-text]'),name=row.querySelector('.as-product-info strong')?.textContent||'';
          if(!type.value){row.scrollIntoView({block:'center'});(type.closest('.pm-sel')?.querySelector('.pm-sel-btn')||type).focus();message(tr(`حدد مشكلة المنتج «${name}».`,`Choose the issue for «${name}».`));return;}
          if(text.value.trim().length<3){row.scrollIntoView({block:'center'});text.focus();message(tr(`اكتب وصف المشكلة للمنتج «${name}».`,`Describe the issue for «${name}».`));return;}}
        const typedFee=field('customerFee').disabled?0:Number(field('customerFee').value)||0,usual=field('customerFee').disabled?null:feeAboveUsual(typedFee,data.policy,field('kind').value),feeKey=field('kind').value+':'+typedFee;
        // A <dialog> sits in the top layer, so the app's confirm overlay would open behind it: the second press is the confirmation.
        if(usual!==null&&feeConfirmed!==feeKey){
          feeConfirmed=feeKey;el('.as-fee-details').open=true;el('[data-as-fee-warn]').scrollIntoView({block:'nearest'});
          el('[data-as-submit-label]').textContent=tr('الرسوم صحيحة — تسجيل الطلب','The fee is right — submit');el('[data-as-submit-label]').dataset.feeAsk=String(field('customerFee').value);
          message(feeWarnText(typedFee,usual)+' '+tr('اضغط «الرسوم صحيحة» للتسجيل، أو عدّل الرسوم.','Press «The fee is right» to submit, or change the fee.'));
          return;
        }
        if(field('kind').value==='exchange'){
          const due=Number(lastQuote?.collectDue)||0, off=Number(lastQuote?.discount)||0;
          if(advance&&Number(advance.amount)>due+0.01){el('[data-as-adv-box]')?.scrollIntoView({block:'center'});message(tr(`العربون أكبر من فرق الاستبدال (${amount(due)}).`,`The deposit is more than the exchange difference (${amount(due)}).`));return;}
          if(off>0&&discOtpNeeded(off)&&typeof window.souliaDiscountOtp==='function'){
            el('[data-as-disc]').open=true;
            aboveDialog('#hv-otp-modal',()=>window.souliaDiscountOtp({discount:off,itemsTotal:Number(lastQuote.replacement)||0,client:tx.client,txRef:tx.ref,
              onOk:otpId=>{disc.otpId=otpId;disc.otpFor=off;paintDisc();setTimeout(()=>form.requestSubmit(),80);}}));
            return;
          }
        }
        if(editRow){ setBusy(true); try { const result=await post('edit', String(editRow._id), payload()); editingId=''; setBusy(false); await savedStep(result,result._id,['returns']); message(tr('تم حفظ التعديلات. ما زال الطلب بانتظار الموافقة عليه.','Changes saved. The request still awaits approval.'),false); pageSurface.onChanged?.(String(result._id)); } catch(error){message(error.message);} finally{setBusy(false);} return; }
        setBusy(true); try { const result=await post('', '', payload()); if(complaintOrigin)complaintOrigin.caseId=result._id;
          // Recorded: the draft has done its job.
          if(myKeeper)void myKeeper.discard();
          // From a complaint the case window continues the complaint flow; otherwise the employee sees the success screen.
          if(complaint){ await savedStep(result,result._id,['returns']); pageSurface.onChanged?.(String(result._id)); void window.ComplaintFlow?.changed(); message(tr('تم تسجيل الطلب وإحالته للموافقة.','The request was submitted for approval.'),false); }
          else { submitted(result); }
        } catch(error){message(error.message);} finally{setBusy(false);} };
      if(typeof _pmEnhanceSelects==='function')_pmEnhanceSelects(form);
      el('.as-fee-details').open=!!data.policy.customerFeesEnabled&&Number(field('customerFee').value)>0;
      // ── The draft (owner, Dec 6, 2026): a new request only — never an edit or a blocked invoice.
      if(!editRow&&!blocked){
        const snapOf=()=>({ v:1, ...(complaint?{complaintId:String(complaint.complaintId),complaintNo:complaint.complaintNo||''}:{}), ref:tx.ref||'', client:tx.client||'', kind:field('kind').value, reason:field('reason').value, fulfillmentChannel:field('fulfillmentChannel').value,
          note:field('note').value, feeBasis:field('feeBasis').value, manualFee:manualFees.has(field('kind').value)?manualFees.get(field('kind').value):null, upgradeAccepted:!!field('upgradeAccepted').checked,
          items:[...form.querySelectorAll('[data-as-line]')].map(row=>({ lineIndex:Number(row.dataset.asLine), qty:Number(row.querySelector('[data-as-qty]')?.value)||0,
            name:row.querySelector('.as-product-info strong')?.textContent?.trim()||'', unitIds:[...row.querySelectorAll('[data-as-unit]:checked')].map(i=>i.value),
            issueType:row.querySelector('[data-as-issue-type]')?.value||'', issueDescription:row.querySelector('[data-as-issue-text]')?.value||'',
            photos:[...row.querySelectorAll('[data-as-issue-photos] input[type=url]')].map(i=>i.value).filter(u=>OUR_PHOTO.test(u)) })).filter(i=>i.qty>0),
          exchangeItems:field('kind').value==='exchange'?[...selected.values()].map(({product:p,qty})=>({ productId:String(p._id), name:p.name||'', code:p.code||'', imageUrl:p.imageUrl||'', price:Number(p.sellPrice)||0, qty })):[],
          discount:field('kind').value==='exchange'&&(disc.codes.size||Number(disc.value)>0)?{ codeIds:[...disc.codes], manualType:disc.type, manualValue:Number(disc.value)||0 }:null,
          advance:field('kind').value==='exchange'&&advance&&!advance.keep?{ kind:advance.kind, receiptId:advance.receiptId||'', amount:Number(advance.amount)||0, method:advance.method||'', reason:advance.reason||'', needsReview:!!advance.needsReview, savedAt:advance.savedAt||Date.now(), hadOtp:!!advance.otpId }:null });
        if(advance&&!advance.savedAt)advance.savedAt=Date.now();
        const url='/drafts/after-sales/'+encodeURIComponent(invoiceId);
        const stateNode=()=>el('[data-as-draft-state]');
        const clock=t=>new Intl.DateTimeFormat(tr('ar-EG-u-nu-latn','en-GB'),{hour:'numeric',minute:'2-digit',timeZone:'Africa/Cairo'}).format(new Date(t));
        const paintDraft=(state,at)=>{ const n=stateNode(); if(!n)return; n.hidden=!state; n.dataset.state=state||'';
          n.textContent=state==='saving'?tr('جارٍ حفظ المسودة…','Saving the draft…'):state==='saved'?tr(`حُفظت كمسودة · ${clock(at||Date.now())}`,`Saved as a draft · ${clock(at||Date.now())}`):state==='error'?tr('تعذّر حفظ المسودة','Could not save the draft'):''; };
        const keeper={ done:false, timer:0, sent:'', saved:!!draft, id:draft?.draftId||'', task:Promise.resolve(),
          baseline:()=>JSON.stringify({snap:snapOf()}),
          schedule(){ if(keeper.done)return; clearTimeout(keeper.timer); keeper.timer=setTimeout(()=>{ void keeper.flush(); },1500); },
          flush({keepalive=false}={}){
            if(keeper.done)return keeper.task; clearTimeout(keeper.timer);
            const snap=snapOf();
            if(!snap.items.length){ if(keeper.saved){ keeper.saved=false; keeper.sent=''; paintDraft(''); keeper.task=keeper.remove(); } return keeper.task; }
            const body=JSON.stringify({snap}); if(body===keeper.sent)return keeper.task; keeper.sent=body;
            if(keepalive){ try{ fetch(API_BASE+url,{method:'PUT',keepalive:true,headers:{'Content-Type':'application/json',Authorization:'Bearer '+(localStorage.getItem('token')||'')},body}); }catch(_){ /* the tab is closing */ } keeper.saved=true; return keeper.task; }
            paintDraft('saving');
            keeper.task=api(url,{method:'PUT',body,background:true}).then(r=>{ keeper.saved=true; if(r?.draftId)keeper.id=r.draftId; paintDraft('saved',r?.updatedAt); },()=>{ keeper.sent=''; paintDraft('error'); });
            return keeper.task;
          },
          remove(){ const id=keeper.id||('as:'+(currentUser?._id||currentUser?.id||'')+':'+invoiceId); return api('/drafts/after-sales/'+encodeURIComponent(id),{method:'DELETE',background:true}).catch(()=>{}); },
          discard(){ keeper.done=true; clearTimeout(keeper.timer); if(draftKeeper===keeper)draftKeeper=null; return (keeper.saved||draft)?keeper.remove():Promise.resolve(); } };
        draftKeeper=keeper; myKeeper=keeper;
        form.addEventListener('input',()=>keeper.schedule()); form.addEventListener('change',()=>keeper.schedule());
        afterQuote=()=>keeper.schedule();
        if(draft){ keeper.sent=JSON.stringify({snap:snapOf()}); paintDraft('saved',draft.updatedAt||Date.now()); }
        if(draftNotes.length)message(draftNotes.join(' '),false);
      }
      await calculate();
      // A complaint's form opens already filled: it becomes a draft only once the employee changes something.
      if(complaint&&!draft&&myKeeper)myKeeper.sent=myKeeper.sent||myKeeper.baseline();
    } catch(error) { message(error.message); }
  }
  /** After an employee submits a request: the success screen with its number and kind. */
  function submitted(result) {
    const exchange=result.requestKind==='exchange',w=result.workflow||{};
    show(tr('تم تسجيل الطلب','Request submitted'),`#${result.originalRef||''} · ${result.client||''}`,successHtml({kind:result.requestKind,
      title:exchange?tr('تم تسجيل طلب الاستبدال','Exchange request submitted'):tr('تم تسجيل طلب الاسترجاع','Return request submitted'),
      refs:[{label:tr('رقم الطلب','Request'),value:w.ref||''},{label:tr('الفاتورة','Invoice'),value:'#'+(result.originalRef||'')}],
      next:tr('أُحيل الطلب للموافقة، وستُبلَّغ بالقرار.','The request was sent for approval; you will be notified of the decision.'),
      buttons:[{key:'case',label:tr('فتح ملف الطلب','Open the case'),primary:true},{key:'done',label:tr('تم','Done')}]}));
    dialog.classList.add('as-success-dialog');
    dialog.querySelectorAll('[data-as-success-act]').forEach(button=>button.onclick=()=>{if(button.dataset.asSuccessAct==='case')void open(result._id,false,result);else closeDialog();});
    dialog.querySelector('.as-success-actions .btn-primary')?.focus();
    refreshPreparationDetails(result._id);
    window.InvoiceUnitIdentities?.changed(result.originalTransactionId);
    void refresh(['returns'],caseTransactionIds(result));
  }
  function links(row) {
    const complaintLinks = (row.workflow.complaintIds || []).map(id=>`<button class="as-link" type="button" data-as-complaint="${esc(id)}">${tr('ملف الشكوى','Complaint workspace')}${(c=>c?.complaintNo?` <bdi dir="ltr">${esc(c.complaintNo)}</bdi>`:'')((row.complaints||[]).find(c=>String(c._id)===String(id)))}</button>`).join('');
    return complaintLinks + [{ id:row.originalTransactionId, label:tr('الفاتورة الأصلية','Original invoice')+' #'+row.originalRef },
      { id:row.workflow.replacementTxId,label:tr('فاتورة البديل','Replacement invoice')+' #'+(row.workflow.replacementRef||'') },
      { id:row.returnTxId,label:tr('فاتورة المرتجع','Return invoice')+' #'+(row.returnTxRef||'') }].filter(x=>x.id).map(x=>`<button class="as-link" type="button" data-as-invoice="${esc(x.id)}">${esc(x.label)}</button>`).join('');
  }
  function bindLinks() { dialog.querySelectorAll('[data-as-complaint]').forEach(button=>button.onclick=()=>{if(complaintOrigin?.complaintId===button.dataset.asComplaint)return backToComplaint();const task=window.ComplaintFlow?.resume(button.dataset.asComplaint);if(document.querySelector('#page-complaint-detail.active')||document.querySelector('.cf-dialog[open]')){closeDialog();}return task;}); dialog.querySelectorAll('[data-as-invoice]').forEach(button=>button.onclick=()=>{if(onPage()){showInvoiceDetail(button.dataset.asInvoice);return;}complaintOrigin=null;suspendedView=null;closeDialog();showInvoiceDetail(button.dataset.asInvoice);}); }
  async function open(id, restorePosition = false, committedRow = null) {
    if(complaintOrigin&&String(complaintOrigin.caseId)!==String(id)){complaintOrigin=null;suspendedView=null;}
    const owner=navigationOwner();
    const cached=activeCaseOwner===owner&&String(activeCase?._id)===String(id)&&el('[data-as-print]');
    const version = cached?++serial:show(tr('ملف الطلب','After-sales case'),'',tr('جارٍ التحميل…','Loading…'));
    // On the page the host is a plain element: reopening the case just shown must bring the page surface back.
    if(cached){if(surface==='page')pageSurface.onShow?.();showComplaintNavigation();if(!dialog.open)dialog.showModal();if(restorePosition&&caseReturn?.id===String(id))el('.as-body').scrollTop=caseReturn.top;}
    try {
      const row=String(committedRow?._id)===String(id)&&committedRow?.workflow&&(committedRow.described||committedRow.accounting) ? committedRow : await api('/after-sales/'+encodeURIComponent(id)); if(version!==serial||!dialog.open||owner!==navigationOwner())return; activeCase=row;activeCaseOwner=owner;
      if(!complaintOrigin&&row.workflow?.complaintIds?.length===1){const complaintId=row.workflow.complaintIds[0],source=row.complaints?.[0]||(typeof complaints!=='undefined'?complaints:[]).find(c=>c._id===complaintId);complaintOrigin={complaintId,complaintNo:source?.complaintNo||'',caseId:id,owner:navigationOwner()};}
      const w=row.workflow, closed=['closed','cancelled'].includes(w.stage), actions=[];
      if(!closed){
        if(admin()&&row.rollback?.available)actions.push(['rollback',tr('رجوع للخطوة السابقة','Undo previous step')]);
        if(w.stage==='requested'&&admin())actions.push(['approve',tr('اعتماد الطلب','Approve request')]);
        if(canEditCase(row))actions.push(['edit',tr('تعديل الطلب','Edit request')]);
        if(!w.shipment&&admin())actions.push(['cancel',w.stage==='requested'?tr('رفض الطلب','Reject request'):tr('إلغاء الطلب','Cancel request')]);
        if(w.fulfillmentChannel!=='direct'&&w.approvedAt&&!w.shipment&&(!w.receivedAt||row.requestKind==='exchange')&&allowed('shopify-prepare-ship'))actions.push(['ship',shipmentLabel(row.requestKind)]);
        if(w.shipment?.deliveryId&&allowed('shopify-prepare-ship'))actions.push(['sync',tr('تحديث من بوسطة','Sync Bosta')]);
        if(['creating','reconcile'].includes(w.shipment?.status)&&admin())actions.push(['link-shipment',tr('مطابقة بوليصة موجودة','Match existing shipment')]);
        if(w.approvedAt&&!w.receivedAt&&allowed('inventory-units-condition'))actions.push(['receive',tr('استلام المرتجع','Receive return')]);
        if(row.requestKind==='exchange'&&(w.shipment?.deliveryId||w.fulfillmentChannel==='direct'&&w.approvedAt)&&!w.replacementDeliveredAt&&admin())actions.push(['delivery',tr('تأكيد التسليم','Confirm delivery')]);
        if((w.receivedAt||w.replacementDeliveredAt)&&admin())actions.push(['settle',tr('تسوية المبالغ','Settle payments')]);
        if(feeCorrectable(row))actions.push(['correct-fee',tr('تصحيح الرسوم','Correct the fee')]);
        if(allowed('transaction'))actions.push(['exception',tr('تسجيل مشكلة','Manage issue')]);
      }
      const next=nextAction(row,actions);
      show((row.requestKind==='exchange'?tr('استبدال','Exchange'):tr('استرجاع','Return'))+' · #'+row.originalRef,row.client+' · '+w.ref,
        `${caseFacts(row)}${flowSteps(row)}${next.html}
        ${carrierExceptionBanner(w)}${(row.complaints||[]).map(complaintCard).join('')}
        ${admin()&&!closed&&row.rollback&&!row.rollback.available&&row.rollback.reason?`<p class="as-muted as-flow-note">${tr('الرجوع للخطوة السابقة: ','Undo previous step: ')}${esc(row.rollback.reason)}</p>`:''}
        <div class="as-grid"><div><section class="as-card" data-as-section="status" tabindex="-1"><div class="as-row"><h3>${tr('حالة الطلب','Case status')}</h3>${stageChip(row,'as-badge')}</div><div class="as-actions">${links(row)}</div>${row.requestKind==='exchange'&&w.replacementTxId?`<div class="as-banner">${tr('حالة طلب البديل','Replacement order status')}: ${SouliaOrderStatus.badge(SouliaOrderStatus.resolve({pickupStatus:w.replacementPickupStatus||'Pending',bostaOrderId:w.shipment?.deliveryId,bostaStatus:w.shipment?.carrierStatus,afterSales:{caseId:String(row._id),kind:row.requestKind,received:!!row.workflow?.receivedAt}},'transaction',tr('ar','en')))}${w.shipment?'':`<button type="button" class="btn btn-outline" data-as-orders>${tr('فتح الطلبات والتجهيز','Open orders and preparation')}</button>`}</div>`:''}<p class="as-muted">${tr('سبب الطلب','Reason')}: ${esc(reasonLabel(row.reason))}${row.reasonDetails?' · '+esc(row.reasonDetails):''}</p>${returnedTable(row.items)}${row.requestKind==='exchange'&&row.exchangeItems?.length?replacementTable(row.exchangeItems):''}</section>
        <section class="as-card" data-as-section="shipment" tabindex="-1"><h3>${tr('الشحن والاستلام','Shipment and receipt')}</h3><p>${esc(w.shipment?.trackingNumber||tr('لم تُنشأ بوليصة بعد','No waybill yet'))} ${w.shipment?.carrierLabel||w.shipment?.status?`<span class="as-badge">${esc(w.shipment.carrierLabel||w.shipment.status)}</span>`:''}</p><p class="as-muted">${tr('استلام المخزن','Warehouse receipt')}: ${date(w.receivedAt)}${row.requestKind==='exchange'?`<br>${tr('تسليم البديل','Replacement delivery')}: ${date(w.replacementDeliveredAt)}` : ''}</p>${w.shipment?.trackingNumber?`<a class="as-link" href="https://bosta.co/ar-eg/tracking-shipments?shipment-number=${encodeURIComponent(w.shipment.trackingNumber)}" target="_blank" rel="noopener">${tr('تتبع بوسطة','Track Bosta')}</a>`:''}</section>${bundleSection(row)}${caseActionsHtml(actions,next.used)}</div>
        <aside><section class="as-card" data-as-section="financial" tabindex="-1"><h3>${tr('التسوية المالية','Financial settlement')}</h3>${caseStatement(row)}</section><section class="as-card"><h3>${tr('سجل الطلب','Case history')}</h3>${historyHtml(row)}</section></aside></div>`);
      if(el('[data-as-orders]'))el('[data-as-orders]').onclick=()=>{closeDialog();navigateTo('pickup-orders');};
      dialog.querySelectorAll('[data-as-step]').forEach(button=>button.onclick=()=>moveToCaseStep(button));
      { const cur=el('.as-step.is-current'), track=cur?.parentElement; if(cur&&track.scrollWidth>track.clientWidth+1)cur.scrollIntoView({block:'nearest',inline:'center'}); }
      dialog.querySelectorAll('[data-as-next-go]').forEach(button=>button.onclick=()=>{const go=button.dataset.asNextGo;if(go==='orders'){closeDialog();navigateTo('pickup-orders');}else focusTarget(el(`[data-as-section="${go}"]`));});
      bindMoreMenu();
      if(el('[data-as-fix-fee]'))el('[data-as-fix-fee]').onclick=()=>{caseReturn={id:String(row._id),top:el('.as-body').scrollTop};correctFee(row);};
      dialog.querySelectorAll('[data-as-hist]').forEach(d=>d.addEventListener('toggle',()=>d.open?historyOpen.add(d.dataset.asHist):historyOpen.delete(d.dataset.asHist)));
      if(el('[data-as-delivery-quick]'))el('[data-as-delivery-quick]').onclick=async()=>{
        if(busy)return;caseReturn={id:String(row._id),top:el('.as-body').scrollTop};setBusy(true);
        try{const result=await post('delivery',row._id,{note:bostaDeliveryNote(w),confirmed:true});await savedStep(result,row._id);message(tr('تم تأكيد تسليم البديل وتسجيله في سجل الطلب.','Replacement delivery confirmed and recorded in the case history.'),false);}
        catch(error){message(error.message);}finally{setBusy(false);}
      };
      if(restorePosition&&caseReturn?.id===String(row._id))el('.as-body').scrollTop=caseReturn.top;
      bindLinks();(row.complaints||[]).forEach(bindComplaintCard); dialog.querySelectorAll('[data-as-action]').forEach(button=>button.onclick=()=>{
        caseReturn={id:String(row._id),top:el('.as-body').scrollTop};
        action(row,button.dataset.asAction);
      });
      el('[data-as-print]').onclick=()=>printCase(row);
      if(el('[data-as-bundle-add]'))el('[data-as-bundle-add]').onclick=()=>{caseReturn={id:String(row._id),top:el('.as-body').scrollTop};bundlePicker(row);};
      dialog.querySelectorAll('[data-as-unbundle]').forEach(button=>button.onclick=()=>unbundle(row,button.dataset.asUnbundle,button.dataset.asRef));
      dialog.querySelectorAll('[data-as-adv-add]').forEach(button=>button.onclick=()=>addAdvance(row,button.dataset.asAdvAdd));
      dialog.querySelectorAll('[data-as-adv-approve]').forEach(button=>button.onclick=()=>approveAdvance(row,button.dataset.asAdvApprove));
      // The transfer image of a waiting deposit: the app's receipt viewer (loads the Shopify part on first use).
      dialog.querySelectorAll('[data-as-adv-view]').forEach(button=>button.onclick=()=>{if(typeof _spViewReceipt==='function')void _spViewReceipt(button.dataset.asAdvView,button);else message(tr('تعذّر فتح صورة التحويل.','Could not open the transfer image.'));});
    } catch(error){if(version===serial&&dialog?.open)message(error.message);}
  }
  function rollback(row) {
    if(!admin()||!row.rollback?.available)return;
    const descriptions={request:tr('سيُلغى الطلب الحالي لأنه لم يُعتمد بعد. يمكنك تسجيل طلب جديد بعد الإلغاء.','This request has not been approved. Undoing its submission cancels it so you can create a new request.'),
      preparation:tr('سيعود البديل إلى انتظار التجهيز، وتُلغى اختيارات القطع وتجهيزها. يظل اعتماد الطلب ساريًا.','The replacement returns to awaiting preparation. Piece assignments and preparation are reset; approval remains.'),
      approval:tr('سيعود الطلب إلى انتظار الاعتماد. تُلغى فاتورة البديل الحالية ويُعاد رصيدها للمخزون مع الاحتفاظ بسجلها.','The case returns to awaiting approval. Its replacement invoice is cancelled and its stock balance restored, retaining the history.')};
    show(tr('رجوع للخطوة السابقة','Undo previous step'),row.workflow.ref,`<form data-as-rollback-form><div class="as-banner">${esc(descriptions[row.rollback.step]||row.rollback.reason)}</div><label class="as-field">${tr('سبب التراجع','Reason for undoing')}<textarea name="note" rows="3" maxlength="1000" required></textarea></label><label class="as-check"><input type="checkbox" name="confirmed" required><span>${tr('أؤكد التراجع عن هذه الخطوة وآثارها الموضحة','I confirm undoing this step and the effects described above')}</span></label><footer class="as-foot"><button type="button" class="btn btn-outline" data-as-back>${tr('إلغاء','Cancel')}</button><button type="submit" class="btn btn-primary">${tr('تأكيد الرجوع','Confirm undo')}</button></footer></form>`);
    el('[data-as-back]').onclick=()=>open(row._id,true);
    el('form').onsubmit=async event=>{
      event.preventDefault();if(busy)return;
      const form=event.target;setBusy(true);
      try{const result=await post('rollback',row._id,{step:row.rollback.step,expectedToken:row.rollback.token,note:form.elements.note.value.trim(),confirmed:form.elements.confirmed.checked});await savedStep(result,row._id);message(tr('تم الرجوع خطوة وتسجيل الإجراء في سجل الطلب.','The step was undone and recorded in the case history.'),false);}
      catch(error){message(error.message);}finally{setBusy(false);}
    };
  }
  async function action(row, name) {
    if(busy)return;
    if(name==='rollback')return rollback(row);
    if(name==='receive')return receive(row);
    if(name==='settle')return settle(row);
    if(name==='correct-fee')return correctFee(row);
    if(name==='edit')return create(row.originalTransactionId,row.requestKind,null,row);
    if(name==='approve')return decide(row._id,'approve');
    if(name==='cancel')return decide(row._id,row.workflow.stage==='requested'?'reject':'cancel');
    if(name==='sync'){setBusy(true);try{const result=await api('/after-sales/'+row._id+'/sync',{method:'POST',body:'{}'});await savedStep(result,row._id,['returns','transactions']);}catch(error){message(error.message);}finally{setBusy(false);}return;}
    const labels={approve:tr('اعتماد الطلب','Approve request'),cancel:tr('إلغاء الطلب','Cancel request'),ship:shipmentLabel(row.requestKind),delivery:tr('تأكيد التسليم','Confirm delivery'),'link-shipment':tr('ربط بوليصة بوسطة','Link Bosta shipment'),exception:tr('تسجيل مشكلة','Manage issue')};
    show(labels[name],row.workflow.ref,`<form data-as-action-form><div class="as-banner">${name==='ship'?tr('سيُرسل طلب الشحنة إلى بوسطة. إذا انقطع الاتصال أثناء الإرسال، تُطابَق الشحنة قبل أي إرسال جديد حتى لا تتكرر.','The shipment request will be sent to Bosta. An interrupted request must be reconciled before resending.')+(row.requestKind==='exchange'?'<br>'+tr('مبلغ التحصيل في البوليصة','Waybill COD')+': <b><bdi>'+amount(codNow(row))+'</bdi></b>'+((row.bundleView||[]).length||row.advance?.paid?' ('+tr('باقي فرق الاستبدال بعد العربون والطلبات المضمومة','rest of the exchange difference after deposits, plus added orders')+')':''):''):name==='approve'?tr('الموافقة تبدأ التجهيز. الاستلام ورد المبلغ لهما خطوات مستقلة.','Approval starts preparation. Receipt and refund have separate steps.'):tr('سجّل التفاصيل والمرجع لإكمال الإجراء.','Record the details and reference to complete this action.')}</div>${name==='ship'?shippingAddressForm(row):''}${name==='link-shipment'?`<label class="as-field">${tr('معرّف الشحنة في بوسطة','Bosta delivery ID')}<input name="deliveryId" required></label>`:''}${name==='exception'&&admin()?`<label class="as-check"><input type="checkbox" name="resolve">${tr('حُلّت المشكلة (اكتب ما تم في الملاحظة)','Issue resolved; document the resolution')}</label>`:''}<label class="as-field">${tr('ملاحظة أو مرجع إثبات','Note / evidence reference')}<textarea name="note" rows="3" maxlength="1000" ${['cancel','delivery','exception'].includes(name)||name==='approve'&&row.workflow.requiresReview?'required':''}></textarea></label>${name==='delivery'?`<label class="as-check"><input type="checkbox" name="confirmed" required>${tr('تأكدت من تسليم البديل للعميل','I verified delivery of the replacement to the customer')}</label>`:''}<footer class="as-foot"><button type="button" class="btn btn-outline" data-as-back>${tr('رجوع','Back')}</button><button type="submit" class="btn btn-primary">${labels[name]}</button></footer></form>`);
    el('[data-as-back]').onclick=()=>open(row._id,true);
    if(name==='ship')bindShippingAddress(row);
    el('form').onsubmit=async event=>{event.preventDefault();if(busy)return;setBusy(true);const form=event.target;try{const result=await post(name,row._id,{note:form.elements.note.value,confirmed:form.elements.confirmed?.checked===true,resolve:form.elements.resolve?.checked===true,deliveryId:form.elements.deliveryId?.value,addressMode:form.elements.addressMode?.value,customerAddress:form.elements.addressMode?.value==='manual'?{cityId:form.elements.customerCityId.value,districtId:form.elements.customerDistrictId.value,firstLine:form.elements.customerFirstLine.value,phone:form.elements.customerPhone.value,customerName:form.elements.customerName.value}:undefined});await savedStep(result,row._id);message(name==='approve'&&row.requestKind==='exchange'?tr('تم الاعتماد. طلب الاستبدال مسجّل وبانتظار التجهيز، ويمكن بدء تجهيزه من شاشة الطلبات.','Approved. The replacement is registered and awaiting prep on the orders board.'):tr('تم حفظ الإجراء وتحديث سجل الطلب.','The action was saved and the order history updated.'),false);}catch(error){message(error.message);}finally{setBusy(false);}};
  }
  /** «تصحيح الرسوم»: a fee typed by mistake. The preview mirrors after-sales-fee-correction.util.ts. */
  function correctFee(row) {
    const w=row.workflow,q=w.quote,exchange=row.requestKind==='exchange',usual=usualFee(w.policy,row.requestKind)??0;
    const paid=Number(row.advance?.paid)||0,cod=w.shipment?.exchangeCod;
    // `row.creditFix` (server): the pieces' value when each product carries its own discount differs from the approved one.
    const fixCredit=row.creditFix;
    show(tr('تصحيح الرسوم','Correct the fee'),w.ref,`<form data-as-fee-fix><div class="as-banner">${tr('صحّح الرسوم إذا كُتبت بالخطأ (مثل كتابة المبلغ المتبقي على العميل في خانة الرسوم). يُعاد حساب الفرق وفاتورة البديل، وما دفعه العميل زيادةً يُرد له في التسوية.','Correct a fee typed by mistake (such as the amount still due typed as the fee). The difference and the replacement invoice are recalculated; anything the customer paid above it is refunded at settlement.')}</div>
      <div class="as-two"><label class="as-field">${tr('الرسوم الحالية','Current fee')}<input class="as-input" value="${esc(amount(q.customerFee))}" disabled></label><label class="as-field">${tr('الرسوم الصحيحة','Correct fee')}<input class="as-input" type="number" name="fee" min="0" step="0.01" value="${usual}" required></label></div>
      ${fixCredit?`<label class="as-check" data-as-credit-fix><input type="checkbox" name="recalcCredit" checked><span>${tr(`إعادة حساب قيمة القطع المرتجعة بخصم كل منتج على حدة: <bdi>${amount(fixCredit.to)}</bdi> بدلًا من <bdi>${amount(fixCredit.from)}</bdi>`,`Revalue the returned items with each product's own discount: <bdi>${amount(fixCredit.to)}</bdi> instead of <bdi>${amount(fixCredit.from)}</bdi>`)}</span></label>`:''}
      <div class="as-summary as-statement" data-as-fee-preview></div>
      <label class="as-field">${tr('سبب التصحيح','Reason for the correction')}<textarea name="note" rows="2" maxlength="1000" required minlength="5"></textarea></label>
      <label class="as-check"><input type="checkbox" name="confirmed" required>${tr('راجعت الأرقام، وأؤكد تصحيح الرسوم.','I reviewed the figures and confirm the correction.')}</label>
      <footer class="as-foot"><button type="button" class="btn btn-outline" data-as-back>${tr('رجوع','Back')}</button><button type="submit" class="btn btn-primary">${tr('حفظ التصحيح','Save the correction')}</button></footer></form>`);
    const form=el('[data-as-fee-fix]'),preview=el('[data-as-fee-preview]');
    const line=(label,value,cls='')=>`<div class="as-st-line ${cls}"><span>${label}</span><b>${value}</b></div>`;
    const draw=()=>{
      const fee=Math.max(0,Number(form.elements.fee.value)||0);
      if(!exchange){const due=Math.max(0,Number(q.credit)-fee);preview.innerHTML=line(tr('المستحق للعميل بعد التصحيح','Due to the customer after the correction'),money(due),'as-total');return;}
      const recalc=!!form.elements.recalcCredit?.checked,credit=recalc?Number(fixCredit.to):Number(q.credit??q.creditApplied)||0;
      const diff=Math.round((Number(q.replacement)-(Number(q.discount)||0)-credit+fee)*100)/100,collect=Math.max(0,diff),payNow=paid+(cod==null?0:Number(cod)||0),over=Math.max(0,Math.round((payNow-collect)*100)/100);
      preview.innerHTML=line(tr('فرق الاستبدال بعد التصحيح','Exchange difference after the correction'),money(collect),'is-sub')
        +(paid?line(tr('عربون مدفوع على الفرق','Deposit paid on the difference'),signed('−',paid),'is-minus'):'')
        +(cod!=null?line(tr('تحصّله بوسطة (مبلغ البوليصة لا يتغير)','Bosta collects (the waybill amount does not change)'),signed('−',cod),'is-minus'):'')
        +(over>0?line(tr('مبلغ زائد يُرد للعميل','Overpayment refunded to the customer'),money(over),'as-total'):line(tr('المتبقي على العميل','Left for the customer to pay'),money(Math.max(0,collect-payNow)),'as-total'));
    };
    form.oninput=draw;draw();
    el('[data-as-back]').onclick=()=>open(row._id,true);
    form.onsubmit=async event=>{event.preventDefault();if(busy)return;setBusy(true);
      try{const result=await post('correct-fee',row._id,{customerFee:Number(form.elements.fee.value),...(form.elements.recalcCredit?.checked?{recalcCredit:true}:{}),note:form.elements.note.value.trim(),confirmed:form.elements.confirmed.checked});await savedStep(result,row._id,['returns','transactions']);message(tr('صُحّحت الرسوم وأُعيد حساب الطلب.','Fee corrected; the case was recalculated.'),false);}
      catch(error){message(error.message);}finally{setBusy(false);}};
  }
  /** One returned piece at receipt: condition (per piece when the line is identified piece by piece), label check. */
  /** The receipt form's lists use the app's own dropdown (`_pmEnhanceSelects`); a select shown or hidden later
   *  moves its wrapper with it — the enhancer skips hidden selects, so call `enhanceReceive` after showing one. */
  function setSelectHidden(select, hidden) { if (!select) return; select.hidden = hidden; const wrap = select.closest('.pm-sel'); if (wrap) wrap.hidden = hidden; }
  function enhanceReceive() { const form = el('form[data-as-receive]'); if (!form || typeof _pmEnhanceSelects !== 'function') return; _pmEnhanceSelects(form);
    // The enhancer names its button after the nearest <label> — in an identity row that is the attach checkbox.
    form.querySelectorAll('.pm-sel').forEach(wrap => { const name = wrap.querySelector('select')?.getAttribute('aria-label'); if (name) wrap.querySelector('.pm-sel-btn')?.setAttribute('aria-label', name); }); }
  function identityRowHtml(id, { perPiece, code = '', scanned = false } = {}) {
    return `<div class="as-identity" data-as-label="${esc(id)}"${scanned?' data-as-scanned':''}><code dir="ltr">${esc(code||'SU-'+id.toUpperCase())}</code><select data-as-unit-condition ${perPiece?'':'hidden'} aria-label="${tr("حالة القطعة","Piece condition")}"><option value="">${tr("حالة القطعة","Piece condition")}</option><option value="سليم">${tr("سليمة — تعود للبيع","Sound — back to sale")}</option><option value="تالف">${tr("تالفة — تُعزل","Damaged — isolated")}</option>${perPiece?`<option value="مفقود">${tr('فُقدت لدى شركة الشحن — لا تعود إلى المخزن','Lost by the carrier — not back in stock')}</option>`:''}</select><select data-as-label-state aria-label="${tr('حالة الملصق','Label condition')}"><option value="">${tr('حالة الملصق','Label condition')}</option><option value="intact">${tr('موجودة وواضحة','Intact and readable')}</option><option value="reprinted">${tr('مطموسة / مفقودة','Obscured / missing')}</option></select><button type="button" class="btn btn-outline" data-as-print-label hidden>${tr('طباعة الهوية نفسها','Print same identity')}</button><label><input type="checkbox" data-as-attached> ${tr('تأكدت من الهوية ولصق الملصق','Identity verified and label attached')}</label>${scanned?`<button type="button" class="as-link" data-as-unscan>${tr('إلغاء المسح','Undo scan')}</button>`:''}</div>`;
  }
  function bindIdentityRow(label) {
    const select=label.querySelector('[data-as-label-state]'),print=label.querySelector('[data-as-print-label]');
    select.onchange=()=>{print.hidden=select.value!=='reprinted';label.querySelector('[data-as-attached]').checked=false;};
    print.onclick=()=>printIdentity(label,el('form').elements.sizeId.value);
    // A piece lost by the carrier never reaches the warehouse: there is no label to check or reprint.
    const cond=label.querySelector('[data-as-unit-condition]'),attach=label.querySelector('[data-as-attached]').closest('label');
    cond.addEventListener('change',()=>{const lost=cond.value==='مفقود';setSelectHidden(select,lost);attach.hidden=lost;print.hidden=lost||select.value!=='reprinted';});
  }
  /** A line whose returned piece could not be known at request: the warehouse scans its code here. */
  function scanBlockHtml(line) {
    return `<div class="as-scan" data-as-scan-line="${line.lineIndex}"><label class="as-field">${tr('امسح كود القطعة المرتجعة','Scan the returned piece’s code')}<input class="as-input" data-as-scan data-scan-input autocomplete="off" dir="ltr" placeholder="U-…"></label><small class="as-muted" data-as-scan-count>${tr(`0 من ${line.qty}`,`0 of ${line.qty}`)}</small><p class="as-muted" data-as-scan-msg role="status"></p></div>`;
  }
  function receive(row) {
    const w=row.workflow;
    show(tr('استلام القطع المرتجعة وفحصها','Receive and inspect returned pieces'),w.ref,
      `<form data-as-receive><div class="as-receive-quick"><button type="button" class="btn btn-outline" data-as-all-sound>${tr('كل القطع سليمة والملصقات واضحة','All pieces sound, labels readable')}</button><small class="as-muted">${tr('يملأ الحالات كلها، ويمكنك تغيير أي قطعة بعدها.','Fills every condition; you can still change any piece.')}</small></div><div class="as-banner">${tr('طابِق القطع المستلمة مع الفاتورة. السليمة تعود للبيع، والتالفة تُعزل. إذا كان ملصق الهوية مطموسًا فاطبع الهوية نفسها ثم أكّد لصقها.','Match the physical pieces to the invoice. Sound items return to sale; damaged items are isolated. Reprint obscured labels with the same identity and confirm attachment.')}</div>${w.selectedLines.map(line=>`<section class="as-card as-receive-line" data-as-receipt-line="${line.lineIndex}"><div class="as-row">${productCard(line)}<span class="as-badge as-receive-qty">${tr('الكمية','Qty')} <bdi>${line.qty}</bdi></span>${line.unitIds.length&&line.unitIds.length===line.qty?`<span class="as-field as-receive-hint">${tr('حدد حالة كل قطعة بالأسفل','Set each piece’s condition below')}</span>`:`<label class="as-field">${tr('حالة القطع','Condition')}<select data-as-condition><option value="سليم">${tr('سليمة بعد الفحص','Inspected and sound')}</option><option value="تالف">${tr('تالفة — لا تعود للبيع','Damaged — blocked from sale')}</option><option value="مفقود">${tr('فُقدت لدى شركة الشحن — لا تعود إلى المخزن','Lost by the carrier — not back in stock')}</option>${line.qty>1?`<option value="mixed">${tr("سليم وتالف","Mixed condition")}</option>`:""}</select><input class="as-input" data-as-damaged-qty type="number" min="1" max="${line.qty-1}" value="1" aria-label="${tr("عدد القطع التالفة","Damaged quantity")}" hidden disabled></label>`}</div>${line.identifyAtReceipt&&!line.unitIds.length?scanBlockHtml(line):''}${line.unitIds.map(id=>identityRowHtml(id,{perPiece:line.unitIds.length===line.qty})).join('')}</section>`).join('')}<label class="as-field">${tr('مقاس الملصق','Label size')}<select name="sizeId" aria-label="${tr('مقاس الملصق','Label size')}">${['50x30','60x40','80x50','100x70'].map(s=>`<option>${s}</option>`).join('')}</select></label><label class="as-check"><input type="checkbox" name="physicalPossessionConfirmed" required>${tr('استلمتُ الكمية كاملة وفحصتها، وعند نقص قطعة أو اختلافها أسجّل مشكلة بدل تأكيد الاستلام.','I physically received and inspected the full listed quantity. Record an issue if items are missing or different.')}</label><footer class="as-foot"><button type="button" class="btn btn-outline" data-as-back>${tr('رجوع','Back')}</button><button type="submit" class="btn btn-primary">${tr('تأكيد الاستلام والفحص','Confirm receipt and inspection')}</button></footer></form>`);
    el('[data-as-back]').onclick=()=>open(row._id,true);
    if(!(w.selectedUnits||[]).length&&!w.selectedLines.some(l=>l.identifyAtReceipt))el('form').elements.sizeId.closest('label').hidden=true;
    enhanceReceive();
    el('[data-as-all-sound]').onclick=()=>{
      const set=(node,value)=>{if(node&&node.value!==value){node.value=value;node.dispatchEvent(new Event('change',{bubbles:true}));}};
      dialog.querySelectorAll('[data-as-condition]').forEach(select=>set(select,'سليم'));
      dialog.querySelectorAll('[data-as-label]').forEach(label=>{set(label.querySelector('[data-as-unit-condition]'),'سليم');set(label.querySelector('[data-as-label-state]'),'intact');label.querySelector('[data-as-attached]').checked=true;});
      if(typeof _pmEnhanceSelects==='function')_pmEnhanceSelects(el('form'));
      el('[name=physicalPossessionConfirmed]')?.focus();
      message(tr('حُدّدت كل القطع سليمة. راجع أي قطعة مختلفة، ثم أكّد الاستلام.','All pieces marked sound. Change any that differ, then confirm receipt.'),false);
    };
    dialog.querySelectorAll('[data-as-label]').forEach(bindIdentityRow);
    // Scanning a returned piece whose identity was not known at request: only this line's own codes are accepted.
    const normCode=v=>String(v||'').toUpperCase().replace(/[\s\u200e\u200f]/g,'');
    dialog.querySelectorAll('[data-as-scan-line]').forEach(block=>{
      const line=w.selectedLines.find(l=>String(l.lineIndex)===block.dataset.asScanLine),section=block.closest('[data-as-receipt-line]');
      const input=block.querySelector('[data-as-scan]'),msg=block.querySelector('[data-as-scan-msg]'),count=block.querySelector('[data-as-scan-count]');
      const scannedIds=()=>[...section.querySelectorAll('[data-as-label][data-as-scanned]')].map(n=>n.dataset.asLabel);
      const update=()=>{const n=scannedIds().length;count.textContent=tr(`${n} من ${line.qty}`,`${n} of ${line.qty}`);input.disabled=n>=line.qty;block.classList.toggle('is-done',n>=line.qty);};
      const say=(text,bad)=>{msg.textContent=text;msg.classList.toggle('is-bad',!!bad);};
      input.addEventListener('keydown',event=>{
        if(event.key!=='Enter')return;event.preventDefault();event.stopPropagation();
        const code=normCode(input.value);input.value='';if(!code)return;
        const hit=(line.candidateUnits||[]).find(c=>[c.manualCode,c.barcode,c.unitId,'SU-'+c.unitId].some(v=>v&&normCode(v)===code));
        if(!hit)return say(tr('هذا الكود ليس من قطع هذا البند في الفاتورة.','This code is not one of this line’s pieces on the invoice.'),true);
        if(scannedIds().includes(hit.unitId))return say(tr('مُسحت هذه القطعة بالفعل.','This piece is already scanned.'),true);
        if(scannedIds().length>=line.qty)return say(tr('اكتمل عدد القطع لهذا البند.','All pieces of this line are scanned.'),true);
        block.insertAdjacentHTML('afterend',identityRowHtml(hit.unitId,{perPiece:false,code:hit.manualCode||hit.barcode,scanned:true}));
        const row=section.querySelector(`[data-as-label="${CSS.escape(hit.unitId)}"]`);bindIdentityRow(row);
        const mixed=section.querySelector('[data-as-condition]')?.value==='mixed';setSelectHidden(row.querySelector('[data-as-unit-condition]'),!mixed);enhanceReceive();
        row.querySelector('[data-as-unscan]').onclick=()=>{row.remove();update();say('');input.focus();};
        say(tr('تم التعرّف على القطعة.','Piece identified.'));update();if(!input.disabled)input.focus();
      });
      update();
    });
    dialog.querySelectorAll('[data-as-receipt-line]').forEach(line=>{if(!line.querySelector('[data-as-condition]'))return;line.querySelector('[data-as-condition]').onchange=()=>{const mixed=line.querySelector('[data-as-condition]').value==='mixed';line.querySelector('[data-as-damaged-qty]').hidden=!mixed;line.querySelector('[data-as-damaged-qty]').disabled=!mixed;line.querySelectorAll('[data-as-unit-condition]').forEach(select=>setSelectHidden(select,!mixed));enhanceReceive();};});
    el('form').onsubmit=async event=>{
      event.preventDefault();if(busy)return;
      const scanned=[...dialog.querySelectorAll('[data-as-scan-line]')].map(block=>{const section=block.closest('[data-as-receipt-line]');return{lineIndex:Number(block.dataset.asScanLine),unitIds:[...section.querySelectorAll('[data-as-label][data-as-scanned]')].map(n=>n.dataset.asLabel)};});
      for(const scan of scanned){const line=w.selectedLines.find(l=>l.lineIndex===scan.lineIndex),cond=dialog.querySelector(`[data-as-receipt-line="${scan.lineIndex}"] [data-as-condition]`)?.value;const need=cond==='مفقود'?0:line.qty;
        if(scan.unitIds.length!==need){dialog.querySelector(`[data-as-scan-line="${scan.lineIndex}"] [data-as-scan]`)?.focus();message(tr(`امسح كود كل قطعة مرتجعة من «${line.name||line.code}» (${scan.unitIds.length} من ${need}).`,`Scan every returned piece of «${line.name||line.code}» (${scan.unitIds.length} of ${need}).`));return;}}
      const identities=[...dialog.querySelectorAll('[data-as-label]')].map(label=>({unitId:label.dataset.asLabel,labelState:label.querySelector('[data-as-label-state]').value,condition:label.closest('[data-as-receipt-line]').querySelector('[data-as-condition]')?.value==='مفقود'?'مفقود':label.querySelector('[data-as-unit-condition]').value,labelAttached:label.querySelector('input').checked,printOperationKey:label.dataset.printOperationKey}));
      if(identities.some(l=>l.condition!=='مفقود'&&(!l.labelState||!l.labelAttached||l.labelState==='reprinted'&&!l.printOperationKey))){message(tr('راجع كل هوية وأكّد لصق الملصق.','Review each identity and confirm label attachment.'));return;}
      // A line whose every piece has an identity is inspected piece by piece; the line's condition follows.
      if([...dialog.querySelectorAll('[data-as-unit-condition]')].some(select=>!select.hidden&&!select.value)){message(tr('حدد حالة كل قطعة: سليمة أو تالفة.','Set each piece as sound or damaged.'));return;}
      const items=[...dialog.querySelectorAll('[data-as-receipt-line]')].map(line=>{
        const lineIndex=Number(line.dataset.asReceiptLine),pick=line.querySelector('[data-as-condition]');
        if(pick)return{lineIndex,condition:pick.value,damagedQty:Number(line.querySelector('[data-as-damaged-qty]').value)};
        const states=[...line.querySelectorAll('[data-as-unit-condition]')].map(select=>select.value),damaged=states.filter(v=>v==='تالف').length,lost=states.filter(v=>v==='مفقود').length;
        if(lost)return{lineIndex,condition:lost===states.length?'مفقود':'mixed',damagedQty:damaged,lostQty:lost};
        return{lineIndex,condition:damaged===0?'سليم':damaged===states.length?'تالف':'mixed',damagedQty:damaged};
      });
      setBusy(true);try{const result=await post('receive',row._id,{items,identities,scanned:scanned.filter(x=>x.unitIds.length),physicalPossessionConfirmed:true});await savedStep(result,row._id);message(tr('تم استلام القطع وتسجيل الفحص وحركة المخزن.','Items received; inspection and inventory movements recorded.'),false);}catch(error){message(error.message);}finally{setBusy(false);}
    };
  }
  async function printIdentity(label,sizeId) {
    if(busy)return;const popup=window.open('','_blank','width=850,height=750');if(!popup){message(tr('اسمح للمتصفح بفتح نافذة الطباعة.','Allow the print window to open.'));return;}
    setBusy(true);
    try{
      const helpers=window.InventoryUnitLabels;
      if(!helpers)throw new Error(tr('تعذر تحميل أدوات الطباعة. حدّث الصفحة وأعد المحاولة.','Print tools unavailable. Refresh the page and retry.'));
      // Receipt printing can be opened before the barcode workspace has loaded its configuration.
      const config=await api('/inventory-units/config');
      if(!Array.isArray(config?.labelSizes)||config.symbology&&config.symbology!=='QR'||!config.labelSizes.some(size=>size.id===sizeId))throw new Error(tr('مقاس الملصق غير متاح. حدّث الصفحة وأعد المحاولة.','Label size unavailable. Refresh the page and retry.'));
      const unitId=label.dataset.asLabel,operationKey=label.dataset.printSize===sizeId&&label.dataset.printOperationKey||key();label.dataset.printOperationKey=operationKey;label.dataset.printSize=sizeId;
      const apiBody={unitIds:[unitId],sizeId,operationKey,allowReprint:true,reason:'After-sales physical receipt: reprint obscured identity'};
      const batch=helpers.validateBatch(await api('/inventory-units/labels/requests',{method:'POST',body:JSON.stringify(apiBody)}),[unitId],sizeId,config),s=batch.size;
      popup.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>SOULIA</title><link rel="stylesheet" href="${location.origin}/inventory-units.css"><style>@page{size:${s.widthMm}mm ${s.heightMm}mm;margin:0}html,body{margin:0;padding:0;width:${s.widthMm}mm;background:white}.iu-label{margin:0!important;transform:none!important}</style></head><body>${batch.labels.map(l=>helpers.labelHtml(l,s)).join('')}</body></html>`);popup.document.close();
      await new Promise((resolve,reject)=>{const css=popup.document.querySelector('link'),timer=setTimeout(()=>reject(new Error(tr('تعذر تحميل تنسيق الطباعة','Print stylesheet timed out'))),15000);const done=()=>{clearTimeout(timer);resolve();};if(css.sheet)done();else{css.onload=done;css.onerror=()=>{clearTimeout(timer);reject(new Error('Print stylesheet unavailable'));};}});
      await helpers.waitForLayout(popup.document);popup.focus();popup.print();message(tr('الصق الملصق ثم أكّد الهوية في النموذج.','Attach the printed label and confirm it in the form.'),false);
    }catch(error){if(!popup.closed)popup.close();message(error.message);}finally{setBusy(false);}
  }
  function settle(row) {
    const w=row.workflow,options=[];
    if(w.receivedAt&&(row.requestKind==='return'||w.replacementDeliveredAt)&&w.quote.refundDue&&!w.refund)options.push(['refund',tr('رد مستحق العميل','Refund customer')+' — '+amount(w.quote.refundDue)]);
    // ⚠ Through Bosta the difference is the exchange shipment's COD: Bosta collects it and pays it in its
    //   transfer, so it is settled in «تسوية بوسطة», never booked into a vault as cash in hand.
    if(w.fulfillmentChannel==='direct'&&w.replacementDeliveredAt&&exchangeDueNow(row)>0&&!w.collection)options.push(['collection',tr('استلام فرق العميل مباشرة','Receive customer difference directly')+' — '+amount(exchangeDueNow(row))]);
    if(w.overpayment&&!w.overpayment.refunded&&(w.carrierSettlement||!w.shipment))options.push(['overpayment',tr('رد المبلغ الزائد للعميل','Refund the overpayment')+' — '+amount(w.overpayment.amount)]);
    if(w.fulfillmentChannel!=='direct'&&w.receivedAt&&(row.requestKind==='return'||w.replacementDeliveredAt)&&!w.carrierSettlement)options.push(['carrier',tr('تسوية بوسطة: التحصيل والتكلفة','Bosta settlement: collection and cost')]);
    if(!options.length){
      const pending=[];
      if(!w.receivedAt)pending.push(tr('تسجيل استلام المرتجع وفحصه في المخزن.','Record warehouse receipt and inspection.'));
      if(row.requestKind==='exchange'&&!w.replacementDeliveredAt)pending.push(tr('تأكيد تسليم البديل للعميل من ملف الطلب.','Confirm replacement delivery in the case.'));
      show(tr('متابعة التسوية','Settlement progress'),w.ref,
        '<section class="as-card">'+caseStatement(row,{actions:false})+'</section><section class="as-next-step" data-as-settlement-wait><strong>'+
        (pending.length?tr('خطوات مطلوبة قبل التسوية','Required before settlement'):tr('لا توجد حركة مالية متاحة حاليًا','No financial action is currently available'))+
        '</strong>'+(pending.length?'<ul>'+pending.map(text=>'<li>'+text+'</li>').join(''):'<p>'+tr('راجع التسويات المسجلة وحالة إغلاق الطلب من ملفه.','Review recorded settlements and case closure in its details.')+'</p>')+
        '</section><footer class="as-foot"><button class="btn btn-primary" type="button" data-as-back>'+tr('متابعة خطوات الطلب','Continue case workflow')+'</button></footer>');
      el('[data-as-back]').onclick=()=>open(row._id,true);return;
    }
    // The original sale was paid online (Paymob): a refund may be carried out in the Paymob dashboard and booked
    // from the Paymob vault («Paymob»), so the Paymob check counts it (paymob-payments bookSide).
    function paidOnlineOriginal(r){const tx=(typeof transactions!=='undefined'&&Array.isArray(transactions)?transactions:[]).find(x=>String(x._id)===String(r.originalTransactionId));return !!tx&&typeof _isPaymobPaidTx==='function'&&_isPaymobPaidTx(tx);}
    const bundledDue=(w.shipment?.bundled||[]).reduce((n,b)=>n+Number(b.cod||0),0),exchangeDue=w.collection?0:exchangeDueNow(row),includeDue=exchangeDue>0||bundledDue>0;
    show(row.requestKind==='exchange'?tr('تسوية الاستبدال: الفرق والشحن','Exchange settlement: difference and shipping'):tr('تسوية الاسترجاع ورد المبلغ','Return settlement and refund'),w.ref,`<form><section class="as-card">${caseStatement(row,{actions:false})}</section><label class="as-field">${tr('الحركة','Action')}<select name="kind">${options.map(([v,t])=>`<option value="${v}">${t}</option>`).join('')}</select></label><div data-as-carrier-fields><label class="as-field">${tr('تكلفة بوسطة الفعلية','Actual Bosta cost')}<input type="number" min="0" step="0.01" name="actualCost" value="0"><small class="as-muted" data-as-cost-source></small></label>${includeDue?`<label class="as-check"><input type="checkbox" name="includesCollection" checked disabled>${bundledDue>0?tr('التحويل يتضمن ما حصّلته بوسطة من العميل: فرق الاستبدال والطلبات المضمومة','Transfer includes what Bosta collected: the exchange difference and the added orders')+' (<bdi>'+amount(exchangeDue+bundledDue)+'</bdi>)':tr('التحويل يتضمن فرق العميل الذي حصّلته بوسطة','Transfer includes the customer difference Bosta collected')+' (<bdi>'+amount(exchangeDue)+'</bdi>)'}</label>`:''}<div class="as-banner" data-as-net></div></div><div class="as-two"><label class="as-field">${tr('الخزنة','Vault')}<select name="method">${['كاش','فودافون كاش','Instapay','تحويل بنكي'].map(m=>`<option>${m}</option>`).join('')}${paidOnlineOriginal(row)&&options.some(o=>o[0]==='refund')?`<option value="Paymob">${tr('Paymob — الرد من لوحة Paymob','Paymob — refunded in the Paymob dashboard')}</option>`:''}</select></label><label class="as-field">${tr('مرجع التحويل أو الدفع','Payment / transfer reference')}<input name="reference" required maxlength="150"></label></div><label class="as-check"><input type="checkbox" name="confirmed" required>${tr('تمت الحركة فعلًا، والمبلغ والخزنة والمرجع صحيحة.','The payment happened and the amount, vault and reference are correct.')}</label><footer class="as-foot"><button type="button" class="btn btn-outline" data-as-back>${tr('رجوع','Back')}</button><button type="submit" class="btn btn-primary" ${options.length?'':'disabled'}>${tr('تسجيل التسوية','Record settlement')}</button></footer></form>`);
    const form=el('form');const update=()=>{el('[data-as-carrier-fields]').hidden=form.elements.kind.value!=='carrier';const net=(form.elements.includesCollection?.checked?exchangeDue+bundledDue:0)-Number(form.elements.actualCost.value);el('[data-as-net]').textContent=tr('صافي حركة الخزنة: ','Net vault movement: ')+(net<0?tr('خروج ','Outflow '):tr('دخول ','Inflow '))+amount(Math.abs(net));};form.oninput=event=>{if(event?.target?.name==='actualCost')form.elements.actualCost.dataset.typed='1';update();};update();
    el('[data-as-back]').onclick=()=>open(row._id,true);
    if(options.some(o=>o[0]==='carrier')){
      const note=el('[data-as-cost-source]');note.textContent=tr('جارٍ قراءة تكلفة بوسطة الفعلية…','Reading Bosta’s actual cost…');
      api('/after-sales/'+encodeURIComponent(row._id)+'/bosta',{background:true}).then(facts=>{
        if(!form.isConnected)return;
        if(!facts?.available||facts.cost==null){note.textContent=facts?.error||tr('لم تُعرف تكلفة بوسطة بعد؛ اكتبها من كشف بوسطة.','Bosta’s cost is not known yet; enter it from the Bosta statement.');return;}
        if(!form.elements.actualCost.dataset.typed){form.elements.actualCost.value=facts.cost;update();}
        note.textContent=facts.costSource==='wallet'?tr('من محفظة بوسطة: ما خصمته بوسطة فعلًا.','From the Bosta wallet: what Bosta actually deducted.'):tr('من سجل الشحنة لدى بوسطة؛ قد تتغير حتى تخصمها بوسطة من المحفظة.','From Bosta’s shipment log; it can change until Bosta deducts it from the wallet.');
      }).catch(()=>{if(form.isConnected)note.textContent=tr('تعذّر الوصول إلى بوسطة؛ اكتب التكلفة من كشف بوسطة.','Bosta could not be reached; enter the cost from the Bosta statement.');});
    }
    form.onsubmit=async event=>{event.preventDefault();if(busy)return;setBusy(true);try{const result=await post('settle',row._id,{kind:form.elements.kind.value,method:form.elements.method.value,reference:form.elements.reference.value,actualCost:Number(form.elements.actualCost.value),includesCollection:!!form.elements.includesCollection,confirmed:true});await savedStep(result,row._id,['returns','transactions','vault']);message(tr('تم تسجيل التسوية المالية وربط قيد الخزنة بالطلب.','Settlement recorded and the vault entry linked to this case.'),false);}catch(error){message(error.message);}finally{setBusy(false);}};
  }
  async function list(invoiceId) {
    complaintOrigin=null;suspendedView=null;
    const version=show(tr('الاسترجاع والاستبدال','Returns and exchanges'),'',tr('جارٍ التحميل…','Loading…'));
    try{const rows=await api('/after-sales'+(invoiceId?'?invoiceId='+encodeURIComponent(invoiceId):''));if(version!==serial||!dialog.open)return;
      show(tr('الاسترجاع والاستبدال','Returns and exchanges'),tr('ملفات الطلبات والشحن والتسوية','Requests, shipments and settlements'),`<div class="as-actions" style="margin-bottom:14px"><button type="button" class="btn btn-outline" data-as-report>${tr('تقرير خدمة ما بعد البيع','After-sales report')}</button>${admin()?`<button type="button" class="btn btn-outline" data-as-policy>${tr('إعداد السياسة','Policy settings')}</button>`:''}</div><label class="as-field">${tr('بحث بالعميل أو الفاتورة أو البوليصة','Search customer, invoice or tracking number')}<input type="search" data-as-search></label><div data-as-list></div>`);
      const render=()=>{const q=el('[data-as-search]').value.toLowerCase();const filtered=rows.filter(r=>[r.client,r.phone,r.originalRef,r.workflow.ref,r.returnTxRef,r.workflow.replacementRef,r.workflow.shipment?.trackingNumber].join(' ').toLowerCase().includes(q));el('[data-as-list]').innerHTML=filtered.map(r=>`<article class="as-list-row"><div><strong>${esc(r.client)}</strong><div class="as-muted">#${esc(r.originalRef)} · ${r.requestKind==='exchange'?tr('استبدال','Exchange'):tr('استرجاع','Return')}</div></div><div><span class="as-badge">${stage(r.workflow.stage,r.requestKind)}</span><div class="as-muted">${date(r.createdAt)}</div>${shippingBadges({afterSales:{shipments:{current:{caseId:r._id,kind:r.requestKind,...r.workflow.shipment,status:r.workflow.shipment?.carrierStatus||'CREATED'}}}})}</div><button class="btn btn-outline" data-as-open="${esc(r._id)}">${tr('فتح الملف','Open case')}</button></article>`).join('')||`<div class="as-banner">${tr('لا توجد طلبات مطابقة.','No matching requests.')}</div>`;dialog.querySelectorAll('[data-as-open]').forEach(b=>b.onclick=()=>open(b.dataset.asOpen));};el('[data-as-search]').oninput=render;render();el('[data-as-report]').onclick=report;el('[data-as-policy]')?.addEventListener('click',policy);
    }catch(error){message(error.message);}
  }
  function reportStatus(row) {
    const shipment=row.workflow.shipment;
    let details='';
    if(shipment?.deliveryId){
      const meta=SouliaOrderStatus.resolve({bostaOrderId:shipment.deliveryId,bostaStatus:shipment.carrierStatus||'CREATED',shipCo:'Bosta',afterSales:{caseId:String(row._id),kind:row.requestKind,received:!!row.workflow?.receivedAt}},'transaction',tr('ar','en'));
      details=`<button type="button" class="as-report-shipment" data-as-open="${esc(row._id)}"><span class="as-report-shipment-label">${tr(row.requestKind==='exchange'?'شحنة استبدال':'سحب مرتجع',row.requestKind==='exchange'?'Exchange shipment':'Return collection')}</span>${SouliaOrderStatus.badge(meta)}${shipment.trackingNumber?`<bdi class="as-report-tracking" dir="ltr">${esc(shipment.trackingNumber)}</bdi>`:''}</button>`;
    }
    return `<div class="as-report-status"><span>${stage(row.workflow.stage,row.requestKind)}</span>${details}</div>`;
  }
  async function report() {
    complaintOrigin=null;suspendedView=null;
    show(tr('تقرير خدمة ما بعد البيع','After-sales report'),'',`<form class="as-two"><label class="as-field">${tr('من تاريخ','From')}<input type="date" name="from"></label><label class="as-field">${tr('إلى تاريخ','To')}<input type="date" name="to"></label><button class="btn btn-primary" type="submit">${tr('عرض التقرير','Run report')}</button><button class="btn btn-outline" type="button" data-as-export>${tr('تصدير CSV','Export CSV')}</button></form><div data-as-report-results style="margin-top:18px"></div>`);
    const form=el('form');let data;
    async function run(){try{const params=new URLSearchParams();if(form.elements.from.value)params.set('from',form.elements.from.value);if(form.elements.to.value)params.set('to',form.elements.to.value);data=await api('/after-sales/report?'+params);const s=data.summary;el('[data-as-report-results]').innerHTML=`<div class="as-kpis">${[[tr('طلبات مفتوحة','Open cases'),s.open],[tr('مكتملة','Completed'),s.closed],[tr('مبالغ مردودة','Refunded'),amount(s.refunded)],[tr('تكلفة شركة الشحن','Carrier cost'),amount(s.carrierCost)],[tr('مستحق للعميل','Pending refunds'),amount(s.refundPending)],[tr('متبقي للتحصيل','Pending collection'),amount(s.collectPending)],[tr('قيمة التالف','Damaged value'),amount(s.damagedValue)],[tr('استبدال / استرجاع','Exchange / return'),s.exchanges+' / '+s.returns]].map(([label,value])=>`<div class="as-kpi"><span>${label}</span><b>${value}</b></div>`).join('')}</div><div class="as-table-wrap as-report-table-wrap" tabindex="0" role="region" aria-labelledby="as-title"><table class="as-table as-report-table"><colgroup><col class="as-report-invoice-col"><col class="as-report-customer-col"><col class="as-report-status-col"><col span="3" class="as-report-money-col"></colgroup><thead><tr><th scope="col">${tr('الفاتورة','Invoice')}</th><th scope="col">${tr('العميل','Customer')}</th><th scope="col">${tr('الحالة','Status')}</th><th scope="col">${tr('قيمة المرتجع','Return credit')}</th><th scope="col">${tr('المبلغ المردود','Refund paid')}</th><th scope="col">${tr('تكلفة شركة الشحن','Carrier cost')}</th></tr></thead><tbody>${data.rows.map(r=>`<tr><td><button class="as-link" data-as-open="${esc(r._id)}">${esc(r.originalRef)}</button></td><td class="as-report-customer"><bdi>${esc(r.client)}</bdi></td><td>${reportStatus(r)}</td><td class="as-report-money"><bdi>${amount(r.total)}</bdi></td><td class="as-report-money"><bdi>${amount(r.workflow.refund?.amount)}</bdi></td><td class="as-report-money"><bdi>${amount(r.workflow.carrierSettlement?.cost)}</bdi></td></tr>`).join('')||`<tr><td colspan="6" class="as-report-empty">${tr('لا توجد طلبات في الفترة المحددة.','No cases in the selected period.')}</td></tr>`}</tbody></table></div>`;dialog.querySelectorAll('[data-as-open]').forEach(b=>b.onclick=()=>open(b.dataset.asOpen));}catch(error){message(error.message);}}
    form.onsubmit=e=>{e.preventDefault();void run();};el('[data-as-export]').onclick=()=>{if(!data)return;const cell=value=>'"'+String(value??'').replace(/"/g,'""').replace(/^[=+@-]/,"'")+'"';const rows=[['Case','Invoice','Customer','Kind','Stage','Tracking number','Shipping status','Return credit','Replacement','Customer fee','Refund paid','Collected','Carrier cost'],...data.rows.map(r=>[r.workflow.ref,r.originalRef,r.client,r.requestKind,r.workflow.stage,r.workflow.shipment?.trackingNumber||'',r.workflow.shipment?.carrierStatus||'',r.total,r.exchangeTotal,r.workflow.quote.customerFee,r.workflow.refund?.amount||0,r.workflow.collection?.amount||0,r.workflow.carrierSettlement?.cost||0])];const url=URL.createObjectURL(new Blob(['\uFEFF'+rows.map(row=>row.map(cell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download='after-sales.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};await run();
  }
  async function policy() {
    complaintOrigin=null;suspendedView=null;
    try{const p=await api('/after-sales/policy');show(tr('سياسة الاسترجاع والاستبدال','Returns and exchange policy'),tr('تُحفظ نسخة السياسة مع كل طلب','Each case keeps its policy version'),`<form data-as-policy-form><div class="as-two">${[['normalDays',tr('مهلة الإرجاع برغبة العميل (بالأيام)','Customer preference window, days')],['defectDays',tr('مهلة العيوب (بالأيام)','Defect window, days')],['exchangeFee',tr('رسوم الاستبدال الافتراضية','Default exchange cost')],['returnFee',tr('رسوم الاسترجاع الافتراضية','Default return cost')]].map(([name,label])=>`<label class="as-field">${label}<input type="number" min="0" step="${name.endsWith('Fee') ? '0.01' : '1'}" name="${name}" value="${p[name]}" required></label>`).join('')}</div><label class="as-check"><input type="checkbox" name="customerFeesEnabled" ${p.customerFeesEnabled?'checked':''}>${tr('تفعيل الرسوم على العميل عند الإرجاع أو الاستبدال برغبته، مع إمكانية تعديلها لكل طلب','Enable customer preference costs and manual edits per request, including direct handover')}</label><label class="as-field">${tr('الحالات التي تسمح برسوم العميل','Cases where customer fees apply')}<textarea name="feePolicyNote" rows="3" maxlength="1000">${esc(p.feePolicyNote)}</textarea></label><label class="as-field">${tr('معرّف موقع استلام المرتجعات لدى بوسطة','Bosta return business location ID')}<input name="businessLocationId" value="${esc(p.businessLocationId)}"></label><div class="as-banner">${tr('لا رسوم على العميل عند عيب الصناعة أو خطأ الشركة. تبدأ المهلة من تاريخ التسليم للعميل، وتُطبَّق الرسوم وفق هذه السياسة.','Defects and company errors have no customer fee. Eligibility begins at delivery; fees must follow the applicable policy.')}</div><footer class="as-foot"><button class="btn btn-primary" type="submit">${tr('حفظ السياسة','Save policy')}</button></footer></form>`);el('form').onsubmit=async event=>{event.preventDefault();setBusy(true);try{const f=event.target.elements,body={};for(const name of ['normalDays','defectDays','exchangeFee','returnFee'])body[name]=Number(f[name].value);Object.assign(body,{customerFeesEnabled:f.customerFeesEnabled.checked,feePolicyNote:f.feePolicyNote.value,businessLocationId:f.businessLocationId.value});await api('/after-sales/policy',{method:'POST',body:JSON.stringify(body)});message(tr('تم حفظ السياسة.','Policy saved.'),false);}catch(error){message(error.message);}finally{setBusy(false);}};}catch(error){message(error.message);}
  }
  async function printCase(row, printWindow) {
    const popup=printWindow||window.open('','_blank');if(!popup){message(tr('اسمح للمتصفح بفتح نافذة الطباعة.','Allow the print window.'));return;}
    const w=row.workflow, exchange=row.requestKind==='exchange', q=w.quote;
    const title=exchange?tr('فاتورة استبدال','Exchange invoice'):tr('فاتورة استرجاع','Return invoice');
    const money=value=>`<bdi dir="ltr">${esc(amount(value))}</bdi>`;
    const field=(label,value,ltr=false,wide=false)=>`<div class="field${wide?' wide-field':''}"><dt>${label}</dt><dd>${ltr?'<bdi dir="ltr">':''}${esc(value??'—')||'—'}${ltr?'</bdi>':''}</dd></div>`;
    const moneyRow=(label,value,highlight=false)=>`<div class="money-row${highlight?' total':''}"><span>${label}</span><strong>${money(value)}</strong></div>`;
    const itemsTable=(heading,items)=>{
      const rows=(items||[]).map((i,index)=>{
      const total=i.total!=null?Number(i.total):i.price!=null?Number(i.price)*Number(i.qty):null;
      const price=i.price!=null?Number(i.price):total!=null&&Number(i.qty)>0?total/Number(i.qty):null;
      return `<tr><td>${index+1}</td><td><strong>${esc(i.name||i.code||'—')}</strong>${i.code?` <small>· <bdi dir="ltr">${esc(i.code)}</bdi></small>`:''}${i.condition?` <small>· ${esc(i.condition==='سليم'?tr('سليم','Sound'):i.condition==='تالف'?tr('تالف','Damaged'):i.condition)}</small>`:''}</td><td class="number"><bdi>${esc(i.qty)}</bdi></td><td class="number">${price==null?'—':money(price)}</td><td class="number">${total==null?'—':money(total)}</td></tr>`;
      });
      const table=part=>`<table><colgroup><col style="width:6%"><col style="width:38%"><col style="width:8%"><col style="width:24%"><col style="width:24%"></colgroup><thead><tr><th>#</th><th>${tr('المنتج / الكود','Product / code')}</th><th class="number">${tr('الكمية','Qty')}</th><th class="number">${tr('سعر الوحدة','Unit price')}</th><th class="number">${tr('الإجمالي','Total')}</th></tr></thead><tbody>${part.join('')||`<tr><td colspan="5">${tr('لا توجد منتجات مسجلة','No items recorded')}</td></tr>`}</tbody></table>`;
      const middle=Math.ceil(rows.length/2);
      return `<section class="items"><h2>${heading} <span class="item-count">${tr('إجمالي القطع','Total quantity')}: ${(items||[]).reduce((sum,item)=>sum+Number(item.qty||0),0)}</span></h2>${rows.length>18?`<div class="item-columns">${table(rows.slice(0,middle))}${table(rows.slice(middle))}</div>`:table(rows)}</section>`;
    };
    const address={...(row.addressHint||{}),...(w.customerAddress||{})};
    const addressText=[address.firstLine,address.districtName||address.district,address.cityName||address.city].filter(Boolean).join(' · ');
    const refundPaid=Number(w.refund?.amount||0), collected=Number(w.collection?.amount||0);
    const balanceLabel=exchange&&q?.collectDue?tr('المتبقي للتحصيل من العميل','Remaining to collect'):tr('المتبقي للرد إلى العميل','Remaining customer refund');
    const balance=q?Math.max(0,exchange&&q.collectDue?Number(q.collectDue)-collected:Number(q.refundDue||0)-refundPaid):null;
    const paymentDetails=[['refund',tr('رد المبلغ','Refund')],['collection',tr('التحصيل','Collection')]].filter(([key])=>w[key]).map(([key,label])=>{
      const payment=w[key];
      return `<div class="payment-record"><strong>${label}</strong><span>${esc([payment.method,payment.reference,payment.at?date(payment.at):''].filter(Boolean).join(' · ')||'—')}</span></div>`;
    }).join('');
    const notes=[[tr('تفاصيل الطلب','Request details'),row.reasonDetails],[tr('سبب الرسوم','Fee basis'),w.feeBasis],[tr('إثبات التسليم','Delivery evidence'),w.deliveryEvidence]].filter(([,value])=>value);
    const sideBySide=exchange&&(row.items?.length||0)+(row.exchangeItems?.length||0)>18&&Math.max(row.items?.length||0,row.exchangeItems?.length||0)<=18;
    const shippingInfo=`<h2>${tr('الشحن والاستلام','Shipment and receipt')}</h2><dl style="margin:0">${field(tr('طريقة التنفيذ','Fulfillment'),w.fulfillmentChannel==='direct'?tr('استلام وتسليم مباشر','Direct handover'):row.returnShipCo||'Bosta')}${field(exchange?tr('بوليصة الاستبدال','Exchange waybill'):tr('بوليصة سحب المرتجع','Return collection waybill'),w.shipment?.trackingNumber||row.returnTrackingNumber,true)}${field(tr('استلام المخزن','Warehouse receipt'),date(w.receivedAt)+(w.receivedBy?' · '+w.receivedBy:''))}${exchange?field(tr('تسليم البديل','Replacement delivery'),date(w.replacementDeliveredAt)):''}${w.shipment?.carrierLabel||w.shipment?.status?field(tr('حالة الشحنة','Shipment status'),w.shipment.carrierLabel||w.shipment.status):''}</dl>${paymentDetails?`<section class="payment-details"><h2>${tr('حركات الدفع المسجلة','Recorded payments')}</h2>${paymentDetails}</section>`:''}${w.carrierSettlement?`<section class="carrier-settlement"><h2>${tr('تسوية شركة الشحن','Carrier settlement')}</h2>${moneyRow(tr('تكلفة شركة الشحن','Carrier cost'),w.carrierSettlement.cost)}<p class="note">${esc([w.carrierSettlement.method,w.carrierSettlement.reference,w.carrierSettlement.at?date(w.carrierSettlement.at):''].filter(Boolean).join(' · '))}</p></section>`:''}`;
    popup.document.write(`<!doctype html><html lang="${tr('ar','en')}" dir="${tr('rtl','ltr')}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)} - ${esc(w.ref)}</title><style>
      *{box-sizing:border-box}body{margin:0;background:#edf0f4;color:#172033;font:13px/1.65 Arial,Tahoma,sans-serif}.toolbar{max-width:794px;margin:18px auto;display:flex;justify-content:space-between;align-items:center;gap:12px;padding:0 16px;color:#526074}.toolbar button{border:0;border-radius:6px;background:#172033;color:white;padding:10px 24px;font:inherit;cursor:pointer}.sheet{max-width:794px;margin:0 auto 24px;background:white;padding:36px 40px;box-shadow:0 2px 16px #17203314}.invoice-head{display:flex;justify-content:space-between;gap:20px;align-items:flex-start;border-bottom:3px solid #172033;padding-bottom:20px}.brand{font-size:30px;letter-spacing:3px;font-weight:800;line-height:1.2}.eyebrow{font-size:11px;color:#526074;margin-top:8px}h1{font-size:23px;margin:0 0 6px;line-height:1.4}.document-title{text-align:end}.reference{font-size:13px}.status{display:inline-block;border:1px solid #c3cbd4;border-radius:4px;padding:3px 10px;margin-top:10px;font-size:11px}.details{display:grid;grid-template-columns:1fr 1fr;gap:8px 26px;margin:20px 0;padding:16px;border:1px solid #dce1e7;border-radius:6px}.field{min-width:0}dt{font-size:10px;color:#526074}dd{margin:2px 0 0;font-weight:600;overflow-wrap:anywhere}h2{font-size:14px;margin:0 0 10px}.items{margin:22px 0}table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:12px}th,td{padding:10px 8px;text-align:start;border-bottom:1px solid #dce1e7;overflow-wrap:anywhere;vertical-align:top}th{background:#f2f4f7;font-size:10px;color:#526074;border-top:1px solid #dce1e7}.number{text-align:end;font-variant-numeric:tabular-nums}small{display:block;font-size:10px;color:#526074;margin-top:3px}.settlement{display:grid;grid-template-columns:1fr 1.15fr;gap:24px;margin-top:24px;align-items:start}.shipping{border:1px solid #dce1e7;border-radius:6px;padding:14px}.shipping .field+.field{margin-top:10px}.money-row{display:flex;justify-content:space-between;gap:12px;padding:7px 0;border-bottom:1px solid #e6e9ee;font-size:12px}.money-row strong{white-space:nowrap;font-variant-numeric:tabular-nums}.total{border-top:2px solid #172033;border-bottom:2px solid #172033;margin-top:8px;padding:12px 0;font-size:13px}.paid{margin-top:12px}.balance{font-weight:bold;margin-top:8px}.note{color:#526074;font-size:10px;margin:14px 0 0;white-space:pre-line;overflow-wrap:anywhere}.invoice-footer{border-top:1px solid #dce1e7;margin-top:28px;padding-top:10px;display:flex;justify-content:space-between;gap:16px;font-size:10px;color:#526074}.invoice-footer bdi{flex-shrink:0}
      .print-preview{overflow:auto}.print-page{width:210mm;min-height:297mm;padding:10mm;margin:0 auto 24px;background:#fff;box-shadow:0 2px 16px #17203314}.sheet{width:190mm;max-width:none;margin:0 auto;padding:0;box-shadow:none;font-size:11px;line-height:1.4}.invoice-head{padding-bottom:10px;border-bottom-width:2px;gap:12px}.brand{font-size:27px}.eyebrow{font-size:9px;margin-top:4px}h1{font-size:21px;margin-bottom:3px}.reference{font-size:11px}.status{margin-top:5px;padding:2px 8px;font-size:10px}.details{grid-template-columns:repeat(3,minmax(0,1fr));gap:7px 14px;margin:12px 0;padding:10px;border-radius:4px}.wide-field{grid-column:span 2}dt{font-size:9px}dd{font-size:11px;margin-top:1px}.items{margin:12px 0}h2{font-size:12px;margin:0 0 6px}.items h2{display:flex;align-items:baseline;justify-content:space-between;gap:10px}.item-count{font-size:9px;font-weight:400;color:#526074}table{font-size:10.5px}th,td{padding:5px 5px}th{font-size:9px}td small{display:inline;font-size:9px;margin:0 0 0 5px}.item-columns,.item-tables.side-by-side{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;align-items:start}.item-columns table,.side-by-side table{font-size:9px}.item-columns th,.side-by-side th{font-size:8px}.item-columns th,.item-columns td,.side-by-side th,.side-by-side td{padding:3px}.side-by-side .items{min-width:0}.settlement{grid-template-columns:1fr 1.1fr;gap:16px;margin-top:12px}.shipping{padding:10px;border-radius:4px}.shipping dl{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px 10px}.shipping .field+.field{margin:0}.money-row{font-size:10.5px;padding:4px 0;gap:10px}.total{font-size:11px;margin-top:5px;padding:6px 0;border-width:1px}.paid{margin-top:6px}.balance{margin-top:4px}.note{font-size:9px;margin-top:8px}.payment-record{margin-top:6px;padding-top:6px;border-top:1px solid #dce1e7;font-size:9px;overflow-wrap:anywhere}.payment-record strong,.payment-record span{display:block}.invoice-notes{margin-top:10px;padding:8px 10px;border:1px solid #dce1e7;border-radius:4px;font-size:10px;overflow-wrap:anywhere;white-space:pre-line}.invoice-notes p{margin:3px 0}.invoice-footer{margin-top:12px;padding-top:7px;font-size:9px;gap:12px}.print-signatures{display:flex;justify-content:space-between;gap:20px;margin-top:18px;font-size:10px}.print-signatures span{flex:1;border-top:1px solid #c3cbd4;padding-top:5px}
      @page{size:A4 portrait;margin:10mm} @media print{html,body{background:#fff}.toolbar{display:none}.print-preview{overflow:visible}.print-page{width:190mm;min-height:0;margin:0;padding:0;box-shadow:none}.sheet{margin:0 auto}thead{display:table-header-group}tr,.invoice-head,.details,.settlement,.invoice-footer,.invoice-notes,.print-signatures{break-inside:avoid}h2{break-after:avoid}th{print-color-adjust:exact;-webkit-print-color-adjust:exact}}@media screen and (max-width:600px){.toolbar{font-size:11px}.toolbar button{padding:8px 12px}.print-page{margin-inline:0}}
      .payment-details,.carrier-settlement{margin-top:10px}
    </style></head><body><div class="toolbar"><span>${tr('ورقة واحدة · A4','One page · A4')}</span><button type="button" id="print-invoice">${tr('طباعة / حفظ PDF','Print / Save PDF')}</button></div><div class="print-preview"><main class="print-page"><article class="sheet"><header class="invoice-head"><div><div class="brand" dir="ltr">SOULIA</div><div class="eyebrow">${tr('خدمة ما بعد البيع','AFTER-SALES SERVICE')}</div></div><div class="document-title"><h1>${title}</h1><div class="reference"><bdi dir="ltr">${esc(w.ref)}</bdi></div><span class="status">${esc(stage(w.stage,row.requestKind))}</span></div></header>
      <dl class="details">${field(tr('العميل','Customer'),address.customerName||row.client)}${field(tr('رقم الهاتف','Phone'),address.phone||row.phone,true)}${field(tr('تاريخ الطلب','Request date'),date(row.createdAt))}${field(tr('الفاتورة الأصلية','Original invoice'),row.originalRef?'#'+row.originalRef:'',true)}${exchange&&w.replacementRef?field(tr('فاتورة البديل','Replacement invoice'),'#'+w.replacementRef,true):''}${row.returnTxRef?field(tr('فاتورة المرتجع','Return invoice'),'#'+row.returnTxRef,true):''}${field(tr('سبب الطلب','Request reason'),reasonLabel(row.reason))}${addressText?field(tr('عنوان العميل','Customer address'),addressText,false,true):''}${row.requestedBy?field(tr('مسجل الطلب','Requested by'),row.requestedBy):''}${w.approvedBy?field(tr('الاعتماد','Approval'),w.approvedBy+' · '+date(w.approvedAt)):''}</dl>
      <div class="item-tables${sideBySide?' side-by-side':''}">${itemsTable(tr('المنتجات المرتجعة','Returned items'),row.items)}${exchange?itemsTable(tr('المنتجات البديلة','Replacement items'),row.exchangeItems):''}</div>
      <div class="settlement"><section class="shipping">${shippingInfo}</section><section class="financial"><h2>${tr('الملخص المالي','Financial summary')}</h2>${q?`${moneyRow(tr('قيمة القطع المرتجعة','Returned items value'),q.credit)}${exchange?moneyRow(tr('قيمة البديل','Replacement value'),q.replacement):''}${moneyRow(exchange?tr('رسوم الاستبدال','Exchange cost'):tr('رسوم الاسترجاع (تُخصم من المبلغ)','Return cost deduction'),q.customerFee)}${moneyRow(exchange?(q.collectDue?tr('فرق مطلوب من العميل','Difference to collect'):q.refundDue?tr('فرق يُرد للعميل','Difference to refund'):tr('استبدال بدون فرق','Exchange with no difference')):tr('صافي المبلغ المستحق للعميل','Net customer refund'),q.collectDue||q.refundDue,true)}`:`<p>${tr('لم يُحسب المبلغ بعد','Amount not calculated yet')}</p>`}<div class="paid">${moneyRow(tr('المدفوع فعليًا للعميل','Refund actually paid'),refundPaid)}${exchange?moneyRow(tr('التحصيل الفعلي','Actually collected'),collected):''}${balance!=null?`<div class="balance">${moneyRow(balanceLabel,balance)}</div>`:''}</div><p class="note">${tr('المبالغ المستحقة حسب الطلب؛ المدفوع والمحصّل حسب التسويات المسجلة.','Amounts due reflect the case quote; paid and collected amounts reflect recorded settlements.')}</p></section></div>
      ${notes.length?`<section class="invoice-notes">${notes.map(([label,value])=>`<p><strong>${label}: </strong>${esc(value)}</p>`).join('')}</section>`:''}
      <div class="print-signatures"><span>${tr('توقيع العميل','Customer signature')}</span><span>${tr('مسؤول الاستلام / التسليم','Receipt / delivery officer')}</span></div><footer class="invoice-footer"><span>${tr('مستند خدمة ما بعد البيع مرتبط بالفاتورة الأصلية.','After-sales document linked to the original invoice.')}</span><bdi dir="ltr">${esc(w.ref)}</bdi></footer></article></main></div></body></html>`);
    popup.document.close();
    // CSS uses the same 190 mm content width in preview and print. Fit all content
    // inside the 277 mm A4 printable height, including notes and final balances.
    const fitPage=()=>{
      if(popup.closed)return;
      const sheet=popup.document.querySelector('.sheet');
      const applyScale=scale=>{sheet.style.zoom=String(scale);sheet.style.width=(190/scale)+'mm';};
      applyScale(1);
      const available=277*96/25.4-4;
      let scale=1;
      if(sheet.getBoundingClientRect().height>available){
        let low=.001,high=1;
        for(let attempt=0;attempt<12;attempt++){
          const candidate=(low+high)/2;applyScale(candidate);
          if(sheet.getBoundingClientRect().height<=available)low=candidate;else high=candidate;
        }
        scale=Math.floor(low*1000)/1000;applyScale(scale);
      }
      // Font rounding at a fractional zoom can wrap an extra line. Measure the
      // rendered result as well, rather than relying on the initial ratio alone.
      for(let attempt=0;attempt<8&&sheet.getBoundingClientRect().height>available;attempt++){
        scale=Math.max(.001,Math.floor(scale*available/sheet.getBoundingClientRect().height*995)/1000);
        applyScale(scale);
      }
      sheet.dataset.printScale=String(scale);
    };
    popup.addEventListener('beforeprint',fitPage);
    popup.document.getElementById('print-invoice').onclick=()=>{fitPage();popup.print();};
    await popup.document.fonts?.ready;
    if(popup.closed)return;
    popup.requestAnimationFrame(()=>popup.requestAnimationFrame(()=>{if(!popup.closed){fitPage();popup.focus();popup.print();}}));
  }
  function timeline(tx) {
    const groups=new Map();
    for(const event of tx.afterSalesEvents||[]){if(!groups.has(event.caseId))groups.set(event.caseId,[]);groups.get(event.caseId).push(event);}
    if(!groups.size)return '';
    return '<section class="as-invoice-timeline" dir="'+tr('rtl','ltr')+'"><h3>'+tr('مسار الاسترجاع والاستبدال','Return and exchange timeline')+'</h3>'+[...groups].map(([caseId,events])=>{
      const rows=events.slice().sort((a,b)=>new Date(a.at)-new Date(b.at)),last=rows[rows.length-1];
      const shipment=tx.afterSales?.shipments?.[caseId],kind=shipment?.kind||(rows.some(e=>e.replacementRef)?'exchange':'return');
      const currentStage=[...rows].reverse().find(e=>e.stage)?.stage;
      return '<article class="as-case-path"><header class="as-case-path-head"><div><strong>'+tr(kind==='exchange'?'طلب استبدال':'طلب استرجاع',kind==='exchange'?'Exchange case':'Return case')+' <bdi dir="ltr">'+esc(last.caseRef)+'</bdi></strong><p>'+tr('الفاتورة الأصلية','Original invoice')+' <bdi dir="ltr">#'+esc(last.originalRef)+'</bdi>'+(last.replacementRef?' · '+tr('البديل','Replacement')+' <bdi dir="ltr">#'+esc(last.replacementRef)+'</bdi>':'')+(last.returnRef?' · '+tr('المرتجع','Return')+' <bdi dir="ltr">#'+esc(last.returnRef)+'</bdi>':'')+'</p></div><button type="button" class="btn btn-outline btn-sm" onclick="AfterSales.open(&quot;'+esc(caseId)+'&quot;)">'+tr('متابعة الطلب','View case workflow')+'</button></header>'+
        (currentStage?'<p class="as-path-status">'+tr('حالة العملية','Case status')+': <strong>'+esc(stage(currentStage,kind))+'</strong></p>':'')+
        shippingBadges({afterSales:{shipments:shipment?{[caseId]:shipment}:{}}})+
        '<ol class="as-history as-path-events">'+rows.map((h,i)=>'<li class="'+(i===rows.length-1?'is-latest':'')+'"><span class="as-event-dot" aria-hidden="true">'+(i+1)+'</span><div class="as-event-content"><strong>'+esc(actionLabel(h.action))+'</strong><time>'+date(h.at)+' · '+esc(h.by||'')+'</time>'+(h.note?'<p>'+esc(h.note)+'</p>':'')+'</div></li>').join('')+'</ol></article>';
    }).join('')+'</section>';
  }
  function ledgerDetails(row) {
    const caseId=row.afterSalesId;if(!caseId)return '';
    const v=row.afterSales;
    return '<section class="as-card"><button class="btn btn-outline btn-sm" onclick="AfterSales.open(&quot;'+esc(caseId)+'&quot;)">'+tr('فتح ملف الاسترجاع / الاستبدال','Open return / exchange case')+' '+esc(v?.caseRef||row.afterSalesRef||'')+'</button><p>'+tr('الفاتورة الأصلية','Original invoice')+' #'+esc(v?.originalRef||row.originalInvoiceRef||'')+'</p>'+(v?'<p>'+tr('التحصيل الفعلي','Gross collection')+': '+amount(v.grossCollection)+' · '+tr('تكلفة الشحن','Carrier cost')+': '+amount(v.carrierCost)+' · '+tr('صافي حركة الخزنة','Net cash movement')+': '+amount(v.net)+'</p><p>'+tr('تسوية رصيد غير نقدية','Non-cash credit transfer')+': '+amount(v.creditApplied)+' · '+tr('مرجع الدفع','Payment reference')+': '+esc(v.paymentReference)+'</p>':'<p>'+tr('حركة القطع الفعلية (+ استلام / − خروج)','Physical pieces (+ receipt / − dispatch)')+': '+Number(row.physicalQty||0)+' · '+tr('معزول تالف','Quarantined damaged')+': '+Number(row.quarantinedQty||0)+' · '+tr('تغير الرصيد المتاح','Available stock change')+': '+Number(row.qtyDelta||0)+'</p>')+'</section>';
  }
  function invoiceNotes(tx) {
    const notes=String(tx?.notes||''), ref=tx?.afterSales?.caseRef, id=tx?.afterSales?.caseId;
    if(!ref||!id)return esc(notes);
    const link=`<button type="button" class="as-link" style="font:inherit;padding:0;white-space:nowrap" data-as-case-id="${esc(id)}" onclick="AfterSales.open(this.dataset.asCaseId)" title="${esc(tr('فتح ملف الاسترجاع / الاستبدال','Open return / exchange case'))}"><bdi dir="ltr">${esc(ref)}</bdi></button>`;
    return notes.split(ref).map(esc).join(link);
  }
  function bundleNotice(tx) {
    const b=tx?.afterSalesBundle;if(!b?.caseId)return '';
    const state=b.collection?tr('حُصِّل متبقيه مع تسوية بوسطة','its remaining was collected in the Bosta settlement'):b.shipmentPending?tr('تحصّل بوسطة متبقيه مع الشحنة','Bosta collects its remaining with the shipment'):tr('يُشحن ويُحصَّل متبقيه مع البديل','it ships and is collected with the replacement');
    return `<div class="as-banner as-bundle-notice" dir="${tr('rtl','ltr')}">${operationIcon('exchange')}<span>${tr('يُشحن هذا الطلب مع شحنة الاستبدال','This order ships inside exchange shipment')} <bdi dir="ltr">${esc(b.caseRef||'')}</bdi> · ${state}</span><button type="button" class="as-link" data-as-case-id="${esc(b.caseId)}" onclick="AfterSales.open(this.dataset.asCaseId)">${tr('فتح ملف الاستبدال','Open exchange case')}</button></div>`;
  }
  function invoiceActions(tx) {
    if(!tx?._id||tx.type!=='مبيعات'&&!tx.afterSales?.caseId||!allowed('transaction')&&!allowed('movements'))return '';
    const original=tx.afterSales?.originalTransactionId||tx._id;
    const linked=!!tx.afterSales?.caseId;
    const role=tx.afterSales?.role==='return'?tr('فاتورة مرتجع','Return invoice'):tr('فاتورة بديل','Replacement invoice');
    return bundleNotice(tx)+`<section class="as-invoice-section" dir="${tr('rtl','ltr')}"><div class="as-invoice-tools"><small>${linked?`${role} · ${tr('مرتبطة بملف','Linked to case')} <bdi dir="ltr">${esc(tx.afterSales.caseRef||'')}</bdi>`:tr('الاسترجاع والاستبدال والشحن والتسويات المرتبطة بالفاتورة','Returns, replacements, shipments and settlements linked to this invoice')}</small><div class="as-invoice-buttons">${tx.type==='مبيعات'&&!tx.cancelled&&allowed('transaction')&&(tx.deliveredAt||tx.pickupStatus==='Delivered'||tx.bostaStatus==='DELIVERED')?`<button type="button" class="btn btn-outline btn-sm" onclick="AfterSales.fromInvoice('${esc(tx._id)}','${esc(String(tx.ref||'').replace(/'/g,''))}')">${tr('طلب استرجاع / استبدال','Return / exchange request')}</button>`:''}<button type="button" class="btn btn-outline btn-sm" onclick="AfterSales.list('${esc(original)}')">${tr('الطلبات المرتبطة','Related cases')}</button>${linked?`<button type="button" class="btn btn-primary btn-sm" onclick="AfterSales.open('${esc(tx.afterSales.caseId)}')">${tr('فتح ملف الاسترجاع / الاستبدال','Open return / exchange case')}</button>`:''}</div></div>${linked?`<div class="as-banner">${tr('تُدار الأصناف والمبالغ وحركة المخزون والخزنة من ملف الاسترجاع أو الاستبدال المرتبط.','Items, amounts, inventory and vault movements are managed from the linked return or exchange case.')}</div>`:''}${timeline(tx)}</section>`;
  }
  /* Returns and exchanges have their own page under Customer Service (Dec 6, 2026). The Movements button is
     gone; Reports and Settings keep a link that opens the page on its report / policy tab. */
  function mountLaunchers() {
    for(const [page,permission] of [['reports','reports'],['settings','settings']]){
      const host=document.getElementById('page-'+page);if(!host||host.querySelector('[data-as-launcher]')||!allowed(permission))continue;
      const bar=document.createElement('div');bar.className='as-launcher';bar.dataset.asLauncher='1';const button=document.createElement('button');button.className='btn btn-outline';button.type='button';button.textContent=page==='reports'?tr('تقرير الاسترجاع والاستبدال','Returns and exchange report'):tr('سياسة خدمة ما بعد البيع','After-sales policy');button.onclick=()=>{const tab=page==='reports'?'report':'policy';if(window.AfterSalesPage)window.AfterSalesPage.go(tab);else{surface='dialog';(tab==='report'?report:policy)();}};button.title=button.textContent;bar.appendChild(button);const header=page==='reports'?host.querySelector('#rep-export-actions'):null;if(header)header.appendChild(bar);else host.prepend(bar);
    }
  }
  /* The approval decision (Dec 5, 2026): approve / reject / cancel in ONE small window — from the approvals page or
     the case window. It used to open the case, then replace it with a note form, then reload the case
     (3 clicks, 2 windows, 3 loads). Same POST, same operation key, same server rules. */
  let decideDialog=null,deciding=false,decideSettle=null;
  // One settle function per open decision. ⚠ Settled by the dismiss paths themselves, never by the dialog's
  // `close` event: the window is reused and that event can arrive after the NEXT decision opened.
  const settleDecision=value=>{const settle=decideSettle;decideSettle=null;settle?.(value);};
  // One window at a time (owner, Dec 6): the window the decision was opened from — the case file or the
  // approvals request window — steps out while the decision window is up. Dismissing brings it back;
  // a decision taken from the approvals window closes it (the request is decided, nothing left to read there).
  let decideHost=null;
  function hideDecideHost(){const appr=document.getElementById('appr-win');decideHost=dialog?.open?dialog:(appr?.classList.contains('is-on')?appr:null);decideHost?.classList.add('as-behind');}
  function showDecideHost(){decideHost?.classList.remove('as-behind');decideHost=null;}
  function releaseDecideHost(){const host=decideHost;showDecideHost();if(host?.id==='appr-win'&&typeof closeApprWindow==='function')closeApprWindow();}
  const notify=(text,error=false)=>typeof toast==='function'?toast(text,error):undefined;
  function decideRow(id){
    if(String(activeCase?._id)===String(id))return activeCase;
    return (typeof returnRequests!=='undefined'&&Array.isArray(returnRequests)?returnRequests:[]).find(r=>String(r._id)===String(id))||null;
  }
  const lineText=items=>(items||[]).map(i=>`${esc(i.name||i.code)} <bdi>× ${esc(i.qty)}</bdi>`).join(' · ');
  function decideMoney(row){
    const q=row.workflow.quote||{},exchange=row.requestKind==='exchange',rows=[];
    if(exchange)rows.push(q.collectDue?[tr('فرق مطلوب من العميل','Difference to collect'),amount(q.collectDue)]:q.refundDue?[tr('فرق يُرد للعميل','Difference to refund'),amount(q.refundDue)]:[tr('فرق السعر','Price difference'),tr('بدون فرق','None')]);
    else rows.push([tr('المستحق للعميل بعد الاستلام','Refund due after receipt'),amount(q.refundDue)]);
    if(Number(q.customerFee)>0)rows.push([tr('رسوم على العميل','Customer fee'),amount(q.customerFee)]);
    // The discount on the replacement (owner, Dec 6, 2026): its amount, the codes, and whether the manager code was given.
    const disc=row.workflow.discount;
    if(exchange&&Number(q.discount)>0)rows.push([tr('خصم على البديل','Discount on the replacement')+discountMark(q.discount,q.replacement,(disc?.codes||[]).map(c=>c.code)),'− '+amount(q.discount)]);
    const usual=feeAboveUsual(q.customerFee,row.workflow.policy,row.requestKind);
    return rows.map(([k,v])=>`<div><span>${k}</span><b><bdi>${v}</bdi></b></div>`).join('')+(usual!==null?`<p class="as-fee-warn" data-as-decide-fee-warn>${feeWarnText(q.customerFee,usual)}</p>`:'');
  }
  /** A deposit sent with the exchange request (owner, Dec 6, 2026): shown to the manager with its image; approved with
   *  the request by default, or refused alone with a reason. Rejecting the request rejects it too. */
  function decideAdvanceHtml(row, mode){
    const a=row.workflow?.advanceRequest;
    if(!a||a.status!=='held'||row.requestKind!=='exchange')return '';
    const how=a.kind==='noimage'?tr('بدون صورة تحويل','No transfer image')+(a.reason?' · '+esc(a.reason):''):tr('إيصال تحويل','Transfer receipt');
    const who=a.submittedBy?' · '+tr('رفعه','by')+' '+esc(a.submittedBy):'';
    const left=Math.max(0,Number(row.workflow.quote?.collectDue||0)-Number(a.amount||0));
    const head=`<div class="as-decide-adv-head"><span>${tr('عربون مرفق بالطلب','Deposit sent with the request')}</span><b><bdi>${amount(a.amount)}</bdi></b></div><p class="as-muted">${esc(typeof _payMethodLabel==='function'?_payMethodLabel(a.method):a.method||'')} · ${how}${who}</p>${a.kind==='image'?`<button type="button" class="as-link" data-as-adv-image="${esc(a.id)}">${tr('عرض صورة التحويل','View the transfer image')}</button>`:''}`;
    if(mode!=='approve')return `<div class="as-decide-adv is-off">${head}<p class="as-decide-adv-note">${tr('يُرفض العربون مع الطلب، ولا تتحرك الخزنة.','The deposit is rejected with the request; the vault does not move.')}</p></div>`;
    return `<div class="as-decide-adv">${head}<label class="as-check as-decide-adv-pick"><input type="checkbox" name="approveAdvance" checked><span>${tr(`اعتماد العربون مع الطلب — يُسجَّل في الخزنة، ويبقى على العميل ${amount(left)}`,`Approve the deposit with the request — it is booked to the vault; ${amount(left)} stays due`)}</span></label><label class="as-field" data-as-adv-why hidden>${tr('سبب رفض العربون','Why the deposit is refused')}<textarea name="advanceNote" rows="2" maxlength="300"></textarea></label></div>`;
  }
  async function decide(id, mode='approve') {
    if(!admin()||deciding||busy)return false;
    let row=decideRow(id);
    if(!row?.workflow?.quote){try{row=await api('/after-sales/'+encodeURIComponent(id));}catch(error){notify(error.message,true);return false;}}
    const w=row.workflow,exchange=row.requestKind==='exchange';
    if(mode==='approve'||mode==='reject'){
      if(w.stage!=='requested'){notify(tr('اتُّخذ قرار هذا الطلب بالفعل.','This request has already been decided.'),true);void refresh(['returns']);return false;}
    }
    const review=mode==='approve'&&!!w.requiresReview;
    const kindWord=exchange?tr('الاستبدال','exchange'):tr('الاسترجاع','return');
    const copy={
      approve:{title:exchange?tr('اعتماد طلب الاستبدال','Approve exchange request'):tr('اعتماد طلب الاسترجاع','Approve return request'),
        effect:exchange?tr('يُنشأ طلب البديل ويظهر في شاشة التجهيز. سحب القطعة المرتجعة وتسوية الفرق خطوات لاحقة في ملف الطلب.','The replacement order is created and appears on the preparation board. Collecting the returned piece and settling the difference follow in the case.')
          :tr('يبدأ سحب المرتجع. يُرد المبلغ للعميل بعد استلام القطع وفحصها.','Collection of the return starts. The customer is refunded after the pieces are received and inspected.'),
        label:review?tr('سبب القبول خارج المهلة','Reason for accepting outside the policy'):tr('ملاحظة','Note'),
        button:exchange?tr('اعتماد الاستبدال','Approve exchange'):tr('اعتماد الاسترجاع','Approve return'),busy:tr('جارٍ الاعتماد…','Approving…'),done:tr('تم الاعتماد','Approved'),
        success:exchange?tr('تم اعتماد الاستبدال. طلب البديل بانتظار التجهيز في شاشة الطلبات.','Exchange approved. The replacement awaits preparation on the orders board.'):tr('تم اعتماد الاسترجاع. الخطوة التالية: سحب المرتجع.','Return approved. Next: collect the return.')},
      reject:{title:tr('رفض الطلب','Reject request'),effect:tr('يُغلق الطلب دون أي حركة في المخزون أو الخزنة.','The request is closed with no stock or vault movement.'),
        label:tr('سبب الرفض','Reason for rejection'),button:tr('رفض الطلب','Reject request'),busy:tr('جارٍ الرفض…','Rejecting…'),done:tr('تم الرفض','Rejected'),
        success:tr('تم رفض الطلب.','The request was rejected.')},
      cancel:{title:tr('إلغاء الطلب','Cancel request'),effect:w.replacementTxId?tr('يُغلق الطلب، وتُلغى فاتورة البديل','The case is closed and the replacement invoice')+` <bdi dir="ltr">#${esc(w.replacementRef||'')}</bdi> `+tr('ويعود رصيدها للمخزون.','is cancelled; its stock is restored.'):tr('يُغلق الطلب دون أي حركة في المخزون أو الخزنة.','The request is closed with no stock or vault movement.'),
        label:tr('سبب الإلغاء','Reason for cancelling'),button:tr('إلغاء الطلب','Cancel request'),busy:tr('جارٍ الإلغاء…','Cancelling…'),done:tr('تم الإلغاء','Cancelled'),
        success:tr('تم إلغاء الطلب.','The request was cancelled.')}
    }[mode];
    if(!copy)return false;
    const required=mode!=='approve'||review;
    const reviewText=review?(w.days==null?tr('لا يوجد تاريخ تسليم مسجّل لهذه الفاتورة.','This invoice has no recorded delivery date.'):tr(`مضى على التسليم ${daysAr(Number(w.days))}، والمهلة ${daysAr(Number(w.allowedDays))}.`,`${w.days} days since delivery; the policy allows ${w.allowedDays}.`)):'';
    if(!decideDialog){
      decideDialog=document.createElement('dialog');decideDialog.className='as-dialog as-decide';document.body.appendChild(decideDialog);
      decideDialog.addEventListener('cancel',event=>{event.preventDefault();if(!deciding){settleDecision(false);decideDialog.close();showDecideHost();}});
    }
    const d=decideDialog;d.classList.remove('is-success');d.dir=tr('rtl','ltr');d.setAttribute('aria-labelledby','as-decide-title');
    d.innerHTML=`<form method="dialog" data-as-decide="${mode}"><header class="as-head"><div><h2 id="as-decide-title">${esc(copy.title)}</h2><p><bdi dir="ltr">#${esc(row.originalRef||'')}</bdi> · ${esc(row.client||'')} · <bdi dir="ltr">${esc(w.ref||'')}</bdi></p></div><button type="button" class="as-close" data-as-decide-close aria-label="${tr('إغلاق','Close')}">×</button></header>
      <div class="as-body"><dl class="as-decide-facts"><div><dt>${tr('القطع المرتجعة','Returned')}</dt><dd>${lineText(row.items)}</dd></div>${exchange?`<div><dt>${tr('البديل','Replacement')}</dt><dd>${lineText(row.exchangeItems)}</dd></div>`:''}<div><dt>${tr('السبب','Reason')}</dt><dd>${esc(reasonLabel(row.reason))}${row.reasonDetails?' · '+esc(row.reasonDetails):''}</dd></div></dl>${(row.items||[]).some(i=>itemIssueHtml(i))?`<div class="as-decide-issues"><strong>${tr('مشكلة كل منتج','Each product’s issue')}</strong>${row.items.filter(i=>itemIssueHtml(i)).map(i=>`<div class="as-decide-issue"><span>${esc(i.name||i.code)} <bdi>× ${esc(i.qty)}</bdi></span>${itemIssueHtml(i)}</div>`).join('')}</div>`:''}
      ${mode==='approve'?`<div class="as-summary as-decide-money">${decideMoney(row)}</div>`:''}
      ${decideAdvanceHtml(row,mode)}
      ${reviewText?`<div class="as-banner as-decide-review" role="note"><strong>${tr('خارج مهلة السياسة','Outside the policy window')}</strong>${reviewText}</div>`:''}
      <p class="as-decide-effect">${copy.effect}</p>
      <label class="as-field">${copy.label}${required?'':` <small>${tr('اختياري','Optional')}</small>`}<textarea name="note" rows="2" maxlength="1000" ${required?'required':''}></textarea></label>
      <div class="as-banner as-error" data-as-decide-error role="alert" hidden></div>
      <footer class="as-foot"><button type="submit" class="btn ${mode==='approve'?'btn-primary':'btn-danger'}" data-as-decide-go>${esc(copy.button)}</button><button type="button" class="btn btn-outline" data-as-decide-close>${tr('تراجع','Back')}</button></footer></div></form>`;
    const form=d.querySelector('form'),go=d.querySelector('[data-as-decide-go]'),back=d.querySelector('.as-foot [data-as-decide-close]'),errorNode=d.querySelector('[data-as-decide-error]');
    { const pick=form.elements.approveAdvance, why=d.querySelector('[data-as-adv-why]');
      if(pick&&why)pick.onchange=()=>{why.hidden=pick.checked;if(!pick.checked)why.querySelector('textarea').focus();};
      d.querySelectorAll('[data-as-adv-image]').forEach(b=>b.onclick=()=>{ if(typeof _spViewReceipt!=='function')return;
        // The receipt viewer is an app overlay: under the decision <dialog>'s top layer it would not show — step aside meanwhile.
        d.close(); Promise.resolve(_spViewReceipt(b.dataset.asAdvImage,b)).finally(()=>{ const back=()=>{ if(!d.open)d.showModal(); };
          if(!document.getElementById('spdep-image-overlay')){back();return;}
          const mo=new MutationObserver(()=>{ if(!document.getElementById('spdep-image-overlay')){mo.disconnect();back();} });
          mo.observe(document.body,{childList:true}); }); }); }
    d.querySelectorAll('[data-as-decide-close]').forEach(button=>button.onclick=()=>{if(!deciding){settleDecision(false);d.close();showDecideHost();}});
    if(!d.open){hideDecideHost();d.showModal();}
    if(!reduceMotion())d.animate?.([{opacity:0,transform:'translateY(6px) scale(.99)'},{opacity:1,transform:'none'}],{duration:180,easing:'cubic-bezier(.2,.8,.2,1)'});
    (required?form.elements.note:go).focus();
    settleDecision(false);
    return new Promise(resolve=>{
      decideSettle=resolve;
      form.onsubmit=async event=>{
        event.preventDefault();if(deciding)return;
        const note=form.elements.note.value.trim();
        if(required&&!note){const area=form.elements.note;area.setCustomValidity(tr('اكتب ','Enter the ')+copy.label.toLowerCase()+tr(' قبل المتابعة.',' first.'));area.reportValidity();area.oninput=()=>area.setCustomValidity('');return;}
        const advPick=form.elements.approveAdvance, advanceNote=String(form.elements.advanceNote?.value||'').trim();
        if(advPick&&!advPick.checked&&advanceNote.length<3){const area=form.elements.advanceNote;area.setCustomValidity(tr('اكتب سبب رفض العربون.','Write why the deposit is refused.'));area.reportValidity();area.oninput=()=>area.setCustomValidity('');return;}
        deciding=true;setBusy(true);errorNode.hidden=true;
        const restore=typeof souliaDecideBusy==='function'?souliaDecideBusy(go,copy.busy,back):(go.disabled=true,()=>{go.disabled=false;});
        d.querySelector('.as-close').disabled=true;
        try{
          const result=await post(mode==='approve'?'approve':'cancel',row._id,{note,...(advPick&&!advPick.checked?{approveAdvance:false,advanceNote}:{})});
          // The deposit is booked right after the approval; a refusal there leaves the approval standing — say so.
          if(mode==='approve'&&result?.workflow?.advanceRequest?.status==='failed')notify(tr('اعتُمد الطلب، وتعذّر تسجيل العربون: ','The request was approved; the deposit could not be booked: ')+(result.workflow.advanceRequest.error||''),true);
          // Saved on the server: a display hiccup in the check animation must never read as a failure.
          try{if(typeof souliaDecideDone==='function')await souliaDecideDone(go,copy.done);}catch{}
          deciding=false;settleDecision(true);
          const inCase=dialog?.open&&String(activeCase?._id)===String(row._id);
          if(inCase){await savedStep(result,row._id);if(mode!=='approve')message(copy.success,false);}
          else{const i=(typeof returnRequests!=='undefined'&&Array.isArray(returnRequests))?returnRequests.findIndex(r=>String(r._id)===String(row._id)):-1;
            if(i>=0)returnRequests[i]={...returnRequests[i],...result};
            if(typeof currentPage!=='undefined'&&currentPage==='approvals'&&typeof renderApprovals==='function')renderApprovals();
            void refresh(['returns','transactions','inventory','vault'],caseTransactionIds(result));if(mode!=='approve')notify(copy.success);}
          if(mode!=='approve'){d.close();if(inCase)showDecideHost();else releaseDecideHost();return;}
          // Approved: this window becomes the success screen (owner) — the next step is one button away.
          const rw=result?.workflow||w;
          const refs=[{label:tr('رقم الطلب','Request'),value:rw.ref||w.ref||''},...(exchange&&rw.replacementRef?[{label:tr('طلب البديل','Replacement order'),value:'#'+rw.replacementRef}]:[])];
          const backLabel=inCase?tr('العودة إلى ملف الطلب','Back to the case'):surface==='page'?tr('العودة إلى خدمة ما بعد البيع','Back to after-sales'):tr('العودة إلى الموافقات','Back to approvals');
          // The deposit on the difference is sent WITH the request now (owner, Dec 6, 2026); a late one stays possible from the case.
          const buttons=exchange?[{key:'orders',label:tr('الذهاب إلى قائمة الطلبات','Go to the orders list'),primary:true},{key:'back',label:backLabel}]
            :[{key:'case',label:tr('فتح ملف الطلب','Open the case'),primary:true},{key:'back',label:backLabel}];
          d.innerHTML=`<header class="as-head"><div><h2 id="as-decide-title">${esc(copy.title)}</h2><p><bdi dir="ltr">#${esc(row.originalRef||'')}</bdi> · ${esc(row.client||'')}</p></div><button type="button" class="as-close" data-as-success-act="back" aria-label="${tr('إغلاق','Close')}">×</button></header><div class="as-body">${successHtml({kind:row.requestKind,title:exchange?tr('تم اعتماد طلب الاستبدال','Exchange request approved'):tr('تم اعتماد طلب الاسترجاع','Return request approved'),refs,
            next:exchange?tr('طلب البديل في قائمة الطلبات بانتظار التجهيز والشحن.','The replacement order is on the orders list, awaiting preparation and shipping.'):tr('الخطوة التالية: سحب القطع المرتجعة من العميل، من ملف الطلب.','Next: collect the returned pieces from the customer, from the case.'),buttons})}</div>`;
          d.classList.add('is-success');
          d.querySelectorAll('[data-as-success-act]').forEach(button=>button.onclick=()=>{
            const act=button.dataset.asSuccessAct;d.close();d.classList.remove('is-success');
            if(act==='back'&&inCase)showDecideHost();else releaseDecideHost();
            if(act==='orders'){if(dialog?.open)closeDialog();if(typeof closeApprWindow==='function')closeApprWindow();if(typeof navigateTo==='function')navigateTo('pickup-orders');}
            else if(act==='case'){if(typeof closeApprWindow==='function'&&!inCase)closeApprWindow();void open(row._id,false,result);}
          });
          d.querySelector('.as-success-actions .btn-primary')?.focus();
        }catch(error){restore();d.querySelector('.as-close').disabled=false;errorNode.textContent=/failed to fetch|network|timeout/i.test(String(error.message))?tr('تعذر الاتصال بالخادم. تحقق من الاتصال ثم أعد المحاولة.','Unable to reach the server. Check your connection and retry.'):error.message;errorNode.hidden=false;}
        finally{deciding=false;setBusy(false);}
      };
    });
  }
  async function changed(id) {
    refreshPreparationDetails(id);
    void refresh(['returns']);
    if(!busy&&dialog?.open&&activeCase?._id===id&&el('[data-as-print]'))void open(id);
    pageSurface.onChanged?.(id);
  }
  // Called from anywhere but the page (invoice, approvals, timeline links): always the window.
  const inWindow=fn=>(...args)=>{surface='dialog';return fn(...args);};
  /* The page's own entry points (after-sales-page.js). `attach` hands over the host element; `isActive`
     tells whether the page is on screen, which is what `open` means for a host that is not a <dialog>. */
  const pageApi={
    attach(host,{isActive,onClose,onShow,onChanged}={}){
      pageSurface.host=host;pageSurface.onClose=onClose;pageSurface.onShow=onShow;pageSurface.onChanged=onChanged;
      if(!Object.getOwnPropertyDescriptor(host,'open'))Object.defineProperty(host,'open',{configurable:true,get:()=>host.isConnected&&!host.hidden&&(!isActive||isActive())});
      host.showModal=()=>{};host.close=()=>{};
    },
    create:(invoiceId,kind,draft)=>{surface='page';complaintOrigin=null;suspendedView=null;return create(invoiceId,kind,null,null,draft||null);},
    /** The draft save in flight (the list waits for it, so a draft just left is listed). */
    draftSaving:()=>draftKeeper?.task||Promise.resolve(),
    /** A complaint's request, drawn on the page (after-sales-page.js reads the complaint and any saved draft). */
    fromComplaint:(origin,draft)=>{surface='page';return fromComplaint(origin,draft||null);},
    suspended:suspendedFor,
    complaintId:()=>complaintOrigin&&!complaintOrigin.caseId?String(complaintOrigin.complaintId):'',
    open:id=>{surface='page';complaintOrigin=null;suspendedView=null;return open(id);},
    report:()=>{surface='page';complaintOrigin=null;return report();},
    policy:()=>{surface='page';complaintOrigin=null;return policy();},
    decide:(id,mode)=>{surface='page';return decide(id,mode);},
    edit:id=>{surface='page';complaintOrigin=null;suspendedView=null;return edit(id);},
    canEdit:row=>canEditCase(row),
    busy:()=>busy,
    caseId:()=>activeCase?._id?String(activeCase._id):editingId,
    leave(){void flushDraft();if(surface==='page'){serial++;surface='dialog';}},
  };
  // The invoice's «طلب استرجاع / استبدال» (owner, Dec 6, 2026): goes to the page — that invoice, then «ما نوع الطلب؟» —
  // instead of a window. Without access to the page (or no ref) the window stays as before.
  function fromInvoice(txId, ref) {
    const canPage = window.AfterSalesPage && ref && (typeof hasPerm !== 'function' || hasPerm('after-sales'));
    if (!canPage) return inWindow(create)(txId);
    if (typeof closeInvoiceDetail === 'function' && document.getElementById('inv-detail-overlay')?.classList.contains('active')) { try { closeInvoiceDetail(); } catch (_) { /* modal already gone */ } }
    window.AfterSalesPage.go('new', ref);
  }
  // «خطة الحل» of a complaint (owner, Dec 6, 2026): an exchange / return is recorded and followed on the after-sales page,
  // like any other request. Without access to the page the window stays as before.
  const complaintEntry=origin=>window.AfterSalesPage?.fromComplaint&&(typeof hasPerm!=='function'||hasPerm('after-sales'))?window.AfterSalesPage.fromComplaint(origin):inWindow(fromComplaint)(origin);
  window.AfterSales={stageLabel:stage,stageChip,reasonLabel,infoTip,fromInvoice,create:inWindow(create),open:inWindow(open),fromComplaint:complaintEntry,list:inWindow(list),report:inWindow(report),policy:inWindow(policy),invoiceNotes,invoiceActions,timeline,ledgerDetails,orderBadge,preparationDetails,loadPreparationDetails,refreshPreparationDetails,printOrderCase,shippingBadges,changed,selectIcon,decide:inWindow(decide),edit:inWindow(edit),canEdit:canEditCase,page:pageApi,amount,date,esc};
  document.addEventListener('DOMContentLoaded',()=>{mountLaunchers();let queued=false;new MutationObserver(()=>{if(queued)return;queued=true;requestAnimationFrame(()=>{queued=false;mountLaunchers();});}).observe(document.getElementById('main')||document.body,{childList:true,subtree:true});});
})();
