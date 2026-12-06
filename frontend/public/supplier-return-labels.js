/* «ملصقات المرتجع»: one RTV (Return To Vendor) label per returned piece, on the QR label sizes.
   Shared by the accounting return and «بيان مرتجع» (`source`), so both print the same label.
   Read only — the content comes from GET <source>/:id/labels; printing records nothing. */
(function () {
  'use strict';
  const tr = (en, ar) => (typeof currentLang !== 'undefined' && currentLang === 'en' ? en : ar);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const SIZE_KEY = 'soulia_sr_label_size', DEFAULT_SIZE = '50x25', PX_PER_MM = 96 / 25.4;
  const ICON = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L2 12V2h10l8.6 8.6a2 2 0 0 1 0 2.8z"/><circle cx="7" cy="7" r="1.2"/></svg>';
  // The label itself. Inside the print frame only; sizes in mm, text in em of the label's own font size.
  const LABEL_CSS = `*{box-sizing:border-box;margin:0;padding:0}html{background:#e9eeeb}
    body{display:flex;flex-wrap:wrap;justify-content:center;align-content:flex-start;gap:10px;padding:12px}
    .sheet{flex:none;width:var(--w);height:var(--h);background:#fff;overflow:hidden;box-shadow:0 1px 4px #0003}
    .rl{width:100%;height:100%;padding:calc(var(--h)*.04) calc(var(--w)*.03);display:flex;flex-direction:column;color:#000;font-family:Arial,Tahoma,sans-serif;text-align:center;direction:rtl;overflow:hidden}
    .rl-rtv{flex:1 1 0;min-height:0;display:flex;align-items:center;justify-content:center;direction:ltr;font-family:"Arial Black",Arial,sans-serif;font-weight:900;line-height:.72;overflow:hidden}
    .rl-rtv span{display:block;white-space:nowrap}
    .rl-text{flex:none;padding-top:.35em}
    .rl-text p{overflow-wrap:anywhere;line-height:1.2}
    .rl-ar{font-size:1.5em;font-weight:700;line-height:1.1!important}
    .rl-name{font-size:1.1em;font-weight:700}
    .rl-reason,.rl-date{font-weight:600}
    .rl.is-cut .rl-name,.rl.is-cut .rl-reason{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}`;
  const PRINT_CSS = size => `:root{--w:${size.widthMm}mm;--h:${size.heightMm}mm}
    @page{size:${size.widthMm}mm ${size.heightMm}mm;margin:0}
    @media print{html,body{display:block!important;width:${size.widthMm}mm;padding:0!important;background:#fff!important;zoom:1!important}
      .sheet{box-shadow:none;break-after:page;break-inside:avoid}.sheet:last-child{break-after:auto}}`;

  const SOURCES = {
    'supplier-return': { path: '/supplier-returns/', created: () => tr('The return was created. Print a label for each piece now, or later from the returns list.', 'تم إنشاء المرتجع. اطبع ملصقًا لكل قطعة الآن، أو لاحقًا من قائمة المرتجعات.') },
    statement: { path: '/supplier-return-statements/', created: () => tr('The statement was created. Print a label for each piece now, or later from the statements list.', 'تم إنشاء البيان. اطبع ملصقًا لكل قطعة الآن، أو لاحقًا من قائمة البيانات.') },
  };
  const allowed = r => !!r && !['مرفوض', 'ملغي'].includes(r.status) && !r.reversal;
  const reasonOf = d => (d.reason === 'أخرى' && d.reasonDetails ? d.reasonDetails : [d.reason, d.reasonDetails].filter(Boolean).join(' - '));
  const itemReason = (data, item) => reasonOf(item) || reasonOf(data);   // a statement has a reason per product
  const dmy = day => (/^\d{4}-\d{2}-\d{2}$/.test(day || '') ? day.split('-').reverse().join('/') : '');
  const pieceCount = n => tr(`${n} label${n === 1 ? '' : 's'}`, n === 1 ? 'ملصق واحد' : n === 2 ? 'ملصقين' : n >= 3 && n <= 10 ? `${n} ملصقات` : `${n} ملصقًا`);

  function labelHtml(data, item, piece) {
    return `<section class="sheet"><article class="rl"><div class="rl-rtv"><span>RTV</span></div><div class="rl-text">
      <p class="rl-ar">مرتجع</p><p class="rl-name" dir="auto">${esc(item.name)}</p>
      <p class="rl-reason">السبب: <bdi>${esc(itemReason(data, item) || 'غير محدد')}</bdi></p>
      <p class="rl-date">تاريخ الشراء: ${dmy(piece.purchaseDate) ? `<bdi dir="ltr">${dmy(piece.purchaseDate)}</bdi>` : 'غير مسجّل'}</p></div></article></section>`;
  }
  /** Text first, then RTV takes all the room left — never under ~30% of the label. Returns how many different labels were cut. */
  function fit(doc, size) {
    const base = Math.min(size.heightMm * .096, size.widthMm * .056);
    const done = new Map();   // equal labels (the pieces of one product) are measured once
    for (const label of doc.querySelectorAll('.rl')) {
      const key = label.textContent, same = done.get(key);
      if (same) { label.style.fontSize = same.text; label.querySelector('.rl-rtv span').style.fontSize = same.word; label.classList.toggle('is-cut', same.cut); continue; }
      const box = label.querySelector('.rl-rtv'), word = box.firstElementChild, need = size.heightMm * .3 * PX_PER_MM;
      const tight = () => box.clientHeight < need || label.scrollHeight > label.clientHeight + 1;
      label.classList.remove('is-cut'); word.style.fontSize = '1px';
      let k = 1;
      do { label.style.fontSize = base * k + 'mm'; k -= .04; } while (tight() && base * k >= 1.75 && k > .5);
      const isCut = tight(); label.classList.toggle('is-cut', isCut);
      word.style.fontSize = '100px';
      const perPx = word.getBoundingClientRect().width / box.getBoundingClientRect().width / 100;
      // .72 = the capital letters' height in em, so the letters (not their line box) fill the space.
      word.style.fontSize = Math.max(8, Math.min(box.clientHeight / .72, .98 / perPx)) + 'px';
      done.set(key, { text: label.style.fontSize, word: word.style.fontSize, cut: isCut });
    }
    return [...done.values()].filter(x => x.cut).length;
  }

  let dialog = null;
  function open(id, { created = false, source = 'supplier-return', onClose = null } = {}) {
    dialog?.remove();
    const el = dialog = document.createElement('dialog');
    el.className = 'srl'; el.dir = tr('ltr', 'rtl'); el.setAttribute('aria-labelledby', 'srl-title');
    el.innerHTML = `<header class="srl-head"><div><h3 id="srl-title">${tr('Print return labels', 'طباعة ملصقات المرتجع')}</h3><p data-srl-sub>${tr('Loading…', 'جارٍ التحميل…')}</p></div><button type="button" class="srl-x" data-srl-close aria-label="${tr('Close', 'إغلاق')}">×</button></header>
      <div class="srl-body" data-srl-body><div class="srl-wait" role="status">${tr('Loading the returned pieces…', 'جارٍ تحميل القطع المرتجعة…')}</div></div>`;
    document.body.append(el);
    el.addEventListener('keydown', e => { if (e.key === 'Escape') e.stopPropagation(); });   // the window under it stays open
    el.addEventListener('click', e => { if (e.target.closest('[data-srl-close]')) el.close(); });
    el.addEventListener('close', () => { el.remove(); if (dialog === el) dialog = null; onClose?.(); });
    el.showModal();
    void load(el, id, created, SOURCES[source]);
  }
  async function load(el, id, created, source) {
    const body = el.querySelector('[data-srl-body]');
    try {
      const data = await api(source.path + encodeURIComponent(id) + '/labels', { background: true });
      if (!el.isConnected) return;
      if (data.items.some(item => item.pieces.length)) build(el, data, created ? source.created() : '');
      else body.innerHTML = `<div class="srl-wait">${tr('No quantities yet. Fill in the quantities first.', 'لا توجد كميات بعد. أكمل الكميات أولًا.')}</div>`;
    } catch (error) {
      if (!el.isConnected) return;
      body.innerHTML = `<div class="srl-wait" role="alert">${esc(error.message)}<button type="button" class="btn btn-outline" data-srl-retry>${tr('Retry', 'إعادة المحاولة')}</button></div>`;
      body.querySelector('[data-srl-retry]').onclick = () => { body.innerHTML = `<div class="srl-wait">${tr('Loading…', 'جارٍ التحميل…')}</div>`; void load(el, id, created, source); };
    }
  }
  function build(el, data, createdText) {
    let saved = ''; try { saved = localStorage.getItem(SIZE_KEY) || ''; } catch (_) { /* private mode */ }
    let size = data.sizes.find(s => s.id === saved) || data.sizes.find(s => s.id === DEFAULT_SIZE) || data.sizes[0];
    const picked = new Set(data.items.flatMap(item => item.pieces.map(p => p.key)));
    const total = picked.size;
    el.querySelector('[data-srl-sub]').innerHTML = `<bdi>${esc(data.returnNumber)}</bdi> · <bdi>${esc(data.supplierName)}</bdi>${reasonOf(data) ? ` · <bdi>${esc(reasonOf(data))}</bdi>` : ''}`;
    // Pieces nobody can tell apart (no code, one purchase date) are chosen by count alone.
    const alike = item => item.pieces.length > 0 && item.pieces.every(p => !p.manualCode && p.purchaseDate === item.pieces[0].purchaseDate);
    const thumb = item => { const url = [item.imageUrl, (typeof products !== 'undefined' ? products || [] : []).find(p => p.code === item.code)?.imageUrl].find(u => /^https?:\/\//i.test(u || '')) || ''; return `<span class="srl-thumb">${url ? `<img src="${esc(url)}" alt="" onerror="this.remove()">` : ''}</span>`; };
    el.querySelector('[data-srl-body]').innerHTML = `<section class="srl-pick">
        ${createdText ? `<p class="srl-ok" role="status">${createdText}</p>` : ''}
        <div class="srl-bar"><strong>${tr('Choose the pieces', 'اختر القطع')}</strong><button type="button" class="srl-link" data-srl-all></button></div>
        ${data.items.map((item, i) => `<article class="srl-item" data-srl-item="${i}"><div class="srl-row">${thumb(item)}<div class="srl-info"><b><bdi>${esc(item.name)}</bdi></b><small><bdi>${esc(item.code)}</bdi>${reasonOf(item) ? ` · <bdi>${esc(reasonOf(item))}</bdi>` : ''}</small>${alike(item) ? `<small>${tr('Bought ', 'تاريخ الشراء: ')}${dmy(item.pieces[0].purchaseDate) ? `<bdi dir="ltr">${dmy(item.pieces[0].purchaseDate)}</bdi>` : tr('(date not recorded)', 'غير مسجّل')}</small>` : ''}</div>
          <div class="srl-step" role="group" aria-label="${tr('Number of labels', 'عدد الملصقات')}"><button type="button" data-srl-step="-1" aria-label="${tr('Less', 'تقليل')}">−</button><input data-srl-n inputmode="numeric" autocomplete="off" aria-label="${esc(tr('Labels of ', 'عدد ملصقات ') + item.name)}"><button type="button" data-srl-step="1" aria-label="${tr('More', 'زيادة')}">+</button><span>${tr('of', 'من')} <bdi>${item.pieces.length}</bdi></span></div></div>
          ${alike(item) ? '' : `<div class="srl-pieces">${item.pieces.map((p, n) => `<button type="button" class="srl-piece" data-srl-piece="${p.key}"><bdi>${esc(p.manualCode || tr('Piece ', 'قطعة ') + (n + 1))}</bdi><small>${dmy(p.purchaseDate) ? `<bdi dir="ltr">${dmy(p.purchaseDate)}</bdi>` : tr('no purchase date', 'بدون تاريخ شراء')}</small></button>`).join('')}</div>`}</article>`).join('')}
      </section>
      <section class="srl-view"><div class="srl-sizes" role="radiogroup" aria-label="${tr('Label size', 'مقاس الملصق')}">${data.sizes.map(s => `<button type="button" role="radio" data-srl-size="${esc(s.id)}"><bdi dir="ltr">${s.widthMm} × ${s.heightMm}</bdi></button>`).join('')}<span>${tr('mm', 'مم')}</span></div>
        <iframe title="${tr('Label preview', 'معاينة الملصقات')}"></iframe><p class="srl-note" data-srl-note role="status"></p></section>`;
    el.insertAdjacentHTML('beforeend', `<footer class="srl-foot"><button type="button" class="btn btn-outline" data-srl-close>${tr('Close', 'إغلاق')}</button><button type="button" class="btn btn-primary" data-srl-print></button></footer>`);
    const frame = el.querySelector('iframe'), print = el.querySelector('[data-srl-print]'), note = el.querySelector('[data-srl-note]');

    function paint(done) {
      data.items.forEach((item, i) => {
        const host = el.querySelector(`[data-srl-item="${i}"]`), n = item.pieces.filter(p => picked.has(p.key)).length, input = host.querySelector('[data-srl-n]');
        input.value = n; host.classList.toggle('is-off', !n);
        host.querySelector('[data-srl-step="-1"]').disabled = !n; host.querySelector('[data-srl-step="1"]').disabled = n === item.pieces.length;
        host.querySelectorAll('[data-srl-piece]').forEach(b => b.setAttribute('aria-pressed', String(picked.has(b.dataset.srlPiece))));
      });
      el.querySelectorAll('[data-srl-size]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.srlSize === size.id)));
      el.querySelector('[data-srl-all]').textContent = picked.size === total ? tr('Clear all', 'إلغاء تحديد الكل') : tr('Select all', 'تحديد الكل');
      print.disabled = !picked.size;
      print.textContent = picked.size ? tr('Print ', 'طباعة ') + pieceCount(picked.size) : tr('Choose a piece first', 'اختر قطعة أولًا');
      const doc = frame.contentDocument; if (!doc?.getElementById('page-size')) return;
      doc.getElementById('page-size').textContent = PRINT_CSS(size);
      doc.body.style.zoom = 1;
      doc.body.innerHTML = data.items.flatMap(item => item.pieces.filter(p => picked.has(p.key)).map(p => labelHtml(data, item, p))).join('');
      const cut = fit(doc, size);
      doc.body.style.zoom = Math.max(.6, Math.min(2, (frame.clientWidth - 44) / (size.widthMm * PX_PER_MM)));
      note.textContent = done || (cut ? tr('Some text is too long for this size. Choose a larger size.', 'بعض النص أطول من هذا المقاس؛ اختر مقاسًا أكبر.') : '');
    }
    const setCount = (item, n) => {   // keeps what is already chosen; adds or drops from the list's own order
      n = Math.max(0, Math.min(item.pieces.length, n));
      const on = item.pieces.filter(p => picked.has(p.key)), off = item.pieces.filter(p => !picked.has(p.key));
      if (n > on.length) off.slice(0, n - on.length).forEach(p => picked.add(p.key)); else on.slice(n).forEach(p => picked.delete(p.key));
      paint();
    };
    const itemOf = node => data.items[Number(node.closest('[data-srl-item]').dataset.srlItem)];
    el.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.srlStep) { const item = itemOf(b); setCount(item, item.pieces.filter(p => picked.has(p.key)).length + Number(b.dataset.srlStep)); }
      else if (b.dataset.srlPiece) { const k = b.dataset.srlPiece; picked.has(k) ? picked.delete(k) : picked.add(k); paint(); }
      else if (b.dataset.srlAll !== undefined) { const all = picked.size === total; data.items.forEach(item => item.pieces.forEach(p => (all ? picked.delete(p.key) : picked.add(p.key)))); paint(); }
      else if (b.dataset.srlSize) { size = data.sizes.find(s => s.id === b.dataset.srlSize) || size; try { localStorage.setItem(SIZE_KEY, size.id); } catch (_) { /* private mode */ } paint(); }
      else if (b === print && picked.size) {
        frame.contentWindow.focus(); frame.contentWindow.print();
        note.textContent = tr('Print window opened. Use 100% scale and no margins.', 'فُتحت نافذة الطباعة. استخدم مقياس 100% وبدون هوامش.');
      }
    });
    el.addEventListener('change', e => {
      if (!e.target.matches('[data-srl-n]')) return;
      const n = parseInt(e.target.value.replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)), 10);
      if (Number.isFinite(n)) setCount(itemOf(e.target), n); else paint();
    });
    el.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('[data-srl-n]')) { e.preventDefault(); e.stopPropagation(); e.target.blur(); } });
    frame.onload = () => {
      // After printing the focus is inside the frame: Escape there still closes the window.
      frame.contentWindow.addEventListener('keydown', e => { if (e.key === 'Escape') el.close(); });
      paint();
    };
    frame.srcdoc = `<!doctype html><html lang="ar"><head><meta charset="utf-8"><title>${esc(data.returnNumber)}</title><style>${LABEL_CSS}</style><style id="page-size"></style></head><body></body></html>`;
    paint();
  }
  const rowButton = r => (allowed(r) ? `<button type="button" class="btn-icon btn-outline" title="${tr('Print return labels', 'طباعة ملصقات المرتجع')}" aria-label="${tr('Print return labels', 'طباعة ملصقات المرتجع')}" onclick="SupplierReturnLabels.open('${esc(r._id)}')">${ICON}</button>` : '');
  const detailButton = r => (allowed(r) ? `<button type="button" class="btn btn-outline" onclick="closeModal();SupplierReturnLabels.open('${esc(r._id)}')">${tr('Return labels', 'ملصقات المرتجع')}</button>` : '');
  window.SupplierReturnLabels = { open, rowButton, detailButton };
})();
