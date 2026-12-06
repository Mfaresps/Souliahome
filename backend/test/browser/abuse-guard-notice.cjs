// «نظام حماية النظام» notices (unusual activity / suspension) read as a title + one line, not the raw stored text,
// in the mention popup, the notification centre item and the live toast. Over the SHIPPED index.html (API mocked).
//   node test/browser/abuse-guard-notice.cjs        screenshots → artifacts/abuse-guard-notice-*.png
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const puppeteer = require('puppeteer');
const root = path.resolve(__dirname, '../../..');
const PUB = path.join(root, 'frontend/public');
const now = Date.now();
// Exactly what abuse-guard.service.ts stores (notify / suspend).
const mentions = [
  { id: 'a1', fromUserId: 'system', fromName: 'نظام حماية النظام', txId: 'alert:u7', txRef: '', commentId: 0, read: false, ts: new Date(now - 60e3).toISOString(),
    commentText: '⚠️ تنبيه نشاط مشبوه\nالموظف: Abbas Malak\nالنوع: عمل خارج ساعات العمل\nالتفاصيل: /api/upload/deposit-receipts/b13040c2399e323c2d80c146/orders/shopify — الساعة 0' },
  { id: 'a2', fromUserId: 'system', fromName: 'نظام حماية النظام', txId: 'alert:u7', txRef: '', commentId: 0, read: false, ts: new Date(now - 120e3).toISOString(),
    commentText: '⚠️ تنبيه نشاط مشبوه\nالموظف: Abbas Malak\nالنوع: حذف أو رفض عربون\nالتفاصيل: /api/shopify/orders/66aa/deposit-receipts/dr_1/reject' },
  { id: 'a3', fromUserId: 'system', fromName: 'نظام حماية النظام', txId: 'suspend:u7', txRef: '', commentId: 0, read: false, ts: new Date(now - 180e3).toISOString(),
    commentText: '⛔ إيقاف حساب موظف مؤقتًا\nالموظف: Abbas Malak\nالسبب: رفع عدد كبير من الصور\nالتفاصيل: 41 صورة خلال 10 دقائق\nالمدة: حتى 02:30 م\nلرفع الإيقاف: المستخدمون ← الأمان ← فك الإيقاف' },
  { id: 'a4', fromUserId: 'system', fromName: 'نظام حماية النظام', txId: 'alert:u7', txRef: '', commentId: 0, read: false, ts: new Date(now - 240e3).toISOString(),
    commentText: '⚠️ تنبيه نشاط مشبوه\nالموظف: Abbas Malak\nالنوع: إرسال بيانات تلاعب (صلاحيات أو أدوار)\nالتفاصيل: /api/users/me — الحقول: perms, roleId' },
];

(async () => {
  const browser = await puppeteer.launch({ headless: true, pipe: true });
  const ok = (c, m) => { assert.ok(c, m); console.log('  ✓ ' + m); };
  let failed = false;
  try {
    for (const [lang, dark] of [['ar', false], ['en', true]]) {
      console.log(lang + (dark ? ' dark' : ''));
      const page = await browser.newPage();
      await page.setViewport({ width: 900, height: 900 });
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.setRequestInterception(true);
      page.on('request', request => {
        const url = new URL(request.url());
        if (url.origin === 'http://soulia.test' && url.pathname === '/') return request.respond({ status: 200, contentType: 'text/html', body: fs.readFileSync(path.join(PUB, 'index.html'), 'utf8') });
        const local = path.join(PUB, url.pathname.slice(1));
        if (url.origin === 'http://soulia.test' && /\.(js|css|png)$/.test(url.pathname) && fs.existsSync(local))
          return request.respond({ status: 200, contentType: url.pathname.endsWith('.css') ? 'text/css' : url.pathname.endsWith('.png') ? 'image/png' : 'text/javascript', body: fs.readFileSync(local) });
        if (url.pathname === '/config.js') return request.respond({ status: 200, contentType: 'text/javascript', body: 'window.BACKEND_URL="http://soulia.test/api";' });
        if (request.resourceType() === 'script') return request.respond({ status: 200, contentType: 'text/javascript', body: 'window.Chart=class{static register(){} destroy(){}};window.XLSX={utils:{}};window.io=()=>({on(){},emit(){},disconnect(){}});' });
        return request.respond({ status: 200, contentType: request.resourceType() === 'stylesheet' ? 'text/css' : 'application/json', body: request.resourceType() === 'stylesheet' ? '' : '[]' });
      });
      await page.goto('http://soulia.test/', { waitUntil: 'domcontentloaded' });
      await page.evaluate((ms, lng, dk) => {
        currentUser = { _id: 'u1', role: 'admin', perms: [], name: 'Admin' }; currentLang = lng;
        document.documentElement.dir = lng === 'en' ? 'ltr' : 'rtl';
        document.body.classList.toggle('dark-mode', dk);
        if (typeof applyLang === 'function') try { applyLang(); } catch (_) {}
        showMentionAlert(ms);
      }, mentions, lang, dark);
      await new Promise(r => setTimeout(r, 400));
      const r = await page.evaluate(() => {
        const cards = [...document.querySelector('#mention-alert-list').children];
        return { texts: cards.map(c => c.textContent.replace(/[\s⁨⁩]+/g, ' ').trim()),
          icons: cards.map(c => !!c.querySelector('svg path[d^="m12 2 8 4"]')),
          heights: cards.map(c => Math.round(c.getBoundingClientRect().height)) };
      });
      const [night, dep, sus, forged] = r.texts;
      const all = r.texts.join(' | ');
      ok(!/\/api\/|b13040c2399e|⚠️|⛔|التفاصيل:|النوع:|الموظف:|الساعة 0/.test(all), 'no raw path, id, emoji or «field:» rows');
      ok(r.icons.every(Boolean), 'every card carries the shield icon');
      ok(r.heights.every(h => h < 80), 'each card stays short (' + r.heights.join(',') + 'px)');
      if (lang === 'ar') {
        ok(/نشاط خارج ساعات العمل/.test(night) && /Abbas Malak/.test(night) && /رفع إيصال عربون/.test(night) && /قرابة الساعة 12 ص/.test(night), 'night: ' + night);
        ok(/حذف أو رفض عربون/.test(dep) && /رفض إيصال عربون/.test(dep), 'deposit: ' + dep);
        ok(/إيقاف حساب موظف مؤقتًا/.test(sus) && /رفع عدد كبير من الصور/.test(sus) && /حتى 02:30 م/.test(sus), 'suspension: ' + sus);
        ok(/محاولة تعديل الصلاحيات أو الأدوار/.test(forged) && /perms, roleId/.test(forged), 'forged: ' + forged);
      } else {
        ok(/Activity outside working hours/.test(night) && /Uploading a deposit receipt/.test(night) && /around 12 AM/.test(night) && !/[؀-ۿ]/.test(night), 'night (no Arabic): ' + night);
        ok(/Deposit removed or rejected/.test(dep) && /Rejecting a deposit receipt/.test(dep), 'deposit: ' + dep);
        ok(/Employee account suspended/.test(sus) && /Many images uploaded/.test(sus) && /until 02:30 PM/.test(sus), 'suspension: ' + sus);
      }
      // Notification centre item + live toast use the same parser.
      const extra = await page.evaluate(ms => {
        const n = _abuseSysNotice(ms[0]);
        window.mentionNotifier.setMuted(true);   // no sound in the test
        window.mentionNotifier.notify(ms[0]);
        const toast = document.querySelector('#mention-rt-toast');
        return { n, toast: toast ? toast.textContent.replace(/[\s⁨⁩]+/g, ' ').trim() : null,
          feed: typeof window.souliaNotificationItems === 'function' };
      }, mentions);
      ok(extra.n && extra.n.detailText && !/\/api\//.test(extra.n.detailText), 'parser output for the notification centre: ' + extra.n.title);
      ok(extra.toast !== null &&!/\/api\/|⚠️/.test(extra.toast) && extra.toast.includes(extra.n.title), 'live toast: ' + extra.toast.slice(0, 90));
      await page.screenshot({ path: path.join(root, `artifacts/abuse-guard-notice-${lang}${dark ? '-dark' : ''}.png`) });
      ok(!errors.length, 'no page errors ' + errors.join(' | '));
      await page.close();
    }
  } catch (e) { failed = true; console.error(e.message); }
  await browser.close();
  process.exit(failed ? 1 : 0);
})();
