'use strict';
(()=>{
  const {$,h,icon,link}=SW;
  const {stat,statusCard,header,field,check,select,info,hint}=NetSettings;
  const {mount,error,advanced}=Security;
  const id=()=> 'smo_ac_'+Array.from(crypto.getRandomValues(new Uint8Array(6)),n=>n.toString(16).padStart(2,'0')).join('');
  const risk='Rules affect new LAN connections to the WAN. Existing connections may continue. Other firewall rules can take priority.';
  function clients({live}){
    const rows=new Map();
    for(const l of live.clients||[]){
      if(!l.expires||!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/i.test(l.macaddr))continue;
      rows.set(l.macaddr.toUpperCase(),(l.hostname&&l.hostname!=='*'?l.hostname+' · ':'')+(l.ipaddr||l.macaddr));
    }
    return [...rows];
  }
  function render(ctx){
    const {root,model:m}=ctx;
    root.innerHTML='<header class="hero spread"><h1>Access control</h1>'+(ctx.canAdd?'<button id="add-access" class="btn primary">'+icon('plus')+'Add rule</button>':advanced('rules','Advanced rules'))+'</header>'+
      '<section class="card ap-card" id="net-summary"></section>'+ctx.notice+
      (m.skipped?info('Customised restrictions are managed in the advanced firewall.'):'')+
      '<div id="ac-list"><section class="card network-card"><header class="spread">'+header('clock-3','Parental controls')+link('devices','Connected devices')+'</header>'+
      (m.rules.length?m.rules.map((r,i)=>'<div class="ac-rule"><div><strong>'+h(r.name)+'</strong><small>'+h(r.mac)+'</small></div>'+
        '<div><strong>'+(r.timed?r.start+' – '+r.end:'Until resumed')+'</strong><small>'+(r.enabled?r.timed?'Daily · Router time':'Pause enabled':'Disabled')+'</small></div>'+
        '<div class="row">'+(ctx.writable?'<button class="btn" data-toggle="'+i+'">'+(r.timed?(r.enabled?'Disable':'Enable'):(r.enabled?'Resume':'Pause'))+'</button>'+
        '<button class="iconbtn" data-edit="'+i+'" aria-label="Edit '+h(r.name)+'">'+icon('pencil')+'</button>'+
        (ctx.canDelete?'<button class="iconbtn" data-delete="'+i+'" aria-label="Delete '+h(r.name)+'">'+icon('trash-2')+'</button>':''):'')+'</div></div>').join(''):
        '<div class="ac-empty"><span class="ap-symbol">'+icon('clock-3',29)+'</span><h3>No restrictions yet</h3><p class="muted">Pause internet access for a device or set a daily bedtime. Devices keep access to the local network.</p>'+
        (ctx.canAdd?'<div class="row"><button class="btn" id="ac-pause">'+icon('pause',17)+'Pause a device</button><button class="btn" id="ac-bed">'+icon('moon',17)+'Set a bedtime</button></div>':'')+'</div>')+
      '</section>'+info('A device using a new private MAC address needs a new rule. '+risk)+'</div><div id="ac-editor" hidden></div>'+error+
      '<div class="spread ns-related">'+link('system','Router time')+advanced('rules','Advanced rules')+'</div>';
    for(const key of ['add-access','ac-pause','ac-bed'])if($(key))$(key).onclick=()=>edit(ctx,null,key==='ac-bed');
    root.querySelectorAll('[data-edit]').forEach(b=>b.onclick=()=>edit(ctx,m.rules[+b.dataset.edit]));
    root.querySelectorAll('[data-toggle]').forEach(b=>b.onclick=()=>{
      const r=m.rules[+b.dataset.toggle];
      ctx.review({id:r.id,op:'toggle',enabled:!r.enabled},(r.enabled?'Disable ':'Enable ')+r.name+'?',risk);
    });
    root.querySelectorAll('[data-delete]').forEach(b=>b.onclick=()=>{
      const r=m.rules[+b.dataset.delete];
      ctx.review({id:r.id,op:'delete'},'Delete access rule?','Other rules affecting this device will still apply.');
    });
  }
  function edit(ctx,current,timed=false){
    const r=current||{id:id(),name:timed?'Bedtime':'',mac:'',timed,enabled:true};
    const devices=clients(ctx);
    $('ac-list').hidden=$('security-error').hidden=true;
    $('add-access')?.setAttribute('hidden','');
    $('ac-editor').hidden=false;
    $('ac-editor').innerHTML='<form id="ac-form" autocomplete="off"><div class="ns-grid"><section class="card network-card">'+header('monitor-smartphone',current?'Edit restriction':'Choose a device')+
      select('ac-device','DHCP lease',[['','Enter a MAC address'],...devices],r.mac)+
      field('ac-mac','Device MAC address',r.mac,'02:11:22:33:44:55','maxlength="17" required')+
      field('ac-name','Rule name',r.name,'e.g. Living room TV','maxlength="48" required')+'</section>'+
      '<section class="card network-card">'+header('clock-3','Internet access')+
      Segments.field('ac-mode','Block internet access',[['pause','Until resumed'],['daily','Daily schedule']],r.timed?'daily':'pause')+
      '<div class="ns-pair" id="ac-times">'+field('ac-start','From',r.start||'22:00','','type="time"')+field('ac-end','Until',r.end||'07:00','','type="time"')+'</div>'+
      '<div id="ac-preview" aria-live="polite"></div>'+check('ac-enabled','Enable this rule',r.enabled)+'</section></div>'+
      '<div class="spread wifi-actions"><span></span><div class="row"><button type="button" class="btn" id="ac-cancel">Cancel</button><button class="btn primary" id="review-access">Review changes</button></div></div></form>';
    const draft=()=>({id:r.id,op:current?'edit':'add',mac:$('ac-mac').value,name:$('ac-name').value.trim(),enabled:$('ac-enabled').checked,
      timed:$('ac-mode').value==='daily',start:$('ac-start').value,end:$('ac-end').value});
    function preview(){
      const d=draft();
      $('ac-times').hidden=!d.timed;
      $('ac-preview').innerHTML=hint(!d.enabled?'Saved rules stay inactive until enabled.':d.timed?'Every day in router time'+(d.start>d.end?', ending the next morning.':'.'):'Internet access stays paused until you resume it.');
    }
    $('ac-device').onchange=()=>{
      $('ac-mac').value=$('ac-device').value;
      if(!$('ac-name').value&&$('ac-device').value)$('ac-name').value=$('ac-device').selectedOptions[0].text.split(' · ')[0].replace(/[^\p{L}\p{N} _().'-]/gu,'').slice(0,48);
    };
    $('ac-mac').oninput=()=>{$('ac-device').value=$('ac-mac').value.toUpperCase()};
    $('ac-form').oninput=()=>{ctx.dirty(true);$('security-error').hidden=true;preview()};
    $('ac-form').onsubmit=e=>{e.preventDefault();ctx.review(draft(),'Review access rule',risk)};
    $('ac-cancel').onclick=ctx.reset;
    preview();$('ac-device').focus();
  }
  function status({model:{rules},live:{active}}){
    const enabled=rules.filter(r=>r.enabled);
    $('net-summary').innerHTML=statusCard('user-round-check',active?'Firewall active':'Check firewall','Device restrictions','LAN to WAN · By MAC address',
      stat('Pauses',String(enabled.filter(r=>!r.timed).length))+stat('Schedules',String(enabled.filter(r=>r.timed).length))+stat('Disabled',String(rules.length-enabled.length)),active);
  }
  mount({render,status});
})();
