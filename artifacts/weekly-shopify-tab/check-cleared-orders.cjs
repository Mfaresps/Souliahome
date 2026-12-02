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
 _readFollowUps=async()=>[];
 api=async()=>[0,1].flatMap(old=>Array.from({length:5},(_,i)=>({_id:old+'-'+i,ref:old+'-'+i,status:'pending',createdAt:new Date(new Date().getFullYear(),new Date().getMonth()-old,2).toISOString(),depositAmount:i===1?495:0,depositReceipts:i===2?[{status:'\u0645\u0639\u062a\u0645\u062f',amount:100}]:[],depositStatus:i===3?'paid':'',shipWithoutDeposit:i===4})));
 switchShopifySubnav('follow-up');
});
await page.waitForFunction(()=>document.querySelectorAll('.weekly-card').length===2);
assert.deepEqual(await page.$$eval('.weekly-ref',ns=>ns.map(n=>n.textContent).sort()),['#0-0','#1-0']);
assert.equal(await page.$eval('.weekly-view-trigger b',n=>n.textContent),'1');
await page.evaluate(()=>weeklyView('all'));
assert.equal(await page.$$eval('#weekly-board>.weekly-grid .weekly-card',ns=>ns.length),5,'all-orders view retains paid and shipping-decision orders');
assert.equal(await page.$$eval('.weekly-month-weeks .weekly-card',ns=>ns.length),1,'prior-month follow-up backlog excludes cleared orders');
await page.evaluate(()=>weeklyView('no-deposit'));
assert.equal(await page.$$eval('#weekly-board>.weekly-grid .weekly-card',ns=>ns.length),1,'dedicated shipping-without-deposit filter still works');
await page.evaluate(()=>{hasPerm=()=>false;_initShopifySubnav();switchShopifySubnav('follow-up')});assert.equal(await page.$eval('#sp-subnav-follow-up',n=>n.hidden),true);
assert(!source.includes("{id:'follow-up-board',"));assert(source.includes("'#shopify-orders/follow-up'"));console.log('PASS Shopify follow-up tab: rendering, route, panels, permission, desktop/mobile; inline scripts parse');
}finally{await browser.close()}})().catch(e=>{console.error(e);process.exitCode=1});
