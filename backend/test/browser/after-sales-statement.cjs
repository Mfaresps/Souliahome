// «كشف حساب الطلب» + grouped Bosta history (Dec 6, 2026). Fixture = the figures of exchange #3095 as stored
// locally (case AS for invoice 3095: replacement 2,462 · credit 590 · fee 1,102 · deposit 500 · COD 2,474).
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const root = path.resolve(__dirname, '../../..'), publicDir = path.join(root, 'frontend/public');
const output = path.join(root, 'artifacts/after-sales-statement'); fs.mkdirSync(output, { recursive: true });
const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
let checks = 0; const ok = (v, m) => { assert.ok(v, m); checks++; }; const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const statuses = ['في الطريق', 'في الطريق', 'في الطريق', 'في الطريق', 'تم الاستلام', 'في الطريق', 'في الطريق', 'في الطريق', 'في الطريق', 'في الطريق', 'تم الإنشاء', 'خارج للتسليم', 'مرتجع'];
(async () => {
  const browser = await puppeteer.launch({ headless: true, pipe: true });
  try {
    for (const [lang, width, dark] of [['ar', 1440, false], ['en', 390, true]]) {
      const page = await browser.newPage(), errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.setViewport({ width, height: 1000 });
      await page.setRequestInterception(true);
      page.on('request', r => r.respond({ status: 200, contentType: 'text/html', body: '<!doctype html><html><head></head><body><main id="main"></main></body></html>' }));
      await page.goto('http://soulia.test/');
      await page.addStyleTag({ content: html.slice(html.indexOf('<style>') + 7, html.indexOf('</style>')) });
      await page.addStyleTag({ path: path.join(publicDir, 'after-sales.css') });
      await page.evaluate((lang, dark, statuses) => {
        if (dark) document.body.classList.add('dark-mode');
        window.esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        Object.assign(window, { currentLang: lang, currentUser: { _id: 'm' }, isAdmin: () => true, hasPerm: () => true, toast: () => {}, buildNotifications: () => {}, _rtFetchTx: () => {},
          SouliaOrderStatus: { resolve: () => ({}), badge: () => '' }, returnRequests: [], transactions: [] });
        const t0 = Date.parse('2026-11-30T01:27:00Z');
        const history = [{ action: 'requested', by: 'Fares', at: '2026-11-28T20:00:00Z' }, { action: 'approved', by: 'Fares', at: '2026-11-29T03:20:00Z' },
          { action: 'shipment-requested', by: 'Fares', at: '2026-11-29T03:30:00Z' }, { action: 'shipment-created', by: 'Fares', at: '2026-11-29T03:31:00Z' },
          ...statuses.map((note, i) => ({ action: 'carrier-status', by: 'Bosta', at: new Date(t0 + i * 3 * 3600e3).toISOString(), note }))];
        window.caseRow = { _id: '6b020536bf3b5a88cb760b70', originalTransactionId: '6af75cb68179cd39ed497e49', originalRef: '3095', client: 'ماجدة', requestKind: 'exchange', reason: 'customer-choice', status: 'معتمد',
          items: [{ code: 'Code 32', name: 'Code 32', qty: 1, total: 590 }], exchangeItems: [{ code: 'Code 32', name: 'Code 32', qty: 1 }, { code: 'Code 24', name: 'Code 24', qty: 1 }],
          advance: { due: 2974, paid: 500, left: 2474, pending: 0, requests: [], deposits: [{ id: 'd1', amount: 500, method: 'Instapay', by: 'Fares', vaultTxNo: 'SAL-1414' }] },
          accounting: { originalTotal: 710, originalPaid: 710, originalRemaining: 0, originalCarrierHeld: 0, exchangeDifference: 2974, exchangePaid: 500, exchangeRemaining: 2474, combinedRemaining: 2474 },
          workflow: { version: 2, ref: 'AS-2026-000010', stage: 'shipping', fulfillmentChannel: 'bosta', approvedAt: '2026-11-29T03:20:00Z', replacementTxId: '6b0b9a9feb593880c07749a9', replacementRef: '20268000009',
            quote: { credit: 590, replacement: 2462, customerFee: 1102, collectDue: 2974, refundDue: 0, creditApplied: 590 }, policy: { exchangeFee: 0, returnFee: 0, customerFeesEnabled: true },
            shipment: { deliveryId: 'D', trackingNumber: '12345678', carrierStatus: 'RETURNED', status: 'created', cod: 2474, exchangeCod: 2474 }, history, selectedLines: [], selectedUnits: [] } };
        window.posts = []; let opN = 0; if (!crypto.randomUUID) crypto.randomUUID = () => 'op-' + (++opN) + '-xxxxxxxx';
        window.api = async (url, options = {}) => {
          if (options.method === 'POST') { const body = JSON.parse(options.body); posts.push({ url, body });
            if (url.endsWith('/correct-fee')) { const w = caseRow.workflow; w.feeCorrections = [{ from: 1102, to: body.customerFee, overpayment: 1102, note: body.note, by: 'Fares', at: '2026-12-06T10:00:00Z' }];
              w.quote = { ...w.quote, customerFee: 0, collectDue: 1872 }; w.overpayment = { amount: 1102 };
              caseRow.advance = { ...caseRow.advance, due: 1872, left: 1372 }; caseRow.accounting = { ...caseRow.accounting, exchangeDifference: 1872, exchangeRemaining: 1372, combinedRemaining: 1372 }; }
            return { ...structuredClone(caseRow), described: true }; }
          if (url.startsWith('/after-sales/')) return { ...structuredClone(caseRow), described: true }; return []; };
      }, lang, dark, statuses);
      await page.addScriptTag({ path: path.join(publicDir, 'after-sales.js') });
      await page.evaluate(() => AfterSales.open(caseRow._id));
      await page.waitForSelector('.as-statement');
      const st = await page.$eval('.as-statement', n => ({ text: n.textContent, lines: [...n.querySelectorAll('.as-st-line')].map(l => ({ cls: l.className, label: l.querySelector('span').textContent.trim(), value: l.querySelector('b').textContent.trim() })) }));
      const num = v => Number(String(v).replace(/[^\d.]/g, ''));
      const find = re => st.lines.find(l => re.test(l.label));
      const repl = find(/قيمة البديل|Replacement value/), credit = find(/قيمة القطع المرتجعة|Returned items value/), fee = find(/رسوم الاستبدال|Exchange fee/), diff = find(/فرق الاستبدال|Exchange difference/),
        dep = find(/عربون مدفوع|Deposit paid/), total = find(/المتبقي على العميل|Left for the customer/);
      ok(repl && credit && fee && diff && dep && total, 'the statement has every line');
      eq(num(repl.value) - num(credit.value) + num(fee.value), num(diff.value), 'replacement − credit + fee = difference (2,462 − 590 + 1,102 = 2,974)');
      eq(num(diff.value) - num(dep.value), num(total.value), 'difference − deposit = left for the customer (2,974 − 500 = 2,474)');
      eq(num(total.value), 2474, 'left for the customer = the waybill COD');
      for (const figure of ['2,974', '2,474', '1,102', '2,462']) eq(st.text.split(figure).length - 1, 1, `${figure} appears once`);
      ok(/SAL-1414/.test(dep.label), 'the deposit names its vault entry');
      ok(/أعلى من المعتاد في السياسة|above the policy's usual fee/.test(st.text), 'the fee above the policy (0) is flagged');
      ok(/مدفوعة بالكامل|fully paid/.test(st.text) && /شحنها|shipping/.test(st.text), 'the original invoice is explained (710 paid, only the credit counts)');
      ok(!/مبلغ التحصيل في البوليصة|waybill COD \(/.test(st.text), 'waybill COD matches: no mismatch warning');
      ok(!(await page.$('.as-account-breakdown')), 'the old repeated breakdown is gone');
      // History: 13 Bosta updates read as ONE line with the latest status; repeats merged.
      const hist = await page.$$eval('.as-history > li', items => items.map(li => li.textContent.replace(/\s+/g, ' ').trim()));
      eq(hist.length, 5, '4 people actions + one Bosta line (was 17 lines)');
      ok(/مرتجع/.test(hist[0]) && /13/.test(hist[0]), 'the Bosta line shows the latest status and the count');
      await page.$eval('.as-history details summary', s => s.click());
      const runs = await page.$$eval('.as-hist-runs li', items => items.map(li => li.textContent.replace(/\s+/g, ' ').trim()));
      eq(runs.length, 6, 'consecutive equal statuses merged (13 updates → 6 rows)');
      ok(runs.some(r => /×5/.test(r)) && runs.some(r => /×4/.test(r)), 'repeat counts shown');
      ok(await page.$eval('.as-body', b => b.scrollWidth <= b.clientWidth + 1), `no sideways overflow at ${width}`);
      await page.$eval('[data-as-section="financial"]', n => n.scrollIntoView({ block: 'start' }));
      await page.screenshot({ path: path.join(output, `statement-${lang}${dark ? '-dark' : ''}-${width}.png`) });
      // ── The correction (#3095): Bosta handed the exchange over; the fee 1,102 was the amount still due.
      await page.evaluate(() => { const w = caseRow.workflow; w.shipment.handedOverAt = '2026-11-30T09:39:29.445Z'; w.receivedAt = '2026-12-03T10:00:00Z'; AfterSales.open(caseRow._id); });
      await page.waitForSelector('[data-as-delivery-quick]');
      ok(/تم الاستبدال وعادت القطعة القديمة|Exchanged; the old piece came back/.test(await page.$eval('.as-history', n => n.textContent)), 'an exchange ending «مرتجع» after a hand-over reads «exchanged»');
      ok(await page.$('[data-as-more] [data-as-action="correct-fee"]'), '«تصحيح الرسوم» is in «المزيد» for a manager');
      // #3178: the server says the returned piece was paid at another value → a ticked box, the preview follows it, and the body carries it.
      await page.evaluate(() => { caseRow.creditFix = { from: caseRow.workflow.quote.credit, to: caseRow.workflow.quote.credit - 90 }; AfterSales.open(caseRow._id); });
      await page.waitForSelector('[data-as-fix-fee]');
      await page.$eval('[data-as-fix-fee]', b => b.click());
      await page.waitForSelector('[data-as-credit-fix] input:checked');
      ok(/1,962/.test(await page.$eval('[data-as-fee-preview]', n => n.textContent)), 'revalued: the difference is 1,872 + 90');
      ok(await page.$eval('.as-body', b => b.scrollWidth <= b.clientWidth + 1), 'the revalue box fits');
      await page.screenshot({ path: path.join(output, `credit-fix-${lang}${dark ? '-dark' : ''}-${width}.png`) });
      await page.$eval('[data-as-credit-fix] input', n => n.click());
      ok(/1,872/.test(await page.$eval('[data-as-fee-preview]', n => n.textContent)), 'unticked: the approved value stays');
      await page.evaluate(() => { delete caseRow.creditFix; AfterSales.open(caseRow._id); });
      await page.waitForSelector('[data-as-fix-fee]');
      await page.$eval('[data-as-fix-fee]', b => b.click());
      await page.waitForSelector('[data-as-fee-fix]');
      const preview = await page.$eval('[data-as-fee-preview]', n => n.textContent);
      ok(/1,872/.test(preview) && /2,474/.test(preview) && /1,102/.test(preview), 'preview: difference 1,872 · Bosta 2,474 · overpayment 1,102');
      await page.$eval('[data-as-fee-fix]', f => f.requestSubmit());
      eq(await page.evaluate(() => posts.length), 0, 'a reason and the confirmation are required');
      await page.$eval('[data-as-fee-fix] textarea', n => { n.value = 'المتبقي على العميل كُتب في خانة الرسوم'; });
      await page.$eval('[data-as-fee-fix] [name=confirmed]', n => { n.checked = true; });
      await page.$eval('[data-as-fee-fix]', f => f.requestSubmit());
      await page.waitForFunction(() => posts.some(p => p.url.endsWith('/correct-fee')), { timeout: 4000 }).catch(async () => { throw new Error('no post; dialog: ' + await page.$eval('dialog.as-dialog', n => n.textContent.slice(0, 400)) + ' valid=' + await page.$eval('[data-as-fee-fix]', f => [...f.elements].filter(e => e.willValidate && !e.checkValidity()).map(e => e.name).join())); });
      const sent = await page.evaluate(() => posts.find(p => p.url.endsWith('/correct-fee')).body);
      ok(sent.customerFee === 0 && sent.confirmed === true && sent.operationKey, 'the correction posts fee 0 with a reason and an operation key');
      await page.waitForSelector('.as-statement .is-refund');
      const after = await page.$eval('.as-statement', n => ({ text: n.textContent, total: n.querySelector('.as-total b').textContent, refund: n.querySelector('.is-refund b').textContent }));
      eq(num(after.total), 1372, 'after the correction: 1,872 − 500 = 1,372 (paid to Bosta)');
      ok(/دفعه العميل لبوسطة|Paid to Bosta/.test(after.text), 'handed over: the customer already paid Bosta, nothing «left»');
      eq(num(after.refund), 1102, 'and 1,102 is owed back to the customer');
      ok(!/مبلغ التحصيل في البوليصة|waybill COD \(/.test(after.text), 'the waybill 2,474 = 1,372 + 1,102: no mismatch warning');
      ok(/صُحّحت الرسوم|Fee corrected/.test(after.text), 'the correction is stated with who and why');
      await page.$eval('[data-as-section="financial"]', n => n.scrollIntoView({ block: 'start' }));
      await page.screenshot({ path: path.join(output, `corrected-${lang}${dark ? '-dark' : ''}-${width}.png`) });
      eq(errors, [], 'no page errors');
      console.log(`PASS ${lang}/${width}${dark ? '/dark' : ''}`);
      await page.close();
    }
    console.log(`PASS after-sales statement: ${checks} checks`);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
