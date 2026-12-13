/* Compact receipts rendered directly to PNG; no print window or remote renderer. */
// Customer exports show submitted values without changing the approved records.
function prepareCustomerInvoiceImage(tx, order, shopifyPreview = false) {
  const request = order?.editRequest || tx.editRequest;
  const pending = ['معلق', 'قيد التنفيذ'].includes(request?.status);
  const patch = pending ? request.patch || {} : {};
  const before = request?.before || tx;
  let result;
  if (shopifyPreview && !request?.transactionId) {
    result = _spPeekPrintTx({ ...order, ...patch });
  } else {
    result = { ...tx, ...patch };
    // A preview of an already confirmed invoice uses transaction discount semantics.
    if (shopifyPreview && pending && request.transactionId) result = { ...tx, ...before, ...patch, _invoicePreview: true };
  }
  result = { ...result, _invoicePendingEdit: pending, _invoiceRemovedItems: [] };
  const unmatched = [...(before.items || [])];
  const itemKey = item => String(item.productId || item.code || item.sku || item.name || '');
  result.items = (result.items || []).map(item => {
    if (!pending || !Array.isArray(patch.items)) return { ...item };
    const index = unmatched.findIndex(old => itemKey(old) === itemKey(item));
    const previous = index < 0 ? null : unmatched.splice(index, 1)[0];
    const changed = !previous || ['qty', 'price'].some(key => Number(previous[key]) !== Number(item[key]))
      || String(previous.name || '') !== String(item.name || '');
    return { ...item, _invoiceChanged: changed,
      _invoiceQtyChanged: !!previous && Number(previous.qty) !== Number(item.qty) };
  });
  if (pending && Array.isArray(patch.items)) result._invoiceRemovedItems = unmatched;
  // Receipt snapshots on confirmed invoices can already be booked. Never count
  // one again merely because a cached order still marks it pending.
  const booked = new Set((tx.deposits || []).filter(d => !d.reversed && d.receiptId).map(d => String(d.receiptId)));
  const receipts = order?.depositReceipts || tx.depositReceipts || [];
  result.pendingDepositAmount = Math.round(receipts.filter(r => r.status === 'معلق' && !booked.has(String(r.id)))
    .reduce((sum, r) => sum + Math.max(0, Number(r.amount) || 0), 0) * 100) / 100;
  return result;
}

async function loadInvoiceThumbnails(items) {
  const loads = new Map();
  return Promise.all(items.map(item => {
    let url = '';
    try { url = typeof _pwItemImgUrl === 'function' ? _pwItemImgUrl(item) : (item.imageUrl || ''); } catch (_) { /* Missing catalogue image. */ }
    if (!url) return null;
    if (!loads.has(url)) loads.set(url, new Promise(resolve => {
      const img = new Image();
      img.crossOrigin = 'anonymous'; // A remote image must never taint the exported PNG.
      let done = false;
      const finish = value => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        img.onload = img.onerror = null;
        if (!value) img.src = '';
        resolve(value);
      };
      const timer = setTimeout(() => finish(null), 1800);
      img.onerror = () => finish(null);
      img.onload = () => {
        try {
          const thumb = document.createElement('canvas');
          thumb.width = thumb.height = 192;
          const ctx = thumb.getContext('2d');
          const ratio = Math.min(192 / img.naturalWidth, 192 / img.naturalHeight);
          const w = img.naturalWidth * ratio, h = img.naturalHeight * ratio;
          ctx.drawImage(img, (192 - w) / 2, (192 - h) / 2, w, h);
          ctx.getImageData(0, 0, 1, 1); // Reject unreadable images before drawing onto the receipt.
          finish(thumb);
        } catch (_) { finish(null); }
      };
      img.src = url;
    }));
    return loads.get(url);
  }));
}

async function buildCompactInvoiceCanvas(tx, preview = false) {
  preview = preview || tx?._invoicePreview === true;
  // A Shopify preview has an order ID, not a persisted sales transaction ID.
  if (!preview) await window.InvoiceUnitIdentities?.ensure(tx);
  const items = tx.items || [];
  const [thumbnails] = await Promise.all([loadInvoiceThumbnails(items), document.fonts.ready]);
  const en = currentLang === 'en';
  const label = (ar, english) => en ? english : ar;
  const money = value => new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(Number(value) || 0) + ' EGP';
  const pendingLabel = label('معلق — تحت المراجعة', 'Pending — under review');
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const landscape = items.length >= 6;
  const margin = 38, gap = 24, cellWidth = landscape ? 520 : 644, rows = [];
  let columns = landscape ? 2 : 1;
  let width = landscape ? margin * 2 + columns * cellWidth + gap * (columns - 1) : 720;
  const font = (size, bold) => `${bold ? 700 : 400} ${size}px Cairo, Arial, sans-serif`;
  // Measure first, then allocate precisely enough space for wrapped Arabic names.
  function wrap(value, maxWidth, size = 20, bold = false) {
    ctx.font = font(size, bold);
    const lines = [], words = String(value ?? '').split(/\s+/);
    let line = '';
    for (const word of words) {
      if (ctx.measureText(line ? line + ' ' + word : word).width <= maxWidth) {
        line = line ? line + ' ' + word : word;
        continue;
      }
      if (line) { lines.push(line); line = ''; }
      for (const ch of word) {
        if (line && ctx.measureText(line + ch).width > maxWidth) { lines.push(line); line = ''; }
        line += ch;
      }
    }
    if (line) lines.push(line);
    return lines.length ? lines : ['—'];
  }
  function text(value, size = 20, bold = false, color = '#203c30') {
    const lines = wrap(value, width - margin * 2, size, bold);
    rows.push({ kind: 'text', lines, size, bold, color, height: lines.length * (size + 12) + 8 });
  }
  function pair(key, value, bold = false) {
    const lines = wrap(key, 390, 20, bold);
    rows.push({ kind: 'pair', lines, value, size: 20, bold, height: lines.length * 32 + 8 });
  }
  const divider = () => rows.push({ kind: 'divider', height: 22 });
  text(settings.companyLegalName || 'SOULIA', 30, true, '#00633c');
  text((preview ? label('معاينة — ', 'Preview — ') : '') + label('فاتورة مختصرة', 'Invoice summary'), 24, true);
  text('#' + String(tx.ref || tx._id || '').replace(/^#+/, ''), 20, true);
  const date = String(tx.date || tx.createdAt || '').slice(0, 10);
  if (date) text(label('التاريخ: ', 'Date: ') + date, 18);
  if (tx.cancelled || (typeof isStatusCancelled === 'function' && isStatusCancelled(tx.payStatus))) {
    text(label('ملغاة', 'Cancelled'), 22, true, '#b42318');
  }
  divider();
  text(tx.client || label('بدون اسم', 'Unnamed customer'), 22, true);
  if (tx.phone) text(tx.phone, 18);
  if (tx.shippingAddress) text(tx.shippingAddress, 18);
  divider();
  const cards = items.map((item, index) => {
    const textWidth = cellWidth - 144;
    const name = wrap(item.name || item.code || '—', textWidth, 20, true);
    const details = wrap(`${label('الكمية', 'Qty')}: ${Number(item.qty) || 0} × ${money(item.price)}`, textWidth, 18, item._invoiceQtyChanged);
    const identities = (preview || item._invoiceChanged ? [] : window.InvoiceUnitIdentities?.imageLines(tx, item) || []).flatMap(line => wrap(line, textWidth, 14));
    return { name, details, identities, changed: item._invoiceChanged, qtyChanged: item._invoiceQtyChanged, thumbnail: thumbnails[index],
      total: money(item.total ?? ((Number(item.qty) || 0) * (Number(item.price) || 0))),
      height: Math.max(96, name.length * 32 + details.length * 30 + 32 + identities.length * 22 + (item._invoiceChanged ? 24 : 0)) + 24 };
  });
  const grid = { kind: 'items', height: 0, bands: [] };
  if (cards.length) rows.push(grid);
  else text(label('لا توجد أصناف مسجلة', 'No items recorded'), 18);
  for (const item of tx._invoiceRemovedItems || []) {
    text(label('حذف صنف: ', 'Removed item: ') + (item.name || item.code) + ' × ' + item.qty, 16, false, '#a16207');
    text(pendingLabel, 14, false, '#a16207');
  }
  divider();
  pair(label('إجمالي الأصناف', 'Items subtotal'), money((tx.items || []).reduce((sum, item) => sum + Number(item.total ?? ((Number(item.qty) || 0) * (Number(item.price) || 0))), 0)));
  if (Number(tx.shipCost)) pair(label('الشحن', 'Shipping'), money(tx.shipCost));
  // Free shipping is its own line, never part of the product discount (mirror of shared/sale-discount.util.ts).
  // Without a shipping discount nothing below changes.
  const shipDisc = Math.min(Math.max(0, Number(tx.shippingDiscount) || 0), Math.max(0, Number(tx.shipCost) || 0), Math.max(0, Number(tx.discount) || 0));
  if (shipDisc > 0) pair(label('شحن مجاني', 'Free shipping'), '−' + money(shipDisc));
  const productDisc = Math.max(0, (Number(tx.discount) || 0) - shipDisc);
  if (productDisc > 0) {
    pair(label('الخصم', 'Discount'), '−' + money(productDisc));
    const codes = String(tx.discountCode || '').split('+').map(code => code.trim()).filter(Boolean);
    if (codes.length) text(label('أكواد الخصم: ', 'Discount codes: ') + codes.join(' + '), 18);
    if (Number(tx.manualDiscount) > 0) text(label('يشمل الخصم الإضافي', 'Includes the additional discount'), 18);
  }
  // Redelivery after a failed delivery the customer caused — its own line, inside the total (Dec 6, 2026).
  if (Number(tx.redeliveryFee) > 0) pair(label('رسوم إعادة التوصيل', 'Redelivery fee'), money(tx.redeliveryFee));
  if (Number(tx.openPackageFee) > 0) pair(label('رسوم فتح الشحنة', 'Parcel opening fee'), money(tx.openPackageFee));
  pair(label('الإجمالي', 'Total'), money(tx.total), true);
  if (tx._invoicePendingEdit) text(pendingLabel, 14, false, '#a16207');
  const purchase = tx.type === 'مشتريات';
  const returned = ['مرتجع', 'مرتجع مبيعات', 'مرتجع مشتريات'].includes(tx.type);
  const exchange = typeof isMovExchangeSale === 'function' && isMovExchangeSale(tx);
  const pendingDeposit = purchase || returned ? 0 : Math.max(0, Number(tx.pendingDepositAmount) || 0);
  const remaining = Math.max(0, (Number(tx.remaining) || 0) - pendingDeposit);
  if (returned) {
    pair(label('نوع المستند', 'Document type'), tx.type);
  } else {
    const paid = purchase ? Math.max(0, (Number(tx.total) || 0) - remaining)
      : (exchange && remaining > 0 ? remaining : Math.max(0, Number(tx.deposit) || 0) + pendingDeposit);
    // A Paymob payment is a payment, never a «deposit». The customer reads «أونلاين / Online» and, small, the way
    // they paid (wallet, Visa card …) — never the gateway's name (owner, Dec 3, 2026).
    const paymob = !purchase && !exchange && typeof _isPaymobPaidTx === 'function' && _isPaymobPaidTx(tx);
    pair(purchase || exchange ? label('المدفوع', 'Paid') : paymob ? label('المدفوع · أونلاين', 'Paid · Online') : label('العربون', 'Deposit'), money(paid));
    const way = paymob && typeof _onlinePayWayLabel === 'function' ? _onlinePayWayLabel(tx, en) : '';
    if (way) text(way, 15, false, '#5f6f66');
    if (pendingDeposit > 0) text(pendingLabel + ' · ' + money(pendingDeposit), 14, false, '#a16207');
    if (!tx.cancelled && !(typeof isStatusCancelled === 'function' && isStatusCancelled(tx.payStatus))) {
      if (!purchase && remaining <= 0.004 && paid > 0) pair(label('المتبقي', 'Remaining'), label('مدفوع بالكامل', 'Fully paid'), true);
      else pair(label('المتبقي', 'Remaining'), money(remaining), true);
    }
  }
  const fixedHeight = rows.reduce((sum, row) => sum + row.height, margin * 2);
  function arrangeGrid() {
    grid.bands = [];
    for (let i = 0; i < cards.length; i += columns) {
      const band = cards.slice(i, i + columns);
      grid.bands.push({ cards: band, height: Math.max(...band.map(card => card.height)) + 12 });
    }
    grid.height = grid.bands.reduce((sum, band) => sum + band.height, 0);
  }
  arrangeGrid();
  // Widen into more columns until the actual measured receipt is horizontal.
  while (landscape && columns < cards.length && width < (fixedHeight + grid.height) * 1.2) {
    columns++;
    width = margin * 2 + columns * cellWidth + gap * (columns - 1);
    arrangeGrid();
  }
  const height = fixedHeight + grid.height;
  if (height > 14000 || width > 14000 || width * height * 4 > 40000000) throw new Error(label('الفاتورة طويلة جداً لإنشاء صورة واحدة', 'Invoice is too long for one image'));
  canvas.width = width * 2;
  canvas.height = height * 2;
  ctx.scale(2, 2);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.textBaseline = 'top';
  let y = margin;
  function drawCard(card, x, top) {
    ctx.fillStyle = card.changed ? '#fff7e6' : '#f5f8f6';
    ctx.fillRect(x, top, cellWidth, card.height);
    const imageX = en ? x + 12 : x + cellWidth - 108;
    ctx.fillStyle = '#e5ece7';
    ctx.fillRect(imageX, top + 12, 96, 96);
    if (card.thumbnail) ctx.drawImage(card.thumbnail, imageX, top + 12, 96, 96);
    else {
      ctx.strokeStyle = '#9daf9f';
      ctx.strokeRect(imageX + 30, top + 42, 36, 36);
      ctx.beginPath(); ctx.moveTo(imageX + 30, top + 76); ctx.lineTo(imageX + 43, top + 60); ctx.lineTo(imageX + 66, top + 76); ctx.stroke();
    }
    const textX = en ? x + 124 : x + cellWidth - 124;
    ctx.direction = en ? 'ltr' : 'rtl';
    ctx.textAlign = en ? 'left' : 'right';
    ctx.fillStyle = '#203c30';
    ctx.font = font(20, true);
    let lineY = top + 12;
    card.name.forEach(line => { ctx.fillText(line, textX, lineY); lineY += 32; });
    ctx.font = font(18, card.qtyChanged);
    if (card.qtyChanged) ctx.fillStyle = '#a16207';
    card.details.forEach(line => { ctx.fillText(line, textX, lineY); lineY += 30; });
    ctx.font = font(20, true);
    ctx.fillStyle = '#00633c';
    ctx.fillText(card.total, textX, lineY, cellWidth - 144);
    lineY += 30; ctx.font = font(14, false); ctx.fillStyle = '#53685b';
    card.identities.forEach(line => { ctx.fillText(line, textX, lineY); lineY += 22; });
    if (card.changed) {
      ctx.font = font(14, false); ctx.fillStyle = '#a16207';
      ctx.fillText(pendingLabel, textX, lineY, cellWidth - 144);
    }
  }
  for (const row of rows) {
    if (row.kind === 'items') {
      let bandY = y;
      for (const band of row.bands) {
        band.cards.forEach((card, index) => {
          const column = en ? index : columns - 1 - index;
          drawCard(card, margin + column * (cellWidth + gap), bandY);
        });
        bandY += band.height;
      }
    } else if (row.kind === 'divider') {
      ctx.strokeStyle = '#dfe8e2';
      ctx.beginPath(); ctx.moveTo(margin, y + 8); ctx.lineTo(width - margin, y + 8); ctx.stroke();
    } else {
      ctx.font = font(row.size, row.bold);
      ctx.fillStyle = row.color || '#203c30';
      ctx.direction = en ? 'ltr' : 'rtl';
      ctx.textAlign = en ? 'left' : 'right';
      row.lines.forEach((line, i) => ctx.fillText(line, en ? margin : width - margin, y + i * (row.size + 12)));
      if (row.kind === 'pair') {
        ctx.direction = 'ltr'; ctx.textAlign = en ? 'right' : 'left';
        ctx.fillText(row.value, en ? width - margin : margin, y, 220);
      }
    }
    y += row.height;
  }
  return canvas;
}

async function exportInvoiceImage(source, id, action) {
  const en = currentLang === 'en';
  const fail = message => { toast(message, true); return null; };
  let tx, order;
  if (source === 'shopify') {
    order = _spOrderById(id);
    if (!order) return fail(t('spOrderNotFound'));
    tx = _spPeekPrintTx(order);
  } else {
    tx = transactions.find(entry => String(entry._id) === String(id));
    if (!tx) return fail(en ? 'Invoice not found' : 'الفاتورة غير موجودة');
  }
  if (tx.purchaseDetailsHidden || (['مشتريات','مرتجع مشتريات'].includes(tx.type) && !isAdmin())) {
    return fail(en ? 'Purchase details are restricted to admins' : 'تفاصيل الشراء متاحة للمدير فقط');
  }
  if (source !== 'shopify' && tx.shopifyOrderId) {
    order = (typeof _shopifyOrders === 'undefined' ? [] : _shopifyOrders).find(item =>
      item.editRequest?.transactionId === tx._id || String(item.shopifyId || '') === String(tx.shopifyOrderId));
  }
  tx = prepareCustomerInvoiceImage(tx, order, source === 'shopify');
  if (source === 'shopify') { tx.ref = order.ref; tx.cancelled = order.cancelled; }
  const copy = action === 'copy';
  if (copy && (!window.isSecureContext || !navigator.clipboard?.write || !window.ClipboardItem)) {
    return fail(en ? 'Image copying is unavailable here. Use Download invoice image.' : 'نسخ الصور غير متاح هنا. استخدم تحميل صورة الفاتورة.');
  }
  const blobPromise = buildCompactInvoiceCanvas(tx, source === 'shopify').then(canvas => new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG generation failed')), 'image/png');
  }));
  // Observe rendering failures even if the browser rejects the clipboard immediately.
  blobPromise.catch(() => {});
  let renderingFailed = false;
  const renderedBlob = () => blobPromise.catch(error => { renderingFailed = true; throw error; });
  try {
    if (copy) {
      try {
        // Safari needs write() during the click, before fonts/images finish loading.
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blobPromise })]);
      } catch (_) {
        // Older Chromium versions accept a Blob but reject Promise-valued items.
        // Reuse the same render so identities and product images stay consistent.
        const blob = await renderedBlob();
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      }
      toast(en ? 'Invoice image copied' : 'تم نسخ صورة الفاتورة');
    } else {
      const url = URL.createObjectURL(await renderedBlob());
      const a = document.createElement('a');
      a.href = url;
      a.download = `invoice-${String(tx.ref || id).replace(/[^\p{L}\p{N}_-]/gu, '_')}.png`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      toast(en ? 'Invoice image downloaded' : 'تم تحميل صورة الفاتورة');
    }
    return true;
  } catch (error) {
    if (renderingFailed) {
      fail((en ? 'Could not create invoice image: ' : 'تعذّر إنشاء صورة الفاتورة: ') + error.message);
    } else if (copy && (error.name === 'NotAllowedError' || error.name === 'SecurityError')) {
      fail(en ? 'Allow clipboard access in your browser site settings, then try copying again. You can also download the invoice image.'
        : 'اسمح بالوصول للحافظة من إعدادات الموقع في المتصفح، ثم جرّب النسخ مجددًا. يمكنك أيضًا تحميل صورة الفاتورة.');
    } else {
      fail(copy ? (en ? 'Could not copy image. Use Download invoice image.' : 'تعذّر نسخ الصورة. استخدم تحميل صورة الفاتورة.')
        : (en ? 'Could not create invoice image' : 'تعذّر إنشاء صورة الفاتورة'));
    }
    return false;
  }
}
