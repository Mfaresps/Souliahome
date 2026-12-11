/* «طاولة التغليف» — the packing bench beside the scan station in the prep workspace.
   Display only: it reads the order and the picking summary the screen already loaded and
   never writes anything. The bag fills with a photo of each piece as it is scanned (or marked
   «تجهيز بدون مسح»), seals when the preparation is approved, and a short reminder asks the
   picker to put the printed label on the parcel. Packaging kind/size is a suggestion by piece
   count (phase 2: packaging sizes in Settings + product dimensions); a change stays on this
   screen only. Hidden per user with the × (remembered). */
(function () {
  'use strict';

  const en = () => typeof currentLang !== 'undefined' && currentLang === 'en';
  const T = (ar, eng) => (en() ? eng : ar);
  const E = v => (typeof esc === 'function' ? esc(v) : String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
  const N = v => (typeof fmtN === 'function' ? fmtN(v) : String(v));
  const reduceMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  const seenCount = new Map();   // order id → pieces in the bag at the last render
  const seenDone = new Map();    // order id → prepChecked at the last render
  const sealedAt = new Map();    // order id → when this screen saw it get approved
  const picks = new Map();       // order id → { kind, size } chosen on this screen
  const editing = new Set();     // order ids whose packaging choice is open
  let lastId = '';               // the order the bench drew last
  let departing = null;          // { id, at } — the sealed bag leaving after an auto-advance
  const dropped = new Map();     // order id → { from, at }: pieces from `from` on drop in (kept 600 ms
                                 // so the quick re-renders right after a scan do not cut the drop short)

  const PREF = 'soulia_pw_bench_hidden';
  const prefKey = () => (typeof _colsPrefKey === 'function' ? _colsPrefKey(PREF) : PREF);
  function isHidden() { try { return localStorage.getItem(prefKey()) === '1'; } catch (_) { return false; } }
  function setHidden(on) {
    try { localStorage.setItem(prefKey(), on ? '1' : '0'); } catch (_) {}
    if (typeof _pwRenderWork === 'function') _pwRenderWork();
  }

  const handledOf = line => (line?.units || []).filter(u => u.status === 'picking' || u.status === 'prepared').length + (Number(line?.skippedCount) || 0);
  const imgOf = it => (typeof _pwItemImgUrl === 'function' ? _pwItemImgUrl(it) : it?.imageUrl) || '';

  /** One entry per piece, in the order's line order; `inBag` once scanned or skipped. */
  function piecesOf(o, state) {
    const lines = state?.summary?.lines || [];
    const out = [];
    for (const it of o?.items || []) {
      const qty = Math.max(0, Number(it.qty) || 0);
      const line = it.lineId ? lines.find(l => l.lineId === it.lineId) : null;
      const have = o.prepChecked ? qty : Math.min(qty, handledOf(line));
      const img = imgOf(it);
      for (let i = 0; i < qty; i++) out.push({ name: it.name || '', img, lineId: it.lineId || '', inBag: i < have });
    }
    return out;
  }

  // Without sizes in Settings: by piece count only (S…XXL drawn, no real size).
  const byCount = n => (n <= 2 ? { kind: 'flyer', size: 'm' } : n <= 4 ? { kind: 'flyer', size: 'l' } : n <= 6 ? { kind: 'flyer', size: 'xl' } : { kind: 'box', size: 'l' });
  const DRAWN = ['s', 'm', 'l', 'xl', 'xxl'];
  /** The drawn proportions of a configured size: its own code when it is one of S…XXL, else its
   *  rank among the sizes of its kind. Display only — the real size is in the label. */
  const drawnOf = (size, list) => {
    const code = String(size.code || '').trim().toLowerCase();
    if (DRAWN.includes(code)) return code;
    const n = list.length, rank = list.findIndex(sz => sz.id === size.id);
    if (n < 2 || rank < 0) return 'm';
    return n <= 3 ? ['s', 'm', 'l'][Math.round(rank * 2 / (n - 1))] : DRAWN[Math.round(rank * 4 / (n - 1))];
  };
  const KIND = { flyer: () => T('فلاير', 'Mailer'), box: () => T('كرتونة', 'Box'), tote: () => T('شنطة بيضاء كبيرة', 'Large white bag') };
  /** «شنطة بيضاء كبيرة» (owner): one large white shopping bag with handles that holds several
   *  products. A fixed option — no sizes, not part of the size suggestion. Display only. */
  const TOTE = reason => ({ kind: 'tote', cls: 'tote', code: '', chosen: true, label: KIND.tote(), reason: reason || T('اخترتَ شنطة كبيرة لهذا الطلب', 'You chose a large bag for this order'), tone: '', options: [] });

  /** One product per piece of the order (a line of qty 3 → 3 entries), from the loaded catalogue. */
  function productsPerPiece(o) {
    const list = typeof products !== 'undefined' && Array.isArray(products) ? products : [];
    const out = [];
    for (const it of o?.items || []) {
      const prod = list.find(p => it.productId && String(p._id) === String(it.productId)) || list.find(p => it.code && p.code === it.code) || null;
      for (let i = 0; i < Math.max(0, Number(it.qty) || 0); i++) out.push(prod);
    }
    return out;
  }

  /** The packaging shown on the bench: the suggestion from Settings ← «مقاسات التغليف» and the
   *  products' packed sizes (packaging-suggest.js), or this screen's choice. Display only. */
  function packagingFor(o, id, total) {
    const chosen = picks.get(id) || {};
    const cfg = typeof settings !== 'undefined' ? settings : null;
    const sizes = (Array.isArray(cfg?.packagingSizes) ? cfg.packagingSizes : []).filter(sz => sz && sz.active !== false);
    if (chosen.kind === 'tote') return { ...TOTE(), kinds: ['flyer', 'box', 'tote'] };
    const sug = window.SouliaPackaging && sizes.length ? window.SouliaPackaging.suggest(productsPerPiece(o), sizes, cfg?.packagingRules) : null;
    if (!sug?.configured) {
      const base = { ...byCount(total), ...(chosen.kind ? { kind: chosen.kind } : {}), ...(chosen.size ? { size: chosen.size } : {}) };
      return {
        kind: base.kind, cls: base.size, code: base.size.toUpperCase(), chosen: !!(chosen.kind || chosen.size),
        label: `${KIND[base.kind]()} ${base.size.toUpperCase()}`,
        reason: T('حسب عدد القطع · أضف المقاسات من الإعدادات ← الشحن', 'By piece count · add your sizes in Settings ← Shipping'), tone: '',
        kinds: ['flyer', 'box', 'tote'], options: DRAWN.map(sz => ({ key: sz, label: sz.toUpperCase(), on: base.size === sz, act: `'size','${sz}'` })),
      };
    }
    const ofKind = k => sizes.filter(sz => sz.kind === k).sort((a, b) => (a.width * a.length * (a.height || 1)) - (b.width * b.length * (b.height || 1)));
    let size = chosen.sizeId ? sizes.find(sz => sz.id === chosen.sizeId) : null;
    if (!size && chosen.kind && chosen.kind !== sug.kind) size = ofKind(chosen.kind)[0] || null;
    size = size || sug.size;
    const list = ofKind(size.kind);
    const cls = drawnOf(size, list);
    const isChosen = size.id !== sug.size?.id;
    const dims = window.SouliaPackaging.dimsText(size);
    const reason = isChosen ? T('غيّرتَ الاقتراح لهذا الطلب', 'You changed the suggestion for this order')
      : sug.none ? T('لا يوجد مقاس يتسع لكل القطع · استخدم تغليفًا خاصًا أو قسّم الطلب', 'No size fits all pieces · use special packaging or split it')
      : sug.source === 'dims' ? T('حسب أبعاد القطع', 'From the pieces’ sizes')
      : sug.source === 'partial' ? T(`تقديري · بيانات التغليف ناقصة لـ ${N(sug.missing)} قطعة`, `Estimate · packing data missing for ${sug.missing} piece(s)`)
      : T('حسب عدد القطع · أضف «بيانات التغليف» للمنتجات', 'By piece count · add «Packing data» to the products');
    return {
      kind: size.kind, cls, code: String(size.code || '').trim() || cls.toUpperCase(), chosen: isChosen, label: `${KIND[size.kind]()} ${size.code} · ${dims} ${T('سم', 'cm')}`,
      reason, tone: !isChosen && sug.none ? 'warn' : !isChosen && sug.source !== 'dims' ? 'soft' : '',
      kinds: [...['flyer', 'box'].filter(k => ofKind(k).length), 'tote'],
      options: list.map(sz => ({ key: sz.id, label: sz.code, title: `${window.SouliaPackaging.dimsText(sz)} ${T('سم', 'cm')}`, on: sz.id === size.id, act: `'sizeId','${String(sz.id).replace(/[^a-z0-9]/gi, '')}'` })),
    };
  }

  function toggleOptions(orderId) {
    const id = String(orderId);
    if (editing.has(id)) editing.delete(id); else editing.add(id);
    if (typeof _pwRenderWork === 'function') _pwRenderWork();
  }

  function pick(orderId, key, value) {
    const id = String(orderId);
    // A new type drops the size chosen for the other type.
    const next = key === 'kind' ? { kind: value } : { ...(picks.get(id) || {}), [key]: value };
    picks.set(id, next);
    if (typeof _pwRenderWork === 'function') _pwRenderWork();
  }

  /** One bag (flyer or kraft box): back panel + raised adhesive flap, dark lining in the mouth,
   *  the pieces, and the front film with the logo, the size mark and the label (separate). */
  function bagHtml({ dep = false, kind, cls, code, ref, line, inner = '' }) {
    return `<div class="pwb-bag f-${kind} z-${cls}${dep ? ' pwb-dep' : ''}">
          <i class="pwb-sh"></i><i class="pwb-back"></i>${dep ? '' : '<i class="pwb-mouth"></i>'}
          <span class="pwb-flap"><i class="pwb-fi"></i><i class="pwb-fo"></i></span>
          ${dep ? '' : `<span class="pwb-in">${inner}</span>`}
          <span class="pwb-front"><i class="pwb-film"></i><i class="pwb-logo"></i><i class="pwb-sz">${E(code || '')}</i><span class="pwb-lbl"><b>#${E(ref || '—')}</b><i></i><span>${E(line || '')}</span></span></span>
        </div>`;
  }

  /** A small copy of each new piece's photo flies from its product card into the bag's mouth and
   *  slips behind the front lip (the card keeps its photo). Display only; off under reduced motion. */
  function fly(newPieces) {
    if (reduceMotion() || !newPieces.length) return;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const bag = document.querySelector('#pw-work .pwb-bag:not(.pwb-dep)');
      const mouth = bag?.querySelector('.pwb-mouth'), front = bag?.querySelector('.pwb-front');
      if (!mouth || !front || !mouth.getClientRects().length) return;
      const m = mouth.getBoundingClientRect(), lip = front.getBoundingClientRect().top + 4;
      newPieces.slice(-3).forEach((p, k) => {
        if (!p.img) return;
        const card = Array.from(document.querySelectorAll('#pw-work .pw-item[data-pw-line]')).find(el => el.dataset.pwLine === p.lineId);
        const src = card?.querySelector('.pw-item-pic img');
        const r = src?.getBoundingClientRect();
        if (!r || !r.width || r.bottom < 0 || r.top > innerHeight) return;
        const size = 56, x0 = r.left + r.width / 2 - size / 2, y0 = r.top + r.height / 2 - size / 2;
        const tok = document.createElement('img');
        tok.src = p.img; tok.alt = ''; tok.className = 'pwb-fly'; tok.setAttribute('aria-hidden', 'true');
        tok.style.left = x0 + 'px'; tok.style.top = y0 + 'px';
        document.body.appendChild(tok);
        const dx = m.left + m.width / 2 - size / 2 - x0, dy = lip - size - y0;
        const anim = tok.animate([
          { transform: 'translate(0,0) scale(1.1)', clipPath: 'inset(0 0 0 0)', opacity: .96 },
          { transform: `translate(${dx}px,${dy}px) scale(1)`, clipPath: 'inset(0 0 0 0)', opacity: 1, offset: .68 },
          { transform: `translate(${dx}px,${dy + size}px) scale(1)`, clipPath: 'inset(0 0 100% 0)', opacity: 1 },
        ], { duration: 640, delay: k * 110, easing: 'cubic-bezier(.45,0,.25,1)', fill: 'both' });
        anim.finished.catch(() => {}).finally(() => tok.remove());
      });
    }));
  }

  const BOX_SVG = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="M3.3 7.6 12 12l8.7-4.4M12 22V12"/></svg>';

  function html(o, state) {
    if (!o) return '';
    if (isHidden()) {
      return `<button type="button" class="pwb-show" onclick="SouliaPrepBench.setHidden(false)" title="${E(T('إظهار طاولة التغليف', 'Show the packing bench'))}">${BOX_SVG}<span>${E(T('التغليف', 'Packing'))}</span></button>`;
    }
    const id = String(o._id);
    const pieces = piecesOf(o, state);
    const total = pieces.length;
    const inBag = pieces.filter(p => p.inBag);
    const have = inBag.length;
    const sameOrder = lastId === id;
    // Approving an order moves the workspace straight to the next one: the previous bag, now
    // sealed, leaves on the belt while this one arrives.
    if (!sameOrder && lastId) {
      const before = findOrder(lastId);
      // Approved while on screen (sealed here, or approved and left in the same step; Bosta orders
      // stay selected through send + print first) → it leaves once, within two minutes.
      const sealedHere = sealedAt.has(lastId) && Date.now() - sealedAt.get(lastId) < 120000;
      if (before?.prepChecked && (seenDone.get(lastId) === false || sealedHere)) {
        const bp = packagingFor(before, lastId, (before.items || []).reduce((sum, it) => sum + (Number(it.qty) || 0), 0));
        departing = { id: lastId, ref: before.ref || '', at: Date.now(), kind: bp.kind, cls: bp.cls, code: bp.code };
      }
      sealedAt.delete(lastId);
      seenDone.set(lastId, !!before?.prepChecked);
    }
    lastId = id;
    const prev = sameOrder ? seenCount.get(id) : undefined;
    seenCount.set(id, have);
    if (prev != null && have > prev) { dropped.set(id, { from: prev, at: Date.now() }); fly(inBag.slice(prev)); }
    const drop = dropped.get(id);
    const dropFrom = drop && Date.now() - drop.at < 600 ? drop.from : Infinity;
    const wasDone = seenDone.get(id);
    seenDone.set(id, !!o.prepChecked);
    if (sameOrder && wasDone === false && o.prepChecked) sealedAt.set(id, Date.now());
    if (!o.prepChecked) sealedAt.delete(id);
    const dep = departing && departing.id !== id && Date.now() - departing.at < 1300 && !reduceMotion() ? departing : null;
    const sealing = sealedAt.has(id) && Date.now() - sealedAt.get(id) < 1600 && !reduceMotion();

    const pack = packagingFor(o, id, total);
    const status = o.prepChecked ? T('أُغلق الكيس', 'Sealed')
      : total && have >= total ? T('اكتملت القطع', 'All pieces in')
      : T(`في الكيس ${N(have)} من ${N(total)}`, `In the bag ${have} of ${total}`);

    // Last five pieces in the bag. Each image is keyed by its piece number (first class) so the
    // workspace's DOM morph inserts only the new one — which plays the drop once.
    const shown = inBag.map((p, i) => ({ ...p, n: i })).slice(-5);
    const imgs = shown.map(p => `<img class="pwb-p${p.n} pwb-pc${p.n >= dropFrom ? ' is-new' : ''}" src="${E(p.img)}" alt="" onerror="this.style.visibility='hidden'">`).join('');
    const extra = Math.max(0, have - shown.length);

    const MAX_SLOTS = 12;
    const slots = pieces.slice(0, MAX_SLOTS).map((p, i) =>
      `<span class="pwb-s${i} pwb-slot${p.inBag ? ' is-in' : ''}" title="${E(p.name)}">${p.img ? `<img src="${E(p.img)}" alt="" onerror="this.remove()">` : ''}</span>`).join('');
    const moreSlots = total > MAX_SLOTS ? `<span class="pwb-more">+${N(total - MAX_SLOTS)}</span>` : '';

    // The order list is not redrawn on every scan; keep this order's progress line current.
    if (prev !== have) requestAnimationFrame(() => syncQueueRow(o));

    const due = Number(o.remaining) || 0;
    const codTxt = due > 0 ? ` · COD ${typeof fmtJT === 'function' ? String(fmtJT(due)).replace(/<[^>]*>/g, '') : due}` : '';
    const sizeBtn = opt => `<button type="button" class="pwb-t${opt.on ? ' is-on' : ''}" aria-pressed="${opt.on}"${opt.title ? ` title="${E(opt.title)}"` : ''} onclick="SouliaPrepBench.pick('${E(id)}',${opt.act})">${E(opt.label)}</button>`;
    const kindBtn = k => `<button type="button" class="pwb-t${pack.kind === k ? ' is-on' : ''}" aria-pressed="${pack.kind === k}" title="${E(KIND[k]())}" onclick="SouliaPrepBench.pick('${E(id)}','kind','${k}')">${E(k === 'tote' ? T('شنطة كبيرة', 'Large bag') : KIND[k]())}</button>`;

    const fill = total ? Math.min(1, have / total) : 0;
    return `<section class="pwb k-${pack.kind} s-${pack.cls}${o.prepChecked ? ' is-sealed' : ''}${sealing ? ' is-sealing' : ''}${total && have >= total ? ' is-full' : ''}${dep ? ' has-dep' : ''}" style="--pwb-fill:${fill.toFixed(2)}" aria-label="${E(T('طاولة التغليف', 'Packing bench'))}">
      <div class="pwb-head">
        <b>${E(T('التغليف', 'Packing'))}</b>
        <button type="button" class="pwb-sug" aria-expanded="${editing.has(id)}" onclick="SouliaPrepBench.toggleOptions('${E(id)}')" title="${E(pack.reason + ' · ' + T('اضغط للتغيير', 'Click to change'))}"><span>${E(pack.chosen ? T('اختيارك', 'Your choice') : T('مقترح', 'Suggested'))}: ${E(pack.label)}</span><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>
        ${pack.tone ? `<small class="pwb-why is-${pack.tone}">${E(pack.reason)}</small>` : ''}
        <button type="button" class="pwb-x" onclick="SouliaPrepBench.setHidden(true)" aria-label="${E(T('إخفاء طاولة التغليف', 'Hide the packing bench'))}" title="${E(T('إخفاء طاولة التغليف', 'Hide the packing bench'))}">×</button>
      </div>
      <div class="pwb-scene" aria-hidden="true">
        ${dep ? bagHtml({ dep: true, kind: dep.kind || pack.kind, cls: dep.cls || pack.cls, code: dep.code || pack.code, ref: dep.ref, line: T('إلى «جاهز للشحن»', 'To Ready') }) : ''}
        ${bagHtml({ kind: pack.kind, cls: pack.cls, code: pack.code, ref: o.ref, line: `${o.client || ''}${codTxt}`, inner: `${imgs}${extra ? `<span class="pwb-plus">+${N(extra)}</span>` : ''}` })}
        <i class="pwb-belt"></i>
      </div>
      <div class="pwb-slots" role="img" aria-label="${E(status)}"><span class="pwb-st">${E(status)}</span>${slots}${moreSlots}</div>
      <div class="pwb-opts"${editing.has(id) ? '' : ' hidden'} role="group" aria-label="${E(T('نوع التغليف ومقاسه', 'Packaging type and size'))}">${pack.kinds.map(kindBtn).join('')}${pack.options.length ? `<span class="pwb-sep"></span>${pack.options.map(sizeBtn).join('')}` : ''}</div>
    </section>`;
  }

  /** A thin progress line on an order card in the list — only when its pieces are known. */
  function queueHtml(o) {
    if (!o) return '';
    let have = 0, total = 0;
    if (o.prepChecked) { total = (o.items || []).reduce((s, it) => s + (Number(it.qty) || 0), 0); have = total; }
    else {
      const state = typeof _pwBarcodePickStates !== 'undefined' ? _pwBarcodePickStates.get(String(o._id)) : null;
      if (!state?.summary) return '';
      const pieces = piecesOf(o, state);
      total = pieces.length; have = pieces.filter(p => p.inBag).length;
    }
    if (!total) return '';
    const pct = Math.round(Math.min(1, have / total) * 100);
    return `<span class="pwb-qrow" title="${E(T(`في الكيس ${have} من ${total}`, `In the bag ${have} of ${total}`))}"><span class="pwb-q"><i style="width:${pct}%"></i></span><bdi class="pwb-qn">${N(have)} / ${N(total)}</bdi></span>`;
  }

  function syncQueueRow(o) {
    const card = Array.from(document.querySelectorAll('#puco-orders-list .pw-ocard[data-order-id]')).find(el => el.dataset.orderId === String(o._id));
    if (!card) return;
    const markup = queueHtml(o);
    const current = card.querySelector('.pwb-qrow');
    if (current) { if (markup) current.outerHTML = markup; else current.remove(); return; }
    if (markup) card.querySelector('.pw-oc-name')?.insertAdjacentHTML('afterend', markup);
  }

  /* ── «لا تنسَ البوليصة» — after a label is printed from the prep workspace ── */
  let toastTimer = 0;

  function findOrder(orderId) {
    const id = String(orderId);
    const group = typeof _pucoGetGroup === 'function' ? _pucoGetGroup() : null;
    return (group?.orders || []).find(x => String(x._id) === id)
      || (typeof transactions !== 'undefined' && Array.isArray(transactions) ? transactions.find(x => String(x._id) === id) : null)
      || null;
  }
  const prepOpen = () => { const m = document.getElementById('pu-card-orders-modal'); return !!(m && m.getClientRects().length && getComputedStyle(m).display !== 'none'); };

  function closeToast() {
    clearTimeout(toastTimer);
    const el = document.getElementById('pwb-toast');
    if (!el) return;
    if (reduceMotion()) { el.remove(); return; }
    el.classList.add('is-out');
    setTimeout(() => el.remove(), 200);
  }
  function armToast(ms) { clearTimeout(toastTimer); toastTimer = setTimeout(closeToast, ms); }

  // The waybill mark: a small label with its barcode (the reminder's icon).
  const AWB_MARK = '<svg viewBox="0 0 28 22" width="26" height="20" aria-hidden="true"><rect x="1" y="1" width="26" height="20" rx="3" fill="#fff"/><rect x="4" y="4" width="9" height="2.2" rx="1" fill="#1d2924"/><rect x="4" y="7.5" width="6" height="1.6" rx=".8" fill="#9aa59f"/><path d="M4 12v6M6 12v6M7.5 12v6M10 12v6M12 12v6M13.5 12v6M16 12v6M18.5 12v6M20 12v6M22 12v6M23.5 12v6" stroke="#1d2924" stroke-width="1.1"/><rect x="17" y="4" width="7" height="5" rx="1" fill="#22684b"/></svg>';

  /** «ضع البوليصة» — one short line: the waybill mark, the order, the amount to collect when there is one. */
  function remind(orderId) {
    const o = findOrder(orderId);
    if (!o) return;
    document.getElementById('pwb-toast')?.remove();
    const due = Number(o.remaining) || 0;
    const dueTxt = due > 0 ? (typeof fmtJT === 'function' ? String(fmtJT(due)).replace(/<[^>]*>/g, '') : String(due)) : '';
    const el = document.createElement('div');
    el.id = 'pwb-toast';
    el.className = 'pwb-toast';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.dir = en() ? 'ltr' : 'rtl';
    el.innerHTML = `<span class="pwb-t-ic">${AWB_MARK}</span>
      <span class="pwb-t-txt">${E(T('ضع البوليصة على', 'Label on'))} <bdi>#${E(o.ref || '—')}</bdi></span>
      ${dueTxt ? `<span class="pwb-t-cod" title="${E(T('مبلغ التحصيل المكتوب على البوليصة', 'The COD amount on the label'))}">${E(T('تحصيل', 'COD'))} <bdi>${E(dueTxt)}</bdi></span>` : ''}
      <button type="button" data-pwb-done aria-label="${E(T('تم، وضعتها', 'Done, it is on'))}" title="${E(T('تم، وضعتها', 'Done, it is on'))}">✓ ${E(T('تم', 'Done'))}</button>`;
    document.body.appendChild(el);
    el.querySelector('[data-pwb-done]').addEventListener('click', closeToast);
    el.addEventListener('mouseenter', () => clearTimeout(toastTimer));
    el.addEventListener('mouseleave', () => armToast(3000));
    el.addEventListener('focusin', () => clearTimeout(toastTimer));
    armToast(6000);
  }

  // A printed label inside the prep workspace (button, «⋯» menu or the send-to-Bosta dialog)
  // triggers the reminder. printBostaAwb resolves true once the print dialog is done.
  function wrapPrint() {
    if (typeof window.printBostaAwb !== 'function' || window.printBostaAwb.__pwbWrapped) return;
    const original = window.printBostaAwb;
    const wrapped = async function (id, ...rest) {
      const result = await original.call(this, id, ...rest);
      try { if (result === true && prepOpen()) remind(id); } catch (_) {}
      return result;
    };
    wrapped.__pwbWrapped = true;
    window.printBostaAwb = wrapped;
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wrapPrint);
  else wrapPrint();

  window.SouliaPrepBench = { html, queueHtml, pick, toggleOptions, setHidden, isHidden, remind, closeToast, wrapPrint };
})();
