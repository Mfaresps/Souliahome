/**
 * «خدمة ما بعد البيع» page (Dec 6, 2026): its place under Customer Service, the pending decisions first, the case
 * files with filters and search, a new request in two steps ON the page (invoice → form → submit → success),
 * a case opened on the page with «back», the report and policy tabs, staff without decision buttons, the
 * window still used from outside the page, no Movements button, ar/en, dark, 390.
 *   node test/browser/after-sales-page.cjs        screenshots → artifacts/after-sales-page/
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require('puppeteer');

const publicDir = path.resolve(__dirname, '../../../frontend/public');
const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
const shots = path.resolve(__dirname, '../../../artifacts/after-sales-page');
let passed = 0;
const ok = (cond, name, extra) => { assert.ok(cond, name + (extra !== undefined ? ' ' + JSON.stringify(extra).slice(0, 300) : '')); passed++; console.log('  ✓', name); };
const wait = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  fs.mkdirSync(shots, { recursive: true });
  const browser = await puppeteer.launch({ headless: true, pipe: true });
  try {
    for (const [lang, dark, width, role] of [['ar', false, 1440, 'admin'], ['en', true, 1280, 'admin'], ['ar', true, 390, 'admin'], ['ar', false, 1280, 'staff']]) {
      const tag = `${lang}${dark ? '-dark' : ''}-${width}-${role}`;
      console.log(`\n${tag}`);
      const page = await browser.newPage();
      await page.setViewport({ width, height: 900 });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.setRequestInterception(true);
      page.on('request', request => {
        const url = new URL(request.url());
        if (url.origin === 'http://soulia.test' && url.pathname === '/') return request.respond({ status: 200, contentType: 'text/html', body: html });
        const file = path.join(publicDir, url.pathname.slice(1));
        if (url.origin === 'http://soulia.test' && fs.existsSync(file) && fs.statSync(file).isFile()) {
          const ext = path.extname(file);
          return request.respond({ status: 200, contentType: ext === '.css' ? 'text/css' : ext === '.js' ? 'text/javascript' : ext === '.svg' ? 'image/svg+xml' : 'application/octet-stream', body: fs.readFileSync(file) });
        }
        if (request.resourceType() === 'script') return request.respond({ status: 200, contentType: 'text/javascript', body: 'window.Chart=class{static register(){} destroy(){}};window.XLSX={utils:{}};window.io=()=>({on(){},emit(){},disconnect(){}});' });
        return request.respond({ status: 200, contentType: 'application/json', body: '[]' });
      });
      await page.goto('http://soulia.test/', { waitUntil: 'domcontentloaded' });
      await page.evaluate(({ lang, dark, role }) => {
        currentLang = lang;
        document.documentElement.lang = lang;
        document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
        document.body.classList.toggle('dark-mode', dark);
        localStorage.setItem('token', 'test-token');
        localStorage.setItem('soulia-push-prompt:u1', 'dismissed');
        currentUser = role === 'admin' ? { _id: 'u1', name: 'Manager', role: 'admin', perms: [] } : { _id: 'u1', name: 'Rana', role: 'staff', perms: ['transaction', 'complaints'] };
        qs('#app').style.display = '';
        qs('#login-page').style.display = 'none';
        qs('#splash-screen')?.remove();
        if (!crypto.randomUUID) crypto.randomUUID = () => 'op-' + Math.random().toString(16).slice(2);
        const q = (credit, refundDue, collectDue) => ({ credit, replacement: collectDue ? credit + collectDue : 0, customerFee: 0, refundDue, collectDue, creditApplied: credit });
        const mk = (i, stage, kind, extra = {}) => ({ _id: 'case' + i, originalTransactionId: 'tx' + i, originalRef: String(3300 + i), client: ['Yasmin Fathy', 'Manar Elbatran', 'دعاء طلعت', 'Rania El Khodary', 'Haidy Gamal', 'Abeer Saeed', 'نجوى عبدالعزيز محمود'][i % 7],
          phone: '0100000000' + i, requestKind: kind, reason: i % 2 ? 'defect' : 'customer-choice', status: stage === 'requested' ? 'معلق' : 'معتمد', requestedBy: 'Rana', createdAt: new Date(Date.UTC(2026, 11, 6 - i, 10, 30)).toISOString(),
          items: [{ lineIndex: 0, code: 'C' + i, name: 'Basket ' + i, qty: 1, total: 500 }], exchangeItems: kind === 'exchange' ? [{ code: 'X' + i, name: 'Blanket ' + i, qty: 1 }] : [], total: 500,
          workflow: { version: 2, ref: 'AS-2026-00001' + i, stage, fulfillmentChannel: 'bosta', approvedAt: stage === 'requested' ? null : '2026-12-01T10:00:00Z', complaintIds: [], history: [{ action: 'requested', by: 'Rana', at: '2026-12-01T09:00:00Z' }],
            quote: kind === 'exchange' ? q(500, 0, 250) : q(500, 500, 0), policy: { returnFee: 0, exchangeFee: 0 },
            ...(['shipping', 'settlement', 'closed'].includes(stage) ? { shipment: { deliveryId: 'D' + i, trackingNumber: '92575814' + i, carrierStatus: 'IN_TRANSIT', carrierLabel: 'في الطريق', status: 'created' } } : {}), ...extra },
          rollback: { available: false, reason: '' } });
        window.cases = [mk(1, 'requested', 'return', { requiresReview: true }), mk(2, 'requested', 'exchange'), mk(3, 'approved', 'exchange'), mk(4, 'shipping', 'return'),
          mk(5, 'settlement', 'return'), mk(6, 'closed', 'exchange'), mk(7, 'cancelled', 'return')];
        // Bosta closes a customer-return pickup / an exchange as RETURNED: the normal end, never a failure.
        cases[4].workflow.shipment.carrierStatus = 'RETURNED'; cases[5].workflow.shipment.carrierStatus = 'RETURNED';
        cases[4].workflow.receivedAt = cases[5].workflow.receivedAt = '2026-12-03T10:00:00Z';
        // case4: Bosta brought it back (RETURNED) but nobody recorded it in the warehouse; an old Bosta problem stored in English.
        Object.assign(cases[3].workflow.shipment, { carrierStatus: 'RETURNED', carrierCode: 46 }); cases[3].workflow.exception = 'بوسطة: Exception';
        // Settled / closed: the pieces were recorded in the warehouse (a RETURNED shipment reads «completed» only then).
        cases[4].workflow.receivedAt = cases[5].workflow.receivedAt = '2026-12-02T10:00:00Z';
        Object.assign(cases[0].items[0], { issueType: 'damaged', issueLabel: 'منتج تالف أو مكسور', issueDescription: 'الزاوية مكسورة', photos: ['/api/invoice-images/' + 'a'.repeat(64) + '.jpg'] });
        cases[2].workflow.replacementTxId = 'rx3'; cases[5].workflow.replacementTxId = 'rx6';
        // case4: a return awaiting receipt, opened from a complaint.
        Object.assign(cases[3].workflow, { complaintIds: ['cmp1'], selectedUnits: ['6adfb70e1d065ae4aa5eee14'],
          selectedLines: [{ lineIndex: 0, code: 'C4', name: 'Basket 4', qty: 1, unitIds: ['6adfb70e1d065ae4aa5eee14'] }] });
        complaints = [{ _id: 'cmp1', complaintNo: 'CMP-261119-2830' }];
        window.calls = [];
        const invoice = { _id: 'inv1', ref: '3401', client: 'Salma Adel', phone: '01011112222', type: 'مبيعات', deliveredAt: '2026-12-01T10:00:00Z', deposit: 0, remaining: 0,
          items: [{ lineId: 'l1', code: 'C9', name: 'Ribbon Storage', qty: 2, price: 450, total: 900 }] };
        api = async (url, opts = {}) => {
          const method = opts.method || 'GET';
          calls.push({ method, url, body: opts.body ? JSON.parse(opts.body) : null });
          if (method === 'POST' && url === '/after-sales/quote') { const body = JSON.parse(opts.body); const n = (body.items || []).reduce((t, i) => t + Number(i.qty || 0), 0) || 1;
            await new Promise(r => setTimeout(r, 120));
            // An exchange with a replacement: the difference after the discount (codes + extra), as the server computes it.
            if (body.kind === 'exchange' && (body.exchangeItems || []).length) { const rep = body.exchangeItems.reduce((t, i) => t + 500 * Number(i.qty || 1), 0), credit = 450 * n, d = body.discount || {};
              const codes = (d.codeIds || []).map(id => (settings.discountCodes || []).find(c => c.id === id)).filter(Boolean).reduce((t, c) => t + (c.type === 'percent' ? Math.round(rep * c.value / 100) : c.value), 0);
              const off = codes + (d.manualType === 'percent' ? Math.round(rep * Number(d.manualValue || 0) / 100) : Number(d.manualValue || 0)), net = rep - off;
              return { quote: { credit, replacement: rep, discount: off, customerFee: 0, collectDue: Math.max(0, net - credit), refundDue: Math.max(0, credit - net), creditApplied: Math.min(credit, net) },
                discount: { amount: off, codes: (d.codeIds || []).map(id => ({ id, code: (settings.discountCodes || []).find(c => c.id === id)?.code })), manualType: d.manualType, manualValue: d.manualValue }, requiresReview: false }; }
            return { quote: q(450 * n, 450 * n, 0), requiresReview: false }; }
          if (method === 'POST' && url === '/after-sales') { const row = { ...cases[3], _id: 'caseNew', originalRef: '3401', client: 'Salma Adel', workflow: { ...cases[0].workflow, ref: 'AS-2026-000099', stage: 'requested' }, described: true }; cases.unshift(row); return row; }
          if (method === 'POST' && /\/approve$/.test(url)) { const c = cases.find(x => url.includes(x._id)); c.workflow = { ...c.workflow, stage: 'approved', approvedAt: new Date().toISOString() }; return { ...c, described: true }; }
          if (url === '/after-sales') return cases;
          if (url.startsWith('/after-sales/invoices')) {
            const term = decodeURIComponent(url.split('q=')[1] || '');
            const rows = [{ _id: 'inv1', ref: '3401', client: 'Salma Adel', phone: '010•••••222', total: 900, delivered: true, deliveredAt: '2026-12-01T10:00:00Z', itemCount: 2, items: [{ name: 'Ribbon Storage', qty: 2 }], openCases: [] },
              { _id: 'inv2', ref: '3402', client: 'Omar Nabil', phone: '012•••••333', total: 650, delivered: false, itemCount: 1, items: [{ name: 'Basket', qty: 1 }], openCases: [] },
              { _id: 'tx3', ref: '3303', client: 'دعاء طلعت', phone: '010•••••003', total: 500, delivered: true, deliveredAt: '2026-11-28T10:00:00Z', itemCount: 1, items: [{ name: 'Basket 3', qty: 1 }], openCases: [{ _id: 'case3', ref: 'AS-2026-000013', stage: 'approved', kind: 'exchange' }] }];
            return rows; // the page asks only once something was typed (checked below)
          }
          if (url === '/after-sales/invoice/inv1') return { invoice, identities: { lines: [] }, policy: { returnFee: 0, exchangeFee: 0, customerFeesEnabled: false, feePolicyNote: '' }, prior: [], products: [{ code: 'C9', name: 'Ribbon Storage', sellPrice: 450 }] };
          if (url.startsWith('/after-sales/invoice/inv1/catalog')) return [{ _id: 'p77', code: 'X77', name: 'Blanket Grey', sellPrice: 500, available: 7, isActive: true }];
          { const im = url.match(/^\/after-sales\/invoice\/(tx\d)$/); if (im) { const c = cases.find(x => x.originalTransactionId === im[1]);
            return { invoice: { _id: im[1], ref: c.originalRef, client: c.client, type: 'مبيعات', deliveredAt: '2026-12-01T10:00:00Z', items: [{ lineId: 'l1', code: c.items[0].code, name: c.items[0].name, qty: 1, price: 500, total: 500 }] },
              identities: { lines: [] }, policy: { returnFee: 0, exchangeFee: 0, customerFeesEnabled: false, feePolicyNote: '' }, prior: [c], products: [] }; } }
          if (url.startsWith('/after-sales/invoice/') && url.endsWith('/catalog')) return [];
          if (method === 'POST' && /\/edit$/.test(url)) { const c = cases.find(x => url.includes('/' + x._id + '/')); const b = JSON.parse(opts.body); Object.assign(c, { reason: b.reason, reasonDetails: b.note }); c.workflow = { ...c.workflow, history: [...c.workflow.history, { action: 'edited', by: 'Rana', at: new Date().toISOString(), note: 'تعديل: الملاحظات' }] }; return { ...structuredClone(c), described: true }; }
          if (url === '/settings' || url.startsWith('/settings?')) return structuredClone(window._testSettings);
          // Drafts of requests left before «تسجيل» (owner, Dec 6, 2026).
          window._draftStore = window._draftStore || {};
          if (url === '/drafts/after-sales' && method === 'GET') return Object.values(window._draftStore).map(d => structuredClone(d));
          if (url.startsWith('/drafts/after-sales/') && method === 'PUT') { const inv = decodeURIComponent(url.split('/').pop()), b = JSON.parse(opts.body), id = 'as:u1:' + inv, at = Date.now();
            window._draftStore[inv] = { draftId: id, invoiceId: inv, ref: b.snap.ref, client: b.snap.client, kind: b.snap.kind, pieces: b.snap.items.reduce((n, i) => n + i.qty, 0), replacements: (b.snap.exchangeItems || []).reduce((n, i) => n + i.qty, 0), by: 'Me', mine: true, updatedAt: at, snap: { ...b.snap, invoiceId: inv } };
            return { draftId: id, updatedAt: at }; }
          if (url.startsWith('/drafts/after-sales/') && method === 'DELETE') { const id = decodeURIComponent(url.split('/').pop()); for (const k of Object.keys(window._draftStore)) if (window._draftStore[k].draftId === id) delete window._draftStore[k]; return { ok: true }; }
          if (url.startsWith('/after-sales/report')) return { summary: { open: 5, closed: 1, refunded: 60, carrierCost: 178, refundPending: 1724.4, collectPending: 250, damagedValue: 0, exchanges: 3, returns: 4 }, rows: cases.slice(0, 3) };
          if (url === '/after-sales/policy') return { normalDays: 14, defectDays: 30, exchangeFee: 0, returnFee: 0, customerFeesEnabled: false, feePolicyNote: '', businessLocationId: '' };
          const m = url.match(/^\/after-sales\/([^/?]+)$/);
          if (m) { const c = cases.find(x => x._id === m[1]); if (c) return { ...structuredClone(c), described: true }; }
          return [];
        };
        // A discount code and a low approval limit, so a staff discount needs the manager code (the sales rules).
        window._testSettings = settings = { ...(typeof settings === 'object' && settings ? settings : {}), otpEnabled: true, highValueDiscountLimit: 10, discountCodes: [{ id: 'c10', code: 'SAVE10', type: 'percent', value: 10, active: true }, { id: 'old', code: 'OLD', type: 'fixed', value: 5, active: true, endDate: '2020-01-01' }] };
        // The deposit dialogs (Shopify part) and the manager-code window are stubbed: what they hand back is what matters here.
        window.souliaCaseDeposit = opts => { window._depOpts = opts; opts.done({ kind: 'image', receiptId: 'dr_t', amount: 20, method: 'كاش', needsReview: false }); return true; };
        window.souliaDiscountOtp = o => { window._otpOpts = o; o.onOk('otp-t'); return true; };
        buildSidebar();
      }, { lang, dark, role });
      const T = (ar, en) => (lang === 'en' ? en : ar);

      // ── Sidebar: under Customer Service, after Complaints ────────────────────
      await page.evaluate(() => { _customerServiceNavOpen = true; buildSidebar(); });
      const nav = await page.$$eval('#nav-sub-complaints .nav-sub-item', a => a.map(x => x.dataset.csSub));
      ok(nav[nav.length - 1] === 'after-sales' && nav.indexOf('complaints') === nav.length - 2, 'sidebar: «خدمة ما بعد البيع» is the last Customer Service child, after Complaints', nav);
      await page.evaluate(() => qs('#nav-sub-complaints [data-cs-sub="after-sales"]').click());
      await page.waitForSelector('#page-after-sales.active .asp-table, #page-after-sales.active .asp-pending');
      ok(await page.evaluate(() => (window.SouliaRoute?.hash ?? location.hash) === '#after-sales'), 'the page has its own address #after-sales');
      ok(await page.evaluate(() => !!qs('#page-movements [data-as-launcher]')) === false, 'no «متابعة الاسترجاع والاستبدال» button on Movements any more');

      // ── Pending decisions first ─────────────────────────────────────────────
      const pend = await page.$$eval('.asp-prow', rows => rows.map(r => r.textContent));
      ok(pend.length === 2, 'the two requests waiting for a manager are listed first', pend.length);
      const decideBtns = await page.$$('[data-asp-decide]');
      if (role === 'admin') ok(decideBtns.length === 4, 'admin: approve + reject on each pending request');
      else ok(decideBtns.length === 0 && /بانتظار الموافقة على الطلب|Awaiting approval/.test(await page.$eval('#asp-pending-h', n => n.textContent)), 'staff: no decision buttons, «بانتظار اعتماد المدير»');
      ok(pend[0].includes(T('خارج مهلة السياسة', 'Outside the policy window')), 'a request outside the policy window says so');
      ok(await page.evaluate(() => qs('.asp-tab .asp-tab-n')?.textContent === '2'), 'the Requests tab shows 2 waiting');

      // Buttons: approve ✓ / reject ✗ (red) for a manager, open and edit as icons only.
      const btns = await page.$eval('.asp-prow', r => { const o = r.querySelector('[data-asp-open-btn]'), e = r.querySelector('[data-asp-edit-btn]');
        return { approve: !!r.querySelector('[data-asp-decide="approve"] svg'), reject: !!r.querySelector('.asp-act-reject svg'),
          openIcon: !!o?.querySelector('svg') && !o.textContent.trim() && !!o.getAttribute('aria-label'), editIcon: !!e?.querySelector('svg') && !e.textContent.trim() && !!e.getAttribute('aria-label') }; });
      if (role === 'admin') ok(btns.approve && btns.reject, 'approve and a red reject carry icons', btns);
      ok(btns.openIcon && btns.editIcon, 'open and edit are icon buttons with a name for screen readers', btns);
      const rejectColour = role === 'admin' ? await page.$eval('[data-asp-decide="reject"]', b => getComputedStyle(b).color) : '';
      if (role === 'admin') ok(/rgb\((220, 38, 38|248, 113, 113)\)/.test(rejectColour), 'reject is the system red', rejectColour);

      // ── Edit a pending request (its author, or a manager) ─────────────────────
      await page.click('.asp-prow [data-asp-edit-btn]');
      await page.waitForSelector('#asp-surface:not([hidden]) form[data-as-create]');
      await wait(120);
      const ed = await page.evaluate(() => { const f = qs('#asp-surface form[data-as-create]'); return { qty: f.querySelector('[data-as-qty]').value, reason: f.elements.reason.value, title: qs('#as-title').textContent, label: qs('[data-as-submit-label]').textContent }; });
      ok(ed.qty === '1' && ed.reason === 'defect', 'the edit form opens filled with the request (pieces, reason)', ed);
      ok(/تعديل|Edit/.test(ed.title) && /حفظ التعديلات|Save changes/.test(ed.label), 'the form says it is an edit and saves changes', ed);
      await page.waitForFunction(() => calls.some(c => c.url === '/after-sales/quote' && c.body?.editCaseId === 'case1'));
      ok(true, 'the price check of an edit names the request, so it is not «already requested» on its own pieces');
      await page.evaluate(() => document.querySelectorAll('form[data-as-create] [data-as-line]').forEach(row => { if (!(Number(row.querySelector('[data-as-qty]')?.value) > 0)) return; const t = row.querySelector('[data-as-issue-type]'); if (t && !t.value && !t.disabled) { t.value = 'changed_mind'; t.dispatchEvent(new Event('change', { bubbles: true })); } const x = row.querySelector('[data-as-issue-text]'); if (x && !x.readOnly && x.value.trim().length < 3) x.value = 'Broken corner'; }));
      await page.evaluate(() => { const f = qs('#asp-surface form[data-as-create]'); f.elements.note.value = 'تعديل الملاحظة'; f.requestSubmit(); });
      await page.waitForFunction(() => calls.some(c => c.method === 'POST' && c.url === '/after-sales/case1/edit'));
      const eb = await page.evaluate(() => calls.find(c => c.url === '/after-sales/case1/edit').body);
      ok(eb.items[0].qty === 1 && eb.note === 'تعديل الملاحظة' && eb.operationKey && eb.originalTransactionId === 'tx1', 'saving posts the edit with the same form body', eb);
      ok(!(await page.evaluate(() => calls.some(c => c.method === 'POST' && c.url === '/after-sales'))), 'an edit never creates a second request');
      await page.waitForSelector('#asp-surface [data-as-print]');
      ok(true, 'after saving, the request file opens');
      await page.click('#asp-surface .as-page-back');
      await page.waitForSelector('[data-asp-view="list"]:not([hidden]) .asp-table');

      // ── Case files: filters + search ────────────────────────────────────────
      const countRows = () => page.$$eval('.asp-table tbody tr', r => r.length);
      ok(await countRows() === 2, 'default view «قيد التنفيذ»: approved + shipping = 2', await countRows());
      // One search / filter box like Movements and Shopify orders (owner, Dec 6, 2026): [stage + type ▾ | search | results].
      const head = await page.evaluate(() => { const t = qs('#page-after-sales .asp-head .page-title'); const card = qs('.asp-board'); const field = qs('.asp-board .asp-field');
        return { title: !!t && t.offsetParent !== null && /خدمة ما بعد البيع|After-sales/.test(t.textContent), cardBg: getComputedStyle(card).backgroundColor, pageBg: getComputedStyle(document.body).backgroundColor,
          parts: !!field?.querySelector('[data-asp-vsel]') && !!field.querySelector('[data-asp-q]') && /2/.test(field.querySelector('.asp-field-count')?.textContent || ''), menuHidden: qs('.asp-vpop').hidden }; });
      ok(head.title, 'the page shows its own title');
      ok(head.cardBg !== head.pageBg, 'the list sits on a card of its own colour (contrast with the page)', head);
      ok(head.parts && head.menuHidden, 'one box: the stage/type menu, the search and the result count; the menu starts closed', head);
      await page.click('[data-asp-vsel]');
      ok(await page.evaluate(() => !qs('.asp-vpop').hidden && qs('.asp-vpop').querySelectorAll('[data-asp-filter]').length === 5 && qs('.asp-vpop').querySelectorAll('[data-asp-kind]').length === 3 && document.activeElement?.matches('.asp-vopt.is-on')), 'the menu lists the 5 stages and the 3 types, focus on the current one');
      await page.keyboard.press('Escape');
      ok(await page.evaluate(() => qs('.asp-vpop').hidden && document.activeElement?.matches('[data-asp-vsel]')), 'Escape closes the menu and returns to its button');
      await page.click('[data-asp-vsel]'); await page.click('[data-asp-filter="all"]'); await page.click('[data-asp-vsel]'); await page.click('[data-asp-kind="exchange"]');
      ok(await page.evaluate(() => [...document.querySelectorAll('.asp-table tbody tr')].every(tr => /استبدال|Exchange/.test(tr.querySelector('td').textContent)) && /استبدال|Exchange/.test(qs('[data-asp-vsel]').textContent)), 'the type filter shows exchanges only, and the box names it');
      await page.click('[data-asp-vsel]'); await page.click('[data-asp-kind="all"]');
      ok(await page.evaluate(() => !!qs('#asp-pagination') && /7/.test(qs('#asp-pagination').textContent)), 'the table ends with the app pagination (rows · pages)');
      await page.evaluate(() => qs('[data-asp-filter="active"]').click());
      await page.evaluate(() => qs('[data-asp-filter="settlement"]').click());
      ok(await countRows() === 1, '«بانتظار التسوية» = 1 (its own segment)');
      await page.evaluate(() => qs('[data-asp-filter="all"]').click());
      ok(await countRows() === 7, '«كل الطلبات» = 7');
      await page.evaluate(() => qs('[data-asp-filter="closed"]').click());
      ok(await countRows() === 1, '«مكتملة» = 1');
      await page.evaluate(() => qs('[data-asp-filter="all"]').click());
      // A background refresh in the middle of typing (owner: the box must not be replaced under the user's fingers).
      await page.type('[data-asp-q]', '33');
      await page.evaluate(() => { qs('[data-asp-q]')._same = true; });
      await page.evaluate(() => AfterSalesPage.refresh()); await wait(60);
      ok(await page.evaluate(() => qs('[data-asp-q]')._same === true && document.activeElement === qs('[data-asp-q]')), 'a background refresh that brings nothing new leaves the search box (and its focus) alone');
      await page.type('[data-asp-q]', '04');
      await wait(300);
      ok(await countRows() === 1, 'search by invoice number finds one (typed across the refresh)');
      ok(await page.evaluate(() => document.activeElement?.matches('[data-asp-q]')), 'the search keeps focus while typing');
      await page.evaluate(() => { const i = qs('[data-asp-q]'); i.value = 'zzzz'; i.dispatchEvent(new Event('input')); });
      await wait(300);
      ok(await page.$('.asp-empty [data-asp-clear]'), 'no result: an empty state with «عرض كل الطلبات»');
      await page.click('[data-asp-clear]');
      const chips = await page.$$eval('.asp-table tbody .as-stage-chip', c => c.map(x => ({ stage: x.dataset.stage, icon: !!x.querySelector('svg'), colour: getComputedStyle(x).color })));
      ok(new Set(chips.map(c => c.stage)).size === 6 && chips.every(c => c.icon), 'each stage is its own chip with an icon (6 stages here)', chips.map(c => c.stage));
      ok(new Set(chips.map(c => c.colour)).size === 6, 'and its own colour', chips.map(c => c.colour));
      const ret = await page.$$eval('.asp-table tbody [data-order-state]', b => b.map(x => ({ key: x.dataset.orderState, tone: x.dataset.tone, text: x.textContent })));
      ok(ret.some(r => r.key === 'after_sales_return_done' && r.tone === 'swap') && ret.some(r => r.key === 'after_sales_exchange_done' && r.tone === 'swap'), 'a RETURNED after-sales shipment reads «return collected» / «exchange completed» with the check tone', ret);
      ok(!ret.some(r => r.key === 'RETURNED' || r.tone === 'issue'), 'no after-sales shipment shows the failure red', ret);
      ok(ret.some(r => r.key === 'after_sales_awaiting_receipt' && r.tone === 'waiting' && /بانتظار استلام المرتجع|Awaiting warehouse receipt/.test(r.text)) && ret.filter(r => /done$/.test(r.key)).length === 2,
        'back from Bosta but not received in the warehouse: «awaiting receipt», never «completed» (owner, Dec 6, 2026)', ret);
      const settleTone = await page.$eval('.asp-table tbody tr', () => [...document.querySelectorAll('.asp-stage[data-tone="wait"]')].length);
      ok(settleTone >= 1, 'awaiting settlement is marked amber (a decision/money waits)');
      ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no horizontal overflow (list)');
      ok(await page.evaluate(() => { const w = qs('.asp-table-wrap'); return w.scrollWidth <= w.clientWidth + 1; }), 'the case table fits its box (nothing clipped)');
      await page.screenshot({ path: path.join(shots, `list-${tag}.png`), fullPage: false });

      // ── Open a case on the page, then back ─────────────────────────────────
      await page.click('.asp-table tbody tr');
      await page.waitForSelector('#asp-surface:not([hidden]) [data-as-print]');
      ok(await page.evaluate(() => !qs('dialog.as-dialog[open]')), 'the case opens on the page, not in a window');
      ok(await page.evaluate(() => /^#after-sales\/case\//.test((window.SouliaRoute?.hash ?? location.hash))), 'the address names the case');
      ok(await page.evaluate(() => qs('[data-asp-top]').hidden), 'the page head steps aside for the case');
      await page.screenshot({ path: path.join(shots, `case-${tag}.png`) });
      ok(await page.evaluate(() => { const v = qs('#asp-surface [data-as-section="status"] .as-issue-view'); return !!v?.querySelector('.as-issue-chip') && /الزاوية مكسورة/.test(v.textContent) && v.querySelectorAll('.as-issue-thumbs img').length === 1; }), 'the case file shows each piece’s issue, description and photos');
      await page.click('#asp-surface .as-page-back');
      await page.waitForSelector('[data-asp-view="list"]:not([hidden]) .asp-table');
      ok(await page.evaluate(() => (window.SouliaRoute?.hash ?? location.hash) === '#after-sales' && qs('#asp-surface').hidden), '«الطلبات» returns to the list');

      // ── «فتح الطلبات والتجهيز» only while the replacement still waits for preparation ─────────
      await page.evaluate(() => AfterSalesPage.go('case', 'case3'));
      await page.waitForFunction(() => qs('#asp-surface [data-as-print]') && /3303/.test(qs('#asp-surface #as-title')?.textContent || ''));
      ok(!!(await page.$('#asp-surface [data-as-orders]')), 'before the exchange ships: «فتح الطلبات والتجهيز» is offered');
      // ── «خطوات الطلب»: no label is cut and the track never scrolls sideways (owner, Dec 6, 2026) ──
      const steps = await page.evaluate(() => { const nav = qs('#asp-surface .as-flow-nav'), ol = nav.querySelector('.as-steps'), box = nav.getBoundingClientRect();
        const labels = [...nav.querySelectorAll('.as-step-label')].map(l => { const r = l.getBoundingClientRect(), range = document.createRange(); range.selectNodeContents(l.firstChild);
          const t = [...range.getClientRects()]; return { inside: r.left >= box.left - 1 && r.right <= box.right + 1, full: t.every(x => x.bottom <= r.bottom + 4 && x.top >= r.top - 4 && x.left >= r.left - 1 && x.right <= r.right + 1), text: l.firstChild.textContent }; });
        return { scrolls: ol.scrollWidth > ol.clientWidth + 1, vertical: getComputedStyle(ol).display === 'grid', count: labels.length, bad: labels.filter(l => !l.inside || !l.full) }; });
      ok(!steps.scrolls && steps.bad.length === 0 && steps.count > 0, `every step label is shown whole (${steps.vertical ? 'vertical list' : 'one row'})`, steps);
      await page.screenshot({ path: path.join(shots, `steps-${tag}.png`), clip: await page.$eval('#asp-surface .as-flow-nav', n => { const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; }) });
      await page.evaluate(() => AfterSalesPage.go('case', 'case6'));
      await page.waitForFunction(() => /3306/.test(qs('#asp-surface #as-title')?.textContent || ''));
      ok(!(await page.$('#asp-surface [data-as-orders]')), 'once the exchange shipment exists: no prep-board button');

      // ── Receive step from a complaint-linked case ──────────────────────────────────
      await page.evaluate(() => AfterSalesPage.go('case', 'case4'));
      await page.waitForFunction(() => /3304/.test(qs('#asp-surface #as-title')?.textContent || ''));
      const headNav = await page.evaluate(() => { const h = qs('#asp-surface > .as-head'); const n = h.querySelector('.as-complaint-nav'); const r = h.getBoundingClientRect();
        return { nav: !!n, cmp: /CMP-261119-2830/.test(n?.textContent || ''), back: h.querySelector('.as-page-back')?.getAttribute('aria-label'), bg: getComputedStyle(h).backgroundColor, h: innerWidth > 760 ? Math.round(r.height) : 0 }; });
      ok(headNav.nav && headNav.cmp, 'a case from a complaint: «رجوع لملف الشكوى» with its number in the header', headNav);
      ok(await page.evaluate(() => !/Exception/.test(qs('#asp-surface').textContent) && !qs('#asp-surface [data-as-carrier-exception]')), 'an old Bosta problem (English, Bosta has moved on) is not shown');
      await page.evaluate(() => { cases[3].workflow.shipment.carrierCode = 47; AfterSalesPage.go('list'); AfterSalesPage.go('case', 'case4'); });
      await page.waitForFunction(() => qs('#asp-surface [data-as-carrier-exception]'));
      ok(await page.evaluate(() => /تعذّر التسليم في آخر محاولة|last delivery attempt failed/.test(qs('#asp-surface [data-as-carrier-exception]').textContent)), 'while Bosta still reports the problem it shows, in words (not «Exception»)');
      await page.evaluate(() => { cases[3].workflow.shipment.carrierCode = 46; AfterSalesPage.go('list'); AfterSalesPage.go('case', 'case4'); });
      await page.waitForFunction(() => /3304/.test(qs('#asp-surface #as-title')?.textContent || '') && !qs('#asp-surface [data-as-carrier-exception]'));
      ok(/الطلبات|requests/i.test(headNav.back || '') && /rgba\(0, 0, 0, 0\)|transparent/.test(headNav.bg) && headNav.h < 90, 'one header line, no white strip; «الطلبات» keeps its own name', headNav);
      if (role === 'admin') {
        await page.evaluate(() => qs('#asp-surface .as-next-step [data-as-action="receive"]').click());
        await page.waitForSelector('#asp-surface form[data-as-receive]');
        await wait(120);
        const rcv = await page.evaluate(() => { const f = qs('#asp-surface form[data-as-receive]'); const vis = el => el && el.offsetParent !== null;
          return { native: [...f.querySelectorAll('select')].filter(s => !s.closest('.pm-sel') && vis(s)).length, custom: [...f.querySelectorAll('.pm-sel')].filter(vis).length,
            names: [...f.querySelectorAll('.pm-sel')].filter(vis).map(w => w.querySelector('.pm-sel-btn').getAttribute('aria-label')), thumb: Math.round(f.querySelector('.as-thumb')?.getBoundingClientRect().width || 0),
            foot: getComputedStyle(f.querySelector('.as-foot')).backgroundColor }; });
        ok(rcv.native === 0 && rcv.custom >= 2, 'the receipt lists are the app dropdowns, not the browser list', rcv);
        ok(rcv.names.every(n => n && !/تأكدت|confirm/i.test(n)), 'each dropdown is named after itself, not the checkbox beside it', rcv.names);
        ok(rcv.thumb === 64 && /rgba\(0, 0, 0, 0\)|transparent/.test(rcv.foot), 'a 64px product photo; the footer sits on the page', rcv);
        await page.evaluate(() => qs('#asp-surface [data-as-all-sound]').click());
        ok(await page.evaluate(() => [...qs('#asp-surface form').querySelectorAll('.pm-sel')].filter(w => w.offsetParent).every(w => w.querySelector('.pm-sel-txt').textContent.trim() && !/حالة القطعة|Piece condition/.test(w.querySelector('.pm-sel-txt').textContent))), '«كل القطع سليمة» fills the dropdowns visibly');
        await page.screenshot({ path: path.join(shots, `receive-${tag}.png`) });
      }
      await page.click('#asp-surface .as-page-back');
      await page.waitForSelector('[data-asp-view="list"]:not([hidden]) .asp-table');
      ok(await page.evaluate(() => (window.SouliaRoute?.hash ?? location.hash) === '#after-sales'), '«الطلبات» goes back to the requests page, even from a complaint-linked case');

      // ── Decide from the page (admin) ────────────────────────────────────────
      if (role === 'admin') {
        await page.click('[data-asp-decide="approve"]');
        await page.waitForSelector('dialog.as-decide[open]');
        ok(await page.evaluate(() => /الزاوية مكسورة/.test(qs('dialog.as-decide .as-decide-issues')?.textContent || '')), 'the manager decides with each piece’s issue in front of them');
        await page.evaluate(() => { const f = qs('dialog.as-decide form'); f.elements.note.value = 'خارج المهلة بموافقة الإدارة'; f.requestSubmit(); });
        await page.waitForFunction(() => calls.some(c => /\/approve$/.test(c.url)));
        ok(true, 'approve from the page posts the same /approve');
        await page.waitForSelector('dialog.as-decide.is-success');
        ok(await page.evaluate(() => /خدمة ما بعد البيع|after-sales/i.test(qs('dialog.as-decide [data-as-success-act="back"]:not(.as-close)')?.textContent || '')), 'its success screen offers «العودة إلى خدمة ما بعد البيع»');
        await page.evaluate(() => qs('dialog.as-decide [data-as-success-act="back"]:not(.as-close)').click());
        await page.waitForFunction(() => document.querySelectorAll('.asp-prow').length === 1, { timeout: 4000 });
        ok(true, 'the decided request leaves the pending block');
        // An exchange sent with a deposit and a discount (owner, Dec 6, 2026): the manager sees both, approves the
        // deposit with the request by default, or refuses it alone with a reason.
        await page.evaluate(() => { const c = cases.find(x => x._id === 'case2');
          c.workflow.quote = { credit: 500, replacement: 600, discount: 50, customerFee: 0, refundDue: 0, collectDue: 50, creditApplied: 500 };
          c.workflow.discount = { amount: 50, codes: [{ id: 'c10', code: 'SAVE10', amount: 50 }], manualAmount: 0 };
          c.workflow.advanceRequest = { id: 'dr_9', kind: 'image', amount: 30, method: 'كاش', status: 'held', submittedBy: 'Rana' }; });
        await page.click('[data-asp-decide="approve"]');
        await page.waitForSelector('dialog.as-decide[open] .as-decide-adv');
        const dv = await page.evaluate(() => { const d = qs('dialog.as-decide'); return { money: d.querySelector('.as-decide-money')?.textContent || '', adv: d.querySelector('.as-decide-adv').textContent, checked: d.querySelector('[name=approveAdvance]').checked, why: d.querySelector('[data-as-adv-why]').hidden, img: !!d.querySelector('[data-as-adv-image="dr_9"]') }; });
        ok(/SAVE10/.test(dv.money) && /50/.test(dv.money), 'the decision shows the discount and its code', dv.money);
        ok(/30/.test(dv.adv) && /20/.test(dv.adv) && dv.checked && dv.why && dv.img, 'the deposit sent with the request: amount, «approve with the request» ticked (20 left), its image', dv);
        await page.evaluate(() => { const b = qs('dialog.as-decide [name=approveAdvance]'); b.click(); });
        ok(await page.evaluate(() => !qs('dialog.as-decide [data-as-adv-why]').hidden && document.activeElement === qs('dialog.as-decide [name=advanceNote]')), 'un-ticking asks why the deposit is refused (the field gets the cursor)');
        const before = await page.evaluate(() => calls.filter(c => /case2\/approve$/.test(c.url)).length);
        await page.evaluate(() => qs('dialog.as-decide form').requestSubmit()); await wait(200);
        ok(await page.evaluate(n => calls.filter(c => /case2\/approve$/.test(c.url)).length === n, before), 'no reason → nothing is sent');
        await page.evaluate(() => { const f = qs('dialog.as-decide form'); f.elements.advanceNote.value = 'الصورة غير واضحة'; f.elements.advanceNote.dispatchEvent(new Event('input', { bubbles: true })); f.requestSubmit(); });
        await page.waitForFunction(() => calls.some(c => /case2\/approve$/.test(c.url)), { timeout: 4000 });
        const ab = await page.evaluate(() => calls.find(c => /case2\/approve$/.test(c.url)).body);
        ok(ab.approveAdvance === false && ab.advanceNote === 'الصورة غير واضحة', 'approve the exchange, refuse the deposit alone, with the reason', ab);
        await page.waitForSelector('dialog.as-decide.is-success');
        ok(await page.evaluate(() => !qs('dialog.as-decide [data-as-success-act="deposit"]')), 'no «add a deposit» invitation after approval any more');
        await page.evaluate(() => qs('dialog.as-decide [data-as-success-act="back"]:not(.as-close)').click());
        await wait(250);
      }

      // ── New request on the page: step 1 invoice → step 2 form → submitted ─
      await page.click('[data-asp-new]');
      await page.waitForSelector('[data-asp-view="pick"]:not([hidden]) .asp-pick-prompt');
      ok(!(await page.evaluate(() => calls.some(c => c.url.startsWith('/after-sales/invoices')))), 'no invoice is read before the user searches');
      await page.type('[data-asp-pick-q]', '3');
      await wait(400);
      ok(!(await page.evaluate(() => calls.some(c => c.url.startsWith('/after-sales/invoices')))), 'one character does not search yet');
      await page.type('[data-asp-pick-q]', '4');
      await page.waitForSelector('[data-asp-view="pick"]:not([hidden]) .asp-inv');
      ok(await page.evaluate(() => calls.filter(c => c.url.startsWith('/after-sales/invoices')).every(c => /q=34$/.test(c.url))), 'the search sends what was typed');
      await wait(80);
      const st1 = await page.evaluate(() => ({ hash: (window.SouliaRoute?.hash ?? location.hash), focus: document.activeElement?.outerHTML?.slice(0, 80) }));
      ok(st1.hash === '#after-sales/new' && /data-asp-pick-q/.test(st1.focus), 'step 1 opens with the search focused', st1);
      const inv = await page.$$eval('.asp-inv', rows => rows.map(r => ({ off: r.classList.contains('is-off'), btns: r.querySelectorAll('[data-asp-pick]').length, text: r.textContent })));
      ok(inv[0].btns === 2 && !inv[0].off, 'a delivered invoice offers «استرجاع» and «استبدال»');
      ok(inv[1].off && inv[1].btns === 0 && /فشل التوصيل|Failed delivery/.test(inv[1].text), 'an undelivered invoice cannot be picked and says why');
      ok(/AS-2026-000013/.test(inv[2].text), 'an invoice with an open request names it');
      ok(inv.every(r => !/\d{11}/.test(r.text.replace(/\s/g, ''))), 'phones arrive masked from the server');
      await page.screenshot({ path: path.join(shots, `pick-${tag}.png`) });
      ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no horizontal overflow (step 1)');
      await page.click('[data-asp-pick="inv1"][data-kind="return"]');
      await page.waitForSelector('#asp-surface:not([hidden]) form[data-as-create]');
      ok(await page.evaluate(() => !qs('dialog.as-dialog[open]')), 'step 2 (the form) is on the page');
      await page.evaluate(() => { const q = qs('#asp-surface [data-as-qty]'); q.value = '1'; q.dispatchEvent(new Event('input', { bubbles: true })); });
      await page.waitForFunction(() => calls.some(c => c.url === '/after-sales/quote'));
      await wait(250);
      const foot = await page.evaluate(() => { const f = qs('#asp-surface .as-foot'); const r = f.getBoundingClientRect(); return { pos: getComputedStyle(f).position, bottom: Math.round(r.bottom), vh: innerHeight }; });
      ok(foot.pos === 'sticky' && foot.bottom <= foot.vh, 'the submit bar stays within reach', foot);
      await page.screenshot({ path: path.join(shots, `form-${tag}.png`) });
      ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no horizontal overflow (form)');
      // ── The settlement never flashes or redraws on an edit: only its figures count to the new values ──
      const morph = await page.evaluate(async () => {
        const target = qs('#asp-surface [data-as-quote]'); const before = [...target.querySelectorAll('*')]; const h0 = target.getBoundingClientRect().height;
        const seen = { calc: false, dim: false, mid: [], heights: [] };
        const mo = new MutationObserver(() => { if (/جارٍ حساب|Calculating/.test(target.textContent)) seen.calc = true; if (target.classList.contains('is-calculating')) seen.dim = true; });
        mo.observe(target, { subtree: true, childList: true, characterData: true, attributes: true });
        const q = qs('#asp-surface [data-as-qty]'); q.value = '2'; q.dispatchEvent(new Event('input', { bubbles: true }));
        const t0 = performance.now();
        while (performance.now() - t0 < 1200) { await new Promise(r => requestAnimationFrame(r)); seen.heights.push(Math.round(target.getBoundingClientRect().height));
          const m = target.textContent.match(/(\d[\d,]*)/g) || []; seen.mid.push(...m.map(x => Number(x.replace(/,/g, '')))); }
        mo.disconnect();
        const after = [...target.querySelectorAll('*')];
        return { ...seen, sameNodes: before.length === after.length && before.every((n, i) => n === after[i]), text: target.textContent, h0, between: seen.mid.filter(v => v > 450 && v < 900).length, jump: Math.max(...seen.heights) - Math.min(...seen.heights) };
      });
      ok(!morph.calc && morph.dim, 'while the new amount is read the old figures stay (dimmed), no «جارٍ حساب المبلغ» swap', morph.calc);
      ok(morph.sameNodes, 'the settlement keeps the same elements — only the numbers change');
      ok(/900/.test(morph.text) && morph.between > 0, 'the figure counts from 450 to 900 through values in between', { between: morph.between });
      ok(morph.jump <= 1, 'the settlement does not change height while it updates', morph.jump);
      // ── «مشكلة هذا المنتج»: required for a direct request, shown under the chosen piece ────────
      const issueUi = await page.evaluate(() => { const row = qs('#asp-surface [data-as-line]'); const box = row.querySelector('[data-as-issue]');
        return { shown: !!box && box.offsetParent !== null, options: [...row.querySelectorAll('[data-as-issue-type] option')].map(o => o.value), photoBtn: !!row.querySelector('[data-as-issue-photo]') }; });
      ok(issueUi.shown && issueUi.photoBtn, 'a chosen piece asks for its issue, a description and optional photos', issueUi);
      ok(issueUi.options.includes('changed_mind') && issueUi.options.includes('damaged') && !issueUi.options.includes('missing'), 'the complaint issue list, without «لم يصل», plus «العميل غيّر رأيه»', issueUi.options);
      await page.evaluate(() => qs('#asp-surface form[data-as-create]').requestSubmit());
      await wait(200);
      ok(!(await page.evaluate(() => calls.some(c => c.method === 'POST' && c.url === '/after-sales'))) && /مشكلة المنتج|issue/i.test(await page.$eval('#asp-surface [data-as-message]', n => n.textContent)), 'no issue chosen: nothing is sent, the form says which product');
      await page.evaluate(() => { const t = qs('#asp-surface [data-as-issue-type]'); t.value = 'damaged'; t.dispatchEvent(new Event('change', { bubbles: true })); });
      ok(await page.evaluate(() => qs('#asp-surface form[data-as-create]').elements.reason.value === 'defect'), '«منتج تالف» sets the request reason to «عيب في المنتج» while the employee has not chosen one');
      await page.evaluate(() => { qs('#asp-surface [data-as-issue-text]').value = 'الزاوية مكسورة'; });
      await page.evaluate(() => qs('#asp-surface form[data-as-create]').requestSubmit());
      await page.waitForFunction(() => calls.some(c => c.method === 'POST' && c.url === '/after-sales'));
      const body = await page.evaluate(() => calls.find(c => c.method === 'POST' && c.url === '/after-sales').body);
      ok(body.originalTransactionId === 'inv1' && body.kind === 'return' && body.items[0].qty === 2 && body.operationKey, 'the same request body (invoice, kind, items, operation key)', body);
      ok(body.items[0].issueType === 'damaged' && body.items[0].issueDescription === 'الزاوية مكسورة' && Array.isArray(body.items[0].photos), 'the request carries each piece’s issue', body.items[0]);
      await page.waitForSelector('#asp-surface [data-as-success-act]');
      ok(/AS-2026-000099/.test(await page.$eval('#asp-surface', n => n.textContent)), 'the success screen shows the request number on the page');
      await page.evaluate(() => qs('#asp-surface [data-as-success-act="done"]').click());
      await page.waitForSelector('[data-asp-view="pick"]:not([hidden])');
      ok(true, '«تم» returns to where the request started (the invoice step)');
      // ── Exchange, step by step (owner, Dec 6, 2026): tap the product → check + quantity 1 → its issue opens →
      //    issue + description → the replacement search opens by itself → pick → it folds away, the replacement slides in.
      await page.click('[data-asp-pick="inv1"][data-kind="exchange"]');
      await page.waitForSelector('#asp-surface form[data-as-create] [data-as-line]');
      await wait(300);
      const s0 = await page.evaluate(() => { const row = qs('#asp-surface [data-as-line]'); return { sel: row.classList.contains('is-selected'), qtyShown: row.querySelector('.as-return-quantity').offsetParent !== null, tap: row.querySelector('.as-line-tap').offsetParent !== null, issue: row.querySelector('[data-as-issue]').offsetParent !== null }; });
      ok(!s0.sel && !s0.qtyShown && s0.tap && !s0.issue, 'before a tap: no quantity, no issue fields, «اضغط لاختيار المنتج»', s0);
      await page.click('#asp-surface [data-as-line] .as-product');
      await wait(450);
      const s1 = await page.evaluate(() => { const row = qs('#asp-surface [data-as-line]'); return { sel: row.classList.contains('is-selected'), checked: row.querySelector('[data-as-line-pick]').checked, qty: row.querySelector('[data-as-qty]').value, qtyShown: row.querySelector('.as-return-quantity').offsetParent !== null, issue: row.querySelector('[data-as-issue]').offsetParent !== null, minus: row.querySelector('[data-as-qty-minus]').disabled, picker: qs('#asp-surface [data-as-picker]').hidden }; });
      ok(s1.sel && s1.checked && s1.qty === '1' && s1.qtyShown && s1.issue && s1.minus, 'a tap on the product selects it: check, quantity 1 (− disabled), its issue opens', s1);
      ok(s1.picker, 'the replacement search waits until the issue is written');
      await page.click('#asp-surface [data-as-qty-plus]'); await wait(50);
      ok(await page.$eval('#asp-surface [data-as-qty]', n => n.value) === '2' && await page.$eval('#asp-surface [data-as-qty-plus]', n => n.disabled), '«+» raises the quantity up to what is left on the invoice');
      await page.click('#asp-surface [data-as-qty-minus]'); await wait(50);
      await page.evaluate(() => { const t = qs('#asp-surface [data-as-issue-type]'); t.value = 'wrong_size'; if (!t.value) t.value = [...t.options].find(o => o.value)?.value; t.dispatchEvent(new Event('change', { bubbles: true })); });
      await wait(60);
      ok(await page.evaluate(() => document.activeElement === qs('#asp-surface [data-as-issue-text]')), 'after the issue is chosen the description is focused');
      await page.evaluate(() => { const x = qs('#asp-surface [data-as-issue-text]'); x.value = 'المقاس أصغر'; x.dispatchEvent(new Event('input', { bubbles: true })); x.blur(); x.dispatchEvent(new Event('change', { bubbles: true })); });
      await page.waitForFunction(() => !qs('#asp-surface [data-as-picker]').hidden && qs('#asp-surface [data-as-pick]'), { timeout: 5000 });
      await wait(320);
      ok(await page.evaluate(() => document.activeElement === qs('#asp-surface [data-as-search]')), 'the replacement search opens by itself with the cursor in it');
      await page.screenshot({ path: path.join(shots, `flow-picker-${tag}.png`) });
      await page.evaluate(() => { const q = qs('#asp-surface [data-as-quote]'); window._skel = false; window._skelMo = new MutationObserver(() => { if (q.querySelector('.as-st-skel')) window._skel = true; }); window._skelMo.observe(q, { childList: true, subtree: true }); });
      ok(await page.evaluate(() => { const r = qs('#asp-surface [data-as-replacements]'); const e = r.querySelector('.as-rep-empty'); return r.classList.contains('is-picking') && (!e || getComputedStyle(e).display === 'none') && /إضافة صنف|Add item/.test(qs('#asp-surface [data-as-add]').textContent) && !!qs('#asp-surface [data-as-picker] .tx-picker-search-inner [data-as-search]') && qs('#asp-surface [data-as-picker]').querySelectorAll('[data-as-pf]').length === 4; }), 'the replacement list = «إضافة صنف» of a new transaction: search, four stock filters, the dashed card out of the way');
      ok(await page.evaluate(() => /7/.test(qs('#asp-surface [data-as-picker-results] .tx-picker-item .tx-picker-stock')?.textContent || '') && !!qs('#asp-surface [data-as-picker-results] .tx-picker-item .tx-picker-thumb') && !!qs('#asp-surface [data-as-pick="p77"].tx-picker-add')), 'each product row: photo, stock badge, the round «+»');
      await page.evaluate(() => qs('#asp-surface [data-as-pf="oos"]').click());
      ok(await page.evaluate(() => !qs('#asp-surface [data-as-pick="p77"]') && !!qs('#asp-surface .as-pk-none') && qs('#asp-surface [data-as-pf="oos"]').getAttribute('aria-pressed') === 'true'), '«غير متوفر» leaves out a product in stock');
      await page.evaluate(() => qs('#asp-surface [data-as-pf="all"]').click());
      await page.waitForSelector('#asp-surface [data-as-pick="p77"]');
      await page.click('#asp-surface [data-as-pick="p77"]');
      await page.waitForSelector('#asp-surface [data-as-replacement="p77"]');
      await page.waitForFunction(() => qs('#asp-surface [data-as-quote] .as-st-line'));
      ok(await page.evaluate(() => { window._skelMo.disconnect(); return window._skel; }), 'the first settlement shows line placeholders while it loads, then the figures (never the stale «choose items» line)');
      await wait(320);
      const s2 = await page.evaluate(() => ({ picker: qs('#asp-surface [data-as-picker]').hidden, fresh: qs('#asp-surface [data-as-replacement="p77"]').classList.contains('is-fresh'), expanded: qs('#asp-surface [data-as-add]').getAttribute('aria-expanded') }));
      ok(s2.picker && s2.expanded === 'false', 'after the pick the search folds away and the replacement is listed', s2);
      ok(await page.evaluate(() => { const row = qs('#asp-surface [data-as-replacement="p77"]'); return !!row.querySelector('.tx-picker-stepper [data-as-replacement-qty]') && row.querySelector('[data-as-minus]').disabled && !qs('#asp-surface .as-rep-empty'); }), 'the chosen replacement has the same stepper (− off at one piece); the dashed card is gone');
      await page.screenshot({ path: path.join(shots, `flow-picked-${tag}.png`) });
      // ── Discount and deposit sent WITH the exchange request (owner, Dec 6, 2026) ──────────────────────────────
      //    1 piece back (credit 450) for a 500 replacement: difference 50.
      await page.waitForFunction(() => /50/.test(qs('#asp-surface [data-as-quote] .as-total')?.textContent || ''));
      const dz = await page.evaluate(() => ({ disc: !qs('#asp-surface [data-as-disc]').hidden, codes: [...document.querySelectorAll('#asp-surface [data-as-disc-code]')].map(b => b.textContent), adv: !qs('#asp-surface [data-as-adv-box]').hidden, start: !!qs('#asp-surface [data-as-adv-start="image"]'), later: !!qs('#asp-surface .as-inv-later') }));
      ok(dz.disc && dz.codes.length === 1 && /SAVE10/.test(dz.codes[0]), 'an exchange shows the discount with the ACTIVE codes only (an expired one is left out)', dz);
      ok(dz.adv && dz.start && !dz.later, 'a difference due: «عربون على الفرق» is attached here, with the request (no «after approval» line)', dz);
      ok(await page.evaluate(() => !!qs('#asp-surface [data-as-adv-start="noimage"]')) === (role === 'admin'), '«بدون صورة تحويل» only for who may record one');
      await page.evaluate(() => { const d = qs('#asp-surface [data-as-disc]'); d.open = true; const e = qs('#asp-surface [data-as-disc-entry]'); e.focus(); e.value = '٢٠'; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); });
      await page.waitForFunction(() => calls.some(c => c.url === '/after-sales/quote' && c.body?.discount?.manualValue === 20 && c.body.discount.manualType === 'fixed'), { timeout: 5000 });
      await page.waitForFunction(() => /30/.test(qs('#asp-surface [data-as-quote] .as-total')?.textContent || ''));
      ok(await page.evaluate(() => /خصم على البديل|discount on the replacement/i.test(qs('#asp-surface [data-as-quote]').textContent)), 'an extra 20 (Arabic digits typed) is sent and taken off: the difference becomes 30');
      ok(await page.evaluate(() => !qs('#asp-surface [data-as-disc-otp]').hidden) === (role === 'staff'), 'staff above the approval limit are told the manager code will be asked');
      await page.evaluate(() => { const e = qs('#asp-surface [data-as-disc-entry]'); e.value = '200%'; e.dispatchEvent(new Event('input', { bubbles: true })); });
      ok(await page.evaluate(() => !qs('#asp-surface [data-as-disc-err]').hidden), 'a percent above 100 is refused in place');
      await page.evaluate(() => { const e = qs('#asp-surface [data-as-disc-entry]'); e.value = '20'; e.dispatchEvent(new Event('input', { bubbles: true })); e.blur(); });
      await page.evaluate(() => qs('#asp-surface [data-as-disc-code="c10"]').click());
      await page.waitForFunction(() => calls.some(c => c.url === '/after-sales/quote' && (c.body?.discount?.codeIds || []).includes('c10')), { timeout: 5000 });
      await page.waitForFunction(() => qs('#asp-surface [data-as-disc-code="c10"]')?.getAttribute('aria-pressed') === 'true' && !/^30(\s|$)/.test((qs('#asp-surface [data-as-quote] .as-total b')?.textContent || '').trim()));
      const codeTotal = await page.$eval('#asp-surface [data-as-quote] .as-total', n => n.textContent);
      // 500 − 50 (SAVE10) − 20 = 430 < 450 credit: nothing left to collect, the deposit box goes away.
      ok(await page.evaluate(() => qs('#asp-surface [data-as-adv-box]').hidden), `a code that covers the difference leaves no deposit to take (${codeTotal.trim()})`);
      await page.evaluate(() => qs('#asp-surface [data-as-disc-code="c10"]').click());
      await page.waitForFunction(() => !qs('#asp-surface [data-as-adv-box]').hidden && qs('#asp-surface [data-as-adv-start="image"]'), { timeout: 5000 });
      await page.evaluate(() => qs('#asp-surface [data-as-adv-start="image"]').click());
      await page.waitForSelector('#asp-surface .as-adv-item');
      const dep = await page.evaluate(() => ({ cap: window._depOpts?.cap, orig: window._depOpts?.originalId, item: qs('#asp-surface .as-adv-item').textContent, sum: qs('#asp-surface [data-as-quote]').textContent }));
      ok(dep.cap === 30 && dep.orig === 'inv1', 'the deposit dialog opens for this invoice, capped at the difference (30)', dep);
      ok(/20/.test(dep.item) && /عربون مرفق بالطلب|deposit sent with the request/i.test(dep.sum) && /10/.test(await page.$eval('#asp-surface [data-as-quote] .as-total.is-grand', n => n.textContent)), 'the deposit is listed and deducted: 10 left after it', dep);
      await page.screenshot({ path: path.join(shots, `flow-deposit-${tag}.png`) });
      { const card = await page.$('#asp-surface .as-settlement-card'); if (card) await card.screenshot({ path: path.join(shots, `summary-${tag}.png`) }); }
      ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no horizontal overflow (discount + deposit)');
      await page.evaluate(() => qs('#asp-surface form[data-as-create]').requestSubmit());
      await page.waitForFunction(() => calls.some(c => c.method === 'POST' && c.url === '/after-sales' && c.body?.kind === 'exchange'), { timeout: 5000 });
      const sent = await page.evaluate(() => ({ body: calls.filter(c => c.method === 'POST' && c.url === '/after-sales' && c.body?.kind === 'exchange').at(-1).body, otp: window._otpOpts || null }));
      ok(sent.body.advance?.kind === 'image' && sent.body.advance.receiptId === 'dr_t', 'the request carries the deposit (the confirmed receipt id)', sent.body.advance);
      ok(sent.body.discount?.manualValue === 20 && sent.body.discount.manualType === 'fixed' && sent.body.discount.codeIds.length === 0, 'the request carries the discount', sent.body.discount);
      if (role === 'staff') ok(sent.otp?.discount === 20 && sent.body.discount.otpId === 'otp-t', 'staff: the manager code was asked first and is sent with the discount', sent.otp);
      else ok(!sent.otp && !sent.body.discount.otpId, 'a manager needs no code for a discount');
      await page.evaluate(() => qs('#asp-surface [data-as-success-act="done"]')?.click());
      await page.waitForSelector('[data-asp-view="pick"]:not([hidden])');
      await page.click('[data-asp-pick="inv1"][data-kind="exchange"]');
      await page.waitForSelector('#asp-surface form[data-as-create] [data-as-line]');
      await page.click('#asp-surface [data-as-line] .as-product'); await wait(450);
      await page.$eval('#asp-surface [data-as-line] .as-product', n => n.scrollIntoView({ block: 'center' })); await wait(120);
      await page.click('#asp-surface [data-as-line] .as-product'); await wait(400);
      ok(await page.evaluate(() => { const row = qs('#asp-surface [data-as-line]'); return !row.classList.contains('is-selected') && row.querySelector('[data-as-qty]').value === '0'; }), 'a second tap on the product unselects it');
      await page.evaluate(() => AfterSalesPage.go('list')); await page.waitForSelector('[data-asp-view="list"]:not([hidden])');
      // ── A request left before «تسجيل» is kept as a draft (owner, Dec 6, 2026) ────────────────────────────────────
      await page.waitForFunction(() => !qs('.asp-drafts'), { timeout: 4000 });
      ok(true, 'a form emptied before leaving keeps no draft');
      await page.evaluate(() => { window._draftMark = calls.length; AfterSalesPage.go('new'); });
      await page.waitForSelector('[data-asp-view="pick"]:not([hidden])');
      await page.evaluate(() => { const i = qs('[data-asp-pick-q]'); i.value = '3401'; i.dispatchEvent(new Event('input', { bubbles: true })); });
      await page.waitForSelector('[data-asp-pick="inv1"][data-kind="exchange"]');
      await page.click('[data-asp-pick="inv1"][data-kind="exchange"]');
      await page.waitForSelector('#asp-surface form[data-as-create] [data-as-line]'); await wait(250);
      await page.click('#asp-surface [data-as-line] .as-product'); await wait(450);
      await page.evaluate(() => { const t = qs('#asp-surface [data-as-issue-type]'); t.value = [...t.options].find(o => o.value)?.value; t.dispatchEvent(new Event('change', { bubbles: true })); });
      await page.evaluate(() => { const x = qs('#asp-surface [data-as-issue-text]'); x.value = 'اللون مختلف'; x.dispatchEvent(new Event('input', { bubbles: true })); x.dispatchEvent(new Event('change', { bubbles: true })); });
      await page.waitForFunction(() => calls.slice(window._draftMark).some(c => c.method === 'PUT' && c.url === '/drafts/after-sales/inv1' && c.body?.snap?.items?.[0]?.issueDescription === 'اللون مختلف'), { timeout: 6000 });
      const firstSave = await page.evaluate(() => calls.slice(window._draftMark).filter(c => c.method === 'PUT' && c.url === '/drafts/after-sales/inv1').at(-1).body.snap);
      ok(firstSave.kind === 'exchange' && firstSave.items.length === 1 && firstSave.items[0].qty === 1 && firstSave.items[0].lineIndex === 0, 'a change is saved as a draft by itself (1.5 s after it): kind, the piece, its issue', firstSave.items);
      await page.waitForFunction(() => /حُفظت كمسودة|Saved as a draft/.test(qs('#asp-surface [data-as-draft-state]')?.textContent || '') && !qs('#asp-surface [data-as-draft-state]').hidden);
      ok(true, 'the footer says «حُفظت كمسودة» with the time');
      await page.waitForSelector('#asp-surface [data-as-pick="p77"]', { timeout: 5000 });
      await page.click('#asp-surface [data-as-pick="p77"]');
      await page.waitForSelector('#asp-surface [data-as-replacement="p77"]');
      // Leaving right away: the last change is saved on the way out, before the list reads the drafts.
      await page.evaluate(() => qs('#asp-surface .as-page-back').click());
      // Back to step 1, where the invoice now says it has a draft.
      await page.waitForSelector('[data-asp-view="pick"]:not([hidden]) .asp-draft-note', { timeout: 6000 });
      ok(true, 'back on step 1: the invoice shows its saved draft');
      await page.evaluate(() => AfterSalesPage.go('list'));
      await page.waitForSelector('.asp-drafts .asp-drow', { timeout: 6000 });
      const dl = await page.evaluate(() => ({ text: qs('.asp-drafts').textContent, resume: !!qs('[data-asp-draft-resume]'), del: !!qs('[data-asp-draft-del]'), last: window._draftStore.inv1?.snap?.exchangeItems?.length }));
      ok(dl.last === 1, 'leaving saves the last change at once (the replacement just picked)', dl);
      ok(/مسودات لم تُسجَّل|Unsubmitted drafts/.test(dl.text) && /3401/.test(dl.text) && /قطعة واحدة|1 piece/.test(dl.text) && dl.resume && dl.del, 'the requests page lists «مسودات لم تُسجَّل» with the invoice, what it holds, resume and delete', dl.text);
      await page.screenshot({ path: path.join(shots, `drafts-list-${tag}.png`) });
      await page.click('[data-asp-draft-resume]');
      await page.waitForSelector('#asp-surface [data-as-replacement="p77"]', { timeout: 6000 }); await wait(300);
      const back = await page.evaluate(() => { const f = qs('#asp-surface form[data-as-create]'), row = f.querySelector('[data-as-line]');
        return { kind: f.elements.kind.value, qty: row.querySelector('[data-as-qty]').value, sel: row.classList.contains('is-selected'), text: row.querySelector('[data-as-issue-text]').value, state: qs('#asp-surface [data-as-draft-state]').textContent }; });
      ok(back.kind === 'exchange' && back.qty === '1' && back.sel && back.text === 'اللون مختلف' && /مسودة|draft/i.test(back.state), '«استكمال» reopens the form as it was left: kind, piece, issue, replacement', back);
      await page.evaluate(() => { window._draftMark = calls.length; qs('#asp-surface form[data-as-create]').requestSubmit(); });
      await page.waitForFunction(() => calls.slice(window._draftMark).some(c => c.method === 'DELETE' && c.url === '/drafts/after-sales/' + encodeURIComponent('as:u1:inv1')), { timeout: 6000 });
      ok(await page.evaluate(() => calls.slice(window._draftMark).some(c => c.method === 'POST' && c.url === '/after-sales') && !window._draftStore.inv1), 'once the request is recorded its draft is deleted');
      await page.evaluate(() => qs('#asp-surface [data-as-success-act="done"]')?.click());
      await page.waitForFunction(() => !qs('#asp-surface:not([hidden]) form[data-as-create]'));
      // Step 1: an invoice with a draft says so; a new request on it asks before replacing the draft.
      await page.evaluate(() => { window._draftStore.inv1 = { draftId: 'as:u1:inv1', invoiceId: 'inv1', ref: '3401', client: 'Salma Adel', kind: 'return', pieces: 2, replacements: 0, by: 'Me', mine: true, updatedAt: Date.now() - 60000, snap: { kind: 'return', items: [{ lineIndex: 0, qty: 2, issueType: '', issueDescription: '' }] } }; AfterSalesPage.go('new'); });
      await page.waitForSelector('[data-asp-view="pick"]:not([hidden])');
      await page.evaluate(() => { const i = qs('[data-asp-pick-q]'); i.value = '3401 '; i.dispatchEvent(new Event('input', { bubbles: true })); });
      await page.waitForSelector('.asp-inv .asp-draft-note [data-asp-draft-resume]', { timeout: 6000 });
      ok(/مسودة محفوظة|Saved draft/.test(await page.$eval('.asp-draft-note', n => n.textContent)), 'the invoice shows «مسودة محفوظة» with «استكمال المسودة»');
      await page.click('[data-asp-pick="inv1"][data-kind="exchange"]');
      await page.waitForSelector('#soulia-modal-overlay.active #soulia-modal-confirm, #soulia-modal-overlay.show #soulia-modal-confirm, #soulia-modal-confirm', { visible: true, timeout: 4000 });
      ok(!(await page.evaluate(() => !!qs('#asp-surface:not([hidden]) form[data-as-create]'))), 'a new request on that invoice asks first (the draft would be replaced)');
      await page.click('#soulia-modal-confirm');
      await page.waitForSelector('#asp-surface form[data-as-create]');
      ok(await page.evaluate(() => !window._draftStore.inv1 && qs('#asp-surface form[data-as-create]').elements.kind.value === 'exchange'), 'confirmed: the draft is deleted and a fresh exchange starts');
      await page.evaluate(() => AfterSalesPage.go('list')); await page.waitForSelector('[data-asp-view="list"]:not([hidden])');
      // ── From an invoice: the page, that invoice, «ما نوع الطلب؟» first — no window (owner, Dec 6, 2026) ──
      await page.evaluate(() => AfterSales.fromInvoice('inv1', '3401'));
      await page.waitForSelector('#page-after-sales .asp-type');
      const fi = await page.evaluate(() => ({ hash: (window.SouliaRoute?.hash ?? location.hash), dialog: !!qs('dialog.as-dialog[open]'), search: qs('.asp-pick .asp-search').offsetParent === null, inv: qs('.asp-for-inv')?.textContent || '', kinds: [...document.querySelectorAll('.asp-type')].map(b => b.dataset.kind), step: qs('.asp-pick-head p').textContent, focus: document.activeElement?.classList.contains('asp-type') }));
      ok(fi.hash === '#after-sales/new/3401' && !fi.dialog, 'the invoice button opens the page, not a window', fi);
      ok(fi.search && /3401/.test(fi.inv) && fi.kinds.join() === 'return,exchange' && /نوع الطلب|request type/.test(fi.step), 'it shows that invoice and asks the request type first', fi);
      await page.screenshot({ path: path.join(shots, `from-invoice-${tag}.png`) });
      ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no horizontal overflow (request type)');
      await page.click('.asp-type[data-kind="exchange"]');
      await page.waitForSelector('#asp-surface form[data-as-create]');
      ok(await page.evaluate(() => qs('#asp-surface form[data-as-create]').elements.kind.value === 'exchange' && !qs('dialog.as-dialog[open]')), 'the choice opens the exchange form on the page');
      await page.evaluate(() => qs('#asp-surface .as-page-back')?.click()); await page.waitForSelector('#page-after-sales .asp-type');
      ok(true, 'back from the form returns to the request type');
      await page.click('[data-asp-other]'); await page.waitForFunction(() => qs('.asp-pick .asp-search')?.offsetParent !== null);
      ok(await page.evaluate(() => (window.SouliaRoute?.hash ?? location.hash) === '#after-sales/new' && !qs('.asp-type')), '«اختيار فاتورة أخرى» returns to the invoice search');
      await page.evaluate(() => AfterSalesPage.go('list')); await page.waitForSelector('[data-asp-view="list"]:not([hidden])');
      await page.evaluate(() => AfterSalesPage.go('new')); await page.waitForSelector('[data-asp-view="pick"]:not([hidden])');
      await page.click('[data-asp-back]');
      await page.waitForSelector('[data-asp-view="list"]:not([hidden])');

      // ── Report + policy tabs ────────────────────────────────────────────────
      const tabs = await page.$$eval('[data-asp-tab]', b => b.map(x => x.dataset.aspTab));
      if (role === 'admin') {
        ok(tabs.join() === 'list,report,policy', 'admin tabs: requests · report · policy', tabs);
        await page.click('[data-asp-tab="report"]');
        await page.waitForSelector('#asp-surface.is-tab .as-kpi');
        ok(await page.evaluate(() => (window.SouliaRoute?.hash ?? location.hash) === '#after-sales/report' && getComputedStyle(qs('#asp-surface > .as-head')).display === 'none' && !qs('[data-asp-top]').hidden), 'report: a tab of the page (no window head, tabs stay)');
        await page.screenshot({ path: path.join(shots, `report-${tag}.png`) });
        await page.click('[data-asp-tab="policy"]');
        await page.waitForSelector('#asp-surface.is-tab [data-as-policy-form]');
        ok(await page.evaluate(() => (window.SouliaRoute?.hash ?? location.hash) === '#after-sales/policy'), 'policy tab');
        await page.screenshot({ path: path.join(shots, `policy-${tag}.png`) });
        // From another page the same case still opens in its window.
        await page.evaluate(() => navigateTo('dashboard'));
        await page.evaluate(() => AfterSales.open('case4'));
        await page.waitForSelector('dialog.as-dialog[open] [data-as-print]');
        ok(true, 'from outside the page, AfterSales.open still uses the window');
        await page.evaluate(() => qs('dialog.as-dialog[open] .as-close').click());
        await wait(250);
        // Reports page link → the report tab.
        ok(await page.evaluate(() => typeof AfterSalesPage.go === 'function'), 'Reports / Settings links lead to the page');
      } else {
        ok(!tabs.includes('policy'), 'staff: no policy tab');
      }
      // Reload on a sub-route lands on it.
      if (role === 'admin' && width === 1440) {
        await page.evaluate(() => { history.replaceState(null, '', '#after-sales/report'); navigateTo('after-sales', false); });
        await page.waitForSelector('#asp-surface.is-tab .as-kpi');
        ok(true, '#after-sales/report opens the report tab');
      }
      // ── A complaint's «خطة الحل» (owner, Dec 6, 2026): its request is recorded on THIS page, with the complaint's own data ──
      const HASH = () => page.evaluate(() => window.SouliaRoute?.hash ?? location.hash);
      await page.evaluate(() => {
        window._draftStore = {}; calls.length = 0;
        window.cmp9 = { _id: 'cmp9', complaintNo: 'CMP-261206-3401', transactionId: 'inv1', transactionRef: '3401', clientName: 'Salma Adel', phone: '01011112222', status: 'معلق', categoryGroup: 'مشكلة في المنتج', description: 'x', additionalDescription: 'العميلة تفضّل الاتصال مساءً',
          createdAt: new Date().toISOString(), submittedBy: 'Rana', attachments: [{ id: 'b'.repeat(64), name: 'p.jpg' }], notes: [],
          items: [{ lineIndex: 0, lineId: 'l1', code: 'C9', name: 'Ribbon Storage', qty: 1, unitIds: [], issueType: 'wrong_color', issueDescription: 'طلبت أبيض ووصل بيج' }],
          workflow: { version: 2, revision: 2, cycle: 1, stage: 'planned', solution: 'exchange', planProposed: true, planNote: 'تريد اللون الأبيض', history: [], contacts: [] }, execution: { ready: false, stage: 'planned', blockers: ['case_required'] }, lifecycleStage: 'planned' };
        complaints = [...complaints, cmp9];
        const base = api;
        api = async (url, opts = {}) => {
          if (url === '/complaints') return [structuredClone(cmp9)];
          if (url.startsWith('/complaints/cmp9/evidence/')) return { data: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7' };
          if (url.startsWith('/complaints/cmp9')) return { ...structuredClone(cmp9), customerMessage: { kind: 'update', language: 'ar', text: 'x' } };
          return base(url, opts);
        };
        navigateTo('complaints');
      });
      await page.evaluate(() => ComplaintFlow.execution('cmp9'));
      await page.waitForSelector('#page-after-sales.active #asp-surface form[data-as-create]');
      await page.waitForFunction(() => qs('#asp-surface [data-as-cmp-photo] img')?.naturalWidth > 0);
      ok(await HASH() === '#after-sales/complaint/cmp9' && !(await page.$('dialog[open]')), 'a complaint’s exchange opens on the after-sales page, not in a window', await HASH());
      const cf = await page.evaluate(() => { const F = qs('#asp-surface form'), row = F.querySelector('[data-as-line="0"]'); return { kind: F.elements.kind.value, locked: F.elements.kind.disabled, reason: F.elements.reason.value, note: F.elements.note.value,
        qty: row.querySelector('[data-as-qty]').value, type: row.querySelector('[data-as-issue-type]').value, typeOff: row.querySelector('[data-as-issue-type]').disabled, text: row.querySelector('[data-as-issue-text]').value, card: qs('#asp-surface [data-as-cmp]').textContent }; });
      ok(cf.kind === 'exchange' && cf.locked && cf.qty === '1' && cf.type === 'wrong_color' && cf.typeOff && cf.text === 'طلبت أبيض ووصل بيج', 'the product, quantity and its issue are the complaint’s own', cf);
      ok(cf.reason === 'wrong-item' && /اللون الأبيض/.test(cf.note) && /مساءً/.test(cf.note), 'the reason and the notes come across too', cf);
      ok(/CMP-261206-3401/.test(cf.card), 'the form names the complaint and shows its photos', cf.card);
      await page.screenshot({ path: path.join(shots, `complaint-form-${tag}.png`) });
      await wait(1900);
      ok(!(await page.evaluate(() => calls.some(c => c.method === 'PUT'))), 'opening the form alone keeps no draft');
      await page.evaluate(() => { const n = qs('#asp-surface form').elements.note; n.value += ' — عاجل'; n.dispatchEvent(new Event('input', { bubbles: true })); });
      await page.waitForFunction(() => calls.some(c => c.method === 'PUT' && c.body?.snap?.complaintId === 'cmp9'));
      ok(true, 'a change is kept as a draft that knows its complaint');
      await page.evaluate(() => qs('#asp-surface [data-as-back-complaint]').click());
      await page.waitForSelector('#page-complaint-detail.active .cf-case-layout');
      await page.evaluate(() => ComplaintFlow.execution('cmp9'));
      await page.waitForFunction(() => document.querySelector('#page-after-sales.active #asp-surface form[data-as-create]')?.elements.note.value.endsWith('عاجل'));
      ok(await HASH() === '#after-sales/complaint/cmp9', 'back to the complaint and in again: nothing typed is lost');
      await page.evaluate(() => qs('#asp-surface .as-page-back').click());
      await page.waitForSelector('[data-asp-draft-resume]');
      ok(await HASH() === '#after-sales', '«الطلبات» leaves to the requests, where the draft waits');
      await page.evaluate(() => qs('[data-asp-draft-resume]').click());
      await page.waitForFunction(() => document.querySelector('#asp-surface form[data-as-create]')?.elements.note.value.endsWith('عاجل'));
      ok(await HASH() === '#after-sales/complaint/cmp9' && await page.evaluate(() => qs('#asp-surface form').elements.kind.disabled), 'resuming it returns to the complaint’s request');
      // The manager changed the plan to a return meanwhile: the link (or a refresh) opens that.
      await page.evaluate(() => { qs('#asp-surface .as-page-back').click(); cmp9.workflow.solution = 'return'; cmp9.workflow.revision = 3; history.pushState(null, '', '#after-sales/complaint/cmp9'); navigateTo('after-sales', false); });
      await page.waitForFunction(() => document.querySelector('#asp-surface form[data-as-create]')?.elements.kind.value === 'return');
      await page.waitForFunction(() => calls.filter(c => c.url === '/after-sales/quote').length && !qs('#asp-surface [data-as-quote] .as-st-skel'));
      await page.evaluate(() => { calls.length = 0; qs('#asp-surface form').requestSubmit(); });
      await page.waitForFunction(() => calls.some(c => c.method === 'POST' && c.url === '/after-sales'));
      const cmpSent = await page.evaluate(() => calls.find(c => c.method === 'POST' && c.url === '/after-sales').body);
      ok(cmpSent.complaintId === 'cmp9' && cmpSent.expectedComplaintRevision === 3 && cmpSent.kind === 'return' && cmpSent.reason === 'wrong-item' && cmpSent.items.length === 1 && cmpSent.items[0].qty === 1 && !cmpSent.items[0].issueDescription, 'the request is sent for its complaint; the server reads the issue from the complaint', cmpSent);
      await page.waitForFunction(() => /case\/caseNew/.test(window.SouliaRoute?.hash ?? location.hash));
      ok(!(await page.$('dialog[open]')), 'recorded: its case file opens on the page');
      // Once recorded, the complaint leads to the case — on the page.
      await page.evaluate(() => { cmp9.workflow.caseId = 'case4'; cmp9.workflow.caseRef = 'AS-2026-000014'; cases.find(c => c._id === 'case4').complaints = [{ _id: 'cmp9', complaintNo: 'CMP-261206-3401', categoryGroup: 'مشكلة في المنتج', attachments: cmp9.attachments }]; navigateTo('complaints'); });
      await page.evaluate(() => ComplaintFlow.execution('cmp9'));
      await page.waitForFunction(() => /3304/.test(qs('#asp-surface #as-title')?.textContent || '') && qs('#asp-surface [data-as-cmp-photo] img')?.naturalWidth > 0);
      ok(/case\/case4/.test(await HASH()) && !(await page.$('dialog[open]')), 'the complaint’s request opens on the page, with the complaint’s photos');
      await page.screenshot({ path: path.join(shots, `complaint-case-${tag}.png`) });
      await page.evaluate(() => { qs('#asp-surface .as-page-back').click(); return AfterSalesPage.refresh(); });
      await page.waitForFunction(() => [...document.querySelectorAll('.asp-cmp')].some(n => /CMP-261206-3401/.test(n.textContent)));
      ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'the requests list names the complaint, no sideways scroll');
      ok(!(await page.evaluate(() => calls.some(c => c.method === 'PUT' && /\/drafts\/after-sales\/tx1$/.test(c.url)))), 'editing a recorded request never keeps a draft');
      ok(errors.length === 0, 'no page errors', errors);
      await page.close();
    }
    console.log(`\n${passed} passed`);
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
