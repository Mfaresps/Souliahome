// The approval decision + the lighter request form (Dec 5, 2026). Real after-sales.js in a real browser over a
// fake API; no live orders, stock or vault.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const root = path.resolve(__dirname, '../../..'), publicDir = path.join(root, 'frontend/public');
const output = path.join(root, 'artifacts/after-sales-decide');
fs.mkdirSync(output, { recursive: true });
const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
// The shipped decision-button helpers (the same ones the deposit and edit decisions use).
const fnText = name => { const start = html.indexOf(`function ${name}(`); const at = html.lastIndexOf('\n', start); let depth = 0, i = html.indexOf('{', start);
  for (; i < html.length; i++) { if (html[i] === '{') depth++; else if (html[i] === '}' && --depth === 0) break; }
  return html.slice(at, i + 1).replace(/^\s*async /, 'async ').trim(); };
const calmAt = html.indexOf('const _souliaCalmMotion');
const helpers = html.slice(calmAt, html.indexOf('\n', calmAt)).replace(/^const /, 'var ') + '\n' + ['souliaDecideBusy', 'souliaDecideDone'].map(fnText).join('\n');
let checks = 0;
const ok = (value, message) => { assert.ok(value, message); checks++; };
const eq = (a, b, message) => { assert.deepEqual(a, b, message); checks++; };

(async () => {
  const browser = await puppeteer.launch({ headless: true, pipe: true });
  try {
    for (const [lang, width, dark] of [['ar', 1440, false], ['en', 390, true]]) {
      const page = await browser.newPage(), errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.setViewport({ width, height: 900 });
      await page.setRequestInterception(true);
      page.on('request', request => request.respond({ status: 200, contentType: 'text/html', body: '<!doctype html><html><head></head><body><main id="main"></main></body></html>' }));
      await page.goto('http://soulia.test/');
      await page.addStyleTag({ content: html.slice(html.indexOf('<style>') + 7, html.indexOf('</style>')) });
      await page.addStyleTag({ path: path.join(publicDir, 'after-sales.css') });
      await page.evaluate((lang, dark, helpers) => {
        if (dark) document.body.classList.add('dark-mode');
        window.esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        (0, eval)(helpers);
        Object.assign(window, { currentLang: lang, currentUser: { _id: 'manager' }, currentPage: 'approvals', admin: true,
          products: [], transactions: [], inventoryCache: [], toasts: [], approvalsRenders: 0, fetched: [],
          isAdmin: () => window.admin, hasPerm: () => true, buildNotifications: () => {}, buildSidebar: () => {}, syncVaultState: async () => {},
          toast: (text, error) => toasts.push({ text, error: !!error }), renderApprovals: () => approvalsRenders++, _rtFetchTx: id => fetched.push(String(id)),
          SouliaOrderStatus: { resolve: () => ({}), badge: () => '' }, calls: [], holds: {} });
        const invoice = { _id: '111111111111111111111111', ref: '1001', client: 'Mona', deliveredAt: new Date().toISOString(), deposit: 0, remaining: 0,
          items: [{ code: 'A', name: 'Woven Basket', qty: 2, price: 500, total: 1000, lineId: 'l1' }] };
        const quote = { credit: 500, replacement: 650, customerFee: 50, creditApplied: 500, collectDue: 200, refundDue: 0 };
        const caseRow = (id, extra = {}) => ({ _id: id, originalTransactionId: invoice._id, originalRef: '1001', client: 'Mona', requestKind: 'exchange', reason: 'customer-choice',
          reasonDetails: 'Wrong colour', status: 'معلق', items: [{ code: 'A', name: 'Woven Basket', qty: 1, total: 500 }], exchangeItems: [{ code: 'B', name: 'Blue Basket', qty: 1 }],
          workflow: { version: 2, ref: 'AS-2026-0000' + id.slice(-2), stage: 'requested', fulfillmentChannel: 'bosta', quote, history: [], selectedLines: [], selectedUnits: [],
            requiresReview: false, ...extra } });
        window.cases = {
          '222222222222222222222201': caseRow('222222222222222222222201', { requiresReview: true, days: 21, allowedDays: 14 }),
          '222222222222222222222202': caseRow('222222222222222222222202'),
          '222222222222222222222203': caseRow('222222222222222222222203'),
        };
        window.returnRequests = Object.values(cases).map(row => structuredClone(row));
        Object.assign(window, { invoice, failNext: false });
        let n = 0; if (!crypto.randomUUID) crypto.randomUUID = () => 'op-' + (++n);
        const hold = name => holds[name] ? new Promise(resolve => holds[name] = resolve) : null;
        window.api = async (url, options = {}) => {
          const method = options.method || 'GET', body = options.body ? JSON.parse(options.body) : null;
          calls.push({ url, method, body });
          if (url.endsWith('/catalog')) { await hold('catalog'); return [{ _id: '444444444444444444444441', code: 'B', name: 'Blue Basket', sellPrice: 650, available: 7 }]; }
          if (url.startsWith('/after-sales/invoice/')) { await hold('invoice'); return { invoice, prior: [], identities: { lines: [] }, policy: window.formPolicy || { customerFeesEnabled: false, returnFee: 0, exchangeFee: 0 },
            products: [{ _id: '444444444444444444444440', code: 'A', name: 'Woven Basket', sellPrice: 500 }] }; }
          if (url === '/after-sales/quote') return { quote: { credit: 500, replacement: body.kind === 'exchange' ? 650 : 0, customerFee: 0, refundDue: body.kind === 'exchange' ? 0 : 500, collectDue: body.kind === 'exchange' ? 150 : 0 } };
          if (url === '/returns') return Object.values(cases).map(row => structuredClone(row));
          if (url === '/after-sales' && method === 'POST') return { ...structuredClone(cases['222222222222222222222202']), described: true };
          if (/^\/after-sales\/\w+\/bosta$/.test(url)) { await hold('bosta'); return window.bostaFacts; }
          if (['/transactions', '/transactions/inventory'].includes(url)) return [];
          const match = url.match(/^\/after-sales\/(\w+)(?:\/(\w+))?$/);
          if (match && method === 'POST') {
            if (failNext) { failNext = false; throw new Error('network unavailable'); }
            const row = cases[match[1]];
            if (match[2] === 'approve') Object.assign(row.workflow, { stage: 'approved', approvedAt: new Date().toISOString(), replacementTxId: '666666666666666666666666', replacementRef: '20268001' });
            if (match[2] === 'cancel') { row.workflow.stage = 'cancelled'; row.status = 'مرفوض'; }
            if (match[2] === 'delivery') row.workflow.replacementDeliveredAt = new Date().toISOString();
            row.workflow.history.push({ action: match[2], by: 'Manager', at: new Date().toISOString(), note: body.note });
            return { ...structuredClone(row), described: true };
          }
          if (match) return { ...structuredClone(cases[match[1]]), described: true };
          throw new Error('unexpected ' + url);
        };
      }, lang, dark, helpers);
      await page.addScriptTag({ path: path.join(publicDir, 'after-sales.js') });
      const count = predicate => page.evaluate(source => calls.filter(new Function('call', 'return ' + source)).length, predicate);

      // ── 1. A return opens with ONE light request: no catalogue, no stock.
      // The original invoice was delivered with 1,400 left: paid at the door, never added to what the customer owes (owner, Dec 6).
      await page.evaluate(() => { invoice._keep = { remaining: invoice.remaining, deposit: invoice.deposit }; invoice.remaining = 1400; invoice.deposit = 1500; AfterSales.create(invoice._id, 'return'); });
      await page.waitForSelector('[data-as-create] [data-as-qty]');
      eq(await count("call.url.startsWith('/after-sales/invoice/')"), 1, 'return form: one request');
      eq(await count("call.url.endsWith('/catalog')"), 0, 'return form: no catalogue read');
      eq(await count("call.url==='/transactions/inventory'"), 0, 'return form: no stock read');
      // Switching to exchange reads the catalogue once; the picker waits for it with a loading line.
      await page.evaluate(() => { holds.catalog = true; const kind = document.querySelector('[name=kind]'); kind.value = 'exchange'; kind.dispatchEvent(new Event('change', { bubbles: true })); });
      await page.waitForFunction(() => calls.some(call => call.url.endsWith('/catalog')));
      ok(await page.evaluate(() => { const e = document.querySelector('[data-as-replacements] .as-rep-empty'); return !!e && e.offsetParent !== null && /إضافة صنف|Add item/.test(e.textContent) && e.closest('[data-as-replacement-list]'); }), 'no replacement yet: the dashed «إضافة صنف» card of a new transaction');
      await page.$eval('[data-as-replacements] .as-rep-empty', button => button.click());
      ok(await page.evaluate(() => !document.querySelector('[data-as-picker]').hidden && document.querySelector('[data-as-add]').getAttribute('aria-expanded') === 'true'), 'the dashed card opens the product list');
      await page.$eval('[data-as-add]', button => button.click());
      ok(/Loading products|جارٍ تحميل المنتجات/.test(await page.$eval('[data-as-picker-results]', node => node.textContent)), 'picker states that products are loading');
      await page.evaluate(() => holds.catalog());
      await page.waitForSelector('[data-as-pick]');
      ok((await page.$eval('[data-as-picker-results]', node => node.textContent)).includes('7'), 'catalogue rows carry the stock');
      await page.$eval('[data-as-pick]', button => button.click());
      await page.waitForSelector('[data-as-replacement]');
      eq(await count("call.url.endsWith('/catalog')"), 1, 'catalogue read once');
      // The exchange summary reads like an invoice; a difference due says when a deposit can be taken.
      await page.evaluate(() => { const q = document.querySelector('[data-as-create] [data-as-qty]'); q.value = '1'; q.dispatchEvent(new Event('change', { bubbles: true })); });
      await page.waitForFunction(() => /650/.test(document.querySelector('[data-as-quote]')?.textContent || ''));
      const inv = await page.$eval('[data-as-quote]', n => ({ head: !!n.querySelector('.as-inv-head'), lines: [...n.querySelectorAll('.as-st-line')].map(l => l.querySelector('span').childNodes[0].textContent.trim()), total: n.querySelector('.as-total')?.textContent, later: !!n.querySelector('.as-inv-later'), box: !!document.querySelector('[data-as-adv-box]:not([hidden])') }));
      ok(inv.head && inv.lines.length >= 2 && /150/.test(inv.total) && !inv.later && inv.box, `exchange invoice: item | amount, replacement − credit = difference; the deposit is attached here, with the request (${inv.lines.join(' / ')})`);
      ok(await page.$eval('[data-as-quote] .as-st-line.is-minus b', b => /^500\s/.test(b.textContent.trim())), 'a deduction is the plain amount («500 ج»): the label says «يُخصم»');
      const orig = await page.$eval('[data-as-quote]', n => ({ totals: [...n.querySelectorAll('.as-total')].map(t => t.textContent), text: n.textContent }));
      ok(orig.totals.length === 1 && /150/.test(orig.totals[0]) && !/2,?9|1,?550/.test(orig.totals.join('')), `the original invoice's remaining is not added to the customer's total (${orig.totals})`);
      ok(/1,?400/.test(orig.text) && /عند التسليم|on delivery/.test(orig.text), 'it is stated as collected on delivery');
      // The small print sits behind one ⓘ (owner, Dec 6, 2026: «الشرح كثير — اختصره في علامة info»).
      const notes = await page.$eval('[data-as-quote]', n => ({ foot: n.querySelectorAll('.as-st-foot').length, tip: n.querySelector('.as-notes-line details.as-tip'), open: n.querySelector('.as-notes-line details.as-tip')?.open, label: n.querySelector('.as-notes-line summary')?.textContent || '' }));
      ok(!notes.foot && notes.tip && notes.open === false && /\(\d\)/.test(notes.label), `the settlement's notes are folded into «ⓘ ملاحظات (n)», closed (${notes.label})`, notes);
      await page.click('[data-as-quote] .as-notes-line summary');
      ok(await page.$eval('[data-as-quote] .as-notes-line details', d => d.open && /1,?400/.test(d.querySelector('.as-tip-pop').textContent) && d.querySelector('.as-tip-pop').getBoundingClientRect().height > 20), 'a click opens them in place');
      await page.keyboard.press('Escape');
      ok(await page.evaluate(() => !document.querySelector('[data-as-quote] .as-notes-line details').open && !!document.querySelector('dialog.as-dialog[open] [data-as-create]')), 'Escape closes the note, not the window');
      ok(await page.evaluate(() => { const f = document.querySelector('[data-as-create] [name=customerFee]').closest('.as-fee-field'); const l = f.querySelector('.as-fee-label'); return !!l?.querySelector('details.as-tip [data-as-fee-help]') && !f.querySelector(':scope > small') && !document.querySelector('[data-as-create] .as-fee-content > p.as-fee-help'); }), 'the fee explanation is one ⓘ beside «رسوم إضافية على العميل»');
      await page.evaluate(() => { Object.assign(invoice, invoice._keep); delete invoice._keep; });
      await page.evaluate(() => document.querySelector('.as-settlement-card').scrollIntoView({ block: 'center' })); await new Promise(r => setTimeout(r, 400));
      if (width === 1440 || dark) await (await page.$('.as-settlement-card')).screenshot({ path: path.join(output, `invoice-${lang}${dark ? '-dark' : ''}-${width}.png`), captureBeyondViewport: false });
      // An exchange asks for the catalogue beside the invoice, not after it.
      await page.evaluate(() => { calls.length = 0; holds.invoice = true; AfterSales.create(invoice._id, 'exchange'); });
      await page.waitForFunction(() => calls.some(call => call.url.endsWith('/catalog')));
      ok(await page.evaluate(() => typeof holds.invoice === 'function'), 'catalogue requested while the invoice is still loading');
      await page.evaluate(() => holds.invoice());
      await page.waitForSelector('[data-as-create] [data-as-qty]');
      await page.evaluate(() => document.querySelector('dialog.as-dialog:not(.as-decide)').close());

      // ── 2. In the case window, «اعتماد الطلب» opens the small decision window ABOVE the case.
      await page.evaluate(() => { calls.length = 0; AfterSales.open('222222222222222222222201'); });
      await page.waitForSelector('[data-as-action=approve]');
      ok(/رفض الطلب|Reject request/.test(await page.$eval('[data-as-action=cancel]', b => b.textContent)), 'before approval the second decision reads «Reject»');
      await page.$eval('[data-as-action=approve]', button => button.click());
      await page.waitForSelector('dialog.as-decide[open]');
      ok(await page.evaluate(() => { const c = document.querySelector('dialog.as-dialog:not(.as-decide)[open]'); return !!c?.querySelector('[data-as-print]') && c.classList.contains('as-behind') && getComputedStyle(c).visibility === 'hidden'; }), 'one window at a time: the case steps out (kept, not closed) under the decision');
      const facts = await page.$eval('dialog.as-decide', node => node.textContent);
      ok(/Blue Basket/.test(facts) && /200/.test(facts), 'decision shows the replacement and the difference');
      ok(/21/.test(facts) && /14/.test(facts), 'outside-policy note states days and allowance');
      await page.$eval('dialog.as-decide form', form => form.requestSubmit());
      await new Promise(resolve => setTimeout(resolve, 150));
      eq(await count("call.method==='POST'"), 0, 'outside the policy a reason is required before anything is sent');
      if (width === 1440) await page.screenshot({ path: path.join(output, `approve-${lang}.png`) });
      await page.$eval('dialog.as-decide textarea', node => { node.value = 'Customer is loyal'; });
      await page.$eval('dialog.as-decide form', form => form.requestSubmit());
      // Approved: the decision window becomes the success screen (check + exchange mark + numbers + next step).
      await page.waitForSelector('dialog.as-decide.is-success[open] .as-success-view', { timeout: 5000 });
      const success = await page.$eval('dialog.as-decide .as-success-view', n => ({ text: n.textContent, kind: !!n.querySelector('.as-success-kind.is-exchange'), primary: n.querySelector('.btn-primary')?.dataset.asSuccessAct, focused: document.activeElement === n.querySelector('.btn-primary') }));
      ok(/تم اعتماد طلب الاستبدال|Exchange request approved/.test(success.text) && success.kind, 'success: title and the exchange mark');
      ok(/AS-2026-000001/.test(success.text) && /20268001/.test(success.text), 'success: the request and replacement-order numbers');
      ok(success.primary === 'orders' && success.focused, 'the primary button goes to the orders list and has focus');
      ok(await page.$eval('dialog.as-decide .as-success-view', n => !n.querySelector('[data-as-success-act=deposit]')), 'no «add a deposit» after approval — the deposit is sent with the request now');
      await new Promise(r => setTimeout(r, 750));
      if (width === 1440) await page.screenshot({ path: path.join(output, `success-approve-${lang}.png`) });
      ok(/العودة إلى ملف الطلب|Back to the case/.test(await page.$eval('[data-as-success-act=back]:not(.as-close)', b => b.textContent)), 'from the case window: «back to the case»');
      await page.$eval('[data-as-success-act=back]:not(.as-close)', b => b.click());
      await page.waitForFunction(() => !document.querySelector('dialog.as-decide[open]'), { timeout: 5000 });
      ok(await page.evaluate(() => { const c = document.querySelector('dialog.as-dialog:not(.as-decide)[open]'); return !!c && !c.classList.contains('as-behind') && getComputedStyle(c).visibility === 'visible'; }), '«back to the case» brings the case window back');
      const approve = await page.evaluate(() => calls.filter(call => call.method === 'POST'));
      eq(approve.length, 1, 'one approval request');
      ok(approve[0].url.endsWith('/222222222222222222222201/approve') && approve[0].body.note === 'Customer is loyal' && approve[0].body.operationKey, 'approval carries the note and an operation key');
      eq(await count("call.method==='GET'&&call.url==='/after-sales/222222222222222222222201'"), 1, 'the saved reply is reused: no second read of the case');
      eq(await count("call.url==='/transactions'"), 0, 'no full transaction list after the step');
      ok(await page.evaluate(() => fetched.includes('111111111111111111111111') && fetched.includes('666666666666666666666666')), 'the case invoices are re-read one by one');
      ok(!(await page.$('[data-as-action=approve]')), 'approved: no second approve button');

      // ── 3. Reject from the approvals page: no case window at all.
      await page.evaluate(() => { document.querySelector('dialog.as-dialog:not(.as-decide)').close(); calls.length = 0; toasts.length = 0; window.decision = AfterSales.decide('222222222222222222222202', 'reject'); });
      await page.waitForSelector('dialog.as-decide[open] .btn-danger');
      ok(!(await page.$('dialog.as-dialog:not(.as-decide)[open]')), 'rejecting does not open the case');
      await page.$eval('dialog.as-decide form', form => form.requestSubmit());
      await new Promise(resolve => setTimeout(resolve, 120));
      eq(await count("call.method==='POST'"), 0, 'a rejection needs its reason');
      await page.$eval('dialog.as-decide textarea', node => { node.value = 'Outside warranty'; });
      await page.$eval('dialog.as-decide form', form => form.requestSubmit());
      eq(await page.evaluate(() => window.decision), true, 'decide() resolves true once saved');
      const reject = await page.evaluate(() => calls.find(call => call.method === 'POST'));
      ok(reject.url.endsWith('/222222222222222222222202/cancel') && reject.body.note === 'Outside warranty', 'rejection posts the reason');
      ok(await page.evaluate(() => returnRequests.find(r => r._id === '222222222222222222222202').workflow.stage === 'cancelled' && approvalsRenders > 0 && toasts.some(t => !t.error)), 'approvals list updated at once and the result is announced');
      ok(await page.evaluate(() => !document.querySelector('dialog.as-dialog:not(.as-decide)[open]')), 'still no case window');
      // A rejected request reads «مرفوض», not «ملغي / مرفوض».
      await page.evaluate(() => AfterSales.open('222222222222222222222202'));
      await page.waitForSelector('[data-as-section=status] .as-badge');
      ok(/^(مرفوض|Rejected)$/.test(await page.$eval('[data-as-section=status] .as-badge', n => n.textContent.trim())), 'rejected stage label');
      await page.evaluate(() => document.querySelector('dialog.as-dialog:not(.as-decide)').close());

      // ── 4. A failed save keeps the window, says why, and the retry repeats the same operation.
      await page.evaluate(() => { calls.length = 0; failNext = true; window.decision = AfterSales.decide('222222222222222222222203', 'approve'); });
      await page.waitForSelector('dialog.as-decide[open]');
      await page.$eval('dialog.as-decide form', form => form.requestSubmit());
      await page.waitForSelector('dialog.as-decide [data-as-decide-error]:not([hidden])');
      ok(await page.evaluate(() => !!document.querySelector('dialog.as-decide[open]')), 'the window stays open after a failure');
      ok(/Approve exchange|اعتماد الاستبدال/.test(await page.$eval('[data-as-decide-go]', b => b.textContent)), 'the button is back as it was');
      await page.$eval('dialog.as-decide form', form => form.requestSubmit());
      eq(await page.evaluate(() => window.decision), true, 'the retry succeeds');
      // From the approvals page an approved exchange offers the orders list.
      await page.waitForSelector('dialog.as-decide.is-success [data-as-success-act=orders]');
      await page.evaluate(() => { window.navigated = null; window.navigateTo = p => { navigated = p; }; window.apprClosed = 0; window.closeApprWindow = () => apprClosed++; });
      await page.$eval('[data-as-success-act=orders]', b => b.click());
      ok(await page.evaluate(() => navigated === 'pickup-orders' && apprClosed === 1 && !document.querySelector('dialog.as-decide[open]')), '«go to the orders list» closes the windows and opens the orders board');
      const attempts = await page.evaluate(() => calls.filter(call => call.method === 'POST').map(call => call.body.operationKey));
      ok(attempts.length === 2 && attempts[0] === attempts[1], 'the retry reuses the operation key (never two approvals)');

      // ── 5. A request already decided is refused locally; staff never get the window.
      await page.evaluate(() => { calls.length = 0; toasts.length = 0; returnRequests.find(r => r._id === '222222222222222222222203').workflow.stage = 'approved'; });
      eq(await page.evaluate(() => AfterSales.decide('222222222222222222222203', 'approve')), false, 'already decided');
      ok(await page.evaluate(() => toasts.some(t => t.error) && !calls.some(c => c.method === 'POST')), 'decided request: a message, no write');
      await page.evaluate(() => { admin = false; });
      eq(await page.evaluate(() => AfterSales.decide('222222222222222222222201', 'reject')), false, 'staff cannot decide');
      ok(!(await page.$('dialog.as-decide[open]')), 'no window for staff');
      // Layout: the decision window fits the screen.
      await page.evaluate(() => { admin = true; returnRequests.find(r => r._id === '222222222222222222222203').workflow.stage = 'requested'; window.decision = AfterSales.decide('222222222222222222222203', 'reject'); });
      await page.waitForSelector('dialog.as-decide[open]');
      const box = await page.$eval('dialog.as-decide', node => { const r = node.getBoundingClientRect(); return { left: r.left, right: r.right, sw: node.scrollWidth, cw: node.clientWidth }; });
      ok(box.left >= 0 && box.right <= width && box.sw <= box.cw + 1, `decision window inside the screen at ${width}`);
      await page.screenshot({ path: path.join(output, `reject-${lang}${dark ? '-dark' : ''}-${width}.png`) });
      await page.keyboard.press('Escape');
      eq(await page.evaluate(() => window.decision), false, 'Escape dismisses: nothing decided');
      ok(!(await page.$('dialog.as-decide[open]')) && await page.evaluate(() => !calls.some(c => c.method === 'POST')), 'dismissed without a write');
      // ── 6. The next step is a button; rare actions sit in «المزيد» (phase 4).
      await page.evaluate(() => { const w = cases['222222222222222222222201'].workflow; Object.assign(w, { stage: 'approved', replacementTxId: '666666666666666666666666', replacementPrepared: false }); window.navigated = null; window.navigateTo = page => { navigated = page; }; AfterSales.open('222222222222222222222201'); });
      await page.waitForSelector('.as-next-step [data-as-next-go=orders]');
      await page.$eval('.as-next-step [data-as-next-go=orders]', b => b.click());
      eq(await page.evaluate(() => navigated), 'pickup-orders', 'unprepared replacement: the next-step button opens the preparation board');
      await page.evaluate(() => { cases['222222222222222222222201'].workflow.replacementPrepared = true; AfterSales.open('222222222222222222222201'); });
      await page.waitForSelector('.as-next-step [data-as-action=ship]');
      await page.$eval('.as-next-step', n => n.scrollIntoView({ block: 'center' }));
      await page.screenshot({ path: path.join(output, `next-${lang}${dark ? '-dark' : ''}-${width}.png`) });
      eq(await page.$$eval('[data-as-action=ship]', list => list.length), 1, 'the shipment step appears once, in the next-step box');
      ok(await page.$eval('.as-next-step [data-as-action=ship]', b => b.classList.contains('btn-primary')), 'the next step is the one primary button');
      ok(await page.$eval('[data-as-more] .as-more-item.is-danger[data-as-action=cancel]', b => !b.checkVisibility() && !b.closest('details').open), 'cancel sits closed inside «المزيد», in red');
      await page.click('[data-as-more] summary');
      ok(await page.waitForFunction(() => document.activeElement?.matches('.as-more-item'), { timeout: 2000 }).then(() => true, () => false), 'opening the menu focuses its first item');
      const menu = await page.$eval('.as-more-menu', node => { const r = node.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top }; });
      ok(menu.left >= 0 && menu.right <= width && menu.top >= 0, `menu inside the screen at ${width}`);
      if (width === 1440) await page.screenshot({ path: path.join(output, `more-${lang}.png`) });
      await page.keyboard.press('Escape');
      ok(await page.evaluate(() => !document.querySelector('[data-as-more]').open && !!document.querySelector('dialog.as-dialog:not(.as-decide)[open]')), 'Escape closes the menu, not the case');
      await page.click('[data-as-more] summary');
      await page.click('dialog.as-dialog:not(.as-decide) .as-head h2');
      ok(await page.evaluate(() => !document.querySelector('[data-as-more]').open), 'a click outside closes the menu');
      await page.$eval('.as-next-step [data-as-action=ship]', b => b.click());
      await page.waitForSelector('[data-as-action-form]');
      ok(true, 'the next-step button runs the step');
      await page.evaluate(() => document.querySelector('dialog.as-dialog:not(.as-decide)').close());
      // Staff see who does a manager's step, never a dead button.
      await page.evaluate(() => { admin = false; cases['222222222222222222222203'].workflow.stage = 'requested'; AfterSales.open('222222222222222222222203'); });
      await page.waitForSelector('.as-next-step .as-next-wait');
      ok(/صاحب صلاحية الاعتماد|approval authority/.test(await page.$eval('.as-next-step', n => n.textContent)) && !(await page.$('[data-as-action=approve]')), 'staff: the approval step names the manager, no approve button');
      await page.evaluate(() => { admin = true; document.querySelector('dialog.as-dialog:not(.as-decide)').close(); });
      // ── 7. Phase 5: the fee warns (never refuses), Bosta prefills delivery and cost, «كل القطع سليمة».
      // a) A fee above the policy's usual fee is stated, and the first press asks; the second submits it.
      await page.evaluate(() => { calls.length = 0; holds.invoice = false; window.formPolicy = { customerFeesEnabled: true, returnFee: 50, exchangeFee: 50 }; AfterSales.create(invoice._id, 'return'); });
      await page.waitForSelector('[data-as-create] [data-as-qty]');
      await page.evaluate(() => { const f = document.querySelector('[data-as-create]'); f.elements.reason.value = 'customer-choice'; f.elements.reason.dispatchEvent(new Event('change', { bubbles: true }));
        const q = f.querySelector('[data-as-qty]'); q.value = '1'; q.dispatchEvent(new Event('change', { bubbles: true })); });
      await page.waitForFunction(() => document.querySelector('[data-as-create] [name=customerFee]').value === '50');
      ok(await page.$eval('[data-as-fee-warn]', n => n.hidden), 'the usual fee raises no warning');
      // Why the fee applies (owner, Dec 6, 2026): shown with the fee, quick choices + «سبب آخر», required.
      const basis = await page.$eval('[data-as-fee-basis]', box => ({ hidden: box.hidden, opts: [...box.querySelector('select[name=feeBasisChoice]').options].map(o => o.textContent.trim()), text: box.querySelector('[name=feeBasisOther]').hidden }));
      ok(!basis.hidden && basis.opts.length === 6 && basis.text, `a fee shows its reason as one list, no text box yet (${basis.opts.join(' | ')})`);
      ok(/اختر السبب|Choose the reason/.test(basis.opts[0]) && /سبب آخر|Other reason/.test(basis.opts[5]), 'the list starts with «اختر السبب» and ends with «سبب آخر»');
      await page.evaluate(() => document.querySelectorAll('form[data-as-create] [data-as-line]').forEach(row => { if (!(Number(row.querySelector('[data-as-qty]')?.value) > 0)) return; const t = row.querySelector('[data-as-issue-type]'); if (t && !t.value && !t.disabled) { t.value = 'changed_mind'; t.dispatchEvent(new Event('change', { bubbles: true })); } const x = row.querySelector('[data-as-issue-text]'); if (x && !x.readOnly && x.value.trim().length < 3) x.value = 'Changed mind'; }));
      await page.evaluate(() => { document.querySelector('.as-fee-details').open = false; document.querySelector('[data-as-create]').requestSubmit(); });
      await new Promise(resolve => setTimeout(resolve, 150));
      const missing = await page.evaluate(() => ({ open: document.querySelector('.as-fee-details').open, err: document.querySelector('[data-as-fee-basis-err]'), focus: document.activeElement?.name }));
      eq(await count("call.url==='/after-sales'&&call.method==='POST'"), 0, 'no reason: nothing is sent');
      ok(await page.evaluate(() => { const e = document.querySelector('[data-as-fee-basis-err]'); return !e.hidden && /اختر سبب|Choose why/.test(e.textContent) && document.querySelector('.as-fee-details').open && (document.activeElement?.name === 'feeBasisChoice' || document.activeElement?.classList.contains('pm-sel-btn')); }), 'no reason: the fees open, it says so in place, focus on the list');
      await page.evaluate(() => { const o = document.querySelector('[name=feeBasisChoice]'); o.value = '__other'; o.dispatchEvent(new Event('change', { bubbles: true })); });
      ok(await page.evaluate(() => !document.querySelector('[name=feeBasisOther]').hidden && document.activeElement?.name === 'feeBasisOther'), '«سبب آخر» opens the text box and focuses it');
      await page.evaluate(() => document.querySelector('[data-as-fee-basis]').scrollIntoView({ block: 'center' })); await new Promise(r => setTimeout(r, 200));
      await (await page.$('.as-settlement-card')).screenshot({ path: path.join(output, `fee-basis-${lang}${dark ? '-dark' : ''}-${width}.png`), captureBeyondViewport: false });
      await page.evaluate(() => document.querySelector('[data-as-create]').requestSubmit());
      await new Promise(resolve => setTimeout(resolve, 150));
      ok(await page.evaluate(() => /اكتب سبب|Write why/.test(document.querySelector('[data-as-fee-basis-err]').textContent)) && (await count("call.url==='/after-sales'&&call.method==='POST'")) === 0, '«سبب آخر» needs its text');
      await page.evaluate(() => { const o = document.querySelector('[name=feeBasisChoice]'); o.value = 'تغيير المقاس بطلب العميل'; o.dispatchEvent(new Event('change', { bubbles: true })); });
      ok(await page.evaluate(() => document.querySelector('[name=feeBasis]').value === 'تغيير المقاس بطلب العميل' && document.querySelector('[data-as-fee-basis-err]').hidden && document.querySelector('[name=feeBasisOther]').hidden), 'a quick choice is the stored reason (in Arabic) and clears the message');
      await page.evaluate(() => { const f = document.querySelector('[data-as-create]'); f.elements.customerFee.value = '0'; f.elements.customerFee.dispatchEvent(new Event('change', { bubbles: true })); });
      await page.waitForFunction(() => document.querySelector('[data-as-fee-basis]').hidden);
      ok(true, 'no fee: no reason asked');
      ok(await page.$eval('[data-as-quote]', n => !!n.querySelector('.as-invoice .as-inv-head') && !!n.querySelector('.as-total')), 'the settlement summary reads like an invoice (item | amount, the figure due)');
      await page.evaluate(() => { const f = document.querySelector('[data-as-create]'); f.elements.customerFee.value = '50'; f.elements.customerFee.dispatchEvent(new Event('change', { bubbles: true })); });
      await page.waitForFunction(() => !document.querySelector('[data-as-fee-basis]').hidden);
      await page.evaluate(() => { const f = document.querySelector('[data-as-create]'); f.elements.customerFee.value = '500'; f.elements.customerFee.dispatchEvent(new Event('change', { bubbles: true })); (f => { const o = f.elements.feeBasisChoice; o.value = '__other'; o.dispatchEvent(new Event('change', { bubbles: true })); f.elements.feeBasisOther.value = 'Opened and used'; f.elements.feeBasisOther.dispatchEvent(new Event('input', { bubbles: true })); })(f); });
      await page.waitForFunction(() => !document.querySelector('[data-as-fee-warn]').hidden);
      ok(/500/.test(await page.$eval('[data-as-fee-warn]', n => n.textContent)) && /50/.test(await page.$eval('[data-as-fee-warn]', n => n.textContent)), 'the warning states the fee and the usual one');
      await page.evaluate(() => document.querySelectorAll('form[data-as-create] [data-as-line]').forEach(row => { if (!(Number(row.querySelector('[data-as-qty]')?.value) > 0)) return; const t = row.querySelector('[data-as-issue-type]'); if (t && !t.value && !t.disabled) { t.value = 'changed_mind'; t.dispatchEvent(new Event('change', { bubbles: true })); } const x = row.querySelector('[data-as-issue-text]'); if (x && !x.readOnly && x.value.trim().length < 3) x.value = 'Broken corner'; }));
      await page.$eval('[data-as-create]', f => f.requestSubmit());
      await new Promise(resolve => setTimeout(resolve, 150));
      eq(await count("call.url==='/after-sales'&&call.method==='POST'"), 0, 'first press: nothing saved, the fee is questioned');
      ok(/الرسوم صحيحة|The fee is right/.test(await page.$eval('[data-as-submit-label]', n => n.textContent)), 'the button now reads «the fee is right»');
      await page.evaluate(() => document.querySelectorAll('form[data-as-create] [data-as-line]').forEach(row => { if (!(Number(row.querySelector('[data-as-qty]')?.value) > 0)) return; const t = row.querySelector('[data-as-issue-type]'); if (t && !t.value && !t.disabled) { t.value = 'changed_mind'; t.dispatchEvent(new Event('change', { bubbles: true })); } const x = row.querySelector('[data-as-issue-text]'); if (x && !x.readOnly && x.value.trim().length < 3) x.value = 'Broken corner'; }));
      await page.$eval('[data-as-create]', f => f.requestSubmit());
      await page.waitForFunction(() => calls.some(call => call.url === '/after-sales' && call.method === 'POST'));
      eq(await page.evaluate(() => calls.find(call => call.url === '/after-sales' && call.method === 'POST').body.customerFee), 500, 'second press saves the fee as typed (a warning, not a limit)');
      eq(await page.evaluate(() => calls.find(call => call.url === '/after-sales' && call.method === 'POST').body.feeBasis), 'Opened and used', 'the typed «سبب آخر» is the stored reason');
      // The employee who submitted it sees the success screen with the request number and kind.
      await page.waitForSelector('dialog.as-dialog:not(.as-decide) .as-success-view');
      const sub = await page.$eval('dialog.as-dialog:not(.as-decide) .as-success-view', n => ({ text: n.textContent, exchange: !!n.querySelector('.as-success-kind.is-exchange') }));
      ok(/تم تسجيل طلب الاستبدال|Exchange request submitted/.test(sub.text) && sub.exchange && /AS-2026-000002/.test(sub.text) && /1001/.test(sub.text), 'submitted: title, exchange mark, request and invoice numbers');
      await new Promise(r => setTimeout(r, 750));
      await page.screenshot({ path: path.join(output, `success-submitted-${lang}${dark ? '-dark' : ''}-${width}.png`) });
      await page.$eval('[data-as-success-act=case]', b => b.click());
      await page.waitForSelector('dialog.as-dialog:not(.as-decide) [data-as-print]');
      ok(true, '«open the case» opens the case window');
      await page.evaluate(() => { window.formPolicy = null; document.querySelector('dialog.as-dialog:not(.as-decide)').close(); });
      // b) The manager's decision window states a fee above the usual one.
      await page.evaluate(() => { const row = cases['222222222222222222222203']; Object.assign(row.workflow, { stage: 'requested', policy: { returnFee: 50, exchangeFee: 50 }, quote: { ...row.workflow.quote, customerFee: 120 } }); returnRequests = Object.values(cases).map(r => structuredClone(r)); window.decision = AfterSales.decide('222222222222222222222203', 'approve'); });
      await page.waitForSelector('dialog.as-decide[open] [data-as-decide-fee-warn]');
      ok(/120/.test(await page.$eval('[data-as-decide-fee-warn]', n => n.textContent)), 'decision window: fee above the usual one is stated');
      await page.keyboard.press('Escape');
      // c) Bosta recorded the delivery → one click confirms it with Bosta's facts as the note.
      await page.evaluate(() => { const w = cases['222222222222222222222201'].workflow; Object.assign(w, { replacementPrepared: true, receivedAt: new Date().toISOString(),
        shipment: { deliveryId: 'D1', trackingNumber: 'TRK-77', carrierStatus: 'DELIVERED', status: 'created', lastEventAt: '2026-12-04T12:30:00Z' } }); calls.length = 0; AfterSales.open('222222222222222222222201'); });
      await page.waitForSelector('[data-as-delivery-quick]');
      eq(await page.$$eval('[data-as-action=delivery],[data-as-delivery-quick]', list => list.length), 2, 'one-click + «another note», nothing repeated below');
      await page.$eval('[data-as-delivery-quick]', b => b.click());
      await page.waitForFunction(() => calls.some(call => call.url.endsWith('/delivery')));
      const delivery = await page.evaluate(() => calls.find(call => call.url.endsWith('/delivery')).body);
      ok(delivery.confirmed === true && /TRK-77/.test(delivery.note) && delivery.operationKey, 'delivery saved with Bosta\'s waybill in the note');
      // d) Settlement: Bosta's real fee fills the cost, and says where it came from.
      await page.evaluate(() => { holds.bosta = true; window.bostaFacts = { available: true, cost: 114, costSource: 'wallet', delivered: true }; });
      await page.waitForSelector('.as-next-step [data-as-action=settle]');
      await page.$eval('.as-next-step [data-as-action=settle]', b => b.click());
      await page.waitForSelector('[name=actualCost]');
      await page.evaluate(() => { const f = document.querySelector('[name=actualCost]').form; f.elements.kind.value = 'carrier'; f.elements.kind.dispatchEvent(new Event('input', { bubbles: true })); });
      ok(/جارٍ قراءة|Reading/.test(await page.$eval('[data-as-cost-source]', n => n.textContent)), 'the cost line says it is reading Bosta');
      await page.evaluate(() => holds.bosta());
      await page.waitForFunction(() => document.querySelector('[name=actualCost]').value === '114');
      ok(/محفظة|wallet/.test(await page.$eval('[data-as-cost-source]', n => n.textContent)), 'the source is named (Bosta wallet)');
      // A cost typed before Bosta answers is never overwritten.
      await page.evaluate(() => { holds.bosta = true; document.querySelector('dialog.as-dialog:not(.as-decide)').close(); AfterSales.open('222222222222222222222201'); });
      await page.waitForSelector('.as-next-step [data-as-action=settle]');
      await page.$eval('.as-next-step [data-as-action=settle]', b => b.click());
      await page.waitForSelector('[name=actualCost]');
      await page.evaluate(() => { const i = document.querySelector('[name=actualCost]'); i.value = '99'; i.dispatchEvent(new Event('input', { bubbles: true })); holds.bosta(); });
      await new Promise(resolve => setTimeout(resolve, 200));
      eq(await page.$eval('[name=actualCost]', n => n.value), '99', 'a typed cost wins over the late Bosta figure');
      await page.evaluate(() => document.querySelector('dialog.as-dialog:not(.as-decide)').close());
      // e) Receipt: one click marks every piece sound, label intact and attached.
      await page.evaluate(() => { const w = cases['222222222222222222222201'].workflow; delete w.receivedAt; Object.assign(w, { selectedUnits: ['aaaaaaaaaaaaaaaaaaaaaaaa'],
        selectedLines: [{ lineIndex: 0, code: 'A', name: 'Woven Basket', qty: 1, unitIds: ['aaaaaaaaaaaaaaaaaaaaaaaa'] }, { lineIndex: 1, code: 'C', name: 'Tray', qty: 2, unitIds: [] }] }); AfterSales.open('222222222222222222222201'); });
      await page.waitForSelector('[data-as-action=receive]');
      await page.$eval('[data-as-action=receive]', b => b.click());
      await page.waitForSelector('[data-as-all-sound]');
      await page.evaluate(() => { document.querySelector('[data-as-condition]').value = 'تالف'; });
      await page.$eval('[data-as-all-sound]', b => b.click());
      const marked = await page.evaluate(() => ({ line: document.querySelector('[data-as-condition]').value, unit: document.querySelector('[data-as-unit-condition]').value,
        label: document.querySelector('[data-as-label-state]').value, attached: document.querySelector('[data-as-attached]').checked, possession: document.querySelector('[name=physicalPossessionConfirmed]').checked }));
      ok(marked.line === 'سليم' && marked.unit === 'سليم' && marked.label === 'intact' && marked.attached, '«all sound» fills every condition and label check');
      ok(!marked.possession, 'physical possession is still ticked by the person, never by the shortcut');
      await page.evaluate(() => document.querySelector('dialog.as-dialog:not(.as-decide)').close());
      // ── 8. One piece sold, two identity codes: not chosen at request; the warehouse scans it at receipt.
      await page.evaluate(() => { const w = cases['222222222222222222222201'].workflow; delete w.receivedAt; Object.assign(w, { selectedUnits: [],
        selectedLines: [{ lineIndex: 0, code: 'A', name: 'Woven Basket', qty: 1, unitIds: [], identifyAtReceipt: true,
          candidateUnits: [{ unitId: 'aaaaaaaaaaaaaaaaaaaaaaaa', manualCode: 'U-000220-2202-0' }, { unitId: 'bbbbbbbbbbbbbbbbbbbbbbbb', manualCode: 'U-000221-2203-1' }] }] }); calls.length = 0; AfterSales.open('222222222222222222222201'); });
      await page.waitForSelector('[data-as-action=receive]');
      await page.$eval('[data-as-action=receive]', b => b.click());
      await page.waitForSelector('[data-as-scan]');
      const scan = async code => { await page.$eval('[data-as-scan]', (n, v) => { n.value = v; n.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); }, code); };
      await page.$eval('[name=physicalPossessionConfirmed]', n => { n.checked = true; });
      await page.$eval('[data-as-receive]', f => f.requestSubmit());
      eq(await count("call.url.endsWith('/receive')"), 0, 'nothing is sent before the piece is scanned');
      await scan('U-999999-0000-0');
      ok(/ليس من قطع|not one of/.test(await page.$eval('[data-as-scan-msg]', n => n.textContent)), 'a code from elsewhere is refused');
      await scan('u-000221-2203-1');
      ok(await page.$('[data-as-label="bbbbbbbbbbbbbbbbbbbbbbbb"][data-as-scanned]'), 'the scanned piece is identified (case and spaces ignored)');
      ok(await page.$eval('[data-as-scan]', n => n.disabled), 'one of one scanned: the field closes');
      await page.$eval('[data-as-all-sound]', b => b.click());
      await page.$eval('[name=physicalPossessionConfirmed]', n => { n.checked = true; });
      await page.$eval('[data-as-receive]', f => f.requestSubmit());
      await page.waitForFunction(() => calls.some(call => call.url.endsWith('/receive')));
      const rec = await page.evaluate(() => calls.find(call => call.url.endsWith('/receive')).body);
      eq(rec.scanned, [{ lineIndex: 0, unitIds: ['bbbbbbbbbbbbbbbbbbbbbbbb'] }], 'the scan is sent with the receipt');
      ok(rec.identities.length === 1 && rec.identities[0].unitId === 'bbbbbbbbbbbbbbbbbbbbbbbb' && rec.identities[0].labelState === 'intact' && rec.identities[0].labelAttached, 'its label check goes with it');
      await page.evaluate(() => document.querySelector('dialog.as-dialog:not(.as-decide)').close());
      // ── 9. From the approvals request window: it steps out under the decision, comes back on «تراجع»,
      //       and closes once the request is decided (nothing left to read there).
      await page.evaluate(() => {
        const win = document.createElement('div'); win.id = 'appr-win'; win.className = 'is-on'; win.innerHTML = '<section class="aw-panel">request</section>'; document.body.appendChild(win);
        window.closeApprWindow = () => win.classList.remove('is-on');
        returnRequests.find(r => r._id === '222222222222222222222202').workflow.stage = 'requested';
        window.decision = AfterSales.decide('222222222222222222222202', 'reject');
      });
      await page.waitForSelector('dialog.as-decide[open] .btn-danger');
      ok(await page.evaluate(() => { const w = document.getElementById('appr-win'); return w.classList.contains('as-behind') && getComputedStyle(w).visibility === 'hidden'; }), 'approvals window steps out while the decision is up');
      await page.$eval('.as-foot [data-as-decide-close]', b => b.click());
      eq(await page.evaluate(() => window.decision), false, '«تراجع» decides nothing');
      ok(await page.evaluate(() => { const w = document.getElementById('appr-win'); return w.classList.contains('is-on') && !w.classList.contains('as-behind') && getComputedStyle(w).visibility === 'visible'; }), '«تراجع» brings the request window back');
      await page.evaluate(() => { window.decision = AfterSales.decide('222222222222222222222202', 'reject'); });
      await page.waitForSelector('dialog.as-decide[open] .btn-danger');
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('dialog.as-decide[open]'));
      ok(await page.evaluate(() => !document.getElementById('appr-win').classList.contains('as-behind')), 'Escape brings it back too');
      await page.evaluate(() => { window.decision = AfterSales.decide('222222222222222222222202', 'reject'); });
      await page.waitForSelector('dialog.as-decide[open] textarea');
      await page.$eval('dialog.as-decide textarea', node => { node.value = 'Outside warranty'; });
      await page.$eval('dialog.as-decide form', form => form.requestSubmit());
      eq(await page.evaluate(() => window.decision), true, 'decided from the approvals window');
      await page.waitForFunction(() => !document.querySelector('dialog.as-decide[open]'));
      ok(await page.evaluate(() => { const w = document.getElementById('appr-win'); return !w.classList.contains('is-on') && !w.classList.contains('as-behind'); }), 'after the decision only the approvals list remains');
      await page.evaluate(() => document.getElementById('appr-win').remove());
      eq(errors, [], 'no page errors');
      console.log(`PASS ${lang}/${width}${dark ? '/dark' : ''}`);
      await page.close();
    }
    console.log(`PASS after-sales decide + light request form: ${checks} checks`);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
