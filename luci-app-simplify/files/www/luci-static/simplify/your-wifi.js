'use strict';
// Shared by the LuCI console and the in-memory prototype. The injected
// service owns the account, router binding and registration state.
const YourWifi=(()=>{
  const $=id=>document.getElementById(id);
  const h=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
  const providers=['Google','Facebook','Apple','WeChat'];
  const ranges=[['today','Today'],['week','Last 7 days'],['month','This month']];
  const num=(n,d=2)=>Number.isFinite(n)?n.toLocaleString('en-GB',{minimumFractionDigits:d,maximumFractionDigits:d}):'—';
  const volume=mb=>Number.isFinite(mb)?(mb>=1000?num(mb/1000)+' GB':num(mb,0)+' MB'):'—';
  const money=(v,unit)=>Number.isFinite(v)&&unit?h(unit)+' '+num(v):'—';
  const button=(a,t,css='btn')=>`<button type="button" class="${css}" data-yw="${a}" id="yw-${a}">${t}</button>`;
  const reportTime=(at,tz,fmt)=>new Intl.DateTimeFormat('en-GB',{timeZone:tz,...fmt}).format(at);
  const stamp=(at,tz)=>reportTime(at,tz,{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
  const bandNames=n=>n.bands.map(b=>h(b.replace('GHz',' GHz'))).join(' · ');
  // Bucket by calendar date in the router time zone, regardless of the browser's location.
  function activity(data,period,network){
    const tz=data.router.timezone;
    const cal=new Intl.DateTimeFormat('en-GB',{timeZone:tz,year:'numeric',month:'numeric',day:'numeric',hour:'numeric',hourCycle:'h23'});
    const local=at=>{
      const parts=Object.fromEntries(cal.formatToParts(at).map(p=>[p.type,Number(p.value)]));
      return {day:Date.UTC(parts.year,parts.month-1,parts.day)/86400000,hour:parts.hour,date:parts.day};
    };
    const today=local(data.updatedAt),days=period==='today'?1:period==='week'?7:today.date;
    const start=today.day-days+1,ids=new Set(data.networks.map(n=>n.hotspotId));
    const seen=new Set(),items=[],hourly=days===1;
    const buckets=Array.from({length:hourly?24:days},(_,i)=>({
      label:hourly?String(i).padStart(2,'0')+':00':reportTime((start+i)*86400000,'UTC',{day:'numeric',month:'short'}),
      mb:0,earned:0,pending:0
    }));
    const totals={mb:0,earned:0,pending:0};
    for(const row of data.transactions){
      if(!ids.has(row.hotspotId)||!row.id||seen.has(row.id)||!Number.isFinite(row.at)||row.at>data.updatedAt)continue;
      seen.add(row.id);
      if(network&&row.hotspotId!==network)continue;
      const when=local(row.at);
      if(when.day<start)continue;
      const bucket=buckets[hourly?when.hour:when.day-start];
      if(!bucket)continue;
      items.push(row);
      for(const out of [totals,bucket]){
        out.mb=Number.isFinite(out.mb)&&Number.isFinite(row.mb)?out.mb+row.mb:null;
        const key=row.status==='Completed'?'earned':row.status==='Pending'?'pending':null;
        if(key)out[key]=Number.isFinite(row.earnings)&&Number.isFinite(out[key])?out[key]+Math.round(row.earnings*100):null;
      }
    }
    items.sort((a,b)=>b.at-a.at);
    return {buckets,items,totals,hasHistory:seen.size>0};
  }
  let session;
  function destroy(){session?.destroy();session=null}
  function mount(options){
    destroy();
    const {root,icon,request,assets,toast,go,setup,onSignout}=options;
    const abort=new AbortController(),signal=abort.signal;
    let seq=0,state,report,dialog,tab='overview',period='month',network='',metric='mb',page=0,asked=false;
    // Only the static prototype supplies an isolated, disposable sample dashboard.
    let example=null;
    const safe=async(a,p={})=>{
      const call=example&&['hostState','hostReport','hostPolicy'].includes(a)?example:request;
      try{return await call(a,p)||{ok:false}}catch{return {ok:false}}
    };
    const close=()=>{if(dialog){const d=dialog;dialog=null;d.close();d.remove()}};
    const clear=()=>{example=null;report=null;state=null;network='';period='month';page=0;tab='overview';metric='mb';close();if(root)root.replaceChildren()};
    const ui={destroy(){abort.abort();seq++;close();report=state=example=null},toolbar,refresh:()=>refresh(false),portal};
    session=ui;
    const alive=()=>!signal.aborted&&session===ui;
    function popup(title,content,kind=''){
      if(!dialog){
        const d=dialog=document.createElement('dialog');
        d.setAttribute('aria-labelledby','yw-title');
        document.body.append(d);
        d.addEventListener('close',()=>{if(d===dialog)dialog=null;d.remove()},{once:true});
      }
      dialog.className='yw-dialog '+kind;
      dialog.innerHTML=`<header class="spread"><h2 id="yw-title">${h(title)}</h2><button class="iconbtn" type="button" aria-label="Close" data-yw="close">${icon('x')}</button></header>${content}<div id="yw-alert" role="alert"></div>`;
      if(!dialog.open)dialog.showModal();
      dialog.scrollTop=0;
      return dialog;
    }
    function toolbar(){
      const place=$('host-account');
      if(!place)return;
      const a=state?.account;
      place.innerHTML=a?`<button type="button" class="yw-user" data-yw="account" aria-haspopup="dialog" aria-label="Smarter WiFi account, ${h(a.name)}"><span class="yw-avatar">${h(a.name.slice(0,1))}</span><span>${h(a.name)}</span>${icon('chevron-down',15)}</button>`:
        `<button type="button" class="yw-sigin" data-yw="signin" aria-haspopup="dialog" aria-label="Sign in to Smarter WiFi">${icon('user')}<span>Sign in</span></button>`;
    }
    function account(){
      const a=state.account;
      popup('Smarter WiFi account',`<p class="yw-person"><strong>${h(a.name)}</strong><br>${h(a.provider)} · Sample account</p>
        <p class="muted">Signing out of Smarter WiFi keeps this router’s administrator session open.</p>
        <div class="yw-actions">${button('logout','Sign out of Smarter WiFi')}${button('home','Your Smarter WiFi','btn primary')}</div>`);
    }
    function signin(){
      const title='Sign in to Smarter WiFi';
      const d=popup(title,`<span class="mark yw-mark" role="img" aria-label="Simplify"></span>
        <p>Set up your networks, check your GIGA balance and track usage and earnings on this router.</p>
        <div class="yw-social">${providers.map(n=>`<button type="button" data-provider="${n}"><img alt="" src="${assets}${n.toLowerCase()}.svg">Continue with ${n}</button>`).join('')}</div>
        <small>Mock sign-in · Each provider opens a different sample account. No real account is used.</small>`,'yw-auth');
      d.querySelectorAll('[data-provider]').forEach(b=>b.onclick=()=>login(b.dataset.provider,false));
    }
    function register(provider){
      const d=popup('Create your account',`<p>Continue with ${h(provider)} using a sample profile.</p>
        <label class="yw-consent"><input id="yw-accept" type="checkbox">Register this sample Smarter WiFi account</label>
        <p>Verify your mobile number</p><strong>+60 1X ··· 0186</strong>
        <small>Choose how to receive the sample code. No message will be sent.</small>
        <div class="yw-actions">${button('sms','SMS')+button('whatsapp','WhatsApp','btn primary')}</div>`);
      for(const method of ['sms','whatsapp'])d.querySelector('#yw-'+method).onclick=()=>{
        if(!$('yw-accept').checked){$('yw-alert').textContent='Confirm the sample registration to continue.';return}
        const form=popup('Verify your mobile',`<form class="yw-stack"><p>Sample ${method==='sms'?'SMS':'WhatsApp'} code · <strong id="yw-demo-code">246810</strong></p>
          <label>Mobile verification code<input required id="yw-code" inputmode="numeric" maxlength="6" autocomplete="off" placeholder="6 digits"></label>
          <div class="yw-actions">${button('resend','Resend sample code','link')}<button type="submit" class="btn primary" id="yw-verify">Verify mobile</button></div></form>`);
        $('yw-resend').onclick=()=>{$('yw-demo-code').textContent='135790';$('yw-code').value='';$('yw-code').focus()};
        form.querySelector('form').onsubmit=e=>{
          e.preventDefault();
          if($('yw-code').value!==$('yw-demo-code').textContent){$('yw-alert').textContent='Use the sample code shown above.';return}
          login(provider,true);
        };
        $('yw-code').focus();
      };
    }
    async function login(provider,newUser){
      const d=dialog;
      if(!d||d.dataset.pending)return;
      d.dataset.pending='1';const id=++seq;
      d.querySelectorAll('button').forEach(b=>b.disabled=true);
      d.oncancel=e=>e.preventDefault();
      const result=await safe('hostLogin',{provider,newUser,registered:newUser});
      if(!alive()||id!==seq)return;
      delete d.dataset.pending;
      d.oncancel=null;d.querySelectorAll('button').forEach(b=>b.disabled=false);
      if(!result.ok){
        if(!newUser&&result.error==='registration_required')return register(provider);
        if(d===dialog)$('yw-alert').textContent='Sign-in failed. Check your connection and try again.';
        return;
      }
      clear();state=result;toolbar();
      if(root)await refresh(false);
      else go('host');
    }
    async function logout(switching=false){
      const id=++seq;
      const result=await safe('hostLogout');
      if(!alive()||id!==seq)return;
      if(!result.ok){clear();toolbar();render();toast('Could not confirm sign-out. Check the router connection.');return}
      clear();state=result;toolbar();
      if(root)render();
      onSignout?.();
      if(switching)signin();
      else toast('Signed out of Smarter WiFi');
    }
    // Render the local mock of the hosted flow in the same page, so a browser
    // cannot block it as a popup. The service consumes the ticket exactly once.
    function portal(ticket){
      const d=document.createElement('dialog');
      d.className='sw-portal';d.setAttribute('aria-label','Simplify setup');
      d.innerHTML='<div class="portal"></div><button type="button" class="btn" id="portal-return">Return to Wi-Fi settings</button>';
      document.body.append(d);
      const resume=document.createElement('button');
      resume.type='button';resume.id='portal-continue';resume.className='btn primary';
      resume.textContent='Continue setup';resume.hidden=true;
      $('reg-cancel').before(resume);
      d.querySelector('#portal-return').onclick=()=>d.close();
      d.onclose=()=>resume.hidden=false;
      resume.onclick=()=>{resume.hidden=true;d.showModal()};
      d.showModal();
      const host=d.querySelector('.portal');
      host.textContent='Opening setup…';
      (async()=>{
        const who=await safe('hostState');
        if(!alive()||!d.isConnected)return;
        if(!who.ok||!who.account||who.state==='foreign'){host.textContent='Return to Your Smarter WiFi to sign in again.';return}
        await DemoPortal.mount(host,()=>safe('mockDetails',{ticket}),
          body=>safe(body.mode?'mockCreate':'mockSignIn',body),who.account);
      })().catch(()=>{host.textContent='Return to Your Smarter WiFi to resume setup.'});
      return d;
    }
    const context=()=>`<p class="yw-model">${icon('router',18)}${h(state.router.name)} <span>·</span> ${h(state.router.model)}</p>`;
    function render(){
      if(!root||!alive())return;
      if(!state?.ok){
        root.innerHTML=`<header class="hero"><h1>Your Smarter WiFi</h1></header><div class="card yw-stack"><h2>Smarter WiFi unavailable</h2><p>${state?.error==='gateway_disabled'?'The gateway is disabled on this router.':'Check the router connection and try again.'} You can still manage your local Wi-Fi.</p><div class="yw-actions">${button('wifi','Wi-Fi settings')+button('retry','Retry','btn primary')}</div></div>`;
        return;
      }
      const done=state.state==='completed';
      root.innerHTML=`<header class="hero spread"><div><h1>Your Smarter WiFi</h1>${context()}</div>
        ${done?button('manage','Manage Smarter WiFi','btn primary'):'<span class="pill">'+icon('flask-conical',16)+' Mock mode</span>'}</header>
        ${done?dashboard():intro()}`;
      if($('yw-bars'))highlight(Number($('yw-bars').dataset.peak));
    }
    function intro(){
      const choices={
        signedOut:['Sign in to get started','Create a network for this router or sign in to see your GIGA balance, activity and earnings.','signin','Sign in to Smarter WiFi'],
        idle:['Share your Wi-Fi','Choose Public or Private access, then Free or Paid pricing. Select your bands and review the new Wi-Fi details before applying.','create','Create Smarter WiFi'],
        starting:['Finish setting up','Continue preparing this router. Your Wi-Fi settings are unchanged.','continue','Continue setup'],
        awaiting:['Setup in progress',state.canContinue?'Continue this setup and choose the networks to share.':'Check the progress of your submitted setup. Your Wi-Fi settings are unchanged.','continue','Continue setup'],
        pending:['Your settings are ready','Review the new network names and save the passwords before applying them to this router.','review','Review changes'],
        applying:['Confirm your connection','Return to Wi-Fi settings to confirm the changes before OpenWrt restores your previous settings.','wifi','Check connection'],
        foreign:['Sign in as the owner','This router belongs to another Smarter WiFi account. Switch to the account used during setup.','switch','Switch account']
      };
      const [title,copy,id,action]=choices[state.state]||['Setup needs attention','Contact Simplify to recover the existing registration. Your local Wi-Fi settings are still available.','help','Get help'];
      const steps=[['wifi','Choose your networks','Use one Wi-Fi name or a separate name for each available band.'],['shield-check','Manage access','Public welcomes nearby Smarter WiFi users. Private lets you approve users by name.'],['chart-area','Track hosting','After Keep changes, open Overview for GIGA balance, data usage and earnings. Select a transaction for details.']];
      return `<div class="yw-stack">
        <section class="card yw-intro"><div><div class="eyebrow">Smarter WiFi</div>
          <h2>${title}</h2><p>${copy}</p>
          <div class="yw-actions">${button(id,action,'btn primary')}${id==='switch'?button('help','Get help','link'):id==='create'&&options.previewHost?button('preview','Explore sample dashboard','btn'):button('manual','Wi-Fi settings','link')}</div></div>
          <div class="yw-art" aria-hidden="true"><span></span>${state.router.model.includes('Thunderbird')?`<img src="${assets}thunderbird-5g.webp" alt="">`:icon('router',96)}</div>
        </section>
        ${['idle','signedOut'].includes(state.state)?`<div class="yw-cards">${steps.map(([g,t,v])=>`<section class="card yw-feature">${icon(g,26)}<h3>${t}</h3><p>${v}</p></section>`).join('')}</div>`:''}
        <p class="yw-note">${icon('info',16)} Sample accounts and hosting data. ${options.preview?'This demo leaves your router unchanged. Reloading resets the demo.':'Save & Apply changes the Wi-Fi settings on this router.'}</p>
      </div>`;
    }
    const cents=(value,currency)=>Number.isFinite(value)?money(value/100,currency):'—';
    const unit=()=>state.networks.find(n=>n.hotspotId===network)?.currency||state.networks[0]?.currency;
    const networkName=id=>state.networks.find(n=>n.hotspotId===id)?.ssid||'—';
    const rows=()=>activity(report,period,network);
    const tile=(glyph,title,value,caption)=>`<section class="card yw-metric"><h3>${icon(glyph,20)}${title}</h3><strong>${value}</strong><small>${caption}</small></section>`;
    function dashboard(){
      const nets=state.networks;
      const tabs=(example?`<div class="yw-example"><span><strong>Sample dashboard</strong> · Explore management and reports without changing Wi-Fi. Edits reset on exit.</span>${button('exit-preview','Exit preview','btn')}</div>`:'')+
        `<div class="yw-views"><nav aria-label="Hosting views">${[['overview','Overview'],['transactions','Transactions']].map(([key,t])=>`<button type="button" data-yw="${key}" ${tab===key?'aria-current="page"':''}>${t}</button>`).join('')}</nav><small>${icon('flask-conical',16)} Sample data</small></div>`;
      const filters=`<div class="yw-filters">${Segments.group('yw-period','Period',ranges,period)}
        ${nets.length>1?`<select id="yw-network" aria-label="Filter by network"><option value="">All networks</option>${nets.map(n=>`<option value="${h(n.hotspotId)}" ${network===n.hotspotId?'selected':''}>${h(n.ssid)}</option>`).join('')}</select>`:''}</div>`;
      if(!report)return tabs+`<div class="card yw-stack"><h2>Couldn’t load activity</h2><p>Check your connection and try again.</p><div>${button('retry','Retry')}</div></div>`;
      const {totals,buckets,items,hasHistory}=rows(),tz=report.router.timezone;
      const t=ranges.find(a=>a[0]===period)[1];
      const shared=report.scope==='account';
      const metrics=`<div class="yw-cards">
        ${tile('gauge',shared?'Account GIGA balance':'GIGA balance',num(report.balance),shared?'Shared across routers':Number.isFinite(report.balance)?'Updated '+stamp(report.updatedAt,tz):'Balance unavailable')}
        ${tile('activity','Data usage',volume(totals.mb),t+' · '+items.length+(items.length===1?' session':' sessions'))}
        ${tile('chart-area','Earnings',cents(totals.earned,unit()),totals.pending?cents(totals.pending,unit())+' pending':t+' · Completed')}
      </div>`;
      return tabs+`<div class="yw-stack">${filters}
        ${tab==='overview'?metrics+(items.length?chart(buckets):'')+networks():''}
        ${transactions(items,hasHistory)}<p class="yw-note">${icon('clock-3',16)} Times shown in ${h(tz.replaceAll('_',' '))}. Activity includes only this router’s Smarter WiFi networks.</p></div>`;
    }
    function networks(){
      return `<section class="card yw-networks"><h2>Your networks</h2>${state.networks.map((n,i)=>`<div class="yw-network">
        ${icon('wifi',24)}<div><strong>${h(n.ssid)}</strong><small>${bandNames(n)} · ${h(n.access)} · ${h(n.pricing)}${n.pricing==='Paid'?' · '+money(n.price,n.currency):''}</small></div>
        <span class="pill"><i class="dot"></i> Registered</span><button type="button" class="link" data-yw="policy" data-i="${i}">Edit</button></div>`).join('')||'<p>Details for this older registration are unavailable. Use your Simplify account to manage it.</p>'}</section>`;
    }
    function chart(buckets){
      const max=Math.max(1,...buckets.map(b=>b[metric]||0)),peak=buckets.reduce((m,b,i)=>b[metric]>=buckets[m][metric]?i:m,0);
      return `<section class="card yw-chart"><div class="spread"><h2>Hosting activity</h2>${Segments.group('yw-metric','Chart metric',[['mb','Data usage'],['earned','Earnings']],metric)}</div>
        <div class="yw-highlight" id="yw-readout" aria-live="polite"></div>
        <div id="yw-bars" data-peak="${peak}" aria-label="Daily or hourly activity">${buckets.map((b,i)=>`<button type="button" data-yw="bar" data-i="${i}" aria-label="${b.label}, ${volume(b.mb)}, ${cents(b.earned,unit())}"><span style="height:${Math.max(1,(b[metric]||0)*100/max)}%"></span></button>`).join('')}</div>
        <div class="yw-axis">${[0,1,2,3].map(i=>`<span>${buckets[Math.round((buckets.length-1)*i/3)].label}</span>`).join('')}</div></section>`;
    }
    function highlight(i){
      const b=rows().buckets[i];
      if(!b)return;
      $('yw-readout').textContent=b.label+'   ·   '+volume(b.mb)+'   ·   '+cents(b.earned,unit());
      $('yw-bars').querySelectorAll('button').forEach((el,j)=>el.setAttribute('aria-pressed',String(i===j)));
    }
    function transactions(items,hasHistory){
      const recent=tab==='overview',start=recent?0:page*10;
      const visible=items.slice(start,start+(recent?4:10));
      return `<section class="card yw-records"><div class="spread"><h2>${recent?'Recent transactions':'Transactions'}</h2>${recent?button('transactions','View all transactions','link'):`<small>${items.length} total</small>`}</div>
        ${items.length?`<div class="yw-thead"><span>Network and time</span><span>Data</span><span>GIGA</span><span>Earnings</span><span>Status</span></div>
          ${visible.map((a,i)=>`<button type="button" class="yw-tx" data-yw="detail" data-i="${start+i}"><span>${h(networkName(a.hotspotId))}<small>${stamp(a.at,report.router.timezone)}</small></span>
            <span>${volume(a.mb)}</span><span>${a.giga>0?'+':''}${num(a.giga)}</span>
            <span>${money(a.earnings,a.currency)}</span><span class="yw-status"><i class="dot ${a.status==='Pending'?'pending':''}"></i>${h(a.status)}</span></button>`).join('')}`:
          `<p class="yw-empty">${hasHistory?'No activity for this period':'No transactions yet'}</p>`}
        ${!recent&&items.length>10?`<div class="yw-pager"><button class="btn" data-yw="prev" ${!page?'disabled':''}>Previous</button><small>${page+1} of ${Math.ceil(items.length/10)}</small><button class="btn" data-yw="next" ${start+10>=items.length?'disabled':''}>Next</button></div>`:''}</section>`;
    }
    function detail(i){
      const row=rows().items[i];
      if(!row)return;
      const fields=[['Transaction reference',row.id],['Date and time',reportTime(row.at,report.router.timezone,{dateStyle:'medium',timeStyle:'short'})],['Network',networkName(row.hotspotId)],['Type',row.type],['Status',row.status],['Data used',volume(row.mb)],['GIGA change',(row.giga>0?'+':'')+num(row.giga)],['Earnings',money(row.earnings,row.currency)]];
      popup('Transaction details',`<dl class="yw-facts">${fields.map(([k,v])=>`<div><dt>${k}</dt><dd>${h(v)}</dd></div>`).join('')}</dl><small>Sample transaction · ${h(report.router.timezone)}</small>`);
    }
    function manage(){
      popup('Manage Smarter WiFi',`<div class="yw-stack">${context()}
        ${state.networks.map((n,i)=>`<button type="button" class="yw-list" data-yw="policy" data-i="${i}">${icon('wifi',22)}<span>${h(n.ssid)}<small>${bandNames(n)} · ${h(n.access)} · ${h(n.pricing)}</small></span>${icon('pencil',16)}</button>`).join('')}
        <small>Select a network to change access or pricing. Choose Private to add or remove approved users.</small>
        ${example?'':'<div>'+button('wifi','Wi-Fi settings')+'</div>'}</div>`);
    }
    function policy(i){
      const n=state.networks[i];
      if(!n)return;
      const approved=[...n.approved];
      const d=popup('Edit network',`<div class="yw-stack"><div><strong>${h(n.ssid)}</strong><small>${bandNames(n)}</small></div>
        ${Segments.field('yw-access','Who can connect?',[['Public','Public'],['Private','Private']],n.access)}
        <small id="yw-explain"></small><div id="yw-members"><label>Approved users</label><div id="yw-list"></div>
          <form class="yw-add"><input id="yw-name" autocomplete="off" maxlength="48" placeholder="Sample name" aria-label="Sample user name"><button class="btn" type="submit">Add</button></form></div>
        ${Segments.field('yw-price','Pricing',[['Free','Free'],['Paid','Paid']],n.pricing)}
        <small id="yw-rate"></small><small>Sample policy only. Your local Wi-Fi settings stay unchanged.</small>
        <div class="yw-actions">${button('close','Cancel')+button('save-policy','Save changes','btn primary')}</div></div>`);
      const update=()=>{
        const priv=$('yw-access').value==='Private';
        $('yw-members').hidden=!priv;
        $('yw-explain').textContent=priv?'Only users you approve in advance can connect.':'Nearby users can connect with One Touch Connect. Choose Private to manage approved users.'+(approved.length?' Saving Public clears the approved list.':'');
        $('yw-rate').textContent=$('yw-price').value==='Paid'?'Sample Simplify rate · MYR 2.50':'Eligible users connect for free.';
        $('yw-list').innerHTML=approved.map((name,j)=>`<div class="spread">${h(name)}<button type="button" class="iconbtn" data-index="${j}" aria-label="Remove ${h(name)}">${icon('x',16)}</button></div>`).join('')||'<small>No approved users yet.</small>';
      };
      d.onchange=update;update();
      $('yw-list').onclick=e=>{
        const b=e.target.closest('[data-index]');
        if(b){approved.splice(Number(b.dataset.index),1);update()}
      };
      d.querySelector('form').onsubmit=e=>{
        e.preventDefault();
        const name=$('yw-name').value.trim();
        if(!name||new TextEncoder().encode(name).length>48||/[<>\p{Cc}]/u.test(name)||approved.length>=24||approved.some(v=>v.toLowerCase()===name.toLowerCase())){
          $('yw-alert').textContent='Use a unique sample name. You can add up to 24 users.';return;
        }
        approved.push(name);$('yw-name').value='';$('yw-alert').textContent='';update();
      };
      $('yw-save-policy').onclick=async e=>{
        if(!$('yw-members').hidden&&$('yw-name').value.trim()){$('yw-alert').textContent='Choose Add to approve this user, or clear the field.';return}
        const trigger=e.currentTarget;
        trigger.disabled=true;
        const access=$('yw-access').value;
        const result=await safe('hostPolicy',{hotspotId:n.hotspotId,access,pricing:$('yw-price').value,approved:access==='Private'?approved:[]});
        trigger.disabled=false;
        if(!alive())return;
        if(!result.ok&&d===dialog){
          if(['sign_in_required','access_denied'].includes(result.error)){clear();await refresh(false);return}
          $('yw-alert').textContent='Could not save your changes. Check the account and try again.';return;
        }
        close();await refresh(false);
        if(result.ok)toast('Sample network updated');
      };
    }
    async function refresh(prompt=false){
      const id=++seq;
      const next=await safe('hostState');
      if(!alive()||id!==seq)return;
      if(state?.account?.provider!==next.account?.provider||!next.ok||next.state==='foreign')clear();
      state=next;toolbar();
      if(!root)return;
      report=null;
      if(state.state!=='completed'&&root.querySelector('.yw-views'))close();
      if(state.state==='completed'){
        root.innerHTML='<div role="status" class="card">Reading host activity…</div>';
        close();
        const result=await safe('hostReport');
        if(!alive()||id!==seq||document.hidden)return;
        if(result.ok&&result.account?.provider===state.account?.provider&&result.state==='completed'&&Array.isArray(result.transactions)){
          report=state=result;
          if(!report.networks.some(n=>n.hotspotId===network))network='';
          page=Math.min(page,Math.max(0,Math.ceil(rows().items.length/10)-1));
        }else if(result.ok||['sign_in_required','access_denied','unauthorized'].includes(result.error)){
          clear();state={ok:false};toolbar();
        }
      }
      render();
      if(prompt&&state.state==='signedOut'&&!asked){asked=true;signin()}
    }
    const listen=(target,event,fn)=>target.addEventListener(event,fn,{signal});
    listen(document,'click',e=>{
      const b=e.target.closest('[data-yw]');
      if(!b||b.disabled||!alive())return;
      const i=Number(b.dataset.i);
      switch(b.dataset.yw){
        case 'signin':return signin();
        case 'preview':
          if(!root||state?.state!=='idle'||!state.account||!options.previewHost)return;
          example=options.previewHost();
          return refresh(false);
        case 'exit-preview':
          clear();return refresh(false);
        case 'account':return account();
        case 'close':return close();
        case 'logout':return logout();
        case 'switch':return logout(true);
        case 'help':return popup('Get help','<p>Sign in with the same provider you used to create Smarter WiFi. If you cannot access that account, contact Simplify support through the Simplify website.</p>');
        case 'home':close();if(!root)go('host');else refresh(false);return;
        case 'manual':case 'wifi':close();go('wifi');return;
        case 'review':case 'create':case 'continue':b.disabled=true;setup();if(b.isConnected)b.disabled=false;return;
        case 'retry':return refresh(false);
        case 'manage':return manage();
        case 'policy':return policy(i);
        case 'overview':case 'transactions':tab=b.dataset.yw;page=0;render();root.querySelector('[aria-current=page]')?.focus();return;
        case 'bar':return highlight(i);
        case 'detail':return detail(i);
        case 'prev':case 'next':page+=b.dataset.yw==='next'?1:-1;render();root.querySelector('.yw-tx')?.focus();return;
      }
    });
    if(root){
      listen(root,'change',e=>{
        const {id,value}=e.target;
        if(id==='yw-period')period=value;
        else if(id==='yw-network')network=value;
        else if(id==='yw-metric')metric=value;
        else return;
        page=0;render();
        (id==='yw-network'?$(id):$(id).parentElement.querySelector('[aria-pressed=true]'))?.focus({preventScroll:true});
      });
      for(const name of ['pointerover','focusin'])listen(root,name,e=>{
        const b=e.target.closest('[data-yw=bar]');if(b)highlight(Number(b.dataset.i));
      });
      listen(document,'visibilitychange',()=>{
        if(document.hidden){if(report){++seq;close();report=null;root.replaceChildren()}}
        else if(!dialog)refresh(false);
      });
    }
    listen(window,'pagehide',()=>{clear();toolbar();ui.destroy()});
    return refresh(true);
  }
  return {mount,activity,destroy,toolbar:()=>session?.toolbar(),refresh:()=>session?.refresh(),portal:t=>session?.portal(t)};
})();
