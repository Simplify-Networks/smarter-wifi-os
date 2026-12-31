'use strict';
// Firewall and port forwarding share one session-bound, checked apply workflow.
const Security=(()=>{
  const {$,icon,h,dialog,state,toast,start}=SW;
  const {info,adminLink}=NetSettings;
  const page=$('maincontent').dataset.page, root=$(page), panel=$('details');
  const access=page==='access',forwarding=page==='forwarding', packages=['firewall'];
  const advanced=(id,label)=>'<a class="link row" href="'+h($('advanced-'+id).href)+'">'+h(label)+icon('chevron-right',16)+'</a>';
  const policy=v=>String(v||'').toLowerCase().replace(/^./,c=>c.toUpperCase());
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  function matches(values,writes){
    return writes.every(w=>{
      const s=values.firewall?.[w.id];
      if(w.op==='delete')return !s;
      return !!s&&(!w.type||w.type===s['.type'])&&Object.entries(w.values).every(([k,v])=>
        v===''?s[k]===undefined:JSON.stringify(s[k])===JSON.stringify(v));
    });
  }
  function mount(screen){
    let tx,planner,exec,dump,leases,context,clock,version=0;
    let dirty=false,locked=false,busy=false,restoring=null;
    const setDirty=value=>{dirty=value};
    const activity=async()=>{
      const status=await exec('/usr/libexec/smarterwifi-fw-status',[]).catch(()=>null);
      if(status?.code!==0)return null;
      const response=status.stdout?.trim();
      return response==='active'?true:response==='missing'?false:null;
    };
    async function live(){
      const [active,net,clients]=await Promise.all([activity(),forwarding?dump():null,
        (access||forwarding)?leases().catch(()=>null):null]);
      if(forwarding&&!Array.isArray(net?.interface))throw new Error();
      return {active,interfaces:net?.interface||[],clients:Array.isArray(clients?.dhcp_leases)?clients.dhcp_leases:null};
    }
    function status(){
      if(!context)return;
      const {live,writable}=context;
      const warning=live.active===null?'Unable to verify the firewall hooks. Check your LuCI permissions and refresh.':
        !live.active?'OpenWrt’s input and forwarding hooks are missing. Check the firewall in LuCI.':
        (access||forwarding)&&!live.clients?'Lease data is unavailable. Enter a local address manually.':'';
      state(warning?'Check status':writable?'Live data':'Read only',warning,warning?'weak':'');
      screen.status(context);
    }
    async function poll(){
      if(!context||locked||busy||document.hidden)return;
      const stamp=version;
      busy=true;
      try{
        const result=await live();
        if(context&&stamp===version&&!locked){
          context.live=result;
          status();
        }
      }catch{
        if(stamp===version&&!locked)state('Disconnected','Check your connection and refresh to get the latest status.','offline');
      }finally{busy=false}
    }
    function render(){
      dirty=false;
      screen.render(context);
      status();
    }
    async function read(){
      if(locked)return;
      if(dirty){
        dialog('Discard unsaved changes?', '<p>Reload the saved firewall settings and discard this draft?</p><footer><button class="btn" data-dismiss>Keep editing</button><button id="discard-reload" class="btn primary">Discard</button></footer>');
        $('discard-reload').onclick=()=>{dirty=false;panel.close();refresh()};
        return;
      }
      version++;
      const old=restoring;
      restoring=null;
      context=null;
      root.innerHTML='<div class="card loading">Reading firewall settings…</div>';
      if(location.protocol!=='https:'){
        state('HTTPS required','Use the router’s HTTPS address to view firewall settings.','weak');
        root.replaceChildren();return;
      }
      if(!tx){
        const [rpc,helper,plan]=await Promise.all([L.require('rpc'),L.require('simplify.transaction'),
          L.require(access?'simplify.accessplan':forwarding?'simplify.forwardplan':'simplify.firewallplan')]);
        tx=helper;planner=plan;
        exec=rpc.declare({object:'file',method:'exec',params:['command','params'],reject:true});
        dump=rpc.declare({object:'network.interface',method:'dump',reject:true});
        leases=rpc.declare({object:'luci-rpc',method:'getDHCPLeases',reject:true});
      }
      // A browser timeout may fire before rpcd has restored the UCI package.
      const end=Date.now()+25000;
      for(;;){
        try{
          const result=await tx.read(packages);
          if(result.pending){
            state('Pending changes','','weak');
            root.innerHTML='<section class="card empty">'+icon('clock-3',30)+'<h2>Pending LuCI changes</h2><p>Review or discard your pending edits in LuCI before making new changes. Then refresh this page.</p>'+adminLink('Advanced firewall','Open LuCI Firewall')+'</section>';
            return;
          }
          const data=await live(), model=planner.parse(result.values,data.interfaces);
          if(old&&model.revision!==old)throw new Error();
          const writable=!!(result.writable&&model.supported&&data.active);
          context={model,live:data,root,writable,canAdd:writable&&result.canAdd,canDelete:writable&&result.canDelete,
            review,dirty:setDirty,reset:render,notice:writable?'':info(model.reason||
              (!data.active?'Refresh when the firewall is active to edit settings.':'Your account has read-only access to these settings.'))};
          break;
        }catch(e){
          if(!old||Date.now()>=end)throw e;
          state('Checking rollback','','weak');
          await pause(1500);
        }
      }
      render();
      clock??=setInterval(poll,15000);
    }
    function review(draft,title,warning){
      const {model,writable}=context;
      if(locked||!writable)return;
      const error=$('security-error');
      let rows;
      try{
        rows=planner.plan(model,draft).rows;
        if(!rows.length)throw new Error('There are no changes to apply.');
      }catch(e){
        error.textContent=e.message;error.hidden=false;error.focus();return;
      }
      error.hidden=true;
      const details=rows.map(r=>{
        const value=draft.op==='add'?r.after:draft.op==='delete'?r.before:r.before+' → '+r.after;
        return '<div><span class="network-caption">'+h(r.label)+'</span><strong>'+h(value)+'</strong></div>';
      }).join('');
      dialog(title,'<div class="wifi-diff security-review">'+details+
        '</div>'+info(warning+' OpenWrt will undo unconfirmed changes.')+
        '<footer><button class="btn" data-dismiss>Back</button><button id="security-apply" class="btn '+(draft.op==='delete'?'danger':'primary')+'">'+(draft.op==='delete'?'Delete rule':'Apply changes')+'</button></footer>');
      $('security-apply').onclick=async()=>{
        if(locked)return;
        locked=true;version++;
        dialog('Applying changes','<p>OpenWrt is updating the firewall. Keep this page open.</p>',false);
        let pending,writes;
        try{
          const data=await live();
          if(!data.active)throw new Error();
          pending=tx.apply(packages,values=>{
            const now=planner.parse(values,data.interfaces);
            if(!now.supported||now.revision!==model.revision)throw new Error();
            const checked=planner.plan(now,draft);
            if(JSON.stringify(checked.rows)!==JSON.stringify(rows))throw new Error();
            writes=checked.writes;
            return writes;
          });
          const result=await pending;
          dirty=false;
          countdown(result,writes,model.revision);
        }catch(e){
          dialog('Check firewall settings','<p>'+h(pending?e.message:'Unable to verify the active firewall. Check connectivity before trying again.')+
            '</p><footer><button class="btn primary" id="retry-load">Reload settings</button></footer>',false);
          $('retry-load').onclick=()=>{panel.close();locked=false;dirty=false;refresh()};
        }
      };
    }
    function countdown({deadline,timeout,canRollback},writes,previous){
      let waiting=false;
      dialog('Keep these changes?', '<p>Check that the router and your network still work as expected. OpenWrt will roll back when time runs out.</p>'+
        '<div class="countdown"><strong id="time-left" role="timer"></strong><progress id="remain" max="'+timeout+'"></progress></div>'+
        '<p role="alert" id="retry" class="warning"></p><footer>'+(canRollback?'<button class="btn" id="security-undo">Undo changes</button>':'')+
        '<button class="btn primary" id="security-keep" disabled>Keep changes</button></footer>',false);
      const remaining=()=>Math.max(0,Math.ceil((deadline-Date.now())/1000));
      function tick(){
        const seconds=remaining();
        $('time-left').textContent=seconds+' seconds left';
        $('remain').value=seconds;
        $('security-keep').disabled=waiting||seconds>timeout-5||seconds===0;
        if(!seconds&&!waiting){
          clearInterval(timer);
          dialog('Confirmation timed out','<p>Waiting for OpenWrt to restore the previous rules…</p>',false);
          setTimeout(()=>{restoring=previous;locked=false;panel.close();refresh()},4500);
        }
      }
      async function finish(keep){
        if(waiting)return;
        waiting=true;
        panel.querySelectorAll('button').forEach(b=>b.disabled=true);
        let message='Could not verify the firewall. Undo the change or let OpenWrt restore it.';
        $('retry').textContent='';
        try{
          if(keep){
            $('security-keep').textContent='Checking…';
            const [active,check,saved]=await Promise.all([activity(),exec('/sbin/fw4',['check']),tx.read(packages)]);
            if(!active||check?.code!==0||saved.pending||!matches(saved.values,writes))throw new Error();
          }
          try{if(keep)await tx.confirm();else await tx.rollback()}catch(e){message=e.message;throw e}
          clearInterval(timer);
          locked=false;panel.close();
          toast(keep?'Firewall changes saved':'Changes undone');
          refresh();
        }catch{
          $('retry').textContent=message;
          $('security-keep').textContent='Keep changes';
          if($('security-undo'))$('security-undo').disabled=false;
          waiting=false;tick();
        }
      }
      const timer=setInterval(tick,300);
      if($('security-undo'))$('security-undo').onclick=()=>finish(false);
      $('security-keep').onclick=()=>finish(true);
      tick();
    }
    SW.guardChanges(()=>dirty,()=>locked);
    window.addEventListener('pagehide',()=>clearInterval(clock));
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)restoring?refresh():poll()});
    const refresh=start(read);
  }
  const error='<p id="security-error" class="warning" role="alert" tabindex="-1" hidden></p>';
  return {mount,advanced,policy,error};
})();
