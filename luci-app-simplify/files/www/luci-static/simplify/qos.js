'use strict';
(()=>{
  const {$,icon,h,link,toast,start,state,dialog}=SW;
  const {header,info,stat,statusCard,check}=NetSettings;
  const root=$('qos'),panel=$('details'),packages=['sqm'];
  const heading=()=>'<header class="hero spread"><h1>Quality of service</h1>'+link('internet','Internet settings')+'</header>';
  let tx,planner,exec,model,writable,dirty=false,locked=false,poller,polling=false,restoring,version=0;
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  async function live(){
    const result=await exec('/usr/libexec/smarterwifi-qos-status',[]);
    return planner.status(result?.code===0?result.stdout:null);
  }
  function unavailable(title,reason){
    state('Read only','','weak');
    root.innerHTML=heading()+'<section class="card empty">'+icon('activity',32)+'<h2>'+h(title)+'</h2><p>'+h(reason)+'</p>'+
      '<button class="btn" id="retry-qos">Check again</button></section>';
    $('retry-qos').onclick=()=>refresh();
  }
  const draft=()=>({enabled:$('qos-enabled').checked,download:$('qos-download').value.trim(),upload:$('qos-upload').value.trim()});
  function status(data){
    const ok=planner.matches(model,data);
    $('net-summary').innerHTML=statusCard('activity',ok?'WAN · '+data.device:'Queue status',
      !ok?'Check settings':data.active?'Shaping active':'Shaping off',
      !ok?'The saved and running queues differ.':data.active?'CAKE is managing both directions.':'Your connection has no SQM limits.',
      stat('Queue','CAKE')+stat('Download',ok&&data.active?planner.mbps(data.download)+' Mbps':'—')+
      stat('Upload',ok&&data.active?planner.mbps(data.upload)+' Mbps':'—'),ok&&data.active?true:null);
    state(!ok?'Check status':writable?'Live data':'Read only',!ok?data.reason||'Queue status changed. Refresh to check the router.':'',ok?'':'weak');
    $('qos-fields').disabled=!writable||!ok;
    if($('review-qos'))$('review-qos').disabled=!ok||!dirty;
  }
  async function poll(){
    if(!model||!$('qos-form')||polling||locked||document.hidden)return;
    const stamp=version;
    polling=true;
    try{
      const data=await live();
      if(stamp===version&&!locked)status(data);
    }catch{
      if(stamp===version&&!locked)status(planner.status(null));
    }finally{polling=false}
  }
  function render(data){
    dirty=false;
    const field=(key,label,glyph)=>'<label class="ns-field" for="qos-'+key+'"><span class="row">'+icon(glyph,17)+label+'</span>'+
      '<span class="qos-value"><input id="qos-'+key+'" inputmode="decimal" maxlength="9" aria-describedby="qos-units-'+key+
      '" value="'+h(planner.mbps(model[key]))+'"><span id="qos-units-'+key+'">Mbps</span></span></label>';
    root.innerHTML=heading()+'<section id="net-summary" class="card ap-card"></section>'+
      (writable?'':info('Your account can view these settings. Sign in with SQM configuration access to edit them.'))+
      '<form id="qos-form" novalidate autocomplete="off"><fieldset id="qos-fields" class="ns-grid">'+
      '<section class="card network-card">'+header('settings-2','Traffic shaping')+check('qos-enabled','Enable smart queues',model.enabled)+
      '<p class="network-caption">Keep calls and games responsive when other devices are downloading files or streaming video.</p>'+
      '<div class="ns-well"><div class="spread"><span>WAN device</span><strong>'+h(model.device)+'</strong></div>'+
      '<div class="spread"><span>Queue algorithm</span><strong>CAKE</strong></div></div>'+
      '<div id="qos-note" class="ns-note" role="status"></div></section>'+
      '<section class="card network-card">'+header('arrow-right-left','Bandwidth limits')+
      field('download','Download','arrow-down')+field('upload','Upload','arrow-up')+
      '<div class="ns-note">'+icon('info',16)+'<span>Start at 90% of each measured speed. For a 100 Mbps download, enter 90 Mbps.</span></div></section>'+
      '</fieldset><p id="qos-error" role="alert" tabindex="-1" class="warning" hidden></p>'+
      (writable?'<div class="wifi-actions spread"><span id="qos-draft" class="network-caption" role="status"></span><div class="row">'+
      '<button type="button" class="btn" id="reset-qos" disabled>Discard</button><button id="review-qos" class="btn primary" disabled>Review changes</button></div></div>':'')+
      '</form>';
    const initial=JSON.stringify(draft());
    function update(){
      $('qos-note').textContent=$('qos-enabled').checked?'These limits apply to all traffic on this WAN.':'Limits stay saved when traffic shaping is off.';
      if(!writable)return;
      dirty=initial!==JSON.stringify(draft());
      $('qos-draft').textContent=dirty?'Unsaved changes':'';
      $('qos-error').hidden=true;
      $('review-qos').disabled=$('reset-qos').disabled=!dirty;
    }
    $('qos-form').onchange=$('qos-form').oninput=update;
    $('qos-form').onsubmit=review;
    if(writable)$('reset-qos').onclick=()=>{dirty=false;refresh();toast('Edits discarded')};
    update();status(data);
  }
  async function read(){
    if(locked)return;
    if(location.protocol!=='https:'){
      root.replaceChildren();state('HTTPS required','Use the router’s HTTPS address to manage traffic shaping.','weak');return;
    }
    if(dirty){
      dialog('Discard unsaved changes?','<p>Reload your saved bandwidth limits and discard this draft?</p><footer><button class="btn" data-dismiss>Keep editing</button><button id="discard-qos" class="btn primary">Discard</button></footer>');
      $('discard-qos').onclick=()=>{dirty=false;panel.close();refresh()};
      return;
    }
    version++;
    model=null;
    root.innerHTML=heading()+'<section class="card loading">Checking WAN queues…</section>';
    if(!tx){
      const [bus,helper,plan]=await Promise.all([L.require('rpc'),L.require('simplify.transaction'),L.require('simplify.qosplan')]);
      tx=helper;planner=plan;
      exec=bus.declare({object:'file',method:'exec',params:['command','params'],reject:true});
    }
    const old=restoring,end=Date.now()+25000;
    restoring=null;
    for(;;){
      const data=await live();
      if(!old&&data.reason)return unavailable('Queues unavailable',data.reason);
      const result=await tx.read(packages);
      if(result.pending)return unavailable('Pending LuCI changes','Review or discard pending changes in LuCI before editing queues.');
      const current=planner.parse(result.values,data);
      if(current.supported&&planner.matches(current,data)&&(!old||old===current.revision)){
        model=current;writable=result.writable;render(data);
        poller??=setInterval(poll,15000);
        return;
      }
      if(!old||Date.now()>=end)return unavailable('Check queue settings',current.reason||'The saved and running queues differ. Check that the SQM service is running and refresh.');
      state('Checking rollback','','weak');
      await pause(1500);
    }
  }
  function review(e){
    e.preventDefault();
    if(!dirty||locked||!writable||$('qos-fields').disabled)return;
    const input=draft();
    let plan;
    try{
      plan=planner.plan(model,input);
      if(!plan.writes.length)throw new Error('There are no changes to apply.');
    }catch(err){
      const error=$('qos-error');
      error.textContent=err.message;error.hidden=false;error.focus();return;
    }
    const details=plan.rows.map(r=>'<div><span class="network-caption">'+h(r.label)+'</span><strong>'+h(r.before)+' → '+h(r.after)+'</strong></div>').join('');
    const note=input.enabled?'These limits affect all devices using the WAN. ':'Traffic shaping will be off. ';
    dialog('Review queue changes','<div class="wifi-diff">'+details+'</div>'+info(note+'OpenWrt will undo unconfirmed changes automatically.')+
      '<footer><button class="btn" data-dismiss>Back</button><button class="btn primary" id="apply-qos">Apply changes</button></footer>');
    $('apply-qos').onclick=async()=>{
      if(locked||JSON.stringify(draft())!==JSON.stringify(input))return panel.close();
      locked=true;dirty=false;version++;
      dialog('Applying changes','<p>OpenWrt is updating traffic shaping. Keep this page open.</p>',false);
      let pending;
      try{
        const data=await live();
        pending=tx.apply(packages,values=>{
          const now=planner.parse(values,data);
          if(!now.supported||now.revision!==model.revision||!planner.matches(now,data))throw new Error();
          const next=planner.plan(now,input);
          if(JSON.stringify(next)!==JSON.stringify(plan))throw new Error();
          return next.writes;
        });
        countdown(await pending,plan.writes);
      }catch(err){
        const message=pending?err.message:'The running queues could not be verified. Check your connection before trying again.';
        dialog('Check traffic shaping','<p>'+h(message)+'</p><footer><button class="btn primary" id="reload-qos">Reload settings</button></footer>',false);
        $('reload-qos').onclick=()=>{locked=false;panel.close();refresh()};
      }
    };
  }
  async function verify(writes){
    const [result,data]=await Promise.all([tx.read(packages),live()]);
    const now=planner.parse(result.values,data);
    if(result.pending||!now.supported||now.id!==model.id||now.device!==model.device||!planner.matches(now,data))throw new Error();
    for(const {id,values} of writes){
      const section=result.values.sqm?.[id];
      if(!section||Object.entries(values).some(([k,v])=>section[k]!==v))throw new Error();
    }
  }
  function countdown({deadline,timeout,canRollback},writes){
    let waiting=false;
    dialog('Keep these changes?','<p>Check your connection. We’ll verify the running queues before saving. OpenWrt will restore the previous settings when the timer ends.</p>'+
      '<div class="countdown"><strong role="timer" id="time-left"></strong><progress id="remain" max="'+timeout+'"></progress></div>'+
      '<p role="alert" class="warning" id="retry"></p><footer>'+(canRollback?'<button class="btn" id="undo-qos">Undo changes</button>':'')+
      '<button class="btn primary" id="keep-qos" disabled>Keep changes</button></footer>',false);
    function remaining(){
      const seconds=Math.max(0,Math.ceil((deadline-Date.now())/1000));
      $('time-left').textContent=seconds+' seconds left';
      $('remain').value=seconds;
      $('keep-qos').disabled=waiting||seconds>timeout-5||!seconds;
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
      let message='The new queues could not be verified yet. Retry, undo the change or wait for automatic rollback.';
      try{
        if(keep){$('keep-qos').textContent='Checking…';await verify(writes)}
        try{if(keep)await tx.confirm();else await tx.rollback()}catch(e){message=e.message;throw e}
        clearInterval(timer);panel.close();locked=false;if(!keep)restoring=model.revision;
        toast(keep?'Traffic shaping saved':'Changes undone');
        refresh();
      }catch{
        $('retry').textContent=message;
        if($('undo-qos'))$('undo-qos').disabled=false;
        $('keep-qos').textContent='Keep changes';
        waiting=false;remaining();
      }
    }
    const timer=setInterval(remaining,300);
    if($('undo-qos'))$('undo-qos').onclick=()=>finish(false);
    $('keep-qos').onclick=()=>finish(true);
    remaining();
  }
  SW.guardChanges(()=>dirty,()=>locked);
  window.addEventListener('pagehide',()=>{clearInterval(poller)});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)restoring?refresh():poll()});
  const refresh=start(read);
})();
