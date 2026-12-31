'use strict';
(() => {
  const {$,icon,h,link,facts,dialog,state,start,stat,statusCard}=SW;
  const root=$('devices'), panel=$('details');
  let api, data=[], selected='all', query='', detailId=null;
  const active=d=>d.status==='associated'||d.status==='reachable';
  const filters={
    all:['All',()=>true],
    wifi:['Wi-Fi',d=>d.status==='associated'],
    lan:['LAN',d=>d.status==='reachable'],
    saved:['Unconfirmed',d=>!active(d)]
  };
  const labels={associated:'Connected',reachable:'Reachable',cached:'Cached',lease:'Lease only'};
  const glyph=d=>d.status==='associated'?'wifi':d.status==='reachable'?'network':'clock-3';
  const name=d=>d.name||(d.status==='associated'?'Wi-Fi device':d.status==='reachable'?'LAN device':'Unnamed device');
  const status=d=>'<span class="client-status"><i class="dot'+(active(d)?'':' idle')+'"></i>'+labels[d.status]+'</span>';
  const readable=n=>{
    if(!Number.isFinite(n))return null;
    const i=Math.min(4,Math.floor(Math.log2(Math.max(1,n))/10));
    return (n/(1024**i)).toLocaleString(undefined,{maximumFractionDigits:1})+' '+['B','KiB','MiB','GiB','TiB'][i];
  };
  function duration(n) {
    if(!Number.isFinite(n))return null;
    if(n<60)return n+'s';
    if(n<3600)return Math.floor(n/60)+'m '+n%60+'s';
    if(n<86400)return Math.floor(n/3600)+'h '+Math.floor((n%3600)/60)+'m';
    return Math.floor(n/86400)+'d '+Math.floor((n%86400)/3600)+'h';
  }
  function select(filter) {
    selected=filter;
    for(const b of root.querySelectorAll('[data-filter]'))b.setAttribute('aria-pressed',b.dataset.filter===filter);
    rows();
  }
  function clear(){
    query=$('find-device').value='';
    history.replaceState(null,'',location.pathname);
    select('all');
    $('find-device').focus();
  }
  function build() {
    root.innerHTML='<header class="hero spread"><h1>Connected devices</h1><div class="row device-links">'+
      link('access','Access control')+link('wifi','Wi-Fi settings')+'</div></header>'+
      '<section class="card ap-card" id="net-summary"></section>'+
      '<section class="card inventory"><div class="segment range" role="group" aria-label="Device filter">'+
      Object.entries(filters).map(([key,[label]])=>
        '<button type="button" data-filter="'+key+'" aria-pressed="'+(selected===key)+'">'+label+' <span id="count-'+key+'">—</span></button>').join('')+'</div>'+
      '<div class="find-bar"><label class="find">'+icon('search',19)+'<input id="find-device" type="search" autocomplete="off" aria-label="Search devices" placeholder="Search name, IP or MAC"></label>'+
      '<select id="order" aria-label="Sort devices"><option value="active">Connected first</option><option value="name">Name A–Z</option><option value="signal">Strongest signal</option><option value="time">Longest connected</option></select></div>'+
      '<div class="spread result-info"><span id="results" role="status"></span><button class="link" id="reset-search">Clear filters</button></div>'+
      '<div id="device-rows"></div></section><p class="network-caption row evidence">'+icon('info',17)+
      'Wi-Fi shows associated clients. LAN shows other reachable local addresses. Cached addresses and leases alone can’t confirm a connection.</p>';
    $('find-device').value=query;
    $('find-device').oninput=e=>{query=e.target.value;rows()};
    $('order').onchange=rows;
    $('reset-search').onclick=clear;
    root.onclick=e=>{
      const b=e.target.closest('button');
      if(!b)return;
      if(b.dataset.filter)select(b.dataset.filter);
      if(b.dataset.device){detailId=b.dataset.device;showDetail()}
    };
  }
  function rows(){
    const key=query.trim().toLowerCase();
    const list=data.filter(d=>filters[selected][1](d)&&(!key||
      [d.name,name(d),d.mac,d.ssid,d.device,d.interface,d.band,...d.ips,...d.associations.map(a=>a.ssid)]
        .filter(Boolean).some(x=>x.toLowerCase().includes(key))));
    const sort=$('order').value;
    if(sort==='name')list.sort((a,b)=>name(a).localeCompare(name(b)));
    if(sort==='signal')list.sort((a,b)=>(b.signal??-999)-(a.signal??-999));
    if(sort==='time')list.sort((a,b)=>(b.connectedSeconds??-1)-(a.connectedSeconds??-1));
    $('reset-search').hidden=!key&&selected==='all';
    const message=list.length+' '+(list.length===1?'device':'devices')+(key||selected!=='all'?' matching':'');
    if($('results').textContent!==message)$('results').textContent=message;
    const prior=document.activeElement?.dataset.device;
    const contents=list.length?'<div class="device-grid grid-title eyebrow" aria-hidden="true"><span>Device</span><span>Network</span><span>IP address</span><span>Status</span></div>'+
      list.map(d=>'<button class="device-grid client-row" data-device="'+h(d.id)+'">'+
        '<span class="row"><span class="network-glyph">'+icon(glyph(d),20)+'</span><span class="device-title"><strong>'+h(name(d))+'</strong><small>'+h(d.mac||d.ip)+'</small></span></span>'+
        '<span class="connection">'+h(d.ssid||d.interface||d.device||(d.status==='lease'?'DHCP':null))+'<small>'+h([d.band,d.signal!=null?d.signal+' dBm':null].filter(Boolean).join(' · ')||d.device||'')+'</small></span>'+
        '<span class="device-address">'+h(d.ip)+(d.ips.length>1?'<small>+'+(d.ips.length-1)+' more</small>':'')+'</span>'+
        status(d)+icon('chevron-right',17)+'</button>').join(''):
        '<div class="empty">'+icon('monitor-smartphone',32)+'<h2>'+(data.length?'No matching devices':'No devices reported')+'</h2><p>'+
        (data.length?'Try another search or clear the filters.':'New connections appear here automatically.')+'</p></div>';
    const target=$('device-rows');
    if(target._rendered!==contents){
      target.innerHTML=target._rendered=contents;
      if(prior)Array.from(root.querySelectorAll('[data-device]')).find(b=>b.dataset.device===prior)?.focus({preventScroll:true});
    }
  }
  function showDetail(){
    const d=data.find(row=>row.id===detailId);
    if(!d)return dialog('Device details','<p>This device is no longer listed by the router.</p><footer><button class="btn" data-dismiss>Close</button></footer>');
    const intro='<div class="spread device-summary"><span class="network-glyph">'+icon(glyph(d),24)+'</span>'+status(d)+'</div>';
    const description={associated:'Currently associated with this access point.',reachable:'Recently reachable on the local network. The router does not identify a Wi-Fi association.',
      cached:'The router remembers this address. Current connectivity is unconfirmed.',lease:'A DHCP lease is on file. Current connectivity is unconfirmed.'};
    const content=intro+'<p>'+description[d.status]+'</p>'+facts([['MAC address',d.mac],['IP addresses',d.ips.join('\n')||null],['Interface',d.interface||d.device]])+
      d.associations.map(a=>'<h3 class="row">'+icon('wifi')+h(a.ssid||a.device)+'</h3>'+facts([
        ['Band',a.band],['Radio interface',a.device],['Signal',a.signal==null?null:a.signal+' dBm'],['Connected for',duration(a.connectedSeconds)],
        ['Downloaded',readable(a.txBytes)],['Uploaded',readable(a.rxBytes)]])).join('')+
      ((d.neighbors.length||d.leases.length)?'<details id="address-records"'+($('address-records')?.open?' open':'')+'><summary>Local addresses and DHCP leases</summary>'+
      (d.neighbors.length?'<h3>Local addresses</h3>'+facts(d.neighbors.map(n=>[n.device,n.ip+' · '+n.state.toLowerCase()])):'')+
      d.leases.map(l=>'<h3>DHCPv'+l.family+' lease</h3>'+facts([['Address',l.ips.join('\n')],['Time left',l.expires===false?'Unlimited':l.expires===0?'Expired':duration(l.expires)]])).join('')+'</details>':'');
    if(!panel.open||!$('device-body')) {
      dialog(name(d),'<div id="device-body"></div><footer>'+(d.mac&&navigator.clipboard?'<button id="copy-mac" class="btn">Copy MAC</button>':'')+'<button class="btn primary" data-dismiss>Done</button></footer>');
      if($('copy-mac'))$('copy-mac').onclick=async()=>{
        const btn=$('copy-mac');
        try{await navigator.clipboard.writeText(d.mac);btn.textContent='Copied'}catch{btn.textContent='Copy unavailable'}
      };
    }
    $('details-title').textContent=name(d);
    const focused=document.activeElement===document.querySelector('#address-records summary');
    if($('device-body')._content!==content){
      $('device-body').innerHTML=$('device-body')._content=content;
      if(focused)document.querySelector('#address-records summary')?.focus({preventScroll:true});
    }
  }
  panel.addEventListener('close',()=>{detailId=null});
  if(location.hash.startsWith('#network=')){
    try{query=decodeURIComponent(location.hash.slice(9)).slice(0,64);selected='wifi'}catch{}
  }
  start(async()=>{
    api??=await L.require('simplify.devices');
    const result=await api.read();
    data=result.devices;
    if(!$('find-device'))build();
    const counts={};
    for(const [key,[,matches]] of Object.entries(filters)){
      counts[key]=data.filter(matches).length;
      $('count-'+key).textContent=counts[key];
    }
    const connected=counts.wifi+counts.lan, partial=result.warnings.length>0;
    const summary=statusCard('monitor-smartphone',partial?'Partial data':'Local network',connected+' connected',
      counts.all+(counts.all===1?' device':' devices')+' on record',
      stat('Wi-Fi',counts.wifi)+stat('LAN',counts.lan)+stat('Unconfirmed',counts.saved),partial?'weak':connected?true:null);
    const banner=$('net-summary');
    if(banner._content!==summary){
      banner.innerHTML=banner._content=summary;
      banner.querySelector('h2').id='current-count';
    }
    rows();
    if(detailId&&panel.open)showDetail();
    if(partial)state('Partial data','Some device sources are unavailable. Counts include only the readings the router returned.','weak');
    else state();
  },Math.max(5,Number(L.env.pollinterval)||5)*1000);
})();
