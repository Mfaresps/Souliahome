const fs=require('fs'),assert=require('assert/strict'),vm=require('vm'),path=require('path');const puppeteer=require('../../backend/node_modules/puppeteer');
const source=fs.readFileSync('frontend/public/index.html','utf8');
for(const m of source.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi))if(m[1].trim())new vm.Script(m[1]);
const functions=source.match(/function canSeeShopifyFollowupBoard\(\) \{[^}]+\}/)[0]+'\n'+source.slice(source.indexOf('function _spVisibleSubnavTabs()'),source.indexOf('function _perfAvatarHtml('));
(async()=>{const browser=await puppeteer.launch({headless:true,pipe:true});try{const page=await browser.newPage();await page.setRequestInterception(true);page.on('request',r=>r.respond({status:200,body:'<!doctype html>'}));await page.goto('http://soulia.test');
const bar=source.match(/<div class="sp-subnav-shell" id="sp-subnav-shell">[\s\S]*?\n  <\/div>/)[0];
await page.setContent(`<style>:root{--border:#ddd;--bg:#fff;--surface:#fff;--bg-alt:#f5f6f7;--text:#172a20;--muted:#64746c;--primary:#287c51;--r-md:10px;--r-pill:20px}*{box-sizing:border-box}body{font:14px Arial;margin:16px}.mov-tab-bar{display:flex;gap:8px;overflow:auto}.mov-main-tab{padding:10px;border:1px solid #ddd;background:white;border-radius:8px;white-space:nowrap}.mov-main-tab.active{background:#e5f3ea}.mov-main-tab svg{width:16px;height:16px}button[hidden]{display:none}.sp-tab-step{display:none}${fs.readFileSync('frontend/public/weekly-followup.css','utf8')}</style><div id="page-shopify-orders">${bar}<div id="sp-kpi"></div><div id="shopify-filters-bar"></div><div id="sp-orders-tab-content">Orders</div><div id="sp-deposits-tab-content"></div><div id="sp-deposit-log-content"></div><div id="sp-perf-dashboard-content"></div><section id="sp-followup-content" style="display:none"><div id="weekly-board" class="weekly-board"></div></section></div>`);
await page.evaluate(()=>{currentLang='en';qs=s=>document.querySelector(s);isAdmin=()=>true;hasPerm=()=>true;fmtN=String;_shopifyOrders=[];_readFollowUps=async()=>[];api=async()=>[{_id:'one',ref:'3336',client:'Test customer',status:'pending',createdAt:new Date().toISOString()}];renderPerformanceDashboard=()=>{};renderSpDepositHistory=()=>{};_spServerEnabled=false;});
await page.addScriptTag({path:path.resolve('frontend/public/weekly-followup.js')});await page.addScriptTag({content:functions});
await page.evaluate(()=>{_initShopifySubnav();switchShopifySubnav('follow-up')});await page.waitForSelector('.weekly-card');
assert.equal(await page.evaluate(()=>location.hash),'#shopify-orders/follow-up');assert.equal(await page.$eval('#sp-orders-tab-content',n=>n.style.display),'none');assert.equal(await page.$eval('#sp-subnav-follow-up',n=>n.getAttribute('aria-selected')),'true');

await page.evaluate(async()=>{
 await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 users=[{_id:'a',name:'Employee A',username:'a'},{_id:'b',name:'Employee B',username:'b'}];
 const now=new Date(),date=(month)=>new Date(now.getFullYear(),now.getMonth()+month,2).toISOString();
 api=async()=>[
 {_id:'1',ref:'1',status:'pending',assignedTo:'a',assignedToName:'Employee A',createdAt:date(0)},
 {_id:'2',ref:'2',status:'pending',assignedToUsername:'b',assignedToName:'Employee B',createdAt:date(-1)},
 {_id:'3',ref:'3',status:'pending',createdAt:date(0)}];
 _readFollowUps=async()=>[{shopifyOrderId:'1',responsibleId:'b',responsibleName:'Employee B'}];
 await loadWeeklyFollowup(true);
});
assert.deepEqual(await page.$$eval('#weekly-assignee-options [role=option]',ns=>ns.map(n=>n.textContent.trim())),['All assignees','Employee A','Employee B','Unassigned']);
await page.click('#weekly-assignee');await page.click('#weekly-assignee-options [data-index="1"]');
assert.equal(await page.$eval('#weekly-assignee',n=>n.value),'id:a');
assert.equal(await page.$$eval('.weekly-card',ns=>ns.length),1,'current order assignee wins over old follow-up owner');
await page.evaluate(()=>weeklyFilter('due',false));
assert.equal(await page.$eval('#weekly-assignee',n=>n.value),'id:a','selection survives render');
await page.click('#weekly-assignee');await page.click('#weekly-assignee-options [data-index="2"]');
assert.equal(await page.$$eval('.weekly-old-month',ns=>ns.length),1,'past-month assignee is available');
await page.click('#weekly-assignee');await page.click('#weekly-assignee-options [data-index="3"]');
assert.equal(await page.$$eval('.weekly-card',ns=>ns.length),1);
await page.evaluate(()=>{currentLang='ar';document.documentElement.dir='rtl';weeklyFilter('staff','all')});
assert((await page.$eval('.weekly-assignee-filter',n=>n.textContent)).includes('Assignee')===false);
for(const width of [1440,390]){
 await page.setViewport({width,height:900});
 await page.focus('#weekly-assignee');
 await page.keyboard.press('ArrowDown');
 assert.equal(await page.$eval('#weekly-assignee',n=>n.getAttribute('aria-expanded')),'true');
 await page.keyboard.press('End');
 assert.equal(await page.evaluate(()=>document.activeElement.dataset.index),'3');
 await page.keyboard.press('Escape');
 await page.click('#weekly-assignee');
 assert.equal(await page.$eval('#weekly-assignee',n=>n.getAttribute('aria-expanded')),'true');
 assert(await page.$eval('.weekly-assignee-dropdown',n=>n.getBoundingClientRect().right<=innerWidth));
 await page.screenshot({path:`artifacts/weekly-shopify-tab/assignee-ar-${width}.png`,fullPage:true});
 await page.keyboard.press('Escape');
}

await page.addStyleTag({content:':root{--header-h:64px}body{padding-top:64px}#test-app-header{position:fixed;inset:0 0 auto;height:64px;background:#fff;z-index:100}'});
await page.evaluate(()=>{const header=document.createElement('div');header.id='test-app-header';document.body.prepend(header);const tail=document.createElement('div');tail.style.height='1500px';document.getElementById('weekly-board').append(tail)});
for(const width of [1440,390]){
 await page.setViewport({width,height:900});
 await page.evaluate(()=>window.scrollTo(0,450));
 await new Promise(resolve=>setTimeout(resolve,120));
 const bounds=await page.$eval('.weekly-sticky-header',node=>{const r=node.getBoundingClientRect();return {top:r.top,bottom:r.bottom}});
 assert(Math.abs(bounds.top-64)<2,JSON.stringify(bounds));
 await page.click('#weekly-assignee');
 assert.equal(await page.$eval('#weekly-assignee',node=>node.getAttribute('aria-expanded')),'true');
 await new Promise(resolve=>setTimeout(resolve,180));
 await page.screenshot({path:`artifacts/weekly-shopify-tab/sticky-header-${width}.png`});
 await page.keyboard.press('Escape');
}
console.log('PASS sticky header: desktop/mobile scrolling below fixed app header, filters usable');
console.log('PASS assignee: assignment identity, prior months, unassigned, selected state, keyboard focus, RTL desktop/mobile');
}finally{await browser.close()}})().catch(e=>{console.error(e);process.exitCode=1});
