'use strict';
(()=>{
  const {$,h,icon,dialog,state,start,link,toast}=SW;
  const {header,adminLink,statusCard,time,field,select,check,hint,info,stat}=NetSettings;
  const root=$('system'),panel=$('details'),packages=['system'];
  let tx,planner,rpc,model,writable=false,dirty=false,locked=false,polling=false;
  let sample,version=0,restoring,clock,poller,admin,controls,can={};
  const account=$('maincontent').dataset.account,initial=$('maincontent').dataset.initial==='1';
  const maintenanceLink=()=>document.querySelector('#nav [title="Advanced maintenance"]')?.href;
  function confirm(title,text,button,run,caution=false){
    dialog(title,'<p>'+h(text)+'</p><footer><button type="button" class="btn" data-dismiss>Cancel</button>'+
      '<button type="button" class="btn '+(caution?'danger':'primary')+'" id="confirm-admin">'+h(button)+'</button></footer>');
    $('confirm-admin').onclick=async()=>{
      if(locked||dirty)return;
      locked=true;version++;
      try{
        const result=run();
        dialog('Please wait','<p class="row" role="status">'+icon('loader-circle',20)+' Contacting the router…</p>',false);
        await result;
      }catch(e){
        locked=false;
        dialog('Action not confirmed','<p role="alert">'+h(e.message)+'</p><footer><button class="btn" data-dismiss>Close</button></footer>');
      }
    };
  }
  async function password(old,next){
    await admin.run('password',account,old,next,initial);
    locked=false;
    dialog('Password changed','<p>You are being signed out. Use your new admin password to sign back in.</p>',false);
    setTimeout(SW.endSession,1300);
  }
  async function sync(){
    await admin.run('sync',account);
    locked=false;panel.close();toast('Clock synced with this device');await poll();
  }
  async function restart(){
    await admin.run('restart',account);
    controls.clear();sample=null;clearInterval(poller);
    dialog('Restarting router','<p role="status">Waiting for the router to reconnect. Sign in again once it is ready.</p>',false);
    const end=Date.now()+120000;
    // Observe the same HTTPS origin only. Never repeat the reboot request.
    let down=false;
    const check=async()=>{
      try{
        const r=await fetch(location.pathname,{cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(4000)});
        if(r.status===403||r.type==='opaqueredirect'||(down&&r.ok)){
          locked=false;location.reload();return;
        }
      }catch{down=true}
      if(Date.now()<end)return setTimeout(check,3000);
      locked=false;
      dialog('Check your connection','<p>Reconnect to the router network and reload this page. Do not restart it again while it is starting up.</p><footer><button class="btn primary" id="reconnect-router">Reload page</button></footer>',false);
      $('reconnect-router').onclick=()=>location.reload();
    };
    setTimeout(check,3500);
  }
  function reset(){locked=false;location.assign(maintenanceLink())}
  function remember(tab){
    const hash=tab==='general'?'':'#'+tab;
    if(location.hash!==hash)history.replaceState(null,'',location.pathname+location.search+hash);
  }
  window.addEventListener('hashchange',()=>{if(!locked)controls?.select(location.hash.slice(1))});
  window.addEventListener('pagehide',()=>controls?.clear());
  const advanced=()=>adminLink('Advanced system','Advanced system');
  const heading=()=>'<header class="hero spread"><h1>System settings</h1>'+advanced()+'</header>';
  const formatZone=z=>z.replaceAll('_',' ').replaceAll('/',' / ');
  function local(epoch,zone){
    try{
      const date=new Date(epoch*1000);
      const day=date.toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:zone});
      const hour=date.toLocaleTimeString('en-GB',{hourCycle:'h23',timeZone:zone});
      return {day,hour};
    }catch{return null}
  }
  function tick(){
    if(!sample||document.hidden||!$('router-time'))return;
    // The router supplies Unix time. Advance from the last successful sample, not the browser clock.
    controls?.clock();
    const delta=Math.floor((performance.now()-sample.at)/1000);
    const now=sample.epoch+delta, current=model.customZone?null:local(now,model.zone);
    const {day,hour}=current||local(now,'UTC');
    $('router-time').textContent=hour;
    $('router-date').textContent=day;
    $('clock-label').textContent=current?'Router time':'UTC time';
    $('router-uptime').textContent=time(sample.uptime+delta);
    const zone=$('zonename').value;
    const preview=zone===model.zone&&model.customZone?null:local(now,zone);
    $('zone-preview').textContent=preview?
      (zone===model.zone?'Current time':'After applying')+' · '+preview.day+' · '+preview.hour:
      'Local time unavailable for this zone. The clock above uses UTC.';
  }
  async function live(){
    const [board,info,clock,service]=await Promise.all([
      rpc.board(),rpc.info(),rpc.time(),rpc.service('sysntpd').catch(()=>null)
    ]);
    if(!Number.isFinite(clock?.result)||!Number.isFinite(info?.uptime)||typeof board?.hostname!=='string')throw new Error();
    return {at:performance.now(),epoch:clock.result,uptime:info.uptime,host:board.hostname,
      firmware:[board.release?.distribution,board.release?.version,board.release?.target].filter(Boolean).join(' · '),
      service:service?.sysntpd};
  }
  function updateStatus(data){
    sample=data;
    $('live-hostname').textContent=data.host;
    const running=data.service?.running;
    $('ntp-state').textContent=running===true?'Running':running===false?'Stopped':'Unavailable';
    $('ntp-dot').className='dot'+(running===true?'':' idle');
    state(writable?'Live data':'Read only');
    tick();
  }
  async function poll(){
    if(!model||!$('system-form')||polling||locked||document.hidden)return;
    const stamp=version;
    polling=true;
    try{
      const data=await live();
      if(stamp===version&&!locked)updateStatus(data);
    }catch{
      if(stamp===version&&!locked){
        sample=null;
        state('Disconnected','The clock and status have stopped updating. Check your connection and refresh.','offline');
      }
    }finally{polling=false}
  }
  function draft(){
    const enabled=model.ntp&&$('ntp-enabled').checked;
    return {hostname:$('hostname').value.trim(),zone:$('zonename').value,enabled,
      servers:enabled?$('ntp-servers').value.split('\n').map(v=>v.trim()).filter(Boolean):model.servers};
  }
  function update(){
    const d=draft();
    if(model.ntp){
      $('ntp-servers').disabled=!d.enabled;
      $('ntp-help').textContent=!d.enabled?'Turning off sync keeps the saved server list.':
        'Enter one address per line.'+(model.dhcp?' DHCP can also supply servers.':'');
    }
    dirty=writable&&(d.hostname!==model.hostname||d.zone!==model.zone||d.enabled!==model.enabled||
      JSON.stringify(d.servers)!==JSON.stringify(model.servers));
    if(writable){
      $('system-draft').textContent=dirty?'Unsaved changes':'';
      $('reset-system').disabled=$('review-system').disabled=!dirty;
    }
    $('system-error').hidden=true;
    tick();
  }
  function render(data){
    const options=Object.keys(model.known).sort().filter(z=>z!=='UTC').map(z=>[z,formatZone(z)]);
    options.unshift(['UTC','UTC']);
    if(model.customZone){
      const i=options.findIndex(([name])=>name===model.zone);
      if(i!==-1)options.splice(i,1);
      options.unshift([model.zone,formatZone(model.zone)+' (custom)']);
    }
    const summary=statusCard('router','Router online',data.host,data.firmware,
      stat('Date','—')+stat('Router time','—')+stat('Uptime','—'));
    const ntp=model.ntp?check('ntp-enabled','Automatic time sync',model.enabled)+
      '<label for="ntp-servers" class="ns-field">NTP servers<textarea id="ntp-servers" rows="4" spellcheck="false" autocomplete="off" autocapitalize="none" aria-describedby="ntp-help" placeholder="time.example.org">'+
      h(model.servers.join('\n'))+'</textarea></label><p id="ntp-help" class="network-caption"></p>':
      info('Use advanced system settings to configure this time service.');
    root.innerHTML=heading()+'<section id="net-summary" class="card ap-card">'+summary+'</section>'+
      (writable?'':info('Your account can view these settings. Sign in with system configuration access to edit them.'))+
      '<form id="system-form" novalidate autocomplete="off"><fieldset class="ns-grid" '+(writable?'':'disabled')+'>'+
      '<section class="card network-card">'+header('settings','Router identity')+
      field('hostname','Hostname',model.hostname,'Router name','maxlength="63" aria-describedby="host-help"')+
      '<p id="host-help" class="network-caption">This name identifies the router on your network.</p>'+
      select('zonename','Time zone',options,model.zone)+
      '<div class="ns-note">'+icon('clock-3',16)+'<span id="zone-preview"></span></div></section>'+
      '<section class="card network-card"><div class="spread ntp-title">'+header('clock-3','Network time')+
      '<span class="pill"><i id="ntp-dot" class="dot idle"></i><span id="ntp-state"></span></span></div>'+ntp+'</section></fieldset>'+
      '<p class="warning" id="system-error" role="alert" tabindex="-1" hidden></p>'+
      (writable?'<div class="spread wifi-actions"><span id="system-draft" class="network-caption" role="status"></span><div class="row">'+
      '<button id="reset-system" type="button" class="btn" disabled>Discard</button>'+
      '<button id="review-system" class="btn primary" disabled>Review changes</button></div></div>':'')+
      '</form>';
    root.querySelector('.ap-heading h2').id='live-hostname';
    root.querySelector('.ns-stats>div:nth-child(2) span').id='clock-label';
    const ids=['router-date','router-time','router-uptime'];
    root.querySelectorAll('.ns-stats strong').forEach((el,i)=>el.id=ids[i]);
    const form=$('system-form');
    form.oninput=form.onchange=update;
    form.onsubmit=review;
    if(writable)$('reset-system').onclick=()=>{render(sample||data);toast('Edits discarded')};
    controls=AdminPanel.mount({$,h,header,link,icon,toast,account,initial,can,demo:false,tab:location.hash.slice(1),remember,
      busy:()=>locked,dirty:()=>dirty,confirm,password,sync,restart,reset});
    updateStatus(data);
    update();
  }
  async function read(){
    if(locked)return;
    if(location.protocol!=='https:'){
      root.replaceChildren();
      state('HTTPS required','Use the router’s HTTPS address to manage system settings.','weak');
      return;
    }
    if(dirty){
      dialog('Discard unsaved changes?','<p>Reload your saved system settings and discard this draft?</p><footer><button class="btn" data-dismiss>Keep editing</button><button id="discard-system" class="btn primary">Discard</button></footer>');
      $('discard-system').onclick=()=>{dirty=false;panel.close();refresh()};
      return;
    }
    version++;
    model=sample=null;
    root.innerHTML=heading()+'<section class="card loading">Reading system settings…</section>';
    if(!tx){
      const [bus,helper,plan]=await Promise.all([L.require('rpc'),L.require('simplify.transaction'),L.require('simplify.systemplan')]);
      const method=(object,method,params=[])=>bus.declare({object,method,params,reject:true});
      rpc={board:method('system','board'),info:method('system','info'),time:method('luci','getUnixtime'),
        zones:method('luci','getTimezones'),service:method('rc','list',['name'])};
      planner=plan;tx=helper;
    }
    const before=restoring,end=Date.now()+25000;
    restoring=null;
    admin??=await L.require('simplify.administration');
    const list=await rpc.zones();
    can=await admin.permissions(account).catch(()=>({}));
    can.reset=can.reset&&!!maintenanceLink();
    for(;;){
      const result=await tx.read(packages);
      if(result.pending){
        state('Pending changes','','weak');
        root.innerHTML=heading()+'<section class="card empty">'+icon('clock-3',30)+'<h2>Pending LuCI changes</h2><p>Review or discard pending changes in LuCI, then refresh this page.</p></section>';
        return;
      }
      const data=await live();
      model=planner.parse(result.values,list,data.service);
      if(!model.supported){
        state('Read only');
        root.innerHTML=heading()+'<section class="card empty">'+icon('settings',30)+'<h2>Advanced configuration</h2><p>'+h(model.reason)+'</p></section>';
        return;
      }
      if(!before||before===model.revision){
        writable=result.writable;
        render(data);
        clock??=setInterval(tick,1000);
        poller??=setInterval(poll,20000);
        return;
      }
      if(Date.now()>=end)throw new Error();
      state('Checking rollback','','weak');
      await new Promise(resolve=>setTimeout(resolve,1500));
    }
  }
  function review(e){
    e.preventDefault();
    if(!dirty||locked||!writable)return;
    const input=draft();
    let plan;
    try{
      plan=planner.plan(model,input);
      if(!plan.writes.length)throw new Error('There are no changes to apply.');
    }catch(err){
      const error=$('system-error');
      error.textContent=err.message;error.hidden=false;error.focus();return;
    }
    const details=plan.rows.map(r=>'<div><span class="network-caption">'+h(r.label)+'</span><strong>'+h(r.before)+' → '+h(r.after)+'</strong></div>').join('');
    const note=input.hostname===model.hostname?'':'Use the router’s IP address if the previous hostname stops working. ';
    dialog('Review system changes','<div class="wifi-diff">'+details+'</div>'+info(note+'OpenWrt will undo unconfirmed changes automatically.')+
      '<footer><button class="btn" data-dismiss>Back</button><button class="btn primary" id="apply-system">Apply changes</button></footer>');
    $('apply-system').onclick=async()=>{
      if(locked||JSON.stringify(draft())!==JSON.stringify(input))return panel.close();
      locked=true;dirty=false;version++;
      dialog('Applying changes','<p>OpenWrt is updating the system settings. Keep this page open.</p>',false);
      let pending;
      try{
        const [data,list]=await Promise.all([live(),rpc.zones()]);
        pending=tx.apply(packages,values=>{
          const now=planner.parse(values,list,data.service);
          if(!now.supported||now.revision!==model.revision)throw new Error();
          const next=planner.plan(now,input);
          if(JSON.stringify(next)!==JSON.stringify(plan))throw new Error();
          return next.writes;
        });
        countdown(await pending,plan.writes);
      }catch(err){
        const message=pending?err.message:'The system settings could not be verified. Check the connection before trying again.';
        dialog('Check system settings','<p>'+h(message)+'</p><footer><button class="btn primary" id="reload-system">Reload settings</button></footer>',false);
        $('reload-system').onclick=()=>{locked=false;panel.close();refresh()};
      }
    };
  }
  async function verify(writes){
    const [result,data]=await Promise.all([tx.read(packages),live()]);
    if(result.pending)throw new Error();
    for(const {id,values} of writes){
      const section=result.values.system?.[id];
      if(!section)throw new Error();
      for(const [name,value] of Object.entries(values)){
        if(value===''?section[name]!==undefined:JSON.stringify(section[name])!==JSON.stringify(value))throw new Error();
      }
      if(values.hostname&&data.host!==values.hostname)throw new Error();
      if(id==='ntp'&&values.enabled==='0'&&data.service?.running!==false)throw new Error();
    }
  }
  function countdown({deadline,timeout,canRollback},writes){
    let waiting=false;
    dialog('Keep these changes?','<p>Check that you can still reach the router. OpenWrt will restore the previous settings when the timer ends.</p>'+
      '<div class="countdown"><strong role="timer" id="time-left"></strong><progress id="remain" max="'+timeout+'"></progress></div>'+
      '<p role="alert" class="warning" id="retry"></p><footer>'+(canRollback?'<button class="btn" id="undo-system">Undo changes</button>':'')+
      '<button class="btn primary" id="keep-system" disabled>Keep changes</button></footer>',false);
    function remaining(){
      const seconds=Math.max(0,Math.ceil((deadline-Date.now())/1000));
      $('time-left').textContent=seconds+' seconds left';
      $('remain').value=seconds;
      $('keep-system').disabled=waiting||seconds>timeout-5||!seconds;
      if(!seconds&&!waiting){
        clearInterval(timer);
        dialog('Confirmation timed out','<p>Waiting for OpenWrt to restore your previous settings…</p>',false);
        setTimeout(()=>{restoring=model.revision;locked=false;panel.close();refresh()},4500);
      }
    }
    async function finish(keep){
      if(waiting)return;
      waiting=true;
      panel.querySelectorAll('button').forEach(b=>b.disabled=true);
      $('retry').textContent='';
      let message='Unable to verify the new settings. Retry, undo the change or wait for automatic rollback.';
      try{
        if(keep){$('keep-system').textContent='Checking…';await verify(writes)}
        try{if(keep)await tx.confirm();else await tx.rollback()}catch(e){message=e.message;throw e}
        clearInterval(timer);panel.close();locked=false;
        toast(keep?'System settings saved':'Changes undone');
        refresh();
      }catch{
        $('retry').textContent=message;
        if($('undo-system'))$('undo-system').disabled=false;
        $('keep-system').textContent='Keep changes';
        waiting=false;remaining();
      }
    }
    const timer=setInterval(remaining,300);
    if($('undo-system'))$('undo-system').onclick=()=>finish(false);
    $('keep-system').onclick=()=>finish(true);
    remaining();
  }
  SW.guardChanges(()=>dirty,()=>locked);
  window.addEventListener('pagehide',()=>{clearInterval(clock);clearInterval(poller)});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)restoring?refresh():poll()});
  const refresh=start(read);
})();
