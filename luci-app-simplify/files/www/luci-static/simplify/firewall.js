'use strict';
(()=>{
  const {$,h,icon,link,dialog,facts}=SW;
  const {statusCard,stat,header,adminLink}=NetSettings;
  const {policy,advanced,error,mount}=Security;
  const zone=name=>name==='*'?'All zones':name?name.toUpperCase():'Router';
  const family=name=>({ipv4:'IPv4',ipv6:'IPv6',any:'IPv4 and IPv6'})[name]||name;
  const decision=value=>'<span class="verdict '+(value==='ACCEPT'?'permit':'')+'">'+h(policy(value))+'</span>';
  const toggle=(id,title,text,checked)=>'<label for="'+id+'" class="spread toggle-row guard-toggle"><span>'+title+
    '<small>'+text+'</small></span><input id="'+id+'" type="checkbox" role="switch" class="switch" '+(checked?'checked':'')+'></label>';
  function zones(s){
    return '<section class="card network-card zones">'+header('network','Firewall zones')+
      s.zones.map(z=>'<div class="zone"><div class="spread"><div class="row"><span class="network-glyph">'+
        icon(z.name==='wan'?'globe':'router',21)+'</span><div><strong>'+h(zone(z.name))+'</strong><small>'+
        h(z.networks.join(', ')||'No networks')+'</small></div></div>'+
        (!z.enabled?'<span class="pill">Disabled</span>':z.masq?'<span class="pill">Masquerading</span>':
          z.to.length?'<span class="row zone-to">'+icon('arrow-right',15)+h(z.to.map(zone).join(', '))+'</span>':'')+
        '</div><div class="zone-policy">'+['input','output','forward'].map(k=>'<div><span class="eyebrow">'+k+'</span>'+decision(z[k])+'</div>').join('')+
        '</div></div>').join('')+
      '<div class="spread ns-footlink">'+link('forwarding','Port forwarding')+link('network','Network settings')+'</div></section>';
  }
  function render(ctx){
    const {root,model:s,writable}=ctx;
    const wan=s.wanEditable?Segments.field('wan-policy','Unmatched traffic to the router from WAN',[['REJECT','Reject'],['DROP','Drop']],s.wanInput):
      '<p class="network-caption">WAN input is managed in advanced settings.</p>';
    root.innerHTML='<header class="hero spread"><h1>Firewall</h1>'+adminLink('Advanced firewall','Advanced firewall')+
      '</header><section class="card ap-card" id="net-summary"></section>'+ctx.notice+
      '<form id="fw-form"><div class="ns-grid"><fieldset class="card network-card guards" '+(writable?'':'disabled')+'>'+
      header('shield-check','Protection')+wan+(s.wanEditable?'<p id="policy-text" class="network-caption"></p>':'')+
      toggle('syn','SYN flood protection','Limit bursts of new TCP connection requests.',s.syn)+
      toggle('invalid','Drop invalid packets','Discard packets with an invalid connection state.',s.invalid)+
      (s.ping===null?'<p class="network-caption">Manage WAN ping in LuCI traffic rules.</p>':
        toggle('ping','Allow IPv4 ping from WAN','Let the router reply to external ping requests.',s.ping))+
      '</fieldset>'+zones(s)+'</div>'+error+(writable?'<div class="spread wifi-actions"><span class="network-caption" id="guard-draft" role="status"></span><div class="row">'+
        '<button id="reset-fw" class="btn" type="button" disabled>Discard</button><button class="btn primary" id="review-fw" disabled>Review changes</button></div></div>':'')+
      '</form><section class="card traffic-rules"><header class="spread">'+header('logs','Traffic rules')+
      advanced('rules','Manage in LuCI')+'</header><div class="find-bar"><label class="find">'+icon('search',19)+
      '<input id="rule-search" type="search" aria-label="Search traffic rules" placeholder="Search rules, zones or ports"></label>'+
      Segments.group('rule-filter','Filter rules',[['all','All'],['enabled','Enabled'],['disabled','Disabled'],['ipv4','IPv4'],['ipv6','IPv6']],'all')+'</div>'+
      '<div id="traffic-list"></div></section>';
    const draft=()=>({syn:$('syn').checked,invalid:$('invalid').checked,ping:$('ping')?.checked??null,wanInput:$('wan-policy')?.value??s.wanInput});
    function change(){
      const d=draft();
      if($('policy-text'))$('policy-text').textContent=d.wanInput==='DROP'?'Silently discard unmatched requests.':'Refuse unmatched requests and notify the sender.';
      if(!writable)return;
      const dirty=Object.keys(d).some(k=>s[k]!==d[k]);
      ctx.dirty(dirty);
      $('review-fw').disabled=$('reset-fw').disabled=!dirty;
      $('guard-draft').textContent=dirty?'Unsaved changes':'';
      $('security-error').hidden=true;
    }
    $('fw-form').onchange=change;
    $('fw-form').onsubmit=e=>{
      e.preventDefault();
      const d=draft();
      ctx.review(d,'Review firewall changes',
        (!d.syn&&s.syn?'Turning off SYN flood protection removes the connection rate limit. ':
          d.ping&&!s.ping?'The router will reply to IPv4 ping from WAN. ':'')+'Check access to the router after applying.');
    };
    if(writable)$('reset-fw').onclick=ctx.reset;
    change();
    function list(){
      const search=$('rule-search').value.trim().toLowerCase(),filter=$('rule-filter').value;
      const rows=s.rules.filter(r=>(filter==='all'||(filter==='enabled'||filter==='disabled'?r.enabled===(filter==='enabled'):r.family==='any'||r.family===filter))&&
        [r.name,r.proto,r.ports,r.target,r.icmp,zone(r.src),zone(r.dest)].join(' ').toLowerCase().includes(search));
      $('traffic-list').innerHTML=rows.length?'<div class="rule-grid grid-title eyebrow"><span>Name</span><span>From → To</span><span>Protocol</span><span>Action</span></div>'+
        rows.map((r,i)=>'<button class="rule-grid client-row" data-rule="'+i+'"><span><strong>'+h(r.name)+'</strong><small>'+
        h(family(r.family))+(r.enabled?'':' · Disabled')+'</small></span><span>'+h(zone(r.src))+' → '+h(zone(r.dest))+'</span><span>'+
        h(r.proto.toUpperCase())+(r.ports?' · '+h(r.ports):'')+'</span>'+decision(r.target)+icon('chevron-right',17)+'</button>').join(''):
        '<p class="network-caption no-rows" role="status">'+(s.rules.length?'No rules match this filter.':'No traffic rules configured.')+'</p>';
      $('traffic-list').querySelectorAll('[data-rule]').forEach(b=>b.onclick=()=>{
        const r=rows[+b.dataset.rule];
        dialog(r.name,facts([['Status',r.enabled?'Enabled':'Disabled'],['Action',policy(r.target)],['From',zone(r.src)],['To',zone(r.dest)],
          ['IP family',family(r.family)],['Protocol',r.proto.toUpperCase()],...(r.ports?[['Destination ports',r.ports]]:[]),
          ...(r.icmp?[['ICMP types',r.icmp]]:[])])+'<footer>'+advanced('rules','Manage traffic rules in LuCI')+'</footer>');
      });
    }
    $('rule-search').oninput=list;
    $('rule-filter').onchange=list;
    list();
  }
  function status({model:s,live:{active}}){
    $('net-summary').innerHTML=statusCard(active?'shield-check':'shield-alert','OpenWrt firewall4',
      active?'Firewall active':active===false?'Firewall not detected':'Status unavailable',
      active?'Input and forwarding chains loaded':'Check the router’s firewall service',
      stat('Zones',String(s.zones.length))+stat('Traffic rules',String(s.rules.length))+stat('Port forwards',String(s.redirectCount)),active);
  }
  mount({render,status});
})();
