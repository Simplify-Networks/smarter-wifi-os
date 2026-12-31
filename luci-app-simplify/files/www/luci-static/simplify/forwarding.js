'use strict';
(()=>{
  const {$,h,icon,link}=SW;
  const {stat,statusCard,header,field,check,select,info,hint}=NetSettings;
  const {mount,error,advanced}=Security;
  const protocols=[['tcp','TCP'],['udp','UDP'],['tcp udp','Both']];
  const proto=v=>protocols.find(pair=>pair[0]===v)?.[1]||'Other';
  const nameID=()=> 'smo_'+Array.from(crypto.getRandomValues(new Uint8Array(6)),n=>n.toString(16).padStart(2,'0')).join('');
  function choices(ctx){
    const [router,bits]=ctx.model.lan.split('/');
    const num=ip=>ip.split('.').reduce((v,d)=>v*256+Number(d),0);
    const size=2**(32-Number(bits)),base=Math.floor(num(router)/size)*size;
    const found=new Map();
    for(const row of ctx.live.clients||[]){
      const ip=row?.ipaddr;
      if(typeof ip!=='string'||!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)||row.expires===0||
        !(num(ip)>base&&num(ip)<base+size-1)||ip===router)continue;
      found.set(ip,row.hostname&&row.hostname!=='*'?row.hostname+' · '+ip:ip);
    }
    return [...found.entries()];
  }
  const action=(type,i,label,glyph)=>'<button type="button" data-'+type+'="'+i+'" class="iconbtn" aria-label="'+h(label)+'" title="'+h(label)+'">'+icon(glyph,18)+'</button>';
  function rules(ctx){
    const rows=ctx.model.rules;
    if(!rows.length)return '<section class="card forward-empty"><div class="route-path" aria-hidden="true">'+
      '<span>'+icon('globe',24)+'</span><i></i><span>'+icon('router',32)+'</span><i></i><span>'+icon('monitor-smartphone',24)+'</span></div>'+
      '<h2>No port forwards</h2><p>Set up a rule to send incoming traffic on a WAN port to a device on your local network.</p>'+
      (ctx.canAdd?'<button class="link row" id="first-forward">Create your first rule '+icon('arrow-right',18)+'</button>':'')+'</section>';
    return '<section class="card mapping-list"><header class="spread">'+header('route','Forwarding rules')+advanced('forwards','Advanced rules')+'</header>'+
      rows.map((r,i)=>{
        const edit=ctx.writable&&r.editable;
        return '<div class="mapping"><div class="map-name"><strong>'+h(r.name)+'</strong><small>'+
          (r.editable?h(proto(r.proto))+' · '+(r.enabled?'Enabled':'Disabled'):'Advanced · '+(r.enabled?'Enabled':'Disabled'))+'</small></div>'+
          (r.editable?'<div class="map-path"><span><small>WAN port</small>'+h(r.external)+'</span>'+icon('arrow-right',17)+
            '<span><small>LAN destination</small>'+h(r.ip+':'+r.internal)+'</span></div><span class="map-source"><small>Source</small>'+h(r.source||'Any IPv4')+'</span>':
            '<span class="map-advanced">'+h(r.reason)+'</span>')+
          '<div class="row map-actions">'+(edit?
            '<input type="checkbox" role="switch" class="switch" data-switch="'+i+'" aria-label="Enable '+h(r.name)+'" '+(r.enabled?'checked':'')+'>'+
            action('edit',i,'Edit '+r.name,'pencil')+(ctx.canDelete?action('delete',i,'Delete '+r.name,'trash-2'):''):
            advanced('forwards','View in LuCI'))+'</div></div>';
      }).join('')+'</section>';
  }
  function render(ctx){
    const {model:s,root}=ctx;
    root.innerHTML='<header class="hero spread"><h1>Port forwarding</h1>'+(ctx.canAdd?'<button class="btn primary" id="add-forward">'+
      icon('plus',19)+'Add rule</button>':advanced('forwards','Advanced rules'))+'</header>'+
      '<section class="card ap-card" id="net-summary"></section>'+ctx.notice+
      '<div id="forward-list">'+rules(ctx)+'</div><div id="forward-edit" hidden></div>'+error+
      '<div class="forward-footer"><div class="row guard-tip">'+icon('info',18)+
      '<p>Only forward ports to services you trust. Reserve the device’s IP address so the rule continues to reach the same device.</p></div>'+
      '<div class="spread ns-related">'+link('firewall','Firewall settings')+advanced('forwards','Port forwards in LuCI')+'</div></div>';
    for(const id of ['add-forward','first-forward'])if($(id))$(id).onclick=()=>edit(ctx);
    root.querySelectorAll('[data-edit]').forEach(el=>el.onclick=()=>edit(ctx,s.rules[+el.dataset.edit]));
    root.querySelectorAll('[data-delete]').forEach(el=>el.onclick=()=>{
      const r=s.rules[+el.dataset.delete];
      ctx.review({id:r.id,op:'delete'},'Delete port forward?','This removes the rule for “'+r.name+'”. Connections using it may stop working.');
    });
    root.querySelectorAll('[data-switch]').forEach(el=>el.onchange=()=>{
      const r=s.rules[+el.dataset.switch],enabled=el.checked;
      el.checked=r.enabled;
      ctx.review({id:r.id,op:'toggle',enabled},enabled?'Enable port forward?':'Disable port forward?',risk({...r,enabled}));
    });
  }
  function risk(d){
    if(!d.enabled)return 'The rule will be saved without forwarding traffic.';
    const from=d.source?'from '+d.source:'from any IPv4 source';
    return 'This can expose a service on '+d.ip+' to incoming '+proto(d.proto)+' traffic '+from+'.';
  }
  function edit(ctx,current){
    const isNew=!current, devices=choices(ctx);
    const r=current||{id:nameID(),name:'',proto:'tcp',ip:'',internal:'',external:'',source:'',enabled:true};
    const device=devices.some(([ip])=>ip===r.ip)?r.ip:'';
    $('add-forward')?.setAttribute('hidden','');
    $('forward-list').hidden=$('security-error').hidden=true;
    $('forward-edit').hidden=false;
    $('forward-edit').innerHTML='<form id="forward-form" novalidate autocomplete="off"><div class="ns-grid">'+
      '<section class="card network-card">'+header('globe',isNew?'New port forward':'Edit port forward')+
      field('rule-name','Rule name',r.name,'e.g. Home server','maxlength="64"')+
      '<div class="ns-pair">'+Segments.field('protocol','Protocol',protocols,r.proto)+field('external-port','WAN port',r.external,'e.g. 9000','maxlength="11"')+'</div>'+
      field('source-ip','Allowed source (optional)',r.source,'Any IPv4 address','maxlength="18"')+
      hint('Limit access to a single IPv4 address or a network in CIDR notation.')+
      check('rule-enabled','Enable this rule',r.enabled)+'</section>'+
      '<section class="card network-card">'+header('monitor-smartphone','LAN destination')+
      select('target-device','Device',[['','Enter an address manually'],...devices],device)+
      field('dest-ip','Device IPv4 address',r.ip,'Local IPv4 address','inputmode="decimal" maxlength="15"')+
      field('internal-port','LAN port',r.internal,'e.g. 9000','maxlength="11"')+
      hint('Use one port or matching range sizes on both sides. A range can distribute traffic across destination ports.')+
      '<div class="ns-footlink">'+link('network','DHCP settings')+'</div></section></div>'+
      '<div id="flow-preview" class="ns-well" role="status"></div>'+
      '<div class="spread wifi-actions"><span id="forward-draft" class="network-caption"></span><div class="row"><button type="button" id="cancel-forward" class="btn">Cancel</button>'+
      '<button class="btn primary" id="review-forward">Review changes</button></div></div></form>';
    const draft=()=>({id:r.id,op:isNew?'add':'edit',name:$('rule-name').value.trim(),proto:$('protocol').value,
      external:$('external-port').value.trim(),internal:$('internal-port').value.trim(),ip:$('dest-ip').value.trim(),
      source:$('source-ip').value.trim(),enabled:$('rule-enabled').checked});
    const initial=JSON.stringify(draft());
    function preview(){
      const d=draft(),dirty=JSON.stringify(d)!==initial;
      ctx.dirty(dirty);
      $('forward-draft').textContent=dirty?'Unsaved changes':'';
      $('security-error').hidden=true;
      $('review-forward').disabled=!isNew&&!dirty;
      $('flow-preview').innerHTML=icon('route',19)+'<strong>'+h(proto(d.proto))+'</strong><span>WAN '+h(d.external||'—')+'</span>'+icon('arrow-right',17)+
        '<span>'+h(d.ip||'LAN device')+' · '+h(d.internal||'—')+'</span>';
    }
    $('target-device').onchange=()=>{
      $('dest-ip').value=$('target-device').value;
      if(!$('dest-ip').value)$('dest-ip').focus();
      preview();
    };
    $('dest-ip').oninput=()=>{$('target-device').value=devices.some(([ip])=>ip===$('dest-ip').value)?$('dest-ip').value:''};
    $('forward-form').oninput=preview;
    $('forward-form').onchange=preview;
    $('cancel-forward').onclick=()=>{ctx.reset();$('add-forward')?.focus()};
    $('forward-form').onsubmit=e=>{
      e.preventDefault();const d=draft();
      ctx.review(d,isNew?'Review new port forward':'Review port forward',risk(d));
    };
    preview();
    $('rule-name').focus();
  }
  function status({model:s,live:{active,interfaces}}){
    const wan=interfaces.find(v=>v.interface==='wan'),address=wan?.['ipv4-address']?.[0]?.address;
    const live=s.rules.filter(r=>r.enabled).length;
    $('net-summary').innerHTML=statusCard('route',active?'Firewall active':active===false?'Firewall not detected':'Status unavailable',
      'WAN → LAN',s.lan?'IPv4 · '+s.lan:'IPv4 forwarding',
      stat('WAN address',address)+stat('Enabled',String(live))+stat('Disabled',String(s.rules.length-live)),active);
  }
  mount({render,status});
})();
