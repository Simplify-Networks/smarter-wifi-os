'use strict';
// Router-wide client. The privileged service owns the operation and the draft.
// No provider responses, radio selections or account data pass through this client.
const RegistrationUI=(()=>{
  let current;
  const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
  const order=['2.4GHz','5GHz','6GHz'];
  const label=b=>b.replace('GHz',' GHz');
  const btn=(id,title,primary=false)=>`<button type="button" id="reg-${id}" class="btn${primary?' primary':''}">${title}</button>`;
  const errors={
    unprovisioned:'Smarter WiFi needs an eligible router and a secured access point. You can still edit Wi-Fi over HTTPS.',
    provisioning_required:'Smarter WiFi is unavailable on this router. Ask your vendor to check the firmware.',
    invalid_device:'This router needs a provisioning review. Contact your vendor. You can still edit Wi-Fi over HTTPS.',
    invalid_enrollment_key:'Your vendor needs to update this router’s enrolment key. Contact your vendor for support.',
    inventory_limit_reached:'Your vendor’s device limit has been reached. Ask your vendor to review the limit before trying again.',
    device_not_authorised:'This router is not authorised for Smarter WiFi. Contact your vendor.',
    already_enrolled:'This router was enrolled before. Contact your vendor to recover access.',
    pending_enrollment_mismatch:'The router identity has changed. Contact your vendor to review the saved setup.',
    invalid_hardware:'The router identity could not be verified. Contact your vendor.',
    storage_error:'The router could not safely save setup. Contact your vendor before trying again.',
    enrollment_rejected:'This router could not be enrolled. Ask your vendor to review its identity.',
    enrollment_unavailable:'Enrolment is unavailable. Ask your vendor to check the router’s saved setup.',
    gateway_disabled:'Smarter WiFi setup is paused until Simplify launches the gateway. You can still edit Wi-Fi manually over HTTPS.',
    gateway_unavailable:'The router could not reach Simplify. Check your internet connection and resume setup when available.',
    unauthorized:'Sign in to your router again to continue setup.',
    busy:'The router is processing another request. Refresh to check setup progress.',
    reveal_unavailable:'The saved passwords could not be opened securely. Sign in over HTTPS and resume this setup.',
    locked:'Another administrator owns this setup. Continue in the original session.',
    sign_in_required:'The sign-in session expired. Start setup again to sign in.',
    access_denied:'Setup was declined. Your Wi-Fi is unchanged.',
    radio_not_authorised:'A radio does not match this router’s enrolment. Check the enrolled access points.',
    incompatible_radios:'These radios cannot share credentials. Choose fewer bands or separate names in setup.',
    pricing_unavailable:'Paid WiFi is unavailable for this location. Start again to choose another option.',
    conflict:'This registration needs review by Simplify. Your Wi-Fi is unchanged.',
    invalid_gateway_response:'The complete network configuration could not be verified. No changes were made.',
    recovery_required:'The previous request needs recovery. Do not register this router again.',
    cancelled:'Setup was cancelled. Your Wi-Fi is unchanged.',
    radios_changed:'An access point has changed. Restore its mapping before resuming the same draft.',
    retry_required:'Resume the existing setup to recover its result.',
    invalid_login_url:'The sign-in address could not be verified. Your Wi-Fi is unchanged.'
  };
  const message=k=>errors[k==='mapping_changed'?'radios_changed':k]||'Setup is unavailable. Your Wi-Fi is unchanged.';
  const validId=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{16,128}$/.test(s);
  const validLink=s=>typeof s==='string'&&/^https:\/\/register\.simplify\.network\/os\/v1\/login\?ticket=[A-Za-z0-9_-]{43}$/.test(s);
  const uuid=s=>typeof s==='string'&&/^(?!00000000-0000-0000-0000-000000000000$)[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(s);
  // Validate a complete, daemon-bound draft before writing even the first input.
  function flatten(d,masked=false){
    const check=x=>{if(!x)throw Error('invalid_gateway_response')};
    const single=d.mode==='single',paid=d.pricing==='Paid', networks=d.networks;
    check(d.ok&&d.state==='pending'&&validId(d.draftId)&&Array.isArray(networks)&&
      (single?networks.length===1:d.mode==='separate'&&networks.length>=2&&networks.length<=3)&&
      ['Public','Private'].includes(d.access)&&['Free','Paid'].includes(d.pricing)&&Number.isFinite(d.price)&&
      (paid?d.price>0:d.price===0)&&typeof d.currency==='string'&&/^[A-Z]{3}$/.test(d.currency));
    const seen=new Set(),rows=[];
    function unique(type,value){const key=type+':'+value;check(!seen.has(key));seen.add(key)}
    for(const n of networks){
      const {hotspotId,ssid,password,radios}=n;
      const credential=masked?n.passwordMasked===true&&password===undefined:typeof password==='string'&&/^[ -~]{8,63}$/.test(password);
      check(uuid(hotspotId)&&typeof ssid==='string'&&credential&&
        (paid?/-[A-Z2-9]{7}@simplify$/:/-[A-Z2-9]{7}@Simplify$/).test(ssid)&&
        /^[\p{L}\p{N}.-]+$/u.test(ssid.slice(0,-17))&&new TextEncoder().encode(ssid).length<=32&&
        Array.isArray(radios)&&radios.length>0&&(single||radios.length===1));
      unique('id',hotspotId);unique('name',ssid.slice(0,-17).toLowerCase());
      if(!masked)unique('password',password);
      for(const {profile,band,bssid,previousSsid} of radios){
        check(typeof profile==='string'&&/^[\w-]{1,96}$/.test(profile)&&order.includes(band)&&
          typeof bssid==='string'&&/^[A-F0-9][02468ACE](:[A-F0-9]{2}){5}$/.test(bssid)&&bssid!=='00:00:00:00:00:00');
        unique('profile',profile);unique('band',band);unique('bssid',bssid);
        if(single&&rows.length)check(rows[0].bssid.split(':')[4]===bssid.split(':')[4]);
        rows.push(masked?{profile,band,bssid,ssid,previousSsid}:{profile,band,bssid,ssid,password});
      }
    }
    return rows.sort((a,b)=>order.indexOf(a.band)-order.indexOf(b.band));
  }
  function blank(){
    let popup;
    try{
      popup=window.open('about:blank','_blank');
      if(popup){
        popup.opener=null;
        const meta=popup.document?.createElement('meta');
        if(meta){meta.name='referrer';meta.content='no-referrer';popup.document.head.append(meta)}
      }
      return popup;
    }catch{try{popup?.close()}catch{}return null}
  }
  const destination=(r,lab,base)=>lab&&validId(r.mockTicket)?base.split('#')[0]+'#mock-setup='+r.mockTicket:
    validLink(r.loginUrl)?r.loginUrl:null;
  // A retry continues the daemon's saved operation, never a fresh browser claim.
  // Keep the originally opened blank window while the router is enrolling.
  async function authorise(request,active,waiting){
    let retries=0;
    while(active()){
      const response=await request('auth');
      if(!active()||response.ok||!['enrollment_pending','auth_pending'].includes(response.error))return response;
      const seconds=Math.max(5*2**retries,Number(response.retryAfter??0));
      if(retries++>=3||!Number.isFinite(seconds)||seconds>600)return {ok:false,error:'retry_required'};
      await waiting(seconds*1000);
    }
    return {ok:false,error:'cancelled'};
  }
  function destroy(){current?.();current=null}
  function mount({entry,review,request,bind,apply,recover,settingsTarget,openHost,masked=false,canStart=()=>true,portal,localLab=false,autoStart=false,onAction=()=>{}}){
    destroy();
    let active=true,busy=false,timer,deadline,serial=0,op,popup,editor,hosted,wake,deferredClick=false;
    const live=()=>active&&entry.isConnected;
    const el=id=>document.getElementById('reg-'+id);
    const on=(id,fn)=>el(id).onclick=fn;
    // The sidebar is a permanent destination. Only a pending draft needs
    // a local resume button in the editor.
    const trigger=el('open')||document.createElement('button');
    if(!trigger.isConnected){
      trigger.id='reg-open';trigger.type='button';trigger.className='btn';
      trigger.innerHTML='<span>Resume Smarter WiFi</span>';trigger.hidden=true;entry.after(trigger);
    }
    function action(state,title,handler){
      trigger.dataset.setupState=state;
      trigger.querySelector('span').textContent=title;
      trigger.title=title;trigger.setAttribute('aria-label',title);
      trigger.disabled=!handler;
      if(!trigger.classList.contains('navlink'))trigger.hidden=state!=='pending';
      trigger.onclick=handler?()=>{if(live()){onAction();handler()}}:null;
    }
    function jump(target){
      if(!target?.isConnected)return;
      target.focus({preventScroll:true});
      target.scrollIntoView?.({block:'center'});
    }
    function status(msg){
      if(!live()||!el('error'))return;
      el('error').textContent=msg;
      if(msg){
        entry.hidden=false;
        entry.scrollIntoView?.({block:'nearest'});
      }
    }
    async function rpc(action,params={}){
      try{return await request(action,params)||{ok:false,error:'gateway_error'}}catch{return {ok:false,error:'gateway_error'}}
    }
    function stop(){
      ++serial;clearTimeout(timer);clearTimeout(deadline);op=null;
      wake?.();wake=null;
      if(hosted){hosted.remove();hosted=null}
      if(popup){try{popup.close()}catch{}popup=null}
    }
    function release(){
      editor?.reset();editor=null;review.replaceChildren();review.hidden=true;
    }
    function shutdown(){
      if(!active)return;
      active=false;stop();release();
      trigger.onclick=null;trigger.disabled=true;delete trigger.dataset.setupState;
      if(!trigger.classList.contains('navlink'))trigger.remove();
      window.removeEventListener('pagehide',shutdown);
    }
    current=shutdown;
    window.addEventListener('pagehide',shutdown,{once:true});
    function panel(body){
      entry.hidden=false;entry.className='card sw-setup';
      entry.innerHTML='<h2>Smarter WiFi</h2>'+body+'<div id="reg-error" class="sw-reg-error" role="alert"></div>';
    }
    function summary(state,notice=''){
      if(!live())return;
      stop();busy=false;
      const available=state==='idle'||state==='starting';
      if(state==='pending'){
        panel('<p class="small muted">Your setup is saved. Resume to review your new details, or return later from Your Smarter WiFi.</p>');
        action(state,'Resume Smarter WiFi',async()=>{
          if(busy)return;
          busy=true;const id=serial;
          const r=await rpc('resume');
          if(live()&&id===serial)populate(r);
        });
      }else if(state==='completed'){
        const settings=!masked&&settingsTarget?.();
        panel('<p id="reg-status" role="status" tabindex="-1">Smarter WiFi is registered on this router. Open Your Smarter WiFi to see activity and manage access.</p>'+
          '<div class="sw-reg-actions">'+(openHost?btn('manage','Manage Smarter WiFi',true):'')+
          (settings?btn('settings','Wi-Fi settings'):'')+'</div>');
        if(openHost)on('manage',openHost);
        if(settings)on('settings',()=>jump(settings));
        const manage=()=>jump(el('status'));
        action(state,'Manage Smarter WiFi',manage);
        if(location.hash==='#registration-entry')manage();
      }else{
        panel(available?'':'<p class="small muted">'+esc(message(state))+'</p>');
        entry.hidden=available;
        action(state,state==='starting'?'Resume Smarter WiFi':'Set up Smarter WiFi',available?begin:null);
      }
      status(notice);
      if(state==='completed')autoStart=false;
      if(autoStart){
        autoStart=false;
        if(!notice&&!trigger.disabled){
          // The user requested this operation on Your Smarter WiFi.
          deferredClick=true;trigger.click();deferredClick=false;
        }
      }
    }
    async function refresh(notice=''){
      const id=serial,r=await rpc('state');
      if(!live()||id!==serial)return;
      if(!r.ok&&['access_denied','sign_in_required'].includes(r.error)){
        entry.hidden=true;
        if(autoStart)summary(r.error);
        return;
      }
      if(r.ok&&r.state==='awaiting'){
        if(autoStart&&portal){
          const next=await rpc('hostContinue');
          if(!live()||id!==serial)return;
          if(next.ok){
            if(wait(next)&&validId(next.mockTicket))hosted=portal(next.mockTicket);
            return;
          }
        }
        return wait(r);
      }
      if(r.ok&&r.state==='applying'&&recover&&validId(r.draftId)){
        action('applying','Changes pending');
        return recover(r);
      }
      summary(r.ok?r.state:r.error,notice);
    }
    async function begin(){
      if(busy||!live())return;
      if(!canStart())return status('Save or discard your manual edits first. The current draft is unchanged.');
      busy=true;stop();const id=serial;el('open').disabled=true;
      if(!portal&&!deferredClick)popup=blank();
      const r=await authorise(rpc,()=>live()&&id===serial,ms=>new Promise(resolve=>{
        panel('<strong role="status">Preparing Smarter WiFi</strong><p class="small muted">The router will retry automatically. Your Wi-Fi is unchanged.</p>'+btn('cancel','Cancel'));
        on('cancel',()=>summary('starting','Setup paused. Resume to continue on this router.'));
        wake=resolve;
        timer=setTimeout(resolve,ms);
      }));
      if(!live()||id!==serial)return;
      if(!r.ok)return failure(r);
      const url=destination(r,localLab,location.href);
      if(!portal&&!url||portal&&!validId(r.mockTicket))return failure({error:'invalid_login_url'});
      if(!wait(r))return;
      if(portal){
        hosted=portal(r.mockTicket);
      }else if(popup&&!popup.closed){
        try{popup.location.replace(url);popup=null;return}catch{try{popup.close()}catch{}popup=null}
      }
      if(url&&!portal){
        const a=document.createElement('a');a.id='reg-link';a.className='btn primary';
        a.href=url;a.textContent='Open sign-in';a.target='_blank';a.rel='noopener noreferrer';a.referrerPolicy='no-referrer';
        a.addEventListener('click',()=>setTimeout(()=>a.remove(),0),{once:true});el('waiting').after(a);
      }
    }
    function wait(r){
      const ticket=r.mockTicket||r.ticket;
      if(!validId(ticket)||!(r.expiresIn>0&&r.expiresIn<=600))return failure({error:'invalid_gateway_response'});
      busy=false;autoStart=false;
      action('awaiting','Setup in progress');
      op={ticket,until:Date.now()+r.expiresIn*1000,retries:0};
      panel('<strong id="reg-waiting" role="status">Waiting for Smarter WiFi setup</strong><p class="small muted">Finish setup in Simplify. This editor will update automatically after you select Create Smarter WiFi.</p>'+btn('cancel','Cancel'));
      on('cancel',async()=>{
        if(!op||busy)return;
        busy=true;stop();const id=serial;
        const reply=await rpc('discard',{ticket});
        if(!live()||id!==serial)return;
        if(reply.ok)return summary('idle');
        await refresh(message(reply.error));
      });
      schedule(op,r);
      return !!op;
    }
    function schedule(task,r){
      if(op!==task||!live())return;
      if(!Number.isInteger(r.interval)||r.interval<5||!Number.isInteger(r.expiresIn)||r.expiresIn<1||
        (r.retryAfter!=null&&(!Number.isFinite(r.retryAfter)||r.retryAfter<0)))return failure({error:'invalid_gateway_response'});
      task.until=Math.min(task.until,Date.now()+r.expiresIn*1000);
      const remaining=task.until-Date.now();
      clearTimeout(deadline);
      deadline=setTimeout(()=>{if(live()&&op===task)failure({error:'sign_in_required'})},Math.max(0,remaining));
      const delay=Math.max(5,r.interval,r.retryAfter||0)*1000;
      if(delay<remaining)timer=setTimeout(()=>poll(task),delay);
    }
    async function poll(task){
      if(!live()||op!==task||Date.now()>=task.until)return;
      const r=await rpc('poll',{ticket:task.ticket});
      if(!live()||op!==task)return;
      if(Date.now()>=task.until)return failure({error:'sign_in_required'});
      if(!r.ok){
        if(['busy','gateway_error','rate_limited'].includes(r.error)&&task.retries<3){
          status('Retrying this setup. Wi-Fi is unchanged.');
          return schedule(task,{interval:5*2**task.retries++,expiresIn:600,retryAfter:r.retryAfter});
        }
        return failure(r);
      }
      task.retries=0;status('');
      if(r.state==='awaiting')return schedule(task,r);
      populate(r);
    }
    function failure(r){
      stop();busy=false;
      if(r.error==='reveal_unavailable')return summary('pending',message(r.error));
      if(['already_registered','stale_setup','retry_required'].includes(r.error)){void refresh(message(r.error));return}
      const restartable=['sign_in_required','access_denied','incompatible_radios','pricing_unavailable','cancelled'];
      if(restartable.includes(r.error))summary('idle',message(r.error));
      else summary(r.error);
    }
    function populate(r){
      stop();busy=false;
      if(!r.ok)return summary('pending',message(r.error));
      if(!canStart())return summary('pending','Your manual edits are preserved. Finish them before resuming setup.');
      let targets;
      try{targets=flatten(r,masked);editor=bind(targets)}catch{return summary('pending',message('radios_changed'))}
      action('review','Review Smarter WiFi',()=>jump(editor.fields[0].ssid));
      const rate=r.pricing==='Paid'?' · '+r.currency+' '+r.price.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:20}):'';
      panel('<strong id="reg-selection">'+(r.mode==='single'?'One Wi-Fi name':'Separate Wi-Fi names')+' · '+r.access+' · '+r.pricing+rate+'</strong><p class="small muted">Replacing '+targets.map(row=>esc(editor.name(row))+' ('+label(row.band)+')').join(', ')+'. Other networks stay unchanged.</p><p class="small muted">Choose <strong>Keep changes</strong> after reconnecting to open your GIGA balance, data usage, earnings and transactions.</p>');
      review.hidden=false;
      const instructions=masked?
        '<p class="sw-reg-warning">Connected devices will disconnect. Passwords stay on the router over HTTP. To see or copy them, resume over HTTPS before saving. If you cannot reconnect and keep the changes, OpenWrt will restore your previous settings.</p>'+
        '<label class="sw-recovery"><input type="checkbox" id="reg-recovery">I am connected by Ethernet or have saved the new Wi-Fi details securely.</label>':
        '<p class="sw-reg-warning">Save the new names and passwords securely before continuing. Connected devices will disconnect. Reconnect using the new details, then keep the changes or let the router restore your previous settings.</p>'+
        '<div class="sw-copy"></div><p id="reg-copy" role="status" class="small muted"></p>';
      review.insertAdjacentHTML('beforeend','<div class="sw-reconnect">'+instructions+
        '<div class="sw-reg-actions">'+btn('later','Later')+btn('apply','Save &amp; Apply',true)+'</div></div>');
      if(masked){
        el('apply').disabled=true;
        el('recovery').onchange=()=>{el('apply').disabled=busy||!el('recovery').checked};
      }
      for(const net of masked?[]:r.networks){
        const at=targets.findIndex(t=>t.profile===net.radios[0].profile);
        const input=editor.fields[at].password;
        const reveal=document.createElement('button');reveal.type='button';reveal.className='btn';
        const suffix=(r.networks.length>1?' '+label(targets[at].band):'')+' password';
        reveal.textContent='Show'+suffix;
        reveal.onclick=()=>{
          input.type=input.type==='password'?'text':'password';
          reveal.textContent=(input.type==='password'?'Show':'Hide')+suffix;
        };
        review.querySelector('.sw-copy').append(reveal);
        const b=document.createElement('button');b.type='button';b.className='btn';
        b.textContent='Copy '+(r.networks.length>1?label(targets[at].band)+' ':'')+'password';
        b.onclick=async()=>{
          try{await navigator.clipboard.writeText(input.value);if(el('copy'))el('copy').textContent='Password copied.'}
          catch{input.type='text';input.focus();input.select();el('copy').textContent='Copy the selected password and keep it safe.'}
        };
        review.querySelector('.sw-copy').append(b);
      }
      on('later',()=>{if(!busy){release();summary('pending')}});
      on('apply',async()=>{
        if(busy||!editor)return;
        const check=()=>(!masked||el('recovery').checked)&&editor.fields.every(({ssid,password},i)=>
          ssid.value===targets[i].ssid&&password.value===(masked?'':targets[i].password));
        if(!check())return status('The generated details changed. Choose Later, then resume to restore them.');
        const id=serial;busy=true;el('apply').disabled=el('later').disabled=true;
        try{
          const saved=await rpc('resume');
          if(!live()||id!==serial)return;
          if(!saved.ok||r.draftId!==saved.draftId||!check()||JSON.stringify(flatten(saved,masked))!==JSON.stringify(targets))throw Error('mapping_changed');
          if(await apply(targets,r.draftId,editor)&&live()&&id===serial)
            action('applying','Changes pending');
        }catch{
          if(live()&&serial===id)status('Could not safely apply every selected band. Check the access points and resume this draft.');
        }finally{
          if(live()&&id===serial){
            busy=false;
            if(el('apply')){el('later').disabled=false;el('apply').disabled=masked&&!el('recovery').checked}
          }
        }
      });
      entry.scrollIntoView?.({block:'nearest'});
    }
    review.hidden=true;entry.hidden=true;
    trigger.disabled=true;
    delete trigger.dataset.setupState;
    refresh();
  }
  return {mount,destroy,flatten,blank,destination,authorise};
})();
