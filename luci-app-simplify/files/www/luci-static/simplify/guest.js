'use strict';
(()=>{
  const {$,h,icon,dialog,state,start,link,toast}=SW;
  const {header,adminLink,statusCard,field,check,info,stat}=NetSettings;
  const root=$('guest'),panel=$('details');
  let tx,planner,model,locked=false,dirty=false;
  const heading=()=>'<header class="hero spread"><h1>Guest Wi-Fi</h1>'+link('wifi','Wi-Fi settings')+'</header>';
  const advanced=()=>adminLink('Advanced wireless','Advanced wireless');
  const clean=()=>{if($('guest-key'))$('guest-key').value='';dirty=false};
  const draft=()=>({ssid:$('guest-ssid').value,key:$('guest-key').value,enabled:!!$('guest-enabled')?.checked});
  function render(result){
    model=result.model;
    const {writable,live}=result;
    const {exists,enabled,ssid,band}=model;
    const summary=statusCard('wifi',!live.ready?'Check isolation':enabled?'Broadcasting':exists?'Switched off':'Not set up',
      exists?ssid:'Guest network',exists?'Isolated guest network':'Set up privately before sharing access',
      stat('Band',band)+stat('Security','WPA2')+stat('Clients',enabled?String(live.clients??'—'):'0'),enabled&&live.ready?true:null);
    const note=!live.ready?'Unable to verify the firewall or guest bridge. Check advanced settings and refresh.':
      !writable?'Your session has read-only access to guest settings.':'';
    const facts=[['shield-check','Home network blocked','Guests can reach the WAN. Router access is limited to DNS and DHCP.'],
      ['monitor-smartphone','Client isolation','Guest devices cannot connect directly to each other over Wi-Fi.'],
      ['network','Separate address pool','192.168.77.100–199 · 4-hour leases']];
    root.innerHTML=heading()+'<section id="net-summary" class="card ap-card">'+summary+'</section>'+(note?info(note):'')+
      '<form id="guest-form" autocomplete="off" novalidate><fieldset class="ns-grid" '+(writable?'':'disabled')+'>'+
      '<section class="card network-card">'+header('wifi','Guest access')+
      (exists?check('guest-enabled','Broadcast guest Wi-Fi',enabled):
        '<p class="network-caption">Set up the network on '+h(band)+'. Once OpenWrt verifies isolation, you can switch on broadcasting.</p>')+
      field('guest-ssid','Network name (SSID)',ssid,'Guest network','maxlength="32"')+
      '<label class="ns-field" for="guest-key">'+(exists?'New password':'Password')+
      '<span class="guest-pass"><input id="guest-key" type="password" autocomplete="new-password" spellcheck="false" maxlength="63" aria-describedby="guest-help" placeholder="'+
      (exists?'Leave blank to keep your password':'Create a guest password')+'"><button id="guest-show" type="button" class="iconbtn" aria-label="Show password">'+icon('eye')+'</button></span></label>'+
      '<p id="guest-help" class="network-caption">Use 12–63 printable ASCII characters. Choose a different password from your home network.</p></section>'+
      '<section class="card network-card">'+header('shield-check','Access limits')+facts.map(([glyph,title,detail])=>
        '<div class="row guest-rule"><span class="network-glyph">'+icon(glyph,21)+'</span><div><strong>'+h(title)+'</strong><p class="network-caption">'+h(detail)+'</p></div></div>').join('')+
      '</section></fieldset><p id="guest-error" class="warning" role="alert" tabindex="-1" hidden></p>'+
      (writable?'<div class="spread wifi-actions"><span id="guest-draft" class="network-caption" role="status"></span><div class="row">'+
      '<button type="button" id="reset-guest" class="btn" disabled>Discard</button><button class="btn primary" id="review-guest" disabled>Review changes</button></div></div>':'')+
      '</form><div class="spread ns-related">'+link('devices','Connected devices')+advanced()+'</div>';
    state(!live.ready?'Check status':writable?'Live data':'Read only','',live.ready?'':'weak');
    if(!writable)return;
    $('guest-show').onclick=()=>{
      const input=$('guest-key'),visible=input.type==='password';
      input.type=visible?'text':'password';
      $('guest-show').setAttribute('aria-label',visible?'Hide password':'Show password');
      $('guest-show').innerHTML=icon(visible?'eye-off':'eye');
    };
    $('guest-form').oninput=$('guest-form').onchange=()=>{
      const d=draft();
      dirty=d.enabled!==enabled||d.ssid!==ssid||!!d.key;
      $('review-guest').disabled=$('reset-guest').disabled=!dirty;
      $('guest-draft').textContent=dirty?'Unsaved changes':'';
      $('guest-error').hidden=true;
    };
    $('guest-form').onsubmit=review;
    $('reset-guest').onclick=()=>{clean();render(result);toast('Edits discarded')};
  }
  async function read(){
    if(locked)return;
    if(location.protocol!=='https:'){
      root.replaceChildren();state('HTTPS required','Use HTTPS to manage guest Wi-Fi.','weak');return;
    }
    if(dirty){
      dialog('Discard unsaved changes?','<p>Reload the saved guest settings and discard this draft?</p><footer><button class="btn" data-dismiss>Keep editing</button><button id="discard-guest" class="btn primary">Discard</button></footer>');
      $('discard-guest').onclick=()=>{clean();panel.close();refresh()};
      return;
    }
    root.innerHTML=heading()+'<section class="card loading">Checking isolation…</section>';
    if(!tx)[tx,planner]=await Promise.all([L.require('simplify.guesttx'),L.require('simplify.guestplan')]);
    let result;
    try{result=await tx.read()}catch(e){
      state('Check settings','','weak');
      root.innerHTML=heading()+'<section class="card empty">'+icon('shield-alert',30)+'<h2>Guest settings unavailable</h2><p>'+h(e.message)+'</p>'+advanced()+'</section>';
      return;
    }
    if(!result.model.supported){
      state('Read only');
      root.innerHTML=heading()+'<section class="card empty">'+icon('shield-alert',30)+'<h2>Advanced configuration</h2><p>'+h(result.model.reason)+'</p>'+advanced()+'</section>';
      return;
    }
    render(result);
  }
  function review(e){
    e.preventDefault();
    if(!dirty||locked)return;
    let rows;
    try{rows=planner.plan(model,draft()).rows}
    catch(e){const error=$('guest-error');error.textContent=e.message;error.hidden=false;error.focus();return}
    const details=rows.map(r=>'<div><span class="network-caption">'+h(r.label)+'</span><strong>'+h(r.before)+' → '+h(r.after)+'</strong></div>').join('');
    dialog('Review guest Wi-Fi','<div class="wifi-diff">'+details+'</div>'+info('Wi-Fi may disconnect briefly. Reconnect to your home network to confirm. OpenWrt will undo unconfirmed changes.')+
      '<footer><button class="btn" data-dismiss>Back</button><button class="btn primary" id="apply-guest">Apply changes</button></footer>');
    $('apply-guest').onclick=async()=>{
      if(locked)return;
      locked=true;
      const input=draft();clean();
      dialog('Applying changes','<p>OpenWrt is updating guest access. Keep this page open.</p>',false);
      try{countdown(await tx.apply(input,rows))}
      catch(err){
        dialog('Check guest settings','<p>'+h(err.message)+'</p><footer><button class="btn primary" id="reload-guest">Reload settings</button></footer>',false);
        $('reload-guest').onclick=()=>{locked=false;panel.close();refresh()};
      }finally{input.key=''}
    };
  }
  function countdown({deadline,timeout,canRollback}){
    let waiting=false;
    dialog('Keep these changes?','<p>Check that you can still reach the router. OpenWrt will restore the previous settings when the timer ends.</p>'+
      '<div class="countdown"><strong role="timer" id="time-left"></strong><progress id="remain" max="'+timeout+'"></progress></div>'+
      '<p role="alert" class="warning" id="retry"></p><footer>'+(canRollback?'<button class="btn" id="undo-guest">Undo changes</button>':'')+
      '<button class="btn primary" id="keep-guest" disabled>Keep changes</button></footer>',false);
    function remaining(){
      const seconds=Math.max(0,Math.ceil((deadline-Date.now())/1000));
      $('time-left').textContent=seconds+' seconds left';
      $('remain').value=seconds;
      $('keep-guest').disabled=waiting||seconds>timeout-7||!seconds;
      if(!seconds&&!waiting){
        clearInterval(timer);
        dialog('Confirmation timed out','<p>Waiting for OpenWrt to restore your previous settings…</p>',false);
        setTimeout(()=>{locked=false;panel.close();refresh()},6000);
      }
    }
    async function finish(keep){
      if(waiting)return;
      waiting=true;
      panel.querySelectorAll('button').forEach(b=>b.disabled=true);
      $('retry').textContent='';
      let message='Unable to verify the new settings. Retry, undo the change or wait for automatic rollback.';
      try{
        if(keep){$('keep-guest').textContent='Checking…';}
        try{if(keep)await tx.confirm();else await tx.rollback()}catch(e){message=e.message;throw e}
        clearInterval(timer);panel.close();locked=false;
        toast(keep?'Guest settings saved':'Changes undone');
        refresh();
      }catch{
        $('retry').textContent=message;
        if($('undo-guest'))$('undo-guest').disabled=false;
        $('keep-guest').textContent='Keep changes';
        waiting=false;remaining();
      }
    }
    const timer=setInterval(remaining,300);
    if($('undo-guest'))$('undo-guest').onclick=()=>finish(false);
    $('keep-guest').onclick=()=>finish(true);
    remaining();
  }
  SW.guardChanges(()=>dirty,()=>locked);
  window.addEventListener('pagehide',clean);
  const refresh=start(read);
})();
