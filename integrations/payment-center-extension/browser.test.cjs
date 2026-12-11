const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('../../backend/node_modules/typescript');
const puppeteer = require('../../backend/node_modules/puppeteer');
const app = process.env.PAYMENT_CENTER_APP_PATH || 'C:/Users/UAS/soulia-payment-center';
const compile = file => ts.transpileModule(fs.readFileSync(path.join(__dirname, 'src', file), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React, jsxFactory: 'h' },
}).outputText;

(async () => {
  const browser = await puppeteer.launch({ headless: true });
  try {
    const page = await browser.newPage(); const errors = []; page.on('pageerror', e => errors.push(String(e)));
    await page.setViewport({ width: 390, height: 844 });
    await page.setContent('<!doctype html><html><body></body></html>');
    await page.addScriptTag({ path: path.join(app, 'node_modules/preact/dist/preact.umd.js') });
    await page.addScriptTag({ path: path.join(app, 'node_modules/preact/hooks/dist/hooks.umd.js') });
    await page.evaluate(() => {
      window.__status = { state: 'pending', canOpenInstapay: false };
      window.fetch = async () => {
        if (window.__status === 'offline') throw new Error('Offline');
        if (window.__status === 'guest') return { ok: false, status: 403 };
        return { ok: true, status: 200, json: async () => window.__status };
      };
      const originalTimer = window.setTimeout.bind(window);
      window.setTimeout = (callback, delay, ...args) => originalTimer(callback, delay > 5000 && delay <= 7000 ? 80 : delay, ...args);
      window.shopify = {
        settings: { value: { instapay_handle: 'instapay', whatsapp_enabled: true } },
        selectedPaymentOptions: { value: [{ type: 'manualPayment', handle: 'instapay' }] },
        orderConfirmation: { value: { order: { id: 'gid://shopify/Order/111' }, number: '111' } },
        localization: { language: { value: { isoCode: 'en' } } },
        cost: { totalAmount: { value: { amount: '1000', currencyCode: 'EGP' } } },
        sessionToken: { get: async () => 'test-only-token' },
      };
    });
    const helper = compile('confirmation-polling.mjs'), jsx = compile('Checkout.jsx');
    await page.addScriptTag({ content: `
      window.confirmationPolling = (() => { const exports = {}; ${helper}; return exports; })();
      window.paymentCenterExtension = (() => {
        const exports = {}; const h = preact.h;
        const require = name => ({ 'preact': preact, 'preact/hooks': preactHooks,
          '@shopify/ui-extensions/preact': {}, './confirmation-polling.mjs': confirmationPolling })[name];
        ${jsx}; return exports;
      })(); paymentCenterExtension.default();
    ` });
    const payButton = () => page.$eval('s-button[variant="primary"]', e => ({ href: e.getAttribute('href'), disabled: e.hasAttribute('disabled') }));
    await page.waitForFunction(() => document.body.textContent.includes('Waiting for this order'));
    assert.equal((await payButton()).href, null);
    const receipt = await page.$eval('s-clickable', e => e.outerHTML);
    await page.evaluate(() => { window.__status = { state: 'confirmed', canOpenInstapay: true }; });
    await page.waitForSelector('s-icon[type="check-circle-filled"][tone="success"]');
    assert.match((await payButton()).href, /^https:\/\/ipn\.eg\//);
    assert.equal(await page.$eval('s-clickable', e => e.outerHTML), receipt);
    await page.evaluate(() => { window.__status = 'offline'; });
    await page.waitForFunction(() => document.body.textContent.includes('Unable to verify'));
    assert.equal((await payButton()).href, null);
    await page.evaluate(() => { window.__status = { state: 'confirmed', canOpenInstapay: true }; });
    await page.waitForSelector('s-icon[type="check-circle-filled"]');
    await page.evaluate(() => { window.__status = { state: 'cancelled', canOpenInstapay: false }; });
    await page.waitForFunction(() => document.body.textContent.includes('This order has been cancelled'));
    assert.equal((await payButton()).href, null);
    assert.equal(await page.$eval('s-clickable', e => e.outerHTML), receipt);
    assert.deepEqual(errors, []);
    console.log('Browser checks passed: locked → confirmed/checkmark/link → offline/relocked → recovered → cancelled; receipt card preserved.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
