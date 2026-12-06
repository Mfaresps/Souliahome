/* «تعويض شركة الشحن» — the invoice-page card (Dec 6, 2026).
   Backend: transactions/carrier-compensation.service.ts · rules: shared/failed-delivery-accounting.util.ts.

   One card on a sale whose delivery failed: what the failure cost Soulia, then every claim against the
   carrier — claimed → accepted (with the amount) → received, or rejected.
   ⚠ Where the money arrives decides the vault: «داخل تحويل بوسطة» is recorded by the transfer itself
     (never a second entry); «خارج التحويل» posts one vault entry when its arrival is recorded.
   Perms: open a claim = delivery-issues-close · record Bosta's answer / arrival / rejection = carrier-settle-approve. */
(function () {
  'use strict';
  const en = () => typeof currentLang !== 'undefined' && currentLang === 'en';
  const L = (ar, e) => (en() ? e : ar);
  const H = (s) => (typeof escHtml === 'function' ? escHtml(String(s ?? '')) : String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
  const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const money = (n) => `<bdi>${(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</bdi>`;
  const can = (p) => (typeof isAdmin === 'function' && isAdmin()) || (typeof hasPerm === 'function' && hasPerm(p));
  const VAULTS = ['كاش', 'فودافون كاش', 'Instapay', 'تحويل بنكي'];
  const REASONS = {
    lost: ['الشحنة فُقدت لدى شركة الشحن', 'Parcel lost by the carrier'],
    damaged: ['الشحنة تلفت لدى شركة الشحن', 'Parcel damaged by the carrier'],
    'courier-error': ['خطأ شركة الشحن في التوصيل', 'Carrier delivery error'],
    other: ['سبب آخر', 'Other reason'],
  };
  const reasonLabel = (v) => (REASONS[v] ? L(REASONS[v][0], REASONS[v][1]) : v);

  /** ⚠ Mirror of failedDeliveryEvents (shared/failed-delivery-accounting.util.ts) for one order — display only. */
  function lossOf(tx) {
    let cost = 0, recovered = 0, comp = 0;
    for (const a of tx.shipmentAttempts || []) {
      if (!a || !a.fault) continue;
      cost += Number(a.carrierFee) || 0;
      recovered += Number(a.customerCharge) || 0;
    }
    const fd = tx.failedDelivery;
    if (fd && fd.fault) {
      cost += (Number(fd.returnShipCost) || 0) + (Number(fd.goodsLossCost) || 0);
      recovered += Number(fd.shipRetained) || 0;
    }
    for (const c of tx.carrierCompensations || []) {
      if (['approved', 'received'].includes(c.status)) comp += Number(c.approvedAmount) || 0;
    }
    return { cost: r2(cost), recovered: r2(recovered), comp: r2(comp), net: r2(cost - recovered - comp) };
  }

  /** Shown on a sale whose delivery failed under the new rules, or that already carries a claim. */
  function applies(tx) {
    if (!tx || tx.type !== 'مبيعات') return false;
    if ((tx.carrierCompensations || []).length) return true;
    return !!(tx.failedDelivery?.fault || (tx.shipmentAttempts || []).some((a) => a && a.fault));
  }

  function statusHtml(c) {
    const map = {
      claimed: ['is-wait', L('بانتظار رد شركة الشحن', 'Awaiting the carrier')],
      approved: ['is-ok', c.channel === 'wallet' ? L('مقبول — يصل داخل تحويل بوسطة', 'Accepted — arrives in the Bosta transfer') : L('مقبول — يصل خارج التحويل', 'Accepted — paid outside the transfer')],
      received: ['is-done', L('تم الاستلام', 'Received')],
      rejected: ['is-no', L('مرفوض', 'Rejected')],
    };
    const [cls, txt] = map[c.status] || ['', c.status];
    return `<span class="ccp-pill ${cls}">${H(txt)}</span>`;
  }

  function claimHtml(tx, c) {
    const id = String(tx._id), cid = String(c._id);
    const acts = [];
    if (c.status === 'claimed' && can('carrier-settle-approve')) {
      acts.push(`<button class="btn btn-sm btn-primary" data-ccp="approve" data-tx="${H(id)}" data-c="${H(cid)}">${H(L('قبول التعويض', 'Record acceptance'))}</button>`);
    }
    if (c.status === 'approved' && c.channel === 'direct' && can('carrier-settle-approve')) {
      acts.push(`<button class="btn btn-sm btn-primary" data-ccp="receive" data-tx="${H(id)}" data-c="${H(cid)}">${H(L('تسجيل الاستلام', 'Record arrival'))}</button>`);
    }
    if ((c.status === 'claimed' || (c.status === 'approved' && !c.carrierPayoutId)) && can('carrier-settle-approve')) {
      acts.push(`<button class="btn btn-sm" data-ccp="reject" data-tx="${H(id)}" data-c="${H(cid)}">${H(L('رفض', 'Reject'))}</button>`);
    }
    const amount = ['approved', 'received'].includes(c.status) ? c.approvedAmount : c.claimedAmount;
    const meta = [reasonLabel(c.reason), c.bostaRef ? `${L('مرجع بوسطة', 'Bosta ref')} <bdi>${H(c.bostaRef)}</bdi>` : '',
      c.status === 'received' && c.vaultMethod ? H(c.vaultMethod) : '', c.status === 'approved' && c.channel === 'wallet' && c.carrierPayoutId ? H(L('دخل في تحويل قيد التسجيل', 'In a transfer being recorded')) : '']
      .filter(Boolean).join(' · ');
    return `<div class="ccp-claim">
      <div class="ccp-claim-top">${statusHtml(c)}<span class="ccp-amt">${money(amount)}</span></div>
      ${c.status === 'approved' || c.status === 'received' ? (Number(c.claimedAmount) !== Number(c.approvedAmount) ? `<div class="ccp-sub">${H(L('المطلوب', 'Claimed'))} ${money(c.claimedAmount)}</div>` : '') : ''}
      ${meta ? `<div class="ccp-sub">${meta}</div>` : ''}
      ${c.note ? `<div class="ccp-sub" dir="auto">${H(c.note)}</div>` : ''}
      ${acts.length ? `<div class="ccp-acts">${acts.join('')}</div>` : ''}
    </div>`;
  }

  function cardHtml(tx) {
    if (!applies(tx)) return '';
    const loss = lossOf(tx);
    const claims = tx.carrierCompensations || [];
    const open = claims.some((c) => c.status === 'claimed');
    const canClaim = can('delivery-issues-close');
    const rows = [
      `<div class="ccp-row"><span>${H(L('تكلفة فشل التوصيل', 'Failed-delivery cost'))}</span><span>${money(loss.cost)}</span></div>`,
      loss.recovered > 0 ? `<div class="ccp-row"><span>${H(L('محصّل من العميل', 'Paid by the customer'))}</span><span class="ccp-down">−${money(loss.recovered)}</span></div>` : '',
      loss.comp > 0 ? `<div class="ccp-row"><span>${H(L('تعويض مقبول', 'Accepted compensation'))}</span><span class="ccp-down">−${money(loss.comp)}</span></div>` : '',
      `<div class="ccp-row is-net"><span>${H(L('صافي الخسارة على سوليا', 'Net loss for Soulia'))}</span><span>${money(Math.max(0, loss.net))}</span></div>`,
    ].join('');
    return `<div class="inv2-card ccp-card" data-ccp-card="${H(String(tx._id))}">
      <div class="inv2-card-head"><span>${H(L('تعويض شركة الشحن', 'Carrier compensation'))}</span></div>
      <div class="ccp-body">
        <div class="ccp-sum">${rows}</div>
        <div class="ccp-note">${H(L('رسوم شركة الشحن لا تُخصم من الخزنة — تخصمها من تحويلها. والتعويض الذي يصل داخل التحويل يُسجَّل معه تلقائيًا.', 'Carrier fees never leave the vault — the carrier nets them out of its transfer. A compensation inside the transfer is recorded with it.'))}</div>
        ${claims.length ? `<div class="ccp-list">${claims.slice().reverse().map((c) => claimHtml(tx, c)).join('')}</div>` : ''}
        ${!open && canClaim ? `<button class="btn btn-sm ccp-new" data-ccp="claim" data-tx="${H(String(tx._id))}">${H(L('طلب تعويض من شركة الشحن', 'Claim compensation from the carrier'))}</button>` : ''}
      </div>
    </div>`;
  }

  // ── Dialogs ───────────────────────────────────────────────────────────────────────────────
  function dialog(title, body, onSave, saveLabel) {
    openModal(`
      <div class="fd-head"><div class="fd-head-txt"><h3>${H(title)}</h3></div>
        <button class="modal-x" onclick="closeModal()" aria-label="${H(L('إغلاق', 'Close'))}">&times;</button></div>
      <div class="fd-modal-body ccp-form">${body}<div class="ccp-err" id="ccp-err" role="alert" hidden></div></div>
      <div class="fd-modal-foot">
        <button class="btn" onclick="closeModal()">${H(L('إلغاء', 'Cancel'))}</button>
        <button class="btn btn-primary" id="ccp-save">${H(saveLabel)}</button>
      </div>`, 'width:min(94vw,440px);max-width:440px;padding:0;overflow:hidden', { lockDismiss: true });
    const btn = document.getElementById('ccp-save');
    btn.addEventListener('click', async () => {
      if (btn.disabled) return;
      const err = document.getElementById('ccp-err');
      err.hidden = true;
      btn.disabled = true;
      try {
        await onSave();
      } catch (e) {
        err.textContent = e?.message || String(e);
        err.hidden = false;
        btn.disabled = false;
      }
    });
    if (typeof _pmEnhanceSelects === 'function') _pmEnhanceSelects(document.querySelector('.ccp-form'));
    document.querySelector('.ccp-form input')?.focus();
  }
  const val = (id) => document.getElementById(id)?.value ?? '';
  const num = (id) => Number(String(val(id)).replace(/[^\d.]/g, ''));
  const field = (id, label, input, hint) => `<div class="fd-block"><label class="fd-block-lbl" for="${id}">${H(label)}</label>${input}${hint ? `<div class="fd-hint">${H(hint)}</div>` : ''}</div>`;
  const amountInput = (id, v) => `<div class="fd-row"><div class="fd-input-wrap"><input type="number" id="${id}" min="0" step="0.01" class="fd-num" inputmode="decimal" value="${v || ''}"><span class="fd-unit">${H(L('ج', 'EGP'))}</span></div></div>`;
  async function done(txId, msg) {
    closeModal();
    if (typeof toast === 'function') toast(msg);
    if (typeof _fdRefreshAfterAction === 'function') await _fdRefreshAfterAction(txId);
  }
  const txOf = (id) => (typeof transactions !== 'undefined' ? transactions : []).find((x) => String(x._id) === String(id));
  const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body || {}) });

  function openClaim(txId) {
    const tx = txOf(txId) || {};
    const loss = lossOf(tx);
    const fdOutcome = tx.failedDelivery?.outcome;
    const reason = fdOutcome === 'lost' ? 'lost' : 'courier-error';
    dialog(L('طلب تعويض من شركة الشحن', 'Claim compensation'), [
      field('ccp-reason', L('السبب', 'Reason'), `<select id="ccp-reason">${Object.keys(REASONS).map((k) => `<option value="${k}"${k === reason ? ' selected' : ''}>${H(reasonLabel(k))}</option>`).join('')}</select>`),
      field('ccp-amount', L('المبلغ المطلوب', 'Amount claimed'), amountInput('ccp-amount', loss.net > 0 ? loss.net : ''),
        L('مقترح: صافي الخسارة على هذا الطلب. عدّله حسب ما ستطلبه من شركة الشحن.', 'Suggested: this order’s net loss. Adjust it to what you will claim.')),
      field('ccp-note', L('ملاحظة', 'Note'), `<input type="text" id="ccp-note" class="fd-note" placeholder="${H(L('رقم الشكوى لدى بوسطة أو أي تفاصيل', 'Bosta ticket number or details'))}">`),
    ].join(''), async () => {
      await post(`/transactions/${txId}/carrier-compensation`, { reason: val('ccp-reason'), amount: num('ccp-amount'), note: val('ccp-note').trim() });
      await done(txId, L('تم تسجيل طلب التعويض', 'Claim recorded'));
    }, L('تسجيل الطلب', 'Record claim'));
  }

  function openApprove(txId, claimId) {
    const c = (txOf(txId)?.carrierCompensations || []).find((x) => String(x._id) === String(claimId)) || {};
    dialog(L('قبول التعويض', 'Record acceptance'), [
      field('ccp-amount', L('المبلغ الذي وافقت عليه شركة الشحن', 'Amount the carrier accepted'), amountInput('ccp-amount', c.claimedAmount)),
      `<div class="fd-block"><div class="fd-block-lbl">${H(L('كيف سيصل التعويض؟', 'How will it arrive?'))}</div>
        <div class="fd-radios" id="ccp-channel">
          <button type="button" class="fd-radio on" data-v="wallet">${H(L('داخل تحويل بوسطة', 'Inside the Bosta transfer'))}</button>
          <button type="button" class="fd-radio" data-v="direct">${H(L('خارج التحويل', 'Outside the transfer'))}</button>
        </div>
        <div class="fd-hint" id="ccp-channel-hint">${H(L('يُضاف إلى المتوقع في تحويل بوسطة القادم ويُسجَّل معه — لا قيد خزنة منفصل.', 'Added to the expected Bosta transfer and recorded with it — no separate vault entry.'))}</div></div>`,
      field('ccp-ref', L('مرجع بوسطة', 'Bosta reference'), `<input type="text" id="ccp-ref" class="fd-note" placeholder="${H(L('اختياري', 'Optional'))}">`),
    ].join(''), async () => {
      const channel = document.querySelector('#ccp-channel .fd-radio.on')?.dataset.v || '';
      await post(`/transactions/${txId}/carrier-compensation/${claimId}/approve`, { amount: num('ccp-amount'), channel, bostaRef: val('ccp-ref').trim() });
      await done(txId, L('تم تسجيل قبول التعويض', 'Acceptance recorded'));
    }, L('حفظ', 'Save'));
    document.querySelectorAll('#ccp-channel .fd-radio').forEach((b) => b.addEventListener('click', () => {
      document.querySelectorAll('#ccp-channel .fd-radio').forEach((x) => x.classList.toggle('on', x === b));
      const hint = document.getElementById('ccp-channel-hint');
      if (hint) hint.textContent = b.dataset.v === 'wallet'
        ? L('يُضاف إلى المتوقع في تحويل بوسطة القادم ويُسجَّل معه — لا قيد خزنة منفصل.', 'Added to the expected Bosta transfer and recorded with it — no separate vault entry.')
        : L('يُسجَّل في الخزنة عند تسجيل استلامه.', 'Entered in the vault when its arrival is recorded.');
    }));
  }

  function openReceive(txId, claimId) {
    const c = (txOf(txId)?.carrierCompensations || []).find((x) => String(x._id) === String(claimId)) || {};
    const today = new Date().toISOString().slice(0, 10);
    dialog(L('تسجيل استلام التعويض', 'Record arrival'), [
      `<div class="fd-hint">${L('المبلغ', 'Amount')}: ${money(c.approvedAmount)}</div>`,
      field('ccp-vault', L('الخزنة التي استلمت المبلغ', 'Vault that received it'), `<select id="ccp-vault" data-icons="pay-method"><option value="">${H(L('اختر الخزنة', 'Choose a vault'))}</option>${VAULTS.map((v) => `<option value="${H(v)}">${H(typeof _payMethodLabel === 'function' ? _payMethodLabel(v) : v)}</option>`).join('')}</select>`),
      field('ccp-date', L('تاريخ الاستلام', 'Date received'), `<input type="date" id="ccp-date" value="${today}" max="${today}">`),
    ].join(''), async () => {
      if (!val('ccp-vault')) throw new Error(L('اختر الخزنة التي استلمت التعويض', 'Choose the vault that received it'));
      await post(`/transactions/${txId}/carrier-compensation/${claimId}/receive`, { vaultMethod: val('ccp-vault'), date: val('ccp-date') });
      await done(txId, L('تم تسجيل التعويض في الخزنة', 'Compensation entered in the vault'));
    }, L('تسجيل في الخزنة', 'Enter in the vault'));
  }

  function openReject(txId, claimId) {
    dialog(L('رفض التعويض', 'Reject compensation'), field('ccp-note', L('السبب', 'Reason'), `<input type="text" id="ccp-note" class="fd-note">`), async () => {
      await post(`/transactions/${txId}/carrier-compensation/${claimId}/reject`, { note: val('ccp-note').trim() });
      await done(txId, L('تم تسجيل رفض التعويض', 'Rejection recorded'));
    }, L('تسجيل الرفض', 'Record rejection'));
  }

  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('[data-ccp]');
    if (!b || b.disabled) return;
    e.preventDefault();
    const tx = b.dataset.tx, c = b.dataset.c;
    if (b.dataset.ccp === 'claim') openClaim(tx);
    else if (b.dataset.ccp === 'approve') openApprove(tx, c);
    else if (b.dataset.ccp === 'receive') openReceive(tx, c);
    else if (b.dataset.ccp === 'reject') openReject(tx, c);
  });

  window.SouliaCompensation = { cardHtml, lossOf, applies };
})();
