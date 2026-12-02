const fs=require('fs'),assert=require('assert/strict'),vm=require('vm'),path=require('path');const puppeteer=require('../../backend/node_modules/puppeteer');
const source=fs.readFileSync('frontend/public/index.html','utf8');
for(const m of source.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi))if(m[1].trim())new vm.Script(m[1]);
const functions=source.slice(source.indexOf('function _spVisibleSubnavTabs()'),source.indexOf('function _perfAvatarHtml('));
(async()=>{const browser=await puppeteer.launch({headless:true,pipe:true});try{const page=await browser.newPage();await page.setRequestInterception(true);page.on('request',r=>r.respond({status:200,body:'<!doctype html>'}));await page.goto('http://soulia.test');
const bar=source.match(/<div class="sp-subnav-shell" id="sp-subnav-shell">[\s\S]*?\n  <\/div>/)[0];
await page.setContent(`<style>:root{--border:#ddd;--bg:#fff;--surface:#fff;--bg-alt:#f5f6f7;--text:#172a20;--muted:#64746c;--primary:#287c51;--r-md:10px;--r-pill:20px}*{box-sizing:border-box}body{font:14px Arial;margin:16px}.mov-tab-bar{display:flex;gap:8px;overflow:auto}.mov-main-tab{padding:10px;border:1px solid #ddd;background:white;border-radius:8px;white-space:nowrap}.mov-main-tab.active{background:#e5f3ea}.mov-main-tab svg{width:16px;height:16px}button[hidden]{display:none}.sp-tab-step{display:none}${fs.readFileSync('frontend/public/weekly-followup.css','utf8')}</style><div id="page-shopify-orders">${bar}<div id="sp-kpi"></div><div id="shopify-filters-bar"></div><div id="sp-orders-tab-content">Orders</div><div id="sp-deposits-tab-content"></div><div id="sp-deposit-log-content"></div><div id="sp-perf-dashboard-content"></div><section id="sp-followup-content" style="display:none"><div id="weekly-board" class="weekly-board"></div></section></div>`);
await page.evaluate(()=>{currentLang='en';qs=s=>document.querySelector(s);isAdmin=()=>true;hasPerm=()=>true;fmtN=String;_shopifyOrders=[];_readFollowUps=async()=>[];api=async()=>[{_id:'one',ref:'3336',client:'Test customer',status:'pending',createdAt:new Date().toISOString()}];renderPerformanceDashboard=()=>{};renderSpDepositHistory=()=>{};_spServerEnabled=false;});
await page.addScriptTag({path:path.resolve('frontend/public/weekly-followup.js')});await page.addScriptTag({content:functions});
await page.evaluate(()=>{_initShopifySubnav();switchShopifySubnav('follow-up')});await page.waitForSelector('.weekly-card');
assert.equal(await page.evaluate(()=>location.hash),'#shopify-orders/follow-up');assert.equal(await page.$eval('#sp-orders-tab-content',n=>n.style.display),'none');assert.equal(await page.$eval('#sp-subnav-follow-up',n=>n.getAttribute('aria-selected')),'true');
for(const width of [1440,390]){await page.setViewport({width,height:900});await page.screenshot({path:`artifacts/weekly-shopify-tab/${width}.png`,fullPage:true});assert(await page.$eval('#sp-followup-content',n=>n.getBoundingClientRect().width<=innerWidth));}
await page.evaluate(()=>switchShopifySubnav('orders'));assert.equal(await page.$eval('#sp-followup-content',n=>getComputedStyle(n).display),'none');
await page.evaluate(async()=>{
  hasPerm=()=>true; window.openedFollowup=null;convertShopifyOrderToFollowUp=id=>{window.openedFollowup=id};
  api=async()=>Array.from({length:14},(_,i)=>({_id:String(i),ref:String(3300+i),client:'Test customer',status:'pending',createdAt:new Date(new Date().getFullYear(),new Date().getMonth()-(i<7?1:0),i<7?10:1).toISOString()}));
  _readFollowUps=async()=>[{shopifyOrderId:'0',comments:[{text:'Existing follow-up',authorName:'Staff',at:new Date().toISOString()}]}];
  switchShopifySubnav('follow-up');
});
await page.waitForSelector('.weekly-start-followup');
await page.evaluate(()=>document.querySelector('.weekly-old-month').open=true);
await new Promise(r=>setTimeout(r,250));
assert.equal(await page.$$eval('.weekly-start-followup',ns=>ns.length),13);
assert.equal(await page.$$eval('button button',ns=>ns.length),0);
await page.$eval('.weekly-start-followup',b=>b.click());assert(await page.evaluate(()=>openedFollowup!==null));
for(const width of [1440,390]){
 await page.setViewport({width,height:900});await new Promise(r=>setTimeout(r,200));
 const lists=await page.$$eval('.weekly-cards',ns=>ns.filter(n=>n.children.length>5).map(n=>{
 const r=n.getBoundingClientRect(),cards=[...n.children];return {scroll:n.scrollHeight>n.clientHeight,five:cards[2].getBoundingClientRect().bottom<=r.bottom+1,six:cards[3].getBoundingClientRect().bottom>r.bottom};}));
 assert.equal(lists.length,2);assert(lists.every(n=>n.scroll&&n.five&&n.six),JSON.stringify(lists));
 const fades=await page.$$eval('.weekly-cards.has-more-cards',ns=>ns.length);assert.equal(fades,2);
 await page.$$eval('.weekly-cards.has-more-cards',ns=>ns.forEach(n=>{n.scrollTop=n.scrollHeight}));
 await new Promise(r=>setTimeout(r,60));assert.equal(await page.$$eval('.weekly-cards.has-more-cards',ns=>ns.length),0,'fade disappears at list end');
 await page.$$eval('.weekly-cards',ns=>ns.forEach(n=>{n.scrollTop=0}));await new Promise(r=>setTimeout(r,60));
 assert.equal(await page.$eval('.weekly-previous',n=>getComputedStyle(n).overflowY),'visible');
 await page.screenshot({path:`artifacts/weekly-shopify-tab/three-fade-${width}.png`,fullPage:true});
}
await page.setViewport({width:1440,height:900});
await page.$eval('.weekly-old-month',n=>{n.open=true});await new Promise(r=>setTimeout(r,100));
await page.$eval('.weekly-old-month>summary',n=>n.click());
assert.equal(await page.$eval('.weekly-old-month',n=>n.open),true,'month stays open while closing animates');
await new Promise(r=>setTimeout(r,350));assert.equal(await page.$eval('.weekly-old-month',n=>n.open),false);
await page.$eval('.weekly-old-month>summary',n=>n.click());await new Promise(r=>setTimeout(r,350));
assert.equal(await page.$eval('.weekly-old-month',n=>n.open&&n.style.height===''),true);
await page.$eval('.weekly-old-month>summary',n=>{n.click();n.click()});await new Promise(r=>setTimeout(r,400));
assert.equal(await page.$eval('.weekly-old-month',n=>n.open&&n.style.overflow===''),true,'rapid close/open settles cleanly');
await page.$eval('.weekly-view-trigger',n=>n.click());await new Promise(r=>setTimeout(r,200));
assert.equal(await page.$eval('.weekly-view-options',n=>n.hidden),false);
await page.keyboard.press('Escape');await new Promise(r=>setTimeout(r,180));assert.equal(await page.$eval('.weekly-view-options',n=>n.hidden),true);
await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
await page.$eval('.weekly-old-month>summary',n=>n.click());assert.equal(await page.$eval('.weekly-old-month',n=>n.open),false);
await page.evaluate(()=>{hasPerm=()=>false;_initShopifySubnav();switchShopifySubnav('follow-up')});assert.equal(await page.$eval('#sp-subnav-follow-up',n=>n.hidden),true);
assert(!source.includes("{id:'follow-up-board',"));assert(source.includes("'#shopify-orders/follow-up'"));console.log('PASS Shopify follow-up tab: rendering, route, panels, permission, desktop/mobile; inline scripts parse');
}finally{await browser.close()}})().catch(e=>{console.error(e);process.exitCode=1});
