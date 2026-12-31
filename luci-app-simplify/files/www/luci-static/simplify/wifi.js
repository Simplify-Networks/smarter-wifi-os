'use strict';
(() => {
  if(/^#mock-setup=([A-Za-z0-9_-]{43})$/.test(location.hash))return;
  const {$,h,icon,link,dialog,toast,state,start,stat,statusCard}=SW;
  const root=$('wifi'), panel=$('details');
  const modes={'psk2':'WPA2 Personal','sae-mixed':'WPA2/WPA3 Personal','sae':'WPA3 Personal','none':'Open'};
  const securityName=v=>Object.hasOwn(modes,v)?modes[v]:v;
  const auto=v=>v==='auto'?'Automatic':'Channel '+v;
  const choices=(list,selected,label)=>list.map(v=>'<option value="'+h(v)+'"'+(v===selected?' selected':'')+'>'+h(label(v))+'</option>').join('');
  const check=v=>v?' checked':'';
  const info=text=>'<div class="inset-info">'+icon('info',17)+'<span>'+h(text)+'</span></div>';
  const advanced=()=>document.querySelector('[title="Advanced wireless"]');
  const classic=()=>advanced()?'<a class="link row" href="'+h(advanced().href)+'">Advanced wireless '+icon('chevron-right',16)+'</a>':'';
  let fromSidebar=SW.consumeSetupIntent();
  let api, config, ap, dirty=false, applying=false, generated=false, registration=null;
  function detach(){
    const old=registration;
    registration=null;
    generated=false;
    if(old)RegistrationUI.destroy();
  }
  function mountRegistration(){
    const entry=$('registration-entry'),review=$('registration-review');
    if(!entry||!review||typeof RegistrationUI==='undefined')return;
    const masked=location.protocol==='http:';
    const eligible=masked||config.writable&&config.aps.some(a=>a.enabled&&a.editable&&!a.linked&&a.bssid&&a.security!=='none');
    if(!eligible||typeof RegistrationUI==='undefined'){
      const trigger=$('reg-open');
      if(trigger){
        trigger.disabled=true;trigger.dataset.setupState='unprovisioned';
        trigger.title=trigger.querySelector('span').textContent='Set up Smarter WiFi';
        trigger.setAttribute('aria-label',trigger.title);
      }
      entry.hidden=false;entry.className='card sw-setup';
      entry.innerHTML='<h2>Smarter WiFi</h2>'+
        info(eligible?'Smarter WiFi requires device provisioning. You can still edit Wi-Fi manually.':
          'Setup requires an active, editable and independently configurable secured access point.');
      return;
    }
    registration=entry;
    const current=()=>registration===entry&&entry.isConnected;
    const unavailable=()=>({ok:false,error:'invalid_device'});
    async function request(action,params){
      if(!current())return unavailable();
      try{
        const service=await L.require('simplify.registration');
        if(!current())return unavailable();
        const result=await service.request(action,params);
        return current()?result:unavailable();
      }catch{return unavailable()}
    }
    const canStart=()=>current()&&!applying&&!generated&&!dirty;
    function bind(targets){
      if(!canStart())throw Error('changed');
      // Check the entire response against the same snapshot as the manual editor
      // before touching any input. The daemon supplies the immutable target IDs.
      // On HTTP the privileged service alone reads UCI and verifies the group.
      if(!masked)api.reviewGroup(targets);
      const names=masked?null:new Map(config.aps.map(a=>[a.id,a.ssid]));
      const controls=[...root.querySelectorAll('#choose-ap,#enabled,#broadcast,#channel,#security,[data-segment="security"] button')];
      const wasDisabled=controls.map(control=>control.disabled);
      const form=$('wireless'), actions=root.querySelector('.wifi-actions');
      const selected=!masked&&targets.some(t=>t.profile===ap.id);
      const fields=targets.map((t,i)=>{
        if(selected&&t.profile===ap.id)return {ssid:$('ssid'),password:$('new-key')};
        const card=document.createElement('div');
        const band=h(t.band.replace('GHz',' GHz'));
        card.className='edit-network';
        // Use DOM properties for both values. Never interpolate a password into markup.
        card.innerHTML='<section class="card network-card"><h2 class="row">'+icon('wifi',21)+'Network · '+band+'</h2>'+
          '<label for="reg-ssid-'+i+'">Network name (SSID)</label><input id="reg-ssid-'+i+'" type="text" autocomplete="off" spellcheck="false" readonly></section>'+
          '<section class="card network-card"><h2 class="row">'+icon('shield-check',21)+'Security · '+band+'</h2>'+
          '<label for="reg-key-'+i+'">New Wi-Fi password</label><div class="pass-wrap">'+
          '<input id="reg-key-'+i+'" type="password" autocomplete="off" spellcheck="false" readonly'+
          (masked?' disabled placeholder="••••••••">': '><button type="button" class="iconbtn" aria-label="Show new password">'+icon('eye')+'</button>')+
          '</div></section>';
        const password=card.querySelector('input[type="password"]'),toggle=card.querySelector('button');
        if(toggle)toggle.onclick=()=>{
          const show=password.type==='password';
          password.type=show?'text':'password';
          toggle.innerHTML=icon(show?'eye-off':'eye');
          toggle.setAttribute('aria-label',show?'Hide new password':'Show new password');
        };
        review.append(card);
        return {ssid:card.querySelector('input'),password};
      });
      generated=true;
      controls.forEach(c=>c.disabled=true);
      if(actions)actions.hidden=true;
      // When the current AP was not selected, retain its fields unchanged.
      form.hidden=!selected;
      if($('choose-ap'))$('choose-ap').parentElement.hidden=!selected;
      if(selected)reveal(false);
      fields.forEach(({ssid,password},i)=>{
        ssid.readOnly=password.readOnly=true;
        ssid.value=targets[i].ssid;
        if(!masked)password.value=targets[i].password;
      });
      if(!masked)update();
      return {fields,name:row=>masked?row.previousSsid||row.bssid:names.get(row.profile),reset(){
        for(const {password} of fields)password.value='';
        if(!current())return;
        generated=false;
        form.hidden=false;
        if($('choose-ap'))$('choose-ap').parentElement.hidden=false;
        if(selected){
          $('ssid').value=ap.ssid;
          $('ssid').readOnly=$('new-key').readOnly=false;
          reveal(false);
        }
        if(actions)actions.hidden=false;
        controls.forEach((c,i)=>c.disabled=wasDisabled[i]);
        if(!masked)update();
      }};
    }
    function protectedApply(draftId){
      const submit=action=>request(action,{draftId});
      async function finish(keep){
        const response=await submit(keep?'confirm':'rollback');
        if(response.ok&&response.state===(keep?'completed':'pending'))return;
        const error=Error('Could not verify all bands. Check your connection and try again before the timer ends.');
        if(['rolled_back','verification_failed','stale_setup','mapping_changed','radios_changed'].includes(response.error)){
          error.rolledBack=true;
          error.message='Wi-Fi changes were not kept. Check the router and resume the saved setup.';
        }
        throw error;
      }
      return {
        async stage(){return countdown(await submit('apply'),draftId)},
        confirm:()=>finish(true),rollback:()=>finish(false)
      };
    }
    function countdown(r,draftId){
      if(!r.ok||r.state!=='applying'||r.draftId!==draftId||!Number.isSafeInteger(r.timeout)||r.timeout<1||
        !Number.isSafeInteger(r.expiresIn)||r.expiresIn<1||r.expiresIn>r.timeout)
        throw Error('Could not safely apply the selected bands. Reload to check for pending changes or resume this setup.');
      return {deadline:Date.now()+r.expiresIn*1000,timeout:r.timeout};
    }
    RegistrationUI.mount({
      entry,review,request,bind,canStart,masked,localLab:true,autoStart:fromSidebar,
      portal:typeof YourWifi==='undefined'?null:YourWifi.portal,
      onAction:()=>SW.closeDrawer(),
      openHost:document.querySelector('[data-view="host"]')?()=>document.querySelector('[data-view="host"]').click():null,
      settingsTarget:()=>$('choose-ap')||$('ssid'),
      recover(r){
        if(!current()||applying)return;
        try{
          const time=countdown(r,r.draftId);
          applying=true;
          confirmTimer(time,null,protectedApply(r.draftId));
        }catch{
          applying=false;
          toast('Check for pending changes after the router restores Wi-Fi.');
        }
      },
      apply(targets,draftId){
        if(!current()||!generated||applying)throw Error('changed');
        if(masked){
          const controls=protectedApply(draftId);
          return save(controls.stage,null,controls);
        }
        return applyGroup(targets,()=>request('kept',{draftId}));
      }
    });
    fromSidebar=false;
  }
  function forget(){
    if($('new-key'))$('new-key').value='';
    root.querySelectorAll('#registration-review input').forEach(el=>el.value='');
    dirty=false;
  }
  function guard(action){
    if(applying)return;
    if(!dirty)return action();
    dialog('Discard unsaved changes?','<p>Discard your edits to '+h(ap.ssid)+' and reload the current settings?</p>'+
      '<footer><button class="btn" data-dismiss>Keep editing</button><button class="btn primary" id="discard">Discard</button></footer>');
    $('discard').onclick=()=>{forget();panel.close();action()};
  }
  function render(chosen){
    detach();
    ap=config.aps.find(x=>x.id===chosen)||config.aps[0];
    const header='<header class="hero spread"><h1>Wi-Fi settings</h1>'+classic()+'</header>';
    const banner=content=>'<section class="card ap-card" id="net-summary">'+content+'</section>';
    const entry='<section id="registration-entry" hidden></section>';
    const reviewRoot='<div id="registration-review" hidden></div>';
    if(config.pending||!ap){
      const summary=statusCard(config.pending?'clock-3':'wifi-off',config.pending?'Changes pending':'Not set up',
        config.pending?'Pending LuCI changes':'No access points configured',
        config.pending?'Review or discard your changes in LuCI, then refresh.':'Set up a Wi-Fi network in OpenWrt.',
        stat('Band',null)+stat('Security',null)+stat('Clients',null),null);
      root.innerHTML=header+banner(summary)+entry+reviewRoot;
      mountRegistration();
      return;
    }
    const locked=!config.writable||!ap.editable;
    const selector=config.aps.length>1?'<label class="ap-selector">Access point<select id="choose-ap">'+
      choices(config.aps.map(a=>a.id),ap.id,id=>{
        const item=config.aps.find(a=>a.id===id);
        return (item.ssid||id)+' · '+item.band+' · '+item.radio;
      })+'</select></label>':'';
    const status=!ap.enabled?'Off':ap.up===true?'On air':ap.up===false?'Inactive':'Unverified';
    const count=ap.clientCount;
    const channel=ap.activeChannel||ap.channel;
    const clients=link('devices',count===null?'View':String(count),'#network='+encodeURIComponent(ap.ssid),
      count===null?'View connected devices':count+' connected '+(count===1?'device':'devices'));
    const security=securityName(ap.security).replace(/ Personal$/,'');
    const summary=statusCard(ap.enabled?'wifi':'wifi-off',status+' · '+ap.radio,ap.ssid||'Unnamed network',
      channel==='auto'?'Automatic channel':auto(channel),
      stat('Band',ap.band)+stat('Security',security)+(clients?
        '<div class="ap-summary"><span class="eyebrow">Clients</span><strong>'+clients+'</strong></div>':stat('Clients',count)),
      ap.up?true:ap.enabled?'weak':null);
    const settings=Array.from(ap.channels).sort((a,b)=>(a==='auto'?0:+a)-(b==='auto'?0:+b));
    root.innerHTML=header+banner(summary)+entry+selector+(locked?'<div class="wifi-note">'+info(config.reason||ap.reason||'Read-only Wi-Fi settings.')+'</div>':'')+
      '<form id="wireless" autocomplete="off" novalidate><fieldset class="edit-network"'+(locked?' disabled':'')+'>'+
      '<section class="card network-card"><h2 class="row">'+icon('wifi',21)+'Network</h2>'+
      '<label class="spread toggle-row"><span>Enable network</span><input class="switch" type="checkbox" role="switch" id="enabled"'+check(ap.enabled)+'></label>'+
      '<label for="ssid" class="spread">Network name (SSID)<span class="muted tiny" id="ssid-length"></span></label>'+
      '<input type="text" id="ssid" autocomplete="off" spellcheck="false" autocapitalize="none" value="'+h(ap.ssid)+'" aria-describedby="ssid-length">'+
      '<label class="spread toggle-row"><span>Broadcast network name</span><input class="switch" type="checkbox" role="switch" id="broadcast"'+check(!ap.hidden)+'></label>'+
      '<label for="channel">Wi-Fi channel</label><select id="channel"'+(settings.length<2?' disabled':'')+'>'+choices(settings,ap.channel,auto)+'</select>'+
      (ap.peers?'<p class="hint">Other networks on '+h(ap.radio)+' share this channel.</p>':'')+'</section>'+
      '<section class="card network-card"><h2 class="row">'+icon('shield-check',21)+'Security</h2>'+
      Segments.field('security','Security mode',ap.securityOptions.map(value=>[value,securityName(value).replace(/ Personal$/,'')]),ap.security)+
      '<p class="hint" id="security-note"></p>'+
      '<div id="key-group"><label for="new-key">New Wi-Fi password</label><div class="pass-wrap">'+
      '<input type="password" id="new-key" autocomplete="new-password" autocapitalize="none" spellcheck="false" aria-describedby="key-hint">'+
      '<button type="button" class="iconbtn" id="reveal" aria-label="Show new password">'+icon('eye')+'</button></div>'+
      '<p class="hint" id="key-hint">Use 8–63 printable ASCII characters.</p></div>'+
      '<div class="safe-note row">'+icon('lock-keyhole',16)+'<span>Your current password stays hidden.</span></div></section></fieldset>'+
      '<p role="alert" class="warning" id="form-error" hidden></p>'+
      (locked?'':'<div class="wifi-actions spread"><span id="unsaved" class="network-caption" role="status"></span><div class="row"><button type="button" class="btn" id="reset-form" disabled>Discard</button><button type="submit" class="btn primary" id="review" disabled>Review changes</button></div></div>')+'</form>'+
      reviewRoot;
    if($('choose-ap'))$('choose-ap').onchange=e=>{
      const next=e.target.value;e.target.value=ap.id;guard(()=>render(next));
    };
    $('reveal').onclick=()=>reveal($('new-key').type==='password');
    if(!locked){
      $('wireless').onsubmit=review;
      $('wireless').oninput=update;
      $('wireless').onchange=update;
      $('reset-form').onclick=()=>{forget();render(ap.id);toast('Edits discarded')};
    }
    update();
    mountRegistration();
  }
  function reveal(show){
    $('new-key').type=show?'text':'password';
    $('reveal').innerHTML=icon(show?'eye-off':'eye');
    $('reveal').setAttribute('aria-label',show?'Hide new password':'Show new password');
  }
  function draft() {
    return {ssid:$('ssid').value,enabled:$('enabled').checked,hidden:!$('broadcast').checked,
      security:$('security').value,channel:$('channel').value,password:$('new-key').value};
  }
  function update(){
    const mode=$('security').value;
    $('security-note').textContent=mode==='psk2'?'Compatible with most Wi-Fi devices.':mode==='sae'?'Requires devices that support WPA3.':mode==='sae-mixed'?'Allows both WPA2 and WPA3 devices to join.':mode==='none'?'This network has no password. Select a protected mode to secure it.':'This security mode is managed in LuCI.';
    $('key-group').hidden=mode==='none';
    if(mode==='none')$('new-key').value='';
    $('new-key').placeholder=mode===ap.security&&ap.hasKey?'Blank keeps current key':'Enter a new password';
    const bytes=new TextEncoder().encode($('ssid').value).length;
    $('ssid-length').textContent=bytes+' / 32 bytes';
    $('ssid-length').classList.toggle('warning',bytes>32||!bytes);
    $('form-error').hidden=true;
    if(!$('review')){dirty=generated;return}
    dirty=generated||Object.entries(draft()).some(([k,v])=>k==='password'?v!=='':v!==ap[k]);
    $('reset-form').disabled=$('review').disabled=generated||!dirty;
    $('unsaved').textContent=dirty?'Unsaved changes':'';
  }
  function review(event){
    event.preventDefault();
    if(!dirty||applying||generated)return;
    let changes;
    try{changes=api.review(ap.id,draft())}
    catch(e){$('form-error').textContent=e.message;$('form-error').hidden=false;return}
    const diff=changes.map(row=>'<div><span class="network-caption">'+h(row.label)+'</span><strong>'+
      (row.field==='password'?'Replace password':h(row.before)+' → '+h(row.after))+'</strong></div>').join('');
    dialog('Review Wi-Fi changes','<p>Apply these changes to <b>'+h(ap.ssid)+'</b> on '+h(ap.radio)+'?</p>'+
      '<div class="wifi-diff">'+diff+'</div>'+info('Wi-Fi may disconnect. Reconnect and choose Keep changes before the timer ends, or OpenWrt will restore the previous settings.')+
      '<footer><button class="btn" data-dismiss>Back</button><button class="btn primary" id="apply">Apply changes</button></footer>');
    $('apply').onclick=()=>{if(!generated&&!applying)apply(ap.id,draft())};
  }
  const apply=(profile,values)=>save(()=>api.apply(profile,values));
  const applyGroup=(targets,onKept)=>save(()=>api.applyGroup(targets),onKept);
  async function save(stage,onKept,controls){
    applying=true;
    if(!onKept&&!controls)detach();
    dialog('Applying changes','<p>Waiting for OpenWrt to restart Wi-Fi…</p>',false);
    try{
      const pending=stage();
      forget();
      confirmTimer(await pending,onKept,controls);
      return true;
    }catch(e){
      forget();
      applying=false;
      dialog('Check Wi-Fi settings','<p>'+h(e.message)+'</p><footer><button id="reload-wifi" class="btn primary">Reload settings</button></footer>',false);
      $('reload-wifi').onclick=()=>{panel.close();refresh()};
      return false;
    }
  }
  function confirmTimer({deadline,timeout},onKept,controls=api){
    let finishing=false;
    dialog('Can you still connect?','<p>Check your Wi-Fi connection before keeping these settings. OpenWrt will undo them automatically when time runs out.</p>'+
      '<div class="countdown"><strong id="time-left" role="timer"></strong><progress id="remain" max="'+timeout+'"></progress></div>'+
      '<p class="warning" role="alert" id="retry"></p><footer><button id="rollback" class="btn">Undo changes</button><button class="btn primary" id="keep">Keep changes</button></footer>',false);
    const timer=setInterval(tick,250);
    function tick(){
      const left=Math.max(0,Math.ceil((deadline-Date.now())/1000));
      $('time-left').textContent=left+' seconds left';$('remain').value=left;
      if(!left&&!finishing){
        clearInterval(timer);
        dialog('Confirmation timed out','<p>Waiting for OpenWrt to restore the previous settings…</p>',false);
        setTimeout(()=>{applying=false;panel.close();refresh()},3000);
      }
    }
    async function finish(keep){
      if(finishing)return;
      $('keep').disabled=$('rollback').disabled=finishing=true;
      $('retry').textContent='';
      try{
        if(keep)await controls.confirm();else await controls.rollback();
      }catch(e){
        if(e.rolledBack){
          clearInterval(timer);
          applying=false;
          panel.close();
          toast(e.message);
          refresh();
          return;
        }
        $('retry').textContent=e.message;
        $('keep').disabled=$('rollback').disabled=finishing=false;
        return;
      }
      clearInterval(timer);
      // Record a confirmed local save only. Failure here must never repeat it.
      const recorded=!keep||!onKept||(await onKept())?.ok;
      applying=false; panel.close();
      if(keep&&recorded&&(onKept||controls!==api)&&document.querySelector('[data-view="host"]')){
        location.assign(document.querySelector('[data-view="host"]').href);return;
      }
      toast(!recorded?'Wi-Fi saved. Unable to update the local registration record.':keep?'Wi-Fi settings saved':'Changes undone');
      refresh();
    }
    tick();
    $('rollback').onclick=()=>finish(false);
    $('keep').onclick=()=>finish(true);
  }
  SW.guardChanges(()=>dirty,()=>applying);
  window.addEventListener('pagehide',()=>{detach();forget()});
  async function load(){
    if(applying)return;
    if(dirty)return guard(()=>refresh());
    detach();
    if(location.protocol!=='https:'){
      state('Local HTTP','Open the router over HTTPS to edit passwords securely.','weak');
      // Do not load the wireless module on HTTP. UCI configuration includes
      // plaintext keys. Only redacted, session-bound setup RPCs may run here.
      root.innerHTML='<header class="hero spread"><h1>Wi-Fi settings</h1></header>'+
        '<section id="registration-entry" hidden></section>'+
        '<section class="card network-card" id="wireless"><h2>Wi-Fi security</h2>'+
        '<label>Wi-Fi password<input type="password" placeholder="••••••••" disabled autocomplete="off"></label>'+
        info('Use HTTPS to edit Wi-Fi manually or view passwords. Smarter WiFi setup keeps passwords on the router when you use HTTP.')+
        '</section><div id="registration-review" hidden></div>';
      if(location.protocol==='http:')mountRegistration();
      return;
    }
    const id=ap?.id;
    root.innerHTML='<div class="card loading">Reading Wi-Fi settings…</div>';
    try{
      api??=await L.require('simplify.wifi');
      config=await api.load();
    }catch(e){
      state('Unavailable','Check your session and Wi-Fi permissions, then refresh.','offline');
      root.innerHTML='<section class="card empty">'+icon('wifi-off',30)+'<h2>Wi-Fi settings unavailable</h2><p>'+h(api?e.message:'Could not load the Wi-Fi module.')+'</p>'+classic()+'</section>';
      return;
    }
    state(config.writable?'Live data':'Read only');
    render(id);
  }
  const refresh=start(load);
})();
