/**
 * Failed-delivery accounting in the page (Dec 6, 2026): the close dialog deducts the carrier fee and other costs
 * (packaging…) from what a customer who refused paid, and returns everything — locked — when the courier is at
 * fault; the reship dialog asks who caused it and adds a redelivery fee only for the customer; the compensation
 * card and its claim; the redelivery fee as its own invoice line; the «خسائر فشل التوصيل» report panel.
 *   node test/browser/failed-delivery-accounting.cjs      screenshots → artifacts/failed-delivery-accounting/
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const puppeteer = require('puppeteer');

const publicDir = path.resolve(__dirname, '../../../frontend/public');
const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
const shots = path.resolve(__dirname, '../../../artifacts/failed-delivery-accounting');
let passed = 0;
const ok = (cond, name, extra) => { assert.ok(cond, name + (extra !== undefined ? ' ' + JSON.stringify(extra) : '')); passed++; console.log('  ✓', name); };
const wait = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  fs.mkdirSync(shots, { recursive: true });
  const browser = await puppeteer.launch({ headless: true, pipe: true });
  try {
    for (const [lang, dark, width] of [['ar', false, 1280], ['en', true, 1280], ['ar', true, 390]]) {
      const tag = `${lang}${dark ? '-dark' : ''}-${width}`;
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
      await page.evaluate(({ lang, dark }) => {
        currentLang = lang;
        document.documentElement.lang = lang;
        document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
        document.body.classList.toggle('dark-mode', dark);
        localStorage.setItem('token', 'test-token');
        currentUser = { _id: 'admin-1', name: 'Manager', role: 'admin', perms: [] };
        qs('#app').style.display = '';
        qs('#login-page').style.display = 'none';
        qs('#splash-screen')?.remove();
        const base = { type: 'مبيعات', client: 'Customer', phone: '01012345678', date: '2026-12-05', cancelled: false, deposit: 300,
          depMethod: 'كاش', total: 620, remaining: 320, shipCost: 120, itemsTotal: 500, discount: 0, payStatus: 'معلق',
          items: [{ code: 'C1', name: 'Basket', qty: 1, price: 500, total: 500 }], bostaOrderId: 'B1', bostaTrackingNumber: '777',
          shipIssueState: 'open', shipmentAttempts: [], carrierCompensations: [] };
        transactions = [
          { ...base, _id: 'tx-a', ref: '3292' },
          { ...base, _id: 'tx-b', ref: '3293', failedDelivery: { outcome: 'courier-error', fault: 'courier', goodsBack: true, returnShipCost: 112.86, shipRetained: 0, refundAmount: 300, goodsLossCost: 0 }, cancelled: true },
          { ...base, _id: 'tx-c', ref: '3294', _fullyHydrated: true, redeliveryFee: 100, total: 720, remaining: 420, shipIssueState: 'reshipped',
            shipmentAttempts: [{ fault: 'customer', carrierFee: 150, customerCharge: 100, at: '2026-12-05T10:00:00Z' }] },
        ];
        window.calls = [];
        api = async (url, opts) => {
          if (opts && opts.method === 'POST') { calls.push({ url, body: JSON.parse(opts.body || '{}') }); return { ok: true }; }
          if (/return-fees$/.test(url)) return { fees: 112.86 };
          return [];
        };
        window._fdRefreshAfterAction = async () => {};
      }, { lang, dark });

      // ── Close dialog: customer refused ─────────────────────────────────────────────
      await page.evaluate(() => openFdCloseModal('tx-a'));
      await page.waitForSelector('#fd-refund');
      await wait(150);
      let s = await page.evaluate(() => ({ fee: qs('#fd-ship-cost').value, refund: qs('#fd-refund').value, other: !qs('#fd-other-block').hidden, comp: !qs('#fd-comp-hint').hidden }));
      ok(s.fee === '112.86', 'carrier fee prefilled from Bosta', s);
      ok(s.refund === '187.14' && s.other && !s.comp, 'refused: refund = 300 − 112.86, other costs shown, no claim hint', s);
      await page.evaluate(() => { qs('#fd-other').value = '20'; qs('#fd-other').dispatchEvent(new Event('input')); qs('#fd-other-note').value = 'تغليف'; });
      s = await page.evaluate(() => ({ refund: qs('#fd-refund').value, kept: qs('#fd-retained-hint').textContent }));
      ok(s.refund === '167.14' && /132\.86/.test(s.kept), 'packaging 20 deducted: refund 167.14, kept 132.86 stated', s);
      await page.screenshot({ path: path.join(shots, `close-customer-${tag}.png`) });
      ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'no horizontal overflow');

      // ── Switch to courier error: everything back, locked ─────────────────────────────
      await page.evaluate(() => _fdPickOutcome(qs('.fd-radio[data-v="courier-error"]')));
      s = await page.evaluate(() => ({ refund: qs('#fd-refund').value, ro: qs('#fd-refund').readOnly, other: qs('#fd-other-block').hidden, comp: !qs('#fd-comp-hint').hidden, fault: qs('#fd-fault-line').dataset.fault }));
      ok(s.refund === '300' && s.ro && s.other && s.comp && s.fault === 'courier', 'courier error: refund 300 locked, other costs hidden, claim hint shown', s);
      await page.screenshot({ path: path.join(shots, `close-courier-${tag}.png`) });
      // Back to refused, then submit.
      await page.evaluate(() => _fdPickOutcome(qs('.fd-radio[data-v="refused"]')));
      await page.evaluate(() => { qs('#fd-other').value = '20'; qs('#fd-other').dispatchEvent(new Event('input')); qs('#fd-other-note').value = 'تغليف'; window.FailedDeliveryIdentities = { collectForReturn: async () => [] }; });
      await page.evaluate(() => submitFdClose('tx-a'));
      await wait(100);
      let call = await page.evaluate(() => calls.pop());
      ok(call && /tx-a\/failed-delivery\/close$/.test(call.url) && call.body.outcome === 'refused' && call.body.returnShipCost === 112.86
        && call.body.refundAmount === 167.14 && call.body.otherCharges === 20 && call.body.otherChargesNote === 'تغليف', 'close sends fee, refund, other costs', call);

      // ── Reship dialog ─────────────────────────────────────────────────────────────
      await page.evaluate(() => openFdReshipModal('tx-a'));
      await page.waitForSelector('#fd-rs-fault');
      await wait(150);
      await page.evaluate(() => submitFdReship('tx-a'));
      ok(await page.evaluate(() => calls.length === 0 && !!qs('#fd-rs-fault')), 'no fault chosen: refused before any request');
      ok(await page.evaluate(() => qs('#fd-rs-charge-block').hidden && qs('#fd-rs-result').hidden), 'no charge field, no result until a fault is chosen');
      await page.evaluate(() => _fdPickFault(qs('#fd-rs-fault .fd-radio[data-v="courier"]')));
      s = await page.evaluate(() => ({ charge: qs('#fd-rs-charge-block').hidden, res: qs('#fd-rs-result').className, txt: qs('#fd-rs-result').textContent }));
      ok(s.charge && /is-loss/.test(s.res) && /112\.86/.test(s.txt), 'courier fault: no charge, loss = Bosta fee 112.86', s);
      await page.evaluate(() => _fdPickFault(qs('#fd-rs-fault .fd-radio[data-v="customer"]')));
      await page.evaluate(() => { qs('#fd-rs-charge').value = '150'; qs('#fd-rs-charge').dispatchEvent(new Event('input')); });
      s = await page.evaluate(() => ({ charge: qs('#fd-rs-charge-block').hidden, res: qs('#fd-rs-result').className, txt: qs('#fd-rs-result').textContent }));
      ok(!s.charge && /is-gain/.test(s.res) && /37\.14/.test(s.txt), 'customer fault 150: covers the fee with 37.14 over', s);
      await page.screenshot({ path: path.join(shots, `reship-customer-${tag}.png`) });
      await page.evaluate(() => submitFdReship('tx-a'));
      await wait(100);
      call = await page.evaluate(() => calls.pop());
      ok(call && call.body.fault === 'customer' && call.body.carrierFee === 112.86 && call.body.carrierFeeSource === 'bosta' && call.body.customerCharge === 150,
        'reship sends fault, Bosta fee and the customer charge', call);

      // ── Compensation card + claim ─────────────────────────────────────────────────
      const card = await page.evaluate(() => {
        const host = document.createElement('div'); host.id = 'ccp-host'; host.style.width = '360px'; document.body.appendChild(host);
        host.innerHTML = window.SouliaCompensation.cardHtml(transactions[1]) + '|' + window.SouliaCompensation.cardHtml(transactions[0]);
        return { txt: host.textContent, claimBtn: !!host.querySelector('[data-ccp="claim"]') };
      });
      ok(/112\.86/.test(card.txt) && card.claimBtn, 'courier-fault order: card shows the loss and «claim»', card.txt.slice(0, 120));
      ok(await page.evaluate(() => window.SouliaCompensation.cardHtml(transactions[0]) === ''), 'no card on an order without a failed delivery under the new rules');
      await page.evaluate(() => qs('#ccp-host [data-ccp="claim"]').click());
      await page.waitForSelector('#ccp-amount');
      ok(await page.evaluate(() => qs('#ccp-amount').value === '112.86'), 'claim prefilled with the net loss');
      await page.evaluate(() => qs('#ccp-save').click());
      await wait(150);
      call = await page.evaluate(() => calls.pop());
      ok(call && /tx-b\/carrier-compensation$/.test(call.url) && call.body.amount === 112.86 && call.body.reason === 'courier-error', 'claim posted', call);
      await page.evaluate(() => qs('#ccp-host')?.remove());

      // ── Redelivery fee on the invoice and in shipping charged ────────────────────
      ok(await page.evaluate(() => _saleShipCharged(transactions[2]) === 220), 'redelivery fee counts as shipping charged (120 + 100)');
      await page.evaluate(() => showInvoiceDetail('tx-c'));
      await wait(300);
      const inv = await page.evaluate(() => (qs('#inv-detail-content') || qs('#inv-detail-overlay') || document.body).textContent);
      ok(new RegExp(lang === 'ar' ? 'رسوم إعادة التوصيل' : 'Redelivery fee', 'i').test(inv), 'invoice window: redelivery fee on its own line');
      await page.evaluate(() => { try { closeInvoiceDetail?.(); } catch (_) {} closeModal(); });

      // ── Report panel ──────────────────────────────────────────────────────────────
      const panel = await page.evaluate(() => {
        let host = qs('#rv-failed-deliveries');
        if (!host) { host = document.createElement('div'); host.id = 'rv-failed-deliveries'; document.body.appendChild(host); }
        host.style.display = 'block'; host.style.maxWidth = '100%';
        renderFailedDeliveryPanel({ failedDeliveries: {
          totals: { carrierFees: 412.86, goodsLoss: 0, redeliveryFees: 100, retainedShipping: 132.86, compensation: 150, net: 30 },
          byFault: { courier: { net: 112.86 - 150 }, customer: { net: 50 } }, orders: 3, effectiveAt: '2026-12-06T00:00:00Z',
          rows: [{ txId: 'tx-a', ref: '3292', client: 'Customer', fault: 'customer', outcome: 'refused', attempts: 0, carrierFees: 112.86, goodsLoss: 0, redeliveryFees: 0, retainedShipping: 132.86, compensation: 0, net: -20 }],
        } });
        return { txt: host.textContent, summary: !!host.querySelector('details.rv-cs > summary') };
      });
      ok(panel.summary && /412\.86/.test(panel.txt) && /3292/.test(panel.txt) && /132\.86/.test(panel.txt), 'report panel draws the totals and the order', panel.txt.slice(0, 160));

      ok(errors.length === 0, 'no page errors', errors);
      await page.close();
    }
    console.log(`\n${passed} passed`);
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
