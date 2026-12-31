'use strict';
// Shared editor for the Internet and Network pages. LuCI supplies routing,
// the authenticated transport, per-session staging and the rollback timer.
const NetSettings=(()=>{
  const {$,icon,h,dialog,toast,state,start,stat,statusCard}=SW;
  const id=$('maincontent').dataset.page, root=$(id), panel=$('details');
  const wan=id==='internet';
  const names=wan?['network']:['network','dhcp'];
  const title=wan?'Internet (WAN)':'Network settings';
  const option=(value,text,selected,disabled=false)=>`<option value="${h(value)}"${value===selected?' selected':''}${disabled?' disabled':''}>${h(text)}</option>`;
  const select=(key,label,options,value)=>`<label class="ns-field" for="${key}">${h(label)}
    <select id="${key}">${options.map(([v,t,disabled])=>option(v,t,value,disabled)).join('')}</select></label>`;
  const field=(key,label,value,place='',opts='')=>`<label class="ns-field" for="${key}">${h(label)}
    <input id="${key}" spellcheck="false" autocapitalize="none" autocomplete="off" value="${h(value??'')}" placeholder="${h(place)}" ${opts}></label>`;
  const check=(key,label,value)=>`<label class="spread toggle-row" for="${key}">${h(label)}
    <input type="checkbox" role="switch" class="switch" id="${key}"${value?' checked':''}></label>`;
  const hint=(msg,role='')=>`<p class="network-caption ${role}">${h(msg)}</p>`;
  const header=(glyph,text)=>`<h2 class="row">${icon(glyph,21)}${h(text)}</h2>`;
  const info=(msg,style='')=>`<div class="inset-info ${style}">${icon('info',17)}<span>${h(msg)}</span></div>`;
  function adminLink(name,label){
    const href=document.querySelector('#nav [title="'+name+'"]')?.href;
    return href?`<a class="link row" href="${h(href)}">${h(label)}${icon('chevron-right',16)}</a>`:'';
  }
  const classic=()=>wan?adminLink('Interfaces','Advanced interfaces'):adminLink('DHCP and DNS','DHCP and DNS');
  const heading=()=>`<header class="hero spread"><h1>${title}</h1>${classic()}</header>`;
  const time=n=>{
    if(!Number.isFinite(n)||n<0)return '—';
    const m=Math.floor(n/60),hr=Math.floor(m/60),d=Math.floor(hr/24);
    return d?d+'d '+hr%24+'h':hr?hr+'h '+m%60+'m':m?m+'m':Math.floor(n)+'s';
  };
  function mount(screen){
    let tx, planner, dump, leases, model, writable=false, dirty=false, locked=false, loading=false;
    let initial='',polling=false,timer,version=0,restoring=false;
    const finishInput=()=>{
      for(const key of ['account','secret'])if($(key))$(key).value='';
      dirty=false;
    };
    const getData=async()=>{
      const [net,dhcp]=await Promise.all([dump(),wan?null:leases().catch(()=>null)]);
      if(!Array.isArray(net?.interface))throw new Error();
      return {interfaces:net.interface,link:net.interface.find(n=>n.interface===(wan?'wan':'lan')),
        leases:Array.isArray(dhcp?.dhcp_leases)?dhcp.dhcp_leases:null};
    };
    const update=()=>{
      if(!writable||locked||!$('net-form'))return;
      dirty=screen.signature()!==initial;
      $('review-net').disabled=$('reset-net').disabled=!dirty;
      $('net-status').textContent=dirty?'Unsaved changes':'';
      $('net-error').hidden=true;
    };
    function render(live){
      const note=writable?'':info(model.reason||'Read-only access. Your account can view these settings.');
      root.innerHTML=heading()+`<section id="net-summary" class="card ap-card"></section>${note}
        <form id="net-form" autocomplete="off" novalidate>
        <fieldset class="ns-grid" ${writable?'':'disabled'}>${screen.editor(model)}</fieldset>
        <p id="net-error" class="warning" role="alert" hidden></p>
        ${writable?`<div class="spread wifi-actions"><span id="net-status" class="network-caption" role="status"></span><div class="row">
          <button type="button" id="reset-net" class="btn" disabled>Discard</button>
          <button type="submit" id="review-net" class="btn primary" disabled>Review changes</button></div></div>`:''}
        </form>${screen.more(model)}`;
      screen.bind(model,planner);
      initial=screen.signature();
      $('net-form').oninput=update;
      $('net-form').onchange=update;
      $('net-form').onsubmit=review;
      if(writable)$('reset-net').onclick=()=>{finishInput();render(latest);toast('Edits discarded')};
      showLive(live);
    }
    let latest;
    function showLive(live){
      latest=live;
      screen.live(model,live);
      const partial=!live.link||(!wan&&!live.leases);
      state(partial?'Partial data':writable?'Live data':'Read only',partial?'Some live readings are unavailable. Check the interface and your LuCI permissions.':'',partial?'weak':'');
    }
    async function poll(){
      if(locked||loading||polling||document.hidden||!$('net-form'))return;
      const stamp=version;
      polling=true;
      try{
        const live=await getData();
        if(!locked&&stamp===version&&$('net-form'))showLive(live);
      }catch{
        if(stamp===version&&!locked)state('Disconnected','Readings may be out of date. Check the connection before applying changes.','offline');
      }finally{polling=false}
    }
    // The browser's countdown and rpcd's timer start on different machines.
    // Wait for the saved configuration, allowing for service restarts and
    // ignoring changes in live addresses, renewals and uptime.
    async function snapshot(){
      const fields=wan?['proto','address','prefix','gateway','dnsMode','dns','metric','hasUsername','hasPassword']:
        ['ip','mask','start','end','enabled','lease'];
      const until=Date.now()+25000;
      for(;;){
        try{
          const result=await tx.read(names);
          const live=await getData();
          if(!restoring||result.pending)return [result,live];
          const saved=planner.parse(result.values,live.interfaces);
          if(saved.supported&&fields.every(k=>JSON.stringify(saved[k])===JSON.stringify(model[k])))return [result,live];
        }catch(e){if(!restoring)throw e}
        if(Date.now()>=until)throw new Error();
        state('Checking rollback','','weak');
        await new Promise(resolve=>setTimeout(resolve,1600));
      }
    }
    async function read(){
      if(locked)return;
      if(dirty){
        dialog('Discard unsaved changes?',`<p>Reload the current router settings and discard your edits?</p><footer>
          <button class="btn" data-dismiss>Keep editing</button><button class="btn primary" id="clear-net">Discard</button></footer>`);
        $('clear-net').onclick=()=>{finishInput();panel.close();refresh()};
        return;
      }
      if(location.protocol!=='https:'){
        state('HTTPS required','Use the router’s HTTPS address to manage network settings.','weak');
        root.replaceChildren();return;
      }
      version++;loading=true;
      root.innerHTML=heading()+'<div class="card loading">Reading network settings…</div>';
      try{
        if(!dump){
          const [rpc,helper,plan]=await Promise.all([L.require('rpc'),L.require('simplify.transaction'),L.require(wan?'simplify.wanplan':'simplify.lanplan')]);
          tx=helper;planner=plan;
          dump=rpc.declare({object:'network.interface',method:'dump',reject:true});
          leases=rpc.declare({object:'luci-rpc',method:'getDHCPLeases',reject:true});
        }
        let [result,live]=await snapshot();
        restoring=false;
        if(result.pending){
          state('Pending changes','','weak');
          root.innerHTML=heading()+`<section class="card empty">${icon('clock-3',30)}<h2>Pending LuCI changes</h2>
            <p>Review or discard the pending changes in LuCI before editing here. Then refresh this page.</p>${classic()}</section>`;
          return;
        }
        // rpcd can finish a rollback before netifd has rebuilt the interface.
        // Give the live driver time to catch up with the persisted configuration.
        const proto=result.values?.network?.wan?.proto;
        if(wan&&proto){
          for(let i=0;i<8&&(!live.link||live.link.pending||live.link.proto!==proto);i++){
            state('Reconnecting','','weak');
            await new Promise(resolve=>setTimeout(resolve,1250));
            live=await getData();
          }
        }
        model=planner.parse(result.values,live.interfaces);
        result.values=null;
        writable=result.writable&&model.supported;
        if(!model.supported){
          state('Read only');
          root.innerHTML=heading()+`<section class="card empty">${icon('settings-2',30)}<h2>Advanced configuration</h2>
            <p>${h(model.reason)}</p>${adminLink('Interfaces','Open LuCI Interfaces')}</section>`;
          return;
        }
        render(live);
        timer??=setInterval(poll,Math.max(10,Number(L.env.pollinterval)||10)*1000);
      }finally{loading=false;restoring=false}
    }
    function review(e){
      e.preventDefault();
      if(!dirty||!writable||locked)return;
      let rows,warning,signature;
      try{
        const draft=screen.draft();
        rows=planner.plan(model,draft).rows;
        if(!rows.length)throw new Error('There are no changes to apply.');
        warning=screen.warning(model,draft);
        signature=screen.signature();
      }catch(err){
        $('net-error').textContent=err.message;
        $('net-error').hidden=false;
        $('net-error').scrollIntoView({block:'nearest'});
        return;
      }
      dialog(wan?'Review WAN changes':'Review network changes',`<p>Check the changes before applying them to this router.</p>
        <div class="wifi-diff">${rows.map(r=>`<div><span class="network-caption">${h(r.label)}</span><strong>${h(r.before)} → ${h(r.after)}</strong></div>`).join('')}</div>
        ${info(warning+' Confirm after reconnecting. OpenWrt will undo unconfirmed changes automatically.')}
        <footer><button class="btn" data-dismiss>Back</button><button class="btn primary" id="apply-net">Apply changes</button></footer>`);
      $('apply-net').onclick=()=>apply(signature,rows);
    }
    async function apply(signature,rows){
      if(locked||!writable||screen.signature()!==signature)return panel.close();
      const input=screen.draft();
      const changedIP=!wan&&input.ip!==model.ip;
      locked=true;version++;
      finishInput();
      dialog('Applying changes','<p>OpenWrt is updating the network. Keep this page open.</p>',false);
      let safe='The router could not be reached. Check the network and refresh.';
      try{
        const {interfaces}=await getData();
        let pending=tx.apply(names,values=>{
          const current=planner.parse(values,interfaces);
          if(!current.supported||current.revision!==model.revision)throw new Error();
          const next=planner.plan(current,input);
          if(JSON.stringify(next.rows)!==JSON.stringify(rows))throw new Error();
          return next.writes;
        });
        let txInfo;
        try{txInfo=await pending}catch(err){safe=err.message;throw err}
        confirmEdit(txInfo,changedIP?input.ip:null);
      }catch{
        dialog('Check network settings',`<p>${h(safe)}</p><footer><button class="btn primary" id="reload-net">Reload settings</button></footer>`,false);
        $('reload-net').onclick=()=>{locked=false;panel.close();refresh()};
      }finally{input.password='';input.username=''}
    }
    function confirmEdit({deadline,timeout,canRollback},newIP){
      let waiting=false;
      const notice=newIP?'The new router address is '+newIP+'. Renew your device address if necessary. Keep this management page open.':
        'Check that the connection works before keeping the new settings.';
      dialog('Keep these changes?',`<p>${h(notice)} OpenWrt will restore your previous settings when the timer ends.</p>
        <div class="countdown"><strong id="time-left" role="timer"></strong><progress id="remain" max="${timeout}"></progress></div>
        <p id="retry" class="warning" role="alert"></p><footer>
          ${canRollback?'<button class="btn" id="undo-net">Undo changes</button>':''}
          <button class="btn primary" id="keep-net" disabled>Keep changes</button></footer>`,false);
      function tick(){
        const seconds=Math.max(0,Math.ceil((deadline-Date.now())/1000));
        $('time-left').textContent=seconds+' seconds left';
        $('remain').value=seconds;
        if(!waiting)$('keep-net').disabled=seconds>timeout-4;
        if(!seconds&&!waiting){
          clearInterval(clock);
          dialog('Confirmation timed out','<p>Waiting for OpenWrt to restore the previous settings…</p>',false);
          setTimeout(()=>{restoring=true;locked=false;panel.close();refresh()},4500);
        }
      }
      const clock=setInterval(tick,300);
      async function finish(keep){
        if(waiting)return;
        waiting=true;
        for(const b of panel.querySelectorAll('button'))b.disabled=true;
        $('retry').textContent='';
        let message='The connection is unavailable. Reconnect before confirming or wait for automatic rollback.';
        try{
          if(keep){
            const {link}=await getData();
            if(!link||(!wan&&!link.up))throw new Error();
            if(newIP&&!link['ipv4-address']?.some(a=>a.address===newIP))throw new Error();
          }
          try{if(keep)await tx.confirm();else await tx.rollback()}catch(e){message=e.message;throw e}
          clearInterval(clock);
          locked=false;panel.close();
          toast(keep?'Settings saved':'Changes undone');
          refresh();
        }catch{
          $('retry').textContent=message;
          waiting=false;
          if($('undo-net'))$('undo-net').disabled=false;
          tick();
        }
      }
      if($('undo-net'))$('undo-net').onclick=()=>finish(false);
      $('keep-net').onclick=()=>finish(true);
      tick();
    }
    SW.guardChanges(()=>dirty,()=>locked);
    window.addEventListener('pagehide',()=>{clearInterval(timer);finishInput()});
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)restoring?refresh():poll()});
    const refresh=start(read);
  }
  return {mount,field,select,option,check,hint,header,info,statusCard,stat,adminLink,time};
})();
