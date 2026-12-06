/* ════════════════════════════════════════════════════════════════
   Paymob — online payments recorded as ordinary deposits (backend: paymob/)

   Where it shows:
   - A deposit receipt from Paymob: a Paymob card instead of a transfer image (receiptTileHtml).
   - The order quick view: the order's Paymob state + «مزامنة Paymob» (orderBannerHtml).
   - Vault ← «Paymob» (admin): status + switch, figures, «يحتاج إجراء», payments, fees, payouts.

   ⚠ The browser decides nothing about money: every figure comes from /paymob/*, and the
     server re-checks every action. A sync only asks Shopify and Paymob and books what Paymob confirmed.
   ⚠ Payment ids and amounts are data typed by nobody here, but customer names are — everything
     drawn goes through escH, and every click is a data-act delegation (no inline JS strings).
═══════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const english = () => typeof currentLang !== 'undefined' && currentLang === 'en';
  const text = (ar, en) => (english() ? en : ar);
  const escH = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const admin = () => typeof isAdmin === 'function' && isAdmin();
  const money = (n) => `<bdi class="pmb-num">${(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</bdi>`;
  const loc = () => (english() ? 'en-GB' : 'ar-EG-u-nu-latn');
  const when = (s) => {
    if (!s) return '—';
    const d = new Date(String(s).replace(' ', 'T'));
    return Number.isNaN(d.getTime()) ? escH(s) : d.toLocaleString(loc(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
  };
  /**
   * The transaction's own page in the Paymob dashboard (owner's format, Dec 3, 2026):
   * …/transactions/587541800?status=all&start_date=<paid day − 29>&end_date=<paid day>. The dashboard opens the
   * transaction by its id; the date window is the list it returns to. Digits only — never a typed value.
   */
  function dashboardUrl(id, paidAt) {
    const tx = String(id || '').replace(/\D/g, '');
    if (!tx) return '';
    const q = new URLSearchParams({ status: 'all' });
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(paidAt || ''));
    if (m) {
      const end = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
      const start = new Date(end.getTime() - 29 * 86400000);
      q.set('start_date', start.toISOString().slice(0, 10));
      q.set('end_date', end.toISOString().slice(0, 10));
    }
    return `https://eg.dashboard.paymob.com/transactions/${tx}?${q.toString()}`;
  }
  const EXT = '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>';
  /** «#587541800 ↗» — opens the transaction in the Paymob dashboard (new tab); a click never reaches the row under it. */
  function txLinkHtml(id, paidAt, hash = true) {
    const url = dashboardUrl(id, paidAt);
    const label = `${hash ? '#' : ''}${escH(String(id || '').replace(/^#/, ''))}`;
    if (!url) return label ? `<bdi class="pmb-id">${label}</bdi>` : '';
    const tip = text('فتح العملية في لوحة Paymob', 'Open the transaction in the Paymob dashboard');
    return `<a class="pmb-txlink" href="${escH(url)}" target="_blank" rel="noopener noreferrer" title="${escH(tip)}" aria-label="${escH(tip + ' ' + label)}" onclick="event.stopPropagation()"><bdi class="pmb-id">${label}</bdi>${EXT}</a>`;
  }
  const day = (s) => {
    if (!s) return '—';
    const d = new Date(String(s).slice(0, 10) + 'T12:00:00');
    return Number.isNaN(d.getTime()) ? escH(s) : d.toLocaleDateString(loc(), { day: 'numeric', month: 'short' });
  };
  const toastMsg = (m, err) => { if (typeof toast === 'function') toast(m, !!err); };
  const errText = (e) => (e && (e.message || e.error)) || text('حدث خطأ', 'Something went wrong');

  const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M2.5 9.5h19"/><path d="M15.5 15h3"/><path d="M6 15l1.6 1.6L10.8 13"/></svg>';
  /** Booked: the payment row under the banner already carries the Paymob icon — the banner shows a tick, not a second icon. */
  const CHECK = '<span class="pmb-check" aria-hidden="true"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></span>';
  const SYNC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 0 1-15.5 6.2"/><path d="M3 12A9 9 0 0 1 18.5 5.8"/><path d="M18.5 2v3.8h-3.8M5.5 22v-3.8h3.8"/></svg>';
  /** A neutral row marker (needs-action rows) — not the brand. */
  const icon = (size = 16) => `<span class="pmb-ico" style="width:${size}px;height:${size}px">${ICON}</span>`;
  /**
   * The official Paymob wordmark (/paymob-logo.svg, downloaded from paymob.com, 148×32, plain paths).
   * ⚠ The file is drawn in WHITE (made for Paymob's dark site): it is used as a CSS mask and painted with
   *   `currentColor`, so it reads on light and dark surfaces alike. Never <img> it on a white card.
   */
  /** The square Paymob icon (/paymob-icon.png, supplied by the owner) — for small and repeated spots. */
  const mark = (s = 18) => `<img class="pmb-mark" src="/paymob-icon.png" width="${s}" height="${s}" alt="Paymob" loading="lazy" decoding="async">`;
  const logo = (h = 14) => `<span class="pmb-logo" role="img" aria-label="Paymob" style="height:${h}px;width:${Math.round(h * 148 / 32)}px"></span>`;

  const SOURCE = (t) => (/wallet/i.test(t) ? text('محفظة إلكترونية', 'Mobile wallet') : /card/i.test(t) ? text('بطاقة', 'Card') : t ? escH(t) : text('دفع إلكتروني', 'Online payment'));

  // ── how the customer paid, as a mark (like the Paymob dashboard): card scheme, wallet, valU, kiosk … ──
  const tile = (bg, word, w, size, style = '') => `<rect x=".5" y=".5" width="35" height="21" rx="3.5" fill="${bg}"/><text x="18" y="15" text-anchor="middle" textLength="${w}" lengthAdjust="spacingAndGlyphs" font-family="Arial,Helvetica,sans-serif" font-size="${size}" font-weight="800" ${style} fill="#fff">${word}</text>`;
  const line = (body) => `<g transform="translate(7)" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${body}</g>`;
  const METHOD = {
    mastercard: ['Mastercard', '<circle cx="13" cy="11" r="10" fill="#EB001B"/><circle cx="23" cy="11" r="10" fill="#F79E1B"/><path d="M18 2.34A10 10 0 0 1 18 19.66 10 10 0 0 1 18 2.34Z" fill="#FF5F00"/>'],
    visa: ['Visa', tile('#1434CB', 'VISA', 25, 11, 'font-style="italic"')],
    amex: ['American Express', tile('#006FCF', 'AMEX', 27, 10)],
    meeza: ['Meeza', tile('#5B2A86', 'meeza', 28, 10)],
    valu: ['valU', tile('#0B8F8C', 'valU', 23, 11)],
    wallet: [null, line('<path d="M18.5 6V4.2A1.7 1.7 0 0 0 16.8 2.5H4.4a2.2 2.2 0 0 0 0 4.4h14.1a1.5 1.5 0 0 1 1.5 1.5v9.1a2 2 0 0 1-2 2H4.2a2 2 0 0 1-2-2V4.7"/><path d="M20 11h-4.2a2.1 2.1 0 0 0 0 4.2H20"/><path d="M15.9 13.1h.01"/>')],
    kiosk: [null, line('<path d="M3 9.5V19h16V9.5"/><path d="M2 9l1.6-6h14.8L20 9z"/><path d="M8.5 19v-5h5v5"/>')],
    installment: [null, line('<rect x="2.5" y="4" width="17" height="15" rx="2"/><path d="M2.5 9h17M7 2v4M15 2v4M8 14h6"/>')],
    card: [null, line('<rect x="1.5" y="3.5" width="19" height="15" rx="2.2"/><path d="M1.5 8.5h19M5.5 14h4"/>')],
  };
  /** Which mark: the card's scheme, else the kind of payment. An unknown scheme is the plain card — never a guess. */
  function methodKey(p) {
    const src = String(p?.sourceType || ''); const brand = String(p?.cardBrand || '');
    if (/wallet/i.test(src)) return 'wallet';
    if (/valu/i.test(src)) return 'valu';
    if (/kiosk|aman|masary|cash/i.test(src)) return 'kiosk';
    if (/bnpl|installment/i.test(src)) return 'installment';
    if (/card/i.test(src)) return /master/i.test(brand) ? 'mastercard' : /visa/i.test(brand) ? 'visa' : /amex|american/i.test(brand) ? 'amex' : /meeza/i.test(brand) ? 'meeza' : 'card';
    return '';
  }
  const methodName = (p) => METHOD[methodKey(p)]?.[0] || String((/card/i.test(p?.sourceType || '') && p?.cardBrand) || '') || '';
  function methodIcon(p, h = 16) {
    const key = methodKey(p); if (!key) return '';
    const name = methodName(p) || text({ wallet: 'محفظة إلكترونية', kiosk: 'منفذ دفع نقدي', installment: 'تقسيط', card: 'بطاقة' }[key], { wallet: 'Mobile wallet', kiosk: 'Cash payment point', installment: 'Installments', card: 'Card' }[key]);
    return `<svg class="pmb-way is-${key}" viewBox="0 0 36 22" width="${Math.round(h * 36 / 22)}" height="${h}" role="img" aria-label="${escH(name)}"><title>${escH(name)}</title>${METHOD[key][1]}</svg>`;
  }
  /** Mark + number: «[Mastercard] •••• 1559», «[wallet] محفظة إلكترونية 010•••••575». A scheme's mark is its name; anything else keeps its words. */
  function methodHtml(p, h) {
    const key = methodKey(p); const named = METHOD[key]?.[0] && p?.masked;
    const words = named ? '' : methodName(p) ? escH(methodName(p)) : SOURCE(p?.sourceType);
    return `<span class="pmb-method">${methodIcon(p, h)}${words ? `<span>${words}</span>` : ''}${p?.masked ? `<bdi dir="ltr">${escH(p.masked)}</bdi>` : ''}</span>`;
  }

  // ── receipt card (instead of a transfer image) ────────────────────────────────────────────
  function receiptTileHtml(r) {
    const p = r.paymob || {};
    const tip = `${text('دفع إلكتروني عبر Paymob', 'Paid online via Paymob')} · ${SOURCE(p.sourceType)} ${p.masked || ''} · ${text('عملية', 'Transaction')} ${p.transactionId || ''}`;
    const short = /wallet/i.test(p.sourceType) ? text('محفظة', 'Wallet') : /card/i.test(p.sourceType) ? text('بطاقة', 'Card') : '';
    return `<div class="spdep-thumb pmb-thumb" role="img" title="${escH(tip)}" aria-label="${escH(tip)}">${mark(22)}${methodKey(p) ? methodIcon(p, 12) : short ? `<small>${escH(short)}</small>` : ''}</div>`;
  }

  /**
   * A Paymob payment in the order's payment card. Not a transfer receipt: no image, no sender, no OCR —
   * so it gets its own words: «مدفوع إلكترونيًا», «تفاصيل الدفعة», «ردّ المبلغ» (the refund is booked here
   * and carried out in the Paymob dashboard). The wordmark IS the method name, so it is never repeated.
   */
  /**
   * The payment's facts in Paymob's own terms, so they can be matched one to one with the Paymob dashboard
   * (Transaction ID #587541800, Order ID #669465151 …). [Arabic label, Paymob term, value HTML].
   */
  function paymobFactRows(p, r) {
    const hash = (v) => (v ? `<bdi class="pmb-id">#${escH(String(v).replace(/^#/, ''))}</bdi>` : '');
    const method = `${methodHtml(p)}${/card/i.test(p.sourceType || '') && p.issuerBank ? ` · ${escH(p.issuerBank)}` : ''}`;
    const paid = Number(p.paidAmount) || Number(r.amount) || 0;
    const fee = Number(p.feeTotal) || 0;
    return [
      [text('رقم العملية', 'Transaction'), 'Transaction ID', txLinkHtml(p.transactionId, p.paidAt)],
      [text('رقم الطلب في Paymob', 'Paymob order'), 'Order ID', hash(p.paymobOrderId)],
      [text('رقم الربط مع Shopify', 'Shopify link'), 'Merchant order ID', p.paymentId ? `<bdi class="pmb-id">${escH(p.paymentId)}</bdi>` : ''],
      [text('طريقة الدفع', 'Payment method'), 'Payment method', method],
      [text('مرجع المحفظة / البنك', 'Wallet / bank reference'), 'Other References', p.otherReference ? `<bdi class="pmb-id">${escH(p.otherReference)}</bdi>` : ''],
      [text('اسم الدافع', 'Payer'), 'Full name', p.payerName ? `<span dir="auto">${escH(p.payerName)}</span>` : ''],
      [text('وقت الدفع', 'Paid at'), 'Created', when(p.paidAt)],
      [text('الإجمالي', 'Total'), 'Total amount', money(paid)],
      // Fees leave the payment: a red minus, so the net below reads as total − fees at a glance.
      fee ? [text('رسوم Paymob', 'Paymob fees'), 'Total Fees', `<bdi class="pmb-num pmb-neg">−${(Number(fee) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</bdi>`] : null,
      fee ? [text('الصافي', 'Net'), 'Net amount', money(paid - fee), 'is-net'] : null,
      [text('التكامل', 'Integration'), 'Integration ID', hash(p.integrationId)],
      p.valueDate ? [text('يُحوَّل للبنك', 'Payout to the bank'), '', day(p.valueDate)] : null,
    ].filter((x) => x && x[2]);
  }
  /** <div><dt>label <small>Paymob term</small></dt><dd>value</dd></div> — the term only in Arabic (in English it IS the label). */
  const factHtml = (x) => `<div${x[3] ? ` class="${x[3]}"` : ''}><dt>${escH(x[0])}${x[1] && !english() ? ` <small class="pmb-term">${escH(x[1])}</small>` : ''}</dt><dd>${x[2]}</dd></div>`;

  function receiptRowHtml(o, r, opts = {}) {
    const p = r.paymob || {};
    const rid = String(r.id || '');
    const refunded = r.status === 'مُسترد';
    const reductions = (r.paymobReductions || []).filter((x) => x.state !== 'booking').reduce((s, x) => s + (Number(x.amount) || 0), 0);
    const chip = refunded
      ? `<span class="pmb-chip is-neu">${escH(text('رُدّ للعميل', 'Refunded'))}</span>`
      : `<span class="pmb-chip is-ok">${escH(text('مدفوع إلكترونيًا', 'Paid online'))}</span>`;
    const facts = [
      ...paymobFactRows(p, r),
      reductions > 0 ? [text('رُدّ منه عبر Paymob', 'Refunded by Paymob'), '', money(reductions)] : null,
      r.vaultTxNo ? [text('قيد الخزنة', 'Vault entry'), '', `<bdi>${escH(r.vaultTxNo)}</bdi>`] : null,
    ].filter(Boolean);
    const key = JSON.stringify([String(o._id || ''), rid]);
    const openSet = typeof _spPeekDetailsOpen !== 'undefined' ? _spPeekDetailsOpen : null;
    const details = `<details class="spdep-peek-details pmb-rdetails" data-rid="${escH(rid)}" data-receipt-key="${escH(key)}"${openSet && openSet.has(key) ? ' open' : ''}${typeof _spPeekDetailsToggle === 'function' ? ' ontoggle="_spPeekDetailsToggle(this)"' : ''}><summary${typeof _spPeekDetailsClick === 'function' ? ' onclick="_spPeekDetailsClick(event,this)"' : ''}><span>${escH(text('تفاصيل الدفعة', 'Payment details'))}</span><svg class="spdep-details-arrow" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></summary>
      <dl class="pmb-rfacts">${facts.map(factHtml).join('')}</dl>
      <div class="pmb-plog-wrap"><b>${escH(text('سجل الدفعة', 'Payment log'))}</b><div data-pmb-log ${o.type === 'مبيعات' ? `data-pmb-log-tx="${escH(o._id)}"` : `data-pmb-log-order="${escH(o._id)}"`}></div></div>
      ${admin() && p.transactionId ? `<button type="button" class="pmb-link pmb-refresh-pay" data-pmb-act="refresh-pay" data-id="${escH(p.transactionId)}">${escH(text('تحديث من Paymob', 'Refresh from Paymob'))}</button>` : ''}</details>`;
    const canRefund = opts.editable && admin() && !opts.hideRefund && ((r.status === 'معتمد' && r.vaultEntryId) || (refunded && !r.refundVaultEntryId));
    const refund = canRefund && typeof _spReceiptJs === 'function'
      ? `<button type="button" class="btn btn-outline btn-sm spdep-action" title="${escH(text('يُسجَّل الرد في الحسابات من قسم Paymob، ثم يُنفَّذ للعميل من لوحة Paymob', 'Books the refund from the Paymob segment; carry it out in the Paymob dashboard'))}" onclick="_spReceiptAction(${_spReceiptJs(String(o._id || ''))},${_spReceiptJs(rid)},'refund',this)">${typeof _spDepIcon === 'function' ? _spDepIcon('refund') : ''}${escH(text('ردّ المبلغ', 'Refund'))}</button>` : '';
    return `<article class="spdep-row pmb-rrow" data-push-receipt-id="${escH(rid)}">
      <div class="pmb-rmain"><span class="pmb-rlogo">${mark(28)}</span>
        <div class="pmb-rdata"><div class="pmb-rhead"><b>${typeof fmtJ === 'function' ? `<bdi>${fmtJ(r.amount || 0)}</bdi>` : money(r.amount)}</b>${chip}</div>
          <span class="pmb-rsub">${methodHtml(p)}</span></div></div>
      ${r.refundReason ? `<small class="spdep-peek-reason">${escH(r.refundReason)}</small>` : ''}
      <div class="spdep-peek-footer">${details}<div class="spdep-actions">${refund}</div></div>
    </article>`;
  }

  /**
   * «سجل العربون» → a Paymob row's details. Same frame as the transfer window (`dep-transfer`), but the facts
   * of an online payment: Paymob transaction, method + masked payer, paid time, payout date, vault entry.
   * No image (there is none), no sender name, no bank.
   */
  function logDetailsHtml(r) {
    const p = r.paymob || {};
    const order = r.orderNumber ? '#' + String(r.orderNumber).replace(/^#+/, '') : '—';
    const st = r.status === 'مُسترد' ? ['neu', text('رُدّ للعميل', 'Refunded')] : ['ok', text('مدفوع إلكترونيًا', 'Paid online')];
    const rows = [
      ...paymobFactRows(p, r),
      [text('الطلب', 'Order'), '', `<bdi>${escH(order)}</bdi>${r.client ? ` · <span dir="auto">${escH(r.client)}</span>` : ''}`],
      [text('رقم حركة الخزنة', 'Vault entry'), '', r.vaultTxNo ? `<bdi>${escH(r.vaultTxNo)}</bdi>` : '—'],
      [text('سُجّلت تلقائيًا', 'Booked automatically'), '', when(r.reviewedAt || r.submittedAt)],
    ];
    return `<section class="dep-transfer pmb-logwin">
      <header class="dep-transfer-header"><div><small>${escH(text('دفعة إلكترونية', 'Online payment'))}</small><h3 class="pmb-logwin-brand">${logo(20)}</h3></div><span class="pmb-chip is-${st[0]}">${escH(st[1])}</span></header>
      <div class="dep-transfer-amount"><bdi>${escH(typeof fmtN === 'function' ? fmtN(r.amount) : String(r.amount))}</bdi><span>${escH(text('جنيه مصري', 'EGP'))}</span></div>
      <div class="pmb-logwin-route">
        <div><small>${escH(text('دفع العميل', 'The customer paid'))}</small><b>${methodHtml(p, 18)}</b></div>
        <span class="pmb-logwin-arrow" aria-hidden="true">↓</span>
        <div><small>${escH(text('دخلت', 'Into'))}</small><b>${mark(18)} <span>${escH(text('قسم Paymob بالخزنة', 'The vault’s Paymob segment'))}</span></b></div>
      </div>
      <dl class="dep-transfer-fields">${rows.map(factHtml).join('')}</dl>
      <p class="pmb-hint">${escH(text('أكدتها Paymob نفسها، فلا تحتاج صورة تحويل ولا مراجعة.', 'Confirmed by Paymob itself — no transfer image, no review.'))}</p>
      <footer class="dep-transfer-footer"><button class="btn btn-primary" onclick="${typeof _depLogCloseDetails === 'function' ? '_depLogCloseDetails()' : 'closeModal()'}">${escH(text('إغلاق', 'Close'))}</button></footer>
    </section>`;
  }

  /** One line under a Paymob receipt: «محفظة إلكترونية 010•••••575 · عملية 587541800». */
  function receiptLineHtml(r) {
    const p = r.paymob || {};
    return `<span class="pmb-rline">${methodHtml(p, 14)} · ${text('عملية', 'Txn')} ${txLinkHtml(p.transactionId, p.paidAt, false)}</span>`;
  }

  // ── order state in the quick view ─────────────────────────────────────────────────────────
  const STATE = {
    booked: { tone: 'ok', ar: 'مدفوع عبر Paymob — سُجّلت الدفعة', en: 'Paid via Paymob — payment booked' },
    pending: { tone: 'warn', ar: 'دفعة Paymob لم تُسجَّل بعد', en: 'Paymob payment not booked yet' },
    review: { tone: 'bad', ar: 'دفعة Paymob تحتاج مراجعة', en: 'Paymob payment needs review' },
    test: { tone: 'neu', ar: 'دفعة تجريبية — ليست مالًا حقيقيًا', en: 'Test payment — not real money' },
    dismissed: { tone: 'neu', ar: 'استُبعدت دفعة Paymob', en: 'Paymob payment dismissed' },
  };
  /**
   * «booked» but no approved Paymob payment on the order — say exactly which case it is (it used to read «refunded»
   * whatever happened): refunded in our books and carried out at Paymob · refunded in our books only (refund the
   * customer in the Paymob dashboard) · no payment on the order at all (a restore/sync dropped it — being booked again).
   */
  function bookedNoPayment(o, pm) {
    const refunded = (o.depositReceipts || []).some((r) => r.source === 'paymob' && r.status === 'مُسترد');
    if (!refunded) return { tone: 'warn', ar: 'دفعة Paymob غير موجودة على الطلب — جارٍ إعادة تسجيلها', en: 'The Paymob payment is missing from the order — booking it again' };
    if (pm.refundState === 'due-at-paymob') return { tone: 'warn', ar: 'رُدّ المبلغ في الحسابات — نفّذ الرد للعميل من لوحة Paymob', en: 'Refunded in our books — refund the customer in the Paymob dashboard' };
    if (pm.refundState === 'matched') return { tone: 'neu', ar: 'رُدّت دفعة Paymob للعميل', en: 'The Paymob payment was refunded to the customer' };
    return { tone: 'neu', ar: 'رُدّ المبلغ في الحسابات — بانتظار تأكيد Paymob', en: 'Refunded in our books — waiting for Paymob to confirm' };
  }
  function orderBannerHtml(o) {
    const pm = o && o.paymob;
    if (!pm || !pm.status || pm.status === 'none') {
      return pm && pm.failedAttempts ? `<div class="pmb-banner is-neu">${mark(18)}<span>${escH(text('محاولات دفع Paymob لم تكتمل — لا توجد دفعة', 'Paymob attempts did not complete — no payment'))}</span></div>` : '';
    }
    let s = STATE[pm.status] || STATE.pending;
    if (pm.status === 'booked') {
      const paid = (o.depositReceipts || []).filter((r) => r.source === 'paymob' && r.status === 'معتمد').reduce((n, r) => n + (Number(r.amount) || 0), 0);
      const total = Number(o.total) || 0;
      s = paid >= total - 0.5
        ? { tone: 'ok', ar: 'مدفوع بالكامل عبر Paymob — لا تحصيل عند الاستلام', en: 'Paid in full via Paymob — nothing to collect on delivery' }
        : paid > 0 ? { tone: 'ok', ar: 'مدفوع جزئيًا عبر Paymob — يُحصَّل الباقي عند الاستلام', en: 'Partly paid via Paymob — the rest is collected on delivery' }
          : bookedNoPayment(o, pm);
    }
    const msg = pm.message && pm.status !== 'booked' && pm.status !== 'test' ? `<small>${escH(pm.message)}</small>` : '';
    const canSync = ['pending', 'review'].includes(pm.status);
    const sync = canSync ? `<button type="button" class="pmb-mini" data-pmb-act="sync" data-id="${escH(o._id)}">${SYNC}<span>${escH(text('مزامنة Paymob', 'Sync Paymob'))}</span></button>` : '';
    const dismiss = canSync && admin() ? `<button type="button" class="pmb-link" data-pmb-act="dismiss" data-id="${escH(o._id)}">${escH(text('استبعاد', 'Dismiss'))}</button>` : '';
    const actions = sync || dismiss ? `<span class="pmb-banner-a">${sync}${dismiss}</span>` : '';
    return `<div class="pmb-banner is-${s.tone}" role="status"><span class="pmb-banner-h">${pm.status === 'booked' && s.tone === 'ok' ? CHECK : mark(20)}<b>${escH(english() ? s.en : s.ar)}</b></span>${msg ? `<span class="pmb-banner-t">${msg}</span>` : ''}${actions}</div>`;
  }

  async function syncOrder(id, btn) {
    if (btn) { btn.disabled = true; btn.classList.add('is-busy'); }
    try {
      const r = await api('/paymob/orders/' + encodeURIComponent(id) + '/sync', { method: 'POST' });
      const st = r?.paymob?.status;
      toastMsg(st === 'booked' ? text('سُجّلت دفعة Paymob على الطلب', 'Paymob payment booked on the order')
        : st === 'test' ? text('دفعة تجريبية — لا يُسجَّل شيء', 'Test payment — nothing booked')
          : st === 'none' ? text('لا توجد دفعة Paymob على هذا الطلب', 'No Paymob payment on this order')
            : (r?.paymob?.message || text('تمت المزامنة', 'Synced')), st === 'review');
      refreshViews();
    } catch (e) { toastMsg(errText(e), true); }
    finally { if (btn) { btn.disabled = false; btn.classList.remove('is-busy'); } }
  }

  function askReason(title, hint) {
    return new Promise((resolve) => {
      const wrap = document.createElement('div');
      wrap.className = 'pmb-dlg-wrap';
      wrap.innerHTML = `<div class="pmb-dlg" role="dialog" aria-modal="true" aria-label="${escH(title)}">
        <h3>${escH(title)}</h3><p>${escH(hint)}</p>
        <textarea class="pmb-reason" rows="3" maxlength="300" dir="auto"></textarea>
        <div class="pmb-err" hidden></div>
        <div class="pmb-dlg-foot"><button type="button" class="btn btn-outline btn-sm" data-x="no">${escH(text('إلغاء', 'Cancel'))}</button>
        <button type="button" class="btn btn-primary btn-sm" data-x="yes">${escH(text('تأكيد', 'Confirm'))}</button></div></div>`;
      document.body.appendChild(wrap);
      const ta = wrap.querySelector('textarea');
      const done = (v) => { wrap.remove(); document.removeEventListener('keydown', onKey, true); resolve(v); };
      const onKey = (e) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); done(null); } };
      document.addEventListener('keydown', onKey, true);
      wrap.addEventListener('click', (e) => {
        const x = e.target.closest('[data-x]')?.dataset.x;
        if (e.target === wrap || x === 'no') return done(null);
        if (x === 'yes') {
          const v = ta.value.trim();
          if (v.length < 5) { const er = wrap.querySelector('.pmb-err'); er.hidden = false; er.textContent = text('اكتب السبب (5 أحرف على الأقل)', 'Write a reason (5+ characters)'); ta.focus(); return; }
          done(v);
        }
      });
      setTimeout(() => ta.focus(), 30);
    });
  }

  async function dismissOrder(id) {
    const reason = await askReason(text('استبعاد دفعة Paymob', 'Dismiss Paymob payment'),
      text('استخدمه فقط بعد التأكد من لوحة Paymob أن هذا الطلب لا يحمل مالًا (مثلًا دفعة لم تكتمل). يُسجَّل اسمك والسبب.', 'Only after checking the Paymob dashboard that this order holds no money. Your name and reason are recorded.'));
    if (!reason) return;
    try { await api('/paymob/orders/' + encodeURIComponent(id) + '/dismiss', { method: 'POST', body: JSON.stringify({ reason }) }); toastMsg(text('تم الاستبعاد', 'Dismissed')); refreshViews(); }
    catch (e) { toastMsg(errText(e), true); }
  }

  function refreshViews() {
    // The Shopify list (and an open quick view) re-read the order; the socket event does the same for other screens.
    try { if (typeof loadShopifyOrders === 'function' && (currentPage === 'shopify-orders' || (typeof _spPeekId !== 'undefined' && _spPeekId))) loadShopifyOrders(); } catch (_) { /* page not loaded */ }
    if (vault.open()) loadVault(true);
  }

  // ── vault tab ─────────────────────────────────────────────────────────────────────────────
  const V = { data: null, loading: false, failed: '', filter: 'attention', range: 'month', search: '' };
  const vault = { open: () => typeof currentPage !== 'undefined' && currentPage === 'vault' && typeof _vview !== 'undefined' && _vview === 'paymob' };
  const host = () => document.getElementById('vault-tab-paymob');
  const isoDay = (d) => d.toISOString().slice(0, 10);
  function rangeDates() {
    const now = new Date();
    if (V.range === 'today') return { from: isoDay(now), to: isoDay(now) };
    if (V.range === '7d') return { from: isoDay(new Date(now.getTime() - 6 * 86400000)), to: isoDay(now) };
    if (V.range === 'all') return { from: '', to: '' };
    return { from: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`, to: isoDay(now) };
  }

  async function loadVault(quiet) {
    const el = host(); if (!el) return;
    if (!admin()) { el.innerHTML = `<div class="pmb-empty">${escH(text('تسويات Paymob للمدير فقط', 'Paymob is for admins only'))}</div>`; return; }
    if (!quiet || !V.data) el.innerHTML = `<div class="pmb-skel"></div><div class="pmb-skel"></div><div class="pmb-skel is-tall"></div>`;
    V.loading = true; V.failed = '';
    try {
      const r = rangeDates();
      V.data = await api(`/paymob/overview?from=${r.from}&to=${r.to}`);
    } catch (e) { V.failed = errText(e); }
    V.loading = false;
    render();
  }

  const STATE_CHIP = {
    booked: ['ok', 'مسجّلة', 'Booked'], booking: ['warn', 'قيد التسجيل', 'Booking'], review: ['bad', 'تحتاج مراجعة', 'Needs review'], closed: ['neu', 'مغلقة', 'Closed'],
  };
  const REFUND_CHIP = {
    matched: ['neu', 'استرداد مطابق', 'Refund matched'], 'due-at-paymob': ['warn', 'مستحق ردّه في Paymob', 'Refund due at Paymob'], unbooked: ['bad', 'استرداد غير مسجَّل', 'Refund not booked'],
  };
  const chip = (def) => (def ? `<span class="pmb-chip is-${def[0]}">${escH(english() ? def[2] : def[1])}</span>` : '');

  function kpis(d) {
    const t = d.totals || {};
    const cells = [
      [text('المدفوع عبر Paymob', 'Paid via Paymob'), money(t.gross), `${t.count || 0} ${text('عملية', 'payments')}`],
      [text('الرسوم', 'Fees'), money(t.fees), text('رسوم + ضريبة', 'fee + VAT')],
      [text('المسترد للعملاء', 'Refunded'), money(t.refunded), ''],
      [text('الصافي', 'Net'), money(t.net), text('بعد الرسوم والمستردات', 'after fees & refunds')],
      [text('بانتظار التحويل للبنك', 'Awaiting payout'), money(t.awaitingPayout), `${text('حلّ موعده', 'due now')} ${money(t.dueNow)}`],
      [text('رصيد Paymob في الخزنة', 'Paymob in the vault'), money(d.config?.balance), text('لم يُحوَّل بعد', 'not paid out yet')],
    ];
    return `<div class="pmb-kpis">${cells.map((c) => `<div class="pmb-kpi"><small>${escH(c[0])}</small><b>${c[1]}</b><span>${c[2]}</span></div>`).join('')}</div>`;
  }

  function header(d) {
    const c = d.config || {};
    const state = !c.configured ? ['bad', text('مفتاح Paymob غير مضبوط على الخادم', 'Paymob key not set on the server')]
      : c.enabled ? ['ok', text('التسجيل التلقائي يعمل', 'Automatic booking is on')] : ['warn', text('التسجيل التلقائي متوقف', 'Automatic booking is off')];
    return `<div class="pmb-head"><div class="pmb-head-t"><h3 class="pmb-h-logo">${logo(22)}</h3><span class="pmb-state is-${state[0]}">${escH(state[1])}</span></div>
      <div class="pmb-head-a">
        <button type="button" class="pmb-switch${c.enabled ? ' is-on' : ''}" role="switch" aria-checked="${c.enabled ? 'true' : 'false'}" data-pmb-act="toggle" ${c.configured ? '' : 'disabled'} title="${escH(text('يسجّل كل دفعة Paymob مؤكَّدة عربونًا تلقائيًا', 'Books every confirmed Paymob payment as a deposit'))}"><span class="pmb-track" aria-hidden="true"><i></i></span><span>${escH(text('تسجيل تلقائي', 'Auto booking'))}</span></button>
        <button type="button" class="btn btn-outline btn-sm" data-pmb-act="test">${escH(text('اختبار الاتصال', 'Test connection'))}</button>
        <button type="button" class="btn btn-outline btn-sm" data-pmb-act="fees" title="${escH(text('يُرحَّل تلقائيًا كل يوم 1:15 ص', 'Runs every day at 01:15'))}">${escH(text('ترحيل الرسوم', 'Book fees'))}</button>
        <button type="button" class="btn btn-primary btn-sm" data-pmb-act="payout">${escH(text('تسجيل تحويل Paymob', 'Record Paymob payout'))}</button>
      </div></div>`;
  }

  function attention(d) {
    const rows = [];
    for (const o of d.orders || []) {
      rows.push(`<li class="pmb-att is-${o.status === 'review' ? 'bad' : 'warn'}">${icon(15)}<div><b><a href="#" data-pmb-act="order" data-id="${escH(o._id)}">#${escH(o.ref)}</a> · ${escH(o.client || '')}</b><small>${escH(o.message || '')}</small></div>
        <button type="button" class="pmb-mini" data-pmb-act="sync" data-id="${escH(o._id)}">${SYNC}<span>${escH(text('مزامنة', 'Sync'))}</span></button></li>`);
    }
    for (const p of d.attention || []) {
      const msg = p.review?.message || (p.refundState === 'due-at-paymob'
        ? text(`سُجّل ردّ ${(p.systemRefunded - p.paymobRefunded).toFixed(2)} ج في الحسابات ولم تردّه Paymob للعميل بعد — رُدّه من لوحة Paymob`, `${(p.systemRefunded - p.paymobRefunded).toFixed(2)} refunded in the books, not yet by Paymob — refund it in the Paymob dashboard`)
        : text('استرداد في Paymob لم يُسجَّل في الحسابات', 'Refund at Paymob not booked'));
      const action = p.review?.code === 'confirmed-unbooked'
        ? `<button type="button" class="pmb-mini" data-pmb-act="invoice" data-id="${escH(p._id)}">${escH(text('سجّلها على الفاتورة', 'Book on invoice'))}</button>`
        : `<button type="button" class="pmb-mini" data-pmb-act="refresh" data-id="${escH(p._id)}">${SYNC}<span>${escH(text('تحديث من Paymob', 'Refresh'))}</span></button>`;
      rows.push(`<li class="pmb-att is-${p.state === 'review' || p.refundState === 'unbooked' ? 'bad' : 'warn'}">${icon(15)}<div><b>${p.ref ? `<a href="#" data-pmb-act="order" data-id="${escH(p.shopifyOrderId)}">#${escH(p.ref)}</a>` : escH(text('بدون طلب', 'No order'))} · ${money(p.amount)} · ${escH(text('عملية', 'Txn'))} ${txLinkHtml(p._id, p.paidAt, false)}</b><small>${escH(msg)}</small></div>${action}</li>`);
    }
    if (!rows.length) return `<div class="pmb-ok">${escH(text('لا يوجد ما يحتاج إجراء — كل دفعات Paymob مسجّلة ومطابقة', 'Nothing needs action — every Paymob payment is booked and matched'))}</div>`;
    return `<ul class="pmb-atts">${rows.join('')}</ul>`;
  }

  function paymentsTable(d) {
    const q = V.search.trim().toLowerCase();
    const list = (d.payments || []).filter((p) => !q || [p.ref, p.client, p._id, p.masked].some((x) => String(x || '').toLowerCase().includes(q)));
    if (!list.length) return `<div class="pmb-empty">${escH(q ? text('لا نتائج لهذا البحث', 'No match') : text('لا توجد دفعات Paymob في هذه الفترة', 'No Paymob payments in this period'))}</div>`;
    const rows = list.map((p) => `<tr>
      <td><span class="pmb-dt">${when(p.paidAt)}</span></td>
      <td>${p.ref ? `<a href="#" data-pmb-act="order" data-id="${escH(p.shopifyOrderId)}">#${escH(p.ref)}</a>` : '—'}<small class="pmb-sub" dir="auto">${escH(p.client || '')}</small></td>
      <td>${methodHtml(p)}<small class="pmb-sub">${txLinkHtml(p._id, p.paidAt, false)}</small></td>
      <td class="pmb-n">${money(p.amount)}</td>
      <td class="pmb-n">${money(p.feeTotal)}</td>
      <td class="pmb-n">${p.paymobRefunded ? money(p.paymobRefunded) : '—'}</td>
      <td class="pmb-n is-net">${money(p.net)}</td>
      <td>${chip(STATE_CHIP[p.state])}${chip(REFUND_CHIP[p.refundState])}</td>
      <td>${p.payoutId ? `<span class="pmb-chip is-ok">${escH(p.payoutId)}</span>` : `<span class="pmb-sub">${escH(text('يُحوَّل', 'Payout'))} ${day(p.valueDate)}</span>`}</td>
    </tr>`).join('');
    return `<div class="pmb-tbl-wrap"><table class="pmb-tbl"><thead><tr>
      <th>${escH(text('وقت الدفع', 'Paid at'))}</th><th>${escH(text('الطلب', 'Order'))}</th><th>${escH(text('الطريقة', 'Method'))}</th>
      <th class="pmb-n">${escH(text('المبلغ', 'Amount'))}</th><th class="pmb-n">${escH(text('الرسوم', 'Fees'))}</th><th class="pmb-n">${escH(text('مسترد', 'Refunded'))}</th>
      <th class="pmb-n">${escH(text('الصافي', 'Net'))}</th><th>${escH(text('الحالة', 'State'))}</th><th>${escH(text('التحويل', 'Payout'))}</th>
    </tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  function payoutsList(d) {
    const list = (d.payouts || []).filter((p) => p.status !== 'posting');
    if (!list.length) return `<div class="pmb-empty">${escH(text('لم يُسجَّل أي تحويل من Paymob بعد', 'No Paymob payout recorded yet'))}</div>`;
    return `<ul class="pmb-payouts">${list.map((p) => `<li class="${p.status === 'reversed' ? 'is-rev' : ''}">
      <b>${escH(p._id)}</b><span>${day(p.date)} · ${escH(text('إلى', 'to'))} ${escH(typeof _payMethodLabel === 'function' ? _payMethodLabel(p.toMethod) : p.toMethod)}</span>
      <span class="pmb-n">${money(p.amount)}</span>
      ${Math.abs(p.difference) > 0.01 ? `<small>${escH(text('فرق', 'Diff'))} ${money(p.difference)}</small>` : ''}
      ${p.status === 'reversed' ? `<span class="pmb-chip is-neu">${escH(text('أُلغي', 'Reversed'))}</span>` : `<button type="button" class="pmb-link" data-pmb-act="reverse" data-id="${escH(p._id)}">${escH(text('إلغاء التحويل', 'Reverse'))}</button>`}
    </li>`).join('')}</ul>`;
  }

  function render() {
    const el = host(); if (!el) return;
    if (V.failed) { el.innerHTML = `<div class="pmb-empty is-bad">${escH(text('تعذّر تحميل بيانات Paymob', 'Could not load Paymob data'))} — ${escH(V.failed)} <button type="button" class="btn btn-outline btn-sm" data-pmb-act="reload">${escH(text('إعادة المحاولة', 'Retry'))}</button></div>`; return; }
    const d = V.data; if (!d) return;
    const ranges = [['today', 'اليوم', 'Today'], ['7d', 'آخر 7 أيام', 'Last 7 days'], ['month', 'هذا الشهر', 'This month'], ['all', 'الكل', 'All']];
    const needCount = (d.orders || []).length + (d.attention || []).length;
    el.innerHTML = `${header(d)}${kpis(d)}
      <section class="pmb-sec"><h4>${escH(text('يحتاج إجراء', 'Needs action'))}${needCount ? ` <span class="pmb-count">${needCount}</span>` : ''}</h4>${attention(d)}</section>
      <section class="pmb-sec"><div class="pmb-sec-h"><h4>${escH(text('دفعات Paymob', 'Paymob payments'))}</h4>
        <div class="pmb-ranges" role="tablist">${ranges.map((r) => `<button type="button" role="tab" class="${V.range === r[0] ? 'is-on' : ''}" data-pmb-act="range" data-id="${r[0]}">${escH(english() ? r[2] : r[1])}</button>`).join('')}</div>
        <input type="search" class="pmb-search" placeholder="${escH(text('بحث برقم الطلب أو العميل أو العملية', 'Search order, customer or transaction'))}" value="${escH(V.search)}"></div>
        <div class="pmb-pays">${paymentsTable(d)}</div></section>
      <section class="pmb-sec"><h4>${escH(text('التحويلات إلى البنك', 'Payouts to the bank'))}</h4>${payoutsList(d)}</section>
      <p class="pmb-foot">${escH(text('الرسوم تُسجَّل مصروفًا واحدًا لكل يوم في تصنيف «رسوم الدفع الإلكتروني» (البنود: طلب طلب). التحويل للبنك نقل داخلي من قسم Paymob إلى الخزنة التي وصل إليها المبلغ، وليس إيرادًا.', 'Fees are one expense per day under «Online payment fees» (one line per order). A payout is an internal transfer from the Paymob segment to the receiving vault, not income.'))}</p>`;
    const s = el.querySelector('.pmb-search');
    if (s) s.addEventListener('input', () => { V.search = s.value; const box = el.querySelector('.pmb-pays'); if (box) box.innerHTML = paymentsTable(V.data); });
  }

  // ── payout dialog ─────────────────────────────────────────────────────────────────────────
  async function openPayout() {
    const today = new Date().toISOString().slice(0, 10);
    let pv;
    try { pv = await api('/paymob/payouts/preview?date=' + today); } catch (e) { toastMsg(errText(e), true); return; }
    const wrap = document.createElement('div');
    wrap.className = 'pmb-dlg-wrap';
    const methods = ['تحويل بنكي', 'كاش', 'فودافون كاش', 'Instapay'];
    const listHtml = (p) => p.payments.length ? `<ul class="pmb-pv">${p.payments.map((x) => `<li><label><input type="checkbox" class="pmb-pv-cb" value="${escH(x._id)}" checked> #${escH(x.ref || '—')} · ${day(x.valueDate)}</label><span class="pmb-n">${money(x.net)}</span></li>`).join('')}</ul>`
      : `<div class="pmb-empty">${escH(text('لا توجد دفعات حلّ موعد تحويلها حتى هذا التاريخ', 'No payments due for payout by this date'))}</div>`;
    wrap.innerHTML = `<div class="pmb-dlg is-wide" role="dialog" aria-modal="true" aria-label="${escH(text('تسجيل تحويل Paymob', 'Record Paymob payout'))}">
      <h3>${escH(text('تسجيل تحويل Paymob إلى البنك', 'Record a Paymob payout'))}</h3>
      <p>${escH(text('اختر الدفعات التي شملها التحويل، واكتب المبلغ الذي وصل فعلًا. يُنقل المبلغ من قسم Paymob إلى الخزنة المختارة.', 'Tick the payments this payout covers and type the amount that actually arrived. It moves from the Paymob segment to the chosen vault.'))}</p>
      <div class="pmb-form">
        <label>${escH(text('تاريخ التحويل', 'Payout date'))}<input type="date" class="pmb-f-date" value="${today}"></label>
        <label>${escH(text('وصل إلى', 'Received into'))}<select class="pmb-f-method">${methods.map((m) => `<option value="${escH(m)}">${escH(typeof _payMethodLabel === 'function' ? _payMethodLabel(m) : m)}</option>`).join('')}</select></label>
        <label>${escH(text('المبلغ الذي وصل', 'Amount received'))}<input type="text" inputmode="decimal" class="pmb-f-amount" dir="ltr"></label>
        <label>${escH(text('مرجع التحويل (اختياري)', 'Reference (optional)'))}<input type="text" class="pmb-f-ref" maxlength="80" dir="auto"></label>
      </div>
      <div class="pmb-pv-box">${listHtml(pv)}</div>
      <div class="pmb-pv-sum"></div>
      <label class="pmb-check"><input type="checkbox" class="pmb-f-diff"> ${escH(text('سجّل الفرق (رسوم استرداد أو خصم من Paymob) مصروفًا', 'Book the difference (refund fees / Paymob deductions) as an expense'))}</label>
      <div class="pmb-err" hidden></div>
      <div class="pmb-dlg-foot"><button type="button" class="btn btn-outline btn-sm" data-x="no">${escH(text('إلغاء', 'Cancel'))}</button>
      <button type="button" class="btn btn-primary btn-sm" data-x="yes">${escH(text('تسجيل التحويل', 'Record payout'))}</button></div></div>`;
    document.body.appendChild(wrap);
    let current = pv;
    const q = (s) => wrap.querySelector(s);
    const chosen = () => [...wrap.querySelectorAll('.pmb-pv-cb:checked')].map((c) => c.value);
    const expected = () => current.payments.filter((p) => chosen().includes(String(p._id))).reduce((s, p) => s + (Number(p.net) || 0), 0);
    const amountVal = () => Number(String(q('.pmb-f-amount').value).replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[,\s]/g, ''));
    const sum = () => {
      const exp = Math.round(expected() * 100) / 100; const got = amountVal();
      const diff = Number.isFinite(got) && got > 0 ? Math.round((exp - got) * 100) / 100 : null;
      q('.pmb-pv-sum').innerHTML = `${escH(text('المتوقع', 'Expected'))} ${money(exp)}${diff !== null && Math.abs(diff) > 0.01 ? ` · <span class="pmb-diff">${escH(diff > 0 ? text('وصل أقل بـ', 'Short by') : text('وصل أكثر بـ', 'Over by'))} ${money(Math.abs(diff))}</span>` : ''}`;
    };
    const reload = async () => { try { current = await api('/paymob/payouts/preview?date=' + q('.pmb-f-date').value); q('.pmb-pv-box').innerHTML = listHtml(current); sum(); } catch (e) { toastMsg(errText(e), true); } };
    q('.pmb-f-amount').value = expected() > 0 ? expected().toFixed(2) : '';
    sum();
    const close = () => { wrap.remove(); document.removeEventListener('keydown', onKey, true); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); close(); } };
    document.addEventListener('keydown', onKey, true);
    wrap.addEventListener('input', sum);
    q('.pmb-f-date').addEventListener('change', reload);
    wrap.addEventListener('click', async (e) => {
      const x = e.target.closest('[data-x]')?.dataset.x;
      if (e.target === wrap || x === 'no') return close();
      if (x !== 'yes') return;
      const err = q('.pmb-err');
      const amount = amountVal();
      if (!(amount > 0)) { err.hidden = false; err.textContent = text('اكتب المبلغ الذي وصل', 'Type the amount received'); return; }
      if (!chosen().length) { err.hidden = false; err.textContent = text('اختر دفعة واحدة على الأقل', 'Tick at least one payment'); return; }
      const btn = e.target.closest('button'); btn.disabled = true;
      try {
        const res = await api('/paymob/payouts', { method: 'POST', body: JSON.stringify({ date: q('.pmb-f-date').value, amount, toMethod: q('.pmb-f-method').value, reference: q('.pmb-f-ref').value.trim(), paymentIds: chosen(), bookDifference: q('.pmb-f-diff').checked }) });
        close(); toastMsg(text(`سُجّل التحويل ${res?._id || ''}`, `Payout ${res?._id || ''} recorded`));
        if (typeof syncVaultAll === 'function') { try { syncVaultAll(); } catch (_) { /* vault refresh is best effort */ } }
        loadVault(true);
      } catch (ex) { err.hidden = false; err.textContent = errText(ex); btn.disabled = false; }
    });
  }

  // ── Settings ← Integrations ← Paymob ──────────────────────────────────────────────────────
  const S = { data: null, failed: '', busy: false };
  const sHost = () => document.getElementById('paymob-settings-root');

  async function renderSettings(quiet) {
    const el = sHost(); if (!el) return;
    if (!admin()) { el.innerHTML = ''; return; }
    if (!quiet || !S.data) el.innerHTML = '<div class="pmb-skel"></div><div class="pmb-skel is-tall"></div>';
    try { S.data = await api('/paymob/settings'); S.failed = ''; }
    catch (e) { S.failed = errText(e); }
    drawSettings();
  }

  function keyState(d) {
    if (!d.configured) return ['bad', text('غير مضبوط', 'Not set'), text('أضف «مفتاح API» من لوحة Paymob ليبدأ الربط.', 'Add the «API key» from the Paymob dashboard to start.')];
    if (d.source === 'server') return ['ok', text('مضبوط على الخادم', 'Set on the server'), text('يُقرأ من إعدادات الخادم (Jenkins). مفتاح تحفظه هنا يحلّ محله.', 'Read from the server (Jenkins). A key saved here takes its place.')];
    return ['ok', text('محفوظ', 'Saved'), text('محفوظ في الإعدادات ولا يُعرض مرة أخرى.', 'Saved in settings; it is never shown again.')];
  }

  function drawSettings() {
    const el = sHost(); if (!el) return;
    if (S.failed) { el.innerHTML = `<div class="pmb-empty is-bad">${escH(text('تعذّر تحميل حالة Paymob', 'Could not load Paymob'))} — ${escH(S.failed)} <button type="button" class="btn btn-outline btn-sm" data-pmb-act="s-reload">${escH(text('إعادة المحاولة', 'Retry'))}</button></div>`; return; }
    const d = S.data; if (!d) return;
    const ks = keyState(d);
    const conn = !d.configured ? ['bad', text('غير مربوط', 'Not connected')] : d.enabled ? ['ok', text('يعمل', 'Running')] : ['warn', text('متوقف', 'Paused')];
    el.innerHTML = `
      <div class="pmb-st is-two">
        <div class="pmb-st-c"><small>${escH(text('حالة الربط', 'Connection'))}</small><b class="pmb-tone is-${conn[0]}">${escH(conn[1])}</b>
          <span>${d.lastCheckedAt ? `${escH(text('آخر فحص', 'Last check'))} ${when(d.lastCheckedAt)}` : escH(text('لم يُفحص بعد', 'Not checked yet'))}</span></div>
        <div class="pmb-st-c"><small>${escH(text('التسجيل التلقائي للدفعات', 'Automatic payment booking'))}</small>
          <button type="button" class="pmb-switch${d.enabled ? ' is-on' : ''}" role="switch" aria-checked="${d.enabled ? 'true' : 'false'}" data-pmb-act="toggle" ${d.configured ? '' : 'disabled'}><span class="pmb-track" aria-hidden="true"><i></i></span><span>${escH(d.enabled ? text('مفعّل', 'On') : text('موقوف', 'Off'))}</span></button></div>
      </div>
      <p class="pmb-hint">${escH(text('المبالغ والرسوم والتحويلات للبنك تُتابَع من الخزنة ←', 'Amounts, fees and payouts are followed in the vault ←'))} <a href="#" data-pmb-act="s-open-vault">${escH(text('تبويب Paymob', 'Paymob tab'))}</a></p>

      <div class="pmb-set-sec">
        <h5>${escH(text('مفاتيح الربط', 'Connection keys'))}</h5>
        <p class="pmb-hint">${escH(text('من لوحة Paymob ← الإعدادات ← مفاتيح API. استخدم زر «نسخ» فقط — «إعادة إنشاء» يُبطل المفتاح ويوقف الدفع في المتجر.', 'From the Paymob dashboard ← Settings ← API keys. Use «Copy» only — «Regenerate» voids the key and stops checkout.'))}</p>
        <div class="pmb-key">
          <div class="pmb-key-h"><b>${escH(text('مفتاح API', 'API key'))}</b><span class="pmb-chip is-${ks[0]}">${escH(ks[1])}</span></div>
          <p class="pmb-hint">${escH(ks[2])}</p>
          <div class="pmb-key-row">
            <input type="password" class="pmb-in-key" autocomplete="off" spellcheck="false" dir="ltr" placeholder="${escH(d.configured ? text('الصق مفتاحًا جديدًا لاستبداله', 'Paste a new key to replace it') : text('الصق «مفتاح API» هنا', 'Paste the «API key» here'))}">
            <button type="button" class="btn btn-outline btn-sm" data-pmb-act="s-test-key">${escH(text('اختبار', 'Test'))}</button>
            <button type="button" class="btn btn-primary btn-sm" data-pmb-act="s-save-key">${escH(text('حفظ', 'Save'))}</button>
          </div>
          <div class="pmb-key-msg" role="status"></div>
          ${d.source === 'settings' ? `<button type="button" class="pmb-link is-danger" data-pmb-act="s-clear-key">${escH(text('حذف المفتاح المحفوظ', 'Remove the saved key'))}</button>` : ''}
        </div>
        <div class="pmb-key">
          <div class="pmb-key-h"><b>${escH(text('مفتاح HMAC', 'HMAC secret'))}</b><span class="pmb-chip is-${d.hmacSet ? 'ok' : 'neu'}">${escH(d.hmacSet ? text('محفوظ', 'Saved') : text('اختياري', 'Optional'))}</span></div>
          <p class="pmb-hint">${escH(text('يُستخدم للتحقق من إشعارات Paymob المباشرة إن فُعّلت لاحقًا. الربط الحالي لا يحتاجه.', 'Verifies Paymob direct notifications if they are enabled later. Not needed today.'))}</p>
          <div class="pmb-key-row">
            <input type="password" class="pmb-in-hmac" autocomplete="off" spellcheck="false" dir="ltr" placeholder="••••••••••••••••">
            <button type="button" class="btn btn-outline btn-sm" data-pmb-act="s-save-hmac">${escH(text('حفظ', 'Save'))}</button>
          </div>
        </div>
      </div>

      <details class="pmb-set-sec pmb-how">
        <summary>${escH(text('كيف يعمل الربط', 'How it works'))}</summary>
        <ol>
          <li>${escH(text('يصل الطلب من Shopify، فيقرأ النظام عمليات الدفع ويلتقط الدفعة الناجحة الحقيقية عبر Paymob (المحاولات الفاشلة والتجريبية لا تُحسب).', 'The order arrives from Shopify; the system reads its payments and keeps only a real successful Paymob payment (failed and test attempts never count).'))}</li>
          <li>${escH(text('يسأل Paymob نفسها عن الدفعة برقم الربط، ويتأكد: ناجحة، حقيقية، نفس المبلغ، نفس المتجر.', 'It asks Paymob itself by the link id and checks: successful, live, same amount, same store.'))}</li>
          <li>${escH(text('تُسجَّل دفعة معتمدة بطريقة Paymob في قسم Paymob بالخزنة — فيصبح التحصيل عند الاستلام صفرًا. لا يمكن تأكيد طلب مدفوع قبل تسجيل دفعته.', 'It becomes an approved Paymob deposit in the vault\'s Paymob segment — cash on delivery drops to zero. A paid order cannot be confirmed before its payment is booked.'))}</li>
          <li>${escH(text('أي استرداد تجريه Paymob يُسجَّل تلقائيًا حيث يكون واضحًا، وأي إلغاء هنا يظهر «مستحق ردّه في Paymob» إلى أن تردّه Paymob فعلًا.', 'A refund Paymob makes is booked automatically where it is unambiguous; a cancellation here shows «refund due at Paymob» until Paymob actually refunds it.'))}</li>
          <li>${escH(text('الرسوم تُسجَّل مصروفًا واحدًا لكل يوم (1:15 ص) في «رسوم الدفع الإلكتروني»، بنوده طلبًا طلبًا. وتحويل Paymob للبنك يُسجَّل من تبويب Paymob في الخزنة.', 'Fees: one expense per day (01:15) under «Online payment fees», one line per order. A Paymob payout is recorded from the vault\'s Paymob tab.'))}</li>
        </ol>
        <p class="pmb-hint">${escH(text('الفحص: فور وصول الطلب من Shopify، ثم كل 10 دقائق، ويمكن طلبه لأي طلب بزر «مزامنة Paymob».', 'Checks run when the order arrives, then every 10 minutes, or on demand with «Sync Paymob».'))}</p>
      </details>`;
  }

  async function settingsAct(name, el) {
    const box = sHost(); if (!box) return;
    const msg = box.querySelector('.pmb-key-msg');
    const say = (m, tone) => { if (msg) { msg.textContent = m; msg.className = 'pmb-key-msg is-' + tone; } };
    if (name === 's-reload') return renderSettings();
    if (name === 's-open-vault') {
      if (typeof _vview !== 'undefined') _vview = 'paymob'; // eslint-disable-line no-global-assign
      if (typeof navigateTo === 'function') navigateTo('vault');
      return;
    }
    if (name === 's-test-key') {
      const key = box.querySelector('.pmb-in-key')?.value.trim() || '';
      el.disabled = true; say(text('جارٍ الاختبار…', 'Testing…'), 'neu');
      try { const r = await api('/paymob/test', { method: 'POST', body: JSON.stringify(key ? { apiKey: key } : {}) }); say(r.ok ? (key ? text('المفتاح يعمل — اضغط «حفظ»', 'The key works — press «Save»') : text('الاتصال بـ Paymob يعمل', 'Paymob connection works')) : r.message, r.ok ? 'ok' : 'bad'); }
      catch (e) { say(errText(e), 'bad'); }
      el.disabled = false;
      return;
    }
    if (name === 's-save-key' || name === 's-save-hmac' || name === 's-clear-key') {
      let body;
      if (name === 's-save-key') {
        const key = box.querySelector('.pmb-in-key')?.value.trim() || '';
        if (!key) { say(text('اكتب مفتاح API أولًا', 'Type the API key first'), 'bad'); box.querySelector('.pmb-in-key')?.focus(); return; }
        body = { apiKey: key };
      } else if (name === 's-save-hmac') {
        const h = box.querySelector('.pmb-in-hmac')?.value.trim() || '';
        if (!h) { box.querySelector('.pmb-in-hmac')?.focus(); return; }
        body = { hmacSecret: h };
      } else {
        const ok = await showConfirm(text('يُحذف المفتاح المحفوظ. إن لم يكن على الخادم مفتاح آخر يتوقف التسجيل التلقائي، وتبقى طلبات Paymob المدفوعة محجوزة عن التأكيد.', 'The saved key is removed. With no server key, automatic booking stops and paid Paymob orders stay held from confirmation.'), { title: text('حذف مفتاح Paymob', 'Remove Paymob key'), danger: true });
        if (!ok) return;
        body = { apiKey: '', hmacSecret: '' };
      }
      el.disabled = true; if (name === 's-save-key') say(text('جارٍ التحقق من المفتاح مع Paymob…', 'Checking the key with Paymob…'), 'neu');
      try {
        S.data = await api('/paymob/credentials', { method: 'POST', body: JSON.stringify(body) });
        drawSettings();
        toastMsg(name === 's-clear-key' ? text('حُذف المفتاح', 'Key removed') : text('حُفظ المفتاح', 'Key saved'));
        if (typeof stgRefreshProviderConnections === 'function') {
          if (typeof settings === 'object' && settings) settings.paymobApiKeySet = !!S.data.configured;
          stgRefreshProviderConnections(true);
        }
      } catch (e) { el.disabled = false; say(errText(e), 'bad'); }
    }
  }

  // ── actions (one delegated listener) ──────────────────────────────────────────────────────
  async function act(name, id, el) {
    if (name.startsWith('s-')) return settingsAct(name, el);
    if (name === 'sync') return syncOrder(id, el);
    if (name === 'dismiss') return dismissOrder(id);
    if (name === 'order') { if (typeof openSpOrderPeek === 'function') openSpOrderPeek(id); return; }
    if (name === 'reload') return loadVault();
    if (name === 'range') { V.range = id; return loadVault(true); }
    if (name === 'payout') return openPayout();
    if (name === 'toggle') {
      const on = el.getAttribute('aria-checked') !== 'true';
      el.disabled = true;
      try { await api('/paymob/config', { method: 'POST', body: JSON.stringify({ enabled: on }) }); toastMsg(on ? text('فُعّل التسجيل التلقائي لدفعات Paymob', 'Paymob auto booking on') : text('أُوقف التسجيل التلقائي', 'Paymob auto booking off')); if (vault.open()) loadVault(true); if (sHost()) renderSettings(true); }
      catch (ex) { el.disabled = false; toastMsg(errText(ex), true); }
      return;
    }
    if (name === 'test') {
      try { const r = await api('/paymob/test', { method: 'POST' }); toastMsg(r.message, !r.ok); } catch (e) { toastMsg(errText(e), true); }
      return;
    }
    if (name === 'fees') {
      try { const r = await api('/paymob/fees/book', { method: 'POST' }); toastMsg(r.days ? text(`رُحّلت رسوم ${r.days} يوم (${r.total} ج)`, `Booked ${r.days} day(s) of fees (${r.total})`) : text('لا توجد رسوم أيام منتهية غير مرحّلة', 'No finished days left to book')); if (vault.open()) loadVault(true); if (sHost()) renderSettings(true); }
      catch (e) { toastMsg(errText(e), true); }
      return;
    }
    if (name === 'log-retry') { const host = el.closest('[data-pmb-log]'); if (host) { delete host.dataset.loaded; mountLogs(host.parentElement); } return; }
    if (name === 'refresh-pay') {
      el.disabled = true;
      try { await api('/paymob/payments/' + encodeURIComponent(id) + '/refresh', { method: 'POST' }); toastMsg(text('حُدّثت بيانات الدفعة من Paymob', 'Payment refreshed from Paymob')); refreshViews(); }
      catch (e) { toastMsg(errText(e), true); el.disabled = false; }
      return;
    }
    if (name === 'refresh') {
      try { await api('/paymob/payments/' + encodeURIComponent(id) + '/refresh', { method: 'POST' }); toastMsg(text('تم التحديث من Paymob', 'Refreshed from Paymob')); loadVault(true); }
      catch (e) { toastMsg(errText(e), true); }
      return;
    }
    if (name === 'invoice') {
      const ok = await showConfirm(text('تُضاف دفعة Paymob إلى المدفوع على الفاتورة، وينخفض المتبقي بقيمتها.', 'The Paymob payment is added to the invoice as a deposit; the remaining drops by it.'), { title: text('تسجيل على الفاتورة', 'Book on invoice'), confirmLabel: text('تسجيل', 'Book') });
      if (!ok) return;
      try { await api('/paymob/payments/' + encodeURIComponent(id) + '/book-on-invoice', { method: 'POST' }); toastMsg(text('سُجّلت على الفاتورة', 'Booked on the invoice')); loadVault(true); }
      catch (e) { toastMsg(errText(e), true); }
      return;
    }
    if (name === 'reverse') {
      const ok = await showConfirm(text('يُعاد المبلغ من الخزنة إلى قسم Paymob وتعود الدفعات بلا تحويل.', 'The amount goes back from the vault to the Paymob segment and the payments become unpaid out.'), { title: text('إلغاء تحويل Paymob', 'Reverse Paymob payout'), danger: true });
      if (!ok) return;
      try { await api('/paymob/payouts/' + encodeURIComponent(id) + '/reverse', { method: 'POST' }); toastMsg(text('أُلغي التحويل', 'Payout reversed')); loadVault(true); }
      catch (e) { toastMsg(errText(e), true); }
    }
  }
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-pmb-act]');
    if (!el || el.tagName === 'INPUT') return;
    e.preventDefault(); e.stopPropagation();
    act(el.dataset.pmbAct, el.dataset.id || '', el);
  });

  // ── «سجل الدفعة» — every step of an order's Paymob payment (GET /paymob/log), oldest first ─────────────────
  const logTime = (iso) => {
    const d = new Date(iso); if (!Number.isFinite(d.getTime())) return '';
    // Built from parts (Cairo, Latin digits, 24 h) — the Arabic formatter slips a direction mark into «03/12».
    const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(d).reduce((o, x) => (o[x.type] = x.value, o), {});
    return `${p.day}/${p.month} · ${p.hour}:${p.minute}`;
  };
  const logFull = (iso) => { const d = new Date(iso); return Number.isFinite(d.getTime()) ? new Intl.DateTimeFormat(english() ? 'en-GB' : 'ar-EG-u-nu-latn', { timeZone: 'Africa/Cairo', dateStyle: 'full', timeStyle: 'short' }).format(d) : ''; };
  const amt = (n) => (Number(n) || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
  /** One event → { tone ok|info|warn|bad|neu, text (the sentence), note (stored reason / server text, shown small), by, ref, method (HTML) }. */
  function logLine(e) {
    const m = amt(e.amount); const vault = (String(e.note || '').match(/(SAL|CAN|DEP|MAN|TXN|PMO|PMF)-[\w-]+/) || [])[0] || e.ref || '';
    const noteAmt = amt((String(e.note || '').match(/([\d.,]+)\s*ج/) || [])[1]);
    switch (e.kind) {
      case 'paid': return { tone: 'ok', text: text(`دفع العميل ${m} ج عبر Paymob`, `The customer paid EGP ${m} via Paymob`), method: methodHtml(e, 14), ref: e.transactionId ? '#' + e.transactionId : '' };
      case 'verified': return { tone: 'ok', text: text('تحققت Paymob من الدفعة', 'Paymob confirmed the payment') };
      case 'booked': return { tone: 'ok', text: /الفاتورة/.test(e.note) ? text('سُجّلت الدفعة على الفاتورة', 'Booked on the invoice') : text('سُجّلت الدفعة في خزنة Paymob', 'Booked into the Paymob vault'), ref: vault };
      case 'review': return { tone: 'warn', text: text('تحتاج مراجعة', 'Needs review'), note: e.note };
      case 'refund-due': return { tone: 'warn', text: text(`مستحق ردّه للعميل من لوحة Paymob: ${noteAmt} ج`, `Refund due at Paymob: EGP ${noteAmt}`), note: text('', 'refunded in our books, not yet by Paymob') };
      case 'paymob-refunded': return { tone: 'info', text: text(`استردّت Paymob ${m} ج للعميل`, `Paymob refunded EGP ${m} to the customer`) };
      case 'refunded-books': return { tone: 'bad', text: text(`رُدّ ${m} ج في الحسابات`, `EGP ${m} refunded in our books`), note: e.note, by: e.by, ref: e.ref };
      case 'reduced': return { tone: 'bad', text: text(`خُفّضت الدفعة ${m} ج بعد استرداد جزئي في Paymob`, `Payment lowered by EGP ${m} after a partial Paymob refund`), ref: e.ref };
      case 'sale-cancelled': return { tone: 'bad', text: text('أُلغيت الفاتورة', 'Invoice cancelled'), note: e.note, by: e.by };
      case 'case-refund': return { tone: 'bad', text: text(`رُدّ ${m} ج عبر Paymob من ملف ما بعد البيع`, `EGP ${m} refunded via Paymob from the after-sales case`), by: e.by, ref: e.ref };
      case 'receipt-missing': return { tone: 'warn', text: text('الدفعة غير موجودة على الطلب — يُعاد تسجيلها', 'The payment was missing from the order — booking it again') };
      case 'fee': return { tone: 'neu', text: text(`رسوم Paymob ${m} ج ضمن مصروف اليوم`, `Paymob fees EGP ${m} in the day's expense`), ref: e.ref };
      case 'payout': return { tone: 'neu', text: text('حُوّلت إلى البنك', 'Paid out to the bank'), ref: e.ref };
      default: return { tone: 'neu', text: e.note || e.kind };
    }
  }
  function payLogHtml(data) {
    const ev = (data && data.events) || [];
    if (!ev.length) return `<p class="pmb-plog-empty">${escH(text('لا توجد خطوات مسجّلة بعد', 'No steps recorded yet'))}</p>`;
    const iso = (s) => `<bdi dir="ltr">${escH(s)}</bdi>`;   // numbers, ids, masked numbers: one left-to-right run
    return `<ol class="pmb-plog">${ev.map((e) => {
      const l = logLine(e);
      const meta = [l.note ? `<bdi dir="auto">${escH(l.note)}</bdi>` : '', l.by ? `${escH(text('بواسطة', 'by'))} <bdi>${escH(l.by)}</bdi>` : '', l.ref ? `<span class="pmb-id">${iso(l.ref)}</span>` : ''].filter(Boolean).join(' · ');
      return `<li class="is-${l.tone}"><time datetime="${escH(e.at)}" dir="ltr" title="${escH(logFull(e.at))}">${escH(logTime(e.at))}</time><span class="pmb-plog-dot" aria-hidden="true"></span><div class="pmb-plog-body"><span>${escH(l.text)}${l.method ? ' ' + l.method : ''}</span>${meta ? `<small>${meta}</small>` : ''}</div></li>`;
    }).join('')}</ol>`;
  }
  /** Fills every «سجل الدفعة» placeholder under `root` once (data-pmb-log-order = Shopify order id, data-pmb-log-tx = sale id). */
  async function mountLogs(root) {
    const els = [...(root || document).querySelectorAll('[data-pmb-log]:not([data-loaded])')];
    for (const el of els) {
      el.dataset.loaded = '1';
      el.innerHTML = `<p class="pmb-plog-empty">${escH(text('جارٍ تحميل السجل…', 'Loading the log…'))}</p>`;
      const q = el.dataset.pmbLogTx ? 'txId=' + encodeURIComponent(el.dataset.pmbLogTx) : 'orderId=' + encodeURIComponent(el.dataset.pmbLogOrder || '');
      try { el.innerHTML = payLogHtml(await api('/paymob/log?' + q)); }
      catch (e) {
        delete el.dataset.loaded;
        el.innerHTML = `<p class="pmb-plog-empty is-err">${escH(text('تعذّر تحميل السجل', 'Could not load the log'))} <button type="button" class="pmb-link" data-pmb-act="log-retry">${escH(text('إعادة المحاولة', 'Retry'))}</button></p>`;
      }
    }
  }
  // «تفاصيل الدفعة» opened → its log loads (toggle does not bubble: capture).
  document.addEventListener('toggle', (e) => { const d = e.target; if (d && d.open && d.classList && d.classList.contains('pmb-rdetails')) mountLogs(d); }, true);

  window.SouliaPaymob = {
    payLogHtml, mountLogs,
    dashboardUrl, txLinkHtml,
    /** The method mark beside amounts (payMethodIcon): the wordmark, sized to the slot's height. */
    icon: (size = 16) => mark(size),
    logo, methodIcon, methodHtml, receiptTileHtml, receiptRowHtml, logDetailsHtml, receiptLineHtml, orderBannerHtml, syncOrder, loadVault, renderSettings,
    onChanged() { if (vault.open()) { clearTimeout(V._t); V._t = setTimeout(() => loadVault(true), 800); } },
    relabel() { if (vault.open()) render(); if (S.data) drawSettings(); },
  };
})();
