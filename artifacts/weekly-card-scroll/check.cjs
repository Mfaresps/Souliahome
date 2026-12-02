const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const puppeteer=require('../../backend/node_modules/puppeteer');
(async()=>{const browser=await puppeteer.launch({headless:true,pipe:true});try{
const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
const css=fs.readFileSync('frontend/public/weekly-followup.css','utf8');
await page.setViewport({width:1800,height:1050});
await page.setContent(`<style>:root{--border:#e0e4eb;--bg:#fff;--surface:#fff;--bg-alt:#f4f7f5;--text:#10211c;--muted:#64786f;--primary:#2d8256;--r-pill:20px;--r-md:12px}*{box-sizing:border-box}body{margin:0;background:#f5f6f7;padding:18px;font-family:Arial} ${css}</style><section id="page-follow-up-board" class="active"><div id="weekly-board" class="weekly-board"></div></section>`);
await page.evaluate(()=>{currentLang='en';fmtN=String;_shopifyOrders=[];_readFollowUps=async()=>[];openSpOrderPeek=()=>{};const now=new Date();const old=new Date(now.getFullYear(),now.getMonth()-1,8);const date=new Date(now.getFullYear(),now.getMonth(),1);api=async()=>Array.from({length:36},(_,i)=>({_id:String(i),ref:String(3336+i),status:'pending',client:i%2?'Salma Mohsen':'ريهام محمد',createdAt:(i<24?old:date).toISOString()}));});
await page.addScriptTag({path:path.resolve('frontend/public/weekly-followup.js')});await page.evaluate(()=>loadWeeklyFollowup());
await page.evaluate(()=>document.querySelector('.weekly-old-month').open=true);
const sizes=await page.$$eval('.weekly-cards>.weekly-card',nodes=>nodes.map(n=>n.getBoundingClientRect().height));assert(sizes.every(h=>h<160),JSON.stringify(sizes));
assert(await page.$eval('.weekly-cards',n=>n.scrollHeight>n.clientHeight),'desktop list scrolls');
assert.equal(await page.$eval('.weekly-grid',n=>getComputedStyle(n).overflowY),'hidden');
await page.screenshot({path:'artifacts/weekly-card-scroll/desktop.png',fullPage:true});
for(const width of [768,390,320]){await page.setViewport({width,height:900});for(const lang of ['en','ar']){await page.evaluate(l=>{currentLang=l;document.documentElement.dir=l==='ar'?'rtl':'ltr';renderWeeklyFollowup();document.querySelector('.weekly-old-month').open=true},lang);assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no horizontal overflow '+width);assert(await page.$eval('.weekly-grid',n=>n.scrollHeight>n.clientHeight),'mobile board scrolls');const heights=await page.$$eval('.weekly-cards>.weekly-card',nodes=>nodes.map(n=>n.getBoundingClientRect().height));assert(heights.every(h=>h<180));await page.screenshot({path:`artifacts/weekly-card-scroll/${lang}-${width}.png`,fullPage:true});}}
console.log(await page.evaluate(()=>Array.from(document.querySelectorAll('body,#page-follow-up-board,#weekly-board,.weekly-filters')).map(n=>({name:n.id||n.tagName,left:n.getBoundingClientRect().left,width:n.getBoundingClientRect().width,scroll:document.documentElement.scrollLeft}))));assert.deepEqual(errors,[]);console.log('PASS compact card sizing, desktop list scroll, tablet/mobile board scroll, EN/AR at 320–1800px');
}finally{await browser.close()}})().catch(e=>{console.error(e);process.exitCode=1});


