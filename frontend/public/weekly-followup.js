/* Weekly order follow-up board. Uses the existing Shopify orders and Follow-ups APIs. */
(() => {
  const state = { orders: [], followups: [], loaded: false, loading: false, error: '', view: 'needs', week: 'all', staff: 'all', due: false, selected: null };
  const el = id => document.getElementById(id);
  const en = () => currentLang === 'en';
  const tr = (ar, english) => en() ? english : ar;
  const clockIcon = '<svg class="weekly-time-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';
  function assigneeFor(order, fu) {
    // Prefer the order's current assignment over a previous follow-up owner.
    const assigned = order.assignedTo || order.assignedToId || order.assignedToUsername || order.assignedToName;
    const id = assigned ? (order.assignedTo?._id || order.assignedTo || order.assignedToId) : fu?.responsibleId;
    const username = assigned ? order.assignedToUsername : fu?.responsibleUsername;
    const name = assigned ? order.assignedToName : fu?.responsibleName;
    const people = typeof users !== 'undefined' && Array.isArray(users) ? users : [];
    const profile = people.find(user => username && user.username === username)
      || people.find(user => id && String(user._id || user.id) === String(id));
    const staff = String(profile?.name || name || username || '').trim();
    const staffKey = profile ? `id:${profile._id || profile.id || profile.username}`
      : username ? `user:${username}` : id ? `id:${id}` : staff ? `name:${staff}` : 'unassigned';
    return {staff, staffKey, staffProfile: profile || {name: staff}};
  }
  function staffAvatar(row) {
    if(!row.staff)return `<span>${tr('غير معيّن','Unassigned')}</span>`;
    const profile=row.staffProfile;
    const avatar=typeof userAvatarHtml==='function'?userAvatarHtml(profile,16,true):`<span class="weekly-avatar-initial">${escW(row.staff.trim().slice(0,1))}</span>`;
    return `<span class="weekly-staff-avatar" title="${escW(row.staff)}" aria-label="${escW(row.staff)}">${avatar}</span>`;
  }
  const escW = value => (typeof esc === 'function' ? esc(String(value ?? '')) : String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])));
  const dateW = value => { const d = new Date(value); return Number.isNaN(+d) ? null : new Date(d.getFullYear(),d.getMonth(),d.getDate()); };
  const isoDay = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  const dateLabel = d => d ? new Intl.DateTimeFormat(en()?'en-GB':'ar-EG-u-nu-latn',{day:'numeric',month:'short'}).format(d) : '—';
  // Weeks are seven-day buckets within each month, independent of weekday alignment.
  const weekStart = d => new Date(d.getFullYear(),d.getMonth(),1+Math.floor((d.getDate()-1)/7)*7);
  const weekEnd = d => new Date(d.getFullYear(),d.getMonth(),Math.min(d.getDate()+6,new Date(d.getFullYear(),d.getMonth()+1,0).getDate()));
  const dayDiff = d => d ? Math.max(0,Math.floor((dateW(new Date())-d)/86400000)) : 0;
  const isoWeek = d => Math.floor((d.getDate()-1)/7)+1;
  function relativeCommentTime(value, now=Date.now()) {
    if (!value) return '';
    const date=new Date(value);
    if (!Number.isFinite(+date)) return '';
    const seconds=Math.max(0,Math.floor((now-date)/1000));
    const [unit,size]=seconds<60?['second',1]:seconds<3600?['minute',60]:seconds<86400?['hour',3600]:seconds<604800?['day',86400]:seconds<2592000?['week',604800]:seconds<31536000?['month',2592000]:['year',31536000];
    const text=new Intl.RelativeTimeFormat(en()?'en':'ar',{numeric:'always'}).format(-Math.floor(seconds/size),unit);
    return en()?text:text.replace(/^قبل /,'منذ ');
  }
  function commentStamp(comment) {
    if (!comment?.text) return '';
    const value=comment.at||comment.createdAt, relative=relativeCommentTime(value);
    const date=relative?new Date(value):null;
    const full=date?new Intl.DateTimeFormat(en()?'en-GB':'ar-EG',{dateStyle:'medium',timeStyle:'short',timeZone:'Africa/Cairo'}).format(date):'';
    return date?`<span class="weekly-comment-stamp">${clockIcon}<time datetime="${date.toISOString()}" data-comment-at="${escW(value)}" title="${escW(full)}">${escW(relative)}</time></span>`:'';
  }
  function deriveStatus(order, fu) {
    const values = [fu?.orderOutcome, fu?.status, order?.status].filter(Boolean).map(v=>String(v).toLowerCase());
    if (order?.cancelled || fu?.cancelled || values.some(v=>/(cancel|لغى|ملغي)/i.test(v))) return 'cancelled';
    if (values.some(v=>/(confirm|fulfilled|shipped|delivered|تم التأكيد|التأكيد|مؤكد)/i.test(v)) || (typeof FU_SETTLED_STATUSES!=='undefined' && FU_SETTLED_STATUSES.includes(fu?.status) && !/ألغى|لغى/.test(fu?.status||''))) return 'confirmed';
    if (values.some(v=>/(pending|unconfirm|awaiting|open|عملية تأكيد|بانتظار)/i.test(v))) return 'unconfirmed';
    return null;
  }
  function makeRows() {
    const norm = v => String(v||'').trim().replace(/^#+/,'').toLowerCase();
    return state.orders.map(order => {
      const fu = state.followups.filter(f => (f.shopifyOrderId && [order._id,order.shopifyId].some(id=>String(id||'')===String(f.shopifyOrderId))) || (norm(f.orderRef) && norm(f.orderRef)===norm(order.ref))).sort((a,b)=>new Date(b.updatedAt||b.createdAt||0)-new Date(a.updatedAt||a.createdAt||0))[0] || null;
      const arrival = dateW(order.createdAt || order.processedAt || order.orderDate);
      const comments = Array.isArray(fu?.comments) ? [...fu.comments].sort((a,b)=>new Date(b.at||b.createdAt||0)-new Date(a.at||a.createdAt||0)) : [];
      const latest = comments[0] || (fu?.comment ? {text:fu.comment,authorName:fu.responsibleName,at:fu.updatedAt||fu.createdAt} : null);
      const status = deriveStatus(order,fu);
      const week = arrival ? weekStart(arrival) : null;
      const deposit = Number(order.depositAmount||0)>0 || ['partial','full','paid'].includes(String(order.depositStatus||'').toLowerCase()) || (order.depositReceipts||[]).some(r=>r.status==='معتمد' && Number(r.amount)>0);
      const cancelPending = !order.cancelled && order.cancelRequest?.status === 'معلق';
      const needsFollowup = cancelPending || (status === 'unconfirmed' && !deposit && !order.shipWithoutDeposit && !order.shopifyCancelled);
      const due = needsFollowup && !!arrival && dayDiff(arrival) > 7;
      return { order,fu,arrival,week,status,due,needsFollowup,cancelPending,latest,deposit,...assigneeFor(order,fu),next:fu?.deferredUntil||null };
    }).filter(r=>r.arrival);
  }
  function visible(rows, options={}) {
    return rows.filter(r => options.view===false ? true : state.view==='cancelled' ? r.status==='cancelled' : state.view==='confirmed' ? r.status==='confirmed' : state.view==='no-deposit' ? shipsWithoutDeposit(r) : state.view==='needs' ? r.needsFollowup : true)
      .filter(r => state.staff==='all' || r.staffKey===state.staff)
      .filter(r => !state.due || r.due)
      .sort((a,b)=>(b.cancelPending-a.cancelPending) || (b.due-a.due) || (+a.arrival- +b.arrival));
  }
  const shipsWithoutDeposit = row => !!row.order.shipWithoutDeposit && !row.deposit && row.status !== 'cancelled' && !row.order.shopifyCancelled;
  function statusText(s){return s==='confirmed'?tr('مؤكد','Confirmed'):s==='cancelled'?tr('ملغي','Cancelled'):s==='unconfirmed'?tr('غير مؤكد','Unconfirmed'):tr('غير مصنف','Unclassified');}
  const bucketCount = (number,total) => `<span class="weekly-bucket-number">${fmtN(number)}${total===undefined?'':`/${fmtN(total)}`}</span><small class="weekly-bucket-unit">${en()?(number===1?'order':'orders'):(number===1?'طلب':'طلبات')}</small>`;
  let fitFrame;
  function fitWeekLists() {
    cancelAnimationFrame(fitFrame);
    fitFrame=requestAnimationFrame(()=>{
      el('weekly-board')?.querySelectorAll('.weekly-grid').forEach(grid=>{
        if(!grid.getClientRects().length)return;
        const lists=[...grid.children].filter(node=>node.classList.contains('weekly-column'))
          .map(column=>column.querySelector('.weekly-cards')).filter(list=>list?.querySelector('.weekly-card'));
        if(!lists.length)return;
        const sizes=lists.map(list=>{
          const cards=[...list.children].filter(node=>node.classList.contains('weekly-card'));
          const style=getComputedStyle(list),gap=parseFloat(style.rowGap)||0;
          const padding=(parseFloat(style.paddingTop)||0)+(parseFloat(style.paddingBottom)||0);
          return {list,count:cards.length,height:cards.slice(0,3).reduce((sum,card)=>sum+card.getBoundingClientRect().height,0)+gap*(Math.min(3,cards.length)-1)+padding};
        });
        sizes.forEach(({list,height})=>{
          list.style.height=`${Math.ceil(height)}px`;list.style.maxHeight=`${Math.ceil(height)}px`;
          const updateFade=()=>list.classList.toggle('has-more-cards',list.scrollHeight-list.clientHeight-list.scrollTop>2);
          list.onscroll=updateFade;
          updateFade();
        });
      });
    });
  }
  function card(r) {
    const requester=r.order.cancelRequest;
    const user=typeof currentUser==='undefined'?null:currentUser;
    const requestedByMe=!!requester&&!!user&&(
      (!!requester.requestedById&&String(requester.requestedById)===String(user._id||user.id||user.userId||''))
      || (!!requester.requestedByUsername&&requester.requestedByUsername===user.username));
    const cancelLabel=requestedByMe?tr('طلبت إلغاء الطلب — بانتظار الموافقة','You requested cancellation — awaiting approval'):tr('طلب إلغاء معلّق','Cancellation requested');
    const comment = r.latest?.text || (r.fu ? tr('لا يوجد تعليق متابعة بعد','No follow-up note yet') : 'Need to action');
    const customer = r.order.customerName||r.order.clientName||r.order.customer?.name||r.order.client||'—';
    const cancellation = r.cancelPending ? `<div class="weekly-cancel-request"><strong>${cancelLabel}</strong>${r.order.cancelRequest.reason?`<span dir="auto">${escW(r.order.cancelRequest.reason)}</span>`:''}${isAdmin()?`<div class="weekly-cancel-actions"><button type="button" onclick="weeklyCancelDecision('${escW(r.order._id)}','approve')">${tr('إلغاء الطلب','Cancel order')}</button><button type="button" onclick="weeklyCancelDecision('${escW(r.order._id)}','reject')">${tr('رفض','Reject')}</button></div>`:''}</div>` : '';
    return `<article class="weekly-card is-${r.status}${r.cancelPending?' has-cancel-request':''}${r.fu?'':' needs-action'}"><button type="button" class="weekly-card-open" onclick="weeklyOpen('${escW(r.order._id)}')" oncontextmenu="weeklyContextMenu(event,'${escW(r.order._id)}')"><span class="weekly-card-top"><bdi class="weekly-ref" dir="ltr">#${escW(String(r.order.ref||'—').replace(/^#+/,''))}</bdi><strong class="weekly-customer" dir="auto">${escW(customer)}</strong><span class="weekly-chip${r.cancelPending?' is-cancel-request':''}">${r.cancelPending?tr('\u0637\u0644\u0628 \u0625\u0644\u063a\u0627\u0621','Cancellation request'):statusText(r.status)}</span></span><span class="weekly-arrival-row"><time class="weekly-arrival" datetime="${isoDay(r.arrival)}">${dateLabel(r.arrival)}</time><span class="weekly-order-age">${clockIcon}${tr('منذ','')}${en()?`${dayDiff(r.arrival)}d`:` ${fmtN(dayDiff(r.arrival))} يوم`}</span></span><span class="weekly-comment-block${r.latest?.text?' has-comment':''}"><span class="weekly-note" dir="auto">${escW(comment)}</span>${commentStamp(r.latest)}</span><span class="weekly-meta">${staffAvatar(r)}<span>${r.deposit?tr('عربون مدفوع','Deposit paid'):tr('بدون عربون','No deposit')}</span></span>${r.due?`<span class="weekly-due">${tr('تحتاج مراجعة','Due for review')}</span>`:''}</button>${cancellation}${!r.fu&&!r.cancelPending?`<button type="button" class="weekly-start-followup" onclick="weeklyStartFollowup('${escW(r.order._id)}')">${tr('\u0641\u062a\u062d \u0645\u062a\u0627\u0628\u0639\u0629','Open follow-up')}</button>`:''}</article>`;
  }
  function render() {
    const host=el('weekly-board'); if(!host)return;
    if(state.loading&&!state.loaded)return;
    const openMonths=new Set([...host.querySelectorAll('.weekly-old-month[open]')].map(month=>month.dataset.month));
    const scrollPositions=[...host.querySelectorAll('.weekly-cards')].map(list=>list.scrollTop);
    const rows=makeRows(), now=new Date(), monthStart=new Date(now.getFullYear(),now.getMonth(),1), monthEnd=new Date(now.getFullYear(),now.getMonth()+1,0);
    const monthRows=rows.filter(r=>r.arrival.getFullYear()===now.getFullYear()&&r.arrival.getMonth()===now.getMonth());
    const older=rows.filter(r=>r.arrival<monthStart&&r.needsFollowup);
    const olderMonths=[...new Set(older.map(r=>`${r.arrival.getFullYear()}-${String(r.arrival.getMonth()+1).padStart(2,'0')}`))].sort().reverse();
    const weeks=[]; for(let d=weekStart(monthStart); d<=monthEnd; d=new Date(d.getFullYear(),d.getMonth(),d.getDate()+7)) weeks.push(new Date(d));
    const shown=visible(monthRows); const nNeed=monthRows.filter(r=>r.needsFollowup).length, nDue=monthRows.filter(r=>r.due).length, nCancel=monthRows.filter(r=>r.status==='cancelled').length;
    const viewOptions=[['needs',tr('تحتاج متابعة وتأكيد','Needs follow-up & confirmation'),nNeed],['confirmed',tr('الطلبات المؤكدة','Confirmed orders'),monthRows.filter(r=>r.status==='confirmed').length],['no-deposit',tr('شحن بدون عربون','Shipping without deposit'),monthRows.filter(shipsWithoutDeposit).length],['cancelled',tr('الطلبات الملغاة','Cancelled orders'),nCancel],['all',tr('\u0643\u0644 \u0627\u0644\u0637\u0644\u0628\u0627\u062a','All orders'),monthRows.length]];
    const staffRows=[...monthRows,...older];
    const staff=[...new Map(staffRows.filter(r=>r.staffKey!=='unassigned').map(r=>[r.staffKey,{key:r.staffKey,name:r.staff||tr('موظف غير متاح','Unavailable employee')}])).values()]
      .sort((a,b)=>a.name.localeCompare(b.name,en()?'en':'ar'));
    const staffOptions=[{key:'all',name:tr('كل المسؤولين','All assignees')},...staff,{key:'unassigned',name:tr('غير مسند','Unassigned')}];
    const mName=new Intl.DateTimeFormat(en()?'en-US':'ar-EG',{month:'long',year:'numeric'}).format(now);
    const perWeek=weeks.map((w,i)=>{
      const end=weekEnd(w);
      const all=monthRows.filter(r=>r.week&&isoDay(r.week)===isoDay(w));
      const cards=visible(all);
      const c=all.filter(r=>r.status==='confirmed').length,u=all.filter(r=>r.status==='unconfirmed').length,x=all.filter(r=>r.status==='cancelled').length,total=all.length,percent=total?Math.round(c/total*100):0;
      return `<section class="weekly-column${isoDay(w)===isoDay(weekStart(dateW(now)))?' is-current':''}"><header class="weekly-column-head"><div><strong dir="ltr">Bucket ${String.fromCharCode(65+i)}</strong>${isoDay(w)===isoDay(weekStart(dateW(now)))?`<span class="weekly-current">${tr('الحالي','Current')}</span>`:''}<small>${dateLabel(w)} – ${dateLabel(end)}</small></div><b>${bucketCount(cards.length,total)}</b></header><div class="weekly-share" aria-label="${percent}% ${statusText('confirmed')}"><div class="weekly-bar"><i class="w-confirmed" style="width:${percent}%"></i></div><b>${percent}%</b></div><div class="weekly-cards">${cards.length?cards.map(card).join(''):`<p class="weekly-empty">${tr('لا توجد طلبات. يبدأ Bucket في','No orders yet. This bucket starts')} ${dateLabel(w)}.</p>`}</div></section>`;
    }).join('');
    host.innerHTML=`<div class="weekly-top"><div><h1>${tr('لوحة المتابعة','Follow-up board')} · ${escW(mName)}</h1><div class="weekly-summary"><span><b>${rows.length}</b> ${tr('طلب','orders')}</span><span><b>${nNeed}</b> ${tr('تحتاج متابعة','need follow-up')}</span><span><b class="is-due">${nDue}</b> ${tr('تحتاج مراجعة','due for review')}</span></div></div><div class="weekly-segments"><button class="${state.view==='needs'?'active':''}" onclick="weeklyView('needs')">${tr('تحتاج متابعة','Needs follow-up')} (${nNeed})</button><button class="${state.view==='all'?'active':''}" onclick="weeklyView('all')">${tr('كل الطلبات','All orders')} (${rows.length})</button><button class="${state.view==='cancelled'?'active':''}" onclick="weeklyView('cancelled')">${tr('ملغاة','Cancelled')} (${nCancel})</button></div></div><div class="weekly-filters"><label class="weekly-assignee-filter" for="weekly-assignee">${tr('المسؤول عن الطلب','Assignee')}<span class="weekly-assignee-control"><svg class="weekly-assignee-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="12" cy="8" r="3.5"/><path d="M5 21v-2a7 7 0 0 1 14 0v2"/></svg><select id="weekly-assignee" onchange="weeklyFilter('staff',this.value)">${staffOptions.map(s=>`<option value="${escW(s.key)}" ${state.staff===s.key?'selected':''}>${escW(s.name)}</option>`).join('')}</select><svg class="weekly-assignee-chevron" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="m6 8 4 4 4-4"/></svg></span></label><label class="weekly-toggle"><input type="checkbox" ${state.due?'checked':''} onchange="weeklyFilter('due',this.checked)"> ${tr('المتأخرة فقط','Due for review only')}</label><span class="weekly-shown">${tr('عرض','Showing')} ${shown.length} ${tr('من','of')} ${monthRows.length}</span></div>${state.error?`<div class="weekly-error">${escW(state.error)} <button onclick="loadWeeklyFollowup(true)">${tr('إعادة المحاولة','Retry')}</button></div>`:''}${older.length?`<section class="weekly-previous"><header><strong>${tr('من الشهور السابقة يحتاج متابعة','From previous months - needs follow-up')}</strong><span>${visible(older,{view:false,week:false}).length}</span></header><div class="weekly-old-cards">${visible(older,{view:false,week:false}).map(card).join('')||`<p>${tr('لا توجد نتائج مطابقة','Nothing matches')}</p>`}</div></section>`:''}<h2 class="weekly-current-month"><span>${escW(mName)}</span><small class="weekly-current-month-tag"><i aria-hidden="true"></i>${tr('\u0627\u0644\u0634\u0647\u0631 \u0627\u0644\u062d\u0627\u0644\u064a','Current month')}</small></h2><div class="weekly-grid" aria-label="${escW(mName)}">${perWeek}</div>${shown.length===0&&monthRows.length?`<div class="weekly-empty-filter">${tr('لا توجد نتائج مطابقة للفلاتر','Nothing matches these filters')}</div>`:''}`;
    const thisWeekStart=weekStart(dateW(now));
    host.querySelectorAll('.weekly-column').forEach((column,index)=>{const start=weeks[index];if(start>thisWeekStart&&!column.querySelector('.weekly-card'))column.classList.add('is-upcoming');});
    const viewMount=host.querySelector('.weekly-segments');
    if(viewMount){const selected=viewOptions.find(([key])=>key===state.view)||viewOptions[0];viewMount.outerHTML=`<div class="weekly-view-filter"><span>${tr('عرض الطلبات','Order view')}</span><div class="weekly-view-dropdown"><button type="button" class="weekly-view-trigger" aria-haspopup="listbox" aria-expanded="false" onclick="weeklyToggleViewMenu(event)"><span>${escW(selected[1])}</span><b>${fmtN(selected[2])}</b><svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 7 5 5 5-5"/></svg></button><div class="weekly-view-options" role="listbox" hidden>${viewOptions.map(([key,label,count])=>`<button type="button" role="option" aria-selected="${state.view===key}" class="${state.view===key?'is-selected':''}" onclick="weeklySelectView('${key}')"><span>${escW(label)}</span><b>${fmtN(count)}</b></button>`).join('')}</div></div></div>`;}
    const viewFilter=host.querySelector('.weekly-view-filter'),filters=host.querySelector('.weekly-filters');
    if(viewFilter&&filters)filters.prepend(viewFilter);
    const assigneeMount=host.querySelector('.weekly-assignee-filter');
    if(assigneeMount){
      const selected=staffOptions.find(option=>option.key===state.staff)||staffOptions[0];
      const label=assigneeMount.firstChild.textContent;
      const mount=document.createElement('div');mount.className='weekly-assignee-filter';
      mount.innerHTML=`<span id="weekly-assignee-label">${escW(label)}</span><div class="weekly-assignee-dropdown"><button id="weekly-assignee" type="button" class="weekly-assignee-trigger" value="${escW(state.staff)}" aria-labelledby="weekly-assignee-label weekly-assignee-value" aria-haspopup="listbox" aria-controls="weekly-assignee-options" aria-expanded="false"><span id="weekly-assignee-value">${escW(selected.name)}</span><svg class="weekly-assignee-chevron" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="m6 8 4 4 4-4"/></svg></button><div id="weekly-assignee-options" class="weekly-assignee-options" role="listbox" aria-labelledby="weekly-assignee-label" hidden>${staffOptions.map((option,i)=>`<button type="button" role="option" tabindex="-1" data-index="${i}" aria-selected="${state.staff===option.key}"><span>${escW(option.name)}</span><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m4 10 4 4 8-8"/></svg></button>`).join('')}</div></div>`;
      assigneeMount.replaceWith(mount);
      const trigger=mount.querySelector('.weekly-assignee-trigger');
      const options=[...mount.querySelectorAll('[role="option"]')];
      const open=(focus=false)=>{setViewMenu(false);setViewMenu(true,'assignee');if(focus)(options.find(option=>option.getAttribute('aria-selected')==='true')||options[0]).focus();};
      trigger.onclick=()=>{if(trigger.getAttribute('aria-expanded')==='true')setViewMenu(false,'assignee');else open();};
      trigger.onkeydown=event=>{if(['ArrowDown','ArrowUp'].includes(event.key)){event.preventDefault();open(true);}};
      options.forEach((option,index)=>{
        option.onclick=()=>{state.staff=staffOptions[index].key;render();el('weekly-assignee')?.focus();};
        option.onkeydown=event=>{
          let next;
          if(event.key==='ArrowDown')next=(index+1)%options.length;
          if(event.key==='ArrowUp')next=(index+options.length-1)%options.length;
          if(event.key==='Home')next=0;
          if(event.key==='End')next=options.length-1;
          if(next!==undefined){event.preventDefault();options[next].focus();}
          if(event.key==='Escape'){event.preventDefault();setViewMenu(false,'assignee');trigger.focus();}
          if(event.key==='Tab')setViewMenu(false,'assignee');
        };
      });
    }
    host.querySelector('.weekly-summary')?.remove();
    const pageTitle=host.querySelector('.weekly-top h1');if(pageTitle)pageTitle.textContent=`${tr('\u0644\u0648\u062d\u0629 \u0627\u0644\u0645\u062a\u0627\u0628\u0639\u0629','Follow-up board')}`;
    host.querySelectorAll('.weekly-counts').forEach(counts=>counts.remove());
    const previous=host.querySelector('.weekly-previous');
    if(previous){
      const count=previous.querySelector('header span');
      if(count)count.textContent=fmtN(visible(older,{view:false,week:false}).length);
      previous.querySelector('.weekly-old-cards')?.replaceWith(Object.assign(document.createElement('div'),{
        className:'weekly-month-groups',
        innerHTML:olderMonths.map(key=>{
          const [year,month]=key.split('-').map(Number);
          const monthRows=visible(older.filter(r=>r.arrival.getFullYear()===year&&r.arrival.getMonth()+1===month),{view:false,week:false});
          if(!monthRows.length)return '';
          const label=new Intl.DateTimeFormat(en()?'en-US':'ar-EG',{month:'long',year:'numeric'}).format(new Date(year,month-1,1));
          const weekStarts=[];
          const lastDay=new Date(year,month,0);
          for(let day=weekStart(new Date(year,month-1,1));day<=lastDay;day=new Date(day.getFullYear(),day.getMonth(),day.getDate()+7))weekStarts.push(day);
          const weekGroups=weekStarts.map((start,index)=>{
            const end=weekEnd(start);
            const weekRows=monthRows.filter(r=>isoDay(r.week)===isoDay(start));
            return `<section class="weekly-column weekly-previous-week"><header class="weekly-column-head"><div><strong dir="ltr">Bucket ${String.fromCharCode(65+index)}</strong><small>${dateLabel(start)} \u2013 ${dateLabel(end)}</small></div><b>${bucketCount(weekRows.length)}</b></header><div class="weekly-cards">${weekRows.length?weekRows.map(card).join(''):`<p class="weekly-empty">${tr('\u0644\u0627 \u062a\u0648\u062c\u062f \u0637\u0644\u0628\u0627\u062a \u062a\u062d\u062a\u0627\u062c \u0645\u062a\u0627\u0628\u0639\u0629','No orders need follow-up')}.</p>`}</div></section>`;
          }).join('');
          return `<details class="weekly-old-month" data-month="${key}"${openMonths.has(key)?' open':''}><summary><span>${escW(label)}</span><b>${fmtN(monthRows.length)}</b></summary><div class="weekly-month-weeks weekly-grid">${weekGroups}</div></details>`;
        }).join('')
      }));
    }
    if(!host.querySelector('.weekly-month-weeks .weekly-card'))host.querySelector('.weekly-previous')?.remove();
    host.querySelectorAll('.weekly-grid').forEach(grid=>{
      const columns=[...grid.children].filter(node=>node.classList.contains('weekly-column'));
      const counts=columns.map(column=>column.querySelectorAll('.weekly-card').length);
      const highest=Math.max(0,...counts);
      columns.forEach((column,index)=>column.classList.toggle('is-busiest',grid.classList.contains('weekly-month-weeks')&&highest>0&&counts[index]===highest));
      if(!grid.classList.contains('weekly-month-weeks')){
        grid.style.setProperty('--weekly-columns',Math.max(1,columns.length));
        return;
      }
      const empty=columns.filter(column=>!column.querySelector('.weekly-card'));
      grid.style.setProperty('--weekly-columns',Math.max(1,columns.length-empty.length));
      const monthFrame=grid.closest('.weekly-old-month');
      if(monthFrame){
        monthFrame.style.width=`${Math.max(1,columns.length-empty.length)*370+8}px`;
        monthFrame.classList.toggle('has-many-buckets',columns.length-empty.length>=3);
      }
      if(empty.length){
        const strip=document.createElement('div');strip.className='weekly-empty-weeks';
        strip.setAttribute('aria-label',tr('Buckets بدون طلبات مطابقة','Buckets without matching orders'));
        empty.forEach(column=>{column.classList.add('is-empty-week');strip.append(column);});
        const summary=grid.closest('.weekly-old-month')?.querySelector(':scope > summary');
        if(summary)summary.querySelector('span')?.after(strip);
        else grid.prepend(strip);
      }
    });
    host.querySelectorAll('.weekly-old-month').forEach(month=>{
      month.addEventListener('toggle',fitWeekLists);
      month.querySelector(':scope > summary')?.addEventListener('click',event=>{event.preventDefault();animateMonth(month);});
    });
    const stickyHeader=document.createElement('header');
    stickyHeader.className='weekly-sticky-header';
    const title=host.querySelector('.weekly-top'),filterBar=host.querySelector('.weekly-filters');
    if(title&&filterBar){title.before(stickyHeader);stickyHeader.append(title,filterBar);}
    const headerIcon=paths=>`<svg class="weekly-heading-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
    const icons={
      bucket:'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4M8 14h3M8 17h6"/>',
      view:'<path d="M4 5h16M7 12h10M10 19h4"/>',
      assignee:'<circle cx="12" cy="8" r="3.5"/><path d="M5 21v-2a7 7 0 0 1 14 0v2"/>',
      review:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
      previous:'<path d="M3 11a9 9 0 1 1 2.5 7M3 4v7h7M12 7v5l3 2"/>'
    };
    const decorate=(selector,key)=>host.querySelectorAll(selector).forEach(node=>{node.insertAdjacentHTML('afterbegin',headerIcon(icons[key]));node.classList.add('weekly-icon-label');});
    decorate('.weekly-column-head>div>strong','bucket');
    decorate('.weekly-view-filter>span','view');
    decorate('#weekly-assignee-label','assignee');
    decorate('.weekly-toggle','review');
    decorate('.weekly-previous>header>strong','previous');
    fitWeekLists();
    requestAnimationFrame(()=>host.querySelectorAll('.weekly-cards').forEach((list,index)=>{list.scrollTop=scrollPositions[index]||0;list.onscroll?.();}));
  }
  window.weeklyCancelDecision=async(id,decision)=>{
    if(!isAdmin()||!['approve','reject'].includes(decision))return;
    const row=makeRows().find(row=>String(row.order._id)===String(id));
    if(!row?.cancelPending)return;
    const index=_shopifyOrders.findIndex(order=>String(order._id)===String(id));
    if(index<0)_shopifyOrders.unshift(row.order);else _shopifyOrders[index]=row.order;
    if(decision==='approve')await approveShopifyCancelRequest(String(id));
    else await rejectShopifyCancelRequest(String(id));
  };
  window.weeklyStartFollowup=id=>{
    if(!hasPerm('complaints'))return;
    const row=makeRows().find(r=>String(r.order._id)===String(id));
    if(!row||row.fu)return;
    const index=_shopifyOrders.findIndex(order=>String(order._id)===String(id));
    if(index<0)_shopifyOrders.unshift(row.order);else _shopifyOrders[index]=row.order;
    convertShopifyOrderToFollowUp(String(id));
  };
  window.weeklyOpen=id=>{const row=makeRows().find(r=>String(r.order._id)===String(id));if(!row)return;const ix=_shopifyOrders.findIndex(o=>String(o._id)===String(row.order._id));if(ix<0)_shopifyOrders.unshift(row.order);else _shopifyOrders[ix]=row.order;openSpOrderPeek(row.order._id);};
  let contextMenu;
  const closeContextMenu=()=>{if(!contextMenu)return;const closing=contextMenu;contextMenu=null;closing.classList.add('is-closing');setTimeout(()=>closing.remove(),130);};
  window.weeklyContextMenu=(event,id)=>{
    event.preventDefault();event.stopPropagation();
    const row=makeRows().find(r=>String(r.order._id)===String(id));
    if(!row)return;
    const order=row.order, orderId=String(order._id);
    const index=_shopifyOrders.findIndex(o=>String(o._id)===orderId);
    if(index<0)_shopifyOrders.unshift(order);else _shopifyOrders[index]=order;
    const actions=[];
    const phone=typeof _spPhone==='function'?_spPhone(order):'';
    const vrobo=phone&&typeof _spVroboChatUrl==='function'?_spVroboChatUrl(phone):'';
    if(vrobo)actions.push({label:tr('تواصل مع العميل','Contact customer'),icon:'contact',run:()=>window.open(vrobo,'_blank','noopener,noreferrer')});
    if(order.status==='pending'&&!order.cancelled&&hasPerm('shopify-orders'))actions.push({label:tr('تأجيل التواصل','Call later'),icon:'phone',run:()=>openSpConfirmDeferral(orderId)});
    if(hasPerm('complaints'))actions.push({label:tr('إضافة متابعة','Add follow-up'),icon:'note',run:()=>convertShopifyOrderToFollowUp(orderId)});
    if(!order.cancelled&&canActOnShopifyCancel()&&_spCancelReqState(order)!=='req')actions.push({label:shopifyCancelMenuLabel(),icon:'cancel',danger:true,run:()=>cancelShopifyOrder(orderId)});
    if(!actions.length)return;
    closeContextMenu();contextMenu=document.createElement('div');contextMenu.className='weekly-context-menu';
    contextMenu.setAttribute('role','menu');
    const iconPaths={phone:'<path d="M21 16.5v3a2 2 0 0 1-2.2 2A19 19 0 0 1 2.5 5.2 2 2 0 0 1 4.5 3h3l1.4 5-2.1 2.1a15 15 0 0 0 7.1 7.1L16 15z"/><circle cx="18" cy="6" r="4"/><path d="M18 4v2l1.5 1"/>',note:'<path d="M4 4h16v13H7l-3 3z"/><path d="M8 9h8M8 12h6"/>',cancel:'<path d="m6 6 12 12M18 6 6 18"/>',contact:'<path d="M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8v.5z"/><path d="M8 10h8M8 14h5"/>'};
    contextMenu.innerHTML=actions.map((action,i)=>`${action.danger&&i?'<hr>':''}<button type="button" role="menuitem" class="${action.danger?'is-danger':''}"><svg class="weekly-menu-icon" viewBox="0 0 24 24" aria-hidden="true">${iconPaths[action.icon]||''}</svg><span>${escW(action.label)}</span></button>`).join('');
    const x=Math.min(event.clientX,innerWidth-210),y=Math.min(event.clientY,innerHeight-actions.length*42-16);
    contextMenu.style.left=`${Math.max(8,x)}px`;contextMenu.style.top=`${Math.max(8,y)}px`;
    contextMenu.querySelectorAll('button').forEach((button,i)=>button.onclick=()=>{const selected=actions[i];closeContextMenu();selected.run();});
    document.body.appendChild(contextMenu);
  };
  window.weeklyView=view=>{state.view=view;render();}; window.weeklyFilter=(key,value)=>{state[key]=value;render();};
  const reducedMotion=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
  async function animateMonth(month) {
    const opening=month._targetOpen===undefined?!month.open:!month._targetOpen;
    month._targetOpen=opening;
    const start=month.getBoundingClientRect().height;
    month._expandAnimation?.cancel();
    if(reducedMotion()||!month.animate){month.open=opening;month._targetOpen=undefined;return;}
    month.style.height=`${start}px`;month.style.overflow='hidden';
    month.open=true;
    fitWeekLists();
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    if(month._targetOpen!==opening||!month.isConnected)return;
    const summary=month.querySelector(':scope > summary');
    const end=opening?month.scrollHeight:summary.getBoundingClientRect().height+2;
    const animation=month.animate([{height:`${start}px`},{height:`${end}px`}],{duration:220,easing:'cubic-bezier(.2,.7,.25,1)',fill:'forwards'});
    month._expandAnimation=animation;
    try{await animation.finished;}catch(_){return;}
    if(month._expandAnimation!==animation)return;
    month.open=opening;month.style.removeProperty('height');month.style.removeProperty('overflow');
    animation.cancel();month._expandAnimation=null;month._targetOpen=undefined;
    fitWeekLists();
  }
  function setViewMenu(open,kind='view') {
    const trigger=el('weekly-board')?.querySelector(`.weekly-${kind}-trigger`),menu=trigger?.parentElement.querySelector(`.weekly-${kind}-options`);
    if(!menu||trigger.getAttribute('aria-expanded')===String(open))return;
    const opacity=menu.hidden?0:getComputedStyle(menu).opacity;
    menu._animation?.cancel();trigger.setAttribute('aria-expanded',String(open));
    if(reducedMotion()||!menu.animate){menu.hidden=!open;return;}
    menu.hidden=false;
    const animation=menu.animate([{opacity,transform:`translateY(${open?-4:0}px)`},{opacity:open?1:0,transform:`translateY(${open?0:-4}px)`}],{duration:open?160:120,easing:'ease-out',fill:'forwards'});
    menu._animation=animation;
    animation.finished.then(()=>{if(menu._animation!==animation)return;menu.hidden=!open;animation.cancel();menu._animation=null;}).catch(()=>{});
  }
  window.weeklyToggleViewMenu=event=>{event.stopPropagation();setViewMenu(false,'assignee');setViewMenu(event.currentTarget.getAttribute('aria-expanded')!=='true');};
  window.weeklySelectView=view=>{state.view=view;render();};
  let pendingLoad=null;
  window.loadWeeklyFollowup=retry=>{
    if(pendingLoad)return pendingLoad;
    const host=el('weekly-board'); if(!host)return;
    state.loading=true;host.setAttribute('aria-busy','true');host.classList.add('is-loading-board');
    const finishRefresh=typeof _headerRefresh!=='undefined'?_headerRefresh.begin():()=>{};
    if(!state.loaded) {host.innerHTML=`<div class="weekly-loading" aria-busy="true"><div class="weekly-loading-head"><i></i></div><div class="weekly-loading-tools"><i></i><i></i><i></i></div><div class="weekly-grid">${Array.from({length:5},()=>'<section class="weekly-column weekly-skeleton"><i class="sk-week"></i><i class="sk-date"></i><i class="sk-bar"></i><div class="sk-card"><i></i><i></i><i></i></div><div class="sk-card"><i></i><i></i><i></i></div><div class="sk-card"><i></i><i></i><i></i></div></section>').join('')}</div></div>`;}
    else {
      const status=document.createElement('span');status.className='weekly-refresh-status';status.setAttribute('role','status');
      status.textContent=tr('جارٍ تحديث اللوحة…','Updating board…');host.prepend(status);
    }
    pendingLoad=(async()=>{
    try{const [orders,followups]=await Promise.all([api('/shopify/orders'),_readFollowUps()]); if(!Array.isArray(orders)||!Array.isArray(followups))throw new Error('Invalid response');state.orders=orders;state.followups=followups;
      // The standard order peek reads this shared list with _spFuFetchedAt from _readFollowUps.
      // Publish the same complete snapshot instead of marking an older list as fresh.
      if(typeof followUps!=='undefined')followUps=followups;
      state.loaded=true;
      state.error='';}
    catch(error){state.error=tr('تعذر تحديث البيانات','Could not refresh data')+': '+(error.message||'');}
    finally{
      state.loading=false;render();
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      host.setAttribute('aria-busy','false');host.classList.remove('is-loading-board');
      host.querySelector('.weekly-refresh-status')?.remove();finishRefresh();pendingLoad=null;
    }
    })();
    return pendingLoad;
  };
  window.renderWeeklyFollowup=render;
  window.weeklyFollowupSaved=doc=>{
    if(!doc?._id)return;
    const index=state.followups.findIndex(row=>String(row._id)===String(doc._id));
    if(index<0)state.followups.push(doc);else state.followups[index]=doc;
    if(el('weekly-board')?.getClientRects().length)render();
  };
  window.addEventListener('resize',fitWeekLists);
  // Refresh only the small time labels while this tab is visible; no network or full redraw.
  setInterval(()=>{
    const host=el('weekly-board');
    if(document.hidden||!host?.getClientRects().length)return;
    host.querySelectorAll('[data-comment-at]').forEach(time=>{time.textContent=relativeCommentTime(time.dataset.commentAt);});
  },60000);
  document.addEventListener('click',e=>{if(contextMenu&&!contextMenu.contains(e.target))closeContextMenu();});
  document.addEventListener('click',e=>{if(!e.target.closest('.weekly-view-dropdown'))setViewMenu(false);if(!e.target.closest('.weekly-assignee-dropdown'))setViewMenu(false,'assignee');});
  document.addEventListener('keydown',e=>{if(e.key==='Escape'){setViewMenu(false);setViewMenu(false,'assignee');}});
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&contextMenu)closeContextMenu();});
})();
