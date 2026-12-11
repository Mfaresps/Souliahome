/* Settings ← الشحن ← «مقاسات التغليف» (#stg-packaging-card). Flyers and boxes with their inside
   sizes, and the rules of the size suggestion in the prep workspace (packaging-suggest.js).
   Saved with PUT /settings {packagingSizes | packagingRules}; the server checks every row
   (shared/packaging.util.ts). Admin only (the settings route is admin-only too). Clicks go
   through data-act — names are typed by people and never enter an inline handler. */
(function () {
  'use strict';
  const en = () => typeof currentLang !== 'undefined' && currentLang === 'en';
  const T = (ar, e) => (en() ? e : ar);
  const E = v => (typeof esc === 'function' ? esc(v) : String(v ?? ''));
  const DEFAULT_RULES = { marginCm: 2, maxFlyerPieces: 4, rigidToBox: true, overweightUp: true };

  const state = { kind: 'flyer', editId: '', busy: false, error: '' };
  const host = () => document.getElementById('stg-packaging-card');
  const sizes = () => (Array.isArray(settings?.packagingSizes) ? settings.packagingSizes : []);
  const rules = () => ({ ...DEFAULT_RULES, ...(settings?.packagingRules || {}) });
  const cm = v => `${Number(v) || 0}`;

  function rowHtml(s) {
    const dims = s.kind === 'box' ? `${cm(s.width)} × ${cm(s.length)} × ${cm(s.height)}` : `${cm(s.width)} × ${cm(s.length)}`;
    return `<tr class="${s.active === false ? 'is-off' : ''}">
      <th scope="row"><b class="pks-code">${E(s.code)}</b></th>
      <td>${E(s.name || '—')}</td>
      <td><bdi class="pks-num">${dims} ${E(T('سم', 'cm'))}</bdi></td>
      <td><bdi class="pks-num">${Number(s.maxWeight) ? `${cm(s.maxWeight)} ${E(T('كجم', 'kg'))}` : '—'}</bdi></td>
      <td><span class="pks-pill${s.active === false ? ' is-off' : ''}">${E(s.active === false ? T('موقوف', 'Off') : T('مفعّل', 'Active'))}</span></td>
      <td><div class="pks-acts">
        <button type="button" class="btn btn-sm" data-act="edit" data-id="${E(s.id)}">${E(T('تعديل', 'Edit'))}</button>
        <button type="button" class="btn btn-sm" data-act="toggle" data-id="${E(s.id)}">${E(s.active === false ? T('تفعيل', 'Turn on') : T('إيقاف', 'Turn off'))}</button>
        <button type="button" class="btn btn-sm pks-del" data-act="delete" data-id="${E(s.id)}" aria-label="${E(T('حذف المقاس', 'Delete size'))} ${E(s.code)}">${E(T('حذف', 'Delete'))}</button>
      </div></td>
    </tr>`;
  }

  function tableHtml(kind) {
    const list = sizes().filter(s => s.kind === kind);
    const title = kind === 'box' ? T('الكراتين', 'Boxes') : T('الفلايرات', 'Mailers');
    const inside = kind === 'box' ? T('المقاس الداخلي (عرض × طول × ارتفاع)', 'Inside (W × L × H)') : T('المقاس الداخلي (عرض × طول)', 'Inside (W × L)');
    return `<div class="pks-group"><h3>${E(title)} <span>${list.length}</span></h3>
      ${list.length ? `<div class="pks-table-wrap"><table class="pks-table">
        <thead><tr><th scope="col">${E(T('الرمز', 'Code'))}</th><th scope="col">${E(T('الاسم', 'Name'))}</th><th scope="col">${E(inside)}</th><th scope="col">${E(T('أقصى وزن', 'Max weight'))}</th><th scope="col">${E(T('الحالة', 'Status'))}</th><th scope="col"><span class="sr-only">${E(T('إجراءات', 'Actions'))}</span></th></tr></thead>
        <tbody>${list.map(rowHtml).join('')}</tbody></table></div>`
        : `<p class="pks-empty">${E(kind === 'box' ? T('لا توجد كراتين بعد.', 'No boxes yet.') : T('لا توجد فلايرات بعد.', 'No mailers yet.'))}</p>`}
    </div>`;
  }

  function formHtml() {
    const editing = state.editId ? sizes().find(s => s.id === state.editId) : null;
    const v = editing || { kind: state.kind, code: '', name: '', width: '', length: '', height: '', maxWeight: '' };
    const kind = editing ? editing.kind : state.kind;
    const field = (id, label, value, attrs = '') => `<label class="pks-f"><span>${E(label)}</span><input id="pks-${id}" ${attrs} value="${E(value ?? '')}"></label>`;
    return `<div class="pks-form" data-kind="${kind}">
      <div class="pks-form-head"><b>${E(editing ? T(`تعديل المقاس ${editing.code}`, `Edit size ${editing.code}`) : T('إضافة مقاس', 'Add a size'))}</b>
        <div class="pks-seg" role="group" aria-label="${E(T('نوع التغليف', 'Packaging type'))}">
          <button type="button" data-act="kind" data-kind="flyer" aria-pressed="${kind === 'flyer'}" ${editing ? 'disabled' : ''}>${E(T('فلاير', 'Mailer'))}</button>
          <button type="button" data-act="kind" data-kind="box" aria-pressed="${kind === 'box'}" ${editing ? 'disabled' : ''}>${E(T('كرتونة', 'Box'))}</button>
        </div></div>
      <div class="pks-grid">
        ${field('code', T('الرمز', 'Code'), v.code, 'maxlength="10" placeholder="M"')}
        ${field('name', T('الاسم (اختياري)', 'Name (optional)'), v.name, `maxlength="60" placeholder="${E(kind === 'box' ? T('كرتونة متوسطة', 'Medium box') : T('فلاير متوسط', 'Medium mailer'))}"`)}
        ${field('width', T('العرض (سم)', 'Width (cm)'), v.width, 'inputmode="decimal" placeholder="35"')}
        ${field('length', T('الطول (سم)', 'Length (cm)'), v.length, 'inputmode="decimal" placeholder="45"')}
        ${kind === 'box' ? field('height', T('الارتفاع (سم)', 'Height (cm)'), v.height, 'inputmode="decimal" placeholder="25"') : ''}
        ${field('weight', T('أقصى وزن (كجم)', 'Max weight (kg)'), v.maxWeight || '', `inputmode="decimal" placeholder="${E(T('بدون حد', 'No limit'))}"`)}
      </div>
      ${state.error ? `<p class="pks-err" role="alert">${E(state.error)}</p>` : ''}
      <div class="pks-form-acts">
        <button type="button" class="btn btn-primary btn-sm" data-act="save" ${state.busy ? 'disabled aria-busy="true"' : ''}>${E(editing ? T('حفظ التعديل', 'Save changes') : T('إضافة المقاس', 'Add size'))}</button>
        ${editing ? `<button type="button" class="btn btn-sm" data-act="cancel">${E(T('إلغاء', 'Cancel'))}</button>` : ''}
        <span class="pks-hint">${E(kind === 'box' ? T('الكرتونة: العرض والطول والارتفاع من الداخل.', 'Box: inside width, length and height.') : T('الفلاير مسطّح: العرض والطول من الداخل فقط.', 'Mailer is flat: inside width and length only.'))}</span>
      </div>
    </div>`;
  }

  function rulesHtml() {
    const r = rules();
    return `<div class="pks-rules"><h3>${E(T('قواعد الاقتراح', 'Suggestion rules'))}</h3>
      <div class="pks-grid">
        <label class="pks-f"><span>${E(T('هامش حول القطع (سم)', 'Margin around the pieces (cm)'))}</span><input id="pks-margin" inputmode="decimal" value="${E(r.marginCm)}" data-rule="marginCm"></label>
        <label class="pks-f"><span>${E(T('أقصى عدد قطع في الفلاير', 'Most pieces in a mailer'))}</span><input id="pks-maxpieces" inputmode="numeric" value="${E(r.maxFlyerPieces)}" data-rule="maxFlyerPieces"></label>
      </div>
      <label class="pks-check"><input type="checkbox" data-rule="rigidToBox" ${r.rigidToBox ? 'checked' : ''}><span>${E(T('المنتج الصلب يذهب إلى كرتونة دائمًا', 'A rigid product always goes in a box'))}</span></label>
      <label class="pks-check"><input type="checkbox" data-rule="overweightUp" ${r.overweightUp ? 'checked' : ''}><span>${E(T('عند تجاوز الوزن انتقل إلى المقاس الأكبر', 'Too heavy for a size → the next bigger one'))}</span></label>
      <p class="pks-hint">${E(T('يُقترح أصغر مقاس مفعّل يتسع لقطع الطلب حسب «بيانات التغليف» في صفحة كل منتج. الاقتراح للمساعدة فقط ولا يمنع التحضير.', 'The smallest active size that fits the order’s pieces is suggested, from each product’s «Packing data». It is only a suggestion and never blocks preparation.'))}</p>
    </div>`;
  }

  function render(force) {
    const el = host();
    if (!el) return;
    if (typeof isAdmin === 'function' && !isAdmin()) { el.innerHTML = ''; el.hidden = true; return; }
    el.hidden = false;
    // Keep what is being typed in the form when a background refresh redraws the card.
    const typing = el.contains(document.activeElement) && document.activeElement.matches('.pks-form input');
    if (typing && !force) return;
    el.innerHTML = `<div class="stg-card-title">
        <div class="stg-card-title-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="M3.3 7.6 12 12l8.7-4.4M12 22V12"/></svg></div>
        <div class="stg-card-title-text"><strong>${E(T('مقاسات التغليف', 'Packaging sizes'))}</strong><span>${E(T('الفلايرات والكراتين المتوفرة بمقاساتها الداخلية — منها يُقترح مقاس كل طلب عند التجهيز.', 'The mailers and boxes you stock, by inside size — each order’s size is suggested from them during preparation.'))}</span></div>
      </div>
      ${formHtml()}${tableHtml('flyer')}${tableHtml('box')}${rulesHtml()}`;
  }

  async function saveSizes(list, okMsg) {
    state.busy = true; state.error = ''; render(true);
    try {
      const res = await api('/settings', { method: 'PUT', body: JSON.stringify({ packagingSizes: list }) });
      settings.packagingSizes = res?.packagingSizes || list;
      state.editId = '';
      if (okMsg && typeof toast === 'function') toast(okMsg);
      return true;
    } catch (e) {
      state.error = e?.message || T('تعذّر الحفظ', 'Could not save');
      return false;
    } finally { state.busy = false; render(true); }
  }

  function readForm() {
    const val = id => (document.getElementById('pks-' + id)?.value || '').trim();
    const num = id => { const raw = val(id).replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)); return raw === '' ? 0 : Number(raw); };
    const editing = state.editId ? sizes().find(s => s.id === state.editId) : null;
    const kind = editing ? editing.kind : state.kind;
    const row = { ...(editing || {}), kind, code: val('code'), name: val('name'), width: num('width'), length: num('length'), height: kind === 'box' ? num('height') : 0, maxWeight: num('weight'), active: editing ? editing.active !== false : true };
    if (!row.code) return { error: T('أدخل رمز المقاس (مثل M).', 'Enter a size code (like M).') };
    if (![row.width, row.length, row.height, row.maxWeight].every(Number.isFinite) || [row.width, row.length, row.height, row.maxWeight].some(v => v < 0)) return { error: T('أدخل أرقامًا صحيحة.', 'Enter valid numbers.') };
    if (!row.width || !row.length || (kind === 'box' && !row.height)) return { error: kind === 'box' ? T('أدخل العرض والطول والارتفاع.', 'Enter width, length and height.') : T('أدخل العرض والطول.', 'Enter width and length.') };
    if (sizes().some(s => s.kind === kind && s.id !== row.id && String(s.code).toLowerCase() === row.code.toLowerCase())) return { error: T(`الرمز «${row.code}» موجود بالفعل.`, `Code «${row.code}» already exists.`) };
    return { row, editing };
  }

  async function onClick(e) {
    const b = e.target.closest('[data-act]');
    if (!b || !host()?.contains(b) || state.busy) return;
    const act = b.dataset.act, id = b.dataset.id;
    if (act === 'kind') { state.kind = b.dataset.kind === 'box' ? 'box' : 'flyer'; state.error = ''; render(true); return; }
    if (act === 'cancel') { state.editId = ''; state.error = ''; render(true); return; }
    if (act === 'edit') { state.editId = id; state.error = ''; render(true); document.getElementById('pks-code')?.focus(); return; }
    if (act === 'save') {
      const r = readForm();
      if (r.error) { state.error = r.error; render(true); return; }
      const list = r.editing ? sizes().map(s => (s.id === r.row.id ? r.row : s)) : [...sizes(), r.row];
      await saveSizes(list, r.editing ? T('تم حفظ المقاس', 'Size saved') : T('تمت إضافة المقاس', 'Size added'));
      return;
    }
    if (act === 'toggle') { await saveSizes(sizes().map(s => (s.id === id ? { ...s, active: s.active === false } : s)), T('تم الحفظ', 'Saved')); return; }
    if (act === 'delete') {
      const s = sizes().find(x => x.id === id);
      const ok = typeof showConfirm === 'function' ? await showConfirm(T(`حذف المقاس «${s?.code || ''}»؟ لن يُقترح بعد ذلك.`, `Delete size «${s?.code || ''}»? It will no longer be suggested.`)) : true;
      if (ok) await saveSizes(sizes().filter(x => x.id !== id), T('تم حذف المقاس', 'Size deleted'));
    }
  }

  async function onRuleChange(e) {
    const input = e.target.closest('[data-rule]');
    if (!input || !host()?.contains(input)) return;
    const next = rules();
    const key = input.dataset.rule;
    if (input.type === 'checkbox') next[key] = input.checked;
    else {
      const v = Number(String(input.value).replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
      if (!Number.isFinite(v) || v < (key === 'maxFlyerPieces' ? 1 : 0)) { if (typeof toast === 'function') toast(T('قيمة غير صحيحة', 'Invalid value'), true); render(true); return; }
      next[key] = key === 'maxFlyerPieces' ? Math.round(v) : v;
    }
    try {
      const res = await api('/settings', { method: 'PUT', body: JSON.stringify({ packagingRules: next }) });
      settings.packagingRules = res?.packagingRules || next;
      if (typeof toast === 'function') toast(T('تم حفظ قواعد الاقتراح', 'Suggestion rules saved'));
    } catch (err) { if (typeof toast === 'function') toast(err?.message || T('تعذّر الحفظ', 'Could not save'), true); }
    render(true);
  }

  function onKey(e) {
    if (e.key !== 'Enter' || !e.target.matches?.('.pks-form input')) return;
    e.preventDefault(); e.stopPropagation();
    host()?.querySelector('[data-act="save"]')?.click();
  }

  document.addEventListener('click', onClick);
  document.addEventListener('change', onRuleChange);
  document.addEventListener('keydown', onKey, true);
  window.SouliaPackagingSettings = { render: () => render(false) };
})();
