/* Receive a purchase by scanning pre-printed supplier QR labels («استلام بالمسح — جرد وفرز»).
 * Draft only: nothing reaches the server until the invoice is saved. The save is one request
 * (POST /inventory-units/purchases/receive-scanned) that writes the invoice, vault, supplier ledger,
 * stock movement, new barcodes for unlabelled lines and the scanned links in ONE database transaction. */
(function () {
  'use strict';
  const tr = (en, ar) => (typeof currentLang !== 'undefined' && currentLang === 'en') ? en : ar;
  const html = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const SESSION_TTL = 7 * 24 * 3600 * 1000;
  let mode = false, feedback = null, running = false, epoch = 0, buffer = '', keyAt = 0, manual = false;
  const jobs = [];
  const verified = new Set();       // scan ids confirmed against the server during this page load
  let verifying = null;             // in-flight check of restored scans
  let outdated = null;              // { rows } — restored scans that changed on the server; the session cannot continue
  let verifyError = '';
  // The full-screen receiving window (same idea as the prep workspace). Open by default when scan mode starts.
  let wsOpen = false, wsHit = null, wsReturnFocus = null;
  let codesFor = '';  // product whose code list is open in the receiving window (3+ codes live in a list)

  // ── storage (per user) ──────────────────────────────────────────────────────────────────
  const actorId = () => String((typeof currentUser !== 'undefined' && (currentUser?._id || currentUser?.id || currentUser?.userId || currentUser?.username)) || '');
  const key = suffix => 'soulia-scan-receive:v1:' + encodeURIComponent(actorId()) + suffix;
  const read = suffix => { try { return actorId() ? JSON.parse(localStorage.getItem(key(suffix)) || 'null') : null; } catch (_) { return null; } };
  const write = (suffix, value) => { try { if (!actorId()) return; if (value == null) localStorage.removeItem(key(suffix)); else localStorage.setItem(key(suffix), JSON.stringify(value)); } catch (_) { /* storage unavailable: the draft lives in memory only */ } };
  const storedSession = () => { const s = read(':session'); if (!s || s.v !== 1 || Date.now() - Number(s.savedAt || 0) > SESSION_TTL) return null; return s; };
  const storedPending = () => read(':pending');

  // ── line helpers ────────────────────────────────────────────────────────────────────────
  const isScanLine = item => Array.isArray(item?._prelabelScans) && item._prelabelScans.length > 0;
  const scanCount = item => (item?._prelabelScans || []).reduce((sum, scan) => sum + Number(scan.quantity || 0), 0);
  /** What a line holds. A new purchase: scanned pieces + the rest without a label (new barcodes on save).
   *  Editing a saved invoice (`item._edit = {oldQty, coded}`, set by index.html from the receipt): `coded` pieces already
   *  have a barcode; a scan first labels an old piece that has none, the rest are new pieces; only NEW pieces without a
   *  scan are «without label». `over` = codes beyond the lowered quantity (removed on save when never printed). */
  function split(item) {
    // a product added during the edit has no saved pieces: every piece of it is new
    const qty = Number(item?.qty) || 0, scanned = scanCount(item), e = item?._edit || (item && window._txEditActive?.() ? { oldQty: 0, coded: 0 } : null);
    if (!e) return { qty, scanned, coded: 0, oldUncoded: 0, fillOld: 0, newPieces: Math.max(0, qty - scanned), loose: Math.max(0, qty - scanned), over: 0, edit: false };
    const oldQty = Number(e.oldQty) || 0, coded = Number(e.coded) || 0;
    const room = Math.max(0, Math.min(oldQty, qty) - coded);
    const fillOld = Math.min(scanned, room), scannedNew = scanned - fillOld;
    const newPieces = Math.max(0, qty - oldQty);
    return { qty, scanned, coded: Math.min(coded, qty), oldUncoded: room - fillOld, fillOld, newPieces,
      loose: Math.max(0, newPieces - scannedNew), over: e.unknown ? 0 : Math.max(0, coded - qty), edit: true, loaded: e.loaded !== false, unknown: !!e.unknown };
  }
  const looseCount = item => split(item).loose;
  /** The lowest quantity a line may take: a scanned piece is only removed by removing its code. */
  const minimum = item => active() ? scanCount(item) : 0;
  const allScans = () => (typeof txItems === 'undefined' ? [] : txItems).flatMap(item => item._prelabelScans || []);
  const active = () => typeof txType !== 'undefined' && txType === 'مشتريات' && mode;
  const enabled = () => active() && typeof currentPage !== 'undefined' && currentPage === 'transaction' && !document.hidden;
  const canScan = () => typeof hasPerm === 'function' && hasPerm('inventory-units-receive') && hasPerm('purchase-view');
  const product = id => (typeof products !== 'undefined' ? products : []).find(row => String(row._id) === String(id));
  const priceOf = p => typeof _txPurchasePrice === 'function' ? _txPurchasePrice(p) : Number(p?.buyPrice || 0);
  // randomUUID needs a secure origin; the app is also opened over plain http on the local network.
  const uuid = () => crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
  /** ok = accepted · warn = already scanned (two short beeps) · error = refused (low buzz). */
  const sound = kind => { try { window.BarcodeScanSound?.play(kind === 'ok' ? 'success' : kind === 'warn' ? 'duplicate' : 'error'); } catch (_) { /* sound is optional */ } };
  const warmSound = () => { try { window.BarcodeScanSound?.warm?.(); } catch (_) { /* sound is optional */ } };
  let feedbackSeq = 0, flashLine = null;
  const setFeedback = value => { feedback = value ? { ...value, seq: ++feedbackSeq, at: Date.now() } : null; };

  /** Mirrors the scan lines to this device. An empty form never erases a saved session unless the user emptied it. */
  function saveSession(userCleared = false) {
    if (!active() || window._txEditActive?.()) return; // an invoice edit is never a resumable receiving session
    const lines = txItems.filter(item => item.productId).map(item => ({ productId: item.productId, qty: Number(item.qty) || 0,
      price: Number(item.price) || 0, autoPrice: item._autoPrice, scans: item._prelabelScans || [] }));
    if (!lines.length) { if (userCleared) write(':session', null); return; }
    write(':session', { v: 1, savedAt: Date.now(), warehouse: window.SouliaWarehouses?.read('tx') || 'MAIN',
      supplier: document.getElementById('tx-supplier')?.value || '', lines });
  }
  /** Called by the item-list functions in index.html after a user action changed the lines. */
  function changed() { saveSession(true); render(); }

  // ── mode ────────────────────────────────────────────────────────────────────────────────
  async function toggle(input) {
    const want = !!input?.checked;
    if (want === mode) return;
    if (want) {
      if (!canScan()) { input.checked = false; toast(tr('Receiving by scan needs purchase view and unit receiving permissions.', 'الاستلام بالمسح يحتاج صلاحية عرض المشتريات واستلام القطع.'), true); return; }
      const other = document.getElementById('tx-track-units');
      if (other?.checked) { other.checked = false; window.togglePurchaseReceiptFields?.('tx'); }
      mode = true;
      warmSound(); // inside the click: the speaker is awake before the first scan
      const existing = txItems.filter(item => item.productId);
      if (existing.length && !window._txEditActive?.()) toast(tr(`${existing.length} existing line(s) will be received without a label and get new barcodes.`, `${existing.length} صنف موجود سيُستلم بدون ملصق ويُنشأ له باركود جديد.`));
      feedback = null; wsOpen = true; wsReturnFocus = input;
      renderTxItems(); calcTxSummary(); saveSession();
      setTimeout(() => document.getElementById('psr-code')?.focus({ preventScroll: true }), 0);
      return;
    }
    const scanned = allScans().reduce((sum, scan) => sum + Number(scan.quantity || 0), 0);
    if (scanned && !(await showConfirm(tr(`Turning off receiving by scan removes ${scanned} scanned piece(s) from this invoice. Continue?`, `إيقاف الاستلام بالمسح سيحذف ${scanned} قطعة ممسوحة من هذه الفاتورة. هل تريد المتابعة؟`)))) { input.checked = true; return; }
    write(':session', null);
    dropScans();
    mode = false; wsOpen = false; outdated = null; verifyError = ''; jobs.length = 0; epoch++; feedback = null;
    markTxDirty(); renderTxItems(); calcTxSummary();
  }
  /** Removes every scanned piece from the lines; pieces added without a label stay. */
  function dropScans() {
    txItems = txItems.filter(item => {
      if (item._edit) { const sp = split(item); item.qty = Math.max(0, sp.qty - (sp.scanned - sp.fillOld)); delete item._prelabelScans; return !item.productId || item.qty > 0 || Number(item._edit.oldQty) > 0; }
      const loose = looseCount(item); delete item._prelabelScans; item.qty = loose; return !item.productId || loose > 0;
    });
  }
  function reset() {
    // The stored session is kept: only a successful save, «Discard» or turning the mode off removes it.
    epoch++; jobs.length = 0; buffer = ''; mode = false; wsOpen = false; feedback = null; outdated = null; verifyError = ''; manual = false; render();
  }

  // ── adding lines ────────────────────────────────────────────────────────────────────────
  /** «إضافة صنف» in scan mode: one more piece WITHOUT a label on the product's line (new barcode on save). */
  function addManual(productId) {
    const p = product(productId);
    if (!p) { toast(tr('Item not found — select again from the list', 'الصنف غير موجود — أعد الاختيار من القائمة'), true); return; }
    const line = txItems.find(item => item.productId === productId);
    if (line) line.qty = (Number(line.qty) || 0) + 1;
    else { const price = priceOf(p); txItems.push({ productId, qty: 1, price, _autoPrice: price }); }
    if (typeof _dsbDismissed !== 'undefined') _dsbDismissed = false;
    const note = tr(`«${p.name}» added without a label — a new barcode is created on save.`, `أُضيف «${p.name}» بدون ملصق — يُنشأ له باركود جديد عند الحفظ.`);
    // Inside the receiving window the result strip says it (a toast would cover the scan field).
    if (workspaceShown()) { setFeedback({ manual: true, productId: String(productId), added: 1, text: note }); wsHit = { productId: String(productId), at: Date.now(), done: false, added: 1 }; }
    markTxDirty(); renderTxItems(); calcTxSummary(); saveSession();
    if (!workspaceShown()) toast(note);
  }
  function removeScan(lineIndex, scanIndex) {
    const item = txItems[lineIndex], scan = item?._prelabelScans?.[scanIndex];
    if (!scan || typeof _txSaving !== 'undefined' && _txSaving) return;
    const before = split(item);
    item._prelabelScans.splice(scanIndex, 1);
    if (!item._prelabelScans.length) delete item._prelabelScans;
    // In an edit a scan that labelled an OLD piece leaves the quantity alone; one that added a piece removes it.
    const after = split(item);
    const raised = item._edit ? Math.max(0, (before.scanned - before.fillOld) - (after.scanned - after.fillOld)) : Number(scan.quantity || 0);
    item.qty = Math.max(0, (Number(item.qty) || 0) - raised);
    if (!item.qty) txItems.splice(lineIndex, 1);
    verified.delete(scan.id);
    feedback = { text: tr(`Removed ${scan.code} from this receipt.`, `أُزيل ${scan.code} من الاستلام.`) };
    markTxDirty(); renderTxItems(); calcTxSummary(); saveSession(true);
  }

  // ── scanning ────────────────────────────────────────────────────────────────────────────
  function submit(raw) {
    const typed = String(raw || '').trim().replace(/[٠-٩۰-۹]/g, ch => String(ch.charCodeAt(0) - (ch <= '٩' ? 0x660 : 0x6f0)));
    const code = window.BarcodeInput?.normalize(typed) || typed;
    if (!enabled() || !code || (typeof _txSaving !== 'undefined' && _txSaving)) return;
    if (verifying || outdated) { setFeedback({ error: true, text: tr('Finish checking the saved session first.', 'أكمل مراجعة الجلسة المحفوظة أولًا.'), code }); sound('error'); render(); return; }
    if (code.length > 160) { setFeedback({ error: true, text: tr('This code is too long to be a label.', 'الكود أطول من أن يكون ملصقًا.'), code }); sound('error'); render(); return; }
    // The same code still being checked: a scanner double-read — the first read answers for both.
    if (jobs.some(job => job.code === code && job.epoch === epoch)) return;
    if (jobs.length >= 32) { setFeedback({ error: true, text: tr('Scan queue is full. Wait, then scan this code again.', 'طابور المسح ممتلئ. انتظر ثم أعد مسح هذا الكود.'), code }); sound('error'); render(); return; }
    jobs.push({ code, epoch });
    if (!running) drain(); else render();
  }
  /** A refusal decided here (not a server or network answer). */
  const refuse = message => Object.assign(new Error(message), { local: true });
  function scanError(error) {
    if (error?.local) return error.message;
    if (error?.status === 404) return tr('Unknown code: it is not a pre-printed supplier label.', 'كود غير معروف: ليس ملصق مورد مطبوعًا مسبقًا.');
    if (error?.status === 400) return tr('Invalid code. Scan the QR or type the U-code of a supplier label.', 'كود غير صالح. امسح رمز QR أو اكتب كود U لملصق مورد.');
    if (!error?.status) return tr('No connection to the server — the code was not added. Scan it again.', 'تعذر الاتصال بالخادم — لم يُضف الكود. أعد مسحه.');
    return error.message || tr('Could not read the code. Try again.', 'تعذر قراءة الكود. أعد المحاولة.');
  }
  async function drain() {
    running = true; render();
    while (jobs.length) {
      const job = jobs[0];
      try {
        if (!enabled() || job.epoch !== epoch) throw refuse(tr('The form changed. Scan again.', 'تغيرت الفاتورة. أعد المسح.'));
        const label = await api('/inventory-units/prelabels/lookup?identifier=' + encodeURIComponent(job.code), { background: true });
        const id = String(label?.unitId || '').toLowerCase(), isPack = !!label?.isPack;
        const quantity = isPack ? Number(label.quantity) : 1;
        if (!/^[a-f\d]{24}$/.test(id) || !Number.isSafeInteger(quantity) || quantity < 1) throw refuse(tr('The label data is invalid.', 'بيانات الملصق غير صحيحة.'));
        if (label.state !== 'unused') throw refuse(tr('Already received on an earlier invoice.', 'مستلم على فاتورة سابقة.'));
        if (!(Number(label.printCount) > 0)) throw refuse(tr('This label was never printed — it cannot be on a piece.', 'هذا الملصق لم تُطلب طباعته — لا يمكن أن يكون على قطعة.'));
        if (!isPack && Number(label.piecesPerPack) > 1) throw refuse(tr('This piece is inside a pack. Scan the pack label.', 'هذه القطعة داخل باك. امسح ملصق الباك.'));
        const p = product(label.productId);
        if (!p) throw refuse(tr(`Product ${label.sku || ''} is not in the product list. Refresh the page.`, `المنتج ${label.sku || ''} غير موجود في قائمة الأصناف. حدّث الصفحة.`));
        { const prior = allScans().find(scan => scan.id === id); if (prior) throw Object.assign(refuse(tr('Already scanned in this receipt — not added again.', 'مُسح بالفعل في هذا الاستلام — لم يُضف مرة أخرى.')), { duplicate: true, productId: String(p._id), shownCode: prior.code }); }
        if (!enabled() || job.epoch !== epoch || verifying || outdated) throw refuse(tr('The form changed. Scan again.', 'تغيرت الفاتورة. أعد المسح.'));
        // Each scan is one more piece received (a pack: all of its pieces) on the product's line.
        let line = txItems.find(item => item.productId === p._id);
        if (!line) { const price = priceOf(p); line = { productId: p._id, qty: 0, price, _autoPrice: price }; txItems.push(line); }
        // Editing: a scan labels an old piece of the invoice that has no barcode yet before it adds a new one.
        const fill = line._edit ? Math.min(quantity, split(line).oldUncoded) : 0;
        (line._prelabelScans ||= []).push({ id, isPack, quantity, code: label.manualCode || label.barcode || job.code, productId: String(p._id), batchId: label.batchId });
        line.qty = (Number(line.qty) || 0) + quantity - fill;
        verified.add(id);
        if (typeof _dsbDismissed !== 'undefined') _dsbDismissed = false;
        markTxDirty(); renderTxItems(); calcTxSummary(); saveSession();
        setFeedback({ ok: true, productId: String(p._id), added: quantity, isPack, scanId: id, code: label.manualCode || label.barcode || job.code });
        flashLine = { productId: String(p._id), at: Date.now() };
        wsHit = { productId: String(p._id), at: Date.now(), done: false, added: quantity };
        sound('ok');
      } catch (error) {
        if (job.epoch === epoch) { setFeedback({ error: true, duplicate: !!error?.duplicate, productId: error?.productId || '', text: scanError(error), code: error?.shownCode || job.code }); sound(error?.duplicate ? 'warn' : 'error'); }
      } finally { if (jobs[0] === job) jobs.shift(); render(); }
    }
    running = false; render();
  }

  // ── restored scans are re-checked against the server before they can be used ───────────
  const REASONS = {
    linked: () => tr('received on another invoice', 'استُلم على فاتورة أخرى'), unprinted: () => tr('not printed', 'لم يُطبع'),
    'in-pack': () => tr('now inside a pack', 'أصبح داخل باك'), 'not-found': () => tr('no longer registered', 'لم يعد مسجلًا'),
    mismatch: () => tr('label data changed', 'تغيرت بيانات الملصق'), product: () => tr('belongs to another product now', 'أصبح لمنتج آخر'),
  };
  async function check(scans) {
    const unitIds = scans.filter(scan => !scan.isPack).map(scan => scan.id), packIds = scans.filter(scan => scan.isPack).map(scan => scan.id);
    const rows = [];
    for (let i = 0; i < Math.max(unitIds.length, packIds.length); i += 1000) {
      const result = await api('/inventory-units/prelabels/scan-check', { method: 'POST', background: true,
        body: JSON.stringify({ unitIds: unitIds.slice(i, i + 1000), packIds: packIds.slice(i, i + 1000) }) });
      rows.push(...(result.pieces || []), ...(result.packs || []));
    }
    const byId = new Map(rows.map(row => [String(row.id), row]));
    return scans.map(scan => {
      const row = byId.get(scan.id);
      const reason = !row ? 'not-found' : row.state !== 'ok' ? row.state
        : String(row.productId) !== String(scan.productId) ? 'product' : scan.isPack && Number(row.quantity) !== Number(scan.quantity) ? 'mismatch' : '';
      return reason ? { code: scan.code, reason } : null;
    }).filter(Boolean);
  }
  function verifyRestored() {
    const pendingScans = allScans().filter(scan => !verified.has(scan.id));
    if (!active() || verifying || outdated || !pendingScans.length) return;
    verifyError = '';
    const startedEpoch = epoch;
    verifying = check(pendingScans).then(changedRows => {
      if (startedEpoch !== epoch) return;
      if (changedRows.length) outdated = { rows: changedRows };
      else pendingScans.forEach(scan => verified.add(scan.id));
    }).catch(() => { verifyError = tr('Could not check the saved codes with the server. Saving is blocked until they are checked.', 'تعذر التحقق من الأكواد المحفوظة مع الخادم. الحفظ متوقف حتى يتم التحقق.'); })
      .finally(() => { verifying = null; render(); });
    render();
  }
  async function resume() {
    const session = storedSession();
    if (!session || verifying) return;
    if (txItems.some(item => item.productId) && !(await showConfirm(tr('Replace the lines currently in the form with the saved scan session?', 'استبدال الأصناف الموجودة في النموذج بجلسة المسح المحفوظة؟')))) return;
    const lines = session.lines.filter(line => product(line.productId));
    if (lines.length !== session.lines.length) { toast(tr('A product in the saved session no longer exists. The session cannot be resumed.', 'منتج في الجلسة المحفوظة لم يعد موجودًا. لا يمكن استكمالها.'), true); return; }
    const scans = lines.flatMap(line => line.scans || []);
    verifying = Promise.resolve(); render();
    let changedRows;
    try { changedRows = scans.length ? await check(scans) : []; }
    catch (_) { verifying = null; toast(tr('Could not check the saved codes — try again when the connection is back.', 'تعذر التحقق من الأكواد المحفوظة — أعد المحاولة عند عودة الاتصال.'), true); render(); return; }
    verifying = null;
    if (changedRows.length) { outdated = { rows: changedRows, fromStorage: true }; render(); return; }
    scans.forEach(scan => verified.add(scan.id));
    const merged = new Map();
    for (const line of lines) {
      const row = merged.get(line.productId) || { productId: line.productId, qty: 0, price: line.price, _autoPrice: line.autoPrice };
      const own = (line.scans || []).reduce((sum, scan) => sum + Number(scan.quantity || 0), 0);
      row.qty += Math.max(Number(line.qty) || 0, own);
      if (line.scans?.length) (row._prelabelScans ||= []).push(...line.scans);
      merged.set(line.productId, row);
    }
    txItems = [...merged.values()];
    if (session.warehouse && window.SouliaWarehouses) { const select = document.getElementById('tx-warehouse'); if (select) select.value = session.warehouse; }
    feedback = { text: tr('Saved session restored. Continue scanning.', 'تمت استعادة الجلسة المحفوظة. تابع المسح.') };
    markTxDirty(); renderTxItems(); calcTxSummary(); saveSession();
  }
  async function discardSession() {
    if (!(await showConfirm(tr('Discard the saved scan session? Nothing was saved on the server.', 'تجاهل جلسة المسح المحفوظة؟ لم يُحفظ منها شيء على الخادم.')))) return;
    write(':session', null); outdated = null; render();
  }
  /** An outdated session is never continued: its scanned lines are dropped and scanning starts again. */
  function startOver() {
    write(':session', null);
    if (!outdated?.fromStorage) dropScans();
    outdated = null; verifyError = ''; epoch++; jobs.length = 0;
    feedback = { text: tr('Scanned lines removed. Scan the pieces again.', 'حُذفت الأسطر الممسوحة. أعد مسح القطع.') };
    markTxDirty(); renderTxItems(); calcTxSummary(); saveSession();
  }

  // ── save ────────────────────────────────────────────────────────────────────────────────
  /** Builds the receipt request on the invoice body; throws a message when the receipt is not ready. */
  function attach(body) {
    if (!active()) return;
    if (running || jobs.length) throw Error(tr('Wait until every scanned code has been checked.', 'انتظر انتهاء التحقق من كل الأكواد الممسوحة.'));
    if (verifying) throw Error(tr('The saved codes are still being checked.', 'لا يزال التحقق من الأكواد المحفوظة جاريًا.'));
    if (outdated) throw Error(tr('Some scanned codes changed on the server. Start the scanning again.', 'تغيرت بعض الأكواد الممسوحة على الخادم. ابدأ المسح من جديد.'));
    if (verifyError || allScans().some(scan => !verified.has(scan.id))) { verifyRestored(); throw Error(tr('The scanned codes must be checked with the server first.', 'يجب التحقق من الأكواد الممسوحة مع الخادم أولًا.')); }
    const valid = txItems.filter(item => item.productId);
    if (valid.some(item => Number(item.qty) < scanCount(item))) throw Error(tr('A line has fewer pieces than scanned codes. Remove a code to lower it.', 'سطر كميته أقل من أكواده الممسوحة. أزل كودًا لتقليلها.'));
    if (!valid.some(isScanLine)) throw Error(tr('No label was scanned. Scan the pieces, or use «Received in good condition · create barcodes».', 'لم يُمسح أي ملصق. امسح القطع، أو استخدم «استلمت القطع سليمة — إنشاء باركود».'));
    if (body.items.length !== valid.length) throw Error('Invoice lines changed while saving');
    const scans = valid.map((item, lineIndex) => isScanLine(item) ? { lineIndex,
      unitIds: item._prelabelScans.filter(scan => !scan.isPack).map(scan => scan.id),
      packIds: item._prelabelScans.filter(scan => scan.isPack).map(scan => scan.id) } : null).filter(Boolean);
    const invoice = Object.fromEntries(Object.entries(body).filter(([name]) => !name.startsWith('_')));
    const tracking = { physicalPossessionConfirmed: true, inspectionPassed: true, warehouseCode: body.warehouseCode || 'MAIN' };
    const fingerprint = JSON.stringify({ actor: actorId(), invoice: { ...invoice, date: invoice.transactionDate || '' }, scans, tracking });
    let request = storedPending();
    if (request && request.fingerprint !== fingerprint) throw Error(tr('A previous scan receipt was sent and its result is unknown. Retry it from «Pending scan receipt» first.', 'استلام بالمسح سابق أُرسل ونتيجته غير مؤكدة. أعد محاولته من «استلام بالمسح معلق» أولًا.'));
    if (!request) request = { fingerprint, operationKey: 'scanrcv-' + uuid(), invoice, tracking, scans,
      pieces: scans.reduce((sum, row) => sum + row.unitIds.length, 0) + valid.filter(isScanLine).reduce((sum, item) => sum + item._prelabelScans.filter(scan => scan.isPack).reduce((s, scan) => s + scan.quantity, 0), 0),
      unlabelled: valid.reduce((sum, item) => sum + looseCount(item), 0) };
    body._scanReceive = request;
  }
  /** Editing a saved invoice (index.html _txEditSave): the scanned codes, after the same checks as a new receipt. */
  function editScans() {
    if (!active()) return [];
    if (running || jobs.length) throw Error(tr('Wait until every scanned code has been checked.', 'انتظر انتهاء التحقق من كل الأكواد الممسوحة.'));
    if (verifying) throw Error(tr('The saved codes are still being checked.', 'لا يزال التحقق من الأكواد المحفوظة جاريًا.'));
    if (outdated) throw Error(tr('Some scanned codes changed on the server. Start the scanning again.', 'تغيرت بعض الأكواد الممسوحة على الخادم. ابدأ المسح من جديد.'));
    const valid = txItems.filter(item => item.productId);
    if (valid.some(item => Number(item.qty) < scanCount(item))) throw Error(tr('A line has fewer pieces than scanned codes. Remove a code to lower it.', 'سطر كميته أقل من أكواده الممسوحة. أزل كودًا لتقليلها.'));
    return valid.flatMap(item => (item._prelabelScans || []).map(scan => ({ ...scan, productId: String(item.productId) })));
  }
  function confirmHtml(body) {
    const r = body?._scanReceive; if (!r) return '';
    return `<div class="purchase-receipt psr-confirm"><strong>${html(tr('Receive by scanning', 'استلام بالمسح'))}</strong><p>${html(tr(`${r.pieces} scanned piece(s) are linked to their printed labels`, `${r.pieces} قطعة ممسوحة تُربط بملصقاتها المطبوعة`))}${r.unlabelled ? ' · ' + html(tr(`${r.unlabelled} without a label get new barcodes`, `${r.unlabelled} بدون ملصق يُنشأ لها باركود جديد`)) : ''}</p></div>`;
  }
  async function dispatch(request) {
    write(':pending', request);
    try {
      const result = await api('/inventory-units/purchases/receive-scanned', { method: 'POST',
        body: JSON.stringify({ operationKey: request.operationKey, invoice: request.invoice, tracking: request.tracking, scans: request.scans }) });
      if (!result?.transaction?._id || !result?.receipt) throw Object.assign(Error('Invalid receipt response'), { status: 0 });
      write(':pending', null); write(':session', null);
      return result;
    } catch (error) {
      // A definite refusal means the server rolled everything back; an unknown outcome stays pending for an identical retry.
      if ([400, 401, 403, 404, 409, 422].includes(error.status)) {
        write(':pending', null);
        if ([404, 409].includes(error.status)) { verified.clear(); setTimeout(verifyRestored, 0); }
        error.message = window.InventoryErrors?.translate?.(error.message, error.code, error.status, error.details) || error.message;
        throw error;
      }
      renderPending();
      throw Error(tr('The receipt result is unknown. Do not create another invoice — retry it from «Pending scan receipt».', 'نتيجة الاستلام غير مؤكدة. لا تنشئ فاتورة أخرى — أعد المحاولة من «استلام بالمسح معلق».'));
    }
  }
  async function save(body) {
    const result = await dispatch(body._scanReceive);
    return { ...result.transaction, _scanReceipt: result.receipt };
  }
  async function retryPending() {
    const request = storedPending(); if (!request) return;
    try {
      const result = await dispatch(request);
      toast(tr('The pending scan receipt was saved.', 'تم حفظ الاستلام بالمسح المعلق.'));
      if (typeof resetTx === 'function') resetTx();
      try { transactions = await loadTransactionSummaries(); } catch (_) { /* list refreshes on next load */ }
      showSummary(result.receipt);
    } catch (error) { toast(error.message, true); }
    render();
  }
  function renderPending() {
    document.querySelectorAll('[data-psr-pending]').forEach(el => { el.hidden = !storedPending(); });
  }

  // ── summary after save ──────────────────────────────────────────────────────────────────
  function showSummary(receipt) {
    if (!receipt) return;
    const lines = receipt.lines || [];
    const rows = lines.map(line => `<tr><td><strong dir="auto">${html(line.name || product(line.productId)?.name || line.sku || '')}</strong><bdi>${html(line.sku || '')}</bdi></td><td>${Number(line.receivedQty)}</td><td class="psr-sum-tags">${Number(line.linkedUnits)
      ? `<span class="psr-tag is-done">${html(tr(`${line.linkedUnits} scanned`, `${line.linkedUnits} ممسوحة`))}${line.packs ? ' · ' + html(tr(`${line.packs} pack(s)`, `${line.packs} باك`)) : ''}</span>` : ''}${Number(line.createdUnits)
      ? `<span class="psr-tag is-new">${html(tr(`${line.createdUnits} new barcode(s) — print`, `${line.createdUnits} باركود جديد — يحتاج طباعة`))}</span>` : ''}</td></tr>`).join('');
    const needPrint = Number(receipt.createdUnits) > 0;
    openModal(`<section class="purchase-receipt-summary psr-summary"><h3>${html(tr('Receipt by scan saved', 'تم حفظ الاستلام بالمسح'))}</h3>
      <div class="prs-totals"><span>${html(tr('Linked to printed labels', 'مربوطة بملصقات مطبوعة'))}<strong>${Number(receipt.linkedUnits || 0)}</strong></span><span>${html(tr('New barcodes (no label)', 'باركود جديد (بدون ملصق)'))}<strong>${Number(receipt.createdUnits || 0)}</strong></span></div>
      <div class="prs-table"><table><thead><tr><th>${html(tr('Product', 'المنتج'))}</th><th>${html(tr('Qty', 'الكمية'))}</th><th>${html(tr('Barcode', 'الباركود'))}</th></tr></thead><tbody>${rows}</tbody></table></div>
      <p class="prs-note">${needPrint ? html(tr('Pieces received without a label have new barcodes. Print their labels now, or later from Warehouse management like any receipt.', 'القطع المستلمة بدون ملصق لها باركود جديد. اطبع ملصقاتها الآن، أو لاحقًا من إدارة المخازن مثل أي استلام.'))
        : html(tr('Every piece carries its printed label. Nothing to print.', 'كل القطع تحمل ملصقاتها المطبوعة. لا يوجد ما يُطبع.'))}</p>
      <footer><button type="button" class="btn btn-outline" onclick="closeModal()">${html(tr('Close', 'إغلاق'))}</button>${needPrint && receipt.transactionId && hasPerm('inventory-units-view') ? `<button type="button" class="btn btn-primary" onclick="openPurchaseReceiptLabels('${html(receipt.transactionId)}')">${html(tr('Print new barcodes', 'طباعة الباركود الجديد'))}</button>` : ''}</footer></section>`);
  }

  // ── rendering ───────────────────────────────────────────────────────────────────────────
  function host() {
    let el = document.getElementById('tx-purchase-scanner');
    const items = document.getElementById('tx-items');
    if (!el && items) { el = document.createElement('div'); el.id = 'tx-purchase-scanner'; el.hidden = true; items.before(el); }
    return el;
  }
  /** The notices that sit above the scanning area: pending receipt, outdated or unchecked codes, a saved session. */
  function noticesHtml(valid) {
    const session = !valid.some(isScanLine) && !outdated && !window._txEditActive?.() ? storedSession() : null;
    const pending = storedPending();
    let body = '';
    if (pending) body += `<div class="sale-reader-feedback is-error psr-pending" data-psr-pending role="alert"><span>${html(tr('A scan receipt was sent and its result is unknown. Retry it — the server will not save it twice.', 'استلام بالمسح أُرسل ونتيجته غير مؤكدة. أعد المحاولة — الخادم لن يحفظه مرتين.'))}</span> <button type="button" data-psr-retry>${html(tr('Retry pending scan receipt', 'إعادة محاولة الاستلام المعلق'))}</button></div>`;
    if (outdated) body += `<div class="sale-reader-feedback is-error psr-outdated" role="alert"><strong>${html(tr('The saved session cannot be continued', 'لا يمكن استكمال الجلسة المحفوظة'))}</strong><span>${html(tr('These codes changed on the server since they were scanned:', 'هذه الأكواد تغيرت على الخادم منذ مسحها:'))}</span><ul>${outdated.rows.slice(0, 12).map(row => `<li><code dir="ltr">${html(row.code)}</code> — ${html((REASONS[row.reason] || REASONS.mismatch)())}</li>`).join('')}${outdated.rows.length > 12 ? `<li>+${outdated.rows.length - 12}</li>` : ''}</ul><button type="button" data-psr-restart>${html(tr('Start scanning again', 'بدء المسح من جديد'))}</button></div>`;
    else if (verifying) body += `<div class="sale-reader-feedback psr-checking" role="status"><span class="sale-reader-dot is-busy" aria-hidden="true"></span>${html(tr('Checking the saved codes with the server…', 'جارٍ التحقق من الأكواد المحفوظة مع الخادم…'))}</div>`;
    else if (verifyError) body += `<div class="sale-reader-feedback is-error" role="alert"><span>${html(verifyError)}</span> <button type="button" data-psr-recheck>${html(tr('Check again', 'إعادة التحقق'))}</button></div>`;
    if (session) {
      const own = line => (line.scans || []).reduce((s, scan) => s + Number(scan.quantity || 0), 0);
      const pieces = session.lines.reduce((sum, line) => sum + own(line), 0);
      const free = session.lines.reduce((sum, line) => sum + Math.max(0, Number(line.qty || 0) - own(line)), 0);
      const at = new Date(session.savedAt).toLocaleString(currentLang === 'en' ? 'en-GB' : 'ar-EG-u-nu-latn', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
      body += `<div class="psr-resume" role="group"><span>${html(tr(`Saved scan session: ${pieces} scanned · ${free} without label · ${at}`, `جلسة مسح محفوظة: ${pieces} ممسوحة · ${free} بدون ملصق · ${at}`))}</span><button type="button" class="is-primary" data-psr-resume>${html(tr('Resume', 'استكمال'))}</button><button type="button" data-psr-discard>${html(tr('Discard', 'تجاهل'))}</button></div>`;
    }
    return body;
  }
  function totals(valid) {
    return {
      scanned: valid.reduce((sum, item) => sum + scanCount(item), 0),
      loose: valid.reduce((sum, item) => sum + looseCount(item), 0),
      pieces: valid.reduce((sum, item) => sum + (Number(item.qty) || 0), 0),
      products: new Set(valid.map(item => item.productId)).size,
      value: valid.reduce((sum, item) => sum + (Number(item.qty) || 0) * (Number(item.price) || 0), 0),
    };
  }
  const statusText = () => running ? tr('Checking scan… keep scanning', 'جارٍ التحقق… يمكنك متابعة المسح') : tr('Scanner ready — scan the QR on each piece or pack', 'الماسح جاهز — امسح QR على كل قطعة أو باك');
  const OPEN_ICON = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>';

  /** One set of handlers per container (the form panel and the receiving window), bound once. */
  function takeCode(root) { const input = root.querySelector('#psr-code'); if (!input) return; const code = input.value; input.value = ''; submit(code); input.focus({ preventScroll: true }); }
  function bindRoot(root) {
    if (root._psrBound) return;
    root._psrBound = true;
    root.addEventListener('submit', event => { if (!event.target.matches('[data-psr-form]')) return; event.preventDefault(); takeCode(root); });
    root.addEventListener('pointerdown', event => { if (event.target.id === 'psr-code') warmSound(); });
    // ⚠ The page's global «Enter in a field submits the form» (handleEnterToSubmit) clicks «Save» on the transaction
    // page. A scanner ends every code with Enter (some with Tab), so the field claims those keys itself; the global
    // handler skips an Enter whose default is prevented.
    root.addEventListener('keydown', event => {
      if (event.target.id !== 'psr-code') return;
      warmSound();
      if ((event.key === 'Enter' || event.key === 'Tab') && !event.isComposing) { event.preventDefault(); event.stopPropagation(); if (event.target.value.trim()) takeCode(root); }
    });
    root.addEventListener('click', event => {
      const button = event.target.closest('button,[data-psr-add-tile],[data-psr-goto]');
      if (!button || !root.contains(button) || button.disabled) return;
      const d = button.dataset;
      if ('psrRetry' in d) retryPending();
      else if ('psrRestart' in d) startOver();
      else if ('psrRecheck' in d) { verifyError = ''; verifyRestored(); }
      else if ('psrResume' in d) resume();
      else if ('psrDiscard' in d) discardSession();
      else if ('psrOpen' in d) openWorkspace(button);
      else if ('psrGoto' in d) { wsHit = { productId: d.psrGoto, at: Date.now(), done: false, added: 0 }; renderWorkspace(); }
      else if ('psrUndo' in d) undoLast();
      else if ('psrClose' in d) closeWorkspace();
      else if ('psrDone' in d) closeWorkspace(true);
      // editing a saved invoice: the window covers the page, so its save is offered here too (same saveTx path)
      else if ('psrSave' in d) { closeWorkspace(true); if (typeof saveTx === 'function') saveTx(); }
      else if ('psrAdd' in d || 'psrAddTile' in d) { if (typeof openProductPicker === 'function') openProductPicker(); }
      else if ('psrLoose' in d) { const [i, step] = d.psrLoose.split(':').map(Number); if (typeof adjustTxItemQty === 'function') adjustTxItemQty(i, step); }
      else if ('psrRemove' in d) removeLine(Number(d.psrRemove));
      else if ('psrChip' in d) { const [i, s] = d.psrChip.split(':').map(Number); removeScan(i, s); }
      else if ('psrCodes' in d) { codesFor = codesFor === d.psrCodes ? '' : d.psrCodes; renderCodes(); }
      else if ('psrCodesClose' in d) { codesFor = ''; renderCodes(); }
    });
  }
  /** «تراجع» on the result: removes exactly the piece (or pack) that scan added. */
  function undoLast() {
    const f = feedback;
    if (!f?.ok || running) return;
    const index = txItems.findIndex(item => String(item.productId) === f.productId);
    const s = (txItems[index]?._prelabelScans || []).findIndex(scan => scan.id === f.scanId);
    if (s >= 0) removeScan(index, s);
  }
  async function removeLine(index) {
    const item = txItems[index];
    if (!item || (typeof _txSaving !== 'undefined' && _txSaving)) return;
    const scanned = scanCount(item), name = product(item.productId)?.name || '';
    if (scanned && !(await showConfirm(tr(`Remove «${name}» and its ${scanned} scanned piece(s) from this receipt?`, `إزالة «${name}» و${scanned} قطعة ممسوحة منه من هذا الاستلام؟`)))) return;
    (item._prelabelScans || []).forEach(scan => verified.delete(scan.id));
    if (typeof removeTxItem === 'function') removeTxItem(index); else { txItems.splice(index, 1); changed(); }
    if (typeof markTxDirty === 'function') markTxDirty();
  }

  function render() {
    const el = host(); if (!el) return;
    const checkbox = document.getElementById('tx-scan-receive');
    if (!mode && typeof txType !== 'undefined' && txType === 'مشتريات' && typeof txItems !== 'undefined' && txItems.some(isScanLine)) mode = true; // restored by a page snapshot
    if (checkbox) checkbox.checked = mode;
    el.hidden = !active();
    decorate();
    if (el.hidden) { renderWorkspace(); return; }
    if (typeof txItems !== 'undefined' && allScans().some(scan => !verified.has(scan.id)) && !verifying && !outdated && !verifyError) verifyRestored();
    bindRoot(el);
    const valid = txItems.filter(item => item.productId), sum = totals(valid);
    const busy = running || verifying;
    const bar = `<div class="sale-reader-bar"><span class="sale-reader-dot ${busy ? 'is-busy' : ''}" aria-hidden="true"></span><strong>${html(statusText())}</strong>${jobs.length > 1 ? `<span>${jobs.length - 1} ${html(tr('waiting', 'قيد الانتظار'))}</span>` : ''}<button type="button" class="psr-open" data-psr-open>${OPEN_ICON}<span>${html(tr('Open receiving window', 'فتح شاشة الاستلام'))}</span></button></div>
      <div class="psr-counts" role="status" aria-live="polite"><span><b>${sum.scanned}</b> ${html(tr('scanned', 'ممسوحة'))}</span><span><b>${sum.loose}</b> ${html(tr('without label', 'بدون ملصق'))}</span><span><b>${sum.products}</b> ${html(tr('products', 'منتج'))}</span></div>`;
    if (workspaceShown()) {
      // The receiving window holds the scan field and the notices; one #psr-code on the page at a time.
      el.innerHTML = bar;
      renderWorkspace();
      return;
    }
    const typing = document.activeElement?.id === 'psr-code', draft = typing ? document.activeElement.value : '';
    el.innerHTML = `${bar}
      <form data-psr-form><label for="psr-code">${html(tr('QR or U-code of the piece / pack', 'رمز QR أو كود U للقطعة / الباك'))}</label><div><input id="psr-code" data-scan-input dir="ltr" autocomplete="off" spellcheck="false" maxlength="160" value="${html(draft)}" ${outdated || verifying ? 'disabled' : ''} placeholder="${html(tr('Scan or type, then Enter', 'امسح أو اكتب ثم Enter'))}"><button type="submit" ${outdated || verifying ? 'disabled' : ''}>${html(tr('Add', 'إضافة'))}</button></div></form>
      <small>${html(tr('Each scan adds one piece (or a whole pack) to its product. A piece without a label: raise the quantity of its product with + (or «Add item») — it gets a new barcode on save.', 'كل مسحة تضيف قطعة (أو باكًا كاملًا) لمنتجها. قطعة ليس عليها ملصق: زد كمية المنتج بـ + (أو «إضافة صنف») — يُنشأ لها باركود جديد عند الحفظ.'))}</small>
      ${noticesHtml(valid)}
      ${feedbackHtml()}`;
    if (typing) { const input = el.querySelector('#psr-code'); input?.focus({ preventScroll: true }); input?.setSelectionRange(draft.length, draft.length); }
    renderWorkspace();
  }

  // ── the receiving window ────────────────────────────────────────────────────────────────
  function workspaceShown() {
    return wsOpen && active() && (typeof currentPage === 'undefined' || currentPage === 'transaction');
  }
  function openWorkspace(from) {
    if (!active()) return;
    wsReturnFocus = from || document.activeElement;
    wsOpen = true; render();
  }
  /** Closing never changes the receipt — the lines stay on the invoice form. «Done» takes the user to its summary. */
  function closeWorkspace(toSummary) {
    if (!wsOpen) return;
    wsOpen = false; render();
    const target = toSummary ? (document.getElementById('tx-save-btn') || document.getElementById('tx-items')) : null;
    if (target) target.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    const back = wsReturnFocus && document.contains(wsReturnFocus) ? wsReturnFocus : document.querySelector('#tx-purchase-scanner [data-psr-open]');
    back?.focus?.({ preventScroll: !!target });
    wsReturnFocus = null;
  }
  const qtyWord = n => {
    if (typeof currentLang !== 'undefined' && currentLang === 'en') return n === 1 ? 'unit' : 'units';
    const m = n % 100;
    return n === 2 ? 'قطعتان' : m >= 3 && m <= 10 ? 'قطع' : 'قطعة';
  };
  const money = value => typeof fmtJ === 'function' ? fmtJ(value) : html(Number(value || 0).toLocaleString('en', { maximumFractionDigits: 2 }));
  const ICONS = {
    qr: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM20 14v.01M14 20h.01M17 20h4v-3"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
    scan: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7V5a2 2 0 012-2h2M17 3h2a2 2 0 012 2v2M21 17v2a2 2 0 01-2 2h-2M7 21H5a2 2 0 01-2-2v-2M7 8v8M10.5 8v8M14 8v8M17 8v8"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg>',
  };
  function selectedText(id) {
    const field = document.getElementById(id);
    if (!field) return '';
    if (field.tagName === 'SELECT') return field.value ? (field.selectedOptions?.[0]?.textContent || '').trim() : '';
    return String(field.value || '').trim();
  }
  function shell(ws) {
    ws.dataset.lang = typeof currentLang !== 'undefined' ? currentLang : 'ar';
    ws.innerHTML = `<div class="psr-ws-shell">
      <header class="psr-ws-top">
        <div class="psr-ws-brand"><span class="psr-ws-ico">${ICONS.qr}</span><div class="psr-ws-ttl"><h2 id="psr-ws-title">${html(tr('Receive purchase by scanning', 'استلام المشتريات بالمسح'))}</h2><p data-ws-sub></p></div></div>
        <div class="psr-ws-center">
          <form data-psr-form class="psr-ws-form"><label for="psr-code" class="psr-ws-sr">${html(tr('QR or U-code of the piece / pack', 'رمز QR أو كود U للقطعة / الباك'))}</label><div class="psr-ws-field"><span class="psr-ws-status" data-ws-status></span>${ICONS.scan}<input id="psr-code" data-scan-input dir="ltr" autocomplete="off" spellcheck="false" maxlength="160" placeholder="${html(tr('Scan the QR, or type the U-code then Enter', 'امسح QR، أو اكتب كود U ثم Enter'))}"><span class="psr-ws-queue" data-ws-queue hidden></span><button type="submit">${html(tr('Add', 'إضافة'))}</button></div></form>
          <div class="psr-ws-fbslot" data-ws-fb></div>
        </div>
        <div class="psr-ws-side"><div class="psr-ws-stats" data-ws-stats role="status" aria-live="polite"></div><button type="button" class="psr-ws-x" data-psr-close aria-label="${html(tr('Close receiving window', 'إغلاق شاشة الاستلام'))}" title="${html(tr('Close — the lines stay on the invoice', 'إغلاق — الأصناف تبقى في الفاتورة'))}">${ICONS.x}</button></div>
      </header>
      <div class="psr-ws-msgs" data-ws-notices></div>
      <main class="psr-ws-board" data-ws-board><div class="psr-ws-grid" data-ws-grid></div><div class="psr-ws-empty" data-ws-empty hidden></div></main>
      <footer class="psr-ws-foot" data-ws-foot></footer>
    </div>`;
    bindRoot(ws);
  }
  function cardHtml(item, index) {
    const p = product(item.productId) || {};
    const name = p.name || tr('Unknown product', 'منتج غير معروف');
    const qty = Number(item.qty) || 0, price = Number(item.price) || 0;
    const scans = item._prelabelScans || [], scanned = scanCount(item), loose = looseCount(item);
    const packs = scans.filter(scan => scan.isPack).length;
    const img = typeof productThumbHtml === 'function' ? productThumbHtml(p.imageUrl, name) : '';
    const tag = typeof _txPurchasePriceTag === 'function' ? _txPurchasePriceTag(item) : '';
    const canLower = qty > Math.max(1, scanned);
    const chip = (scan, s) => `<button type="button" class="psr-ws-chip${scan.isPack ? ' is-pack' : ''}" data-psr-chip="${index}:${s}" title="${html(tr('Remove this code from the receipt', 'إزالة هذا الكود من الاستلام'))}" aria-label="${html(tr('Remove scanned code ', 'إزالة الكود الممسوح ') + scan.code)}"><bdi>${html(scan.code)}</bdi>${scan.isPack ? `<small>×${scan.quantity}</small>` : ''}<i aria-hidden="true">×</i></button>`;
    const chips = scans.length <= 2 ? scans.map(chip).join('') : '';
    return `<article class="psr-ws-card${scanned ? ' has-scans' : ''}" data-psr-key="${html(item.productId)}">
      <div class="psr-ws-pic">${img}
        <span class="psr-ws-qty"><b>${qty}</b><small>${html(qtyWord(qty))}</small></span>
        <button type="button" class="psr-ws-del" data-psr-remove="${index}" aria-label="${html(tr('Remove ', 'إزالة ') + name)}" title="${html(tr('Remove from the receipt', 'إزالة من الاستلام'))}">${ICONS.x}</button>
      </div>
      <div class="psr-ws-body">
        <div class="psr-ws-name" dir="auto" title="${html(name)}">${html(name)}</div>
        <div class="psr-ws-meta">${p.code ? `<span class="psr-ws-sku"><bdi>${html(p.code)}</bdi></span>` : ''}${tag}</div>
        <dl class="psr-ws-money"><div><dt>${html(tr('Purchase price', 'سعر الشراء'))}</dt><dd>${money(price)}</dd></div><div class="is-total"><dt>${html(tr('Line total', 'الإجمالي'))}</dt><dd>${money(qty * price)}</dd></div></dl>
        ${split(item).edit ? `<div class="psr-ws-edit">${editTags(split(item)).join('')}</div>` : ''}
        <div class="psr-ws-split">
          <span class="psr-ws-done${scanned ? '' : ' is-zero'}">${ICONS.check}<b>${scanned}</b> ${html(tr('scanned', 'ممسوحة'))}${packs ? ` · ${packs} ${html(tr('pack(s)', 'باك'))}` : ''}</span>
          <span class="psr-ws-loose" title="${html(tr('Pieces received without a label get a new barcode on save', 'القطع المستلمة بدون ملصق يُنشأ لها باركود جديد عند الحفظ'))}">
            <span class="psr-ws-loose-l">${html(tr('No label', 'بدون ملصق'))}</span>
            <button type="button" data-psr-loose="${index}:-1" ${canLower && loose > 0 ? '' : 'disabled'} aria-label="${html(tr('One less piece without a label', 'قطعة أقل بدون ملصق'))}">−</button>
            <b>${loose}</b>
            <button type="button" data-psr-loose="${index}:1" aria-label="${html(tr('One more piece without a label', 'قطعة أخرى بدون ملصق'))}">+</button>
          </span>
        </div>
        <div class="psr-ws-codesrow">${!scans.length ? '' : scans.length <= 2 ? `<div class="psr-ws-chips">${chips}</div>`
          : `<button type="button" class="psr-ws-codesbtn" data-psr-codes="${html(item.productId)}" aria-haspopup="dialog" aria-expanded="${codesFor === String(item.productId)}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/></svg><span>${html(tr(`${scans.length} scanned codes`, `${scans.length} ${scans.length <= 10 ? 'أكواد ممسوحة' : 'كودًا ممسوحًا'}`))}</span><bdi class="psr-ws-codes-last">${html(scans[scans.length - 1].code)}</bdi><i aria-hidden="true">▾</i></button>`}</div>
      </div>
    </article>`;
  }
  /** The floating list of a product's scanned codes (from the third code): the card keeps its size. */
  function renderCodes() {
    const ws = document.getElementById('psr-ws');
    let pop = document.getElementById('psr-ws-codes');
    const index = codesFor && workspaceShown() ? txItems.findIndex(item => String(item.productId) === codesFor) : -1;
    const item = txItems[index], scans = item?._prelabelScans || [];
    const anchor = index >= 0 ? ws?.querySelector(`[data-psr-codes="${CSS.escape(codesFor)}"]`) : null;
    ws?.querySelectorAll('[data-psr-codes]').forEach(btn => btn.setAttribute('aria-expanded', String(btn === anchor)));
    if (!anchor || scans.length < 3) { codesFor = ''; if (pop) pop.hidden = true; return; }
    if (!pop) { pop = document.createElement('div'); pop.id = 'psr-ws-codes'; pop.className = 'psr-ws-pop'; pop.setAttribute('role', 'dialog'); ws.append(pop); }
    const name = product(item.productId)?.name || '';
    const keep = pop.querySelector('.psr-ws-pop-list')?.scrollTop || 0;
    pop.innerHTML = `<div class="psr-ws-pop-head"><strong dir="auto">${html(name)}</strong><span>${html(tr(`${scans.length} codes`, `${scans.length} كود`))}</span><button type="button" data-psr-codes-close aria-label="${html(tr('Close', 'إغلاق'))}">${ICONS.x}</button></div>
      <ol class="psr-ws-pop-list">${scans.map((scan, s) => `<li><span class="psr-ws-pop-n">${s + 1}</span><bdi dir="ltr">${html(scan.code)}</bdi>${scan.isPack ? `<small>${html(tr(`pack ×${scan.quantity}`, `باك ×${scan.quantity}`))}</small>` : ''}<button type="button" data-psr-chip="${index}:${s}" aria-label="${html(tr('Remove scanned code ', 'إزالة الكود الممسوح ') + scan.code)}" title="${html(tr('Remove this code from the receipt', 'إزالة هذا الكود من الاستلام'))}">${ICONS.x}</button></li>`).join('')}</ol>`;
    pop.setAttribute('aria-label', name);
    pop.hidden = false;
    pop.querySelector('.psr-ws-pop-list').scrollTop = keep;
    const r = anchor.getBoundingClientRect(), w = Math.min(300, innerWidth - 16), h = pop.offsetHeight;
    const below = innerHeight - r.bottom - 12 >= h || r.top < h + 12;
    pop.style.width = w + 'px';
    pop.style.top = Math.max(8, below ? r.bottom + 6 : r.top - h - 6) + 'px';
    const rtl = document.documentElement.dir === 'rtl';
    pop.style.left = Math.min(innerWidth - w - 8, Math.max(8, rtl ? r.right - w : r.left)) + 'px';
  }
  function renderWorkspace() {
    const show = workspaceShown();
    document.documentElement.classList.toggle('psr-ws-open', show);
    let ws = document.getElementById('psr-ws');
    if (!show) {
      if (!active()) wsOpen = false;
      if (ws && !ws.hidden) { ws.hidden = true; ws.classList.remove('is-in'); }
      return;
    }
    if (!ws) { ws = document.createElement('div'); ws.id = 'psr-ws'; ws.className = 'psr-ws'; ws.hidden = true; ws.setAttribute('role', 'dialog'); ws.setAttribute('aria-modal', 'true'); ws.setAttribute('aria-labelledby', 'psr-ws-title'); document.body.append(ws); }
    const lang = typeof currentLang !== 'undefined' ? currentLang : 'ar';
    if (ws.dataset.lang !== lang || !ws.querySelector('[data-ws-grid]')) {
      const draft = ws.querySelector('#psr-code')?.value || '';
      shell(ws);
      if (draft) ws.querySelector('#psr-code').value = draft;
    }
    const opening = ws.hidden;
    ws.hidden = false;
    if (opening) { ws.classList.remove('is-in'); void ws.offsetWidth; ws.classList.add('is-in'); }
    const valid = txItems.filter(item => item.productId), sum = totals(valid);
    const supplier = selectedText('tx-supplier'), warehouse = selectedText('tx-warehouse');
    ws.querySelector('[data-ws-sub]').innerHTML = [supplier && `<span>${html(tr('Supplier', 'المورد'))}: <b dir="auto">${html(supplier)}</b></span>`, warehouse && `<span>${html(tr('Warehouse', 'المخزن'))}: <b dir="auto">${html(warehouse)}</b></span>`].filter(Boolean).join('<i aria-hidden="true">·</i>')
      || html(tr('Choose the supplier and warehouse on the invoice form', 'اختر المورد والمخزن في نموذج الفاتورة'));
    const busy = running || verifying;
    // The status is a dot inside the field (the sentence stays for screen readers and the tooltip).
    const status = ws.querySelector('[data-ws-status]');
    status.innerHTML = `<span class="sale-reader-dot ${busy ? 'is-busy' : ''}" aria-hidden="true"></span><span class="psr-ws-sr">${html(statusText())}</span>`;
    status.title = statusText();
    const queue = ws.querySelector('[data-ws-queue]');
    queue.hidden = !running && !verifying;
    queue.textContent = verifying ? tr('Checking…', 'جارٍ التحقق…') : jobs.length > 1 ? tr(`Checking · ${jobs.length - 1} waiting`, `جارٍ التحقق · ${jobs.length - 1} بالانتظار`) : tr('Checking…', 'جارٍ التحقق…');
    const input = ws.querySelector('#psr-code'), submitBtn = ws.querySelector('.psr-ws-form button');
    input.disabled = submitBtn.disabled = !!(outdated || verifying);
    ws.querySelector('[data-ws-stats]').innerHTML = `<span class="is-ok"><b>${sum.scanned}</b>${html(tr('scanned', 'ممسوحة'))}</span><span class="is-new"><b>${sum.loose}</b>${html(tr('without label', 'بدون ملصق'))}</span><span><b>${sum.products}</b>${html(tr('products', 'منتج'))}</span>`;
    ws.querySelector('[data-ws-fb]').innerHTML = wsFeedbackHtml();
    ws.querySelector('[data-ws-notices]').innerHTML = noticesHtml(valid);

    // Cards are kept by product: an unchanged card keeps its node (no photo reload), a changed one is replaced.
    const grid = ws.querySelector('[data-ws-grid]'), empty = ws.querySelector('[data-ws-empty]');
    const existing = new Map([...grid.querySelectorAll('[data-psr-key]')].map(node => [node.dataset.psrKey, node]));
    const nodes = [];
    txItems.forEach((item, index) => {
      if (!item.productId) return;
      const markup = cardHtml(item, index);
      let node = existing.get(String(item.productId));
      if (!node || node._psrHtml !== markup) {
        const tmp = document.createElement('div'); tmp.innerHTML = markup;
        const fresh = tmp.firstElementChild; fresh._psrHtml = markup;
        const openCodes = node?.querySelector('details.psr-ws-codes')?.open;
        if (openCodes) fresh.querySelector('details.psr-ws-codes')?.setAttribute('open', '');
        node = fresh;
      }
      nodes.push(node);
    });
    let tile = grid.querySelector('[data-psr-add-tile]');
    if (!tile || tile.dataset.lang !== lang) {
      tile = document.createElement('button'); tile.type = 'button'; tile.className = 'psr-ws-addtile'; tile.dataset.psrAddTile = ''; tile.dataset.lang = lang;
      tile.innerHTML = `<span>${ICONS.plus}</span><strong>${html(tr('Add item', 'إضافة صنف'))}</strong><small>${html(tr('A piece without a label — it gets a new barcode on save', 'قطعة بدون ملصق — يُنشأ لها باركود جديد عند الحفظ'))}</small>`;
    }
    // Keep the scroll position, and the focus on the control that was pressed (its card may have been redrawn).
    const board = ws.querySelector('[data-ws-board]'), keepTop = board.scrollTop;
    const focused = grid.contains(document.activeElement) ? document.activeElement : null;
    const focusKey = focused && (focused.closest('[data-psr-key]')?.dataset.psrKey || '');
    const focusSel = focused && ['data-psr-loose', 'data-psr-remove', 'data-psr-codes'].map(a => focused.hasAttribute(a) ? `[${a}="${CSS.escape(focused.getAttribute(a))}"]` : '').find(Boolean);
    // In place: only a changed card is replaced and nodes move only when the order changed — an untouched card never
    // leaves the page (a focused button that leaves the page loses its focus).
    const want = [...nodes, ...(nodes.length ? [tile] : [])], wantSet = new Set(want);
    [...grid.children].forEach(child => { if (!wantSet.has(child)) child.remove(); });
    want.forEach((node, i) => { if (grid.children[i] !== node) grid.insertBefore(node, grid.children[i] || null); });
    if (Math.abs(board.scrollTop - keepTop) > 1) board.scrollTop = keepTop; // never touch a smooth scroll in progress
    if (focused && grid.contains(focused)) { if (document.activeElement !== focused) focused.focus({ preventScroll: true }); }
    else if (focused && focusKey && focusSel) {
      const again = grid.querySelector(`[data-psr-key="${CSS.escape(focusKey)}"] ${focusSel}`);
      (again && !again.disabled ? again : grid.querySelector(`[data-psr-key="${CSS.escape(focusKey)}"]`)?.querySelector('[data-psr-loose$=":1"]'))?.focus({ preventScroll: true });
    }
    grid.hidden = !nodes.length;
    empty.hidden = !!nodes.length;
    if (!nodes.length && empty.dataset.lang !== lang) {
      empty.dataset.lang = lang;
      empty.innerHTML = `<div class="psr-ws-empty-art">${ICONS.qr}</div><h3>${html(tr('Scan the first piece or pack', 'امسح أول قطعة أو باك'))}</h3><p>${html(tr('Each product appears here as a card with its count, code and purchase price. Scanning the same product again raises its count.', 'يظهر كل منتج هنا ككارت بعدده وكوده وسعر شرائه. مسح المنتج نفسه مرة أخرى يزيد عدده.'))}</p><button type="button" class="psr-ws-btn" data-psr-add>${ICONS.plus}<span>${html(tr('Add an item without a label', 'إضافة صنف بدون ملصق'))}</span></button>`;
    }
    // The product that just received a piece: brought into view and flashed once.
    if (wsHit && !wsHit.done && Date.now() - wsHit.at < 1500) {
      wsHit.done = true;
      const hit = grid.querySelector(`[data-psr-key="${CSS.escape(wsHit.productId)}"]`);
      if (hit) {
        grid.querySelectorAll('.psr-ws-card.is-hit').forEach(card => card.classList.remove('is-hit'));
        hit.classList.remove('is-hit'); void hit.offsetWidth; hit.classList.add('is-hit');
        clearTimeout(hit._psrHitTimer); hit._psrHitTimer = setTimeout(() => hit.classList.remove('is-hit'), 1800);
        if (wsHit.added) {
          const burst = document.createElement('span'); burst.className = 'psr-ws-burst'; burst.setAttribute('aria-hidden', 'true');
          burst.textContent = '+' + wsHit.added; burst.dir = 'ltr'; hit.querySelector('.psr-ws-pic')?.append(burst);
          setTimeout(() => burst.remove(), 1300);
        }
        // The card is brought to the middle of the work area when it is not fully visible, so the eye lands on it.
        const board = ws.querySelector('[data-ws-board]'), b = board.getBoundingClientRect(), c = hit.getBoundingClientRect();
        if (c.top < b.top + 8 || c.bottom > b.bottom - 8) {
          board.scrollTo({ top: board.scrollTop + (c.top - b.top) - Math.max(8, (b.height - c.height) / 2), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
        }
      }
    }
    ws.querySelector('[data-ws-foot]').innerHTML = `<div class="psr-ws-sum"><span>${html(tr('Receipt value', 'قيمة الاستلام'))}</span><b>${money(sum.value)}</b><small>${sum.pieces} ${html(qtyWord(sum.pieces))} · ${sum.products} ${html(tr('products', 'منتج'))}</small></div>
      <div class="psr-ws-actions"><button type="button" class="psr-ws-btn" data-psr-add>${ICONS.plus}<span>${html(tr('Add item', 'إضافة صنف'))}</span></button>${window._txEditActive?.() && window._txEditChanged?.()
        ? `<button type="button" class="psr-ws-btn" data-psr-done>${ICONS.check}<span>${html(tr('Done — review invoice', 'تم — مراجعة الفاتورة'))}</span></button><button type="button" class="psr-ws-btn is-primary" data-psr-save>${ICONS.check}<span>${html(tr('Save changes', 'حفظ التعديلات'))}</span></button>`
        : `<button type="button" class="psr-ws-btn is-primary" data-psr-done>${ICONS.check}<span>${html(tr('Done — review invoice', 'تم — مراجعة الفاتورة'))}</span></button>`}</div>`;
    renderCodes();
    if (opening) setTimeout(() => { if (!document.getElementById('tx-picker-overlay') || getComputedStyle(document.getElementById('tx-picker-overlay')).display === 'none') ws.querySelector('#psr-code')?.focus({ preventScroll: true }); }, 0);
  }
  /** The last scan result, with a headline that says plainly whether the piece was added. Its entrance
   *  plays only while the result is new (a scan renders the panel twice); later repaints stay still. */
  /** A result's sentence, built when it is shown — so it follows the page language and the line's live count. */
  function feedbackText(f) {
    if (!f?.ok || !f.productId) return f?.text || '';
    const name = product(f.productId)?.name || '';
    const line = (typeof txItems === 'undefined' ? [] : txItems).find(item => String(item.productId) === f.productId);
    const now = line ? Number(line.qty) || 0 : 0;
    return tr(`${name} · +${f.added}${f.isPack ? ' (pack)' : ''} — now ${now}`, `${name} · +${f.added}${f.isPack ? ' (باك)' : ''} — أصبحت ${now}`);
  }
  /** The result slot of the receiving window: always present (no jump), one line, with the product it touched. */
  function wsFeedbackHtml() {
    const f = feedback;
    if (!f) return `<div class="psr-wsfb is-idle"><span class="psr-wsfb-pic is-icon">${ICONS.scan}</span><div class="psr-wsfb-txt"><strong>${html(tr('Waiting for the next scan', 'بانتظار المسحة التالية'))}</strong><span>${html(tr('Each scan shows here, with its product card', 'تظهر هنا نتيجة كل مسحة مع كارت المنتج'))}</span></div></div>`;
    const fresh = f.seq && Date.now() - f.at < 400;
    const kind = f.error ? (f.duplicate ? 'dup' : 'bad') : f.ok ? 'ok' : f.manual ? 'new' : 'info';
    const p = f.productId ? product(f.productId) : null;
    const index = p ? txItems.findIndex(item => String(item.productId) === f.productId) : -1;
    const line = txItems[index];
    const pic = p && typeof productThumbHtml === 'function' ? `<span class="psr-wsfb-pic">${productThumbHtml(p.imageUrl, p.name)}<i class="psr-wsfb-badge" aria-hidden="true">${kind === 'ok' ? ICONS.check : kind === 'new' ? ICONS.plus : kind === 'dup' ? '=' : '×'}</i></span>`
      : `<span class="psr-wsfb-pic is-icon">${kind === 'ok' ? ICONS.check : kind === 'dup' ? '<b>=</b>' : kind === 'bad' ? ICONS.x : '<b>i</b>'}</span>`;
    const title = kind === 'ok' ? tr('Correct scan · piece added', 'مسحة صحيحة · أُضيفت القطعة') : kind === 'dup' ? tr('Already scanned · not added', 'ممسوح بالفعل · لم يُضف')
      : kind === 'bad' ? tr('Scan refused · nothing added', 'مسحة مرفوضة · لم يُضف شيء') : kind === 'new' ? tr('Piece added without a label · new barcode on save', 'أُضيفت قطعة بدون ملصق · باركود جديد عند الحفظ') : f.text;
    const sub = kind === 'ok' || kind === 'dup' || kind === 'new' ? (p?.name || '') : kind === 'bad' ? f.text : '';
    const count = (kind === 'ok' || kind === 'new') && line ? `<span class="psr-wsfb-count"><b dir="ltr">+${f.added}</b><span>${html(tr('now', 'أصبحت'))} <b>${Number(line.qty) || 0}</b> ${html(qtyWord(Number(line.qty) || 0))}</span></span>` : '';
    const canUndo = kind === 'ok' && line && (line._prelabelScans || []).some(scan => scan.id === f.scanId) && !running;
    const goto = line ? ` data-psr-goto="${html(f.productId)}" title="${html(tr('Show the product card', 'عرض كارت المنتج'))}"` : '';
    return `<div class="psr-wsfb is-${kind}${fresh ? ' is-fresh' : ''}${line ? ' is-link' : ''}" role="${f.error ? 'alert' : 'status'}"${goto}>${pic}
      <div class="psr-wsfb-txt"><strong>${html(title)}</strong>${sub ? `<span dir="auto">${html(sub)}</span>` : ''}</div>
      ${count}${f.code ? `<bdi class="psr-wsfb-code" dir="ltr" title="${html(f.code)}">${html(f.code)}</bdi>` : ''}
      <span class="psr-wsfb-acts">${line ? `<button type="button" data-psr-goto="${html(f.productId)}">${html(tr('Show card', 'عرض الكارت'))}</button>` : ''}${canUndo ? `<button type="button" class="is-undo" data-psr-undo>${html(tr('Undo', 'تراجع'))}</button>` : ''}</span></div>`;
  }
  function feedbackHtml() {
    if (!feedback) return '';
    const fresh = feedback.seq && Date.now() - feedback.at < 400;
    const tone = feedback.error ? (feedback.duplicate ? 'is-error psr-fb-dup' : 'is-error psr-fb-bad') : feedback.ok ? 'is-success psr-fb-ok' : 'is-success';
    const head = feedback.error ? (feedback.duplicate ? tr('Already scanned · not added', 'ممسوح بالفعل · لم يُضف') : tr('Scan refused · nothing added', 'مسحة مرفوضة · لم يُضف شيء'))
      : feedback.ok ? tr('Correct scan · piece added', 'مسحة صحيحة · أُضيفت القطعة') : '';
    return `<div class="sale-reader-feedback psr-fb ${tone}${fresh ? ' is-fresh' : ''}" role="${feedback.error ? 'alert' : 'status'}"><b class="psr-fb-mark" aria-hidden="true">${feedback.error ? (feedback.duplicate ? '=' : '×') : '✓'}</b><div class="psr-fb-copy">${head ? `<strong>${html(head)}</strong>` : ''}<span>${html(feedbackText(feedback))}</span>${feedback.code ? `<code dir="ltr">${html(feedback.code)}</code>` : ''}</div></div>`;
  }
  const createsOnSave = () => document.getElementById('tx-track-units')?.checked === true;
  /** Facts of a saved invoice line in an edit: barcodes it already has, old pieces still without one, codes the
   *  lowered quantity will drop. */
  function editTags(sp) {
    const out = [];
    if (!sp.loaded) return [`<span class="psr-hint">${html(tr('Reading the codes…', 'جارٍ قراءة الأكواد…'))}</span>`];
    if (sp.unknown) return [];
    if (sp.coded) out.push(`<span class="psr-tag is-done">${html(tr(`${sp.coded} coded`, `${sp.coded} لها كود`))}</span>`);
    if (sp.oldUncoded) out.push(`<span class="psr-tag is-new" title="${html(tr('Scan their printed labels here, or create their codes from Warehouse management', 'امسح ملصقاتها المطبوعة هنا، أو أنشئ أكوادها من إدارة المخازن'))}">${html(tr(`${sp.oldUncoded} without a barcode`, `${sp.oldUncoded} بدون باركود`))}</span>`);
    if (sp.over) out.push(`<span class="psr-tag is-warn" title="${html(tr('Codes never printed or used are removed with the pieces; printed ones need a supplier return', 'الأكواد غير المطبوعة وغير المستخدمة تُحذف مع القطع؛ المطبوعة تحتاج مرتجع مورد'))}">${html(tr(`${sp.over} barcode(s) removed on save`, `يُحذف ${sp.over} باركود عند الحفظ`))}</span>`);
    return out;
  }
  const codesOpen = new Set(); // «Show N codes» stays open across redraws
  function decorate() {
    document.querySelectorAll('#tx-items .tx-item-card').forEach((card, index) => {
      card.querySelector('.psr-line')?.remove();
      const item = typeof txItems !== 'undefined' ? txItems[index] : null;
      if ((!active() && !window._txEditActive?.()) || !item?.productId) return;
      const scans = item._prelabelScans || [], scanned = scanCount(item), loose = looseCount(item), sp = split(item);
      const packs = scans.filter(scan => scan.isPack).length;
      // «−» cannot go below the scanned pieces: those leave only by removing their code.
      const minus = card.querySelector('.tx-item-qty button');
      if (minus) minus.disabled = Number(item.qty) <= Math.max(1, scanned);
      const wrap = document.createElement('div');
      wrap.className = 'sale-line-scan psr-line' + (scanned ? ' is-done' : '');
      const parts = [];
      if (sp.edit) parts.push(...editTags(sp));
      if (scanned) parts.push(`<span class="psr-tag is-done">${html(tr(`${scanned} scanned`, `${scanned} ممسوحة`))}${packs ? ' · ' + html(tr(`${packs} pack(s)`, `${packs} باك`)) : ''}</span>`);
      if (loose && active()) parts.push(`<span class="psr-tag is-new">${html(tr(`${loose} without label`, `${loose} بدون ملصق`))}</span><span class="psr-hint">${html(tr('new barcode on save', 'يُنشأ لها باركود جديد عند الحفظ'))}</span>`);
      else if (loose && sp.edit) parts.push(createsOnSave()
        ? `<span class="psr-tag is-new">${html(tr(`${loose} new`, `${loose} جديدة`))}</span><span class="psr-hint">${html(tr('new barcode on save', 'يُنشأ لها باركود جديد عند الحفظ'))}</span>`
        : `<span class="psr-tag is-new">${html(tr(`${loose} new without a barcode`, `${loose} جديدة بدون باركود`))}</span><span class="psr-hint">${html(tr('tick «Received sound» or scan their labels', 'فعّل «مستلمة سليمة» أو امسح ملصقاتها'))}</span>`);
      if (!parts.length) return;
      // An edited invoice: the codes it already holds, drawn exactly like scanned codes (they cannot be removed here)
      const saved = sp.edit && !sp.unknown ? (item._edit?.codes || []) : [];
      const savedChips = saved.map(c => `<button type="button" dir="ltr" class="is-saved" data-psr-saved title="${html(c.printed ? tr('Saved on this invoice · label printed', 'مسجّل على الفاتورة · طُبع ملصقه') : tr('Saved on this invoice · label not printed yet', 'مسجّل على الفاتورة · لم يُطبع ملصقه بعد'))}">✓ ${html(c.code)}</button>`).join('');
      const allCodes = saved.length + scans.length;
      const chips = savedChips + scans.map((scan, scanIndex) => `<button type="button" dir="ltr" data-psr-unscan="${scanIndex}" aria-label="${html(tr('Remove scanned code ', 'إزالة الكود الممسوح ') + scan.code)}" title="${html(tr('Remove this code from the receipt', 'إزالة هذا الكود من الاستلام'))}">✓ ${html(scan.code)}${scan.isPack ? ' ×' + scan.quantity : ''} ×</button>`).join('');
      wrap.innerHTML = `<div class="sale-line-status psr-split">${parts.join('')}</div>` + (!allCodes ? '' : allCodes > 10
        ? `<details class="psr-codes"${codesOpen.has(String(item.productId)) ? ' open' : ''} data-psr-codes-line="${html(item.productId)}"><summary>${html(tr(`Show ${allCodes} codes`, `عرض ${allCodes} كود`))}</summary><div class="sale-piece-codes">${chips}</div></details>`
        : `<div class="sale-piece-codes">${chips}</div>`);
      wrap.querySelectorAll('[data-psr-unscan]').forEach(button => { button.onclick = () => removeScan(index, Number(button.dataset.psrUnscan)); });
      wrap.querySelector('[data-psr-codes-line]')?.addEventListener('toggle', e => { const id = e.currentTarget.dataset.psrCodesLine; if (e.currentTarget.open) codesOpen.add(id); else codesOpen.delete(id); });
      // its own row under the line, across the card: the product cell (≈190px) stacked every tag and code one per row
      card.append(wrap);
      // The line that just received a piece flashes once, so the eye lands on the right product.
      if (flashLine && flashLine.productId === String(item.productId) && Date.now() - flashLine.at < 900) {
        card.classList.remove('psr-line-hit'); void card.offsetWidth; card.classList.add('psr-line-hit');
        setTimeout(() => card.classList.remove('psr-line-hit'), 900);
        flashLine = null;
      }
    });
  }

  // ── keyboard-wedge scanners type anywhere on the page ───────────────────────────────────
  window.addEventListener('keydown', event => {
    if (!enabled() || (typeof _txSaving !== 'undefined' && _txSaving)) { buffer = ''; return; }
    if (document.querySelector('dialog[open], .modal-overlay.active, #tx-confirm-modal.active, #soulia-modal-overlay.active')) { buffer = ''; return; }
    if (event.target?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"]') || event.ctrlKey || event.metaKey || event.altKey || event.repeat || event.isComposing) { buffer = ''; return; }
    warmSound(); // a scanner key is a real gesture: wake the speaker now, before the server answers
    const now = performance.now(); if (now - keyAt > 200) buffer = '';
    if ((event.key === 'Enter' || event.key === 'Tab') && buffer.length) { event.preventDefault(); event.stopImmediatePropagation(); const code = buffer; buffer = ''; submit(code); return; }
    const k = window.BarcodeInput?.key(event) || event.key;
    if (k.length === 1 && k !== ' ') { if (buffer.length < 161) buffer += k; keyAt = now; } else buffer = '';
  }, true);
  window.addEventListener('blur', () => { buffer = ''; });
  new MutationObserver(() => render()).observe(document.documentElement, { attributes: true, attributeFilter: ['lang', 'dir'] });
  // Escape closes the receiving window — unless the product list or a question is open on top of it.
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !workspaceShown()) return;
    if (codesFor) { event.preventDefault(); event.stopPropagation(); const back = codesFor; codesFor = ''; renderCodes(); document.querySelector(`#psr-ws [data-psr-codes="${CSS.escape(back)}"]`)?.focus(); return; }
    const picker = document.getElementById('tx-picker-overlay');
    if (picker && getComputedStyle(picker).display !== 'none') return;
    if (document.querySelector('dialog[open], .modal-overlay.active, #soulia-modal-overlay.active, #tx-confirm-modal.active')) return;
    event.preventDefault(); event.stopPropagation(); closeWorkspace();
  }, true);
  document.addEventListener('pointerdown', event => { if (codesFor && !event.target.closest?.('#psr-ws-codes,[data-psr-codes]')) { codesFor = ''; renderCodes(); } }, true);
  document.addEventListener('scroll', event => { if (codesFor && event.target?.matches?.('[data-ws-board]')) { codesFor = ''; renderCodes(); } }, true);
  window.addEventListener('resize', () => { if (codesFor) renderCodes(); });
  // Leaving the page (browser back) hides the window; it comes back with the form.
  ['popstate', 'hashchange'].forEach(name => window.addEventListener(name, () => setTimeout(renderWorkspace, 0)));

  window.PurchaseScanReceive = { active, toggle, reset, render, changed, addManual, minimum, editScans, split,
    attach, confirmHtml, save, showSummary, submit, retryPending,
    openWorkspace, closeWorkspace, workspaceOpen: () => workspaceShown() };
  render();
}());
